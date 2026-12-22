# coding=UTF-8
# Author:Gentlesprite
# Software:PyCharm
# Time:2023/10/3 1:00:03
# File:downloader.py
import os
import random
import asyncio
import datetime

from functools import partial
from sqlite3 import OperationalError
from typing import Union, Callable, Optional, Dict

import pyrogram
from pyrogram.enums.parse_mode import ParseMode
from pyrogram.errors import (
    BadMsgNotification,
    FileReferenceExpired,
    FloodWait,
    FloodPremiumWait
)
from pyrogram.errors.exceptions.bad_request_400 import (
    MsgIdInvalid,
    UsernameInvalid,
    ChannelInvalid,
    BotMethodInvalid,
    UsernameNotOccupied,
    # 必须写成 `X as X_400`：真实 pyrogram 里**没有** ChannelPrivate_400 /
    # ChatForwardsRestricted_400 这两个名字，它们只是本地的别名。
    # 曾经这里被误改成裸名（多行 import 被压成单行时丢了 as），
    # 结果镜像能构建、测试也全绿（pyrogram_stub 会伪造任意属性），
    # 但容器一启动就 ImportError —— 生产事故。
    ChannelPrivate as ChannelPrivate_400,
    ChatForwardsRestricted as ChatForwardsRestricted_400
)
from pyrogram.errors.exceptions.not_acceptable_406 import (
    ChannelPrivate as ChannelPrivate_406,
    ChatForwardsRestricted as ChatForwardsRestricted_406
)
from pyrogram.errors.exceptions.unauthorized_401 import (
    SessionRevoked,
    AuthKeyUnregistered,
    SessionExpired,
    Unauthorized
)
from pyrogram.errors.exceptions.forbidden_403 import ChatWriteForbidden
from pyrogram.types.messages_and_media import ReplyParameters
from pyrogram.types.bots_and_keyboards import (
    InlineKeyboardButton,
    InlineKeyboardMarkup
)

from module import (
    console,
    log,
    LINK_PREVIEW_OPTIONS,
    SLEEP_THRESHOLD
)
from module.utils.parser import PARSE_ARGS
from module.adapters.bot.keyboards import KeyboardButton
from module.adapters.bot.bot import (
    CallbackData
)
from module.core.enums import DownloadStatus, LinkType, KeyWord, BotButton, BotMessage, DownloadType, SaveDirectoryPrefix
from module.core.media_types import resolve_message_media_dtype
from module.utils.language import _t
from module.utils.path_tool import is_file_duplicate, safe_delete, get_file_size, compare_file_size, safe_replace, validate_title
from module.adapters.pikpak.integration import PikpakIntegrationManager
from module.domain.archive_naming.source_folders import archive_source_folder, archive_source_folder_for_messages, join_local_source_folder, media_group_post_message_id, normalize_archive_title_source
from module.domain.transfer_state.models import DownloadTask, UploadTask
from module.persistence.transfer_store import TransferStatus
from module.persistence.system_log import SystemLogTracer
from module.utils.stdio import MetaData
from module.infra.uploader import TelegramUploader
from module.utils.display_support import truncate_display_filename
from module.utils.util import parse_link, format_chat_link, get_my_id, get_message_by_link, get_chat_with_notify, safe_message, safe_delete_message, Issues
from module.transfer.engine import TransferEngine
from module.transfer.runner import WebTransferRunner
from module.transfer.live_transfer import LiveTransferService

from module.composition_root import TrmdCompositionRoot
from module.webops.operations import WebOperationsMixin
from module.adapters.bot.host import BotHostMixin


class TelegramRestrictedMediaDownloader(TrmdCompositionRoot, WebOperationsMixin, BotHostMixin):
    """Public facade: composition root + WebOps/BotHost mixins.

    Transfer/listen/forward/PikPak paths mostly delegate to existing services
    (LiveTransferService, TransferEngine, WebTransferRunner, PikpakIntegrationManager).
    Remaining body is download-task orchestration and Bot UX glue — not relocated
    in the deepen round (no pure package moves / no line-count hard caps).
    """

    @property
    def is_bot_running(self) -> bool:
        return bool(getattr(self.bot, 'is_bot_running', False))

    @staticmethod
    def transfer_send_interval() -> float:
        return WebTransferRunner.transfer_send_interval()

    def _ensure_live_transfer(self) -> LiveTransferService:
        service = self.__dict__.get('live_transfer')
        if service is None:
            service = LiveTransferService(host=self)
            self.live_transfer = service
        return service

    async def wait_between_transfer_messages(self) -> None:
        return await self._ensure_transfer_runner().wait_between_transfer_messages()


    async def wait_for_interruptible(self, seconds: float, task_id: Optional[int] = None) -> bool:
        loop = getattr(self, 'loop', None)
        if loop is None:
            await asyncio.sleep(max(0.0, float(seconds)))
            return True
        deadline = loop.time() + max(0.0, float(seconds))
        while True:
            if task_id and not self.should_continue_web_transfer_task(task_id):
                return False
            remaining = deadline - loop.time()
            if remaining <= 0:
                return True
            await asyncio.sleep(min(remaining, 1.0))

    async def wait_for_telegram_flood(self, error, task_id: Optional[int] = None, action: str = 'request') -> None:
        amount = max(0, int(getattr(error, 'value', 0) or 0))
        jitter = random.uniform(0.5, 2.0) if amount > 0 else 0
        wait_seconds = amount + jitter
        message = f'Telegram flood wait during {action}: waiting {amount} seconds before retry.'
        console.log(message, style='#FF4689')
        log.warning(message)
        if self.transfer_store and task_id:
            self.transfer_store.add_event(task_id, message, level='warning')
        if not await self.wait_for_interruptible(wait_seconds, task_id=task_id):
            raise asyncio.CancelledError()


    def env_save_directory(
            self,
            message: pyrogram.types.Message,
            source_folder: Optional[str] = None
    ) -> str:
        save_directory = self.app.save_directory
        for placeholder in SaveDirectoryPrefix():
            if placeholder in save_directory:
                if placeholder == SaveDirectoryPrefix.CHAT_ID:
                    save_directory = save_directory.replace(
                        placeholder,
                        str(getattr(getattr(message, 'chat'), 'id', 'UNKNOWN_CHAT_ID'))
                    )
                if placeholder == SaveDirectoryPrefix.CHAT_NAME:
                    save_directory = save_directory.replace(
                        placeholder,
                        validate_title(str(getattr(getattr(message, 'chat'), 'full_name', 'UNKNOWN_CHAT_NAME')))
                    )
                if placeholder == SaveDirectoryPrefix.MIME_TYPE:
                    for dtype in DownloadType():
                        if getattr(message, dtype, None):
                            save_directory = save_directory.replace(
                                placeholder,
                                dtype
                            )
        if source_folder:
            save_directory = join_local_source_folder(save_directory, source_folder)
        return save_directory

    def get_final_save_directory(self, message, with_upload: Optional[dict] = None) -> str:
        source_folder = with_upload.get('source_folder') if isinstance(with_upload, dict) else None
        return self.env_save_directory(message, source_folder=source_folder)

    def get_final_file_path(self, message, file_name: str, with_upload: Optional[dict] = None) -> str:
        return os.path.join(self.get_final_save_directory(message, with_upload), file_name)

    def infer_target_profile(
            self,
            target_link: Optional[str],
            target_profile: Optional[str] = None
    ) -> Optional[str]:
        return target_profile or ('pikpak' if self.is_pikpak_target(target_link, target_profile) else None)

    def normalize_download_upload_meta(self, with_upload: dict) -> dict:
        task_with_upload = with_upload.copy()
        target_link = task_with_upload.get('link')
        profile = self.infer_target_profile(target_link, task_with_upload.get('target_profile'))
        task_with_upload['target_profile'] = profile
        task_with_upload.setdefault('file_name', None)
        task_with_upload['with_delete'] = (
            True
            if profile == 'pikpak'
            else task_with_upload.get('with_delete', self.gc.upload_delete)
        )
        task_with_upload.setdefault('send_as_media_group', False if profile == 'pikpak' else True)
        if profile == 'pikpak':
            task_with_upload.setdefault('on_file_ready', self.on_transfer_file_ready)
            task_with_upload.setdefault('status_callback', self.on_transfer_upload_status)
            task_with_upload.setdefault('progress_callback', self.on_transfer_upload_progress)
            task_with_upload.setdefault('skip_callback', self.on_transfer_item_skipped)
            task_with_upload.setdefault('failure_callback', self.on_transfer_item_failed)
        return task_with_upload

    async def prepare_download_upload_meta(self, with_upload: Optional[dict]) -> Optional[dict]:
        if not isinstance(with_upload, dict):
            return with_upload
        task_with_upload = self.normalize_download_upload_meta(with_upload)
        if '_window_release' not in task_with_upload:
            task_with_upload['_window_release'] = await self.download_upload_window.acquire()
        return task_with_upload

    @staticmethod
    def release_download_upload_window(with_upload: Optional[dict]) -> None:
        if not isinstance(with_upload, dict):
            return
        release = with_upload.get('_window_release')
        if callable(release):
            release()
            with_upload['_window_release'] = None

    async def reserve_transfer_local_storage(
            self,
            with_upload: Optional[dict],
            final_path: str,
            file_size: Optional[int]
    ) -> None:
        if not isinstance(with_upload, dict):
            return
        if with_upload.get('_local_storage_release') is not None:
            return
        guard = getattr(self, 'local_storage_guard', None)
        if not guard:
            return
        token = (
            with_upload.get('task_id'),
            with_upload.get('item_id'),
            with_upload.get('source_chat_id'),
            with_upload.get('message_id'),
            final_path
        )
        with_upload['_local_storage_token'] = token
        with_upload['_local_storage_release'] = await guard.acquire(
            token=token,
            path=final_path,
            size=file_size
        )

    def mark_transfer_local_storage_materialized(self, with_upload: Optional[dict]) -> None:
        if not isinstance(with_upload, dict):
            return
        guard = getattr(self, 'local_storage_guard', None)
        if guard and with_upload.get('_local_storage_token') is not None:
            guard.mark_materialized(with_upload.get('_local_storage_token'))

    @staticmethod
    def release_transfer_local_storage(with_upload: Optional[dict]) -> None:
        if not isinstance(with_upload, dict):
            return
        release = with_upload.get('_local_storage_release')
        if callable(release):
            release()
            with_upload['_local_storage_release'] = None
            with_upload['_local_storage_token'] = None

    def create_uploader(self) -> TelegramUploader:
        return TelegramUploader(upload_context=self)

    def ensure_uploader(self) -> TelegramUploader:
        if not self.uploader:
            self.uploader = self.create_uploader()
        return self.uploader

    def start_download_upload(
            self,
            with_upload: Optional[dict],
            message: pyrogram.types.Message,
            file_path: str
    ) -> bool:
        return self.transfer_engine.start_download_upload(with_upload, message, file_path)


    async def get_upload_link_from_bot(
            self,
            client: pyrogram.Client,
            message: pyrogram.types.Message,
            delete: bool = False,
            save_directory: str = None,
            recursion: bool = False,
            valid_link_cache: dict = None
    ):
        link_meta: Union[dict, None] = await self.bot.get_upload_link_from_bot(
            client=client,
            message=message,
            delete=delete,
            save_directory=save_directory,
            recursion=recursion,
            valid_link_cache=valid_link_cache
        )
        if link_meta is None:
            return None
        target_link: str = link_meta.get('target_link')
        valid_link_cache: dict = link_meta.get('valid_link_cache')
        upload_task = link_meta.get('upload_task')
        upload_task.with_delete = self.gc.upload_delete
        await self.uploader.create_upload_task(
            link=valid_link_cache.get(target_link, None) or target_link if valid_link_cache else target_link,
            upload_task=upload_task,
        )

    def refresh_transfer_task_counts(self, task_id: int) -> None:
        return self.transfer_engine.refresh_transfer_task_counts(task_id)

    def find_resumable_transfer_item(self, task_id: int, source_message_id: int, source_chat_id=None):
        return self.transfer_engine.find_resumable_transfer_item(
            task_id,
            source_message_id,
            source_chat_id=source_chat_id
        )

    def create_transfer_item_for_download(
            self,
            task_with_upload: Optional[dict],
            chat_id: Union[str, int],
            link: str,
            message: pyrogram.types.Message,
            media_type: str,
            file_name: str,
            final_path: str,
            file_size: int
    ) -> Optional[dict]:
        return self.transfer_engine.create_transfer_item_for_download(
            task_with_upload, chat_id, link, message,
            media_type, file_name, final_path, file_size
        )

    async def create_bot_transfer_progress(
            self,
            source_link: Optional[str],
            target_link: Optional[str],
            source_message_id: Optional[int],
            file_name: Optional[str] = None
    ) -> Optional[dict]:
        client = getattr(self, 'last_client', None)
        message = getattr(self, 'last_message', None)
        if not all([client, message, getattr(message, 'from_user', None)]):
            return None
        chat_id = message.from_user.id
        progress = {
            'client': client,
            'chat_id': chat_id,
            'source_message_id': source_message_id,
            'source_link': source_link,
            'target_link': target_link,
            'file_name': file_name,
            'min_interval': 8,
            'last_update_at': 0,
            'last_text': None
        }
        text = self.build_bot_transfer_progress_text(progress, phase='pending')
        try:
            sent = await client.send_message(
                chat_id=chat_id,
                reply_parameters=ReplyParameters(message_id=message.id),
                link_preview_options=LINK_PREVIEW_OPTIONS,
                text=text
            )
            progress['message_id'] = sent.id
            progress['last_text'] = text
            progress['last_update_at'] = datetime.datetime.now(datetime.UTC).timestamp()
            return progress
        except Exception as e:
            log.warning(f'无法创建监听转存进度消息,{_t(KeyWord.REASON)}:"{e}"')
            return None

    def build_transfer_upload_meta(
            self,
            task: dict,
            source_link: str = None,
            media_type: str = None,
            range_message_id: Optional[int] = None,
            source_folder: Optional[str] = None,
    ) -> dict:
        source_link = source_link or task.get('source_link')
        return self.build_download_upload_meta(
            target_link=task.get('target_link'),
            target_profile=task.get('target_profile'),
            source_link=source_link,
            source_folder=source_folder or archive_source_folder(
                fallback_link=source_link,
                post_message_id=range_message_id,
                archive_by_author=bool(task.get('archive_by_author')),
                archive_title_source=normalize_archive_title_source(
                    task.get('archive_title_source')
                ),
            ),
            task_id=task.get('id'),
            media_type=media_type,
            range_message_id=range_message_id,
            archive_by_author=bool(task.get('archive_by_author')),
            archive_title_source=normalize_archive_title_source(
                task.get('archive_title_source')
            ),
        )


    def telegram_upload_size_limit_error(self, file_size: int) -> Optional[str]:
        return self.transfer_engine.telegram_upload_size_limit_error(file_size)

    def get_download_upload_size_limit_error(
            self,
            task_with_upload: Optional[dict],
            file_size: int
    ) -> Optional[str]:
        return self.transfer_engine.get_download_upload_size_limit_error(task_with_upload, file_size)

    def skip_download_before_transfer_upload(
            self,
            link: str,
            file_name: str,
            format_file_size: str,
            valid_dtype: str,
            task_with_upload: Optional[dict],
            message,
            file_size: int,
            error_message: str
    ) -> None:
        self.transfer_engine.skip_download_before_transfer_upload(
            link, file_name, format_file_size, valid_dtype,
            task_with_upload, message, file_size, error_message
        )

    def notify_bot_transfer_upload_precheck_skipped(
            self,
            task_with_upload: Optional[dict],
            file_name: str,
            file_size: int,
            error_message: str
    ) -> None:
        self.transfer_engine.notify_bot_transfer_upload_precheck_skipped(
            task_with_upload, file_name, file_size, error_message
        )

    async def forward_messages_with_flood_retry(self, *args, **kwargs):
        return await self._ensure_live_transfer().forward_messages_with_flood_retry(*args, **kwargs)

    @property
    def pikpak_target(self):
        return self._require_pikpak_manager()

    async def wait_for_pikpak_ingest_confirmation(
            self,
            target_chat_id,
            forwarded_message=None,
            timeout_seconds: float = 15,
            poll_interval: float = 3
    ) -> bool:
        return await self._require_pikpak_manager().wait_for_pikpak_ingest_confirmation(
            target_chat_id=target_chat_id,
            forwarded_message=forwarded_message,
            timeout_seconds=timeout_seconds,
            poll_interval=poll_interval
        )

    def is_pikpak_target(self, target_link: Optional[str], target_profile: Optional[str] = None) -> bool:
        return PikpakIntegrationManager.is_pikpak_target(target_link, target_profile)

    def archive_pikpak_item(self, *args, **kwargs):
        return self._require_pikpak_manager().archive_pikpak_item(*args, **kwargs)

    def complete_forwarded_pikpak_item(self, *args, **kwargs) -> bool:
        return self._require_pikpak_manager().complete_forwarded_pikpak_item(*args, **kwargs)

    def skip_empty_transfer_source_message(self, *args, **kwargs) -> int:
        return self._require_pikpak_manager().skip_empty_transfer_source_message(*args, **kwargs)

    def get_task_target_size_limit_error(self, task: dict, message) -> Optional[dict]:
        return self._require_pikpak_manager().get_task_target_size_limit_error(task, message)

    def get_message_media_target_limit_meta(self, message, post_message_id=None) -> Optional[dict]:
        return self._require_pikpak_manager().get_message_media_target_limit_meta(
            message,
            post_message_id=post_message_id,
        )

    def get_message_media_archive_filename(self, message, post_message_id=None) -> Optional[str]:
        return PikpakIntegrationManager.get_message_media_archive_filename(
            message,
            post_message_id=post_message_id,
        )

    def forwarded_message_has_identity(self, forwarded_message) -> bool:
        return PikpakIntegrationManager.forwarded_message_has_identity(forwarded_message)

    def is_pikpak_ingest_success_message(self, message) -> bool:
        return PikpakIntegrationManager.is_pikpak_ingest_success_message(message)

    def is_pikpak_ingest_failure_message(self, message) -> bool:
        return PikpakIntegrationManager.is_pikpak_ingest_failure_message(message)

    def fail_transfer_item(self, task_id: int, item_id: int, message: str) -> None:
        return self._require_pikpak_manager().fail_transfer_item(task_id, item_id, message)

    def get_deep_link_resolver(self):
        if getattr(self, '_deep_link_resolver', None) is None:
            from module.transfer.deep_link import DeepLinkResolver
            self._deep_link_resolver = DeepLinkResolver()
        return self._deep_link_resolver

    def skip_transfer_item_for_target_limit(
            self,
            task: dict,
            message,
            source_link: str,
            origin_chat_id,
            limit_error: dict,
            range_message_id=None,
    ) -> int:
        return self.transfer_engine.skip_transfer_item_for_target_limit(
            task,
            message,
            source_link,
            origin_chat_id,
            limit_error,
            range_message_id=range_message_id,
        )

    @staticmethod
    def transfer_single_link(source_link: str) -> str:
        return TransferEngine.transfer_single_link(source_link)

    async def create_web_transfer_fallback_download(self, *args, **kwargs) -> None:
        return await self._ensure_transfer_runner().create_web_transfer_fallback_download(*args, **kwargs)

    async def transfer_message_to_web_target(self, *args, **kwargs) -> bool:
        return await self._ensure_transfer_runner().transfer_message_to_web_target(*args, **kwargs)

    async def transfer_web_discussion_replies_to_target(self, *args, **kwargs) -> tuple[int, int]:
        return await self._ensure_transfer_runner().transfer_web_discussion_replies_to_target(*args, **kwargs)

    async def get_web_transfer_single_message(self, source_link: str):
        return await self._ensure_transfer_runner().get_web_transfer_single_message(source_link)

    async def get_web_transfer_range_message(self, chat_id, message_id: int, task_id: int):
        return await self._ensure_transfer_runner().get_web_transfer_range_message(chat_id, message_id, task_id)

    async def parse_web_transfer_link(self, client, link: str) -> dict:
        return await parse_link(client=client, link=link)

    def skip_missing_web_transfer_range_message(
            self,
            task: dict,
            origin_chat_id,
            source_link: str,
            message_id: int
    ) -> None:
        wm = getattr(self, 'web_task_manager', None)
        if wm is not None:
            return wm.skip_missing_web_transfer_range_message(
                task, origin_chat_id, source_link, message_id
            )
        self.transfer_engine.skip_missing_web_transfer_range_message(
            task, origin_chat_id, source_link, message_id
        )

    async def process_web_transfer_task(self, task_id: int) -> None:
        return await self._ensure_transfer_runner().process_task(task_id)

    async def retry_watch_inline_task(self, task_id: int) -> None:
        store = self.transfer_store
        if not store:
            return
        task = store.get_task(int(task_id))
        if not task:
            return
        from module.transfer.watch_inline import is_watch_inline_task
        if not is_watch_inline_task(task):
            return
        store.update_task(
            int(task_id),
            status=TransferStatus.RUNNING,
            error_message='',
            finished=False,
            assignment_completed=True,
        )
        store.add_event(int(task_id), 'Watch inline download retry requested.')
        runner = self._ensure_transfer_runner()
        pending_items = [
            item for item in store.list_items(int(task_id))
            if item.get('status') in (TransferStatus.PENDING, TransferStatus.RUNNING)
        ]
        if pending_items:
            for item in pending_items:
                try:
                    await runner.resume_transfer_item_download(task=task, item=item)
                except Exception as e:
                    log.error(
                        f'Watch inline retry failed: task={task_id}, item={item.get("id")}, reason="{e}"',
                        exc_info=True,
                    )
                    store.add_event(
                        int(task_id),
                        f'Watch inline retry failed: {item.get("file_name") or item.get("id")}: {e}',
                        level='error',
                        item_id=item.get('id'),
                    )
            return
        source_link = task.get('source_link')
        target_link = task.get('target_link')
        if not source_link or not target_link:
            store.update_task(
                int(task_id),
                status=TransferStatus.FAILURE,
                error_message='Missing source or target link for watch inline retry.',
                finished=True,
            )
            return
        upload_meta = self.build_download_upload_meta(
            target_link=target_link,
            source_link=source_link,
            source_folder=archive_source_folder(
                fallback_link=source_link,
                archive_by_author=bool(task.get('archive_by_author')),
                archive_title_source=normalize_archive_title_source(
                    task.get('archive_title_source')
                ),
            ),
            archive_by_author=bool(task.get('archive_by_author')),
            archive_title_source=normalize_archive_title_source(
                task.get('archive_title_source')
            ),
        )
        upload_meta['task_id'] = int(task_id)
        await self.create_download_task(
            message_ids=source_link,
            retry=None,
            single_link=True,
            with_upload=upload_meta,
            diy_download_type=[_ for _ in DownloadType()],
        )


    def _record_watch_event(self, watch_id, origin_chat_id, message_id, target_chat_id, target_link, status, message):
        try:
            ts = getattr(self, 'transfer_store', None)
            if ts:
                ts.add_live_watch_event(
                    watch_id=watch_id,
                    source_chat_id=str(origin_chat_id),
                    source_message_id=int(message_id),
                    target_chat_id=str(target_chat_id),
                    target_link=str(target_link),
                    status=status,
                    message=message
                )
        except Exception as e:
            log.debug(f'记录实时监听事件失败(watch_id={watch_id}, status={status}): {e}')

    def _watch_forward_media_label(self, message, media_group=None) -> str:
        if media_group:
            return '媒体组'
        dtype = next((_ for _ in DownloadType() if getattr(message, _, None)), None)
        if dtype is None and getattr(message, 'text', None):
            return '文本'
        labels = {
            'video': '视频',
            'photo': '图片',
            'document': '文件',
            'audio': '音频',
            'voice': '语音',
            'animation': '动图',
            'video_note': '视频留言',
        }
        return labels.get(dtype, '消息')

    def _forward_success_event_message(self, message, media_group=None) -> str:
        return f'转发成功：{self._watch_forward_media_label(message, media_group)}'

    def _message_chain_context(
            self,
            message: pyrogram.types.Message,
            watch_id: Optional[str] = None
    ) -> tuple[str, str, int]:
        origin_chat_id = str(getattr(getattr(message, 'chat', None), 'id', ''))
        message_id = int(getattr(message, 'id', 0) or 0)
        trace_id = SystemLogTracer.make_trace_id(watch_id, origin_chat_id, message_id)
        return trace_id, origin_chat_id, message_id

    def _log_system_chain(self, **kwargs) -> None:
        tracer = getattr(self, 'system_log', None)
        if tracer is not None:
            tracer.log(**kwargs)

    async def _run_pikpak_archive_after_forward(self, *args, **kwargs):
        return await self._ensure_live_transfer()._run_pikpak_archive_after_forward(*args, **kwargs)

    async def forward(self, *args, **kwargs):
        return await self._ensure_live_transfer().forward(*args, **kwargs)

    async def get_forward_link_from_bot(
            self, client: pyrogram.Client,
            message: pyrogram.types.Message
    ) -> Union[dict, None]:
        meta: Union[dict, None] = await self.bot.get_forward_link_from_bot(client, message)
        if meta is None:
            return None
        self.bot.last_client = client
        self.bot.last_message = message
        origin_link: str = meta.get('origin_link')
        target_link: str = meta.get('target_link')
        start_id: int = meta.get('message_range')[0]
        end_id: int = meta.get('message_range')[1]
        include_comment: bool = bool(meta.get('include_comment'))
        last_message: Union[pyrogram.types.Message, None] = None
        loading = '🚛消息转发中,请稍候...'
        try:
            origin_meta: Union[dict, None] = await parse_link(
                client=self.app.client,
                link=origin_link
            )
            target_meta: Union[dict, None] = await parse_link(
                client=self.app.client,
                link=target_link
            )
            if not all([origin_meta, target_meta]):
                raise Exception('Invalid origin_link or target_link.')
            origin_chat_id = origin_meta.get('chat_id')
            target_chat_id = target_meta.get('chat_id')
            origin_chat: Union[pyrogram.types.Chat, None] = await get_chat_with_notify(
                user_client=self.app.client,
                bot_client=client,
                bot_message=message,
                chat_id=origin_chat_id,
                error_msg=f'⬇️⬇️⬇️原始频道不存在⬇️⬇️⬇️\n{origin_link}'
            )
            target_chat: Union[pyrogram.types.Chat, None] = await get_chat_with_notify(
                user_client=self.app.client,
                bot_client=client,
                bot_message=message,
                chat_id=target_chat_id,
                error_msg=f'⬇️⬇️⬇️目标频道不存在⬇️⬇️⬇️\n{target_link}'
            )
            if not all([origin_chat, target_chat]):
                return None
            my_id = await get_my_id(client)
            if target_chat.id == my_id:
                await client.send_message(
                    chat_id=message.from_user.id,
                    text='⚠️⚠️⚠️无法转发到此机器人⚠️⚠️⚠️',
                    reply_parameters=ReplyParameters(message_id=message.id),
                )
                return None
            record_id: list = []
            last_message = await client.send_message(
                chat_id=message.from_user.id,
                reply_parameters=ReplyParameters(message_id=message.id),
                link_preview_options=LINK_PREVIEW_OPTIONS,
                text=loading
            )
            async for i in self.app.client.get_chat_history(
                    chat_id=origin_chat.id,
                    offset_id=start_id,
                    max_id=end_id,
                    reverse=True
            ):
                try:
                    message_id = i.id
                    await self.forward(
                        client=client,
                        message=i,
                        message_id=message_id,
                        origin_chat_id=origin_chat_id,
                        target_chat_id=target_chat_id,
                        target_link=target_link,
                        download_upload=include_comment,
                        done_notice=False
                    )
                    if include_comment:
                        await self.forward_discussion_replies(
                            client=client,
                            source_chat_id=origin_chat_id,
                            source_message_id=message_id,
                            target_chat_id=target_chat_id,
                            target_link=target_link,
                            done_notice=False
                        )
                    record_id.append(message_id)
                except (ChatForwardsRestricted_400, ChatForwardsRestricted_406):
                    # TODO 存在内容保护限制时，文本类型的消息无需下载，而是直接send_message。
                    # TODO 存在内容保护限制时，下载后上传的消息转发时无法过滤类型。
                    self.cd.data = {
                        'origin_link': origin_link,
                        'target_link': target_link,
                        'start_id': start_id,
                        'end_id': end_id
                    }
                    channel = '@' + origin_chat.username if isinstance(
                        getattr(origin_chat, 'username'),
                        str) else ''
                    if not self.gc.download_upload:
                        await client.send_message(
                            chat_id=message.from_user.id,
                            text=f'⚠️⚠️⚠️无法转发⚠️⚠️⚠️\n`{origin_link}`\n{channel}存在内容保护限制。',
                            parse_mode=ParseMode.MARKDOWN,
                            reply_parameters=ReplyParameters(message_id=message.id),
                            reply_markup=KeyboardButton.restrict_forward_button()
                        )
                        return None
                    await client.send_message(
                        chat_id=message.from_user.id,
                        text=f'`{origin_link}`\n{channel}存在内容保护限制(已自动使用下载后上传)。\n⚠️通过`/forward`命令发送的下载后上传的消息,无法按照`[转发设置]`过滤类型。',
                        parse_mode=ParseMode.MARKDOWN,
                        reply_parameters=ReplyParameters(message_id=message.id)
                    )
                    self.last_message.text = f'/download {origin_link} {start_id} {end_id}'
                    await self.get_download_link_from_bot(
                        client=self.last_client,
                        message=self.last_message,
                        with_upload=self.build_download_upload_meta(
                            target_link=target_link,
                            source_link=origin_link,
                            source_folder=archive_source_folder(fallback_link=origin_link),
                        )
                    )
                    break
                except Exception as e:
                    log.warning(
                        f'{_t(KeyWord.CHANNEL)}:"{origin_chat_id}",{_t(KeyWord.MESSAGE_ID)}:"{i.id}"'
                        f' -> '
                        f'{_t(KeyWord.CHANNEL)}:"{target_chat_id}",'
                        f'{_t(KeyWord.STATUS)}:{_t(KeyWord.FORWARD_FAILURE)},'
                        f'{_t(KeyWord.REASON)}:"{e}"')
                    await asyncio.create_task(
                        self.done_notice(
                            f'"{origin_chat_id}",{_t(KeyWord.MESSAGE_ID)}:{i.id}'
                            f' ➡️ '
                            f'"{target_chat_id}",{_t(KeyWord.FORWARD_FAILURE)}。'
                            f'\n(具体原因请前往终端查看报错信息)'
                        )
                    )
            else:
                if not record_id:
                    last_message = await self.safe_edit_message(
                        client=client,
                        message=message,
                        last_message_id=last_message.id,
                        text=safe_message(f'😅😅😅没有找到任何有效的消息😅😅😅')
                    )
                    return None
                invalid_id: list = []
                for i in range(start_id, end_id + 1):
                    if i not in record_id:
                        invalid_id.append(i)
                if invalid_id:
                    last_message = await self.safe_edit_message(
                        client=client,
                        message=message,
                        last_message_id=last_message.id,
                        text=safe_message(BotMessage.INVALID)
                    )
                    invalid_chat = await format_chat_link(
                        link=origin_link,
                        client=self.app.client,
                        topic=origin_chat.is_forum
                    )
                    invalid_chat = invalid_chat if invalid_chat else 'Your Saved Messages'
                    invalid_text = '\n'.join(f'{invalid_chat}/{i}' for i in invalid_id)
                    await safe_delete_message(last_message) if len(invalid_text) >= 3969 else None
                    last_message = await self.safe_edit_message(
                        client=client,
                        message=message,
                        last_message_id=last_message.id,
                        text=safe_message(f'{last_message.text}\n{invalid_text}')
                    )
                direct_url: str = await format_chat_link(
                    link=target_link,
                    client=self.app.client,
                    topic=target_chat.is_forum
                )
                last_message = await self.safe_edit_message(
                    client=client,
                    message=message,
                    last_message_id=last_message.id,
                    text=safe_message(
                        f'{last_message.text.strip(loading)}\n🌟🌟🌟转发任务已完成🌟🌟🌟\n(若设置了转发过滤规则,请前往终端查看转发记录,此处不做展示)'),
                    reply_markup=InlineKeyboardMarkup(
                        [
                            [
                                InlineKeyboardButton(
                                    BotButton.CLICK_VIEW,
                                    url=direct_url
                                )
                            ]
                        ]
                    ) if direct_url else None
                )
        except AttributeError as e:
            log.exception(f'转发时遇到错误,{_t(KeyWord.REASON)}:"{e}"')
            await client.send_message(
                chat_id=message.from_user.id,
                reply_parameters=ReplyParameters(message_id=message.id),
                text='⬇️⬇️⬇️出错了⬇️⬇️⬇️\n(具体原因请前往终端查看报错信息)'
            )
        except (ValueError, KeyError, UsernameInvalid, ChatWriteForbidden):
            msg: str = ''
            if any('/c' in link for link in (origin_link, target_link)):
                msg = '(私密频道或话题频道必须让当前账号加入转发频道,并且目标频道需有上传文件的权限)'
            await client.send_message(
                chat_id=message.from_user.id,
                reply_parameters=ReplyParameters(message_id=message.id),
                text='❌❌❌没有找到有效链接❌❌❌\n' + msg
            )
        except Exception as e:
            log.exception(f'转发时遇到错误,{_t(KeyWord.REASON)}:"{e}"')
            await client.send_message(
                chat_id=message.from_user.id,
                reply_parameters=ReplyParameters(message_id=message.id),
                text='⬇️⬇️⬇️出错了⬇️⬇️⬇️\n(具体原因请前往终端查看报错信息)'
            )
        finally:
            if last_message and getattr(last_message, 'text', '') == loading:
                await safe_delete_message(last_message)

    async def cancel_listen(self, *args, **kwargs):
        return await self._ensure_live_transfer().cancel_listen(*args, **kwargs)

    async def on_listen(self, *args, **kwargs):
        return await self._ensure_live_transfer().on_listen(*args, **kwargs)

    async def listen_download(self, *args, **kwargs):
        return await self._ensure_live_transfer().listen_download(*args, **kwargs)

    def check_type(self, message: pyrogram.types.Message, media_types_override=None):
        te = getattr(self, 'transfer_engine', None)
        if te is not None:
            try:
                return te.check_type(message, media_types_override=media_types_override)
            except Exception:
                pass
        from module.core.media_types import resolve_allowed_media_types
        from module.core.message_filter_factory import build_runtime_message_filter
        mf = getattr(getattr(self, 'gc', None), 'message_filter', None) or {}
        allowed = resolve_allowed_media_types(
            mf.get('media_types') if isinstance(mf, dict) else None,
            media_types_override,
        )
        return build_runtime_message_filter({'media_types': allowed}).should_pass_media_type(message)

    def runtime_message_filter(self, media_types_override=None):
        te = getattr(self, 'transfer_engine', None)
        if te is not None and hasattr(te, 'runtime_message_filter'):
            return te.runtime_message_filter(media_types_override)
        from module.core.message_filter_factory import build_runtime_message_filter
        return build_runtime_message_filter(
            getattr(getattr(self, 'gc', None), 'message_filter', None),
            media_types_override,
        )

    def skip_transfer_item_for_media_type(self, *args, **kwargs):
        te = getattr(self, 'transfer_engine', None)
        if te is not None:
            return te.skip_transfer_item_for_media_type(*args, **kwargs)
        raise RuntimeError('transfer_engine unavailable')

    def _watch_media_types_override(self, watch_id):
        if not watch_id:
            return None
        store = getattr(self, 'transfer_store', None)
        if store is None:
            return None
        getter = getattr(store, 'get_live_transfer_watch', None)
        if not callable(getter):
            return None
        watch = getter(watch_id)
        if not isinstance(watch, dict):
            return None
        return watch.get('media_types')

    def _watch_archive_by_author(self, watch_id) -> bool:
        if not watch_id:
            return False
        store = getattr(self, 'transfer_store', None)
        if store is None:
            return False
        getter = getattr(store, 'get_live_transfer_watch', None)
        if not callable(getter):
            return False
        watch = getter(watch_id)
        if not isinstance(watch, dict):
            return False
        return bool(watch.get('archive_by_author'))

    def _watch_archive_title_source(self, watch_id):
        from module.domain.archive_naming.source_folders import ARCHIVE_TITLE_SOURCE_AUTO
        if not watch_id:
            return ARCHIVE_TITLE_SOURCE_AUTO
        store = getattr(self, 'transfer_store', None)
        if store is None:
            return ARCHIVE_TITLE_SOURCE_AUTO
        getter = getattr(store, 'get_live_transfer_watch', None)
        if not callable(getter):
            return ARCHIVE_TITLE_SOURCE_AUTO
        watch = getter(watch_id)
        if not isinstance(watch, dict):
            return ARCHIVE_TITLE_SOURCE_AUTO
        return normalize_archive_title_source(watch.get('archive_title_source'))

    async def forward_discussion_replies(self, *args, **kwargs):
        return await self._ensure_live_transfer().forward_discussion_replies(*args, **kwargs)

    async def listen_forward(self, *args, **kwargs):
        return await self._ensure_live_transfer().listen_forward(*args, **kwargs)

    async def handle_forwarded_media(
            self,
            user_client: pyrogram.Client,
            user_message: pyrogram.types.Message
    ):
        chat_id = user_message.from_user.id
        message_id = user_message.id
        last_message = await self.bot.send_message(
            chat_id=chat_id,
            text=f'🔄正在处理转发内容`{message_id}`...'
        )
        try:
            task = await self.create_download_task(
                message_ids=user_message,
                diy_download_type=[_ for _ in DownloadType()],
                single_link=True
            )
            if task.get('status') == DownloadStatus.DOWNLOADING:
                await last_message.edit_text(text=f'✅已创建下载任务`{message_id}`。')
            else:
                error_msg = task.get('e_code', {}).get('error_msg', '未知错误。')
                await last_message.edit_text(text=f'❌❌❌无法创建下载任务`{message_id}`❌❌❌\n{error_msg}')
        except Exception as e:
            log.error(f'获取原始消息失败,{_t(KeyWord.REASON)}:"{e}"')
            await last_message.edit_text(text=f'❌❌❌无法创建下载任务`{message_id}`❌❌❌\n{e}')

    async def resume_download(
            self,
            message: pyrogram.types.Message,
            file_name: str,
            progress: Callable = None,
            progress_args: tuple = (),
            chunk_size: int = 1024 * 1024,
            compare_size: Union[int, None] = None,  # 不为None时,将通过大小比对判断是否为完整文件。
            progress_timeout_seconds: Optional[float] = 120,
            max_stall_retries: int = 3,
            transfer_task_id: Optional[int] = None,
            download_type: Optional[str] = None
    ) -> str:
        if transfer_task_id and not self.should_continue_web_transfer_task(int(transfer_task_id)):
            raise asyncio.CancelledError()
        temp_path = f'{file_name}.temp'
        if os.path.exists(file_name) and compare_size:
            local_file_size: int = get_file_size(file_path=file_name)
            if compare_file_size(a_size=local_file_size, b_size=compare_size):
                console.log(
                    f'{_t(KeyWord.DOWNLOAD_TASK)}'
                    f'{_t(KeyWord.RESUME)}:"{file_name}",'
                    f'{_t(KeyWord.STATUS)}:{_t(KeyWord.ALREADY_EXIST)}')
                return file_name
            else:
                result: str = safe_replace(origin_file=file_name, overwrite_file=temp_path).get('e_code')
                log.warning(result) if result is not None else None
                log.warning(
                    f'不完整的文件"{file_name}",'
                    f'更改文件名作为缓存:[{file_name}]({get_file_size(file_name)}) -> [{temp_path}]({compare_size})。')
        if os.path.exists(temp_path) and compare_size:
            local_file_size: int = get_file_size(file_path=temp_path)
            if compare_file_size(a_size=local_file_size, b_size=compare_size):
                console.log(
                    f'{_t(KeyWord.DOWNLOAD_TASK)}'
                    f'{_t(KeyWord.RESUME)}:"{temp_path}",'
                    f'{_t(KeyWord.STATUS)}:{_t(KeyWord.ALREADY_EXIST)}')
                result: str = safe_replace(origin_file=temp_path, overwrite_file=file_name).get('e_code')
                log.warning(result) if result is not None else None
                return file_name
            elif local_file_size > compare_size:
                safe_delete(temp_path)
                log.warning(
                    f'错误的缓存文件"{temp_path}",'
                    f'已清除({_t(KeyWord.ERROR_SIZE)}:{local_file_size} > {_t(KeyWord.ACTUAL_SIZE)}:{compare_size})。')
        downloaded = os.path.getsize(temp_path) if os.path.exists(temp_path) else 0  # 获取已下载的字节数。
        if downloaded > 0:
            safe_downloaded = (downloaded // chunk_size) * chunk_size
            if safe_downloaded != downloaded:
                with open(file=temp_path, mode='r+b') as cache_file:
                    cache_file.truncate(safe_downloaded)
                log.warning(
                    f'缓存文件"{temp_path}"大小未对齐,'
                    f'已截断到安全断点:{downloaded} -> {safe_downloaded}。'
                )
                downloaded = safe_downloaded
        if downloaded == 0:
            mode = 'wb'
        else:
            mode = 'r+b'
            console.log(
                f'{_t(KeyWord.DOWNLOAD_TASK)}'
                f'{_t(KeyWord.RESUME)}:"{file_name}",'
                f'{_t(KeyWord.ERROR_SIZE)}:{MetaData.suitable_units_display(downloaded)}。')
        with open(file=temp_path, mode=mode) as f:
            skip_chunks: int = downloaded // chunk_size  # 计算要跳过的块数。
            f.seek(downloaded)
            stall_retries = 0

            def _align_resume_position() -> int:
                nonlocal downloaded, skip_chunks
                aligned = (downloaded // chunk_size) * chunk_size
                if aligned != downloaded:
                    f.truncate(aligned)
                    downloaded = aligned
                skip_chunks = downloaded // chunk_size
                f.seek(downloaded)
                return skip_chunks

            while True:
                stream = None
                try:
                    if download_type is not None:
                        try:
                            stream = self.app.client.stream_media(
                                message=message,
                                offset=skip_chunks,
                                download_type=download_type,
                            )
                        except TypeError:
                            stream = self.app.client.stream_media(message=message, offset=skip_chunks)
                    else:
                        stream = self.app.client.stream_media(message=message, offset=skip_chunks)
                    while True:
                        if transfer_task_id and not self.should_continue_web_transfer_task(int(transfer_task_id)):
                            raise asyncio.CancelledError()
                        progress_meta = progress_args[-1] if progress_args else None
                        active_item_id = (
                            progress_meta.get('item_id')
                            if isinstance(progress_meta, dict)
                            else None
                        )
                        continue_item = getattr(self, 'should_continue_web_transfer_item', None)
                        if (
                                active_item_id
                                and callable(continue_item)
                                and not continue_item(int(active_item_id))
                        ):
                            raise asyncio.CancelledError()
                        if progress_timeout_seconds and progress_timeout_seconds > 0:
                            chunk = await asyncio.wait_for(
                                anext(stream),
                                timeout=float(progress_timeout_seconds)
                            )
                        else:
                            chunk = await anext(stream)
                        f.write(chunk)
                        downloaded += len(chunk)
                        stall_retries = 0
                        if callable(progress):
                            progress(downloaded, *progress_args)
                    break
                except StopAsyncIteration:
                    break
                except asyncio.TimeoutError:
                    stall_retries += 1
                    log.warning(
                        f'下载流超过{progress_timeout_seconds}秒无进展,'
                        f'正在重建连接继续断点续传:{stall_retries}/{max_stall_retries}。'
                    )
                    with_upload = progress_args[-1] if progress_args else None
                    item_id = with_upload.get('item_id') if isinstance(with_upload, dict) else None
                    if item_id:
                        store = getattr(self, 'transfer_store', None)
                        if store:
                            store.update_item_progress(
                                item_id=int(item_id),
                                phase='downloading',
                                download_current=downloaded,
                                download_total=int(compare_size or 0),
                                download_speed_bps=0
                            )
                        tracker = getattr(self, 'progress_tracker', None)
                        samples = getattr(tracker, '_speed_samples', None) if tracker else None
                        if isinstance(samples, dict):
                            samples.pop(('download', int(item_id)), None)
                    if stall_retries > max_stall_retries:
                        break
                    _align_resume_position()
                    await asyncio.sleep(min(stall_retries, 5))
                except FileReferenceExpired as e:
                    log.warning(
                        f'文件引用已过期,正在重新获取消息以刷新引用,{_t(KeyWord.REASON)}:"{e}"')
                    chat_id = getattr(getattr(message, 'chat', None), 'id', None)
                    message_id = getattr(message, 'id', None)
                    if not chat_id or not message_id:
                        log.error(f'文件引用过期且缺少源消息定位信息,无法刷新引用,{_t(KeyWord.REASON)}:"{e}"')
                        break
                    try:
                        refreshed = await self.app.client.get_messages(chat_id=chat_id, message_ids=message_id)
                        if not refreshed or getattr(refreshed, 'empty', False) or getattr(refreshed, 'chat', None) is None:
                            log.error(
                                f'重新获取消息为空或消息已失效,无法刷新文件引用,'
                                f'chat_id:{chat_id},message_id:{message_id}。'
                            )
                            break
                        message = refreshed
                        _align_resume_position()
                    except Exception as refresh_error:
                        log.error(f'重新获取消息失败,{_t(KeyWord.REASON)}:"{refresh_error}"')
                        break
                except (FloodWait, FloodPremiumWait) as e:
                    amount = e.value
                    console.log(
                        f'[{self.app.client.name}]下载请求频繁,要求等待{amount}秒后继续运行。',
                        style='#FF4689'
                    )
                    await asyncio.sleep(amount)
                finally:
                    close_stream = getattr(stream, 'aclose', None)
                    if callable(close_stream):
                        try:
                            await close_stream()
                        except Exception:
                            pass
        if compare_size is None or compare_file_size(a_size=downloaded, b_size=compare_size):
            result: str = safe_replace(origin_file=temp_path, overwrite_file=file_name).get('e_code')
            log.warning(result) if result is not None else None
            log.info(
                f'"{temp_path}"下载完成,更改文件名:[{temp_path}]({get_file_size(temp_path)}) -> [{file_name}]({compare_size})')
        return file_name

    def get_media_meta(self, message: pyrogram.types.Message, dtype) -> Dict[str, Union[int, str]]:
        return self.transfer_engine.get_media_meta(message, dtype)

    @staticmethod
    def get_download_message_title(message: pyrogram.types.Message) -> Optional[str]:
        from module.domain.archive_naming.source_folders import extract_message_body_title

        return extract_message_body_title(message)

    @staticmethod
    def inherit_media_group_title(
            messages: Union[list, None],
            *,
            propagate_to=None,
            archive_title_source: str = 'auto',
    ) -> None:
        """Copy the best album title onto every group member.

        ``get_media_group()`` often returns fresh Message objects that are not
        the update handler's ``message``. Pass that trigger via ``propagate_to``
        so Keyword Blacklist / archive naming see the same Source Post title.
        """
        if not isinstance(messages, list):
            return
        from module.domain.archive_naming.source_folders import pick_best_message_title

        title = pick_best_message_title(
            messages,
            archive_title_source=archive_title_source,
        )
        if not title:
            return
        targets = list(messages)
        if propagate_to is None:
            extras = []
        elif isinstance(propagate_to, (list, tuple)):
            extras = list(propagate_to)
        else:
            extras = [propagate_to]
        for extra in extras:
            if extra is None:
                continue
            # Identity check: Message/SimpleNamespace equality is by value, not id().
            if any(extra is existing for existing in targets):
                continue
            targets.append(extra)
        for message in targets:
            try:
                setattr(message, '_trmd_source_title', title)
            except Exception:
                pass

    async def __add_task(
            self,
            chat_id: Union[str, int],
            link_type: str,
            link: str,
            message: Union[pyrogram.types.Message, list],
            retry: dict,
            with_upload: Optional[dict] = None,
            diy_download_type: Optional[list] = None
    ) -> None:
        retry_count = retry.get('count')
        retry_id = retry.get('id')
        if isinstance(message, list):
            album_title_source = normalize_archive_title_source(
                with_upload.get('archive_title_source') if isinstance(with_upload, dict) else None
            )
            self.inherit_media_group_title(
                message,
                archive_title_source=album_title_source,
            )
            if isinstance(with_upload, dict):
                shared_folder = with_upload.get('source_folder') or archive_source_folder_for_messages(
                    message,
                    fallback_chat_id=chat_id,
                    fallback_link=link,
                    archive_by_author=bool(with_upload.get('archive_by_author')),
                    archive_title_source=album_title_source,
                )
                with_upload = dict(with_upload)
                with_upload['source_folder'] = shared_folder
                if with_upload.get('range_message_id') is None:
                    with_upload['range_message_id'] = media_group_post_message_id(message)
            for _message in message:
                transfer_task_id = None
                if isinstance(with_upload, dict) and with_upload.get('task_id') is not None:
                    transfer_task_id = int(with_upload.get('task_id'))
                    if not self.should_start_next_web_transfer_item(transfer_task_id):
                        break
                    chat = getattr(_message, 'chat', None)
                    member_id = getattr(_message, 'id', None)
                    if (
                        self.transfer_store
                        and member_id is not None
                        and self.transfer_store.is_source_message_terminal(
                            transfer_task_id,
                            int(member_id),
                            getattr(chat, 'id', None),
                        )
                    ):
                        continue
                if retry_count != 0:
                    if _message.id == retry_id:
                        await self.__add_task(chat_id, link_type, link, _message, retry, with_upload, diy_download_type)
                        break
                else:
                    await self.__add_task(chat_id, link_type, link, _message, retry, with_upload, diy_download_type)
        else:
            _task = None
            download_type = self.app.download_type if diy_download_type is None else diy_download_type
            if getattr(message, 'live_photo', None) is not None:
                valid_dtype = resolve_message_media_dtype(message, dict.fromkeys(download_type, True))
            else:
                valid_dtype = next((dtype for dtype in DownloadType() if getattr(message, dtype, None)), None)
            if valid_dtype in download_type:
                # 如果是匹配到的消息类型就创建任务。
                console.log(
                    f'{_t(KeyWord.DOWNLOAD_TASK)}'
                    f'{_t(KeyWord.CHANNEL)}:"{chat_id}",'  # 频道名。
                    f'{_t(KeyWord.LINK)}:"{link}",'  # 链接。
                    f'{_t(KeyWord.LINK_TYPE)}:{_t(link_type)}。'  # 链接类型。
                )
                while self.app.current_task_num >= self.app.max_download_task:  # v1.0.7 增加下载任务数限制。
                    await self.event.wait()
                    self.event.clear()
                file_id, temp_file_path, sever_file_size, file_name, save_directory, format_file_size = \
                    self.get_media_meta(
                        message=message,
                        dtype=valid_dtype).values()
                task_with_upload = await self.prepare_download_upload_meta(with_upload)
                if (
                        isinstance(task_with_upload, dict)
                        and self.transfer_store
                        and task_with_upload.get('task_id') is not None
                        and task_with_upload.get('item_id') is None
                        and getattr(message, 'id', None) is not None
                        and self.transfer_store.is_source_message_terminal(
                            int(task_with_upload.get('task_id')),
                            int(message.id),
                            getattr(getattr(message, 'chat', None), 'id', chat_id),
                        )
                ):
                    self.release_download_upload_window(task_with_upload)
                    return None
                task_with_upload = self.create_transfer_item_for_download(
                    task_with_upload=task_with_upload,
                    chat_id=chat_id,
                    link=link,
                    message=message,
                    media_type=valid_dtype,
                    file_name=file_name,
                    final_path=save_directory,
                    file_size=sever_file_size
                )
                if isinstance(task_with_upload, dict) and task_with_upload.get('_skip_download'):
                    self.release_download_upload_window(task_with_upload)
                    return None
                if isinstance(task_with_upload, dict) and task_with_upload.get('source_folder'):
                    save_directory = self.get_final_file_path(message, file_name, task_with_upload)
                if isinstance(task_with_upload, dict):
                    task_with_upload['temp_path'] = temp_file_path
                    item_id_for_temp = task_with_upload.get('item_id')
                    if self.transfer_store and item_id_for_temp:
                        self.transfer_store.update_item(
                            int(item_id_for_temp),
                            local_path=save_directory,
                            temp_path=temp_file_path
                        )
                limit_error = self.get_download_upload_size_limit_error(task_with_upload, sever_file_size)
                if limit_error:
                    self.skip_download_before_transfer_upload(
                        link=link,
                        file_name=file_name,
                        format_file_size=format_file_size,
                        valid_dtype=valid_dtype,
                        task_with_upload=task_with_upload,
                        message=message,
                        file_size=sever_file_size,
                        error_message=limit_error
                    )
                    return None
                retry['id'] = file_id
                if is_file_duplicate(
                        save_directory=save_directory,
                        sever_file_size=sever_file_size
                ):  # 检测是否存在。
                    self.download_complete_callback(
                        sever_file_size=sever_file_size,
                        temp_file_path=temp_file_path,
                        link=link,
                        message=message,
                        file_name=file_name,
                        retry_count=retry_count,
                        file_id=file_id,
                        format_file_size=format_file_size,
                        task_id=None,
                        with_upload=task_with_upload,
                        diy_download_type=diy_download_type,
                        _future=save_directory
                    )
                elif self.try_reuse_transfer_download_record(
                        task_with_upload=task_with_upload,
                        message=message,
                        expected_size=sever_file_size
                ):
                    DownloadTask.COMPLETE_LINK.add(link)
                    if isinstance(task_with_upload, dict) and task_with_upload.get('task_id'):
                        self.refresh_transfer_task_counts(int(task_with_upload.get('task_id')))
                else:
                    await self.reserve_transfer_local_storage(
                        with_upload=task_with_upload,
                        final_path=save_directory,
                        file_size=sever_file_size
                    )
                    console.log(
                        f'{_t(KeyWord.DOWNLOAD_TASK)}'
                        f'{_t(KeyWord.FILE)}:"{file_name}",'
                        f'{_t(KeyWord.SIZE)}:{format_file_size},'
                        f'{_t(KeyWord.TYPE)}:{_t(self.app.get_file_type(message, file_name, DownloadStatus.DOWNLOADING))},'
                        f'{_t(KeyWord.STATUS)}:{_t(DownloadStatus.DOWNLOADING)}。'
                    )
                    task_id = self.pb.progress.add_task(
                        description='📥',
                        filename=truncate_display_filename(file_name),
                        info=f'0.00B/{format_file_size}',
                        total=sever_file_size
                    )
                    _task = self.loop.create_task(
                        self.resume_download(
                            message=message,
                            file_name=temp_file_path,
                            progress=self.transfer_download_progress,
                            progress_args=(
                                sever_file_size,
                                self.pb.progress,
                                task_id,
                                task_with_upload
                            ),
                            compare_size=sever_file_size,
                            transfer_task_id=(
                                int(task_with_upload.get('task_id'))
                                if isinstance(task_with_upload, dict) and task_with_upload.get('task_id') is not None
                                else None
                            ),
                            download_type=valid_dtype
                        )
                    )
                    self._register_transfer_download_task(task_with_upload, _task)
                    _task.add_done_callback(
                        partial(
                            self._unregister_transfer_download_task,
                            task_with_upload
                        )
                    )
                    _task.add_done_callback(
                        partial(
                            self.download_complete_callback,
                            sever_file_size,
                            temp_file_path,
                            link,
                            message,
                            file_name,
                            retry_count,
                            file_id,
                            format_file_size,
                            task_id,
                            task_with_upload,
                            diy_download_type
                        )
                    )
                    MetaData.print_current_task_num(
                        prompt=_t(KeyWord.CURRENT_DOWNLOAD_TASK),
                        num=self.app.current_task_num
                    )
            else:
                _error = '不支持或被忽略的类型(已取消)。'
                if isinstance(with_upload, dict):
                    with_upload['message_id'] = getattr(message, 'id', None)
                    with_upload['media_type'] = valid_dtype
                    callback = with_upload.get('skip_callback')
                    if callable(callback):
                        callback(with_upload, _error)
                    self.release_transfer_local_storage(with_upload)
                try:
                    _, __, ___, file_name, ____, format_file_size = self.get_media_meta(
                        message=message,
                        dtype=valid_dtype
                    ).values()
                    if file_name:
                        console.log(
                            f'{_t(KeyWord.DOWNLOAD_TASK)}'
                            f'{_t(KeyWord.FILE)}:"{file_name}",'
                            f'{_t(KeyWord.SIZE)}:{format_file_size},'
                            f'{_t(KeyWord.TYPE)}:{_t(self.app.get_file_type(message, file_name, DownloadStatus.SKIP))},'
                            f'{_t(KeyWord.STATUS)}:{_t(DownloadStatus.SKIP)}。'
                        )
                        DownloadTask.set_error(link=link, key=file_name, value=_error.replace('。', ''))
                    else:
                        raise Exception('不支持或被忽略的类型。')
                except Exception as _:
                    DownloadTask.set_error(link=link, value=_error.replace('。', ''))
                    console.log(
                        f'{_t(KeyWord.DOWNLOAD_TASK)}'
                        f'{_t(KeyWord.CHANNEL)}:"{chat_id}",'  # 频道名。
                        f'{_t(KeyWord.LINK)}:"{link}",'  # 链接。
                        f'{_t(KeyWord.LINK_TYPE)}:{_error}'  # 链接类型。
                    )
            self.queue.put_nowait(_task) if _task else None

    def __check_download_finish(
            self,
            message: pyrogram.types.Message,
            sever_file_size: int,
            temp_file_path: str,
            save_directory: str,
            with_move: bool = True
    ) -> bool:
        return self.transfer_engine.__check_download_finish(
            message, sever_file_size, temp_file_path, save_directory, with_move
        )

    @DownloadTask.on_complete
    def download_complete_callback(
            self,
            sever_file_size,
            temp_file_path,
            link,
            message,
            file_name,
            retry_count,
            file_id,
            format_file_size,
            task_id,
            with_upload,
            diy_download_type,
            _future
    ):
        return self.transfer_engine.download_complete_callback(
            sever_file_size, temp_file_path, link, message, file_name,
            retry_count, file_id, format_file_size, task_id,
            with_upload, diy_download_type, _future
        )


    @DownloadTask.on_create_task
    async def create_download_task(
            self,
            message_ids: Union[pyrogram.types.Message, str],
            retry: Union[dict, None] = None,
            single_link: bool = False,
            with_upload: Union[dict, None] = None,
            diy_download_type: Optional[list] = None
    ) -> dict:
        retry = retry if retry else {'id': -1, 'count': 0}
        if with_upload and diy_download_type is None:
            diy_download_type = list(DownloadType())
        try:
            if isinstance(message_ids, pyrogram.types.Message):
                chat_id = message_ids.chat.id
                meta: dict = {
                    'link_type': LinkType.SINGLE,
                    'chat_id': chat_id,
                    'message': message_ids,
                    'member_num': 1
                }
                link = message_ids.link if message_ids.link else message_ids.id
            else:
                meta: dict = await get_message_by_link(
                    client=self.app.client,
                    link=message_ids,
                    single_link=single_link
                )
                link = message_ids

            link_type, chat_id, message, member_num = meta.values()
            DownloadTask.set(link, 'link_type', link_type)
            DownloadTask.set(link, 'member_num', member_num)
            await self.__add_task(chat_id, link_type, link, message, retry, with_upload, diy_download_type)
            return {
                'chat_id': chat_id,
                'member_num': member_num,
                'link_type': link_type,
                'status': DownloadStatus.DOWNLOADING,
                'e_code': None
            }
        except UnicodeEncodeError as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '频道标题存在特殊字符,请移步终端下载'
                }
            }
        except MsgIdInvalid as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '消息不存在,可能已删除'
                }
            }
        except UsernameInvalid as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '频道用户名无效,该链接的频道用户名可能已更改或频道已解散'
                }
            }
        except ChannelInvalid as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '频道可能为私密频道或话题频道,请让当前账号加入该频道后再重试'
                }
            }
        except ChannelPrivate_400 as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '频道可能为私密频道或话题频道,当前账号可能已不在该频道,请让当前账号加入该频道后再重试'
                }
            }
        except ChannelPrivate_406 as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '频道为私密频道,无法访问'
                }
            }
        except BotMethodInvalid as e:
            res: bool = safe_delete(file_p_d=os.path.join(self.app.DIRECTORY_NAME, 'sessions'))
            error_msg: str = '已删除旧会话文件' if res else '请手动删除软件目录下的sessions文件夹'
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg':
                        '检测到使用了「bot_token」方式登录了主账号的行为,'
                        f'{error_msg},重启软件以「手机号码」方式重新登录'
                }
            }
        except ValueError as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg': '没有找到有效链接'
                }
            }
        except UsernameNotOccupied as e:
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e), 'error_msg': '频道不存在'
                }
            }
        except Exception as e:
            log.exception(e)
            return {
                'chat_id': None,
                'member_num': 0,
                'link_type': None,
                'status': DownloadStatus.FAILURE,
                'e_code': {
                    'all_member': str(e),
                    'error_msg': '未收录到的错误'
                }
            }

    def _process_links(self, link: Union[str, list]) -> Union[set, None]:
        return self.transfer_engine._process_links(link)

    def _retry_call(self, notice, _future):
        self.transfer_engine._retry_call(notice, _future)

    async def __ensure_client_authorized(self) -> None:
        """确保 Telegram Client 已登录；模仿 pyrogram.Client.start() 的完整流程。"""
        if self.app.client is None:
            if not self.app.has_telegram_api_credentials():
                raise RuntimeError('缺少 api_id / api_hash，无法登录 Telegram。')
            self.app.rebuild_client()
        if self.web_ui_auth:
            # WebUI 模式
            is_authorized = await self.app.client.connect()
            if not is_authorized:
                user = await self.app.client.authorize_webui(self.web_ui_auth)
                self.web_ui_auth.set_done(f'{user.first_name} {user.last_name or ""}'.strip())
                console.log(f'[#B1DB74]登录成功: {user.first_name}[/#B1DB74]')
            else:
                try:
                    self.app.client.me = await self.app.client.get_me()
                    await self.app.client.initialize()
                    self.web_ui_auth.set_done('')
                    return
                except (SessionRevoked, AuthKeyUnregistered, SessionExpired, Unauthorized):
                    log.warning('会话已过期，请在 WebUI 中重新登录。')
                except Exception as e:
                    log.error(f'验证会话时出错: {e}')
                await self.app.client.disconnect()
                await self.app.client.connect()
                user = await self.app.client.authorize_webui(self.web_ui_auth)
                self.web_ui_auth.set_done(f'{user.first_name} {user.last_name or ""}'.strip())
                console.log(f'[#B1DB74]登录成功: {user.first_name}[/#B1DB74]')
            # 登录后初始化（等价于 pyrogram.Client.start() 中的 self.me + initialize）
            self.app.client.me = await self.app.client.get_me()
            await self.app.client.initialize()
        else:
            # CLI 模式
            self.start_web_ui()
            await self.app.client.start(use_qr=False)

    async def _await_web_setup_and_authorize(self) -> None:
        """Wait for First-run API credentials, then authorize via WebUI."""
        event = getattr(self, '_api_credentials_event', None)
        while not self.app.has_telegram_api_credentials():
            if event is None:
                await asyncio.sleep(0.5)
                continue
            await event.wait()
            event.clear()
        # Rebuild so proxy/api changes from setup take effect.
        if self.app.client is not None:
            try:
                if self.app.client.is_connected:
                    await self.app.client.disconnect()
            except Exception:
                pass
        self.app.rebuild_client()
        await self.__ensure_client_authorized()

    async def __download_media_from_links(self) -> None:
        if PARSE_ARGS.web is not None:
            self.start_web_ui(with_auth_provider=True, defer_runtime_recovery=True)
            await self._await_web_setup_and_authorize()
            self.recover_web_runtime()
        else:
            await self.__ensure_client_authorized()
        self.my_id = await get_my_id(self.app.client)
        await self.restore_live_transfer_watches()
        self.pb.progress.start()  # v1.1.8修复登录输入手机号不显示文本问题。
        self.is_running = True
        self.running_log.add(self.is_running)
        if self.app.bot_token is not None:
            result = await self.start_bot(
                self.app,
                self.app.client,
                pyrogram.Client(
                    name=self.BOT_NAME,
                    api_hash=self.app.api_hash,
                    api_id=self.app.api_id,
                    bot_token=self.app.bot_token,
                    workdir=self.app.work_directory,
                    proxy=self.app.proxy if self.app.enable_proxy else None,
                    sleep_threshold=SLEEP_THRESHOLD
                )
            )
            console.log(result, style='#B1DB74' if self.is_bot_running else '#FF4689')
            if self.is_bot_running:
                self.uploader = TelegramUploader(upload_context=self)
                self.cd = CallbackData()
                if self.gc.upload_delete:
                    console.log(
                        f'在使用转发(/forward)、监听转发(/listen_forward)、上传(/upload)、递归上传(/upload_r)时:\n'
                        f'当检测到"受限转发"时,自动采用"下载后上传"的方式,并在完成后删除本地文件。\n'
                        f'如需关闭,前往机器人[帮助页面]->[设置]->[上传设置]进行修改。\n',
                        style='#FF4689'
                    )
        if self.web_ui and not self.uploader:
            self.uploader = TelegramUploader(upload_context=self)
        links: Union[set, None] = self._process_links(link=self.app.links)
        # 将初始任务添加到队列中。
        [await self.loop.create_task(self.create_download_task(message_ids=link, retry=None)) for link in
         sorted(links)] if links else None
        # 处理队列中的任务与机器人事件。
        while not self.queue.empty() or self.is_bot_running or self.web_ui:
            self.maybe_run_scheduled_media_cleanup()
            await self.process_web_task_queue()
            if self.queue.empty():
                await asyncio.sleep(0.5)
                continue
            result = await self.queue.get()
            try:
                await result
            except PermissionError as e:
                log.error(
                    '临时文件无法移动至下载路径:\n'
                    '1.可能存在使用网络路径、挂载硬盘行为(本软件不支持);\n'
                    '2.可能存在多开软件时,同时操作同一文件或目录导致冲突;\n'
                    '3.由于软件设计缺陷,没有考虑到不同频道文件名相同的情况(若调整将会导致部分用户更新后重复下载已有文件),当保存路径下文件过多时,可能恰巧存在相同文件名的文件,导致相同文件名无法正常移动,故请定期整理归档下载链接与保存路径下的文件。'
                    f'{_t(KeyWord.REASON)}:"{e}"')
        # 等待所有任务完成。
        await self.queue.join()
        await self.app.client.stop() if self.app.client.is_connected else None

    def _safe_stop_clients(self) -> None:
        """退出/异常时安全关闭已连接客户端，避免 session SQLite 留下锁文件。"""
        clients = []
        bot = getattr(self, 'bot', None)
        if bot is not None and bot.bot is not None:
            clients.append(bot.bot)
        app = getattr(self, 'app', None)
        app_client = getattr(app, 'client', None) if app is not None else None
        if app_client is not None:
            clients.append(app_client)

        seen = set()
        loop = getattr(self, 'loop', None)
        for client in clients:
            if id(client) in seen:
                continue
            seen.add(id(client))
            is_connected = getattr(client, 'is_connected', False)
            stop_fn = getattr(client, 'stop', None)
            if not is_connected or not callable(stop_fn):
                continue
            try:
                if loop is not None and not loop.is_closed() and not loop.is_running():
                    loop.run_until_complete(asyncio.wait_for(stop_fn(), timeout=5.0))
                elif loop is not None and loop.is_running():
                    asyncio.run_coroutine_threadsafe(stop_fn(), loop).result(timeout=5.0)
                else:
                    asyncio.run(asyncio.wait_for(stop_fn(), timeout=5.0))
            except Exception as e:
                log.debug(f'关闭 Telegram 客户端时出错: {e}')

    def run(self) -> None:
        record_error: bool = False
        try:
            MetaData.print_helper()
            MetaData.print_meta()
            self.app.print_env_table(self.app)
            self.app.print_config_table(self.app)
            self.loop.run_until_complete(self.__download_media_from_links())
        except KeyError as e:
            record_error: bool = True
            if str(e) == '0':
                log.error('「网络」或「代理问题」,在确保当前网络连接正常情况下检查:\n「VPN」是否可用,「软件代理」是否配置正确。')
                console.print(Issues.PROXY_NOT_CONFIGURED)
                raise SystemExit(1)
            log.exception(f'运行出错,{_t(KeyWord.REASON)}:"{e}"')
        except BadMsgNotification as e:
            record_error: bool = True
            if str(e) in (str(BadMsgNotification(16)), str(BadMsgNotification(17))):
                console.print(Issues.SYSTEM_TIME_NOT_SYNCHRONIZED)
                raise SystemExit(1)
            log.exception(f'运行出错,{_t(KeyWord.REASON)}:"{e}"')
        except (SessionRevoked, AuthKeyUnregistered, SessionExpired, Unauthorized) as e:
            log.error(f'登录时遇到错误,{_t(KeyWord.REASON)}:"{e}"')
            res: bool = safe_delete(file_p_d=os.path.join(self.app.DIRECTORY_NAME, 'sessions'))
            record_error: bool = True
            if res:
                log.warning('账号已失效,已删除旧会话文件,请重启软件。')
            else:
                log.error('账号已失效,请手动删除软件目录下的sessions文件夹后重启软件。')
        except (ConnectionError, TimeoutError) as e:
            record_error: bool = True
            if not self.app.enable_proxy:
                log.error(f'网络连接失败,请尝试配置代理,{_t(KeyWord.REASON)}:"{e}"')
                console.print(Issues.PROXY_NOT_CONFIGURED)
            else:
                log.error(f'网络连接失败,请检查VPN是否可用,{_t(KeyWord.REASON)}:"{e}"')
        except AttributeError as e:
            record_error: bool = True
            log.error(
                f'运行时缺少必要属性,请检查版本/接线后重启,'
                f'{_t(KeyWord.REASON)}:"{e}"'
            )
        except KeyboardInterrupt:
            console.log('⌨️ 用户键盘中断。')
        except OperationalError as e:
            record_error: bool = True
            log.error(
                f'检测到多开软件时,由于在上一个实例中「下载完成」后窗口没有被关闭的行为,请在关闭后重试,{_t(KeyWord.REASON)}:"{e}"')
        except Exception as e:
            record_error: bool = True
            log.exception(msg=f'运行出错,{_t(KeyWord.REASON)}:"{e}"')
        finally:
            self.is_running = False
            self.pb.progress.stop()
            self._safe_stop_clients()
            if not record_error:
                self.app.print_link_table(
                    link_info=DownloadTask.LINK_INFO,
                    export=self.gc.get_config('export_table').get('link')
                )
                self.app.print_count_table(
                    export=self.gc.get_config('export_table').get('count')
                )
                self.app.print_upload_table(
                    upload_tasks=UploadTask.TASKS,
                    export=self.gc.get_config('export_table').get('upload')
                )
                self.app.process_shutdown(60) if len(self.running_log) == 2 else None  # v1.2.8如果并未打开客户端执行任何下载,则不执行关机。
            self.app.ctrl_c()


__all__ = ['TelegramRestrictedMediaDownloader']

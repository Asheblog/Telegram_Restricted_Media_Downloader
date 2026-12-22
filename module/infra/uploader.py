# coding=UTF-8
# Author:Gentlesprite
# Software:PyCharm
# Time:2025/9/6 23:00
# File:uploader.py
import os
import hashlib
import asyncio
import inspect
import random

from functools import partial
from typing import (
    List,
    Dict,
    Union,
    Callable
)

import pyrogram
from pyrogram import raw, utils
from pyrogram.errors import FloodWait, FloodPremiumWait
from pyrogram.errors.exceptions import (
    FilePartMissing,
    FilePartLengthInvalid,
    ChatAdminRequired,
    PhotoInvalidDimensions,
    PhotoSaveFileInvalid
)
from pyrogram.errors.exceptions.bad_request_400 import ChannelPrivate as ChannelPrivate_400
from pyrogram.errors.exceptions.not_acceptable_406 import ChannelPrivate as ChannelPrivate_406
from pymediainfo import MediaInfo

from module.utils.diagnostics import default_diagnostic
from module.utils.language import _t
from module.ports import IUploadContext

from module.domain.transfer_state.models import UploadTask
from module.domain.transfer_state.registry import transfer_registry
from module.utils.path_tool import get_mime_from_extension

from module.utils.stdio import (
    MetaData,
    ProgressBar
)
from module.utils.path_tool import (
    split_path,
    safe_delete
)
from module.core.target_profiles import (
    target_profile_limit,
    target_profile_size_error
)
from module.core.enums import (
    KeyWord,
    UploadStatus
)
from module.utils.util import (
    parse_link,
    truncate_display_filename,
    get_chat_with_notify,
    is_allow_upload
)


class TelegramUploader:
    FILE_PART_MISSING_REPAIR_RETRIES = 5
    PART_UPLOAD_DELAY: float = 0.1
    UPLOAD_PART_SLEEP_THRESHOLD: int = 60

    def __init__(
            self,
            upload_context: IUploadContext
    ):
        self.app = upload_context.app
        self.client: pyrogram.Client = self.app.client
        self.loop: asyncio.AbstractEventLoop = upload_context.loop
        self.event: asyncio.Event = asyncio.Event()
        self.pb: ProgressBar = upload_context.pb
        self.is_premium: bool = bool(getattr(getattr(self.client, 'me', None), 'is_premium', False))
        self.current_task_num: int = 0
        self._max_upload_task_override: int | None = None
        self.max_upload_retries: int = self.app.max_upload_retries
        self.upload_context = upload_context
        self.upload_queue: asyncio.Queue = asyncio.Queue()
        self.valid_link_cache = {}
        self._save_file_lock: asyncio.Lock = asyncio.Lock()
        transfer_registry.notify = upload_context.done_notice
        transfer_registry.loop = upload_context.loop
        transfer_registry.directory_name = os.path.join(
            transfer_registry.directory_name or UploadTask.DIRECTORY_NAME,
            str(upload_context.my_id)
        )
        asyncio.create_task(self.send_media_worker())

    @property
    def max_upload_task(self) -> int:
        override = getattr(self, '_max_upload_task_override', None)
        if override is not None:
            return max(1, int(override))
        return max(1, int(getattr(self.app, 'max_upload_task', 1) or 1))

    @max_upload_task.setter
    def max_upload_task(self, value: int) -> None:
        self._max_upload_task_override = max(1, int(value)) if value is not None else None

    @property
    def diagnostic(self):
        return getattr(self.upload_context, 'diagnostic', None) or default_diagnostic

    @staticmethod
    def file_part_missing_value(error: FilePartMissing) -> int:
        try:
            return max(0, int(getattr(error, 'value')))
        except (TypeError, ValueError):
            return 0

    def file_part_missing_repair_retries(self) -> int:
        return max(1, int(getattr(self, 'FILE_PART_MISSING_REPAIR_RETRIES', 5) or 5))

    async def _invoke_upload_file_part(self, upload_task: UploadTask, file_part: int) -> None:
        part_size = UploadTask.PART_SIZE
        with open(upload_task.file_path, 'rb') as file:
            file.seek(part_size * file_part)
            chunk = file.read(part_size)
        if not chunk:
            raise ValueError(f'上传分片为空:{file_part}')

        if upload_task.file_size > 10 * 1024 * 1024:
            rpc = raw.functions.upload.SaveBigFilePart(
                file_id=upload_task.file_id,
                file_part=file_part,
                file_total_parts=upload_task.file_total_parts,
                bytes=chunk
            )
        else:
            rpc = raw.functions.upload.SaveFilePart(
                file_id=upload_task.file_id,
                file_part=file_part,
                bytes=chunk
            )
        storage = getattr(self.client, 'storage', None)
        get_session = getattr(self.client, 'get_session', None)
        if storage is not None and callable(getattr(storage, 'dc_id', None)) and callable(get_session):
            session = await get_session(await storage.dc_id(), is_media=True)
            await session.invoke(rpc, sleep_threshold=self.UPLOAD_PART_SLEEP_THRESHOLD)
            return
        await self.client.invoke(rpc)

    async def upload_file_part(self, upload_task: UploadTask, file_part: int) -> None:
        while True:
            try:
                async with self._save_file_lock:
                    await self._invoke_upload_file_part(upload_task, file_part)
                return
            except (FloodWait, FloodPremiumWait) as flood_error:
                await self.wait_for_telegram_flood(
                    flood_error,
                    upload_task,
                    action='upload file part'
                )

    async def wait_for_telegram_flood(self, error, upload_task: UploadTask, action: str) -> None:
        task_id = (getattr(upload_task, 'transfer_meta', {}) or {}).get('task_id')
        upload_context = getattr(self, 'upload_context', None)
        waiter = getattr(upload_context, 'wait_for_telegram_flood', None)
        if callable(waiter):
            await waiter(error, task_id=task_id, action=action)
            return
        amount = max(0, int(getattr(error, 'value', 0) or 0))
        jitter = random.uniform(0.5, 2.0) if amount > 0 else 0
        message = f'Telegram flood wait during {action}: waiting {amount} seconds before retry.'
        self.diagnostic.console_log(message, style='#FF4689')
        self.diagnostic.warning(message)
        if not await self._wait_for_interruptible(amount + jitter, task_id):
            raise asyncio.CancelledError()

    @staticmethod
    def _upload_task_matches_task_id(upload_task: UploadTask, task_id: int) -> bool:
        return int((getattr(upload_task, 'transfer_meta', {}) or {}).get('task_id') or 0) == int(task_id)

    def _should_continue_upload_for_task(
            self,
            task_id: int,
            item_id: int | None = None,
    ) -> bool:
        checker = getattr(self.upload_context, 'should_continue_web_transfer_task', None)
        if callable(checker) and not bool(checker(task_id)):
            return False
        if item_id is not None:
            item_checker = getattr(self.upload_context, 'should_continue_web_transfer_item', None)
            if callable(item_checker) and not bool(item_checker(int(item_id))):
                return False
        return True

    def _should_continue_upload_task(self, upload_task: UploadTask) -> bool:
        meta = getattr(upload_task, 'transfer_meta', {}) or {}
        task_id = meta.get('task_id')
        if not task_id:
            return True
        item_id = meta.get('item_id')
        return self._should_continue_upload_for_task(
            int(task_id),
            int(item_id) if item_id is not None else None,
        )

    async def _wait_for_interruptible(self, seconds: float, task_id: int = None) -> bool:
        if not task_id:
            await asyncio.sleep(max(0.0, float(seconds)))
            return True
        loop = self.loop
        deadline = loop.time() + max(0.0, float(seconds))
        while True:
            if not self._should_continue_upload_for_task(task_id):
                return False
            remaining = deadline - loop.time()
            if remaining <= 0:
                return True
            await asyncio.sleep(min(remaining, 1.0))

    def _skip_upload_task(self, upload_task: UploadTask, error_message: str, delete_file: bool = False) -> None:
        upload_task.error_msg = error_message
        upload_task._suppress_notice = True
        upload_task.status = UploadStatus.FAILURE
        self.release_transfer_local_storage(upload_task)
        upload_task.release_window()
        self.notify_transfer_status(upload_task)
        # 失败保留本地文件；delete_file 参数保留兼容，忽略。
        _ = delete_file

    def _transfer_upload_registry(self) -> dict[int, set]:
        return self.__dict__.setdefault('_transfer_upload_tasks', {})

    def _register_transfer_upload_task(self, upload_task: UploadTask, upload_async_task: asyncio.Task) -> None:
        task_id = (getattr(upload_task, 'transfer_meta', {}) or {}).get('task_id')
        if task_id is None or upload_async_task is None:
            return
        self._transfer_upload_registry().setdefault(int(task_id), set()).add(upload_async_task)

    def _unregister_transfer_upload_task(self, upload_task: UploadTask, upload_async_task: asyncio.Task) -> None:
        task_id = (getattr(upload_task, 'transfer_meta', {}) or {}).get('task_id')
        if task_id is None:
            return
        registry = self._transfer_upload_registry()
        tasks = registry.get(int(task_id))
        if not tasks:
            return
        tasks.discard(upload_async_task)
        if not tasks:
            registry.pop(int(task_id), None)

    def _pause_upload_task(self, upload_task: UploadTask) -> None:
        upload_task.release_window()
        meta = getattr(upload_task, 'transfer_meta', {}) or {}
        item_id = meta.get('item_id')
        task_id = meta.get('task_id')
        store = getattr(self.upload_context, 'transfer_store', None)
        if store and item_id:
            item = store.get_item(int(item_id)) or {}
            store.update_item_progress(
                item_id=int(item_id),
                phase='uploading',
                upload_current=int(item.get('upload_current') or 0),
                upload_total=int(item.get('upload_total') or upload_task.file_size or 0),
                upload_speed_bps=0
            )
        if store and task_id:
            store.add_event(
                int(task_id),
                f'Upload paused: {upload_task.file_name}',
                level='warning',
                item_id=int(item_id) if item_id else None
            )

    def pause_uploads_for_task(self, task_id: int) -> int:
        paused = self._drop_uploads_for_task_from_queue_on_pause(task_id)
        registry = self._transfer_upload_registry()
        async_tasks = list(registry.pop(int(task_id), set()))
        cancelled_async = False
        for async_task in async_tasks:
            if async_task and not async_task.done():
                async_task.cancel()
                cancelled_async = True
                paused += 1
        if not cancelled_async:
            paused += self._pause_active_upload_tasks_for_task(task_id)
        return paused

    def _drop_uploads_for_task_from_queue_on_pause(self, task_id: int) -> int:
        kept = []
        dropped = 0
        while True:
            try:
                item = self.upload_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            media, upload_task = item
            if self._upload_task_matches_task_id(upload_task, task_id):
                self._pause_upload_task(upload_task)
                dropped += 1
            else:
                kept.append(item)
            self.upload_queue.task_done()
        for item in kept:
            self.upload_queue.put_nowait(item)
        return dropped

    def _pause_active_upload_tasks_for_task(self, task_id: int) -> int:
        paused = 0
        for upload_task in list(UploadTask.TASKS):
            if not self._upload_task_matches_task_id(upload_task, task_id):
                continue
            if upload_task.status != UploadStatus.UPLOADING:
                continue
            self._pause_upload_task(upload_task)
            paused += 1
        return paused

    def cancel_uploads_for_task(self, task_id: int) -> int:
        cancelled = self._drop_uploads_for_task_from_queue(task_id)
        registry = self._transfer_upload_registry()
        async_tasks = list(registry.pop(int(task_id), set()))
        for async_task in async_tasks:
            if async_task and not async_task.done():
                async_task.cancel()
                cancelled += 1
        cancelled += self._cancel_active_uploads_for_task(task_id)
        return cancelled

    def _drop_uploads_for_task_from_queue(self, task_id: int) -> int:
        kept = []
        dropped = 0
        while True:
            try:
                item = self.upload_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            media, upload_task = item
            if self._upload_task_matches_task_id(upload_task, task_id):
                self._skip_upload_task(upload_task, 'Transfer task deleted')
                dropped += 1
            else:
                kept.append(item)
            self.upload_queue.task_done()
        for item in kept:
            self.upload_queue.put_nowait(item)
        return dropped

    def _cancel_active_uploads_for_task(self, task_id: int) -> int:
        cancelled = 0
        for upload_task in list(UploadTask.TASKS):
            if not self._upload_task_matches_task_id(upload_task, task_id):
                continue
            if upload_task.status in (UploadStatus.SUCCESS, UploadStatus.SENT, UploadStatus.FAILURE):
                continue
            self._skip_upload_task(upload_task, 'Transfer task deleted')
            cancelled += 1
        return cancelled

    @staticmethod
    def release_transfer_local_storage(upload_task: UploadTask) -> None:
        meta = getattr(upload_task, 'transfer_meta', {}) or {}
        release = meta.get('local_storage_release')
        if callable(release):
            release()
            meta['local_storage_release'] = None

    def fail_upload_before_worker(self, upload_task: UploadTask, error_message: str, delete_file: bool = True) -> None:
        upload_task.error_msg = error_message
        upload_task.status = UploadStatus.FAILURE
        self.release_transfer_local_storage(upload_task)
        upload_task.release_window()
        self.notify_transfer_status(upload_task)
        # 失败保留本地文件，便于重试；仅成功路径才按 with_delete 删除。
        _ = delete_file

    async def resume_upload(
            self,
            upload_task: UploadTask,
            progress: Callable = None,
            progress_args: tuple = ()
    ):
        missing_parts = upload_task.get_missing_parts()
        chat_id = upload_task.chat_id
        path = upload_task.file_path
        file_id = upload_task.file_id
        file_size: int = upload_task.file_size
        file_total_parts: int = upload_task.file_total_parts
        if not missing_parts:
            # 所有分片都已上传,准备发送消息。
            self.diagnostic.info(f'所有分片已上传完成,正在发送消息...')
        else:
            self.diagnostic.info(f'需要上传的分片:{len(missing_parts)}/{file_total_parts}')
        # 上传缺失的分片。
        for part_index in missing_parts:
            if not self._should_continue_upload_task(upload_task):
                raise asyncio.CancelledError()
            try:
                part_size = 512 * 1024
                await self.upload_file_part(upload_task, part_index)
                if self.PART_UPLOAD_DELAY > 0:
                    await asyncio.sleep(self.PART_UPLOAD_DELAY)
                # 更新上传记录。
                upload_task.update_file_part(part_index)
                # 调用进度回调。
                if progress:
                    current_size = min((part_index + 1) * part_size, file_size)
                    func = partial(
                        progress,
                        current_size,
                        file_size,
                        *progress_args
                    )

                    if inspect.iscoroutinefunction(progress):
                        await func()
                    else:
                        await self.loop.run_in_executor(self.client.executor, func)
                    self.notify_transfer_progress(upload_task, current_size, file_size)

            except Exception as e:
                self.diagnostic.error(
                    f'{_t(KeyWord.UPLOAD_FILE_PART)}:{part_index},'
                    f'{_t(KeyWord.STATUS)}:{_t(UploadStatus.FAILURE)},'
                    f'{_t(KeyWord.REASON)}:"{e}"'
                )
                raise  # 重新抛出异常,由重试机制处理。

        # 检查是否所有分片都上传完成。
        if len(upload_task.file_part) != file_total_parts:
            raise Exception(f'分片上传不完整:{len(upload_task.file_part)}/{file_total_parts}')

        is_big = file_size > 10 * 1024 * 1024
        if is_big:
            file = raw.types.InputFileBig(
                id=file_id,
                parts=file_total_parts,
                name=os.path.basename(path)
            )
        else:
            md5_hash = hashlib.md5()
            with open(path, 'rb') as f:
                for chunk in iter(lambda: f.read(8192), b''):
                    md5_hash.update(chunk)
            md5_sum = ''.join([hex(i)[2:].zfill(2) for i in md5_hash.digest()])

            file = raw.types.InputFile(
                id=file_id,
                parts=file_total_parts,
                name=os.path.basename(path),
                md5_checksum=md5_sum
            )

        file_path: Union[str, None] = getattr(file, 'name', '')
        if not file_path:
            file_path = str(path) if isinstance(path, str) else ''

        mime_type = self.client.guess_mime_type(file_path) or get_mime_from_extension(file_path)
        file_name = split_path(file_path).get('file_name', 'file')
        force_document = upload_task.transfer_meta.get('target_profile') == 'pikpak'

        if not force_document and file_path.lower().endswith(('.jpg', '.jpeg', '.png', '.gif', '.webp')):
            try:
                media = raw.types.InputMediaUploadedPhoto(
                    file=file,
                    spoiler=False
                )
                media = await self.client.invoke(
                    raw.functions.messages.UploadMedia(
                        peer=await self.client.resolve_peer(chat_id),
                        media=media
                    )
                )
                media = raw.types.InputMediaPhoto(
                    id=raw.types.InputPhoto(
                        id=media.photo.id,
                        access_hash=media.photo.access_hash,
                        file_reference=media.photo.file_reference
                    ),
                    spoiler=False
                )
            except (PhotoInvalidDimensions, PhotoSaveFileInvalid) as e:
                obj: str = ''
                if isinstance(e, PhotoInvalidDimensions):
                    obj: str = '尺寸'
                elif isinstance(e, PhotoSaveFileInvalid):
                    obj: str = '大小'
                p = f'[图片]:"{file_path}"因来自Telegram的{obj}限制,回退为文档格式进行上传,{_t(KeyWord.REASON)}:"{e}"'
                self.diagnostic.info(p)
                self.diagnostic.console_log(p, style='#FF4689')
                attributes = [raw.types.DocumentAttributeFilename(file_name=file_name)]
                media = await self.get_input_media_document(
                    chat_id=chat_id,
                    file=file,
                    attributes=attributes,
                    mime_type=mime_type
                )
        else:
            attributes = [raw.types.DocumentAttributeFilename(file_name=file_name)]
            if not force_document and file_path.lower().endswith(('.mp4', '.mov', '.avi', '.mkv')):
                video_meta: Union[dict, None] = self.get_video_info(path)
                if video_meta:
                    attributes.append(raw.types.DocumentAttributeVideo(
                        supports_streaming=True,
                        duration=video_meta.get('duration'),
                        w=video_meta.get('width'),
                        h=video_meta.get('height')
                    ))
                    self.diagnostic.info(f'视频"{file_path}"将以原本格式进行上传。')
                else:
                    p = f'[视频]:"{file_path}"获取视频元数据失败,回退为文档格式进行上传。'
                    self.diagnostic.info(p)
                    self.diagnostic.console_log(p, style='#FF4689')
            media = await self.get_input_media_document(
                chat_id=chat_id,
                file=file,
                attributes=attributes,
                mime_type=mime_type
            )
        self.upload_queue.put_nowait((media, upload_task))

    async def send_media_worker(self):
        # 在函数内部使用本地缓存。
        media_group_cache = {}  # media_group_id -> {message_id: media, ...}
        media_group_poll_tasks = {}  # media_group_id -> polling_task

        while self.upload_context.is_running or self.upload_context.is_bot_running or getattr(self.upload_context, 'web_ui', None):
            try:
                media, upload_task = await self.upload_queue.get()

                if not self._should_continue_upload_task(upload_task):
                    self._pause_upload_task(upload_task)
                    continue

                self.diagnostic.info(
                    f'[Upload Worker]获取到上传任务,'
                    f'chat_id={upload_task.chat_id}, '
                    f'is_media_group={upload_task.is_media_group}, '
                    f'message_id={upload_task.message_id}'
                )

                if upload_task.is_media_group and upload_task.send_as_media_group:
                    try:
                        media_group = await upload_task.get_media_group()
                        if not media_group:
                            self.diagnostic.info(f'[Upload Worker]警告:media_group为空。')
                            continue

                        media_group_id = media_group[0].media_group_id
                        if not media_group_id:
                            self.diagnostic.info(f'[Upload Worker]警告:media_group_id为空。')
                            # 如果不是媒体组，则作为单条消息发送。
                            await self.send_media(media, upload_task)
                            continue

                        chat_id = upload_task.chat_id
                        message_id = upload_task.message_id

                        if media_group_id not in media_group_cache:
                            # 使用字典来存储，键为message_id，值为InputSingleMedia。
                            media_group_cache[media_group_id] = {}

                        # 以message_id为键存储。
                        media_group_cache[media_group_id][message_id] = raw.types.InputSingleMedia(
                            media=media,
                            random_id=self.client.rnd_id(),
                            **await utils.parse_text_entities(
                                self.client,
                                text='',
                                parse_mode=None,
                                entities=None
                            )
                        )
                        prompt = f'[媒体组]:"{media_group_id}"已收集{len(media_group_cache[media_group_id])}个媒体,等待所有媒体上传完成。'
                        self.diagnostic.console_log(
                            f'{_t(KeyWord.UPLOAD_TASK)}{prompt}')
                        upload_task.prompt = prompt

                        # 如果该媒体组还没有轮询任务，启动一个。
                        if media_group_id not in media_group_poll_tasks:
                            # 获取media_group中所有需要上传的message_id。
                            message_ids = {m.id for m in media_group}
                            poll_task = asyncio.create_task(
                                self.send_media_group(
                                    chat_id=chat_id,
                                    media_group=media_group,
                                    media_group_id=media_group_id,
                                    message_ids=message_ids,
                                    media_group_cache=media_group_cache,
                                    media_group_poll_tasks=media_group_poll_tasks)
                            )
                            media_group_poll_tasks[media_group_id] = poll_task
                            self.diagnostic.info(
                                f'[Upload Worker]启动媒体组"{media_group_id}"的轮询任务,预期{len(message_ids)}个文件。')

                    except Exception as e:
                        self.diagnostic.info(f'[Upload Worker]处理媒体组时出错,回退到单条发送,{_t(KeyWord.REASON)}:"{e}"')
                        # 出错时回退到单条发送。
                        await self.send_media(media, upload_task)

                else:
                    await self.send_media(media, upload_task)

            except Exception as e:
                self.diagnostic.error(f'[Upload Worker]错误,{_t(KeyWord.REASON)}:"{e}"', exc_info=True)
            finally:
                self.upload_queue.task_done()

    async def send_media_group(
            self,
            chat_id: int,
            media_group: list,
            media_group_id: int,
            message_ids: set,
            media_group_cache: dict,
            media_group_poll_tasks: dict
    ):
        try:
            while self.upload_context.is_running or self.upload_context.is_bot_running or getattr(self.upload_context, 'web_ui', None):
                await asyncio.sleep(1)  # 每1秒检查一次。

                # 检查两个条件：
                # 1. 所有需要上传的文件都已创建UploadTask（没有文件还在下载中）。
                # 2. 没有待处理的媒体组任务。
                created_count = UploadTask.get_media_group_task_count(message_ids)
                no_pending = not UploadTask.has_pending_media_group_tasks()
                collected_count = len(media_group_cache.get(media_group_id, {}))

                self.diagnostic.debug(
                    f'[Upload Worker]发送媒体组"{media_group_id}"创建的任务数:{created_count},当前是否有任务:{not no_pending},媒体组收集的媒体数:{collected_count}。')
                if created_count == collected_count and no_pending:
                    # 所有需要上传的文件都已创建且没有待处理任务，发送已收集的媒体。
                    if media_group_id in media_group_cache:
                        # 按照原始message_id的顺序排序。
                        sorted_media_group = []
                        for message in media_group:
                            msg_id = message.id
                            # 只发送在message_ids中的（用户选择的范围）。
                            if msg_id in message_ids and msg_id in media_group_cache[media_group_id]:
                                sorted_media_group.append(media_group_cache[media_group_id][msg_id])

                        if sorted_media_group:
                            self.diagnostic.info(
                                f'[Upload Worker]发送媒体组"{media_group_id}",包含{len(sorted_media_group)}个媒体（共预期{len(message_ids)}个）。')
                            try:
                                file_part_missing_attempts = 0
                                while True:
                                    try:
                                        await self.client.invoke(
                                            raw.functions.messages.SendMultiMedia(
                                                peer=await self.client.resolve_peer(chat_id),
                                                multi_media=sorted_media_group
                                            ),
                                            sleep_threshold=60
                                        )
                                        break
                                    except FilePartMissing as e:
                                        file_part_missing_attempts += 1
                                        missing_part = self.file_part_missing_value(e)
                                        if file_part_missing_attempts > self.file_part_missing_repair_retries():
                                            raise
                                        self.diagnostic.warning(
                                            f'[Upload Worker] SendMultiMedia reported FILE_PART_X_MISSING part {missing_part}; '
                                            f're-uploading part for group "{media_group_id}" '
                                            f'({file_part_missing_attempts}/{self.file_part_missing_repair_retries()}).'
                                        )
                                        for task in UploadTask.TASKS:
                                            if task.message_id in message_ids and task.status in (UploadStatus.SUCCESS, UploadStatus.UPLOADING):
                                                await self.upload_file_part(task, missing_part)
                                    except (FloodWait, FloodPremiumWait) as flood_error:
                                        group_task = next(
                                            (
                                                task for task in UploadTask.TASKS
                                                if task.message_id in message_ids and task.status == UploadStatus.SUCCESS
                                            ),
                                            None
                                        )
                                        if group_task:
                                            await self.wait_for_telegram_flood(
                                                flood_error,
                                                group_task,
                                                action='send media group'
                                            )
                                        else:
                                            await asyncio.sleep(max(0, int(getattr(flood_error, 'value', 0) or 0)))
                                prompt = f'[媒体组]:"{media_group_id}"上传完成,包含{len(sorted_media_group)}个媒体。'
                                self.diagnostic.console_log(f'{_t(KeyWord.UPLOAD_TASK)}{prompt}')
                                # 将已发送的媒体组任务状态更新为SENT。
                                for task in UploadTask.TASKS:
                                    if task.message_id in message_ids and task.status == UploadStatus.SUCCESS:
                                        task.status = UploadStatus.SENT
                                        self.notify_transfer_status(task)
                                self.valid_link_cache = {k: v for k, v in self.valid_link_cache.items() if v != chat_id}
                            except Exception as send_error:
                                self.diagnostic.error(f'[Upload Worker]发送媒体组失败,{_t(KeyWord.REASON)}:"{send_error}"',
                                          exc_info=True)
                        else:
                            self.diagnostic.warning(f'[Upload Worker]发送媒体组"{media_group_id}"没有可发送的媒体。')

                    # 清理缓存和轮询任务。
                    if media_group_id in media_group_cache:
                        del media_group_cache[media_group_id]
                    if media_group_id in media_group_poll_tasks:
                        del media_group_poll_tasks[media_group_id]
                    break  # 轮询结束。
                else:
                    # 还有文件在下载中或还在上传，继续等待。
                    if created_count < len(message_ids):
                        self.diagnostic.debug(
                            f'[Upload Worker]发送媒体组"{media_group_id}"已创建{created_count}/{len(message_ids)}个任务，等待下载...')
        except asyncio.CancelledError:
            self.diagnostic.info(f'[Upload Worker]发送媒体组"{media_group_id}"轮询任务被取消。')
            if media_group_id in media_group_poll_tasks:
                del media_group_poll_tasks[media_group_id]
        except Exception as e:
            self.diagnostic.error(
                f'[Upload Worker]发送媒体组"{media_group_id}"轮询任务出错,{_t(KeyWord.REASON)}:"{e}"',
                exc_info=True
            )
            if media_group_id in media_group_cache:
                del media_group_cache[media_group_id]
            if media_group_id in media_group_poll_tasks:
                del media_group_poll_tasks[media_group_id]

    async def send_media(
            self,
            media: raw.types.InputMediaDocument,
            upload_task: UploadTask
    ):
        """发送单条媒体消息，遇到 FilePartMissing 时重传缺失分片后重试。"""
        chat_id = upload_task.chat_id
        file_id = upload_task.file_id
        file_part_missing_attempts = 0
        try:
            while True:
                try:
                    await self.client.invoke(
                        raw.functions.messages.SendMedia(
                            peer=await self.client.resolve_peer(chat_id),
                            media=media,
                            random_id=self.client.rnd_id(),
                            **await utils.parse_text_entities(
                                self.client,
                                text='',
                                parse_mode=None,
                                entities=None
                            )
                        )
                    )
                    break
                except FilePartMissing as e:
                    file_part_missing_attempts += 1
                    missing_part = self.file_part_missing_value(e)
                    if file_part_missing_attempts > self.file_part_missing_repair_retries():
                        raise
                    self.diagnostic.warning(
                        f'[Upload Worker] SendMedia reported FILE_PART_X_MISSING part {missing_part}; '
                        f're-uploading part and retrying ({file_part_missing_attempts}/'
                        f'{self.file_part_missing_repair_retries()}).'
                    )
                    await self.upload_file_part(upload_task, missing_part)
                except (FloodWait, FloodPremiumWait) as flood_error:
                    await self.wait_for_telegram_flood(flood_error, upload_task, action='send media')
                except FilePartLengthInvalid as e:
                    file_part_missing_attempts += 1
                    if file_part_missing_attempts > self.file_part_missing_repair_retries():
                        raise
                    file_id = self.client.rnd_id()
                    upload_task.reset_upload(file_id=file_id)
                    self.diagnostic.warning(
                        f'[Upload Worker] SendMedia reported FILE_PART_LENGTH_INVALID; '
                        f'resetting file_id and uploading all parts again '
                        f'({file_part_missing_attempts}/{self.file_part_missing_repair_retries()}).'
                    )
                    for part_index in range(upload_task.file_total_parts):
                        await self.upload_file_part(upload_task, part_index)
                        upload_task.update_file_part(part_index)
                    if upload_task.file_size > 10 * 1024 * 1024:
                        file = raw.types.InputFileBig(
                            id=upload_task.file_id,
                            parts=upload_task.file_total_parts,
                            name=os.path.basename(upload_task.file_path)
                        )
                    else:
                        import hashlib as _hashlib
                        md5_hash = _hashlib.md5()
                        with open(upload_task.file_path, 'rb') as _f:
                            for _chunk in iter(lambda: _f.read(8192), b''):
                                md5_hash.update(_chunk)
                        md5_sum = ''.join([hex(i)[2:].zfill(2) for i in md5_hash.digest()])
                        file = raw.types.InputFile(
                            id=upload_task.file_id,
                            parts=upload_task.file_total_parts,
                            name=os.path.basename(upload_task.file_path),
                            md5_checksum=md5_sum
                        )
                    mime_type = self.client.guess_mime_type(upload_task.file_path) or get_mime_from_extension(upload_task.file_path)
                    attributes = [raw.types.DocumentAttributeFilename(file_name=os.path.basename(upload_task.file_path))]
                    media = await self.get_input_media_document(
                        chat_id=chat_id,
                        file=file,
                        attributes=attributes,
                        mime_type=mime_type,
                    )
                    _ = e
        except Exception as e:
            self.diagnostic.error(f'"[Upload Worker]发送单条消息失败,{_t(KeyWord.REASON)}:"{e}"', exc_info=True)
            upload_task.error_msg = str(e)
            upload_task.status = UploadStatus.FAILURE
            self.notify_transfer_status(upload_task)
            return
        upload_task.status = UploadStatus.SENT
        self.notify_transfer_status(upload_task)
        self.valid_link_cache = {k: v for k, v in self.valid_link_cache.items() if v != chat_id}
        self.diagnostic.info(f'[Upload Worker]单条消息发送完成,{_t(KeyWord.CHANNEL)}:"{chat_id}"')

    @staticmethod
    def get_video_info(video_path: str) -> Union[Dict[str, int], None]:
        try:
            media_info = MediaInfo.parse(video_path)
            video_track = media_info.video_tracks[0]
            meta = {
                'width': video_track.width,
                'height': video_track.height,
                'duration': round(video_track.duration / 1000)
            }
            if all(meta.values()):
                return meta
        except Exception as e:
            default_diagnostic.error(f'获取视频元数据失败,{_t(KeyWord.REASON)}:"{e}"')

    async def get_input_media_document(
            self,
            chat_id: Union[int, str],
            file: Union[raw.types.InputFile, raw.types.InputFileBig],
            attributes: List[raw.types.DocumentAttributeFilename],
            mime_type: str,
    ) -> raw.types.InputMediaDocument:
        media = raw.types.InputMediaUploadedDocument(
            mime_type=mime_type,
            file=file,
            attributes=attributes,
            force_file=False,
            thumb=None
        )
        media = await self.client.invoke(
            raw.functions.messages.UploadMedia(
                peer=await self.client.resolve_peer(chat_id),
                media=media
            )
        )
        return raw.types.InputMediaDocument(
            id=raw.types.InputDocument(
                id=media.document.id,
                access_hash=media.document.access_hash,
                file_reference=media.document.file_reference
            )
        )

    async def create_upload_task(
            self,
            link: Union[str, int],
            upload_task: UploadTask
    ) -> None:
        try:
            await self.__create_upload_task(link=link, upload_task=upload_task)
        except Exception as e:
            upload_task.error_msg = str(e)
            upload_task.status = UploadStatus.FAILURE
        finally:
            if upload_task.status == UploadStatus.FAILURE:
                self.notify_transfer_status(upload_task)
                upload_task.release_window()

    async def __create_upload_task(
            self,
            link: Union[str, int],
            upload_task: UploadTask
    ) -> None:
        if isinstance(link, str):
            if link.startswith('https://t.me/'):
                if link in self.valid_link_cache:
                    chat_id: Union[int, str] = self.valid_link_cache[link]
                else:
                    target_meta: Union[dict, None] = await parse_link(
                        client=self.client,
                        link=link
                    )
                    chat_id: Union[int, str] = target_meta.get('chat_id')
                    target_chat = await get_chat_with_notify(
                        user_client=self.client,
                        chat_id=chat_id
                    )
                    if not target_chat:
                        raise ValueError
                    self.valid_link_cache[link] = chat_id
            else:
                chat_id: Union[int, str] = link
        else:
            chat_id: Union[int, str] = link
        file_path = upload_task.file_path
        file_size: int = os.path.getsize(file_path)
        upload_task.chat_id = chat_id
        target_profile = upload_task.transfer_meta.get('target_profile')
        upload_context = getattr(self, 'upload_context', None)
        limit = target_profile_limit(getattr(upload_context, 'gc', None), target_profile)
        if limit is not None and file_size > limit:
            self.fail_upload_before_worker(upload_task, target_profile_size_error(target_profile, file_size, limit))
            return None
        if not is_allow_upload(file_size, self.is_premium):
            self.fail_upload_before_worker(upload_task, '上传大小超过限制(普通用户2000MiB,会员用户4000MiB)')
            return None
        elif file_size == 0:
            self.fail_upload_before_worker(upload_task, '上传文件大小为0')
            return None

        file_id_attempt = 1
        missing_part_repairs = 0
        missing_part_repair_limit = self.file_part_missing_repair_retries()
        while file_id_attempt <= self.max_upload_retries:
            try:
                await self.__add_task(
                    upload_task=upload_task
                )
                return None
            except FilePartMissing as e:
                missing_part = self.file_part_missing_value(e)
                missing_part_repairs += 1
                repair_display = min(missing_part_repairs, missing_part_repair_limit)
                self.diagnostic.console_log(
                    f'{_t(KeyWord.UPLOAD_FILE_PART)}:{missing_part},'
                    f'{_t(KeyWord.RETRY_TIMES)}:{repair_display}/{missing_part_repair_limit},'
                    f'{_t(KeyWord.STATUS)}:{_t(UploadStatus.UPLOADING)}。'
                )
                if missing_part_repairs <= missing_part_repair_limit:
                    self.diagnostic.warning(
                        f'Telegram reported FILE_PART_X_MISSING for part {missing_part}; '
                        f're-uploading the missing part with current file_id '
                        f'before full retry {file_id_attempt}/{self.max_upload_retries}.'
                    )
                    upload_task.rewind_after_missing_part(missing_part)
                    continue
                if file_id_attempt >= self.max_upload_retries:
                    self.fail_upload_before_worker(upload_task, (
                        f'FILE_PART_X_MISSING: Telegram still reported missing uploaded part {missing_part} '
                        f'after {self.max_upload_retries} file-id attempts and '
                        f'{missing_part_repair_limit} missing-part repairs per attempt.'
                    ))
                    safe_delete(getattr(upload_task, 'upload_manager_path', ''))
                    return None
                file_id_attempt += 1
                missing_part_repairs = 0
                self.diagnostic.warning(
                    f'Telegram kept reporting FILE_PART_X_MISSING for part {missing_part}; '
                    f'resetting upload cache before file-id retry '
                    f'{file_id_attempt}/{self.max_upload_retries}.'
                )
                upload_task.rewind_after_missing_part(missing_part, next_file_id=self.client.rnd_id)
            except FilePartLengthInvalid as e:
                file_id_attempt += 1
                missing_part_repairs = 0
                if file_id_attempt > self.max_upload_retries:
                    self.fail_upload_before_worker(upload_task, str(e), delete_file=False)
                    return None
                upload_task.reset_upload(file_id=self.client.rnd_id())
                self.diagnostic.warning(
                    f'Telegram reported FILE_PART_LENGTH_INVALID for "{file_path}"; '
                    f'reset upload cache and retry with new file_id '
                    f'{file_id_attempt}/{self.max_upload_retries}.'
                )
            except (ChatAdminRequired, ChannelPrivate_400, ChannelPrivate_406) as e:
                self.fail_upload_before_worker(upload_task, str(e), delete_file=False)
                return None
            except Exception as e:
                self.diagnostic.console_log(
                    f'{_t(KeyWord.UPLOAD_TASK)}'
                    f'{_t(KeyWord.RE_UPLOAD)}:"{file_path}",'
                    f'{_t(KeyWord.RETRY_TIMES)}:{file_id_attempt}/{self.max_upload_retries},'
                    f'{_t(KeyWord.REASON)}:"{e}"'
                )
                file_id_attempt += 1
                if file_id_attempt > self.max_upload_retries:
                    self.fail_upload_before_worker(upload_task, str(e), delete_file=False)

    async def __add_task(
            self,
            upload_task: UploadTask
    ):
        file_path = upload_task.file_path
        file_size = upload_task.file_size
        while self.current_task_num >= self.max_upload_task:  # v1.0.7 增加下载任务数限制。
            await self.event.wait()
            self.event.clear()
        upload_task.status = UploadStatus.UPLOADING
        self.diagnostic.console_log(f'{_t(KeyWord.UPLOAD_TASK)}{_t(KeyWord.RESUME)}:"{file_path}"。') if upload_task.file_part else None
        format_file_size: str = MetaData.suitable_units_display(file_size)
        task_id = self.pb.progress.add_task(
            description='📤',
            filename=truncate_display_filename(split_path(file_path).get('file_name')),
            info=f'0.00B/{format_file_size}',
            total=file_size
        )
        _task = self.loop.create_task(
            self.resume_upload(
                upload_task=upload_task,
                progress=self.pb.upload,
                progress_args=(
                    self.pb.progress,
                    task_id,
                    upload_task
                )
            )
        )
        self._register_transfer_upload_task(upload_task, _task)
        _task.add_done_callback(
            partial(
                self._unregister_transfer_upload_task,
                upload_task
            )
        )
        _task.add_done_callback(
            partial(
                self.upload_complete_callback,
                upload_task,
                task_id
            )
        )

        if _task:
            self.current_task_num += 1
            MetaData.print_current_task_num(
                prompt=_t(KeyWord.CURRENT_UPLOAD_TASK),
                num=self.current_task_num
            )
            await _task

    def upload_complete_callback(
            self,
            upload_task,
            task_id,
            _future
    ):
        try:
            _ = _future.result()
        except asyncio.CancelledError:
            self.current_task_num -= 1
            self.pb.progress.remove_task(task_id=task_id)
            self.event.set()
            if not self._should_continue_upload_task(upload_task):
                self._pause_upload_task(upload_task)
            return
        except Exception as e:
            self.current_task_num -= 1
            self.pb.progress.remove_task(task_id=task_id)
            self.event.set()
            if isinstance(e, (FilePartMissing, FilePartLengthInvalid)):
                return
            self.diagnostic.info(e)
            upload_task.error_msg = str(e)
            upload_task.status = UploadStatus.FAILURE
            self.release_transfer_local_storage(upload_task)
            self.notify_transfer_status(upload_task)
            return
        file_path: str = upload_task.file_path
        self.current_task_num -= 1
        self.pb.progress.remove_task(task_id=task_id)
        if not safe_delete(os.path.join(transfer_registry.directory_name or UploadTask.DIRECTORY_NAME, f'{upload_task.sha256}.json')):
            self.diagnostic.warning(f'无法删除"{os.path.basename(file_path)}"的上传缓存管理文件。')
        else:
            self.diagnostic.info(f'成功删除"{os.path.basename(file_path)}"的上传缓存管理文件。')
        self.event.set()
        deleted_transfer_file = safe_delete(file_path) if upload_task.with_delete else True
        if deleted_transfer_file:
            self.release_transfer_local_storage(upload_task)
        upload_task.release_window()
        upload_task.status = UploadStatus.SUCCESS
        self.notify_transfer_status(upload_task)
        MetaData.print_current_task_num(
            prompt=_t(KeyWord.CURRENT_UPLOAD_TASK),
            num=self.current_task_num
        )

    @staticmethod
    def notify_transfer_status(upload_task: UploadTask) -> None:
        callback = getattr(upload_task, 'status_callback', None)
        if callable(callback):
            callback(upload_task)

    def download_upload(self, with_upload: dict, file_path: str):
        if isinstance(with_upload, dict):
            item_id = with_upload.get('item_id')
            if callable(with_upload.get('on_file_ready')):
                item_id = with_upload.get('on_file_ready')(file_path, with_upload)
            upload_task = UploadTask(
                chat_id=None,
                file_path=file_path,
                file_id=self.client.rnd_id(),
                file_size=os.path.getsize(file_path),
                file_part=[],
                status=UploadStatus.PENDING,
                with_delete=with_upload.get('with_delete'),
                media_group=with_upload.get('media_group'),
                message_id=with_upload.get('message_id'),
                send_as_media_group=with_upload.get('send_as_media_group', False),
                release_callback=with_upload.get('_window_release'),
                transfer_meta={
                    'task_id': with_upload.get('task_id'),
                    'item_id': item_id,
                    'target_profile': with_upload.get('target_profile'),
                    'source_link': with_upload.get('source_link'),
                    'source_folder': with_upload.get('source_folder'),
                    'file_name': with_upload.get('file_name') or os.path.basename(file_path),
                    'bot_progress': with_upload.get('bot_progress'),
                    'local_storage_release': with_upload.get('_local_storage_release')
                },
                status_callback=with_upload.get('status_callback'),
                progress_callback=with_upload.get('progress_callback')
            )
            # Plan A: PikPak download fallback uploads via rclone into My Telegram,
            # then reuses the existing deferred archive/moveto path.
            if with_upload.get('target_profile') == 'pikpak':
                desired_name = with_upload.get('file_name') or os.path.basename(file_path)
                if desired_name:
                    upload_task.file_name = desired_name
                upload_task.transfer_meta['rclone_ingest'] = True
                ingest_task = asyncio.create_task(self._pikpak_rclone_ingest(upload_task))
                self._register_transfer_upload_task(upload_task, ingest_task)
                ingest_task.add_done_callback(
                    partial(self._unregister_transfer_upload_task, upload_task)
                )
                return
            asyncio.create_task(
                self.create_upload_task(
                    link=with_upload.get('link'),
                    upload_task=upload_task
                )
            )

    async def _pikpak_rclone_ingest(self, upload_task: UploadTask) -> None:
        """Copy local file to PikPak ingest folder, then hand off to archive callbacks."""
        task_id = (upload_task.transfer_meta or {}).get('task_id')
        if not self._should_continue_upload_task(upload_task):
            self._pause_upload_task(upload_task)
            return

        # Share TelegramUploader concurrency budget with MTProto uploads.
        while self.current_task_num >= self.max_upload_task:
            if not self._should_continue_upload_task(upload_task):
                self._pause_upload_task(upload_task)
                return
            await self.event.wait()
            self.event.clear()
        self.current_task_num += 1

        self._set_upload_status(upload_task, UploadStatus.UPLOADING)
        file_name = (
            (upload_task.transfer_meta or {}).get('file_name')
            or upload_task.file_name
            or os.path.basename(upload_task.file_path)
        )
        file_size = int(upload_task.file_size or 0)
        try:
            if file_size <= 0 or not os.path.isfile(upload_task.file_path):
                raise RuntimeError('上传文件大小为0' if file_size <= 0 else 'Local upload file is missing.')
            # Start/end only — avoid fake byte pulses that corrupt upload_speed stats.
            self.notify_transfer_progress(upload_task, 0, file_size)

            manager = getattr(self.upload_context, 'pikpak_manager', None)
            if manager is None or not hasattr(manager, 'get_pikpak_archive_client'):
                raise RuntimeError('PikPak rclone client is unavailable.')
            client = manager.get_pikpak_archive_client()
            if not hasattr(client, 'resolve_ingest_path') or not hasattr(client, 'copyto_command'):
                # Disabled/missing remote client.
                result = client.upload_to_ingest(upload_task.file_path, file_name)
                if not getattr(result, 'ok', False):
                    raise RuntimeError(
                        getattr(result, 'message', None)
                        or f'rclone upload failed: {getattr(result, "status", "error")}'
                    )
            else:
                remote_path = client.resolve_ingest_path(file_name)
                if not remote_path:
                    raise RuntimeError('Upload file name is missing.')
                ingest_root = getattr(client, 'config', {}).get('source_directory') or ''
                if ingest_root and hasattr(client, 'ensure_directory'):
                    await asyncio.get_running_loop().run_in_executor(
                        None,
                        lambda: client.ensure_directory(str(ingest_root).replace('\\', '/').strip('/')),
                    )
                timeout = client._upload_timeout_seconds(file_size)
                command = client.copyto_command(upload_task.file_path, remote_path)
                await self._run_cancellable_rclone_copyto(
                    upload_task=upload_task,
                    command=command,
                    timeout=timeout,
                )

            if not self._should_continue_upload_task(upload_task):
                self._pause_upload_task(upload_task)
                return

            upload_task.file_name = file_name
            self.notify_transfer_progress(upload_task, file_size, file_size)
            # SENT triggers TransferProgressTracker cleanup + deferred archive.
            self._set_upload_status(upload_task, UploadStatus.SENT)
            deleted = True
            if upload_task.with_delete:
                deleted = safe_delete(upload_task.file_path)
            if deleted:
                self.release_transfer_local_storage(upload_task)
            upload_task.release_window()
            self._set_upload_status(upload_task, UploadStatus.SUCCESS)
        except asyncio.CancelledError:
            # Pause: keep local file. Hard cancel may already have marked FAILURE+cleanup.
            if upload_task.status not in (
                    UploadStatus.FAILURE, UploadStatus.SUCCESS, UploadStatus.SENT
            ):
                self._pause_upload_task(upload_task)
            self.release_transfer_local_storage(upload_task)
            raise
        except Exception as e:
            self.diagnostic.error(
                f'PikPak rclone ingest failed,{_t(KeyWord.REASON)}:"{e}"',
                exc_info=True,
            )
            upload_task.error_msg = str(e)
            # 失败保留本地文件，便于重试；仅 SENT/SUCCESS 路径才按 with_delete 删除。
            self._set_upload_status(upload_task, UploadStatus.FAILURE)
            self.release_transfer_local_storage(upload_task)
            upload_task.release_window()
        finally:
            self.current_task_num = max(0, int(self.current_task_num) - 1)
            self.event.set()

    async def _run_cancellable_rclone_copyto(
            self,
            *,
            upload_task: UploadTask,
            command: list[str],
            timeout: float,
    ) -> None:
        proc = await asyncio.create_subprocess_exec(
            *command,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
        stderr_task = asyncio.create_task(proc.stderr.read()) if proc.stderr else None
        wait_task = asyncio.create_task(proc.wait())
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max(float(timeout), 1.0)
        try:
            while True:
                if not self._should_continue_upload_task(upload_task):
                    proc.kill()
                    await wait_task
                    raise asyncio.CancelledError()
                if loop.time() >= deadline:
                    proc.kill()
                    await wait_task
                    raise TimeoutError(f'rclone copyto timed out after {int(timeout)}s')
                try:
                    await asyncio.wait_for(asyncio.shield(wait_task), timeout=1.0)
                    break
                except asyncio.TimeoutError:
                    if wait_task.done():
                        break
                    continue
            stderr = b''
            if stderr_task is not None:
                stderr = await stderr_task
            if proc.returncode not in (0, None):
                detail = (stderr.decode('utf-8', errors='replace') if stderr else '').strip()
                raise RuntimeError(detail or f'rclone exit {proc.returncode}')
        except asyncio.CancelledError:
            if proc.returncode is None:
                proc.kill()
                await wait_task
            if stderr_task is not None and not stderr_task.done():
                stderr_task.cancel()
            raise
        except Exception:
            if proc.returncode is None:
                try:
                    proc.kill()
                    await wait_task
                except Exception:
                    pass
            if stderr_task is not None and not stderr_task.done():
                stderr_task.cancel()
            raise

    @staticmethod
    def _set_upload_status(upload_task: UploadTask, status) -> None:
        # Bypass UploadTask console side-effects (emoji) so ingest stays reliable on GBK terminals.
        object.__setattr__(upload_task, 'status', status)
        TelegramUploader.notify_transfer_status(upload_task)

    @staticmethod
    def notify_transfer_progress(upload_task: UploadTask, current: int, total: int) -> None:
        callback = getattr(upload_task, 'progress_callback', None)
        if callable(callback):
            callback(upload_task, current, total)

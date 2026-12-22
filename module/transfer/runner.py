# coding=UTF-8
import asyncio
import datetime
import random
import time
from typing import Optional, Protocol, runtime_checkable

import pyrogram
from pyrogram.errors import FloodWait, FloodPremiumWait
from pyrogram.errors.exceptions.bad_request_400 import (
    MsgIdInvalid,
    ChannelInvalid,
    UsernameInvalid,
    ChatForwardsRestricted as ChatForwardsRestricted_400,
    MediaCaptionTooLong as MediaCaptionTooLong_400,
    ChannelPrivate as ChannelPrivate_400,
)
from pyrogram.errors.exceptions.not_acceptable_406 import (
    ChatForwardsRestricted as ChatForwardsRestricted_406,
    ChannelPrivate as ChannelPrivate_406,
)

from module import log
from module.core.enums import DownloadStatus
from module.core.media_types import download_types_for_media_filter, resolve_allowed_media_types
from module.core.topic_filter import message_matches_topic_filter, parse_topic_ids
from module.transfer.pikpak_rules import message_has_pikpak_ingestible_media
from module.domain.archive_naming.source_folders import archive_source_folder, archive_source_folder_for_messages, media_group_post_message_id, normalize_archive_title_source
from module.transfer.deep_link import (
    DEEP_LINK_NO_LINK_AWAIT_COMMENT_MESSAGE,
    DEEP_LINK_NO_LINK_FAILURE_MESSAGE,
    DeepLinkResolveError,
    message_has_whitelisted_deep_link,
    messages_after_deep_link_resolve,
    normalize_resolved_messages,
)
from module.persistence.transfer_store import TransferStatus
from module.infra.uploader import TelegramUploader
from module.utils.telegram_links import extract_info_from_link
from module.utils.util import get_message_by_link, iter_discussion_reply_messages


@runtime_checkable
class WebTransferHost(Protocol):
    """Host dependencies for web transfer task execution."""
    app: object
    gc: object
    loop: asyncio.AbstractEventLoop
    transfer_store: object
    uploader: object
    transfer_engine: object

    def should_continue_web_transfer_task(self, task_id: int) -> bool: ...
    def should_continue_web_transfer_item(self, item_id: int) -> bool: ...
    def should_start_next_web_transfer_item(self, task_id: int) -> bool: ...
    async def settle_web_task_pause_request(self, task_id: int, *, before: Optional[str] = None) -> bool: ...
    async def wait_for_telegram_flood(self, error, task_id: Optional[int] = None, action: str = 'request') -> None: ...
    async def forward(self, **kwargs): ...
    async def create_download_task(self, **kwargs) -> dict: ...
    def check_type(self, message, media_types_override=None) -> bool: ...
    def runtime_message_filter(self, media_types_override=None): ...
    def build_transfer_upload_meta(
            self,
            task: dict,
            source_link: str = None,
            media_type: str = None,
            range_message_id: Optional[int] = None,
            source_folder: Optional[str] = None,
    ) -> dict: ...
    def skip_transfer_item_for_target_limit(self, task: dict, message, source_link: str, origin_chat_id, limit_error: dict) -> int: ...
    def skip_transfer_item_for_media_type(self, task: dict, message, source_link: str, origin_chat_id, reject_reason: str, range_message_id=None) -> int: ...
    def refresh_transfer_task_counts(self, task_id: int) -> None: ...
    def find_resumable_transfer_item(self, task_id: int, source_message_id: int, source_chat_id=None): ...
    def skip_missing_web_transfer_range_message(self, task: dict, origin_chat_id, source_link: str, message_id: int) -> None: ...
    async def parse_web_transfer_link(self, client, link: str) -> dict: ...

    @property
    def pikpak_target(self): ...


class WebTransferRunner:
    """跑 Web 转存任务；需要宿主能力的部分通过 WebTransferHost 拿。

    方法解析分两类，**不再用 ``is not`` 反射猜**：
    - ``_RUNNER_LOCAL_METHODS``：runner 自己的实现，必须优先于宿主。宿主的
      ``wait_between_transfer_messages`` 本身是转发回 runner 的，若优先取宿主会无限递归。
    - 其余名字：宿主拥有，从宿主取；宿主没提供才回落到 runner 的同名实现。
      （历史实现用 ``instance_method is not class_method`` 判断"是否被 monkeypatch"，
      该方法对普通方法恒为真，兜底分支永远不会执行 —— 已删除。）
    """
    _RUNNER_LOCAL_METHODS = frozenset({
        'wait_between_transfer_messages',
        'transfer_send_interval',
    })

    def __init__(self, host: WebTransferHost):
        self._host = host

    def _resolve_method(self, name: str):
        """取 ``name`` 的实现：runner 自己的优先，其余以宿主为准。

        解析顺序与理由（这三步都有依据，不是"保险起见"）：
        1. `_RUNNER_LOCAL_METHODS` —— runner 自己的实现**必须**优先。宿主的同名方法
           通常是"转发回 runner"（`downloader.wait_between_transfer_messages` 就是
           `return await self._ensure_transfer_runner().wait_between_transfer_messages()`），
           优先取宿主会立刻无限递归。
        2. 宿主提供则用宿主 —— 这一步是**契约要求**，不是可选兜底：测试会直接在
           宿主实例上 `downloader.check_type = ...` / `downloader.transfer_message_to_web_target = ...`
           覆盖行为，跳过宿主就绕过了覆盖，"宿主可替换"会静默失效。
        3. 宿主没提供才回落到 runner 的同名实现 —— 本文件确有实现
           （`skip_missing_web_transfer_range_message` / `get_web_transfer_range_message` 等），
           且生产宿主 `TrmdCompositionRoot` 恰好不定义这几个名字，所以这条分支是**活路径**。
        4. 都没有则报错。

        已知限制（记录，未加代码）：若把 runner 自身当宿主传进来
        （`WebTransferRunner(host=runner)`），第 1 步命中的转发方法会回宿主=自己，
        形成无限递归。生产装配里宿主是 `TrmdCompositionRoot`，测试里是装配好的
        downloader，**不存在**这种自引用调用点，因此不加防御性分支
        （加了就是为不可能发生的场景增加复杂度）。
        """
        if name in self._RUNNER_LOCAL_METHODS:
            return getattr(self, name)
        host_method = getattr(self._host, name, None)
        if host_method is not None:
            return host_method
        local_method = getattr(self, name, None)
        if local_method is not None:
            return local_method
        raise AttributeError(
            f'{type(self._host).__name__} 未提供 {name!r}，runner 也没有本地实现。'
        )

    @staticmethod
    def transfer_send_interval() -> float:
        return random.uniform(0.8, 2.4)

    async def wait_between_transfer_messages(self) -> None:
        await asyncio.sleep(self.transfer_send_interval())

    def should_continue_web_transfer_task(self, task_id: int) -> bool:
        wm = getattr(self._host, 'web_task_manager', None)
        if wm is not None:
            return wm.should_continue_web_transfer_task(task_id)
        transfer_store = self._host.transfer_store
        if not transfer_store or not task_id:
            return False
        task = transfer_store.get_task(int(task_id))
        # PAUSING keeps in-flight download/upload alive; only PAUSED aborts mid-item.
        return bool(task and task.get('status') != TransferStatus.PAUSED)

    def should_continue_web_transfer_item(self, item_id: int) -> bool:
        host = self._host
        checker = getattr(host, 'should_continue_web_transfer_item', None)
        if callable(checker):
            return bool(checker(item_id))
        transfer_store = host.transfer_store
        if not transfer_store or not item_id:
            return False
        item = transfer_store.get_item(int(item_id)) or {}
        return item.get('status') in (TransferStatus.PENDING, TransferStatus.RUNNING)

    def should_start_next_web_transfer_item(self, task_id: int) -> bool:
        host = self._host
        starter = getattr(host, 'should_start_next_web_transfer_item', None)
        if callable(starter):
            return bool(starter(task_id))
        transfer_store = host.transfer_store
        if not transfer_store or not task_id:
            return False
        task = transfer_store.get_task(int(task_id))
        if not task:
            return False
        return task.get('status') not in (TransferStatus.PAUSING, TransferStatus.PAUSED)

    async def settle_web_task_pause_request(self, task_id: int, *, before: str | None = None) -> bool:
        """Finalize deferred pause after in-flight item IO drains. Return True if caller must stop."""
        host = self._host
        settler = getattr(host, 'settle_web_task_pause_request', None)
        if callable(settler):
            return bool(await settler(task_id, before=before))
        transfer_store = host.transfer_store
        if not transfer_store or not task_id:
            return True
        task = transfer_store.get_task(int(task_id))
        if not task:
            return True
        status = task.get('status')
        if status == TransferStatus.PAUSING:
            transfer_store.update_task(int(task_id), status=TransferStatus.PAUSED)
            message = 'Transfer task paused.'
            if before:
                message = f'Transfer task paused before item: {before}.'
            transfer_store.add_event(int(task_id), message, level='warning')
            return True
        return status == TransferStatus.PAUSED

    async def process_task(self, task_id: int) -> None:
        host = self._host
        if not host.transfer_store:
            return
        task = host.transfer_store.get_task(task_id)
        if not task:
            return
        if task.get('status') not in (
            TransferStatus.PENDING,
            TransferStatus.RUNNING,
            TransferStatus.PAUSING,
            TransferStatus.FAILURE,
        ):
            return
        if task.get('status') == TransferStatus.PAUSING:
            host.transfer_store.update_task(task_id, started=True)
        else:
            host.transfer_store.update_task(task_id, status=TransferStatus.RUNNING, started=True)
        host.transfer_store.add_event(task_id, 'Transfer task started.')
        try:
            if not host.uploader:
                ensure_uploader = getattr(host, 'ensure_uploader', None)
                if callable(ensure_uploader):
                    ensure_uploader()
                else:
                    host.uploader = TelegramUploader(upload_context=host)
            source_link = task.get('source_link')
            start_id = task.get('start_id')
            end_id = task.get('end_id')
            include_comment = bool(task.get('include_comment'))
            origin_meta = await host.parse_web_transfer_link(host.app.client, source_link)
            target_meta = await host.parse_web_transfer_link(host.app.client, task.get('target_link'))
            origin_chat_id = origin_meta.get('chat_id')
            target_chat_id = target_meta.get('chat_id')
            if not all([origin_chat_id, target_chat_id]):
                raise ValueError('Invalid source or target link.')
            link_topic_id = origin_meta.get('topic_id')
            task_topic_ids = parse_topic_ids(task.get('topic_ids'))
            fallback_count = 0
            if start_id is not None and end_id is not None:
                source_prefix = source_link.rstrip('/')
                expected_total = int(end_id) - int(start_id) + 1
                existing_total = int(task.get('total_items') or 0)
                if existing_total > expected_total:
                    expected_total = existing_total
                completed_message_ids = host.transfer_store.completed_source_message_ids(task_id)
                host.transfer_store.refresh_task_counts(
                    task_id,
                    expected_total=expected_total,
                    assignment_completed=False
                )
                await self.resume_orphan_resumable_items(
                    task=task,
                    start_id=int(start_id),
                    end_id=int(end_id)
                )
                album_skip_ids: set[int] = set()
                for message_id in range(int(start_id), int(end_id) + 1):
                    if message_id in album_skip_ids:
                        continue
                    if await self.settle_web_task_pause_request(task_id, before=str(message_id)):
                        return
                    host.transfer_store.suppress_duplicate_active_items_for_range(
                        task_id,
                        message_id,
                        source_chat_id=origin_chat_id,
                    )
                    if host.transfer_store.is_range_message_complete(task_id, message_id):
                        continue
                    host.transfer_store.update_task_range_runtime(
                        task_id,
                        current_range_message_id=message_id,
                        current_range_video_captured=0,
                        current_range_video_index=0
                    )
                    range_video_seq = 0
                    resumed_count = await self.resume_interrupted_items_for_range_message(task, message_id)
                    if resumed_count:
                        fallback_count += resumed_count
                        # create_download_task returns before IO finishes; do not stack another
                        # fallback for the same message while this resume is already underway.
                        continue
                    main_post_done = message_id in completed_message_ids
                    if main_post_done and include_comment:
                        range_video_seq = len(host.transfer_store.list_items_for_range_message(task_id, message_id))
                        reply_count, reply_fallback_count = await self._resolve_method(
                            'transfer_web_discussion_replies_to_target'
                        )(
                            task=task,
                            source_chat_id=origin_chat_id,
                            source_message_id=message_id,
                            target_chat_id=target_chat_id,
                            expected_total=expected_total,
                            range_video_seq=range_video_seq
                        )
                        expected_total += reply_count
                        fallback_count += reply_fallback_count
                        self._ensure_range_message_accounted(
                            host, task, task_id, message_id, origin_chat_id
                        )
                        continue
                    if main_post_done:
                        continue
                    if host.transfer_store.is_source_message_terminal(task_id, message_id, origin_chat_id):
                        continue
                    resumable_item = host.find_resumable_transfer_item(task_id, message_id, origin_chat_id)
                    if resumable_item:
                        try:
                            await self._resolve_method('wait_between_transfer_messages')()
                            await self.resume_transfer_item_download(
                                task=task,
                                item=resumable_item,
                                range_message_id=message_id,
                            )
                            fallback_count += 1
                        except asyncio.CancelledError:
                            raise
                        except Exception as e:
                            log.error(
                                f'Web transfer resume download failed: task={task_id}, message={message_id}, reason="{e}"',
                                exc_info=True
                            )
                            host.transfer_store.add_event(
                                task_id,
                                f'Resume download failed: {message_id}: {e}',
                                level='error'
                            )
                        continue
                    try:
                        await self._resolve_method('wait_between_transfer_messages')()
                        message = await self._resolve_method('get_web_transfer_range_message')(
                            origin_chat_id, message_id, task_id
                        )
                        if not message:
                            self._resolve_method('skip_missing_web_transfer_range_message')(
                                task=task,
                                origin_chat_id=origin_chat_id,
                                source_link=source_link,
                                message_id=message_id
                            )
                            continue
                        message_link = f'{source_prefix}/{getattr(message, "id", "")}'
                        members, shared_post_id, shared_folder = await self._resolve_web_range_album(
                            message,
                            origin_chat_id=origin_chat_id,
                            source_link=message_link,
                            archive_by_author=bool(task.get('archive_by_author')),
                            archive_title_source=normalize_archive_title_source(
                                task.get('archive_title_source')
                            ),
                        )
                        if shared_post_id is None:
                            shared_post_id = int(message_id)
                        for member in members:
                            mid = getattr(member, 'id', None)
                            if mid is None:
                                continue
                            mid = int(mid)
                            if mid != int(message_id) and int(start_id) <= mid <= int(end_id):
                                album_skip_ids.add(mid)
                        anchor = next(
                            (
                                member for member in members
                                if getattr(member, 'id', None) == shared_post_id
                            ),
                            message,
                        )
                        if not message_matches_topic_filter(
                            anchor,
                            link_topic_id=link_topic_id,
                            topic_ids=task_topic_ids,
                        ):
                            skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
                            for member in members:
                                mid = getattr(member, 'id', None)
                                if mid is None:
                                    continue
                                mid = int(mid)
                                if not (int(start_id) <= mid <= int(end_id)):
                                    continue
                                member_link = f'{source_prefix}/{mid}'
                                if callable(skip_fn):
                                    skip_fn(
                                        task=task,
                                        message=member,
                                        source_link=member_link,
                                        origin_chat_id=origin_chat_id,
                                        reject_reason='消息话题不在过滤范围内',
                                        range_message_id=mid,
                                    )
                                else:
                                    self._ensure_range_message_accounted(
                                        host, task, task_id, mid, origin_chat_id,
                                        reason='消息话题不在过滤范围内',
                                    )
                            continue
                        started_fallback = False
                        for member in members:
                            mid = getattr(member, 'id', None)
                            if mid is None:
                                continue
                            mid = int(mid)
                            if not (int(start_id) <= mid <= int(end_id)):
                                continue
                            if host.transfer_store.is_source_message_terminal(
                                    task_id, mid, origin_chat_id
                            ):
                                continue
                            member_link = f'{source_prefix}/{mid}'
                            member_resumable = host.find_resumable_transfer_item(
                                task_id, mid, origin_chat_id
                            )
                            if member_resumable:
                                try:
                                    await self._resolve_method('wait_between_transfer_messages')()
                                    await self.resume_transfer_item_download(
                                        task=task,
                                        item=member_resumable,
                                        range_message_id=mid,
                                    )
                                    fallback_count += 1
                                except asyncio.CancelledError:
                                    raise
                                except Exception as e:
                                    log.error(
                                        f'Web transfer resume download failed: task={task_id}, message={mid}, reason="{e}"',
                                        exc_info=True
                                    )
                                    host.transfer_store.add_event(
                                        task_id,
                                        f'Resume download failed: {mid}: {e}',
                                        level='error'
                                    )
                                continue
                            range_video_seq += 1
                            host.transfer_store.update_task_range_runtime(
                                task_id,
                                current_range_message_id=mid,
                                current_range_video_captured=range_video_seq,
                                current_range_video_index=range_video_seq
                            )
                            used_fallback = await self._resolve_method('transfer_message_to_web_target')(
                                task=task,
                                message=member,
                                origin_chat_id=origin_chat_id,
                                target_chat_id=target_chat_id,
                                source_link=member_link,
                                # Keep per-member range id so range_transfer_progress can advance
                                # past album holes; archive path still uses shared_folder.
                                range_message_id=mid,
                                source_folder=shared_folder,
                                archive_post_message=anchor if len(members) > 1 else None,
                            )
                            if used_fallback:
                                started_fallback = True
                            fallback_count += 1 if used_fallback else 0
                        if include_comment:
                            reply_count, reply_fallback_count = await self._resolve_method(
                                'transfer_web_discussion_replies_to_target'
                            )(
                                task=task,
                                source_chat_id=origin_chat_id,
                                source_message_id=shared_post_id,
                                target_chat_id=target_chat_id,
                                expected_total=expected_total,
                                range_video_seq=range_video_seq
                            )
                            expected_total += reply_count
                            fallback_count += reply_fallback_count
                        if not started_fallback:
                            self._ensure_range_message_accounted(
                                host, task, task_id, message_id, origin_chat_id
                            )
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:
                        log.error(
                            f'Web transfer message failed: task={task_id}, message={message_id}, reason="{e}"',
                            exc_info=True
                        )
                        host.transfer_store.add_event(
                            task_id,
                            f'Transfer message failed: {message_id}: {e}',
                            level='error'
                        )
                        self._ensure_range_message_accounted(
                            host, task, task_id, message_id, origin_chat_id
                        )
                        continue
                host.transfer_store.add_event(
                    task_id,
                    f'Range transfer assigned: {start_id}-{end_id}. Fallback downloads: {fallback_count}.'
                )
                host.transfer_store.finalize_range_message_assignment(
                    task_id,
                    int(start_id),
                    int(end_id),
                    origin_chat_id=origin_chat_id,
                    task=task,
                )
                host.transfer_store.refresh_task_counts(
                    task_id,
                    expected_total=expected_total,
                    assignment_completed=True
                )
                if await self.settle_web_task_pause_request(task_id):
                    return
            else:
                single_expected = 1
                existing_total = int(task.get('total_items') or 0)
                if existing_total > single_expected:
                    single_expected = existing_total
                host.transfer_store.refresh_task_counts(
                    task_id,
                    expected_total=single_expected,
                    assignment_completed=False
                )
                message = await self._resolve_method('get_web_transfer_single_message')(source_link)
                if not message:
                    raise RuntimeError('Failed to load transfer message.')
                if not message_matches_topic_filter(
                    message,
                    link_topic_id=link_topic_id,
                    topic_ids=task_topic_ids,
                ):
                    skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
                    if callable(skip_fn):
                        skip_fn(
                            task=task,
                            message=message,
                            source_link=source_link,
                            origin_chat_id=origin_chat_id,
                            reject_reason='消息话题不在过滤范围内',
                            range_message_id=getattr(message, 'id', None),
                        )
                    else:
                        self._ensure_range_message_accounted(
                            host, task, task_id, getattr(message, 'id', None), origin_chat_id,
                            reason='消息话题不在过滤范围内',
                        )
                    host.transfer_store.add_event(
                        task_id,
                        'Single-message transfer assigned. Fallback downloads: 0.'
                    )
                    host.transfer_store.refresh_task_counts(
                        task_id,
                        expected_total=single_expected,
                        assignment_completed=True
                    )
                    if await self.settle_web_task_pause_request(task_id):
                        return
                    return
                completed_message_ids = host.transfer_store.completed_source_message_ids(task_id)
                message_id = getattr(message, 'id', None)
                fallback_count = 0
                expected_total = single_expected
                if message_id not in completed_message_ids:
                    if await self.settle_web_task_pause_request(task_id, before=str(message_id)):
                        return
                    if message_id is not None:
                        host.transfer_store.suppress_duplicate_active_items_for_range(
                            task_id,
                            int(message_id),
                            source_chat_id=origin_chat_id,
                        )
                    if host.transfer_store.is_source_message_terminal(task_id, message_id, origin_chat_id):
                        pass
                    else:
                        resumable_item = host.find_resumable_transfer_item(task_id, message_id, origin_chat_id)
                        if resumable_item:
                            try:
                                await self.resume_transfer_item_download(
                                    task=task,
                                    item=resumable_item,
                                    range_message_id=message_id,
                                )
                                fallback_count = 1
                            except asyncio.CancelledError:
                                raise
                            except Exception as e:
                                log.error(
                                    f'Web transfer resume download failed: task={task_id}, message={message_id}, reason="{e}"',
                                    exc_info=True
                                )
                                host.transfer_store.add_event(
                                    task_id,
                                    f'Resume download failed: {message_id}: {e}',
                                    level='error'
                                )
                        else:
                            host.transfer_store.update_task_range_runtime(
                                task_id,
                                current_range_message_id=message_id,
                                current_range_video_captured=1,
                                current_range_video_index=1
                            )
                            fallback_count = 1 if await self._resolve_method('transfer_message_to_web_target')(
                                task=task,
                                message=message,
                                origin_chat_id=origin_chat_id,
                                target_chat_id=target_chat_id,
                                source_link=source_link,
                                range_message_id=message_id
                            ) else 0
                    if include_comment:
                        reply_count, reply_fallback_count = await self._resolve_method(
                            'transfer_web_discussion_replies_to_target'
                        )(
                            task=task,
                            source_chat_id=origin_chat_id,
                            source_message_id=message_id,
                            target_chat_id=target_chat_id,
                            expected_total=1,
                            range_video_seq=1 if message_id not in completed_message_ids else 0
                        )
                        fallback_count += reply_fallback_count
                        expected_total += reply_count
                        host.transfer_store.refresh_task_counts(
                            task_id,
                            expected_total=expected_total,
                            assignment_completed=False
                        )
                host.transfer_store.add_event(
                    task_id,
                    f'Single-message transfer assigned. Fallback downloads: {fallback_count}.'
                )
                host.transfer_store.refresh_task_counts(
                    task_id,
                    expected_total=expected_total,
                    assignment_completed=True
                )
                if await self.settle_web_task_pause_request(task_id):
                    return
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.error(
                f'Web transfer task failed: task={task_id}, reason="{e}"',
                exc_info=True
            )
            if host.transfer_store.get_task(task_id):
                host.transfer_store.update_task(
                    task_id,
                    status=TransferStatus.FAILURE,
                    error_message=str(e),
                    finished=True
                )
                host.transfer_store.add_event(task_id, f'Transfer task failed: {e}', level='error')

    async def resume_transfer_item_download(
            self,
            task: dict,
            item: dict,
            range_message_id: Optional[int] = None
    ) -> None:
        source_link = item.get('source_link')
        if not source_link:
            raise RuntimeError(f'Missing source link for resumable item #{item.get("id")}.')
        await self.create_web_transfer_fallback_download(
            task=task,
            source_link=source_link,
            range_message_id=range_message_id or item.get('range_message_id'),
            source_folder=item.get('source_folder'),
            item_id=item.get('id'),
        )

    async def resume_interrupted_items_for_range_message(
            self,
            task: dict,
            range_message_id: int
    ) -> int:
        host = self._host
        if not host.transfer_store:
            return 0
        task_id = int(task.get('id'))
        host.transfer_store.suppress_duplicate_active_items_for_range(task_id, range_message_id)
        resumed = 0
        for item in host.transfer_store.list_resumable_items_for_range_message(task_id, range_message_id):
            if await self.settle_web_task_pause_request(task_id, before=str(range_message_id)):
                break
            try:
                await self._resolve_method('wait_between_transfer_messages')()
                await self.resume_transfer_item_download(
                    task=task,
                    item=item,
                    range_message_id=range_message_id
                )
                resumed += 1
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.error(
                    f'Web transfer resume item failed: task={task_id}, item={item.get("id")}, reason="{e}"',
                    exc_info=True
                )
                host.transfer_store.add_event(
                    task_id,
                    f'Resume item failed: {item.get("file_name") or item.get("id")}: {e}',
                    level='error',
                    item_id=item.get('id')
                )
        return resumed

    async def resume_orphan_resumable_items(
            self,
            task: dict,
            start_id: int,
            end_id: int
    ) -> int:
        host = self._host
        if not host.transfer_store:
            return 0
        task_id = int(task.get('id'))
        anchor_id = task.get('current_range_message_id')
        if anchor_id is None:
            for message_id in range(int(start_id), int(end_id) + 1):
                if not host.transfer_store.is_range_message_complete(task_id, message_id):
                    anchor_id = message_id
                    break
        if anchor_id is None:
            return 0
        anchor_id = int(anchor_id)
        resumed = 0
        resumable_statuses = {TransferStatus.RUNNING, TransferStatus.PENDING}
        resumable_phases = host.transfer_store._resumable_item_phases()
        for item in host.transfer_store.list_items(task_id):
            if item.get('range_message_id') is not None:
                continue
            if str(item.get('status') or '') not in resumable_statuses:
                continue
            if str(item.get('phase') or '') not in resumable_phases:
                continue
            item_id = int(item.get('id') or 0)
            if not item_id:
                continue
            host.transfer_store.update_item(item_id, range_message_id=anchor_id)
            item = host.transfer_store.get_item(item_id) or item
            try:
                await self._resolve_method('wait_between_transfer_messages')()
                await self.resume_transfer_item_download(
                    task=task,
                    item=item,
                    range_message_id=anchor_id
                )
                resumed += 1
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.error(
                    f'Web transfer resume orphan item failed: task={task_id}, item={item_id}, reason="{e}"',
                    exc_info=True
                )
                host.transfer_store.add_event(
                    task_id,
                    f'Resume orphan item failed: {item.get("file_name") or item_id}: {e}',
                    level='error',
                    item_id=item_id
                )
        return resumed

    async def create_web_transfer_fallback_download(
            self,
            task: dict,
            source_link: Optional[str] = None,
            message: Optional[pyrogram.types.Message] = None,
            range_message_id: Optional[int] = None,
            source_folder: Optional[str] = None,
            item_id: Optional[int] = None,
    ) -> None:
        host = self._host
        message_ids = message if message is not None else self.transfer_single_link(source_link)
        with_upload = host.build_transfer_upload_meta(
            task=task,
            source_link=source_link,
            range_message_id=range_message_id,
            source_folder=source_folder,
        )
        if source_folder:
            with_upload['source_folder'] = source_folder
        if item_id is not None:
            with_upload['item_id'] = int(item_id)
        global_filter = getattr(host.gc, 'message_filter', None) or {}
        allowed_types = resolve_allowed_media_types(global_filter.get('media_types'), task.get('media_types'))
        task_result = await host.create_download_task(
            message_ids=message_ids,
            retry=None,
            single_link=True,
            with_upload=with_upload,
            diy_download_type=download_types_for_media_filter(allowed_types)
        )
        if task_result.get('status') == DownloadStatus.FAILURE:
            error = task_result.get('e_code') or {}
            raise RuntimeError(error.get('error_msg') or error.get('all_member') or 'Failed to create transfer item.')

    async def _resolve_web_range_album(
            self,
            message,
            *,
            origin_chat_id,
            source_link: str,
            archive_by_author: bool = False,
            archive_title_source: str = 'auto',
    ) -> tuple[list, Optional[int], Optional[str]]:
        """Load media-group members and one shared Source Post Archive Path for a range hit."""
        host = self._host
        members = [message]
        group_messages = None
        if getattr(message, 'media_group_id', None):
            get_media_group = getattr(message, 'get_media_group', None)
            if callable(get_media_group):
                try:
                    group_messages = await get_media_group()
                except Exception:
                    group_messages = None
        if not group_messages:
            return members, getattr(message, 'id', None), None
        inherit = getattr(host, 'inherit_media_group_title', None)
        if callable(inherit):
            inherit(group_messages, propagate_to=message)
        members = list(group_messages)
        shared_post_id = media_group_post_message_id(members)
        shared_folder = archive_source_folder_for_messages(
            members,
            fallback_chat_id=origin_chat_id,
            fallback_link=source_link,
            post_message_id=shared_post_id,
            archive_by_author=archive_by_author,
            archive_title_source=normalize_archive_title_source(archive_title_source),
        )
        return members, shared_post_id, shared_folder

    async def transfer_message_to_web_target(
            self,
            task: dict,
            message,
            origin_chat_id,
            target_chat_id,
            source_link: str,
            range_message_id: Optional[int] = None,
            source_folder: Optional[str] = None,
            archive_post_message=None,
            apply_topic_filter: bool = True,
    ) -> bool:
        host = self._host
        message_id = getattr(message, 'id', None)
        if apply_topic_filter:
            try:
                link_topic_id = extract_info_from_link(source_link).topic_id
            except Exception:
                link_topic_id = None
            if not message_matches_topic_filter(
                message,
                link_topic_id=link_topic_id,
                topic_ids=parse_topic_ids(task.get('topic_ids')),
            ):
                skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
                if callable(skip_fn):
                    skip_fn(
                        task=task,
                        message=message,
                        source_link=source_link,
                        origin_chat_id=origin_chat_id,
                        reject_reason='消息话题不在过滤范围内',
                        range_message_id=range_message_id,
                    )
                else:
                    self._ensure_range_message_accounted(
                        host, task, int(task.get('id')), message_id, origin_chat_id,
                        reason='消息话题不在过滤范围内',
                    )
                return False
        if getattr(message, 'empty', False):
            host.skip_empty_transfer_source_message(
                task=task,
                origin_chat_id=origin_chat_id,
                source_link=source_link,
                message_id=message_id
            )
            return False
        channel_message = archive_post_message if archive_post_message is not None else message
        if source_folder:
            channel_source_folder = source_folder
        else:
            group_messages = None
            if archive_post_message is None and getattr(channel_message, 'media_group_id', None):
                get_media_group = getattr(channel_message, 'get_media_group', None)
                if callable(get_media_group):
                    try:
                        group_messages = await get_media_group()
                    except Exception:
                        group_messages = None
            if group_messages:
                inherit = getattr(host, 'inherit_media_group_title', None)
                if callable(inherit):
                    inherit(group_messages, propagate_to=channel_message)
                # Never let a caller's member message_id split the album folder.
                shared_post_id = media_group_post_message_id(group_messages)
                channel_source_folder = archive_source_folder_for_messages(
                    group_messages,
                    fallback_chat_id=origin_chat_id,
                    fallback_link=source_link,
                    post_message_id=shared_post_id,
                    archive_by_author=bool(task.get('archive_by_author')),
                    archive_title_source=normalize_archive_title_source(
                        task.get('archive_title_source')
                    ),
                )
                # Preserve caller range_message_id (per-member) for range progress; only
                # default to the shared album id when the caller did not pass one.
                if range_message_id is None:
                    range_message_id = shared_post_id
            else:
                channel_source_folder = archive_source_folder(
                    channel_message,
                    fallback_chat_id=origin_chat_id,
                    fallback_link=source_link,
                    post_message_id=range_message_id if archive_post_message is not None else None,
                    archive_by_author=bool(task.get('archive_by_author')),
                    archive_title_source=normalize_archive_title_source(
                        task.get('archive_title_source')
                    ),
                )
        runtime_filter_fn = getattr(host, 'runtime_message_filter', None)
        if callable(runtime_filter_fn):
            source_filter = runtime_filter_fn(task.get('media_types'))
        else:
            from module.core.message_filter_factory import build_runtime_message_filter
            mf = getattr(getattr(host, 'gc', None), 'message_filter', None)
            source_filter = build_runtime_message_filter(mf, task.get('media_types'))
        # Keyword Blacklist on Source Post before deep-link resolve.
        # 含白名单深链的消息（多为评论区资源卡）跳过关键词，避免「搜索」等字误杀取片。
        resolve_deep_link = bool(task.get('resolve_deep_link'))
        whitelist_for_filter = []
        if resolve_deep_link:
            getter = getattr(host.gc, 'get_deep_link_bot_whitelist', None)
            whitelist_for_filter = getter() if callable(getter) else []
        ignore_source_keywords = (
            resolve_deep_link
            and message_has_whitelisted_deep_link(message, whitelist_for_filter)
        )
        if not source_filter.should_pass(message, ignore_keywords=ignore_source_keywords):
            reject_reason = source_filter.get_reject_reason(
                message, ignore_keywords=ignore_source_keywords,
            ) or '媒体类型未允许'
            skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
            if callable(skip_fn):
                skip_fn(
                    task=task,
                    message=message,
                    source_link=source_link,
                    origin_chat_id=origin_chat_id,
                    reject_reason=reject_reason,
                    range_message_id=range_message_id,
                )
            else:
                host.skip_transfer_item_for_target_limit(
                    task=task,
                    message=message,
                    source_link=source_link,
                    origin_chat_id=origin_chat_id,
                    limit_error={
                        'message': reject_reason,
                        'media_type': 'filtered',
                        'file_name': None,
                        'file_size': None,
                    },
                    range_message_id=range_message_id,
                )
            return False
        resolved_list = None
        if resolve_deep_link:
            resolver = host.get_deep_link_resolver()
            settle_getter = getattr(host.gc, 'get_deep_link_settle_seconds', None)
            settle_seconds = settle_getter() if callable(settle_getter) else None
            max_pages_getter = getattr(host.gc, 'get_deep_link_max_pages', None)
            max_pages = max_pages_getter() if callable(max_pages_getter) else None
            page_interval_getter = getattr(
                host.gc, 'get_deep_link_page_click_interval_seconds', None,
            )
            page_click_interval_seconds = (
                page_interval_getter() if callable(page_interval_getter) else None
            )
            task_id_for_resolve = int(task.get('id'))
            should_continue_fn = getattr(host, 'should_start_next_web_transfer_item', None)

            def _deep_link_should_continue() -> bool:
                if callable(should_continue_fn):
                    return bool(should_continue_fn(task_id_for_resolve))
                current = host.transfer_store.get_task(task_id_for_resolve) or {}
                return current.get('status') not in (
                    TransferStatus.PAUSING, TransferStatus.PAUSED,
                )

            log_system = getattr(host, '_log_system_chain', None)
            deep_link_event_context = {
                'category': 'transfer',
                'source_chat_id': origin_chat_id,
                'source_message_id': message_id,
                'target_link': task.get('target_link'),
                'task_id': task_id_for_resolve,
                'post_message_id': (
                    int(range_message_id) if range_message_id is not None else message_id
                ),
                'comment_id': (
                    message_id
                    if range_message_id is not None and message_id != range_message_id
                    else None
                ),
            }
            try:
                resolved_list = normalize_resolved_messages(
                    await resolver.resolve(
                        client=host.app.client,
                        message=message,
                        whitelist=host.gc.get_deep_link_bot_whitelist(),
                        timeout_seconds=host.gc.get_deep_link_timeout_seconds(),
                        min_interval_seconds=host.gc.get_deep_link_min_interval_seconds(),
                        settle_seconds=settle_seconds,
                        max_pages=max_pages,
                        page_click_interval_seconds=page_click_interval_seconds,
                        should_continue=_deep_link_should_continue,
                        event_logger=log_system if callable(log_system) else None,
                        event_context=deep_link_event_context,
                    )
                )
            except DeepLinkResolveError as e:
                task_id = int(task.get('id'))
                item_id = host.transfer_store.add_item(
                    task_id=task_id,
                    source_chat_id=origin_chat_id,
                    source_message_id=message_id,
                    range_message_id=range_message_id,
                    source_link=source_link,
                    target_link=task.get('target_link'),
                    media_type='deep_link',
                    phase='failed',
                    status=TransferStatus.FAILURE,
                    error_message=str(e),
                )
                host.transfer_store.add_event(
                    task_id,
                    f'Deep link resolve failed: {e}',
                    level='error',
                    item_id=item_id,
                )
                log_system = getattr(host, '_log_system_chain', None)
                if callable(log_system):
                    log_system(
                        category='transfer',
                        stage='item_failure',
                        message=str(e),
                        level='error',
                        source_chat_id=origin_chat_id,
                        source_message_id=message_id,
                        target_link=task.get('target_link'),
                        details={
                            'task_id': task_id,
                            'item_id': int(item_id),
                            'source_link': source_link or '',
                        },
                    )
                host.refresh_transfer_task_counts(task_id)
                return False

        messages_to_send = messages_after_deep_link_resolve(
            resolve_enabled=bool(task.get('resolve_deep_link')),
            source_message=message,
            resolved_list=resolved_list,
        )
        if messages_to_send is None:
            # 主贴无链：绝不回退封面成功；开了评论区则静默交给评论区，否则标失败。
            task_id = int(task.get('id'))
            log_system = getattr(host, '_log_system_chain', None)
            if bool(task.get('include_comment')):
                host.transfer_store.add_event(
                    task_id,
                    DEEP_LINK_NO_LINK_AWAIT_COMMENT_MESSAGE,
                    level='info',
                )
                if callable(log_system):
                    log_system(
                        category='transfer',
                        stage='deep_link_await_comment',
                        message=DEEP_LINK_NO_LINK_AWAIT_COMMENT_MESSAGE,
                        level='info',
                        source_chat_id=origin_chat_id,
                        source_message_id=message_id,
                        target_link=task.get('target_link'),
                        details={
                            'task_id': task_id,
                            'source_link': source_link or '',
                        },
                    )
                return False
            item_id = host.transfer_store.add_item(
                task_id=task_id,
                source_chat_id=origin_chat_id,
                source_message_id=message_id,
                range_message_id=range_message_id,
                source_link=source_link,
                target_link=task.get('target_link'),
                media_type='deep_link',
                phase='failed',
                status=TransferStatus.FAILURE,
                error_message=DEEP_LINK_NO_LINK_FAILURE_MESSAGE,
            )
            host.transfer_store.add_event(
                task_id,
                DEEP_LINK_NO_LINK_FAILURE_MESSAGE,
                level='error',
                item_id=item_id,
            )
            if callable(log_system):
                log_system(
                    category='transfer',
                    stage='item_failure',
                    message=DEEP_LINK_NO_LINK_FAILURE_MESSAGE,
                    level='error',
                    source_chat_id=origin_chat_id,
                    source_message_id=message_id,
                    target_link=task.get('target_link'),
                    details={
                        'task_id': task_id,
                        'item_id': int(item_id),
                        'source_link': source_link or '',
                    },
                )
            host.refresh_transfer_task_counts(task_id)
            return False
        used_fallback = False
        paused_mid_batch = False
        multi_resolved = bool(resolved_list) and len(resolved_list) > 1
        for send_message in messages_to_send:
            if await self.settle_web_task_pause_request(
                int(task.get('id')),
                before=str(getattr(send_message, 'id', '')),
            ):
                paused_mid_batch = True
                break
            forward_chat_id = origin_chat_id
            forward_message_id = message_id
            resolved_meta = None
            item_source_chat_id = origin_chat_id
            item_source_message_id = message_id
            if resolved_list is not None:
                resolved_meta = getattr(send_message, '_deep_link_meta', {}) or {}
                forward_message_id = getattr(send_message, 'id', message_id)
                resolved_chat = getattr(send_message, 'chat', None)
                resolved_chat_id = getattr(resolved_chat, 'id', None)
                if resolved_chat_id is not None:
                    forward_chat_id = resolved_chat_id
                elif resolved_meta.get('bot'):
                    forward_chat_id = resolved_meta['bot']
                if multi_resolved:
                    item_source_chat_id = forward_chat_id
                    item_source_message_id = forward_message_id
            runtime_filter_fn = getattr(host, 'runtime_message_filter', None)
            if callable(runtime_filter_fn):
                runtime_filter = runtime_filter_fn(task.get('media_types'))
            else:
                from module.core.message_filter_factory import build_runtime_message_filter
                mf = getattr(getattr(host, 'gc', None), 'message_filter', None)
                runtime_filter = build_runtime_message_filter(mf, task.get('media_types'))
            # 深链取回的 bot 媒体跳过关键词（caption 也可能含「搜索」等）。
            ignore_resolved_keywords = resolved_list is not None
            if not runtime_filter.should_pass(
                    send_message, ignore_keywords=ignore_resolved_keywords,
            ):
                reject_reason = runtime_filter.get_reject_reason(
                    send_message, ignore_keywords=ignore_resolved_keywords,
                ) or '媒体类型未允许'
                skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
                if callable(skip_fn):
                    skip_fn(
                        task=task,
                        message=send_message,
                        source_link=source_link,
                        origin_chat_id=origin_chat_id,
                        reject_reason=reject_reason,
                        range_message_id=range_message_id,
                    )
                else:
                    host.skip_transfer_item_for_target_limit(
                        task=task,
                        message=send_message,
                        source_link=source_link,
                        origin_chat_id=origin_chat_id,
                        limit_error={
                            'message': reject_reason,
                            'media_type': 'filtered',
                            'file_name': None,
                            'file_size': None,
                        },
                        range_message_id=range_message_id,
                    )
                continue
            if (
                    host.is_pikpak_target(task.get('target_link'), task.get('target_profile'))
                    and not message_has_pikpak_ingestible_media(send_message)
            ):
                skip_fn = getattr(host, 'skip_transfer_item_for_media_type', None)
                reject_reason = 'PikPak 不支持无媒体消息'
                if callable(skip_fn):
                    skip_fn(
                        task=task,
                        message=send_message,
                        source_link=source_link,
                        origin_chat_id=origin_chat_id,
                        reject_reason=reject_reason,
                        range_message_id=range_message_id,
                    )
                else:
                    host.skip_transfer_item_for_target_limit(
                        task=task,
                        message=send_message,
                        source_link=source_link,
                        origin_chat_id=origin_chat_id,
                        limit_error={
                            'message': reject_reason,
                            'media_type': 'filtered',
                            'file_name': None,
                            'file_size': None,
                        },
                        range_message_id=range_message_id,
                    )
                continue
            limit_error = host.get_task_target_size_limit_error(task, send_message)
            if limit_error:
                host.skip_transfer_item_for_target_limit(
                    task=task,
                    message=channel_message,
                    source_link=source_link,
                    origin_chat_id=origin_chat_id,
                    limit_error=limit_error,
                    range_message_id=range_message_id
                )
                continue
            while True:
                try:
                    forwarded_message = await host.forward(
                        client=host.app.client,
                        message=send_message,
                        message_id=forward_message_id,
                        origin_chat_id=forward_chat_id,
                        target_chat_id=target_chat_id,
                        target_link=task.get('target_link'),
                        download_upload=False,
                        done_notice=False,
                        ignore_type_filter=True,
                        archive_after_success=False,
                        media_types_override=task.get('media_types'),
                    )
                    media_meta = host.get_message_media_target_limit_meta(
                        send_message,
                        post_message_id=range_message_id,
                    )
                    archive_file_name = host.get_message_media_archive_filename(
                        send_message,
                        post_message_id=range_message_id,
                    )
                    task_id = int(task.get('id'))
                    item_id = host.transfer_store.add_item(
                        task_id=task_id,
                        source_chat_id=item_source_chat_id,
                        source_message_id=item_source_message_id,
                        range_message_id=range_message_id,
                        source_link=source_link,
                        target_link=task.get('target_link'),
                        media_type='forward',
                        file_name=archive_file_name or (media_meta or {}).get('file_name'),
                        file_size=(media_meta or {}).get('file_size'),
                        source_folder=channel_source_folder,
                        archive_status='pending' if task.get('target_profile') == 'pikpak' and media_meta else None,
                        archive_match_original_name=(
                            archive_file_name is None
                            if task.get('target_profile') == 'pikpak' and media_meta
                            else None
                        ),
                        phase='forwarded',
                        status=TransferStatus.RUNNING
                    )
                    if resolved_meta:
                        bot = resolved_meta.get('bot') or ''
                        start_param = resolved_meta.get('start_param') or ''
                        host.transfer_store.add_event(
                            task_id,
                            f'resolved_via=@{bot} start={start_param} source={source_link}',
                            item_id=item_id,
                        )
                    if host.is_pikpak_target(task.get('target_link'), task.get('target_profile')):
                        if not self.should_continue_web_transfer_item(int(item_id)):
                            break
                        if not host.forwarded_message_has_identity(forwarded_message):
                            # Deep-link bot packs often expire into MessageEmpty on re-fetch.
                            # Fall back to download/upload from the held message when possible.
                            if resolved_meta is not None and host.gc.download_upload:
                                host.transfer_store.add_event(
                                    task_id,
                                    f'Direct forward empty/invalid; fallback download for {source_link}',
                                    level='warning',
                                    item_id=item_id,
                                )
                                await self.create_web_transfer_fallback_download(
                                    task=task,
                                    source_link=source_link,
                                    message=send_message,
                                    range_message_id=range_message_id,
                                    source_folder=channel_source_folder,
                                    item_id=item_id,
                                )
                                used_fallback = True
                                break
                            host.fail_transfer_item(
                                task_id,
                                item_id,
                                f'Direct forward did not produce a target message: {source_link}'
                            )
                            break
                        confirmed = await host.wait_for_pikpak_ingest_confirmation(
                            target_chat_id=target_chat_id,
                            forwarded_message=forwarded_message
                        )
                        if not self.should_continue_web_transfer_item(int(item_id)):
                            break
                        if not confirmed:
                            # While pausing, do not block on sync archive recovery — defer like
                            # successful ingest so Transfer Task Pausing can settle promptly.
                            current_task = host.transfer_store.get_task(task_id) or task
                            if current_task.get('status') == TransferStatus.PAUSING:
                                host.complete_forwarded_pikpak_item(
                                    task=current_task,
                                    item_id=item_id,
                                    task_id=task_id,
                                    message=send_message,
                                    source_link=source_link,
                                    source_folder=channel_source_folder,
                                    transferred_at=datetime.datetime.now(datetime.UTC).timestamp()
                                )
                                host.transfer_store.add_event(
                                    task_id,
                                    f'PikPak ingest recovery deferred for pause: {source_link}',
                                    item_id=item_id,
                                    level='warning',
                                )
                                break
                            archive_result = host.archive_pikpak_item(
                                target_profile=task.get('target_profile'),
                                item_id=item_id,
                                task_id=task_id,
                                message=send_message,
                                source_link=source_link,
                                source_folder=channel_source_folder,
                                transferred_at=datetime.datetime.now(datetime.UTC).timestamp()
                            )
                            if bool(getattr(archive_result, 'ok', False)):
                                host.transfer_store.update_item(
                                    item_id,
                                    phase='forwarded',
                                    status=TransferStatus.SUCCESS,
                                    error_message=''
                                )
                                host.transfer_store.add_event(
                                    task_id,
                                    f'PikPak ingest confirmation recovered by archive: {source_link}',
                                    item_id=item_id
                                )
                                host.refresh_transfer_task_counts(task_id)
                                break
                            error_message = f'PikPak ingest confirmation timeout or failure: {source_link}'
                            host.fail_transfer_item(task_id, item_id, error_message)
                            break
                        host.complete_forwarded_pikpak_item(
                            task=task,
                            item_id=item_id,
                            task_id=task_id,
                            message=send_message,
                            source_link=source_link,
                            source_folder=channel_source_folder,
                            transferred_at=datetime.datetime.now(datetime.UTC).timestamp()
                        )
                        break
                    host.transfer_store.update_item(
                        item_id,
                        phase='forwarded',
                        status=TransferStatus.SUCCESS,
                        error_message=''
                    )
                    host.transfer_store.add_event(
                        task_id,
                        f'Direct forward succeeded: {source_link}',
                        item_id=item_id
                    )
                    host.refresh_transfer_task_counts(task_id)
                    break
                except (FloodWait, FloodPremiumWait) as e:
                    await host.wait_for_telegram_flood(e, task_id=int(task.get('id')), action='web transfer forward')
                except (ChatForwardsRestricted_400, ChatForwardsRestricted_406, MediaCaptionTooLong_400) as e:
                    if not host.gc.download_upload:
                        raise
                    host.transfer_store.add_event(
                        int(task.get('id')),
                        f'Direct forward fallback for {source_link}: {e}',
                        level='warning'
                    )
                    if resolved_meta is not None:
                        # Deep-link media lives in bot DM — never re-fetch the channel teaser.
                        await self.create_web_transfer_fallback_download(
                            task=task,
                            source_link=source_link,
                            message=send_message,
                            range_message_id=range_message_id,
                            source_folder=channel_source_folder,
                        )
                    else:
                        fallback_link = getattr(send_message, 'link', None) or source_link
                        await self.create_web_transfer_fallback_download(
                            task=task,
                            source_link=fallback_link,
                            message=None if fallback_link else send_message,
                            range_message_id=range_message_id,
                            source_folder=channel_source_folder,
                        )
                    used_fallback = True
                    break
        if multi_resolved and not used_fallback and not paused_mid_batch:
            # Mark the original source message complete so range/listen resume skips it.
            # Do not mark complete when pause interrupted the batch mid-way.
            task_id = int(task.get('id'))
            if not host.transfer_store.is_source_message_terminal(
                    task_id, int(message_id), origin_chat_id
            ):
                item_id = host.transfer_store.add_item(
                    task_id=task_id,
                    source_chat_id=origin_chat_id,
                    source_message_id=message_id,
                    range_message_id=range_message_id,
                    source_link=source_link,
                    target_link=task.get('target_link'),
                    media_type='deep_link',
                    phase='forwarded',
                    status=TransferStatus.SUCCESS,
                    source_folder=channel_source_folder,
                    error_message='',
                )
                host.transfer_store.add_event(
                    task_id,
                    f'deep_link_batch_complete count={len(resolved_list)} source={source_link}',
                    item_id=item_id,
                )
                host.refresh_transfer_task_counts(task_id)
        return used_fallback

    async def transfer_web_discussion_replies_to_target(
            self,
            task: dict,
            source_chat_id,
            source_message_id: int,
            target_chat_id,
            expected_total: int,
            range_video_seq: int = 0
    ) -> tuple[int, int]:
        host = self._host
        task_id = int(task.get('id'))
        reply_count = 0
        fallback_count = 0
        check_type = self._resolve_method('check_type')
        resolve_deep_link = bool(task.get('resolve_deep_link'))
        media_types_override = task.get('media_types')
        whitelist = []
        if resolve_deep_link:
            getter = getattr(host.gc, 'get_deep_link_bot_whitelist', None)
            whitelist = getter() if callable(getter) else []

        def include_discussion_message(item) -> bool:
            # Deep-link mode: discussion replies are deep-link-only (no bare text/media dump).
            if resolve_deep_link:
                return message_has_whitelisted_deep_link(item, whitelist)
            try:
                return check_type(item, media_types_override=media_types_override)
            except TypeError:
                return check_type(item)

        parent_message = await self.get_web_transfer_range_message(
            source_chat_id,
            source_message_id,
            task_id,
        )
        if getattr(parent_message, 'empty', False):
            parent_message = None
        post_archive_folder = archive_source_folder(
            post_message=parent_message,
            fallback_chat_id=source_chat_id,
            fallback_link=task.get('source_link'),
            post_message_id=source_message_id,
            archive_by_author=bool(task.get('archive_by_author')),
            archive_title_source=normalize_archive_title_source(
                task.get('archive_title_source')
            ),
        )

        log_system = getattr(host, '_log_system_chain', None)
        fetch_started = time.time()
        matched_deep_link_comments = 0
        fetch_error = None
        try:
            async for comment in iter_discussion_reply_messages(
                    client=host.app.client,
                    chat_id=source_chat_id,
                    message_id=source_message_id,
                    include_message=include_discussion_message
            ):
                matched_deep_link_comments += 1
                if await self.settle_web_task_pause_request(
                    task_id,
                    before=str(getattr(comment, 'id', '')),
                ):
                    break
                comment_chat_id = getattr(getattr(comment, 'chat', None), 'id', source_chat_id)
                comment_id = getattr(comment, 'id', None)
                comment_link = getattr(comment, 'link', None)
                if comment_id is not None and host.transfer_store.is_source_message_terminal(
                        task_id,
                        int(comment_id),
                        comment_chat_id
                ):
                    continue
                if comment_id is not None and host.find_resumable_transfer_item(
                        task_id,
                        int(comment_id),
                        comment_chat_id
                ):
                    resumable_item = host.find_resumable_transfer_item(
                        task_id,
                        int(comment_id),
                        comment_chat_id
                    )
                    reply_count += 1
                    range_video_seq += 1
                    host.transfer_store.update_task_range_runtime(
                        task_id,
                        current_range_message_id=source_message_id,
                        current_range_video_captured=range_video_seq,
                        current_range_video_index=range_video_seq
                    )
                    try:
                        await self._resolve_method('wait_between_transfer_messages')()
                        await self.resume_transfer_item_download(
                            task=task,
                            item=resumable_item,
                            range_message_id=source_message_id
                        )
                        fallback_count += 1
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:
                        log.error(
                            f'Web transfer resume comment failed: task={task_id}, comment={comment_id}, reason="{e}"',
                            exc_info=True
                        )
                        host.transfer_store.add_event(
                            task_id,
                            f'Resume comment failed: {comment_id}: {e}',
                            level='error'
                        )
                    continue
                reply_count += 1
                range_video_seq += 1
                host.transfer_store.update_task_range_runtime(
                    task_id,
                    current_range_message_id=source_message_id,
                    current_range_video_captured=range_video_seq,
                    current_range_video_index=range_video_seq
                )
                host.transfer_store.refresh_task_counts(
                    task_id,
                    expected_total=expected_total + reply_count,
                    assignment_completed=False
                )
                used_fallback = await self._resolve_method('transfer_message_to_web_target')(
                    task=task,
                    message=comment,
                    origin_chat_id=comment_chat_id,
                    target_chat_id=target_chat_id,
                    source_link=comment_link,
                    range_message_id=source_message_id,
                    source_folder=post_archive_folder,
                    archive_post_message=parent_message,
                    apply_topic_filter=False,
                )
                fallback_count += 1 if used_fallback else 0
        except (ValueError, AttributeError, MsgIdInvalid) as e:
            fetch_error = type(e).__name__
        finally:
            elapsed = time.time() - fetch_started
            if callable(log_system):
                error_suffix = f'，错误={fetch_error}' if fetch_error else ''
                slow_empty = (
                    matched_deep_link_comments == 0
                    and elapsed >= 5.0
                    and not fetch_error
                )
                comment_label = (
                    '白名单深链评论' if resolve_deep_link else '可转发评论'
                )
                log_system(
                    category='transfer',
                    stage='discussion_fetch',
                    message=(
                        f'评论区拉取完成: {comment_label} {matched_deep_link_comments} 条'
                        f'（{elapsed:.1f}s）{error_suffix}'
                    ),
                    level='warning' if (fetch_error or slow_empty) else 'info',
                    source_chat_id=source_chat_id,
                    source_message_id=source_message_id,
                    target_link=task.get('target_link'),
                    details={
                        'task_id': task_id,
                        'post_message_id': int(source_message_id),
                        'matched_comments': matched_deep_link_comments,
                        'elapsed_seconds': round(elapsed, 3),
                        'error': fetch_error,
                        'resolve_deep_link': resolve_deep_link,
                    },
                )
        return reply_count, fallback_count

    async def get_web_transfer_single_message(self, source_link: str):
        host = self._host
        while True:
            try:
                meta = await get_message_by_link(
                    client=host.app.client,
                    link=self.transfer_single_link(source_link),
                    single_link=True
                )
                break
            except (FloodWait, FloodPremiumWait) as e:
                await host.wait_for_telegram_flood(e, action='load single transfer message')
        messages = meta.get('message') if isinstance(meta, dict) else None
        if isinstance(messages, list):
            return messages[0] if messages else None
        return messages

    async def get_web_transfer_range_message(self, chat_id, message_id: int, task_id: int):
        host = self._host
        while True:
            try:
                return await host.app.client.get_messages(
                    chat_id=chat_id,
                    message_ids=message_id
                )
            except (FloodWait, FloodPremiumWait) as e:
                await host.wait_for_telegram_flood(e, task_id=task_id, action='load range transfer message')
            except (
                MsgIdInvalid,
                ChannelInvalid,
                UsernameInvalid,
                ChannelPrivate_400,
                ChannelPrivate_406,
                ValueError,
                AttributeError,
            ) as e:
                log.warning(
                    f'Unable to load transfer message: chat={chat_id}, message={message_id}, reason="{e}"'
                )
                return None
            except Exception as e:
                log.warning(
                    f'Unable to load transfer message: chat={chat_id}, message={message_id}, reason="{e}"',
                    exc_info=True
                )
                return None

    def skip_missing_web_transfer_range_message(
            self,
            task: dict,
            origin_chat_id,
            source_link: str,
            message_id: int
    ) -> None:
        self._host.skip_missing_web_transfer_range_message(
            task, origin_chat_id, source_link, message_id
        )

    @staticmethod
    def transfer_single_link(source_link: str) -> str:
        from module.transfer.engine import TransferEngine
        return TransferEngine.transfer_single_link(source_link)

    @staticmethod
    def _ensure_range_message_accounted(
            host,
            task: dict,
            task_id: int,
            message_id: int,
            origin_chat_id,
            reason: str = '范围内消息无可转存内容，已跳过',
    ) -> None:
        store = host.transfer_store
        if not store or message_id is None:
            return
        store.ensure_range_message_accounted(
            int(task_id),
            int(message_id),
            origin_chat_id=origin_chat_id,
            task=task,
            reason=reason,
        )

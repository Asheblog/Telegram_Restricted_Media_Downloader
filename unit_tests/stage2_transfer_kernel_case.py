# coding=UTF-8
import asyncio
import os
import sys
import tempfile
import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]

from module.core.config import GlobalConfig
from module.domain.transfer_state.models import UploadTask
from module.infra import client as client_mod
from module.infra.client import TelegramRestrictedMediaDownloaderClient
from module.infra.semaphore import DynamicSemaphore
from module.infra.uploader import TelegramUploader
from module.utils.runtime_support import get_build_metadata
from module.webops.settings_operations import SettingsOperations
from unit_tests.support.downloader_factory import build_downloader

FILE_TYPE_DOCUMENT = client_mod.FileType.DOCUMENT


class DynamicSemaphoreCase(unittest.TestCase):
    def test_scale_up_wakes_waiters_and_scale_down_limits_new_entries(self):
        async def run():
            sem = DynamicSemaphore(1)
            await sem.acquire()
            second_entered = asyncio.Event()
            release_second = asyncio.Event()

            async def waiter():
                async with sem:
                    second_entered.set()
                    await release_second.wait()

            task = asyncio.create_task(waiter())
            await asyncio.sleep(0.01)
            self.assertFalse(second_entered.is_set())

            sem.set_limit(2)
            await asyncio.wait_for(second_entered.wait(), timeout=1.0)
            self.assertEqual(2, sem.active)
            release_second.set()
            await task
            self.assertEqual(1, sem.active)

            sem.release()
            sem.set_limit(1)
            await sem.acquire()
            third = asyncio.create_task(sem.acquire())
            await asyncio.sleep(0.01)
            self.assertFalse(third.done())
            sem.release()
            await asyncio.wait_for(third, timeout=1.0)
            sem.release()
            self.assertEqual(0, sem.active)

        asyncio.run(run())

    def test_scale_up_from_one_to_three_wakes_multiple_waiters(self):
        async def run():
            sem = DynamicSemaphore(1)
            await sem.acquire()
            entered = []

            async def waiter(idx):
                async with sem:
                    entered.append(idx)
                    await asyncio.sleep(0.05)

            t1 = asyncio.create_task(waiter(1))
            t2 = asyncio.create_task(waiter(2))
            await asyncio.sleep(0.01)
            self.assertEqual([], entered)
            sem.set_limit(3)
            await asyncio.wait_for(asyncio.gather(t1, t2), timeout=1.0)
            self.assertEqual([1, 2], sorted(entered))
            sem.release()
            self.assertEqual(0, sem.active)

        asyncio.run(run())

    def test_client_set_concurrency_limits_updates_semaphores_and_rebuild_preserves(self):
        client = TelegramRestrictedMediaDownloaderClient.__new__(TelegramRestrictedMediaDownloaderClient)
        client.max_concurrent_transmissions = 1
        client.get_file_semaphore = DynamicSemaphore(1)
        client.save_file_semaphore = DynamicSemaphore(1)
        client.download_prefetch_chunks = 4

        client.set_concurrency_limits(download=3, upload=2, prefetch_chunks=6)
        self.assertEqual(3, client.get_file_semaphore.limit)
        self.assertEqual(2, client.save_file_semaphore.limit)
        self.assertEqual(6, client.download_prefetch_chunks)
        self.assertEqual(3, client.max_concurrent_transmissions)

        client._rebuild_loop_bound_state()
        self.assertEqual(3, client.get_file_semaphore.limit)
        self.assertEqual(2, client.save_file_semaphore.limit)


class ChunkedPrefetchDownloadCase(unittest.TestCase):
    def _make_client(self, prefetch: int = 4):
        client = TelegramRestrictedMediaDownloaderClient.__new__(TelegramRestrictedMediaDownloaderClient)
        client.get_file_semaphore = DynamicSemaphore(1)
        client.download_prefetch_chunks = prefetch
        client.loop = asyncio.get_running_loop()
        client.executor = None
        return client

    def test_prefetch_yields_chunks_in_exact_order_and_respects_window(self):
        async def run():
            client = self._make_client(prefetch=3)
            chunk_size = 1024 * 1024
            payloads = [b'A' * chunk_size, b'B' * chunk_size, b'C' * chunk_size, b'D' * 512]
            requested_offsets = []
            in_flight = 0
            max_in_flight = 0

            class FakeFile:
                def __init__(self, data):
                    self.bytes = data

            class FakeSession:
                async def invoke(self, query, **kwargs):
                    nonlocal in_flight, max_in_flight
                    offset = query.offset
                    requested_offsets.append(offset)
                    idx = offset // chunk_size
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                    await asyncio.sleep(0.01 if idx % 2 == 0 else 0.002)
                    in_flight -= 1
                    return FakeFile(payloads[idx])

            async def fake_get_session(dc_id, is_media=False):
                return FakeSession()

            client.get_session = fake_get_session
            file_id = SimpleNamespace(
                file_type=FILE_TYPE_DOCUMENT,
                media_id=1,
                access_hash=1,
                file_reference=b'ref',
                thumbnail_size='',
                dc_id=2,
            )

            received = []
            with patch.object(client_mod, 'raw') as mock_raw:
                mock_raw.functions.upload.GetFile = lambda **kw: SimpleNamespace(**kw)
                mock_raw.types.upload.File = FakeFile
                gen = client.get_file(file_id=file_id, file_size=sum(len(p) for p in payloads))
                async for chunk in gen:
                    received.append(chunk)
                await gen.aclose()

            self.assertEqual(payloads, received)
            self.assertLessEqual(max_in_flight, 3)
            self.assertGreater(requested_offsets.count(0), 0)
            self.assertEqual(sorted(set(requested_offsets)), [0, chunk_size, 2 * chunk_size, 3 * chunk_size])

        asyncio.run(run())

    def test_prefetch_one_runs_strictly_serial(self):
        async def run():
            client = self._make_client(prefetch=1)
            chunk_size = 1024 * 1024
            payloads = [b'1' * chunk_size, b'2' * 100]
            in_flight = 0
            max_in_flight = 0

            class FakeFile:
                def __init__(self, data):
                    self.bytes = data

            class FakeSession:
                async def invoke(self, query, **kwargs):
                    nonlocal in_flight, max_in_flight
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                    await asyncio.sleep(0.005)
                    in_flight -= 1
                    return FakeFile(payloads[query.offset // chunk_size])

            async def fake_get_session(dc_id, is_media=False):
                return FakeSession()

            client.get_session = fake_get_session
            file_id = SimpleNamespace(
                file_type=FILE_TYPE_DOCUMENT, media_id=1, access_hash=1,
                file_reference=b'ref', thumbnail_size='', dc_id=2,
            )
            received = []
            with patch.object(client_mod, 'raw') as mock_raw:
                mock_raw.functions.upload.GetFile = lambda **kw: SimpleNamespace(**kw)
                mock_raw.types.upload.File = FakeFile
                gen = client.get_file(file_id=file_id, file_size=chunk_size + 100)
                async for chunk in gen:
                    received.append(chunk)
                await gen.aclose()

            self.assertEqual(payloads, received)
            self.assertEqual(1, max_in_flight)

        asyncio.run(run())

    def test_prefetch_propagates_auth_bytes_invalid(self):
        async def run():
            client = self._make_client(prefetch=2)
            class FakeSession:
                async def invoke(self, query, **kwargs):
                    raise client_mod.AuthBytesInvalid('expired')

            async def fake_get_session(dc_id, is_media=False):
                return FakeSession()

            client.get_session = fake_get_session
            file_id = SimpleNamespace(
                file_type=FILE_TYPE_DOCUMENT, media_id=1, access_hash=1,
                file_reference=b'ref', thumbnail_size='', dc_id=2,
            )
            with patch.object(client_mod, 'raw') as mock_raw:
                mock_raw.functions.upload.GetFile = lambda **kw: SimpleNamespace(**kw)
                with self.assertRaises(client_mod.AuthBytesInvalid):
                    gen = client.get_file(file_id=file_id, file_size=1024 * 1024)
                    async for _ in gen:
                        pass
                    await gen.aclose()

        asyncio.run(run())


class ReliabilityFixesCase(unittest.TestCase):
    def setUp(self):
        from module.domain.transfer_state.registry import transfer_registry

        cache_dir = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(transfer_registry, 'directory_name', cache_dir))

    def _make_uploader(self, loop, *, app=None):
        from module.domain.transfer_state.registry import transfer_registry

        if app is None:
            app = SimpleNamespace(client=SimpleNamespace(me=None), max_upload_task=1, max_upload_retries=2)
        context = SimpleNamespace(
            app=app,
            loop=loop,
            pb=object(),
            my_id=1,
            done_notice=lambda *a, **k: None,
            is_running=False,
            is_bot_running=False,
            web_ui=None,
        )
        with patch.object(transfer_registry, 'notify', None), \
                patch.object(transfer_registry, 'loop', None), \
                patch.object(transfer_registry, 'directory_name', ''), \
                patch('module.infra.uploader.asyncio.create_task', side_effect=lambda c: c.close()):
            uploader = TelegramUploader(upload_context=context)
        context.diagnostic = SimpleNamespace(
            info=lambda *a, **k: None,
            debug=lambda *a, **k: None,
            warning=lambda *a, **k: None,
            error=lambda *a, **k: None,
            console_log=lambda *a, **k: None,
        )
        return uploader, context

    def test_resume_download_refresh_null_message_breaks_without_crash(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                final_path = os.path.join(directory, 'video.mp4')
                class FakeClient:
                    async def stream_media(self, message, offset=0):
                        raise client_mod.FileReferenceExpired('expired')
                        yield b''

                    async def get_messages(self, chat_id, message_ids):
                        return None

                downloader = build_downloader(app=SimpleNamespace(client=FakeClient()))
                message = SimpleNamespace(chat=SimpleNamespace(id=1), id=10)
                result = await downloader.resume_download(
                    message=message,
                    file_name=final_path,
                    progress=None,
                    compare_size=None,
                )
                self.assertEqual(final_path, result)

        asyncio.run(run())

    def test_resume_download_aligns_to_chunk_boundary_after_refresh(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                final_path = os.path.join(directory, 'video.mp4')
                cache_path = f'{final_path}.temp'
                chunk_size = 1024 * 1024
                # 写入未对齐大小 (chunk + 123)
                with open(cache_path, 'wb') as f:
                    f.write(b'X' * (chunk_size + 123))

                calls = []
                expired_once = False

                class FakeClient:
                    async def stream_media(self, message, offset=0):
                        nonlocal expired_once
                        calls.append(offset)
                        if not expired_once:
                            expired_once = True
                            raise client_mod.FileReferenceExpired('expired')
                        yield b'Y' * 100

                    async def get_messages(self, chat_id, message_ids):
                        return SimpleNamespace(id=message_ids, chat=SimpleNamespace(id=chat_id), empty=False)

                downloader = build_downloader(app=SimpleNamespace(client=FakeClient()))
                message = SimpleNamespace(chat=SimpleNamespace(id=1), id=10)
                await downloader.resume_download(
                    message=message,
                    file_name=final_path,
                    progress=None,
                    compare_size=None,
                )
                self.assertEqual(calls, [1, 1])
                self.assertTrue(os.path.exists(final_path))
                self.assertEqual(chunk_size + 100, os.path.getsize(final_path))

        asyncio.run(run())

    def test_upload_task_reset_upload_clears_parts_and_updates_file_id(self):
        import json

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            path = os.path.join(directory, 'file.bin')
            with open(path, 'wb') as f:
                f.write(b'0123456789' * 100)
            task = UploadTask(
                chat_id=None,
                file_path=path,
                file_id=111,
                file_size=1000,
                file_part=[0, 1],
                status='pending',
            )
            task.chat_id = 999
            task.reset_upload(file_id=222)
            self.assertEqual(222, task.file_id)
            self.assertEqual([], task.file_part)
            self.assertTrue(os.path.exists(task.upload_manager_path))
            with open(task.upload_manager_path, 'r', encoding='utf-8') as f:
                persisted = json.load(f)
            self.assertEqual(222, persisted['file_id'])
            self.assertEqual([], persisted['file_part'])

    def test_send_media_recovers_from_file_part_length_invalid(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                path = os.path.join(directory, 'clip.bin')
                with open(path, 'wb') as f:
                    f.write(b'Z' * 600_000)

                loop = asyncio.get_running_loop()
                app = SimpleNamespace(client=SimpleNamespace(me=None), max_upload_task=1, max_upload_retries=2)
                context = SimpleNamespace(
                    app=app, loop=loop, pb=object(), my_id=1,
                    done_notice=lambda *a, **k: None, is_running=False, is_bot_running=False, web_ui=None,
                )
                from module.domain.transfer_state.registry import transfer_registry

                with patch.object(transfer_registry, 'notify', None), \
                        patch.object(transfer_registry, 'loop', None), \
                        patch.object(transfer_registry, 'directory_name', ''), \
                        patch('module.infra.uploader.asyncio.create_task', side_effect=lambda c: c.close()):
                    uploader = TelegramUploader(upload_context=context)

                from module.infra import uploader as uploader_mod
                uploader.client = SimpleNamespace(
                    invoke=AsyncMock(side_effect=[uploader_mod.FilePartLengthInvalid('bad'), object()]),
                    resolve_peer=AsyncMock(return_value=123),
                    rnd_id=lambda: 9999,
                    guess_mime_type=lambda p: 'application/octet-stream',
                )
                upload_task = UploadTask(
                    chat_id=None, file_path=path, file_id=111, file_size=600_000,
                    file_part=[0, 1], status='uploading',
                )
                upload_task.chat_id = 123
                uploader.upload_file_part = AsyncMock()
                uploader.get_input_media_document = AsyncMock(return_value='NEW_MEDIA')
                uploader.notify_transfer_status = lambda task: None
                context.diagnostic = SimpleNamespace(
                    info=lambda *a, **k: None, warning=lambda *a, **k: None,
                    error=lambda *a, **k: None, console_log=lambda *a, **k: None,
                )

                with patch.object(uploader_mod.utils, 'parse_text_entities', AsyncMock(return_value={})):
                    await uploader.send_media('OLD_MEDIA', upload_task)
                self.assertEqual(9999, upload_task.file_id)
                self.assertEqual('sent', upload_task.status)
                self.assertEqual(2, uploader.upload_file_part.await_count)

        asyncio.run(run())

    def test_send_media_file_part_length_invalid_preserves_video_kind_and_attributes(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                path = os.path.join(directory, 'clip.mp4')
                with open(path, 'wb') as f:
                    f.write(b'V' * 600_000)
                loop = asyncio.get_running_loop()
                uploader, _context = self._make_uploader(loop)
                from module.infra import uploader as uploader_mod

                document_results = [
                    SimpleNamespace(document=SimpleNamespace(id=100, access_hash=11, file_reference=b'a')),
                    SimpleNamespace(document=SimpleNamespace(id=200, access_hash=22, file_reference=b'b')),
                ]
                invoke_calls = []

                class FakeClient:
                    me = None

                    def __init__(self):
                        self.ids = iter([5000, 9999, 5001])
                        self.effects = [
                            document_results[0],
                            uploader_mod.FilePartLengthInvalid('bad'),
                            document_results[1],
                            object(),
                        ]

                    async def resolve_peer(self, chat_id):
                        return 123

                    def rnd_id(self):
                        return next(self.ids)

                    def guess_mime_type(self, file_path):
                        return 'video/mp4'

                    async def invoke(self, query, *args, **kwargs):
                        invoke_calls.append(query)
                        effect = self.effects.pop(0)
                        if isinstance(effect, Exception):
                            raise effect
                        return effect

                uploader.client = FakeClient()
                uploader.PART_UPLOAD_DELAY = 0
                uploader.upload_file_part = AsyncMock()
                uploader.get_video_info = lambda p: {'duration': 7, 'width': 640, 'height': 360}
                upload_task = UploadTask(
                    chat_id=None, file_path=path, file_id=111, file_size=600_000,
                    file_part=[], status='pending',
                )
                upload_task.chat_id = 123
                try:
                    with patch.object(uploader_mod.utils, 'parse_text_entities', AsyncMock(return_value={})):
                        media = await uploader.resume_upload(upload_task)
                        await uploader.send_media(media, upload_task)
                    self.assertEqual('sent', upload_task.status)
                    self.assertEqual(9999, upload_task.file_id)
                    self.assertEqual(4, uploader.upload_file_part.await_count)
                    upload_queries = [
                        q for q in invoke_calls
                        if hasattr(q, 'kwargs') and 'media' in q.kwargs and 'random_id' not in q.kwargs
                    ]
                    self.assertEqual(2, len(upload_queries))
                    retry_uploaded = upload_queries[1].kwargs['media']
                    attributes = retry_uploaded.kwargs['attributes']
                    by_type = {type(attr).__name__: attr for attr in attributes}
                    self.assertIn('DocumentAttributeVideo', by_type)
                    self.assertEqual(
                        {'supports_streaming': True, 'duration': 7, 'w': 640, 'h': 360},
                        by_type['DocumentAttributeVideo'].kwargs,
                    )
                    self.assertEqual({'file_name': 'clip.mp4'}, by_type['DocumentAttributeFilename'].kwargs)
                    self.assertEqual(9999, retry_uploaded.kwargs['file'].kwargs['id'])
                    send_queries = [
                        q for q in invoke_calls
                        if hasattr(q, 'kwargs') and 'media' in q.kwargs and 'random_id' in q.kwargs
                    ]
                    self.assertEqual(2, len(send_queries))
                    final_media = send_queries[1].kwargs['media']
                    self.assertEqual('InputMediaDocument', type(final_media).__name__)
                    self.assertEqual(200, final_media.kwargs['id'].kwargs['id'])
                finally:
                    UploadTask.TASKS.discard(upload_task)

        asyncio.run(run())

    def test_send_media_file_part_length_invalid_preserves_photo_kind(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                path = os.path.join(directory, 'clip.jpg')
                with open(path, 'wb') as f:
                    f.write(b'P' * 600_000)
                loop = asyncio.get_running_loop()
                uploader, _context = self._make_uploader(loop)
                from module.infra import uploader as uploader_mod

                photo_results = [
                    SimpleNamespace(photo=SimpleNamespace(id=100, access_hash=11, file_reference=b'a')),
                    SimpleNamespace(photo=SimpleNamespace(id=200, access_hash=22, file_reference=b'b')),
                ]
                invoke_calls = []

                class FakeClient:
                    me = None

                    def __init__(self):
                        self.ids = iter([5000, 9999, 5001])
                        self.effects = [
                            photo_results[0],
                            uploader_mod.FilePartLengthInvalid('bad'),
                            photo_results[1],
                            object(),
                        ]

                    async def resolve_peer(self, chat_id):
                        return 123

                    def rnd_id(self):
                        return next(self.ids)

                    def guess_mime_type(self, file_path):
                        return 'image/jpeg'

                    async def invoke(self, query, *args, **kwargs):
                        invoke_calls.append(query)
                        effect = self.effects.pop(0)
                        if isinstance(effect, Exception):
                            raise effect
                        return effect

                uploader.client = FakeClient()
                uploader.PART_UPLOAD_DELAY = 0
                uploader.upload_file_part = AsyncMock()
                upload_task = UploadTask(
                    chat_id=None, file_path=path, file_id=111, file_size=600_000,
                    file_part=[], status='pending',
                )
                upload_task.chat_id = 123
                try:
                    with patch.object(uploader_mod.utils, 'parse_text_entities', AsyncMock(return_value={})):
                        media = await uploader.resume_upload(upload_task)
                        await uploader.send_media(media, upload_task)
                    self.assertEqual('sent', upload_task.status)
                    self.assertEqual(9999, upload_task.file_id)
                    upload_queries = [
                        q for q in invoke_calls
                        if hasattr(q, 'kwargs') and 'media' in q.kwargs and 'random_id' not in q.kwargs
                    ]
                    self.assertEqual(2, len(upload_queries))
                    retry_uploaded = upload_queries[1].kwargs['media']
                    self.assertEqual('InputMediaUploadedPhoto', type(retry_uploaded).__name__)
                    self.assertEqual(9999, retry_uploaded.kwargs['file'].kwargs['id'])
                    send_queries = [
                        q for q in invoke_calls
                        if hasattr(q, 'kwargs') and 'media' in q.kwargs and 'random_id' in q.kwargs
                    ]
                    self.assertEqual(2, len(send_queries))
                    final_media = send_queries[1].kwargs['media']
                    self.assertEqual('InputMediaPhoto', type(final_media).__name__)
                    self.assertEqual(200, final_media.kwargs['id'].kwargs['id'])
                finally:
                    UploadTask.TASKS.discard(upload_task)

        asyncio.run(run())

    def test_send_media_group_file_part_length_invalid_reuploads_and_retries(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                paths = []
                for name in ('first.bin', 'second.bin'):
                    path = os.path.join(directory, name)
                    with open(path, 'wb') as f:
                        f.write(name.encode('utf-8'))
                    paths.append(path)
                loop = asyncio.get_running_loop()
                uploader, context = self._make_uploader(loop)
                from module.infra import uploader as uploader_mod

                class FakeClient:
                    def __init__(self):
                        self.ids = iter(range(1000, 1010))
                        self.send_calls = []
                        self.upload_calls = []

                    async def resolve_peer(self, chat_id):
                        return 123

                    def rnd_id(self):
                        return next(self.ids)

                    def guess_mime_type(self, file_path):
                        return 'application/octet-stream'

                    async def invoke(self, query, *args, **kwargs):
                        if hasattr(query, 'kwargs') and 'multi_media' in query.kwargs:
                            self.send_calls.append(query)
                            if len(self.send_calls) == 1:
                                raise uploader_mod.FilePartLengthInvalid('bad')
                            return object()
                        if hasattr(query, 'kwargs') and 'media' in query.kwargs:
                            self.upload_calls.append(query)
                            return SimpleNamespace(document=SimpleNamespace(
                                id=500 + len(self.upload_calls), access_hash=1, file_reference=b'x'
                            ))
                        raise AssertionError(query)

                uploader.client = FakeClient()
                uploader.upload_file_part = AsyncMock()
                tasks = []
                try:
                    for index, (path, message_id) in enumerate(zip(paths, (901, 902)), start=1):
                        task = UploadTask(
                            chat_id=None, file_path=path, file_id=100 + index, file_size=5,
                            file_part=[0], status='success', media_group=object(),
                            message_id=message_id, send_as_media_group=True,
                            transfer_meta={'source_chat_id': '-10', 'media_group_id': 7001, 'task_id': 1},
                        )
                        task.chat_id = 123
                        task._upload_media = {
                            'kind': 'document',
                            'attributes': [uploader_mod.raw.types.DocumentAttributeFilename(file_name=os.path.basename(path))],
                            'mime_type': 'application/octet-stream',
                        }
                        tasks.append(task)
                    foreign = UploadTask(
                        chat_id=None, file_path=paths[0], file_id=777, file_size=5,
                        file_part=[0], status='success', media_group=object(),
                        message_id=901, send_as_media_group=True,
                        transfer_meta={'source_chat_id': '-10', 'media_group_id': 7001, 'task_id': 42},
                    )
                    foreign.chat_id = 123
                    tasks.append(foreign)
                    key = uploader._upload_album_key(tasks[0])
                    albums = {key: {
                        901: (SimpleNamespace(media='OLD1', random_id=1), tasks[0]),
                        902: (SimpleNamespace(media='OLD2', random_id=2), tasks[1]),
                    }}
                    context.is_running = True
                    with patch.object(uploader_mod.asyncio, 'sleep', AsyncMock(side_effect=[None])):
                        await uploader.send_media_group(key, [SimpleNamespace(id=901), SimpleNamespace(id=902)], albums)
                    self.assertEqual(2, len(uploader.client.send_calls))
                    self.assertEqual(2, len(uploader.client.upload_calls))
                    self.assertEqual(2, uploader.upload_file_part.await_count)
                    self.assertTrue(all(task.status == 'sent' for task in tasks[:2]))
                    self.assertEqual(('success', [0]), (foreign.status, foreign.file_part))
                    final_group = uploader.client.send_calls[1].kwargs['multi_media']
                    self.assertTrue(all(item.media not in ('OLD1', 'OLD2') for item in final_group))
                finally:
                    for task in tasks:
                        UploadTask.TASKS.discard(task)

        asyncio.run(run())

    def test_send_media_group_file_part_length_invalid_marks_failure_after_retries(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                path = os.path.join(directory, 'only.bin')
                with open(path, 'wb') as f:
                    f.write(b'only-content')
                loop = asyncio.get_running_loop()
                uploader, context = self._make_uploader(loop)
                uploader.FILE_PART_MISSING_REPAIR_RETRIES = 1
                from module.infra import uploader as uploader_mod

                class FakeClient:
                    def __init__(self):
                        self.send_calls = []

                    async def resolve_peer(self, chat_id):
                        return 123

                    def rnd_id(self):
                        return 1000

                    def guess_mime_type(self, file_path):
                        return 'application/octet-stream'

                    async def invoke(self, query, *args, **kwargs):
                        if hasattr(query, 'kwargs') and 'multi_media' in query.kwargs:
                            self.send_calls.append(query)
                            raise uploader_mod.FilePartLengthInvalid('bad')
                        if hasattr(query, 'kwargs') and 'media' in query.kwargs:
                            return SimpleNamespace(document=SimpleNamespace(id=700, access_hash=1, file_reference=b'x'))
                        raise AssertionError(query)

                uploader.client = FakeClient()
                uploader.upload_file_part = AsyncMock()
                statuses = []
                task = None
                try:
                    task = UploadTask(
                        chat_id=None, file_path=path, file_id=111, file_size=12,
                        file_part=[0], status='success', media_group=object(),
                        message_id=950, send_as_media_group=True, with_delete=True,
                        transfer_meta={'source_chat_id': '-10', 'media_group_id': 7002},
                        status_callback=lambda item: statuses.append(item.status),
                    )
                    task.chat_id = 123
                    task._upload_media = {
                        'kind': 'document',
                        'attributes': [uploader_mod.raw.types.DocumentAttributeFilename(file_name='only.bin')],
                        'mime_type': 'application/octet-stream',
                    }
                    key = uploader._upload_album_key(task)
                    albums = {key: {950: (SimpleNamespace(media='OLD', random_id=1), task)}}
                    context.is_running = True
                    with patch.object(uploader_mod.asyncio, 'sleep', AsyncMock()):
                        await uploader.send_media_group(key, [SimpleNamespace(id=950)], albums)
                    self.assertTrue(os.path.isfile(path))
                    self.assertEqual(2, len(uploader.client.send_calls))
                    self.assertEqual('failure', task.status)
                    self.assertIsNotNone(task.error_msg)
                    self.assertIn('failure', statuses)
                finally:
                    if task is not None:
                        UploadTask.TASKS.discard(task)

        asyncio.run(run())

    def test_upload_file_part_uses_client_save_file_semaphore_and_wakes_on_limit_increase(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                path = os.path.join(directory, 'part.bin')
                with open(path, 'wb') as f:
                    f.write(b'x' * 100)
                uploader = object.__new__(TelegramUploader)
                uploader._save_file_lock = asyncio.Lock()
                semaphore = DynamicSemaphore(1)
                entered = []
                active = 0
                max_active = 0
                release = asyncio.Event()

                class FakeClient:
                    save_file_semaphore = semaphore

                    async def invoke(self, rpc):
                        nonlocal active, max_active
                        active += 1
                        max_active = max(max_active, active)
                        entered.append(rpc.kwargs['file_id'])
                        await release.wait()
                        active -= 1

                uploader.client = FakeClient()
                tasks = []
                try:
                    for file_id in (1, 2):
                        task = UploadTask(
                            chat_id=None, file_path=path, file_id=file_id, file_size=100,
                            file_part=[], status='uploading',
                        )
                        tasks.append(task)
                    first = asyncio.create_task(uploader.upload_file_part(tasks[0], 0))
                    await asyncio.sleep(0)
                    self.assertEqual([1], entered)
                    second = asyncio.create_task(uploader.upload_file_part(tasks[1], 0))
                    await asyncio.sleep(0.01)
                    self.assertEqual([1], entered)
                    semaphore.set_limit(2)
                    await asyncio.sleep(0.01)
                    self.assertEqual([1, 2], entered)
                    self.assertEqual(2, max_active)
                    release.set()
                    await asyncio.gather(first, second)
                    self.assertEqual(0, semaphore.active)
                finally:
                    for task in tasks:
                        UploadTask.TASKS.discard(task)

        asyncio.run(run())

    def test_uploader_max_upload_task_reads_live_app_value(self):
        loop = asyncio.new_event_loop()
        app = SimpleNamespace(client=SimpleNamespace(me=None), max_upload_task=2, max_upload_retries=1)
        upload_context = SimpleNamespace(
            app=app, loop=loop, pb=object(), my_id=12345,
            done_notice=lambda *a, **k: None, is_running=False, is_bot_running=False, web_ui=None,
        )
        try:
            from module.domain.transfer_state.registry import transfer_registry

            with patch.object(transfer_registry, 'notify', None), \
                    patch.object(transfer_registry, 'loop', None), \
                    patch.object(transfer_registry, 'directory_name', ''), \
                    patch('module.infra.uploader.asyncio.create_task', side_effect=lambda c: c.close()):
                uploader = TelegramUploader(upload_context=upload_context)
            self.assertEqual(2, uploader.max_upload_task)
            app.max_upload_task = 5
            self.assertEqual(5, uploader.max_upload_task)
        finally:
            loop.close()

    def test_safe_stop_clients_stops_connected_client(self):
        downloader = build_downloader()
        stopped = []

        class FakeClient:
            is_connected = True
            async def stop(self):
                stopped.append(True)

        downloader.app.client = FakeClient()
        downloader._safe_stop_clients()
        self.assertEqual([True], stopped)


class SettingsAndBuildMetadataCase(unittest.TestCase):
    def test_download_prefetch_config_getter_clamps(self):
        gc = GlobalConfig.__new__(GlobalConfig)
        gc.default_transfer_nesting = deepcopy(GlobalConfig.TEMPLATE['transfer'])
        self.assertEqual(4, GlobalConfig.TEMPLATE['transfer']['download_prefetch_chunks'])
        gc.config = {'transfer': {'download_prefetch_chunks': 6}}
        self.assertEqual(6, GlobalConfig.get_download_prefetch_chunks(gc))
        gc.config = {'transfer': {'download_prefetch_chunks': 0}}
        self.assertEqual(1, GlobalConfig.get_download_prefetch_chunks(gc))
        gc.config = {'transfer': {'download_prefetch_chunks': 99}}
        self.assertEqual(8, GlobalConfig.get_download_prefetch_chunks(gc))

    def test_update_web_settings_syncs_client_limits(self):
        sync_calls = []
        uploader_wakeups = []

        class FakeClient:
            def set_concurrency_limits(self, download=None, upload=None, prefetch_chunks=None):
                sync_calls.append((download, upload, prefetch_chunks))

        app = SimpleNamespace(
            config_path='config.yaml',
            config={'max_tasks': {'download': 1, 'upload': 1}, 'max_retries': {'download': 5, 'upload': 3}, 'download_type': ['video'], 'proxy': {}},
            client=FakeClient(),
            _upload_limit_notifier=lambda: uploader_wakeups.append(True),
            TEMP_DIRECTORY='/tmp', WORK_DIRECTORY='/tmp/s',
            save_config=lambda cfg: None,
        )
        gc = SimpleNamespace(
            config={'transfer': {'download_prefetch_chunks': 6}},
            save_config=lambda cfg: None,
            download_prefetch_chunks=6,
        )
        window_calls = []
        ops = SettingsOperations(
            app_getter=lambda: app,
            gc_getter=lambda: gc,
            download_upload_window_getter=lambda: SimpleNamespace(notify_limit_changed=lambda: window_calls.append(True)),
            local_storage_guard_getter=lambda: None,
            pikpak_manager_getter=lambda: None,
            setup_coordinator_getter=lambda: None,
        )
        ops.update_web_settings({
            'user': {'max_tasks': {'download': 3, 'upload': 2}, 'max_retries': {'download': 5, 'upload': 3}},
            'global': {'transfer': {'download_prefetch_chunks': 6}},
        })
        self.assertEqual([(3, 2, 6)], sync_calls)
        self.assertTrue(window_calls)
        self.assertEqual([True], uploader_wakeups)

    def test_get_build_metadata_reads_env_vars(self):
        with patch.dict(os.environ, {'TRMD_GIT_COMMIT': 'abcdef1234567890', 'TRMD_BUILD_TIME': '2026-12-22T00:00:00Z'}):
            meta = get_build_metadata()
        self.assertEqual('abcdef12', meta['commit'])
        self.assertEqual('2026-12-22T00:00:00Z', meta['build_time'])
        with patch.dict(os.environ, {}, clear=True):
            meta2 = get_build_metadata()
        self.assertEqual('unknown', meta2['commit'])
        self.assertEqual('unknown', meta2['build_time'])


if __name__ == '__main__':
    unittest.main()

# coding=UTF-8
"""Stage 3 coverage: QR login, live_photo, and forum topic_ids filtering."""
import asyncio
import base64
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]

from module.adapters.webui.contracts import WebUiApiError
from module.adapters.webui.server import AuthProvider, WebUiServer
from module.core.app import Application, DownloadFileName
from module.core.enums import DownloadStatus, DownloadType
from module.core.media_types import matches_allowlist, resolve_message_media_dtype
from module.core.topic_filter import (
    extract_message_topic_id,
    message_matches_topic_filter,
    normalize_topic_ids,
    parse_topic_ids,
    serialize_topic_ids,
)
from module.infra import client as client_mod
from module.downloader import TelegramRestrictedMediaDownloader
from module.domain.transfer_state.models import DownloadTask
from module.infra.client import TelegramRestrictedMediaDownloaderClient
from module.persistence.transfer_store import TransferStatus, TransferStore
from module.transfer.live_watch import LiveWatchManager
from module.transfer.runner import WebTransferRunner
from module.utils.qr_support import generate_qr_svg_data_url
from module.utils.stdio import StatisticalTable


def _make_fake_qr_login(user):
    class FakeQRLogin:
        created = 0

        def __init__(self, _client, _scopes):
            self.url = 'tg://login?token=first'
            self.r = SimpleNamespace(expires=int(time.time()) + 12)
            self.wait_calls = 0
            self.recreate_calls = 0

        async def recreate(self):
            FakeQRLogin.created += 1
            self.recreate_calls += 1
            self.url = f'tg://login?token=gen-{self.recreate_calls}'

        async def wait(self, timeout=None):
            assert timeout is None, 'Kurigram must derive the timeout from the token expiry'
            self.wait_calls += 1
            if self.wait_calls == 1:
                raise asyncio.TimeoutError()
            return user

    return FakeQRLogin


class QrLoginCase(unittest.TestCase):
    def test_generate_qr_svg_data_url_returns_svg_data_url(self):
        data_url = generate_qr_svg_data_url('tg://login?token=abc')
        self.assertTrue(data_url.startswith('data:image/svg+xml;base64,'))
        decoded = base64.b64decode(data_url.split(',', 1)[1]).decode('utf-8')
        self.assertIn('http://www.w3.org/2000/svg', decoded)
        self.assertEqual('', generate_qr_svg_data_url('   '))

    def test_auth_provider_qr_state_timeout_and_submit(self):
        provider = AuthProvider()
        provider.set_qr('data:image/svg+xml;base64,AAA', 'scan', expires_at=123.0)
        state = provider.get_state()
        self.assertEqual('qr', state['step'])
        self.assertEqual('qr', state['auth_mode'])
        self.assertNotIn('qr_url', state)
        self.assertEqual('data:image/svg+xml;base64,AAA', state['qr_image'])
        self.assertEqual(123.0, state['qr_expires_at'])

        # Timed-out wait keeps event state and returns None
        self.assertIsNone(provider.wait_for_input(timeout=0.01))
        provider.submit({'mode': 'phone'})
        self.assertEqual({'mode': 'phone'}, provider.wait_for_input(timeout=1.0))

        # Switching back to phone clears QR fields
        provider.set_step(provider.STEP_PHONE, 'phone')
        phone_state = provider.get_state()
        self.assertEqual('phone', phone_state['step'])
        self.assertEqual('phone', phone_state['auth_mode'])
        self.assertEqual('', phone_state['qr_image'])
        self.assertIsNone(phone_state['qr_expires_at'])

        # cancel_waiters wakes old generation without consuming next submit
        gen = provider.current_wait_generation()
        provider.submit({'step': 'phone', 'mode': 'qr'})
        provider.cancel_waiters()
        self.assertNotEqual(gen, provider.current_wait_generation())
        self.assertIsNone(provider.wait_for_input(timeout=0.01, generation=gen))
        self.assertIsNone(provider.wait_for_input(timeout=0.01))
        provider.submit({'password': 'pw'})
        self.assertEqual(
            {'password': 'pw'},
            provider.wait_for_input(timeout=1.0, generation=provider.current_wait_generation()),
        )

    def test_auth_provider_discards_qr_when_leaving_scan(self):
        provider = AuthProvider()
        for transition in (lambda: provider.set_step(provider.STEP_PASSWORD),
                           lambda: provider.set_error('network error'),
                           lambda: provider.set_done('test user')):
            provider.set_qr('data:image/svg+xml;base64,AAA', expires_at=123.0)
            transition()
            self.assertEqual('', provider.get_state()['qr_image'])
            self.assertIsNone(provider.get_state()['qr_expires_at'])

    def test_qr_timer_keeps_only_input_for_the_same_prompt(self):
        provider = AuthProvider()
        provider.set_qr('test QR')
        action = {'step': 'qr', 'mode': 'phone'}
        provider.submit(action)
        provider.cancel_waiters(keep_input=True)
        self.assertEqual(action, provider.wait_for_input(timeout=0.01))

        provider.submit(action)
        provider.cancel_waiters(keep_input=True)
        provider.set_step(provider.STEP_PASSWORD)
        self.assertIsNone(provider.wait_for_input(timeout=0.01))

    def _make_client(self):
        client = TelegramRestrictedMediaDownloaderClient.__new__(
            TelegramRestrictedMediaDownloaderClient
        )
        client.phone_number = None
        client.phone_code = None
        client.password = None
        return client

    def test_cancel_phone_prompt_releases_the_input_thread(self):
        started = threading.Event()
        released = threading.Event()

        class ObservingProvider(AuthProvider):
            def wait_for_input(self, *args, **kwargs):
                started.set()
                try:
                    return super().wait_for_input(*args, **kwargs)
                finally:
                    released.set()

        provider = ObservingProvider()

        async def run():
            auth = asyncio.create_task(self._make_client().authorize_webui(provider))
            try:
                self.assertTrue(await asyncio.to_thread(started.wait, 1))
                auth.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await auth
                self.assertTrue(await asyncio.to_thread(released.wait, 0.5))
            finally:
                provider.submit({'mode': 'phone'})

        asyncio.run(run())

    def test_authorize_webui_switches_to_qr_and_logs_in(self):
        user = SimpleNamespace(id=42, first_name='Alice')
        provider = AuthProvider()

        def submit_later():
            time.sleep(0.02)
            provider.submit({'mode': 'qr'})

        import threading

        threading.Thread(target=submit_later, daemon=True).start()
        fake_qr = _make_fake_qr_login(user)

        # Simulate a single immediate QR success (no timeout path)
        class ImmediateQR:
            def __init__(self, _client, _scopes):
                self.url = 'tg://login?token=ok'
                self.r = SimpleNamespace(expires=int(time.time()) + 30)
                self.recreate_calls = 0

            async def recreate(self):
                self.recreate_calls += 1

            async def wait(self, timeout=30):
                return user

        client = self._make_client()
        with patch('pyrogram.qrlogin.QRLogin', ImmediateQR):
            result = asyncio.run(
                asyncio.wait_for(client.authorize_webui(provider), timeout=5.0)
            )
        self.assertIs(result, user)
        self.assertEqual('qr', provider.auth_mode)

    def test_authorize_webui_qr_timeout_recreates_and_completes(self):
        user = SimpleNamespace(id=42, first_name='Alice')
        provider = AuthProvider()

        def submit_later():
            time.sleep(0.02)
            provider.submit({'mode': 'qr'})

        import threading

        threading.Thread(target=submit_later, daemon=True).start()
        fake_qr = _make_fake_qr_login(user)
        client = self._make_client()
        with patch('pyrogram.qrlogin.QRLogin', fake_qr):
            result = asyncio.run(
                asyncio.wait_for(client.authorize_webui(provider), timeout=5.0)
            )
        self.assertIs(result, user)
        self.assertGreaterEqual(fake_qr.created, 1)

    def test_authorize_webui_qr_2fa_password(self):
        user = SimpleNamespace(id=42, first_name='Alice')
        provider = AuthProvider()

        def submit_later():
            time.sleep(0.02)
            provider.submit({'mode': 'qr'})
            # Wait until provider enters password step, then submit password
            deadline = time.time() + 2.0
            while time.time() < deadline:
                if provider.get_state()['step'] == AuthProvider.STEP_PASSWORD:
                    provider.submit({'password': 'secret'})
                    return
                time.sleep(0.01)

        import threading

        threading.Thread(target=submit_later, daemon=True).start()

        class TwoFactorQR:
            def __init__(self, _client, _scopes):
                self.url = 'tg://login?token=2fa'
                self.r = SimpleNamespace(expires=int(time.time()) + 30)

            async def recreate(self):
                pass

            async def wait(self, timeout=30):
                raise client_mod.pyrogram.errors.SessionPasswordNeeded()

        client = self._make_client()
        client.get_password_hint = AsyncMock(return_value='hint')
        client.check_password = AsyncMock(return_value=user)
        with patch('pyrogram.qrlogin.QRLogin', TwoFactorQR):
            result = asyncio.run(
                asyncio.wait_for(client.authorize_webui(provider), timeout=5.0)
            )
        self.assertIs(result, user)
        client.check_password.assert_awaited_with('secret')


class LivePhotoCase(unittest.TestCase):
    def test_download_queue_selects_live_or_static_component(self):
        async def run():
            downloader = TelegramRestrictedMediaDownloader.__new__(TelegramRestrictedMediaDownloader)
            downloader.app = SimpleNamespace(
                current_task_num=0, max_download_task=1, get_file_type=lambda *_: 'photo',
            )
            downloader.transfer_store = None
            downloader.release_download_upload_window = lambda _: None
            downloader.prepare_download_upload_meta = AsyncMock(return_value=None)
            selected = []
            downloader.get_media_meta = lambda message, dtype: {
                'id': 55, 'temp': 'temp', 'size': getattr(message, dtype).file_size,
                'name': 'media', 'path': 'media', 'display_size': 'media',
            }

            def record(**kwargs):
                selected.append((kwargs['media_type'], kwargs['file_size']))
                return {'_skip_download': True}

            downloader.create_transfer_item_for_download = record
            message = SimpleNamespace(
                id=55, live_photo=SimpleNamespace(file_size=123), photo=SimpleNamespace(file_size=50),
            )
            with patch.object(DownloadTask, 'LINK_INFO', {}):
                DownloadTask('synthetic', 'single', 1, 0, set(), {})
                for allowed in (['photo', 'live_photo'], ['live_photo'], ['photo']):
                    downloader.app.download_type = allowed
                    await downloader._TelegramRestrictedMediaDownloader__add_task(
                        1, 'single', 'synthetic', message, {'count': 0, 'id': -1},
                    )
            return selected

        self.assertEqual([('live_photo', 123), ('live_photo', 123), ('photo', 50)], asyncio.run(run()))

    def test_live_photo_stat_records_the_downloaded_component(self):
        app = Application.__new__(Application)
        StatisticalTable.__init__(app)
        message = SimpleNamespace(live_photo=object(), photo=object())
        app.get_file_type(message, 'photo.jpg.temp', DownloadStatus.SUCCESS)
        app.get_file_type(message, 'motion.mov.temp', DownloadStatus.SUCCESS)
        self.assertEqual({'photo.jpg.temp'}, app.success_photo)
        self.assertEqual({'motion.mov.temp'}, app.success_live_photo)

    def test_web_transfer_download_keeps_the_effective_photo_selection(self):
        async def run():
            host = SimpleNamespace(
                gc=SimpleNamespace(message_filter={'media_types': {'photo': True}}),
                build_transfer_upload_meta=lambda **_: {'target_link': 'synthetic'},
                create_download_task=AsyncMock(return_value={'status': DownloadStatus.DOWNLOADING}),
            )
            runner = WebTransferRunner(host)
            message = SimpleNamespace(live_photo=object(), photo=object())
            for task, expected in (
                ({}, ['photo']),
                ({'media_types': {'live_photo': True}}, ['live_photo']),
                ({'media_types': {}}, list(DownloadType())),
                ({'media_types': {'text': True}}, []),
            ):
                await runner.create_web_transfer_fallback_download(task, message=message)
                self.assertCountEqual(expected, host.create_download_task.await_args.kwargs['diy_download_type'])

        asyncio.run(run())

    def test_allowlist_and_dtype_resolution(self):
        msg = SimpleNamespace(live_photo=SimpleNamespace(file_size=123), photo=SimpleNamespace(file_size=50))
        self.assertTrue(matches_allowlist(msg, {'live_photo': True, 'photo': False}))
        self.assertTrue(matches_allowlist(msg, {'live_photo': False, 'photo': True}))
        self.assertFalse(matches_allowlist(msg, {'live_photo': False, 'photo': False, 'video': True}))
        self.assertEqual('live_photo', resolve_message_media_dtype(msg, {'live_photo': True, 'photo': True}))
        self.assertEqual('photo', resolve_message_media_dtype(msg, {'live_photo': False, 'photo': True}))
        self.assertIsNone(resolve_message_media_dtype(msg, {'live_photo': False, 'photo': False}))

    def test_live_photo_filename_mov(self):
        msg = SimpleNamespace(
            id=55,
            caption='My Live Moment',
            text=None,
            web_page=None,
            live_photo=SimpleNamespace(file_unique_id='uniq123'),
        )
        dt = DownloadFileName(message=msg, download_type=DownloadType.LIVE_PHOTO)
        filename = dt.get_live_photo_filename()
        self.assertTrue(filename.endswith('.mov'))
        self.assertIn('55', filename)
        self.assertIn('My Live Moment', filename)

    def test_stream_media_selects_live_photo_or_photo_by_download_type(self):
        async def run():
            chosen = []

            class RecordingClient(TelegramRestrictedMediaDownloaderClient):
                async def get_file(self, file_id_obj, **kwargs):
                    chosen.append(file_id_obj)
                    yield b'chunk'

            client = object.__new__(RecordingClient)
            live_media = SimpleNamespace(file_id='LIVE_ID', file_size=10)
            photo_media = SimpleNamespace(file_id='PHOTO_ID', file_size=5)
            msg = SimpleNamespace(live_photo=live_media, photo=photo_media)

            decoded_ids = {'LIVE_ID': 'decoded_live', 'PHOTO_ID': 'decoded_photo'}

            def fake_decode(value):
                return decoded_ids[value]

            with patch.object(client_mod.FileId, 'decode', side_effect=fake_decode):
                chunks_live = [
                    c async for c in client.stream_media(msg, download_type=DownloadType.LIVE_PHOTO)
                ]
                chunks_photo = [
                    c async for c in client.stream_media(msg, download_type=DownloadType.PHOTO)
                ]
            self.assertEqual([b'chunk'], chunks_live)
            self.assertEqual([b'chunk'], chunks_photo)
            self.assertEqual(['decoded_live', 'decoded_photo'], chosen)

        asyncio.run(run())

    def test_closing_live_photo_stream_releases_inner_stream_immediately(self):
        async def run():
            closed = False

            async def get_file(*args, **kwargs):
                nonlocal closed
                try:
                    yield b'chunk'
                finally:
                    closed = True

            client = object.__new__(TelegramRestrictedMediaDownloaderClient)
            client.get_file = get_file
            message = SimpleNamespace(live_photo=SimpleNamespace(file_id='LIVE_ID', file_size=10))
            with patch.object(client_mod.FileId, 'decode'):
                stream = client.stream_media(message, download_type=DownloadType.LIVE_PHOTO)
                self.assertEqual(b'chunk', await anext(stream))
                await stream.aclose()
                self.assertTrue(closed)

        asyncio.run(run())

    def test_statistical_table_tracks_live_photo(self):
        table = StatisticalTable()
        table.success_live_photo.add('a.mov')
        table.failure_live_photo.add('b.mov')
        table.skip_live_photo.add('c.mov')
        self.assertEqual(1, len(table.success_live_photo))
        with patch('module.utils.stdio.PanelTable.print_meta', lambda self: None):
            self.assertTrue(table.print_count_table(export=False))


class ForumTopicFilterCase(unittest.TestCase):
    def test_normalize_and_parse_topic_ids(self):
        self.assertIsNone(normalize_topic_ids(None))
        self.assertIsNone(normalize_topic_ids(''))
        self.assertIsNone(normalize_topic_ids([]))
        self.assertEqual([1, 42], normalize_topic_ids('42, 1, 42'))
        self.assertEqual([2, 5], normalize_topic_ids('[5, 2]'))
        self.assertEqual([7], normalize_topic_ids(7))
        self.assertEqual([3, 4], normalize_topic_ids('3 4'))
        self.assertEqual([3, 4], normalize_topic_ids('3，4'))
        for bad in ('abc', '0', '-1', True, '1, abc'):
            with self.assertRaises(ValueError):
                normalize_topic_ids(bad)
        self.assertEqual('[1, 42]', serialize_topic_ids([42, 1]))
        self.assertEqual([1, 42], parse_topic_ids('[1, 42]'))
        self.assertIsNone(parse_topic_ids('not-json'))

    def test_extract_and_match_topic(self):
        regular = SimpleNamespace(message_thread_id=42, chat=SimpleNamespace(is_forum=True))
        general = SimpleNamespace(message_thread_id=None, chat=SimpleNamespace(is_forum=True))
        non_forum = SimpleNamespace(message_thread_id=None, chat=SimpleNamespace(is_forum=False))
        self.assertEqual(42, extract_message_topic_id(regular))
        self.assertEqual(1, extract_message_topic_id(general))
        self.assertIsNone(extract_message_topic_id(non_forum))

        self.assertTrue(message_matches_topic_filter(regular))
        self.assertTrue(message_matches_topic_filter(regular, topic_ids=[42]))
        self.assertFalse(message_matches_topic_filter(regular, topic_ids=[1, 20]))
        self.assertTrue(message_matches_topic_filter(general, topic_ids=[1]))
        self.assertFalse(message_matches_topic_filter(general, topic_ids=[42]))
        self.assertTrue(message_matches_topic_filter(regular, link_topic_id=42, topic_ids=[42]))
        self.assertFalse(message_matches_topic_filter(regular, link_topic_id=20))

    def test_store_persists_topic_ids_for_tasks_and_watches(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            task_id = store.create_task(
                'https://t.me/forum', 'https://t.me/pikpak_bot', start_id=1, end_id=10,
                topic_ids=[42, 1],
            )
            task = store.get_task(task_id)
            self.assertEqual([1, 42], task['topic_ids'])

            store.upsert_live_transfer_watch(
                watch_id='forward:https://t.me/forum https://t.me/target',
                watch_type='forward',
                source_link='https://t.me/forum',
                target_link='https://t.me/target',
                status=TransferStatus.RUNNING,
                topic_ids=[10],
            )
            watch = store.get_live_transfer_watch('forward:https://t.me/forum https://t.me/target')
            self.assertEqual([10], watch['topic_ids'])

    def test_webui_validates_topic_ids(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            server = WebUiServer(store=store, username='admin', password='pass')
            created = []
            server.operations = SimpleNamespace(
                create_watch=lambda payload: (
                    created.append(payload) or {'watches': [{'id': 'w1'}]}
                ),
                update_watch=lambda watch_id, payload: {'watches': [{'id': watch_id, **payload}]},
            )
            result = server.create_task({
                'source_link': 'https://t.me/forum',
                'start_id': 1,
                'end_id': 5,
                'topic_ids': [42, 1, 42],
            })
            task = store.get_task(result['task_id'])
            self.assertEqual([1, 42], task['topic_ids'])

            with self.assertRaises(WebUiApiError) as ctx:
                server.create_task({
                    'source_link': 'https://t.me/forum',
                    'start_id': 1,
                    'end_id': 5,
                    'topic_ids': 'abc',
                })
            self.assertEqual('invalid_topic_ids', ctx.exception.error_code)

            server.create_watch({
                'type': 'forward',
                'source_link': 'https://t.me/forum',
                'target_link': 'https://t.me/target',
                'topic_ids': '10, 20',
            })
            self.assertEqual([10, 20], created[0]['topic_ids'])

    def test_listen_forward_multi_topic_isolation(self):
        """Two topic rules on the same forum chat must not cross-fire."""
        from module.downloader import TelegramRestrictedMediaDownloader

        downloader = object.__new__(TelegramRestrictedMediaDownloader)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            manager = LiveWatchManager(transfer_store_getter=lambda: store)
            rule_a = '__test_topic10__'
            rule_b = '__test_topic20__'
            parser_results = {
                rule_a: {
                    'source_link': 'https://t.me/c/123/10/100',
                    'target_link': 'https://t.me/target_a',
                    'include_comment': False,
                    'resolve_deep_link': False,
                    'archive_by_author': False,
                    'archive_title_source': 'auto',
                    'topic_ids': [10],
                },
                rule_b: {
                    'source_link': 'https://t.me/c/123/20/200',
                    'target_link': 'https://t.me/target_b',
                    'include_comment': False,
                    'resolve_deep_link': False,
                    'archive_by_author': False,
                    'archive_title_source': 'auto',
                    'topic_ids': [20],
                },
            }
            store.upsert_live_transfer_watch(
                watch_id=f'forward:{rule_a}', watch_type='forward',
                source_link='https://t.me/c/123/10/100', target_link='https://t.me/target_a',
                status=TransferStatus.RUNNING, topic_ids=[10],
            )
            store.upsert_live_transfer_watch(
                watch_id=f'forward:{rule_b}', watch_type='forward',
                source_link='https://t.me/c/123/20/200', target_link='https://t.me/target_b',
                status=TransferStatus.RUNNING, topic_ids=[20],
            )

            async def fake_parse_link(client, link):
                if link == 'https://t.me/target_a':
                    return {'chat_id': 'target-a'}
                if link == 'https://t.me/target_b':
                    return {'chat_id': 'target-b'}
                return {'chat_id': -100123, 'topic_id': None}

            forwarded = []

            async def fake_forward(**kwargs):
                forwarded.append(kwargs)

            downloader.app = SimpleNamespace(client=object())
            downloader.transfer_store = store
            downloader.watch_manager = manager
            downloader.listen_forward_chat = {rule_a: object(), rule_b: object()}
            downloader.handle_media_groups = {}
            downloader.gc = SimpleNamespace(
                forward_type={'video': True, 'photo': True, 'live_photo': True},
                get_deep_link_bot_whitelist=lambda: [],
            )
            downloader._ensure_live_transfer().forward = fake_forward
            downloader.forward = fake_forward
            downloader._log_system_chain = lambda **kwargs: None
            downloader._record_watch_event = lambda *args, **kwargs: None
            downloader.runtime_message_filter = lambda override=None: SimpleNamespace(
                should_pass=lambda message, **kw: True,
                get_reject_reason=lambda message, **kw: None,
                media_types={'video': True, 'photo': True, 'live_photo': True},
            )

            def make_msg(msg_id, thread_id):
                async def no_media_group():
                    raise ValueError

                return SimpleNamespace(
                    id=msg_id,
                    link=f'https://t.me/c/123/{thread_id}/{msg_id}',
                    message_thread_id=thread_id,
                    media_group_id=None,
                    video=SimpleNamespace(file_size=10, file_name='v.mp4'),
                    chat=SimpleNamespace(id=-100123, is_forum=True),
                    caption=None,
                    text=None,
                    web_page=None,
                    get_media_group=no_media_group,
                )

            with patch(
                'module.transfer.live_transfer.parse_link',
                side_effect=fake_parse_link,
            ), patch(
                'module.transfer.live_transfer.parse_forward_watch_rule',
                side_effect=lambda r: parser_results[r],
            ):
                # Topic 10 message -> only target_a
                asyncio.run(downloader.listen_forward(object(), make_msg(101, 10)))
                # Topic 20 message -> only target_b
                asyncio.run(downloader.listen_forward(object(), make_msg(201, 20)))
                # Topic 30 message -> neither
                asyncio.run(downloader.listen_forward(object(), make_msg(301, 30)))

            self.assertEqual(
                ['https://t.me/target_a', 'https://t.me/target_b'],
                [call['target_link'] for call in forwarded],
            )

    def test_listen_download_skips_non_matching_topic(self):
        from module.downloader import TelegramRestrictedMediaDownloader

        downloader = object.__new__(TelegramRestrictedMediaDownloader)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            manager = LiveWatchManager(
                listen_download_chat={'https://t.me/forum': object()},
                transfer_store_getter=lambda: store,
            )
            manager.register_download_watch('-100777', 'download:https://t.me/forum')
            store.upsert_live_transfer_watch(
                watch_id='download:https://t.me/forum', watch_type='download',
                source_link='https://t.me/forum', status=TransferStatus.RUNNING,
                topic_ids=[42],
            )
            download_calls = []

            async def fake_create_download_task(**kwargs):
                download_calls.append(kwargs)
                return {'status': 'ok'}

            downloader.watch_manager = manager
            downloader.transfer_store = store
            downloader.create_download_task = fake_create_download_task
            downloader._message_chain_context = lambda message, watch_id=None: ('t', '-100777', message.id)
            downloader._log_system_chain = lambda **kwargs: None
            downloader.runtime_message_filter = lambda override=None: SimpleNamespace(
                should_pass=lambda m: True,
                get_reject_reason=lambda m: None,
            )
            downloader._watch_media_types_override = lambda watch_id: None

            wrong = SimpleNamespace(
                id=1, link='https://t.me/c/777/10/1', message_thread_id=10,
                chat=SimpleNamespace(id=-100777, is_forum=True),
            )
            right = SimpleNamespace(
                id=2, link='https://t.me/c/777/42/2', message_thread_id=42,
                chat=SimpleNamespace(id=-100777, is_forum=True),
            )
            asyncio.run(downloader.listen_download(object(), wrong))
            asyncio.run(downloader.listen_download(object(), right))
            self.assertEqual(['https://t.me/c/777/42/2'], [c['message_ids'] for c in download_calls])
            events, total = store.list_live_watch_events('download:https://t.me/forum')
            self.assertEqual(1, total)
            self.assertEqual('skipped', events[0]['status'])

    def test_runner_range_task_filters_by_topic_ids(self):
        async def run():
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
                store = TransferStore(directory=directory)
                task_id = store.create_task(
                    'https://t.me/forum', 'https://t.me/pikpak_bot',
                    start_id=1, end_id=2, topic_ids=[42],
                )
                store.update_task(task_id, status=TransferStatus.RUNNING)
                transferred = []

                async def fake_transfer(**kwargs):
                    transferred.append(kwargs.get('range_message_id'))
                    return False

                host = SimpleNamespace(
                    transfer_store=store,
                    web_task_manager=None,
                    uploader=object(),
                    app=SimpleNamespace(client=SimpleNamespace()),
                    parse_web_transfer_link=AsyncMock(
                        side_effect=[{'chat_id': -100123}, {'chat_id': -100456}]
                    ),
                    find_resumable_transfer_item=lambda *args, **kwargs: None,
                    wait_between_transfer_messages=AsyncMock(),
                    get_web_transfer_range_message=AsyncMock(
                        side_effect=lambda chat_id, message_id, task_id=None: SimpleNamespace(
                            id=message_id,
                            message_thread_id=1 if message_id == 1 else 42,
                            chat=SimpleNamespace(id=-100123, is_forum=True),
                            media_group_id=None,
                        )
                    ),
                    transfer_message_to_web_target=fake_transfer,
                    skip_missing_web_transfer_range_message=lambda **kwargs: None,
                    transfer_web_discussion_replies_to_target=AsyncMock(return_value=(0, 0)),
                )
                host.skip_transfer_item_for_media_type = lambda **kw: store.add_item(
                    task_id=task_id,
                    source_chat_id=kw['origin_chat_id'],
                    source_message_id=getattr(kw['message'], 'id', None),
                    range_message_id=kw.get('range_message_id'),
                    source_link=kw['source_link'],
                    target_link='https://t.me/pikpak_bot',
                    media_type='filtered',
                    phase='skipped',
                    status=TransferStatus.SKIPPED,
                    error_message=kw['reject_reason'],
                )
                runner = WebTransferRunner(host)
                with patch.object(runner, 'resume_orphan_resumable_items', new=AsyncMock()):
                    await runner.process_task(task_id)

                self.assertEqual([2], transferred)
                items = store.list_items(task_id)
                msg1_items = [i for i in items if i.get('range_message_id') == 1]
                self.assertTrue(msg1_items)
                self.assertEqual(TransferStatus.SKIPPED, msg1_items[0]['status'])

        asyncio.run(run())


if __name__ == '__main__':
    unittest.main()

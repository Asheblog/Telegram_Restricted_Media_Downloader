import asyncio
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]

from module.core.app import Application
from module.infra.client import TelegramRestrictedMediaDownloaderSession
from unit_tests.support.downloader_factory import build_downloader


def test_explicit_session_stop_does_not_resend_in_flight_rpc():
    async def run():
        session = TelegramRestrictedMediaDownloaderSession.__new__(TelegramRestrictedMediaDownloaderSession)
        session.is_started = asyncio.Event()
        session.is_started.set()
        session.client = SimpleNamespace(name='test')
        session._must_stay_stopped = False
        session.WAIT_TIMEOUT = 0
        calls = 0

        async def send(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                session._must_stay_stopped = True
                session.is_started.clear()
                raise TimeoutError('Session stopped before an answer arrived')
            return 'unexpected resend'

        session.send = send
        with pytest.raises(TimeoutError, match='Session stopped before an answer arrived'):
            await session.invoke(SimpleNamespace(QUALNAME='test.Query'), retries=2, retry_delay=0)
        assert calls == 1

    asyncio.run(run())


def test_shutdown_stops_the_bot_transport_as_well_as_the_user():
    user = SimpleNamespace(is_connected=True, stop=AsyncMock())
    bot = SimpleNamespace(is_connected=True, stop=AsyncMock())
    downloader = build_downloader(app=SimpleNamespace(client=user), bot=SimpleNamespace(bot=bot))
    downloader._safe_stop_clients()
    bot.stop.assert_awaited_once()
    user.stop.assert_awaited_once()


def test_build_client_surfaces_prefetch_provider_errors(tmp_path):
    app = Application.__new__(Application)
    app.has_telegram_api_credentials = lambda: True
    app.api_id = 1
    app.api_hash = 'test'
    app.enable_proxy = False
    app.work_directory = str(tmp_path)
    app.max_download_task = 1
    app.client_factory = Mock(return_value=SimpleNamespace(download_prefetch_chunks=4))
    app.download_prefetch_provider = Mock(side_effect=ValueError('invalid prefetch setting'))
    with pytest.raises(ValueError, match='invalid prefetch setting'):
        app.build_client()

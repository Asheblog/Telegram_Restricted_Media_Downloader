# coding=UTF-8
"""WebUI assets, Vite SPA serving, /assets/* caching, SSE /api/events and version exposure."""
import gzip
import http.client
import json
import socket
import sys
import tempfile
import time
import unittest
from unittest.mock import MagicMock, patch

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
_ORIGINAL_ARGV = sys.argv
sys.argv = [_ORIGINAL_ARGV[0]]

from module import __version__  # noqa: E402
from module.adapters.webui import static_assets  # noqa: E402
from module.adapters.webui.server import WebUiServer  # noqa: E402
from module.persistence.transfer_store import TransferStore  # noqa: E402

sys.argv = _ORIGINAL_ARGV


class WebUiAssetsCase(unittest.TestCase):
    @staticmethod
    def _login_cookie(server):
        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        try:
            conn.request(
                'POST',
                '/api/auth/login',
                body=json.dumps({'username': 'admin', 'password': 'pass', 'remember_me': True}),
                headers={'Content-Type': 'application/json'},
            )
            response = conn.getresponse()
            response.read()
            return response.getheader('Set-Cookie').split(';', 1)[0]
        finally:
            conn.close()

    @staticmethod
    def _open_sse(server, cookie):
        sock = socket.create_connection((server.host, server.port), timeout=3)
        request = (
            f'GET /api/events HTTP/1.1\r\n'
            f'Host: {server.host}:{server.port}\r\n'
            f'Cookie: {cookie}\r\n'
            f'Accept: text/event-stream\r\n\r\n'
        )
        sock.sendall(request.encode('ascii'))
        return sock

    def _open_ready_sse(self, server, cookie):
        sock = self._open_sse(server, cookie)
        self._read_until(sock, b'event: ready')
        deadline = time.monotonic() + 1.0
        while not server._sse_streams and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(server._sse_streams, 'SSE stream was not registered in time')
        return sock

    @staticmethod
    def _read_until(sock, marker, timeout=2.5):
        deadline = time.monotonic() + timeout
        data = b''
        while marker not in data:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(f'timed out waiting for {marker!r}; got {data!r}')
            sock.settimeout(remaining)
            try:
                chunk = sock.recv(4096)
            except socket.timeout:
                continue
            if not chunk:
                raise AssertionError(f'connection closed before {marker!r}; got {data!r}')
            data += chunk
        return data

    @staticmethod
    def _wait_closed(sock, timeout=2.5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            sock.settimeout(max(0.01, deadline - time.monotonic()))
            try:
                chunk = sock.recv(4096)
            except socket.timeout:
                return False
            if not chunk:
                return True
        return False

    def test_unified_responsive_spa_and_login_page(self):
        html = static_assets.WEB_UI_HTML
        mobile = static_assets.WEB_UI_MOBILE_HTML
        login = static_assets.LOGIN_PAGE_HTML
        self.assertIn('<!doctype html>', html.lower())
        self.assertIn('id="root"', html)
        self.assertEqual(html, mobile)
        self.assertIn('<!doctype html>', login.lower())
        self.assertIn('id="root"', login)

    def test_spa_assets_served_with_immutable_cache_and_gzip(self):
        server = WebUiServer(store=MagicMock(), username='admin', password='pass')
        server.start(open_browser=False)
        self.addCleanup(server.stop)

        js_name = sorted(static_assets.ASSETS_DIR.glob('*.js'))[0].name
        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        conn.request(
            'GET',
            f'/assets/{js_name}',
            headers={'Accept-Encoding': 'gzip'},
        )
        resp = conn.getresponse()
        raw = resp.read()
        headers = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()

        self.assertEqual(200, resp.status)
        self.assertEqual('gzip', headers.get('content-encoding'))
        self.assertIn('immutable', headers.get('cache-control', ''))
        self.assertEqual('nosniff', headers.get('x-content-type-options'))
        decompressed = gzip.decompress(raw).decode('utf-8')
        self.assertGreater(len(decompressed), 1000)

    def test_mobile_ua_gets_same_unified_spa_html(self):
        server = WebUiServer(store=MagicMock(), username='admin', password='pass')
        server.start(open_browser=False)
        self.addCleanup(server.stop)

        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        conn.request(
            'POST',
            '/api/auth/login',
            body=json.dumps({'username': 'admin', 'password': 'pass', 'remember_me': True}),
            headers={'Content-Type': 'application/json'},
        )
        login_resp = conn.getresponse()
        login_resp.read()
        cookie = login_resp.getheader('Set-Cookie').split(';', 1)[0]
        conn.close()

        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        conn.request(
            'GET',
            '/',
            headers={
                'Cookie': cookie,
                'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile',
            },
        )
        resp = conn.getresponse()
        mobile_body = resp.read().decode('utf-8')
        conn.close()
        self.assertEqual(200, resp.status)
        self.assertEqual(static_assets.WEB_UI_HTML, mobile_body)

    def test_sse_events_endpoint_requires_auth_and_streams_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TransferStore(directory=tmp)
            server = WebUiServer(store=store, username='admin', password='pass')
            server.start(open_browser=False)
            try:
                # Unauthenticated request must get 401
                conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
                conn.request('GET', '/api/events?once=1')
                unauth = conn.getresponse()
                unauth.read()
                conn.close()
                self.assertEqual(401, unauth.status)

                # Login and open SSE once
                conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
                conn.request(
                    'POST',
                    '/api/auth/login',
                    body=json.dumps({'username': 'admin', 'password': 'pass', 'remember_me': True}),
                    headers={'Content-Type': 'application/json'},
                )
                login_resp = conn.getresponse()
                login_resp.read()
                cookie = login_resp.getheader('Set-Cookie').split(';', 1)[0]
                conn.close()

                conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
                conn.request('GET', '/api/events?once=1', headers={'Cookie': cookie})
                resp = conn.getresponse()
                body = resp.read().decode('utf-8')
                headers = {k.lower(): v for k, v in resp.getheaders()}
                conn.close()

                self.assertEqual(200, resp.status)
                self.assertIn('text/event-stream', headers.get('content-type', ''))
                self.assertEqual('no', headers.get('x-accel-buffering'))
                self.assertIn('event: ready', body)
                self.assertIn('event: snapshot', body)
                self.assertIn(__version__, body)
            finally:
                server.stop()
                store.close()

    def test_sse_emits_change_when_same_row_is_updated(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            task_id = store.create_task('https://t.me/source/1', 'https://t.me/pikpak_bot')
            server = WebUiServer(store=store, username='admin', password='pass')
            server.start(open_browser=False)
            sock = None
            try:
                cookie = self._login_cookie(server)
                with patch(
                    'module.adapters.webui.handlers.events._EVENT_POLL_INTERVAL_SECONDS',
                    0.05,
                ):
                    sock = self._open_ready_sse(server, cookie)

                    store.update_task(task_id, completed_items=7)

                    data = self._read_until(sock, b'event: change')
                    self.assertIn(b'event: change', data)
            finally:
                if sock is not None:
                    sock.close()
                server.stop()
                store.close()

    def test_sse_stream_closes_after_session_expires(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            server = WebUiServer(store=store, username='admin', password='pass')
            server.start(open_browser=False)
            sock = None
            try:
                expiry = int(time.time()) + 2
                payload = f'{expiry}.nonce-for-expiry-test'
                token = f'{payload}.{server._sign_session_payload(payload)}'
                cookie = f'{server.SESSION_COOKIE_NAME}={token}'
                with patch(
                    'module.adapters.webui.handlers.events._EVENT_POLL_INTERVAL_SECONDS',
                    0.05,
                ):
                    sock = self._open_ready_sse(server, cookie)
                    self.assertTrue(
                        self._wait_closed(sock, timeout=4.0),
                        'SSE stream must close once its session token expires',
                    )
            finally:
                if sock is not None:
                    sock.close()
                server.stop()
                store.close()

    def test_sse_stream_stops_and_releases_slot_on_server_stop(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            server = WebUiServer(store=store, username='admin', password='pass')
            server.start(open_browser=False)
            sock = None
            try:
                cookie = self._login_cookie(server)
                sock = self._open_ready_sse(server, cookie)
                server.stop()
                self.assertTrue(
                    self._wait_closed(sock, timeout=2.0),
                    'SSE stream must close promptly when server stops',
                )
                deadline = time.monotonic() + 2.0
                while server._sse_streams and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertEqual({}, server._sse_streams)
            finally:
                if sock is not None:
                    sock.close()
                server.stop()
                store.close()

    def test_sse_stream_cap_evicts_oldest_stream(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            server = WebUiServer(store=store, username='admin', password='pass')
            server.start(open_browser=False)
            sockets = []
            try:
                cookie = self._login_cookie(server)
                with patch(
                    'module.adapters.webui.handlers.events._EVENT_POLL_INTERVAL_SECONDS',
                    0.05,
                ), patch('module.adapters.webui.handlers.events.MAX_SSE_STREAMS', 2):
                    first = self._open_ready_sse(server, cookie)
                    sockets.append(first)
                    second = self._open_ready_sse(server, cookie)
                    sockets.append(second)
                    third = self._open_sse(server, cookie)
                    sockets.append(third)
                    data = self._read_until(third, b'event: ready')
                    self.assertIn(b'200', data.split(b'\r\n', 1)[0])

                    self.assertTrue(
                        self._wait_closed(first, timeout=2.0),
                        'oldest SSE stream should be evicted when the cap is reached',
                    )
                    second.settimeout(0.25)
                    with self.assertRaises(socket.timeout):
                        second.recv(4096)
            finally:
                for sock in sockets:
                    sock.close()
                server.stop()
                store.close()

    def test_settings_exposes_real_version(self):
        server = WebUiServer(
            store=MagicMock(),
            settings_provider=lambda: {'api_id': '123', 'api_hash': 'secret', 'password': 'pw'},
            username='admin',
            password='pass',
        )
        server.start(open_browser=False)
        self.addCleanup(server.stop)

        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        conn.request(
            'POST',
            '/api/auth/login',
            body=json.dumps({'username': 'admin', 'password': 'pass', 'remember_me': True}),
            headers={'Content-Type': 'application/json'},
        )
        login_resp = conn.getresponse()
        login_resp.read()
        cookie = login_resp.getheader('Set-Cookie').split(';', 1)[0]
        conn.close()

        conn = http.client.HTTPConnection(server.host, server.port, timeout=5)
        conn.request('GET', '/api/settings', headers={'Cookie': cookie, 'Accept-Encoding': 'gzip'})
        resp = conn.getresponse()
        raw = resp.read()
        headers = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()

        self.assertEqual(200, resp.status)
        if headers.get('content-encoding') == 'gzip':
            raw = gzip.decompress(raw)
        data = json.loads(raw.decode('utf-8'))
        self.assertEqual(__version__, data.get('version'))
        self.assertEqual(__version__, data.get('schema', {}).get('app_version'))


if __name__ == '__main__':
    unittest.main()

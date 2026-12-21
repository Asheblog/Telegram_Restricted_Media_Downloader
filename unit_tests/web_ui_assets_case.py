# coding=UTF-8
"""WebUI assets, Vite SPA serving, /assets/* caching, SSE /api/events and version exposure."""
import gzip
import http.client
import json
import sys
import tempfile
import unittest
from unittest.mock import MagicMock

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

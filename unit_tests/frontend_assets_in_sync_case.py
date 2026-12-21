# coding=UTF-8
"""前端资源守门：验证 Vite SPA 构建产物完整且统一响应式。"""
import sys
import unittest

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
_ORIGINAL_ARGV = sys.argv
sys.argv = [_ORIGINAL_ARGV[0]]

from module.adapters.webui import static_assets  # noqa: E402

sys.argv = _ORIGINAL_ARGV


class FrontendAssetsInSyncCase(unittest.TestCase):
    def test_vite_spa_bundle_exists_and_unified(self):
        html = static_assets.WEB_UI_HTML
        mobile = static_assets.WEB_UI_MOBILE_HTML
        login = static_assets.LOGIN_PAGE_HTML
        self.assertEqual(html, mobile, "单响应式 SPA：移动端与桌面端必须共用同一份 index.html")
        self.assertIn('<div id="root"></div>', html)
        self.assertIn('<div id="root"></div>', login)
        self.assertTrue(static_assets.ASSETS_DIR.is_dir(), "assets/ 目录必须存在")
        js_files = list(static_assets.ASSETS_DIR.glob("*.js"))
        css_files = list(static_assets.ASSETS_DIR.glob("*.css"))
        self.assertTrue(js_files, "Vite 必须产出 assets/*.js")
        self.assertTrue(css_files, "Vite 必须产出 assets/*.css")

    def test_static_asset_lookup_and_traversal_guard(self):
        js_files = sorted(static_assets.ASSETS_DIR.glob("*.js"))
        sample = js_files[0].name
        loaded = static_assets.load_static_asset(f"assets/{sample}")
        self.assertIsNotNone(loaded)
        data, mime = loaded
        self.assertGreater(len(data), 100)
        self.assertIn("javascript", mime)

        for bad in (
            "",
            "../index.html",
            "assets/../index.html",
            "assets\\main.js",
            "index.html",
            "/etc/passwd",
            "assets/does-not-exist-12345.js",
        ):
            self.assertIsNone(static_assets.load_static_asset(bad), bad)

    def test_font_lookup_rejects_path_traversal(self):
        for bad in ("../secrets.txt", "a/b.woff2", "a\\b.woff2", "", "nope.woff2"):
            self.assertIsNone(static_assets.load_font(bad), bad)


if __name__ == "__main__":
    unittest.main()

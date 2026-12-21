# coding=UTF-8
"""WebUI 静态资源加载器（Vite 单页应用产物）。

## 真源与产物
- 源码唯一真源：仓库根 `frontend/`（React 19 + TypeScript + Vite + Tailwind v4）。
- 构建产物：`module/adapters/webui/dist/webui/`，包含：
  - `index.html`（唯一响应式 SPA 入口，桌面/平板/移动共用）
  - `login.html`（独立登录入口页）
  - `assets/*.js`, `assets/*.css`（带内容哈希的静态资源）
  - `fonts/*.woff2`（按需离线字体）

## 兼容性
- Nuitka 单文件包通过 `__compiled__.containing_dir` 定位 `dist/webui`。
- `WEB_UI_HTML`、`WEB_UI_MOBILE_HTML`、`LOGIN_PAGE_HTML`、`load_font()`、`font_names()`、
  `clear_cache()` 保持既有接口，其中 `WEB_UI_MOBILE_HTML` 指向同一份响应式 `index.html`
  （彻底移除旧的 UA 分支与双端重复脚本）。
"""
from __future__ import annotations

import pathlib
import threading
from typing import Optional


def _resource_base() -> pathlib.Path:
    """资源根目录（优先 Nuitka 冻结包所在目录）。"""
    compiled = globals().get("__compiled__")
    if compiled is not None:
        containing_dir = getattr(compiled, "containing_dir", None)
        if containing_dir:
            candidate = pathlib.Path(containing_dir)
            if candidate.is_dir():
                return candidate
    return pathlib.Path(__file__).resolve().parent


HERE = _resource_base()
BUNDLE_DIR = HERE / "dist" / "webui"
FONTS_DIR = BUNDLE_DIR / "fonts"
ASSETS_DIR = BUNDLE_DIR / "assets"
INDEX_HTML_FILE = BUNDLE_DIR / "index.html"
LOGIN_HTML_FILE = BUNDLE_DIR / "login.html"
# 保留常量名以兼容既有脚本引用（现在指向 Vite 主入口 index.html）。
BUNDLE_FILE = INDEX_HTML_FILE

_ALLOWED_ASSET_PREFIXES = ("assets/", "fonts/")
_MIME_BY_EXT = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}

_lock = threading.Lock()
_cache: Optional[dict] = None


def _read_text(path: pathlib.Path, label: str) -> str:
    if not path.is_file():
        raise RuntimeError(
            f"WebUI 构建产物缺失（{label}）：{path}。"
            "请先运行 `npm --prefix frontend run build` 重新生成 dist/webui。"
        )
    return path.read_text(encoding="utf-8")


def _load_bundle() -> dict:
    global _cache
    with _lock:
        if _cache is not None:
            return _cache
        index_html = _read_text(INDEX_HTML_FILE, "index.html")
        login_path = LOGIN_HTML_FILE if LOGIN_HTML_FILE.is_file() else INDEX_HTML_FILE
        login_html = _read_text(login_path, "login.html")
        _cache = {
            "web_ui_html": index_html,
            "web_ui_mobile_html": index_html,
            "login_page_html": login_html,
        }
        return _cache


def clear_cache() -> None:
    """清缓存（测试或热重载用）。"""
    global _cache
    with _lock:
        _cache = None


def _safe_resolve_asset(subpath: str) -> Optional[pathlib.Path]:
    if not subpath or "\\" in subpath or "\x00" in subpath:
        return None
    normalized = subpath.lstrip("/")
    if ".." in normalized.split("/"):
        return None
    if not any(normalized.startswith(prefix) for prefix in _ALLOWED_ASSET_PREFIXES):
        return None
    candidate = (BUNDLE_DIR / normalized).resolve()
    try:
        bundle_root = BUNDLE_DIR.resolve()
    except OSError:
        return None
    if bundle_root not in candidate.parents:
        return None
    if not candidate.is_file():
        return None
    return candidate


def load_static_asset(subpath: str) -> Optional[tuple[bytes, str]]:
    """Read a static asset under dist/webui/assets/ or dist/webui/fonts/."""
    path = _safe_resolve_asset(subpath)
    if path is None:
        return None
    mime = _MIME_BY_EXT.get(path.suffix.lower(), "application/octet-stream")
    try:
        return path.read_bytes(), mime
    except OSError:
        return None


def _font_files() -> list[pathlib.Path]:
    if FONTS_DIR.is_dir():
        return sorted(
            p for p in FONTS_DIR.iterdir()
            if p.suffix in (".woff2", ".woff", ".ttf")
        )
    return []


def load_font(filename: str) -> Optional[bytes]:
    """按文件名取字体原始字节；不存在返回 None。"""
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return None
    for path in _font_files():
        if path.name == filename:
            try:
                return path.read_bytes()
            except OSError:
                return None
    return None


def font_names() -> list[str]:
    return [p.name for p in _font_files()]


def __getattr__(name: str):
    mapping = {
        "WEB_UI_HTML": "web_ui_html",
        "WEB_UI_MOBILE_HTML": "web_ui_mobile_html",
        "LOGIN_PAGE_HTML": "login_page_html",
    }
    if name in mapping:
        return _load_bundle()[mapping[name]]
    raise AttributeError(name)


__all__ = [
    "HERE",
    "BUNDLE_DIR",
    "BUNDLE_FILE",
    "FONTS_DIR",
    "ASSETS_DIR",
    "INDEX_HTML_FILE",
    "LOGIN_HTML_FILE",
    "WEB_UI_HTML",
    "WEB_UI_MOBILE_HTML",
    "LOGIN_PAGE_HTML",
    "clear_cache",
    "load_font",
    "load_static_asset",
    "font_names",
]

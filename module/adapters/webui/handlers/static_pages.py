# coding=UTF-8
"""HTML shell, login page, static bundle assets (/assets/*), and font serving."""

from http import HTTPStatus

from module.adapters.webui.contracts import is_spa_page_path
from module.adapters.webui.http_support import GZIP_MIN_BYTES, accepts_gzip
from module.adapters.webui.static_assets import (
    load_font,
    load_static_asset,
)
import gzip


def handle_get(handler, server, parsed) -> bool:
    """Serve static assets, fonts, and SPA pages before API auth gate."""
    if parsed.path.startswith('/assets/'):
        subpath = parsed.path.lstrip('/')
        _send_static_asset(handler, subpath)
        return True

    if parsed.path.startswith('/fonts/'):
        filename = parsed.path[len('/fonts/'):]
        if filename and '/' not in filename:
            _send_font(handler, filename)
            return True
        handler._send_error('invalid_font_path', 'Invalid font path.', HTTPStatus.BAD_REQUEST)
        return True

    if parsed.path == '/favicon.ico':
        favicon = load_static_asset('assets/favicon.svg')
        if favicon is not None:
            data, mime = favicon
            _send_immutable_bytes(handler, data, mime, compressible=True)
            return True
        static_favicon = load_static_asset('assets/favicon.ico')
        if static_favicon is not None:
            data, mime = static_favicon
            _send_immutable_bytes(handler, data, mime, compressible=False)
            return True
        handler._send_error('not_found', 'Not found.', HTTPStatus.NOT_FOUND)
        return True

    if is_spa_page_path(parsed.path):
        if not handler._check_page_auth():
            _send_login_page(handler)
            return True
        _send_html(handler)
        return True

    return False


def _send_immutable_bytes(handler, payload: bytes, mime: str, *, compressible: bool) -> None:
    data = payload or b''
    headers: list[tuple[str, str]] = []
    if compressible and len(data) >= GZIP_MIN_BYTES:
        headers.append(('vary', 'accept-encoding'))
        if accepts_gzip(handler):
            data = gzip.compress(data, compresslevel=5)
            headers.append(('content-encoding', 'gzip'))
    handler.send_response(HTTPStatus.OK)
    handler.send_header('content-type', mime)
    handler.send_header('cache-control', 'public, max-age=31536000, immutable')
    for name, value in headers:
        handler.send_header(name, value)
    handler.send_header('content-length', str(len(data)))
    handler.end_headers()
    handler._safe_write(data)


def _send_static_asset(handler, subpath: str) -> None:
    asset = load_static_asset(subpath)
    if asset is None:
        handler._send_error('asset_not_found', 'Asset not found.', HTTPStatus.NOT_FOUND)
        return
    data, mime = asset
    compressible = any(
        mime.startswith(prefix) for prefix in ('application/javascript', 'text/css', 'image/svg+xml', 'application/json')
    )
    _send_immutable_bytes(handler, data, mime, compressible=compressible)


def _send_font(handler, filename: str) -> None:
    """Serve raw font bytes directly with immutable cache headers."""
    font_bytes = load_font(filename)
    if not font_bytes:
        handler._send_error('font_not_found', 'Font not found.', HTTPStatus.NOT_FOUND)
        return
    ext = filename.rsplit('.', 1)[-1] if '.' in filename else 'woff2'
    mime = {
        'woff2': 'font/woff2',
        'woff': 'font/woff',
        'ttf': 'font/truetype',
    }.get(ext, 'font/woff2')
    _send_immutable_bytes(handler, font_bytes, mime, compressible=False)


def _send_login_page(handler) -> None:
    from module.adapters.webui import static_assets
    data = static_assets.LOGIN_PAGE_HTML.encode('utf-8')
    handler.send_response(HTTPStatus.OK)
    handler.send_header('content-type', 'text/html; charset=utf-8')
    handler.send_header('cache-control', 'no-store')
    handler.send_header('content-length', str(len(data)))
    handler.end_headers()
    handler._safe_write(data)


def _send_html(handler) -> None:
    """Serve unified responsive SPA HTML (no User-Agent branching)."""
    from module.adapters.webui import static_assets
    data = static_assets.WEB_UI_HTML.encode('utf-8')
    handler.send_response(HTTPStatus.OK)
    handler._write_pending_cookie()
    handler.send_header('content-type', 'text/html; charset=utf-8')
    handler.send_header('cache-control', 'no-store')
    handler.send_header('content-length', str(len(data)))
    handler.end_headers()
    handler._safe_write(data)

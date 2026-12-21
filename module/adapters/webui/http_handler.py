# coding=UTF-8
"""HTTP request handler factory for WebUI.

Extracted from ``WebUiServer.start()`` so ``server.py`` stays focused on
business wiring and auth/session policy while this module owns the stdlib
``BaseHTTPRequestHandler`` shell, response compression, and security headers.
"""
from __future__ import annotations

import gzip
import json
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse

from module.adapters.webui.contracts import WebUiApiError
from module.adapters.webui.http_support import (
    GZIP_MIN_BYTES,
    accepts_gzip,
    declared_length,
)
from module.adapters.webui.security import is_cross_origin_request


def _accepts_gzip(handler) -> bool:
    return accepts_gzip(handler)


def build_request_handler(server):
    """Return a configured ``BaseHTTPRequestHandler`` subclass bound to ``server``."""

    class Handler(BaseHTTPRequestHandler):
        # 不泄露 stdlib / Python 版本指纹（`Server: BaseHTTP/1.0 Python/3.x`）。
        server_version = "trmd-webui"

        # 请求读取超时。必须设：请求进入时会按 Content-Length 预读 body
        # （见 `_consume_request_body`），若客户端声明了长度却一直不发，
        # 不设超时就会无界阻塞工作线程。超时由 stdlib 记 warning 并关闭连接。
        timeout = 10.0
        sys_version = ""
        # stdlib 默认 HTTP/0.9 会在解析失败时抑制全部响应头（连状态行都没有，
        # 反向代理会判为 invalid upstream response）；抬到 HTTP/1.0 保证
        # 非法请求行也能拿到带状态行 + 安全头的正规响应。
        default_request_version = "HTTP/1.0"
        _response_started = False

        def log_message(self, fmt, *args):
            server.diagnostic.info("[WebUI] " + fmt, *args)

        def log_error(self, fmt, *args):
            server.diagnostic.warning("[WebUI] " + fmt, *args)

        def version_string(self) -> str:
            return self.server_version

        def send_response_only(self, code, message=None):
            self._response_started = True
            super().send_response_only(code, message)

        def end_headers(self):
            """Attach the security headers to every response, including errors."""
            for name, value in server.security_headers(self):
                self.send_header(name, value)
            super().end_headers()

        def send_error(self, code, message=None, explain=None):
            """JSON error body instead of the stdlib HTML error page."""
            try:
                fallback = HTTPStatus(code).phrase
            except ValueError:
                fallback = "Error"
            detail = str(message or fallback)
            if detail.startswith("Unsupported method"):
                detail = "Unsupported method."
            self.log_error("code %s, message %s", code, message)
            self.close_connection = True
            self._send_json(
                {
                    "error_code": f"http_{int(code)}",
                    "error": detail,
                },
                code,
                {"connection": "close"},
            )

        def _send_auth_required(self):
            self._send_json(
                {
                    "error_code": "auth_required",
                    "error": "Authentication required.",
                },
                HTTPStatus.UNAUTHORIZED,
            )

        def _write_pending_cookie(self):
            cookie = getattr(self, "_pending_cookie", None)
            if cookie:
                self.send_header("Set-Cookie", cookie)
                self._pending_cookie = None

        def _try_authorize(self):
            """Check and apply auth silently. Returns True if authorized."""
            if not server.auth_enabled:
                return True
            session_token = server._get_request_cookie(
                self, server.SESSION_COOKIE_NAME
            )
            return bool(
                session_token and server.validate_session_token(session_token)
            )

        def _check_auth(self):
            """Auth gate: only exact POST /api/auth/login is exempt; all else 401."""
            path = urlparse(self.path).path
            if self.command == "POST" and path == "/api/auth/login":
                return True
            if self._try_authorize():
                return True
            self._send_auth_required()
            return False

        def _check_request_origin(self):
            """Reject browser-declared cross-site state-changing requests (CSRF)."""
            if not is_cross_origin_request(self):
                return True
            server.diagnostic.warning(
                f"[WebUI] 已拒绝跨站状态变更请求: {self.path}"
            )
            self._send_error(
                "cross_origin_forbidden",
                "Cross-origin request rejected.",
                HTTPStatus.FORBIDDEN,
            )
            return False

        def _send_setup_required(self):
            self._send_json(
                {
                    "error_code": "setup_required",
                    "error": "请先完成初始化配置。",
                },
                HTTPStatus.CONFLICT,
            )

        def _check_setup_ready(self):
            path = urlparse(self.path).path
            if not path.startswith("/api/"):
                return True
            if server.is_setup_path_allowed(path):
                return True
            if server.is_setup_ready():
                return True
            self._send_setup_required()
            return False

        def _check_page_auth(self):
            """Check auth silently — returns bool without sending error response."""
            return self._try_authorize()

        def _safe_write(self, data: bytes) -> None:
            """Never let a half-dead client socket turn into a stderr traceback."""
            try:
                self.wfile.write(data)
                self.wfile.flush()
            except OSError:
                self.close_connection = True

        def _begin_response(self, status) -> bool:
            """Start a response; False when headers were already flushed."""
            if self._response_started:
                self.close_connection = True
                return False
            try:
                self.send_response(status)
            except OSError:
                self.close_connection = True
                return False
            return True

        def _maybe_gzip(
            self, data: bytes, content_type: str, *, compressible: bool = True
        ) -> tuple[bytes, list[tuple[str, str]]]:
            if (
                compressible
                and len(data) >= GZIP_MIN_BYTES
                and _accepts_gzip(self)
            ):
                return gzip.compress(data, compresslevel=5), [
                    ("content-encoding", "gzip"),
                    ("vary", "accept-encoding"),
                ]
            return data, []

        def _send_json(self, payload, status=HTTPStatus.OK, extra_headers=None):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            data, compress_headers = self._maybe_gzip(
                raw, "application/json; charset=utf-8"
            )
            if not self._begin_response(status):
                return
            try:
                self._write_pending_cookie()
                for name, value in (extra_headers or {}).items():
                    self.send_header(name, value)
                self.send_header("content-type", "application/json; charset=utf-8")
                self.send_header("cache-control", "no-store")
                for name, value in compress_headers:
                    self.send_header(name, value)
                self.send_header("content-length", str(len(data)))
                self.end_headers()
            except OSError:
                self.close_connection = True
                return
            self._safe_write(data)

        def _send_text_download(self, content: str, filename: str):
            data = (content or "").encode("utf-8")
            if not self._begin_response(HTTPStatus.OK):
                return
            try:
                self._write_pending_cookie()
                self.send_header("content-type", "text/plain; charset=utf-8")
                self.send_header(
                    "content-disposition", f'attachment; filename="{filename}"'
                )
                self.send_header("cache-control", "no-store")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
            except OSError:
                self.close_connection = True
                return
            self._safe_write(data)

        def _send_json_download(self, payload, filename: str):
            data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            if not self._begin_response(HTTPStatus.OK):
                return
            try:
                self._write_pending_cookie()
                self.send_header("content-type", "application/json; charset=utf-8")
                self.send_header(
                    "content-disposition", f'attachment; filename="{filename}"'
                )
                self.send_header("cache-control", "no-store")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
            except OSError:
                self.close_connection = True
                return
            self._safe_write(data)

        def _send_bytes_download(
            self, data: bytes, filename: str, content_type: str
        ):
            payload = data or b""
            if not self._begin_response(HTTPStatus.OK):
                return
            try:
                self._write_pending_cookie()
                self.send_header("content-type", content_type)
                self.send_header(
                    "content-disposition", f'attachment; filename="{filename}"'
                )
                self.send_header("cache-control", "no-store")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
            except OSError:
                self.close_connection = True
                return
            self._safe_write(payload)

        def _send_error(self, error_code, fallback, status, extra_headers=None):
            self._send_json(
                {"error_code": error_code, "error": fallback},
                status,
                extra_headers,
            )

        def _read_json(self, expect_object: bool = True):
            """Parse the request body; every malformed shape becomes a 4xx."""
            declared_length(self)
            raw = self._body_cache if self._body_cache is not None else b""
            if not raw:
                return {}
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise WebUiApiError(
                    "invalid_json_body",
                    "Request body must be valid JSON.",
                    HTTPStatus.BAD_REQUEST,
                )
            if expect_object and not isinstance(payload, dict):
                raise WebUiApiError(
                    "invalid_json_body",
                    "Request body must be a JSON object.",
                    HTTPStatus.BAD_REQUEST,
                )
            return payload

        @staticmethod
        def _query_int(query: dict, key: str, default: int) -> int:
            try:
                return int((query.get(key) or [str(default)])[0])
            except (ValueError, TypeError):
                return default

        @staticmethod
        def _query_optional_int(query: dict, key: str) -> int | None:
            raw = (query.get(key) or [""])[0]
            if raw in ("", None):
                return None
            try:
                return int(raw)
            except (ValueError, TypeError):
                return None

        def _task_id_from_path(self):
            task_path = urlparse(self.path).path
            task_id = task_path.rsplit("/", 1)[-1]
            if not task_id.isdigit():
                self._send_error(
                    "invalid_task_id", "Invalid task id.", HTTPStatus.BAD_REQUEST
                )
                return None
            return int(task_id)

        def _respond_unhandled(self, exc: Exception) -> None:
            """Last line of defense: structured 5xx instead of a dead connection."""
            try:
                if isinstance(exc, WebUiApiError):
                    server.diagnostic.warning(
                        f"[WebUI] 请求失败 {self.command} {self.path}: {exc.error_code}"
                    )
                    self._send_error(exc.error_code, exc.message, exc.status)
                    return
                server.diagnostic.exception(
                    f"[WebUI] 未捕获异常 {self.command} {self.path}，已返回 internal_error。"
                )
                self._send_error(
                    "internal_error",
                    "Internal server error.",
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                )
            except Exception:  # noqa: BLE001 - 兜底路径不可再抛
                self.close_connection = True

        def _consume_request_body(self) -> None:
            """Pre-read request body into memory cache to avoid TCP RST on early exit."""
            self._body_cache = None
            try:
                length = declared_length(self)
            except WebUiApiError:
                return
            if length <= 0:
                return
            self._body_cache = self._read_exactly(length)

        def _read_exactly(self, length: int) -> bytes:
            chunks: list[bytes] = []
            remaining = length
            while remaining > 0:
                try:
                    chunk = self.rfile.read(min(remaining, 65536))
                except OSError:
                    self.close_connection = True
                    break
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            return b"".join(chunks)

        def _run(self, route) -> None:
            """Run one route with a catch-all so nothing escapes to socketserver."""
            self._response_started = False
            try:
                self._consume_request_body()
            except Exception:  # noqa: BLE001 - 读体失败也必须能回响应
                self.close_connection = True
            try:
                route()
            except Exception as exc:  # noqa: BLE001 - HTTP 边界必须兜底
                self._respond_unhandled(exc)

        def _send_method_not_allowed(self):
            if not self._begin_response(HTTPStatus.METHOD_NOT_ALLOWED):
                return
            try:
                self.send_header(
                    "allow", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD"
                )
                self.send_header("cache-control", "no-store")
                self.send_header("content-length", "0")
                self.end_headers()
            except OSError:
                self.close_connection = True

        def do_OPTIONS(self):
            self._run(self._send_method_not_allowed)

        def do_HEAD(self):
            self._run(self._send_method_not_allowed)

        def _route_get(self):
            from module.adapters.webui.handlers import (
                dispatch_get,
                static_pages,
            )

            parsed = urlparse(self.path)
            if static_pages.handle_get(self, server, parsed):
                return
            if not self._check_auth():
                return
            if not self._check_setup_ready():
                return
            if dispatch_get(self, server, parsed):
                return
            self._send_error("not_found", "Not found.", HTTPStatus.NOT_FOUND)

        def _route_post(self):
            from module.adapters.webui.handlers import auth, dispatch_post

            parsed = urlparse(self.path)
            if not self._check_request_origin():
                return
            if auth.handle_post_public(self, server, parsed):
                return
            if not self._check_auth():
                return
            if not self._check_setup_ready():
                return
            if dispatch_post(self, server, parsed):
                return
            self._send_error("not_found", "Not found.", HTTPStatus.NOT_FOUND)

        def _route_patch(self):
            from module.adapters.webui.handlers import dispatch_patch

            if not self._check_request_origin():
                return
            if not self._check_auth():
                return
            if not self._check_setup_ready():
                return
            parsed = urlparse(self.path)
            if dispatch_patch(self, server, parsed):
                return
            self._send_error("not_found", "Not found.", HTTPStatus.NOT_FOUND)

        def _route_put(self):
            from module.adapters.webui.handlers import dispatch_put

            if not self._check_request_origin():
                return
            if not self._check_auth():
                return
            if not self._check_setup_ready():
                return
            parsed = urlparse(self.path)
            if dispatch_put(self, server, parsed):
                return
            self._send_error("not_found", "Not found.", HTTPStatus.NOT_FOUND)

        def _route_delete(self):
            from module.adapters.webui.handlers import dispatch_delete

            if not self._check_request_origin():
                return
            if not self._check_auth():
                return
            if not self._check_setup_ready():
                return
            parsed = urlparse(self.path)
            if dispatch_delete(self, server, parsed):
                return
            self._send_error("not_found", "Not found.", HTTPStatus.NOT_FOUND)

        def do_GET(self):
            self._run(self._route_get)

        def do_POST(self):
            self._run(self._route_post)

        def do_PATCH(self):
            self._run(self._route_patch)

        def do_PUT(self):
            self._run(self._route_put)

        def do_DELETE(self):
            self._run(self._route_delete)

    return Handler

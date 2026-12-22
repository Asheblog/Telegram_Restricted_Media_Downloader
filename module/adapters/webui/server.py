# coding=UTF-8
import hashlib
import hmac
import os
import secrets
import socket
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import ThreadingHTTPServer
from typing import Callable, Optional

# 从拆分出的模块 import 回来：本模块内部仍用这些名字，外部引用也不会断。
from module.adapters.webui.http_support import (  # noqa: F401
    MAX_JSON_BODY_BYTES,
    declared_length,
    is_message_link,
    normalize_date_range,
    normalize_detected_transfer_range,
    normalize_optional_int,
    parse_optional_timestamp,
)
from module.adapters.webui.settings_support import (  # noqa: F401
    get_web_host_from_env,
    get_web_password_from_env,
    get_web_port_from_env,
    get_web_username_from_env,
    load_runtime_settings,
    merge_allowed_settings,
    save_runtime_settings,
)

from module.adapters.webui.contracts import (
    SENSITIVE_SETTING_KEYS,
    WebUiApiError,
    sanitize_settings,
)
from module.adapters.webui.http_handler import build_request_handler
from module.adapters.webui.security import (
    LoginThrottle,
    cookie_secure_mode,
    cookie_secure_required,
    security_headers,
)
from module.adapters.webui.view_model import WebUiViewModel
from module.utils.diagnostics import default_diagnostic
from module.ports import IDiagnosticPort, IWebUiOperations, TransferTaskBusyError
from module.domain.archive_naming.source_folders import normalize_archive_title_source
from module.persistence.transfer_store import TransferStore

# JSON 请求体上限：WebUI 只收发控制数据（路径 / 链接 / 监听备份），不上传媒体本体。










class AuthProvider:
    """Thread-safe auth provider for WebUI Telegram login flow."""

    STEP_PENDING = "pending"
    STEP_PHONE = "phone"
    STEP_QR = "qr"
    STEP_CODE = "code"
    STEP_PASSWORD = "password"
    STEP_RECOVERY_CODE = "recovery_code"
    STEP_EMAIL_CODE = "email_code"
    STEP_SIGNUP = "signup"
    STEP_DONE = "done"
    STEP_ERROR = "error"

    def __init__(self):
        self.step: str = self.STEP_PENDING
        self.message: str = ""
        self.hint: str = ""
        self.code_type: str = ""
        self.error: Optional[str] = None
        self.user_info: Optional[str] = None
        self.qr_image: str = ""
        self.auth_mode: str = "phone"
        self.qr_expires_at: Optional[float] = None
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._wait_gen: int = 0
        self._input_value: Optional[dict] = None

    def current_wait_generation(self) -> int:
        with self._cond:
            return self._wait_gen

    def cancel_waiters(self, *, keep_input: bool = False) -> None:
        with self._cond:
            self._wait_gen += 1
            if not keep_input:
                self._input_value = None
            self._cond.notify_all()

    def wait_for_input(
        self,
        timeout: Optional[float] = None,
        *,
        generation: Optional[int] = None,
    ) -> Optional[dict]:
        with self._cond:
            self._cond.wait_for(
                lambda: self._input_value is not None
                or (generation is not None and self._wait_gen != generation),
                timeout=timeout,
            )
            if generation is not None and self._wait_gen != generation:
                return None
            if self._input_value is None:
                return None
            val = self._input_value
            self._input_value = None
            return val

    def submit(self, value: dict) -> None:
        with self._cond:
            self._input_value = value
            self.error = None
            self._cond.notify_all()

    def set_step(
        self, step: str, message: str = "", hint: str = "", code_type: str = ""
    ):
        with self._lock:
            self.step = step
            if self._input_value and self._input_value.get('step', step) != step:
                self._input_value = None
            self.message = message
            self.hint = hint
            self.code_type = code_type or step
            self._clear_qr()
            if step == self.STEP_QR:
                self.auth_mode = "qr"

    def _clear_qr(self) -> None:
        self.auth_mode = "phone"
        self.qr_image = ""
        self.qr_expires_at = None

    def set_qr(
        self,
        image_data_url: str,
        message: str = "",
        expires_at: Optional[float] = None,
    ):
        with self._lock:
            self.step = self.STEP_QR
            self.auth_mode = "qr"
            self.qr_image = image_data_url
            self.qr_expires_at = expires_at
            self.message = message
            self.hint = ""
            self.code_type = self.STEP_QR
            self.error = None

    def set_error(self, error: str):
        with self._lock:
            self.error = error
            self.step = self.STEP_ERROR
            self._clear_qr()

    def set_done(self, user_info: str):
        with self._lock:
            self.step = self.STEP_DONE
            self.user_info = user_info
            self.error = None
            self._input_value = None
            self._clear_qr()

    def get_state(self) -> dict:
        with self._lock:
            return {
                "step": self.step,
                "message": self.message,
                "hint": self.hint,
                "code_type": self.code_type,
                "error": self.error,
                "user": self.user_info,
                "qr_image": self.qr_image,
                "auth_mode": self.auth_mode,
                "qr_expires_at": self.qr_expires_at,
            }


class WebUiServer:
    SETUP_ALLOWED_PREFIXES = (
        "/api/auth/",
        "/api/setup/",
        "/api/settings",
    )

    def __init__(
        self,
        store: TransferStore,
        task_submitter: Optional[Callable[[int], None]] = None,
        settings_provider: Optional[Callable[[], dict]] = None,
        settings_updater: Optional[Callable[[dict], dict]] = None,
        operations: Optional[IWebUiOperations] = None,
        host: str = "127.0.0.1",
        port: int = 0,
        username: Optional[str] = None,
        password: Optional[str] = None,
        diagnostic: Optional[IDiagnosticPort] = None,
        deep_link_whitelist_getter: Optional[Callable[[], list]] = None,
        setup_status_provider: Optional[Callable[[], dict]] = None,
        setup_api_saver: Optional[Callable[[dict], dict]] = None,
        setup_rclone_configurer: Optional[Callable[[dict], dict]] = None,
        setup_rclone_skipper: Optional[Callable[[Optional[dict]], dict]] = None,
        setup_rclone_tester: Optional[Callable[[Optional[dict]], dict]] = None,
        setup_bot_saver: Optional[Callable[[dict], dict]] = None,
        setup_bot_skipper: Optional[Callable[[Optional[dict]], dict]] = None,
        setup_ready_checker: Optional[Callable[[], bool]] = None,
        pikpak_accounts_provider: Optional[Callable[[], dict]] = None,
        pikpak_account_adder: Optional[Callable[[dict], dict]] = None,
        pikpak_account_switcher: Optional[Callable[[dict], dict]] = None,
        pikpak_account_remover: Optional[Callable[[dict], dict]] = None,
    ):
        self.store = store
        self.view_model = WebUiViewModel(store)
        self.task_submitter = task_submitter
        self.settings_provider = settings_provider
        self.settings_updater = settings_updater
        self.operations = operations
        self.host = host
        self.port = self.resolve_port(port)
        self.username = (username or "").strip()
        self.password = password or ""
        self.diagnostic = diagnostic or default_diagnostic
        self.deep_link_whitelist_getter = deep_link_whitelist_getter
        self.setup_status_provider = setup_status_provider
        self.setup_api_saver = setup_api_saver
        self.setup_rclone_configurer = setup_rclone_configurer
        self.setup_rclone_skipper = setup_rclone_skipper
        self.setup_rclone_tester = setup_rclone_tester
        self.setup_bot_saver = setup_bot_saver
        self.setup_bot_skipper = setup_bot_skipper
        self.setup_ready_checker = setup_ready_checker
        self.pikpak_accounts_provider = pikpak_accounts_provider
        self.pikpak_account_adder = pikpak_account_adder
        self.pikpak_account_switcher = pikpak_account_switcher
        self.pikpak_account_remover = pikpak_account_remover
        self.httpd: Optional[ThreadingHTTPServer] = None
        self.thread: Optional[threading.Thread] = None
        self.auth_provider: Optional[AuthProvider] = None
        self.login_throttle = LoginThrottle.from_env(on_lockout=self._report_login_lockout)
        self._shutdown_event = threading.Event()
        self._sse_lock = threading.Lock()
        self._sse_streams: dict[object, threading.Event] = {}
        self.validate_auth_config()

    def is_setup_ready(self) -> bool:
        checker = self.setup_ready_checker
        if callable(checker):
            try:
                return bool(checker())
            except Exception:
                return False
        return True

    def is_setup_path_allowed(self, path: str) -> bool:
        if path in (
            "/api/auth/login",
            "/api/auth/logout",
            "/api/auth/status",
            "/api/auth/submit",
        ):
            return True
        if path == "/api/settings" or path.startswith("/api/settings?"):
            return True
        return any(
            path == prefix.rstrip("/") or path.startswith(prefix)
            for prefix in self.SETUP_ALLOWED_PREFIXES
        )

    def _require_deep_link_whitelist_if_enabled(self, resolve_deep_link: bool) -> None:
        if not resolve_deep_link:
            return
        getter = getattr(self, "deep_link_whitelist_getter", None)
        whitelist = list(getter() or []) if callable(getter) else []
        if not whitelist:
            raise WebUiApiError(
                "deep_link_whitelist_required",
                "已开启深链取片，请先在系统设置填写资源 bot 白名单。",
                HTTPStatus.BAD_REQUEST,
            )

    def _operation(self, name: str):
        """按名字取业务操作。

        返回 ``None`` **仅表示"整套 operations 未接线"**（调用方回 503 是对的）。
        如果 operations 在、但这个名字不存在，那是接线/改名错误，不是服务不可用：
        旧实现同样返回 ``None``，于是被上层报成 503「operations unavailable」，
        把 bug 伪装成故障。现在显式抛 500 并带上具体方法名。
        """
        if self.operations is None:
            return None
        method = getattr(self.operations, name, None)
        if callable(method):
            return method
        raise WebUiApiError(
            "operation_not_wired",
            f"WebUI operation {name!r} is not implemented by the operations facade.",
            HTTPStatus.INTERNAL_SERVER_ERROR,
        )

    @staticmethod
    def resolve_port(port: int) -> int:
        env_port = int(port or 0)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("", env_port))
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            return int(sock.getsockname()[1])

    @property
    def url(self) -> str:
        return f"http://{self.host}:{self.port}"

    @property
    def auth_enabled(self) -> bool:
        return bool(self.username and self.password)

    @property
    def requires_auth(self) -> bool:
        return self.host not in ("127.0.0.1", "localhost", "::1")

    SESSION_COOKIE_NAME = "trmd_session"
    SESSION_MAX_AGE = 30 * 24 * 60 * 60  # 30 days
    SESSION_NONCE_BYTES = 16

    def validate_auth_config(self) -> None:
        if bool(self.username) != bool(self.password):
            raise ValueError("TRMD_WEB_USERNAME 和 TRMD_WEB_PASSWORD 必须同时设置。")
        if self.requires_auth and not self.auth_enabled:
            raise ValueError(
                "WebUI 对外监听时必须设置 TRMD_WEB_USERNAME 和 TRMD_WEB_PASSWORD。"
            )

    def _session_signing_key(self) -> bytes:
        material = f"{self.username}\0{self.password}".encode("utf-8")
        return hashlib.sha256(b"trmd-webui-session\0" + material).digest()

    def _sign_session_payload(self, payload: str) -> str:
        return hmac.new(
            self._session_signing_key(),
            payload.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

    def _generate_session_token(self) -> str:
        expiry = int(time.time()) + self.SESSION_MAX_AGE
        nonce = secrets.token_hex(self.SESSION_NONCE_BYTES)
        payload = f"{expiry}.{nonce}"
        return f"{payload}.{self._sign_session_payload(payload)}"

    def _create_session_cookie(
        self, token: str, remember_me: bool = True, secure: bool = False
    ) -> str:
        parts = [
            f"{self.SESSION_COOKIE_NAME}={token}",
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
        ]
        if secure:
            parts.append("Secure")
        if remember_me:
            parts.insert(1, f"Max-Age={self.SESSION_MAX_AGE}")
        return "; ".join(parts)

    def _clear_session_cookie(self, secure: bool = False) -> str:
        parts = [
            f"{self.SESSION_COOKIE_NAME}=",
            "Max-Age=0",
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
        ]
        if secure:
            parts.append("Secure")
        return "; ".join(parts)

    def security_headers(self, handler) -> list[tuple[str, str]]:
        """Security headers attached to every response served by this server."""
        return security_headers(handler, requires_auth=self.requires_auth)

    def cookie_secure_required(self, handler) -> bool:
        """Whether this request must get a ``Secure`` session cookie."""
        return cookie_secure_required(handler, requires_auth=self.requires_auth)

    @staticmethod
    def client_ip(handler) -> str:
        """Peer address of the TCP connection.

        不解析 ``X-Forwarded-For``：反代是否覆写该头不由本程序控制，信任它等于
        给攻击者一个「换个头就换桶」的限流绕过口子。反代部署下所有请求落在同一
        桶里是刻意的取舍（配合「凭据正确即放行」，正常登录不会被锁）。
        """
        address = getattr(handler, "client_address", None) or ()
        return str(address[0]) if len(address) > 0 else ""

    def register_login_failure(self, handler, username: str) -> int:
        """Record a failed login and return retry-after seconds (0 = not limited)."""
        if self.login_throttle is None:
            return 0
        return self.login_throttle.record_failure(self.client_ip(handler), username)

    def clear_login_failures(self, handler, username: str) -> None:
        if self.login_throttle is not None:
            self.login_throttle.record_success(self.client_ip(handler), username)

    def _report_login_lockout(self, locked: list[tuple[str, int]]) -> None:
        detail = ", ".join(f"{key}:{seconds}s" for key, seconds in locked)
        self.diagnostic.warning(f"[WebUI] 登录失败次数超限，已临时限流（{detail}）。")

    def validate_session_token(self, token: str) -> bool:
        if not token or not self.auth_enabled:
            return False
        parts = token.split(".")
        if len(parts) != 3:
            return False
        expiry_text, nonce, signature = parts
        if not expiry_text.isdigit() or not nonce or not signature:
            return False
        payload = f"{expiry_text}.{nonce}"
        expected = self._sign_session_payload(payload)
        if not hmac.compare_digest(signature, expected):
            return False
        if time.time() > int(expiry_text):
            return False
        return True

    @staticmethod
    def _get_request_cookie(
        handler,
        name: str,
    ) -> Optional[str]:
        cookie_header = handler.headers.get("cookie")
        if not cookie_header:
            return None
        prefix = f"{name}="
        for part in cookie_header.split(";"):
            part = part.strip()
            if part.startswith(prefix):
                return part[len(prefix) :]
        return None

    def validate_credentials(self, username: str, password: str) -> bool:
        if not self.auth_enabled:
            return True
        return secrets.compare_digest(
            username, self.username
        ) and secrets.compare_digest(password, self.password)

    def set_auth_provider(self, provider: "AuthProvider") -> None:
        self.auth_provider = provider

    def start(self, open_browser: bool = True) -> None:
        self._shutdown_event.clear()
        handler_cls = build_request_handler(self)
        self.httpd = ThreadingHTTPServer((self.host, self.port), handler_cls)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        auth_status = "enabled" if self.auth_enabled else "disabled"
        self.diagnostic.info(
            f"WebUI started at {self.url}, auth={auth_status}, "
            f"login_ratelimit={'on' if self.login_throttle else 'off'}, "
            f"cookie_secure={cookie_secure_mode()}"
        )
        if open_browser:
            try:
                webbrowser.open(self.url)
            except Exception as e:
                self.diagnostic.warning(f"无法自动打开浏览器: {e}")

    def stop(self) -> None:
        self._shutdown_event.set()
        with self._sse_lock:
            streams = list(self._sse_streams.values())
        for stream_stop in streams:
            stream_stop.set()
        if self.httpd:
            self.httpd.shutdown()
            self.httpd.server_close()
            self.httpd = None
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=2)
        self.thread = None
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            with self._sse_lock:
                if not self._sse_streams:
                    break
            time.sleep(0.01)

    def get_settings(self) -> dict:
        if self.settings_provider:
            return self.settings_provider()
        return load_runtime_settings()

    def create_task(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise WebUiApiError(
                "invalid_payload", "Invalid payload.", HTTPStatus.BAD_REQUEST
            )
        source_link = str(payload.get("source_link") or "").strip()
        target_link = str(
            payload.get("target_link") or "https://t.me/pikpak_bot"
        ).strip()
        target_profile = str(payload.get("target_profile") or "pikpak").strip()
        include_comment = bool(payload.get("include_comment"))
        resolve_deep_link = bool(payload.get("resolve_deep_link"))
        archive_by_author = bool(payload.get("archive_by_author"))
        archive_title_source = normalize_archive_title_source(
            payload.get("archive_title_source")
        )
        if not source_link:
            raise WebUiApiError(
                "source_link_required",
                "Source link is required.",
                HTTPStatus.BAD_REQUEST,
            )
        if not target_link:
            raise WebUiApiError(
                "target_link_required",
                "Target link is required.",
                HTTPStatus.BAD_REQUEST,
            )
        self._require_deep_link_whitelist_if_enabled(resolve_deep_link)
        start_id = normalize_optional_int(payload.get("start_id"))
        end_id = normalize_optional_int(payload.get("end_id"))
        if (start_id is None) != (end_id is None):
            raise WebUiApiError(
                "range_ids_required",
                "Start ID and End ID must be provided together.",
                HTTPStatus.BAD_REQUEST,
            )
        source_is_message_link = is_message_link(source_link)
        if start_id is None and end_id is None and not source_is_message_link:
            start_id, end_id = self.detect_transfer_range(source_link)
        if start_id is not None and end_id is not None:
            if end_id < start_id:
                raise WebUiApiError(
                    "range_end_before_start",
                    "End ID must be greater than or equal to Start ID.",
                    HTTPStatus.BAD_REQUEST,
                )
            if source_is_message_link:
                raise WebUiApiError(
                    "range_source_must_be_chat_link",
                    "Range transfer source must be a chat link, not a message link.",
                    HTTPStatus.BAD_REQUEST,
                )
        from module.core.media_types import parse_media_types_payload
        from module.core.topic_filter import normalize_topic_ids

        media_types = parse_media_types_payload(payload.get("media_types"))
        try:
            topic_ids = normalize_topic_ids(payload.get("topic_ids"))
        except ValueError:
            raise WebUiApiError(
                "invalid_topic_ids",
                "Topic IDs must be positive integers.",
                HTTPStatus.BAD_REQUEST,
            )
        task_id = self.store.create_task(
            source_link=source_link,
            target_link=target_link,
            target_profile=target_profile,
            start_id=start_id,
            end_id=end_id,
            include_comment=include_comment,
            resolve_deep_link=resolve_deep_link,
            archive_by_author=archive_by_author,
            archive_title_source=archive_title_source,
            media_types=media_types,
            topic_ids=topic_ids,
        )
        if self.task_submitter:
            self.task_submitter(task_id)
        return {"task_id": task_id}

    def detect_transfer_range(self, source_link: str) -> tuple[int, int]:
        detect = self._operation("detect_transfer_range")
        if not detect:
            raise WebUiApiError(
                "transfer_range_detection_unavailable",
                "Transfer range detection is unavailable.",
                HTTPStatus.BAD_REQUEST,
            )
        try:
            detected = normalize_detected_transfer_range(detect(source_link))
        except WebUiApiError:
            raise
        except Exception as e:
            raise WebUiApiError(
                "transfer_range_detection_failed",
                str(e) or "Transfer range detection failed.",
                HTTPStatus.BAD_REQUEST,
            ) from e
        if detected is None:
            raise WebUiApiError(
                "transfer_range_empty",
                "No accessible messages were found for the source.",
                HTTPStatus.BAD_REQUEST,
            )
        start_id, end_id = detected
        if start_id > end_id:
            raise WebUiApiError(
                "range_end_before_start",
                "End ID must be greater than or equal to Start ID.",
                HTTPStatus.BAD_REQUEST,
            )
        return start_id, end_id

    def list_watches(self, tz_offset_minutes: int | None = None) -> list:
        list_watches = self._operation("list_watches")
        if not list_watches:
            return []
        watches = list_watches(tz_offset_minutes=tz_offset_minutes)
        self.view_model.attach_download_counts_to_watches(watches)
        return watches

    def create_watch(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise WebUiApiError(
                "invalid_payload", "Invalid payload.", HTTPStatus.BAD_REQUEST
            )
        watch_type = str(payload.get("type") or "").strip()
        if watch_type not in ("download", "forward"):
            raise WebUiApiError(
                "invalid_watch_type",
                "Watch type must be download or forward.",
                HTTPStatus.BAD_REQUEST,
            )
        from module.core.media_types import parse_media_types_payload
        from module.core.topic_filter import normalize_topic_ids

        try:
            topic_ids = normalize_topic_ids(payload.get("topic_ids"))
        except ValueError:
            raise WebUiApiError(
                "invalid_topic_ids",
                "Topic IDs must be positive integers.",
                HTTPStatus.BAD_REQUEST,
            )
        if watch_type == "download":
            source_links = payload.get("source_links")
            if isinstance(source_links, str):
                source_links = [source_links]
            source_links = [
                str(link).strip() for link in (source_links or []) if str(link).strip()
            ]
            if not source_links:
                raise WebUiApiError(
                    "watch_source_required",
                    "At least one source link is required.",
                    HTTPStatus.BAD_REQUEST,
                )
            for link in source_links:
                if not link.startswith("https://t.me/"):
                    raise WebUiApiError(
                        "invalid_watch_source",
                        "Watch source link must start with https://t.me/.",
                        HTTPStatus.BAD_REQUEST,
                    )
            payload = {
                **payload,
                "source_links": source_links,
                "archive_by_author": bool(payload.get("archive_by_author")),
                "archive_title_source": normalize_archive_title_source(
                    payload.get("archive_title_source")
                ),
                "media_types": parse_media_types_payload(payload.get("media_types")),
                "topic_ids": topic_ids,
            }
        else:
            source_link = str(payload.get("source_link") or "").strip()
            target_link = str(payload.get("target_link") or "").strip()
            include_comment = bool(payload.get("include_comment"))
            resolve_deep_link = bool(payload.get("resolve_deep_link"))
            archive_by_author = bool(payload.get("archive_by_author"))
            archive_title_source = normalize_archive_title_source(
                payload.get("archive_title_source")
            )
            from module.transfer.comment_delay import (
                normalize_optional_comment_delay_minutes,
            )

            try:
                comment_delay_minutes = normalize_optional_comment_delay_minutes(
                    payload.get("comment_delay_minutes")
                )
            except ValueError:
                raise WebUiApiError(
                    "invalid_comment_delay_minutes",
                    "Comment delay must be empty (inherit) or an integer from 0 to 1440.",
                    HTTPStatus.BAD_REQUEST,
                )
            if not source_link:
                raise WebUiApiError(
                    "watch_source_required",
                    "Source link is required.",
                    HTTPStatus.BAD_REQUEST,
                )
            if not target_link:
                raise WebUiApiError(
                    "watch_target_required",
                    "Target link is required.",
                    HTTPStatus.BAD_REQUEST,
                )
            if not source_link.startswith("https://t.me/"):
                raise WebUiApiError(
                    "invalid_watch_source",
                    "Watch source link must start with https://t.me/.",
                    HTTPStatus.BAD_REQUEST,
                )
            if not target_link.startswith("https://t.me/"):
                raise WebUiApiError(
                    "invalid_watch_target",
                    "Watch target link must start with https://t.me/.",
                    HTTPStatus.BAD_REQUEST,
                )
            self._require_deep_link_whitelist_if_enabled(resolve_deep_link)
            payload = {
                **payload,
                "source_link": source_link,
                "target_link": target_link,
                "include_comment": include_comment,
                "resolve_deep_link": resolve_deep_link,
                "archive_by_author": archive_by_author,
                "archive_title_source": archive_title_source,
                "comment_delay_minutes": comment_delay_minutes,
                "media_types": parse_media_types_payload(payload.get("media_types")),
                "topic_ids": topic_ids,
            }
        create_watch = self._operation("create_watch")
        if create_watch:
            try:
                return create_watch(payload)
            except ValueError as e:
                if str(e) == "watch_source_conflict":
                    raise WebUiApiError(
                        "watch_source_conflict",
                        "The same source cannot be watched by download and forward at the same time.",
                        HTTPStatus.CONFLICT,
                    )
                if str(e) == "watch_already_exists":
                    raise WebUiApiError(
                        "watch_already_exists",
                        "Watch already exists.",
                        HTTPStatus.CONFLICT,
                    )
                raise
        raise WebUiApiError(
            "watch_operations_unavailable",
            "Watch operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def update_watch(self, watch_id: str, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise WebUiApiError(
                "invalid_payload", "Invalid payload.", HTTPStatus.BAD_REQUEST
            )
        from module.core.media_types import parse_media_types_payload
        from module.core.topic_filter import normalize_topic_ids
        from module.transfer.comment_delay import (
            normalize_optional_comment_delay_minutes,
        )

        resolve_deep_link = bool(payload.get("resolve_deep_link"))
        self._require_deep_link_whitelist_if_enabled(resolve_deep_link)
        payload = {
            **payload,
            "resolve_deep_link": resolve_deep_link,
            "archive_by_author": bool(payload.get("archive_by_author")),
        }
        if "media_types" in payload:
            payload["media_types"] = parse_media_types_payload(payload["media_types"])
        if "topic_ids" in payload:
            try:
                payload["topic_ids"] = normalize_topic_ids(payload["topic_ids"])
            except ValueError:
                raise WebUiApiError(
                    "invalid_topic_ids",
                    "Topic IDs must be positive integers.",
                    HTTPStatus.BAD_REQUEST,
                )
        if "comment_delay_minutes" in payload:
            try:
                payload["comment_delay_minutes"] = (
                    normalize_optional_comment_delay_minutes(
                        payload.get("comment_delay_minutes")
                    )
                )
            except ValueError:
                raise WebUiApiError(
                    "invalid_comment_delay_minutes",
                    "Comment delay must be empty (inherit) or an integer from 0 to 1440.",
                    HTTPStatus.BAD_REQUEST,
                )
        update_watch = self._operation("update_watch")
        if update_watch:
            try:
                return update_watch(watch_id, payload)
            except ValueError as e:
                raise WebUiApiError(
                    "update_watch_failed", str(e), HTTPStatus.BAD_REQUEST
                )
        raise WebUiApiError(
            "watch_operations_unavailable",
            "Watch operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def delete_watch(self, watch_id: str) -> bool:
        delete_watch = self._operation("delete_watch")
        if delete_watch:
            return bool(delete_watch(watch_id))
        return False

    def export_forward_watches(self) -> dict:
        export_forward_watches = self._operation("export_forward_watches")
        if export_forward_watches:
            return export_forward_watches()
        raise WebUiApiError(
            "watch_operations_unavailable",
            "Watch operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def import_forward_watches(self, payload) -> dict:
        from module.transfer.forward_watch_backup import (
            normalize_forward_watch_entry,
            parse_forward_watch_import_payload,
        )

        entries, parse_errors = parse_forward_watch_import_payload(payload)
        fatal_codes = {
            "invalid_payload",
            "invalid_kind",
            "unsupported_version",
            "missing_watches",
            "invalid_watches",
        }
        for code in parse_errors:
            if code in fatal_codes:
                raise WebUiApiError(
                    code, "Invalid forward watch backup file.", HTTPStatus.BAD_REQUEST
                )

        result = {
            "created": 0,
            "skipped": 0,
            "failed": 0,
            "errors": [],
            "watches": [],
        }
        for index, raw in enumerate(entries):
            entry = normalize_forward_watch_entry(raw)
            if not entry:
                result["failed"] += 1
                result["errors"].append({"index": index, "code": "invalid_entry"})
                continue
            try:
                created = self.create_watch({"type": "forward", **entry})
            except WebUiApiError as exc:
                if exc.error_code == "watch_already_exists":
                    result["skipped"] += 1
                    continue
                result["failed"] += 1
                error = {
                    "index": index,
                    "code": exc.error_code,
                    "message": exc.message,
                }
                if exc.error_code == "watch_source_conflict":
                    error["source_link"] = entry["source_link"]
                result["errors"].append(error)
                continue
            result["created"] += 1
            result["watches"].extend(created.get("watches") or [])
        return result

    def list_deferred_discussion_captures(self, watch_id: str) -> Optional[dict]:
        op = self._operation("list_deferred_discussion_captures")
        if not op:
            return {"captures": [], "total": 0}
        return op(watch_id)

    def cancel_deferred_discussion_capture(
        self, watch_id: str, capture_id: int
    ) -> bool:
        op = self._operation("cancel_deferred_discussion_capture")
        if not op:
            return False
        return bool(op(watch_id, capture_id))

    def run_deferred_discussion_capture_now(
        self, watch_id: str, capture_id: int
    ) -> bool:
        op = self._operation("run_deferred_discussion_capture_now")
        if not op:
            return False
        return bool(op(watch_id, capture_id))

    def retry_deferred_discussion_capture(self, watch_id: str, capture_id: int) -> bool:
        op = self._operation("retry_deferred_discussion_capture")
        if not op:
            return False
        return bool(op(watch_id, capture_id))

    def list_watch_events(
        self,
        watch_id: str,
        limit: int = 50,
        offset: int = 0,
        today_only: bool = False,
        tz_offset_minutes: int | None = None,
        status: str | None = None,
    ):
        list_watch_events = self._operation("list_watch_events")
        if list_watch_events:
            return list_watch_events(
                watch_id,
                limit=limit,
                offset=offset,
                today_only=today_only,
                tz_offset_minutes=tz_offset_minutes,
                status=status,
            )
        return None

    def delete_task(self, task_id: int) -> bool:
        delete_web_task = self._operation("delete_web_task")
        if delete_web_task:
            return bool(delete_web_task(task_id))
        return self.store.delete_task(task_id)

    @staticmethod
    def parse_task_action_path(path: str):
        prefix = "/api/tasks/"
        if not path.startswith(prefix):
            return None
        parts = [part for part in path[len(prefix) :].split("/") if part]
        if len(parts) != 2 or not parts[0].isdigit():
            return None
        action = parts[1]
        if action not in ("pause", "resume", "retry-failed"):
            return None
        return int(parts[0]), action

    def apply_task_action(self, task_id: int, action: str) -> dict:
        if not self.store.get_task(task_id):
            raise WebUiApiError(
                "task_not_found", "Task not found.", HTTPStatus.NOT_FOUND
            )
        if action == "retry-failed":
            retry_failed_web_task = self._operation("retry_failed_web_task")
            try:
                if retry_failed_web_task:
                    reset_items = int(retry_failed_web_task(task_id))
                elif self.store.has_unfinished_items(task_id):
                    raise TransferTaskBusyError(task_id)
                else:
                    reset_items = self.store.retry_failed_items(task_id)
            except TransferTaskBusyError:
                raise WebUiApiError(
                    "task_busy",
                    "任务仍有未完成的文件（排队或传输中），请等待完成，或先暂停任务后再重试。",
                    HTTPStatus.CONFLICT,
                ) from None
            if not retry_failed_web_task and reset_items and self.task_submitter:
                self.task_submitter(task_id)
            return {"task_id": task_id, "action": action, "reset_items": reset_items}
        if action == "pause":
            pause_web_task = self._operation("pause_web_task")
            if pause_web_task:
                ok = bool(pause_web_task(task_id))
            else:
                self.store.update_task(task_id, status="paused")
                ok = True
            if not ok:
                raise WebUiApiError(
                    "task_action_failed", "Task action failed.", HTTPStatus.BAD_REQUEST
                )
            return {"task_id": task_id, "action": action}
        if action == "resume":
            resume_web_task = self._operation("resume_web_task")
            if resume_web_task:
                ok = bool(resume_web_task(task_id))
            else:
                self.store.update_task(task_id, status="pending")
                ok = True
                if self.task_submitter:
                    self.task_submitter(task_id)
            if not ok:
                raise WebUiApiError(
                    "task_action_failed", "Task action failed.", HTTPStatus.BAD_REQUEST
                )
            return {"task_id": task_id, "action": action}
        raise WebUiApiError(
            "invalid_task_action", "Invalid task action.", HTTPStatus.BAD_REQUEST
        )

    def statistics(self, tz_offset_minutes: int | None = None) -> dict:
        statistics = self._operation("statistics")
        if statistics:
            try:
                return statistics(tz_offset_minutes=tz_offset_minutes)
            except TypeError:
                return statistics()
        from module.adapters.webui.statistics_payload import build_statistics_payload

        store = getattr(self, "transfer_store", None)
        if store is not None:
            from module.adapters.webui.statistics_payload import DEFAULT_STATISTICS_WINDOW_DAYS

            rows = store.aggregate_channel_download_stats(
                days=DEFAULT_STATISTICS_WINDOW_DAYS,
                tz_offset_minutes=tz_offset_minutes,
            )
            return build_statistics_payload(
                rows,
                window_days=DEFAULT_STATISTICS_WINDOW_DAYS,
            )
        return build_statistics_payload([])

    def list_operations(self, limit: int = 50) -> list:
        list_operations = self._operation("list_operations")
        if list_operations:
            return list_operations(limit=limit)
        return []

    def export_table(self, table_type: str) -> dict:
        if table_type not in ("channel", "link", "count", "upload"):
            raise WebUiApiError(
                "invalid_table_type",
                "Table type must be channel, link, count, or upload.",
                HTTPStatus.BAD_REQUEST,
            )
        export_table = self._operation("export_table")
        if export_table:
            return export_table(table_type)
        raise WebUiApiError(
            "table_operations_unavailable",
            "Table operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def create_upload(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise WebUiApiError(
                "invalid_payload", "Invalid payload.", HTTPStatus.BAD_REQUEST
            )
        path = str(payload.get("path") or "").strip()
        target_link = str(payload.get("target_link") or "").strip()
        recursive = bool(payload.get("recursive"))
        if not path:
            raise WebUiApiError(
                "upload_path_required",
                "Upload path is required.",
                HTTPStatus.BAD_REQUEST,
            )
        if not target_link:
            raise WebUiApiError(
                "upload_target_required",
                "Target link is required.",
                HTTPStatus.BAD_REQUEST,
            )
        if not target_link.startswith("https://t.me/") and target_link not in (
            "me",
            "self",
        ):
            raise WebUiApiError(
                "invalid_upload_target",
                "Upload target must be a Telegram link, me, or self.",
                HTTPStatus.BAD_REQUEST,
            )
        normalized_path = os.path.abspath(os.path.expanduser(path))
        if not os.path.exists(normalized_path):
            raise WebUiApiError(
                "upload_path_not_found",
                "Upload path does not exist on the server.",
                HTTPStatus.BAD_REQUEST,
            )
        if recursive and not os.path.isdir(normalized_path):
            raise WebUiApiError(
                "upload_recursive_requires_directory",
                "Recursive upload requires a directory.",
                HTTPStatus.BAD_REQUEST,
            )
        payload = {
            **payload,
            "path": normalized_path,
            "target_link": target_link,
            "recursive": recursive,
        }
        create_upload = self._operation("create_upload")
        if create_upload:
            return create_upload(payload)
        raise WebUiApiError(
            "upload_operations_unavailable",
            "Upload operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def create_channel_download(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise WebUiApiError(
                "invalid_payload", "Invalid payload.", HTTPStatus.BAD_REQUEST
            )
        chat_link = str(payload.get("chat_link") or "").strip()
        if not chat_link:
            raise WebUiApiError(
                "channel_link_required",
                "Channel link is required.",
                HTTPStatus.BAD_REQUEST,
            )
        if not chat_link.startswith("https://t.me/"):
            raise WebUiApiError(
                "invalid_channel_link",
                "Channel link must start with https://t.me/.",
                HTTPStatus.BAD_REQUEST,
            )
        allowed_types = set(self.settings_schema()["download_type"])
        download_type = payload.get("download_type") or sorted(allowed_types)
        if isinstance(download_type, str):
            download_type = [download_type]
        download_type = [
            str(item).strip() for item in download_type if str(item).strip()
        ]
        if not download_type:
            raise WebUiApiError(
                "channel_download_type_required",
                "At least one download type is required.",
                HTTPStatus.BAD_REQUEST,
            )
        invalid_types = [item for item in download_type if item not in allowed_types]
        if invalid_types:
            raise WebUiApiError(
                "invalid_channel_download_type",
                "Invalid channel download type.",
                HTTPStatus.BAD_REQUEST,
            )
        keywords = payload.get("keywords") or []
        if isinstance(keywords, str):
            keywords = [part.strip() for part in keywords.split(",") if part.strip()]
        else:
            keywords = [str(part).strip() for part in keywords if str(part).strip()]
        normalized = {
            **payload,
            "chat_link": chat_link,
            "download_type": download_type,
            "keywords": keywords,
            "include_comment": bool(payload.get("include_comment")),
            "date_range": normalize_date_range(payload.get("date_range")),
        }
        create_channel_download = self._operation("create_channel_download")
        if create_channel_download:
            return create_channel_download(normalized)
        raise WebUiApiError(
            "channel_download_operations_unavailable",
            "Channel download operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def scan_media_for_cleanup(
        self,
        task_id: int = None,
        items_limit: int = None,
        items_offset: int = 0,
        orphans_limit: int = None,
        orphans_offset: int = 0,
    ) -> dict:
        scan_media_for_cleanup = self._operation("scan_media_for_cleanup")
        if scan_media_for_cleanup:
            return scan_media_for_cleanup(
                task_id=task_id,
                items_limit=items_limit,
                items_offset=items_offset,
                orphans_limit=orphans_limit,
                orphans_offset=orphans_offset,
            )
        raise WebUiApiError(
            "media_operations_unavailable",
            "Media operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def cleanup_media_files(self, payload: dict) -> dict:
        cleanup_media_files = self._operation("cleanup_media_files")
        if cleanup_media_files:
            return cleanup_media_files(payload)
        raise WebUiApiError(
            "media_operations_unavailable",
            "Media operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def retry_media_items(self, payload: dict) -> dict:
        item_ids = self._positive_item_ids(payload.get("item_ids"))
        if item_ids is None:
            raise WebUiApiError(
                "invalid_item_ids",
                "item_ids must be a non-empty list of positive integers.",
                HTTPStatus.BAD_REQUEST,
            )
        retry_failed_web_items = self._operation("retry_failed_web_items")
        if retry_failed_web_items:
            return retry_failed_web_items(item_ids)
        raise WebUiApiError(
            "media_operations_unavailable",
            "Media operations are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    @staticmethod
    def _positive_item_ids(raw_item_ids) -> list[int] | None:
        if not isinstance(raw_item_ids, list) or not raw_item_ids:
            return None
        if len(raw_item_ids) > 500:
            return None
        item_ids = []
        for raw_item_id in raw_item_ids:
            if isinstance(raw_item_id, bool) or isinstance(raw_item_id, float):
                return None
            if isinstance(raw_item_id, str):
                if not (raw_item_id.isascii() and raw_item_id.isdigit()):
                    return None
                item_id = int(raw_item_id)
            elif isinstance(raw_item_id, int):
                item_id = raw_item_id
            else:
                return None
            if item_id <= 0:
                return None
            item_ids.append(item_id)
        return item_ids

    def list_archive_author_channels(self) -> dict:
        op = self._operation("list_archive_author_channels")
        if op:
            return op()
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def scan_archive_author_reorganize(self, payload: dict) -> dict:
        op = self._operation("scan_archive_author_reorganize")
        if op:
            return op(payload)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def resolve_archive_author_reorganize(self, payload: dict) -> dict:
        op = self._operation("resolve_archive_author_reorganize")
        if op:
            return op(payload)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def execute_archive_author_reorganize(self, payload: dict) -> dict:
        op = self._operation("execute_archive_author_reorganize")
        if op:
            return op(payload)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def stop_archive_author_job(self, job_id: str) -> dict:
        op = self._operation("stop_archive_author_job")
        if op:
            return op(job_id)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def list_archive_author_plan_moves(self, payload: dict) -> dict:
        op = self._operation("list_archive_author_plan_moves")
        if op:
            return op(payload)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def get_archive_author_job(self, job_id: str) -> dict:
        op = self._operation("get_archive_author_job")
        if op:
            return op(job_id)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def get_active_archive_author_job(self, channel_folder: str | None = None) -> dict:
        op = self._operation("get_active_archive_author_job")
        if op:
            return op(channel_folder)
        raise WebUiApiError(
            "archive_author_unavailable",
            "Archive author tools are unavailable.",
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def list_cleanup_logs(self) -> list:
        list_cleanup_logs = self._operation("list_cleanup_logs")
        if list_cleanup_logs:
            return list_cleanup_logs()
        return []

    def list_system_logs(
        self,
        limit: int = 50,
        offset: int = 0,
        category: str | None = None,
        level: str | None = None,
        trace_id: str | None = None,
        watch_id: str | None = None,
        today_only: bool = False,
        tz_offset_minutes: int | None = None,
    ) -> dict:
        list_system_logs = self._operation("list_system_logs")
        if list_system_logs:
            return list_system_logs(
                limit=limit,
                offset=offset,
                category=category,
                level=level,
                trace_id=trace_id,
                watch_id=watch_id,
                today_only=today_only,
                tz_offset_minutes=tz_offset_minutes,
            )
        if self.store and hasattr(self.store, "list_system_logs"):
            logs, total = self.store.list_system_logs(
                limit=limit,
                offset=offset,
                category=category,
                level=level,
                trace_id=trace_id,
                watch_id=watch_id,
                today_only=today_only,
                tz_offset_minutes=tz_offset_minutes,
            )
            from module.persistence.system_log import annotate_system_logs_can_retry

            return {
                "logs": annotate_system_logs_can_retry(logs),
                "total": total,
                "limit": limit,
                "offset": offset,
                "retention_days": self.store.SYSTEM_LOGS_RETENTION_DAYS,
            }
        return {"logs": [], "total": 0, "limit": limit, "offset": offset}

    def retry_archive_from_system_log(self, log_id: int) -> dict:
        retry_fn = self._operation("retry_archive_from_system_log")
        if not retry_fn:
            raise WebUiApiError(
                "archive_retry_unavailable",
                "Archive retry is unavailable.",
                HTTPStatus.SERVICE_UNAVAILABLE,
            )
        try:
            return retry_fn(int(log_id))
        except LookupError:
            raise WebUiApiError(
                "log_not_found",
                "System log not found.",
                HTTPStatus.NOT_FOUND,
            ) from None
        except ValueError as exc:
            code = str(exc) or "not_retryable"
            messages = {
                "not_retryable": "This system log cannot be retried.",
                "missing_metadata": "Archive retry metadata is incomplete.",
            }
            raise WebUiApiError(
                code if code in messages else "not_retryable",
                messages.get(code, "This system log cannot be retried."),
                HTTPStatus.BAD_REQUEST,
            ) from None
        except RuntimeError as exc:
            text = str(exc) or "archive_failed"
            if text == "retry_in_progress":
                raise WebUiApiError(
                    "retry_in_progress",
                    "Archive retry is already in progress.",
                    HTTPStatus.CONFLICT,
                ) from None
            raise WebUiApiError(
                "archive_failed",
                text,
                HTTPStatus.BAD_REQUEST,
            ) from None

    def export_system_logs(
        self,
        category: str | None = None,
        level: str | None = None,
        trace_id: str | None = None,
        watch_id: str | None = None,
        today_only: bool = False,
        tz_offset_minutes: int | None = None,
    ) -> str:
        export_system_logs = self._operation("export_system_logs")
        if export_system_logs:
            return export_system_logs(
                category=category,
                level=level,
                trace_id=trace_id,
                watch_id=watch_id,
                today_only=today_only,
                tz_offset_minutes=tz_offset_minutes,
            )
        from module.persistence.system_log import build_system_logs_export_text

        if self.store and hasattr(self.store, "list_system_logs"):
            return build_system_logs_export_text(
                self.store,
                category=category,
                level=level,
                trace_id=trace_id,
                watch_id=watch_id,
                today_only=today_only,
                tz_offset_minutes=tz_offset_minutes,
            )
        return ""

    def export_diagnostic_bundle(self, payload: dict | None = None) -> dict:
        export_fn = self._operation("export_diagnostic_bundle")
        if not export_fn:
            raise WebUiApiError(
                "diagnostic_export_unavailable",
                "诊断包导出不可用。",
                HTTPStatus.SERVICE_UNAVAILABLE,
            )
        return export_fn(payload or {})

    def get_sanitized_settings(self) -> dict:
        return sanitize_settings(self.get_settings())

    def update_settings(self, payload: dict) -> dict:
        if self.settings_updater:
            return self.settings_updater(payload)
        return save_runtime_settings(payload)

    @staticmethod
    def settings_schema() -> dict:
        return {
            "download_type": [
                "video",
                "photo",
                "audio",
                "voice",
                "animation",
                "document",
                "video_note",
            ],
            "forward_type": [
                "video",
                "photo",
                "audio",
                "document",
                "voice",
                "text",
                "animation",
                "video_note",
            ],
            "message_filter": {
                "media_types": [
                    "video",
                    "photo",
                    "audio",
                    "document",
                    "voice",
                    "text",
                    "animation",
                    "video_note",
                ],
                "date_range": {"enabled": False},
                "keywords": {"enabled": False},
            },
            "upload_pending_limit": {"min": 1, "max": 5},
            "comment_delay_minutes": {"min": 0, "max": 1440},
            "transfer": {
                "item_stale_timeout_minutes": {"min": 1, "max": 180},
            },
            "deep_link": {
                "timeout_seconds": {"min": 1, "max": 600},
                "min_interval_seconds": {"min": 0, "max": 600},
            },
            "target_profiles": {"pikpak": {"max_file_size": {"min": 1}}},
            "sensitive_keys": sorted(SENSITIVE_SETTING_KEYS),
        }





















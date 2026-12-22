# coding=UTF-8
"""Unified Media Type Allowlist helpers."""
from __future__ import annotations

import json
from typing import Any, Optional

MEDIA_TYPES = (
    'video', 'photo', 'live_photo', 'audio', 'document',
    'voice', 'text', 'animation', 'video_note',
)

MEDIA_TYPES_DEFAULT = {t: True for t in MEDIA_TYPES}
DOWNLOAD_MEDIA_TYPES = tuple(t for t in MEDIA_TYPES if t != 'text')


def normalize_media_types(raw: Any) -> Optional[dict]:
    """Normalize override/allowlist payload.

    Returns:
        None — inherit / unset
        dict — complete {type: bool} allowlist
    """
    if raw is None:
        return None
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        try:
            raw = json.loads(text)
        except (TypeError, ValueError, json.JSONDecodeError):
            return None
    if not isinstance(raw, dict):
        return None
    return {t: bool(raw.get(t, False)) for t in MEDIA_TYPES}


def serialize_media_types(raw: Any) -> Optional[str]:
    """Serialize override for SQLite TEXT column; None when inheriting."""
    normalized = normalize_media_types(raw)
    if normalized is None:
        return None
    return json.dumps(normalized, ensure_ascii=False, sort_keys=True)


def resolve_allowed_media_types(
        global_types: Any = None,
        override: Any = None,
) -> dict:
    """Resolve effective allowlist: override replaces global entirely when set."""
    override_norm = normalize_media_types(override)
    if override_norm is not None:
        return override_norm
    global_norm = normalize_media_types(global_types)
    if global_norm is not None:
        return global_norm
    return dict(MEDIA_TYPES_DEFAULT)


def media_types_to_download_type_list(media_types: Any) -> list[str]:
    """Derive UserConfig.download_type list (no text) from an allowlist."""
    allowed = resolve_allowed_media_types(media_types)
    return [t for t in DOWNLOAD_MEDIA_TYPES if allowed.get(t)]


def download_types_for_media_filter(allowed: dict) -> list[str]:
    """Use the resolved filter for downloads; an all-off filter is unrestricted."""
    if not any(allowed.values()):
        return list(DOWNLOAD_MEDIA_TYPES)
    return [dtype for dtype in DOWNLOAD_MEDIA_TYPES if allowed.get(dtype)]


def resolve_message_media_dtype(message: Any, media_types: Any = None) -> Optional[str]:
    """Resolve the effective media dtype for a message under an allowlist.

    When a ``live_photo`` message is present:
    - if ``live_photo`` is allowed -> ``'live_photo'`` (save ``.mov`` video part)
    - else if ``photo`` is allowed -> ``'photo'`` (fallback to static photo)
    """
    if message is None:
        return None
    allowed = resolve_allowed_media_types(media_types) if media_types is not None else dict(MEDIA_TYPES_DEFAULT)
    if getattr(message, 'live_photo', None) is not None:
        if allowed.get('live_photo', True):
            return 'live_photo'
        if allowed.get('photo', False):
            return 'photo'
        return None
    for dtype in MEDIA_TYPES:
        if allowed.get(dtype) and getattr(message, dtype, None):
            return dtype
    return None


def matches_allowlist(message: Any, media_types: Any) -> bool:
    """消息媒体类型是否命中允许列表。

    这是媒体类型判定的**唯一实现**：``MessageFilter._check_media_type`` 与
    ``message_matches_media_types`` 都委托到这里。此前 ``MessageFilter`` 自己抄了
    一份同样的循环，且本模块反向 import ``MessageFilter``，形成
    ``media_types -> filter -> media_types`` 的导入环（架构守卫实测报出）。
    """
    if not media_types:
        return True  # 未配置则通过
    if getattr(message, 'live_photo', None) is not None:
        if media_types.get('live_photo', False) or media_types.get('photo', False):
            return True
    for dtype, is_allowed in media_types.items():
        if is_allowed and getattr(message, dtype, None):
            return True
    # 所有启用的类型都不匹配 → 拒绝；全部禁用 → 通过
    if not [k for k, v in media_types.items() if v]:
        return True
    return False


def message_matches_media_types(message: Any, media_types: Any) -> bool:
    """Return True when message matches at least one allowed media type."""
    return matches_allowlist(message, resolve_allowed_media_types(media_types))


def parse_media_types_payload(raw: Any) -> Optional[dict]:
    """Parse API/UI payload: omit/null → inherit; dict/list → override allowlist."""
    if raw is None:
        return None
    if isinstance(raw, str):
        return normalize_media_types(raw)
    if isinstance(raw, list):
        selected = {str(item) for item in raw}
        return {t: (t in selected) for t in MEDIA_TYPES}
    if isinstance(raw, dict):
        # Explicit empty with use_global marker
        if raw.get('use_global') is True or raw.get('inherit') is True:
            return None
        return normalize_media_types(raw)
    return None

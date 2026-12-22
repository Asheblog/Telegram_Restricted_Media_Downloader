# coding=UTF-8
"""Forum topic filter primitives (pure — no side effects).

Single source of truth for parsing, persisting, and matching Telegram forum
topic IDs across range transfers, live watches, and WebUI payloads.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

_TOPIC_SPLIT_RE = re.compile(r"[,，\s]+")


def _coerce_positive_int(value: Any) -> int:
    if isinstance(value, bool):
        raise ValueError("invalid_topic_ids")
    if isinstance(value, int):
        if value > 0:
            return int(value)
        raise ValueError("invalid_topic_ids")
    if isinstance(value, str):
        text = value.strip()
        if not text:
            raise ValueError("invalid_topic_ids")
        if not text.isdigit():
            raise ValueError("invalid_topic_ids")
        parsed = int(text)
        if parsed > 0:
            return parsed
        raise ValueError("invalid_topic_ids")
    raise ValueError("invalid_topic_ids")


def normalize_topic_ids(raw: Any) -> Optional[list[int]]:
    """Normalize raw topic filter input into a sorted deduplicated int list.

    Accepts None / empty / JSON array string / comma-or-space separated string /
    positive int / iterable of positive ints or numeric strings.
    Raises ``ValueError("invalid_topic_ids")`` on malformed input.
    """
    if raw is None:
        return None
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        if text.startswith("["):
            try:
                decoded = json.loads(text)
            except (TypeError, ValueError, json.JSONDecodeError) as exc:
                raise ValueError("invalid_topic_ids") from exc
            return normalize_topic_ids(decoded)
        parts = [part for part in _TOPIC_SPLIT_RE.split(text) if part]
        if not parts:
            return None
        normalized = {_coerce_positive_int(part) for part in parts}
        return sorted(normalized)
    if isinstance(raw, (list, tuple, set, frozenset)):
        if not raw:
            return None
        normalized = {_coerce_positive_int(item) for item in raw}
        return sorted(normalized)
    if isinstance(raw, int) and not isinstance(raw, bool):
        return [_coerce_positive_int(raw)]
    raise ValueError("invalid_topic_ids")


def serialize_topic_ids(raw: Any) -> Optional[str]:
    """Serialize topic filter list for a SQLite TEXT column; None when unset."""
    normalized = normalize_topic_ids(raw)
    if normalized is None:
        return None
    return json.dumps(normalized, ensure_ascii=False)


def parse_topic_ids(raw: Any) -> Optional[list[int]]:
    """Leniently parse persisted/API topic_ids; malformed values yield None."""
    if raw is None:
        return None
    if isinstance(raw, str) and not raw.strip():
        return None
    try:
        return normalize_topic_ids(raw)
    except ValueError:
        return None


def extract_message_topic_id(message: Any) -> Optional[int]:
    """Resolve the effective topic id of a Telegram message.

    Messages inside a named forum topic carry ``message_thread_id``. Messages
    posted in the forum's General topic omit ``message_thread_id`` but their
    ``chat.is_forum`` is True, which Telegram treats as topic id 1.
    """
    if message is None:
        return None
    thread_id = getattr(message, "message_thread_id", None)
    if isinstance(thread_id, bool):
        thread_id = None
    elif isinstance(thread_id, str) and thread_id.strip().isdigit():
        thread_id = int(thread_id.strip())
    elif not isinstance(thread_id, int):
        thread_id = None
    if thread_id is not None and thread_id > 0:
        return int(thread_id)
    topic = getattr(message, "topic", None)
    topic_id = getattr(topic, "id", None)
    if isinstance(topic_id, int) and not isinstance(topic_id, bool) and topic_id > 0:
        return int(topic_id)
    if getattr(getattr(message, "chat", None), "is_forum", False):
        return 1
    return None


class TopicMessageFilter:
    """Callable Kurigram filter combining chat and forum-topic constraints."""

    def __init__(
        self,
        *,
        chat_id: Any = None,
        link_topic_id: Optional[int] = None,
        topic_ids: Any = None,
    ) -> None:
        self.chat_id = chat_id
        self.link_topic_id = link_topic_id
        self.topic_ids = parse_topic_ids(topic_ids)

    async def __call__(self, client: Any, update: Any) -> bool:
        if self.chat_id is not None:
            chat = getattr(update, "chat", None)
            if str(getattr(chat, "id", "")) != str(self.chat_id):
                return False
        return message_matches_topic_filter(
            update,
            link_topic_id=self.link_topic_id,
            topic_ids=self.topic_ids,
        )


def message_matches_topic_filter(
    message: Any,
    *,
    link_topic_id: Optional[int] = None,
    topic_ids: Any = None,
) -> bool:
    """Return True when ``message`` satisfies the configured topic constraints."""
    normalized_link_topic: Optional[int] = None
    if link_topic_id is not None and not isinstance(link_topic_id, bool):
        try:
            normalized_link_topic = _coerce_positive_int(link_topic_id)
        except ValueError:
            normalized_link_topic = None

    parsed_topic_ids = parse_topic_ids(topic_ids)
    if normalized_link_topic is None and not parsed_topic_ids:
        return True

    msg_topic = extract_message_topic_id(message)
    if normalized_link_topic is not None and msg_topic != normalized_link_topic:
        return False
    if parsed_topic_ids and msg_topic not in parsed_topic_ids:
        return False
    return True

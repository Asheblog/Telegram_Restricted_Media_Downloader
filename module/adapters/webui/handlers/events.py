# coding=UTF-8
"""/api/events SSE endpoint for real-time UI updates."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from urllib.parse import parse_qs

from module import __version__

_EVENT_POLL_INTERVAL_SECONDS = 1.5
_EVENT_KEEPALIVE_SECONDS = 15.0
MAX_SSE_STREAMS = 16
_SNAPSHOT_TABLES = (
    "transfer_tasks",
    "transfer_items",
    "live_transfer_watches",
    "live_watch_events",
    "system_logs",
)


def _empty_snapshot() -> dict:
    return {"sig": [0], "tasks": 0, "watches": 0, "logs": 0, "ts": int(time.time())}


def _open_snapshot_connection(store) -> sqlite3.Connection | None:
    if store is None:
        return None
    db_path = getattr(store, "path", None)
    if not isinstance(db_path, str) or not db_path:
        return None
    try:
        return sqlite3.connect(db_path, timeout=5.0)
    except sqlite3.Error:
        return None


def _collect_snapshot(store, conn: sqlite3.Connection | None = None) -> dict:
    """Collect table counts plus SQLite's connection-scoped commit version."""
    owns_conn = conn is None
    if owns_conn:
        conn = _open_snapshot_connection(store)
    if conn is None:
        return _empty_snapshot()
    try:
        counts = [
            int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] or 0)
            for table in _SNAPSHOT_TABLES
        ]
        data_version = int(conn.execute("PRAGMA data_version").fetchone()[0] or 0)
    except (sqlite3.Error, AttributeError, TypeError, ValueError):
        return _empty_snapshot()
    finally:
        if owns_conn:
            conn.close()
    tasks, _items, watches, _events, logs = counts
    return {
        "sig": [data_version, *counts],
        "tasks": tasks,
        "watches": watches,
        "logs": logs,
        "ts": int(time.time()),
    }


def _write_event(handler, event_name: str, payload: dict) -> bool:
    line = f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
    try:
        handler.wfile.write(line.encode("utf-8"))
        handler.wfile.flush()
        return True
    except OSError:
        handler.close_connection = True
        return False


def _write_comment(handler, comment: str) -> bool:
    try:
        handler.wfile.write(f": {comment}\n\n".encode("utf-8"))
        handler.wfile.flush()
        return True
    except OSError:
        handler.close_connection = True
        return False


def _register_stream(server, stop_event: threading.Event):
    lock = getattr(server, "_sse_lock", None)
    streams = getattr(server, "_sse_streams", None)
    if lock is None or streams is None:
        return None
    with lock:
        while len(streams) >= MAX_SSE_STREAMS:
            oldest_key = next(iter(streams))
            streams.pop(oldest_key).set()
        key = object()
        streams[key] = stop_event
        return key


def _unregister_stream(server, key) -> None:
    if key is None:
        return
    lock = getattr(server, "_sse_lock", None)
    streams = getattr(server, "_sse_streams", None)
    if lock is None or streams is None:
        return
    with lock:
        streams.pop(key, None)


def _session_token(handler, server):
    if not getattr(server, "auth_enabled", False):
        return None
    return server._get_request_cookie(handler, server.SESSION_COOKIE_NAME)


def handle_get(handler, server, parsed) -> bool:
    if parsed.path != "/api/events":
        return False
    query = parse_qs(parsed.query)
    once_mode = (query.get("once") or [""])[0] in ("1", "true", "yes")
    session_token = _session_token(handler, server)

    handler.close_connection = True
    stream_key = None
    stream_stop = None
    if not once_mode:
        stream_stop = threading.Event()
        stream_key = _register_stream(server, stream_stop)
    try:
        if not handler._begin_response(200):
            return True
        try:
            handler._write_pending_cookie()
            handler.send_header("content-type", "text/event-stream; charset=utf-8")
            handler.send_header("cache-control", "no-cache, no-store")
            handler.send_header("connection", "close")
            handler.send_header("x-accel-buffering", "no")
            handler.end_headers()
        except OSError:
            handler.close_connection = True
            return True

        store = getattr(server, "store", None)
        conn = _open_snapshot_connection(store)
        snapshot = _collect_snapshot(store, conn)

        if not _write_event(
            handler,
            "ready",
            {"version": __version__, "sse": True, "ts": int(time.time())},
        ):
            if conn is not None:
                conn.close()
            return True

        if once_mode:
            _write_event(handler, "snapshot", snapshot)
            if conn is not None:
                conn.close()
            return True

        try:
            last_sig = json.dumps(snapshot.get("sig") or [])
            last_write = time.monotonic()
            shutdown_event = getattr(server, "_shutdown_event", None)

            while not stream_stop.is_set() and not (
                isinstance(shutdown_event, threading.Event)
                and shutdown_event.is_set()
            ):
                if stream_stop.wait(timeout=_EVENT_POLL_INTERVAL_SECONDS):
                    break
                if session_token is not None and not server.validate_session_token(
                    session_token
                ):
                    break
                current = _collect_snapshot(store, conn)
                current_sig = json.dumps(current.get("sig") or [])
                if current_sig != last_sig:
                    last_sig = current_sig
                    last_write = time.monotonic()
                    if not _write_event(handler, "change", current):
                        break
                elif time.monotonic() - last_write >= _EVENT_KEEPALIVE_SECONDS:
                    last_write = time.monotonic()
                    if not _write_comment(handler, "keepalive"):
                        break
        finally:
            if conn is not None:
                conn.close()
        return True
    finally:
        _unregister_stream(server, stream_key)

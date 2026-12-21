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


def _query_table_sig(conn: sqlite3.Connection, table: str) -> tuple[int, int | str]:
    if table == "live_transfer_watches":
        row = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at), '') AS max_ts "
            "FROM live_transfer_watches"
        ).fetchone()
        if not row:
            return 0, ""
        return int(row[0] or 0), str(row[1] or "")
    row = conn.execute(
        f"SELECT COUNT(*) AS cnt, COALESCE(MAX(id), 0) AS max_id FROM {table}"
    ).fetchone()
    if not row:
        return 0, 0
    return int(row[0] or 0), int(row[1] or 0)


def _collect_snapshot(store) -> dict:
    """Cheap DB change snapshot without running maintenance or reconcile."""
    if store is None:
        return {"tasks": 0, "watches": 0, "logs": 0, "ts": int(time.time())}
    db_path = getattr(store, "path", None)
    if not isinstance(db_path, str) or not db_path:
        return {"tasks": 0, "watches": 0, "logs": 0, "ts": int(time.time())}
    try:
        conn = sqlite3.connect(db_path, timeout=5.0)
        try:
            t_cnt, t_max = _query_table_sig(conn, "transfer_tasks")
            i_cnt, i_max = _query_table_sig(conn, "transfer_items")
            w_cnt, w_max = _query_table_sig(conn, "live_transfer_watches")
            e_cnt, e_max = _query_table_sig(conn, "live_watch_events")
            l_cnt, l_max = _query_table_sig(conn, "system_logs")
        finally:
            conn.close()
        return {
            "sig": [
                [t_cnt, t_max],
                [i_cnt, i_max],
                [w_cnt, w_max],
                [e_cnt, e_max],
                [l_cnt, l_max],
            ],
            "tasks": t_cnt,
            "watches": w_cnt,
            "logs": l_cnt,
            "ts": int(time.time()),
        }
    except (sqlite3.Error, AttributeError, TypeError, ValueError):
        return {"sig": [0], "tasks": 0, "watches": 0, "logs": 0, "ts": int(time.time())}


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


def handle_get(handler, server, parsed) -> bool:
    if parsed.path != "/api/events":
        return False
    query = parse_qs(parsed.query)
    once_mode = (query.get("once") or [""])[0] in ("1", "true", "yes")

    handler.close_connection = True
    if not handler._begin_response(200):
        return True
    try:
        handler._write_pending_cookie()
        handler.send_header("content-type", "text/event-stream; charset=utf-8")
        handler.send_header("cache-control", "no-cache, no-store")
        handler.send_header("connection", "close" if once_mode else "keep-alive")
        handler.send_header("x-accel-buffering", "no")
        handler.end_headers()
    except OSError:
        handler.close_connection = True
        return True

    if not _write_event(
        handler,
        "ready",
        {"version": __version__, "sse": True, "ts": int(time.time())},
    ):
        return True

    snapshot = _collect_snapshot(getattr(server, "store", None))
    if once_mode:
        _write_event(handler, "snapshot", snapshot)
        return True

    last_sig = json.dumps(snapshot.get("sig") or [])
    last_write = time.monotonic()
    shutdown_event = getattr(server, "_shutdown_event", None)
    if not isinstance(shutdown_event, threading.Event):
        shutdown_event = threading.Event()

    while not shutdown_event.is_set():
        if shutdown_event.wait(timeout=_EVENT_POLL_INTERVAL_SECONDS):
            break
        current = _collect_snapshot(getattr(server, "store", None))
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
    return True

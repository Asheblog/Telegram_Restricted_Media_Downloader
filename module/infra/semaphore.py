# coding=UTF-8
"""可运行时动态调整上限的异步信号量。"""
from __future__ import annotations

import asyncio
from typing import Optional


class DynamicSemaphore:
    """Async semaphore whose concurrency limit can be updated without restart.

    - ``set_limit(new_limit)`` increasing the cap immediately wakes waiters up
      to the new cap.
    - Decreasing the cap allows active holders to finish naturally and blocks
      new acquisitions until active count drops below the new cap.
    - Thread-safe when ``set_limit`` is called from another thread (e.g. the
      WebUI HTTP handler thread).
    """

    def __init__(self, limit: int = 1):
        self._limit = max(1, int(limit or 1))
        self._active = 0
        self._waiters: list[asyncio.Future] = []

    @property
    def limit(self) -> int:
        return self._limit

    @property
    def active(self) -> int:
        return self._active

    def _wake_waiters(self) -> None:
        while self._waiters and self._active < self._limit:
            waiter = self._waiters.pop(0)
            if not waiter.done():
                waiter.set_result(None)
                self._active += 1

    def set_limit(self, new_limit: int) -> None:
        value = max(1, int(new_limit or 1))
        self._limit = value
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        if self._waiters:
            waiter_loop = self._waiters[0].get_loop()
            if waiter_loop is not running_loop and waiter_loop.is_running():
                waiter_loop.call_soon_threadsafe(self._wake_waiters)
                return
        self._wake_waiters()

    async def acquire(self) -> None:
        if self._active < self._limit and not self._waiters:
            self._active += 1
            return
        loop = asyncio.get_running_loop()
        waiter: asyncio.Future = loop.create_future()
        self._waiters.append(waiter)
        try:
            await waiter
        except BaseException:
            if waiter in self._waiters:
                self._waiters.remove(waiter)
            elif waiter.done() and not waiter.cancelled() and waiter.exception() is None:
                # Woken just before cancellation: return the acquired slot.
                self.release()
            raise

    def release(self) -> None:
        if self._active > 0:
            self._active -= 1
        self._wake_waiters()

    async def __aenter__(self) -> "DynamicSemaphore":
        await self.acquire()
        return self

    async def __aexit__(self, exc_type, exc, tb) -> Optional[bool]:
        self.release()
        return None

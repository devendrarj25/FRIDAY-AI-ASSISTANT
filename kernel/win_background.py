"""Background mode for the calling thread: long folder scans and re-index reads give the disk and memory to the window.

A lower CPU priority class alone does not help a scan that reads thousands of files: Windows schedules disk and
memory separately. ``THREAD_MODE_BACKGROUND_BEGIN`` lowers the calling thread's I/O and memory priority too, and
``THREAD_MODE_BACKGROUND_END`` restores it. Microsoft says interactive work must not use it, so it wraps only the
worker functions of the folder scan and the re-index (never a request, never voice). Begin and end are per thread: the
function that begins also ends, in a ``finally``.

Windows only and best effort: any other system, ``FRIDAY_BACKGROUND_IO=0`` or a refused call does nothing and the work
runs as before. The Win32 object is injectable, so a test needs no Windows.
"""

from __future__ import annotations

import contextlib
import functools
import os
import sys
from collections.abc import Callable, Iterator
from typing import Any

THREAD_MODE_BACKGROUND_BEGIN = 0x00010000
THREAD_MODE_BACKGROUND_END = 0x00020000
OFF_ENV = "FRIDAY_BACKGROUND_IO"


def _kernel32() -> Any | None:
    if sys.platform != "win32":
        return None
    try:
        import ctypes

        return ctypes.windll.kernel32  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return None


@contextlib.contextmanager
def background_thread(*, kernel32: Any | None = None, platform: str | None = None) -> Iterator[bool]:
    """Run the block in the thread's background mode; yields whether it began. Never raises for the mode itself."""
    use = (platform or sys.platform) == "win32" and os.environ.get(OFF_ENV, "1").strip() != "0"
    api = kernel32 if kernel32 is not None else (_kernel32() if use else None)
    began = False
    handle: Any = None
    if use and api is not None:
        try:
            handle = api.GetCurrentThread()
            began = bool(api.SetThreadPriority(handle, THREAD_MODE_BACKGROUND_BEGIN))
        except Exception:  # noqa: BLE001 - best effort: the work runs at its normal priority
            began = False
    try:
        yield began
    finally:
        if began and api is not None:
            try:
                api.SetThreadPriority(handle, THREAD_MODE_BACKGROUND_END)
            except Exception:  # noqa: BLE001, S110 - the thread then ends with the work
                pass


def background[F: Callable[..., Any]](fn: F) -> F:
    """Decorator: the whole call runs in the thread's background mode."""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        with background_thread():
            return fn(*args, **kwargs)

    return wrapper  # type: ignore[return-value]

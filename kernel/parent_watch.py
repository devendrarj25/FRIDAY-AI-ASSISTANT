"""Parent-death watch: the kernel ends itself when the FRIDAY desktop app that started it is gone.

The app starts the kernel with a stdin pipe it never writes to and with FRIDAY_PARENT_PID set. When the app is
killed hard (Task Manager, a crash, a power cut) the pipe closes and the pid disappears, so the kernel exits instead
of staying behind holding its port, its database and the FRIDAY folder. Two guards run, so either one is enough:
end-of-file on stdin, and a pid poll every POLL_SECONDS. With FRIDAY_PARENT_PID unset (dev runs, tests) nothing starts.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from collections.abc import Callable

ENV_PARENT = "FRIDAY_PARENT_PID"
POLL_SECONDS = 2.0
_STILL_ACTIVE = 259
_SYNCHRONIZE_QUERY = 0x100000 | 0x1000


def parent_alive(pid: int) -> bool:
    """Whether the process `pid` still runs. An unreadable answer counts as alive so a quirk never kills the kernel."""
    if pid <= 0:
        return True
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(_SYNCHRONIZE_QUERY, False, pid)
        if not handle:
            return ctypes.GetLastError() == 5  # access denied: it exists
        try:
            code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == _STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    return True


def _hard_exit() -> None:
    os._exit(0)


def start(
    environ: dict[str, str] | None = None,
    *,
    stdin: object | None = None,
    alive: Callable[[int], bool] = parent_alive,
    on_gone: Callable[[], None] = _hard_exit,
    poll_seconds: float = POLL_SECONDS,
) -> list[threading.Thread]:
    """Start the watch threads (daemon). Returns them; an empty list means the watch is off."""
    env = os.environ if environ is None else environ
    try:
        parent = int(env.get(ENV_PARENT, "") or 0)
    except ValueError:
        parent = 0
    if parent <= 0:
        return []
    threads: list[threading.Thread] = []
    gone = threading.Event()

    def fire() -> None:
        if not gone.is_set():
            gone.set()
            on_gone()

    def poll() -> None:
        while not gone.is_set():
            time.sleep(poll_seconds)
            if not alive(parent):
                fire()
                return

    def eof() -> None:
        try:
            while stdin.read(4096):  # type: ignore[attr-defined]
                pass
        except (OSError, ValueError):
            return
        fire()

    threads.append(threading.Thread(target=poll, name="friday-parent-poll", daemon=True))
    stream = stdin if stdin is not None else getattr(sys.stdin, "buffer", None)
    is_tty = bool(getattr(stream, "isatty", lambda: False)()) if stream is not None else True
    if stream is not None and not is_tty:
        stdin = stream
        threads.append(threading.Thread(target=eof, name="friday-parent-eof", daemon=True))
    for thread in threads:
        thread.start()
    return threads

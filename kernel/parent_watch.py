"""Parent-death watch: the kernel ends itself when the FRIDAY desktop app that started it is gone.

The app starts the kernel with a stdin pipe it never writes to and with FRIDAY_PARENT_PID set. When the app is
killed hard (Task Manager, a crash, a power cut) the pipe closes and the pid disappears, so the kernel exits instead
of staying behind holding its port, its database and the FRIDAY folder. Two guards run: end-of-file on stdin, and a
pid poll every POLL_SECONDS. Neither one ends the kernel on its own say-so: the pid is checked again first, so a pipe
that reads as closed for any other reason (a launcher that gives the child no stdin, a handle the platform ends early)
never stops a healthy kernel, and an answer that cannot be read counts as "alive". On Windows only the pid poll runs:
a thread blocked in a synchronous read of an inherited pipe is a hazard there and the poll alone is enough.
With FRIDAY_PARENT_PID unset (dev runs, tests) nothing starts.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from collections.abc import Callable

import win_console

ENV_PARENT = "FRIDAY_PARENT_PID"
POLL_SECONDS = 2.0
_STILL_ACTIVE = 259
_ERROR_INVALID_PARAMETER = 87  # OpenProcess: no process has this id any more
_SYNCHRONIZE_QUERY = 0x100000 | 0x1000


def parent_alive(pid: int) -> bool:
    """Whether the process `pid` still runs. An unreadable answer counts as alive so a quirk never kills the kernel."""
    if pid <= 0:
        return True
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel32.GetExitCodeProcess.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel32.OpenProcess(_SYNCHRONIZE_QUERY, False, pid)
        if not handle:
            # Only "no such process" means gone; access denied or any other error means it exists or cannot be told.
            return ctypes.get_last_error() != _ERROR_INVALID_PARAMETER  # type: ignore[attr-defined]
        try:
            code = wintypes.DWORD()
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


_children: list[object] = []
_children_lock = threading.Lock()


def register_child(child: object) -> object:
    """Remember a process this kernel started that must not outlive it (a Popen, or a bare pid). Returns it."""
    with _children_lock:
        _children.append(child)
    return child


def _child_pid(child: object) -> int:
    pid = getattr(child, "pid", child)
    return pid if isinstance(pid, int) and pid > 0 else 0


def _stop_tree(pid: int) -> None:
    """End one child and what it started. Windows: taskkill /T /F; elsewhere SIGKILL to the process (and its group)."""
    if sys.platform == "win32":
        import subprocess

        root = os.environ.get("SystemRoot") or os.environ.get("SYSTEMROOT") or ""
        exe = os.path.join(root, "System32", "taskkill.exe") if root else "taskkill"
        subprocess.run(  # noqa: S603 - fixed executable, an integer pid
            [exe, "/PID", str(pid), "/T", "/F"],
            check=False,
            timeout=3,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **win_console.hidden(),
        )
        return
    import signal

    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass


def terminate_children(stop: Callable[[int], None] = _stop_tree) -> int:
    """End every registered child that is still running. Never raises. Returns how many it was asked to end."""
    with _children_lock:
        children = list(_children)
        _children.clear()
    count = 0
    for child in children:
        pid = _child_pid(child)
        poll = getattr(child, "poll", None)
        finished = False
        try:
            finished = bool(callable(poll) and poll() is not None)
        except Exception:  # noqa: BLE001 - an unreadable child is stopped anyway
            finished = False
        if finished or not pid:
            continue
        try:
            stop(pid)
            count += 1
        except Exception as exc:  # noqa: BLE001 - one child that will not stop must not keep the rest alive
            print(f"parent_watch: could not stop child {pid}: {exc}", file=sys.stderr)
    return count


def _hard_exit() -> None:
    # The parent is gone: what this kernel started goes first, so no grandchild keeps the FRIDAY folder open.
    terminate_children()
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

    def confirmed_gone() -> bool:
        try:
            return not alive(parent)
        except Exception:  # noqa: BLE001 - a probe that fails reads as "alive"
            return False

    def poll() -> None:
        while not gone.is_set():
            time.sleep(poll_seconds)
            if confirmed_gone():
                fire()
                return

    def eof() -> None:
        try:
            while stdin.read(4096):  # type: ignore[attr-defined]
                pass
        except (OSError, ValueError):
            return
        # A closed pipe only asks the question; the pid answers it (the poll goes on either way).
        if confirmed_gone():
            fire()

    threads.append(threading.Thread(target=poll, name="friday-parent-poll", daemon=True))
    stream = stdin if stdin is not None else getattr(sys.stdin, "buffer", None)
    is_tty = bool(getattr(stream, "isatty", lambda: False)()) if stream is not None else True
    if stream is not None and not is_tty and (sys.platform != "win32" or stdin is not None):
        stdin = stream
        threads.append(threading.Thread(target=eof, name="friday-parent-eof", daemon=True))
    for thread in threads:
        thread.start()
    return threads

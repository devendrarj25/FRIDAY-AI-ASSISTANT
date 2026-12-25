"""Run one program for a tool and bring back what it really said.

Three things ``subprocess.run(text=True, timeout=...)`` gets wrong on Windows are done here once:

* Output is captured as bytes and decoded as UTF-8 first, then as the console (OEM) code page. The default is the
  ANSI code page, where one Hindi letter raises ``UnicodeDecodeError`` and the whole answer is lost.
* A timeout ends the program *and everything it started*. ``subprocess.run`` ends only the shell, then waits for ever
  on a pipe the grandchild still holds.
* A program that starts another one and leaves (``start notepad``) is answered when it ends itself, not when the
  window it opened is closed.

A child gets no stdin (it can never wait for a key nobody can press) and no console window.
"""

from __future__ import annotations

import codecs
import contextlib
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import parent_watch
import win_console
from env_guard import child_env
from env_guard import which as env_which

WINDOWS = sys.platform == "win32"
#: What one answer may carry back (characters), and the bytes kept while the program runs (the newest).
MAX_CHARS = 100_000
_KEEP_BYTES = MAX_CHARS * 4
#: How long the pipes may stay open after the program itself ended (something it started may still hold them).
_DRAIN_S = 1.5
_POLL_S = 0.1

#: PowerShell writes in the OEM code page unless told otherwise. A script that must begin with ``param`` or ``using``
#: is left alone: nothing may come before those.
_PS_UTF8 = (
    "try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = "
    "[Console]::OutputEncoding; $ProgressPreference = 'SilentlyContinue' } catch { }\n"
)
_PS_MUST_BE_FIRST = re.compile(
    r"^\s*(?:(?:#[^\n]*\n|<#(?:[^#]|#(?!>))*#>)\s*)*(?:param\s*\(|using\s|\[CmdletBinding)", re.I | re.S
)


def powershell_utf8(script: str) -> str:
    """The script with its output set to UTF-8, so Hindi file names and text arrive whole."""
    return script if _PS_MUST_BE_FIRST.match(script) else _PS_UTF8 + script


def cmd_utf8(command: str) -> str:
    """A cmd line whose built-ins (dir, echo, type) answer in UTF-8. The exit code stays the command's own."""
    return f"chcp 65001 >nul & {command}"


def _oem_encoding() -> str:
    """The console code page Windows programs write in when they know nothing of UTF-8. Tests replace this."""
    if not WINDOWS:
        return "utf-8"
    try:
        import ctypes

        name = f"cp{int(ctypes.windll.kernel32.GetOEMCP())}"  # type: ignore[attr-defined]
        codecs.lookup(name)
    except Exception:
        return "utf-8"
    return name


def decode(data: bytes | None) -> str:
    """Program output as text: UTF-16 when it plainly is, else UTF-8, else the OEM code page. Never raises."""
    raw = data or b""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        text = raw.decode("utf-16", errors="replace")
    elif len(raw) >= 4 and raw[1::2].count(0) * 10 >= len(raw[1::2]) * 7:
        text = raw.decode("utf-16-le", errors="replace")  # wsl.exe and a few system tools, without a BOM
    else:
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode(_oem_encoding(), errors="replace")
    return text.replace("\r\n", "\n")


def stop_tree(proc: Any) -> None:
    """End a program and what it started. Never raises."""
    if proc.poll() is not None:
        return
    with contextlib.suppress(Exception):
        if WINDOWS:
            parent_watch._stop_tree(int(proc.pid))
        else:
            os.killpg(int(proc.pid), signal.SIGKILL)
    with contextlib.suppress(Exception):
        proc.kill()


class _Tail(threading.Thread):
    """Reads one pipe to its end and keeps the newest bytes, so a chatty program neither blocks nor fills memory."""

    def __init__(self, pipe: Any) -> None:
        super().__init__(name="child-output", daemon=True)
        self._pipe = pipe
        self._kept = bytearray()
        self.cut = False  # the beginning was dropped: the caller is told it holds the end only
        self._lock = threading.Lock()
        self.start()

    def run(self) -> None:
        with contextlib.suppress(OSError, ValueError):
            while chunk := self._pipe.read1(65536):
                with self._lock:
                    self._kept += chunk
                    if len(self._kept) > 2 * _KEEP_BYTES:
                        del self._kept[:-_KEEP_BYTES]
                        self.cut = True
        with contextlib.suppress(OSError):
            self._pipe.close()

    def text(self) -> str:
        with self._lock:
            data = bytes(self._kept)
        if len(data) > _KEEP_BYTES:
            data = data[-_KEEP_BYTES:]
            self.cut = True
        if self.cut:
            # The cut may fall inside a character: start at the next one (a UTF-8 letter has at most three such bytes).
            # Left in, half a letter would make the whole answer read as the old console code page.
            data = data[next((n for n, byte in enumerate(data[:4]) if byte & 0xC0 != 0x80), 0) :]
        text = decode(data)
        self.cut = self.cut or len(text) > MAX_CHARS
        return text[-MAX_CHARS:]


def _program(cmd: list[str]) -> list[str]:
    """The command with its program found the way the desktop finds it (npm is npm.cmd on Windows)."""
    head = str(cmd[0])
    if os.path.dirname(head):
        return [head, *cmd[1:]]
    return [env_which(head) or head, *cmd[1:]]


def run(
    cmd: list[str] | str,
    *,
    shell: bool = False,
    cwd: str | Path | None = None,
    timeout: float = 900,
    env: dict[str, str] | None = None,
    stop: threading.Event | None = None,
) -> dict[str, Any]:
    """Run ``cmd`` and return ``{ok, code, stdout, stderr, error}``. ``stop`` ends it early (the caller gave up)."""
    name = cmd if isinstance(cmd, str) else str(cmd[0])
    where = str(cwd) if cwd else None
    if where and not os.path.isdir(where):
        return {"ok": False, "error": f"the folder to run in does not exist: {where}", "cause": "missing"}
    # Python children write to a pipe in the ANSI code page unless told otherwise, and fail on the first Hindi letter.
    environment = {**(env if env is not None else child_env()), "PYTHONIOENCODING": "utf-8"}
    try:
        proc = subprocess.Popen(
            cmd if isinstance(cmd, str) else _program(cmd),
            shell=shell,
            cwd=where,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=not WINDOWS,
            **win_console.hidden(),
        )
    except FileNotFoundError:
        program = os.path.basename(name) or name
        return {"ok": False, "error": f"{program} is not installed or not on the PATH", "cause": "missing"}
    except OSError as exc:
        return {"ok": False, "error": f"{os.path.basename(name) or name} could not start: {exc}", "cause": "start"}
    out, err = _Tail(proc.stdout), _Tail(proc.stderr)
    ended_by = ""
    deadline = time.monotonic() + max(0.1, float(timeout))
    while True:
        try:
            proc.wait(timeout=_POLL_S)
            break
        except subprocess.TimeoutExpired:
            if stop is not None and stop.is_set():
                ended_by = "stopped"
            elif time.monotonic() >= deadline:
                ended_by = "timeout"
            else:
                continue
            stop_tree(proc)
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.wait(timeout=5)
            break
    drained = time.monotonic() + _DRAIN_S
    for reader in (out, err):
        reader.join(max(0.0, drained - time.monotonic()))
    stdout, stderr = out.text(), err.text()
    result: dict[str, Any] = {"ok": False, "code": proc.returncode, "stdout": stdout, "stderr": stderr}
    if out.cut or err.cut:
        result["truncated"] = "only the end of a long output is here"
    if ended_by == "timeout":
        limit = f"{float(timeout):g}"
        return {**result, "error": f"it timed out after {limit} seconds and was ended", "cause": "timeout"}
    if ended_by:
        return {**result, "error": "it was stopped", "cause": "stopped"}
    if proc.returncode == 0:
        return {**result, "ok": True, "error": None}
    # Many programs explain a failure on stdout; with neither, the exit code is still a reason.
    said = stderr.strip() or stdout.strip()
    return {**result, "error": said[-2_000:] or f"it ended with exit code {proc.returncode} and said nothing"}

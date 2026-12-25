"""FRIDAY — real Windows PC/app control.

Every function here performs a real action on the machine. Nothing is
simulated: when a dependency (pywin32, PyAutoGUI, mss, pytesseract/Tesseract)
is missing, the call fails with the exact package to install from the Install
Manager instead of pretending it worked.

All of these are registered as `exec` risk in kernel/tools.py, so they can only
run after the owner approves them in the desktop approval prompt.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from typing import Any

import win_console
from env_guard import child_env
from env_guard import which as env_which

WINDOWS = sys.platform.startswith("win")


class ControlError(RuntimeError):
    """Raised with an actionable message when a real action cannot be done."""


class NotAControl(ControlError):
    """The name given is no control of the window in front that this action could use; it may be a window's title."""


def _require(module: str, package: str):
    try:
        return __import__(module)
    except Exception as exc:  # pragma: no cover - depends on the machine
        raise ControlError(
            f"{package} is not installed in FRIDAY's Python runtime "
            f"(import {module} failed: {exc}). Install “{package}” from the "
            f"Install Manager, then retry."
        ) from exc


def _win32():
    if not WINDOWS:
        raise ControlError("window control is only available on Windows")
    _require("win32gui", "pywin32")
    import win32con  # noqa: F401  (imported for the caller)
    import win32gui
    import win32process

    return win32gui, win32process


def _pyautogui():
    gui = _require("pyautogui", "PyAutoGUI")
    gui.FAILSAFE = True
    return gui


# ------------------------------------------------------------- redaction

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_PHONE = re.compile(r"(?<![\w.])\+?\d[\d\s().-]{8,}\d(?![\w.])")
_KEY_PREFIX = re.compile(r"\b(?:sk|pk|ghp|gho|ghu|ghs|github_pat|xox[abprs]|AIza|AKIA|hf)[-_A-Za-z0-9]{12,}")
_LONG_TOKEN = re.compile(r"\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b")
_JWT = re.compile(r"\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*")
_SECRET_ASSIGN = re.compile(r"\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+", re.IGNORECASE)
_USER_PATH = re.compile(r"(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/\s]+(?:[\\/][^\s]*)?", re.IGNORECASE)


def scrub_text(text: Any) -> str:
    """User paths, e-mails, phone numbers, key-looking strings and secret assignments become placeholders."""
    out = str(text or "")
    out = _USER_PATH.sub("<path>", out)
    out = _SECRET_ASSIGN.sub("<hidden>", out)
    out = _JWT.sub("<token>", out)
    out = _KEY_PREFIX.sub("<key>", out)
    out = _LONG_TOKEN.sub("<token>", out)
    out = _EMAIL.sub("<email>", out)
    return _PHONE.sub("<number>", out)


# ------------------------------------------------------------------ windows


def _exe_name(pid: int | None) -> str | None:
    """The program file name of a process (no folder), or None when it cannot be read."""
    if not pid or not WINDOWS:
        return None
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None
        try:
            size = ctypes.c_ulong(520)
            buffer = ctypes.create_unicode_buffer(520)
            if not kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return None
            return os.path.basename(buffer.value) or None
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return None


def _open_windows() -> list[tuple[int, str]]:
    """(handle, real title) of every visible window, the one in front first."""
    win32gui, _ = _win32()
    found: list[tuple[int, str]] = []

    def visit(hwnd: int, _ctx) -> None:
        if win32gui.IsWindowVisible(hwnd):
            title = win32gui.GetWindowText(hwnd)
            if title.strip():
                found.append((hwnd, title))

    win32gui.EnumWindows(visit, None)
    return found


def list_windows() -> dict[str, Any]:
    _, win32process = _win32()
    found: list[dict[str, Any]] = []
    for hwnd, title in _open_windows():
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
        except Exception:
            pid = None
        found.append({"hwnd": hwnd, "title": scrub_text(title), "pid": pid, "exe": _exe_name(pid)})
    return {"ok": True, "windows": found, "count": len(found)}


def _resolve_window(title: str | None = None, hwnd: int | None = None) -> tuple[int, str]:
    """(handle, real title) of the window meant: its handle, else its whole title, else a part of the title.

    The list of windows shows titles with private parts hidden, so a title copied from there is matched too."""
    win32gui, _ = _win32()
    if hwnd:
        if not win32gui.IsWindow(int(hwnd)):
            raise ControlError("that window is no longer open")
        return int(hwnd), win32gui.GetWindowText(int(hwnd))
    needle = str(title or "").strip().lower()
    if not needle:
        raise ControlError("a window title or hwnd is required")
    windows = _open_windows()
    for matches in (lambda name: name == needle, lambda name: needle in name):
        for handle, name in windows:
            if matches(name.strip().lower()) or matches(scrub_text(name).strip().lower()):
                return handle, name
    raise ControlError(f"no visible window matching “{title}”")


def focus_window(title: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    raw = _desktop_guard("focus")
    win32gui, _ = _win32()
    import win32con

    handle, text = _resolve_window(title, hwnd)
    shown = scrub_text(text)
    _target_guard("focus", text, _window_exe(handle), raw, _window_class(handle))
    if win32gui.IsIconic(handle):
        win32gui.ShowWindow(handle, win32con.SW_RESTORE)
    try:
        win32gui.SetForegroundWindow(handle)
    except Exception as exc:
        raise ControlError(f"Windows refused focus for “{shown}”: {exc}") from exc
    active = None
    for _ in range(6):
        time.sleep(0.15)
        active = win32gui.GetForegroundWindow()
        if active == handle:
            return {"ok": True, "hwnd": handle, "title": shown, "foreground": True}
    return {
        "ok": False,
        "hwnd": handle,
        "title": shown,
        "foreground": False,
        "error": f"Windows did not bring “{shown}” to the front; another window kept the focus",
    }


# A program asked to close may save, or ask the owner whether to: it gets this long before FRIDAY says what she sees.
_CLOSE_WAIT_S = 3.0


def close_window(title: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    raw = _desktop_guard("close")
    win32gui, _ = _win32()
    import win32con

    handle, text = _resolve_window(title, hwnd)
    shown = scrub_text(text)
    _target_guard("close", text, _window_exe(handle), raw, _window_class(handle))
    try:
        win32gui.PostMessage(handle, win32con.WM_CLOSE, 0, 0)
    except Exception as exc:
        raise ControlError(f"Windows did not let FRIDAY close “{shown}”: {exc}") from exc
    for _ in range(round(_CLOSE_WAIT_S / 0.1)):
        time.sleep(0.1)
        if not (win32gui.IsWindow(handle) and win32gui.IsWindowVisible(handle)):
            return {"ok": True, "hwnd": handle, "title": shown, "closed": True}
    return {
        "ok": False,
        "hwnd": handle,
        "title": shown,
        "closed": False,
        "error": f"“{shown}” is still open; it may be asking whether to save your work",
    }


# ------------------------------------------------------------ applications


def _fold(value: str) -> str:
    return " ".join(re.sub(r"[^\w]+", " ", str(value or "").lower()).split())


def resolve_app(query: str, names: list[str]) -> dict[str, Any]:
    """Map a name to installed apps without guessing.

    Strength: the whole name, then a whole word of it, then a part of it. One match at the first
    strength that has any is the answer; several matches of the same strength are "ambiguous" and
    the candidates are listed for the owner to choose. Nothing found is "none".
    """
    wanted = _fold(query)
    entries = [(name, _fold(name)) for name in dict.fromkeys(str(n) for n in names)]
    if not wanted:
        return {"status": "none", "match": None, "candidates": []}
    tiers = [
        [n for n, f in entries if f == wanted],
        [n for n, f in entries if wanted in f.split(" ")],
        [n for n, f in entries if wanted in f],
    ]
    for index, tier in enumerate(tiers):
        if len(tier) == 1:
            return {"status": "exact" if index == 0 else "single", "match": tier[0], "candidates": tier}
        if len(tier) > 1:
            return {"status": "ambiguous", "match": None, "candidates": tier[:5]}
    return {"status": "none", "match": None, "candidates": []}


def _start_menu_entries() -> dict[str, str]:
    """Start-menu shortcut names to their shortcut files (names are shown, the files only launch)."""
    found: dict[str, str] = {}
    roots = [
        os.path.join(os.environ.get(key, ""), "Microsoft", "Windows", "Start Menu", "Programs")
        for key in ("ProgramData", "APPDATA")
        if os.environ.get(key)
    ]
    for root in roots:
        for folder, _dirs, files in os.walk(root):
            for file in files:
                if file.lower().endswith(".lnk"):
                    found.setdefault(os.path.splitext(file)[0], os.path.join(folder, file))
            if len(found) >= 2000:
                return found
    return found


# A program Windows starts by itself; anything else that exists (a shortcut, a document, a folder) is opened with
# the app it belongs to, which is what `start` does.
_PROGRAM_SUFFIXES = (".exe", ".com", ".bat", ".cmd")


def _cmd_word(value: str) -> str:
    """One argument for `cmd /c start`. The shell would end the command at a bare & in a web address and run the
    rest as a second command, so its special characters are escaped; a quote or a line break cannot be."""
    if any(ch in value for ch in '"\r\n\0'):
        raise ControlError("a quote or a line break cannot be passed when starting an app")
    if " " in value or "\t" in value:
        return value  # it is put in quotes, and inside quotes these characters are plain
    return re.sub(r"([&|<>^()])", r"^\1", value)


def launch_app(app: str, args: list[str] | str | None = None, cwd: str | None = None) -> dict[str, Any]:
    """Start a real application by name or absolute path.

    A bare name that is not a path and not on PATH is matched against the Start menu: one match
    launches that shortcut, several matches stop with the candidates (never a guess).
    """
    if not app or not str(app).strip():
        raise ControlError("an application name or path is required")
    _desktop_guard("launch")
    app = str(app).strip()
    original = app
    args = [args] if isinstance(args, str) and args else [str(a) for a in (args or [])]
    target = app if os.path.isabs(app) and os.path.exists(app) else (env_which(app) or app)
    if WINDOWS and not os.path.exists(target) and not os.path.isabs(app):
        entries = _start_menu_entries()
        found = resolve_app(app, list(entries))
        if found["status"] == "ambiguous":
            raise ControlError(f"“{app}” matches more than one app: {', '.join(found['candidates'])}. Say which one.")
        if found["status"] in ("exact", "single") and found["match"] in entries:
            target = entries[found["match"]]
            app = found["match"]
    # A launch is identified by its own name, so a cut-short walk never needs to vouch for it.
    for name in dict.fromkeys((original, app, target)):
        _target_guard("launch", name, name)
    exists = os.path.exists(target)
    direct = exists and (not WINDOWS or target.lower().endswith(_PROGRAM_SUFFIXES))
    if not direct and not WINDOWS:
        raise ControlError(f"“{app}” was not found on PATH")
    try:
        if direct:
            # A launched application inherits the environment MINUS FRIDAY's
            # own credentials — a model-chosen app is not a trusted child.
            proc = subprocess.Popen([target, *args], cwd=cwd or None, close_fds=True, env=child_env())
        else:
            # `start` is a cmd builtin. An argument vector keeps Start-menu names
            # without concatenating a shell string.
            words = [_cmd_word(word) for word in (target if exists else app, *args)]
            proc = subprocess.Popen(["cmd", "/c", "start", "", *words], cwd=cwd or None, env=child_env())
    except ControlError:
        raise
    except Exception as exc:
        raise ControlError(f"could not launch “{app}”: {exc}") from exc
    time.sleep(0.6)
    if not direct:
        # `start` itself is gone in a moment; a failure code is Windows saying it found nothing to start.
        ended = getattr(proc, "poll", lambda: None)()
        if ended:
            raise ControlError(f"Windows could not find or open “{app}”")
    return {"ok": True, "app": app, "resolved": scrub_text(target), "pid": proc.pid}


# ------------------------------------------------------------------- input


def _uia_raw() -> dict[str, Any]:
    """The raw UI Automation tree of the desktop. Tests replace this."""
    if not WINDOWS:
        raise ControlError("UI Automation is only available on Windows")
    from uia_windows import collect_uia_raw

    return collect_uia_raw()


# One wall-clock bound for every UI Automation walk: a hung application can block the COM call
# for ever, and the kernel must refuse long before that. Tests shrink it.
UIA_BOUND_S = 4.0
# Held from the start of a walk until it truly ends (even after the caller gave up), so a second
# caller waits for it (bounded) and is then refused instead of starting another walk against the
# same hung application.
_uia_flight = threading.Lock()
_clock = time.monotonic


def _collect_uia_bounded(
    collect: Callable[[], dict[str, Any]] | None = None, wait: float | None = None
) -> dict[str, Any]:
    """Run one UI Automation walk on a daemon thread and give up after `UIA_BOUND_S`.

    A walk that is still running is abandoned, never killed. A second caller waits for it for at
    most `wait` seconds (the bound by default), then is refused, and never starts a second walk
    against the same application. Its own walk gets the full bound once it holds the flight.
    Errors of the walk reach the caller unchanged.
    """
    patience = UIA_BOUND_S if wait is None else max(0.0, float(wait))
    if not _uia_flight.acquire(blocking=patience > 0, timeout=patience if patience > 0 else -1):
        raise ControlError("FRIDAY is still reading the screen for an earlier request, so it cannot read it again yet")
    outcome: dict[str, Any] = {}
    finished = threading.Event()

    def walk() -> None:
        try:
            outcome["raw"] = (collect or _uia_raw)()
        except BaseException as exc:  # relayed to the caller below
            outcome["error"] = exc
        finally:
            _uia_flight.release()
            finished.set()

    try:
        threading.Thread(target=walk, name="uia-collect", daemon=True).start()
    except BaseException:
        _uia_flight.release()
        raise
    if not finished.wait(UIA_BOUND_S):
        raise ControlError(
            f"FRIDAY could not read the screen within {UIA_BOUND_S:g} seconds (an application is not responding)"
        )
    if "error" in outcome:
        raise outcome["error"]
    return outcome["raw"]


def _uia_focus() -> dict[str, Any] | None:
    """Only the focused element, read directly. Tests replace this."""
    if not WINDOWS:
        raise ControlError("UI Automation is only available on Windows")
    from uia_windows import collect_focused

    return collect_focused()


# Keys reach whatever has focus, and a clipboard or screen read can hold a secret,
# so for these an unknown screen is a refusal.
_KEY_ACTIONS = frozenset({"type", "hotkey"})
_STRICT_ACTIONS = _KEY_ACTIONS | {"read_text", "clipboard_read", "click", "drag"}
_TYPE_CHUNK = 8
_POINTER_ACTIONS = frozenset({"click", "drag"})
_REFUSED_VERB = {**dict.fromkeys(_KEY_ACTIONS, "press any key"), **dict.fromkeys(_POINTER_ACTIONS, "click")}


def _secure_guard(action: str, points: list[tuple[float, float]] | None = None) -> dict[str, Any]:
    """Fail closed before a raw key, pointer or screen read. Returns the tree it checked.

    A secure prompt (UAC, Windows Security, a credential dialog), a focused password
    field (read directly, so a page deeper than the walk is covered), or a password
    field under a pointer point stops the action. When the tree cannot be read, keys,
    screen reads, clicks and drags are refused (a password field is never clicked); when
    it was cut short while the focused element cannot be read, keys and screen reads are
    refused. Scrolling does not enter anything and keeps working.
    """
    from uia_tree import focus_unverified, secure_refusal

    try:
        raw = _collect_uia_bounded()
    except Exception as exc:
        if action in _STRICT_ACTIONS:
            raise ControlError(
                "FRIDAY could not check the screen for a password field or a secure prompt, "
                f"so it did not {_REFUSED_VERB.get(action, 'read the screen')} ({exc})"
            ) from exc
        return {}
    reason = secure_refusal(raw, points)
    if reason == "password":
        raise ControlError("That is a password field. The owner types or reads it, not FRIDAY")
    if reason:
        raise ControlError("A secure prompt is on screen and needs the owner")
    if action in _STRICT_ACTIONS and action not in _POINTER_ACTIONS and focus_unverified(raw):
        raise ControlError(
            "FRIDAY could not check the focused field for a password, and the screen is too deep to "
            "scan fully, so it did not " + ("press any key" if action in _KEY_ACTIONS else "read the screen")
        )
    return raw if isinstance(raw, dict) else {}


# Launching, focusing, closing and writing the clipboard act on whatever the owner must answer
# first, so on the secure desktop (or when the desktop cannot be told) they stop. A readable
# screen with a secure prompt on it stops them too. Without a readable screen (no comtypes, a hung
# walk) they still work on the normal desktop, which Windows itself reports. A password field alone
# does not stop them. A file write is not a screen action and is never listed here.
_GUARDED_DESKTOP_ACTIONS = frozenset({"launch", "focus", "close", "clipboard_write"})
_DESKTOP_VERB = {
    "launch": "start the app",
    "focus": "switch windows",
    "close": "close the window",
    "clipboard_write": "write to the clipboard",
}
# Only a Windows PC has a secure desktop; elsewhere there is nothing to ask.
_UIA_PLATFORM = sys.platform.startswith("win")


def _input_desktop_name() -> str | None:
    """Name of the desktop that receives input ('Default' for the owner's), or None when unreadable.

    The secure desktop (UAC, the lock screen) refuses OpenInputDesktop to an ordinary process, so a
    failed call is read as the secure desktop. Tests replace this.
    """
    import ctypes

    windll = getattr(ctypes, "WinDLL", None)
    if windll is None:
        return None
    try:
        user32 = windll("user32", use_last_error=True)
        user32.OpenInputDesktop.restype = ctypes.c_void_p
        user32.OpenInputDesktop.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        user32.CloseDesktop.argtypes = [ctypes.c_void_p]
        user32.GetUserObjectInformationW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_uint32),
        ]
        handle = user32.OpenInputDesktop(0, 0, 0x0001)  # DESKTOP_READOBJECTS
        if not handle:
            return None
        try:
            name = ctypes.create_unicode_buffer(256)
            needed = ctypes.c_uint32(0)
            if not user32.GetUserObjectInformationW(handle, 2, name, ctypes.sizeof(name), ctypes.byref(needed)):
                return None
            return name.value or None
        finally:
            user32.CloseDesktop(handle)
    except Exception:
        return None


def _desktop_guard(action: str) -> dict[str, Any] | None:
    """Refuse on the secure desktop or on a visible secure prompt. Returns the tree when it was read."""
    from uia_tree import secure_prompt

    if not _UIA_PLATFORM:
        return None
    desktop = _input_desktop_name()
    if desktop is None:
        raise ControlError(
            f"FRIDAY could not tell whether a secure prompt is on screen, so it did not {_DESKTOP_VERB[action]}"
        )
    if desktop.lower() != "default":
        raise ControlError("A secure prompt is on screen and needs the owner")
    try:
        raw = _collect_uia_bounded(wait=0)
    except Exception:
        return None  # the screen cannot be read; the normal desktop itself is the proof here
    if secure_prompt(raw):
        raise ControlError("A secure prompt is on screen and needs the owner")
    return raw if isinstance(raw, dict) else None


def _window_exe(handle: int) -> str | None:
    """Executable name of the process that owns a window, or None when it cannot be told. Tests replace this."""
    try:
        _, win32process = _win32()
        _, pid = win32process.GetWindowThreadProcessId(handle)
        return _exe_name(pid)
    except Exception:
        return None


def _window_class(handle: int) -> str | None:
    """Window class name of a window, or None when it cannot be read (the guard then goes by title and exe)."""
    try:
        win32gui, _ = _win32()
        name = win32gui.GetClassName(handle)
    except Exception:
        return None
    return name if isinstance(name, str) and name else None


def _target_guard(
    action: str,
    title: str | None,
    exe: str | None,
    raw: dict[str, Any] | None = None,
    window_class: str | None = None,
) -> None:
    """Refuse a secure prompt by name or class, or (focus, close) a window a cut walk cannot vouch for."""
    from uia_tree import secure_target, target_unverified

    if secure_target(title, exe, window_class):
        raise ControlError("A secure prompt is on screen and needs the owner")
    if action in ("focus", "close") and target_unverified(raw, title):
        raise ControlError(
            f"FRIDAY could not verify the window is not a secure prompt (the screen is too deep to scan), "
            f"so it did not {_DESKTOP_VERB[action]}"
        )


def _focus_guard(baseline: Any) -> None:
    """Between key chunks: the focused element is still the same ordinary field."""
    from uia_tree import secure_refusal

    try:
        probe = _uia_focus()
    except Exception as exc:
        raise ControlError(
            f"FRIDAY could not check the screen for a password field or a secure prompt, so it stopped typing ({exc})"
        ) from exc
    if not isinstance(probe, dict):
        raise ControlError(
            "FRIDAY could not check the screen for a password field or a secure prompt, so it stopped typing"
        )
    reason = secure_refusal({"focusedElement": probe})
    if reason == "password":
        raise ControlError("That is a password field. The owner types or reads it, not FRIDAY")
    if reason:
        raise ControlError("A secure prompt is on screen and needs the owner")
    start = baseline.get("runtimeId") if isinstance(baseline, dict) else None
    if not start:
        raise ControlError("FRIDAY could not identify the field it started typing in, so it stopped")
    if probe.get("runtimeId") != start:
        raise ControlError("The focus changed while FRIDAY was typing, so it stopped")


def _focus_if_asked(target: str | None, hwnd: int | None) -> dict[str, Any] | None:
    """Bring the named window to the front. Keys and clicks never go on into whatever stayed in front instead."""
    if not (target or hwnd):
        return None
    focused = focus_window(target, hwnd)
    if focused.get("ok") is False:
        raise ControlError(str(focused.get("error") or "the window did not come to the front"))
    return focused


def _use_control(target: str, intent: str, value: str = "") -> dict[str, Any] | None:
    """Act on a control of the window in front by its name. None when the name is a window's title instead.

    The names a caller gives are both kinds ("Save", "Untitled - Notepad"). A name that is no usable control here is
    tried as a window title; when no window has it either, the first, more exact reason is the one reported."""
    try:
        return invoke_pattern(target, intent, value)
    except NotAControl:
        try:
            _resolve_window(target)
        except ControlError:
            pass
        else:
            return None
        raise


def _with_com(act: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    """Run one UI Automation call on this worker thread. COM must be started on every thread that uses it; importing
    comtypes starts it only on the thread that happened to import it first."""
    from uia_windows import guarded_collect

    try:
        import comtypes
    except ImportError:
        return act()  # the call itself then says that comtypes is not installed
    return guarded_collect(act, comtypes.CoInitialize, comtypes.CoUninitialize)


def invoke_pattern(selector: str, intent: str, value: str = "") -> dict[str, Any]:
    """Prefer a UI Automation pattern. Off Windows this fails closed."""
    if not WINDOWS:
        raise ControlError("UI Automation actions are only available on Windows")
    from uia_tree import perception_from_raw, prefer_pattern, resolve_control
    from uia_windows import perform_pattern

    try:
        raw = _collect_uia_bounded()
    except Exception as exc:
        raise ControlError(str(exc)) from exc
    seen = perception_from_raw(raw, int(time.time() * 1000))
    if seen.get("handoff"):
        raise ControlError("A secure prompt needs the owner")
    resolved = resolve_control(seen, selector)
    if resolved["via"] == "wrong-window":
        raise NotAControl(f"“{selector}” is in a different window than the one in front")
    if resolved["via"] == "missing":
        raise NotAControl(f"no control or window named “{selector}” is on the screen")
    if resolved["via"] == "disabled":
        raise ControlError("That control is disabled")
    choice = prefer_pattern(resolved.get("control"), intent)
    if choice["via"] == "handoff":
        raise ControlError("That control needs the owner")
    if choice["via"] == "disabled":
        raise ControlError("That control is disabled")
    if choice["via"] == "offscreen":
        raise ControlError("That control is off screen")
    if choice["via"] != "pattern":
        raise NotAControl(f"“{selector}” cannot be used by its name; click it by its x and y instead")
    titles = {str(window.get("title") or "") for window in seen.get("windows") or []}
    if selector in titles and str(resolved["control"].get("role") or "") not in ("button", "edit"):
        # A title bar carries the window's own name, and may even offer a value: the window is what was meant.
        raise NotAControl(f"“{selector}” is a window, not a control")

    def act() -> dict[str, Any]:
        return perform_pattern(str(resolved["control"]["selector"]), choice["pattern"], value)

    try:
        return _with_com(act)
    except Exception as exc:
        raise ControlError(str(exc)) from exc


# Keys with no letter of their own. Everything else from a space up is sent as the character itself.
_TYPED_KEYS = {"\n": 0x0D, "\t": 0x09}
_KEY_UP = 0x0002
_KEY_UNICODE = 0x0004


def _untypable(text: str) -> str | None:
    """The first character no keyboard input can carry (a control character, half of a pair), or None."""
    for ch in text:
        if ch not in _TYPED_KEYS and (ord(ch) < 32 or 0x7F <= ord(ch) < 0xA0 or 0xD800 <= ord(ch) < 0xE000):
            return ch
    return None


def _key_events(ch: str) -> list[tuple[int, int, int]]:
    """(virtual key, scan code, flags) for one character: Enter and Tab as keys, all others as UTF-16 units, so
    Hindi, the rupee sign and emoji arrive whatever keyboard layout is on."""
    if ch in _TYPED_KEYS:
        return [(_TYPED_KEYS[ch], 0, 0), (_TYPED_KEYS[ch], 0, _KEY_UP)]
    data = ch.encode("utf-16-le")
    units = [int.from_bytes(data[i : i + 2], "little") for i in range(0, len(data), 2)]
    return [(0, unit, flags) for unit in units for flags in (_KEY_UNICODE, _KEY_UNICODE | _KEY_UP)]


def _send_events(events: list[tuple[int, int, int]]) -> int:
    """Hand key events to Windows in one call. Returns how many it took. Tests replace the DLL."""
    import ctypes

    # Fixed-width fields: the layout is then the same on every 64-bit build of Python.
    class Keyboard(ctypes.Structure):
        _fields_ = [
            ("vk", ctypes.c_uint16),
            ("scan", ctypes.c_uint16),
            ("flags", ctypes.c_uint32),
            ("time", ctypes.c_uint32),
            ("extra", ctypes.c_size_t),
        ]

    class Mouse(ctypes.Structure):  # never sent: it is the largest member, so it sets the size Windows checks
        _fields_ = [
            ("dx", ctypes.c_int32),
            ("dy", ctypes.c_int32),
            ("data", ctypes.c_uint32),
            ("flags", ctypes.c_uint32),
            ("time", ctypes.c_uint32),
            ("extra", ctypes.c_size_t),
        ]

    class Either(ctypes.Union):
        _fields_ = [("ki", Keyboard), ("mi", Mouse)]

    class Input(ctypes.Structure):
        _fields_ = [("type", ctypes.c_uint32), ("either", Either)]

    windll = getattr(ctypes, "WinDLL", None)
    if windll is None:
        raise ControlError("typing is only available on Windows")
    user32 = windll("user32", use_last_error=True)
    user32.SendInput.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]
    user32.SendInput.restype = ctypes.c_uint32
    rows = (Input * len(events))()
    for row, (vk, scan, flags) in zip(rows, events, strict=True):
        row.type = 1  # INPUT_KEYBOARD
        row.either.ki = Keyboard(vk, scan, flags, 0, 0)
    return int(user32.SendInput(len(events), ctypes.cast(rows, ctypes.c_void_p), ctypes.sizeof(Input)))


def _send_text(gui: Any, text: str, interval: float) -> int:
    """Type a few characters. Returns how many really went out."""
    # The pointer in a corner of the screen is the owner's hand on the brake; every chunk looks.
    brake = getattr(gui, "failSafeCheck", None)
    if callable(brake):
        brake()
    if not WINDOWS:
        if any(ord(ch) > 126 for ch in text):
            raise ControlError("letters outside plain English can only be typed on Windows")
        gui.typewrite(text, interval=interval)
        return len(text)
    for index, ch in enumerate(text):
        events = _key_events(ch)
        if _send_events(events) != len(events):
            return index
        if interval:
            time.sleep(interval)
    return len(text)


def type_text(
    text: str | None,
    target: str | None = None,
    hwnd: int | None = None,
    interval: float = 0.01,
) -> dict[str, Any]:
    if text is None:
        raise ControlError("text is required")
    body = str(text).replace("\r\n", "\n").replace("\r", "\n")
    bad = _untypable(body)
    if bad:
        raise ControlError(f"the character U+{ord(bad):04X} cannot be typed, so nothing was typed")
    if WINDOWS and target:
        done = _use_control(str(target), "type", str(text))
        if done is not None:
            return done
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    pause = max(0.0, min(float(interval), 1.0))
    chunks = [body[i : i + _TYPE_CHUNK] for i in range(0, len(body), _TYPE_CHUNK)] or [""]
    baseline: Any = None
    typed = 0
    for index, chunk in enumerate(chunks):
        try:
            if index == 0:
                seen = _secure_guard("type")
                baseline = seen.get("focusedElement")
                if len(chunks) > 1 and not (isinstance(baseline, dict) and baseline.get("runtimeId")):
                    raise ControlError("FRIDAY could not identify the field it started typing in, so it did not type")
            else:
                _focus_guard(baseline)
            sent = _send_text(gui, chunk, pause)
            typed += sent
            if sent < len(chunk):
                raise ControlError(f"Windows did not take “{chunk[sent]}”; another program may be blocking input")
        except Exception as exc:
            reason = str(exc) if isinstance(exc, ControlError) else f"typing stopped: {exc or type(exc).__name__}"
            if not typed:
                raise ControlError(reason) from exc
            raise ControlError(f"{reason} (typed {typed} of {len(body)} characters)") from exc
    return {"ok": True, "typed": typed, "window": focused}


_KEY_NAMES = {
    "control": "ctrl",
    "windows": "win",
    "super": "win",
    "meta": "win",
    "cmd": "win",
    "command": "win",
    "option": "alt",
    "plus": "+",
    "page up": "pageup",
    "page down": "pagedown",
    "spacebar": "space",
}


def _hotkey_names(gui: Any, keys: list[str] | str) -> list[str]:
    """The keys by the names the keyboard driver knows. It skips an unknown one in silence, and ctrl+unknown would
    then report a shortcut that was never pressed."""
    known = {str(key) for key in getattr(gui, "KEYBOARD_KEYS", [])}
    names: list[str] = []
    for item in [keys] if isinstance(keys, str) else keys:
        text = str(item).strip().lower() or str(item)
        joined = len(text) > 1 and "+" in text and text not in known
        for part in text.replace("++", "+plus").split("+") if joined else [text]:
            names.append(_KEY_NAMES.get(part.strip(), part.strip() or part))
    unknown = [name for name in names if known and name not in known]
    if unknown or not all(names):
        raise ControlError(f"there is no key named “{next(iter(unknown), '')}”, so nothing was pressed")
    return names


def hotkey(keys: list[str] | str, target: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    if not keys:
        raise ControlError("at least one key is required")
    gui = _pyautogui()
    names = _hotkey_names(gui, keys)
    focused = _focus_if_asked(target, hwnd)
    _secure_guard("hotkey")
    gui.hotkey(*names)
    return {"ok": True, "keys": names, "window": focused}


def _one_point(x: int | None, y: int | None) -> None:
    if (x is None) != (y is None):
        raise ControlError("give both x and y, or neither")


def _pointer_inside(handle: int, position: Any) -> bool:
    """The mouse pointer is over this window. False when Windows cannot say."""
    try:
        win32gui, _ = _win32()
        left, top, right, bottom = win32gui.GetWindowRect(handle)
    except Exception:
        return False
    return left <= int(position[0]) < right and top <= int(position[1]) < bottom


def click(
    x: int | None = None,
    y: int | None = None,
    button: str = "left",
    clicks: int = 1,
    target: str | None = None,
    hwnd: int | None = None,
) -> dict[str, Any]:
    if button not in {"left", "right", "middle"}:
        raise ControlError("button must be left, right or middle")
    if not 1 <= int(clicks) <= 3:
        raise ControlError("clicks must be 1, 2 or 3")
    _one_point(x, y)
    if WINDOWS and target and x is None and button == "left" and int(clicks) == 1:
        done = _use_control(str(target), "click")
        if done is not None:
            return done
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    if x is None or y is None:
        position = gui.position()
        if focused and focused.get("hwnd") and not _pointer_inside(int(focused["hwnd"]), position):
            name = focused.get("title") or target
            raise ControlError(f"“{name}” is in front; say where in it to click (x and y, or the name of a button)")
        _secure_guard("click", [(float(position[0]), float(position[1]))])
        gui.click(clicks=int(clicks), button=button)
        at = [int(position[0]), int(position[1])]
    else:
        _secure_guard("click", [(float(x), float(y))])
        gui.click(x=int(x), y=int(y), clicks=int(clicks), button=button)
        at = [int(x), int(y)]
    return {"ok": True, "at": at, "button": button, "clicks": int(clicks), "window": focused}


_WHEEL_NOTCH = 120


def scroll(
    amount: int = -3,
    x: int | None = None,
    y: int | None = None,
    target: str | None = None,
    hwnd: int | None = None,
) -> dict[str, Any]:
    _one_point(x, y)
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    if x is None or y is None:
        position = gui.position()
        point = (float(position[0]), float(position[1]))
    else:
        point = (float(x), float(y))
    _secure_guard("scroll", [point])
    # Windows counts the wheel in 120ths of a notch, and the driver passes the number on as it is.
    gui.scroll(
        int(amount) * (_WHEEL_NOTCH if WINDOWS else 1), x=None if x is None else int(x), y=None if y is None else int(y)
    )
    return {"ok": True, "amount": int(amount), "window": focused, "undoHint": "scroll back"}


def drag(
    x: int,
    y: int,
    x2: int,
    y2: int,
    target: str | None = None,
    hwnd: int | None = None,
) -> dict[str, Any]:
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    _secure_guard("drag", [(float(x), float(y)), (float(x2), float(y2))])
    gui.moveTo(int(x), int(y))
    gui.dragTo(int(x2), int(y2), duration=0.2, button="left")
    return {
        "ok": True,
        "from": [int(x), int(y)],
        "to": [int(x2), int(y2)],
        "window": focused,
        "undoHint": "drag back",
    }


def _windows_clipboard():
    """user32 and kernel32 of our own, with their real types.

    ctypes takes an undeclared result for a 32-bit number, and a clipboard handle or a locked pointer is 64 bits
    wide: the cut one points somewhere else in memory. Private instances, so no other library's types are touched.
    """
    import ctypes

    windll = getattr(ctypes, "WinDLL", None)
    if windll is None:
        raise ControlError("clipboard control is only available on Windows")
    user32, kernel32 = windll("user32", use_last_error=True), windll("kernel32", use_last_error=True)
    pointer, number = ctypes.c_void_p, ctypes.c_uint32
    for library, name, result, arguments in (
        (user32, "OpenClipboard", ctypes.c_int, [pointer]),
        (user32, "CloseClipboard", ctypes.c_int, []),
        (user32, "EmptyClipboard", ctypes.c_int, []),
        (user32, "GetClipboardData", pointer, [number]),
        (user32, "SetClipboardData", pointer, [number, pointer]),
        (user32, "RegisterClipboardFormatW", number, [ctypes.c_wchar_p]),
        (user32, "IsClipboardFormatAvailable", ctypes.c_int, [number]),
        (kernel32, "GlobalAlloc", pointer, [number, ctypes.c_size_t]),
        (kernel32, "GlobalLock", pointer, [pointer]),
        (kernel32, "GlobalUnlock", ctypes.c_int, [pointer]),
        (kernel32, "GlobalFree", pointer, [pointer]),
    ):
        function = getattr(library, name)
        function.restype, function.argtypes = result, arguments
    return ctypes, user32, kernel32


def _open_clipboard(user32: Any) -> None:
    """Another program may hold the clipboard for a moment (a history tool reads every copy)."""
    for attempt in range(5):
        if user32.OpenClipboard(None):
            return
        if attempt < 4:
            time.sleep(0.05)
    raise ControlError("another program is using the clipboard; try again")


def clipboard_read() -> dict[str, Any]:
    if not WINDOWS:
        raise ControlError("clipboard control is only available on Windows")
    _secure_guard("clipboard_read")
    ctypes, user32, kernel32 = _windows_clipboard()
    _open_clipboard(user32)
    try:
        text = _clipboard_open_text(ctypes, user32, kernel32)
    finally:
        user32.CloseClipboard()
    return {"ok": True, "text": text, "untrusted": True}


_PRIOR_CLIPBOARD_MAX = 4000


def _prior_clipboard(text: str, excluded: bool) -> dict[str, Any]:
    """What the undo journal may keep of the clipboard a write replaces.

    The text is kept only when it is plain, short, and was not marked by a password manager as
    excluded from history; anything that scrubs differently, or is long, is withheld, never stored.
    """
    if excluded:
        return {"previousWithheld": "marked private by the app that copied it"}
    if not text:
        return {"previous": ""}
    if len(text) > _PRIOR_CLIPBOARD_MAX:
        return {"previousWithheld": "too long to keep"}
    if scrub_text(text) != text:
        return {"previousWithheld": "looked private"}
    return {"previous": text}


def _clipboard_open_text(ctypes: Any, user32: Any, kernel32: Any) -> str:
    """The text on the clipboard while it is already open; empty when there is none."""
    handle = user32.GetClipboardData(13)
    if not handle:
        return ""
    pointer = kernel32.GlobalLock(handle)
    if not pointer:
        return ""
    try:
        return str(ctypes.wstring_at(pointer))
    finally:
        kernel32.GlobalUnlock(handle)


def _clipboard_excluded(user32: Any) -> bool:
    """True when the app that copied asked clipboard history to skip it (password managers do)."""
    try:
        fmt = user32.RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing")
        return bool(fmt and user32.IsClipboardFormatAvailable(fmt))
    except Exception:
        return True  # cannot tell: treat it as private


def clipboard_write(text: str) -> dict[str, Any]:
    if not WINDOWS:
        raise ControlError("clipboard control is only available on Windows")
    _desktop_guard("clipboard_write")
    ctypes, user32, kernel32 = _windows_clipboard()
    data = str(text or "")
    try:
        # In UTF-16 units, with its end mark: an emoji is two units, so counting characters would cut the text short.
        block = data.encode("utf-16-le") + b"\0\0"
    except UnicodeEncodeError as exc:
        raise ControlError("the text holds a broken character that cannot be copied") from exc
    _open_clipboard(user32)
    prior: dict[str, Any]
    try:
        try:
            prior = _prior_clipboard(_clipboard_open_text(ctypes, user32, kernel32), _clipboard_excluded(user32))
        except Exception:
            prior = {"previousWithheld": "could not be read"}
        # The new text is ready before the old one is cleared, so a failure here loses nothing.
        handle = kernel32.GlobalAlloc(0x0002, len(block))
        pointer = kernel32.GlobalLock(handle) if handle else None
        if not pointer:
            if handle:
                kernel32.GlobalFree(handle)
            raise ControlError("Windows had no memory for the clipboard; it was left as it was")
        ctypes.memmove(pointer, block, len(block))
        kernel32.GlobalUnlock(handle)
        user32.EmptyClipboard()
        if not user32.SetClipboardData(13, handle):
            kernel32.GlobalFree(handle)
            raise ControlError("Windows did not take the text for the clipboard")
    finally:
        user32.CloseClipboard()
    return {"ok": True, "chars": len(data), "undoHint": "restore the previous clipboard", **prior}


def perceive() -> dict[str, Any]:
    """UI Automation tree, then OCR. Text is data. A secure prompt has no content.

    OCR runs only after the same secure check as `read_text`: without the tree (no
    comtypes) FRIDAY cannot rule out a focused password field, so it does not read the
    screen at all, and a thin tree with a focused password field keeps its structure only.
    """
    if not WINDOWS:
        raise ControlError("structured screen perception is only available on Windows")
    from uia_tree import (
        choose_layer,
        comtypes_missing,
        focus_unverified,
        perception_from_raw,
        secure_refusal,
        step_ms_for,
    )

    now = int(time.time() * 1000)
    began = _clock()
    try:
        raw = _collect_uia_bounded()
    except Exception as exc:
        if comtypes_missing(str(exc)):
            raise ControlError(
                "comtypes is not installed in FRIDAY's Python runtime, so FRIDAY cannot check the screen "
                "for a password field and did not read it with OCR either."
            ) from exc
        raise ControlError(str(exc)) from exc
    seen = perception_from_raw(raw, now, step_ms=step_ms_for(raw, int((_clock() - began) * 1000)))
    if seen.get("handoff") or float(seen.get("confidence") or 0) >= 0.75:
        return seen
    if secure_refusal(raw) or focus_unverified(raw):
        return seen
    try:
        ocr = _read_text_unchecked()
    except ControlError:
        return seen
    return choose_layer(
        [
            seen,
            {
                "ok": True,
                "source": "ocr",
                "confidence": 0.62,
                "untrusted": True,
                "freshAt": now,
                "text": str(ocr.get("text") or ""),
                "windows": [],
            },
        ]
    )


# ------------------------------------------------------------------ screen


def _tesseract_binary() -> str | None:
    """The Tesseract engine: PATH (with the folders FRIDAY manages) first, then where its installer puts it.

    The UB-Mannheim installer does not add itself to PATH, so a kernel started before any PATH refresh would
    otherwise report the engine as missing while it sits in Program Files.
    """
    env = child_env()
    found = env_which("tesseract")
    if found or not WINDOWS:
        return found
    for base in (env.get("ProgramFiles"), env.get("ProgramFiles(x86)")):
        if base:
            candidate = os.path.join(base, "Tesseract-OCR", "tesseract.exe")
            if os.path.isfile(candidate):
                return candidate
    local = env.get("LOCALAPPDATA")
    if local:
        candidate = os.path.join(local, "Programs", "Tesseract-OCR", "tesseract.exe")
        if os.path.isfile(candidate):
            return candidate
    return None


def _user_tessdata() -> str:
    """The per-user data folder setup falls back to when Program Files is not writable."""
    local = os.environ.get("LOCALAPPDATA") or os.path.join(os.environ.get("USERPROFILE", ""), "AppData", "Local")
    return os.path.join(local, "FRIDAY", "tools", "tessdata") if WINDOWS and local else ""


def _tesseract_languages(binary: str, env: dict[str, str] | None = None) -> list[str]:
    """The language codes `tesseract --list-langs` reports (the list is on stdout or stderr by version)."""
    try:
        run = subprocess.run(
            [binary, "--list-langs"],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=8,
            env=env if env is not None else child_env(),
            check=False,
            **win_console.hidden(),
        )
    except (OSError, subprocess.SubprocessError):
        return []
    codes: list[str] = []
    seen_header = False
    for raw in f"{run.stdout or ''}\n{run.stderr or ''}".splitlines():
        line = raw.strip()
        if line.lower().startswith("list of available languages"):
            seen_header = True
        elif seen_header and line.replace("_", "").isalnum():
            codes.append(line)
    return codes


_OCR_LANG_CACHE: dict[str, tuple[float, str]] = {}


def ocr_language(binary: str) -> str:
    """`hin+eng` when the Hindi data is installed (Hindi, English and Hinglish screens), else `eng`.

    Detects with `tesseract --list-langs`. The engine's own tessdata folder is read first (setup puts hin there,
    so every program finds it); only when it lacks Hindi is FRIDAY's per-user folder used, and only when that
    folder gives Hindi AND English (a folder with hin alone would lose English): TESSDATA_PREFIX is then pointed
    there for this process, so pytesseract and PyMuPDF read the same folder. Cached for a minute.
    """
    now = time.monotonic()
    hit = _OCR_LANG_CACHE.get(binary)
    if hit and now - hit[0] < 60:
        return hit[1]

    def pick(codes: list[str]) -> str:
        if "hin" not in codes:
            return ""
        return "hin+eng" if "eng" in codes else "hin"

    lang = pick(_tesseract_languages(binary))
    if not lang:
        folder = _user_tessdata()
        if folder and os.path.isfile(os.path.join(folder, "hin.traineddata")):
            there = pick(_tesseract_languages(binary, child_env(extra={"TESSDATA_PREFIX": folder})))
            # Hindi without English is no gain: the engine's own English stays.
            if there == "hin+eng":
                lang = there
                os.environ["TESSDATA_PREFIX"] = folder
    lang = lang or "eng"
    _OCR_LANG_CACHE[binary] = (now, lang)
    return lang


def read_text(region: list[int] | None = None, lang: str | None = None) -> dict[str, Any]:
    """OCR the current screen (or a [left, top, width, height] region).

    `lang` None reads with `hin+eng` when the Hindi data is installed and `eng` otherwise.
    A secure prompt or a focused password field on screen is never read.
    """
    _secure_guard("read_text")
    return _read_text_unchecked(region, lang)


OCR_TIMEOUT_S = 60


def _read_text_unchecked(region: list[int] | None = None, lang: str | None = None) -> dict[str, Any]:
    """The OCR itself. Only `read_text` and `perceive`, after their own secure check, call this."""
    if region and len(region) != 4:
        raise ControlError("region must be [left, top, width, height]")
    if region and (int(region[2]) < 1 or int(region[3]) < 1):
        raise ControlError("region must have a width and a height")
    mss_mod = _require("mss", "mss")
    pytesseract = _require("pytesseract", "pytesseract")
    binary = _tesseract_binary()
    if binary:
        pytesseract.pytesseract.tesseract_cmd = binary
    elif getattr(pytesseract.pytesseract, "tesseract_cmd", "tesseract") in ("", "tesseract"):
        raise ControlError(
            "the Tesseract OCR engine was not found on PATH. Install “Tesseract OCR” "
            "from the Install Manager, then retry."
        )
    chosen = lang or ocr_language(binary or str(pytesseract.pytesseract.tesseract_cmd))
    from PIL import Image  # Pillow ships with pytesseract usage

    with mss_mod.mss() as sct:
        if region:
            box = {
                "left": int(region[0]),
                "top": int(region[1]),
                "width": int(region[2]),
                "height": int(region[3]),
            }
        else:
            box = sct.monitors[1]
        shot = sct.grab(box)
    image = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
    try:
        text = pytesseract.image_to_string(image, lang=chosen, timeout=OCR_TIMEOUT_S)
    except RuntimeError as exc:
        if "timeout" not in str(exc).lower():
            raise
        raise ControlError(f"reading the text took longer than {OCR_TIMEOUT_S} seconds; try a smaller region") from exc
    return {
        "ok": True,
        "region": [box["left"], box["top"], box["width"], box["height"]],
        "chars": len(text),
        "lang": chosen,
        "text": text,
    }

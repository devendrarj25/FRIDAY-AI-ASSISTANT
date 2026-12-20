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

from env_guard import child_env
from env_guard import which as env_which

WINDOWS = sys.platform.startswith("win")


class ControlError(RuntimeError):
    """Raised with an actionable message when a real action cannot be done."""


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


def list_windows() -> dict[str, Any]:
    win32gui, win32process = _win32()
    found: list[dict[str, Any]] = []

    def visit(hwnd: int, _ctx) -> None:
        if not win32gui.IsWindowVisible(hwnd):
            return
        title = win32gui.GetWindowText(hwnd)
        if not title.strip():
            return
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
        except Exception:
            pid = None
        found.append({"hwnd": hwnd, "title": scrub_text(title), "pid": pid, "exe": _exe_name(pid)})

    win32gui.EnumWindows(visit, None)
    return {"ok": True, "windows": found, "count": len(found)}


def _resolve_window(title: str | None = None, hwnd: int | None = None) -> tuple[int, str]:
    win32gui, _ = _win32()
    if hwnd:
        text = win32gui.GetWindowText(int(hwnd))
        return int(hwnd), text
    if not title:
        raise ControlError("a window title or hwnd is required")
    needle = title.lower()
    for window in list_windows()["windows"]:
        if needle in window["title"].lower():
            return window["hwnd"], window["title"]
    raise ControlError(f"no visible window matching “{title}”")


def focus_window(title: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    raw = _desktop_guard("focus")
    win32gui, _ = _win32()
    import win32con

    handle, text = _resolve_window(title, hwnd)
    _target_guard("focus", text, _window_exe(handle), raw, _window_class(handle))
    if win32gui.IsIconic(handle):
        win32gui.ShowWindow(handle, win32con.SW_RESTORE)
    try:
        win32gui.SetForegroundWindow(handle)
    except Exception as exc:
        raise ControlError(f"Windows refused focus for “{text}”: {exc}") from exc
    time.sleep(0.15)
    active = win32gui.GetForegroundWindow()
    return {"ok": active == handle, "hwnd": handle, "title": text, "foreground": active == handle}


def close_window(title: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    raw = _desktop_guard("close")
    win32gui, _ = _win32()
    import win32con

    handle, text = _resolve_window(title, hwnd)
    _target_guard("close", text, _window_exe(handle), raw, _window_class(handle))
    win32gui.PostMessage(handle, win32con.WM_CLOSE, 0, 0)
    time.sleep(0.4)
    still_open = bool(win32gui.IsWindow(handle) and win32gui.IsWindowVisible(handle))
    return {"ok": not still_open, "hwnd": handle, "title": text, "closed": not still_open}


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


def launch_app(app: str, args: list[str] | None = None, cwd: str | None = None) -> dict[str, Any]:
    """Start a real application by name or absolute path.

    A bare name that is not a path and not on PATH is matched against the Start menu: one match
    launches that shortcut, several matches stop with the candidates (never a guess).
    """
    if not app or not str(app).strip():
        raise ControlError("an application name or path is required")
    _desktop_guard("launch")
    app = str(app).strip()
    original = app
    args = [str(a) for a in (args or [])]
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
    try:
        if WINDOWS and target.lower().endswith(".lnk") and os.path.exists(target):
            proc = subprocess.Popen(["cmd", "/c", "start", "", target, *args], cwd=cwd or None, env=child_env())
            pid = proc.pid
        elif os.path.exists(target):
            # A launched application inherits the environment MINUS FRIDAY's
            # own credentials — a model-chosen app is not a trusted child.
            proc = subprocess.Popen([target, *args], cwd=cwd or None, close_fds=True, env=child_env())
            pid = proc.pid
        elif WINDOWS:
            # `start` is a cmd builtin. An argument vector keeps Start-menu names
            # without concatenating a shell string.
            proc = subprocess.Popen(
                ["cmd", "/c", "start", "", app, *args],
                cwd=cwd or None,
                env=child_env(),
            )
            pid = proc.pid
        else:
            raise ControlError(f"“{app}” was not found on PATH")
    except ControlError:
        raise
    except Exception as exc:
        raise ControlError(f"could not launch “{app}”: {exc}") from exc
    time.sleep(0.6)
    return {"ok": True, "app": app, "resolved": scrub_text(target), "pid": pid}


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
    if target or hwnd:
        return focus_window(target, hwnd)
    return None


def invoke_pattern(selector: str, intent: str, value: str = "") -> dict[str, Any]:
    """Prefer a UI Automation pattern. Off Windows this fails closed."""
    if not WINDOWS:
        raise ControlError("UI Automation actions are only available on Windows")
    from uia_tree import perception_from_raw, prefer_pattern, resolve_control
    from uia_windows import collect_uia_raw, perform_pattern

    try:
        raw = _collect_uia_bounded(collect_uia_raw)
    except Exception as exc:
        raise ControlError(str(exc)) from exc
    seen = perception_from_raw(raw, int(time.time() * 1000))
    if seen.get("handoff"):
        raise ControlError("A secure prompt needs the owner")
    resolved = resolve_control(seen, selector)
    if resolved["via"] == "wrong-window":
        raise ControlError("focus is on a different window")
    if resolved["via"] == "missing":
        raise ControlError("control is not in the fresh tree")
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
        raise ControlError("no pattern")
    try:
        return perform_pattern(str(resolved["control"]["selector"]), choice["pattern"], value)
    except Exception as exc:
        raise ControlError(str(exc)) from exc


def type_text(
    text: str,
    target: str | None = None,
    hwnd: int | None = None,
    interval: float = 0.01,
) -> dict[str, Any]:
    if text is None:
        raise ControlError("text is required")
    if WINDOWS and target:
        try:
            return invoke_pattern(str(target), "type", str(text))
        except ControlError as exc:
            if "no pattern" not in str(exc):
                raise
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    body = str(text)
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
        except ControlError as exc:
            if not typed:
                raise
            raise ControlError(f"{exc} (typed {typed} of {len(body)} characters)") from exc
        gui.typewrite(chunk, interval=max(0.0, float(interval)))
        typed += len(chunk)
    return {"ok": True, "typed": len(body), "window": focused}


def hotkey(keys: list[str], target: str | None = None, hwnd: int | None = None) -> dict[str, Any]:
    if not keys:
        raise ControlError("at least one key is required")
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    _secure_guard("hotkey")
    gui.hotkey(*[str(k).lower() for k in keys])
    return {"ok": True, "keys": keys, "window": focused}


def click(
    x: int | None = None,
    y: int | None = None,
    button: str = "left",
    clicks: int = 1,
    target: str | None = None,
    hwnd: int | None = None,
) -> dict[str, Any]:
    if WINDOWS and target and x is None and y is None:
        try:
            return invoke_pattern(str(target), "click")
        except ControlError as exc:
            if "no pattern" not in str(exc):
                raise
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    if button not in {"left", "right", "middle"}:
        raise ControlError("button must be left, right or middle")
    if x is None or y is None:
        position = gui.position()
        _secure_guard("click", [(float(position[0]), float(position[1]))])
        gui.click(clicks=int(clicks), button=button)
        at = [int(position[0]), int(position[1])]
    else:
        _secure_guard("click", [(float(x), float(y))])
        gui.click(x=int(x), y=int(y), clicks=int(clicks), button=button)
        at = [int(x), int(y)]
    return {"ok": True, "at": at, "button": button, "clicks": int(clicks), "window": focused}


def scroll(
    amount: int = -3,
    x: int | None = None,
    y: int | None = None,
    target: str | None = None,
    hwnd: int | None = None,
) -> dict[str, Any]:
    gui = _pyautogui()
    focused = _focus_if_asked(target, hwnd)
    if x is None or y is None:
        position = gui.position()
        point = (float(position[0]), float(position[1]))
    else:
        point = (float(x), float(y))
    _secure_guard("scroll", [point])
    gui.scroll(int(amount), x=None if x is None else int(x), y=None if y is None else int(y))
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
    """user32 and kernel32. Missing on a non-Windows type stub, so look them up."""
    import ctypes

    windll = getattr(ctypes, "windll", None)
    if windll is None:
        raise ControlError("clipboard control is only available on Windows")
    return ctypes, windll.user32, windll.kernel32


def clipboard_read() -> dict[str, Any]:
    if not WINDOWS:
        raise ControlError("clipboard control is only available on Windows")
    _secure_guard("clipboard_read")
    ctypes, user32, kernel32 = _windows_clipboard()
    if not user32.OpenClipboard(None):
        raise ControlError("Windows refused the clipboard")
    try:
        handle = user32.GetClipboardData(13)  # CF_UNICODETEXT
        if not handle:
            return {"ok": True, "text": "", "untrusted": True}
        pointer = kernel32.GlobalLock(handle)
        if not pointer:
            return {"ok": True, "text": "", "untrusted": True}
        try:
            text = ctypes.wstring_at(pointer)
        finally:
            kernel32.GlobalUnlock(handle)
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
    if not user32.OpenClipboard(None):
        raise ControlError("Windows refused the clipboard")
    prior: dict[str, Any]
    try:
        try:
            prior = _prior_clipboard(_clipboard_open_text(ctypes, user32, kernel32), _clipboard_excluded(user32))
        except Exception:
            prior = {"previousWithheld": "could not be read"}
        user32.EmptyClipboard()
        size = (len(data) + 1) * 2
        handle = kernel32.GlobalAlloc(0x0002, size)
        pointer = kernel32.GlobalLock(handle)
        ctypes.memmove(pointer, ctypes.create_unicode_buffer(data), size)
        kernel32.GlobalUnlock(handle)
        user32.SetClipboardData(13, handle)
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
            text=True,
            timeout=8,
            env=env if env is not None else child_env(),
            check=False,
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


def _read_text_unchecked(region: list[int] | None = None, lang: str | None = None) -> dict[str, Any]:
    """The OCR itself. Only `read_text` and `perceive`, after their own secure check, call this."""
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
        if region and len(region) == 4:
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
    text = pytesseract.image_to_string(image, lang=chosen)
    return {
        "ok": True,
        "region": [box["left"], box["top"], box["width"], box["height"]],
        "chars": len(text),
        "lang": chosen,
        "text": text,
    }

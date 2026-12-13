"""A hung application cannot freeze screen perception, and the secure-desktop guard covers more actions.

Everything is injected (`_uia_raw`, the clock, the Windows handles), so these run without a desktop.
"""

import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import control  # noqa: E402

BOUND = 0.05
OLD_LIMIT = 2.0  # the loose wall-clock limit this file used before; kept only to prove it was too loose
SLACK = 0.3  # scheduling slack on a loaded machine; far below 40 * BOUND, so a wait that long still fails


def _assert_within_bound(elapsed: float) -> None:
    """The wait behind a hung walk is one bound long (the guard gives up there), not many bounds."""
    assert elapsed <= BOUND * 2 + SLACK, f"waited {elapsed:.3f}s with a bound of {BOUND}s"


def _plain(nodes: int = 3) -> dict[str, Any]:
    return {
        "monitors": [{"x": 0, "y": 0, "w": 1920, "h": 1080, "dpi": 96}],
        "windows": [
            {
                "name": "Untitled - Notepad",
                "controlType": "Window",
                "focused": True,
                "bounds": {"x": 0, "y": 0, "w": 1920, "h": 1080},
                "children": [
                    {"name": f"Item {i}", "controlType": "Button", "bounds": {"x": i, "y": 0, "w": 5, "h": 5}}
                    for i in range(nodes)
                ],
            }
        ],
    }


def _uac() -> dict[str, Any]:
    return {
        "windows": [
            {
                "name": "User Account Control",
                "focused": True,
                "bounds": {"x": 0, "y": 0, "w": 800, "h": 600},
                "children": [],
            }
        ]
    }


class _Hang:
    """A `_uia_raw` that blocks until released, and counts how many collections started."""

    def __init__(self) -> None:
        self.starts = 0
        self.release = threading.Event()

    def __call__(self) -> dict[str, Any]:
        self.starts += 1
        self.release.wait(10)
        return _plain()


@pytest.fixture
def hang(monkeypatch):
    fake = _Hang()
    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "UIA_BOUND_S", BOUND)
    monkeypatch.setattr(control, "_uia_raw", fake)
    yield fake
    fake.release.set()
    assert control._uia_flight.acquire(timeout=2)
    control._uia_flight.release()


def _wait_flight_free() -> None:
    assert control._uia_flight.acquire(timeout=2), "the collection never finished"
    control._uia_flight.release()


# ------------------------------------------------------------------ the wall-clock bound


@pytest.mark.parametrize("multiple", [20, 39, 40, 200])
def test_bound_assertion_fails_when_the_wait_is_far_too_long(multiple):
    simulated = BOUND * multiple  # a hung walk whose waiting is simulated, no real sleep
    if multiple < 40:
        assert simulated < OLD_LIMIT  # the old limit let this much waiting through with this BOUND
    with pytest.raises(AssertionError):
        _assert_within_bound(simulated)


def test_bound_assertion_accepts_one_bounded_wait_and_scheduling_slack():
    _assert_within_bound(BOUND)
    _assert_within_bound(BOUND * 2 + 0.3)


def test_perceive_refuses_inside_bound_when_uia_hangs(hang):
    started = time.monotonic()
    with pytest.raises(control.ControlError, match="screen"):
        control.perceive()
    _assert_within_bound(time.monotonic() - started)
    assert hang.starts == 1


def test_secure_guard_fails_closed_when_uia_hangs(hang):
    started = time.monotonic()
    with pytest.raises(control.ControlError, match="could not check"):
        control._secure_guard("type")
    _assert_within_bound(time.monotonic() - started)
    assert hang.starts == 1


def test_second_perceive_while_first_hangs_is_refused_without_new_walk(hang):
    with pytest.raises(control.ControlError):
        control.perceive()
    started = time.monotonic()
    with pytest.raises(control.ControlError):
        control.perceive()
    with pytest.raises(control.ControlError):
        control._secure_guard("click", [(1.0, 1.0)])
    _assert_within_bound(time.monotonic() - started)  # refused after the bounded wait, never a second walk
    assert hang.starts == 1


def test_flight_released_after_timeout_and_completion(hang):
    with pytest.raises(control.ControlError):
        control.perceive()
    hang.release.set()
    _wait_flight_free()
    hang.release.clear()
    hang.release.set()
    seen = control.perceive()
    assert seen["ok"] is True
    assert hang.starts == 2


def test_a_collection_error_still_reaches_the_caller_and_frees_the_flight(monkeypatch):
    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "_uia_raw", lambda: (_ for _ in ()).throw(RuntimeError("no UIA")))
    with pytest.raises(control.ControlError, match="no UIA"):
        control.perceive()
    _wait_flight_free()


# ------------------------------------------------------------------ the maxMs budget


def test_perception_budget_maxms_trips_with_real_elapsed(monkeypatch):
    ticks = iter([0.0, 6.0])  # the collection took six seconds
    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "_uia_raw", lambda: _plain(nodes=100))
    monkeypatch.setattr(control, "_clock", lambda: next(ticks))
    seen = control.perceive()
    assert seen["truncated"] is True
    assert seen["nodeCount"] < 101


def test_perception_budget_maxms_does_not_trip_on_a_fast_collection(monkeypatch):
    ticks = iter([0.0, 0.02])
    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "_uia_raw", lambda: _plain(nodes=100))
    monkeypatch.setattr(control, "_clock", lambda: next(ticks))
    seen = control.perceive()
    assert seen["truncated"] is False
    assert seen["nodeCount"] == 101


# ------------------------------------------------------------------ the secure-desktop guard on more actions


class _Win32Gui:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def IsIconic(self, _h):
        return False

    def SetForegroundWindow(self, _h):
        self.calls.append("focus")

    def GetForegroundWindow(self):
        return 7

    def PostMessage(self, _h, _m, _a, _b):
        self.calls.append("close")

    def IsWindow(self, _h):
        return False

    def IsWindowVisible(self, _h):
        return False


class _Clip:
    class Ctypes:
        @staticmethod
        def wstring_at(_p):
            return ""

        @staticmethod
        def memmove(_d, _s, _n):
            return None

        @staticmethod
        def create_unicode_buffer(_t):
            return object()

    class User32:
        def OpenClipboard(self, _h):
            return True

        def CloseClipboard(self):
            return True

        def GetClipboardData(self, _f):
            return 0

        def EmptyClipboard(self):
            return True

        def SetClipboardData(self, _f, _h):
            return True

        def RegisterClipboardFormatW(self, _n):
            return 77

        def IsClipboardFormatAvailable(self, _f):
            return False

    class Kernel32:
        def GlobalLock(self, _h):
            return 1

        def GlobalUnlock(self, _h):
            return True

        def GlobalAlloc(self, _f, _s):
            return 1


class _Desk:
    """Fakes for the four actions; `popen` and `gui` record what really ran."""

    def __init__(
        self,
        monkeypatch,
        raw: Any,
        error: Exception | None = None,
        desktop: str | None = "Default",
        title: str = "Notepad",
        exe: str | None = None,
        window_class: str | None = None,
    ) -> None:
        self.popen: list[Any] = []
        self.gui = _Win32Gui()
        self.written: list[str] = []

        def collect() -> dict[str, Any]:
            if error is not None:
                raise error
            return raw

        monkeypatch.setattr(control, "WINDOWS", True)
        monkeypatch.setattr(control, "_UIA_PLATFORM", True)
        monkeypatch.setattr(control, "_uia_raw", collect)
        monkeypatch.setattr(control, "_input_desktop_name", lambda: desktop)
        monkeypatch.setattr(control, "_window_exe", lambda _handle: exe)
        monkeypatch.setattr(control, "_window_class", lambda _handle: window_class, raising=False)
        monkeypatch.setattr(control, "_win32", lambda: (self.gui, None))
        monkeypatch.setitem(sys.modules, "win32con", type(sys)("win32con"))
        sys.modules["win32con"].SW_RESTORE = 9  # type: ignore[attr-defined]
        sys.modules["win32con"].WM_CLOSE = 16  # type: ignore[attr-defined]
        monkeypatch.setattr(control, "_resolve_window", lambda _title=None, hwnd=None: (7, title))
        monkeypatch.setattr(control.time, "sleep", lambda _s: None)
        monkeypatch.setattr(control.os.path, "exists", lambda path: str(path).endswith(".exe"))
        monkeypatch.setattr(control.subprocess, "Popen", self._popen)
        monkeypatch.setattr(control, "_windows_clipboard", lambda: (_Clip.Ctypes, _Clip.User32(), _Clip.Kernel32()))

    def _popen(self, cmd, **_kwargs):
        self.popen.append(cmd)

        class Proc:
            pid = 5

        return Proc()


def _launch():
    return control.launch_app("C:/tools/app.exe")


def _focus():
    return control.focus_window("Notepad")


def _close():
    return control.close_window("Notepad")


def _clipboard():
    return control.clipboard_write("hello")


ACTIONS = {"launch": _launch, "focus": _focus, "close": _close, "clipboard_write": _clipboard}


def _ran(desk: _Desk, name: str) -> bool:
    return bool(desk.popen) if name == "launch" else bool(desk.gui.calls) if name != "clipboard_write" else False


@pytest.mark.parametrize("name", list(ACTIONS))
def test_actions_refused_on_secure_desktop(monkeypatch, name):
    desk = _Desk(monkeypatch, _uac())
    with pytest.raises(control.ControlError, match="secure prompt"):
        ACTIONS[name]()
    assert not _ran(desk, name)


@pytest.mark.parametrize("name", list(ACTIONS))
def test_actions_allowed_when_the_tree_cannot_be_read_on_a_normal_desktop(monkeypatch, name):
    desk = _Desk(monkeypatch, {}, error=RuntimeError("UI Automation is unavailable"))
    assert ACTIONS[name]()["ok"] is True
    assert bool(desk.popen) == (name == "launch")


@pytest.mark.parametrize("desktop", ["Winlogon", None])
@pytest.mark.parametrize("name", list(ACTIONS))
def test_actions_refused_when_the_tree_cannot_be_read_on_a_secure_or_unreadable_desktop(monkeypatch, name, desktop):
    desk = _Desk(monkeypatch, {}, error=RuntimeError("UI Automation is unavailable"), desktop=desktop)
    with pytest.raises(control.ControlError, match="secure prompt|could not tell"):
        ACTIONS[name]()
    assert not _ran(desk, name)


def test_launch_refused_on_secure_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _uac())
    with pytest.raises(control.ControlError):
        _launch()
    assert desk.popen == []


def test_focus_refused_on_secure_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _uac())
    with pytest.raises(control.ControlError):
        _focus()
    assert desk.gui.calls == []


def test_close_refused_on_secure_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _uac())
    with pytest.raises(control.ControlError):
        _close()
    assert desk.gui.calls == []


def test_clipboard_write_refused_on_secure_desktop(monkeypatch):
    _Desk(monkeypatch, _uac())
    with pytest.raises(control.ControlError, match="secure prompt"):
        _clipboard()


def test_launch_allowed_on_normal_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _plain())
    assert _launch()["ok"] is True
    assert len(desk.popen) == 1


def test_focus_allowed_on_normal_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _plain())
    assert _focus()["ok"] is True
    assert desk.gui.calls == ["focus"]


def test_close_allowed_on_normal_desktop(monkeypatch):
    desk = _Desk(monkeypatch, _plain())
    assert _close()["ok"] is True
    assert desk.gui.calls == ["close"]


def test_clipboard_write_allowed_on_normal_desktop(monkeypatch):
    _Desk(monkeypatch, _plain())
    assert _clipboard()["ok"] is True


def test_a_password_field_does_not_block_launch_focus_close_or_clipboard_write(monkeypatch):
    raw = _plain()
    raw["windows"][0]["children"].append({"name": "Password", "isPassword": True, "focused": True})
    desk = _Desk(monkeypatch, raw)
    assert _launch()["ok"] is True
    assert _focus()["ok"] is True
    assert _close()["ok"] is True
    assert _clipboard()["ok"] is True
    assert len(desk.popen) == 1


def test_off_windows_the_guard_does_not_apply(monkeypatch):
    desk = _Desk(monkeypatch, _uac())
    monkeypatch.setattr(control, "_UIA_PLATFORM", False)
    assert _launch()["ok"] is True
    assert len(desk.popen) == 1


def test_guarded_desktop_actions_exclude_file_write():
    """File writes are not a screen action: the guard action set never names one."""
    assert control._GUARDED_DESKTOP_ACTIONS == frozenset({"launch", "focus", "close", "clipboard_write"})


# ------------------------------------------------------------------ a hung walk never blocks the four actions


@pytest.mark.parametrize("name", ["focus", "close"])
def test_hung_walk_does_not_block_close_window_or_focus_window(monkeypatch, hang, name):
    desk = _Desk(monkeypatch, {})
    monkeypatch.setattr(control, "_uia_raw", hang)
    with pytest.raises(control.ControlError):
        control.perceive()  # the first caller times out and leaves the walk running
    started = time.monotonic()
    assert ACTIONS[name]()["ok"] is True
    assert time.monotonic() - started < BOUND  # no waiting behind the hung walk
    assert desk.gui.calls == [name]
    started = time.monotonic()
    with pytest.raises(control.ControlError, match="still reading the screen"):
        control.perceive()  # a second perceive is still refused, inside the bound
    _assert_within_bound(time.monotonic() - started)
    assert hang.starts == 1


# ------------------------------------------------------------------ two callers share one short walk


class _SpyFlight:
    """The single-flight lock; `waiting` is set when a caller blocks on it while it is held."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.waiting = threading.Event()

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        if blocking and self._lock.locked():
            self.waiting.set()
        return self._lock.acquire(blocking, timeout)

    def release(self) -> None:
        self._lock.release()


def test_two_callers_behind_one_short_walk_both_succeed(monkeypatch):
    spy = _SpyFlight()
    gate = threading.Event()
    entered = threading.Event()

    def collect() -> dict[str, Any]:
        entered.set()
        gate.wait(5)
        return _plain()

    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "UIA_BOUND_S", 5.0)
    monkeypatch.setattr(control, "_uia_flight", spy)
    monkeypatch.setattr(control, "_uia_raw", collect)
    results: list[Any] = []

    def caller() -> None:
        try:
            results.append(control.perceive())
        except Exception as exc:  # recorded for the assertion
            results.append(exc)

    first = threading.Thread(target=caller)
    first.start()
    assert entered.wait(5)
    second = threading.Thread(target=caller)
    second.start()
    assert spy.waiting.wait(5)  # the second caller is now waiting behind the first walk
    gate.set()
    first.join(5)
    second.join(5)
    assert [r["ok"] for r in results if isinstance(r, dict)] == [True, True], results


def test_second_caller_refused_after_bound_behind_hung_walk(hang):
    with pytest.raises(control.ControlError):
        control.perceive()  # leaves the hung walk holding the flight
    started = time.monotonic()
    with pytest.raises(control.ControlError, match="still reading the screen"):
        control.perceive()
    waited = time.monotonic() - started
    _assert_within_bound(waited)
    assert waited >= BOUND * 0.5  # it did wait for the running walk first
    assert hang.starts == 1

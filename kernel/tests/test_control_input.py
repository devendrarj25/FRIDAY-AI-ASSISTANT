"""Typing, clicking, keys and the clipboard on Windows, with the DLLs and the driver replaced."""

import ctypes
import sys
import types
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import control  # noqa: E402

UNICODE, UP = 0x0004, 0x0002


class _Row(ctypes.Structure):
    """The INPUT record as 64-bit Windows lays it out, written down independently of the code under test."""

    _fields_ = [
        ("type", ctypes.c_uint32),
        ("_pad", ctypes.c_uint32),
        ("vk", ctypes.c_uint16),
        ("scan", ctypes.c_uint16),
        ("flags", ctypes.c_uint32),
        ("time", ctypes.c_uint32),
        ("_pad2", ctypes.c_uint32),
        ("extra", ctypes.c_uint64),
        ("_rest", ctypes.c_uint64),
    ]


class _Window:
    """What an ordinary text field would show after the key events."""

    def __init__(self, take: int | None = None) -> None:
        self.events: list[tuple[int, int, int, int]] = []
        self.sizes: set[int] = set()
        self.take = take

    def dll(self, _name, **_kwargs):
        outer = self

        def send(count, rows, size):
            outer.sizes.add(size)
            if outer.take is not None and len(outer.events) >= outer.take:
                return 0
            for row in (_Row * count).from_address(getattr(rows, "value", rows)):
                outer.events.append((row.type, row.vk, row.scan, row.flags))
            return count

        return types.SimpleNamespace(SendInput=_Function(send))

    @property
    def text(self) -> str:
        units = b""
        for _type, vk, scan, flags in self.events:
            if flags & UP:
                continue
            units += {0x0D: "\n", 0x09: "\t"}[vk].encode("utf-16-le") if vk else scan.to_bytes(2, "little")
        return units.decode("utf-16-le")


class _Function:
    """A DLL function: callable, and it takes restype and argtypes."""

    restype: Any = None
    argtypes: Any = None

    def __init__(self, body) -> None:
        self.body = body

    def __call__(self, *args):
        return self.body(*args)


class _Gui:
    KEYBOARD_KEYS = ["ctrl", "win", "enter", "s", "c", "+", " ", "space", "f5", "alt"]

    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.at = (5, 5)
        self.corner = False

    def failSafeCheck(self):
        if self.corner:
            raise RuntimeError("the pointer is in a corner")

    def position(self):
        return self.at

    def typewrite(self, text, interval=0.0):
        self.calls.append(("typewrite", text))

    def hotkey(self, *keys):
        self.calls.append(("hotkey", keys))

    def click(self, **kwargs):
        self.calls.append(("click", kwargs))

    def scroll(self, amount, x=None, y=None):
        self.calls.append(("scroll", amount))


FIELD = {"controlType": "Edit", "isPassword": False, "name": "", "className": "Edit", "runtimeId": [42, 1]}


def _tree(title: str = "Untitled - Notepad", controls: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    box = {"x": 0, "y": 0, "w": 800, "h": 600}
    return {
        "monitors": [{"x": 0, "y": 0, "w": 1920, "h": 1080, "dpi": 96}],
        "windows": [
            {"name": title, "controlType": "Window", "focused": True, "bounds": box, "children": controls or []}
        ],
        "focusedElement": FIELD,
    }


def _control(name: str, kind: str, patterns: list[str]) -> dict[str, Any]:
    return {"name": name, "controlType": kind, "patterns": patterns, "bounds": {"x": 1, "y": 1, "w": 50, "h": 20}}


@pytest.fixture
def pc(monkeypatch):
    """A Windows PC with Notepad in front."""
    window, gui = _Window(), _Gui()
    monkeypatch.setattr(control, "WINDOWS", True)
    monkeypatch.setattr(control, "_pyautogui", lambda: gui)
    monkeypatch.setattr(control, "_uia_raw", _tree)
    monkeypatch.setattr(control, "_uia_focus", lambda: FIELD)
    monkeypatch.setattr(control.time, "sleep", lambda _s: None)
    monkeypatch.setattr(ctypes, "WinDLL", window.dll, raising=False)
    return types.SimpleNamespace(window=window, gui=gui, patch=monkeypatch)


# ------------------------------------------------------------------ typing


@pytest.mark.parametrize("text", ["नमस्ते ₹500 café 😀", "hello world", "一二三", "line one\nline two\tend"])
def test_every_letter_reaches_the_window(pc, text):
    result = control.type_text(text, interval=0)
    assert pc.window.text == text
    assert result["ok"] is True and result["typed"] == len(text)
    assert pc.gui.calls == []


@pytest.mark.skipif(ctypes.sizeof(ctypes.c_void_p) != 8, reason="the record is laid out for 64-bit Windows")
def test_the_record_has_the_size_and_flags_windows_checks(pc):
    control.type_text("ह", interval=0)
    assert pc.window.sizes == {40} and ctypes.sizeof(_Row) == 40
    assert pc.window.events == [(1, 0, 0x0939, UNICODE), (1, 0, 0x0939, UNICODE | UP)]


def test_enter_is_one_key_whatever_the_line_end(pc):
    control.type_text("a\r\nb\rc", interval=0)
    assert pc.window.text == "a\nb\nc"


def test_only_what_really_went_out_is_counted(pc):
    pc.window.take = 6  # three characters, a down and an up each
    with pytest.raises(control.ControlError, match=r"did not take “ ”.*typed 3 of 7"):
        control.type_text("hey lad", interval=0)


def test_a_character_no_key_can_make_is_named_before_anything_is_typed(pc):
    for bad in ("ok\x07", "ok\ud83d", "ok\x7f"):
        with pytest.raises(control.ControlError, match="nothing was typed"):
            control.type_text(bad)
    assert pc.window.events == []


def test_the_pointer_in_a_corner_stops_the_typing(pc):
    pc.gui.corner = True
    with pytest.raises(control.ControlError, match="corner"):
        control.type_text("hello")
    assert pc.window.events == []


def test_the_chunk_guard_still_stands_between_the_pieces(pc):
    pc.patch.setattr(control, "_uia_focus", lambda: {**FIELD, "isPassword": True, "controlType": "Password"})
    with pytest.raises(control.ControlError, match=r"password field.*typed 8 of 20"):
        control.type_text("न" * 20, interval=0)
    assert pc.window.text == "न" * 8


def test_off_windows_a_letter_the_driver_would_drop_is_refused(monkeypatch):
    gui = _Gui()
    monkeypatch.setattr(control, "WINDOWS", False)
    monkeypatch.setattr(control, "_pyautogui", lambda: gui)
    monkeypatch.setattr(control, "_uia_raw", _tree)
    with pytest.raises(control.ControlError, match="plain English"):
        control.type_text("नमस्ते")
    assert gui.calls == []


# ------------------------------------------------------------------ a window's title, or a control's name


@pytest.fixture
def windows(pc):
    """Two windows are open; `focused` records which one was brought to the front."""
    focused: list[Any] = []
    pc.patch.setattr(control, "_open_windows", lambda: [(7, "Untitled - Notepad"), (9, "Budget - Excel")])
    pc.patch.setattr(
        control,
        "focus_window",
        lambda title, hwnd: focused.append(title or hwnd) or {"ok": True, "hwnd": 7, "title": str(title)},
    )
    gui32 = types.SimpleNamespace(GetWindowRect=lambda _h: (0, 0, 800, 600))
    pc.patch.setattr(control, "_win32", lambda: (gui32, None))
    pc.focused = focused
    return pc


def test_a_window_title_is_focused_and_then_typed_into(windows):
    assert control.type_text("hello", target="Notepad", interval=0)["ok"] is True
    assert windows.focused == ["Notepad"] and windows.window.text == "hello"


def test_the_title_bar_of_the_window_is_not_a_control(windows):
    windows.patch.setattr(
        control, "_uia_raw", lambda: _tree(controls=[_control("Untitled - Notepad", "TitleBar", ["Value"])])
    )
    control.type_text("hello", target="Untitled - Notepad", interval=0)
    assert windows.focused == ["Untitled - Notepad"] and windows.window.text == "hello"


def test_a_control_by_name_is_still_used_directly(windows, monkeypatch):
    import uia_windows

    used: list[tuple[str, str]] = []
    monkeypatch.setattr(uia_windows, "perform_pattern", lambda s, p, v: used.append((p, v)) or {"ok": True})
    windows.patch.setattr(control, "_uia_raw", lambda: _tree(controls=[_control("Save", "Button", ["Invoke"])]))
    assert control.click(target="Save") == {"ok": True}
    assert used == [("Invoke", "")] and windows.focused == [] and windows.gui.calls == []


def test_a_name_that_is_neither_says_so_and_nothing_is_touched(windows):
    with pytest.raises(control.ControlError, match="no control or window named “Nowhere”"):
        control.type_text("hello", target="Nowhere")
    with pytest.raises(control.ControlError, match="no control or window named “Nowhere”"):
        control.click(target="Nowhere")
    assert windows.focused == [] and windows.window.events == [] and windows.gui.calls == []


def test_a_password_control_named_as_the_target_is_never_typed_into(windows):
    secret = {**_control("Password", "Password", ["Value"]), "isPassword": True, "name": ""}
    raw = {**_tree(controls=[secret]), "focusedElement": {**FIELD, "isPassword": True, "controlType": "Password"}}
    windows.patch.setattr(control, "_uia_raw", lambda: raw)
    with pytest.raises(control.ControlError, match="password"):
        control.type_text("hunter2", target="Notepad")
    assert windows.window.events == []


def test_a_click_on_a_window_needs_the_pointer_in_it_or_a_place(windows):
    windows.gui.at = (10, 10)
    assert control.click(target="Notepad")["at"] == [10, 10]
    windows.gui.at = (1500, 900)
    with pytest.raises(control.ControlError, match="say where in it to click"):
        control.click(target="Notepad")
    assert control.click(x=20, y=30, target="Notepad")["at"] == [20, 30]


def test_keys_never_go_into_the_window_that_stayed_in_front(pc):
    pc.patch.setattr(control, "_win32", lambda: (None, None))
    pc.patch.setattr(control, "_open_windows", lambda: [(9, "Budget - Excel")])
    pc.patch.setattr(
        control, "focus_window", lambda title, hwnd: {"ok": False, "error": "another window kept the focus"}
    )
    for act in (
        lambda: control.type_text("x", target="Excel"),
        lambda: control.hotkey(["ctrl", "s"], target="Excel"),
        lambda: control.click(x=1, y=1, target="Excel"),
        lambda: control.scroll(-3, target="Excel"),
    ):
        with pytest.raises(control.ControlError, match="kept the focus"):
            act()
    assert pc.window.events == [] and pc.gui.calls == []


# ------------------------------------------------------------------ keys, wheel, pointer


def test_an_unknown_key_is_refused_instead_of_skipped(pc):
    with pytest.raises(control.ControlError, match="no key named “hyper”"):
        control.hotkey(["ctrl", "hyper"])
    assert pc.gui.calls == []


@pytest.mark.parametrize(
    "given,sent",
    [
        (["Control", "S"], ("ctrl", "s")),
        ("ctrl+c", ("ctrl", "c")),
        (["ctrl+s"], ("ctrl", "s")),
        ("ctrl++", ("ctrl", "+")),
        (["windows"], ("win",)),
        (["+"], ("+",)),
    ],
)
def test_keys_by_their_everyday_names(pc, given, sent):
    control.hotkey(given)
    assert pc.gui.calls == [("hotkey", sent)]


def test_one_scroll_step_is_one_notch_on_windows(pc):
    assert control.scroll(-3, x=5, y=5)["amount"] == -3
    assert pc.gui.calls == [("scroll", -360)]


def test_half_a_place_is_refused(pc):
    for act in (lambda: control.click(x=5), lambda: control.scroll(-1, y=5)):
        with pytest.raises(control.ControlError, match="both x and y"):
            act()
    with pytest.raises(control.ControlError, match="region"):
        control._read_text_unchecked([1, 2, 3])
    assert pc.gui.calls == []


# ------------------------------------------------------------------ close and focus


class _Win32:
    def __init__(self, closes_after: int = 99, front: int = 7) -> None:
        self.closes_after, self.front, self.looks = closes_after, front, 0

    def IsWindow(self, _h):
        self.looks += 1
        return self.looks <= self.closes_after

    def IsWindowVisible(self, _h):
        return True

    def IsIconic(self, _h):
        return False

    def PostMessage(self, *_a):
        return None

    def SetForegroundWindow(self, _h):
        return None

    def GetForegroundWindow(self):
        return self.front


def _desk(pc, gui32):
    con: Any = types.ModuleType("win32con")
    con.WM_CLOSE, con.SW_RESTORE = 16, 9
    pc.patch.setitem(sys.modules, "win32con", con)
    pc.patch.setattr(control, "_win32", lambda: (gui32, None))
    pc.patch.setattr(control, "_desktop_guard", lambda _action: None)
    pc.patch.setattr(control, "_open_windows", lambda: [(7, "Letter - Word")])
    pc.patch.setattr(control, "_window_exe", lambda _h: "winword.exe")
    pc.patch.setattr(control, "_window_class", lambda _h: "OpusApp")


def test_a_slow_program_gets_time_to_close(pc):
    _desk(pc, _Win32(closes_after=20))  # two seconds at a tenth each: the old wait was 0.4
    assert control.close_window("Word") == {"ok": True, "hwnd": 7, "title": "Letter - Word", "closed": True}


def test_a_window_that_stays_open_says_why(pc):
    gui32 = _Win32()
    _desk(pc, gui32)
    result = control.close_window("Word")
    assert result["ok"] is False and result["closed"] is False
    assert "still open" in result["error"] and "save your work" in result["error"]
    assert 25 <= gui32.looks <= 35  # about three seconds


def test_a_window_that_does_not_come_forward_says_so(pc):
    _desk(pc, _Win32(front=99))
    result = control.focus_window("Word")
    assert result["ok"] is False and "did not bring “Letter - Word” to the front" in result["error"]


def test_a_closed_handle_is_named(pc):
    _desk(pc, _Win32(closes_after=0))
    with pytest.raises(control.ControlError, match="no longer open"):
        control.close_window(hwnd=7)


def test_a_title_is_matched_whole_first_and_through_its_hidden_parts(pc):
    mail = "@".join(["owner", "mail.example"])
    pc.patch.setattr(control, "_win32", lambda: (None, None))
    pc.patch.setattr(control, "_open_windows", lambda: [(1, "Notepad - tips"), (2, "Notepad"), (3, f"Inbox {mail}")])
    assert control._resolve_window("notepad")[0] == 2
    assert control._resolve_window("tips")[0] == 1
    assert control._resolve_window(mail)[0] == 3
    assert control._resolve_window("Inbox <email>")[0] == 3  # the title as the window list shows it


# ------------------------------------------------------------------ starting an app


@pytest.fixture
def starts(pc):
    calls: list[list[str]] = []
    pc.exit_code = None
    pc.patch.setattr(control, "_desktop_guard", lambda _action: None)
    pc.patch.setattr(control, "env_which", lambda _name: None)
    pc.patch.setattr(control, "_start_menu_entries", lambda: {"Chrome": "chrome.lnk"})
    pc.patch.setattr(control.os.path, "exists", lambda path: str(path).endswith((".lnk", ".pdf")))
    pc.patch.setattr(
        control.subprocess,
        "Popen",
        lambda cmd, **_k: calls.append(cmd) or types.SimpleNamespace(pid=3, poll=lambda: pc.exit_code),
    )
    pc.started = calls
    return pc


def test_a_web_address_stays_one_argument(starts):
    control.launch_app("chrome", ["https://site.example/?a=1&b=2", "two words & more"])
    assert starts.started[0][4:] == ["chrome.lnk", "https://site.example/?a=1^&b=2", "two words & more"]
    control.launch_app("chrome", "--new-window")
    assert starts.started[1][4:] == ["chrome.lnk", "--new-window"]
    with pytest.raises(control.ControlError, match="quote"):
        control.launch_app("chrome", ['x" & calc'])


def test_a_document_is_opened_with_its_app(starts):
    starts.patch.setattr(control.os.path, "isabs", lambda _p: True)
    control.launch_app("C:/work/plan.pdf")
    assert starts.started[0] == ["cmd", "/c", "start", "", "C:/work/plan.pdf"]


def test_an_app_windows_cannot_find_is_not_a_success(starts):
    starts.exit_code = 1
    with pytest.raises(control.ControlError, match="could not find or open “zz-nothing”"):
        control.launch_app("zz-nothing")


# ------------------------------------------------------------------ clipboard


class _Clipboard:
    """user32 and kernel32 with addresses above 4 GB, as 64-bit Windows hands out."""

    HANDLE, POINTER = 0x1_2345_6789_0, 0x7FF6_0000_1000

    def __init__(self) -> None:
        self.data: bytes | None = None
        self.locked = b""
        self.busy = 0
        self.takes = True
        self.freed: list[int] = []
        self.functions: dict[str, _Function] = {}

    def dll(self, _name, **_kwargs):
        outer = self
        bodies = {
            "OpenClipboard": outer._open,
            "CloseClipboard": lambda: 1,
            "EmptyClipboard": outer._empty,
            "GetClipboardData": lambda _f: outer.HANDLE if outer.data else None,
            "SetClipboardData": outer._set,
            "RegisterClipboardFormatW": lambda _n: 77,
            "IsClipboardFormatAvailable": lambda _f: 0,
            "GlobalAlloc": lambda _f, _n: outer.HANDLE,
            "GlobalLock": lambda h: outer.POINTER if h == outer.HANDLE else None,
            "GlobalUnlock": lambda _h: 1,
            "GlobalFree": lambda h: outer.freed.append(h),
        }
        for name, body in bodies.items():
            outer.functions.setdefault(name, _Function(body))
        return types.SimpleNamespace(**outer.functions)

    def _open(self, _h):
        self.busy -= 1
        return 0 if self.busy >= 0 else 1

    def _empty(self):
        self.data = None
        return 1

    def _set(self, _f, handle):
        assert handle == self.HANDLE
        if self.takes:
            self.data = self.locked
        return handle if self.takes else None


@pytest.fixture
def clip(pc):
    board = _Clipboard()
    pc.patch.setattr(ctypes, "WinDLL", board.dll, raising=False)
    pc.patch.setattr(control, "_desktop_guard", lambda _action: None)

    def memmove(pointer, block, size):
        assert pointer == board.POINTER
        board.locked = bytes(block[:size])

    def wstring_at(pointer):
        assert pointer == board.POINTER
        return (board.data or b"").decode("utf-16-le").split("\0")[0]

    pc.patch.setattr(ctypes, "memmove", memmove)
    pc.patch.setattr(ctypes, "wstring_at", wstring_at)
    return board


def test_the_clipboard_keeps_whole_handles_and_whole_text(clip):
    text = "नमस्ते 😀😀 end"
    assert control.clipboard_write(text)["ok"] is True
    # Two emoji are four units: counting characters cut the text and its end mark off.
    assert clip.data == text.encode("utf-16-le") + b"\0\0"
    assert control.clipboard_read()["text"] == text
    for name in ("GetClipboardData", "SetClipboardData", "GlobalAlloc", "GlobalLock"):
        assert clip.functions[name].restype is ctypes.c_void_p, name
    assert clip.functions["GlobalLock"].argtypes == [ctypes.c_void_p]


def test_a_clipboard_another_program_holds_is_tried_again(clip):
    clip.busy = 3
    assert control.clipboard_write("x")["ok"] is True
    clip.busy = 50
    with pytest.raises(control.ControlError, match="another program is using the clipboard"):
        control.clipboard_read()


def test_a_clipboard_that_refuses_the_text_is_not_a_success(clip):
    clip.takes = False
    with pytest.raises(control.ControlError, match="did not take the text"):
        control.clipboard_write("x")
    assert clip.freed == [clip.HANDLE]

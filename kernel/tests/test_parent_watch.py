"""The kernel ends itself when the desktop app that started it is gone."""

import io
import os
import sys
import threading

import parent_watch


def test_off_without_parent_pid():
    assert parent_watch.start({}, on_gone=lambda: (_ for _ in ()).throw(AssertionError)) == []
    assert parent_watch.start({"FRIDAY_PARENT_PID": "x"}) == []


def test_stdin_eof_with_a_dead_parent_ends_the_kernel():
    fired = threading.Event()
    threads = parent_watch.start(
        {"FRIDAY_PARENT_PID": str(os.getpid())},
        stdin=io.BytesIO(b""),
        alive=lambda _pid: False,
        on_gone=fired.set,
        poll_seconds=30,
    )
    assert len(threads) == 2
    assert fired.wait(5)


def test_stdin_eof_alone_never_ends_a_kernel_whose_parent_lives():
    """A pipe that reads as closed for another reason (no stdin given) must not stop the kernel."""
    fired = threading.Event()
    threads = parent_watch.start(
        {"FRIDAY_PARENT_PID": str(os.getpid())},
        stdin=io.BytesIO(b""),
        alive=lambda _pid: True,
        on_gone=fired.set,
        poll_seconds=0.05,
    )
    for thread in threads:
        if thread.name == "friday-parent-eof":
            thread.join(5)
    assert not fired.wait(0.5)


def test_a_probe_that_fails_reads_as_alive():
    fired = threading.Event()

    def broken(_pid):
        raise OSError("probe failed")

    parent_watch.start(
        {"FRIDAY_PARENT_PID": "4242"}, stdin=io.BytesIO(b""), alive=broken, on_gone=fired.set, poll_seconds=0.05
    )
    assert not fired.wait(0.5)


def test_windows_runs_the_pid_poll_only(monkeypatch):
    """No thread sits in a synchronous read of the inherited pipe on Windows."""
    monkeypatch.setattr(parent_watch.sys, "platform", "win32")
    threads = parent_watch.start(
        {"FRIDAY_PARENT_PID": "4242"}, alive=lambda _pid: True, on_gone=lambda: None, poll_seconds=30
    )
    assert [t.name for t in threads] == ["friday-parent-poll"]


def test_windows_parent_probe_uses_only_no_such_process_as_gone(monkeypatch):
    """OpenProcess failing with access denied or any other error never reads as a dead parent (ctypes faked)."""
    import types

    errors = {"code": 5}

    class Fn:
        def __init__(self, result):
            self.result = result
            self.argtypes = None
            self.restype = None

        def __call__(self, *_a):
            return self.result

    fake_kernel = types.SimpleNamespace(OpenProcess=Fn(0), GetExitCodeProcess=Fn(1), CloseHandle=Fn(1))
    fake_ctypes = types.SimpleNamespace(
        WinDLL=lambda *_a, **_k: fake_kernel,
        get_last_error=lambda: errors["code"],
        POINTER=lambda t: t,
        byref=lambda v: v,
    )
    fake_wintypes = types.SimpleNamespace(DWORD=int, BOOL=int, HANDLE=int)
    fake_ctypes.wintypes = fake_wintypes
    monkeypatch.setattr(parent_watch.sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)
    monkeypatch.setitem(sys.modules, "ctypes.wintypes", fake_wintypes)
    assert parent_watch.parent_alive(4242) is True  # access denied
    errors["code"] = 6
    assert parent_watch.parent_alive(4242) is True  # any other error
    errors["code"] = 87
    assert parent_watch.parent_alive(4242) is False  # no such process


def test_pid_poll_ends_the_kernel_when_the_parent_is_gone():
    fired = threading.Event()
    calls = []

    def alive(pid):
        calls.append(pid)
        return False

    class Open(io.RawIOBase):
        def isatty(self):
            return False

        def read(self, _n=-1):
            threading.Event().wait(30)
            return b""

    parent_watch.start({"FRIDAY_PARENT_PID": "4242"}, stdin=Open(), alive=alive, on_gone=fired.set, poll_seconds=0.05)
    assert fired.wait(5)
    assert calls[0] == 4242


def test_a_live_parent_keeps_the_kernel():
    assert parent_watch.parent_alive(os.getpid()) is True

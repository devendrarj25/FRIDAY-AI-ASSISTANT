"""The kernel ends itself when the desktop app that started it is gone."""

import io
import os
import threading

import parent_watch


def test_off_without_parent_pid():
    assert parent_watch.start({}, on_gone=lambda: (_ for _ in ()).throw(AssertionError)) == []
    assert parent_watch.start({"FRIDAY_PARENT_PID": "x"}) == []


def test_stdin_eof_ends_the_kernel():
    fired = threading.Event()
    threads = parent_watch.start(
        {"FRIDAY_PARENT_PID": str(os.getpid())},
        stdin=io.BytesIO(b""),
        alive=lambda _pid: True,
        on_gone=fired.set,
        poll_seconds=30,
    )
    assert len(threads) == 2
    assert fired.wait(5)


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

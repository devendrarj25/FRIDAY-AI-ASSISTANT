"""Background mode for a worker thread: balanced begin and end, a no-op off Windows, never an error for the work."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import win_background as wb  # noqa: E402


class FakeKernel32:
    def __init__(self, refuse: bool = False, explode: bool = False):
        self.calls: list[tuple[str, int | None]] = []
        self.refuse = refuse
        self.explode = explode

    def GetCurrentThread(self) -> int:  # noqa: N802 - the Win32 name
        self.calls.append(("thread", None))
        return 7

    def SetThreadPriority(self, handle: int, mode: int) -> int:  # noqa: N802 - the Win32 name
        self.calls.append(("mode", mode))
        if self.explode:
            raise OSError("boom")
        return 0 if self.refuse and mode == wb.THREAD_MODE_BACKGROUND_BEGIN else 1


@pytest.fixture(autouse=True)
def _default_on(monkeypatch):
    monkeypatch.delenv(wb.OFF_ENV, raising=False)


def test_begin_and_end_are_balanced_around_the_work():
    api = FakeKernel32()
    with wb.background_thread(kernel32=api, platform="win32") as began:
        assert began is True
        assert api.calls[-1] == ("mode", wb.THREAD_MODE_BACKGROUND_BEGIN)
    assert [c for c in api.calls if c[0] == "mode"] == [
        ("mode", wb.THREAD_MODE_BACKGROUND_BEGIN),
        ("mode", wb.THREAD_MODE_BACKGROUND_END),
    ]


def test_end_runs_even_when_the_work_raises():
    api = FakeKernel32()
    with pytest.raises(ValueError):
        with wb.background_thread(kernel32=api, platform="win32"):
            raise ValueError("scan failed")
    assert api.calls[-1] == ("mode", wb.THREAD_MODE_BACKGROUND_END)


def test_a_refused_begin_never_calls_end_and_the_work_still_runs():
    api = FakeKernel32(refuse=True)
    with wb.background_thread(kernel32=api, platform="win32") as began:
        assert began is False
    assert [c for c in api.calls if c[0] == "mode"] == [("mode", wb.THREAD_MODE_BACKGROUND_BEGIN)]


def test_an_exception_from_the_api_is_swallowed():
    api = FakeKernel32(explode=True)
    with wb.background_thread(kernel32=api, platform="win32") as began:
        assert began is False


def test_other_systems_and_the_off_switch_do_nothing(monkeypatch):
    api = FakeKernel32()
    with wb.background_thread(kernel32=api, platform="linux") as began:
        assert began is False
    monkeypatch.setenv(wb.OFF_ENV, "0")
    with wb.background_thread(kernel32=api, platform="win32") as began:
        assert began is False
    assert api.calls == []


def test_the_decorator_keeps_the_result_and_the_name():
    @wb.background
    def work(a: int, b: int = 1) -> int:
        """doc"""
        return a + b

    assert work(2, b=3) == 5
    assert work.__name__ == "work" and work.__doc__ == "doc"


def test_the_scan_workers_are_wrapped():
    import folder_watch

    import memory

    assert hasattr(folder_watch.scan, "__wrapped__")
    assert hasattr(memory.VectorMemory._walk, "__wrapped__")
    assert hasattr(memory.VectorMemory._public_chunks, "__wrapped__")

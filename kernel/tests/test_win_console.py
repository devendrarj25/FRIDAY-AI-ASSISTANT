"""win_console keeps child consoles hidden on Windows and changes nothing elsewhere."""

import unittest

import win_console
from win_console import CREATE_NEW_CONSOLE, CREATE_NO_WINDOW, DETACHED_PROCESS


class FakePopen:
    def __init__(self, *args, **kwargs):
        self.args = args
        self.kwargs = kwargs


class HiddenTests(unittest.TestCase):
    def test_win32_adds_flag_and_keeps_existing(self):
        self.assertEqual(win_console.hidden(platform="win32"), {"creationflags": CREATE_NO_WINDOW})
        self.assertEqual(
            win_console.hidden({"creationflags": 0x200}, platform="win32"), {"creationflags": 0x200 | CREATE_NO_WINDOW}
        )

    def test_win32_never_sets_startupinfo(self):
        self.assertEqual(set(win_console.hidden(platform="win32")), {"creationflags"})

    def test_linux_is_empty(self):
        self.assertEqual(win_console.hidden(platform="linux"), {})
        self.assertEqual(win_console.hidden({"creationflags": 4}, platform="darwin"), {})

    def test_run_looks_up_subprocess_at_call_time(self):
        seen = {}
        original = win_console.subprocess.run
        win_console.subprocess.run = lambda *a, **k: seen.update(k) or "ok"
        try:
            self.assertEqual(win_console.run(["x"], timeout=1), "ok")
        finally:
            win_console.subprocess.run = original
        self.assertEqual(seen["timeout"], 1)


class InstallTests(unittest.TestCase):
    def make(self):
        return type("P", (FakePopen,), {})

    def test_sets_flag_when_missing(self):
        cls = self.make()
        self.assertTrue(win_console.install("win32", cls))
        self.assertEqual(cls(["a"]).kwargs["creationflags"], CREATE_NO_WINDOW)
        self.assertEqual(cls(["a"], creationflags=0x200).kwargs["creationflags"], 0x200 | CREATE_NO_WINDOW)

    def test_leaves_visible_and_detached_alone(self):
        cls = self.make()
        win_console.install("win32", cls)
        self.assertEqual(cls(["a"], creationflags=CREATE_NEW_CONSOLE).kwargs["creationflags"], CREATE_NEW_CONSOLE)
        self.assertEqual(cls(["a"], creationflags=DETACHED_PROCESS).kwargs["creationflags"], DETACHED_PROCESS)

    def test_positional_creationflags_alone(self):
        cls = self.make()
        win_console.install("win32", cls)
        child = cls(*(["a"] + [None] * 13))
        self.assertNotIn("creationflags", child.kwargs)

    def test_idempotent(self):
        cls = self.make()
        win_console.install("win32", cls)
        first = cls.__init__
        self.assertTrue(win_console.install("win32", cls))
        self.assertIs(cls.__init__, first)
        self.assertEqual(cls(["a"]).kwargs["creationflags"], CREATE_NO_WINDOW)

    def test_noop_off_windows(self):
        cls = self.make()
        before = cls.__init__
        self.assertFalse(win_console.install("linux", cls))
        self.assertIs(cls.__init__, before)


if __name__ == "__main__":
    unittest.main()


class DescribeMemoTests(unittest.TestCase):
    def test_describe_probes_each_runtime_once_within_the_ttl(self):
        import tempfile
        from pathlib import Path

        import runtimes

        with tempfile.TemporaryDirectory() as tmp:
            manager = runtimes.RuntimeManager(Path(tmp), storage=None)
            calls = []
            manager._installed = lambda name: calls.append(name) or "1.0"
            first = manager.describe()
            manager.describe()
        self.assertEqual(len(calls), len(first))

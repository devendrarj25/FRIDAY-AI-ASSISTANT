"""A tool's program: its words in any language arrive whole, it cannot hang, and a failure says why."""

import asyncio
import importlib
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import child_run  # noqa: E402

HINDI = "नमस्ते दुनिया ₹500 😀"


def python(code: str, **kwargs):
    return child_run.run([sys.executable, "-c", code], **kwargs)


def test_hindi_from_a_child_python_arrives_whole():
    done = python(f"print({HINDI!r})")
    assert done["ok"] is True and done["error"] is None
    assert done["stdout"] == HINDI + "\n"


def test_bytes_that_are_not_utf8_are_read_in_the_console_page(monkeypatch):
    monkeypatch.setattr(child_run, "_oem_encoding", lambda: "cp850")
    assert child_run.decode("café".encode("cp850")) == "café"
    # 0x8d is no letter at all in the ANSI page: reading Hindi with it used to raise and lose the whole answer.
    assert child_run.decode(HINDI.encode("utf-8")) == HINDI
    monkeypatch.setattr(child_run, "_oem_encoding", lambda: "utf-8")
    assert child_run.decode(b"ok \xff end").startswith("ok ")


def test_utf16_output_is_recognised():
    assert child_run.decode("Ubuntu\r\nDebian".encode("utf-16-le")) == "Ubuntu\nDebian"
    assert child_run.decode("नमस्ते".encode("utf-16")) == "नमस्ते"
    assert child_run.decode(b"") == "" and child_run.decode(None) == ""


def test_a_failure_with_words_on_stdout_or_with_none_still_has_a_reason():
    assert "nothing to commit" in python("print('nothing to commit'); raise SystemExit(1)")["error"]
    silent = python("raise SystemExit(7)")
    assert silent["ok"] is False and "7" in silent["error"]


def test_a_missing_program_and_a_missing_folder_are_named(tmp_path):
    gone = child_run.run(["friday-no-such-program"])
    assert gone["ok"] is False and "friday-no-such-program is not installed" in gone["error"]
    nowhere = python("pass", cwd=tmp_path / "gone")
    assert nowhere["ok"] is False and "does not exist" in nowhere["error"]


def test_a_program_never_waits_for_a_keyboard():
    done = python("input('Continue? ')", timeout=30)
    assert done["ok"] is False and "EOFError" in done["stderr"]


def test_a_timeout_ends_the_program_and_what_it_started(tmp_path):
    marker = tmp_path / "grandchild.txt"
    grandchild = f"import time,pathlib; time.sleep(4); pathlib.Path({str(marker)!r}).write_text('alive')"
    code = f"import subprocess,sys; print('begun', flush=True); subprocess.run([sys.executable,'-c',{grandchild!r}])"
    began = time.monotonic()
    done = python(code, timeout=1.5)
    assert done["ok"] is False and done["cause"] == "timeout" and "1.5 seconds" in done["error"]
    assert "begun" in done["stdout"]
    assert time.monotonic() - began < 15
    time.sleep(4)
    assert not marker.exists(), "the grandchild outlived the timeout"


def test_a_program_that_leaves_another_running_is_answered_when_it_ends():
    # `start notepad` does this: the new window inherits the pipes and would hold the answer until it is closed.
    code = (
        "import subprocess,sys; subprocess.Popen([sys.executable,'-c','import time; time.sleep(8)']); print('started')"
    )
    began = time.monotonic()
    done = python(code, timeout=60)
    assert done["ok"] is True and "started" in done["stdout"]
    assert time.monotonic() - began < 6


def test_a_flood_of_output_keeps_its_end_and_says_so():
    done = python("import sys\nfor i in range(200000): sys.stdout.write('line %d\\n' % i)", timeout=60)
    assert done["ok"] is True and done["stdout"].endswith("line 199999\n")
    assert len(done["stdout"]) == child_run.MAX_CHARS and "end" in done["truncated"]
    assert "truncated" not in python("print('short')")


def test_stop_ends_the_program():
    stop = threading.Event()
    threading.Timer(0.5, stop.set).start()
    began = time.monotonic()
    done = python("import time; time.sleep(30)", stop=stop)
    assert done["cause"] == "stopped" and time.monotonic() - began < 10


def test_a_cancelled_tool_call_ends_its_program(tmp_path):
    pytest.importorskip("httpx", reason="tool registry needs the kernel runtime deps")
    tools = importlib.import_module("tools")
    seen: list[threading.Event] = []

    def fake(cmd, *, stop, **_kwargs):
        seen.append(stop)
        stop.wait(10)
        return {"ok": False, "error": "it was stopped"}

    async def scene(monkeypatch_run):
        registry = tools.ToolRegistry(None, tmp_path)
        task = asyncio.create_task(registry._run(["x"]))
        while not seen:
            await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    original = tools.child_run.run
    tools.child_run.run = fake
    try:
        asyncio.run(scene(fake))
    finally:
        tools.child_run.run = original
    assert seen[0].is_set()


def test_powershell_and_cmd_are_told_to_answer_in_utf8():
    assert child_run.powershell_utf8("Get-Date").endswith("Get-Date")
    assert "OutputEncoding" in child_run.powershell_utf8("Get-Date")
    # These must stay first in a script, so nothing is put before them.
    for script in ("param($x) $x", "  using namespace System", "# note\nparam([int]$n)\n$n", "<# a #> param($x)"):
        assert child_run.powershell_utf8(script) == script
    assert child_run.cmd_utf8("dir").startswith("chcp 65001") and child_run.cmd_utf8("dir").endswith("& dir")

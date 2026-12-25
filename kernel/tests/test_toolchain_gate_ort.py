"""The agent pip tool and the Code Runner keep a GPU build of ONNX Runtime: the CPU onnxruntime wheel never lands on it.

No real pip runs: every runner is injected, and the guard script is only planned, never started.
"""

import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import runner  # noqa: E402
import toolchain_gate  # noqa: E402

GPU = [("onnxruntime-gpu", "1.32.0")]


def _report(*items):
    return {"install": [{"metadata": {"name": n, "version": v}} for n, v in items]}


class FakePip:
    """Answers a dry run with `report` (written to the --report path) and records every call."""

    def __init__(self, report=None, dry_code=0):
        self.calls = []
        self.report = report
        self.dry_code = dry_code

    def __call__(self, argv, **_kw):
        self.calls.append(list(argv))
        if "--dry-run" in argv:
            if self.report is not None and self.dry_code == 0:
                Path(argv[argv.index("--report") + 1]).write_text(json.dumps(self.report), encoding="utf-8")
            return subprocess.CompletedProcess(argv, self.dry_code)
        return subprocess.CompletedProcess(argv, 0)


def test_plan_pip_strips_onnxruntime_when_a_gpu_build_is_present():
    pip = FakePip(_report(("faster-whisper", "1.2.1"), ("onnxruntime", "1.32.0"), ("av", "18.1.1")))
    code = toolchain_gate.ort_safe_pip_install(
        ["--prefer-binary", "faster-whisper"], run=pip, python="py", gpu=GPU, say=lambda _l: None
    )
    assert code == 0
    dry, real = pip.calls
    assert "--dry-run" in dry and "--report" in dry
    assert real == ["py", "-m", "pip", "install", "--prefer-binary", "--no-deps", "faster-whisper==1.2.1", "av==18.1.1"]
    assert not any("onnxruntime" in arg for arg in real)


def test_no_gpu_build_or_a_pinned_install_runs_pip_as_asked():
    pip = FakePip()
    assert toolchain_gate.ort_safe_pip_install(["supertonic"], run=pip, python="py", gpu=[], say=lambda _l: None) == 0
    assert pip.calls == [["py", "-m", "pip", "install", "supertonic"]]
    pinned = FakePip()
    toolchain_gate.ort_safe_pip_install(["--no-deps", "x==1"], run=pinned, python="py", gpu=GPU, say=lambda _l: None)
    assert pinned.calls == [["py", "-m", "pip", "install", "--no-deps", "x==1"]]


def test_a_resolution_that_fails_refuses_instead_of_pulling_the_cpu_wheel():
    pip = FakePip(report=None, dry_code=1)
    lines = []
    assert toolchain_gate.ort_safe_pip_install(["faster-whisper"], run=pip, python="py", gpu=GPU, say=lines.append) == 2
    assert len(pip.calls) == 1 and "--dry-run" in pip.calls[0]
    assert "must not be replaced" in lines[0]


def test_only_the_cpu_wheel_missing_installs_nothing():
    pip = FakePip(_report(("onnxruntime", "1.32.0")))
    assert toolchain_gate.ort_safe_pip_install(["onnxruntime"], run=pip, python="py", gpu=GPU, say=lambda _l: None) == 0
    assert len(pip.calls) == 1


def test_a_confirmed_agent_install_is_planned_through_the_guard_and_a_dry_run_stays_a_dry_run(tmp_path):
    plan = toolchain_gate.plan_pip("install", {"package": "faster-whisper", "python": "py", "confirm": True}, tmp_path)
    assert plan["ok"] is True and plan["dryRun"] is False
    assert plan["argv"][:3] == ["py", str(toolchain_gate.GATE_FILE), toolchain_gate.ORT_SAFE_FLAG]
    assert plan["argv"][3:] == ["faster-whisper"]
    dry = toolchain_gate.plan_pip("install", {"package": "faster-whisper", "python": "py"}, tmp_path)
    assert dry["dryRun"] is True and dry["argv"][-1] == "--dry-run"
    # the denial and allow-list checks still come first
    assert (
        toolchain_gate.plan_pip("install", {"package": "torch", "python": "py", "confirm": True}, tmp_path)["cause"]
        == "denied"
    )


def test_kept_options_and_the_gpu_reader():
    assert toolchain_gate.kept_pip_options(["--upgrade", "-r", "req.txt", "--index-url", "https://x", "--quiet"]) == [
        "--index-url",
        "https://x",
        "--quiet",
    ]
    held = {"onnxruntime-directml": "1.24.4"}
    assert toolchain_gate.installed_gpu_onnx(held.get) == [("onnxruntime-directml", "1.24.4")]
    assert toolchain_gate.exact_specs([{"metadata": {"name": "odd"}}]) is None


def test_the_code_runner_guards_a_pip_install_into_fridays_own_interpreter_only(tmp_path):
    own = str(tmp_path / "python.exe")
    Path(own).write_text("", encoding="utf-8")
    other = str(tmp_path / "other-python.exe")
    Path(other).write_text("", encoding="utf-8")
    asked = ["python", "-m", "pip", "install", "-r", "requirements.txt"]
    guarded = runner.ort_safe_install_command(asked, which=lambda _n: own, windows=False, own=own)
    assert guarded == [own, str(runner.GATE_SCRIPT), "--ort-safe-pip", "-r", "requirements.txt"]
    assert Path(runner.GATE_SCRIPT).name == "toolchain_gate.py" and Path(runner.GATE_SCRIPT).exists()
    assert runner.ORT_SAFE_FLAG == toolchain_gate.ORT_SAFE_FLAG
    assert runner.ort_safe_install_command(asked, which=lambda _n: other, windows=False, own=own) == asked
    npm = ["npm", "install"]
    assert runner.ort_safe_install_command(npm, which=lambda _n: own, windows=False, own=own) == npm

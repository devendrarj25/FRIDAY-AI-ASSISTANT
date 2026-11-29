"""ort_providers: an explicit CUDA/CPU list, never TensorRT, quiet logs; and one door for every session."""

from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

import ort_providers as op

KERNEL = Path(__file__).resolve().parents[1]


def _fake(names, sink=None):
    def setter(level):
        if sink is not None:
            sink.append(level)

    return SimpleNamespace(
        get_available_providers=lambda: list(names),
        set_default_logger_severity=setter,
        SessionOptions=lambda: SimpleNamespace(log_severity_level=2),
    )


def test_tensorrt_is_filtered_and_cuda_goes_first():
    ort = _fake([op.TENSORRT, op.CUDA, op.CPU])
    assert op.available(ort) == [op.CUDA, op.CPU]
    assert op.providers_for(True, cuda_ok=True, ort=ort) == [op.CUDA, op.CPU]


def test_cpu_only_runtime_gives_cpu():
    ort = _fake([op.CPU])
    assert op.providers_for(True, cuda_ok=True, ort=ort) == [op.CPU]


def test_gpu_not_preferred_or_not_verified_gives_cpu():
    ort = _fake([op.TENSORRT, op.CUDA, op.CPU])
    assert op.providers_for(False, cuda_ok=True, ort=ort) == [op.CPU]
    assert op.providers_for(True, cuda_ok=False, ort=ort) == [op.CPU]


def test_speech_follows_the_plan_unless_the_owner_chose_the_cpu():
    assert op.speech_prefers_gpu({}) is True
    assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": "1"}) is True
    for off in ("0", "false", "No", " off "):
        assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": off}) is False


def test_a_cuda_session_that_fails_is_retried_once_on_the_cpu_with_one_calm_line():
    tried: list[list[str]] = []
    said: list[str] = []

    def opener(providers):
        tried.append(list(providers))
        if providers[0] == op.CUDA:
            raise RuntimeError("cuda libs missing")
        return "session"

    assert op.open_with_cpu_retry(opener, [op.CUDA, op.CPU], said.append) == "session"
    assert tried == [[op.CUDA, op.CPU], [op.CPU]]
    assert len(said) == 1 and "CPU" in said[0] and "\n" not in said[0]


def test_a_cpu_list_is_opened_once_and_its_error_is_not_hidden():
    tried: list[list[str]] = []

    def opener(providers):
        tried.append(list(providers))
        raise RuntimeError("bad file")

    try:
        op.open_with_cpu_retry(opener, [op.CPU], lambda _line: None)
    except RuntimeError as exc:
        assert str(exc) == "bad file"
    else:
        raise AssertionError("the CPU failure must surface")
    assert tried == [[op.CPU]]


def test_without_tensorrt_never_returns_it_or_empty():
    assert op.without_tensorrt([op.TENSORRT, op.CPU]) == [op.CPU]
    assert op.without_tensorrt([op.TENSORRT]) == [op.CPU]


def test_quiet_sets_severity_three():
    seen: list[int] = []
    ort = _fake([op.CPU], seen)
    options = op.quiet_options(None, ort)
    assert options.log_severity_level == 3 and seen == [3]


def test_every_inference_session_call_is_in_the_door_which_uses_the_helper():
    call = re.compile(r"\bInferenceSession\s*\(")
    users = [p.name for p in sorted(KERNEL.glob("*.py")) if call.search(p.read_text(encoding="utf-8"))]
    assert users == ["friday_runtime.py"]
    door = (KERNEL / "friday_runtime.py").read_text(encoding="utf-8")
    assert "ort_providers.without_tensorrt" in door and "ort_providers.quiet_options" in door

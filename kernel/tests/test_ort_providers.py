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
    for off in ("0", "false", "No", " off ", "own"):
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


# ---- DirectML adapter choice ----------------------------------------------------------------------------------

BASIC = {"index": 2, "name": "Microsoft Basic Render Driver", "vendorId": 0x1414, "dedicatedMb": 0}
IGPU = {"index": 0, "name": "Intel(R) UHD Graphics", "vendorId": 0x8086, "dedicatedMb": 128}
NV = {"index": 1, "name": "NVIDIA GeForce RTX 4060 Laptop GPU", "vendorId": 0x10DE, "dedicatedMb": 8188}


def test_dml_picks_the_discrete_card_and_never_the_software_adapter():
    assert op.choose_dml_adapter([IGPU, NV, BASIC]) == 1
    assert op.choose_dml_adapter([BASIC, IGPU]) is None  # one real adapter: the runtime's default
    assert op.choose_dml_adapter([IGPU]) is None
    assert op.choose_dml_adapter([]) is None
    assert op.choose_dml_adapter(None) is None


def test_dml_plan_hint_wins_when_exactly_one_name_matches():
    amd_big = {"index": 0, "name": "AMD Radeon RX 7900 XTX", "vendorId": 0x1002, "dedicatedMb": 24560}
    amd_small = {"index": 1, "name": "AMD Radeon RX 6600", "vendorId": 0x1002, "dedicatedMb": 8176}
    assert op.choose_dml_adapter([amd_big, amd_small], {"name": "AMD Radeon RX 6600"}) == 1
    assert op.choose_dml_adapter([amd_big, amd_small]) == 0  # no hint: most dedicated memory
    twin = dict(amd_big, index=1)
    assert op.choose_dml_adapter([amd_big, twin]) is None  # two equal cards: default is as good as any
    assert op.choose_dml_adapter([dict(amd_big, dedicatedMb=0), dict(amd_small, dedicatedMb=0)]) is None


def test_dml_device_id_override_and_cache_bypass():
    assert op.dml_device_id({"FRIDAY_DML_DEVICE_ID": "1"}) == 1
    assert op.dml_device_id({"FRIDAY_DML_DEVICE_ID": "-1"}, adapters=lambda: [IGPU, NV]) == 1
    assert op.dml_device_id({}, adapters=lambda: [IGPU, NV, BASIC], hint={"name": "Intel(R) UHD Graphics"}) == 0
    assert op.dml_device_id({}, adapters=lambda: []) is None


def test_dml_plan_record_is_read_from_the_root(tmp_path):
    (tmp_path / "runtime").mkdir()
    (tmp_path / "runtime" / "chat-ctx.json").write_text(
        '{"runtime": {"computeGpu": {"name": "NVIDIA GeForce RTX 4060"}}}', encoding="utf-8"
    )
    assert op.planned_gpu({"FRIDAY_ROOT": str(tmp_path)}) == {"name": "NVIDIA GeForce RTX 4060"}
    assert op.planned_gpu({"FRIDAY_ROOT": str(tmp_path / "none")}) is None
    assert op.planned_gpu({}) is None


def test_with_dml_device_only_touches_directml():
    assert op.with_dml_device([op.DML, op.CPU], 1) == [(op.DML, {"device_id": 1}), op.CPU]
    assert op.with_dml_device([op.DML, op.CPU], None) == [op.DML, op.CPU]
    assert op.with_dml_device([op.CUDA, op.CPU], 1) == [op.CUDA, op.CPU]


def test_dxgi_adapters_is_empty_off_windows():
    import sys

    if sys.platform != "win32":
        assert op.dxgi_adapters() == []

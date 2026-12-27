"""The measured CPU promotion, the GPU RAM floor, the compute type by compute capability and the CPU step-down.

Every case runs with injected fakes: no GPU, no network, no weights.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import stt  # noqa: E402


def write_record(root: Path, **over) -> None:
    rec = {"model": "large-v3-turbo", "compute": "int8", "rtf": 0.4, "ramGb": 32, "cores": 8, "synthetic": True}
    rec.update(over)
    (root / "runtime").mkdir(parents=True, exist_ok=True)
    (root / "runtime" / stt.CPU_BENCH_RECORD).write_text(json.dumps(rec), encoding="utf-8")


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setenv("FRIDAY_STT_TIER", "auto")
    monkeypatch.setattr(stt.os, "cpu_count", lambda: 16)
    for key in ("FRIDAY_GPU", "FRIDAY_STT_VRAM_GB", "FRIDAY_STT_VRAM_LEFT_GB", "FRIDAY_STT_GPU_CC"):
        monkeypatch.delenv(key, raising=False)
    return tmp_path


@pytest.mark.parametrize(
    ("ram", "cores", "rtf", "ok"),
    [
        (32, 8, 0.5, True),
        (24, 8, 0.4, True),
        (32, 8, 0.51, False),
        (23.9, 8, 0.2, False),
        (32, 6, 0.2, False),
        (32, 8, None, False),
        (32, None, 0.2, False),
        (32, 8, 0.0, False),
    ],
)
def test_the_promotion_line(ram, cores, rtf, ok):
    assert stt.cpu_promotion_ok(ram, cores, rtf) is ok


def test_select_model_promotes_only_on_a_measured_pass_and_never_on_the_gpu_branch():
    assert stt.select_model(32, False, False, True, "small", None, cores=8, cpu_bench_rtf=0.4) == "large-v3-turbo"
    assert stt.select_model(32, False, False, True, "small", None, cores=8, cpu_bench_rtf=0.9) == "small"
    assert stt.select_model(32, False, False, True, "small", None, cores=8) == "small"
    assert stt.select_model(16, False, False, True, "small", None, cores=16, cpu_bench_rtf=0.1) == "small"
    # the battery keeps small whatever the bench says
    assert stt.select_model(32, False, True, True, "small", None, cores=8, cpu_bench_rtf=0.1) == "small"
    # an owner-chosen size is not tiered at all
    assert stt.select_model(32, False, False, False, "small", None, cores=8, cpu_bench_rtf=0.1) == "small"


def test_resolve_model_name_reads_this_pcs_record(root, monkeypatch):
    monkeypatch.setenv("FRIDAY_RAM_GB", "32")
    assert stt.resolve_model_name("small") == "small"  # no record: no promotion
    write_record(root)
    assert stt.resolve_model_name("small") == "large-v3-turbo"
    write_record(root, rtf=0.8)
    assert stt.resolve_model_name("small") == "small"
    write_record(root, ramGb=16)  # measured on another PC (RAM differs by more than 2 GB)
    assert stt.resolve_model_name("small") == "small"
    write_record(root, cores=32)  # more cores than this PC has
    assert stt.resolve_model_name("small") == "small"
    write_record(root, compute="float16")
    assert stt.resolve_model_name("small") == "small"


def test_a_gpu_pc_needs_8_gb_of_ram_for_turbo_on_the_card_and_an_unknown_card_keeps_the_15_gb_rule():
    assert stt.select_model(8, True, False, True, "small", 12.0) == "large-v3-turbo"
    assert stt.select_model(8, True, False, True, "small", 2.9) == "small"
    # no base band by memory; the 8 GB line is drawn with the floor's slack (an 8 GB PC reports about 7.7 GB)
    assert stt.select_model(7.7, True, False, True, "small", 12.0) == "large-v3-turbo"
    assert stt.select_model(7.2, True, False, True, "small", 12.0) == "small"
    assert stt.select_model(12, True, False, True, "small") == "small"
    assert stt.select_model(15.8, True, False, True, "small") == "large-v3-turbo"
    # a card below compute capability 6.1 is not used
    assert stt.select_model(16, True, False, True, "small", 12.0, cc=6.0) == "small"
    assert stt.select_model(16, True, False, True, "small", 12.0, cc=6.1) == "large-v3-turbo"


def test_compute_type_follows_the_compute_capability():
    assert stt.gpu_compute_type("large-v3-turbo", 8.0, None, 6.1) == "int8_float32"
    assert stt.gpu_compute_type("small", 8.0, None, 6.9) == "int8_float32"
    assert stt.gpu_compute_type("large-v3-turbo", 32.0, None, 7.0) == "float16"
    assert stt.gpu_compute_type("large-v3-turbo", 12.0, None, 7.5) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 32.0, None, None) == "float16"


class Opened:
    """A WhisperModel stand-in that records what opened and fails on request."""

    log: list[tuple] = []
    fail: set[tuple] = set()

    def __init__(self, target, device="cpu", compute_type="int8", **kwargs):
        Opened.log.append((Path(str(target)).name, device, compute_type))
        if (Path(str(target)).name, device) in Opened.fail:
            raise OSError("cannot open")


def spec(device="cpu", compute="int8", step_down=True):
    return {
        "device": device,
        "compute_type": compute,
        "download_root": "root",
        "local_files_only": True,
        "cpu_threads": 4,
        "step_down": step_down,
    }


@pytest.fixture
def opened(monkeypatch, tmp_path):
    Opened.log, Opened.fail = [], set()
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setenv("FRIDAY_RAM_GB", "16")
    monkeypatch.setattr(stt, "_step_down", None)
    monkeypatch.setattr(stt, "note_fallback", lambda *_a, **_k: None)
    return Opened


def test_a_failed_cuda_load_steps_turbo_down_to_small_on_the_cpu_and_records_it(opened):
    opened.fail = {("large-v3-turbo", "cuda")}
    model, device = stt.open_whisper(opened, "large-v3-turbo", spec("cuda", "float16"))
    assert device == "cpu"
    assert opened.log == [("large-v3-turbo", "cuda", "float16"), ("small", "cpu", "int8")]
    assert stt._step_down == {
        "from": "large-v3-turbo",
        "to": "small",
        "device": "cpu",
        "compute": "int8",
        "reason": "cuda-load-failed",
    }
    assert isinstance(model, Opened)


def test_a_later_cuda_load_clears_the_step_down_record_and_the_open_name_follows(opened, monkeypatch):
    stt.open_whisper(opened, "large-v3-turbo", spec("cpu"))
    assert stt._step_down is not None
    monkeypatch.setattr(stt, "_model", object())
    monkeypatch.setattr(stt, "_model_name", "large-v3-turbo")
    assert stt.opened_model_name() == "small"  # the size really open, not the one asked for
    stt.open_whisper(opened, "large-v3-turbo", spec("cuda", "float16"))
    assert stt._step_down is None
    assert stt.opened_model_name() == "large-v3-turbo"


def test_unloading_clears_the_step_down_record(opened, monkeypatch):
    stt.open_whisper(opened, "large-v3-turbo", spec("cpu"))
    assert stt._step_down is not None
    stt.unload_models()
    assert stt._step_down is None


def test_a_cpu_plan_with_no_libraries_steps_down_too(opened):
    _model, device = stt.open_whisper(opened, "large-v3-turbo", spec("cpu"))
    assert device == "cpu"
    assert opened.log == [("small", "cpu", "int8")]
    assert stt._step_down is not None
    assert stt._step_down["reason"] == "cuda-libraries-not-loaded"


def test_the_owners_own_pick_is_never_stepped_down(opened):
    opened.fail = {("large-v3-turbo", "cuda")}
    stt.open_whisper(opened, "large-v3-turbo", spec("cuda", "float16", step_down=False))
    assert opened.log == [("large-v3-turbo", "cuda", "float16"), ("large-v3-turbo", "cpu", "int8")]
    assert stt._step_down is None


def test_a_promoted_turbo_stays_on_the_cpu(opened, root, monkeypatch):
    monkeypatch.setenv("FRIDAY_RAM_GB", "32")
    write_record(root)
    stt.open_whisper(opened, "large-v3-turbo", spec("cpu"))
    assert opened.log == [("large-v3-turbo", "cpu", "int8")]
    assert stt._step_down is None


def test_a_small_ear_is_never_stepped_down(opened):
    stt.open_whisper(opened, "small", spec("cpu"))
    assert opened.log == [("small", "cpu", "int8")]


def test_when_small_cannot_open_the_big_size_opens_as_before(opened):
    opened.fail = {("small", "cpu")}
    stt.open_whisper(opened, "large-v3-turbo", spec("cpu"))
    assert opened.log == [("small", "cpu", "int8"), ("large-v3-turbo", "cpu", "int8")]
    assert stt._step_down is None


def test_the_small_folder_beside_a_big_one_is_preferred(tmp_path):
    big = tmp_path / "large-v3-turbo"
    small = tmp_path / "small"
    small.mkdir()
    # A folder with no small weights beside it has nothing to step down to offline: "" (never the bare name, which the
    # offline open would fail on before the big size opens anyway).
    assert stt.step_down_target(str(big)) == ""
    (small / "model.bin").write_bytes(b"x")
    assert stt.step_down_target(str(big)) == str(small)
    # A bare size keeps the bare name (the cache folder answers for it).
    assert stt.step_down_target("large-v3-turbo") == "small"


def test_a_big_folder_with_no_small_beside_it_opens_once_and_records_no_step_down(opened, tmp_path):
    big = tmp_path / "large-v3-turbo"
    big.mkdir()
    stt.open_whisper(opened, str(big), spec("cpu"))
    assert opened.log == [("large-v3-turbo", "cpu", "int8")]
    assert stt._step_down is None


def test_the_ram_slack_is_the_one_of_the_setup_thresholds_file():
    import json
    from pathlib import Path

    file = Path(__file__).resolve().parents[2] / "config" / "setup-thresholds.json"
    thresholds = json.loads(file.read_text(encoding="utf-8"))
    assert stt.RAM_SLACK == thresholds["ramSlack"]
    # an 8 GB PC (the floor) reports about 7.7 GB and counts as 8 GB for turbo on the card
    assert thresholds["ramFloorGb"] * stt.RAM_SLACK <= 7.7
    assert stt.select_model(thresholds["ramFloorGb"] * 0.96, True, False, True, "small", 12.0) == "large-v3-turbo"

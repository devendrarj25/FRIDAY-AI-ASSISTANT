"""The free-video-memory guard of a CUDA ear load (kernel/stt.py `cuda_load_plan`, `free_vram_gb`, `open_whisper`).

Selection stays on the card's TOTAL memory (test_stt_vram_select.py). This guard only runs at load time: the ear needs
free memory >= its size + 0.5 GB, else it steps down (same ear at int8_float16, the smaller ear, the CPU at int8).
A fake NVML stands in for the card: no GPU, no clock, no weights.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402

GB = 1024**3


class FakeNvml:
    def __init__(self, free_gb: float, broken: bool = False) -> None:
        self.free_gb, self.broken, self.calls = free_gb, broken, []

    def nvmlInit(self):  # noqa: N802
        self.calls.append("init")
        if self.broken:
            raise RuntimeError("no driver")

    def nvmlDeviceGetHandleByIndex(self, index):  # noqa: N802
        self.calls.append(f"handle{index}")
        return object()

    def nvmlDeviceGetMemoryInfo(self, handle):  # noqa: N802
        return SimpleNamespace(free=int(self.free_gb * GB), total=6 * GB, used=0)

    def nvmlShutdown(self):  # noqa: N802
        self.calls.append("shutdown")


def test_free_vram_reads_the_first_card_and_always_shuts_nvml_down():
    fake = FakeNvml(2.5)
    free = stt.free_vram_gb(fake)
    assert free is not None
    assert abs(free - 2.5) < 0.001
    assert fake.calls == ["init", "handle0", "shutdown"]


def test_an_unreadable_card_is_unknown_not_an_error():
    assert stt.free_vram_gb(FakeNvml(2.5, broken=True)) is None


def test_enough_free_memory_keeps_the_plan():
    need = stt.ear_vram_gb("large-v3-turbo", "int8_float16") + stt.CUDA_LOAD_HEADROOM_GB
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", need)["action"] == "keep"
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", need - 0.01)["action"] != "keep"


def test_unknown_free_memory_keeps_the_plan():
    assert stt.cuda_load_plan("large-v3-turbo", "float16", None)["action"] == "keep"


def test_the_headroom_is_half_a_gigabyte():
    assert stt.CUDA_LOAD_HEADROOM_GB == 0.5


def test_step_down_order_is_compute_then_small_ear_then_cpu():
    float16 = stt.ear_vram_gb("large-v3-turbo", "float16") + 0.5
    int8 = stt.ear_vram_gb("large-v3-turbo", "int8_float16") + 0.5
    small = stt.ear_vram_gb("small", "int8_float16") + 0.5
    assert stt.cuda_load_plan("large-v3-turbo", "float16", float16)["action"] == "keep"
    assert stt.cuda_load_plan("large-v3-turbo", "float16", int8)["action"] == "compute"
    assert stt.cuda_load_plan("large-v3-turbo", "float16", int8)["compute_type"] == "int8_float16"
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", small, small_on_disk=True)["action"] == "small"
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", small - 0.01, small_on_disk=True)["action"] == "cpu"
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", 0.0)["compute_type"] == "int8"


def test_a_small_ear_has_no_smaller_ear_so_it_goes_to_the_cpu():
    assert stt.cuda_load_plan("small", "int8_float16", 0.2)["action"] == "cpu"


def _small_in_whisper_cache(tmp_path: Path, monkeypatch) -> None:
    """faster-whisper's own cache under <root>/cache/stt holds the small ear (the bare name `small` opens offline)."""
    snap = tmp_path / "cache" / "stt" / "models--Systran--faster-whisper-small" / "snapshots" / "abc"
    snap.mkdir(parents=True)
    (snap / "model.bin").write_bytes(b"x")
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))


def test_the_plan_never_names_a_small_ear_that_is_not_installed(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    small = stt.ear_vram_gb("small", "int8_float16") + 0.5
    # Nothing on disk: the small ear would fit on the card, but it is not on this PC, so the plan goes to the CPU.
    assert stt.small_ear_target("large-v3-turbo") == ""
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", small) == {
        "action": "cpu",
        "compute_type": "int8",
        "free_gb": round(small, 2),
        "need_gb": round(stt.ear_vram_gb("large-v3-turbo", "int8_float16") + 0.5, 2),
    }
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", small, small_on_disk=False)["action"] == "cpu"
    # FRIDAY's own small folder: planned, and the folder itself is what opens.
    own = tmp_path / "cache" / "stt" / "small"
    own.mkdir(parents=True)
    (own / "config.json").write_text("{}", encoding="utf-8")
    (own / "model.bin").write_bytes(b"x")
    assert stt.cuda_load_plan("large-v3-turbo", "int8_float16", small)["action"] == "small"
    assert stt.small_ear_target("large-v3-turbo") == str(own)
    # A big ear opened from a folder steps down only to the small folder beside it.
    big = tmp_path / "elsewhere" / "large-v3-turbo"
    big.mkdir(parents=True)
    assert stt.cuda_load_plan(str(big), "int8_float16", small)["action"] == "cpu"


def test_no_small_ear_on_disk_sends_the_big_ear_to_the_cpu_not_a_missing_size(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    opened: list[dict] = []

    class Whisper:
        def __init__(self, target, **kwargs):
            opened.append({"target": target, **kwargs})

    monkeypatch.setattr(stt, "free_vram_gb", lambda nvml=None: 1.2)
    spec = {"device": "cuda", "compute_type": "int8_float16", "download_root": "x", "local_files_only": True}
    stt.open_whisper(Whisper, "large-v3-turbo", spec)
    assert opened and all(row["device"] == "cpu" for row in opened)


def test_the_chat_model_holding_the_card_sends_the_big_ear_to_the_small_one(tmp_path, monkeypatch):
    # Owner's card: 6 GB total, the chat model holds most of it: 1.2 GB is free.
    _small_in_whisper_cache(tmp_path, monkeypatch)
    opened: list[tuple[str, dict]] = []

    class Whisper:
        def __init__(self, target, **kwargs):
            opened.append((target, kwargs))

    monkeypatch.setattr(stt, "free_vram_gb", lambda nvml=None: 1.2)
    spec = {
        "device": "cuda",
        "compute_type": "int8_float16",
        "download_root": "x",
        "local_files_only": True,
    }
    model, device = stt.open_whisper(Whisper, "large-v3-turbo", spec)
    assert device == "cuda"
    assert len(opened) == 1 and opened[0][0] == "small"
    assert opened[0][1]["device"] == "cuda" and opened[0][1]["compute_type"] == "int8_float16"
    assert stt._step_down and stt._step_down["reason"] == "vram-low" and stt._step_down["to"] == "small"
    assert isinstance(model, Whisper)


def test_a_card_with_nothing_free_opens_on_the_cpu_at_int8(monkeypatch):
    opened: list[dict] = []

    class Whisper:
        def __init__(self, target, **kwargs):
            opened.append({"target": target, **kwargs})

    monkeypatch.setattr(stt, "free_vram_gb", lambda nvml=None: 0.1)
    spec = {"device": "cuda", "compute_type": "float16", "download_root": "x", "local_files_only": True}
    _, device = stt.open_whisper(Whisper, "small", spec)
    assert device == "cpu"
    assert opened[0]["device"] == "cpu" and opened[0]["compute_type"] == "int8"


def test_plenty_of_free_memory_loads_as_planned(monkeypatch):
    opened: list[dict] = []

    class Whisper:
        def __init__(self, target, **kwargs):
            opened.append({"target": target, **kwargs})

    monkeypatch.setattr(stt, "free_vram_gb", lambda nvml=None: 5.5)
    spec = {"device": "cuda", "compute_type": "int8_float16", "download_root": "x", "local_files_only": True}
    _, device = stt.open_whisper(Whisper, "large-v3-turbo", spec)
    assert device == "cuda" and opened[0]["target"] == "large-v3-turbo"
    assert stt._step_down is None


def test_a_cpu_plan_never_reads_the_card(monkeypatch):
    def boom(nvml=None):
        raise AssertionError("the card must not be read for a CPU load")

    class Whisper:
        def __init__(self, target, **kwargs):
            pass

    monkeypatch.setattr(stt, "free_vram_gb", boom)
    spec = {"device": "cpu", "compute_type": "int8", "download_root": "x", "local_files_only": True}
    assert stt.open_whisper(Whisper, "small", spec)[1] == "cpu"


def test_a_load_records_its_stages_so_the_owners_diagnostics_show_the_split(monkeypatch):
    # The owner's 7058 ms load is not split anywhere: the probe, the open (with a weight conversion when the compute
    # type differs from the saved float16 weights) and the warm-up are now kept per load.
    ticks = [10.0, 10.0, 10.25, 13.0]  # load start, probe start, probe end, load end (then it stays at the end)

    def clock() -> float:
        return ticks.pop(0) if len(ticks) > 1 else ticks[0]

    class Whisper:
        def __init__(self, target, **kwargs):
            pass

    monkeypatch.setattr(stt, "_now", clock)
    monkeypatch.setattr(stt, "_import_whisper", lambda: Whisper)
    monkeypatch.setattr(
        stt,
        "model_load_kwargs",
        lambda name, path=None: {
            "target": "large-v3-turbo",
            "device": "cuda",
            "compute_type": "int8_float16",
            "download_root": "x",
            "local_files_only": True,
        },
    )
    monkeypatch.setattr(stt, "admit_load", lambda wanted, auto: "load")
    monkeypatch.setattr(stt, "admit", lambda *a, **k: True)
    monkeypatch.setattr(stt, "free_vram_gb", lambda nvml=None: 5.5)
    monkeypatch.setattr(stt, "touch", lambda: None)
    for key, value in (("_model", None), ("_model_name", None), ("_load_stages", {}), ("_load_ms", {})):
        monkeypatch.setattr(stt, key, value)
    stt.get_model("large-v3-turbo")
    stages = stt._load_stages
    assert stages["vramProbeMs"] == 250 and stages["openMs"] == 2750
    assert stages["device"] == "cuda" and stages["computeType"] == "int8_float16" and stages["converted"] is True
    assert stt.cache_status()["loadStages"]["openMs"] == 2750


def _smi(monkeypatch, text: str) -> list[list[str]]:
    """nvidia-smi answers `text`; the argument lists it was run with are returned."""
    import subprocess

    calls: list[list[str]] = []

    def run(args, **_kwargs):
        calls.append(list(args))
        return SimpleNamespace(stdout=text, returncode=0)

    monkeypatch.setattr(subprocess, "run", run)
    return calls


def test_two_cards_in_pci_order_measure_and_open_the_one_with_the_most_memory(monkeypatch):
    # A GTX 1050 2 GB in the first slot drives the display; the RTX 3090 24 GB is the card the plan sized the ear for.
    monkeypatch.setenv("CUDA_DEVICE_ORDER", "PCI_BUS_ID")
    calls = _smi(monkeypatch, "0, 2048, 300\n1, 24576, 20480\n")
    free = stt.free_vram_gb()
    assert free is not None and abs(free - 20.0) < 0.001
    assert stt.speech_gpu_index() == 1
    assert all("--query-gpu=index,memory.total,memory.free" in c for c in calls)
    opened: list[dict] = []

    class Whisper:
        def __init__(self, target, **kwargs):
            opened.append({"target": target, **kwargs})

    spec = {"device": "cuda", "compute_type": "float16", "download_root": "x", "local_files_only": True}
    stt.open_whisper(Whisper, "large-v3-turbo", spec)
    assert opened and opened[0]["device"] == "cuda" and opened[0]["device_index"] == 1


def test_one_card_or_cuda_s_own_order_keeps_device_zero_and_the_first_line(monkeypatch):
    monkeypatch.delenv("CUDA_DEVICE_ORDER", raising=False)
    _smi(monkeypatch, "0, 2048, 300\n1, 24576, 20480\n")
    free = stt.free_vram_gb()
    assert free is not None and abs(free - 300 / 1024) < 0.001
    assert stt.speech_gpu_index() is None
    monkeypatch.setenv("CUDA_DEVICE_ORDER", "PCI_BUS_ID")
    _smi(monkeypatch, "0, 6144, 5000\n")
    assert stt.speech_gpu_index() is None
    _smi(monkeypatch, "not a table\n")
    assert stt.free_vram_gb() is None

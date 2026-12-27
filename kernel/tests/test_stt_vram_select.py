"""The speech size and GPU precision from the card's TOTAL video memory (the chat models are never subtracted).

The table of PCs is shared with core/__tests__/voice-vram-budget.test.ts (kernel/tests/fixtures/stt_vram_parity.json):
the setup budget, the Models page table, the tier ladder and this kernel must give the same answer for every row.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402

TABLE = json.loads((Path(__file__).parent / "fixtures" / "stt_vram_parity.json").read_text(encoding="utf-8"))["rows"]


@pytest.mark.parametrize("row", TABLE, ids=[row["label"] for row in TABLE])
def test_select_model_and_compute_follow_the_shared_table(row):
    left = row["vramGb"] if row["vramGb"] > 0 else None
    size = stt.select_model(row["ramGb"], row["vramGb"] > 0, False, True, "small", left)
    assert size == row["size"]
    if row["device"] == "cuda":
        assert stt.gpu_compute_type(size, left) == row["compute"]


def test_unknown_video_memory_keeps_the_old_answer():
    assert stt.select_model(15.8, True, False, True, "small") == "large-v3-turbo"
    assert stt.select_model(15.8, True, False, True, "small", None) == "large-v3-turbo"
    assert stt.gpu_compute_type("large-v3-turbo", None) == "float16"


def test_a_small_card_sends_a_gpu_pc_to_the_cpu_table():
    assert stt.select_model(15.8, True, False, True, "small", 2.9) == "small"
    for card in (3.0, 4.0, 6.0, 8.0, 10.0, 10.9):  # the brain needs these
        assert stt.select_model(15.8, True, False, True, "small", card) == "small", card
    assert stt.select_model(15.8, True, False, True, "small", 11.0) == "large-v3-turbo"


def test_int8_float16_covers_the_tight_band_of_each_size():
    assert stt.gpu_compute_type("large-v3-turbo", 3.0) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 24.0) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 30.0) == "float16"
    assert stt.gpu_compute_type("small", 4.0) == "float16"
    assert stt.gpu_compute_type("small", 3.0) == "float16"
    assert stt.gpu_compute_type("small", 2.9) == "int8_float16"
    assert stt.gpu_compute_type("small", 1.2) == "int8_float16"
    assert stt.gpu_compute_type("small", 1.1) == "float16"
    assert stt.gpu_compute_type("large-v3-turbo", 2.0) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 1.0) == "float16"


def test_the_owner_pc_listens_on_the_processor_and_turbo_he_picks_himself_still_fits():
    # 15.8 GB RAM, RTX 2060 with 6 GB in total: turbo, the brain and its image part would need about 6.8 GB
    assert stt.select_model(15.8, True, False, True, "small", 6.0) == "small"
    assert stt.gpu_compute_type("large-v3-turbo", 6.0) == "int8_float16"
    assert stt.gpu_compute_type("small", 2.0) == "int8_float16"


def test_the_environment_figure_reaches_the_load_spec(monkeypatch):
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda: True)
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "4.5")
    spec = stt.model_load_kwargs("large-v3-turbo", "/models/turbo")
    assert (spec["device"], spec["compute_type"]) == ("cuda", "int8_float16")
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "32")
    assert stt.model_load_kwargs("large-v3-turbo", "/models/turbo")["compute_type"] == "float16"
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "garbage")
    assert stt.vram_total_gb() is None
    monkeypatch.delenv("FRIDAY_STT_VRAM_LEFT_GB")
    monkeypatch.setenv("FRIDAY_STT_VRAM_GB", "6")
    assert stt.vram_total_gb() == 6.0
    assert stt.model_load_kwargs("large-v3-turbo", "/models/turbo")["compute_type"] == "int8_float16"
    monkeypatch.delenv("FRIDAY_STT_VRAM_GB")
    assert stt.model_load_kwargs("large-v3-turbo", "/models/turbo")["compute_type"] == "float16"
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda: False)
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "4.5")
    assert stt.model_load_kwargs("large-v3-turbo", "/models/turbo")["compute_type"] == "int8"


def test_the_auto_ear_reads_the_card_total_from_the_environment(monkeypatch):
    monkeypatch.setenv("FRIDAY_STT_TIER", "auto")
    monkeypatch.setenv("FRIDAY_RAM_GB", "15.8")
    monkeypatch.setenv("FRIDAY_GPU", "1")
    monkeypatch.delenv("FRIDAY_ON_BATTERY", raising=False)
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "2")
    assert stt.resolve_model_name("small") == "small"
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "6")
    assert stt.resolve_model_name("small") == "small"
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "12")
    assert stt.resolve_model_name("small") == "large-v3-turbo"


class _Whisper:
    calls: list = []

    def __init__(self, wanted, **kwargs):
        type(self).calls.append(kwargs)
        if kwargs.get("compute_type") in type(self).fail:
            raise ValueError("compute type not supported")

    fail: tuple = ()


def _spec(compute):
    return {
        "device": "cuda",
        "compute_type": compute,
        "download_root": "/cache",
        "local_files_only": True,
        "cpu_threads": 4,
    }


def test_int8_float16_loads_on_the_card_when_it_works():
    _Whisper.calls, _Whisper.fail = [], ()
    spec = _spec("int8_float16")
    _, used = stt.open_whisper(_Whisper, "turbo", spec)
    assert used == "cuda"
    assert [c["compute_type"] for c in _Whisper.calls] == ["int8_float16"]
    assert spec["compute_type"] == "int8_float16"


def test_a_card_without_int8_float16_steps_to_float16_then_the_cpu():
    _Whisper.calls, _Whisper.fail = [], ("int8_float16",)
    spec = _spec("int8_float16")
    _, used = stt.open_whisper(_Whisper, "turbo", spec)
    assert used == "cuda"
    assert [c["compute_type"] for c in _Whisper.calls] == ["int8_float16", "float16"]
    assert spec["compute_type"] == "float16"
    _Whisper.calls, _Whisper.fail = [], ("int8_float16", "float16")
    _, used = stt.open_whisper(_Whisper, "turbo", _spec("int8_float16"))
    assert used == "cpu"
    assert [c["compute_type"] for c in _Whisper.calls] == ["int8_float16", "float16", "int8"]


@pytest.mark.parametrize("ear", ["hinglish-ear-pro", "hinglish-ear-trelis", "hindi-vaani-ear"])
def test_a_large_v3_class_ear_runs_at_int8_float16_until_30_gb_whatever_its_folder_is_called(ear, monkeypatch):
    # The owner PC (RTX 2060, 6 GB in total): Hinglish Pro, Trelis and Vaani are large-v3 size, but their names hold no
    # "large", so the old substring test gave them float16 next to the live ear and the chat model.
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda: True)
    for vram, compute in [
        (2.0, "int8_float16"),
        (3.0, "int8_float16"),
        (6.0, "int8_float16"),
        (24.0, "int8_float16"),
        (30.0, "float16"),
    ]:
        monkeypatch.setattr(stt, "vram_total_gb", lambda vram=vram: vram)
        assert stt.model_load_kwargs(ear, f"C:\\FRIDAY\\models\\{ear}")["compute_type"] == compute


def test_a_folder_with_large_in_its_path_never_makes_a_small_ear_large(monkeypatch):
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda: True)
    monkeypatch.setattr(stt, "vram_total_gb", lambda: 4.0)
    assert stt.model_load_kwargs("small", "C:\\Users\\Largent\\models\\small")["compute_type"] == "float16"
    assert (
        stt.model_load_kwargs("large-v3-turbo", "C:\\Users\\Largent\\models\\turbo")["compute_type"] == "int8_float16"
    )


def test_the_size_class_is_explicit_and_wins_over_the_name():
    assert stt.gpu_compute_type("anything", 6.0, "large") == "int8_float16"
    assert stt.gpu_compute_type("anything", 6.0, "small") == "float16"
    assert stt.gpu_compute_type("large-v3", 6.0, "small") == "float16"
    assert stt.ear_size_class("hinglish-ear-pro") == "large"
    assert stt.ear_size_class("hinglish-ear-trelis") == "large"
    assert stt.ear_size_class("hindi-vaani-ear") == "large"
    assert stt.ear_size_class("large-v3-turbo") == "large"
    assert stt.ear_size_class("small") == "small"
    assert stt.ear_size_class("C:\\Users\\Largent\\small") == "small"
    assert stt.ear_size_class("") == "small"


def test_the_large_ear_names_are_the_real_ear_ids():
    assert stt.HINGLISH_PRO_DIR in stt.LARGE_EAR_NAMES
    assert stt.whisper_ears.TRELIS_ID in stt.LARGE_EAR_NAMES


RAM_BAND = json.loads((Path(__file__).parent / "fixtures" / "stt_ram_band.json").read_text(encoding="utf-8"))["rows"]


@pytest.mark.parametrize("row", RAM_BAND, ids=[f"{row['ramGb']} GB" for row in RAM_BAND])
def test_the_kernel_listens_with_the_size_the_setup_plan_fetches_across_the_ram_band(row):
    # The same rows are read by core/__tests__/voice-tier-band.test.ts against electron/voice-weights.cjs budgetFor.
    assert stt.select_model(row["ramGb"], False, False, True, "small") == row["size"]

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
    assert stt.select_model(15.8, True, False, True, "small", 3.0) == "large-v3-turbo"


def test_int8_float16_covers_the_tight_band_of_each_size():
    assert stt.gpu_compute_type("large-v3-turbo", 3.0) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 6.9) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 7.0) == "float16"
    assert stt.gpu_compute_type("small", 4.0) == "float16"
    assert stt.gpu_compute_type("small", 3.0) == "float16"
    assert stt.gpu_compute_type("small", 2.9) == "int8_float16"
    assert stt.gpu_compute_type("small", 1.2) == "int8_float16"
    assert stt.gpu_compute_type("small", 1.1) == "float16"
    assert stt.gpu_compute_type("large-v3-turbo", 2.0) == "int8_float16"
    assert stt.gpu_compute_type("large-v3-turbo", 1.0) == "float16"


def test_the_owner_pc_listens_with_turbo_on_the_gpu_at_int8_float16():
    # 15.8 GB RAM, RTX 2060 with 6 GB in total: the chat models are not subtracted
    assert stt.select_model(15.8, True, False, True, "small", 6.0) == "large-v3-turbo"
    assert stt.gpu_compute_type("large-v3-turbo", 6.0) == "int8_float16"
    assert stt.gpu_compute_type("small", 2.0) == "int8_float16"


def test_the_environment_figure_reaches_the_load_spec(monkeypatch):
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda: True)
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "4.5")
    spec = stt.model_load_kwargs("large-v3-turbo", "/models/turbo")
    assert (spec["device"], spec["compute_type"]) == ("cuda", "int8_float16")
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "9")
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
    monkeypatch.setenv("FRIDAY_STT_VRAM_LEFT_GB", "5")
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

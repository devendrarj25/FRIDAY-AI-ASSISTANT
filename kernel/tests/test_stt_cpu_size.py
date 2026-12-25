"""A card plan on the processor listens with a processor size (kernel half of the CPU fallback).

* ``FRIDAY_STT_PLAN_SIZE`` turbo with ``FRIDAY_STT_CUDA=0`` (a CUDA block, a CPU fallback) opens the processor's own
  pick, never turbo on six CPU threads, unless the measured bench promoted turbo.
* The pick is a size that is on this PC (small, then base, then tiny).
* A step-down from a big folder finds the nearest installed processor size, not only a ``small`` beside it.
No GPU, no model, no network.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import stt  # noqa: E402


@pytest.fixture
def cpu_env(monkeypatch, tmp_path):
    for key in ("FRIDAY_GPU", "FRIDAY_ON_BATTERY", "FRIDAY_STT_VRAM_GB"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setenv("FRIDAY_STT_TIER", "auto")
    monkeypatch.setenv("FRIDAY_RAM_GB", "15.8")
    monkeypatch.setenv("FRIDAY_STT_PLAN_SIZE", "large-v3-turbo")
    monkeypatch.setenv("FRIDAY_STT_CUDA", "0")
    monkeypatch.setattr(stt, "cpu_bench_record", lambda _ram: None)
    return tmp_path


def _install(root: Path, size: str) -> Path:
    folder = root / "cache" / "stt" / size
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "config.json").write_text("{}", encoding="utf-8")
    (folder / "model.bin").write_bytes(b"x")
    return folder


def test_a_card_plan_with_the_card_off_opens_the_processor_size(cpu_env):
    _install(cpu_env, "small")
    assert stt.resolve_model_name("") == "small"


def test_the_processor_pick_is_a_size_on_this_pc(cpu_env):
    _install(cpu_env, "base")
    assert stt.resolve_model_name("") == "base"  # small is not installed: base, never turbo
    _install(cpu_env, "tiny")
    assert stt.resolve_model_name("") == "base"  # the best installed size wins


def test_with_no_processor_size_installed_the_pick_stays_the_named_small(cpu_env):
    assert stt.resolve_model_name("") == "small"  # the app's fix-voice queues it; never turbo on the CPU by plan


def test_a_measured_bench_still_promotes_turbo_on_the_processor(cpu_env, monkeypatch):
    monkeypatch.setenv("FRIDAY_RAM_GB", "32")
    monkeypatch.setattr(stt, "cpu_bench_record", lambda _ram: {"cores": 8, "rtf": 0.3})
    assert stt.resolve_model_name("") == "large-v3-turbo"


def test_the_card_on_keeps_the_card_plan(cpu_env, monkeypatch):
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    assert stt.resolve_model_name("") == "large-v3-turbo"
    monkeypatch.delenv("FRIDAY_STT_CUDA")
    assert stt.resolve_model_name("") == "large-v3-turbo"
    monkeypatch.setenv("FRIDAY_STT_CUDA", "0")
    monkeypatch.setenv("FRIDAY_STT_PLAN_SIZE", "base")
    assert stt.resolve_model_name("") == "base"  # a processor size planned stays the plan


def test_step_down_finds_the_nearest_installed_processor_size(cpu_env, tmp_path):
    big = tmp_path / "models" / "large-v3-turbo"
    big.mkdir(parents=True)
    assert stt.step_down_target(str(big)) == ""  # nothing on this PC: the big size opens, no step-down recorded
    own_base = _install(cpu_env, "base")
    assert stt.step_down_target(str(big)) == str(own_base)  # FRIDAY's own speech folder answers
    beside = big.parent / "tiny"
    beside.mkdir()
    (beside / "model.bin").write_bytes(b"x")
    assert stt.step_down_target(str(big)) == str(beside)  # a size beside the big one first
    small = big.parent / "small"
    small.mkdir()
    (small / "model.bin").write_bytes(b"x")
    assert stt.step_down_target(str(big)) == str(small)  # small beside it is the best


def test_a_step_down_records_the_size_it_really_opened(cpu_env, tmp_path, monkeypatch):
    big = tmp_path / "models" / "large-v3-turbo"
    big.mkdir(parents=True)
    own_base = _install(cpu_env, "base")
    opened = []

    class Fake:
        def __init__(self, target, **kwargs):
            opened.append(target)

    monkeypatch.setattr(stt, "needs_step_down", lambda wanted: True)
    spec = {"download_root": str(tmp_path), "local_files_only": True, "cpu_threads": 2}
    stt._open_cpu_int8(Fake, str(big), spec, True, "test")
    assert opened == [str(own_base)]
    assert stt._step_down is not None and stt._step_down["to"] == "base"
    stt._step_down = None


def test_a_bare_size_steps_down_to_an_installed_processor_size(cpu_env):
    assert stt.step_down_target("large-v3-turbo") == "small"  # nothing on this PC: the name, as before
    own_base = _install(cpu_env, "base")
    assert stt.step_down_target("large-v3-turbo") == str(own_base)  # base on disk, no small: base opens

"""gpu_budget: the owner's Compute choice and the desktop's live GPU state keep or release the card."""

from __future__ import annotations

import json
import time

import gpu_budget as gb
import ort_providers as op


def _state(tmp_path, **body):
    file = tmp_path / "gpu-state.json"
    file.write_text(json.dumps({"at": int(time.time() * 1000), **body}), encoding="utf-8")
    return {"FRIDAY_GPU_STATE": str(file)}


def test_compute_mode_words():
    assert gb.compute_mode({"FRIDAY_GPU_COMPUTE": "CPU"}) == "cpu"
    assert gb.compute_mode({"FRIDAY_GPU_COMPUTE": "gpu"}) == "gpu"
    assert gb.compute_mode({"FRIDAY_GPU_COMPUTE": "weird"}) == "auto"
    assert gb.compute_mode({}) == "auto"


def test_owner_cpu_blocks_and_owner_gpu_forces():
    assert gb.gpu_allowed({"FRIDAY_GPU_COMPUTE": "cpu"}) is False
    assert gb.gpu_allowed({"FRIDAY_GPU_COMPUTE": "gpu", "FRIDAY_GPU_FALLBACK": "vram-unread"}) is True
    assert gb.fallback_reason({"FRIDAY_GPU_COMPUTE": "cpu"}) == "owner-cpu"


def test_environment_fallback_and_state_file_override(tmp_path):
    assert gb.gpu_allowed({"FRIDAY_GPU_FALLBACK": "integrated-only"}) is False
    # The live file wins over the start-time environment: the card became usable again.
    env = {"FRIDAY_GPU_FALLBACK": "vram-unread", **_state(tmp_path, fallback="none")}
    assert gb.gpu_allowed(env) is True
    env = _state(tmp_path, fallback="vram-unread")
    assert gb.gpu_allowed(env) is False
    assert gb.fallback_reason(env) == "vram-unread"


def test_missing_damaged_or_stale_state_is_no_news(tmp_path):
    assert gb.read_state({"FRIDAY_GPU_STATE": str(tmp_path / "none.json")}) == {}
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert gb.read_state({"FRIDAY_GPU_STATE": str(bad)}) == {}
    env = _state(tmp_path, fallback="vram-unread")
    assert gb.read_state(env, now=time.time() + gb.STALE_SECONDS + 5) == {}
    assert gb.gpu_allowed(env, now=time.time() + gb.STALE_SECONDS + 5) is True


def test_vram_budget_reserve_and_cap(tmp_path):
    # 8 GB card, 5 GB free: reserve is max(1 GB, 15% = 1.2 GB) so 3.8 GB may be used.
    env = _state(tmp_path, vramFreeMb=5120, vramTotalMb=8192)
    budget = gb.vram_budget_mb(env)
    assert budget is not None
    assert round(budget) == round(5120 - 0.15 * 8192)
    capped = {**env, "FRIDAY_MAX_VRAM_GB": "2"}
    assert gb.vram_budget_mb(capped) == 2048
    assert gb.vram_budget_mb({}) is None
    assert gb.vram_budget_mb({"FRIDAY_MAX_VRAM_GB": "3"}) == 3072
    # A nearly full card has no budget, never a negative one.
    assert gb.vram_budget_mb(_state(tmp_path, vramFreeMb=300, vramTotalMb=8192)) == 0.0


def test_speech_follows_the_budget():
    assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": "1"}) is True
    assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": "1", "FRIDAY_GPU_COMPUTE": "cpu"}) is False
    assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": "0"}) is False
    assert op.speech_prefers_gpu({"FRIDAY_STT_CUDA": "1", "FRIDAY_GPU_FALLBACK": "no-adapter"}) is False

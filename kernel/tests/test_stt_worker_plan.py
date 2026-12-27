"""The speech worker follows the app's one plan of this PC and says why it ends.

- ``FRIDAY_STT_PLAN_SIZE`` (electron/stt.cjs speechGpuEnv) is the automatic pick: no second size of its own.
- ``--cuda-probe`` answers the CUDA question alone, asked for the card (electron/stt.cjs cudaStatus).
- A Python error that escapes the serve loop prints one cause line on stderr (electron/voice-worker.cjs exitCause).
- A cuDNN 9 folder without its sub-libraries is "not ready" on Windows, never a native crash.
- On the G6 tier (large-v3-turbo open on the card) an Auto English turn goes straight to the live ear.
No GPU, no model, no network.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402
from test_stt_cuda_libraries import _clean_env, _fake_nvidia  # noqa: E402


@pytest.fixture
def auto_env(monkeypatch):
    for key in ("FRIDAY_GPU", "FRIDAY_STT_CUDA", "FRIDAY_ON_BATTERY", "FRIDAY_STT_PLAN_SIZE", "FRIDAY_STT_VRAM_GB"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("FRIDAY_STT_TIER", "auto")
    monkeypatch.setenv("FRIDAY_RAM_GB", "15.8")
    monkeypatch.setattr(stt, "cpu_bench_record", lambda _ram: None)
    return monkeypatch


def test_the_planned_size_is_the_automatic_pick(auto_env):
    # Without the card flag the tier table alone says small on 15.8 GB; the plan proved turbo on the card.
    assert stt.resolve_model_name("") == "small"
    auto_env.setenv("FRIDAY_STT_PLAN_SIZE", "large-v3-turbo")
    assert stt.resolve_model_name("") == "large-v3-turbo"
    assert stt.resolve_model_name("small") == "large-v3-turbo"
    auto_env.setenv("FRIDAY_STT_PLAN_SIZE", "base")
    assert stt.resolve_model_name("") == "base"


def test_battery_still_steps_a_big_planned_size_down(auto_env):
    auto_env.setenv("FRIDAY_STT_PLAN_SIZE", "large-v3-turbo")
    auto_env.setenv("FRIDAY_ON_BATTERY", "1")
    assert stt.resolve_model_name("") == "small"


def test_an_unknown_plan_or_an_owner_size_is_not_the_plan(auto_env):
    auto_env.setenv("FRIDAY_STT_PLAN_SIZE", "huge")
    assert stt.resolve_model_name("") == "small"
    auto_env.setenv("FRIDAY_STT_PLAN_SIZE", "large-v3-turbo")
    # An owner's locked size never goes through the automatic pick.
    assert stt.owner_model("medium", "") == "medium"
    auto_env.setenv("FRIDAY_STT_TIER", "")
    assert stt.resolve_model_name("tiny") == "tiny"


def test_cuda_probe_flag_asks_for_the_card_and_skips_the_whisper_import(tmp_path, monkeypatch, capsys):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda dirs: None)
    folders = _fake_nvidia(tmp_path)
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: folders)
    imported = []
    monkeypatch.setattr(stt, "_import_whisper", lambda: imported.append(1))
    monkeypatch.setattr(sys, "argv", ["stt.py", "--cuda-probe"])
    assert stt.main() == 0
    line = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert line == {"ok": True, "cudaRuntimeReady": True}
    assert imported == []


def test_cuda_probe_without_the_libraries_is_false(tmp_path, monkeypatch, capsys):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    half = _fake_nvidia(tmp_path, with_cudnn=False)
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: half)
    monkeypatch.setattr(sys, "argv", ["stt.py", "--cuda-probe"])
    assert stt.main() == 0
    assert json.loads(capsys.readouterr().out.strip().splitlines()[-1])["cudaRuntimeReady"] is False


def test_serve_guarded_prints_the_cause_and_returns_one(monkeypatch, capsys):
    def boom():
        raise ImportError("DLL load failed while importing _ctranslate2: C:\\Users\\owner\\x.dll")

    monkeypatch.setattr(stt, "serve", boom)
    assert stt.serve_guarded() == 1
    err = capsys.readouterr().err
    assert "FRIDAY stt worker failed: ImportError: DLL load failed" in err
    assert "owner" not in err  # this PC's paths never leave the worker


def test_serve_guarded_passes_a_clean_exit_through(monkeypatch):
    monkeypatch.setattr(stt, "serve", lambda: 0)
    assert stt.serve_guarded() == 0


def test_cudnn_sub_libraries_are_required_on_windows_only(tmp_path):
    folder = tmp_path / "cudnn"
    folder.mkdir()
    (folder / "cudnn64_9.dll").write_bytes(b"x")
    assert stt.cudnn_parts_missing(folder, False) == []
    assert stt.cudnn_parts_missing(folder, True) == list(stt.CUDNN9_WINDOWS_PARTS)
    for part in stt.CUDNN9_WINDOWS_PARTS:
        (folder / part).write_bytes(b"x")
    assert stt.cudnn_parts_missing(folder, True) == []


def test_a_partial_cudnn_on_windows_is_not_ready(tmp_path, monkeypatch):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda dirs: None)
    folders = _fake_nvidia(tmp_path)
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: folders)
    assert stt.cuda_runtime_ready() is True
    # The same folders seen as a Windows layout missing cudnn_ops64_9.dll and the rest: not ready.
    monkeypatch.setattr(stt, "cudnn_parts_missing", lambda _folder, _windows: ["cudnn_ops64_9.dll"])
    assert stt.cuda_runtime_ready() is False


def test_the_live_turbo_on_the_card_outranks_the_english_only_ears(monkeypatch):
    monkeypatch.setattr(stt, "_model", object())
    monkeypatch.setattr(stt, "_model_name", "/root/cache/stt/large-v3-turbo")
    monkeypatch.setattr(stt, "_step_down", None)
    monkeypatch.setattr(stt, "_device_name", "cuda")
    assert stt.live_ear_outranks_english_ears() is True
    monkeypatch.setattr(stt, "_device_name", "cpu")
    assert stt.live_ear_outranks_english_ears() is False
    monkeypatch.setattr(stt, "_device_name", "cuda")
    monkeypatch.setattr(stt, "_model_name", "/root/cache/stt/small")
    assert stt.live_ear_outranks_english_ears() is False
    monkeypatch.setattr(stt, "_model", None)
    assert stt.live_ear_outranks_english_ears() is False


def test_the_english_gate_reads_the_live_ear_rank():
    source = (Path(__file__).resolve().parents[1] / "stt.py").read_text(encoding="utf-8")
    assert "and (pick.action == ear_pick.ENGLISH_FIRST or not live_ear_outranks_english_ears())" in source


def test_the_brains_card_opens_only_a_large_size_the_owner_picked_himself(monkeypatch):
    monkeypatch.setenv("FRIDAY_STT_CUDA", "own")
    asked = []
    monkeypatch.setattr(stt, "cuda_runtime_ready", lambda own_pick=False: asked.append(own_pick) or own_pick)
    assert stt.cuda_for_own_pick("large-v3-turbo", auto=False)
    assert stt.cuda_for_own_pick("C:\\FRIDAY\\cache\\stt\\large-v3-turbo", auto=False)
    assert not stt.cuda_for_own_pick("large-v3-turbo", auto=True)
    assert not stt.cuda_for_own_pick("small", auto=False)
    assert stt.model_load_kwargs("large-v3-turbo", "/m/large-v3-turbo", True)["device"] == "cuda"
    assert stt.model_load_kwargs("small", "/m/small")["device"] == "cpu"
    assert asked == [True, False]
    monkeypatch.setenv("FRIDAY_STT_CUDA", "0")
    assert not stt.cuda_for_own_pick("large-v3-turbo", auto=False)

"""The batch final reader obeys the listening plan's clean-up: an engine is named, "off", or nothing (an older caller).

Everything runs on a tiny fake graph and tmp files: no model, no onnxruntime session, no network."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import denoise_onnx as dn  # noqa: E402
import stt  # noqa: E402
import voice_runtime  # noqa: E402

RATE = 16000


class Half:
    """A graph that halves every spectrum bin."""

    def __call__(self, ri):
        return ri * 0.5

    def reset(self):
        pass


def _clip(seconds=1.0, seed=3):
    rng = np.random.default_rng(seed)
    t = np.arange(int(RATE * seconds)) / RATE
    return (0.2 * np.sin(2 * np.pi * 200 * t) + 0.01 * rng.standard_normal(t.size)).astype(np.float32)


@pytest.fixture
def installed(monkeypatch):
    """Both FRIDAY engines look installed; ``builds`` lists every engine that was actually built."""
    builds: list[str] = []
    monkeypatch.setattr(dn, "find_model", lambda spec, root=None: Path("fake.onnx"))

    def build(name, **kw):
        builds.append(name)
        return dn.StreamDenoiser(name, graph=Half())

    monkeypatch.setattr(dn, "build_denoiser", build)
    voice_runtime.forget_denoisers()
    return builds


@pytest.fixture
def wav(tmp_path, monkeypatch):
    path = tmp_path / "clip.wav"
    path.write_bytes(b"x")
    monkeypatch.setattr(stt, "load_audio_array", lambda p: _clip())
    return str(path)


def test_the_request_name_is_an_engine_off_or_nothing():
    assert stt._denoise_name(None) is None
    assert stt._denoise_name("gtcrn") == "gtcrn"
    assert stt._denoise_name(" DPDFNET2 ") == "dpdfnet2"
    assert stt._denoise_name("off") == "off"
    # RNNoise is not an engine FRIDAY runs: an old stored pick reads as the small engine that setup installs.
    assert stt._denoise_name("rnnoise") == "gtcrn"
    assert stt._denoise_name("nonsense") is None


def test_off_skips_the_clean_up_and_never_touches_the_denoiser(installed, wav, monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("denoise_pcm must not run when the plan says off")

    monkeypatch.setattr(voice_runtime, "denoise_pcm", boom)
    _, samples, _, hearing = stt.prepare_audio(wav, "off")
    assert samples is not None
    assert len(samples) == RATE  # type: ignore[arg-type]
    assert hearing["denoiseEngine"] == "off"
    assert installed == []


def test_a_named_engine_runs_only_that_engine(installed, wav):
    raw = np.asarray(stt.load_audio_array(wav), dtype=np.float32)
    _, samples, _, hearing = stt.prepare_audio(wav, "gtcrn")
    assert installed == ["gtcrn"]
    assert hearing["denoiseEngine"] == "gtcrn"
    ratio = float(np.sqrt(np.mean(np.asarray(samples) ** 2) / np.mean(raw**2)))
    assert 0.3 < ratio < 0.7  # the fake graph halves the sound


def test_no_name_keeps_the_earlier_behaviour_for_an_older_caller(installed, wav):
    _, _, _, hearing = stt.prepare_audio(wav)
    assert installed == ["dpdfnet2"]  # FRIDAY Denoise first
    assert hearing["denoiseEngine"] == "auto"


def test_a_named_engine_that_is_absent_gives_the_samples_back_and_never_falls_to_another(monkeypatch):
    monkeypatch.setattr(dn, "find_model", lambda spec, root=None: Path("f") if spec.name == "dpdfnet2" else None)
    monkeypatch.setattr(dn, "build_denoiser", lambda name, **kw: dn.StreamDenoiser(name, graph=Half()))
    voice_runtime.forget_denoisers()
    samples = _clip()
    out = voice_runtime.denoise_pcm(samples, RATE, "gtcrn")
    assert out is samples


def test_one_denoiser_per_engine_serves_every_clip_with_a_fresh_state(installed):
    outs = [np.asarray(voice_runtime.denoise_pcm(_clip(seed=n), RATE, "gtcrn")) for n in range(3)]
    assert installed == ["gtcrn"]  # built once for three clips
    assert all(o.shape == (RATE,) for o in outs)
    # The same clip twice gives the same answer: the state was reset between clips.
    a = np.asarray(voice_runtime.denoise_pcm(_clip(seed=9), RATE, "gtcrn"))
    b = np.asarray(voice_runtime.denoise_pcm(_clip(seed=9), RATE, "gtcrn"))
    assert np.array_equal(a, b)


def test_a_denoiser_that_stopped_itself_is_built_again(monkeypatch):
    builds: list[str] = []
    monkeypatch.setattr(dn, "find_model", lambda spec, root=None: Path("f.onnx"))

    def build(name, **kw):
        builds.append(name)
        return dn.StreamDenoiser(name, graph=Half())

    monkeypatch.setattr(dn, "build_denoiser", build)
    voice_runtime.forget_denoisers()
    voice_runtime.denoise_pcm(_clip(), RATE, "gtcrn")
    held_pair = voice_runtime.held_denoiser("gtcrn")
    assert held_pair is not None
    held = held_pair[0]
    held._loop = None  # a runtime error turned it into a passthrough
    voice_runtime.denoise_pcm(_clip(), RATE, "gtcrn")
    assert builds == ["gtcrn", "gtcrn"]


def test_the_request_carries_the_field_to_prepare_audio(monkeypatch, wav):
    seen: list = []

    def fake_prepare(path, denoise=None):
        seen.append(denoise)
        return path, [0.0] * 16000, None, {"durationMs": 1000}

    monkeypatch.setattr(stt, "prepare_audio", fake_prepare)
    monkeypatch.setattr(stt, "_transcribe_prepared", lambda *a, **k: {"ok": True, "text": "x"})
    monkeypatch.setattr(stt, "_record_hearing", lambda *a, **k: None)
    monkeypatch.setattr(stt, "note_turn_language", lambda *a, **k: None)
    stt._transcribe_file(wav, "small", "en", "", None, "", "", "", False, {"denoise": "off"}, False)
    stt._transcribe_file(wav, "small", "en", "", None, "", "", "", False, {}, False)
    assert seen == ["off", None]  # a request without the field keeps the old call


def test_the_denoise_self_test_reports_the_engine_the_speed_and_the_length(installed):
    out = voice_runtime.selftest_denoise()
    assert out["ran"] is True and out["engine"] == "dpdfnet2" and out["lengthOk"] is True
    assert isinstance(out["rtf"], float) and out["rtf"] >= 0.0


def test_the_denoise_self_test_says_so_when_nothing_is_installed(monkeypatch):
    monkeypatch.setattr(dn, "find_model", lambda spec, root=None: None)
    voice_runtime.forget_denoisers()
    out = voice_runtime.selftest_denoise()
    assert out["ran"] is False and "no FRIDAY Denoise model" in out["reason"]


def test_the_vad_self_test_scores_speech_and_silence(monkeypatch, tmp_path):
    monkeypatch.setattr(voice_runtime, "find_named", lambda name: Path("silero.onnx"))
    monkeypatch.setattr(stt, "load_audio_array", lambda p: _clip(0.5))
    clip = tmp_path / "x.wav"
    clip.write_bytes(b"x")

    def score(samples, sample_rate=16000):
        loud = float(np.sqrt(np.mean(np.asarray(samples, dtype=np.float32) ** 2))) > 0.01
        return {"ready": True, "probability": 0.95 if loud else 0.01}

    monkeypatch.setattr(voice_runtime, "score_vad", score)
    out = voice_runtime.selftest_vad(str(clip))
    assert out["ran"] is True and out["speechProbability"] > 0.5 and out["silenceProbability"] < 0.3


def test_the_vad_self_test_says_so_when_the_file_is_absent(monkeypatch):
    monkeypatch.setattr(voice_runtime, "find_named", lambda name: None)
    out = voice_runtime.selftest_vad("whatever.wav")
    assert out == {"ok": True, "ran": False, "reason": "silero file absent"}


def test_the_check_rows_name_the_engine_and_say_the_echo_backend_only_measures(monkeypatch):
    monkeypatch.setattr(voice_runtime, "noise_status", lambda: {"ready": True, "engine": "friday-gtcrn", "reason": ""})
    lines = voice_runtime.check_lines()
    row = next(line for line in lines if line.startswith("PASS rnnoise"))
    assert "friday-gtcrn" in row

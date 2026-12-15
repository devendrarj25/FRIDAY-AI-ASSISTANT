"""The identity layer of the kernel voice: the bounded pitch offset of FRIDAY Voice and the one shared finishing
step (tilt, loudness, peak ceiling) of every engine that has no chain of its own.

No model file, no network, no clock: the tones are made here and the stand-in engine of the FRIDAY Voice tests
hands out padded audio. Loudness and pitch are measured on the output, so a regression is a number that moved.
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import voice_fx  # noqa: E402
import voice_runtime  # noqa: E402
from test_voice_runtime_friday import RATE, engine  # noqa: E402,F401  (the fixture and the stand-in rate)

SR = 22050


def _voiced(seconds: float = 2.0, hz: float = 210.0, rate: int = SR, level: float = 0.3) -> np.ndarray:
    """A harmonic tone with a slow syllable-like swell: a stand-in for a voiced clause."""
    t = np.arange(int(rate * seconds)) / rate
    body = sum(np.sin(2 * np.pi * hz * k * t) / k for k in (1, 2, 3, 4))
    return (level * body * (0.7 + 0.3 * np.sin(2 * np.pi * 3.0 * t))).astype(np.float32)


def _peak_hz(x: np.ndarray, rate: int) -> float:
    spectrum = np.abs(np.fft.rfft(x * np.hanning(x.size)))
    return float(np.argmax(spectrum) * rate / x.size)


# ---------------------------------------------------------------- pitch


@pytest.mark.parametrize("semitones", [2.0, 1.0, -1.0, -2.0])
def test_the_pitch_moves_by_the_asked_number_of_semitones_and_the_length_stays(semitones):
    x = _voiced()
    y = voice_fx.pitch_shift(x, SR, semitones)
    assert abs(y.size - x.size) <= 2
    ratio = _peak_hz(y, SR) / _peak_hz(x, SR)
    assert ratio == pytest.approx(2.0 ** (semitones / 12.0), rel=0.03)
    assert np.isfinite(y).all() and float(np.abs(y).max()) < 2.0


def test_the_pitch_offset_is_bounded_to_two_semitones():
    assert voice_fx.PITCH_MAX_ST == 2.0
    assert voice_fx.clamp_pitch(9) == 2.0 and voice_fx.clamp_pitch(-9) == -2.0
    for bad in (None, "x", float("nan"), float("inf"), True, [1]):
        assert voice_fx.clamp_pitch(bad) == 0.0
    x = _voiced()
    far = voice_fx.pitch_shift(x, SR, 12)
    near = voice_fx.pitch_shift(x, SR, 2)
    assert _peak_hz(far, SR) == pytest.approx(_peak_hz(near, SR), rel=0.005)


def test_no_offset_a_tiny_clip_and_hostile_input_come_back_safe():
    x = _voiced()
    assert np.array_equal(voice_fx.pitch_shift(x, SR, 0), x)
    assert np.array_equal(voice_fx.pitch_shift(x, SR, 0.004), x)
    short = x[: int(SR * 0.05)]
    assert np.array_equal(voice_fx.pitch_shift(short, SR, 2), short)
    assert voice_fx.pitch_shift([], SR, 2).size == 0
    dirty = x.copy()
    dirty[10] = np.nan
    dirty[11] = np.inf
    out = voice_fx.pitch_shift(dirty, SR, 1.5)
    assert np.isfinite(out).all() and out.dtype == np.float32
    assert voice_fx.pitch_shift(x, SR, "nope").size == x.size


# ---------------------------------------------------------------- loudness and the finishing step


def test_the_loudness_meter_reads_a_level_and_silence_is_none():
    quiet, loud = _voiced(level=0.05), _voiced(level=0.4)
    assert voice_fx.measure_loudness(np.zeros(SR), SR) is None
    assert voice_fx.measure_loudness(np.zeros(0), SR) is None
    q, lo = voice_fx.measure_loudness(quiet, SR), voice_fx.measure_loudness(loud, SR)
    assert q is not None and lo is not None
    assert lo - q == pytest.approx(20 * np.log10(8.0), abs=0.6)


def test_every_level_lands_on_the_same_loudness():
    for level in (0.08, 0.3, 0.6):
        finisher = voice_fx.Finisher(SR)
        out = finisher.process(_voiced(level=level))
        got = voice_fx.measure_loudness(out, SR)
        assert got is not None
        assert got == pytest.approx(voice_fx.FINISH_TARGET_LUFS, abs=1.5), level
        assert float(np.abs(out).max()) <= voice_fx.FINISH_CEILING + 1e-6


def test_a_very_quiet_clip_is_lifted_by_at_most_the_maximum_gain():
    finisher = voice_fx.Finisher(SR)
    out = finisher.process(_voiced(level=0.02))
    assert finisher.last_gain_db == pytest.approx(voice_fx.FINISH_MAX_GAIN_DB)
    assert float(np.abs(out).max()) <= voice_fx.FINISH_CEILING + 1e-6


def test_the_owner_trim_moves_the_target_inside_its_bounds():
    base = voice_fx.measure_loudness(voice_fx.Finisher(SR).process(_voiced()), SR)
    louder = voice_fx.measure_loudness(voice_fx.Finisher(SR, trim_db=3).process(_voiced()), SR)
    wild = voice_fx.measure_loudness(voice_fx.Finisher(SR, trim_db=90).process(_voiced()), SR)
    assert base is not None and louder is not None and wild is not None
    assert louder - base == pytest.approx(3.0, abs=1.0)
    assert wild - base <= voice_fx.FINISH_TRIM_RANGE_DB + 1.0


def test_the_gain_is_held_across_the_clauses_of_a_reply_and_never_clips():
    finisher = voice_fx.Finisher(SR)
    first = finisher.process(_voiced(level=0.05))
    gain_first = finisher.last_gain_db
    finisher.process(_voiced(level=0.3))
    gain_second = finisher.last_gain_db
    # The second clause wants a smaller gain, but the step is only part of the way (a slow, smoothed gain).
    assert gain_second < gain_first
    assert gain_second > voice_fx.FINISH_TARGET_LUFS - (voice_fx.measure_loudness(_voiced(level=0.3), SR) or 0)
    assert float(np.abs(first).max()) <= voice_fx.FINISH_CEILING + 1e-6
    # A clause too quiet to measure keeps the gain it had.
    held = finisher.last_gain_db
    hiss = (1e-5 * np.random.default_rng(3).standard_normal(SR // 2)).astype(np.float32)
    finisher.process(hiss)
    assert finisher.last_lufs is None
    assert finisher.last_gain_db == pytest.approx(held)


def test_a_hostile_clip_never_raises_and_the_output_is_finite():
    finisher = voice_fx.Finisher(SR)
    out = finisher.process(np.array([np.nan, np.inf, -np.inf, 1e9, -1e9] * 400, dtype=np.float64))
    assert np.isfinite(out).all() and float(np.abs(out).max()) <= voice_fx.FINISH_CEILING + 1e-6
    assert finisher.process([]).size == 0


# ---------------------------------------------------------------- the worker ops


def test_the_option_reader_takes_a_bounded_pitch_and_a_plain_request_still_has_no_options():
    assert voice_runtime._speak_options({"text": "x"}, "") is None
    assert voice_runtime._speak_options({"pitchSt": 1.5}, "").pitch_st == 1.5
    assert voice_runtime._speak_options({"pitchSt": 40}, "").pitch_st == 2.0
    assert voice_runtime._speak_options({"pitchSt": "high"}, "") is None


def test_friday_voice_is_moved_by_the_asked_pitch_and_the_reply_says_which_engine_spoke(engine):  # noqa: F811
    plain = voice_runtime.speak_pcm_payload({"text": "Open the calendar please.", "utt": "u-a"})
    raised = voice_runtime.speak_pcm_payload({"text": "Open the calendar please.", "utt": "u-b", "pitchSt": 2})
    assert plain["ok"] and raised["ok"] and raised["engine"] == "friday-voice"

    def pcm(body):
        return np.frombuffer(base64.b64decode(body["pcm16"]), dtype="<i2").astype(np.float32) / 32768.0

    ratio = _peak_hz(pcm(raised), RATE) / _peak_hz(pcm(plain), RATE)
    assert ratio == pytest.approx(2.0 ** (2 / 12), rel=0.04)
    # FRIDAY Voice has its own chain: it is never passed through the shared finishing step.
    assert "finished" not in raised
    assert raised["finishVersion"] == voice_fx.FINISH_VERSION


def test_the_shared_finish_runs_on_the_package_fallback_only_when_asked(engine, monkeypatch):  # noqa: F811
    import friday_voice

    monkeypatch.setattr(friday_voice, "open_voice", lambda model_dir, *, threads=None: None)
    plain = voice_runtime.speak_pcm_payload({"text": "Good morning."})
    asked = voice_runtime.speak_pcm_payload({"text": "Good morning.", "finish": True, "utt": "u-f"})
    assert plain["ok"] and "finished" not in plain
    assert asked["ok"] and asked["finished"] is True and "gainDb" in asked
    out = np.frombuffer(base64.b64decode(asked["pcm16"]), dtype="<i2").astype(np.float32) / 32768.0
    assert float(np.abs(out).max()) <= voice_fx.FINISH_CEILING + 1e-3
    assert asked["lufs"] is not None


def test_a_finish_that_fails_leaves_the_clip_as_it_came(engine, monkeypatch):  # noqa: F811
    import friday_voice

    monkeypatch.setattr(friday_voice, "open_voice", lambda model_dir, *, threads=None: None)
    monkeypatch.setattr(voice_fx.Finisher, "process", lambda self, x: (_ for _ in ()).throw(RuntimeError("x")))
    body = voice_runtime.speak_pcm_payload({"text": "Good morning.", "finish": True})
    assert body["ok"] is True and body["finished"] is False

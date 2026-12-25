"""The hearing self-test measures what it says: three real levels, no clean-up, English locked, a named row.

* ``no_gain`` keeps the three levels distinct (the gain lift would make them one copy); ``denoise: off`` skips the
  clean-up; ``lock: en`` reads the English phrase locked to English (no language guess, no escape).
* The synthesiser order is FRIDAY's own neural voice first, espeak last; espeak rows are advice and never fail.
* Each row names the model, device, language, languageProbability, avgLogprob and the gain applied, and one extra
  ``chain`` row reads the clip through the live clean-up chain.
No model, no microphone, no network.
"""

from __future__ import annotations

import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import stt  # noqa: E402


def _voiced(seconds: float = 1.0, peak: float = 0.5):
    t = np.arange(int(16000 * seconds)) / 16000
    tone = np.sin(2 * np.pi * 180 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t))
    return (tone / np.max(np.abs(tone)) * peak).astype(np.float32)


def _wav(path: Path, samples) -> str:
    pcm = np.clip(np.round(np.asarray(samples) * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(pcm.tobytes())
    return str(path)


def test_no_gain_keeps_the_levels_distinct(tmp_path):
    quiet = _wav(tmp_path / "quiet.wav", _voiced(1.0, 0.01))
    _, lifted, _, lifted_facts = stt.prepare_audio(quiet, "off")
    _, kept, _, kept_facts = stt.prepare_audio(quiet, "off", no_gain=True)
    assert kept_facts["gainDb"] == 0.0 and kept_facts.get("gainSkipped") is True
    assert kept is not None and float(np.max(np.abs(np.asarray(kept)))) < 0.02  # still the quiet level
    assert lifted_facts["gainDb"] >= kept_facts["gainDb"]
    assert kept_facts["denoiseEngine"] == "off"


def test_the_request_carries_no_gain_to_prepare_audio(monkeypatch, tmp_path):
    seen: list = []

    def fake_prepare(path, denoise=None, no_gain=False):
        seen.append((denoise, no_gain))
        return path, [0.0] * 16000, None, {"durationMs": 1000}

    monkeypatch.setattr(stt, "prepare_audio", fake_prepare)
    monkeypatch.setattr(stt, "_transcribe_prepared", lambda *a, **k: {"ok": True, "text": "x"})
    monkeypatch.setattr(stt, "_record_hearing", lambda *a, **k: None)
    monkeypatch.setattr(stt, "note_turn_language", lambda *a, **k: None)
    monkeypatch.setattr(stt, "load_audio_array", lambda path: [0.0] * 16000)
    stt._transcribe_file("x.wav", "small", "en", "", None, "", "", "", False, dict(stt.HEARING_TEST_EXTRAS), False)
    assert seen == [("off", True)]


def test_the_test_extras_lock_english_with_no_cleanup_or_gain():
    assert stt.HEARING_TEST_EXTRAS == {"denoise": "off", "no_gain": True, "lock": "en", "hotwords": "Friday"}
    assert "denoise" not in stt.HEARING_CHAIN_EXTRAS and "no_gain" not in stt.HEARING_CHAIN_EXTRAS
    assert stt.HEARING_CHAIN_EXTRAS["lock"] == "en"


def test_a_hard_lock_reads_english_once_with_no_escape_or_recheck(monkeypatch):
    calls: list = []

    class Model:
        def transcribe(self, payload, **kwargs):
            calls.append(kwargs.get("language"))
            seg = SimpleNamespace(text="Friday what time is it", no_speech_prob=0.01, avg_logprob=-1.5)
            return iter([seg]), SimpleNamespace(duration=1.0, language="en", language_probability=0.4)

    monkeypatch.setattr(stt, "get_model", lambda *a, **k: Model())
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must not listen"))
    result = stt._transcribe_prepared(
        "x.wav", [0.01] * 16000, "small", "auto", "", None, "auto", extras={"lock": "en", "hotwords": "Friday"}
    )
    assert calls == ["en"] and "Friday" in result["text"]


def _row_transcribe(seen):
    def run(path):
        _a, samples, _c, hearing = stt.prepare_audio(path, "off", no_gain=True)
        seen.append(float(np.max(np.abs(np.asarray(samples)))))
        return {
            "text": "Friday what time is it",
            "engine": "faster-whisper",
            "model": "small",
            "language": "en",
            "languageProbability": 0.97,
            "avgLogprob": -0.2,
            "audio": hearing,
        }

    return run


def test_rows_name_the_model_language_scores_and_gain_and_the_levels_stay_distinct():
    seen: list = []
    report = stt.run_hearing_self_test(
        synth=lambda: (_voiced(1.0, 0.8), "friday-voice"), transcribe=_row_transcribe(seen)
    )
    assert report["ok"] and not report["advice"]
    assert seen[0] > seen[1] > seen[2]  # three levels, not one lifted copy
    row = report["levels"][0]
    for key in ("model", "device", "language", "languageProbability", "avgLogprob", "gainDb"):
        assert key in row, key
    assert row["language"] == "en" and row["gainDb"] == 0.0
    assert report["chain"] is None  # a stand-in recogniser with no chain stand-in: no chain row


def test_the_chain_row_reads_through_the_live_chain():
    chain_calls: list = []

    def chain(path):
        chain_calls.append(path)
        return {"text": "Friday what time is it", "model": "small", "language": "en"}

    report = stt.run_hearing_self_test(
        synth=lambda: (_voiced(1.0, 0.8), "friday-voice"),
        transcribe=_row_transcribe([]),
        chain_transcribe=chain,
    )
    assert report["chain"]["chain"] == "live" and report["chain"]["ok"] and len(chain_calls) == 1
    assert report["chain"]["level"] == stt.HEARING_CHAIN_LEVEL


def test_the_default_recogniser_sends_the_test_extras(monkeypatch):
    sent: list = []

    def fake_file(path, model, language, prompt, **kwargs):
        sent.append(kwargs.get("extras"))
        return {"text": "Friday what time is it"}

    monkeypatch.setattr(stt, "transcribe_file", fake_file)
    report = stt.run_hearing_self_test(levels=(0.5,), synth=lambda: (_voiced(1.0, 0.8), "friday-voice"))
    assert report["ok"]
    assert sent[0] == stt.HEARING_TEST_EXTRAS and sent[1] == stt.HEARING_CHAIN_EXTRAS


def test_espeak_rows_are_advice_and_never_fail():
    report = stt.run_hearing_self_test(
        levels=(0.5, 0.05),
        synth=lambda: (_voiced(1.0, 0.8), "espeak-ng"),
        transcribe=lambda _path: {"text": "fry day watt", "dropCode": ""},
    )
    assert report["advice"] is True and report["ok"] is True
    assert all(row["advice"] and not row["ok"] for row in report["levels"])
    real = stt.run_hearing_self_test(
        levels=(0.5,),
        synth=lambda: (_voiced(1.0, 0.8), "windows-sapi"),
        transcribe=lambda _path: {"text": "fry day watt", "dropCode": ""},
    )
    assert real["ok"] is False and "advice" not in real["levels"][0]  # a real voice that is misheard still fails


def test_friday_voice_is_the_first_synthesiser(monkeypatch):
    monkeypatch.setattr(stt, "friday_voice_clip", lambda phrase, voice_dir=None: _voiced(0.5, 0.5))
    clip, engine = stt.synth_speech_clip()
    assert engine == "friday-voice" and clip is not None and len(clip) == 8000


def test_without_a_voice_folder_friday_voice_is_skipped(monkeypatch):
    monkeypatch.delenv("FRIDAY_VOICE_DIR", raising=False)
    monkeypatch.setattr(stt.voice_runtime, "supertonic_dir", lambda: None)
    assert stt.friday_voice_clip("hello") is None
    assert stt.friday_voice_clip("hello", "/no/such/folder") is None


def test_with_no_folder_given_the_friday_root_voice_folder_is_used(monkeypatch, tmp_path):
    monkeypatch.delenv("FRIDAY_VOICE_DIR", raising=False)
    monkeypatch.setattr(stt.voice_runtime, "supertonic_dir", lambda: tmp_path)
    asked: list[str] = []

    class _Voice:
        @staticmethod
        def open_voice(folder):
            asked.append(str(folder))
            return None

    monkeypatch.setitem(sys.modules, "friday_voice", _Voice)
    assert stt.friday_voice_clip("hello") is None
    assert asked == [str(tmp_path)]


def test_the_espeak_call_is_the_last_resort_with_the_us_voice():
    text = (Path(stt.__file__)).read_text(encoding="utf-8")
    body = text.split("def synth_speech_clip", 1)[1].split("def words_heard", 1)[0]
    assert (
        body.index("friday_voice_clip")
        < body.index("windows-sapi")
        < body.index("edge_tts")
        < body.index('for exe in ("espeak-ng"')
    )
    assert '"-v", "en-us", "-s", "140"' in body


def test_resample_to_16k():
    clip = stt._resample_16k(np.ones(24000, dtype=np.float32), 24000)
    assert clip.size == 16000 and clip.dtype == np.float32

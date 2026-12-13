"""Ear routing truth: the English-only own ears (Ear English is Parakeet v2, Ear Quick and Moonshine) read a final only
for a turn the owner declared English. Hindi, Hinglish (Roman or Devanagari), auto and mixed turns never reach them,
and no Parakeet v3 pin exists. Fake ears only: nothing here opens a model."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402
from test_stt_new_ears import CLIP, FakeEar  # noqa: E402


@pytest.fixture
def ears(monkeypatch):
    fakes = {"swift": FakeEar("swift", language="hi"), "quick": FakeEar("quick"), "english": FakeEar("english")}
    monkeypatch.setattr(stt, "SWIFT", fakes["swift"])
    monkeypatch.setattr(stt, "QUICK", fakes["quick"])
    monkeypatch.setattr(stt, "ENGLISH", fakes["english"])
    monkeypatch.setattr(stt, "moonshine_model_dir", lambda: "/models/moonshine-en")
    monkeypatch.setattr(stt, "transcribe_moonshine", lambda *a, **k: pytest.fail("Moonshine must not hear this turn"))
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: None)
    monkeypatch.setattr(stt.voice_runtime, "score_turn", lambda *a, **k: {})
    monkeypatch.setattr(stt, "_fallbacks", {})
    monkeypatch.setattr(stt, "_record_hearing", lambda *a, **k: None)
    monkeypatch.setattr(stt, "_counters", {"heard": 0, "dropped": {}})
    stt.reset_turn_prior()
    return fakes


class _Model:
    pass


def _whisper(monkeypatch):
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: _Model())
    monkeypatch.setattr(
        stt,
        "_consume_whisper",
        lambda *a, **k: {
            "text": "kholo chrome", "language": "hi", "languageProbability": 0.9, "avgLogprob": -0.1,
            "noSpeechProb": 0.01, "noSpeechNote": "", "policyCode": "", "vadMs": 1000, "durationMs": 1000,
        },
    )  # fmt: skip


@pytest.mark.parametrize(
    ("language", "pref"),
    [
        ("hi", "hi"),
        ("hi-IN", "hi-IN"),
        ("hinglish", "hinglish"),
        ("hi-Latn", "hi-Latn"),
        ("", "auto"),
        ("", ""),
        ("mixed", "mixed"),
        ("fr", "fr-FR"),
    ],
)
def test_hindi_hinglish_and_auto_turns_never_reach_the_english_ears(ears, monkeypatch, language, pref):
    _whisper(monkeypatch)
    for fake in (ears["english"], ears["quick"]):
        fake.text = "wrongly heard english"
    route = stt.route_turn(language, pref, "en")  # even right after an English turn
    assert not stt.english_final_allowed(language, pref, route)
    for prior in ("", "en", "hi"):
        stt.reset_turn_prior()
        stt._transcribe_prepared("x.wav", CLIP, "base", language, "", None, pref, extras={"turn_prior": prior})
    assert ears["english"].calls == [] and ears["quick"].calls == []


def test_an_auto_turn_with_devanagari_from_the_hindi_ear_never_reaches_them(ears, monkeypatch):
    _whisper(monkeypatch)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: "क्रोम खोलो")
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: 0.95)
    ears["english"].text = ears["quick"].text = "wrongly heard english"
    result = stt._transcribe_prepared("x.wav", CLIP, "base", "", "", None, "auto", extras={})
    assert result["engine"] == "hindi-ear"
    assert ears["english"].calls == [] and ears["quick"].calls == []


@pytest.mark.parametrize(("language", "pref"), [("en", "en"), ("en-US", "en-US"), ("", "en-IN")])
def test_a_declared_english_turn_still_reaches_them(ears, language, pref):
    ears["english"].text = "open chrome"
    route = stt.route_turn(language, pref, "")
    assert stt.english_final_allowed(language, pref, route)
    result = stt._transcribe_prepared("x.wav", CLIP, "base", language, "", None, pref, extras={})
    assert result["engine"] == "friday-ear-english"


def test_no_parakeet_v3_pin_exists():
    token = "-".join(("parakeet", "tdt", "0.6b", "v3"))
    root = Path(__file__).resolve().parents[2]
    for rel in ("electron/voice-pins.cjs", "kernel/stt.py", "kernel/hindi_ear.py"):
        assert token not in (root / rel).read_text(encoding="utf-8").lower(), rel

"""The owner's manual ear pick (``voice.earEngines``) in the speech worker: a picked ear that is ready reads first for
its language, a picked ear that cannot run falls back to the usual order and the reply says so, an id the worker does
not know (an online ear included) changes nothing, and the worker's own Windows-speech fallback stays off when the main
process says online-backed speech is forbidden. Fake ears only: nothing here opens a model."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import ear_pick  # noqa: E402
import stt  # noqa: E402

CLIP = np.full(16000, 0.01, dtype=np.float32)


class FakeEar:
    def __init__(self, ident, text="", ready=True, language="en", why="", fault=""):
        self.ident, self.label, self.name, self.kind = ident, f"FRIDAY Ear {ident}", f"{ident}-id", f"{ident}-ear"
        self.engine, self.model, self.load_mb = f"friday-ear-{ident}", f"{ident}-model", 100.0
        self.text, self.is_ready, self.language, self.why, self.fault_text = text, ready, language, why, fault
        self.calls: list[str | None] = []
        self.speed = SimpleNamespace(demoted=False, facts=lambda: {})

    def ready(self):
        return self.is_ready

    def error(self):
        return None

    def last_skip(self):
        return self.why

    def fault(self):
        return self.fault_text

    def last_language(self):
        return self.language

    def loaded(self):
        return False

    def unload(self):
        return False

    def transcribe(self, samples, language=None):
        self.calls.append(language)
        return self.text or None


@pytest.fixture
def ears(monkeypatch):
    fakes = {
        "swift": FakeEar("swift", language="hi"),
        "quick": FakeEar("quick"),
        "english": FakeEar("english"),
        "pro": FakeEar("hinglish-pro", language="hi"),
    }
    monkeypatch.setattr(stt, "SWIFT", fakes["swift"])
    monkeypatch.setattr(stt, "QUICK", fakes["quick"])
    monkeypatch.setattr(stt, "ENGLISH", fakes["english"])
    monkeypatch.setattr(stt, "HINGLISH_PRO", fakes["pro"])
    monkeypatch.setattr(stt, "moonshine_model_dir", lambda: None)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: None)
    monkeypatch.setattr(stt.voice_runtime, "score_turn", lambda *a, **k: {})
    monkeypatch.setattr(stt, "_fallbacks", {})
    return fakes


def _whisper(monkeypatch, text="open chrome", language="en"):
    class Model:
        pass

    seen: list[object] = []

    def consume(model, payload, kwargs, on_partial):
        seen.append(kwargs.get("language"))
        return {
            "text": text, "language": language, "languageProbability": 0.99, "avgLogprob": -0.1,
            "noSpeechProb": 0.01, "noSpeechNote": "", "policyCode": "", "vadMs": 1000, "durationMs": 1000,
        }  # fmt: skip

    monkeypatch.setattr(stt, "get_model", lambda *a, **k: Model())
    monkeypatch.setattr(stt, "_consume_whisper", consume)
    return seen


def _turn(language, pref, pick="", extras=None):
    options = {**(extras or {}), **({"ear_pick": pick} if pick else {})}
    result = stt._transcribe_prepared("x.wav", CLIP, "base", language, "", None, pref, extras=options)
    ear_pick.attach(result, pick, stt.hindi_ear.listen_mode(language, pref))
    return result


# ---- the plan --------------------------------------------------------------------------------------------------


def test_clean_keeps_registry_shaped_ids_only():
    assert ear_pick.clean("shruti-ear") == "shruti-ear"
    for bad in ["auto", "", "Shruti Ear", "../x", "a" * 80, None, 7, {}]:
        assert ear_pick.clean(bad) == ""


@pytest.mark.parametrize(
    ("mode", "pick", "action"),
    [
        ("hi", "hindi-ear", ear_pick.DEFAULT),
        ("hi", "shruti-ear", ear_pick.SWIFT_FIRST),
        ("hi", "hindi-fallback-ear", ear_pick.WHISPER_EAR),
        ("roman", "hinglish-ear-pro", ear_pick.DEFAULT),
        ("roman", "hinglish-ear", ear_pick.WHISPER_EAR),
        ("en", "moonshine-ear", ear_pick.ENGLISH_FIRST),
        ("en", "parakeet-ear", ear_pick.ENGLISH_FIRST),
        ("en", "moonshine-en", ear_pick.ENGLISH_FIRST),
        ("hi", "faster-whisper-small", ear_pick.GENERIC),
        ("en", "faster-whisper", ear_pick.GENERIC),
        ("hi", "moonshine-ear", ear_pick.UNSUPPORTED),
        ("en", "hindi-ear", ear_pick.UNSUPPORTED),
        ("auto", "hindi-ear", ear_pick.UNSUPPORTED),
    ],
)
def test_the_plan_of_each_language_and_pick(mode, pick, action):
    assert ear_pick.plan(pick, mode).action == action


def test_no_pick_and_an_unknown_ear_plan_nothing():
    for value in [None, "", "auto", "sarvam-codemix-stt", "no-such-ear"]:
        chosen = ear_pick.plan(value, "hi")
        assert chosen.action == ear_pick.NONE
        assert ear_pick.account({"ok": True, "engine": "faster-whisper"}, chosen) is None


def test_an_online_ear_is_unknown_to_the_worker_so_it_can_never_listen():
    chosen = ear_pick.plan("sarvam-codemix-stt", "hinglish")
    assert chosen.action == ear_pick.NONE
    assert "sarvam-codemix-stt" not in ear_pick.ENGINE_OF and "sarvam-codemix-stt" not in ear_pick.SIZE_PICKS


# ---- English ----------------------------------------------------------------------------------------------------


def test_a_picked_english_ear_reads_before_the_usual_first_one(ears, monkeypatch):
    ears["english"].text, ears["quick"].text = "Open Chrome.", "open chrome"
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: pytest.fail("faster-whisper must not run"))
    result = _turn("en", "en", "moonshine-ear")
    assert (result["text"], result["engine"]) == ("open chrome", "friday-ear-quick")
    assert result["earPick"] == {"asked": "moonshine-ear", "heardBy": "friday-ear-quick", "honoured": True, "note": ""}
    assert ears["english"].calls == []


def test_a_picked_english_ear_that_is_not_installed_hands_on_and_the_reply_says_so(ears):
    ears["english"].text, ears["quick"].is_ready = "Open Chrome.", False
    result = _turn("en", "en", "moonshine-ear")
    assert result["engine"] == "friday-ear-english"
    assert result["earPick"]["honoured"] is False
    assert "usual order heard it" in result["earPick"]["note"] and result["earPick"]["heardBy"] == "friday-ear-english"


def test_the_moonshine_package_can_be_picked_first(ears, monkeypatch):
    ears["english"].text = "from the ear"
    monkeypatch.setattr(stt, "moonshine_model_dir", lambda: "/models/moonshine-en")
    monkeypatch.setattr(stt, "transcribe_moonshine", lambda samples, folder, on_partial: "from the package")
    result = _turn("en", "en", "moonshine-en")
    assert (result["text"], result["engine"]) == ("from the package", "moonshine-en")
    assert result["earPick"]["honoured"] is True and ears["english"].calls == []


def test_a_picked_size_skips_every_own_english_ear_and_uses_the_generic_model(ears, monkeypatch):
    ears["english"].text = "own ear text"
    seen = _whisper(monkeypatch, text="generic text")
    result = _turn("en", "en", "faster-whisper-small")
    assert (result["text"], result["engine"]) == ("generic text", "faster-whisper") and seen
    assert ears["english"].calls == [] and ears["quick"].calls == []
    assert result["earPick"]["asked"] == "faster-whisper-small"


# ---- Hindi ------------------------------------------------------------------------------------------------------


def test_a_picked_swift_reads_before_the_hindi_ear(ears, monkeypatch):
    ears["swift"].text = "swift line"
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must not read first"))
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: pytest.fail("faster-whisper must not run"))
    result = _turn("hi", "hi", "shruti-ear")
    assert (result["text"], result["engine"]) == ("swift line", "friday-ear-swift")
    assert result["earPick"]["honoured"] is True and ears["swift"].calls == ["hi"]


def test_a_picked_swift_that_cannot_run_leaves_the_usual_order_and_says_so(ears, monkeypatch):
    ears["swift"].is_ready = False
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: "मुझे चाय चाहिए")
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: -0.01)
    result = _turn("hi", "hi", "shruti-ear")
    assert result["engine"] == "hindi-ear"
    assert result["earPick"]["honoured"] is False and result["earPick"]["heardBy"] == "hindi-ear"


def test_a_refused_swift_is_counted_and_the_pick_is_not_honoured(ears, monkeypatch):
    ears["swift"].why = "low-memory"
    seen = _whisper(monkeypatch, text="मुझे चाय चाहिए", language="hi")
    result = _turn("hi", "hi", "shruti-ear")
    assert result["engine"] == "faster-whisper" and seen
    assert result["earPick"]["honoured"] is False
    assert stt._fallbacks.get("shruti-ear-to-whisper") == 1


def test_the_hindi_ear_pick_is_the_usual_order(ears, monkeypatch):
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: "मुझे चाय चाहिए")
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: -0.01)
    result = _turn("hi", "hi", "hindi-ear")
    assert result["engine"] == "hindi-ear" and result["earPick"]["honoured"] is True


def test_a_picked_size_on_a_hindi_turn_skips_the_hindi_ear_and_swift(ears, monkeypatch):
    ears["swift"].text = "swift line"
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must stay out"))
    seen = _whisper(monkeypatch, text="मुझे चाय चाहिए", language="hi")
    result = _turn("hi", "hi", "faster-whisper-medium")
    assert result["engine"] == "faster-whisper" and seen and ears["swift"].calls == []


def test_the_picked_hindi_backup_is_chosen_even_while_the_hindi_ear_is_ready(ears, monkeypatch):
    asked: list[tuple] = []

    def choose(language, pref, ear_ready, hindi_chosen):
        asked.append((ear_ready, hindi_chosen))
        return {
            "id": "hindi-fallback-ear",
            "path": "/x",
            "decode": "hi",
            "report": "hi",
            "engine": "hindi-fallback-ear",
        }

    monkeypatch.setattr(stt.whisper_ears, "choose", choose)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must stay out"))
    _whisper(monkeypatch, text="मुझे चाय चाहिए", language="hi")
    result = _turn("hi", "hi", "hindi-fallback-ear")
    assert asked == [(False, True)] and result["engine"] == "hindi-fallback-ear"
    assert result["earPick"]["honoured"] is True


# ---- Roman Hinglish ---------------------------------------------------------------------------------------------


def test_the_hinglish_ear_pick_skips_hinglish_pro(ears, monkeypatch):
    ears["pro"].text = "pro line"
    monkeypatch.setattr(
        stt.whisper_ears,
        "choose",
        lambda *a: {"id": "hinglish-ear", "path": "/x", "decode": "en", "report": "hi", "engine": "hinglish-ear"},
    )
    _whisper(monkeypatch, text="kal milte hain", language="en")
    result = _turn("hi", "hi-Latn", "hinglish-ear")
    assert result["engine"] == "hinglish-ear" and ears["pro"].calls == []
    assert result["earPick"]["honoured"] is True


def test_hinglish_pro_is_the_usual_first_ear_of_a_roman_turn(ears, monkeypatch):
    ears["pro"].text = "pro line"
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: pytest.fail("faster-whisper must not run"))
    result = _turn("hi", "hi-Latn", "hinglish-ear-pro")
    assert result["engine"] == "friday-ear-hinglish-pro" and result["earPick"]["honoured"] is True


# ---- Auto and unknown ids change nothing -------------------------------------------------------------------------


def test_auto_and_an_unknown_pick_listen_exactly_as_before(ears, monkeypatch):
    ears["english"].text = "Open Chrome."
    plain = _turn("en", "en")
    assert plain["engine"] == "friday-ear-english" and "earPick" not in plain
    for pick in ["", "auto", "sarvam-codemix-stt", "no-such-ear"]:
        result = _turn("en", "en", pick)
        assert result["engine"] == "friday-ear-english" and "earPick" not in result


def test_a_known_ear_that_cannot_read_this_turn_is_said_not_dropped(ears):
    ears["swift"].text = "swift line"
    result = _turn("hi", "hi", "moonshine-ear")
    assert result["earPick"]["honoured"] is False and "does not read a Hindi turn" in result["earPick"]["note"]


def test_the_account_only_goes_on_a_good_reply():
    reply = {"ok": False, "error": "x"}
    ear_pick.attach(reply, "hindi-ear", "hi")
    assert "earPick" not in reply


# ---- the worker request carries the pick and the privacy flag ----------------------------------------------------


def test_the_serve_request_reaches_the_extras():
    source = (Path(__file__).resolve().parents[2] / "kernel" / "stt.py").read_text(encoding="utf-8")
    assert '"ear_pick": ear_pick.clean(req.get("ear_pick") or req.get("earPick"))' in source
    assert '"no_online_speech": (req.get("no_online_speech") or req.get("noOnlineSpeech")) is True' in source


# ---- Windows speech stays off when the main process says online speech is forbidden --------------------------------


def _model_cannot_open(monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("the model cannot open")

    monkeypatch.setattr(stt, "get_model", broken)
    monkeypatch.setattr(stt, "fast_english_model", lambda: None)
    called: list[str] = []
    monkeypatch.setattr(stt, "transcribe_windows", lambda audio: (called.append(audio), "from windows")[1])
    return called


def test_the_model_fallback_uses_windows_speech_only_when_online_speech_is_allowed(ears, monkeypatch):
    called = _model_cannot_open(monkeypatch)
    allowed = stt._transcribe_prepared("x.wav", CLIP, "base", "hi", "", None, "hi-Latn")
    assert allowed["engine"] == "windows-speech" and called == ["x.wav"]
    called.clear()
    with pytest.raises(RuntimeError):
        stt._transcribe_prepared("x.wav", CLIP, "base", "hi", "", None, "hi-Latn", extras={"no_online_speech": True})
    assert called == []

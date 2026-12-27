"""One route per final reading: the turn's language skips whisper's language guess, the Hindi ear and faster-whisper do
not both decode one turn, the owner's words reach `hotwords`, and a short English final tries the base model first.

Measured on the 4-core Linux box (worker `transcribe_file`, FRIDAY_STT_THREADS unset, 8 short English and 8 short Hindi
clips of 2.3 to 3.2 s made with Supertonic, the box shared with other jobs; the owner's PC is unverified). Before is
the route of before this change (`route_open`), after is the route of this change, run clip by clip on the same worker:

* English chosen, an English turn before it: median final 2201 ms (whisper small, language guess on) -> 622 ms (base
  model, language known; 7 of 8 clips read by it, one fell back to whisper small), word error rate 0.042 -> 0.042.
* No language chosen, English turns in a row: median 1383 -> 623 ms. Half of these clips are kept by the Hindi ear as
  Devanagari spellings of English words (word error rate 0.56 before and after: the ear's gate is unchanged here).
* Hindi clips, Hindi chosen, none chosen, or none chosen after an English turn: 327 -> 331, 309 -> 303, 309 -> 304 ms,
  word error rate 0.062 unchanged (the ear keeps them; whisper never runs).
* Token scores (mean log-probability): the base model on English clips locked to en -0.13 to -0.96, so
  ``SHORT_FINAL_POLICY`` min_logprob -0.70 sends one clip of eight ("Call mom", -0.96) to the owner's model; whisper
  small locked to en on English -0.13 to -0.57, on Hindi clips forced to en -0.53 to -1.03, which is what
  ``LOCK_MIN_LOGPROB`` -0.60 is cut from.
* Tempo, same box earlier: whisper small final 2097 ms with the language guess about 1 s of it; the Hindi ear reads a
  1.7 s clip in 194 ms and a 6.6 s clip in 441 ms.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402


def _seg(text, ns=0.02, lp=-0.2):
    return SimpleNamespace(text=text, no_speech_prob=ns, avg_logprob=lp)


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setattr(stt, "_now", lambda: 1000.0)
    stt.reset_turn_prior()
    for key, value in (("model", None), ("name", ""), ("failed", False)):
        monkeypatch.setitem(stt._fast, key, value)
    monkeypatch.setattr(stt.voice_runtime, "score_turn", lambda *a, **k: {})
    yield
    stt.reset_turn_prior()


# ---- the route table ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("language", "pref", "prior", "ear", "lock", "why"),
    [
        ("", "en-US", "", False, "en", "declared-en"),  # English chosen is honoured from the first turn
        ("en", "en", "hi", False, "en", "declared-en"),  # ... whatever the turn before it was
        ("", "en-US", "en", False, "en", "declared-en"),
        ("", "en-IN", "hi", False, "en", "declared-en"),
        ("", "en-hi", "", False, None, "declared"),  # a mixed tag is listened to open
        ("", "en-hi", "en", False, "en", "prior-en"),  # ... and locked only after an English turn
        ("", "hi-IN", "", True, "hi", "ear-first"),  # Hindi chosen: the ear first, Whisper locked to Hindi
        ("", "hi-IN", "en", True, "hi", "ear-first"),  # a declared Hindi turn is never moved by a prior
        ("", "hi-en", "en", True, None, "ear-first"),  # Hinglish in Devanagari is never locked
        ("", "auto", "", True, None, "ear-first"),
        ("", "auto", "hi", True, None, "ear-first"),
        ("", "auto", "en", True, None, "ear-first"),  # the ear still listens first and keeps Hindi from the lock
        ("", "", "en", True, None, "ear-first"),
        ("fr", "fr-FR", "", False, "fr", "declared"),
        ("hinglish", "hinglish", "en", False, None, "declared"),  # mixed speech is never forced into one language
        ("", "hi-Latn", "en", False, None, "roman"),  # the Roman Hinglish ear decides its own language
    ],
)
def test_the_route_of_one_turn(language, pref, prior, ear, lock, why):
    route = stt.route_turn(language, pref, prior)
    assert (route.ear, route.lock, route.why) == (ear, lock, why)
    assert (route.min_logprob is not None) == (lock == "en")  # every English lock has a floor to escape below
    if lock == "en":
        assert route.min_logprob == stt.LOCK_FLOORS[why]
    assert route.lane == ("en" if pref.startswith("en") else "")


def test_an_open_turn_is_locked_to_english_only_after_the_ear_kept_nothing_and_only_with_the_ear_installed(monkeypatch):
    route = stt.route_turn("", "auto", "en")
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    locked = stt.lock_after_ear(route, "en", "auto")
    assert (locked.ear, locked.lock, locked.why, locked.lane) == (False, "en", "prior-en", "en")
    assert locked.min_logprob == stt.LOCK_MIN_LOGPROB
    assert stt.lock_after_ear(route, "", "auto") is route  # no English before it
    assert stt.lock_after_ear(route, "hi", "auto") is route
    declared_hindi = stt.route_turn("", "hi-IN", "en")
    assert stt.lock_after_ear(declared_hindi, "en", "hi") is declared_hindi  # a declared Hindi turn is never locked
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: False)
    assert stt.lock_after_ear(route, "en", "auto") is route  # nothing would stand between a Hindi turn and the lock


def test_an_open_route_is_the_behaviour_of_before_this_change():
    for pref in ("en-US", "auto"):
        route = stt.route_turn("", pref, "en", open_route=True)
        assert route.lock is None and route.min_logprob is None and route.why == "open" and route.lane == ""
    assert stt.route_turn("", "auto", "en", open_route=True).ear is True
    assert stt.route_turn("", "en-US", "", open_route=True).ear is False


def test_resolve_language_locks_a_declared_language_and_never_a_mixed_one():
    assert stt.resolve_language("en-US") == "en" and stt.resolve_language("hi-IN") == "hi"
    assert stt.resolve_language("en") == "en" and stt.resolve_language("hi_IN") == "hi"
    for mixed in ("hi-Latn", "hi-Latn-IN", "hinglish", "hi-en", "en-hi", "auto", "mixed", ""):
        assert stt.resolve_language(mixed) is None, mixed
    assert stt.resolve_language("fr") == "fr"


def test_the_prior_is_the_last_strong_script_agreeing_reading_and_it_expires(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(stt, "_now", lambda: clock[0])
    assert stt.turn_prior() == ""
    stt.note_turn_language("open the calendar", "en", 0.95)
    assert stt.turn_prior() == "en"
    clock[0] += stt.PRIOR_TTL_S - 1
    assert stt.turn_prior() == "en"
    clock[0] += 2
    assert stt.turn_prior() == ""  # a stale turn says nothing about this one
    stt.note_turn_language("मौसम कैसा है", "hi", None)
    assert stt.turn_prior() == "hi"
    stt.note_turn_language("open the calendar", "en", 0.95)
    stt.note_turn_language("calendar खोलो", "hi", 0.9)  # mixed script: no prior
    assert stt.turn_prior() == ""
    stt.note_turn_language("open the calendar", "en", 0.95)
    stt.note_turn_language("open the calendar", "en", 0.55)  # a weak guess clears it
    assert stt.turn_prior() == ""
    stt.note_turn_language("open the calendar", "en", 0.95)
    stt.note_turn_language("", "en", 0.99)  # nothing heard keeps nothing
    assert stt.turn_prior() == ""


# ---- the whisper call: language, hotwords --------------------------------------------------------------------------


class _Whisper:
    """A resident model that answers by the language it is given, so a lock can be seen to help or hurt."""

    def __init__(self, by_language=None, default=None):
        self.calls: list[dict] = []
        self.by_language = by_language or {}
        self.default = default if default is not None else [_seg("open the calendar")]

    def transcribe(self, payload, **kwargs):
        self.calls.append(kwargs)
        info = SimpleNamespace(
            duration=2.0,
            language=kwargs.get("language") or "en",
            language_probability=0.97,
            duration_after_vad=2.0,
        )
        return iter(self.by_language.get(kwargs.get("language"), self.default)), info


def _wire(monkeypatch, model, fast=None):
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: model)
    monkeypatch.setattr(stt, "fast_english_model", lambda: fast)
    monkeypatch.setitem(stt._fast, "name", "base" if fast is not None else "")
    monkeypatch.setattr(stt, "_record_hearing", lambda *a, **k: None)
    monkeypatch.setattr(stt, "_counters", {"heard": 0, "dropped": {}})


def _final(language="", pref="auto", size="", extras=None, seconds=2.0, model="small"):
    samples = [0.01] * int(16000 * seconds)
    return stt._transcribe_prepared(
        "x.wav",
        samples,
        model,
        language,
        "",
        None,
        pref,
        size,
        "",
        {"durationMs": int(seconds * 1000)},
        None,
        {**(extras or {}), "turn_prior": stt.turn_prior()},  # what `_transcribe_file` hands down
    )


def _no_ear(monkeypatch):
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must not listen"))


def test_a_declared_english_turn_is_locked_from_the_first_turn_with_no_prompt(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    result = _final(pref="en-US")
    assert result["text"] == "open the calendar"
    assert [call["language"] for call in model.calls] == ["en"]
    assert "initial_prompt" not in model.calls[0]  # no Hinglish prompt on an English-locked read


def test_a_declared_english_lock_that_reads_poorly_is_heard_again_as_hindi(monkeypatch):
    model = _Whisper(by_language={"en": [_seg("a day ago", lp=-1.4)]}, default=[_seg("कल का मौसम", lp=-0.2)])
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    result = _final(pref="en-US")
    assert [call["language"] for call in model.calls][:2] == ["en", "hi"]  # Hindi said while English was chosen
    assert result["text"] == "कल का मौसम"


def test_a_declared_english_turn_after_an_english_turn_skips_the_language_guess(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    stt.note_turn_language("what time is it", "en", 0.97)
    _final(pref="en-US")
    assert [call["language"] for call in model.calls] == ["en"]


def test_a_declared_hindi_turn_is_locked_to_hindi_when_the_ear_is_absent(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _final(pref="hi-IN")
    assert [call["language"] for call in model.calls] == ["hi"]
    model.calls.clear()
    _final(pref="hi-en")
    assert [call["language"] for call in model.calls] == ["hi"]  # Hinglish is one reading, never with the language open


def _ear(monkeypatch, text, confidence):
    heard: list[str] = []

    def listen(samples):
        heard.append("ear")
        return text

    monkeypatch.setattr(stt.hindi_ear, "transcribe", listen)
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: confidence)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    return heard


def test_an_english_turn_before_makes_the_next_open_turn_skip_the_language_guess(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    heard = _ear(monkeypatch, "ओपन द कैलेंडर", -0.9)  # the ear is unsure: English
    _final(pref="auto")
    assert heard == ["ear"] and [call["language"] for call in model.calls] == ["en"]


def test_a_hindi_turn_after_an_english_one_is_read_by_the_ear_and_never_locked_to_english(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    heard = _ear(monkeypatch, "मौसम कैसा है", -0.05)
    result = _final(pref="auto")
    assert heard == ["ear"] and model.calls == [] and result["engine"] == "hindi-ear"


def test_without_the_ear_installed_an_open_turn_after_english_is_not_taken_for_english(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: None)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: False)
    _final(pref="auto")
    assert [call["language"] for call in model.calls] == ["hi"]


def test_with_no_prior_the_ear_listens_first_and_is_the_only_decode_when_it_is_sure(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: "मौसम कैसा है")
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: -0.05)
    monkeypatch.setattr(stt.hindi_ear, "tries_ear", lambda *a: True)
    result = _final(pref="auto")
    assert result["engine"] == "hindi-ear" and model.calls == []


def test_an_unsure_ear_hands_over_once_and_whisper_decodes_one_time(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: "ओपन द कैलेंडर")
    monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: -0.9)
    result = _final(pref="auto")
    assert result["engine"] == "faster-whisper" and result["text"] == "open the calendar"
    assert len(model.calls) == 1  # one decode: no second look at a turn the ear already judged


def test_a_poor_locked_read_is_heard_again_as_hindi_so_a_misjudged_turn_is_not_lost(monkeypatch):
    # The ear was unsure and the prior locked English, but the locked read scores badly: it is read again as Hindi.
    garbled = [_seg("a day ago", lp=-1.1)]
    model = _Whisper(by_language={"en": garbled}, default=[_seg("kal ka mausam", lp=-0.3)])
    _wire(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    heard = _ear(monkeypatch, "कल का मौसम", -0.9)
    result = _final(pref="auto")
    assert [call["language"] for call in model.calls] == ["en", "hi"]
    assert heard == ["ear", "ear"]  # the open route listens with the ear again, then whisper reads Hindi
    assert result["text"] == "kal ka mausam"
    assert stt.turn_prior() == ""  # the prior that misled is gone


def test_a_poor_locked_english_read_is_heard_again_without_the_lock(monkeypatch):
    model = _Whisper(by_language={"en": [_seg("a day ago", lp=-1.3)]}, default=[_seg("kal mausam", lp=-0.4)])
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    stt.note_turn_language("what time is it", "en", 0.97)
    result = _final(pref="en-US")
    assert [call["language"] for call in model.calls] == ["en", "hi"]
    assert result["text"] == "kal mausam"


def test_an_empty_locked_read_is_silence_not_a_reason_to_decode_again(monkeypatch):
    model = _Whisper(default=[])
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    stt.note_turn_language("what time is it", "en", 0.97)
    _final(pref="en-US")
    assert len(model.calls) == 1 and model.calls[0]["language"] == "en"


def _file_turn(monkeypatch, model, provisional=False, pref="en-US"):
    monkeypatch.setattr(stt, "prepare_audio", lambda path: (path, [0.01] * 32000, None, {"durationMs": 2000}))
    monkeypatch.setattr(stt, "load_audio_array", lambda path: [0.01] * 32000)
    return stt._transcribe_file("x.wav", "small", "", "", None, pref, "", "", False, None, provisional)


def test_a_finished_turn_sets_the_prior_and_the_next_turn_uses_it(monkeypatch):
    # (A mixed English-first tag: a declared English is locked from the first turn and needs no prior.)
    model = _Cue({"en": 0.97, "hi": 0.01})
    _resident(monkeypatch, model)
    _no_ear(monkeypatch)
    _file_turn(monkeypatch, model, pref="en-hi")
    assert stt.turn_prior() == "en"
    _file_turn(monkeypatch, model, pref="en-hi")
    assert [call["language"] for call in model.calls] == ["en", "en"]  # the first asked the clip, the second knew
    model.calls.clear()
    stt.reset_turn_prior()
    _file_turn(monkeypatch, model)
    assert [call["language"] for call in model.calls] == ["en"]  # English chosen: known from the first turn


def test_a_preview_neither_sets_nor_uses_the_prior(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    _file_turn(monkeypatch, model, provisional=True, pref="en-hi")
    assert stt.turn_prior() == ""
    stt.note_turn_language("what time is it", "en", 0.97)
    _file_turn(monkeypatch, model, provisional=True, pref="en-hi")
    assert model.calls[-1]["language"] == "hi"  # a partial reading does not lean on the turn before it


def test_a_direct_decode_never_reads_the_workers_prior(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    stt.note_turn_language("what time is it", "en", 0.97)
    stt._transcribe_prepared("x.wav", [0.01] * 32000, "small", "", "", None, "en-hi", "", "", {}, None, None)
    assert model.calls[0]["language"] == "hi"


# ---- the owner's words ---------------------------------------------------------------------------------------------


def test_the_owners_words_reach_whisper_next_to_the_prompt(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _final(pref="auto", extras={"hotwords": "Devendra, FRIDAY"})
    call = model.calls[0]
    assert call["hotwords"] == "Devendra, FRIDAY"
    assert call["initial_prompt"]  # the prompt stays: faster-whisper puts both in the decoder context


def test_hotwords_are_dropped_when_a_prefix_is_set_because_the_library_ignores_them():
    kwargs = {"hotwords": "Devendra", "prefix": "Open", "language": "en"}
    assert "hotwords" not in stt.guard_hotwords(kwargs)
    keep = {"hotwords": "Devendra", "language": "en"}
    assert stt.guard_hotwords(keep)["hotwords"] == "Devendra"
    assert stt.guard_hotwords({"prefix": "Open"}) == {"prefix": "Open"}


# ---- the short English final: the base model first ---------------------------------------------------------------


def test_the_short_final_policy_is_one_named_table():
    row = stt.SHORT_FINAL_POLICY["en"]
    assert row["size"] == "base" and 0 < row["max_clip_s"] <= 6 and -1.0 < row["min_logprob"] < 0
    assert 0 < row["max_no_speech"] <= 1


def test_a_short_english_final_after_english_uses_the_base_model_when_it_is_sure(monkeypatch):
    main, fast = _Whisper(), _Whisper(default=[_seg("open the calendar", lp=-0.15)])
    _wire(monkeypatch, main, fast=fast)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, None, None)
    result = _final(pref="auto")
    assert main.calls == [] and [c["language"] for c in fast.calls] == ["en"]
    assert result["text"] == "open the calendar" and result["model"] == "base"


def test_an_english_first_final_with_no_lock_needs_a_clear_english_guess_from_the_base_model(monkeypatch):
    main, fast = _Whisper(), _Cue({"en": 0.97, "hi": 0.01}, default=[_seg("open the calendar", lp=-0.15)])
    _wire(monkeypatch, main, fast=fast)
    monkeypatch.setitem(stt._fast, "model", fast)
    _no_ear(monkeypatch)
    result = _final(pref="en-hi")
    assert main.calls == [] and [c["language"] for c in fast.calls] == ["en"]
    assert result["model"] == "base"
    fast.calls.clear()
    fast.probs = {"en": 0.5, "hi": 0.4}  # not clear: the owner's model reads it as Hindi
    _final(pref="en-hi")
    assert fast.calls == [] and [c["language"] for c in main.calls] == ["hi"]
    main.calls.clear()
    fast.calls.clear()
    result = _final(pref="en-US")  # English chosen: the base model reads it locked to English
    assert main.calls == [] and [c["language"] for c in fast.calls] == ["en"] and result["model"] == "base"


@pytest.mark.parametrize(
    ("language", "probability", "locked", "sure"),
    [("hi", 0.97, False, False), ("en", 0.6, False, False), ("en", 0.97, False, True), ("hi", 0.6, True, True)],
)
def test_an_open_fast_read_stands_only_as_confident_english(language, probability, locked, sure):
    read = {"text": "x", "avgLogprob": -0.1, "language": language, "languageProbability": probability}
    assert stt.fast_read_sure(read, locked) is sure


def test_an_unsure_fast_read_is_decoded_again_by_the_owners_model(monkeypatch):
    main = _Whisper(default=[_seg("open the calendar", lp=-0.2)])
    fast = _Whisper(default=[_seg("open the colander", lp=-0.9)])
    _wire(monkeypatch, main, fast=fast)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, None, None)
    result = _final(pref="auto")
    assert len(fast.calls) == 1 and len(main.calls) == 1
    assert result["text"] == "open the calendar" and result["model"] != "base"


def test_a_fast_read_with_no_text_goes_to_the_owners_model(monkeypatch):
    main, fast = _Whisper(), _Whisper(default=[])
    _wire(monkeypatch, main, fast=fast)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, None, None)
    result = _final(pref="auto")
    assert len(main.calls) == 1 and result["text"] == "open the calendar"


def test_a_fast_model_that_fails_to_decode_rests_and_the_owners_model_answers(monkeypatch):
    class Broken:
        def transcribe(self, payload, **kwargs):
            raise RuntimeError("broken weights")

    main = _Whisper()
    _wire(monkeypatch, main, fast=Broken())
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, None, None)
    result = _final(pref="auto")
    assert result["text"] == "open the calendar" and len(main.calls) == 1
    assert stt._fast["failed"] is True


@pytest.mark.parametrize(
    ("kind", "kwargs", "prior"),
    [
        ("an owner who chose a size", {"pref": "auto", "size": "small"}, "en"),
        ("a long clip", {"pref": "auto", "seconds": 9.0}, "en"),
        ("a Hindi turn", {"pref": "hi-IN"}, "en"),
        ("an open turn with no prior", {"pref": "auto"}, ""),
        ("an owner model as small as the fast one", {"pref": "auto", "model": "base"}, "en"),
    ],
)
def test_the_fast_model_is_never_asked_outside_its_lane(monkeypatch, kind, kwargs, prior):
    main = _Whisper()
    _wire(monkeypatch, main, fast=_Whisper())
    monkeypatch.setattr(stt, "fast_english_model", lambda: pytest.fail(f"asked for {kind}"))
    _ear(monkeypatch, None, None)
    if prior:
        stt.note_turn_language("what time is it", "en", 0.97)
    _final(**kwargs)
    assert len(main.calls) >= 1


def test_the_fast_model_is_only_the_installed_one_and_never_loads_under_memory_pressure(monkeypatch, tmp_path):
    assert stt.fast_size_dir("base") is None  # nothing on disk
    folder = tmp_path / "cache" / "stt" / "base"
    folder.mkdir(parents=True)
    (folder / "config.json").write_text("{}", encoding="utf-8")
    assert stt.fast_size_dir("base") is None  # the weights are missing
    (folder / "model.bin").write_bytes(b"x")
    assert stt.fast_size_dir("base") == folder
    loads: list[str] = []
    monkeypatch.setattr(stt, "_import_whisper", lambda: lambda target, **k: loads.append(target) or object())
    monkeypatch.setattr(stt, "memory_pressure", lambda: {"level": "high", "totalMb": 8000})
    assert stt.fast_english_model() is None and loads == []
    monkeypatch.setattr(stt, "memory_pressure", lambda: {"level": "ok", "totalMb": 16000})
    first = stt.fast_english_model()
    assert first is not None and stt.fast_english_model() is first and len(loads) == 1  # opened once
    assert "base" in stt.loaded_names()
    stt.unload_models()
    assert "base" not in stt.loaded_names()


def test_a_fast_model_that_will_not_open_is_never_tried_again_in_this_worker(monkeypatch, tmp_path):
    folder = tmp_path / "cache" / "stt" / "base"
    folder.mkdir(parents=True)
    for name in ("config.json", "model.bin"):
        (folder / name).write_bytes(b"x")
    tries: list[int] = []

    def boom(*a, **k):
        tries.append(1)
        raise RuntimeError("broken weights")

    monkeypatch.setattr(stt, "_import_whisper", lambda: boom)
    monkeypatch.setattr(stt, "memory_pressure", lambda: {"level": "ok", "totalMb": 16000})
    assert stt.fast_english_model() is None and stt.fast_english_model() is None
    assert len(tries) == 1


# ---- the English gate in auto: the ear's Devanagari spelling of English goes to the English lane --------------------


def _resident(monkeypatch, model):
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt, "_model", model)  # the owner's model is already open in this worker
    monkeypatch.setattr(stt, "_model_name", "small")


class _Cue(_Whisper):
    """A resident model that also gives a language guess for the first seconds of a clip."""

    def __init__(self, probs, **kwargs):
        super().__init__(**kwargs)
        self.probs = probs
        self.cues: list[int] = []

    def detect_language(self, audio, **kwargs):
        self.cues.append(len(audio))
        best = max(self.probs, key=self.probs.get)
        return best, self.probs[best], list(self.probs.items())


def test_english_spelled_in_devanagari_is_heard_by_whisper_locked_to_english(monkeypatch):
    model = _Cue({"en": 0.99, "hi": 0.0})
    _resident(monkeypatch, model)
    heard = _ear(monkeypatch, "व्हाट टाइम इज द मीटिंग टुमारो", -0.30)  # sure enough for the ear's own floor
    result = _final(pref="auto")
    assert heard == ["ear"] and result["engine"] == "faster-whisper" and result["text"] == "open the calendar"
    assert [call["language"] for call in model.calls] == ["en"] and model.cues == []  # the text alone decided
    assert "English" in result["languageNote"]


def test_clear_hindi_is_kept_with_no_language_guess(monkeypatch):
    model = _Cue({"en": 0.99, "hi": 0.0})
    _resident(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, "आज मौसम कैसा है", -0.05)
    result = _final(pref="auto")
    assert result["engine"] == "hindi-ear" and model.calls == [] and model.cues == []


def test_an_unclear_line_asks_the_resident_model_about_the_first_two_seconds_only(monkeypatch):
    model = _Cue({"en": 0.64, "hi": 0.01})
    _resident(monkeypatch, model)
    _ear(monkeypatch, "खाओ माम", -0.23)
    result = _final(pref="auto", seconds=3.0)
    assert model.cues == [int(16000 * stt.hindi_ear.ENGLISH_GATE["cueSeconds"])]
    assert result["engine"] == "faster-whisper" and [call["language"] for call in model.calls] == ["en"]


def test_an_unclear_line_the_cue_calls_hindi_stays_the_ears(monkeypatch):
    model = _Cue({"en": 0.02, "hi": 0.9})
    _resident(monkeypatch, model)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, "खाओ माम", -0.23)
    result = _final(pref="auto")
    assert result["engine"] == "hindi-ear" and model.calls == [] and len(model.cues) == 1


def test_no_model_is_opened_for_the_cue(monkeypatch):
    model = _Whisper()  # no language guess on this one, and nothing resident
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt, "_model", None)
    monkeypatch.setattr(stt, "get_model", lambda *a, **k: pytest.fail("the cue must not open a model"))
    assert stt.ear_language_cue([0.01] * 32000) is None
    monkeypatch.setattr(stt, "_model", model)  # resident but without a language guess: no cue, no error
    assert stt.ear_language_cue([0.01] * 32000) is None


def test_an_unclear_line_with_no_cue_after_english_goes_to_the_english_lane(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt, "ear_language_cue", lambda samples: None)
    stt.note_turn_language("what time is it", "en", 0.97)
    _ear(monkeypatch, "खाओ माम", -0.23)
    result = _final(pref="auto")
    assert result["engine"] == "faster-whisper" and [call["language"] for call in model.calls] == ["en"]


def test_an_unclear_line_with_no_cue_and_no_prior_is_kept_as_today(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt, "ear_language_cue", lambda samples: None)
    _ear(monkeypatch, "खाओ माम", -0.23)
    assert _final(pref="auto")["engine"] == "hindi-ear" and model.calls == []


def test_hindi_chosen_is_never_judged_by_the_english_gate(monkeypatch):
    model = _Cue({"en": 0.99, "hi": 0.0})
    _resident(monkeypatch, model)
    _ear(monkeypatch, "व्हाट टाइम इज द मीटिंग", -0.30)
    result = _final(language="hi", pref="hi-IN")
    assert result["engine"] == "hindi-ear" and model.cues == []


def test_an_english_gate_on_the_open_route_leaves_whisper_to_guess(monkeypatch):
    route = stt.route_turn("", "auto", "", open_route=True)
    assert stt.route_after_english_gate(route) == stt.Route(False, None, "open", None, "")
    ear_first = stt.route_turn("", "auto", "")
    assert stt.route_after_english_gate(ear_first) == stt.Route(False, "en", "ear-gate-en", stt.LOCK_MIN_LOGPROB, "en")


def test_a_live_reading_in_auto_drops_english_spelled_in_devanagari_by_its_words_alone():
    english = {"text": "हाउ आर यू", "confidence": -0.10}
    unclear = {"text": "खाओ माम", "confidence": -0.23}
    hindi = {"text": "आज मौसम कैसा है", "confidence": -0.05}
    assert not stt.ear_keeps_live("auto", english, [])
    assert stt.ear_keeps_live("auto", unclear, []) and stt.ear_keeps_live("auto", hindi, [])
    assert stt.ear_keeps_live("hi", english, [])  # Hindi chosen: the owner asked for the ear
    assert not stt.ear_keeps_live("auto", {"text": "आज", "confidence": -2.0}, [])
    assert not stt.ear_keeps_live("auto", None, [])


# ---- decodes per English turn (the number that does not depend on how busy the box is) ----------------------------
# Measured on the 4-core Linux box, 8 synthetic English clips, load 4 to 8 (so every time is inflated): the median
# English final went 4795 -> 1485 ms and the decodes per clip 2.62 -> 2.25 (7 clips: ear + one base read; "Call mom"
# seven decodes, 10.8 s, -> four, 4.5 s), word error rate 0.042 unchanged, the 8 Hindi clips untouched (one ear
# decode, 0.062). Clips the ear called unsure used to go to the owner's model (3 to 7 s). The tests below pin the
# decodes each path may spend, which does not depend on how busy the box is.


class _Counted(_Cue):
    """A resident model that also writes every decode and every language guess into one shared list."""

    def __init__(self, tape, name, probs=None, **kwargs):
        super().__init__(probs or {"en": 0.99, "hi": 0.0}, **kwargs)
        self.tape, self.name = tape, name

    def transcribe(self, payload, **kwargs):
        self.tape.append(self.name)
        return super().transcribe(payload, **kwargs)

    def detect_language(self, audio, **kwargs):
        self.tape.append("cue")
        return super().detect_language(audio, **kwargs)


def _turn(monkeypatch, *, ear, fast_read=None, own_by=None, probs=None, prior="", language="", pref="auto"):
    """One auto turn with fake models; returns (decode tape, result, own model, fast model)."""
    tape: list[str] = []
    own = _Counted(tape, "own", probs, by_language=own_by or {})
    fast = _Counted(tape, "fast", probs, default=fast_read if fast_read is not None else [_seg("call mom", lp=-0.2)])
    _wire(monkeypatch, own, fast=fast)
    monkeypatch.setattr(stt, "_model", own)
    monkeypatch.setattr(stt, "_model_name", "small")
    if prior:
        stt.note_turn_language("what time is it", prior, 0.97)
    if ear is None:
        monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: None)
        monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    else:

        def listen(samples):
            tape.append("ear")
            return ear[0]

        monkeypatch.setattr(stt.hindi_ear, "transcribe", listen)
        monkeypatch.setattr(stt.hindi_ear, "last_confidence", lambda: ear[1])
        monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    result = _final(language=language, pref=pref, seconds=2.5)
    return tape, result, own, fast


def test_an_unsure_ear_in_auto_sends_a_short_clip_to_the_base_model_not_the_owners(monkeypatch):
    tape, result, own, fast = _turn(monkeypatch, ear=("सेंदर रपोर्ट रााहो", -0.45))
    assert tape == ["ear", "cue", "fast"] and fast.calls[0]["language"] == "en"
    assert result["model"] == "base" and result["text"] == "call mom" and own.calls == []


def test_an_unsure_ear_whose_base_read_is_not_sure_falls_to_the_owners_model_locked_to_english(monkeypatch):
    tape, result, own, _ = _turn(monkeypatch, ear=("सेंदर रपोर्ट", -0.45), fast_read=[_seg("sendar", lp=-1.4)])
    assert tape == ["ear", "cue", "fast", "own"] and [c["language"] for c in own.calls] == ["en"]
    assert result["model"] != "base"


@pytest.mark.parametrize("probs", [{"en": 0.05, "hi": 0.9}, {"en": 0.5, "hi": 0.4}, {"en": 0.1, "hi": 0.1}])
def test_a_hindi_or_unclear_turn_the_ear_left_is_read_locked_to_hindi_never_open(monkeypatch, probs):
    tape, _, own, fast = _turn(monkeypatch, ear=("सेंदर रपोर्ट रााहो", -0.45), probs=probs)
    assert tape == ["ear", "cue", "own"] and fast.calls == []
    assert [c["language"] for c in own.calls] == ["hi"]


def test_only_a_spoken_turn_closes_the_language(monkeypatch):
    short, long = [0.0] * 16000, [0.0] * (16000 * 40)
    auto = stt.route_turn("", "auto")
    assert stt.wants_closed_language(auto, "", "auto", "devanagari", short)
    assert not stt.wants_closed_language(auto, "", "auto", "devanagari", long)  # a recording may be in any language
    assert not stt.wants_closed_language(auto, "", "auto", "roman", short)
    assert not stt.wants_closed_language(stt.route_turn("ta", "ta-IN"), "ta", "ta-IN", "devanagari", short)
    assert not stt.wants_closed_language(stt.route_turn("", "en-US"), "", "en-US", "devanagari", short)


def test_an_unsure_ear_on_a_hindi_chosen_turn_never_goes_through_the_english_lane(monkeypatch):
    tape, _, _, _ = _turn(monkeypatch, ear=("कल का मौसम", -3.0), language="hi", pref="hi-IN")
    assert tape == ["ear", "own"]


def test_an_unsure_ear_with_no_ear_installed_keeps_the_owners_model_alone(monkeypatch):
    tape, _, _, _ = _turn(monkeypatch, ear=None)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: False)
    tape.clear()
    _final(pref="auto")
    assert tape == ["cue", "own"]


def test_an_english_gate_by_words_is_ear_then_one_locked_base_read(monkeypatch):
    tape, result, _, fast = _turn(monkeypatch, ear=("व्हाट टाइम इज द मीटिंग", -0.20))
    assert tape == ["ear", "fast"] and [c["language"] for c in fast.calls] == ["en"] and result["model"] == "base"


def test_an_unclear_line_with_nothing_before_it_still_asks_the_clip_once(monkeypatch):
    tape, _, _, _ = _turn(monkeypatch, ear=("खाओ माम", -0.23))
    assert tape == ["ear", "cue", "fast"]


def test_a_gate_english_locked_read_that_passes_the_base_gate_is_not_heard_again(monkeypatch):
    # "Call mom": the base read (-0.95) is unsure, the owner's locked read scores -0.62: poor against the old -0.60
    # floor but inside the base model's own gate, and the clip's own cue said English: it stands, no open read.
    tape, result, own, _ = _turn(
        monkeypatch,
        ear=("खाओ माम", -0.23),
        fast_read=[_seg("call mom", lp=-0.95)],
        own_by={"en": [_seg("Call mom.", lp=-0.62)]},
    )
    assert tape == ["ear", "cue", "fast", "own"]  # was ["ear", "cue", "fast", "own", "ear", "cue", "own"]
    assert [c["language"] for c in own.calls] == ["en"] and result["text"] == "Call mom."


def test_a_prior_only_english_lock_keeps_the_stricter_floor(monkeypatch):
    # An unclear cue leaves only the turn before it: the floor of today (-0.60) still sends a poor read to the open
    # route, which judges the same ear line and cue again with no second decode of either.
    tape, result, own, _ = _turn(
        monkeypatch,
        ear=("खाओ माम", -0.23),
        prior="en",
        probs={"en": 0.39, "hi": 0.26},
        fast_read=[_seg("call mom", lp=-0.95)],
        own_by={"en": [_seg("Call mom.", lp=-0.65)]},
    )
    assert tape == ["ear", "cue", "fast", "own"]  # was ["ear", "cue", "fast", "own", "ear", "cue"]
    assert [c["language"] for c in own.calls] == ["en"]
    # (no prior left and no cue on the re-read: the ear's line stands, as before this change)
    assert result["engine"] == "hindi-ear" and result["text"] == "खाओ माम"


def test_the_open_reread_after_a_poor_gate_english_read_reuses_the_ears_line_and_the_cue(monkeypatch):
    tape, result, own, _ = _turn(
        monkeypatch,
        ear=("खाओ माम", -0.23),
        fast_read=[_seg("call mom", lp=-1.2)],
        own_by={"en": [_seg("Call mom.", lp=-1.1)]},
    )
    assert tape == ["ear", "cue", "fast", "own", "own"]  # was ["ear", "cue", "fast", "own", "ear", "cue", "own"]
    # the ear's own line said English twice over: the last read keeps that lock instead of guessing
    assert [c["language"] for c in own.calls] == ["en", "en"] and result["text"] == "Call mom."


def test_the_lock_floors_are_one_named_table():
    floors = stt.LOCK_FLOORS
    assert floors["prior-en"] == stt.LOCK_MIN_LOGPROB
    assert floors["english-words"] == floors["cue-en"] == stt.SHORT_FINAL_POLICY["en"]["min_logprob"]
    assert floors["prior-en"] > floors["cue-en"]  # a clip's own evidence needs less proof than a guess
    assert stt.route_after_english_gate(stt.route_turn("", "auto", ""), "cue-en").min_logprob == floors["cue-en"]
    assert stt.route_after_english_gate(stt.route_turn("", "auto", ""), "prior-en").min_logprob == floors["prior-en"]
    assert stt.route_after_english_gate(stt.route_turn("", "auto", "")).min_logprob == stt.LOCK_MIN_LOGPROB


# ---- the card tier asks the clip's language before the Hindi ear ---------------------------------------------------
# The owner's PC (RTX 2060, large-v3-turbo on CUDA, recognition language auto) logged hindi-ear-to-whisper 16 of 19:
# every auto turn, English ones included, was read by the Hindi ear first and then thrown away by its own gate. With the
# owner's model resident on the card, one language guess on the first two seconds decides the ear before it reads.


def _card_turn(monkeypatch, *, probs, ear, own_by=None, seconds=2.5):
    monkeypatch.setattr(stt, "live_ear_outranks_english_ears", lambda: True)
    tape, _result, own, fast = _turn(monkeypatch, ear=ear, own_by=own_by, probs=probs)
    tape.clear()
    own.calls.clear()
    monkeypatch.setattr(stt, "_skips", {})
    monkeypatch.setattr(stt, "_fallbacks", {})
    result = _final(pref="auto", seconds=seconds)
    return tape, result, own, fast


def test_on_the_card_clear_english_that_the_hindi_ear_does_not_deny_is_read_once_locked_to_english(monkeypatch):
    tape, result, own, fast = _card_turn(monkeypatch, probs={"en": 0.9, "hi": 0.02}, ear=("ओपन द कैलेंडर", -0.9))
    # The ear could make no Hindi of it: no guess is asked, and the owner's model reads once with no language pass.
    assert tape == ["ear", "own"]
    assert [c["language"] for c in own.calls] == ["en"] and fast.calls == []
    assert "initial_prompt" not in own.calls[0]  # a locked English read carries no Hinglish prompt
    assert result["engine"] == "faster-whisper" and result["text"] == "open the calendar"
    assert stt._skips == {"hindi-ear-cue-en": 1} and "hindi-ear-to-whisper" not in stt._fallbacks
    assert "English" in result["languageNote"]


def test_on_the_card_clear_hindi_is_read_by_the_ear_and_the_cue_is_never_asked_twice(monkeypatch):
    tape, result, own, _ = _card_turn(monkeypatch, probs={"en": 0.02, "hi": 0.9}, ear=("खाओ माम", -0.23))
    assert tape == ["ear", "cue"] and own.calls == []  # one decode of the ear, one guess
    assert result["engine"] == "hindi-ear" and stt._skips == {}


def test_on_the_card_an_unclear_cue_keeps_the_ear_first(monkeypatch):
    tape, result, _, _ = _card_turn(monkeypatch, probs={"en": 0.4, "hi": 0.3}, ear=("मौसम कैसा है", -0.05))
    assert tape == ["ear"] and result["engine"] == "hindi-ear"  # sure Hindi: no guess is asked


def test_on_the_card_no_cue_keeps_the_ear_first(monkeypatch):
    monkeypatch.setattr(stt, "ear_language_cue", lambda samples: None)
    tape, result, _, _ = _card_turn(monkeypatch, probs={"en": 0.9, "hi": 0.0}, ear=("मौसम कैसा है", -0.05))
    assert tape == ["ear"] and result["engine"] == "hindi-ear"


def test_on_the_card_an_english_opening_on_a_hindi_turn_is_outvoted_by_the_ear(monkeypatch):
    # "Friday, abhi time kya hua hai" opens with two English words: the guess says English, the ear is sure of Hindi,
    # and the line is never read locked to English (it came out as an English sentence nobody said).
    tape, result, own, _ = _card_turn(
        monkeypatch,
        probs={"en": 0.9, "hi": 0.02},
        ear=("फ्राइडे अभी टाइम क्या हुआ है", -0.1),
        own_by={"en": [_seg("what is the time of friday", lp=-0.4)]},
    )
    assert tape == ["ear"] and result["engine"] == "hindi-ear" and own.calls == []
    assert result["text"].startswith("फ्राइडे अभी टाइम क्या हुआ है")


def test_on_the_card_a_poor_cue_locked_read_is_heard_again_with_the_ear_first(monkeypatch):
    # Hindi safety: an English-sounding opening on a turn the ear cannot vouch for reads poorly locked to English and
    # goes to the open route, where the Hindi ear listens first again.
    tape, result, own, _ = _card_turn(
        monkeypatch,
        probs={"en": 0.9, "hi": 0.02},
        ear=("कल का मौसम", -0.5),
        own_by={"en": [_seg("a day ago", lp=-1.4)]},
    )
    assert tape == ["ear", "cue", "own", "ear"] and result["engine"] == "hindi-ear"
    assert [c["language"] for c in own.calls] == ["en"]


def test_on_the_card_a_long_clip_and_a_chosen_language_keep_the_order_of_before(monkeypatch):
    tape, _, _, _ = _card_turn(monkeypatch, probs={"en": 0.9, "hi": 0.0}, ear=("मौसम कैसा है", -0.05), seconds=10.0)
    assert tape[0] == "ear"
    route = stt.route_turn("", "hi-IN", "")
    assert not stt.early_cue_wanted(route, "", "hi-IN", {}, [0.0] * 32000)


def test_on_a_processor_tier_the_ear_still_reads_first(monkeypatch):
    monkeypatch.setattr(stt, "live_ear_outranks_english_ears", lambda: False)
    tape, _, _, _ = _turn(monkeypatch, ear=("मौसम कैसा है", -0.05), probs={"en": 0.9, "hi": 0.0})
    assert tape == ["ear"]


def test_punctuation_runs_only_on_a_line_the_worker_keeps(monkeypatch):
    marks: list[str] = []
    monkeypatch.setattr(stt.hindi_ear, "punctuate", lambda text: marks.append(text) or text + "।")
    model = _Whisper()
    _wire(monkeypatch, model)
    _ear(monkeypatch, "ओपन द कैलेंडर", -0.9)  # refused by the ear's own floor
    _final(pref="auto")
    assert marks == []
    _ear(monkeypatch, "मौसम कैसा है", -0.05)
    result = _final(pref="auto")
    assert marks == ["मौसम कैसा है"] and result["text"] == "मौसम कैसा है।"


# ---- the final decode of a short clip ------------------------------------------------------------------------------


def test_a_short_final_is_one_greedy_decode_with_no_timestamp_tokens(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    _final(pref="en-US", seconds=2.0)
    assert model.calls[0]["temperature"] == 0.0 and model.calls[0]["without_timestamps"] is True
    assert model.calls[0]["beam_size"] == 1 and model.calls[0]["condition_on_previous_text"] is False


def test_a_long_clip_and_word_timings_keep_what_they_need(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    _final(pref="en-US", seconds=12.0)
    assert "temperature" not in model.calls[0] and "without_timestamps" not in model.calls[0]
    model.calls.clear()
    _final(pref="en-US", seconds=2.0, extras={"word_timestamps": True})
    assert model.calls[0]["temperature"] == 0.0 and "without_timestamps" not in model.calls[0]


def test_the_short_decode_policy_is_one_named_table():
    assert stt.short_decode_options(2.0, False) == {"temperature": 0.0, "without_timestamps": True}
    assert stt.short_decode_options(stt.SHORT_DECODE_POLICY["maxClipS"] + 0.1, False) == {}
    assert stt.short_decode_options(None, False) == {}
    # An open or Hindi read keeps its timestamp tokens: the segment boundaries carry the Hinglish rescore.
    assert stt.short_decode_options(2.0, False, keep_segments=True) == {"temperature": 0.0}


def test_an_open_short_read_keeps_its_segments_for_the_hinglish_rescore(monkeypatch):
    model = _Whisper()
    _wire(monkeypatch, model)
    _no_ear(monkeypatch)
    _final(pref="hi-Latn", seconds=2.0)  # Roman Hinglish: the Hindi ear never listens, the read is open
    assert model.calls[0]["language"] is None
    assert model.calls[0]["temperature"] == 0.0 and "without_timestamps" not in model.calls[0]


# ---- one decision per utterance (decide_route), shared by live partials and finals --------------------------------


@pytest.mark.parametrize(
    ("language", "cue", "script", "ear", "lock", "prompt", "recheck", "rescore", "why"),
    [
        ("en-IN", None, "devanagari", "whisper", "en", False, False, False, "declared-en"),
        ("en-US", {"hi": 0.9}, "devanagari", "whisper", "en", False, False, False, "declared-en"),  # the owner's word
        ("hi-IN", None, "devanagari", "hindi-ear", "hi", True, False, True, "declared-hi"),
        ("hi-Latn", None, "devanagari", "whisper", None, True, False, False, "roman"),
        ("auto", {"en": 0.9, "hi": 0.05}, "devanagari", "whisper", "en", False, False, False, "cue-en (cpu)"),
        ("auto", {"en": 0.05, "hi": 0.9}, "devanagari", "hindi-ear", None, True, False, True, "cue-hi (cpu)"),
        ("auto", {"en": 0.5, "hi": 0.4}, "devanagari", "hindi-ear", None, True, True, True, "cue-unclear (cpu)"),
        ("auto", {"en": 0.5, "hi": 0.4}, "roman", "whisper", None, True, False, False, "hinglish-lane"),
        ("auto", {"en": 0.05, "hi": 0.9}, "roman", "whisper", None, True, False, False, "cue-hi (cpu)"),
        ("auto", {"en": 0.9, "hi": 0.05}, "roman", "whisper", "en", False, False, False, "cue-en (cpu)"),
    ],
)
def test_the_decision_table(language, cue, script, ear, lock, prompt, recheck, rescore, why):
    got = stt.decide_route(language, language, cue, "cpu", script)
    assert (got.ear, got.lock, got.prompt, got.recheck, got.rescore_roman, got.why) == (
        ear,
        lock,
        prompt,
        recheck,
        rescore,
        why,
    )


def test_an_installed_hinglish_ear_takes_the_roman_lane_and_a_hard_lock_wins():
    assert stt.decide_route("auto", "auto", {"en": 0.4, "hi": 0.4}, "", "roman", hinglish_ear=True).ear == (
        "hinglish-ear"
    )
    assert stt.decide_route("hi-Latn", "hi-Latn", None, "", "devanagari", hinglish_ear=True).ear == "hinglish-ear"
    locked = stt.decide_route("auto", "auto", {"hi": 0.99}, "cuda", "roman", lock="en")
    assert (locked.ear, locked.lock, locked.prompt, locked.recheck, locked.why) == (
        "whisper",
        "en",
        False,
        False,
        "lock-en",
    )


def test_the_script_and_the_lock_are_read_from_the_request():
    assert stt.script_pref({"script": "roman"}) == "roman" and stt.script_pref({"hinglishScript": "Roman"}) == "roman"
    assert stt.script_pref({}) == "devanagari" and stt.script_pref({"script": "klingon"}) == "devanagari"
    assert stt.request_lock({"lock": "EN"}) == "en" and stt.request_lock({"lock": "fr"}) is None


def test_a_prompt_is_vocabulary_and_never_an_instruction():
    old = (
        "Hinglish mixed Hindi and English in one sentence. Examples: Chrome open karo. "
        "Current work: FRIDAY voice. Preserve filenames. Do not translate."
    )
    assert stt.vocabulary_prompt(old) == "Current work: FRIDAY voice."
    open_turn = stt.decide_route("auto", "auto", None)
    assert stt.prompt_for(open_turn, old, None) == "Current work: FRIDAY voice."
    assert stt.prompt_for(open_turn, "", None) == stt.DEFAULT_HINT
    assert "Hinglish" not in stt.DEFAULT_HINT and "Do not" not in stt.DEFAULT_HINT
    assert stt.prompt_for(stt.decide_route("en-IN", "en-IN"), old, "en") == ""  # English-locked: no prompt at all


class _CueModel:
    """A resident base model whose language guess is fixed (the cue on the processor)."""

    def __init__(self, en, hi):
        self.ranked = [("en", en), ("hi", hi)]
        self.calls = 0

    def detect_language(self, audio=None):
        self.calls += 1
        return self.ranked[0][0], self.ranked[0][1], self.ranked


def test_the_cpu_cue_is_the_resident_base_model_and_needs_no_card(monkeypatch):
    cue = _CueModel(0.92, 0.03)
    monkeypatch.setitem(stt._fast, "model", cue)
    monkeypatch.setattr(stt, "_model", None)
    assert stt.cue_model_resident() and stt.cue_tier() == "cpu"
    assert stt.ear_language_cue([0.01] * 32000) == {"en": 0.92, "hi": 0.03} and cue.calls == 1
    route = stt.route_turn("", "auto", "")
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    assert stt.early_cue_wanted(route, "", "auto", {}, [0.01] * 32000)  # no card needed any more
    monkeypatch.setitem(stt._fast, "model", None)
    assert not stt.early_cue_wanted(route, "", "auto", {}, [0.01] * 32000)  # no cue model: the ear stays first


def test_warm_ears_opens_the_cpu_cue_model_only_for_auto(monkeypatch):
    opened = []

    def fake_open():
        opened.append(1)
        stt._fast["model"] = _CueModel(0.5, 0.5)
        stt._fast["name"] = "base"
        return stt._fast["model"]

    monkeypatch.setattr(stt, "fast_english_model", fake_open)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: False)
    assert "cueModel" not in stt.warm_ears({"speech_pref": "en-IN"}) and opened == []
    assert "cueModel" not in stt.warm_ears({"speech_pref": "hi-IN"}) and opened == []
    assert stt.warm_ears({"speech_pref": "auto"})["cueModel"] == "base" and opened == [1]
    assert stt.warm_ears({"speech_pref": "auto"})["cueModel"] == "base" and opened == [1]  # resident: not again


def test_a_clear_english_cue_on_the_cpu_is_never_rechecked_to_hindi(monkeypatch):
    model = _Whisper(default=[_seg("open the calendar", lp=-0.3)])
    _wire(monkeypatch, model)
    monkeypatch.setitem(stt._fast, "model", _CueModel(0.93, 0.02))
    monkeypatch.setattr(stt, "fast_english_model", lambda: None)
    heard = _ear(monkeypatch, "ओपन द कैलेंडर", -0.4)
    result = _final(pref="auto")
    assert result["text"] == "open the calendar" and heard == ["ear"]
    assert [call["language"] for call in model.calls] == ["en"]  # locked once, no Hindi recheck
    assert "initial_prompt" not in model.calls[0]


def test_an_unclear_cue_in_the_roman_script_goes_to_the_hinglish_lane_open_with_vocabulary(monkeypatch):
    model = _Whisper(default=[_seg("chrome kholo yaar", lp=-0.5)])
    _wire(monkeypatch, model)
    monkeypatch.setitem(stt._fast, "model", _CueModel(0.45, 0.4))
    monkeypatch.setattr(stt, "fast_english_model", lambda: None)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    _no_ear(monkeypatch)
    result = _final(pref="auto", extras={"script": "roman"})
    assert result["text"] == "chrome kholo yaar"
    assert [call["language"] for call in model.calls] == [None]  # open, no forced Hindi
    assert model.calls[0].get("initial_prompt") == stt.DEFAULT_HINT


def test_a_roman_segment_is_not_rescored_to_hindi_in_the_roman_mode():
    import la2_partials

    assert la2_partials.segment_language("mujhe kal ka kaam batao", la2_partials.ROMAN_MODE) is None
    assert la2_partials.segment_language("mujhe kal ka kaam batao", "hi-en") == "hi"
    assert la2_partials.segment_language("open the calendar", la2_partials.ROMAN_MODE) == "en"
    assert la2_partials.segment_language("कल का काम", la2_partials.ROMAN_MODE) == "hi"


# ---- live partials read the same plan --------------------------------------------------------------------------


class _LiveWhisper:
    def __init__(self, text="open the calendar"):
        self.text, self.calls = text, []

    def transcribe(self, clip, **kwargs):
        self.calls.append(kwargs)
        word = SimpleNamespace(word=self.text, start=0.0, end=1.0)
        seg = SimpleNamespace(text=self.text, start=0.0, end=1.0, no_speech_prob=0.01, avg_logprob=-0.2, words=[word])
        return iter([seg]), SimpleNamespace(language=kwargs.get("language") or "en", language_probability=0.95)


def _live_wire(monkeypatch, model, cue):
    import numpy as np

    monkeypatch.setattr(stt, "load_audio_array", lambda path: np.full(32000, 0.01, dtype=np.float32))
    monkeypatch.setattr(stt, "_model", model)
    monkeypatch.setattr(stt, "_model_name", "small")
    monkeypatch.setattr(stt, "_device_name", "cpu")
    monkeypatch.setitem(stt._fast, "model", cue)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    monkeypatch.setattr(stt.hindi_ear, "transcribe_words", lambda clip: pytest.fail("the Hindi ear must not listen"))


def test_a_live_partial_follows_the_same_cue_as_its_final(monkeypatch):
    model = _LiveWhisper()
    _live_wire(monkeypatch, model, _CueModel(0.95, 0.01))
    live = stt.transcribe_live("x.wav", "", "auto", {})
    assert live["ok"] and live["engine"] == "faster-whisper"
    assert model.calls[0]["language"] == "en" and "initial_prompt" not in model.calls[0]


def test_a_live_partial_of_unclear_speech_is_read_as_hindi_never_open(monkeypatch):
    for cue in (_CueModel(0.4, 0.45), _CueModel(0.02, 0.95), None):
        model = _LiveWhisper()
        _live_wire(monkeypatch, model, cue)
        monkeypatch.setattr(stt.hindi_ear, "ready", lambda: False)  # no Hindi ear on this PC: whisper must read it
        assert stt.transcribe_live("x.wav", "", "auto", {})["ok"]
        assert model.calls[0]["language"] == "hi"
        assert model.calls[0]["initial_prompt"] == stt.DEFAULT_HINT  # the app names of an open turn stay


def test_a_live_partial_honours_a_hard_lock_and_the_declared_english(monkeypatch):
    model = _LiveWhisper()
    _live_wire(monkeypatch, model, None)
    stt.transcribe_live("x.wav", "", "auto", {"lock": "en"})
    stt.transcribe_live("x.wav", "en-IN", "en-IN", {})
    assert [c["language"] for c in model.calls] == ["en", "en"]
    assert all("initial_prompt" not in c for c in model.calls)


def test_a_live_partial_in_the_roman_script_never_reaches_the_hindi_ear(monkeypatch):
    model = _LiveWhisper("chrome kholo")
    _live_wire(monkeypatch, model, _CueModel(0.4, 0.45))
    live = stt.transcribe_live("x.wav", "", "auto", {"script": "roman"})
    assert live["ok"] and model.calls[0]["language"] is None
    assert model.calls[0]["initial_prompt"] == stt.DEFAULT_HINT


def test_a_poor_english_cue_lock_in_the_roman_script_escapes_to_the_hinglish_lane_never_the_hindi_ear(monkeypatch):
    model = _Whisper(by_language={"en": [_seg("a day ago", lp=-1.4)]}, default=[_seg("kal ka mausam", lp=-0.3)])
    _wire(monkeypatch, model)
    monkeypatch.setitem(stt._fast, "model", _CueModel(0.93, 0.02))
    monkeypatch.setattr(stt, "fast_english_model", lambda: None)
    monkeypatch.setattr(stt.hindi_ear, "ready", lambda: True)
    _no_ear(monkeypatch)  # the open escape must not hand a Roman-script turn to the Devanagari ear
    result = _final(pref="auto", extras={"script": "roman"})
    assert [call["language"] for call in model.calls][:2] == ["en", None]
    assert result["text"] == "kal ka mausam"
    assert [call["language"] for call in model.calls].count("hi") == 0  # never re-read forced to Hindi


def test_a_live_partial_asks_the_cue_once_per_utterance_head(monkeypatch):
    model = _LiveWhisper()
    cue = _CueModel(0.95, 0.01)
    _live_wire(monkeypatch, model, cue)
    for _ in range(3):
        stt.transcribe_live("x.wav", "", "auto", {})
    assert cue.calls == 1  # the same 2 s head: one guess, reused by the next partials
    assert [c["language"] for c in model.calls] == ["en", "en", "en"]
    stt.reset_turn_prior()  # a new turn: its head is guessed again
    stt.transcribe_live("x.wav", "", "auto", {})
    assert cue.calls == 2


def test_a_short_live_head_is_guessed_each_time_it_grows(monkeypatch):
    import numpy as np

    model = _LiveWhisper()
    cue = _CueModel(0.95, 0.01)
    _live_wire(monkeypatch, model, cue)
    monkeypatch.setattr(stt, "load_audio_array", lambda path: np.full(8000, 0.01, dtype=np.float32))
    stt.transcribe_live("x.wav", "", "auto", {})
    stt.transcribe_live("x.wav", "", "auto", {})
    assert cue.calls == 2  # under cueSeconds the head is not final: never cached


def test_a_clip_of_one_word_is_the_ears_and_never_reaches_the_language_guess(monkeypatch):
    # "Stop!" came back as nothing after 15 seconds of second passes, and "haan" as "how".
    model = _Whisper()
    _wire(monkeypatch, model)
    monkeypatch.setattr(stt, "ear_language_cue", lambda samples: pytest.fail("no guess on one word"))
    heard = _ear(monkeypatch, "स्टा", -0.6)
    result = _final(pref="auto")
    assert (result["text"], result["language"], result["engine"]) == ("Stop", "en", "hindi-ear")
    assert heard == ["ear"] and model.calls == []


def test_a_long_clip_an_english_choice_and_the_roman_script_do_not_ask_the_ear_for_one_word(monkeypatch):
    heard = _ear(monkeypatch, "स्टा", -0.6)
    short, long = [0.0] * 16000, [0.0] * int(16000 * 2.5)
    assert stt.short_final(short, "", "auto", {})[0] == ("Stop", "en")
    assert stt.short_final(long, "", "auto", {}) == (None, None)
    assert stt.short_final(short, "", "en-IN", {}) == (None, None)
    assert stt.short_final(short, "", "auto", {"script": "roman"}) == (None, None)
    assert heard == ["ear"]


def test_an_english_read_of_a_line_with_hindi_words_has_to_be_a_good_one(monkeypatch):
    # "we sit down and hum log sevaiyan khate hain" locked to English was "Visitor end, we eat it in the same way".
    line = "बश डाउन एंड हम लोग सेवईयाँ खाते हैं"
    probs = {"en": 0.9, "hi": 0.02}
    poor = {"en": [_seg("we eat it in the same way", lp=-0.65)]}
    tape, result, _, _ = _card_turn(monkeypatch, probs=probs, ear=(line, -0.32), own_by=poor)
    assert tape[:3] == ["ear", "cue", "own"] and result["engine"] == "hindi-ear"
    good = {"en": [_seg("we eat it in the same way", lp=-0.4)]}
    _, result, _, _ = _card_turn(monkeypatch, probs=probs, ear=(line, -0.32), own_by=good)
    assert result["engine"] == "faster-whisper"


def test_an_unsure_english_guess_on_an_order_in_hindi_words_does_not_lock_english(monkeypatch):
    # "Notepad khol do" locked to English was "Not a bad cold though."
    # The order at its end settles it before the guess is asked, and a sure guess cannot overrule it either.
    tape, result, own, _ = _card_turn(monkeypatch, probs={"en": 0.93, "hi": 0.02}, ear=("नाटपत खोल दो", -0.3))
    assert tape == ["ear"] and own.calls == [] and result["engine"] == "hindi-ear"
    # Hindi words without an order still ask it, and outvote only one that is not sure.
    line = ("नाटपत कब है क्या", -0.3)
    tape, result, own, _ = _card_turn(monkeypatch, probs={"en": 0.64, "hi": 0.2}, ear=line)
    assert tape == ["ear", "cue"] and own.calls == [] and result["engine"] == "hindi-ear"


def test_an_english_line_of_the_streaming_ear_stands_unless_the_hindi_ear_is_sure(monkeypatch):
    # "Notepad khol do" streamed as "Not a bad cold though": the ear reads Hindi words in the same audio.
    heard = _ear(monkeypatch, "नोटपैड खोल दो", -0.2)
    monkeypatch.setattr(stt, "ear_language_cue", lambda samples: {"en": 0.6, "hi": 0.2})
    clip = [0.0] * int(16000 * 2.5)
    line = {"stream_text": "Not a bad cold though"}
    result = stt._transcribe_prepared("x.wav", clip, "base", "", "", None, "auto", extras=line)
    assert result["text"].startswith("नोटपैड खोल दो") and result["engine"] == "hindi-ear" and heard == ["ear"]
    _ear(monkeypatch, "ओपन ट्रॉम प्लीज", -0.24)
    line = {"stream_text": "Open Chrome, please"}
    result = stt._transcribe_prepared("x.wav", clip, "base", "", "", None, "auto", extras=line)
    assert (result["text"], result["engine"]) == ("Open Chrome, please", "stream-ear")


def test_a_line_the_hindi_ear_cannot_place_asks_the_language_guess(monkeypatch):
    tape, _, own, _ = _card_turn(monkeypatch, probs={"en": 0.9, "hi": 0.02}, ear=("ओपन ट्रॉम प्लीज", -0.24))
    assert tape == ["ear", "cue", "own"] and [c["language"] for c in own.calls] == ["en"]

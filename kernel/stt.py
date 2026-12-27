"""FRIDAY · local speech-to-text (faster-whisper).

On-device transcriber so the desktop app never depends on Chromium's online
Web Speech service. electron/stt.cjs prefers a persistent worker:

    python kernel/stt.py --serve

JSON lines on stdin, one JSON object per line on stdout. WhisperModel is
loaded once per worker and reused for every utterance. `--audio` one-shot
mode remains for probes and tests.

Nothing is faked: when the model or the dependency is missing it says so
instead of returning empty text. The model cache lives under the selected
FRIDAY root (cache/stt). One request is still one utterance file. Partial
text is emitted on this same worker as whisper segments arrive. English
Moonshine streaming runs inside this worker only when that MIT model is
already on disk and the owner preference is English. Hindi and Hinglish
stay on faster-whisper.
"""

from __future__ import annotations

import argparse
import ctypes
import gc
import hashlib
import importlib.util
import json
import math
import os
import queue
import re
import struct
import sys
import tempfile
import threading
import time
import wave
from collections import deque
from collections.abc import Sequence
from pathlib import Path
from typing import Any, NamedTuple

# The packaged self-check and the speech worker run this file with the bundled
# embeddable Python. Its ._pth file means the script folder is not on sys.path,
# so the sibling voice_runtime module must be added explicitly.
_KERNEL_DIR = str(Path(__file__).resolve().parent)
if _KERNEL_DIR not in sys.path:
    sys.path.insert(0, _KERNEL_DIR)

import ear_pick  # noqa: E402
import glossary_learn  # noqa: E402
import gpu_budget  # noqa: E402
import hindi_ear  # noqa: E402
import own_whisper  # noqa: E402
import paths  # noqa: E402
import shruti_files  # noqa: E402
import speech_segments  # noqa: E402
import stream_ear  # noqa: E402
import voice_budget  # noqa: E402
import voice_runtime  # noqa: E402
import whisper_ears  # noqa: E402
import win_console  # noqa: E402
from la2_partials import (  # noqa: E402
    RATE,
    ROMAN_MODE,
    TurnLanguage,
    apply_rescore,
    plan_rescore,
    script_of,
    segments_from_words,
    snap_hotwords,
    turn_mode,
    with_ctc_bias,
)
from stream_commit import LocalAgreementCommitter, Word, join_words, words_from_text  # noqa: E402
from transcript_gate import (  # noqa: E402,F401 — the text gates live there; every name stays importable from here
    _FOREIGN_SCRIPT_NAMES,
    _NOISE_PHRASES,
    LIVE_NOISE_LOGPROB,
    LIVE_NOISE_NO_SPEECH,
    NOISE_PHRASE_LOGPROB,
    NOISE_PHRASE_MAX_SECONDS,
    NOISE_PHRASE_NO_SPEECH,
    apply_no_speech_policy,
    is_foreign_script,
    is_invented_noise,
    is_noise_hallucination,
    is_repetition_loop,
    live_segment_is_noise,
    short_clip_decode,
    stream_text_dropped,
    vad_evidence,
)

# Small is the best quality/latency trade-off on a normal Windows laptop and
# handles Hindi + Indian English well. int8 keeps it CPU-friendly.
DEFAULT_MODEL = os.environ.get("FRIDAY_STT_MODEL", "small")
# The prompt of an open read is example vocabulary, never instructions: Whisper does not follow an instruction, and on a
# short clip an instruction sentence ("Hinglish mixed Hindi and English ...") pulls the reading toward its own words and
# script. The owner's words reach the decoder as ``hotwords`` (and the learned glossary through ``with_glossary_hint``).
# faster-whisper feeds ``initial_prompt`` to the decoder as previous text (transcribe.py), so it acts as context, not as
# a command. Unverified on the owner's voice.
DEFAULT_HINT = "FRIDAY, Chrome, GitHub, VS Code, YouTube, WhatsApp, Gmail, Spotify, Windows, Python."
# Instruction sentences an older app prompt (src/lib/friday/voice-stt.ts sttInitialPrompt) still carries: dropped
# from every prompt, so only its vocabulary (current work, names and apps, plain words) reaches Whisper.
_INSTRUCTION_SENTENCE = re.compile(
    r"(?i)^\s*(hinglish\b|preserve\b|do not\b|don't\b|the speaker\b|mixed hindi\b|examples?:)"
)

_model = None
_model_name: str | None = None
_load_count = 0
_whisper_cls = None
_now = time.time  # one clock for idle time and load time; tests replace it
_last_used: float | None = None
_idle_limit_s = 600.0
_load_ms: dict[str, int] = {}
_fallbacks: dict[str, int] = {}
_skips: dict[str, int] = {}  # model runs a turn did not need (note_skip)
_load_stages: dict[str, Any] = {}  # the split of the last whisper load (get_model, the load op, warm_ears)
_unloads = 0
_cache_lock = threading.RLock()  # held for a whole request, so the idle watch never unloads a model mid-decode
_whisper_error: str | None = None
_device_name = "cpu"
_compute_type = "int8"
# The last time a big ear was stepped down to small on the CPU (see `open_whisper`); None while the planned ear runs.
_step_down: dict | None = None


# Tags of mixed Hindi-English speech (la2_partials.HINGLISH): never a declared single language.
HINGLISH_TAGS = frozenset({"hi-en", "en-hi", "hinglish", "mixed", "hi-latn", "hinglish-roman"})


def _declared_language(raw: str) -> str | None:
    """``en`` or ``hi`` when ``raw`` is a declared English or Hindi (``en``, ``en-IN``, ``hi``, ``hi-IN``), else None.
    Hindi in Roman letters (``hi-Latn``), Hinglish, auto and mixed are not a declared language."""
    value = (raw or "").strip().lower().replace("_", "-")
    if value in HINGLISH_TAGS or value.startswith("hi-latn-"):
        return None
    if value == "en" or value.startswith("en-"):
        return "en"
    if (value == "hi" or value.startswith("hi-")) and not (value == "hi-latn" or value.startswith("hi-latn-")):
        return "hi"
    return None


def _foreign_lock(raw: str) -> str | None:
    """The ISO code of a chosen language that is not English, Hindi or Hinglish (``fr-FR`` -> ``fr``), else None."""
    value = (raw or "").strip().lower().replace("_", "-")
    if not value or value in {"auto", "mixed"} or value.startswith("hi") or value.startswith("en"):
        return None
    iso = value[:2]
    return iso if len(iso) == 2 and iso.isalpha() else None


def resolve_language(raw: str) -> str | None:
    """The decode language a chosen language locks Whisper to: a declared English or Hindi locks ``en`` or ``hi`` (the
    owner chose it, so a turn is not guessed again and the partial and the final decode agree), any other language its
    ISO code. Auto, mixed, Hinglish and Hindi in Roman letters stay open (``None``): mixed speech is never forced into
    one language. A locked English read that scores below its floor still goes to the open route (``LOCK_FLOORS``)."""
    return _declared_language(raw) or _foreign_lock(raw)


# ---- One route per final reading ----------------------------------------------------------------------------------
# The language of a turn is decided once, from the cheapest first signal: what the owner declared, then what the
# last turn was. Whisper's own language guess is a decode of its own (about a second on the small model), so a turn
# whose language is known skips it; the Hindi ear and faster-whisper do not both decode one turn unless the ear
# itself is unsure.

PRIOR_TTL_S = 90.0  # a turn this old says nothing about the next one
PRIOR_MIN_PROBABILITY = 0.80  # whisper's own certainty needed before an English reading becomes a prior
_prior: dict[str, Any] = {"language": "", "at": None}


class Route(NamedTuple):
    ear: bool  # the Hindi ear listens first
    lock: str | None  # faster-whisper's decode language; None leaves it to detect
    why: str
    min_logprob: float | None  # a locked reading scoring below this is heard again open (None: never)
    lane: str  # the short-final policy that may read it first ("en"), or ""


# Locked-English reads scored on synthetic speech (test_stt_route.py): English clips -0.13 to -0.57, Hindi clips forced
# to English -0.53 to -1.03. The floor catches a Hindi turn that the Hindi ear was unsure of and the lock then misread.
LOCK_MIN_LOGPROB = -0.60

# A short English turn is read by the base model first; the owner's own model decodes again when that read is not
# sure. One named table; the measured times and scores are in test_stt_route.py.
SHORT_FINAL_POLICY: dict[str, dict] = {
    "en": {"size": "base", "max_clip_s": 4.0, "min_logprob": -0.70, "max_no_speech": 0.5},
}

# The decision table of an English-locked turn (data, one place). A locked read scoring below its floor is heard again
# open. The floor follows what told us the turn is English: a guess from the turn before it (``prior-en``) keeps the
# strict floor; the ear's own English words or the clip's own language guess are evidence about this clip, so the base
# model's own gate is proof enough and a read that passes it is never heard a second time.
LOCK_FLOORS: dict[str, float] = {
    "prior-en": LOCK_MIN_LOGPROB,
    "declared-en": LOCK_MIN_LOGPROB,  # English chosen: the strict floor, so Hindi said anyway is heard again open
    "english-words": SHORT_FINAL_POLICY["en"]["min_logprob"],
    "cue-en": SHORT_FINAL_POLICY["en"]["min_logprob"],
}
# The lane of an auto turn the Hindi ear listened to and could not read (English or mixed speech as Devanagari
# garbage): when the clip's own guess says English the base model reads it first, the owner's model only when that read
# is not sure; otherwise the owner's model reads it as Hindi. None sends it straight to the owner's model.
EAR_UNSURE_LANE: str | None = "en"


def route_turn(language: str, speech_pref: str, prior: str = "", open_route: bool = False) -> Route:
    """The route of one final reading (the Whisper half of ``decide_route``).

    * A declared English (``en``, ``en-IN``, ``en-US``) is locked to ``en`` from the first turn, behind the
      ``declared-en`` floor: a locked read scoring below it (Hindi spoken while English is chosen) is heard again open.
    * A declared Hindi keeps the Hindi ear in front; Whisper, when it reads, is locked to ``hi``.
    * Auto keeps the Hindi ear in front of the lock (``lock_after_ear``), so a Hindi turn that follows an English one is
      read by the ear and never mistaken for English; the clip's own language cue may send it elsewhere first.
    * ``open_route`` is the route of before: the ear for Hindi or open turns, no English or Hindi lock (the escape of a
      locked read that scored poorly)."""
    mode = hindi_ear.listen_mode(language, speech_pref)
    declared = _declared_language(speech_pref or language) if mode in {"en", "hi"} else None
    foreign = _foreign_lock(language) or (_foreign_lock(speech_pref) if mode == "other" else None)
    if open_route:
        return Route(hindi_ear.tries_ear(language, speech_pref), foreign, "open", None, "")
    if mode == "en" and (declared or prior == "en"):
        why = "declared-en" if declared else "prior-en"
        return Route(False, "en", why, LOCK_FLOORS[why], "en")
    if mode == "en":  # a mixed tag such as en-hi: listened to open, as before
        return Route(False, None, "declared", None, "en")
    if mode == "hi":
        return Route(True, declared, "ear-first", None, "")
    if mode == "auto":
        return Route(True, foreign, "ear-first", None, "")
    return Route(False, foreign, "roman" if mode == "roman" else "declared", None, "")


# ---- One decision per utterance (partials and finals alike) --------------------------------------------------------
# ``decide_route`` maps (the owner's language, the clip's language cue, the hardware tier, the Hinglish script choice)
# to one plan: which ear reads first, the Whisper lock, whether a vocabulary prompt goes with a Whisper read, whether a
# weak open guess may be read again forced to Hindi, and whether a Roman-Hindi segment may be read again as Hindi.
# ``transcribe_live`` and ``_transcribe_prepared`` both read it, so a caption and its final come from the same plan.
#
#   owner language   ear                          lock            prompt       recheck to hi        Roman rescore
#   en / en-IN       whisper                      en (floor)      none         never                n/a
#   hi / hi-IN       hindi-ear (Devanagari)       hi on whisper   vocabulary   n/a (locked)         as before
#   hi-Latn          hinglish-ear, else whisper   the ear's own   vocabulary   never                off
#   auto, cue en     whisper                      en (cue floor)  none         never                off
#   auto, cue hi     hindi-ear (hinglish-ear when the script is Roman)        never                off when Roman
#   auto, unclear    hindi-ear (Devanagari script) / hinglish lane (Roman script), open, vocabulary;
#                    recheck only below LANGUAGE_CONFIDENT and never in Roman; Roman rescore off in Roman

SCRIPTS = ("devanagari", "roman")


class Decision(NamedTuple):
    mode: str  # hindi_ear.listen_mode: en, hi, roman, auto, other
    ear: str  # who reads first: "whisper", "hindi-ear" or "hinglish-ear"
    lock: str | None  # the Whisper decode language, or None to detect
    prompt: bool  # a vocabulary prompt may go with a Whisper read (never an instruction)
    recheck: bool  # a weak open language guess may be read again forced to Hindi
    rescore_roman: bool  # a Roman-Hindi segment may be read again as Hindi (Devanagari)
    why: str


def script_pref(extras: dict | None) -> str:
    """The owner's Hinglish script (``voice.hinglishScript``, sent as ``script``): ``roman`` or ``devanagari``
    (the default: Hindi stays in Devanagari unless the owner chose Roman)."""
    raw = str((extras or {}).get("script") or (extras or {}).get("hinglishScript") or "").strip().lower()
    return "roman" if raw == "roman" else "devanagari"


def request_lock(extras: dict | None) -> str | None:
    """A hard lock a caller asks for (the hearing self-test and the loopback send ``lock: "en"``): ``en`` or ``hi``."""
    raw = str((extras or {}).get("lock") or "").strip().lower()
    return raw if raw in {"en", "hi"} else None


def decide_route(
    language: str,
    speech_pref: str,
    cue: dict | None = None,
    tier: str = "",
    script: str = "devanagari",
    lock: str | None = None,
    hinglish_ear: bool = False,
) -> Decision:
    """The one plan of an utterance (the table above). ``cue`` is the clip's language guess (``{"en": p, "hi": p}``)
    or None when none was asked; ``tier`` is "cuda", "cpu" or "" (no cue model resident; reported only);
    ``hinglish_ear`` says the Roman Hinglish ear is installed."""
    mode = hindi_ear.listen_mode(language, speech_pref)
    roman = script == "roman"
    tag = f" ({tier})" if tier else ""
    if lock in {"en", "hi"}:
        return Decision(mode, "whisper", lock, lock != "en", False, False, f"lock-{lock}")
    if mode == "en" and _declared_language(speech_pref or language):
        return Decision(mode, "whisper", "en", False, False, False, "declared-en")
    if mode == "en":  # a mixed tag such as en-hi
        return Decision(mode, "whisper", None, True, True, True, "hinglish")
    if mode == "hi":
        locked = _declared_language(speech_pref or language)  # None for a Hinglish tag such as hi-en
        return Decision(mode, "hindi-ear", locked, True, locked is None, True, "declared-hi" if locked else "hinglish")
    if mode == "roman":
        return Decision(mode, "hinglish-ear" if hinglish_ear else "whisper", None, True, False, False, "roman")
    if mode == "other":
        locked = resolve_language(speech_pref or language)
        return Decision(mode, "whisper", locked, True, locked is None, True, "declared")
    said = hindi_ear.cue_verdict(cue) if cue is not None else ""
    if said == "en":
        return Decision(mode, "whisper", "en", False, False, False, "cue-en" + tag)
    if said == "hi":
        ear = "hinglish-ear" if roman and hinglish_ear else ("whisper" if roman else "hindi-ear")
        return Decision(mode, ear, None, True, False, not roman, "cue-hi" + tag)
    if roman:
        return Decision(mode, "hinglish-ear" if hinglish_ear else "whisper", None, True, False, False, "hinglish-lane")
    return Decision(mode, "hindi-ear", None, True, True, True, ("cue-unclear" if cue is not None else "no-cue") + tag)


def choose_whisper_ear(language: str, speech_pref: str, roman_lane: bool = False) -> dict | None:
    """``whisper_ears.choose`` for this turn; ``roman_lane`` (the owner's Roman Hinglish script on an auto turn the
    cue did not call English) is passed only when set, so the choice of every other turn is the call of before."""
    ready, wants = hindi_ear.ready(), hindi_ear.wants_hindi(language, speech_pref)
    if roman_lane:
        return whisper_ears.choose(language, speech_pref, ready, wants, roman_script=True)
    return whisper_ears.choose(language, speech_pref, ready, wants)


def cue_model_resident() -> bool:
    """True when a light language-cue model is resident: the base model on the processor (opened by ``warm_ears``)
    or the owner's large model on the card. A cue then costs a few tens of ms and is asked before any ear."""
    return _fast["model"] is not None or live_ear_outranks_english_ears()


def cue_tier() -> str:
    """Where the cue would be read: "cuda" (the owner's model on the card), "cpu" (the resident base model), or ""."""
    if live_ear_outranks_english_ears():
        return "cuda"
    return "cpu" if _fast["model"] is not None else ""


def vocabulary_prompt(prompt: str) -> str:
    """A caller's prompt with every instruction sentence taken out (``_INSTRUCTION_SENTENCE``): what is left is the
    vocabulary the owner may really say (current work, names and apps, plain words)."""
    parts = re.split(r"(?<=[.!?])\s+", (prompt or "").strip())
    return " ".join(part for part in parts if part and not _INSTRUCTION_SENTENCE.match(part)).strip()


def prompt_for(decision: Decision, prompt: str, lang: str | None, english_locked: bool | None = None) -> str:
    """The ``initial_prompt`` of one Whisper read under ``decision``: nothing on an English-locked read (the owner's
    words still go as ``hotwords``), else the caller's vocabulary, else ``DEFAULT_HINT`` on an open read.
    ``english_locked`` defaults to ``lang == "en"`` (an own ear that decodes as ``en``, such as the Roman Hinglish ear,
    passes False: its prompt is vocabulary)."""
    if english_locked is None:
        english_locked = lang == "en"
    if not decision.prompt or english_locked:
        return ""
    words = vocabulary_prompt(prompt)
    if words:
        return words
    return DEFAULT_HINT if lang is None else ""


def english_final_allowed(language: str, speech_pref: str, route: Route) -> bool:
    """The English-only own ears (Ear English, Ear Quick, Moonshine) read a final only for a turn the owner declared
    English: the Hindi ear does not listen first. Hindi, Hinglish (Roman or
    Devanagari), auto, mixed and every other language never reach them (Parakeet v2 and Moonshine have no Hindi)."""
    return (
        wants_english_stream(language, speech_pref)
        and hindi_ear.listen_mode(language, speech_pref) == "en"
        and not route.ear
    )


def lock_after_ear(route: Route, prior: str, mode: str) -> Route:
    """The route of an open turn the Hindi ear listened to and kept nothing of: English after an English turn is
    locked, anything else keeps the guess. Without the ear installed nothing stands between a Hindi turn and the lock,
    so none is made."""
    if mode == "auto" and route.why == "ear-first" and prior == "en" and route.lock is None and hindi_ear.ready():
        return Route(False, "en", "prior-en", LOCK_MIN_LOGPROB, "en")
    return route


def lane_after_ear(route: Route, mode: str, unsure: bool) -> Route:
    """The route of an auto turn the Hindi ear read but was not sure of, with no language to lock: the clip's own guess
    closes the language, and English goes to the short lane (the base model) first (``EAR_UNSURE_LANE``). A turn the
    ear gave no line for at all keeps the owner's model."""
    if unsure and EAR_UNSURE_LANE and mode == "auto" and route.why == "ear-first" and route.lock is None:
        return Route(False, None, "ear-unsure", None, EAR_UNSURE_LANE)
    return route


def route_after_english_gate(route: Route, why: str = "") -> Route:
    """The route of a turn whose ear line the English gate refused (``hindi_ear.english_gate``): English, locked,
    behind the floor of what said so (``LOCK_FLOORS``; the strict one when unknown). On the open route (a locked read
    already scored poorly) whisper guesses."""
    if route.why == "open":
        return Route(False, route.lock, "open", None, "")
    return Route(False, "en", "ear-gate-en", LOCK_FLOORS.get(why, LOCK_MIN_LOGPROB), "en")


def wants_closed_language(route: Route, language: str, speech_pref: str, script: str, samples) -> bool:
    """True for a spoken turn whose language nobody named and no lock settled. Whisper left to guess read Hindi and
    Hinglish with 45.4 errors in a hundred words against 27.6 locked to Hindi (45 clips, FRIDAY's own run), so such a
    turn is never read with the language open (``closed_language``). Left as they were: a long recording (it may be in
    any language), a named third language, and the Roman script (a lock would write Devanagari)."""
    return (
        route.lock is None
        and samples is not None
        and not is_longform(len(samples) / RATE)
        and script != "roman"
        and hindi_ear.listen_mode(language, speech_pref) in {"auto", "hi", "en"}
    )


def closed_language(cue: dict | None, english: bool = False) -> str:
    """The lock of such a turn: English when its words or the clip's own guess clearly say so, else Hindi."""
    return "en" if english or hindi_ear.cue_verdict(cue) == "en" else "hi"


def ear_language_cue(samples) -> dict | None:
    """``{"en": p, "hi": p}`` from whisper's language guess on the clip's first ``cueSeconds``, read by a model that
    is already resident (the base model, which ``warm_ears`` keeps open on the processor for this cue, then the
    owner's), or None. Never opens a model, and never asks a large model on the processor (seconds per guess)."""
    model = _fast["model"] if _fast["model"] is not None else _model
    guess = getattr(model, "detect_language", None)
    if model is None or guess is None or (model is _model and is_heavy_model(_model_name) and _device_name == "cpu"):
        return None
    try:
        import numpy as np  # type: ignore

        head = np.asarray(samples, dtype=np.float32).reshape(-1)[: int(16000 * hindi_ear.ENGLISH_GATE["cueSeconds"])]
        _language, _probability, ranked = guess(audio=head)
        probs = {str(code): float(p) for code, p in ranked}
    except Exception:  # noqa: BLE001 — no cue: the prior, then the ear's line, decide
        return None
    touch()
    return {"en": probs.get("en", 0.0), "hi": probs.get("hi", 0.0)}


# The cue of the last live partial: a partial is re-read every few hundred ms over the same growing clip, and once its
# first ``cueSeconds`` are in, the guess on them cannot change. One guess per utterance, not one per partial (on the
# processor the base model's guess is an encoder pass of its own).
_live_cue: dict[str, Any] = {"key": None, "cue": None}


def live_language_cue(samples) -> dict | None:
    """``ear_language_cue`` for a live partial, asked once per utterance head: a clip whose first ``cueSeconds`` are
    complete reuses the guess of the partial before it when that head (and the cue model) is the same."""
    try:
        import numpy as np  # type: ignore

        need = int(RATE * hindi_ear.ENGLISH_GATE["cueSeconds"])
        head = np.asarray(samples, dtype=np.float32).reshape(-1)[:need]
    except Exception:  # noqa: BLE001 — no cue: the ear and the prior decide
        return None
    if head.size < need:
        return ear_language_cue(samples)  # the head is still growing: its guess is not the final one
    key = (hashlib.blake2b(head.tobytes(), digest_size=16).hexdigest(), cue_tier(), str(_fast["name"] or _model_name))
    if _live_cue["key"] == key:
        return _live_cue["cue"]
    cue = ear_language_cue(samples)
    _live_cue["key"], _live_cue["cue"] = key, cue
    return cue


def early_cue_wanted(route: Route, language: str, speech_pref: str, extras: dict | None, samples) -> bool:
    """True when an auto turn asks the clip's language BEFORE the Hindi ear reads it: the turn is ear-first with no
    lock, the ear is installed, nothing was read of this clip yet, and a light cue model is resident
    (``cue_model_resident``): the owner's large model on the card, or the base model kept on the processor for the cue
    alone. One language guess on the first seconds then costs a few tens of ms, and an ear decode of an English turn
    (thrown away by its own gate) costs far more. With no cue model resident the ear stays first, as before."""
    return (
        samples is not None
        and route.ear
        and route.why == "ear-first"
        and route.lock is None
        and hindi_ear.listen_mode(language, speech_pref) == "auto"
        and len(samples) / RATE <= SHORT_DECODE_POLICY["maxClipS"]
        and not (extras or {}).get("ear_heard")
        and hindi_ear.ready()
        and cue_model_resident()
    )


def short_final(
    samples, language: str, speech_pref: str, extras: dict | None
) -> tuple[tuple[str, str] | None, tuple[str | None, float | None] | None]:
    """A clip of about one word ("haan", "ruko", "stop", "okay"): the Hindi ear's sure short words (``hindi_ear.
    short_word``) before any language guess, as (text, language). None when the clip is longer, the owner's language is
    English or another one, the ear is not here, or it read anything else: the usual order hears the clip then. The
    second value is what the ear read, with its score, so the usual order does not decode the clip again."""
    if (
        len(samples) > SHORT_CLIP_SAMPLES
        or hindi_ear.listen_mode(language, speech_pref) not in {"hi", "auto"}
        or script_pref(extras) == "roman"  # (the ear writes Devanagari only: it never reads for that script)
        or (extras or {}).get("ear_heard")
        or not hindi_ear.ready()
    ):
        return None, None
    with hindi_ear.with_hotwords(hotword_list((extras or {}).get("hotwords"))):
        read = hindi_ear.transcribe(samples)
    if hindi_ear.last_skip():
        return None, None  # it could not open: the usual order asks and says why
    score = hindi_ear.last_confidence()
    return hindi_ear.short_word(read, score), (read, score)


SHORT_CLIP_SAMPLES = int(RATE * hindi_ear.SHORT_CLIP_SECONDS)


def note_skip(kind: str) -> None:
    """Count one model run the worker did not need (reported beside the fallbacks, never as one)."""
    _skips[kind] = _skips.get(kind, 0) + 1


# The final decode of a short clip (the usual spoken command). faster-whisper's own defaults re-decode a turn whose mean
# token log-probability is under -1.0 at temperatures 0.2 to 1.0 with sampling and keep the best failed sample (up to
# six decodes, and the kept text is a sampled guess: "i love you", "thank you"); they also decode timestamp tokens.
# Greedy at temperature 0 with no timestamp tokens is one decode; a poor read is judged by the gates and the ladder
# that already exist (the lock floor, the hearing ladder), never by sampling. Long clips keep the library's ladder
# (its compression-ratio check catches a repetition loop over many windows). Sources (fetched 2026-12-20):
# github.com/SYSTRAN/faster-whisper faster_whisper/transcribe.py (transcribe defaults and the fallback loop).
SHORT_DECODE_POLICY: dict[str, Any] = {"maxClipS": 8.0, "temperature": 0.0, "withoutTimestamps": True}


def short_decode_options(seconds: float | None, word_timestamps: bool, keep_segments: bool = False) -> dict:
    """The decode options of a short final (``SHORT_DECODE_POLICY``); nothing for a long or unknown clip. Word timings
    need the timestamp tokens, so they keep them, and so does a read whose segments may be read again in their own
    language (``keep_segments``: ``rescore_segments`` splits a Hinglish turn at its segment boundaries, and with no
    timestamp tokens the whole clip is one segment)."""
    if seconds is None or seconds > SHORT_DECODE_POLICY["maxClipS"]:
        return {}
    out: dict = {"temperature": SHORT_DECODE_POLICY["temperature"]}
    if SHORT_DECODE_POLICY["withoutTimestamps"] and not word_timestamps and not keep_segments:
        out["without_timestamps"] = True
    return out


def ear_keeps_live(mode: str, heard: dict | None, hotwords: list[str]) -> bool:
    """Whether a live ear reading stands: the ear's own score, and in auto the English gate on its words alone (a
    partial never pays for a language guess; an unclear line stays the ear's, as before the gate)."""
    if not heard or not hindi_ear.confident(mode, heard.get("confidence")):
        return False
    if mode != "auto":
        return True
    return hindi_ear.english_gate(heard.get("text"), heard.get("confidence"), hotwords)["verdict"] != "english"


def turn_prior() -> str:
    """``en`` or ``hi`` while the last strong reading is fresh, else an empty string."""
    at = _prior.get("at")
    if at is None or _now() - at > PRIOR_TTL_S:
        return ""
    return str(_prior.get("language") or "")


def reset_turn_prior() -> None:
    _prior["language"], _prior["at"] = "", None
    _live_cue["key"], _live_cue["cue"] = None, None  # (the live partials' cue belongs to one utterance)


def note_turn_language(text: str, language: str, probability: float | None) -> None:
    """Keep the language of a finished turn: Devanagari text is Hindi; Latin text is English only when whisper was
    sure. Mixed script, a weak guess or no words clear the prior, so a doubtful turn never decides the next."""
    script = script_of(text or "")
    keep = ""
    if script == "deva":
        keep = "hi"
    elif script == "latin" and (language or "").lower().startswith("en") and probability is not None:
        keep = "en" if probability >= PRIOR_MIN_PROBABILITY else ""
    _prior["language"], _prior["at"] = keep, (_now() if keep else None)


def guard_hotwords(kwargs: dict) -> dict:
    """faster-whisper ignores ``hotwords`` when a ``prefix`` is set: send neither half of a no-op."""
    if kwargs.get("prefix"):
        kwargs.pop("hotwords", None)
    return kwargs


_fast: dict[str, Any] = {"model": None, "name": "", "failed": False}


def fast_size_dir(size: str) -> Path | None:
    """The folder of a speech size whose weights are on disk (no folder is made), or None."""
    folder = paths.place("cache", "stt", size)
    try:
        if (folder / "config.json").is_file() and (folder / "model.bin").is_file():
            return folder
    except OSError:
        return None
    return None


def fast_english_model():
    """The resident base model of the short-final policy, opened once; None when it is not installed, the memory is
    tight, or it once failed to open (a broken file is never tried again in this worker)."""
    policy = SHORT_FINAL_POLICY["en"]
    if _fast["model"] is not None:
        touch()
        return _fast["model"]
    if _fast["failed"]:
        return None
    folder = fast_size_dir(policy["size"])
    cls = _import_whisper() if folder is not None else None
    if folder is None or cls is None or memory_pressure()["level"] != "ok":
        return None
    started = _now()
    try:
        spec = model_load_kwargs(policy["size"], str(folder))
        if spec["device"] != "cpu":
            return None  # a graphics card reads the owner's own model fast enough
        if not admit("fast", load_estimate_mb(policy["size"])):
            return None  # refused, not broken: it is tried again when the memory returns
        _fast["model"], _ = open_whisper(cls, spec["target"], spec)
    except Exception:  # noqa: BLE001 — the owner's model answers instead
        _fast["failed"] = True
        note_fallback("fast-model-to-owner-model")
        return None
    _fast["name"] = policy["size"]
    _load_ms[policy["size"]] = int((_now() - started) * 1000)
    touch()
    return _fast["model"]


def short_final_lane(route: Route, samples, owner_size: str, requested: str) -> bool:
    """True when this final is a short English-lane clip read on a processor, the owner did not pick a size, and the
    owner's model is bigger than the policy's."""
    policy = SHORT_FINAL_POLICY.get(route.lane)
    if policy is None or samples is None:
        return False
    if (owner_size or "").strip().lower() in OWNER_SIZES or len(samples) / RATE > policy["max_clip_s"]:
        return False
    wanted, fast = model_rank(requested), model_rank(policy["size"])
    return wanted is not None and fast is not None and wanted > fast


def fast_read_sure(read: dict, locked: bool) -> bool:
    """True when the base model's reading stands: words, a good token score, clear speech, and (when the language was
    not locked) a confident English guess."""
    policy = SHORT_FINAL_POLICY["en"]
    logprob = read.get("avgLogprob")
    probability = read.get("languageProbability")
    spoken_english = locked or (
        str(read.get("language") or "").startswith("en")
        and isinstance(probability, (int, float))
        and probability >= PRIOR_MIN_PROBABILITY
    )
    return (
        spoken_english
        and bool((read.get("text") or "").strip())
        and isinstance(logprob, (int, float))
        and logprob >= policy["min_logprob"]
        and (read.get("noSpeechProb") or 0.0) <= policy["max_no_speech"]
    )


# Total RAM from which a PC counts as a 16 GB PC (Windows reports 15.8 GB); the same figure as voice-weights.cjs.
# Below it (an 8 GB PC, the floor) the speech budget is 3 to 4 GB.
SIXTEEN_GB_TIER = 15


# The card's TOTAL video memory decides (never a free reading, never what the chat models hold); the same numbers as
# electron/voice-weights.cjs budgetFor. A card from 3.5 GB carries the brain, and up to 11 GB the brain and the window
# fill it: the ear runs on the processor there (the small one sits on a card too small for a brain). From 11 GB
# large-v3-turbo runs beside the brain at int8_float16, from 30 GB at float16.
GPU_SPEECH_SMALL_MIN_VRAM_GB = 1.2
GPU_BRAIN_MIN_VRAM_GB = 3.5
GPU_SMALL_FP16_MIN_VRAM_GB = 3.0
GPU_SPEECH_MIN_VRAM_GB = 11.0
GPU_TURBO_FP16_MIN_VRAM_GB = 30.0
# Total RAM a GPU PC needs for the turbo ear on the card (the weights sit in video memory; the load needs a little RAM).
GPU_TURBO_MIN_RAM_GB = 8.0
# Windows reports a little under the nominal memory (an 8 GB PC about 7.7 GB): the same slack as
# config/setup-thresholds.json `ramSlack`.
RAM_SLACK = 0.93
# CTranslate2 quantization table (opennmt.net/CTranslate2/quantization.html): int8 from compute capability 6.1,
# float16 and int8_float16 from 7.0; 6.1 to 6.9 run int8_float32.
CC_INT8_MIN = 6.1
CC_FP16_MIN = 7.0
# A CPU PC listens with large-v3-turbo int8 only when a measured bench (kernel/gpu_proof.py `run_cpu_bench`) says it
# runs at this real-time factor or faster on at least this many physical cores and this much RAM.
CPU_PROMOTION_MIN_RAM_GB = 24.0
CPU_PROMOTION_MIN_CORES = 8
CPU_PROMOTION_MAX_RTF = 0.5
CPU_BENCH_RECORD = "stt-cpu-bench.json"


def gpu_compute_capability() -> float | None:
    """`FRIDAY_STT_GPU_CC`: the card's CUDA compute capability, or None when the caller did not say (a modern card)."""
    try:
        value = float((os.environ.get("FRIDAY_STT_GPU_CC") or "").strip())
    except ValueError:
        return None
    return value if value > 0 else None


def cpu_promotion_ok(ram_gb: float, cores: int | None, rtf: float | None) -> bool:
    """True when a CPU PC may listen with large-v3-turbo int8: the RAM, the physical cores and a measured real-time
    factor at or below the line. Nothing is assumed: no measurement is no promotion."""
    if rtf is None or not (rtf > 0) or cores is None:
        return False
    return ram_gb >= CPU_PROMOTION_MIN_RAM_GB and cores >= CPU_PROMOTION_MIN_CORES and rtf <= CPU_PROMOTION_MAX_RTF


def cpu_bench_record(ram_gb: float) -> dict | None:
    """The bench of large-v3-turbo int8 recorded for THIS PC (`<root>/runtime/stt-cpu-bench.json`): `{rtf, cores}`
    or None. It counts only when its RAM is within 2 GB of this PC's and the PC still has that many logical
    processors."""
    try:
        rec = json.loads(paths.place("runtime", CPU_BENCH_RECORD).read_text(encoding="utf-8"))
        rtf, cores = float(rec["rtf"]), int(rec["cores"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if rec.get("model") != "large-v3-turbo" or rec.get("compute") != "int8" or not rtf > 0:
        return None
    if abs(float(rec.get("ramGb", 0)) - ram_gb) > 2 or (os.cpu_count() or 0) < cores:
        return None
    return {"rtf": rtf, "cores": cores}


def vram_total_gb() -> float | None:
    """`FRIDAY_STT_VRAM_GB`: the card's TOTAL video memory, or None when the caller did not say. The older name
    `FRIDAY_STT_VRAM_LEFT_GB` is still read (the launcher sends the card total under it)."""
    raw = (os.environ.get("FRIDAY_STT_VRAM_GB") or os.environ.get("FRIDAY_STT_VRAM_LEFT_GB") or "").strip()
    try:
        value = float(raw)
    except ValueError:
        return None
    return value if value >= 0 else None


# The ears of the large-v3 size class whose folder name holds no "large": Hinglish Pro (Apex, large-v3 size), the
# Trelis mixed-script ear and the Vaani Hindi ear. They share the float16 line of large-v3-turbo.
LARGE_EAR_NAMES = frozenset({"hinglish-ear-pro", "hinglish-ear-trelis", "hindi-vaani-ear"})


def ear_size_class(model_name: str) -> str:
    """``large`` or ``small``: the size class of a model, read from its NAME only (the last path part), never from the
    folder it sits in (a path such as ``C:\\Users\\Largent\\...`` says nothing about the model)."""
    base = re.split(r"[\\/]", (model_name or "").strip())[-1].lower()
    return "large" if base in LARGE_EAR_NAMES or "large" in base else "small"


def gpu_compute_type(
    model_name: str, vram_gb: float | None, size_class: str | None = None, cc: float | None = None
) -> str:
    """float16 on the GPU, except when the card's total video memory is tight: from 1.2 GB up to 3 GB any model, and a
    large model (large-v3-turbo, large-v3, Hinglish Pro, Trelis, Vaani) up to 30 GB, run at int8_float16 (CTranslate2
    quantises the weights and keeps float16 maths) so they fit. `size_class` (``large`` or ``small``) is the caller's
    explicit answer; without it the model's own name decides. A load that still fails retries on the CPU
    (`open_whisper`). A card below compute capability 7.0 (`cc`) runs int8_float32 (CTranslate2 converts float16
    there)."""
    if cc is not None and cc < CC_FP16_MIN:
        return "int8_float32"
    if vram_gb is None or vram_gb < GPU_SPEECH_SMALL_MIN_VRAM_GB:
        return "float16"
    large = (size_class or ear_size_class(model_name)) == "large"
    ceiling = GPU_TURBO_FP16_MIN_VRAM_GB if large else GPU_SMALL_FP16_MIN_VRAM_GB
    return "int8_float16" if vram_gb < ceiling else "float16"


# The free-video-memory guard of a CUDA ear load. Selection above stays on the card's TOTAL memory (the chat models are
# never subtracted there); this runs once, at load time, because the chat model may be holding the card right now.
CUDA_LOAD_HEADROOM_GB = 0.5
# What an ear takes on the card once loaded, by size class and compute type. Estimates from the weight sizes, not a
# measurement: the real numbers need a bench on the owner's RTX 2060 6 GB (unverified).
EAR_VRAM_GB: dict[tuple[str, str], float] = {
    ("large", "float16"): 3.2,
    ("large", "int8_float16"): 1.6,
    ("large", "int8_float32"): 1.8,
    ("small", "float16"): 0.5,
    ("small", "int8_float16"): 0.4,
    ("small", "int8_float32"): 0.5,
}


def ear_vram_gb(model_name: str, compute_type: str) -> float:
    """The video memory an ear is expected to take at a compute type (see `EAR_VRAM_GB`)."""
    return EAR_VRAM_GB.get((ear_size_class(model_name), compute_type), EAR_VRAM_GB[("large", "float16")])


def _smi_cards() -> list[tuple[int, float, float]]:
    """(index, total MiB, free MiB) of every NVIDIA card, in nvidia-smi's own (PCI bus) order; [] when unknown."""
    try:
        import subprocess  # noqa: PLC0415

        out = subprocess.run(  # noqa: S603 — a fixed argument list, no shell
            ["nvidia-smi", "--query-gpu=index,memory.total,memory.free", "--format=csv,noheader,nounits"],  # noqa: S607
            capture_output=True,
            text=True,
            timeout=4,
            check=False,
            **win_console.hidden(),
        )
    except Exception:  # noqa: BLE001 — no card or no nvidia-smi is unknown
        return []
    cards: list[tuple[int, float, float]] = []
    for line in (out.stdout or "").strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        try:
            cards.append((int(parts[0]), float(parts[1]), float(parts[2])))
        except (IndexError, ValueError):
            continue
    return cards


def _pci_order() -> bool:
    """True when CUDA numbers the cards in nvidia-smi's order (electron/stt.cjs starts the worker so)."""
    return os.environ.get("CUDA_DEVICE_ORDER", "").strip().upper() == "PCI_BUS_ID"


def _speech_card(cards: list[tuple[int, float, float]]) -> tuple[int, float, float] | None:
    """The card a speech load opens: with two or more NVIDIA cards in PCI order, the one with the most video memory
    (the card the plan sized the ear for); else the first (CUDA's own device 0)."""
    if not cards:
        return None
    if len(cards) > 1 and _pci_order():
        return max(cards, key=lambda c: c[1])
    return cards[0]


def speech_gpu_index() -> int | None:
    """The CUDA device index a speech load passes (`device_index`), or None for CUDA's own device 0: only a PC with two
    or more NVIDIA cards, numbered in PCI order, gets one, so the load and the free-memory guard read the same card."""
    cards = _smi_cards() if _pci_order() else []
    card = _speech_card(cards)
    return card[0] if card is not None and len(cards) > 1 else None


def free_vram_gb(nvml: Any = None) -> float | None:
    """FREE video memory of the card a speech load opens, in GB (`speech_gpu_index`: the first NVIDIA card, or on a PC
    with two the one with the most memory), or None when it cannot be told (then no guard applies).

    `nvml` is a pynvml-shaped module (`nvmlInit`, `nvmlDeviceGetHandleByIndex`, `nvmlDeviceGetMemoryInfo`,
    `nvmlShutdown`); a test hands in a fake. FRIDAY adds no NVML package: without one the answer is one short
    `nvidia-smi` query (the same tool the desktop and `whisper_ears.gpu_vram_gb` use). Never raises."""
    module = nvml
    if module is not None:
        try:
            module.nvmlInit()
            try:
                info = module.nvmlDeviceGetMemoryInfo(module.nvmlDeviceGetHandleByIndex(0))
                return float(info.free) / (1024**3)
            finally:
                module.nvmlShutdown()
        except Exception:  # noqa: BLE001 — an unreadable card is unknown, never an error
            return None
    try:
        card = _speech_card(_smi_cards())
        return card[2] / 1024.0 if card is not None else None
    except Exception:  # noqa: BLE001 — no card or no nvidia-smi is unknown
        return None


def cuda_load_plan(
    model_name: str, compute_type: str, free_gb: float | None, small_on_disk: bool | None = None
) -> dict:
    """Before a CUDA ear load: it needs free video memory >= the ear's size + 0.5 GB, else step down, in this order:
    the same ear at int8_float16, the smaller ear on the card, the CPU at int8. `action` is keep, compute, small or
    cpu. An unknown free reading keeps the plan (no guess).

    `small` is only planned when the small ear is on this PC (`small_on_disk`; None reads the disk through
    `small_ear_target`): the plan never names a size that is not installed, so with no small ear it goes to the CPU."""
    if free_gb is None:
        return {"action": "keep", "compute_type": compute_type, "free_gb": None, "need_gb": None}

    def fits(name: str, compute: str) -> bool:
        return free_gb >= ear_vram_gb(name, compute) + CUDA_LOAD_HEADROOM_GB

    need = round(ear_vram_gb(model_name, compute_type) + CUDA_LOAD_HEADROOM_GB, 2)
    base = {"free_gb": round(free_gb, 2), "need_gb": need}
    if fits(model_name, compute_type):
        return {"action": "keep", "compute_type": compute_type, **base}
    if compute_type == "float16" and fits(model_name, "int8_float16"):
        return {"action": "compute", "compute_type": "int8_float16", **base}
    if ear_size_class(model_name) == "large" and fits("small", "int8_float16"):
        have_small = bool(small_ear_target(model_name)) if small_on_disk is None else bool(small_on_disk)
        if have_small:
            return {"action": "small", "compute_type": "int8_float16", **base}
    return {"action": "cpu", "compute_type": "int8", **base}


def _stt_base() -> Path:
    """The speech weights folder (cache_dir without creating it)."""
    return paths.place("cache", "stt")


def small_ear_target(wanted: str) -> str:
    """What to open in place of a big ear when only the small one fits, or "" when no small ear is on this PC.

    A folder: the `small` folder beside it (only small: the card's step-down is one size, never base). A bare size:
    FRIDAY's own `cache/stt/small` folder, else the name `small` when faster-whisper's own cache under the speech
    folder holds it (the worker opens with local_files_only, so a name with no files would fail)."""
    if re.search(r"[\\/]", wanted or ""):
        sibling = Path(wanted).parent / "small"
        try:
            return str(sibling) if (sibling / "model.bin").is_file() else ""
        except OSError:
            return ""
    own = fast_size_dir("small")
    if own is not None:
        return str(own)
    try:
        snapshots = _stt_base() / "models--Systran--faster-whisper-small" / "snapshots"
        if any((snap / "model.bin").is_file() for snap in snapshots.iterdir()):
            return "small"
    except OSError:
        return ""
    return ""


def select_model(
    ram_gb: float,
    gpu: bool,
    battery: bool,
    auto: bool,
    requested: str = "small",
    vram_gb: float | None = None,
    cores: int | None = None,
    cpu_bench_rtf: float | None = None,
    cc: float | None = None,
) -> str:
    """Same thresholds as applySttTier in src/lib/friday/voice-session.ts and the live ear of
    electron/voice-weights.cjs budgetFor.

    Auto tiering changes the model only when it is requested and TOTAL RAM was
    measured. Otherwise the caller's model (small, unless set) stays. A CPU-only
    PC listens with small from 8 GB up: medium and large-v3-turbo are never
    auto-loaded on the CPU (turbo only after a measured bench, see below). A
    verified GPU on a 16 GB PC (15 GB reported or more) listens with
    large-v3-turbo when its TOTAL video memory is at least 11 GB (`vram_gb`; None
    means the caller did not say); with less it listens with small on the CPU,
    because the brain needs the card.
    large-v3 is only the owner's own pick.

    A GPU PC with a known card (`vram_gb`) needs 8 GB of RAM for turbo on the card (`GPU_TURBO_MIN_RAM_GB`); with the
    card unknown the 15 GB rule above stays. A card below compute capability 6.1 (`cc`) is not used. A CPU PC with
    24 GB of RAM and 8 physical `cores` listens with large-v3-turbo int8 only when `cpu_bench_rtf`
    (kernel/gpu_proof.py `run_cpu_bench`) is at or below 0.5 (`cpu_promotion_ok`); small stays otherwise.
    """
    name = (requested or "small").strip() or "small"
    if not auto or not (ram_gb > 0):
        return name
    tier = "small"
    if (
        gpu
        and (cc is None or cc >= CC_INT8_MIN)
        and (
            (vram_gb is None and ram_gb >= SIXTEEN_GB_TIER)
            or (
                vram_gb is not None and vram_gb >= GPU_SPEECH_MIN_VRAM_GB and ram_gb >= GPU_TURBO_MIN_RAM_GB * RAM_SLACK
            )
        )
    ):
        tier = "large-v3-turbo"
    elif not gpu and cpu_promotion_ok(ram_gb, cores, cpu_bench_rtf):
        tier = "large-v3-turbo"
    if battery and tier in {"medium", "large-v3-turbo", "large-v3"}:
        tier = "small"
    return tier


OWNER_SIZES = frozenset({"tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"})


def owner_model(size: str, requested: str) -> str:
    """An owner-chosen size wins. Auto tiering stays for the auto setting."""
    locked = (size or "").strip().lower()
    if locked in OWNER_SIZES:
        return select_model(0.0, False, False, False, locked)
    return resolve_model_name(requested)


_CUDA_DLL_HANDLES: list = []


# The pip CUDA wheels each engine loads from native code: CTranslate2 (faster-whisper) needs cuBLAS and cuDNN; the
# onnxruntime CUDA provider (Silero VAD, Smart Turn, the Hindi ear) also opens the CUDA runtime, NVRTC, nvJitLink,
# cuFFT and cuRAND. ``nvidia.cu13`` is the one folder the CUDA 13 wheels share, read when an ORT tier on CUDA 13
# installed it (absent otherwise: nothing is added).
NVIDIA_PIP_MODULES: dict[str, tuple[str, ...]] = {
    "ct2": ("nvidia.cublas", "nvidia.cudnn"),
    "ort": (
        "nvidia.cublas",
        "nvidia.cudnn",
        "nvidia.cuda_runtime",
        "nvidia.cuda_nvrtc",
        "nvidia.nvjitlink",
        "nvidia.cufft",
        "nvidia.curand",
        "nvidia.cu13",
    ),
}


def _nvidia_dirs(modules: Sequence[str]) -> list[Path]:
    """The library folders of the pip ``nvidia.*`` wheels named in ``modules`` that are installed. Never raises."""
    found: list[Path] = []
    subs = ("bin", "bin/x86_64") if os.name == "nt" else ("lib",)
    try:
        import importlib.util

        for module in modules:
            try:
                spec = importlib.util.find_spec(module)
            except (ImportError, ValueError):
                spec = None
            for location in (spec.submodule_search_locations or []) if spec else []:
                for sub in subs:
                    folder = Path(location) / sub
                    if folder.is_dir() and folder not in found:
                        found.append(folder)
    except Exception:  # noqa: BLE001 - a missing wheel only means the CPU path
        return []
    return found


def nvidia_pip_dirs() -> list[Path]:
    """Folders of the CUDA 12 libraries that pip installs (nvidia-cublas-cu12, nvidia-cudnn-cu12).

    Windows has no system cuBLAS 12 / cuDNN 9 unless the owner installed them by hand, and a CUDA 13 toolkit
    provides neither, so speech stayed on the CPU. Setup installs these two wheels on an NVIDIA PC; this finds them.
    """
    return _nvidia_dirs(NVIDIA_PIP_MODULES["ct2"])


def nvidia_ort_dirs() -> list[Path]:
    """The folders the onnxruntime CUDA provider opens: cuBLAS and cuDNN plus the CUDA runtime, NVRTC, nvJitLink,
    cuFFT and cuRAND wheels (and the shared ``nvidia/cu13`` folder of the CUDA 13 wheels when it is installed)."""
    return _nvidia_dirs(NVIDIA_PIP_MODULES["ort"])


def expose_ort_cuda_dirs() -> list[Path]:
    """Before the worker's first ``import onnxruntime`` (Silero VAD, Smart Turn, the Hindi ear): let the loader find
    the CUDA wheels the onnxruntime CUDA provider opens, so it does not fall back to the CPU for want of a DLL that
    pip installed. Only when the card is wanted (``FRIDAY_GPU``/``FRIDAY_STT_CUDA``); never raises."""
    on = {"1", "true", "yes", "on"}
    wanted = any(os.environ.get(key, "").strip().lower() in on for key in ("FRIDAY_GPU", "FRIDAY_STT_CUDA"))
    if not wanted:
        return []
    try:
        folders = nvidia_ort_dirs()
        expose_cuda_dirs(folders)
        return folders
    except Exception:  # noqa: BLE001 - the CPU provider still answers
        return []


def expose_cuda_dirs(folders: list[Path]) -> None:
    """Let the loader find those libraries: the DLL search path on Windows, PATH for the rest."""
    for folder in folders:
        text = str(folder)
        if os.name == "nt" and hasattr(os, "add_dll_directory"):
            try:
                _CUDA_DLL_HANDLES.append(os.add_dll_directory(text))
            except OSError:
                pass
        if text not in os.environ.get("PATH", "").split(os.pathsep):
            os.environ["PATH"] = text + os.pathsep + os.environ.get("PATH", "")


# The cuDNN 9 sub-libraries CTranslate2 loads on Windows beside cudnn64_9.dll (the NVIDIA cuDNN 9 split layout).
CUDNN9_WINDOWS_PARTS = ("cudnn_ops64_9.dll", "cudnn_cnn64_9.dll", "cudnn_graph64_9.dll")


def cudnn_parts_missing(folder: Path, windows: bool) -> list[str]:
    """The cuDNN 9 sub-libraries missing from ``folder`` (Windows only; the Linux wheels ship them together)."""
    if not windows:
        return []
    missing = []
    for name in CUDNN9_WINDOWS_PARTS:
        try:
            if not (folder / name).is_file():
                missing.append(name)
        except OSError:
            missing.append(name)
    return missing


def cuda_for_own_pick(size: str, auto: bool) -> bool:
    """True when the desktop gave the card to the brain (``FRIDAY_STT_CUDA=own``) and the owner himself picked a size
    only a card runs well: it opens there when there is room (``cuda_load_plan``), else on the processor."""
    own = os.environ.get("FRIDAY_STT_CUDA", "").strip().lower() == "own"
    leaf = re.split(r"[\\/]", (size or "").strip().lower())[-1]
    return own and not auto and leaf in GPU_ONLY_SIZES


def cuda_runtime_ready(own_pick: bool = False) -> bool:
    """CUDA only when the GPU flag is set (the app sets it on a usable NVIDIA card) and both CUDA 12
    libraries are visible.

    faster-whisper's GPU path needs cuBLAS for CUDA 12 and cuDNN 9 on PATH.
    A missing library stays on CPU int8. That is not a dead microphone.
    """
    gpu = os.environ.get("FRIDAY_GPU", "").strip().lower() in {"1", "true", "yes", "on"}
    asked = os.environ.get("FRIDAY_STT_CUDA", "").strip().lower() in {"1", "true", "yes", "on"}
    if not gpu and not asked and not own_pick:
        return False
    # The owner chose CPU compute, or the desktop holds models off the card (no memory, no discrete card).
    if not gpu_budget.gpu_allowed():
        return False
    names = ("cublas64_12.dll", "cudnn64_9.dll") if os.name == "nt" else ("libcublas.so.12", "libcudnn.so.9")
    # The environment as Windows holds it now (env_guard.child_env: the registry PATH folders and CUDA_PATH /
    # CUDA_PATH_V* the desktop re-read), so a CUDA install made after the kernel started is seen without a restart.
    env = _cuda_env()
    roots: list[Path] = []
    for key in ("PATH", "LD_LIBRARY_PATH"):
        for part in _env_get(env, key).split(os.pathsep):
            if part:
                roots.append(Path(part))
    for cuda in cuda_toolkit_dirs(env):
        roots.append(Path(cuda) / "bin")
        roots.append(Path(cuda) / "lib64")
    pip_dirs = nvidia_pip_dirs()
    roots.extend(pip_dirs)
    found: set[str] = set()
    cudnn_dirs: list[Path] = []
    for root in roots:
        for name in names:
            try:
                if (root / name).is_file():
                    found.add(name)
                    if name.startswith("cudnn") or name.startswith("libcudnn"):
                        cudnn_dirs.append(root)
            except OSError:
                continue
    # cuDNN 9 is split into sub-libraries that CTranslate2 opens from native code: a folder with cudnn64_9.dll but
    # without them ends the worker (no Python error to catch), so a partial install is "not ready", never a crash.
    if found and cudnn_dirs and not any(not cudnn_parts_missing(folder, os.name == "nt") for folder in cudnn_dirs):
        found.discard(names[1])
    ready = len(found) == len(names)
    if ready:
        # Folders the loader of this process cannot see yet (pip's wheels, a toolkit installed after start).
        own = {p.lower() for p in os.environ.get("PATH", "").split(os.pathsep) if p}
        unseen = [d for d in _found_dirs(roots, names) if str(d).lower() not in own and d not in pip_dirs]
        if pip_dirs or unseen:
            expose_cuda_dirs(pip_dirs + unseen if pip_dirs else unseen)
    return ready


def _env_get(env: dict, key: str) -> str:
    """A variable of ``env`` by name, any letter case (Windows spells PATH as Path)."""
    if key in env:
        return str(env[key] or "")
    lower = key.lower()
    return next((str(v or "") for k, v in env.items() if k.lower() == lower), "")


def _cuda_env() -> dict:
    """The refreshed environment (env_guard.child_env), or this process's own when it cannot be read."""
    try:
        import env_guard

        return env_guard.child_env()
    except Exception:  # noqa: BLE001 - the process environment is the old, safe answer
        return dict(os.environ)


def cuda_toolkit_dirs(env: dict | None = None) -> list[str]:
    """CUDA_PATH and each versioned CUDA_PATH_V<major>_<minor> (newest first), as the refreshed environment holds them.

    A CUDA 12 toolkit installed beside a CUDA 13 one sets only CUDA_PATH_V12_x, while CUDA_PATH names the newest.
    """
    env = _cuda_env() if env is None else env
    out: list[str] = []
    main = _env_get(env, "CUDA_PATH").strip()
    if main:
        out.append(main)
    versioned = []
    for key, value in env.items():
        match = re.fullmatch(r"CUDA_PATH_V(\d+)_(\d+)", str(key), re.IGNORECASE)
        text = str(value or "").strip()
        if match and text:
            versioned.append(((int(match.group(1)), int(match.group(2))), text))
    for _, text in sorted(versioned, reverse=True):
        if text.lower() not in {o.lower() for o in out}:
            out.append(text)
    return out


def _found_dirs(roots: list[Path], names: Sequence[str]) -> list[Path]:
    """The folders among ``roots`` that hold one of the CUDA libraries ``names``, once each, in order."""
    out: list[Path] = []
    for root in roots:
        try:
            if any((root / name).is_file() for name in names) and root not in out:
                out.append(root)
        except OSError:
            continue
    return out


def choose_stt_device(cuda_ready: bool, compute_type: str = "float16") -> dict:
    if cuda_ready:
        return {
            "device": "cuda",
            "compute_type": compute_type,
            "reason": "CUDA 12 libraries are on PATH",
        }
    return {
        "device": "cpu",
        "compute_type": "int8",
        "reason": "CPU int8 — CUDA libraries were not both present",
    }


def cpu_threads() -> int:
    """Threads for the CPU engine. CTranslate2 uses 4 unless told otherwise, which leaves most of a modern PC idle.

    `FRIDAY_STT_THREADS` sets it; otherwise the final reader's share of the one voice thread budget
    (`voice_budget`), so the reader, the speaker and the audio models never ask for more threads than the PC has.
    """
    raw = os.environ.get("FRIDAY_STT_THREADS", "").strip()
    if raw.isdigit() and 1 <= int(raw) <= 64:
        return int(raw)
    return voice_budget.steady("asr_final")


def model_load_kwargs(name: str, model_path: str | None = None, own_pick: bool = False) -> dict:
    """The worker opens a local folder. It does not download weights."""
    target = (model_path or "").strip() or (name or DEFAULT_MODEL)
    device = choose_stt_device(
        cuda_runtime_ready(own_pick) if own_pick else cuda_runtime_ready(),
        gpu_compute_type(name or target, vram_total_gb(), None, gpu_compute_capability()),
    )
    return {
        "target": target,
        "device": device["device"],
        "compute_type": device["compute_type"],
        "reason": device["reason"],
        "download_root": cache_dir(),
        "local_files_only": True,
        "cpu_threads": cpu_threads(),
    }


def needs_step_down(wanted: str) -> bool:
    """True for a big Whisper size (large-v3-turbo, large-v3) that must not run on the CPU on its own: a CPU PC listens
    with small, unless the measured bench promoted turbo (`cpu_promotion_ok`)."""
    leaf = re.split(r"[\\/]", (wanted or "").strip().lower())[-1]
    if "large" not in leaf:
        return False
    try:
        ram = float(os.environ.get("FRIDAY_RAM_GB", "") or 0)
    except ValueError:
        ram = 0.0
    bench = cpu_bench_record(ram) if ram >= CPU_PROMOTION_MIN_RAM_GB else None
    return not (bench and cpu_promotion_ok(ram, bench["cores"], bench["rtf"]))


# The sizes a processor listens with, best first: a card-only size (``GPU_ONLY_SIZES``) is never opened on the CPU
# by a plan, and a step-down picks the first of these that is on this PC.
CPU_SIZES = ("small", "base", "tiny")
GPU_ONLY_SIZES = frozenset({"medium", "large-v3-turbo", "large-v3"})


def installed_cpu_size(beside: Path | None = None) -> str:
    """The best processor size on this PC (``CPU_SIZES``): a folder ``beside`` a big one first, then FRIDAY's own
    speech folder (``cache/stt/<size>``). Returns the folder path (or "" when none is on disk). Never raises."""
    for size in CPU_SIZES:
        try:
            if beside is not None and (beside / size / "model.bin").is_file():
                return str(beside / size)
        except OSError:
            continue
    for size in CPU_SIZES:
        own = fast_size_dir(size)
        if own is not None:
            return str(own)
    return ""


def size_on_disk(size: str) -> bool:
    """True when the weights of a bare speech size are on this PC: FRIDAY's own ``cache/stt/<size>`` folder, or
    faster-whisper's own cache under the speech folder (the worker opens with local_files_only). Never raises."""
    if fast_size_dir(size) is not None:
        return True
    try:
        snapshots = _stt_base() / f"models--Systran--faster-whisper-{size}" / "snapshots"
        return any((snap / "model.bin").is_file() for snap in snapshots.iterdir())
    except OSError:
        return False


def step_down_target(wanted: str) -> str:
    """The processor ear to open in place of a big one: the `small` folder beside it when that is on disk, else the
    nearest installed processor size (``installed_cpu_size``: base or tiny beside it, then FRIDAY's own speech folder),
    the name for a bare size, and "" for a folder with no processor size on this PC (nothing to step down to offline:
    the big size opens and no step-down is recorded, so the worker never tries a size that is not on this PC)."""
    if re.search(r"[\\/]", wanted or ""):
        return installed_cpu_size(Path(wanted).parent)
    # A bare size: the first processor size whose weights are on this PC (the worker opens with local_files_only, so a
    # name with no files would fail and the big size would open on the processor), else the name small, as before.
    for size in CPU_SIZES:
        if size_on_disk(size):
            own = fast_size_dir(size)
            return str(own) if own is not None else size
    return "small"


def _open_cpu_int8(cls, wanted: str, spec: dict, step_down: bool, reason: str):
    """Open `wanted` on the CPU at int8. With `step_down`, a big Whisper size is replaced by small (a big size on the
    CPU runs slower than real time on every turn) and the step is recorded in `_step_down`, which the status reports.
    If small cannot open, the big size opens as before."""
    global _step_down
    common = {
        "device": "cpu",
        "compute_type": "int8",
        "download_root": spec["download_root"],
        "local_files_only": spec["local_files_only"],
        "cpu_threads": spec.get("cpu_threads", 0),
    }
    target = step_down_target(wanted) if step_down and needs_step_down(wanted) else ""
    if target:
        model = None
        try:
            model = cls(target, **common)
        except Exception:  # noqa: BLE001,S110 — the big size opens below, as before
            model = None
        if model is not None:
            leaf = re.split(r"[\\/]", wanted.strip())[-1]
            to = re.split(r"[\\/]", target.strip())[-1] or "small"
            _step_down = {"from": leaf, "to": to, "device": "cpu", "compute": "int8", "reason": reason}
            note_fallback("large-to-small-cpu")
            return model, "cpu"
    _step_down = None
    return cls(wanted, **common), "cpu"


def opened_model_name() -> str | None:
    """The size actually open: the step-down target when a big size was replaced by small, else the requested name."""
    if _model is not None and _step_down:
        return str(_step_down.get("to") or _model_name)
    return _model_name


def open_whisper(cls, wanted: str, spec: dict):
    """Load CUDA when the plan says so. A failed int8_float16 load retries at float16 on CUDA, and a failed CUDA load
    retries on the CPU at int8. With `spec["step_down"]` (an automatic pick) a big size that ends up on the CPU steps
    down to small (`_open_cpu_int8`); a size the owner chose keeps opening as asked."""
    global _step_down
    _step_down = None  # a record of an earlier load never outlives a new one (a CUDA load that works leaves none)
    step_down = bool(spec.get("step_down"))
    cpu_reason = "cuda-libraries-not-loaded"
    # Two NVIDIA cards: the load opens the card the free-memory guard measured (none: CUDA's own device 0).
    index = speech_gpu_index() if spec["device"] == "cuda" else None
    on_card: dict = {"device_index": index} if index is not None else {}
    if spec["device"] == "cuda":
        probe_started = _now()  # the probe is the cost here (a short nvidia-smi run); the plan itself is arithmetic
        plan = cuda_load_plan(wanted, spec["compute_type"], free_vram_gb())
        _load_stages["vramProbeMs"] = int((_now() - probe_started) * 1000)
        if plan["action"] == "compute":
            spec["compute_type"] = plan["compute_type"]
        elif plan["action"] == "small":
            target = small_ear_target(wanted)
            if target:
                leaf = re.split(r"[\\/]", wanted.strip())[-1]
                _step_down = {
                    "from": leaf,
                    "to": "small",
                    "device": "cuda",
                    "compute": plan["compute_type"],
                    "reason": "vram-low",
                }
                note_fallback("large-to-small-vram")
                wanted = target
            # No small on disk: the planned size tries the card at the lighter compute (a failed load retries on CPU).
            spec["compute_type"] = plan["compute_type"]
        elif plan["action"] == "cpu":
            spec["device"], spec["compute_type"], cpu_reason = "cpu", "int8", "vram-low"
            step_down = True
    if spec["device"] == "cuda" and spec["compute_type"] == "int8_float16":
        try:
            return cls(
                wanted,
                device="cuda",
                compute_type="int8_float16",
                download_root=spec["download_root"],
                local_files_only=spec["local_files_only"],
                **on_card,
            ), "cuda"
        except Exception:  # noqa: BLE001 — the card may not support int8_float16: float16 is the next step
            spec["compute_type"] = "float16"
    if spec["device"] == "cpu":
        return _open_cpu_int8(cls, wanted, spec, step_down, cpu_reason)
    try:
        return cls(
            wanted,
            device=spec["device"],
            compute_type=spec["compute_type"],
            download_root=spec["download_root"],
            local_files_only=spec["local_files_only"],
            **on_card,
        ), spec["device"]
    except Exception:  # noqa: BLE001 — a failed CUDA load must fall back to CPU
        return _open_cpu_int8(cls, wanted, spec, step_down, "cuda-load-failed")


def resolve_model_name(requested: str) -> str:
    """The size an automatic pick opens. The app's plan of this PC (``FRIDAY_STT_PLAN_SIZE``, electron/stt.cjs
    speechGpuEnv, from electron/voice-weights.cjs budgetFor) is the one answer when it is set: the kernel never
    derives a second size of its own. On battery a big planned size still steps down to small. Without a plan the
    tier table below stands (a worker started by an older app, a one-shot probe)."""
    auto = os.environ.get("FRIDAY_STT_TIER", "").strip().lower() == "auto"
    try:
        ram = float(os.environ.get("FRIDAY_RAM_GB", "") or 0)
    except ValueError:
        ram = 0.0
    gpu = os.environ.get("FRIDAY_GPU", "").strip().lower() in {"1", "true", "yes", "on"}
    battery = os.environ.get("FRIDAY_ON_BATTERY", "").strip().lower() in {"1", "true", "yes", "on"}
    planned = os.environ.get("FRIDAY_STT_PLAN_SIZE", "").strip().lower()
    cuda_off = os.environ.get("FRIDAY_STT_CUDA", "").strip().lower() in {"0", "false", "no", "off", "own"}
    if auto and planned in OWNER_SIZES and not (cuda_off and planned in GPU_ONLY_SIZES):
        return "small" if battery and planned in GPU_ONLY_SIZES else planned
    if auto and cuda_off and planned in GPU_ONLY_SIZES:
        # A card plan with the card off (a CPU fallback, a CUDA block): the card's size is never opened on the CPU by
        # plan. The processor's own pick stands (small, or turbo only after a measured bench), on a size this PC has.
        bench = cpu_bench_record(ram) if ram >= CPU_PROMOTION_MIN_RAM_GB else None
        pick = select_model(
            ram if ram > 0 else 8.0,
            False,
            battery,
            True,
            "small",
            None,
            cores=bench["cores"] if bench else None,
            cpu_bench_rtf=bench["rtf"] if bench else None,
        )
        if pick in GPU_ONLY_SIZES or size_on_disk(pick):
            return pick
        return next((size for size in CPU_SIZES if size_on_disk(size)), pick)
    bench = cpu_bench_record(ram) if auto and not gpu and ram >= CPU_PROMOTION_MIN_RAM_GB else None
    return select_model(
        ram,
        gpu,
        battery,
        auto,
        requested or DEFAULT_MODEL,
        vram_total_gb(),
        cores=bench["cores"] if bench else None,
        cpu_bench_rtf=bench["rtf"] if bench else None,
        cc=gpu_compute_capability(),
    )


# faster-whisper 1.2.1 skips a silent stretch longer than this when it suspects a hallucination; it needs word timings.
HALLUCINATION_SILENCE_S = 2.0
MAX_HOTWORDS_CHARS = 200


def clean_hotwords(raw) -> str:
    """The owner's own words (names, project terms) as one short line for faster-whisper's `hotwords`, or "" (off)."""
    if isinstance(raw, (list, tuple)):
        raw = ", ".join(str(item) for item in raw)
    words: list[str] = []
    seen: set[str] = set()
    for part in re.split(r"[,\n;]+", str(raw or "")):
        word = " ".join(part.split())
        if word and word.lower() not in seen:
            seen.add(word.lower())
            words.append(word)
    return ", ".join(words)[:MAX_HOTWORDS_CHARS].strip(" ,")


def hotword_list(raw) -> list[str]:
    """The owner's words as a list (the same cleaning and cap as ``clean_hotwords``)."""
    return [word for word in clean_hotwords(raw).split(", ") if word]


def snap_text(text: str, hotwords: list[str]) -> str:
    """A transcript with words close to the owner's words in their spelling (the ear that gives only text)."""
    if not hotwords or not text:
        return text
    return " ".join(w.text for w in snap_hotwords(words_from_text(text), hotwords))


def _learn_on(extras: dict | None) -> bool:
    """Learned words are used only when the owner's stored ``brain.learn.glossary`` is on (read by the kernel itself).

    A request's ``learnGlossary`` may only say no: it can never turn on what the owner turned off.
    """
    return (extras or {}).get("learnGlossary") is not False and glossary_learn.setting_on()


def ears_hotwords(extras: dict | None) -> str:
    """The owner's words first, then the words learned from his corrections; one line under the same cap."""
    owner = clean_hotwords((extras or {}).get("hotwords"))
    learned = glossary_learn.glossary_terms(_learn_on(extras))
    return clean_hotwords([owner, *learned]) if learned else owner


def with_glossary_hint(hint: str, extras: dict | None) -> str:
    """``initial_prompt`` text with the learned words appended (unchanged when off or nothing is learned)."""
    learned = glossary_learn.prompt_hint(_learn_on(extras))
    return f"{hint} {learned}".strip() if learned else hint


def decode_options(extras: dict | None, language_locked: bool) -> dict:
    """Extra faster-whisper 1.2.1 options from the owner's settings. Everything is off unless it is asked for.

    * ``hotwords``: the owner's dictionary; nothing is passed when it is empty.
    * ``multilingual``: a language guess on every segment, only when the owner turned it on and no language is locked.
    * ``hallucination_silence_threshold``: only together with word timings (``word_timestamps``), which the library
      requires; word timings are off unless the request or ``FRIDAY_STT_WORD_TIMESTAMPS`` asks for them.
    """
    extras = extras or {}
    out: dict = {}
    hot = ears_hotwords(extras)
    if hot:
        out["hotwords"] = hot
    if extras.get("multilingual") is True and not language_locked:
        out["multilingual"] = True
    env_words = os.environ.get("FRIDAY_STT_WORD_TIMESTAMPS", "").strip().lower() in {"1", "true", "yes", "on"}
    if extras.get("word_timestamps") is True or env_words:
        out["word_timestamps"] = True
        out["hallucination_silence_threshold"] = HALLUCINATION_SILENCE_S
    return out


# One utterance never runs this long; a longer (or endless) duration is cut here so a plan cannot fill memory.
MAX_PARTIAL_WINDOWS = 600


def plan_partials(duration_s: float, window_s: float = 2.0, hop_s: float = 1.0) -> list[dict]:
    """Chunk plan for this same worker. Not a second speech engine. At most ``MAX_PARTIAL_WINDOWS`` windows."""
    if not (duration_s > 0 and window_s > 0 and hop_s > 0) or not math.isfinite(duration_s):
        return []
    if duration_s <= window_s:
        return [{"start": 0.0, "end": round(float(duration_s), 3), "final": True}]
    out: list[dict] = []
    start = 0.0
    while start < duration_s - 1e-6 and len(out) < MAX_PARTIAL_WINDOWS:
        end = min(duration_s, start + window_s)
        out.append({"start": round(start, 3), "end": round(end, 3), "final": end >= duration_s - 1e-6})
        if end >= duration_s - 1e-6:
            break
        start += hop_s
    return out


def cache_dir() -> str:
    base = _stt_base()
    base.mkdir(parents=True, exist_ok=True)
    return str(base)


_emit_lock = threading.Lock()  # the reader thread answers a cancel while the main thread streams a decode


def _utf8_streams() -> None:
    """Make stdout and stderr UTF-8 with a non-throwing error handler: on Windows a console code page such as
    cp1252 would otherwise raise on a Devanagari profile or data-root path and the probe would look like a missing
    package. Streams that cannot be reconfigured (a test buffer) are left as they are."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001,S110 - a stream that cannot be reconfigured is still written to
            pass


def emit(payload: dict) -> None:
    # ASCII-escaped JSON is valid on any code page and parses to the same text (the kernel worker does the same).
    # numpy values are written as plain numbers; a reply that still cannot be written goes out as an error envelope
    # with its id, so one odd value never ends the serve loop.
    line = voice_runtime.json_line(payload)
    with _emit_lock:
        try:
            sys.stdout.write(line)
            sys.stdout.flush()
        except (OSError, ValueError):  # the app closed the pipe: the reader sees the end and the loop stops
            pass


def _install_decode_patch() -> None:
    """Keep faster-whisper's own file decoding working on PyAV 19 (see audio_decode.py). Never raises."""
    try:
        import audio_decode

        audio_decode.install_faster_whisper_patch()
    except Exception as exc:  # noqa: BLE001 — a failed patch must not stop the speech engine from loading
        print(f"stt: decode patch skipped: {type(exc).__name__}: {str(exc)[:120]}", file=sys.stderr, flush=True)


def _import_whisper():
    global _whisper_cls, _whisper_error
    if _whisper_cls is not None:
        return _whisper_cls
    if _whisper_error:
        return None
    try:
        from faster_whisper import WhisperModel  # type: ignore

        _whisper_cls = WhisperModel
        _install_decode_patch()
        return _whisper_cls
    except Exception as exc:  # noqa: BLE001 — surfaced to the UI verbatim
        _whisper_error = f"faster-whisper is not installed ({voice_runtime.scrub_text(exc, 300)})."
        return None


# --- the model cache: idle unload, memory pressure, load time ------------------------------------------------------
# A resident model costs RAM for as long as it sits there. An 8 to 16 GB CPU-only PC keeps the engine only while the
# owner is talking, never loads a bigger one while memory is short, and reports what it holds so the app can show it.

IDLE_UNLOAD_S = 600.0
IDLE_UNLOAD_MIN_S = 1.0
IDLE_UNLOAD_MAX_S = 86_400.0
IDLE_WATCH_S = 30.0
HINDI_EAR_NAME = "indicconformer-hi-int8"
# Windows reports a little under the installed size, so "16 GB" machines read 15.4 to 16.0 GiB.
LOW_MEMORY_TOTAL_MB = 16 * 1024 + 512
# Free memory below a share of the whole is pressure, kept between a floor and a ceiling so 4 GB and 64 GB PCs both
# read sensibly: high from 15% (2 to 3 GB), critical from 7% (1 to 1.5 GB).
PRESSURE_HIGH = (0.15, 2048, 3072)
PRESSURE_CRITICAL = (0.07, 1024, 1536)
# Substring order matters: "large-v3-turbo" must read as turbo before it reads as large.
_MODEL_RANKS = (("tiny", 1), ("base", 2), ("small", 3), ("medium", 4), ("turbo", 5), ("large", 6))
HEAVY_RANK = 4
USE_OPS = frozenset(
    {
        "load",
        "warm-ears",
        "transcribe",
        "flush",
        "self-test",
        "hearing-self-test",
        "ears-self-test",
        "stream-open",
        "stream-feed",
        "stream-warm",
    }
)


class MemoryStatusEx(ctypes.Structure):
    """The Windows MEMORYSTATUSEX record (64 bytes) that GlobalMemoryStatusEx fills."""

    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


def _windows_memory_mb() -> tuple[float, float] | None:
    """``(available, total)`` physical memory in MB from GlobalMemoryStatusEx, or None when the call fails."""
    if sys.platform != "win32":
        return None
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    status = MemoryStatusEx()
    status.dwLength = ctypes.sizeof(MemoryStatusEx)
    kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(MemoryStatusEx)]
    kernel32.GlobalMemoryStatusEx.restype = ctypes.c_int
    if not kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return status.ullAvailPhys / 1048576, status.ullTotalPhys / 1048576


def parse_meminfo(text: str) -> tuple[float, float] | None:
    """``(available, total)`` in MB from the text of /proc/meminfo, or None when it cannot be read."""
    kb: dict[str, float] = {}
    for line in text.splitlines():
        key, _sep, rest = line.partition(":")
        parts = rest.split()
        if parts and parts[0].isdigit():
            kb[key.strip()] = float(parts[0])
    total = kb.get("MemTotal", 0.0)
    if total <= 0:
        return None
    available = kb.get("MemAvailable")
    if available is None:
        if "MemFree" not in kb:
            return None
        available = kb["MemFree"] + kb.get("Buffers", 0.0) + kb.get("Cached", 0.0)
    return available / 1024, total / 1024


def _linux_memory_mb(path: str = "/proc/meminfo") -> tuple[float, float] | None:
    try:
        with open(path, encoding="utf-8") as handle:
            return parse_meminfo(handle.read())
    except OSError:
        return None


def read_memory_mb() -> tuple[float, float] | None:
    """The machine's ``(available, total)`` physical memory in MB: ctypes on Windows, /proc on Linux, no package."""
    if sys.platform == "win32":
        return _windows_memory_mb()
    if sys.platform.startswith("linux"):
        return _linux_memory_mb()
    return None


def _pressure_line(total_mb: float, rule: tuple[float, int, int]) -> float:
    share, floor, ceiling = rule
    return min(ceiling, max(floor, total_mb * share))


def memory_pressure(reader=None) -> dict:
    """``level`` ok, high or critical from the free memory. A machine that cannot be read is ok with ``known`` false."""
    try:
        reading = (reader or read_memory_mb)()
    except Exception:  # noqa: BLE001 — an unreadable machine never stops speech
        reading = None
    if not reading:
        return {"level": "ok", "availableMb": None, "totalMb": None, "known": False}
    available, total = float(reading[0]), float(reading[1])
    level = "ok"
    if available < _pressure_line(total, PRESSURE_CRITICAL):
        level = "critical"
    elif available < _pressure_line(total, PRESSURE_HIGH):
        level = "high"
    return {"level": level, "availableMb": int(available), "totalMb": int(total), "known": True}


def model_rank(name: str | None) -> int | None:
    """Size order of a model id or folder (tiny 1 ... large 6), or None when the name says nothing about its size."""
    leaf = re.split(r"[\\/]", (name or "").strip().lower())[-1]
    for word, rank in _MODEL_RANKS:
        if word in leaf:
            return rank
    return None


def is_heavy_model(name: str | None) -> bool:
    rank = model_rank(name)
    return rank is not None and rank >= HEAVY_RANK


def is_auto_pick(owner_size: str) -> bool:
    """True when the tier setting chose the model, not the owner's locked size."""
    if (owner_size or "").strip().lower() in OWNER_SIZES:
        return False
    return os.environ.get("FRIDAY_STT_TIER", "").strip().lower() == "auto"


def auto_flag(owner_size: str) -> dict:
    """The ``auto`` keyword for get_model, only when the tier setting picked the size (an owner's size sends none)."""
    return {"auto": True} if is_auto_pick(owner_size) else {}


def note_fallback(kind: str) -> None:
    """Count one time the worker answered with something other than what was asked for."""
    _fallbacks[kind] = _fallbacks.get(kind, 0) + 1


def touch() -> None:
    global _last_used
    _last_used = _now()


def _ear_loaded() -> bool:
    return hindi_ear.loaded()


def loaded_names() -> list[str]:
    names = [_model_name] if _model is not None and _model_name else []
    names += [str(_fast["name"])] if _fast["model"] is not None and _fast["name"] else []
    own = [ear.name for ear in _every_own_ear() if ear.loaded()]
    return names + ([HINDI_EAR_NAME] if _ear_loaded() else []) + own + stream_ear.HOST.loaded_name()


def unload_models() -> list[str]:
    """Drop every resident model and give the memory back. Returns what was open."""
    global _model, _model_name, _unloads, _step_down
    names = loaded_names()
    _model, _model_name, _step_down = None, None, None
    _fast["model"], _fast["name"] = None, ""
    hindi_ear.unload()
    for ear in _every_own_ear():
        ear.unload()
    stream_ear.HOST.unload()
    if names:
        _unloads += 1
        gc.collect()
    return names


def idle_seconds() -> float | None:
    """Seconds since a model was last used; None while nothing is loaded."""
    if _last_used is None or not loaded_names():
        return None
    return max(0.0, _now() - _last_used)


def unload_idle() -> list[str]:
    """Unload the models when they have sat unused for the idle time (0 turns this off)."""
    idle = idle_seconds()
    if idle is None or _idle_limit_s <= 0 or idle < _idle_limit_s:
        return []
    return unload_models()


def configure_idle(req: dict) -> None:
    """A request may set the idle time in seconds: 0 turns the unload off, other values stay within the limits."""
    raw = req.get("idleUnloadSec", req.get("idle_unload_sec"))
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw < 0:
        return
    try:
        if not math.isfinite(raw):
            return
        seconds = float(raw)
    except OverflowError:
        # An integer past the float range (10**400) is "as long as allowed", never an exception in the request loop.
        seconds = IDLE_UNLOAD_MAX_S
    global _idle_limit_s
    _idle_limit_s = 0.0 if raw == 0 else min(IDLE_UNLOAD_MAX_S, max(IDLE_UNLOAD_MIN_S, seconds))


def start_idle_watch(interval_s: float = IDLE_WATCH_S, stop: threading.Event | None = None) -> threading.Thread:
    """A daemon thread that unloads idle models between requests, so memory returns while the owner is silent."""
    halt = stop or threading.Event()

    def watch() -> None:
        while not halt.wait(interval_s):
            try:
                with _cache_lock:
                    unload_idle()
            except Exception as error:  # one failed tick must not end idle unloading for the rest of the session
                print(f"stt idle watch: {error}", file=sys.stderr, flush=True)

    thread = threading.Thread(target=watch, name="stt-idle-watch", daemon=True)
    thread.start()
    return thread


def cache_status() -> dict:
    """What the worker holds and how it got there: loaded models, load times, idle time, fallbacks and memory."""
    idle = idle_seconds()
    loaded = [
        {
            "name": name,
            "engine": "hindi-ear" if name == HINDI_EAR_NAME else _own_engine(name),
            "loadMs": _load_ms.get(name),
        }
        for name in loaded_names()
    ]
    return {
        "loadedModels": loaded,
        "loadMs": dict(_load_ms),
        "idleSec": None if idle is None else round(idle, 1),
        "lastUsed": _last_used if loaded else None,
        "idleUnloadSec": int(_idle_limit_s),
        "unloadCount": _unloads,
        "fallbacks": {"total": sum(_fallbacks.values()), "byKind": dict(_fallbacks)},
        "skips": {"total": sum(_skips.values()), "byKind": dict(_skips)},
        "loadStages": dict(_load_stages),
        "memory": memory_pressure(),
        "admit": _last_admit,
    }


# --- one admission before every model load -------------------------------------------------------------------------
# Every load (the owner's model, the resident base, the Hindi ear, the stream engine, the punctuation and speaker
# models) asks ``admit`` first. A load that would leave less free memory than the critical line first drops resident
# models in this order, re-reading the machine after each; a load that still would not fit is refused (the owner's
# own model is required: it drops the others and loads anyway). Each drop and refusal is a counted fallback.
EVICT_ORDER = ("stream", "fast", "whisper", "hinglish-pro-ear", "english-ear", "quick-ear", "swift-ear", "hindi-ear")
_ADMIT_SLOT = {"speaker": "stream", "punct": "hindi-ear"}  # a load never drops the slot it belongs to
_WHISPER_LOAD_MB = {1: 150.0, 2: 300.0, 3: 700.0, 4: 1700.0, 5: 1800.0, 6: 3300.0}  # rough int8 resident sizes
_last_admit: dict | None = None


def load_estimate_mb(name: str | None) -> float:
    """The rough resident size of a whisper model by its size word; an own folder by its file, any other as small."""
    known = _WHISPER_LOAD_MB.get(model_rank(name) or 0)
    return known or own_whisper.size_mb(name or "") * 1.2 or 700.0


def _resident_mb(kind: str) -> float:
    if kind == "stream":
        return stream_ear.HOST.resident_mb()
    if kind == "fast":
        return load_estimate_mb(str(_fast["name"])) if _fast["model"] is not None else 0.0
    if kind == "whisper":
        return load_estimate_mb(_model_name) if _model is not None else 0.0
    own = _own_ear_of(kind)
    if own is not None:
        return float(own.load_mb) if own.loaded() else 0.0
    return hindi_ear.LOAD_MB if hindi_ear.loaded() else 0.0


def _evict(kind: str) -> bool:
    global _model, _model_name, _step_down
    if kind == "stream":
        return bool(stream_ear.HOST.unload_idle_engine())
    if kind == "fast":
        _fast["model"], _fast["name"] = None, ""
    elif kind == "whisper":
        _model, _model_name, _step_down = None, None, None
    elif (own := _own_ear_of(kind)) is not None:
        return own.unload()
    else:
        return hindi_ear.unload()
    return True


def governed() -> bool:
    """True when the app's resource governor leased this worker's memory (``FRIDAY_GOVERNED=1``, set by the app)."""
    return os.environ.get("FRIDAY_GOVERNED", "").strip() == "1"


def admit(kind: str, est_mb: float, required: bool = False) -> bool:
    """True when a load of about ``est_mb`` MB may open now (see the comment above). Never raises.

    Under the app's governor (``governed()``) the plan and the lease already decided that this model fits this PC, so
    its size is not counted again: this check is only the live guard, and drops or refuses a load only when free
    memory is already at the critical line."""
    global _last_admit
    if governed():
        est_mb = 0.0
    pressure = memory_pressure()
    available, total = pressure.get("availableMb"), pressure.get("totalMb")
    record: dict[str, Any] = {
        "kind": kind,
        "estMb": int(est_mb),
        "governed": governed(),
        "level": pressure.get("level"),
        "evicted": [],
    }
    _last_admit = record
    if not pressure.get("known", True) or available is None or total is None:
        record["verdict"] = "unknown"  # a machine that cannot be read never stops speech
        return True
    line = _pressure_line(float(total), PRESSURE_CRITICAL)
    slot = _ADMIT_SLOT.get(kind, kind)
    order = [k for k in EVICT_ORDER if k != slot]
    fits = float(available) - est_mb >= line
    # Dropping the base, owner or Hindi model is only safe while no decode reads it: the request loop holds
    # ``_cache_lock`` for a whole request. A caller on another thread (the stream-warm) never waits for it: busy
    # means only the idle stream engine may go (it closes only when no stream is live), so the load is refused
    # (a counted fallback, ``low-memory`` to the caller) rather than pulling a model from under a decode.
    locked = False if fits else _cache_lock.acquire(blocking=False)
    try:
        if not fits and not locked:
            order = [k for k in order if k == "stream"]
            record["lockBusy"] = True
        gain = 0.0 if fits else sum(_resident_mb(k) for k in order)
        if not fits and (required or float(available) + gain - est_mb >= line):
            for victim in order:
                if _resident_mb(victim) <= 0 or not _evict(victim):
                    continue
                record["evicted"].append(victim)
                note_fallback(f"evicted-{victim}")
                gc.collect()
                again = memory_pressure().get("availableMb")
                if again is None:
                    break
                available = again
                if float(available) - est_mb >= line:
                    fits = True
                    break
    finally:
        if locked:
            _cache_lock.release()
    record["availableMb"] = available
    if fits:
        record["verdict"] = "load"
        return True
    if required:
        record["verdict"] = "over-line"
        return True
    record["verdict"] = "refused"
    note_fallback(f"admit-refused-{kind}")
    return False


def admit_load(wanted: str, auto: bool) -> str:
    """``load``, ``reuse`` (the resident model answers) or ``evict`` (drop the resident one first), by memory pressure.

    Under pressure a model larger than the resident one is never opened, and an automatic pick of medium or larger on a
    16 GB PC is refused with the low-memory fault.
    """
    pressure = memory_pressure()
    if pressure["level"] == "ok":
        return "load"
    rank, resident = model_rank(wanted), model_rank(_model_name)
    if _model is not None and rank is not None and resident is not None and rank > resident:
        return "reuse"
    total = pressure["totalMb"]
    if auto and is_heavy_model(wanted) and total is not None and total <= LOW_MEMORY_TOTAL_MB:
        note_fallback("low-memory-refused")
        raise SttFault(
            "low-memory",
            f"low-memory: {wanted} needs more free memory than this PC has right now "
            f"({pressure['availableMb']} MB of {total} MB free)",
            "Close other apps, or pick the small speech size in Settings.",
        )
    return "evict" if _model is not None else "load"


def get_model(name: str, model_path: str | None = None, auto: bool = False, compute_type: str | None = None):
    """Load WhisperModel once per worker. `local_files_only` blocks a silent download.

    `auto` marks a size the tier setting picked (not the owner), which memory pressure may refuse. `compute_type` is
    the precision an optional ear wants on the GPU; the processor always keeps int8.
    """
    global _model, _model_name, _load_count, _device_name, _compute_type, _step_down
    cls = _import_whisper()
    if cls is None:
        raise RuntimeError(_whisper_error or "faster-whisper is not installed.")
    folder = model_path or os.environ.get("FRIDAY_STT_MODEL_PATH")
    own_pick = cuda_for_own_pick(name, auto)
    spec = model_load_kwargs(name, folder, own_pick) if own_pick else model_load_kwargs(name, folder)
    if compute_type and spec["device"] == "cuda":
        spec["compute_type"] = compute_type
    wanted = spec["target"]
    if _model is not None and _model_name == wanted:
        touch()
        return _model
    verdict = admit_load(wanted, auto)
    if verdict == "reuse":
        note_fallback("low-memory-resident")
        touch()
        return _model
    if verdict == "evict":
        _model, _model_name, _step_down = None, None, None
        gc.collect()
    admit("whisper", load_estimate_mb(wanted), required=True)
    started = _now()
    spec["step_down"] = auto  # an automatic pick may step a big size down to small on the CPU (`open_whisper`)
    _load_stages.clear()
    _model, _used = open_whisper(cls, wanted, spec)
    if _used != spec["device"]:
        note_fallback("cuda-to-cpu")
        spec["reason"] = "CPU int8 — CUDA load failed"
        spec["device"] = "cpu"
        spec["compute_type"] = "int8"
    _device_name = spec["device"]
    _compute_type = spec["compute_type"]
    _model_name = wanted
    _load_count += 1
    _load_ms[wanted] = int((_now() - started) * 1000)
    # What the load cost, by stage, so the real split is read from the owner's Voice diagnostics: the free-memory probe,
    # the open (disk, CUDA set-up, and a weight conversion whenever the compute type differs from the saved float16
    # weights: opennmt.net/CTranslate2/quantization.html), then the warm-up decodes (the load op adds ``warmMs``).
    _load_stages.update(
        {
            "model": wanted,
            "device": _device_name,
            "computeType": _compute_type,
            "converted": _device_name == "cuda" and _compute_type != "float16",
            "openMs": max(0, _load_ms[wanted] - int(_load_stages.get("vramProbeMs") or 0)),
        }
    )
    touch()
    return _model


def warm_ears(req: dict) -> dict:
    """The ``warm-ears`` op: open the Hindi ear ahead of the first turn when this listening language reaches it
    (``hindi_ear.tries_ear``: Hindi or auto), so the first Hindi or auto turn pays no ear load. English, Roman Hinglish
    and other languages open nothing. The worker's memory admission still decides (a refusal is not an error)."""
    language = str(req.get("language") or "")
    pref = str(req.get("speech_pref") or req.get("speechPref") or "")
    cue = warm_cue_model(language, pref)
    if not hindi_ear.tries_ear(language, pref) or not hindi_ear.ready():
        return {"ok": True, "warmed": [], "reason": "not-wanted", **cue}
    if hindi_ear.loaded():
        return {"ok": True, "warmed": [], "reason": "already-open", **cue}
    started = _now()
    if not hindi_ear.warm():
        return {"ok": True, "warmed": [], "reason": hindi_ear.last_skip() or "not-opened", **cue}
    _load_ms[HINDI_EAR_NAME] = int((_now() - started) * 1000)
    _load_stages["earMs"] = _load_ms[HINDI_EAR_NAME]
    touch()
    return {"ok": True, "warmed": [HINDI_EAR_NAME], "earMs": _load_ms[HINDI_EAR_NAME], **cue}


def warm_cue_model(language: str, speech_pref: str) -> dict:
    """On an auto listening language, open the light language-cue model on the processor (the base model of the
    short-final lane, about 75 MB at int8) so every auto turn can ask the clip's own language first
    (``early_cue_wanted``) without the owner's model on the card. Nothing on the card (the owner's resident model is the
    cue there), nothing for a chosen language, nothing when base is not installed or the memory admission refuses.
    Returns ``{"cueModel": name}`` when the cue model is resident, else ``{}``."""
    if hindi_ear.listen_mode(language, speech_pref) != "auto" or live_ear_outranks_english_ears():
        return {}
    if _fast["model"] is None and fast_english_model() is None:
        return {}
    return {"cueModel": str(_fast["name"] or SHORT_FINAL_POLICY["en"]["size"])}


def warm_model(model) -> int:
    """Two short decodes of quiet noise, so the first spoken turn does not pay the engine's first-run set-up.

    A silent clip is stopped by the voice filter before the model runs at all (so a warm-up with silence warmed only the
    filter). The first pass loads the filter; the second runs the encoder and decoder once with the filter off. Words
    it may invent from noise are thrown away. Returns the milliseconds it took, or -1 when it could not run: a failed
    warm-up never stops a load.
    """
    import time

    started = time.time()
    try:
        import numpy as np  # type: ignore

        noise = (np.random.default_rng(7).standard_normal(16000) * 0.01).astype(np.float32)
        segments, _info = model.transcribe(noise, language="en", beam_size=1, vad_filter=True)
        list(segments)
        segments, _info = model.transcribe(
            noise, language="en", beam_size=1, vad_filter=False, without_timestamps=True, max_new_tokens=8
        )
        list(segments)
    except Exception:  # noqa: BLE001 — the real turn loads whatever this did not
        return -1
    return int((time.time() - started) * 1000)


def wants_english_stream(language: str, speech_pref: str) -> bool:
    """Moonshine English weights only. Hindi, Hinglish, and auto stay on whisper."""
    raw = (speech_pref or "").strip().lower().replace("_", "-")
    if not raw:
        raw = (language or "").strip().lower().replace("_", "-")
    if not raw or raw in {"auto", "mixed"} or raw.startswith("hi"):
        return False
    return raw.startswith("en")


def moonshine_model_dir() -> str | None:
    """English streaming weights already on disk. This does not download."""
    folder = paths.place("models", "moonshine-en")
    if not folder.is_dir():
        return None
    parents: dict[Path, int] = {}
    try:
        for path in folder.rglob("*"):
            if not path.is_file():
                continue
            if path.suffix.lower() not in {".onnx", ".ort"}:
                continue
            if path.stat().st_size < 100_000:
                continue
            parents[path.parent] = parents.get(path.parent, 0) + 1
    except OSError:
        return None
    if not parents:
        return None
    return str(max(parents, key=lambda path: parents[path]))


AV_REQUIREMENT = "av>=18.1.1"
AV_FIX = 'python -m pip install "av>=18.1.1"'
STT_CLASSES = (
    "dependency-incompatible",
    "model-missing",
    "low-memory",
    "oom",
    "timeout",
    "audio-invalid",
)
PROBE_SECONDS = 1.5
PROBE_RATE = 16000


class SttFault(RuntimeError):
    """One classified transcription failure. The text is the status line."""

    def __init__(self, kind: str, message: str, fix: str = ""):
        self.kind = kind if kind in STT_CLASSES else "audio-invalid"
        self.fix = fix
        super().__init__(message)


def version_tuple(text: str) -> tuple[int, int, int]:
    parts: list[int] = []
    for piece in str(text or "").replace("-", ".").split("."):
        digits = ""
        for char in piece:
            if char.isdigit():
                digits += char
            else:
                break
        if digits:
            parts.append(int(digits))
        if len(parts) == 3:
            break
    while len(parts) < 3:
        parts.append(0)
    return parts[0], parts[1], parts[2]


def av_in_range(version: str) -> bool:
    """True for av 17 and every newer release. PyAV 19 removed metadata_errors, which faster-whisper 1.2.1 still passes;
    audio_decode.py decodes without it and patches faster-whisper's own decoder, so no upper bound applies. An installed
    av 17 still works, so the check tolerates it; the version the Fix voice step installs is AV_REQUIREMENT."""
    return version_tuple(version) >= (17, 0, 0)


def installed_av_version() -> str | None:
    try:
        from importlib.metadata import PackageNotFoundError, version
    except Exception:
        return None
    try:
        return version("av")
    except PackageNotFoundError:
        return None
    except Exception:
        return None


def av_guard() -> dict:
    """Missing av is a visible skip. An installed av outside the range fails."""
    found = installed_av_version()
    if not found:
        return {
            "installed": False,
            "ok": True,
            "skipped": True,
            "version": None,
            "requirement": AV_REQUIREMENT,
            "fix": AV_FIX,
            "reason": "av is not installed; skipped",
        }
    ok = av_in_range(found)
    reason = "" if ok else f"dependency-incompatible: av {found} with faster-whisper"
    return {
        "installed": True,
        "ok": ok,
        "skipped": False,
        "version": found,
        "requirement": AV_REQUIREMENT,
        "fix": "" if ok else AV_FIX,
        "reason": reason,
    }


def classify_stt_exception(exc: BaseException, source: str | None = None) -> SttFault:
    """The typed fault for an exception. With `source` (the file being read) every form of its path in the text is
    replaced by the file name, so the user text never carries the folder."""
    if isinstance(exc, SttFault):
        return exc
    text = str(exc)
    if source:
        try:
            import audio_decode

            text = audio_decode.scrub_path_text(text, source)
        except Exception:  # noqa: BLE001 — when the path cannot be scrubbed the text is dropped, never shown with it
            text = type(exc).__name__
    low = text.lower()
    if isinstance(exc, (TypeError, ImportError)) and ("metadata_errors" in low or "unexpected keyword argument" in low):
        guard = av_guard()
        ver = guard.get("version") or "unknown"
        return SttFault(
            "dependency-incompatible",
            f"dependency-incompatible: av {ver} with faster-whisper",
            AV_FIX,
        )
    if (
        isinstance(exc, ImportError)
        or "faster-whisper is not installed" in low
        or "no module named" in low
        or ("not found" in low and "model" in low)
        or "local_files_only" in low
    ):
        return SttFault(
            "model-missing",
            f"model-missing: {text[-400:]}",
            'python -m pip install "faster-whisper>=1.2.1"',
        )
    if "out of memory" in low or "outofmemory" in low or ("cuda" in low and "memory" in low):
        return SttFault("oom", f"oom: {text[-400:]}")
    if isinstance(exc, TimeoutError) or "timed out" in low or "timeout" in low:
        return SttFault("timeout", f"timeout: {text[-400:]}")
    return SttFault("audio-invalid", f"audio-invalid: {text[-400:]}")


def _decode_sample_cap(rate: int) -> int:
    """Samples one decode may hold at this rate: FRIDAY_MAX_DECODE_SECONDS, else the decoder's own default (see
    audio_decode.py, the one place that names it). Without that module nothing is bounded, so nothing loads here and
    decode_foreign names the missing decoder."""
    try:
        import audio_decode

        return int(audio_decode.max_decode_seconds() * max(1, int(rate)))
    except Exception:  # noqa: BLE001 — a missing decoder is reported by decode_foreign as a typed fault
        return 0


def read_pcm16_wav(path: str):
    """16 kHz mono PCM16 WAV to a float32 array. None for any other file.

    This is the hot path for segments FRIDAY recorded. It does not import PyAV.
    """
    try:
        with wave.open(path, "rb") as handle:
            channels = handle.getnchannels()
            rate = handle.getframerate()
            width = handle.getsampwidth()
            count = handle.getnframes()
            if count > _decode_sample_cap(rate):
                return None  # too long for the bounded path: decode_foreign raises the clear error
            frames = handle.readframes(count)
    except (wave.Error, EOFError, OSError):
        return None
    if channels != 1 or rate != PROBE_RATE or width != 2 or not frames:
        return None
    try:
        import numpy as np  # type: ignore
    except Exception:
        return None
    audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    return np.ascontiguousarray(audio)


def write_probe_wav(path: str, seconds: float = PROBE_SECONDS) -> str:
    """1.5 s of 440 Hz then silence. Tone plus silence, no speech claim."""
    count = int(PROBE_RATE * seconds)
    tone = int(PROBE_RATE * 0.4)
    frames = bytearray()
    for index in range(count):
        sample = 0
        if index < tone:
            sample = int(0.2 * 32767 * math.sin(2 * math.pi * 440 * index / PROBE_RATE))
        frames += struct.pack("<h", sample)
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(PROBE_RATE)
        handle.writeframes(frames)
    return path


def decode_foreign(path: str):
    """PyAV only for files that are not FRIDAY's own 16 kHz mono PCM WAV."""
    guard = av_guard()
    if guard["installed"] and not guard["ok"]:
        raise SttFault("dependency-incompatible", str(guard["reason"]), AV_FIX)
    try:
        import audio_decode

        _install_decode_patch()
        decode = audio_decode.decode_audio
    except ImportError as exc:
        raise SttFault(
            "model-missing",
            "model-missing: the audio decoder is not installed",
            AV_FIX,
        ) from exc
    try:
        return decode(path, sampling_rate=PROBE_RATE)
    except ImportError as exc:  # av or numpy is not installed
        raise SttFault("model-missing", "model-missing: the audio decoder (av) is not installed", AV_FIX) from exc
    except Exception as exc:  # noqa: BLE001 — typed for the voice status line
        raise classify_stt_exception(exc, path) from exc


def load_audio_array(path: str):
    """One audio-to-array path. Native WAV first, foreign formats second."""
    native = read_pcm16_wav(path)
    if native is not None:
        return native
    return decode_foreign(path)


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", (text or "").lower())


def _instruction_part(hint: str) -> str:
    """The fixed instruction sentences of a prompt.

    Example commands, the owner's current work, and the names list are left
    out: the owner may really say those, and they must never be dropped.
    """
    body = re.sub(r"(?i)examples?:[^.]*\.", " ", hint or "")
    body = re.sub(r"(?i)current work:[^.]*\.", " ", body)
    body = re.sub(r"(?i)names and apps:[^.]*\.?", " ", body)
    return body


def prompt_echo(text: str, hint: str) -> bool:
    """True when the transcript is the instruction prompt, not the utterance.

    Whisper on silence or a clipped segment can return a sentence of its
    prompt, sometimes with a word changed ("Indian language" for "Indian
    English"). A transcript of five or more words that sits inside the
    instruction text, or whose words are nearly all instruction words, is an
    echo.
    """
    said = _words(text)
    seed = _words(_instruction_part(hint))
    if len(said) < 5 or len(seed) < 5:
        return False
    joined_said = " ".join(said)
    if joined_said in " ".join(seed):
        return True
    vocab = set(seed)
    inside = sum(1 for word in said if word in vocab)
    return inside / len(said) >= 0.85


HEARING_ORIGINAL = "original-audio"
HEARING_NO_VAD = "no-vad-no-prompt"


def hearing_passes(text: str, rms_dbfs: float | None, floor: float = -50.0) -> list[str]:
    """Extra passes when the first result is empty and the clip is not silence."""
    if (text or "").strip():
        return []
    if rms_dbfs is None or float(rms_dbfs) <= floor:
        return []
    return [HEARING_NO_VAD, HEARING_ORIGINAL]


def run_hearing_ladder(first: dict, hearing: dict | None, hint: str, transcribe) -> tuple[dict, list[str]]:
    """Retry once without VAD and the prompt, then once on the original audio.

    ``transcribe`` is ``(kind) -> pass dict`` with kind ``no-vad-no-prompt`` or
    ``original-audio``. The single-flight worker stays the caller.
    """
    passes = ["vad"]
    text = (first.get("text") or "").strip()
    chosen = first
    if prompt_echo(text, hint):
        text = ""
        chosen = {**first, "text": ""}
    rms = (hearing or {}).get("rmsDbfs")
    if not hearing_passes(text, rms):
        return chosen, passes
    try:
        second = transcribe(HEARING_NO_VAD)
        passes.append(HEARING_NO_VAD)
        if (second.get("text") or "").strip() and not prompt_echo(second.get("text") or "", hint):
            return second, passes
    except Exception:
        passes.append(f"{HEARING_NO_VAD}-failed")
    if (hearing or {}).get("usedOriginal"):
        return chosen, passes
    try:
        third = transcribe(HEARING_ORIGINAL)
        passes.append(HEARING_ORIGINAL)
        if (third.get("text") or "").strip() and not prompt_echo(third.get("text") or "", hint):
            return third, passes
    except Exception:
        passes.append(f"{HEARING_ORIGINAL}-failed")
    return chosen, passes


def empty_transcript_reason(
    text: str,
    rms_dbfs: float | None,
    *,
    denoise_note: str = "",
    used_collapsed: bool = False,
    vad_ms: int | None = None,
    no_speech: float | None = None,
    echoed_prompt: bool = False,
) -> str:
    """One plain reason. A real transcript has none."""
    if (text or "").strip() and not echoed_prompt:
        return ""
    if rms_dbfs is not None and float(rms_dbfs) <= -50.0:
        return f"silent input (rms {float(rms_dbfs):.0f} dBFS)"
    if used_collapsed and denoise_note:
        return denoise_note
    if vad_ms is not None and vad_ms <= 0:
        return "vad kept 0 ms"
    if echoed_prompt:
        return "prompt only"
    if no_speech is not None and no_speech >= 0.7:
        return f"no_speech {no_speech:.2f}"
    return "empty transcript"


DENOISE_REQUEST_ENGINES = ("gtcrn", "dpdfnet2")


def _denoise_name(value) -> str | None:
    """The clean-up a transcribe request names: an engine, "off", or None when the caller sent nothing usable.

    None keeps the earlier behaviour. A stored ``rnnoise`` reads as ``gtcrn``: RNNoise is not an engine FRIDAY runs."""
    if value is None:
        return None
    name = str(value).strip().lower()
    if name == "rnnoise":
        name = "gtcrn"
    if name in DENOISE_REQUEST_ENGINES or name == "off":
        return name
    return None


def prepare_audio(
    audio_path: str, denoise: str | None = None, no_gain: bool = False
) -> tuple[str, object | None, str | None, dict]:
    """Denoise the array when asked. The whisper call receives the array, not a PyAV path.

    ``denoise`` is the listening plan's clean-up for this turn (``voice.ears.denoise`` as the page resolved it): an
    engine name ("gtcrn" or "dpdfnet2") cleans a copy with that engine only; "off" skips the clean-up (the gain lift
    stays); None is an older caller that sent nothing, which keeps the earlier behaviour (FRIDAY Denoise when its
    weights are on disk). ``no_gain`` (the hearing self-test) skips the gain lift, so a quiet test level stays quiet
    and the three levels measure the microphone path rather than one lifted copy.

    A failed import or decode keeps the original array. A denoise result that
    drops speech-level energy is discarded for that original array too.
    """
    samples = load_audio_array(audio_path)
    hearing = {
        "durationMs": 0,
        "rmsDbfs": None,
        "peakDbfs": None,
        "denoisedRmsDbfs": None,
        "denoisedPeakDbfs": None,
        "denoiseNote": "",
        "usedOriginal": True,
        "gainDb": 0.0,
    }
    try:
        import numpy as np  # type: ignore

        raw = np.asarray(samples, dtype=np.float32).reshape(-1)
        near = None if no_gain or is_longform(raw.size / PROBE_RATE) else voice_runtime.near_voice(raw, PROBE_RATE)
        if near:
            raw = voice_runtime.near_clip(raw, near)
            hearing["nearSamples"] = list(near)
        before = voice_runtime.pcm_levels(raw, PROBE_RATE)
        # Quiet microphones: lift speech to a normal level before denoise and VAD.
        original, gain_db = (raw, 0.0) if no_gain else voice_runtime.normalize_gain(raw)
        original = np.asarray(original, dtype=np.float32).reshape(-1)
        hearing["gainDb"] = gain_db
        if no_gain:
            hearing["gainSkipped"] = True
        wanted = _denoise_name(denoise)
        if wanted == "off":
            hearing["denoiseEngine"] = "off"
            cleaned = original
        else:
            hearing["denoiseEngine"] = wanted or "auto"
            if wanted:
                result = voice_runtime.denoise_pcm(original, PROBE_RATE, wanted)
            else:
                result = voice_runtime.denoise_pcm(original, PROBE_RATE)
            cleaned = np.asarray(result, dtype=np.float32).reshape(-1)
        after = voice_runtime.pcm_levels(cleaned, PROBE_RATE)
        chosen, note = voice_runtime.guard_denoised(original, cleaned)
        chosen = np.asarray(chosen, dtype=np.float32).reshape(-1)
        hearing["prosody"] = voice_runtime.voice_prosody(raw, PROBE_RATE)
        hearing.update(
            {
                "durationMs": before["durationMs"],
                "rmsDbfs": before["rmsDbfs"],
                "peakDbfs": before["peakDbfs"],
                "denoisedRmsDbfs": after["rmsDbfs"],
                "denoisedPeakDbfs": after["peakDbfs"],
                "denoiseNote": note,
                "usedOriginal": bool(note) or chosen.size == 0,
            }
        )
    except Exception:
        return audio_path, samples, None, hearing
    if chosen.size == 0:
        return audio_path, original, None, hearing
    return audio_path, chosen, None, hearing


def transcribe_moonshine(samples, model_dir: str, on_partial) -> str | None:
    """English stream inside this worker. None sends the file to faster-whisper."""
    try:
        import numpy as np  # type: ignore
        from moonshine_voice import ModelArch, Transcriber  # type: ignore
    except Exception:
        return None
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    if audio.size < 1600:
        return None
    if audio.size > 16000 * 30:
        audio = audio[: 16000 * 30]
    try:
        transcriber = Transcriber(model_dir, model_arch=ModelArch.TINY_STREAMING)
        stream = transcriber.create_stream(update_interval=0.5)
        stream.start()
        step = 16000
        for start in range(0, audio.size, step):
            stream.add_audio(audio[start : start + step].tolist(), 16000)
        result = stream.stop()
        lines = getattr(result, "lines", None) or []
        text = " ".join(
            (getattr(line, "text", "") or "").strip() for line in lines if (getattr(line, "text", "") or "").strip()
        ).strip()
    except Exception:
        return None
    if text and on_partial:
        on_partial(text)
    return text or None


# --- FRIDAY's own final-pass ears: Swift, Quick and English ---------------------------------------------------------
# Each is used only when its pinned folder is on disk and certified (the Install Manager writes ``.friday-pin.json``
# after it checked every pinned file), every load asks ``admit`` first, and any failure hands the turn to the ear that
# answers today (the Hindi ear, the moonshine package, faster-whisper): a broken own ear never breaks a turn. Nothing
# here downloads; the stream ear, the wake word and the privacy firewall are not touched. The language decides the ear:
# Hindi, Hinglish and open turns go to Swift after the Hindi ear; an English turn goes to English, then Quick.
PIN_MARKER = ".friday-pin.json"
OWN_EAR_RATE = 16000
OWN_EAR_MIN_S = 0.2
OWN_EAR_MAX_S = 60
SWIFT_REPO, SWIFT_SETS = "udgamlabs/Shruti-ONNX", ("hi/onnx", "hi/onnx-int8")
QUICK_REPO, QUICK_VOCAB_REPO = "moonshine-ai/moonshine", "moonshine-ai/moonshine-tiny"
QUICK_SET = "onnx/merged/tiny"
QUICK_FILES = ("encoder_model.onnx", "decoder_model_merged.onnx")
SWIFT_LOAD_MB = 800.0  # the 4-bit build expands to about 0.7 GB in the runtime (``shruti_ear.LOAD_MB``)
QUICK_LOAD_MB = 150.0
ENGLISH_REPO = "istupakov/parakeet-tdt-0.6b-v2-onnx"
ENGLISH_FILES = ("encoder-model.int8.onnx", "decoder_joint-model.int8.onnx", "vocab.txt", "config.json")
ENGLISH_LOAD_MB = 1200.0  # measured peak 1163 MB
# FRIDAY Ear Hinglish Pro: FRIDAY's own CTranslate2 int8 conversion of Oriserve's Whisper-Hindi2Hinglish-Apex. The pin
# is the BF16 source (never installed); the folder that runs holds the converted release files, certified under the
# source's repository name. It writes Hinglish in Roman letters when decoded with the language token ``en``.
HINGLISH_PRO_DIR = "hinglish-ear-pro"
HINGLISH_PRO_REPO = "Oriserve/Whisper-Hindi2Hinglish-Apex"
HINGLISH_PRO_FILES = ("model.bin", "config.json", "tokenizer.json", "vocabulary.json", "preprocessor_config.json")
HINGLISH_PRO_MIN_BYTES = 700_000_000  # model.bin is 820,316,291 bytes; anything far smaller is a partial copy
HINGLISH_PRO_DECODE = "en"
HINGLISH_PRO_LOAD_MB = 2000.0  # int8 weights 820 MB, plus the decoder and the encoder's working set (estimated)
_markers: dict[str, tuple[tuple[int, int], dict | None]] = {}


def _models_root() -> Path:
    return paths.place("models")


def _pin_marker(root: Path) -> dict | None:
    """The verified-pin record of a model folder (read again only when the file changed), or None."""
    file = root / PIN_MARKER
    try:
        stat = file.stat()
        stamp = (stat.st_mtime_ns, stat.st_size)
        held = _markers.get(str(file))
        if held is not None and held[0] == stamp:
            return held[1]
        record = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    good = (
        isinstance(record, dict)
        and isinstance(record.get("repo"), str)
        and isinstance(record.get("revision"), str)
        and isinstance(record.get("files"), dict)
    )
    _markers[str(file)] = (stamp, record if good else None)
    return record if good else None


def certified_files(root: Path, repo: str, names: Sequence[str]) -> dict[str, str] | None:
    """``{name: sha256}`` when ``root`` holds the verified pin of ``repo`` and every one of ``names`` is on disk at its
    pinned size; None otherwise (no marker, another repository, a missing or short file)."""
    record = _pin_marker(root)
    if record is None or str(record["repo"]).lower() != repo.lower():
        return None
    hashes: dict[str, str] = {}
    for name in names:
        row = record["files"].get(name)
        try:
            if not isinstance(row, dict) or (root / name).stat().st_size != int(row["bytes"]):
                return None
        except (OSError, KeyError, TypeError, ValueError):
            return None
        hashes[name] = str(row.get("sha256") or "")
    return hashes


def _marker_stamp(root: Path) -> tuple[str, int, int]:
    try:
        stat = (root / PIN_MARKER).stat()
    except OSError:
        return (str(root), 0, 0)
    return (str(root), stat.st_mtime_ns, stat.st_size)


class _Found(NamedTuple):
    folder: Path
    stamp: tuple[str, int, int]
    extra: dict[str, Any]


def _shruti() -> Any:
    """The ``shruti_ear`` module, or None when it cannot be imported (it needs numpy and onnxruntime: an ear that
    cannot import is an ear that is not installed). Its graphs are opened here, behind this worker's memory gate."""
    try:
        import shruti_ear
    except Exception:  # noqa: BLE001 - optional at boot: the other ears answer
        return None
    return shruti_ear


def _swift_importable() -> bool:
    """Whether ``shruti_ear`` could import (its numpy and onnxruntime are installed), asked without importing any of
    them: the status op must answer inside the app's deadline, and the first numpy import can take many seconds."""
    return all(importlib.util.find_spec(name) is not None for name in ("numpy", "onnxruntime"))


def _swift_found() -> _Found | None:
    """The certified Swift model folder (``hi/onnx``, else ``hi/onnx-int8``) with every graph at a real size."""
    if not _swift_importable():
        return None
    base = _models_root() / shruti_files.MODEL_DIR
    for sub in SWIFT_SETS:
        if certified_files(base, SWIFT_REPO, [f"{sub}/{name}" for name in shruti_files.REQUIRED]) is None:
            continue
        try:
            if all((base / sub / name).stat().st_size >= least for name, least in shruti_files.MIN_BYTES.items()):
                return _Found(base / sub, _marker_stamp(base), {})
        except OSError:
            continue
    return None


def _quick_found() -> _Found | None:
    base, vocab = _models_root() / "moonshine-ear", _models_root() / "moonshine-ear-vocab"
    graphs = certified_files(base, QUICK_REPO, [f"{QUICK_SET}/quantized/{name}" for name in QUICK_FILES])
    if graphs is None or certified_files(vocab, QUICK_VOCAB_REPO, ["tokenizer.json"]) is None:
        return None
    pins = {name: graphs[f"{QUICK_SET}/quantized/{name}"] for name in QUICK_FILES}
    return _Found(base / QUICK_SET, _marker_stamp(base), {"tokenizer": vocab / "tokenizer.json", "sha256": pins})


def _english_found() -> _Found | None:
    base = _models_root() / "parakeet-ear"
    if certified_files(base, ENGLISH_REPO, ENGLISH_FILES) is None:
        return None
    return _Found(base, _marker_stamp(base), {})


def _build_quick(found: _Found) -> Any:
    import ear_quick

    return ear_quick.EarQuick.load(found.folder, True, found.extra["tokenizer"], found.extra["sha256"])


def _build_english(found: _Found) -> Any:
    import nemo_ear

    return nemo_ear.NemoEar.load(found.folder, kind="tdt", quantization="int8")


def _hinglish_pro_found() -> _Found | None:
    """The certified Hinglish Pro folder: every file the runtime opens is in the marker and ``model.bin`` is whole."""
    base = _models_root() / HINGLISH_PRO_DIR
    if certified_files(base, HINGLISH_PRO_REPO, HINGLISH_PRO_FILES) is None:
        return None
    try:
        if (base / "model.bin").stat().st_size < HINGLISH_PRO_MIN_BYTES:
            return None
    except OSError:
        return None
    return _Found(base, _marker_stamp(base), {})


def _build_hinglish_pro(found: _Found) -> Any:
    """The CTranslate2 model through the same runner and device plan as every other faster-whisper folder."""
    cls = _import_whisper()
    if cls is None:
        raise RuntimeError(_whisper_error or "faster-whisper is not installed.")
    spec = model_load_kwargs(HINGLISH_PRO_DIR, str(found.folder))
    runner, used = open_whisper(cls, spec["target"], spec)
    if used != spec["device"]:
        note_fallback("cuda-to-cpu")
    return runner


def _read_hinglish_pro(runner: Any, audio: Any, _language: str | None) -> tuple[str, str]:
    """One decode with the language token ``en``, the worker's voice filter and no-speech policy; reported as Hindi."""
    options = {
        "language": HINGLISH_PRO_DECODE,
        "vad_filter": True,
        "vad_parameters": dict(VAD_PARAMETERS),
        "beam_size": 1,
        "condition_on_previous_text": False,
    }
    heard = _consume_whisper(runner, audio, options, None)
    return str(heard.get("text") or "").strip(), "hi"


def _own_error(exc: BaseException) -> str:
    try:
        return voice_runtime._safe_error(exc)
    except Exception:  # noqa: BLE001 - without the scrubber only the class name leaves
        return type(exc).__name__


class _OwnEarSkipped(RuntimeError):
    """The ear did not open: the worker refused the memory, or this folder already failed to open."""


# The real-time factor gate of an ear (decode seconds per second of speech): measured on the clips it really reads,
# never declared. Three slow reads in a row (above EAR_MAX_RTF) hand the ear's turns to the ear of today until the
# worker restarts (only Hinglish Pro acts on it; the other ears only record).
EAR_MAX_RTF = 1.0
EAR_SLOW_READS = 3
EAR_MIN_MEASURED_S = 1.0  # a shorter clip says nothing about speed (start-up cost dominates)


class ReadSpeed:
    """The measured real-time factor of one ear: the first read, the last read, the slow reads in a row, and whether
    the run-time guard has demoted the ear (same shape as ``tts_chain.RtfGate``)."""

    def __init__(self) -> None:
        self.first: float | None = None
        self.last: float | None = None
        self.reads = 0
        self.slow = 0
        self.demoted = False

    def note(self, audio_s: float, decode_s: float) -> None:
        if audio_s < EAR_MIN_MEASURED_S or decode_s < 0:
            return
        rtf = decode_s / audio_s
        self.reads += 1
        self.last = rtf
        if self.first is None:
            self.first = rtf
        self.slow = self.slow + 1 if rtf > EAR_MAX_RTF else 0
        if self.slow >= EAR_SLOW_READS:
            self.demoted = True

    def facts(self) -> dict:
        return {
            "first": self.first,
            "last": self.last,
            "reads": self.reads,
            "slowReads": self.slow,
            "demoted": self.demoted,
            "maxRtf": EAR_MAX_RTF,
        }


class OwnEar:
    """One own final-pass ear: ``locate`` finds its certified folder, ``build`` opens it, ``read`` returns the text."""

    def __init__(self, ident, label, name, load_mb, locate, build, read, engine, model, language="en") -> None:
        self.ident, self.label, self.name, self.kind = ident, label, name, f"{ident}-ear"
        self._language = language
        self.load_mb, self.engine, self.model = load_mb, engine, model
        self._locate, self._build, self._read = locate, build, read
        self._broken: dict[tuple[str, int, int], str] = {}
        self._runner: Any = None
        self._stamp: tuple[str, int, int] | None = None
        self._skip = self._fault = ""
        self.speed = ReadSpeed()

    def ready(self) -> bool:
        found = self._locate()
        return found is not None and found.stamp not in self._broken

    def error(self) -> str | None:
        found = self._locate()
        return None if found is None else self._broken.get(found.stamp)

    def last_skip(self) -> str:
        return self._skip

    def fault(self) -> str:
        return self._fault

    def last_language(self) -> str:
        return self._language

    def loaded(self) -> bool:
        return self._runner is not None

    def unload(self) -> bool:
        was_open = self._runner is not None
        self._runner, self._stamp = None, None
        return was_open

    def _open(self, found: _Found) -> Any:
        if self._runner is not None and self._stamp == found.stamp:
            return self._runner
        if found.stamp in self._broken:
            self._skip = "broken"
            raise _OwnEarSkipped("broken")
        if not admit(self.kind, self.load_mb):
            self._skip = "low-memory"
            raise _OwnEarSkipped("low-memory")
        try:
            runner = self._build(found)
        except Exception as exc:  # noqa: BLE001 - remembered, so the next ear answers at once
            self._broken[found.stamp] = _own_error(exc)
            self._skip = "broken"
            raise _OwnEarSkipped("broken") from exc
        self._runner, self._stamp = runner, found.stamp
        return runner

    def transcribe(self, samples, language: str | None = None) -> str | None:
        """Text for 16 kHz mono float samples, or None to let the next ear answer. Never raises."""
        self._skip = self._fault = ""
        found = self._locate()
        if found is None:
            return None
        try:
            import numpy as np  # type: ignore

            audio = np.asarray(samples, dtype=np.float32).reshape(-1)
            if audio.size < int(OWN_EAR_RATE * OWN_EAR_MIN_S):
                return None
            runner = self._open(found)
            started = _now()  # the decode alone: the open above is not part of the real-time factor
            heard = self._read(runner, audio[: OWN_EAR_RATE * OWN_EAR_MAX_S], language)
            decode_s = _now() - started
            text, used = heard if isinstance(heard, tuple) else (heard, "")
            text = str(text or "").strip()
            if text:
                self.speed.note(min(audio.size, OWN_EAR_RATE * OWN_EAR_MAX_S) / OWN_EAR_RATE, decode_s)
            if used:
                self._language = used
        except _OwnEarSkipped:
            return None
        except Exception as exc:  # noqa: BLE001 - a broken own ear never breaks a turn
            self._fault = _own_error(exc)
            return None
        return text or None


def _build_swift(found: _Found) -> Any:
    module = _shruti()
    if module is None:
        raise RuntimeError("shruti_ear cannot be imported")
    return module.load_runner(found.folder)


def _read_swift(runner: Any, audio: Any, language: str | None) -> tuple[str, str] | str:
    """Beam-searched text in the script policy (Hindi words in Devanagari, English in Latin) and the language used."""
    heard = runner.transcribe(audio, language=language if language in runner.languages else None, beams=_SWIFT_BEAMS)
    text = str(heard["text"]).strip()
    used = str(heard["language"] or "")
    return (_shruti()._policy(text, used), used) if text else ""


_SWIFT_BEAMS = 5  # the model's own default (``shruti_ear.BEAMS``)
SWIFT = OwnEar(
    "swift", "FRIDAY Ear Swift", "shruti-ear", SWIFT_LOAD_MB, _swift_found, _build_swift, _read_swift,
    "friday-ear-swift", "shruti-ear", language="hi",
)  # fmt: skip
QUICK = OwnEar(
    "quick", "FRIDAY Ear Quick", "moonshine-ear", QUICK_LOAD_MB, _quick_found, _build_quick,
    lambda runner, audio, _language: runner.transcribe(audio), "friday-ear-quick", "moonshine-tiny-onnx",
)  # fmt: skip
ENGLISH = OwnEar(
    "english", "FRIDAY Ear English", "parakeet-ear", ENGLISH_LOAD_MB, _english_found, _build_english,
    lambda runner, audio, _language: runner.recognize(audio), "friday-ear-english", "parakeet-tdt-0.6b-v2-int8",
)  # fmt: skip


HINGLISH_PRO = OwnEar(
    "hinglish-pro", "FRIDAY Ear Hinglish Pro", HINGLISH_PRO_DIR, HINGLISH_PRO_LOAD_MB, _hinglish_pro_found,
    _build_hinglish_pro, _read_hinglish_pro, "friday-ear-hinglish-pro", "whisper-hindi2hinglish-apex-ct2-int8",
    language="hi",
)  # fmt: skip


def _own_ears() -> tuple[Any, ...]:
    """The three own ears, read from the module each time (a test swaps them)."""
    return (SWIFT, QUICK, ENGLISH)


def _every_own_ear() -> tuple[Any, ...]:
    """The three own ears and Hinglish Pro: what is resident, evicted, unloaded and named. Pro answers Roman Hinglish
    turns only, so it is not one of the three the Doctor lists under ``ownEars``."""
    return (*_own_ears(), HINGLISH_PRO)


def _own_engine(name: str) -> str:
    """The engine label of a resident model name: an own ear's engine, else faster-whisper."""
    return next((ear.engine for ear in _every_own_ear() if ear.name == name), "faster-whisper")


def _own_ear_of(kind: str):
    return next((ear for ear in _every_own_ear() if ear.kind == kind), None)


def _read_own(ear, samples, language: str | None = None) -> str | None:
    """One read by an own ear, with its load time and the idle clock kept like the Hindi ear's."""
    was_open, started = ear.loaded(), _now()
    text = ear.transcribe(samples, language)
    if ear.loaded():
        if not was_open:
            _load_ms[ear.name] = int((_now() - started) * 1000)
        touch()
    check_cancel()
    return text


def live_ear_outranks_english_ears() -> bool:
    """True when the open Whisper ear is a large size running on the card (the G6 tier: large-v3-turbo on CUDA). The
    English-only own ears (Parakeet, Moonshine tiny) are the CPU tiers' English final; on this tier the live ear is both
    faster and more accurate, so an Auto turn goes straight to it. The owner's manual English pick still reads first."""
    rank = model_rank(re.split(r"[\\/]", (opened_model_name() or "").strip())[-1])
    big = model_rank("large-v3-turbo")
    return _model is not None and _device_name == "cuda" and rank is not None and big is not None and rank >= big


def english_final(samples, on_partial, first: str = "") -> tuple[str | None, str, str]:
    """``(text, engine, model)`` of an English final read: Ear English, then Ear Quick, then the moonshine package.
    ``first`` is the owner's manual pick (a registry id of those three): that ear reads first, the others keep their
    order behind it. ``(None, "faster-whisper", "")`` sends the turn to faster-whisper. An ear that ran cleanly and
    heard nothing ends the chain (the next ones would hear the same silence); an ear that is missing, refused or
    broken hands on."""
    order = ["parakeet-ear", "moonshine-ear", "moonshine-en"]
    if first in order:
        order.remove(first)
        order.insert(0, first)
    own = {"parakeet-ear": ENGLISH, "moonshine-ear": QUICK}
    for step in order:
        if step == "moonshine-en":
            moon_dir = moonshine_model_dir()
            if moon_dir:
                text = transcribe_moonshine(samples, moon_dir, on_partial)
                if text:
                    return text, "moonshine-en", "moonshine-tiny-streaming"
            continue
        ear = own[step]
        if not ear.ready():
            continue
        text = _read_own(ear, samples)
        if text:
            if on_partial:
                on_partial(text)
            return text, ear.engine, ear.model
        if not (ear.last_skip() or ear.fault()):
            return None, "faster-whisper", ""
        note_fallback(f"{ear.name}-to-next")
    return None, "faster-whisper", ""


def swift_final(samples, mode: str, hotwords: list[str]) -> str | None:
    """The Swift text of a Hindi, Hinglish or open turn the Hindi ear left unread, or None for faster-whisper."""
    if mode not in {"hi", "auto"} or not SWIFT.ready():
        return None
    text = _read_own(SWIFT, samples, "hi" if mode == "hi" else None)
    if not text:
        if SWIFT.last_skip() or SWIFT.fault():
            note_fallback("shruti-ear-to-whisper")
        return None
    return snap_text(text, hotwords)


def hinglish_pro_final(samples, language: str, speech_pref: str, hotwords: list[str]) -> str | None:
    """The Hinglish Pro text of a Roman Hinglish turn, or None for the Hinglish ear and the speech model of today.

    Asked only for the explicit Roman Hinglish mode (``hi-Latn``), only when its certified folder is installed; every
    load asks the memory gate first. An ear that is refused or cannot open is a counted fallback, not a broken turn."""
    if not whisper_ears.wants_roman_hinglish(language, speech_pref) or not HINGLISH_PRO.ready():
        return None
    if HINGLISH_PRO.speed.demoted:  # three reads in a row ran slower than the speech itself on this PC
        note_fallback("hinglish-pro-slow")
        return None
    text = _read_own(HINGLISH_PRO, samples, HINGLISH_PRO_DECODE)
    if not text:
        if HINGLISH_PRO.last_skip() or HINGLISH_PRO.fault():
            note_fallback("hinglish-pro-to-whisper")
        return None
    return snap_text(text, hotwords)


def hinglish_pro_status() -> dict:
    """The Doctor row of Hinglish Pro: installed and certified, loaded now, and why it cannot open."""
    return {
        "id": HINGLISH_PRO.ident,
        "label": HINGLISH_PRO.label,
        "catalogId": HINGLISH_PRO.name,
        "engine": HINGLISH_PRO.engine,
        "ready": HINGLISH_PRO.ready(),
        "loaded": HINGLISH_PRO.loaded(),
        "error": HINGLISH_PRO.error(),
        "rtf": HINGLISH_PRO.speed.facts(),
    }


def own_ears_status() -> list[dict]:
    """One row per own ear for the Doctor: installed and certified, loaded now, and why it cannot open."""
    return [
        {
            "id": ear.ident,
            "label": ear.label,
            "catalogId": ear.name,
            "ready": ear.ready(),
            "loaded": ear.loaded(),
            "error": ear.error(),
        }
        for ear in _own_ears()
    ]


def _ear_self_test_row(ear, samples) -> dict:
    """One own ear on the probe clip: ``ok``, ``missing``, ``refused`` or ``failed`` (``run_own_ears_self_test``)."""
    row: dict[str, Any] = {"id": ear.ident, "label": ear.label, "catalogId": ear.name, "local": True}
    broken = ear.error()
    if not ear.ready():
        return {**row, "status": "failed" if broken else "missing", "reason": broken or "not installed", "ms": 0}
    started = time.perf_counter()
    _read_own(ear, samples)
    ms = int((time.perf_counter() - started) * 1000)
    if ear.last_skip() == "low-memory":
        return {**row, "status": "refused", "reason": "low memory", "ms": ms}
    if ear.last_skip() or ear.fault() or ear.error():
        return {**row, "status": "failed", "reason": ear.fault() or ear.error() or "cannot open", "ms": ms}
    return {**row, "status": "ok", "reason": "", "ms": ms}


def run_own_ears_self_test(samples=None) -> dict:
    """One row per own ear on the probe clip: ``ok``, ``missing`` (not installed: the ear of today answers),
    ``refused`` (the memory gate said no) or ``failed`` (it cannot open or decode). Hinglish Pro has its own row,
    ``hinglishPro``, beside the three. Nothing leaves the machine."""
    if samples is None:
        samples = read_pcm16_wav(write_probe_wav(str(Path(tempfile.mkdtemp(prefix="friday-ears-")) / "probe.wav")))
    rows = [_ear_self_test_row(ear, samples) for ear in _own_ears()]
    pro = _ear_self_test_row(HINGLISH_PRO, samples)
    ok = all(row["status"] != "failed" for row in [*rows, pro])
    return {"ok": ok, "local": True, "ears": rows, "hinglishPro": pro}


# True only while a provisional (not-final) pass runs: it is neither counted nor recorded.
_provisional_pass = False


class DecodeCancelled(BaseException):  # noqa: N818 — not an error, and a BaseException so no `except Exception` swallows it
    """Raised at a segment or pass boundary when the owner's speech resumed and a provisional decode is not wanted."""


# A cancel is cooperative: it sets a flag that the decode reads between segments and passes (a decode that is inside
# one model call finishes that call first). Only a provisional decode can be cancelled; a final one never is.
_cancel_lock = threading.Lock()
_active_decode: dict = {"key": "", "event": None}
_cancelled_keys: deque = deque(maxlen=32)  # cancels that arrived before their decode began (bounded)


def begin_decode(key: str, provisional: bool) -> None:
    """Open the cancel window of one decode. A cancel that arrived first ends it before any work."""
    key = (key or "")[:64]
    with _cancel_lock:
        if not provisional:
            _active_decode["key"], _active_decode["event"] = "", None
            return
        early = bool(key) and key in _cancelled_keys
        if early:
            _cancelled_keys.remove(key)
        event = threading.Event()
        if early:
            event.set()
        _active_decode["key"], _active_decode["event"] = key, event
    check_cancel()


def end_decode() -> None:
    with _cancel_lock:
        _active_decode["key"], _active_decode["event"] = "", None


def check_cancel() -> None:
    """Raise DecodeCancelled when this decode was cancelled. Cheap: called between segments and passes."""
    event = _active_decode["event"]
    if event is not None and event.is_set():
        raise DecodeCancelled()


def request_cancel(key: str = "") -> dict:
    """Cancel the running provisional decode (this key, or any when the key is empty), or remember the key for one
    that has not begun. Called from the reader thread; never takes the model lock, so it answers during a decode."""
    key = str(key or "")[:64]
    with _cancel_lock:
        event = _active_decode["event"]
        if event is not None and (not key or _active_decode["key"] == key):
            event.set()
            return {"ok": True, "cancelled": True, "queued": False, "utteranceId": _active_decode["key"]}
        if key and key not in _cancelled_keys:
            _cancelled_keys.append(key)
        return {"ok": True, "cancelled": False, "queued": bool(key), "utteranceId": key}


def cancelled_reply(req: dict) -> dict:
    """What a cancelled decode answers: not ok, never final, never counted as heard, never a fault."""
    reply = {"ok": False, "reason": "cancelled", "cancelled": True, "final": False}
    uid = req.get("utteranceId")
    if isinstance(uid, str) and uid.strip():
        reply["utteranceId"] = uid.strip()[:64]
    return reply


def transcribe_file(
    audio: str,
    model_name: str,
    language: str,
    initial_prompt: str,
    on_partial=None,
    speech_pref: str = "",
    owner_size: str = "",
    model_path: str = "",
    keep_wav: bool = False,
    extras: dict | None = None,
    provisional: bool = False,
    utterance_id: str = "",
    live: bool = False,
) -> dict:
    """One utterance file to text. A provisional pass runs every gate but is never counted or recorded, and it alone
    can be cancelled (``request_cancel``): that raises DecodeCancelled out of here, with nothing counted. A live pass
    (a provisional one that asks for timed words) takes the lean path ``transcribe_live`` instead."""
    global _provisional_pass
    _provisional_pass = bool(provisional)
    try:
        begin_decode(utterance_id, bool(provisional))
        if live and provisional:
            return transcribe_live(audio, language, speech_pref, extras)
        if not provisional:
            _live_cue["key"], _live_cue["cue"] = None, None  # the final ends the utterance its partials' cue was for
        return _transcribe_file(
            audio,
            model_name,
            language,
            initial_prompt,
            on_partial,
            speech_pref,
            owner_size,
            model_path,
            keep_wav,
            extras,
            provisional,
        )
    finally:
        end_decode()
        _provisional_pass = False


def _transcribe_file(
    audio: str,
    model_name: str,
    language: str,
    initial_prompt: str,
    on_partial,
    speech_pref: str,
    owner_size: str,
    model_path: str,
    keep_wav: bool,
    extras: dict | None,
    provisional: bool,
) -> dict:
    # The page sends the plan's clean-up with each request; a caller that sent none keeps the earlier behaviour.
    asked = (extras or {}).get("denoise")
    if (extras or {}).get("no_gain"):
        prepared, samples, cleanup, hearing = prepare_audio(audio, asked, no_gain=True)
    elif asked is not None:
        prepared, samples, cleanup, hearing = prepare_audio(audio, asked)
    else:
        prepared, samples, cleanup, hearing = prepare_audio(audio)
    # His own Whisper folder is opened before the turn is read: when it cannot be, the ears of the plan read this turn.
    own_dir, own_why = own_whisper.folder_of(extras), ""
    if own_dir:
        _, own_why = own_whisper.opened(
            own_dir,
            lambda folder: get_model(Path(folder).name, folder),
            again=(extras or {}).get("own_ear_test") is True,
        )
        if own_why:
            note_fallback("own-ear-to-plan")
            extras = {**(extras or {}), "own_ear": ""}
    original = None
    try:
        import numpy as np  # type: ignore

        loaded = load_audio_array(audio)
        original = np.asarray(loaded, dtype=np.float32).reshape(-1)
        if hearing.get("nearSamples"):  # every later pass reads the same stretch
            original = voice_runtime.near_clip(original, tuple(hearing["nearSamples"]))
    except Exception:
        original = samples
    try:
        result = _transcribe_prepared(
            prepared,
            samples,
            model_name,
            language,
            initial_prompt,
            on_partial,
            speech_pref,
            owner_size,
            model_path,
            hearing,
            original,
            {**(extras or {}), "turn_prior": "" if provisional else turn_prior()},
        )
        if not provisional:
            _record_hearing(result.get("audio") or hearing, original, samples, keep_wav)
            note_turn_language(
                result.get("text") or "", result.get("language") or "", result.get("languageProbability")
            )
        # The owner's manual ear: said in the reply whether it heard this turn, and why not when it did not.
        if own_dir:
            own_whisper.attach(result, own_dir, own_why)
        else:
            ear_pick.attach(result, (extras or {}).get("ear_pick"), hindi_ear.listen_mode(language, speech_pref))
        return result
    finally:
        if cleanup and os.path.exists(cleanup):
            try:
                os.remove(cleanup)
            except OSError:
                pass


# ---- Live words: one lean pass over the audio spoken so far -------------------------------------------------------

LIVE_MAX_S = 30.0  # the renderer keeps its buffer to about this; a longer clip loses its oldest audio
LIVE_MIN_S = 0.2
LIVE_PAD_S = 0.1  # a Roman Hindi phrase is cut this much wider before the Hindi ear re-reads it


def _live_empty(seconds: float) -> dict:
    return {"ok": True, "text": "", "words": [], "segments": [], "language": "", "languageProbability": None,
            "engine": "faster-whisper", "durationMs": int(seconds * 1000)}  # fmt: skip


def _shifted(words: list[dict], by: float) -> list[dict]:
    return [{"text": w["text"], "start": round(w["start"] + by, 3), "end": round(w["end"] + by, 3)} for w in words]


def _snap_rows(rows: list[dict], hotwords: list[str]) -> list[dict]:
    if not hotwords:
        return rows
    words = [Word(r["text"], float(r["start"]), float(r["end"])) for r in rows]
    return [{"text": w.text, "start": w.start, "end": w.end} for w in snap_hotwords(words, hotwords)]


def _live_script(words: list[dict]) -> str:
    """``hi`` (all Devanagari), ``latin`` (all Latin), ``mixed`` or "" (no letters)."""
    text = " ".join(w["text"] for w in words)
    deva = bool(re.search("[\u0900-\u097f]", text))
    latin = bool(re.search("[A-Za-z]", text))
    return "mixed" if deva and latin else "hi" if deva else "latin" if latin else ""


def transcribe_live(audio: str, language: str, speech_pref: str, extras: dict | None = None) -> dict:
    """Timed words for the audio so far, by the fastest engine that fits, never counted, recorded or loaded for.

    * The Hindi ear reads first when Hindi is chosen or nothing is (auto) and keeps the line by its own score, exactly
      as the final decode does, so a partial and its final agree on who hears it.
    * Otherwise the faster-whisper model that is already resident reads it with word times (English locked to ``en``,
      Hindi to ``hi``, auto left to detect). A model that is not loaded, or a model of medium size or more on the
      processor, is not asked: a guess is never worth a model load or a slow pass (the renderer skips the pass).
    * In auto, a Roman Hindi phrase of a mixed reading is re-read by the Hindi ear alone, so Hindi words come out in
      Devanagari and English words stay Latin, by phrase (never when the owner chose the Roman script). Nothing else
      is routed.
    * Who reads, the lock and the prompt come from ``decide_route``, the plan the final decode follows too: a clear
      English cue (from a resident cue model) skips the Hindi ear and locks ``en``; a caller's ``lock`` wins.
    """
    import numpy as np  # type: ignore

    loaded = load_audio_array(audio)
    clip = np.asarray(loaded, dtype=np.float32).reshape(-1)
    rate = float(PROBE_RATE)
    total = len(clip) / rate
    if total < LIVE_MIN_S:
        return _live_empty(total)
    shift = 0.0
    if total > LIVE_MAX_S:
        shift = total - LIVE_MAX_S
        clip = clip[-int(LIVE_MAX_S * rate) :]
    duration_ms = int(total * 1000)
    check_cancel()
    mode = hindi_ear.listen_mode(language, speech_pref)
    # The same plan as the final decode (``decide_route``): a resident cue model asks the clip's language first on an
    # auto turn, so a partial and its final agree on the ear, the lock and the prompt.
    script = script_pref(extras)
    hard_lock = request_lock(extras)
    cue = None
    if (
        mode == "auto"
        and not hard_lock
        and cue_model_resident()
        and (hindi_ear.ready() or script == "roman")
        and total <= SHORT_DECODE_POLICY["maxClipS"]
    ):
        cue = live_language_cue(clip)
    decision = decide_route(
        language,
        speech_pref,
        cue,
        cue_tier(),
        script,
        hard_lock,
        whisper_ears.model_dir(whisper_ears.HINGLISH_ID) is not None,
    )
    if mode in {"hi", "auto"} and decision.ear == "hindi-ear" and hindi_ear.ready():
        with hindi_ear.with_hotwords(hotword_list((extras or {}).get("hotwords"))):
            heard = hindi_ear.transcribe_words(clip)
        if _ear_loaded():
            touch()
        check_cancel()
        if heard is not None and ear_keeps_live(mode, heard, hotword_list((extras or {}).get("hotwords"))):
            words = _shifted(_snap_rows(heard["words"], hotword_list((extras or {}).get("hotwords"))), shift)
            return {
                "ok": True,
                "text": " ".join(w["text"] for w in words),
                "words": words,
                "segments": [{"start": words[0]["start"], "end": words[-1]["end"]}],
                "language": "hi",
                "languageProbability": None,
                "engine": "hindi-ear",
                "durationMs": duration_ms,
            }
    roman_lane = mode == "auto" and script == "roman" and decision.lock is None
    alt = None if hard_lock else choose_whisper_ear(language, speech_pref, roman_lane)
    if _model is None or (alt is not None and _model_name != alt["path"]) or whisper_ears.is_trelis_path(_model_name):
        # (The Trelis ear needs its own decoder prompt, so a live pass never decodes with it.)
        return {
            "ok": False,
            "reason": "not-ready",
            "error": "The speech model for this listening mode is not loaded yet.",
        }
    if is_heavy_model(_model_name) and _device_name == "cpu":
        return {
            "ok": False,
            "reason": "live-too-heavy",
            "error": "This model is too slow on the processor for live words.",
        }
    if alt is not None:
        lang = alt["decode"]
    elif decision.lock is not None:
        lang = decision.lock
    elif mode in {"en", "hi"}:
        lang = mode  # (a mixed tag such as en-hi or hi-en: a partial stays in its first language, as before)
    elif mode == "auto" and script != "roman":  # never open, as in the final reading (``wants_closed_language``)
        lang = closed_language(cue if cue is not None else live_language_cue(clip))
    else:
        lang = None
    kwargs: dict = {
        "language": lang,
        "vad_filter": True,
        "vad_parameters": dict(VAD_PARAMETERS),
        "beam_size": 1,
        "condition_on_previous_text": False,
        "temperature": 0.0,
        **decode_options({**(extras or {}), "word_timestamps": True}, lang is not None),
    }
    # Vocabulary only, never an instruction, and nothing on an English-locked read (``prompt_for``).
    hint = prompt_for(decision, "", None if mode == "auto" and lang == "hi" else lang)
    if hint:
        kwargs["initial_prompt"] = hint[:800]
    check_cancel()
    segments, info = _model.transcribe(clip, **kwargs)
    rows: list[dict] = []  # {"start", "end", "text", "words"} per kept segment, in the clip's clock
    for seg in segments:
        check_cancel()
        text = (getattr(seg, "text", "") or "").strip()
        if not text or live_segment_is_noise(
            text, getattr(seg, "no_speech_prob", None), getattr(seg, "avg_logprob", None)
        ):
            continue
        if hint and prompt_echo(text, hint):
            continue
        begin, end = float(getattr(seg, "start", 0.0) or 0.0), float(getattr(seg, "end", 0.0) or 0.0)
        words = [
            {"text": str(getattr(w, "word", "") or "").strip(), "start": float(w.start), "end": float(w.end)}
            for w in (getattr(seg, "words", None) or [])
        ]
        words = [w for w in words if w["text"]]
        if not words:
            words = _shifted(hindi_ear.group_words(None, None, max(0.0, end - begin), text), begin)
        rows.append({"start": begin, "end": end, "text": text, "words": words})
    routed = False
    if mode == "auto" and alt is None and decision.rescore_roman and decision.lock is None and hindi_ear.ready():
        for row in rows:
            if not whisper_ears.roman_hindi_segment(row["text"]):
                continue
            lo = max(0.0, row["start"] - LIVE_PAD_S)
            hi = min(len(clip) / rate, row["end"] + LIVE_PAD_S)
            with hindi_ear.with_hotwords(hotword_list((extras or {}).get("hotwords"))):
                heard = hindi_ear.transcribe_words(clip[int(lo * rate) : int(hi * rate)])
            check_cancel()
            if heard and hindi_ear.confident("auto", heard.get("confidence")):
                row["words"] = _shifted(heard["words"], lo)
                routed = True
    words = _shifted([w for row in rows for w in row["words"]], shift)
    spans = [{"start": round(row["start"] + shift, 3), "end": round(row["end"] + shift, 3)} for row in rows]
    script = _live_script(words)
    if routed or script == "mixed":
        spoken, probability = "mixed", None
    else:
        spoken = alt["report"] if alt is not None else (getattr(info, "language", "") or lang or "")
        probability = _language_probability(info)
    return {
        "ok": True,
        "text": " ".join(w["text"] for w in words),
        "words": words,
        "segments": spans,
        "language": spoken,
        "languageProbability": probability,
        "engine": alt["engine"] if alt is not None else "faster-whisper",
        "durationMs": duration_ms,
        "model": _model_name or "",
    }


def _consume_whisper(model, payload, kwargs, on_partial) -> dict:
    """One whisper pass. Segment text is kept even when no-speech is high."""
    check_cancel()
    segments, info = model.transcribe(payload, **kwargs)
    parts: list[str] = []
    rows: list[dict] = []
    no_speech: list[float] = []
    logprobs: list[float] = []
    partials = 0
    for seg in segments:
        check_cancel()
        text = (getattr(seg, "text", "") or "").strip()
        if text:
            parts.append(text)
            begin, end = getattr(seg, "start", None), getattr(seg, "end", None)
            if isinstance(begin, (int, float)) and isinstance(end, (int, float)):
                rows.append({"text": text, "start": float(begin), "end": float(end)})
            partials += 1
            if on_partial and partials <= 12:
                on_partial(" ".join(parts))
        prob = getattr(seg, "no_speech_prob", None)
        if isinstance(prob, (int, float)):
            no_speech.append(float(prob))
        logprob = getattr(seg, "avg_logprob", None)
        if isinstance(logprob, (int, float)):
            logprobs.append(float(logprob))
    joined = " ".join(parts).strip()
    avg = sum(no_speech) / len(no_speech) if no_speech else 0.0
    avg_lp = sum(logprobs) / len(logprobs) if logprobs else None
    duration = getattr(info, "duration", None)
    vad = getattr(info, "duration_after_vad", None)
    vad_ms = int(float(vad) * 1000) if isinstance(vad, (int, float)) else 0
    # The VAD that ran before the decode says how much of the clip was voice; a clip with no such figure is not gated.
    fraction, voiced = vad_evidence(vad, duration)
    kept, note, policy_code = apply_no_speech_policy(
        joined,
        avg,
        avg_lp,
        float(duration) if isinstance(duration, (int, float)) else None,
        speech_fraction=fraction,
        voiced_ms=voiced,
    )
    return {
        "text": kept,
        "noSpeechProb": round(avg, 4),
        "noSpeechNote": note,
        "avgLogprob": round(avg_lp, 4) if avg_lp is not None else None,
        "policyCode": policy_code,
        "vadMs": vad_ms,
        "language": getattr(info, "language", "") or "",
        "languageProbability": _language_probability(info),
        "durationMs": int(float(getattr(info, "duration", 0.0) or 0.0) * 1000),
        "segments": rows if len(rows) == partials else [],
    }


# ---- Long form: a long utterance is cut at its silences, read in pieces and joined again --------------------------

LONGFORM_TRIGGER_S = 30.0  # Whisper reads up to 30 s in one window; a longer clip is chunked
LONGFORM_CHUNK_S = 25.0  # the longest piece
LONGFORM_OVERLAP_S = 1.0  # each piece starts this far before the previous one ended
LONGFORM_MIN_CHUNK_S = 4.0  # a silence closer than this to the piece's start is not a cut point
LONGFORM_MIN_SILENCE_S = 0.3
LONGFORM_FRAME_S = 0.02
LONGFORM_HOLD_S = 0.15  # after a cut with no silence, words ending this close to it are heard again in the next piece
LONGFORM_KEPT_WORDS = 50_000


def is_longform(seconds: float) -> bool:
    return seconds > LONGFORM_TRIGGER_S


def silence_runs(samples, rate: int = RATE, min_silence_s: float = LONGFORM_MIN_SILENCE_S) -> list[tuple[float, float]]:
    """(start, end) seconds of every pause of at least ``min_silence_s``, judged by frame energy against the clip's
    own loud level (a tenth of it, never under 0.003)."""
    import numpy as np  # type: ignore

    clip = np.asarray(samples, dtype=np.float32).reshape(-1)
    frame = max(1, int(rate * LONGFORM_FRAME_S))
    count = len(clip) // frame
    if count == 0:
        return []
    rms = np.sqrt(np.mean(np.square(clip[: count * frame].reshape(count, frame)), axis=1))
    quiet = rms < max(0.003, 0.1 * float(np.percentile(rms, 90)))
    runs: list[tuple[float, float]] = []
    begin: int | None = None
    for index, is_quiet in enumerate([*quiet.tolist(), False]):
        if is_quiet and begin is None:
            begin = index
        elif not is_quiet and begin is not None:
            if (index - begin) * LONGFORM_FRAME_S >= min_silence_s:
                runs.append((begin * LONGFORM_FRAME_S, index * LONGFORM_FRAME_S))
            begin = None
    return runs


def plan_chunks(
    samples,
    rate: int = RATE,
    *,
    max_s: float = LONGFORM_CHUNK_S,
    overlap_s: float = LONGFORM_OVERLAP_S,
    min_chunk_s: float = LONGFORM_MIN_CHUNK_S,
    pauses: list[tuple[float, float]] | None = None,
) -> list[dict]:
    """Pieces of at most ``max_s`` seconds, each cut in the middle of the latest pause that fits, else hard at
    ``max_s``. A piece starts ``overlap_s`` before the previous one ended. ``cut`` says how a piece ends:
    "silence", "hard" or "end". ``pauses`` are (start, end) seconds of the quiet stretches to cut in (from the voice
    model, see ``longform_pauses``); without them the clip's own energy decides."""
    total = len(samples) / rate
    if total <= 0:
        return []
    if not (max_s > overlap_s + min_chunk_s > 0):
        raise ValueError("max_s must exceed overlap_s plus min_chunk_s")
    middles = [(a + b) / 2 for a, b in (silence_runs(samples, rate) if pauses is None else pauses)]
    pieces: list[dict] = []
    start = 0.0
    while True:
        if total - start <= max_s:
            pieces.append({"start": round(start, 3), "end": round(total, 3), "cut": "end"})
            return pieces
        limit = start + max_s
        fits = [p for p in middles if start + min_chunk_s <= p <= limit]
        cut, kind = (max(fits), "silence") if fits else (limit, "hard")
        pieces.append({"start": round(start, 3), "end": round(cut, 3), "cut": kind})
        start = cut - overlap_s


def longform_pauses(samples, language: str | None = None, rate: int = RATE) -> list[tuple[float, float]] | None:
    """The quiet stretches of a long clip as the Silero voice model hears them: the gaps between its speech spans
    (cut at ``LONGFORM_CHUNK_S`` at the best silence, so an unbroken run still has cut points). A clip with no speech
    is one long pause. None when the model, numpy or onnxruntime is missing: the caller plans from energy instead."""
    try:
        import vad_onnx

        stream = vad_onnx.SileroStream()
        probs = speech_segments.frame_probabilities(samples, stream, tick=check_cancel)
    except Exception:  # noqa: BLE001 — no model, no runtime or a broken frame: the energy plan stays (a cancel is a BaseException and passes)
        return None
    options = speech_segments.options_for_language(language, max_speech_s=LONGFORM_CHUNK_S)
    spans = speech_segments.speech_spans(probs, len(samples), options, rate)
    if not spans:
        return [(0.0, len(samples) / rate)]
    return speech_segments.silence_gaps(spans, rate, options.min_cut_silence_ms / 1000)


def _spread_words(text: str, begin: float, end: float) -> list[Word]:
    words = text.split()
    if not words:
        return []
    step = max(0.0, end - begin) / len(words)
    return [Word(w, begin + i * step, begin + (i + 1) * step) for i, w in enumerate(words)]


def _segment_words(seg, shift: float) -> list[Word]:
    """The segment's words on the whole clip's clock; spread over the segment when the model gave no word times."""
    begin = float(getattr(seg, "start", 0.0) or 0.0) + shift
    end = float(getattr(seg, "end", 0.0) or 0.0) + shift
    timed = [
        Word(str(getattr(w, "word", "") or "").strip(), float(w.start) + shift, float(w.end) + shift)
        for w in (getattr(seg, "words", None) or [])
    ]
    timed = [w for w in timed if w.text]
    return timed or _spread_words((getattr(seg, "text", "") or "").strip(), begin, end)


def _seam_filter(words: list[Word], last_end: float | None) -> list[Word]:
    """Drop what the previous piece already said: a word whose middle falls inside the committed time."""
    if last_end is None:
        return words
    return [w for w in words if w.start is None or w.end is None or (w.start + w.end) / 2 > last_end]


def _consume_longform(model, samples, kwargs: dict, hint: str, on_partial) -> dict:
    """One utterance of any length, read piece by piece. Every piece is decoded with word times and the last 200
    characters already said as its prompt; the pieces are joined by the same seam logic the streaming ear commits
    with (a word is kept once, a repeat of the last words at the seam is dropped). Same result shape as
    ``_consume_whisper``."""
    total = len(samples) / RATE
    pieces = plan_chunks(samples, pauses=longform_pauses(samples, kwargs.get("language")))
    committer = LocalAgreementCommitter(max_kept_words=LONGFORM_KEPT_WORDS)
    rows: list[dict] = []
    no_speech: list[float] = []
    logprobs: list[float] = []
    voiced = 0.0
    language, probability = "", None
    for index, piece in enumerate(pieces):
        check_cancel()
        carry = committer.prompt()
        options = {**kwargs, "word_timestamps": True, "hallucination_silence_threshold": HALLUCINATION_SILENCE_S}
        prompt = carry or hint
        if prompt:
            options["initial_prompt"] = prompt[:800]
        else:
            options.pop("initial_prompt", None)
        begin = piece["start"]
        segments, info = model.transcribe(samples[int(begin * RATE) : int(piece["end"] * RATE)], **options)
        heard: list[Word] = []
        for seg in segments:
            check_cancel()
            text = (getattr(seg, "text", "") or "").strip()
            ns = getattr(seg, "no_speech_prob", None)
            lp = getattr(seg, "avg_logprob", None)
            if isinstance(ns, (int, float)):
                no_speech.append(float(ns))
            if isinstance(lp, (int, float)):
                logprobs.append(float(lp))
            if text and not live_segment_is_noise(text, ns, lp):
                heard.extend(_segment_words(seg, begin))
        after_vad = getattr(info, "duration_after_vad", None)
        voiced += float(after_vad) if isinstance(after_vad, (int, float)) else 0.0
        if not language:
            language = getattr(info, "language", "") or ""
            probability = _language_probability(info)
        if piece["cut"] == "hard":
            heard = [w for w in heard if w.end is None or w.end <= piece["end"] - LONGFORM_HOLD_S]
        last = committer.all_committed[-1].stamp if committer.all_committed else None
        committer.insert(_seam_filter(heard, last))
        said = committer.finalize()
        if said:
            rows.append({"text": join_words(said), "start": said[0].start, "end": said[-1].end})
        if index + 1 < len(pieces):
            committer.trim_at(pieces[index + 1]["start"])
        if on_partial and rows:
            on_partial(" ".join(r["text"] for r in rows))
    text = " ".join(r["text"] for r in rows)
    avg = sum(no_speech) / len(no_speech) if no_speech else 0.0
    avg_lp = sum(logprobs) / len(logprobs) if logprobs else None
    fraction, voiced_ms = vad_evidence(min(voiced, total), total)
    kept, note, policy_code = apply_no_speech_policy(
        text, avg, avg_lp, total, speech_fraction=fraction, voiced_ms=voiced_ms
    )
    return {
        "text": kept,
        "noSpeechProb": round(avg, 4),
        "noSpeechNote": note,
        "avgLogprob": round(avg_lp, 4) if avg_lp is not None else None,
        "policyCode": policy_code,
        "vadMs": int(min(voiced, total) * 1000),
        "language": language,
        "languageProbability": probability,
        "durationMs": int(total * 1000),
        "segments": rows if kept == text else [],
        "chunks": len(pieces),
    }


def _language_probability(info) -> float | None:
    value = getattr(info, "language_probability", None)
    return round(float(value), 3) if isinstance(value, (int, float)) else None


# Whisper guesses the language from the first seconds. On a short Hinglish phrase the guess is often English with a low
# probability, and the English decode then makes up fluent English that was never said ("I'm going to get a car").
LANGUAGE_CONFIDENT = 0.85
# Languages Whisper tends to name when it hears Hindi mixed with English.
LANGUAGE_RECHECK = frozenset({"en", "hi", "ur", "ne", "mr", "bn", "pa", "gu", "sa"})
# A second reading must be this much more likely, per token, before it replaces the first.
LANGUAGE_LOGPROB_MARGIN = 0.08
# ... and this much when the first reading is in Latin letters: a Devanagari spelling of English often scores a little
# better than the English itself, so a Latin line needs clear evidence before it is turned into Hindi.
LANGUAGE_LATIN_MARGIN = 0.2
# Only short clips are read twice: the second decode is the price of a better guess, so it must stay quick.
LANGUAGE_RECHECK_MAX_MS = 15_000


def should_recheck_language(first: dict, language_locked: bool) -> bool:
    """True when the language was guessed, the guess was weak, and there is something to read twice."""
    if language_locked:
        return False
    if not (first.get("text") or "").strip():
        return False
    probability = first.get("languageProbability")
    if not isinstance(probability, (int, float)) or probability >= LANGUAGE_CONFIDENT:
        return False
    # A long clip gives the language guess plenty to go on, and a second full decode would cost seconds.
    if int(first.get("durationMs") or 0) > LANGUAGE_RECHECK_MAX_MS:
        return False
    return (first.get("language") or "") in LANGUAGE_RECHECK


def choose_language_pass(first: dict, second: dict) -> tuple[dict, str]:
    """Keep the reading the model was more sure of, per token, and say which one won and why."""
    text = (second.get("text") or "").strip()
    if not text:
        return first, "kept the first reading: the second was empty"
    a, b = first.get("avgLogprob"), second.get("avgLogprob")
    if not isinstance(b, (int, float)):
        return first, "kept the first reading: the second had no confidence score"
    was = first.get("language") or "?"
    now = second.get("language") or "hi"
    margin = LANGUAGE_LATIN_MARGIN if script_of(first.get("text") or "") == "latin" else LANGUAGE_LOGPROB_MARGIN
    if isinstance(a, (int, float)) and b <= a + margin:
        return first, f"kept the first reading ({was}): not clearly worse than Hindi"
    note = f"switched from {was} to {now}: the second reading was more certain"
    return {**second, "languageNote": note}, note


def rescore_segments(
    first: dict, samples, language: str, speech_pref: str, decode, keep_roman: bool = False
) -> tuple[dict, str]:
    """One forced-language look per segment whose language differs from the reading's (Hindi in Devanagari, English
    in Latin, Roman Hindi read as Hindi), so a Hinglish utterance is not written in one script. ``decode(clip, lang)``
    is one Whisper pass; a segment keeps its first text unless the new one is in the right script and length.
    ``keep_roman`` (the owner chose the Roman Hinglish script) leaves Roman-Hindi segments as they were heard."""
    rows = first.get("segments") or []
    text = (first.get("text") or "").strip()
    if samples is None or not rows or not text or " ".join(r["text"] for r in rows).strip() != text:
        return first, ""
    mode = turn_mode(speech_pref or language)
    if keep_roman and mode != "en":
        mode = ROMAN_MODE
    plans = plan_rescore(rows, first.get("language") or None, mode)
    if not plans:
        return first, ""

    def one(plan) -> dict:
        check_cancel()
        return decode(samples[int(plan.start * RATE) : int(plan.end * RATE)], plan.language)

    rows, changed = apply_rescore(rows, plans, one)
    if not changed:
        return first, ""
    note = f"read {changed} segment(s) again in their own language"
    return {**first, "text": " ".join(r["text"] for r in rows), "segments": rows, "rescored": changed}, note


TOO_SHORT_MS = 300
# A word as short as "haan" or "ruko" (120 ms of voice up) reaches the decode; the short-clip rule judges it after.
VAD_PARAMETERS = {
    "threshold": 0.35,
    "min_silence_duration_ms": 700,
    "speech_pad_ms": 400,
    "min_speech_duration_ms": 120,
}

_counters: dict = {"heard": 0, "dropped": {}}


def note_outcome(code: str) -> None:
    """Count one utterance: heard when the code is empty, else dropped by that code."""
    if _provisional_pass:
        return
    if not code:
        _counters["heard"] += 1
        return
    dropped = _counters["dropped"]
    dropped[code] = int(dropped.get(code, 0)) + 1


def counters_payload() -> dict:
    dropped = {code: int(_counters["dropped"].get(code, 0)) for code in voice_runtime.DROP_CODES}
    return {"heard": int(_counters["heard"]), "dropped": dropped, "droppedTotal": sum(dropped.values())}


def drop_code(
    text: str,
    *,
    duration_ms: int | None = None,
    rms_dbfs: float | None = None,
    denoise_note: str = "",
    vad_ms: int | None = None,
    policy_code: str = "",
    echoed_prompt: bool = False,
) -> str:
    """One reason code for an utterance that produced no text. A real transcript has none."""
    if (text or "").strip() and not echoed_prompt:
        return ""
    if duration_ms is not None and duration_ms <= 0:
        return "no-frames"
    if duration_ms is not None and duration_ms < TOO_SHORT_MS:
        return "too-short"
    if denoise_note:
        return "denoise-skipped"
    if policy_code in {"low-confidence", "no-speech"}:
        return policy_code
    if rms_dbfs is not None and float(rms_dbfs) <= -50.0:
        return "no-speech"
    if vad_ms is not None and vad_ms <= 0:
        return "no-speech"
    return "empty"


def _finish_hearing(hearing: dict, pass_row: dict, hint: str, passes: list[str]) -> dict:
    text = (pass_row.get("text") or "").strip()
    echoed = prompt_echo(text, hint)
    if echoed:
        text = ""
    reason = empty_transcript_reason(
        text,
        hearing.get("rmsDbfs"),
        denoise_note=str(hearing.get("denoiseNote") or ""),
        used_collapsed=not hearing.get("usedOriginal"),
        vad_ms=pass_row.get("vadMs"),
        no_speech=pass_row.get("noSpeechProb"),
        echoed_prompt=echoed,
    )
    code = drop_code(
        text,
        duration_ms=hearing.get("durationMs"),
        rms_dbfs=hearing.get("rmsDbfs"),
        denoise_note=str(hearing.get("denoiseNote") or ""),
        vad_ms=pass_row.get("vadMs"),
        policy_code=str(pass_row.get("policyCode") or ""),
        echoed_prompt=echoed,
    )
    note_outcome(code)
    device = choose_stt_device(cuda_runtime_ready())
    hearing.update(
        {
            "dropCode": code,
            "avgLogprob": pass_row.get("avgLogprob"),
            "vadMs": pass_row.get("vadMs"),
            "noSpeechProb": pass_row.get("noSpeechProb"),
            "model": _model_name or "",
            "device": _device_name or device["device"],
            "compute": _compute_type or device["compute_type"],
            "language": pass_row.get("language") or "",
            "promptUsed": bool(hint) and HEARING_NO_VAD not in passes and HEARING_ORIGINAL not in passes,
            "emptyReason": reason,
            "passes": passes,
            "noSpeechNote": pass_row.get("noSpeechNote") or "",
        }
    )
    return hearing


def _record_hearing(hearing: dict, original, cleaned, keep_wav: bool) -> None:
    """One JSON line per utterance. WAVs stay off unless the owner asks."""
    if paths.known_root() is None:
        return
    folder = paths.place("debug", "reports")
    try:
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / "voice-hearing.jsonl"
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(hearing, ensure_ascii=False) + "\n")
        if path.stat().st_size > 200_000:
            lines = path.read_text(encoding="utf-8").splitlines()[-200:]
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        if keep_wav:
            _stash_utterance_wavs(folder / "utterances", original, cleaned)
    except OSError:
        return


_STASH_NAME = re.compile(r"^(\d+)-(?:raw|denoised)\.wav$")
_STASH_KEEP = 5  # utterances, each a raw and a denoised file


def _stash_utterance_wavs(folder: Path, original, cleaned) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    stamped = [(int(m.group(1)), path) for path in folder.glob("*.wav") if (m := _STASH_NAME.match(path.name))]
    # One past the highest number on disk, so trimming old files never makes a new utterance reuse a name.
    stamp = f"{max((n for n, _ in stamped), default=-1) + 1:05d}"
    _write_float_wav(folder / f"{stamp}-raw.wav", original)
    _write_float_wav(folder / f"{stamp}-denoised.wav", cleaned if cleaned is not None else original)
    stamped.extend((int(stamp), folder / f"{stamp}-{kind}.wav") for kind in ("raw", "denoised"))
    newest = sorted({n for n, _ in stamped})[-_STASH_KEEP:]
    for number, old in stamped:
        if number not in newest:
            try:
                old.unlink()
            except OSError:
                continue


def _write_float_wav(path: Path, samples) -> None:
    import numpy as np  # type: ignore

    audio = np.asarray(samples if samples is not None else [], dtype=np.float32).reshape(-1)
    pcm = np.clip(np.round(audio * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(PROBE_RATE)
        handle.writeframes(pcm.tobytes())


def _transcribe_prepared(
    audio: str,
    samples,
    model_name: str,
    language: str,
    initial_prompt: str,
    on_partial,
    speech_pref: str,
    owner_size: str = "",
    model_path: str = "",
    hearing: dict | None = None,
    original=None,
    extras: dict | None = None,
) -> dict:
    engine = "faster-whisper"
    moon_text = None
    own_model = ""  # the model name of an own English ear that heard the turn
    swift_text, swift_tried = None, False
    pro_tried = False  # Hinglish Pro already read this clip: a second pass does not decode it again
    # The Trelis mixed-script ear is asked for by name and checked for files and hardware; None is the engine of today.
    trelis, trelis_skipped = whisper_ears.trelis_verdict(extras, cuda_runtime_ready)
    # One route per turn: the Hindi ear, or whisper with the turn's language already known (no language guess).
    prior = str((extras or {}).get("turn_prior") or "")  # (the worker puts it there: see ``_transcribe_file``)
    route = route_turn(language, speech_pref, prior, bool((extras or {}).get("route_open")))
    script = script_pref(extras)
    hard_lock = request_lock(extras)
    if hard_lock:
        # A caller's hard lock (the hearing self-test, the loopback): Whisper alone, in that language, no escape.
        route = Route(False, hard_lock, f"lock-{hard_lock}", None, "")
    # The owner's manual ear for this language (Settings, Voice, Engines (manual)); Auto sends none and nothing changes.
    pick = ear_pick.plan((extras or {}).get("ear_pick"), hindi_ear.listen_mode(language, speech_pref))
    own_whisper_dir = own_whisper.folder_of(extras)  # his own Whisper folder reads the whole turn, in any language
    if own_whisper_dir:
        pick = ear_pick.Plan(own_whisper.PICK, ear_pick.GENERIC, "", "")
        trelis, trelis_skipped = None, ""
    own_ears_off = pick.action in {ear_pick.GENERIC, ear_pick.WHISPER_EAR}  # a faster-whisper pick: no own ear first

    def retry(options: dict | None = None) -> dict:
        chosen = options if options is not None else extras
        if swift_tried:  # Ear Swift already read this clip: a second pass does not decode it again
            chosen = {**(chosen or {}), "swift_done": True}
        if pro_tried:
            chosen = {**(chosen or {}), "pro_done": True}
        return _transcribe_prepared(
            audio, samples, model_name, language, initial_prompt, on_partial, speech_pref,
            owner_size, model_path, hearing, original, chosen,
        )  # fmt: skip

    if (
        trelis is None
        and pick.action != ear_pick.GENERIC
        and english_final_allowed(language, speech_pref, route)
        and (pick.action == ear_pick.ENGLISH_FIRST or not live_ear_outranks_english_ears())
        and samples is not None
    ):
        moon_text, engine, own_model = english_final(
            samples, on_partial, pick.asked if pick.action == ear_pick.ENGLISH_FIRST else ""
        )
    hindi_text = None
    ear_note = ""
    ear_heard: dict | None = None  # the ear's line and cue behind an English gate, handed to the open re-read
    gate_why, ear_unsure, gate_english = "", False, False
    skip_note = ""  # the Hindi ear could not open for this turn: said in the reply, never a silent English decode
    pre_cue: dict | None = None  # the clip's language guess asked before the ear (``early_cue_wanted``)
    pre_cue_known = False
    if (
        trelis is None
        and not own_ears_off
        and not moon_text
        and script == "roman"
        and route.why in {"ear-first", "open"}
        and hindi_ear.listen_mode(language, speech_pref) == "auto"
    ):
        # The owner chose the Roman Hinglish script: the Hindi ear (Devanagari only) never reads an auto turn. Clear
        # English is read locked to English; everything else goes to the Hinglish lane (the Roman Hinglish ear when it
        # is installed, else Whisper with the language open), and no Roman segment is read again as Hindi. The open
        # escape of a poor English-locked read goes straight to the Hinglish lane (never to the Hindi ear).
        first_read = route.why == "ear-first"
        if (
            first_read
            and samples is not None
            and cue_model_resident()
            and len(samples) / RATE <= SHORT_DECODE_POLICY["maxClipS"]
        ):
            pre_cue, pre_cue_known = ear_language_cue(samples), True
        if first_read and hindi_ear.cue_verdict(pre_cue) == "en":
            route = Route(False, "en", "cue-en", LOCK_FLOORS["cue-en"], "")
            note_skip("hindi-ear-cue-en")
            ear_note = "the clip's own language guess said English: faster-whisper heard it locked to English"
        else:
            route = Route(False, None, "hinglish-lane", None, "")
        check_cancel()
    ear_read: tuple[str | None, float | None] | None = None  # what the Hindi ear read of this clip already
    if trelis is None and not own_ears_off and not moon_text and samples is not None and not hard_lock:
        short, ear_read = short_final(samples, language, speech_pref, extras)
        if short:
            return _heard(
                {
                    "ok": True,
                    "text": short[0],
                    "language": short[1],
                    "durationMs": 0,
                    "model": "indicconformer-hi-int8",
                    "noSpeechProb": 0.0,
                    "loadCount": _load_count,
                    "engine": "hindi-ear",
                    "turnProbability": None,
                },
                hearing,
                {"text": short[0], "vadMs": None, "noSpeechProb": 0.0, "language": short[1], "noSpeechNote": ""},
                "",
                ["hindi-ear"],
            )
        check_cancel()
    stream_text = str((extras or {}).get("stream_text") or "")
    if stream_text:
        # The streaming ear heard English. It guesses the language on the first sound and then stays with it: "Bharat
        # ki rajdhani kya hai" came out as "What is the king of Bharat?", "Notepad khol do" as "Not a bad cold though".
        # When the Hindi ear is sure of Hindi words the clip is read the usual way; else the streaming line stands.
        words = hotword_list((extras or {}).get("hotwords"))
        if ear_read is None and samples is not None and script != "roman" and hindi_ear.ready():
            with hindi_ear.with_hotwords(words):
                ear_read = hindi_ear.transcribe(samples), hindi_ear.last_confidence()
        if ear_read is None or not hindi_ear.outvotes_cue(*ear_read, words, {"en": 0.5}):
            return _heard(
                {
                    "ok": True,
                    "text": stream_text,
                    "language": "en",
                    "durationMs": 0,
                    "model": "stream-ear-nemotron",
                    "noSpeechProb": 0.0,
                    "loadCount": _load_count,
                    "engine": "stream-ear",
                    "turnProbability": None,
                },
                hearing,
                {"text": stream_text, "vadMs": None, "noSpeechProb": 0.0, "language": "en", "noSpeechNote": ""},
                "",
                ["stream-ear"],
            )
        check_cancel()
    if (
        trelis is None
        and not own_ears_off
        and not moon_text
        and not swift_text
        and not pre_cue_known
        and early_cue_wanted(route, language, speech_pref, extras, samples)
    ):
        # The ear reads first: a line it is sure is Hindi or Hinglish needs no language guess at all (without a card the
        # guess costs three times the reading, and "Friday, abhi time kya hua hai" was guessed to be English). Any other
        # line asks the clip: clear English is read by the owner's model locked to English (no language pass, no
        # Hinglish prompt); clear Hindi and an unclear clip keep the ear's line, with this guess handed to its English
        # gate. A locked read under the cue floor still goes to the open route, which puts the ear first again.
        words = hotword_list((extras or {}).get("hotwords"))
        if ear_read is None:
            with hindi_ear.with_hotwords(words):
                line = hindi_ear.transcribe(samples)
            if not hindi_ear.last_skip():  # (an ear that could not open is asked again below, which says why)
                ear_read = line, hindi_ear.last_confidence()
        if ear_read is not None and hindi_ear.surely_english(*ear_read, words):
            route = Route(False, "en", "cue-en", LOCK_FLOORS["cue-en"], "")
            note_skip("hindi-ear-cue-en")
            ear_note = "the Hindi ear could make no Hindi of it: faster-whisper heard it locked to English"
        elif ear_read is None or not hindi_ear.outvotes_cue(*ear_read, words):
            check_cancel()
            pre_cue, pre_cue_known = ear_language_cue(samples), True
            if hindi_ear.cue_verdict(pre_cue) == "en" and not (
                ear_read is not None and hindi_ear.outvotes_cue(*ear_read, words, pre_cue)
            ):
                doubted = ear_read is not None and hindi_ear.doubts_english(*ear_read, words)
                floor = hindi_ear.DOUBTED_ENGLISH_LOGPROB if doubted else LOCK_FLOORS["cue-en"]
                route = Route(False, "en", "cue-en", floor, "")
                note_skip("hindi-ear-cue-en")
                ear_note = "the clip's own language guess said English: faster-whisper heard it locked to English"
        check_cancel()
    if trelis is None and pick.action == ear_pick.SWIFT_FIRST and not moon_text and samples is not None:
        # The owner picked FRIDAY Ear Swift for Hindi: it reads before the Hindi ear. When it cannot (not installed,
        # refused, silent) the Hindi ear and the usual order follow, and the reply says the pick was not honoured.
        swift_tried = True
        swift_text = swift_final(samples, "hi", hotword_list((extras or {}).get("hotwords")))
        if swift_text:
            engine = SWIFT.engine
    if trelis is None and not moon_text and not swift_text and not own_ears_off and samples is not None and route.ear:
        # Hindi chosen, or no language chosen, and FRIDAY's Hindi ear on disk: it hears first and faster-whisper
        # answers if it cannot, or if the ear itself is unsure (English or mixed speech comes out as Devanagari
        # words that mean nothing, and its own token scores say so).
        # A re-read of the same clip: the ear's line and cue are not decoded again.
        held = (extras or {}).get("ear_heard")
        if held:
            hindi_text, ear_conf = held["text"], held["confidence"]
        elif ear_read is not None:
            hindi_text, ear_conf = ear_read
        else:
            ear_was_open, ear_started = _ear_loaded(), _now()
            with hindi_ear.with_hotwords(hotword_list((extras or {}).get("hotwords"))):
                hindi_text = hindi_ear.transcribe(samples)
            ear_conf = hindi_ear.last_confidence()
            skipped = hindi_ear.last_skip()
            if skipped:
                why = "low memory" if skipped == "low-memory" else "its files cannot be opened"
                skip_note = f"the Hindi ear could not open ({why}): faster-whisper heard it"
            if _ear_loaded():
                if not ear_was_open:
                    # The first reading opens the ear, so this time includes that one decode.
                    _load_ms[HINDI_EAR_NAME] = int((_now() - ear_started) * 1000)
                touch()
            check_cancel()
        mode = hindi_ear.listen_mode(language, speech_pref)
        if (
            hindi_text
            and not hindi_ear.confident(mode, ear_conf)
            and not (
                not is_heavy_model(model_name or _model_name)
                and hindi_ear.cue_verdict(pre_cue) != "en"
                and hindi_ear.stands_on_its_words(hindi_text, ear_conf, hotword_list((extras or {}).get("hotwords")))
            )
        ):
            hindi_text, ear_unsure = None, True
            note_fallback("hindi-ear-to-whisper")
            ear_note = "the Hindi ear was unsure (English or mixed speech): faster-whisper heard it"
        if hindi_text and mode == "auto":
            # A sure-sounding line can still be English spelled in Devanagari: its own words judge it, and only a
            # line they cannot tell costs a language guess on its first seconds (from a model already resident).
            ear_line = hindi_text
            gate = hindi_ear.english_gate(hindi_text, ear_conf, hotword_list((extras or {}).get("hotwords")))
            cue_known = bool(held) and "cue" in held
            cue = held["cue"] if held and cue_known else None
            if not cue_known and pre_cue_known:
                cue, cue_known = pre_cue, True  # asked before the ear: never asked twice
            if gate["verdict"] == "listen":
                if not cue_known:
                    cue, cue_known = ear_language_cue(samples), True
                gate = hindi_ear.settle_gate(gate, cue, prior)
                check_cancel()
            if gate["verdict"] == "english":
                hindi_text, gate_english, gate_why = None, True, str(gate["why"])
                if not held:
                    note_fallback("hindi-ear-english-gate")
                ear_note = f"the Hindi ear wrote English in Devanagari ({gate['why']}): faster-whisper heard English"
                ear_heard = {"text": ear_line, "confidence": ear_conf, **({"cue": cue} if cue_known else {})}
        if not hindi_text and not held and not swift_tried and not (extras or {}).get("swift_done"):
            # FRIDAY Ear Swift reads what the Hindi ear left (not installed, refused, unsure, or English in Devanagari).
            swift_tried = True
            swift_text = swift_final(samples, mode, hotword_list((extras or {}).get("hotwords")))
        if hindi_text:
            engine = "hindi-ear"
            # Punctuation runs on the kept line only (the ear returns it raw): a refused line never paid for it.
            hindi_text = snap_text(hindi_ear.punctuate(hindi_text), hotword_list((extras or {}).get("hotwords")))
        elif swift_text:
            engine = SWIFT.engine
        elif gate_english:
            route = route_after_english_gate(route, gate_why)
        elif not skip_note:
            # The ear listened and kept nothing: after an English turn that is English, not Hindi; a line it was unsure
            # of, with no English before it, is read by the base model first with the language open. An ear that never
            # opened heard nothing, so the turn before it does not lock this one to English.
            route = lane_after_ear(lock_after_ear(route, prior, mode), mode, ear_unsure)
    turn_probability = None
    # The end-of-turn score is informational here (the capture already closed the turn), so it is read only when asked
    # for: it used to run before every decode and add its own model run to the wait for the words.
    if samples is not None and (extras or {}).get("turn_score") is True:
        try:
            scored = voice_runtime.score_turn(samples, 16000)
            if isinstance(scored.get("probability"), (int, float)):
                turn_probability = float(scored["probability"])
        except Exception:
            turn_probability = None
    if moon_text:
        return _heard(
            {
                "ok": True,
                "text": moon_text,
                "language": "en",
                "durationMs": 0,
                "model": own_model or "moonshine-tiny-streaming",
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": engine,
                "turnProbability": turn_probability,
            },
            hearing,
            {"text": moon_text, "vadMs": None, "noSpeechProb": 0.0, "language": "en", "noSpeechNote": ""},
            "",
            ["moonshine" if engine == "moonshine-en" else engine],
        )
    if swift_text:
        swift_language = SWIFT.last_language()
        return _heard(
            {
                "ok": True,
                "text": swift_text,
                "language": swift_language,
                "durationMs": 0,
                "model": SWIFT.model,
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": engine,
                "turnProbability": turn_probability,
            },
            hearing,
            {"text": swift_text, "vadMs": None, "noSpeechProb": 0.0, "language": swift_language, "noSpeechNote": ""},
            "",
            [engine],
        )
    if hindi_text:
        return _heard(
            {
                "ok": True,
                "text": hindi_text,
                "language": "hi",
                "durationMs": 0,
                "model": "indicconformer-hi-int8",
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": engine,
                "turnProbability": turn_probability,
            },
            hearing,
            {"text": hindi_text, "vadMs": None, "noSpeechProb": 0.0, "language": "hi", "noSpeechNote": ""},
            "",
            ["hindi-ear"],
        )
    # FRIDAY Ear Hinglish Pro reads the explicit Roman Hinglish mode before the Hinglish ear and the speech model of
    # today, when its certified folder is installed; a refusal, a failure or silence hands the turn on unchanged.
    pro_text = None
    if trelis is None and samples is not None and not own_ears_off and not (extras or {}).get("pro_done"):
        pro_tried = True
        pro_text = hinglish_pro_final(samples, language, speech_pref, hotword_list((extras or {}).get("hotwords")))
    if pro_text:
        return _heard(
            {
                "ok": True,
                "text": pro_text,
                "language": "hi",
                "languageNote": "Hinglish Pro ear: Roman letters",
                "durationMs": 0,
                "model": HINGLISH_PRO.model,
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": HINGLISH_PRO.engine,
                "turnProbability": turn_probability,
            },
            hearing,
            {"text": pro_text, "vadMs": None, "noSpeechProb": 0.0, "language": "hi", "noSpeechNote": ""},
            "",
            [HINGLISH_PRO.engine],
        )
    # An optional ear (Hinglish in Roman letters, or the Hindi fallback) listens only when its mode is chosen and its
    # pinned files are on disk; any load or decode failure is remembered and the engine of today hears the utterance.
    check_cancel()  # the ear is done and nothing was heard: do not open a model for a decode nobody wants
    if trelis:
        alt = trelis
    elif pick.action == ear_pick.GENERIC:
        alt = None  # the owner picked a faster-whisper size: the generic model of that size, no own folder
    elif pick.asked == "hindi-fallback-ear" and pick.action == ear_pick.WHISPER_EAR:
        alt = whisper_ears.choose(language, speech_pref, False, True)  # (the backup is chosen only when the ear is not)
    else:
        alt = choose_whisper_ear(language, speech_pref, route.why == "hinglish-lane")
    # The one plan of this utterance (``decide_route``), now that the route and the cue are known.
    decision = decide_route(
        language,
        speech_pref,
        pre_cue if pre_cue_known else None,
        cue_tier(),
        script,
        hard_lock,
        alt is not None and alt["id"] == whisper_ears.HINGLISH_ID,
    )
    if route.why == "open":
        # The escape of a poor locked read is the route of before: it guesses, with the vocabulary, and a weak guess may
        # be read again in Hindi (Hindi said while English was chosen), unless the owner chose the Roman script.
        decision = decision._replace(prompt=True, recheck=script != "roman")
    model = None
    if alt is not None:
        try:
            model = get_model(alt["id"], alt["path"], **({"compute_type": alt["compute_type"]} if trelis else {}))
        except Exception:  # noqa: BLE001 — the generic model answers instead
            whisper_ears.mark_failed(alt["id"])
            note_fallback("ear-to-generic")
            if trelis:
                return retry()  # the Hinglish and Hindi ears and the generic model answer, as without the option
            alt = None
    requested_model = owner_model(owner_size, model_name)
    if own_whisper_dir:
        requested_model = Path(own_whisper_dir).name
        model = get_model(requested_model, own_whisper_dir)

    def open_owner_model():
        return get_model(requested_model, model_path or None, **auto_flag(owner_size))

    # (``multilingual``, off by default, is the owner's own wish for a guess on every segment.)
    by_segment = (extras or {}).get("multilingual") is True
    open_turn = closing = (
        alt is None and not by_segment and wants_closed_language(route, language, speech_pref, script, samples)
    )
    said = ear_heard or (extras or {}).get("ear_heard") or {}
    clip_cue: dict | None = pre_cue if pre_cue_known else said.get("cue")
    if closing:
        if clip_cue is None and not gate_english:
            clip_cue = ear_language_cue(samples)
        if gate_english or clip_cue is not None:
            lock = closed_language(clip_cue, gate_english)
            route = route._replace(lock=lock, lane=route.lane if lock == "en" else "")
            closing = False
    fast = None  # the base model of a short English final: the owner's model is opened only if it is not sure
    if model is None and alt is None and not closing and short_final_lane(route, samples, owner_size, requested_model):
        fast = fast_english_model()
        model = fast
    try:
        if model is None:
            model = open_owner_model()
    except Exception:
        # Windows speech may be served online: not while Local mode or privacy mode forbids online-backed speech.
        windows_text = None if (extras or {}).get("no_online_speech") else transcribe_windows(audio)
        if not windows_text:
            raise
        note_fallback("model-to-windows-speech")
        return _heard(
            {
                "ok": True,
                "text": windows_text,
                "language": "",
                "durationMs": 0,
                "model": "windows-speech",
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": "windows-speech",
                "turnProbability": turn_probability,
            },
            hearing,
            {"text": windows_text, "vadMs": None, "noSpeechProb": 0.0, "language": "", "noSpeechNote": ""},
            "",
            ["windows-speech"],
        )
    if closing and alt is None:
        # No model was resident to ask: the one just opened guesses first (not a large one on the processor).
        route = route._replace(lock=closed_language(ear_language_cue(samples)), lane="")
    lang = alt["decode"] if alt is not None else route.lock
    if alt is not None:
        engine = alt["engine"]
    if trelis:
        try:
            model = whisper_ears.decoder_for(model, alt)
        except Exception:  # noqa: BLE001 — an ear that cannot carry its prompt never hears
            whisper_ears.mark_failed(trelis["id"])
            note_fallback("ear-to-generic")
            return retry()
    # Vocabulary only, never an instruction; nothing on an English-locked read (the owner's words go as hotwords).
    english_locked = alt is None and lang == "en"
    # (Trelis takes no text part; a turn closed to Hindi here keeps the app names of an open one: Hinglish says them.)
    hint = "" if trelis else prompt_for(decision, initial_prompt, None if open_turn else lang, english_locked)
    if not trelis and not english_locked:
        hint = with_glossary_hint(hint, extras)
    if samples is not None:  # a clip under 600 ms is decoded without a prompt (it would be repeated back)
        lang, hint = short_clip_decode(len(samples) / RATE, lang, hint)
    kwargs: dict = {
        "language": lang,
        "vad_filter": True,
        # Silero's 0.5 default drops soft speech from laptop arrays; the
        # no-speech policy still removes a hallucinated line afterwards.
        "vad_parameters": dict(VAD_PARAMETERS),
        "beam_size": 1,
        "condition_on_previous_text": False,
        **decode_options(extras, lang is not None),
    }
    kwargs.update(
        short_decode_options(
            len(samples) / RATE if samples is not None else None,
            bool(kwargs.get("word_timestamps")),
            # A read the Hinglish rescore may split: no ear of its own, not English-locked, not declared English.
            alt is None and lang != "en" and turn_mode(speech_pref or language) != "en",
        )
    )
    if hint:
        kwargs["initial_prompt"] = hint[:800]
    guard_hotwords(kwargs)
    payload = samples if samples is not None else audio
    try:
        if samples is not None and is_longform(len(samples) / RATE):
            first = _consume_longform(model, samples, kwargs, hint, on_partial)
        else:
            first = None
            if fast is not None:
                try:
                    first = _consume_whisper(fast, payload, kwargs, on_partial)
                except Exception:  # noqa: BLE001 — the owner's model answers instead, and the base one rests
                    _fast["failed"] = True
                if first is None or not fast_read_sure(first, lang is not None):
                    model, fast, first = open_owner_model(), None, None
            if first is None:
                first = _consume_whisper(model, payload, kwargs, on_partial)
    except Exception as exc:  # noqa: BLE001 — classified, then the ladder may speak
        if alt is not None:
            # The optional ear could not decode: remember it and let the engine of today hear this utterance.
            whisper_ears.mark_failed(alt["id"])
            return retry()
        fault = classify_stt_exception(exc)
        windows_text = None
        if (
            fault.kind in {"oom", "timeout", "dependency-incompatible"}
            and isinstance(audio, str)
            and not (extras or {}).get("no_online_speech")  # Windows speech may be online: never under privacy or Local
        ):
            windows_text = transcribe_windows(audio)
        if not windows_text:
            raise fault from exc
        return _heard(
            {
                "ok": True,
                "text": windows_text,
                "language": "",
                "durationMs": 0,
                "model": "windows-speech",
                "noSpeechProb": 0.0,
                "loadCount": _load_count,
                "engine": "windows-speech",
                "turnProbability": turn_probability,
                "notice": str(fault),
                "sttClass": fault.kind,
                "fix": fault.fix,
            },
            hearing,
            {"text": windows_text, "vadMs": None, "noSpeechProb": 0.0, "language": "", "noSpeechNote": ""},
            "",
            ["windows-speech"],
        )
    language_note = ear_note
    check_cancel()
    floor = route.min_logprob if lang == route.lock and alt is None else None
    logprob = first.get("avgLogprob")
    if (
        floor is not None
        and (first.get("text") or "").strip()
        and isinstance(logprob, (int, float))
        and logprob < floor
    ):
        # The turn's language was taken from a signal, not heard: the locked reading is poor, so the turn is read
        # again on the open route (the ear first, the language guess on), and the prior that misled is dropped.
        reset_turn_prior()
        note_fallback("language-lock-to-open")
        return retry(
            {**(extras or {}), "route_open": True, "turn_prior": "", **({"ear_heard": ear_heard} if ear_heard else {})}
        )
    recheck = decision.recheck and route.why not in {"cue-en", "hinglish-lane"} and not route.why.startswith("lock")
    if not ear_note and recheck and should_recheck_language(first, lang is not None):
        # (Not after the Hindi ear judged this audio: a second Hindi-locked decode would repeat that look at full cost.)
        try:
            again_hi = _consume_whisper(model, payload, {**kwargs, "language": "hi"}, None)
            first, language_note = choose_language_pass(first, again_hi)
        except Exception:  # the first reading stands; a failed second look must never lose the utterance
            language_note = "kept the first reading: the second look failed"
    bare = {key: value for key, value in kwargs.items() if key not in {"initial_prompt", "vad_parameters"}}
    bare["vad_filter"] = False
    if alt is None:
        plain = {k: v for k, v in bare.items() if k not in {"word_timestamps", "hallucination_silence_threshold"}}
        first, rescore_note = rescore_segments(
            first,
            samples,
            language,
            speech_pref,
            lambda clip, forced: _consume_whisper(model, clip, {**plain, "language": forced}, None),
            keep_roman=not decision.rescore_roman,
        )
        language_note = "; ".join(n for n in (language_note, rescore_note) if n)
    language_note = "; ".join(n for n in (skip_note, language_note) if n)

    def again(kind: str) -> dict:
        check_cancel()
        clip = original if kind == HEARING_ORIGINAL and original is not None else payload
        return _consume_whisper(model, clip, bare, on_partial)

    chosen, passes = run_hearing_ladder(first, hearing, hint, again)
    text = (chosen.get("text") or "").strip()
    if trelis and whisper_ears.script_violation(text, speech_pref):
        # Hindi in Roman letters breaks the script policy: the engine of today reads this utterance again.
        note_fallback("trelis-script")
        return retry({**(extras or {}), "hinglish_ear": ""})
    return _heard(
        {
            "ok": True,
            "text": text,
            "language": alt["report"] if alt is not None else chosen.get("language") or lang or "",
            "languageProbability": chosen.get("languageProbability"),
            "languageNote": language_note
            or ("Hinglish ear: Roman letters" if alt is not None and alt["id"] == whisper_ears.HINGLISH_ID else ""),
            "avgLogprob": chosen.get("avgLogprob"),
            "durationMs": chosen.get("durationMs") or 0,
            "model": str(_fast["name"]) if fast is not None else _model_name or model_name,
            "noSpeechProb": chosen.get("noSpeechProb") or 0.0,
            "loadCount": _load_count,
            "engine": engine,
            "turnProbability": turn_probability,
            **whisper_ears.result_facts(alt, text, trelis_skipped),
        },
        hearing,
        chosen,
        hint if HEARING_NO_VAD not in passes and HEARING_ORIGINAL not in passes else "",
        passes,
    )


def _heard(payload: dict, hearing: dict | None, pass_row: dict, hint: str, passes: list[str]) -> dict:
    facts = dict(hearing or {})
    _finish_hearing(facts, pass_row, hint, passes)
    if HEARING_NO_VAD in passes or HEARING_ORIGINAL in passes:
        facts["promptUsed"] = False
    elif hint:
        facts["promptUsed"] = True
    payload["audio"] = facts
    payload["emptyReason"] = facts.get("emptyReason") or ""
    payload["dropCode"] = facts.get("dropCode") or ""
    payload["noSpeechThreshold"] = voice_runtime.NO_SPEECH_THRESHOLD
    payload["counters"] = counters_payload()
    return payload


# Ask which recognisers are installed. Do NOT create System.Speech.Recognition.SpeechRecognizer here: that is the
# shared Windows recogniser, which starts sapisvr.exe and, on a PC where Speech Recognition was never set up, opens
# the "Set up Speech Recognition" wizard (SpeechUXWiz.exe) on the owner's desktop and leaves both running.
WINDOWS_SPEECH_PROBE = (
    "Add-Type -AssemblyName System.Speech; "
    "if ([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers().Count -gt 0) "
    "{ 'installed' } else { 'missing' }"
)

_windows_speech: bool | None = None


def windows_speech_ready() -> bool:
    """True only on Windows when the built-in recogniser assembly answers."""
    global _windows_speech
    if _windows_speech is not None:
        return _windows_speech
    if sys.platform != "win32":
        _windows_speech = False
        return False
    try:
        import subprocess

        done = subprocess.run(
            ["powershell", "-NoProfile", "-Command", WINDOWS_SPEECH_PROBE],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
            # Never inherit the program folder as the current directory: a child that stands there keeps it alive.
            cwd=tempfile.gettempdir(),
            **win_console.hidden(),
        )
        _windows_speech = "installed" in (done.stdout or "")
    except Exception:
        _windows_speech = False
    return bool(_windows_speech)


def windows_speech_known() -> bool | None:
    """The Windows recogniser answer without asking: the cached probe, False off Windows, None while unprobed."""
    if _windows_speech is not None:
        return bool(_windows_speech)
    return None if sys.platform == "win32" else False


def transcribe_windows(audio: str) -> str | None:
    """Dictation from a wav through the installed Windows language pack. No download."""
    if sys.platform != "win32" or not audio or not os.path.exists(audio):
        return None
    if not str(audio).lower().endswith(".wav") or not windows_speech_ready():
        return None
    safe = str(audio).replace("'", "''")
    script = (
        "$ErrorActionPreference='Stop'; "
        "Add-Type -AssemblyName System.Speech; "
        "$e = New-Object System.Speech.Recognition.SpeechRecognitionEngine; "
        "$e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); "
        f"$e.SetInputToWaveFile('{safe}'); "
        "$r = $e.Recognize(); "
        "if ($r) { $r.Text }"
    )
    try:
        import subprocess

        done = subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
            cwd=tempfile.gettempdir(),
            **win_console.hidden(),
        )
    except Exception:
        return None
    text = (done.stdout or "").strip()
    return text or None


def live_ladder(facts: dict | None) -> dict:
    """Pick the local engine. Privacy mode never leaves this PC. No download starts here."""
    row = facts or {}
    if row.get("whisperReady") and row.get("weightsReady"):
        size = str(row.get("size") or "base")
        return {
            "engine": "faster-whisper",
            "status": "ready",
            "reason": str(row.get("sizeReason") or f"faster-whisper {size}"),
            "local": True,
        }
    if row.get("downloading"):
        return {
            "engine": "faster-whisper",
            "status": "downloading",
            "reason": "downloading",
            "local": True,
        }
    blocked = None
    if row.get("blocked"):
        blocked = {
            "engine": "faster-whisper",
            "status": "blocked",
            "reason": str(row.get("blockReason") or "blocked"),
            "local": True,
        }
    if row.get("english") and row.get("moonshineReady"):
        return {
            "engine": "moonshine",
            "status": "ready",
            "reason": "Moonshine English weights are on disk",
            "local": True,
        }
    if row.get("windowsSpeech"):
        return {
            "engine": "windows-speech",
            "status": "ready",
            "reason": "Windows speech (may use the online service): a Windows speech language pack is installed",
            "local": False,
        }
    if blocked:
        return blocked
    return {
        "engine": "none",
        "status": "missing",
        "reason": "Install a local speech model, or add a Windows speech language pack.",
        "local": True,
    }


def whisper_known() -> tuple[bool, str | None]:
    """Is faster-whisper here, without importing it: the import's own answer once it ran, else a package lookup."""
    if _whisper_cls is not None:
        return True, None
    if _whisper_error:
        return False, _whisper_error
    try:
        import importlib.util

        found = importlib.util.find_spec("faster_whisper") is not None
    except (ImportError, ValueError):
        found = False
    return found, None if found else "faster-whisper is not installed."


def status_payload() -> dict:
    """The light status the app pings with a deadline: no faster_whisper import, no PowerShell probe. The heavy
    checks run once, in ``probe_payload`` (the ``probe`` op and ``--probe``), and this answer reports them after."""
    available, whisper_error = whisper_known()
    speech = windows_speech_known()
    cuda_ready = cuda_runtime_ready()
    device = choose_stt_device(cuda_ready)
    payload = {
        "ok": True,
        "cudaRuntimeReady": cuda_ready,
        "available": available,
        "dependency": "ready" if available else "missing",
        "modelLoaded": _model is not None,
        "model": opened_model_name() or DEFAULT_MODEL,
        "cache": cache_dir(),
        "loadCount": _load_count,
        "device": device["device"],
        "compute": device["compute_type"],
        "deviceReason": device["reason"],
        "stepDown": _step_down,
        "inference": "verified" if _model is not None else "unverified",
        "error": whisper_error,
        "moonshineReady": moonshine_model_dir() is not None,
        "hindiEarReady": hindi_ear.ready(),
        "hindiEarError": hindi_ear.error(),
        "ownEars": own_ears_status(),
        "hinglishPro": hinglish_pro_status(),
        "streamEar": stream_ear.HOST.status(),
        "hinglishEarReady": whisper_ears.hinglish_ready(),
        "hindiFallbackReady": whisper_ears.hindi_fallback_ready(),
        "hinglishEarTrelisReady": whisper_ears.trelis_ready(),
        "av": av_guard(),
        **cache_status(),
        "counters": counters_payload(),
        "noSpeechThreshold": voice_runtime.NO_SPEECH_THRESHOLD,
        "local": True,
        "ladder": live_ladder(
            {
                "whisperReady": available,
                "weightsReady": _model is not None,
                "size": opened_model_name() or DEFAULT_MODEL,
                "english": False,
                "moonshineReady": moonshine_model_dir() is not None,
                "windowsSpeech": bool(speech),
            }
        ),
    }
    if speech is not None:  # unprobed on Windows: the key stays out, so the app keeps what its own probe found
        payload["windowsSpeech"] = speech
    return payload


def probe_payload() -> dict:
    """The heavy probe, run lazily and cached: the faster_whisper import and the Windows recogniser question."""
    _import_whisper()
    windows_speech_ready()
    return status_payload()


def _wheel_present(module: str) -> bool:
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


def _self_test_missing_wheels(needs_whisper: bool) -> list[str]:
    """The wheels the speech self-test cannot run without, when numpy is one of them.

    numpy turns the probe clip into the array; without it nothing past the WAV can run. faster-whisper is named beside
    it (when the test would load it) so the bare packaged Python always gives the same reason, whichever import is
    first. With numpy present this is empty and a missing faster-whisper keeps its own skip after the audio check.
    """
    if _wheel_present("numpy"):
        return []
    missing = ["numpy"]
    if needs_whisper and not _wheel_present("faster_whisper"):
        missing.append("faster-whisper")
    return missing


def run_speech_self_test(transcribe=None) -> dict:
    """Same path as live speech: 1.5 s PCM WAV, then the array, never a raw path.

    Empty text is success. A raised transcription fails. A missing wheel or a
    missing weight file is a visible skip. Nothing here leaves the machine.
    """
    import time

    # The bare packaged Python of the build's self-check has pip and nothing else. Without numpy the probe clip
    # cannot become an array, which read_pcm16_wav reports as None: that is a missing wheel, never invalid audio.
    missing = _self_test_missing_wheels(transcribe is None)
    if missing:
        return {
            "ok": True,
            "skipped": True,
            "local": True,
            "reason": f"{' and '.join(missing)} {'is' if len(missing) == 1 else 'are'} not installed",
            "engine": "none",
            "model": DEFAULT_MODEL,
            "loadMs": 0,
            "transcribeMs": 0,
        }
    folder = tempfile.mkdtemp(prefix="friday-stt-")
    wav = write_probe_wav(str(Path(folder) / "probe.wav"))
    started = time.perf_counter()
    try:
        samples = read_pcm16_wav(wav)
    except Exception as exc:  # noqa: BLE001
        fault = classify_stt_exception(exc)
        return {
            "ok": False,
            "skipped": False,
            "local": True,
            "sttClass": fault.kind,
            "error": str(fault),
            "fix": fault.fix,
            "engine": "faster-whisper",
            "model": DEFAULT_MODEL,
            "loadMs": 0,
            "transcribeMs": 0,
        }
    if samples is None:
        return {
            "ok": False,
            "skipped": False,
            "local": True,
            "sttClass": "audio-invalid",
            "error": "audio-invalid: the probe clip was not 16 kHz mono PCM",
            "fix": "",
            "engine": "faster-whisper",
            "model": DEFAULT_MODEL,
            "loadMs": 0,
            "transcribeMs": 0,
        }
    audio_ms = int((time.perf_counter() - started) * 1000)
    guard = av_guard()
    if transcribe is not None:
        t0 = time.perf_counter()
        try:
            text = transcribe(samples)
        except Exception as exc:  # noqa: BLE001
            fault = classify_stt_exception(exc)
            return {
                "ok": False,
                "skipped": False,
                "local": True,
                "sttClass": fault.kind,
                "error": str(fault),
                "fix": fault.fix,
                "engine": "faster-whisper",
                "model": DEFAULT_MODEL,
                "loadMs": audio_ms,
                "transcribeMs": int((time.perf_counter() - t0) * 1000),
                "av": guard,
            }
        return {
            "ok": True,
            "skipped": False,
            "local": True,
            "text": str(text or ""),
            "engine": "faster-whisper",
            "model": DEFAULT_MODEL,
            "loadMs": audio_ms,
            "transcribeMs": int((time.perf_counter() - t0) * 1000),
            "av": guard,
        }
    whisper = _import_whisper()
    if whisper is None:
        return {
            "ok": True,
            "skipped": True,
            "local": True,
            "reason": _whisper_error or "faster-whisper is not installed",
            "engine": "none",
            "model": DEFAULT_MODEL,
            "loadMs": 0,
            "transcribeMs": 0,
            "audioVerified": True,
            "av": guard,
        }
    load_started = time.perf_counter()
    try:
        get_model(DEFAULT_MODEL)
    except Exception as exc:  # noqa: BLE001
        fault = classify_stt_exception(exc)
        if fault.kind != "model-missing":
            return {
                "ok": False,
                "skipped": False,
                "local": True,
                "sttClass": fault.kind,
                "error": str(fault),
                "fix": fault.fix,
                "engine": "faster-whisper",
                "model": DEFAULT_MODEL,
                "loadMs": int((time.perf_counter() - load_started) * 1000),
                "transcribeMs": 0,
                "av": guard,
            }
        return {
            "ok": True,
            "skipped": True,
            "local": True,
            "reason": str(fault),
            "sttClass": fault.kind,
            "engine": "faster-whisper",
            "model": DEFAULT_MODEL,
            "loadMs": int((time.perf_counter() - load_started) * 1000),
            "transcribeMs": 0,
            "audioVerified": True,
            "av": guard,
        }
    load_ms = int((time.perf_counter() - load_started) * 1000)
    t0 = time.perf_counter()
    try:
        result = _transcribe_prepared(wav, samples, DEFAULT_MODEL, "", "", None, "", "", "")
    except Exception as exc:  # noqa: BLE001
        fault = classify_stt_exception(exc)
        return {
            "ok": False,
            "skipped": False,
            "local": True,
            "sttClass": fault.kind,
            "error": str(fault),
            "fix": fault.fix,
            "engine": "faster-whisper",
            "model": _model_name or DEFAULT_MODEL,
            "loadMs": load_ms,
            "transcribeMs": int((time.perf_counter() - t0) * 1000),
            "av": guard,
        }
    return {
        "ok": True,
        "skipped": False,
        "local": True,
        "text": result.get("text") or "",
        "engine": result.get("engine") or "faster-whisper",
        "model": result.get("model") or (_model_name or DEFAULT_MODEL),
        "loadMs": load_ms,
        "transcribeMs": int((time.perf_counter() - t0) * 1000),
        "audioVerified": True,
        "av": guard,
    }


HEARING_PHRASE = "Friday, what time is it"
HEARING_WORDS = ("friday", "what", "time")
HEARING_LEVELS = (0.5, 0.05, 0.008)


# What the hearing self-test sends with each level: no clean-up and no gain lift (so the three levels are three
# levels), English locked (the phrase is English; a language guess is not what is tested) and the wake word as a
# hotword. The extra ``chain`` row sends only the lock and the hotword: the live clean-up chain of a real turn.
HEARING_TEST_EXTRAS: dict[str, Any] = {"denoise": "off", "no_gain": True, "lock": "en", "hotwords": "Friday"}
HEARING_CHAIN_EXTRAS: dict[str, Any] = {"lock": "en", "hotwords": "Friday"}
HEARING_CHAIN_LEVEL = 0.05
# Engines whose clip is too robotic to judge an ear by: their rows are advice, never a failure.
ADVICE_SYNTHS = frozenset({"espeak-ng", "espeak"})


def _resample_16k(samples, rate: int):
    """Float samples at ``rate`` to 16 kHz (linear interpolation: a test clip, not a recording)."""
    import numpy as np  # type: ignore

    clip = np.asarray(samples, dtype=np.float32).reshape(-1)
    if rate == PROBE_RATE or clip.size == 0:
        return clip
    count = int(clip.size * PROBE_RATE / float(rate))
    return np.interp(np.linspace(0.0, clip.size - 1, count), np.arange(clip.size), clip).astype(np.float32)


def friday_voice_clip(phrase: str, voice_dir: str | None = None):
    """FRIDAY's own neural voice (Supertonic recipe, kernel/friday_voice.py) speaking ``phrase`` at 16 kHz, or None
    when its folder (``voice_dir``, else ``FRIDAY_VOICE_DIR``) is not complete here. Never downloads, never raises."""
    folder = (voice_dir or os.environ.get("FRIDAY_VOICE_DIR", "")).strip()
    if not folder:
        # The FRIDAY folder's own voice models (FRIDAY_ROOT), as the speaker finds them.
        try:
            found = voice_runtime.supertonic_dir()
        except Exception:  # noqa: BLE001 - no folder: the next synthesiser answers
            found = None
        folder = str(found) if found else ""
    if not folder:
        return None
    try:
        import friday_voice  # noqa: PLC0415

        voice = friday_voice.open_voice(folder)
        if voice is None:
            return None
        audio = voice.synth(phrase, "en", voice.style("F2"), seed=1)
        clip = _resample_16k(audio, int(voice.sample_rate))
        return clip if clip.size else None
    except Exception:  # noqa: BLE001 - the next synthesiser answers
        return None


def synth_speech_clip(phrase: str = HEARING_PHRASE, voice_dir: str | None = None):
    """Float32 16 kHz speech from the first TTS that exists, else (None, reason).

    Order: FRIDAY's own neural voice (when its folder is given), Windows SAPI, edge-tts, then espeak-ng / espeak as a
    last resort (``-v en-us -s 140``; its rows are advice, ``ADVICE_SYNTHS``). Nothing is downloaded here.
    """
    import subprocess

    from env_guard import which as env_which

    own = friday_voice_clip(phrase, voice_dir)
    if own is not None:
        return own, "friday-voice"
    folder = tempfile.mkdtemp(prefix="friday-hear-")
    raw = str(Path(folder) / "synth.wav")
    if os.name == "nt":
        script = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            f"$s.SetOutputToWaveFile('{raw}'); $s.Speak('{phrase}'); $s.Dispose()"
        )
        try:
            subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                check=True,
                capture_output=True,
                timeout=60,
                cwd=tempfile.gettempdir(),
                **win_console.hidden(),
            )
            clip = decode_foreign(raw)
            if clip is not None and len(clip):
                return clip, "windows-sapi"
        except Exception:  # noqa: BLE001, S110 — fall through to edge-tts
            pass
    try:
        import asyncio

        import edge_tts  # type: ignore

        mp3 = str(Path(folder) / "synth.mp3")
        asyncio.run(edge_tts.Communicate(phrase, "en-IN-NeerjaNeural").save(mp3))
        clip = decode_foreign(mp3)
        if clip is not None and len(clip):
            return clip, "edge-tts"
    except Exception:  # noqa: BLE001, S110 — espeak is the last resort
        pass
    for exe in ("espeak-ng", "espeak"):
        found = env_which(exe)
        if not found:
            continue
        try:
            subprocess.run(
                [found, "-w", raw, "-v", "en-us", "-s", "140", phrase],
                check=True,
                capture_output=True,
                timeout=60,
                **win_console.hidden(),
            )
            clip = decode_foreign(raw)
            if clip is not None and len(clip):
                return clip, exe
        except Exception:  # noqa: BLE001, S112 — try the next engine
            continue
    return None, "no speech synthesiser (FRIDAY Voice, Windows SAPI, edge-tts, espeak-ng) is available here"


def words_heard(text: str, expected=HEARING_WORDS) -> list[str]:
    heard = {word.strip(".,!?;:'\"").lower() for word in (text or "").split()}
    return [word for word in expected if word in heard]


def _write_level_wav(clip, top: float, level, path: str) -> None:
    import numpy as np  # type: ignore

    scaled = np.clip(clip / top * float(level), -1.0, 1.0)
    pcm = np.clip(np.round(scaled * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(PROBE_RATE)
        handle.writeframes(pcm.tobytes())


def _hearing_row(level, run, wav: str, advice: bool) -> tuple[dict, str | None]:
    """One self-test row; the second value is a missing-model reason (the whole test is then a visible skip)."""
    import time

    started = time.perf_counter()
    row: dict = {"level": level, "ms": 0}
    try:
        result = run(wav)
    except Exception as exc:  # noqa: BLE001
        fault = classify_stt_exception(exc)
        if fault.kind == "model-missing":
            return row, str(fault)
        row.update({"ok": False, "text": "", "error": str(fault)[:200], "sttClass": fault.kind})
        if advice:
            row["advice"] = True
        return row, None
    text = str(result.get("text") or "")
    hit = words_heard(text)
    audio = result.get("audio") or {}
    ok = len(hit) >= 2
    # Words came back but not the phrase: that is a mishearing, not silence.
    code = result.get("dropCode") or ("misheard" if text.strip() and not ok else "")
    row.update(
        {
            "ok": ok,
            "text": text,
            "wordsHeard": hit,
            "recogniser": result.get("engine") or "",
            "model": result.get("model") or "",
            "device": result.get("device") or _device_name or "",
            "language": result.get("language") or "",
            "languageProbability": result.get("languageProbability"),
            "avgLogprob": result.get("avgLogprob"),
            "gainDb": audio.get("gainDb", 0.0) if isinstance(audio, dict) else 0.0,
            "dropCode": code,
            "denoiseNote": audio.get("denoiseNote") or "" if isinstance(audio, dict) else "",
            "ms": int((time.perf_counter() - started) * 1000),
        }
    )
    if advice and not ok:
        row["advice"] = True  # a robotic clip that was not heard says nothing about the ear: never a failure
    return row, None


def run_hearing_self_test(
    levels=HEARING_LEVELS, synth=None, transcribe=None, chain_transcribe=None, voice_dir: str | None = None
) -> dict:
    """Spoken clip -> WAV -> prepare_audio -> Whisper, at three input levels, plus one ``chain`` row.

    Each level is read with ``HEARING_TEST_EXTRAS`` (no clean-up, no gain lift, English locked, the wake word as a
    hotword), so the three levels mean three levels. The ``chain`` row reads the middle level through the live
    clean-up chain of a real turn (``HEARING_CHAIN_EXTRAS``). A level passes when the transcript holds at least two
    of the three expected words. Rows name the model, device, language, languageProbability, avgLogprob and the
    gain applied. A clip from espeak (``ADVICE_SYNTHS``) is too robotic to judge an ear by: its rows are advice and
    never fail the test. No synthesiser or no speech model is a visible skip, never a pass.

    ``synth`` returns (float samples, engine); ``transcribe`` (and ``chain_transcribe`` for the chain row) take a WAV
    path and return the transcribe_file dict. They exist so a test can stand in for the parts that are not on every
    machine; a stand-in ``transcribe`` with no ``chain_transcribe`` gives no chain row.
    """
    import numpy as np  # type: ignore

    make = synth or (lambda: synth_speech_clip(HEARING_PHRASE, voice_dir))
    clip, engine = make()
    if clip is None:
        return {"ok": True, "skipped": True, "reason": engine, "levels": [], "phrase": HEARING_PHRASE}
    clip = np.asarray(clip, dtype=np.float32).reshape(-1)
    top = float(np.max(np.abs(clip))) or 1.0
    advice = str(engine) in ADVICE_SYNTHS
    run = transcribe or (lambda path: transcribe_file(path, DEFAULT_MODEL, "en", "", extras=dict(HEARING_TEST_EXTRAS)))
    chain_run = chain_transcribe
    if chain_run is None and transcribe is None:
        chain_run = lambda path: transcribe_file(  # noqa: E731
            path, DEFAULT_MODEL, "en", "", extras=dict(HEARING_CHAIN_EXTRAS)
        )
    rows = []
    folder = tempfile.mkdtemp(prefix="friday-hear-")
    for level in levels:
        wav = str(Path(folder) / f"level-{level}.wav")
        _write_level_wav(clip, top, level, wav)
        row, missing = _hearing_row(level, run, wav, advice)
        if missing is not None:
            return {
                "ok": True,
                "skipped": True,
                "reason": missing,
                "engine": engine,
                "levels": rows,
                "phrase": HEARING_PHRASE,
            }
        rows.append(row)
    chain = None
    if chain_run is not None:
        wav = str(Path(folder) / "chain.wav")
        _write_level_wav(clip, top, HEARING_CHAIN_LEVEL, wav)
        chain, missing = _hearing_row(HEARING_CHAIN_LEVEL, chain_run, wav, advice)
        chain = None if missing is not None else {**chain, "chain": "live"}
    counted = [row for row in rows if not row.get("advice")]
    return {
        "ok": bool(rows) and all(row["ok"] for row in counted),
        "skipped": False,
        "engine": engine,
        "advice": advice,
        "phrase": HEARING_PHRASE,
        "levels": rows,
        "chain": chain,
    }


def provisional_reply(result: dict, req: dict) -> dict:
    """A provisional answer says it is not final, how much audio it heard, and which utterance it belongs to."""
    if not result.get("ok"):
        return result
    audio = result.get("audio")
    facts: dict = audio if isinstance(audio, dict) else {}
    millis = result.get("durationMs") or facts.get("durationMs") or 0
    reply = {**result, "final": False, "audioMs": int(millis) if isinstance(millis, (int, float)) else 0}
    reply["engine"] = str(result.get("engine") or "faster-whisper")
    uid = req.get("utteranceId")
    if isinstance(uid, str) and uid.strip():
        reply["utteranceId"] = uid.strip()[:64]
    return reply


# ---- FRIDAY Ears: the re-decoding ears behind the stream ops (LocalAgreement-2 partials) -------------------------

STREAM_HINDI = "stream-ear-hindi"
STREAM_WHISPER = "stream-ear-whisper"


def _hindi_stream_reader(_folder: Path, _turn: TurnLanguage, hotwords: list[str]):
    """The Hindi ear over the window (always Hindi, Devanagari), with the owner's words snapped in."""

    def read(window, _prompt: str) -> list[Word]:
        with hindi_ear.with_hotwords(hotwords):
            heard = hindi_ear.transcribe_words(window)
        if not heard or not hindi_ear.confident("hi", heard.get("confidence")):
            return []
        if stream_text_dropped(heard.get("text") or "", confidence=heard.get("confidence"), language="hi"):
            return []
        touch()
        words = [Word(str(w["text"]), float(w["start"]), float(w["end"])) for w in heard["words"]]
        return snap_hotwords(words, hotwords)

    # With the owner's words in play, the ear's own CTC head is biased toward them while decoding; with none, or when
    # the head is not exposed, today's reader answers unchanged (``with_ctc_bias`` falls back by itself).
    def gate(text: str, confidence: float | None) -> bool:
        """The plain reader's own checks (the ear's confidence floor, then the noise gate) on a CTC reading."""
        return not hindi_ear.confident("hi", confidence) or bool(
            stream_text_dropped(text, confidence=confidence, language="hi")
        )

    return with_ctc_bias(read, hotwords, gate=gate) if hotwords else read


class WhisperStreamReader:
    """The resident faster-whisper model over the window: the turn's one language (never detected again mid-turn),
    the owner's words as ``hotwords``, the text that left the window as the prompt, word times on."""

    def __init__(self, turn: TurnLanguage, hotwords: list[str], model_ref=lambda: _model) -> None:
        self.turn, self.hotwords, self._model_ref = turn, hotwords, model_ref

    def _kwargs(self, language: str | None, words: bool) -> dict:
        extras = {"hotwords": self.hotwords, "word_timestamps": words}
        return {
            "language": language,
            "vad_filter": False,
            "beam_size": 1,
            "condition_on_previous_text": False,
            "temperature": 0.0,
            **decode_options(extras, language is not None),
        }

    def __call__(self, window, prompt: str) -> list[Word]:
        model = self._model_ref()
        if model is None:
            return []
        language = self.turn.decode_language()
        kwargs = self._kwargs(language, True)
        hint = prompt or (DEFAULT_HINT if language is None else "")
        if hint:
            kwargs["initial_prompt"] = hint[:800]
        segments, info = model.transcribe(window, **kwargs)
        words: list[Word] = []
        for seg in segments:
            text = (getattr(seg, "text", "") or "").strip()
            if not text or live_segment_is_noise(
                text, getattr(seg, "no_speech_prob", None), getattr(seg, "avg_logprob", None)
            ):
                continue
            if hint and prompt_echo(text, hint):
                continue
            for w in getattr(seg, "words", None) or []:
                said = str(getattr(w, "word", "") or "").strip()
                if said:
                    words.append(Word(said, float(w.start), float(w.end)))
        if language is None:
            self.turn.observe(getattr(info, "language", "") or "")
        return words

    def rescore(self, audio, words: list[Word], turn: TurnLanguage) -> tuple[str, int]:
        """The finished turn, one forced-language look per segment whose language differs from the turn's."""
        model = self._model_ref()
        rows = segments_from_words(words, turn.mode)
        plans = plan_rescore(rows, turn.decode_language(), turn.mode)
        if model is None or not plans:
            return "", 0

        def one(plan) -> dict:
            clip = audio[int(plan.start * RATE) : int(plan.end * RATE)]
            segments, _info = model.transcribe(clip, **self._kwargs(plan.language, False))
            return {"text": " ".join((getattr(seg, "text", "") or "").strip() for seg in segments).strip()}

        rows, changed = apply_rescore(rows, plans, one)
        return (" ".join(r["text"] for r in rows), changed) if changed else ("", 0)


def _whisper_stream_dir() -> Path | None:
    """The resident model, when there is one fast enough for live words (the same rule as ``transcribe_live``)."""
    if _model is None or (is_heavy_model(_model_name) and _device_name == "cpu"):
        return None
    if whisper_ears.is_trelis_path(_model_name):
        return None  # the bare Trelis model has no marker prompt: ``transcribe_live`` refuses it for the same reason
    return Path(cache_dir()) / (_model_name or "whisper")


def stream_hardware_tier() -> str | None:
    """small-cpu, mid or gpu for the stream speed gate; None (no gate) when the memory cannot be read."""
    memory = read_memory_mb()
    if memory is None:
        return None
    return stream_ear.hardware_tier(memory[1] / 1024, os.cpu_count() or 1, _device_name == "cuda")


stream_ear.register_engine(
    stream_ear.EngineSpec(
        name=STREAM_HINDI,
        folder=hindi_ear.MODEL_DIR,
        files={},
        factory=lambda: stream_ear.La2Engine(STREAM_HINDI, _hindi_stream_reader),
        aliases=("hindi-ear",),
        modules=("numpy", "onnxruntime"),
        languages=lambda _folder: {"hi"},
        priority=20,
        locate=hindi_ear.model_dir,
    )
)
stream_ear.register_engine(
    stream_ear.EngineSpec(
        name=STREAM_WHISPER,
        folder="whisper",
        files={},
        factory=lambda: stream_ear.La2Engine(
            STREAM_WHISPER, lambda _folder, turn, hotwords: WhisperStreamReader(turn, hotwords)
        ),
        aliases=("whisper",),
        modules=("numpy", "faster_whisper"),
        languages=lambda _folder: {"auto", "en", "hi", "hi-en", "en-hi", "hinglish", "mixed"},
        priority=30,
        locate=_whisper_stream_dir,
    )
)
stream_ear.HOST.hardware = stream_hardware_tier
# The stream ear's GPU choice uses the same CUDA verdict as faster-whisper (cuBLAS 12 and cuDNN 9 found).
stream_ear.HOST.cuda_ok = cuda_runtime_ready
hindi_ear.admit_hook = admit
stream_ear.admit_hook = admit


def handle_request(req: dict) -> dict:
    """One request. A use of the models (load, transcribe) restarts the idle clock; a status question does not."""
    configure_idle(req)
    op = str(req.get("op") or "")
    if op in USE_OPS:
        unload_idle()
    result = _handle_op(req)
    if op in USE_OPS and loaded_names():
        touch()
    return result


def _handle_op(req: dict) -> dict:
    op = str(req.get("op") or "")
    if op == "status":
        return status_payload()
    if op == "probe":
        return probe_payload()
    if op == stream_ear.WARM_OP:
        return stream_ear.HOST.warm(req)
    if op == "self-test":
        return run_speech_self_test()
    if op == "hearing-self-test":
        return run_hearing_self_test(voice_dir=str(req.get("voice_dir") or req.get("voiceDir") or "") or None)
    if op == "ears-self-test":
        return run_own_ears_self_test()
    if op == "load":
        import time

        started = time.time()
        try:
            before = _load_count
            model = get_model(
                str(req.get("model") or DEFAULT_MODEL),
                str(req.get("model_path") or "") or None,
                **auto_flag(str(req.get("sttSize") or req.get("stt_size") or "")),
            )
            loaded_ms = int((time.time() - started) * 1000)
            # Only a model this call opened is warmed; a request for the one already open costs nothing.
            warm_ms = warm_model(model) if _load_count != before else 0
            if _load_count != before:
                _load_stages["warmMs"] = warm_ms
            return {
                "ok": True,
                "model": opened_model_name(),
                "cache": cache_dir(),
                "elapsedMs": loaded_ms,
                "loadMs": _load_ms.get(_model_name or ""),
                "warmMs": warm_ms,
                "loadStages": dict(_load_stages),
                "loadCount": _load_count,
                "inference": "verified",
            }
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "reason": "model-load-failed", "error": str(exc)[-600:], "loadCount": _load_count}
    if op == "warm-ears":
        own_dir = own_whisper.folder_of(req)
        if own_dir:  # his own Whisper folder hears every turn, so it is the one opened ahead of the first
            before = _load_count
            model, why = own_whisper.opened(own_dir, lambda folder: get_model(Path(folder).name, folder))
            if model is not None:
                if _load_count != before:
                    warm_model(model)
                return {"ok": True, "warmed": [Path(own_dir).name]}
            return {**warm_ears(req), "ownEar": {"heard": False, "note": why}}
        return warm_ears(req)
    if op == "cancel":
        return request_cancel(str(req.get("utteranceId") or ""))
    if op == "score-turn":
        return voice_runtime.score_turn_payload(req)
    if op == "partial-plan":
        try:
            duration = float(req.get("duration") or 0)
        except (TypeError, ValueError):
            duration = 0.0
        return {"ok": True, "windows": plan_partials(duration), "engine": "faster-whisper"}
    if op in {"transcribe", "flush"}:
        # "flush" is a provisional pass by name; "transcribe" with provisional:true is the same thing.
        provisional = op == "flush" or req.get("provisional") is True
        audio = str(req.get("audio") or "")
        if not audio or not os.path.exists(audio):
            return {"ok": False, "reason": "no-audio", "error": "No audio file was supplied."}
        rid = req.get("id")

        def on_partial(text: str) -> None:
            if rid is None or not text:
                return
            emit({"id": rid, "stream": True, "text": text, "engine": "faster-whisper"})

        uid = req.get("utteranceId")
        # Only a provisional pass carries these (an older caller or test double never sees them).
        pass_kwargs: dict[str, Any] = {}
        if provisional:
            pass_kwargs["provisional"] = True
            pass_kwargs["utterance_id"] = uid if isinstance(uid, str) else ""
            if req.get("live") is True:
                pass_kwargs["live"] = True
        try:
            result = transcribe_file(
                audio,
                str(req.get("model") or DEFAULT_MODEL),
                str(req.get("language") or ""),
                str(req.get("initial_prompt") or req.get("initialPrompt") or ""),
                on_partial if rid is not None else None,
                str(req.get("speech_pref") or req.get("speechPref") or ""),
                str(req.get("sttSize") or req.get("stt_size") or ""),
                str(req.get("model_path") or ""),
                bool(req.get("keep_wav") or req.get("keepWav")),
                {
                    "hotwords": req.get("hotwords"),
                    "multilingual": req.get("multilingual") is True,
                    "word_timestamps": (req.get("word_timestamps") or req.get("wordTimestamps")) is True,
                    "ear_pick": ear_pick.clean(req.get("ear_pick") or req.get("earPick")),
                    "no_online_speech": (req.get("no_online_speech") or req.get("noOnlineSpeech")) is True,
                    "denoise": req.get("denoise"),
                    "stream_text": str(req.get("stream_text") or "").strip(),
                    **whisper_ears.request_options(req),
                    **own_whisper.request_options(req),
                },
                **pass_kwargs,
            )
            return provisional_reply(result, req) if provisional else result
        except DecodeCancelled:
            return cancelled_reply(req)
        except Exception as exc:  # noqa: BLE001
            fault = classify_stt_exception(exc)
            if _whisper_cls is None and fault.kind != "dependency-incompatible":
                fault = SttFault("model-missing", str(fault), fault.fix)
            note_outcome("stt-fault")
            return {
                "ok": False,
                "dropCode": "stt-fault",
                "reason": fault.kind,
                "sttClass": fault.kind,
                "error": voice_runtime.scrub_text(str(fault)[-600:], 600),
                "fix": fault.fix,
                "loadCount": _load_count,
            }
    if op in stream_ear.STREAM_OPS:
        # The own streaming ear: off unless voice.streamEngine asks for it AND its pinned weights are on disk.
        return stream_ear.HOST.handle(req)
    if op == "shutdown":
        return {"ok": True, "op": "shutdown", "loadCount": _load_count}
    return {"ok": False, "reason": "unknown-op", "error": f"unknown op {op!r}"}


_warm_lock = threading.Lock()
_warm_waiters: list[Any] = []  # the ids of the stream-warm requests the running warm answers when it finishes


def _warm_in_background(req: dict) -> None:
    """Start the stream-warm on its own thread, outside the cache lock, or join the one already running. Every
    request that joined gets the same answer, under its own id, when the load finishes."""
    with _warm_lock:
        _warm_waiters.append(req.get("id"))
        if len(_warm_waiters) > 1:
            return

    def run() -> None:
        try:
            result = stream_ear.HOST.warm(req)
            if result.get("ok") and stream_ear.HOST.loaded_name():
                touch()
        except Exception as exc:  # noqa: BLE001 - a failed warm is answered, never fatal
            error = voice_runtime._safe_error(exc)
            result = {"ok": False, "op": stream_ear.WARM_OP, "reason": "worker-error", "error": error}
        with _warm_lock:
            waiters = list(_warm_waiters)
            _warm_waiters.clear()
        for rid in waiters:
            emit({"id": rid, **result} if rid is not None else result)

    threading.Thread(target=run, name="stt-stream-warm", daemon=True).start()


def serve() -> int:
    """Persistent worker: one process, one WhisperModel, many utterances."""
    try:
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace", line_buffering=True)  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001,S110 — a console that cannot be reconfigured still reads lines
        pass
    _utf8_streams()
    expose_ort_cuda_dirs()
    done = threading.Event()
    start_idle_watch(stop=done)
    # Input is read on its own thread, so a cancel is answered while a decode holds this one. Every other request
    # waits in order; only "cancel" jumps the line, and it only sets a flag.
    inbox: queue.Queue = queue.Queue()
    threading.Thread(target=_read_requests, args=(inbox,), name="stt-reader", daemon=True).start()
    try:
        while True:
            req = inbox.get()
            if req is None:
                return 0
            rid = req.get("id")
            if str(req.get("op") or "") == stream_ear.WARM_OP:
                # A first load can take minutes: it runs beside this loop, so a transcribe or a status is answered.
                configure_idle(req)
                _warm_in_background(req)
                continue
            try:
                with _cache_lock:
                    result = handle_request(req)
            except Exception as exc:  # noqa: BLE001 — one bad request never stops the worker
                result = {"ok": False, "reason": "worker-error", "error": voice_runtime._safe_error(exc)}
            if rid is not None:
                result = {"id": rid, **result}
            emit(result)
            if str(req.get("op") or "") == "shutdown":
                return 0
    finally:
        done.set()  # the watch ends with the loop it belongs to, wherever that loop ran


def serve_guarded() -> int:
    """``serve`` with its cause on stderr when it fails: a native fault prints its stack (faulthandler), and a Python
    error that escapes the loop prints one line ``FRIDAY stt worker failed: <Type>: <message>`` (paths scrubbed), which
    electron/voice-worker.cjs exitCause reads as the reason the worker ended. The exit code stays 1."""
    try:
        import faulthandler

        faulthandler.enable(all_threads=False)
    except Exception:  # noqa: BLE001,S110 — a stderr that cannot take it still runs the worker
        pass
    try:
        return serve()
    except BaseException as exc:  # noqa: BLE001 — the one place the worker says why it ends
        if isinstance(exc, (SystemExit, KeyboardInterrupt)):
            raise
        try:
            text = voice_runtime.scrub_text(f"{type(exc).__name__}: {exc}", 300)
            sys.stderr.write(f"FRIDAY stt worker failed: {text}\n")
            sys.stderr.flush()
        except Exception:  # noqa: BLE001,S110
            pass
        return 1


def _read_requests(inbox: queue.Queue) -> None:
    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:  # noqa: BLE001
                emit({"ok": False, "reason": "bad-request", "error": str(exc)[-200:]})
                continue
            if not isinstance(req, dict):
                emit({"ok": False, "reason": "bad-request", "error": "request must be an object"})
                continue
            if str(req.get("op") or "") == "cancel":
                answer = request_cancel(str(req.get("utteranceId") or ""))
                emit({"id": req["id"], **answer} if req.get("id") is not None else answer)
                continue
            inbox.put(req)
    finally:
        inbox.put(None)


def main() -> int:
    _utf8_streams()
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio")
    ap.add_argument("--language", default="")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--initial-prompt", default="", dest="initial_prompt")
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--cuda-probe", dest="cuda_probe", action="store_true")
    ap.add_argument("--load-probe", dest="load_probe", action="store_true")
    ap.add_argument("--serve", action="store_true")
    ap.add_argument("--self-test", dest="self_test", action="store_true")
    ap.add_argument("--hearing-self-test", dest="hearing_self_test", action="store_true")
    ap.add_argument("--voice-dir", default="", dest="voice_dir")  # FRIDAY Voice folder for the hearing self-test
    ap.add_argument("--ears-self-test", dest="ears_self_test", action="store_true")
    args = ap.parse_args()

    if args.cuda_probe:
        # The CUDA question alone (electron/stt.cjs cudaStatus): no faster-whisper import, so it answers in a moment.
        emit({"ok": True, "cudaRuntimeReady": cuda_runtime_ready()})
        return 0

    if args.serve:
        code = serve_guarded()
        # The reader thread may still be blocked on stdin. Leaving through interpreter shutdown with it there can end
        # in "could not acquire lock for <stdin> at interpreter shutdown", so the worker leaves at once, flushed.
        try:
            sys.stdout.flush()
        finally:
            os._exit(code)

    if args.hearing_self_test:
        payload = run_hearing_self_test(voice_dir=args.voice_dir.strip() or None)
        emit(payload)
        return 0 if payload.get("ok") else 1

    if args.ears_self_test:
        payload = run_own_ears_self_test()
        emit(payload)
        return 0 if payload.get("ok") else 1

    if args.self_test:
        payload = run_speech_self_test()
        emit(payload)
        return 0 if payload.get("ok") else 1

    if args.probe:
        emit(probe_payload())
        return 0

    if _import_whisper() is None:
        emit({"ok": False, "reason": "missing-dependency", "error": _whisper_error})
        return 0

    if args.load_probe:
        import time

        started = time.time()
        try:
            get_model(args.model)
            emit(
                {
                    "ok": True,
                    "model": args.model,
                    "cache": cache_dir(),
                    "elapsedMs": int((time.time() - started) * 1000),
                    "loadCount": _load_count,
                }
            )
        except Exception as exc:  # noqa: BLE001
            emit({"ok": False, "reason": "model-load-failed", "error": str(exc)[-600:]})
        return 0

    if not args.audio or not os.path.exists(args.audio):
        emit({"ok": False, "reason": "no-audio", "error": "No audio file was supplied."})
        return 0

    try:
        emit(transcribe_file(args.audio, args.model, args.language, args.initial_prompt))
    except Exception as exc:  # noqa: BLE001
        fault = classify_stt_exception(exc)
        emit(
            {
                "ok": False,
                "reason": fault.kind,
                "sttClass": fault.kind,
                "error": voice_runtime.scrub_text(str(fault)[-600:], 600),
                "fix": fault.fix,
            }
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

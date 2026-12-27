"""The voice chain: FRIDAY Voice Live, then Supertonic 3, then Kokoro (sherpa-onnx), then Windows SAPI.

FRIDAY Voice Live (``tts_pocket``) is the first voice and Supertonic the next one (``voice_runtime``). Supertonic's
input goes through the Roman Hinglish front-end first (``supertonic_text``): Roman Hindi words reach it in Devanagari,
so the female voice reads them as Hindi, not as English spellings; English words stay as written.
``FRIDAY_TTS_FRONTEND=0`` turns that off (the text goes as written), and without the Lekhani data the text also goes
as written.

When Supertonic is not installed or cannot speak, or a reply asks for Kokoro by name, this module speaks through
``tts_kokoro`` after the same front-end (``voice_text_frontend``). Kokoro speaks only after its isolated probe passed in
this session (``tts_kokoro.status(probe=True)``). When Kokoro cannot speak (weights, the ``sherpa_onnx`` package or a
lexicon missing, a model the runtime cannot open, an engine error, or it ran too slow) it returns None and says why,
and the caller answers ``local-tts-unavailable`` with the list of what it tried: the desktop then speaks with SAPI,
the last link, which is always there. Nothing here makes up audio.

The real-time-factor gate mirrors the ``rtf`` gate of the voice tier plan (``maxRtf`` 1.0): a voice that needs more
than ``MAX_RTF`` seconds of work per second of speech, three clips in a row, is skipped for the rest of the session.
"""

from __future__ import annotations

import os
import threading
import time
from typing import Any

import tts_kokoro
import voice_text_frontend

CHAIN = ("friday-live-voice", "supertonic-3", "kokoro", "windows-sapi")
MAX_RTF = 1.0
GATE_CLIPS = 3  # consecutive clips over the limit that close the gate
MIN_AUDIO_S = 0.4  # shorter clips say nothing about speed (start-up cost dominates)
KOKORO_ENGINE = "kokoro"
FRONTEND_SWITCH = "FRIDAY_TTS_FRONTEND"  # "0" sends Supertonic the text as written


class RtfGate:
    """Closes a voice that is too slow for live speech. ``record`` takes seconds of work and seconds of audio."""

    def __init__(self, max_rtf: float = MAX_RTF, clips: int = GATE_CLIPS) -> None:
        self.max_rtf = max_rtf
        self.clips = clips
        self.slow = 0
        self.last_rtf = 0.0
        self._lock = threading.Lock()

    def record(self, work_s: float, audio_s: float) -> None:
        if audio_s < MIN_AUDIO_S:
            return
        with self._lock:
            self.last_rtf = work_s / audio_s
            self.slow = self.slow + 1 if self.last_rtf > self.max_rtf else 0

    @property
    def closed(self) -> bool:
        return self.slow >= self.clips

    def reset(self) -> None:
        with self._lock:
            self.slow, self.last_rtf = 0, 0.0


GATE = RtfGate()


def plan(supertonic_ready: bool, live_state: str = "missing-data") -> list[dict]:
    """The chain in order with the state of each link, for the status reply and the Doctor row."""
    kokoro = tts_kokoro.status()
    state = "too-slow" if GATE.closed and kokoro["state"] == "ready" else kokoro["state"]
    return [
        {"id": CHAIN[0], "role": "first", "state": live_state},
        {"id": CHAIN[1], "role": "fallback", "state": "ready" if supertonic_ready else "missing-data"},
        {
            "id": CHAIN[2],
            "role": "fallback",
            "state": state,
            "voices": kokoro["voices"],
            "rtf": round(GATE.last_rtf, 3),
        },
        {"id": CHAIN[3], "role": "last resort", "state": "ready"},
    ]


def frontend_state() -> str:
    """``ready`` or ``missing-data``: whether the Roman-to-Devanagari front end has its data. Never raises."""
    try:
        return str(voice_text_frontend.status().get("frontend") or voice_text_frontend.STATE_MISSING)
    except Exception:  # noqa: BLE001 - a status read must never break the voice status
        return "missing-data"


def spoken_frontend_state() -> str:
    """The front-end state a spoken clip was made under: ``off`` when the switch sends the text as written, else
    ``frontend_state()``. A saved clip carries it, so a line read before the Lekhani data arrived is not replayed
    after. Never raises."""
    if os.environ.get(FRONTEND_SWITCH, "").strip() == "0":
        return "off"
    return frontend_state()


def text_version() -> str:
    """A short fingerprint of the built-in pronunciation map, or "" when it cannot be read. Never raises."""
    try:
        return str(voice_text_frontend.TEXT_VERSION or "")
    except Exception:  # noqa: BLE001 - an identity field never breaks a reply
        return ""


def supertonic_text(text: str, lang: str = "") -> str:
    """The text Supertonic should read: Roman Hindi words in Devanagari (English words, digits handled by the
    Supertonic clause front-end as before). Without the Lekhani data the hand-checked spelling table still converts the
    words it knows. The text as written when the switch is off, no word was converted, or the front-end failed.
    Never raises."""
    if os.environ.get(FRONTEND_SWITCH, "").strip() == "0":
        return text
    try:
        prepared = voice_text_frontend.prepare(text, lang)
    except Exception:  # noqa: BLE001 - prepare never raises; this guards a broken import of its data
        return text
    if prepared.converted <= 0 or not prepared.text.strip():
        return text
    return prepared.text


def speak(text: str, speed: float = 1.0, lang: str = "", style: str = "") -> tuple[tuple[Any, int] | None, dict]:
    """Kokoro speaks ``text``: ``((float32 samples, sample rate), info)`` or ``(None, info)`` with ``info["fallback"]``
    naming why the chain moves on to SAPI. ``info`` also carries the voice id and the front-end state. Never raises."""
    state = tts_kokoro.status(probe=True)["state"]
    info: dict = {"engine": KOKORO_ENGINE}
    if state != "ready":
        return None, {**info, "fallback": f"kokoro-{state}"}
    if GATE.closed:
        return None, {**info, "fallback": "kokoro-too-slow"}
    try:
        prepared = voice_text_frontend.prepare(text, lang)
        voice_lang = (lang or prepared.language).lower()
        started = time.perf_counter()
        made = tts_kokoro.synthesize(prepared.text, speed, voice_lang, style)
        work = time.perf_counter() - started
    except Exception:  # noqa: BLE001 - the chain moves on, the reply never breaks
        return None, {**info, "fallback": "kokoro-failed"}
    if made is None:
        return None, {**info, "fallback": "kokoro-failed", "frontend": prepared.frontend}
    samples, rate, voice = made
    GATE.record(work, samples.size / rate)
    return (samples, rate), {**info, "voiceId": voice, "frontend": prepared.frontend, "rtf": round(GATE.last_rtf, 3)}

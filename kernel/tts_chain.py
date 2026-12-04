"""The voice chain: Supertonic 3, then Kokoro (sherpa-onnx), then Windows SAPI.

Supertonic stays the first voice (``voice_runtime``). When it is not installed, or a reply asks for Kokoro by name,
this module speaks through ``tts_kokoro`` after the Roman Hinglish front-end (``voice_text_frontend``). When Kokoro
cannot speak (weights, the ``sherpa_onnx`` package or the phonemiser data missing, an engine error, or it ran too slow)
it returns None and says why, and the caller answers ``local-tts-unavailable``: the desktop then speaks with SAPI, the
last link, which is always there. Nothing here makes up audio.

The real-time-factor gate mirrors the ``rtf`` gate of the voice tier plan (``maxRtf`` 1.0): a voice that needs more
than ``MAX_RTF`` seconds of work per second of speech, three clips in a row, is skipped for the rest of the session.
"""

from __future__ import annotations

import threading
import time
from typing import Any

import tts_kokoro
import voice_text_frontend

CHAIN = ("supertonic-3", "kokoro", "windows-sapi")
MAX_RTF = 1.0
GATE_CLIPS = 3  # consecutive clips over the limit that close the gate
MIN_AUDIO_S = 0.4  # shorter clips say nothing about speed (start-up cost dominates)
KOKORO_ENGINE = "kokoro"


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


def plan(supertonic_ready: bool) -> list[dict]:
    """The chain in order with the state of each link, for the status reply and the Doctor row."""
    kokoro = tts_kokoro.status()
    state = "too-slow" if GATE.closed and kokoro["state"] == "ready" else kokoro["state"]
    return [
        {"id": CHAIN[0], "role": "first", "state": "ready" if supertonic_ready else "missing-data"},
        {
            "id": CHAIN[1],
            "role": "fallback",
            "state": state,
            "voices": kokoro["voices"],
            "rtf": round(GATE.last_rtf, 3),
        },
        {"id": CHAIN[2], "role": "last resort", "state": "ready"},
    ]


def speak(text: str, speed: float = 1.0, lang: str = "", style: str = "") -> tuple[tuple[Any, int] | None, dict]:
    """Kokoro speaks ``text``: ``((float32 samples, sample rate), info)`` or ``(None, info)`` with ``info["fallback"]``
    naming why the chain moves on to SAPI. ``info`` also carries the voice id and the front-end state. Never raises."""
    state = tts_kokoro.status()["state"]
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

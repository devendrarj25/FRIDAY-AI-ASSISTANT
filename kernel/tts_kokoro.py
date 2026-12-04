"""FRIDAY's second voice: Kokoro-82M (ONNX, Apache-2.0) spoken through the sherpa-onnx runtime, no torch.

Kokoro is the fallback after Supertonic 3 in the voice chain (``tts_chain``): Supertonic, then this, then Windows SAPI.
The weights are the pinned files of ``onnx-community/Kokoro-82M-v1.0-ONNX`` (``kokoro-82m-fp16`` on a PC with 16 GB
or more, else ``kokoro-82m-q8f16``; ``PLAN_PINS`` in ``electron/voice-pins.cjs``) that the Install Manager places in
``<FRIDAY root>/models/<catalog id>``. This module never downloads and never fakes audio: it speaks only when the pinned
files, the ``sherpa_onnx`` package and the phonemiser data are all there, and ``status`` says which one is missing, so
the chain falls to SAPI honestly.

Default voices are female: ``hf_alpha`` (``hf_beta`` for the second style) for Hindi and ``af_heart`` for English.
Kokoro reads Devanagari; Roman Hindi must go through ``voice_text_frontend`` first.

The sherpa-onnx Kokoro model wants one ``voices.bin`` and a ``tokens.txt``; both are built here from the pinned
per-voice files and ``tokenizer.json`` into ``<FRIDAY root>/cache/kokoro``. Its phonemiser needs an ``espeak-ng-data``
folder next to the weights (``<models>/<catalog id>/espeak-ng-data``). Setup fetches the pinned
``espeak-ng-data.tar.bz2`` (``DATA_PINS`` in ``electron/voice-pins.cjs``, GPL-3.0-or-later data, optional, never
bundled) and unpacks it with ``scripts/unpack-data-archive.py``; until the folder is whole (every file of
``ESPEAK_NEEDS`` there, not empty) ``status`` is ``missing-espeak-data``.
"""

from __future__ import annotations

import importlib
import json
import os
import threading
from pathlib import Path
from typing import Any

# Pinned files (bytes from PLAN_PINS; the Install Manager checks the SHA-256, a size check here finds a partial copy).
MODELS = {
    "kokoro-82m-fp16": ("onnx/model_fp16.onnx", 163_234_740),
    "kokoro-82m-q8f16": ("onnx/model_q8f16.onnx", 86_033_585),
}
SHARED_FILES = {
    "tokenizer.json": 3497,
    "voices/hf_alpha.bin": 522_240,
    "voices/hf_beta.bin": 522_240,
    "voices/af_heart.bin": 522_240,
}
VOICES = ("hf_alpha", "hf_beta", "af_heart")  # the order of the speaker ids in voices.bin
HINDI_VOICES = ("hf_alpha", "hf_beta")
ENGLISH_VOICE = "af_heart"
SAMPLE_RATE = 24_000
ESPEAK_DIR = "espeak-ng-data"
# The files that make the unpacked folder whole; ``DATA_PINS["espeak-ng-data"].needs`` in electron/voice-pins.cjs is the
# same list (core/__tests__/voice-plan-pins.test.ts keeps them equal).
ESPEAK_NEEDS = ("phontab", "phonindex", "phondata", "intonations", "en_dict", "hi_dict")
SPEED_RANGE = (0.5, 2.0)

_import = importlib.import_module  # replaced by the tests: the runtime is optional
_lock = threading.Lock()
_engine: dict[str, Any] = {"key": "", "tts": None, "failed": ""}


def _root() -> Path:
    root = os.environ.get("FRIDAY_ROOT", "").strip()
    return Path(root) if root else Path.home() / ".friday"


def model_dir() -> tuple[Path, str] | None:
    """The folder of the best installed Kokoro build and its catalog id (fp16 first), or None. Reads sizes only."""
    for catalog_id, (model, size) in MODELS.items():
        folder = _root() / "models" / catalog_id
        try:
            if (folder / model).stat().st_size != size:
                continue
            if all((folder / name).stat().st_size == want for name, want in SHARED_FILES.items()):
                return folder, catalog_id
        except OSError:
            continue
    return None


def espeak_whole(folder: Path) -> bool:
    """Is the unpacked ``espeak-ng-data`` folder under ``folder`` whole? A stat of each needed file, nothing is read."""
    try:
        return all((folder / ESPEAK_DIR / name).stat().st_size > 0 for name in ESPEAK_NEEDS)
    except OSError:
        return False


def _runtime() -> Any | None:
    try:
        return _import("sherpa_onnx")
    except Exception:  # noqa: BLE001 - a missing or broken optional package is a status, not a failure
        return None


def status() -> dict:
    """``{"state": ..., ...}`` with state ``ready``, ``missing-data`` (weights), ``missing-runtime`` (sherpa_onnx) or
    ``missing-espeak-data``. Never raises, opens nothing."""
    found = model_dir()
    base: dict = {"engine": "kokoro", "runner": "sherpa-onnx", "voices": list(VOICES)}
    if found is None:
        return {**base, "state": "missing-data"}
    folder, catalog_id = found
    base["pin"] = catalog_id
    if _runtime() is None:
        return {**base, "state": "missing-runtime"}
    if not espeak_whole(folder):
        return {**base, "state": "missing-espeak-data"}
    return {**base, "state": "ready"}


def ready() -> bool:
    return status()["state"] == "ready"


def voice_for(lang: str, style: str = "") -> str:
    """The female default voice id: ``af_heart`` for English, ``hf_alpha`` for Hindi (``hf_beta`` for the F2 and F4
    styles). Kokoro has no pinned male voice, so a male style also gets the female default."""
    if (lang or "").lower().startswith("en"):
        return ENGLISH_VOICE
    return "hf_beta" if (style or "").upper() in ("F2", "F4") else "hf_alpha"


def _sherpa_files(folder: Path) -> tuple[Path, Path]:
    """``voices.bin`` and ``tokens.txt`` for sherpa-onnx, built once from the pinned files."""
    cache = _root() / "cache" / "kokoro"
    cache.mkdir(parents=True, exist_ok=True)
    voices, tokens = cache / "voices.bin", cache / "tokens.txt"
    if not voices.is_file():
        voices.write_bytes(b"".join((folder / f"voices/{name}.bin").read_bytes() for name in VOICES))
    if not tokens.is_file():
        vocab = json.loads((folder / "tokenizer.json").read_text(encoding="utf-8"))["model"]["vocab"]
        lines = (f"{token} {index}\n" for token, index in sorted(vocab.items(), key=lambda kv: kv[1]))
        tokens.write_text("".join(lines), encoding="utf-8")
    return voices, tokens


def _open(folder: Path, catalog_id: str, runtime: Any) -> Any:
    """The shared sherpa-onnx offline TTS object, built once per model folder."""
    key = f"{folder}|{catalog_id}"
    if _engine["key"] == key and _engine["tts"] is not None:
        return _engine["tts"]
    model_file = MODELS[catalog_id][0]
    voices, tokens = _sherpa_files(folder)
    kokoro = runtime.OfflineTtsKokoroModelConfig(
        model=str(folder / model_file), voices=str(voices), tokens=str(tokens), data_dir=str(folder / ESPEAK_DIR)
    )
    model = runtime.OfflineTtsModelConfig(kokoro=kokoro, num_threads=2, provider="cpu")
    tts = runtime.OfflineTts(runtime.OfflineTtsConfig(model=model))
    _engine.update(key=key, tts=tts, failed="")
    return tts


def synthesize(text: str, speed: float = 1.0, lang: str = "", style: str = "") -> tuple[Any, int, str] | None:
    """``(float32 samples in -1..1, sample rate, voice id)`` or None when Kokoro cannot speak (see ``status``).

    Never raises. The text must already be through ``voice_text_frontend`` when it is Roman Hindi. Empty audio is None:
    nothing is ever made up."""
    spoken = (text or "").strip()
    if not spoken or not ready():
        return None
    found = model_dir()
    runtime = _runtime()
    if found is None or runtime is None:
        return None
    voice = voice_for(lang, style)
    clamped = min(SPEED_RANGE[1], max(SPEED_RANGE[0], float(speed or 1.0)))
    try:
        with _lock:
            tts = _open(found[0], found[1], runtime)
            audio = tts.generate(spoken, sid=VOICES.index(voice), speed=clamped)
        import numpy as np  # type: ignore

        samples = np.asarray(audio.samples, dtype=np.float32)
        rate = int(getattr(audio, "sample_rate", SAMPLE_RATE) or SAMPLE_RATE)
    except Exception as exc:  # noqa: BLE001 - the engine failing is a fallback to the next voice
        _engine.update(key="", tts=None, failed=type(exc).__name__)
        return None
    return (samples, rate, voice) if samples.size else None

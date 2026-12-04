"""FRIDAY's second voice: Kokoro-82M (ONNX, Apache-2.0) spoken through the sherpa-onnx runtime, no torch.

Kokoro is the fallback after Supertonic 3 in the voice chain (``tts_chain``): Supertonic, then this, then Windows SAPI.
The weights are the pinned files of ``onnx-community/Kokoro-82M-v1.0-ONNX`` (``kokoro-82m-fp16`` on a PC with 16 GB
or more, else ``kokoro-82m-q8f16``; ``PLAN_PINS`` in ``electron/voice-pins.cjs``) that the Install Manager places in
``<FRIDAY root>/models/<catalog id>`` on demand (setup does not fetch them). This module never downloads and never fakes
audio.

sherpa-onnx is never trusted with a model in this process before it has opened that model in a separate process. Its
Kokoro loader reads ``sample_rate``, ``n_speakers`` and ``style_dim`` from the ONNX metadata and, when one is missing,
ends the whole process with ``_Exit(-1)`` (``SHERPA_ONNX_READ_META_DATA`` in ``csrc/macros.h``, v2.0.3 and master):
no ``except`` can catch that. The ``onnx-community`` graphs carry none of those keys (sherpa's own Kokoro packages get
them from its ``add_meta_data.py``). So ``status(probe=True)`` runs this file with ``--probe`` in a child process,
once per model per session, which opens the model and speaks one short English line; only a child that comes back
with audio makes the state ``ready``. A child that dies, hangs past ``PROBE_TIMEOUT_S`` or cannot open the model makes
it ``incompatible-model``; a child that cannot import ``sherpa_onnx`` makes it ``missing-runtime``; empty audio with no
lexicon file makes it ``missing-lexicon``. Until a probe ran the state is ``unprobed``; a plain ``status()`` never
starts one, so the status reply stays cheap.

Text input: since v2.0.0 sherpa-onnx no longer uses espeak-ng (``data_dir`` is "Deprecated. Ignored since v2.0.0") and
reads words through ``lexicon`` files only (``lexicon*.txt`` next to the weights are passed when present). Its official
Kokoro lexicons cover English and Chinese; there is no Hindi lexicon, so Kokoro is not a Hindi voice on this runtime and
stays an on-demand, probe-gated fallback. The pinned ``espeak-ng-data`` folder is neither read nor required.

Default voices are female: ``hf_alpha`` (``hf_beta`` for the second style) for Hindi and ``af_heart`` for English.
Roman Hindi goes through ``voice_text_frontend`` first (``tts_chain``).

The sherpa-onnx Kokoro model wants one ``voices.bin`` and a ``tokens.txt``; both are built here from the pinned
per-voice files and ``tokenizer.json`` into ``<FRIDAY root>/cache/kokoro``.
"""

from __future__ import annotations

import importlib
import json
import os
import subprocess
import sys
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
# The files that make an unpacked ``espeak-ng-data`` folder whole; ``DATA_PINS["espeak-ng-data"].needs`` in
# electron/voice-pins.cjs is the same list (core/__tests__/voice-plan-pins.test.ts keeps them equal). sherpa-onnx 2.x
# does not read the folder: ``espeak_whole`` only reports whether the on-demand data is there.
ESPEAK_NEEDS = ("phontab", "phonindex", "phondata", "intonations", "en_dict", "hi_dict")
SPEED_RANGE = (0.5, 2.0)
LEXICON_GLOB = "lexicon*.txt"
PROBE_TEXT = "Hello."
PROBE_TIMEOUT_S = 120.0  # a cold disk and a slow CPU open the fp16 graph in seconds; a hang is cut here
_PROBE_NO_RUNTIME = 3  # exit code of the child when ``import sherpa_onnx`` fails

_import = importlib.import_module  # replaced by the tests: the runtime is optional
_lock = threading.Lock()
_engine: dict[str, Any] = {"key": "", "tts": None, "failed": ""}
_probes: dict[str, dict] = {}  # model key -> {"state", "detail"}: the probe result of this session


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


def lexicons(folder: Path) -> list[Path]:
    """The sherpa-onnx lexicon files next to the weights (``lexicon*.txt``), sorted; none for the pinned graphs."""
    try:
        return sorted(path for path in folder.glob(LEXICON_GLOB) if path.is_file())
    except OSError:
        return []


def _probe_key(folder: Path, catalog_id: str) -> str:
    return f"{folder}|{catalog_id}|{','.join(path.name for path in lexicons(folder))}"


def _tail(text: str) -> str:
    """The last non-empty line of a child's output, short: the runtime's own words for the Doctor row."""
    lines = [line.strip() for line in (text or "").splitlines() if line.strip()]
    return lines[-1][:200] if lines else ""


def _run_probe(folder: Path, catalog_id: str) -> dict:
    """Open the model and speak one line in a child process: ``{"state", "detail"}``. Never raises."""
    try:
        _sherpa_files(folder)
    except (OSError, ValueError, KeyError) as exc:
        return {"state": "missing-data", "detail": f"the voice files could not be prepared: {type(exc).__name__}"}
    command = [sys.executable, str(Path(__file__).resolve()), "--probe", str(folder), catalog_id]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    try:
        done = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=PROBE_TIMEOUT_S,
            env=dict(os.environ),
            creationflags=flags,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {"state": "incompatible-model", "detail": f"the probe timed out after {PROBE_TIMEOUT_S:.0f} s"}
    except OSError as exc:
        return {"state": "missing-runtime", "detail": f"the probe could not start: {type(exc).__name__}"}
    said = _tail(done.stdout)
    try:
        answer = json.loads(said) if said.startswith("{") else {}
    except ValueError:
        answer = {}
    if done.returncode == _PROBE_NO_RUNTIME:
        return {"state": "missing-runtime", "detail": str(answer.get("error") or _tail(done.stderr))}
    if done.returncode != 0 or not isinstance(answer.get("samples"), int):
        why = _tail(done.stderr) or str(answer.get("error") or "")
        return {"state": "incompatible-model", "detail": f"sherpa-onnx ended with code {done.returncode}: {why}"}
    if answer["samples"] > 0:
        return {"state": "ready", "detail": ""}
    if not lexicons(folder):
        return {"state": "missing-lexicon", "detail": "the runtime made no audio: no lexicon file next to the weights"}
    return {"state": "incompatible-model", "detail": "the runtime made no audio from the probe line"}


def status(probe: bool = False) -> dict:
    """``{"state": ..., ...}`` with state ``missing-data`` (weights), ``missing-runtime`` (sherpa_onnx), ``unprobed``
    (not opened in a child process yet), ``incompatible-model``, ``missing-lexicon`` or ``ready`` (the child spoke).
    Never raises and never opens the model in this process; ``probe=True`` runs the child probe once per session."""
    found = model_dir()
    base: dict = {"engine": "kokoro", "runner": "sherpa-onnx", "voices": list(VOICES)}
    if found is None:
        return {**base, "state": "missing-data"}
    folder, catalog_id = found
    base["pin"] = catalog_id
    if _runtime() is None:
        return {**base, "state": "missing-runtime"}
    key = _probe_key(folder, catalog_id)
    result = _probes.get(key)
    if result is None and probe:
        with _lock:
            result = _probes.get(key)
            if result is None:
                result = _probes[key] = _run_probe(folder, catalog_id)
    if result is None:
        return {**base, "state": "unprobed"}
    return {**base, "state": result["state"], **({"detail": result["detail"]} if result.get("detail") else {})}


def ready() -> bool:
    """True only after this session's isolated probe spoke; never starts the probe."""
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
    """The shared sherpa-onnx offline TTS object, built once per model folder (only after the probe passed)."""
    key = f"{folder}|{catalog_id}"
    if _engine["key"] == key and _engine["tts"] is not None:
        return _engine["tts"]
    model_file = MODELS[catalog_id][0]
    voices, tokens = _sherpa_files(folder)
    lexicon = ",".join(str(path) for path in lexicons(folder))
    kokoro = runtime.OfflineTtsKokoroModelConfig(
        model=str(folder / model_file), voices=str(voices), tokens=str(tokens), lexicon=lexicon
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
    if not spoken or status(probe=True)["state"] != "ready":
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


def _probe_main(folder: str, catalog_id: str) -> int:
    """The child side of the probe: open the model with the real runtime, speak ``PROBE_TEXT``, print the sample count.
    sherpa-onnx may end this process on its own; the parent reads that as ``incompatible-model``."""
    try:
        runtime = importlib.import_module("sherpa_onnx")
    except Exception as exc:  # noqa: BLE001 - any import failure means the runtime cannot be used
        sys.stdout.write(json.dumps({"error": f"sherpa_onnx: {exc}"[:200]}) + "\n")
        return _PROBE_NO_RUNTIME
    tts = _open(Path(folder), catalog_id, runtime)
    audio = tts.generate(PROBE_TEXT, sid=VOICES.index(ENGLISH_VOICE), speed=1.0)
    sys.stdout.write(json.dumps({"samples": len(audio.samples), "rate": int(audio.sample_rate)}) + "\n")
    return 0


if __name__ == "__main__" and len(sys.argv) == 4 and sys.argv[1] == "--probe":
    raise SystemExit(_probe_main(sys.argv[2], sys.argv[3]))

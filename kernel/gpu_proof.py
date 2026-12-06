"""A short, bounded proof that speech really runs on the GPU (no network, no download).

Setup asks it once the voice models are on disk and records the answer in ``<root>/runtime/gpu-smoke.json``. The voice
plan and Doctor read that record, so a card whose CUDA libraries load but whose speech model cannot run on it is never
promised as the GPU ear.

The proof is cheap on purpose: ctranslate2 must see a CUDA device, then the planned speech size (or the smallest size
that is already on disk) is opened on CUDA from the local folder and decodes about 1.5 seconds of generated audio. With
no speech weights on disk yet it stops at the device (``level: "device"``) and says so. Every outcome is JSON on the
last line of stdout; the process exit code is always 0 (a failed proof is a notice for the caller, never a failure).
"""

from __future__ import annotations

import argparse
import importlib
import importlib.util
import json
import math
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

# Smallest first after the planned size: a tiny model proves the CUDA libraries and the card as well as a large one.
FALLBACK_SIZES = ("small", "base", "tiny")
CLIP_SECONDS = 1.5
SAMPLE_RATE = 16000


def size_dir(size: str, root: str | None = None) -> Path | None:
    """The folder of a speech size whose weights are on disk (``cache/stt/<size>``), or None. Nothing is created."""
    base_root = root if root is not None else os.environ.get("FRIDAY_ROOT")
    base = Path(base_root) / "cache" / "stt" if base_root else Path.home() / ".friday" / "cache" / "stt"
    folder = base / size
    try:
        if (folder / "config.json").is_file() and (folder / "model.bin").is_file():
            return folder
    except OSError:
        return None
    return None


def generated_clip(seconds: float = CLIP_SECONDS) -> list[float]:
    """A quiet generated tone (no recording, no file): enough to run the encoder and the decoder once."""
    count = int(seconds * SAMPLE_RATE)
    return [0.1 * math.sin(2 * math.pi * 220.0 * index / SAMPLE_RATE) for index in range(count)]


def pick_model(planned: str, root: str | None, finder: Callable[[str, str | None], Path | None] = size_dir):
    """``(size, folder)`` of the planned size if on disk, else of the first fallback size on disk, else Nones."""
    for size in dict.fromkeys([planned, *FALLBACK_SIZES]):
        if not size:
            continue
        folder = finder(size, root)
        if folder is not None:
            return size, folder
    return None, None


def compute_candidates(compute: str) -> list[str]:
    """The planned compute type, then float16 (the same retry kernel/stt.py open_whisper makes on the card)."""
    ordered = [compute or "float16", "float16"]
    return list(dict.fromkeys(ordered))


def run_proof(
    planned: str = "small",
    compute: str = "int8_float16",
    root: str | None = None,
    *,
    ct2: Any = None,
    model_cls: Any = None,
    finder: Callable[[str, str | None], Path | None] = size_dir,
    clock: Callable[[], float] = time.monotonic,
    expose: Callable[[], None] | None = None,
) -> dict:
    """The proof result (ok, level "model" or "device", model, planned, compute, ms, reason).

    ``ct2``, ``model_cls``, ``finder``, ``clock`` and ``expose`` are injectable so the tests need no GPU and no package.
    """
    out: dict = {
        "ok": False,
        "level": "none",
        "planned": planned,
        "model": "",
        "compute": compute,
        "ms": 0,
        "reason": "",
    }
    try:
        if expose is None:
            import stt  # the CUDA 12 pip libraries are put on the loader path the way the live worker does

            stt.expose_cuda_dirs(stt.nvidia_pip_dirs())
        else:
            expose()
        if ct2 is None:
            import ctranslate2 as ct2  # type: ignore
        devices = int(ct2.get_cuda_device_count())
    except Exception as exc:  # noqa: BLE001 - the answer is the reason
        out["reason"] = f"ctranslate2 could not ask for a CUDA device: {str(exc)[:120]}"
        return out
    if devices <= 0:
        out["reason"] = "ctranslate2 reports no CUDA device"
        return out
    size, folder = pick_model(planned, root, finder)
    if folder is None:
        out.update(ok=True, level="device", reason="no speech model is on disk yet, so only the CUDA device was proven")
        return out
    out["model"] = size
    try:
        if model_cls is None:
            from faster_whisper import WhisperModel as model_cls  # type: ignore
        clip = generated_clip()
        np = importlib.util.find_spec("numpy") and importlib.import_module("numpy")
        if np is not None:  # a plain list is accepted by the fakes the tests inject
            clip = np.asarray(clip, dtype="float32")
    except Exception as exc:  # noqa: BLE001
        out["reason"] = f"faster-whisper could not be imported: {str(exc)[:120]}"
        return out
    last = ""
    for kind in compute_candidates(compute):
        started = clock()
        try:
            model = model_cls(str(folder), device="cuda", compute_type=kind, local_files_only=True)
            segments, _info = model.transcribe(clip, beam_size=1, language="en", vad_filter=False)
            list(segments)
        except Exception as exc:  # noqa: BLE001
            last = f"{size} {kind} on cuda: {str(exc)[:120]}"
            continue
        out.update(ok=True, level="model", compute=kind, ms=int((clock() - started) * 1000), reason="")
        if size != planned:
            out["reason"] = f"{planned} is not on disk, so {size} was used"
        return out
    out["reason"] = last or "the speech model did not load on the card"
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Bounded GPU speech proof (no network, no download).")
    parser.add_argument("--size", default="small")
    parser.add_argument("--compute", default="int8_float16")
    args = parser.parse_args(argv)
    result = run_proof(args.size, args.compute)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

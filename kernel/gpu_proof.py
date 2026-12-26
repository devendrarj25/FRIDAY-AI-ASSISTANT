"""A short, bounded proof that speech really runs on the GPU (no network, no download).

Setup asks it once the voice models are on disk and records the answer in ``<root>/runtime/gpu-smoke.json``. The voice
plan and Doctor read that record, so a card whose CUDA libraries load but whose speech model cannot run on it is never
promised as the GPU ear.

``--cpu-bench`` runs ``run_cpu_bench`` instead: the measured real-time factor of large-v3-turbo int8 on this CPU, which
decides whether a CPU PC may listen with turbo (kernel/stt.py ``cpu_promotion_ok``).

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
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

# Setup may run this file with an embeddable Python, whose ._pth leaves the script folder out of sys.path.
_KERNEL_DIR = str(Path(__file__).resolve().parent)
if _KERNEL_DIR not in sys.path:
    sys.path.insert(0, _KERNEL_DIR)

import paths  # noqa: E402

# Smallest first after the planned size: a tiny model proves the CUDA libraries and the card as well as a large one.
FALLBACK_SIZES = ("small", "base", "tiny")
CLIP_SECONDS = 1.5
SAMPLE_RATE = 16000


def size_dir(size: str, root: str | None = None) -> Path | None:
    """The folder of a speech size whose weights are on disk (``cache/stt/<size>``), or None. Nothing is created."""
    base = paths.place("cache", "stt", base=root)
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
    if folder is None or size is None:
        out.update(ok=True, level="device", reason="no speech model is on disk yet, so only the CUDA device was proven")
        return out
    try:
        if model_cls is None:
            from faster_whisper import WhisperModel as model_cls  # type: ignore
        clip = generated_clip()
        np = importlib.util.find_spec("numpy") and importlib.import_module("numpy")
        if np is not None:  # a plain list is accepted by the fakes the tests inject
            clip = np.asarray(clip, dtype="float32")
    except Exception as exc:  # noqa: BLE001
        out["model"] = size
        out["reason"] = f"faster-whisper could not be imported: {str(exc)[:120]}"
        return out
    planned_on_disk = size == planned
    last = ""
    # The planned size first; when it is on disk and does not run on the card, the smaller sizes on disk are tried, so
    # the plan can put the size that does run on the GPU (`plannedFailed` says what happened to the planned one).
    for size_try in dict.fromkeys([size, *FALLBACK_SIZES]):
        folder_try = folder if size_try == size else finder(size_try, root)
        if folder_try is None:
            continue
        out["model"] = size_try
        for kind in compute_candidates(compute if size_try == size else "int8_float16"):
            started = clock()
            try:
                model = model_cls(str(folder_try), device="cuda", compute_type=kind, local_files_only=True)
                segments, _info = model.transcribe(clip, beam_size=1, language="en", vad_filter=False)
                list(segments)
            except Exception as exc:  # noqa: BLE001
                last = f"{size_try} {kind} on cuda: {str(exc)[:120]}"
                if size_try == size and not out.get("plannedFailed"):
                    out["plannedFailed"] = last
                continue
            out.update(ok=True, level="model", compute=kind, ms=int((clock() - started) * 1000), reason="")
            if size_try != planned:
                out["reason"] = (
                    f"{planned} did not run on the card ({out['plannedFailed']}), so {size_try} ran"
                    if planned_on_disk
                    else f"{planned} is not on disk, so {size_try} was used"
                )
            else:
                out.pop("plannedFailed", None)
            return out
    out["model"] = size
    out["reason"] = last or "the speech model did not load on the card"
    out.pop("plannedFailed", None)
    return out


CPU_BENCH_SIZE = "large-v3-turbo"
CPU_BENCH_CLIP_SECONDS = 8.0


def run_cpu_bench(
    root: str | None = None,
    *,
    model_cls: Any = None,
    finder: Callable[[str, str | None], Path | None] = size_dir,
    clock: Callable[[], float] = time.monotonic,
    ram_gb: float = 0.0,
    cores: int = 0,
    threads: int = 0,
) -> dict:
    """The measured real-time factor of large-v3-turbo int8 on THIS CPU (no network, no download): the model opens from
    ``cache/stt/large-v3-turbo`` and decodes a generated 8 s clip twice (the first pass is the engine's warm-up and is
    not counted). The record `{ok, rtf, clipSeconds, ramGb, cores, model, compute, synthetic}` is what kernel/stt.py
    ``cpu_bench_record`` reads: 0.5 or less on 8 or more physical cores and 24 GB of RAM promotes turbo to the live ear.
    The clip is generated (a tone, no recording), so it is encoder-dominated; the line is conservative for that reason
    and the result is marked ``synthetic``.
    """
    out: dict = {
        "ok": False,
        "model": CPU_BENCH_SIZE,
        "compute": "int8",
        "rtf": 0.0,
        "clipSeconds": CPU_BENCH_CLIP_SECONDS,
        "ramGb": ram_gb,
        "cores": cores,
        "synthetic": True,
        "reason": "",
    }
    folder = finder(CPU_BENCH_SIZE, root)
    if folder is None:
        out["reason"] = f"{CPU_BENCH_SIZE} is not on disk, so there is nothing to measure"
        return out
    try:
        if model_cls is None:
            from faster_whisper import WhisperModel as model_cls  # type: ignore
        clip = generated_clip(CPU_BENCH_CLIP_SECONDS)
        np = importlib.util.find_spec("numpy") and importlib.import_module("numpy")
        if np is not None:
            clip = np.asarray(clip, dtype="float32")
        kwargs = {"cpu_threads": threads} if threads > 0 else {}
        model = model_cls(str(folder), device="cpu", compute_type="int8", local_files_only=True, **kwargs)
        elapsed = 0.0
        for _round in range(2):
            started = clock()
            segments, _info = model.transcribe(clip, beam_size=1, language="en", vad_filter=False)
            list(segments)
            elapsed = clock() - started
    except Exception as exc:  # noqa: BLE001 - the answer is the reason
        out["reason"] = f"{CPU_BENCH_SIZE} int8 could not be measured: {str(exc)[:120]}"
        return out
    out.update(ok=True, rtf=round(max(elapsed, 0.0) / CPU_BENCH_CLIP_SECONDS, 3))
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Bounded GPU speech proof (no network, no download).")
    parser.add_argument("--size", default="small")
    parser.add_argument("--compute", default="int8_float16")
    parser.add_argument("--cpu-bench", action="store_true", help="measure large-v3-turbo int8 on the CPU instead")
    parser.add_argument("--ram-gb", type=float, default=0.0)
    parser.add_argument("--cores", type=int, default=0)
    args = parser.parse_args(argv)
    if args.cpu_bench:
        import voice_budget

        print(json.dumps(run_cpu_bench(ram_gb=args.ram_gb, cores=args.cores, threads=voice_budget.steady("asr_final"))))
        return 0
    result = run_proof(args.size, args.compute)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

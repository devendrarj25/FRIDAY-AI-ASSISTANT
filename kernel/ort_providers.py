"""One place that decides which ONNX Runtime execution providers FRIDAY asks for, and keeps the runtime quiet.

A build that lists ``TensorrtExecutionProvider`` tries it first, prints a long error block when the TensorRT libraries
are missing and only then falls back. FRIDAY never asks for TensorRT: every session gets an explicit list, CUDA then
CPU when a CUDA runtime is verified and the plan allows the GPU, otherwise the CPU alone. A PC without a GPU wheel
behaves exactly as before.
"""

from __future__ import annotations

import contextlib
import os
import sys
from collections.abc import Callable, Mapping
from typing import Any

CPU = "CPUExecutionProvider"
CUDA = "CUDAExecutionProvider"
TENSORRT = "TensorrtExecutionProvider"
LOG_SEVERITY_ERROR = 3


def _runtime(ort: Any = None) -> Any:
    if ort is not None:
        return ort
    try:
        import onnxruntime  # type: ignore[import-not-found]

        return onnxruntime
    except Exception:  # noqa: BLE001 - no runtime: the CPU list stands
        return None


def quiet_runtime(ort: Any = None) -> None:
    """Lower the runtime's default logger to errors only (no provider fallback chatter)."""
    runtime = _runtime(ort)
    setter = getattr(runtime, "set_default_logger_severity", None)
    if callable(setter):
        with contextlib.suppress(Exception):  # quiet is a courtesy, never a failure
            setter(LOG_SEVERITY_ERROR)


def quiet_options(options: Any = None, ort: Any = None) -> Any:
    """``options`` (or a fresh ``SessionOptions``) with the log severity at 3; ``None`` when there is nothing to set."""
    quiet_runtime(ort)
    if options is None:
        runtime = _runtime(ort)
        try:
            options = runtime.SessionOptions() if runtime is not None else None
        except Exception:  # noqa: BLE001
            options = None
    if options is not None:
        with contextlib.suppress(Exception):
            options.log_severity_level = LOG_SEVERITY_ERROR
    return options


def available(ort: Any = None) -> list[str]:
    """The providers this runtime has, with TensorRT removed; empty when onnxruntime is missing."""
    runtime = _runtime(ort)
    if runtime is None:
        return []
    try:
        return [str(name) for name in runtime.get_available_providers() if str(name) != TENSORRT]
    except Exception:  # noqa: BLE001
        return []


def cuda_verified() -> bool:
    """Whether the kernel verified the CUDA 12 libraries (``stt.cuda_runtime_ready``); false when unknown."""
    try:
        import stt

        return bool(stt.cuda_runtime_ready())
    except Exception:  # noqa: BLE001 - unknown is not verified
        return False


def providers_for(prefer_gpu: bool, *, cuda_ok: bool | None = None, ort: Any = None) -> list[str]:
    """The explicit provider list: CUDA then CPU only when asked for, built into the runtime and verified."""
    if prefer_gpu and CUDA in available(ort) and (cuda_verified() if cuda_ok is None else cuda_ok):
        return [CUDA, CPU]
    return [CPU]


def speech_prefers_gpu(env: Mapping[str, str] | None = None) -> bool:
    """Whether the plan lets speech use the GPU: the desktop sets FRIDAY_STT_CUDA to 1 on a usable NVIDIA card and
    the owner (or a CPU-only plan) can set it to 0. Unset leaves the choice to the verified CUDA runtime."""
    raw = str((os.environ if env is None else env).get("FRIDAY_STT_CUDA", "")).strip().lower()
    return raw not in {"0", "false", "no", "off"}


def _say(line: str) -> None:
    print(line, file=sys.stderr, flush=True)


def open_with_cpu_retry[T](
    opener: Callable[[list[str]], T], providers: list[str], note: Callable[[str], None] = _say
) -> T:
    """``opener(providers)``; when a list that starts with CUDA raises, one calm line and one retry on the CPU alone.

    A CPU list is opened once and its error is raised as it is, so a damaged file is never retried."""
    try:
        return opener(providers)
    except Exception:  # noqa: BLE001 - any CUDA failure falls back; a CPU-only list re-raises below
        if not providers or providers[0] != CUDA:
            raise
        note("The graphics card could not open this speech model; using the CPU instead.")
        return opener([CPU])


def without_tensorrt(names: Any) -> list[str]:
    """``names`` as strings with TensorRT dropped; the CPU when nothing is left."""
    kept = [str(name) for name in names or () if str(name) != TENSORRT]
    return kept or [CPU]

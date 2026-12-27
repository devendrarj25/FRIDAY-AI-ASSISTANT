"""One place that decides which ONNX Runtime execution providers FRIDAY asks for, and keeps the runtime quiet.

A build that lists ``TensorrtExecutionProvider`` tries it first, prints a long error block when the TensorRT libraries
are missing and only then falls back. FRIDAY never asks for TensorRT: every session gets an explicit list, CUDA then
CPU when a CUDA runtime is verified and the plan allows the GPU, otherwise the CPU alone. A PC without a GPU wheel
behaves exactly as before.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import sys
from collections.abc import Callable, Mapping
from typing import Any

import gpu_budget

CPU = "CPUExecutionProvider"
CUDA = "CUDAExecutionProvider"
TENSORRT = "TensorrtExecutionProvider"
DML = "DmlExecutionProvider"
LOG_SEVERITY_ERROR = 3
SOFTWARE_VENDOR_ID = 0x1414  # Microsoft: the Basic Render Driver and WARP, never a compute adapter
_VENDOR_RANK = {0x10DE: 3, 0x1002: 2, 0x8086: 1}  # NVIDIA, AMD, Intel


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
    if raw in {"0", "false", "no", "off", "own"}:  # ("own": only a size the owner picked himself, kernel/stt.py)
        return False
    # The owner's Compute choice and the desktop's live GPU state (kernel/gpu_budget.py) can keep speech on the CPU too.
    return gpu_budget.gpu_allowed(env)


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


# ---- DirectML adapter choice -----------------------------------------------------------------------------------
# ONNX Runtime's DirectML ``device_id`` is the enumeration order of the hardware adapters of
# ``IDXGIFactory::EnumAdapters``
# (0 = the default adapter). On a hybrid laptop that default can be the integrated part, so the speech sessions name
# the discrete card. The Basic Render Driver is enumerated after the hardware adapters and is never chosen.

_NAME_NOISE = {"nvidia", "amd", "intel", "geforce", "radeon", "graphics", "laptop", "gpu", "series", "with", "max", "q"}


def _words(name: str) -> set[str]:
    cleaned = re.sub(r"\((?:r|tm)\)", "", str(name or "").lower())
    return {w for w in re.sub(r"[^a-z0-9]+", " ", cleaned).split() if len(w) > 1 and w not in _NAME_NOISE}


def is_software_adapter(adapter: Mapping[str, Any]) -> bool:
    name = str(adapter.get("name", "")).lower()
    return (
        adapter.get("vendorId") == SOFTWARE_VENDOR_ID
        or "basic render" in name
        or "warp" in name.split()
        or adapter.get("software") is True
    )


def choose_dml_adapter(adapters: Any, hint: Mapping[str, Any] | str | None = None) -> int | None:
    """The DXGI index of the adapter DirectML should use, or None to leave the runtime's default.

    The plan's own pick (``hint``: its ``computeGpu`` record or a name) wins when exactly one adapter matches its model
    words; otherwise the discrete adapter with the most dedicated memory (then NVIDIA, AMD, Intel, lower index).
    The software adapter is never chosen, and one real adapter needs no choice."""
    real = [a for a in (adapters or []) if isinstance(a, Mapping) and not is_software_adapter(a)]
    if len(real) < 2:
        return None
    name = hint.get("name") if isinstance(hint, Mapping) else hint
    want = _words(str(name or ""))
    if want:
        scored = sorted(((len(want & _words(a.get("name", ""))), a) for a in real), key=lambda t: -t[0])
        if scored[0][0] > 0 and scored[0][0] > scored[1][0]:
            return _index(scored[0][1])
    best = sorted(
        real,
        key=lambda a: (
            -float(a.get("dedicatedMb") or 0),
            -_VENDOR_RANK.get(int(a.get("vendorId") or 0), 0),
            _index(a) or 0,
        ),
    )
    top, second = best[0], best[1]
    if float(top.get("dedicatedMb") or 0) <= 0:
        return None  # no adapter reports dedicated memory: nothing certain
    if float(top.get("dedicatedMb") or 0) == float(second.get("dedicatedMb") or 0) and top.get(
        "vendorId"
    ) == second.get("vendorId"):
        return None  # two equal cards: the default is as good as any
    return _index(top)


def _index(adapter: Mapping[str, Any]) -> int | None:
    value = adapter.get("index")
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def dxgi_adapters() -> list[dict[str, Any]]:
    """The DXGI adapters in enumeration order (Windows only; [] elsewhere or on any failure). ctypes, no new package."""
    if sys.platform != "win32":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        class _Guid(ctypes.Structure):
            _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]

        class _Desc1(ctypes.Structure):
            _fields_ = [
                ("Description", ctypes.c_wchar * 128),
                ("VendorId", wintypes.UINT),
                ("DeviceId", wintypes.UINT),
                ("SubSysId", wintypes.UINT),
                ("Revision", wintypes.UINT),
                ("DedicatedVideoMemory", ctypes.c_size_t),
                ("DedicatedSystemMemory", ctypes.c_size_t),
                ("SharedSystemMemory", ctypes.c_size_t),
                ("LuidLow", wintypes.DWORD),
                ("LuidHigh", wintypes.LONG),
                ("Flags", wintypes.UINT),
            ]

        # IID_IDXGIFactory1 {770aae78-f26f-4dba-a829-253c83d1b387}
        iid = _Guid(0x770AAE78, 0xF26F, 0x4DBA, (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87))
        factory = ctypes.c_void_p()
        if ctypes.windll.dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) != 0:  # type: ignore[attr-defined]
            return []

        def slot(obj: ctypes.c_void_p, index: int, restype: Any, *argtypes: Any) -> Any:
            table = ctypes.cast(ctypes.cast(obj, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
            return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(table[index])

        out: list[dict[str, Any]] = []
        enum_adapters1 = slot(factory, 12, ctypes.c_long, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))
        for index in range(32):
            adapter = ctypes.c_void_p()
            if enum_adapters1(factory, index, ctypes.byref(adapter)) != 0:
                break
            desc = _Desc1()
            slot(adapter, 10, ctypes.c_long, ctypes.POINTER(_Desc1))(adapter, ctypes.byref(desc))
            out.append(
                {
                    "index": index,
                    "name": desc.Description,
                    "vendorId": int(desc.VendorId),
                    "dedicatedMb": int(desc.DedicatedVideoMemory) // (1024 * 1024),
                    "luid": f"{int(desc.LuidHigh) & 0xFFFFFFFF:08x}{int(desc.LuidLow):08x}",
                    "software": bool(desc.Flags & 2),
                }
            )
            slot(adapter, 2, ctypes.c_ulong)(adapter)  # Release
        slot(factory, 2, ctypes.c_ulong)(factory)
        return out
    except Exception:  # noqa: BLE001 - an unreadable adapter list leaves the runtime's default
        return []


def planned_gpu(env: Mapping[str, str] | None = None) -> dict[str, Any] | None:
    """The plan's card (``runtime.computeGpu`` of <FRIDAY_ROOT>/runtime/chat-ctx.json), or None."""
    root = str((os.environ if env is None else env).get("FRIDAY_ROOT", "")).strip()
    if not root:
        return None
    try:
        with open(os.path.join(root, "runtime", "chat-ctx.json"), encoding="utf-8") as handle:
            gpu = (json.load(handle).get("runtime") or {}).get("computeGpu")
    except Exception:  # noqa: BLE001 - no plan record: the memory rule decides
        return None
    return gpu if isinstance(gpu, dict) and isinstance(gpu.get("name"), str) else None


_dml_cache: list[int | None] = []


def dml_device_id(
    env: Mapping[str, str] | None = None,
    *,
    adapters: Callable[[], list[dict[str, Any]]] | None = None,
    hint: Mapping[str, Any] | str | None = None,
) -> int | None:
    """The DirectML ``device_id`` for this PC, read once: ``FRIDAY_DML_DEVICE_ID`` (the owner's own value), else the
    plan's card matched to the DXGI list, else the biggest discrete adapter; None leaves the runtime's default.
    Injected ``adapters``/``hint`` (tests) bypass the cache."""
    raw = str((os.environ if env is None else env).get("FRIDAY_DML_DEVICE_ID", "")).strip()
    if raw.isdigit() and int(raw) < 64:
        return int(raw)
    injected = adapters is not None
    if not injected and _dml_cache:
        return _dml_cache[0]
    chosen = choose_dml_adapter((adapters or dxgi_adapters)(), hint if hint is not None else planned_gpu(env))
    if not injected:
        _dml_cache[:] = [chosen]
    return chosen


def with_dml_device(providers: Any, device_id: int | None) -> list[Any]:
    """``providers`` with DirectML given its ``device_id`` (``(name, options)`` form); unchanged without one."""
    listed = list(providers or [])
    if device_id is None:
        return listed
    return [(DML, {"device_id": device_id}) if str(p) == DML else p for p in listed]

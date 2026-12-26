"""Runtime & engine manager.

Detects what is installed, compares against the latest published version and
installs from official sources only (winget where available, otherwise the
vendor's own installer URL). Nothing is fetched from unofficial mirrors.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path

import paths
import win_console
from env_guard import which

CATALOG = {
    "Python": {
        "kind": "runtime",
        "probe": ["python", "--version"],
        "winget": "python-series",
        "source": "python.org",
    },
    "Node.js": {"kind": "runtime", "probe": ["node", "-v"], "winget": "OpenJS.NodeJS.LTS", "source": "nodejs.org"},
    "Git": {"kind": "tool", "probe": ["git", "--version"], "winget": "Git.Git", "source": "git-scm.com"},
    "Ollama": {"kind": "engine", "probe": ["ollama", "--version"], "winget": "Ollama.Ollama", "source": "ollama.com"},
    "llama.cpp": {
        "kind": "engine",
        "probe": ["llama-server", "--version"],
        "winget": None,
        "source": "github.com/ggml-org/llama.cpp",
    },
    "CUDA Toolkit": {
        "kind": "runtime",
        "probe": ["nvcc", "--version"],
        "winget": "Nvidia.CUDA",
        "source": "developer.nvidia.com",
    },
    "VS Code": {
        "kind": "tool",
        "probe": ["code", "--version"],
        "winget": "Microsoft.VisualStudioCode",
        "source": "code.visualstudio.com",
    },
    "Java (Temurin)": {
        "kind": "runtime",
        "probe": ["java", "-version"],
        "winget": "EclipseAdoptium.Temurin.21.JDK",
        "source": "adoptium.net",
    },
}


def _versions_config(config_dir: str | None = None) -> dict:
    """config/toolchain-versions.json: ``FRIDAY_CONFIG_DIR``, ``<FRIDAY_ROOT>/config``, else the checkout."""
    bases = [config_dir or os.environ.get("FRIDAY_CONFIG_DIR", "")]
    if paths.known_root():
        bases.append(str(paths.place("config")))
    if not os.environ.get("FRIDAY_PACKAGED"):
        bases.append(str(Path(__file__).resolve().parent.parent / "config"))
    for base in bases:
        if not base:
            continue
        try:
            value = json.loads((Path(base) / "toolchain-versions.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(value, dict):
            return value
    return {}


def _series_key(series: str) -> tuple[int, ...]:
    return tuple(int(part) for part in series.split("."))


def python_series(root: str | None = None, config_dir: str | None = None) -> str:
    """The one Python series FRIDAY takes now (``3.14``), the answer of electron/toolchain-pack.cjs ``pythonSeries``.

    The candidates are ``pythonPrefer`` of config/toolchain-versions.json at or above ``pythonMinimum``. The answer
    kept by scripts/python-fit.cjs under ``<FRIDAY_ROOT>/cache/python-fit.json`` decides when it is valid (schema 1,
    one of the candidates, a date, a 16-hex inputs key); else ``pythonFallback``; and when that is not a candidate
    the newest candidate below it. With no readable config the interpreter that runs the kernel is the series."""
    versions = _versions_config(config_dir)
    here = f"{sys.version_info.major}.{sys.version_info.minor}"
    floor = ".".join(str(versions.get("pythonMinimum", "")).split(".")[:2])
    candidates = sorted(
        {s for s in map(str, versions.get("pythonPrefer", []) or []) if re.fullmatch(r"3\.\d+", s)},
        key=_series_key,
        reverse=True,
    )
    if re.fullmatch(r"3\.\d+", floor):
        candidates = [s for s in candidates if _series_key(s) >= _series_key(floor)]
    if not candidates:
        return here
    chosen = str(versions.get("pythonFallback", "")) or candidates[0]
    base = (root if root is not None else os.environ.get("FRIDAY_ROOT", "")).strip()
    if base:
        try:
            kept = json.loads((Path(base) / "cache" / "python-fit.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            kept = None
        if (
            isinstance(kept, dict)
            and kept.get("schema") == 1
            and kept.get("minor") in candidates
            and isinstance(kept.get("checkedAt"), str)
            and re.fullmatch(r"[0-9a-f]{16}", str(kept.get("inputs", "")))
        ):
            chosen = kept["minor"]
    below = [s for s in candidates if _series_key(s) <= _series_key(chosen)]
    return chosen if chosen in below else (below[0] if below else candidates[0])


def winget_id(name: str) -> str | None:
    """The winget package of a catalog row; Python is named per series (``Python.Python.3.14``), derived."""
    spec = CATALOG[name]["winget"]
    return f"Python.Python.{python_series()}" if spec == "python-series" else spec


# The GPU name and the inference runtimes do not change from one second to the next, but the desktop asks for
# them on every status poll and each answer runs a program (nvidia-smi can take seconds while a model loads).
# They are read off the event loop and remembered: a status answer never waits for a new reading. A stale value is
# returned as it is and read again behind it, so a busy card cannot make "is FRIDAY up" look like "FRIDAY is down".
HARDWARE_TTL_S = 60.0
# The very first answer has nothing remembered yet: it waits this long for the reading, then answers without it.
HARDWARE_FIRST_WAIT_S = 1.0


class RuntimeManager:
    def __init__(self, root: Path, storage) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.storage = storage
        self._hardware: dict[str, tuple[float, object]] = {}
        self._reading: dict[str, asyncio.Task] = {}

    def _remembered(self, key: str, read, *, now=time.monotonic):
        """The last answer for `key` while it is fresh, otherwise a new one (a caller that may wait: a runtime list)."""
        hit = self._hardware.get(key)
        at = now()
        if hit is not None and at - hit[0] < HARDWARE_TTL_S:
            return hit[1]
        value = read()
        self._hardware[key] = (at, value)
        return value

    def _read_behind(self, key: str, read) -> asyncio.Task:
        """The one reading of `key` in flight, off the event loop; a second asker joins it."""
        task = self._reading.get(key)
        if task is not None and not task.done() and task.get_loop() is asyncio.get_running_loop():
            return task

        async def job() -> None:
            try:
                value = await asyncio.to_thread(read)
            except Exception:
                # A reading that failed keeps the last good value; the next poll after the TTL tries again.
                hit = self._hardware.get(key)
                if hit is not None:
                    self._hardware[key] = (time.monotonic(), hit[1])
                return
            self._hardware[key] = (time.monotonic(), value)

        task = asyncio.get_running_loop().create_task(job())
        self._reading[key] = task
        return task

    async def _at_once(self, key: str, read, *, now=time.monotonic):
        """The last answer for `key` at once; a missing or stale one is read behind the answer."""
        hit = self._hardware.get(key)
        if hit is not None and now() - hit[0] < HARDWARE_TTL_S:
            return hit[1]
        task = self._read_behind(key, read)
        if hit is not None:
            return hit[1]
        await asyncio.wait({task}, timeout=HARDWARE_FIRST_WAIT_S)
        hit = self._hardware.get(key)
        return hit[1] if hit is not None else None

    async def hardware_status(self) -> dict:
        """GPU and inference runtimes for `kernel.status`: what is remembered, None for a value not read yet."""
        gpu, inference = await asyncio.gather(
            self._at_once("gpu", self.gpu_info),
            self._at_once("inference", self.inference_runtimes),
        )
        return {"gpu": gpu, "inference": inference}

    def gpu_info(self) -> str:
        smi = which("nvidia-smi")
        if smi is None:
            return "no NVIDIA GPU detected"
        try:
            out = subprocess.run(
                [smi, "--query-gpu=name,driver_version", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=10,
                **win_console.hidden(),
            )
            return out.stdout.strip().splitlines()[0]
        except Exception:
            return "unknown GPU"

    def inference_runtimes(self) -> dict:
        """Which local inference runtimes this Python can use, without importing the heavy ones.

        ONNX Runtime is asked for its execution providers (CPU always; DirectML on Windows, CUDA with an NVIDIA
        build). Diffusers and torch are only looked up on the import path, because importing them takes seconds
        and gigabytes. The result tells FRIDAY which optional features can start, not that they have been run."""
        import importlib.util
        from importlib import metadata

        def version(dist: str) -> str | None:
            try:
                return metadata.version(dist)
            except metadata.PackageNotFoundError:
                return None

        onnx: dict = {
            "installed": version("onnxruntime") or version("onnxruntime-gpu") or version("onnxruntime-directml")
        }
        providers: list[str] = []
        if onnx["installed"]:
            try:
                import onnxruntime as ort  # type: ignore

                providers = list(ort.get_available_providers())
            except Exception:
                providers = []
        onnx["providers"] = providers
        onnx["gpu"] = next((p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in providers), None)
        return {
            "onnxruntime": onnx,
            "diffusers": {"installed": version("diffusers")},
            "torch": {"installed": version("torch"), "importable": importlib.util.find_spec("torch") is not None},
        }

    def _installed(self, name: str) -> str | None:
        spec = CATALOG[name]
        exe = spec["probe"][0]
        found = which(exe)
        if found is None:
            return None
        try:
            out = subprocess.run(
                [found, *spec["probe"][1:]], capture_output=True, text=True, timeout=15, **win_console.hidden()
            )
            return (out.stdout or out.stderr).strip().splitlines()[0]
        except Exception:
            return "unknown"

    def describe(self) -> list[dict]:
        return [
            {
                "name": name,
                "kind": spec["kind"],
                # Up to 8 --version probes: one Install Manager page load must not start 8 programs each time.
                "installed": self._remembered(f"installed:{name}", lambda n=name: self._installed(n)),
                "source": spec["source"],
                "manager": "winget" if winget_id(name) else "vendor",
            }
            for name, spec in CATALOG.items()
        ]

    async def install(self, name: str) -> AsyncIterator[dict]:
        spec = CATALOG.get(name)
        if spec is None:
            yield {"name": name, "state": "failed", "error": "unknown runtime"}
            return
        if not winget_id(name):
            yield {
                "name": name,
                "state": "manual",
                "message": f"Download {name} from {spec['source']} — no winget package available.",
            }
            return

        yield {"name": name, "state": "installing", "manager": "winget"}
        # winget runs for minutes: on the event loop it froze every other request, the status poll included.
        proc = await asyncio.to_thread(
            win_console.run,
            [
                "winget",
                "install",
                "--id",
                str(winget_id(name)),
                "--silent",
                "--accept-package-agreements",
                "--accept-source-agreements",
            ],
            capture_output=True,
            text=True,
        )
        self._hardware.pop(f"installed:{name}", None)
        yield {
            "name": name,
            "state": "done" if proc.returncode == 0 else "failed",
            "code": proc.returncode,
            "output": (proc.stdout or proc.stderr)[-4000:],
            "installed": await asyncio.to_thread(self._installed, name),
        }

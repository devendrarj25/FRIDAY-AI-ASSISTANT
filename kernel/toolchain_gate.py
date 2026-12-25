"""Plans for FRIDAY's own tools. The process environment is never replaced."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path, PurePath

from env_guard import which

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "config" / "toolchain-manifest.json"

DENIED = {"torch", "vllm", "vosk", "piper-tts", "kokoro-onnx", "sherpa-onnx", "silero-vad"}
KNOWN = {
    "pip",
    "faster-whisper",
    "edge-tts",
    "numpy",
    "httpx",
    "supertonic",
}


def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def _distance(left: str, right: str) -> int:
    if abs(len(left) - len(right)) > 2:
        return 3
    previous = list(range(len(right) + 1))
    for i, a in enumerate(left, start=1):
        current = [i]
        for j, b in enumerate(right, start=1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a != b)))
        previous = current
    return previous[-1]


def typosquat(name: str) -> str | None:
    for known in KNOWN:
        if name != known and _distance(name, known) == 1:
            return known
    return None


def contained(workspace: Path, raw: str) -> Path:
    root = workspace.resolve()
    target = (root / raw).resolve()
    if target != root and root not in target.parents:
        raise PermissionError("path escapes the workspace root")
    return target


def isolated_env(present: dict[str, str], preference: str = "bundled-first") -> dict[str, str]:
    manifest = load_manifest()
    rank = {"bundled": 0, "on-demand": 1, "external": 2}
    if preference == "on-demand-first":
        rank = {"on-demand": 0, "bundled": 1, "external": 2}
    if preference == "system-first":
        rank = {"external": 0, "on-demand": 1, "bundled": 2}
    packs = sorted(manifest["packs"], key=lambda pack: rank.get(pack["tier"], 9))
    dirs = [present[pack["id"]] for pack in packs if present.get(pack["id"])]
    return {"PATH": ";".join(dirs), "FRIDAY_TOOLCHAIN": "1"}


# ---------------------------------------------------------------- the GPU build of ONNX Runtime stays
#
# onnxruntime-gpu and onnxruntime-directml hold the same `onnxruntime` module as the plain CPU wheel, but pip treats
# them as different packages: faster-whisper, supertonic and others declare plain `onnxruntime`, so a pip install that
# resolves dependencies itself puts the CPU wheel over the GPU build's files. The same rule as the app's guard
# (electron/kernel-deps.cjs guardPipInstallArgs): with a GPU build installed, the install is resolved once without
# installing (`--dry-run --report`), the plain wheel is taken out, and the rest is installed as exact `name==version`
# lines with `--no-deps`. It runs inside the target interpreter (this file run as a script, `--ort-safe-pip`), so the
# planner never blocks on pip and the venv it reads is the one pip installs into.

GPU_ONNX_RUNTIMES = ("onnxruntime-gpu", "onnxruntime-directml")
ORT_SAFE_FLAG = "--ort-safe-pip"
GATE_FILE = Path(__file__).resolve()

# pip options that say where wheels come from or how pip behaves; they stay on the exact `--no-deps` install.
KEPT_FLAGS = {
    "--disable-pip-version-check",
    "--prefer-binary",
    "--no-cache-dir",
    "--no-index",
    "--user",
    "--quiet",
    "-q",
    "--force-reinstall",
}
KEPT_WITH_VALUE = {
    "--index-url",
    "-i",
    "--extra-index-url",
    "--find-links",
    "-f",
    "--trusted-host",
    "--only-binary",
    "--timeout",
    "--retries",
}
DROPPED_WITH_VALUE = {"-r", "--requirement", "-c", "--constraint", "--upgrade-strategy"}


def canonical(name: str) -> str:
    """pip's name rule: case-insensitive, and `-`, `_` and `.` are the same character."""
    return re.sub(r"[-_.]+", "-", str(name or "").strip().lower())


def installed_gpu_onnx(versions: Callable[[str], str | None] | None = None) -> list[tuple[str, str]]:
    """The GPU or DirectML builds of ONNX Runtime this interpreter holds, as (name, version)."""

    def installed(dist: str) -> str | None:
        from importlib import metadata

        try:
            return metadata.version(dist)
        except metadata.PackageNotFoundError:
            return None

    read = versions or installed
    found = []
    for name in GPU_ONNX_RUNTIMES:
        version = read(name)
        if version:
            found.append((name, str(version)))
    return found


def strip_plain_onnxruntime(items: list) -> list:
    """A resolution report's `install` list without the plain `onnxruntime` wheel."""
    return [item for item in items if canonical((item.get("metadata") or {}).get("name", "")) != "onnxruntime"]


def exact_specs(items: list) -> list[str] | None:
    """The install lines of a resolution: a direct URL as it is, everything else `name==version`; None when one has
    no exact version (pip would then resolve the set itself)."""
    specs: list[str] = []
    for item in items:
        meta = item.get("metadata") or {}
        info = item.get("download_info") or {}
        name, version, url = str(meta.get("name") or ""), str(meta.get("version") or ""), str(info.get("url") or "")
        if item.get("is_direct") and url and not info.get("vcs_info"):
            specs.append(url)
        elif name and version:
            specs.append(f"{name}=={version}")
        else:
            return None
    return specs


def kept_pip_options(args: list[str]) -> list[str]:
    """The options of a `pip install` argument list that the exact install keeps."""
    kept: list[str] = []
    i = 0
    while i < len(args):
        arg = str(args[i])
        flag = arg.split("=", 1)[0]
        if arg in KEPT_FLAGS:
            kept.append(arg)
        elif flag in KEPT_WITH_VALUE:
            if "=" in arg:
                kept.append(arg)
            elif i + 1 < len(args):
                kept.extend([arg, str(args[i + 1])])
                i += 1
        elif flag in DROPPED_WITH_VALUE and "=" not in arg:
            i += 1
        i += 1
    return kept


def ort_safe_pip_argv(python: str, pip_args: list[str]) -> list[str]:
    """`python -m pip install <pip_args>` run through the ONNX Runtime guard inside that interpreter."""
    return [str(python), str(GATE_FILE), ORT_SAFE_FLAG, *[str(a) for a in pip_args]]


def ort_safe_pip_install(
    pip_args: list[str],
    run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    python: str = sys.executable,
    gpu: list[tuple[str, str]] | None = None,
    say: Callable[[str], None] = print,
) -> int:
    """Install `pip_args` with this interpreter's pip, keeping the CPU onnxruntime wheel off a GPU build. The exit code.

    No GPU build, or an install that already pins (`--no-deps`, `--require-hashes`): pip runs as asked. Otherwise the
    set is resolved first; a resolution that fails, or a package with no exact version, refuses (exit 2) rather than let
    pip resolve the CPU wheel in."""
    args = [str(a) for a in pip_args]
    base = [python, "-m", "pip", "install"]
    held = installed_gpu_onnx() if gpu is None else gpu
    if not held or any(a in ("--no-deps", "--require-hashes") for a in args):
        return run([*base, *args]).returncode
    name, version = held[0]
    with tempfile.TemporaryDirectory(prefix="friday-pip-report-") as tmp:
        report_file = Path(tmp) / "report.json"
        dry = run([*base, "--dry-run", "--quiet", "--report", str(report_file), *args])
        try:
            report = json.loads(report_file.read_text(encoding="utf-8")) if dry.returncode == 0 else None
        except (OSError, ValueError):
            report = None
    items = report.get("install") if isinstance(report, dict) else None
    if not isinstance(items, list):
        say(f"not installed: pip could not resolve the set ahead, and {name} {version} must not be replaced")
        return 2
    kept = strip_plain_onnxruntime(items)
    if len(kept) == len(items):
        return run([*base, *args]).returncode
    if not kept:
        say(f"nothing to install: {name} {version} already provides onnxruntime")
        return 0
    specs = exact_specs(kept)
    if specs is None:
        say(f"not installed: a package has no exact version, and {name} {version} must not be replaced")
        return 2
    say(f"the CPU onnxruntime wheel is left out ({name} {version} is installed)")
    return run([*base, *kept_pip_options(args), "--no-deps", *specs]).returncode


def plan_pip(action: str, args: dict, workspace: Path) -> dict:
    package = str(args.get("package") or "").strip().lower()
    if action in {"install", "uninstall"} and not package:
        return {"ok": False, "error": "missing package", "cause": "usage"}
    if package in DENIED:
        return {"ok": False, "error": f"{package} is not installed by FRIDAY", "cause": "denied"}
    close = typosquat(package) if package else None
    if close:
        return {"ok": False, "error": f"{package} looks like {close}", "cause": "typosquat"}
    if package and package not in KNOWN and action == "install" and args.get("level") != "full":
        return {"ok": False, "error": "package is not on the allow list", "cause": "allow"}
    exe = str(args.get("python") or "")
    if not exe:
        return {
            "ok": False,
            "error": "FRIDAY Python is not in the runtime folder",
            "cause": "no-python",
            "fatal": False,
        }
    argv = [exe, "-m", "pip", action]
    if package:
        argv.append(package)
    if action == "install":
        if args.get("confirm"):
            # The real install keeps a GPU build of ONNX Runtime (the guard runs inside that interpreter).
            argv = ort_safe_pip_argv(exe, [package] if package else [])
        else:
            argv.append("--dry-run")
    try:
        if args.get("path"):
            contained(workspace, str(args["path"]))
    except PermissionError as exc:
        return {"ok": False, "error": str(exc), "cause": "path"}
    return {
        "ok": True,
        "argv": argv,
        "dryRun": action == "install" and not args.get("confirm"),
        "cwd": str(workspace),
        "cause": "ok",
    }


def plan_node(action: str, args: dict, workspace: Path) -> dict:
    node = str(args.get("node") or "")
    npm = str(args.get("npm") or "npm")
    cache = str(workspace / ".friday-npm-cache")
    if action == "script":
        if not node:
            return {
                "ok": False,
                "error": "portable Node is not in the runtime folder",
                "cause": "missing",
                "fatal": False,
            }
        script = str(args.get("script") or "")
        try:
            target = contained(workspace, script)
        except PermissionError as exc:
            return {"ok": False, "error": str(exc), "cause": "path"}
        return {"ok": True, "argv": [node, str(target)], "cwd": str(workspace), "dryRun": False}
    if action == "npm-run":
        script = str(args.get("script") or "")
        return {
            "ok": True,
            "argv": [npm, "run", script, "--cache", cache, "--prefix", str(workspace)],
            "cwd": str(workspace),
            "dryRun": False,
        }
    package = str(args.get("package") or "")
    argv = [npm, "install", "--cache", cache, "--prefix", str(workspace)]
    if package:
        argv.append(package)
    return {
        "ok": True,
        "argv": argv,
        "cwd": str(workspace),
        "dryRun": not args.get("confirm"),
    }


def plan_cpp(action: str, args: dict, workspace: Path) -> dict:
    compiler = str(args.get("compiler") or "")
    if not compiler:
        return {
            "ok": False,
            "error": "the C toolchain is not in the runtime folder",
            "cause": "missing",
            "fatal": False,
        }
    source = str(args.get("source") or "")
    try:
        src = contained(workspace, source)
        out = contained(workspace, str(args.get("output") or "a.exe"))
    except PermissionError as exc:
        return {"ok": False, "error": str(exc), "cause": "path"}
    if action == "build":
        return {"ok": True, "argv": [compiler, str(src), "-o", str(out)], "cwd": str(workspace), "timeout": 20}
    return {"ok": True, "argv": [str(out)], "cwd": str(workspace), "timeout": 10}


def plan_git(action: str, args: dict, workspace: Path) -> dict:
    git = str(args.get("git") or "")
    if not git:
        return {"ok": False, "error": "Git is not in the isolated environment", "cause": "missing", "fatal": False}
    if action == "push":
        target = str(args.get("branch") or "")
        if target in {"main", "master"}:
            return {"ok": False, "error": "push to main is refused", "cause": "main"}
        if not args.get("confirm"):
            return {"ok": False, "error": "a remote action waits for the dial", "cause": "dial", "fatal": False}
    allowed = {
        "status": ["status", "--short"],
        "diff": ["diff"],
        "log": ["log", "-n", "20"],
        "branch": ["branch"],
        "commit": ["commit", "-m", str(args.get("message") or "update")],
        "push": ["push", "origin", str(args.get("branch") or "HEAD")],
    }
    argv = allowed.get(action)
    if not argv:
        return {"ok": False, "error": "git action is not available", "cause": "usage"}
    return {"ok": True, "argv": [git, *argv], "cwd": str(workspace), "dryRun": False}


def plan_java(action: str, args: dict, workspace: Path) -> dict:
    java = str(args.get("java") or "")
    javac = str(args.get("javac") or "")
    if action == "run" and not java:
        return {"ok": False, "error": "the JDK is not in the runtime folder", "cause": "missing", "fatal": False}
    if action == "compile" and not javac:
        return {"ok": False, "error": "the JDK is not in the runtime folder", "cause": "missing", "fatal": False}
    try:
        source = contained(workspace, str(args.get("source") or "Main.java"))
    except PermissionError as exc:
        return {"ok": False, "error": str(exc), "cause": "path"}
    if action == "compile":
        return {"ok": True, "argv": [javac, str(source)], "cwd": str(workspace), "timeout": 30}
    return {"ok": True, "argv": [java, str(source.with_suffix(""))], "cwd": str(workspace), "timeout": 20}


IMAGE = re.compile(r"^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9][A-Za-z0-9._-]*)?(@sha256:[0-9a-f]{64})?$")
LIMIT = re.compile(r"^\d+(\.\d+)?[bkmg]?$", re.IGNORECASE)


def _bind_mount(folder: PurePath) -> str:
    """The --mount value. Docker reads it as CSV, so a folder with a comma or a quote must be quoted."""
    source = str(folder)
    if "," in source or '"' in source:
        source = '"src=' + source.replace('"', '""') + '"'
        return f"type=bind,{source},dst=/work"
    return f"type=bind,src={source},dst=/work"


def plan_docker(action: str, args: dict, workspace: Path) -> dict:
    """Docker, scoped to one workspace: no privilege, no network unless asked, caps dropped."""
    docker = str(args.get("docker") or which("docker") or "")
    if not docker:
        return {
            "ok": False,
            "error": "Docker is not installed: add Docker Desktop from the Install Manager",
            "cause": "missing",
            "fatal": False,
        }
    if action == "status":
        return {
            "ok": True,
            "argv": [docker, "version", "--format", "{{.Server.Version}}"],
            "cwd": str(workspace),
            "timeout": 20,
        }
    image = str(args.get("image") or "").strip()
    if not IMAGE.match(image):
        return {"ok": False, "error": f"{image or 'an image'} is not a valid image name", "cause": "usage"}
    if action == "pull":
        return {"ok": True, "argv": [docker, "pull", image], "cwd": str(workspace), "timeout": 1800}
    command = args.get("command") or []
    if not isinstance(command, list) or not all(isinstance(part, str) for part in command):
        return {"ok": False, "error": "command must be a list of arguments", "cause": "usage"}
    memory = str(args.get("memory") or "1g")
    if not LIMIT.match(memory):
        return {"ok": False, "error": f"{memory} is not a memory limit", "cause": "usage"}
    timeout = max(5, min(int(args.get("timeout") or 300), 1800))
    argv = [
        docker,
        "run",
        "--rm",
        "--network",
        "bridge" if args.get("network") else "none",
        "--memory",
        memory,
        "--cpus",
        str(max(1, min(int(args.get("cpus") or 2), 8))),
        "--pids-limit",
        "256",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--mount",
        _bind_mount(workspace.resolve()),
        "-w",
        "/work",
        image,
        *command,
    ]
    return {"ok": True, "argv": argv, "cwd": str(workspace), "timeout": timeout}


def plan_ci(args: dict, workspace: Path) -> dict:
    text = " ".join(str(args.get(key) or "") for key in ("script", "extra"))
    if "workflow" in text or "dispatch" in text:
        return {"ok": False, "error": "hosted workflows are not dispatched from here", "cause": "dispatch"}
    return {
        "ok": True,
        "argv": ["npm", "run", "validate:local"],
        "cwd": str(workspace),
        "editsWorkflows": False,
    }


def redact_receipt(text: str) -> str:
    import re

    return re.sub(r"(?i)(password|token|api[_-]?key)\s*[:=]\s*\S+", r"\1: [blank]", text)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == ORT_SAFE_FLAG:
        sys.exit(ort_safe_pip_install(sys.argv[2:]))
    sys.exit(2)

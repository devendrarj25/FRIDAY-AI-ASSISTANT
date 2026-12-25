"""Code Runner: detect projects in the workspace and execute them safely.

Detection is fingerprint based (package.json, requirements.txt, pom.xml, ...).
Execution resolves the runtime first, optionally installs dependencies, then
spawns the process in the project directory with a timeout and captured
stdout/stderr. Nothing runs outside the folder it was detected in.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

import win_console
from env_guard import child_env
from env_guard import which as env_which

# A program name that Windows installs under another name: MinGW's GNU make is mingw32-make.exe.
WINDOWS_ALIASES = {"make": ("make", "mingw32-make")}


def find_program(
    name: str,
    which: Callable[[str], str | None] | None = None,
    windows: bool | None = None,
) -> str | None:
    """The full path of a program, or None.

    Windows cannot start `npm`, `npx`, `mvn`, `gradle`, `composer` or `bundle` by their bare name from
    subprocess: they are .cmd or .bat files, which CreateProcess does not look for. `shutil.which` follows
    PATHEXT, so the path it returns can be started. The default lookup searches the PATH a spawned command gets
    (env_guard.which: the registry and managed folders too), so what is found is what runs.
    """
    lookup = which or env_which
    on_windows = os.name == "nt" if windows is None else windows
    names = WINDOWS_ALIASES.get(name, (name,)) if on_windows else (name,)
    for candidate in names:
        found = lookup(candidate)
        if found:
            return found
    return None


def resolve_command(
    command: list[str],
    which: Callable[[str], str | None] | None = None,
    windows: bool | None = None,
) -> list[str]:
    """`command` with its program replaced by its full path when one is found."""
    found = find_program(command[0], which, windows) if command else None
    return [found, *command[1:]] if found else list(command)


# The ONNX Runtime guard of FRIDAY's pip roads (kernel/toolchain_gate.py, run as a script inside the interpreter it
# installs into; the gate module itself is imported by the agent tool layer alone).
GATE_SCRIPT = Path(__file__).resolve().parent / "toolchain_gate.py"
ORT_SAFE_FLAG = "--ort-safe-pip"


def _same_file(left: str, right: str) -> bool:
    try:
        return Path(left).resolve() == Path(right).resolve()
    except OSError:
        return False


def ort_safe_install_command(
    command: list[str],
    which: Callable[[str], str | None] | None = None,
    windows: bool | None = None,
    own: str = sys.executable,
) -> list[str]:
    """A project's `python -m pip install ...` that would run in FRIDAY's own interpreter goes through the ONNX Runtime
    guard there, so a project's requirements never put the CPU onnxruntime wheel over FRIDAY's GPU build. Any other
    command (another interpreter, another program) comes back as it is."""
    if len(command) < 4 or command[1:4] != ["-m", "pip", "install"]:
        return list(command)
    found = find_program(command[0], which, windows)
    if not found or not own or not _same_file(found, own):
        return list(command)
    return [found, str(GATE_SCRIPT), ORT_SAFE_FLAG, *command[4:]]


# fingerprint -> (language, runtime executable, run command, dependency command)
PROJECTS = [
    ("package.json", "JavaScript/TypeScript", "node", ["npm", "start"], ["npm", "install"]),
    (
        "requirements.txt",
        "Python",
        "python",
        ["python", "main.py"],
        ["python", "-m", "pip", "install", "-r", "requirements.txt"],
    ),
    ("pyproject.toml", "Python", "python", ["python", "-m", "app"], ["python", "-m", "pip", "install", "."]),
    ("pom.xml", "Java", "java", ["mvn", "-q", "exec:java"], ["mvn", "-q", "-DskipTests", "package"]),
    ("build.gradle", "Java", "java", ["gradle", "run"], ["gradle", "build"]),
    ("go.mod", "Go", "go", ["go", "run", "."], ["go", "mod", "download"]),
    ("Cargo.toml", "Rust", "cargo", ["cargo", "run"], ["cargo", "fetch"]),
    ("composer.json", "PHP", "php", ["php", "index.php"], ["composer", "install"]),
    ("Gemfile", "Ruby", "ruby", ["ruby", "main.rb"], ["bundle", "install"]),
    ("Makefile", "C/C++", "make", ["make", "run"], ["make"]),
]

# suffix -> (language, runtime, command template)
SNIPPETS = {
    ".js": ("JavaScript", "node", lambda f: ["node", f]),
    ".mjs": ("JavaScript", "node", lambda f: ["node", f]),
    ".ts": ("TypeScript", "npx", lambda f: ["npx", "--yes", "tsx", f]),
    ".py": ("Python", "python", lambda f: ["python", f]),
    ".rb": ("Ruby", "ruby", lambda f: ["ruby", f]),
    ".php": ("PHP", "php", lambda f: ["php", f]),
    ".go": ("Go", "go", lambda f: ["go", "run", f]),
    ".rs": ("Rust", "rustc", lambda f: ["rustc", f, "-o", f + ".out"]),
    ".java": ("Java", "java", lambda f: ["java", f]),
    ".c": ("C", "gcc", lambda f: ["gcc", f, "-o", f + ".out"]),
    ".cpp": ("C++", "g++", lambda f: ["g++", f, "-o", f + ".out"]),
    ".cs": ("C#", "dotnet", lambda f: ["dotnet", "script", f]),
}


class ProjectRunner:
    def __init__(self, roots: list[Path]) -> None:
        self.roots = [Path(r) for r in roots if r]

    # ----------------------------------------------------------- detection --
    def detect(self) -> list[dict]:
        found: list[dict] = []
        for root in self.roots:
            if not root.exists():
                continue
            for entry in sorted(root.iterdir()):
                if not entry.is_dir() or entry.name.startswith("."):
                    continue
                info = self._identify(entry)
                if info:
                    found.append(info)
        return found

    def _identify(self, directory: Path) -> dict | None:
        for fingerprint, language, runtime, command, install in PROJECTS:
            if (directory / fingerprint).exists():
                return {
                    "id": directory.name,
                    "path": str(directory),
                    "language": language,
                    "runtime": runtime,
                    "runtimeInstalled": find_program(runtime) is not None,
                    "entry": fingerprint,
                    "command": command,
                    "install": install,
                }
        # Loose source files still count as a runnable project.
        for file in sorted(directory.glob("*")):
            spec = SNIPPETS.get(file.suffix.lower())
            if spec:
                language, runtime, builder = spec
                return {
                    "id": directory.name,
                    "path": str(directory),
                    "language": language,
                    "runtime": runtime,
                    "runtimeInstalled": find_program(runtime) is not None,
                    "entry": file.name,
                    "command": builder(file.name),
                    "install": None,
                }
        return None

    # ----------------------------------------------------------- execution --
    def _spawn(self, command: list[str], cwd: str, timeout: int) -> dict:
        shown = " ".join(command)
        try:
            proc = subprocess.run(
                resolve_command(command),
                cwd=cwd,
                capture_output=True,
                text=True,
                timeout=timeout,
                # Model-authored code never sees FRIDAY's secrets.
                env=child_env(extra={"PYTHONUNBUFFERED": "1"}),
                **win_console.hidden(),
            )
            return {
                "ok": proc.returncode == 0,
                "code": proc.returncode,
                "stdout": proc.stdout[-20000:],
                "stderr": proc.stderr[-20000:],
                "command": shown,
            }
        except subprocess.TimeoutExpired:
            return {
                "ok": False,
                "code": None,
                "stdout": "",
                "stderr": f"Timed out after {timeout}s",
                "command": shown,
            }
        except FileNotFoundError:
            return {
                "ok": False,
                "code": None,
                "stdout": "",
                "stderr": f"{command[0]} is not installed",
                "command": shown,
            }

    def run(self, project_id: str, install: bool = False, timeout: int = 300) -> dict:
        project = next((p for p in self.detect() if p["id"] == project_id), None)
        if project is None:
            return {"ok": False, "error": f"project not found: {project_id}"}
        if not project["runtimeInstalled"]:
            return {
                "ok": False,
                "error": f"{project['runtime']} is not installed",
                "runtime": project["runtime"],
            }
        steps = []
        if install and project.get("install"):
            deps = ort_safe_install_command(project["install"])
            steps.append({"step": "dependencies", **self._spawn(deps, project["path"], timeout)})
            if not steps[-1]["ok"]:
                return {"ok": False, "project": project_id, "steps": steps}
        steps.append({"step": "run", **self._spawn(project["command"], project["path"], timeout)})
        return {"ok": steps[-1]["ok"], "project": project_id, "language": project["language"], "steps": steps}

    def snippet(self, language: str, code: str, timeout: int = 60) -> dict:
        suffix = next(
            (ext for ext, spec in SNIPPETS.items() if spec[0].lower() == str(language).lower()),
            None,
        )
        if suffix is None:
            return {"ok": False, "error": f"unsupported language: {language}"}
        _lang, runtime, builder = SNIPPETS[suffix]
        if find_program(runtime) is None:
            return {"ok": False, "error": f"{runtime} is not installed", "runtime": runtime}
        with tempfile.TemporaryDirectory(prefix="friday-run-") as tmp:
            file = Path(tmp) / f"snippet{suffix}"
            file.write_text(code, encoding="utf-8")
            result = self._spawn(builder(file.name), tmp, timeout)
            # Compiled languages: run the produced binary.
            binary = Path(tmp) / f"snippet{suffix}.out"
            if result["ok"] and binary.exists():
                result = self._spawn([str(binary)], tmp, timeout)
            return {"language": language, **result}

    def languages(self) -> list[dict]:
        return [
            {"language": spec[0], "runtime": spec[1], "installed": find_program(spec[1]) is not None}
            for spec in {v[0]: v for v in SNIPPETS.values()}.values()
        ]

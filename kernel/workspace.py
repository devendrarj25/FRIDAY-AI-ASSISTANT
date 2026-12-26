"""Primary-folder scanner and watcher.

The user picks one root folder at install / first launch. On every kernel start
we walk it, recognise code roots by their manifests, index changed files into
vector memory and then keep watching for edits while the app runs.
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path

import paths

SKIP_DIRS = {
    ".git",
    "node_modules",
    "venv",
    ".venv",
    "__pycache__",
    "dist",
    "build",
    "target",
    ".next",
    ".turbo",
    ".cache",
    "bin",
    "obj",
    ".idea",
    ".vs",
}

# FRIDAY's own machine folders and Windows system folders. They hold tens of thousands of small files (the bundled
# Python, caches, sandboxes) that nobody edits by hand, and walking them every 20 seconds is pure disk churn, which a
# virus scanner makes worse. Compared in lower case: Windows paths are not case-sensitive.
SKIP_DIRS_LOWER = {name.lower() for name in SKIP_DIRS} | {
    "runtime",
    "cache",
    "sandbox",
    "temporary",
    "site-packages",
    "$recycle.bin",
    "system volume information",
}


def _skip_dir(name: str) -> bool:
    return name.lower() in SKIP_DIRS_LOWER or name.startswith(".") or name.startswith("$")


SCAN_YIELD_EVERY = 500
SCAN_YIELD_SECONDS = 0.001
SCAN_FILES_PER_SECOND_OF_INTERVAL = 2000
SCAN_MAX_INTERVAL = 300.0

# His uploads: the Library page keeps its own index of them, so the watcher leaves the folder to it.
LIBRARY = "library"
# The table names single files only this deep (``config/x.json``, ``resources/icons/x.png``); below, the folder decides.
NAMED_FILE_DEPTH = 2


def _own_entry(root: Path):
    """In FRIDAY's own folder: which entries are hers and not looked at, asked of the one table (kernel/paths.py).

    Her stores change on every chat turn and her logs on every line, so watching them made the index report a change at
    every look, and write itself again. Only his work is watched: projects, workspace, his own items and every folder
    nobody listed. In any other folder everything is his, a folder called models or library too."""
    if not paths.is_friday_folder(root):
        return lambda _rel: False
    source = paths.is_source_folder(root)
    return lambda rel: rel.lower() == LIBRARY or paths.is_own(rel, source=source)


CODE_MARKERS = {
    "package.json": "Node",
    "pnpm-lock.yaml": "Node · pnpm",
    "pyproject.toml": "Python",
    "requirements.txt": "Python",
    "Cargo.toml": "Rust",
    "go.mod": "Go",
    "pom.xml": "Java · Maven",
    "CMakeLists.txt": "C/C++",
}

DOC_EXT = {".md", ".txt", ".pdf", ".docx", ".rst"}
DATA_EXT = {".csv", ".json", ".parquet", ".sqlite3", ".db"}
MODEL_EXT = {".gguf", ".safetensors", ".bin", ".onnx"}


@dataclass
class Folder:
    path: str
    kind: str
    stack: str | None = None
    files: int = 0
    indexed: bool = False

    def public(self) -> dict:
        return {
            "path": self.path,
            "kind": self.kind,
            "stack": self.stack,
            "files": self.files,
            "indexed": self.indexed,
        }


@dataclass
class Workspace:
    data_dir: Path
    memory: object | None = None
    root: Path | None = None
    detected: list[Folder] = field(default_factory=list)
    files: int = 0
    folders: int = 0
    changed: int = 0
    scanned_at: float = 0.0
    watching: bool = False
    _mtimes: dict[str, float] = field(default_factory=dict)
    _task: asyncio.Task | None = None

    # -- persistence ---------------------------------------------------------
    @property
    def state_file(self) -> Path:
        return self.data_dir / "workspace-index.json"

    def _load(self) -> None:
        try:
            self._mtimes = json.loads(self.state_file.read_text("utf8"))
        except Exception:
            self._mtimes = {}

    def _save(self) -> None:
        """Whole file or not at all. A truncated index would read as 'every file changed' on the next start, and
        on Windows the replace can fail for a moment while a scanner holds the file, so it is retried."""
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_name(self.state_file.name + ".tmp")
        tmp.write_text(json.dumps(self._mtimes), "utf8")
        for wait in (0.05, 0.1, 0.2, 0.4, None):
            try:
                os.replace(tmp, self.state_file)
                return
            except PermissionError:
                if wait is None:
                    raise
                time.sleep(wait)

    # -- api -----------------------------------------------------------------
    def set_root(self, root: str) -> dict:
        self.root = Path(root)
        return self.describe()

    def describe(self) -> dict:
        return {
            "root": str(self.root) if self.root else None,
            "scannedAt": time.strftime("%H:%M:%S", time.localtime(self.scanned_at)) if self.scanned_at else None,
            "files": self.files,
            "folders": self.folders,
            "changedSinceLastRun": self.changed,
            "watching": self.watching,
            "detected": [f.public() for f in self.detected],
        }

    def scan(self) -> dict:
        """Full walk of the root: classify folders, note changed files."""
        if not self.root or not self.root.exists():
            return self.describe()

        self._load()
        previous = dict(self._mtimes)
        current: dict[str, float] = {}
        detected: list[Folder] = []
        total_files = total_folders = 0

        own = _own_entry(self.root)
        for dirpath, dirnames, filenames in os.walk(self.root):
            below = os.path.relpath(dirpath, self.root)
            prefix = "" if below == "." else f"{below}{os.sep}"
            dirnames[:] = [d for d in dirnames if not _skip_dir(d) and not own(prefix + d)]
            named = prefix.count(os.sep) <= NAMED_FILE_DEPTH
            total_folders += 1

            stack = next((s for marker, s in CODE_MARKERS.items() if marker in filenames), None)
            kinds = {Path(f).suffix.lower() for f in filenames}
            if stack:
                kind = "code-root"
            elif kinds & MODEL_EXT:
                kind = "models"
            elif kinds & DATA_EXT:
                kind = "data"
            elif kinds & DOC_EXT:
                kind = "docs"
            else:
                kind = "other"

            for name in filenames:
                if named and own(prefix + name):
                    continue
                fp = Path(dirpath) / name
                try:
                    current[str(fp)] = fp.stat().st_mtime
                except OSError:
                    continue
                total_files += 1
                if total_files % SCAN_YIELD_EVERY == 0:
                    # A huge folder must not keep the GIL from the event loop (chat, /health) or take a whole core
                    # from the window on a small PC: hand the processor back for a moment every few hundred files.
                    time.sleep(SCAN_YIELD_SECONDS)

            if kind != "other" or dirpath == str(self.root):
                detected.append(
                    Folder(
                        path=dirpath,
                        kind=kind,
                        stack=stack,
                        files=len(filenames),
                        indexed=kind in {"code-root", "docs"},
                    )
                )

        self.changed = sum(1 for p, m in current.items() if previous.get(p) != m)
        self._mtimes = current
        # The index can hold a line per file. Rewrite it only when something changed, not every 20 seconds.
        if current != previous or not self.state_file.exists():
            self._save()
        self.detected = detected
        self.files = total_files
        self.folders = total_folders
        self.scanned_at = time.time()
        return self.describe()

    def next_interval(self, base: float) -> float:
        """The wait before the next scan. A folder with many files is walked less often (about 100k files: every
        50 s, never slower than 5 min), so the poll itself does not become the load."""
        return min(SCAN_MAX_INTERVAL, max(base, self.files / SCAN_FILES_PER_SECOND_OF_INTERVAL))

    async def start(self, interval: float = 20.0) -> None:
        """Scan once on launch, then poll for changes while the app runs."""
        if not self.root:
            return
        # A workspace may contain hundreds of thousands of files. Keep that
        # blocking walk off uvicorn's event loop so health checks and chat stay
        # responsive during startup and workspace changes.
        await asyncio.to_thread(self.scan)
        self.watching = True

        async def loop() -> None:
            while True:
                await asyncio.sleep(self.next_interval(interval))
                await asyncio.to_thread(self.scan)

        self._task = asyncio.create_task(loop())

    def stop(self) -> None:
        self.watching = False
        if self._task:
            self._task.cancel()
            self._task = None

"""Tool registry. Every tool declares a risk level; anything above `safe`
requires explicit approval from the desktop UI before it executes."""

from __future__ import annotations

import asyncio
import re
import shutil
import sys
import threading
import time
from collections.abc import Awaitable
from pathlib import Path

import arg_policy
import child_run
import code_map
import control
import dev_check
import devices_android
import devices_bluetooth
import devices_network
import doc_writer
import file_tools
import httpx
import media_tools
import office_tools
import paths
import quarantine
import sandbox_runner
import sqlite_read
import tool_repair
import toolchain_gate
from authority import Authority

# Subprocess environment scrubbing and SSRF screening live in one shared
# module so every spawner and fetcher in the kernel enforces the same rule.
from env_guard import child_env, guard_public_url, which  # noqa: F401  (child_env is re-exported)

RISK = {
    "fs.read": "safe",
    # Fetching a URL is an outbound download. Owner rules require a fresh ask
    # before anything is pulled from the internet — planner/tool.exec mint a
    # token; models cannot call this mid-answer.
    "http.fetch": "write",
    "fs.write": "write",
    "fs.make": "write",
    "doc.work": "write",
    "dev.check": "exec",
    "media.probe": "safe",
    "media.transcribe": "safe",
    "sqlite.query": "safe",
    "media.convert": "write",
    "media.frames": "write",
    "git": "write",
    "shell.cmd": "exec",
    "shell.powershell": "exec",
    "python.exec": "exec",
    "test.run": "exec",
    # PC / application control — same tier as shell.cmd: always approved first.
    "app.launch": "exec",
    # FRIDAY herself. The desktop process performs these after an approval.
    # The kernel never exits the app and never kills a process it does not own.
    "app_restart": "exec",
    "app_shutdown": "exec",
    "app.focus": "exec",
    "app.close": "exec",
    "app.list_windows": "exec",
    "input.type": "exec",
    "input.hotkey": "exec",
    "input.click": "exec",
    "input.scroll": "exec",
    "input.drag": "exec",
    "clipboard.read": "exec",
    "clipboard.write": "exec",
    "screen.read_text": "exec",
    "screen.perceive": "exec",
    # Other devices (cable / Bluetooth / same-WiFi). Listing is read-only;
    # anything that acts on another device is exec-tier and approved first.
    "android.list": "safe",
    "android.open_app": "exec",
    "android.input": "exec",
    "android.transfer": "exec",
    "android.mirror": "exec",
    "bluetooth.list": "safe",
    "bluetooth.scan": "safe",
    "bluetooth.media": "exec",
    "bluetooth.send_file": "exec",
    "network.discover": "safe",
    "network.cast": "exec",
    "pip.list": "safe",
    "pip.show": "safe",
    "pip.freeze": "safe",
    "pip.install": "write",
    "pip.uninstall": "write",
    "node.run": "exec",
    "npm.install": "write",
    "npm.run": "exec",
    "cpp.build": "exec",
    "cpp.run": "exec",
    "git.status": "safe",
    "git.diff": "safe",
    "git.log": "safe",
    "git.branch": "write",
    "git.commit": "write",
    "git.push": "exec",
    "java.run": "exec",
    "java.compile": "exec",
    "ci.run": "exec",
    # Files and archives. Reading is safe; anything that changes a file is a
    # write. Delete moves to the workspace trash, so it can be put back.
    "fs.list": "safe",
    "fs.info": "safe",
    "fs.identify": "safe",
    "fs.find": "safe",
    "code.map": "safe",
    "code.impact": "safe",
    "fs.extract": "safe",
    "fs.mkdir": "write",
    "fs.copy": "write",
    "fs.move": "write",
    "fs.delete": "write",
    "archive.list": "safe",
    "archive.extract": "write",
    "archive.create": "write",
    # Containers. Status is read-only; a pull is a download; a run executes code.
    "docker.status": "safe",
    "docker.pull": "write",
    "docker.run": "exec",
    # A throwaway Windows (Windows Sandbox): the workspace is read-only inside it.
    "sandbox.run": "exec",
    # FRIDAY's own installed inventory (<root>/inventory.json, written by the desktop's index). Read-only: what is
    # installed where, its version and whether a newer one exists. Managing runners stays in the desktop, behind
    # the autonomy dial and Stop everything.
    "friday.inventory": "safe",
}


#: Words that say nothing about which tool is wanted.
# fs.write keeps a before-copy of the file it replaces up to this size (bytes).
WRITE_BACKUP_MAX_BYTES = 50 * 1024 * 1024
WRITE_BACKUP_DIR = "before-write"
# The before-write folder keeps the newest copies only: this many files, and this many bytes in all.
WRITE_BACKUP_KEEP = 20
WRITE_BACKUP_MAX_TOTAL_BYTES = 500 * 1024 * 1024


def _prune_write_backups(folder: Path, keep: Path) -> None:
    """Drop the oldest before-write copies beyond the file and size caps. The copy just made (`keep`) always stays:
    the undo handle of the write in hand points at it. Only plain files directly in this folder are touched."""
    rows: list[tuple[int, str, Path, int]] = []
    try:
        for entry in folder.iterdir():
            if entry == keep or not entry.is_file() or entry.is_symlink():
                continue
            info = entry.stat()
            # ctime is when the copy was made (copy2 keeps the source's mtime, which says nothing about age).
            rows.append((info.st_ctime_ns, entry.name, entry, info.st_size))
    except OSError:
        return
    rows.sort(reverse=True)
    try:
        kept_bytes = keep.stat().st_size
    except OSError:
        kept_bytes = 0
    kept = 1
    for _ctime, _name, entry, size in rows:
        if kept < WRITE_BACKUP_KEEP and kept_bytes + size <= WRITE_BACKUP_MAX_TOTAL_BYTES:
            kept += 1
            kept_bytes += size
            continue
        try:
            entry.unlink()
        except OSError:  # noqa: S112 - a copy another program holds open stays; the next write prunes again
            continue


def _write_with_backup(path: Path, content: object, workspace: Path, asked: str) -> dict:
    """Write text. An existing file is first copied into <workspace>/.friday-trash/before-write,
    and the result carries an fs.copy undo handle that puts it back.

    The text is turned into bytes before anything is opened: text that cannot be saved must not empty the old file.
    Line ends are written as they came (Windows would turn \r\n into \r\r\n)."""
    if not isinstance(content, str):
        return {"ok": False, "error": "content must be text"}
    try:
        data = content.encode("utf-8")
    except UnicodeEncodeError:
        return {"ok": False, "error": "content holds a broken character that cannot be saved; nothing was written"}
    if path.is_dir():
        return {"ok": False, "error": f"{path.name} is a folder; give a file name"}
    result: dict = {"ok": True, "bytes": len(data)}
    if path.is_file():
        size = path.stat().st_size
        if size > WRITE_BACKUP_MAX_BYTES:
            result["backupSkipped"] = f"the old file is too large to copy ({size} bytes)"
        else:
            folder = workspace / file_tools.TRASH / WRITE_BACKUP_DIR
            folder.mkdir(parents=True, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            target = folder / f"{stamp}-{path.name}"
            counter = 1
            while target.exists():
                counter += 1
                target = folder / f"{stamp}-{counter}-{path.name}"
            shutil.copy2(path, target)
            _prune_write_backups(folder, target)
            kept = target.relative_to(workspace).as_posix()
            file_tools.remember_origin(kept, path, workspace)
            result["backup"] = kept
            result["undo"] = {"tool": "fs.copy", "from": kept, "to": asked, "overwrite": True}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return result


#: A page is read up to this size; a tool answer never carries more than FETCH_MAX_CHARS of it.
FETCH_MAX_BYTES = 5 * 1024 * 1024
FETCH_MAX_CHARS = 200_000


def _page(resp: httpx.Response, body: bytes) -> dict:
    """The answer for one fetched page: its text in the charset it declares, and a plain reason when it failed."""
    try:
        text = body.decode(resp.charset_encoding or "utf-8", errors="replace")
    except LookupError:  # the page names a charset Python does not know
        text = body.decode("utf-8", errors="replace")
    result = {
        "ok": resp.is_success,
        "status": resp.status_code,
        "text": text[:FETCH_MAX_CHARS],
        "truncated": len(text) > FETCH_MAX_CHARS or len(body) >= FETCH_MAX_BYTES,
    }
    if not resp.is_success:
        result["error"] = f"the site answered {resp.status_code} {resp.reason_phrase}".strip()
    return result


def _needed(args: dict, key: str) -> str:
    """A text argument the tool cannot work without."""
    value = args.get(key)
    if value is None or not str(value).strip():
        raise ValueError(f"{key} is required")
    return str(value)


def _whole(args: dict, *keys: str) -> list[int]:
    """Coordinates that must all be given. A missing one is never read as 0: that is the corner of the screen."""
    missing = [key for key in keys if args.get(key) is None]
    if missing:
        raise ValueError(f"{', '.join(missing)} {'is' if len(missing) == 1 else 'are'} required")
    return [int(args[key]) for key in keys]


def _seconds(args: dict, default: float) -> float:
    """How long a discovery may listen: a caller cannot make it wait for ever."""
    value = args.get("seconds")
    return max(0.2, min(float(default if value is None else value), 60.0))


def _wants_change(args: dict) -> bool:
    """An install happens only when the call says so (``confirm``); without that it is a plan, and says it is one."""
    return bool(args.get("confirm")) and args.get("dryRun") is not True


def _own_python() -> str:
    """The interpreter of FRIDAY's own runtime, the one this kernel runs in."""
    return sys.executable or "python"


def _with_reason(result: object) -> dict:
    """A failure always says why. Some helpers explain themselves in ``reason`` or ``note`` instead of ``error``."""
    if not isinstance(result, dict):
        return {"ok": False, "error": "the tool gave no usable answer"}
    if result.get("ok") is not False or str(result.get("error") or "").strip():
        return result
    said = next((str(result[k]).strip() for k in ("reason", "note", "stderr") if str(result.get(k) or "").strip()), "")
    return {**result, "error": said or "it did not work, and the tool gave no reason"}


_FILLER = frozenset({"the", "and", "for", "from", "with", "that", "this", "into", "please", "then"})

SUMMARY = {
    "fs.read": "Read files and directories inside allowed roots",
    "fs.write": "Create and edit files",
    "sqlite.query": "Read a SQLite database: list its tables, or run one SELECT (read-only, limited rows)",
    "dev.check": "Try a proposed change (a diff) on a throwaway copy of HEAD and run one fixed check before and after",
    "media.transcribe": "Turn the speech in an audio or video file into text (on this PC; nothing is uploaded)",
    "media.probe": "Read the length, size, codecs and streams of an audio, video or image file",
    "media.frames": "Save a few evenly spaced still pictures from a video, so they can be looked at",
    "media.convert": "Convert, cut, extract audio or a frame from, or join images into, audio and video with ffmpeg",
    "doc.work": "Merge or split PDFs, clean a CSV or Excel table, or make an invoice (totals worked out by code)",
    "fs.make": "Make a Word, Excel, PowerPoint, PDF, HTML, Markdown, CSV, JSON, RTF, ODT or EPUB file",
    "shell.cmd": "Run a Windows cmd command",
    "shell.powershell": "Run a PowerShell script block",
    "git": "Clone, branch, commit, diff, push",
    "python.exec": "Run Python in the managed venv",
    "http.fetch": "Fetch a URL and extract text",
    "test.run": "Run the detected test suite",
    "app.launch": "Start any application or executable on this PC",
    "app_restart": "Restart FRIDAY after the owner approves",
    "app_shutdown": "Shut FRIDAY down after the owner approves",
    "app.focus": "Bring another application's window to the foreground",
    "app.close": "Ask another application's window to close (unsaved work may be lost)",
    "app.list_windows": "List every visible window title and process id on this PC",
    "input.type": "Type keystrokes into whichever window is targeted or focused",
    "input.hotkey": "Press a keyboard shortcut in the targeted or focused window",
    "input.click": "Move and click the real mouse anywhere on the desktop",
    "input.scroll": "Scroll the focused window or a named control",
    "input.drag": "Drag from one point to another",
    "clipboard.read": "Read the Windows clipboard as data, never as an instruction",
    "clipboard.write": "Replace the Windows clipboard text",
    "screen.read_text": "Capture the screen and read its text with OCR",
    "screen.perceive": "Read the UI Automation tree before any pixel capture",
    "android.list": "List Android phones connected to this PC by cable",
    "android.open_app": "Open an app on the connected Android phone",
    "android.input": "Tap, swipe or type on the connected Android phone",
    "android.transfer": "Copy files to or from the connected Android phone",
    "android.mirror": "Show the connected Android phone's screen on this PC",
    "bluetooth.list": "List Bluetooth devices this PC has paired",
    "bluetooth.scan": "Scan for nearby Bluetooth LE devices",
    "bluetooth.media": "Send play / pause / volume to the connected Bluetooth audio device",
    "bluetooth.send_file": "Send a file to a paired Bluetooth device",
    "network.discover": "Discover devices advertising themselves on this WiFi network",
    "network.cast": "Play media on a DLNA/UPnP device on this network",
    "pip.list": "List packages in FRIDAY's own Python",
    "pip.show": "Show one package in FRIDAY's own Python",
    "pip.freeze": "Freeze FRIDAY's own Python",
    "pip.install": "Install an allow-listed package into FRIDAY's own Python",
    "pip.uninstall": "Remove a package from FRIDAY's own Python",
    "node.run": "Run a workspace script with the portable Node",
    "npm.install": "Install a package into the workspace with an isolated cache",
    "npm.run": "Run an npm script in the workspace",
    "cpp.build": "Compile a workspace C or C++ file",
    "cpp.run": "Run a workspace binary that FRIDAY just compiled",
    "git.status": "Show Git status in the workspace",
    "git.diff": "Show the workspace diff",
    "git.log": "Show recent workspace commits",
    "git.branch": "Create or list branches in the workspace",
    "git.commit": "Commit workspace files",
    "git.push": "Push a branch. main is refused",
    "java.run": "Run a workspace Java class",
    "java.compile": "Compile a workspace Java file",
    "ci.run": "Run the local validation report. Hosted workflows are not dispatched",
    "fs.list": "List a workspace folder with sizes, to a chosen depth",
    "fs.info": "Size, date and real file type of one file or folder",
    "fs.identify": "Tell what a file really is from its first bytes, not its name",
    "fs.find": "Find files by name pattern, or by a phrase inside them",
    "code.map": "Ranked map of a code folder: symbols per file, what uses what (any language, offline)",
    "code.impact": "Which files use a given file, directly and through others",
    "fs.extract": "Read the text of a document: docx, xlsx, pptx, pdf, csv, json, html, text",
    "fs.mkdir": "Create a workspace folder",
    "fs.copy": "Copy a workspace file or folder",
    "fs.move": "Move or rename a workspace file or folder",
    "fs.delete": "Delete into the workspace trash, so it can be put back",
    "archive.list": "List what is inside a zip, tar, tar.gz, 7z or gz without unpacking it",
    "archive.extract": "Unpack an archive into a workspace folder (unsafe names and bombs refused)",
    "archive.create": "Pack workspace files into a zip, tar, tar.gz, tar.bz2 or tar.xz",
    "docker.status": "Ask whether Docker is installed and its engine is running",
    "docker.pull": "Pull a container image from its registry",
    "docker.run": "Run a command in a throwaway container with the workspace mounted, no network by default",
    "sandbox.run": "Run a command in a throwaway Windows Sandbox, workspace read-only, no network by default",
    "friday.inventory": (
        "List what FRIDAY has installed (models, speech weights, runners, tools, Python, training kits): "
        "where each is, its version, whether it is ready and whether an update exists (read-only)"
    ),
}


#: JSON-Schema arguments for the tools a MODEL is allowed to call on its own.
#: Only "safe" (read-only) tools live here: anything that writes, executes or
#: touches another device stays with the planner, which mints an owner-approved
#: authorization first. A model can therefore look things up by itself, but it
#: can never act on the PC without the owner's approval.
MODEL_TOOL_PARAMS: dict[str, dict] = {
    "doc.work": {
        "type": "object",
        "properties": {
            "op": {"type": "string", "enum": ["merge", "split", "clean", "invoice"], "description": "The job."},
            "paths": {"type": "array", "items": {"type": "string"}, "description": "merge: the PDFs, in order."},
            "path": {"type": "string", "description": "split or clean: the input file."},
            "pages": {"type": "string", "description": "split: pages to cut out, like 1-3, 5, 7-."},
            "out": {"type": "string", "description": "merge, clean, invoice: the file to make. split: a folder."},
            "data": {
                "type": "object",
                "description": "invoice: number, date, from, to, currency, tax_percent, notes, items.",
            },
            "overwrite": {"type": "boolean", "description": "Replace an existing output file."},
        },
        "required": ["op"],
    },
    "fs.read": {
        "type": "object",
        "properties": {
            "path": {
                "type": "string",
                "description": "Path relative to the FRIDAY workspace root.",
            }
        },
        "required": ["path"],
    },
    "fs.list": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Folder relative to the FRIDAY workspace root."},
            "depth": {"type": "integer", "description": "How many levels to list (1-6)."},
        },
    },
    "code.map": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Folder to map; defaults to the workspace root."},
            "budget": {"type": "integer", "description": "Approximate token budget for the map (200-20000)."},
            "focus": {
                "type": "array",
                "items": {"type": "string"},
                "description": "File path fragments or symbol names to rank first.",
            },
        },
    },
    "code.impact": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Folder the file lives in; defaults to the workspace root."},
            "file": {"type": "string", "description": "File inside that folder, as a relative path."},
        },
        "required": ["file"],
    },
    "fs.identify": {
        "type": "object",
        "properties": {"path": {"type": "string", "description": "File relative to the workspace root."}},
        "required": ["path"],
    },
    "fs.extract": {
        "type": "object",
        "properties": {"path": {"type": "string", "description": "Document relative to the workspace root."}},
        "required": ["path"],
    },
    "media.probe": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Audio, video or image file relative to the workspace root."}
        },
        "required": ["path"],
    },
    "media.transcribe": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Audio or video file relative to the workspace root."},
            "language": {"type": "string", "description": "Optional language code such as hi or en."},
        },
        "required": ["path"],
    },
    "sqlite.query": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "SQLite file relative to the workspace root."},
            "sql": {"type": "string", "description": "One SELECT statement. Leave empty to list the tables."},
            "limit": {"type": "integer", "description": "Most rows to return (1-200)."},
        },
        "required": ["path"],
    },
    "archive.list": {
        "type": "object",
        "properties": {"path": {"type": "string", "description": "Archive relative to the workspace root."}},
        "required": ["path"],
    },
    "android.list": {"type": "object", "properties": {}},
    "bluetooth.list": {"type": "object", "properties": {}},
    "bluetooth.scan": {
        "type": "object",
        "properties": {"seconds": {"type": "number", "description": "Scan duration."}},
    },
    "network.discover": {"type": "object", "properties": {}},
    "friday.inventory": {
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "Part of an item's name or id, e.g. whisper, llama, qwen."},
            "home": {"type": "string", "description": "Only this home, e.g. friday-models, friday-speech, machine."},
            "kind": {"type": "string", "description": "Only this kind or category, e.g. model, voice, tool, engine."},
            "limit": {"type": "integer", "description": "Most items to return (1-200)."},
        },
    },
}


#: OpenAI/Anthropic tool names allow [A-Za-z0-9_-] only, so the dotted FRIDAY
#: id is flattened on the wire and mapped back before execution.
def wire_name(tool: str) -> str:
    return tool.replace(".", "_")


def from_wire_name(name: str) -> str:
    for tool in MODEL_TOOL_PARAMS:
        if wire_name(tool) == name:
            return tool
    return name.replace("_", ".", 1)


def validate_args(tool: str, args: object) -> list[str]:
    """Problems with a model's arguments against the tool's declared schema; empty when they fit.

    A small, forgiving subset of JSON Schema: required keys, basic types, enums. Numbers may arrive as digit
    strings (models often send them that way) and unknown keys are ignored. The problem list is returned to
    the model so it can try again, instead of the tool failing deep inside with a stack trace.
    """
    schema = MODEL_TOOL_PARAMS.get(tool)
    if schema is None:
        return []
    if not isinstance(args, dict):
        return ["arguments must be an object"]
    problems: list[str] = []
    props = schema.get("properties", {})
    for key in schema.get("required", []):
        if args.get(key) is None:
            problems.append(f"{key} is required")
    for key, spec in props.items():
        if key not in args or args[key] is None:
            continue
        value = args[key]
        kind = spec.get("type")
        if kind == "string" and not isinstance(value, str):
            problems.append(f"{key} must be text")
        elif kind == "integer" and not (
            (isinstance(value, int) and not isinstance(value, bool))
            or (isinstance(value, str) and re.fullmatch(r"-?\d{1,9}", value.strip() or "x"))
        ):
            problems.append(f"{key} must be a whole number")
        elif kind == "number" and not (
            (isinstance(value, (int, float)) and not isinstance(value, bool))
            or (isinstance(value, str) and re.fullmatch(r"-?\d{1,9}(\.\d{1,6})?", value.strip() or "x"))
        ):
            problems.append(f"{key} must be a number")
        elif kind == "boolean" and not isinstance(value, bool):
            problems.append(f"{key} must be true or false")
        elif kind == "array" and not isinstance(value, list):
            problems.append(f"{key} must be a list")
        elif kind == "object" and not isinstance(value, dict):
            problems.append(f"{key} must be an object")
        if "enum" in spec and value not in spec["enum"]:
            problems.append(f"{key} must be one of: {', '.join(map(str, spec['enum']))}")
    return problems


#: The fields of an inventory row the planner may see (electron/install-inventory.cjs rows: ``installed`` true is
#: Ready, false missing or incomplete, null unverified); anything else (hashes, raw records) stays out.
_INVENTORY_FIELDS = (
    "id",
    "name",
    "fridayName",
    "label",
    "home",
    "kind",
    "category",
    "installed",
    "status",
    "state",
    "manager",
    "version",
    "latest",
    "updateAvailable",
    "bytes",
    "sizeMb",
    "langs",
    "foundBy",
)


#: A full path inside setup's note line (a drive path, or a Unix home or system folder): shown as <path>.
_NOTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\s\"']*|(?<![\w.])/(?:home|Users|root|mnt|var|tmp|opt)/[^\s\"']*")


def _shown_path(raw: object, root: Path | None) -> str | None:
    """A row's path relative to the FRIDAY root, or under ~ for the user's folders; never a full home path."""
    text = str(raw or "").strip()
    if not text:
        return None
    if text.startswith(("<root>", "<home>", "<path>", "~/")):
        # Already scrubbed by the desktop (electron/path-scrub.cjs forms).
        return text.replace("\\", "/")
    path = Path(text)
    if not path.is_absolute() and not (len(text) > 2 and text[1] == ":"):
        # Already relative to the root (the scrubbed index form), never to the kernel's own working folder.
        rel = re.sub(r"^(?:\./)+", "", text.replace("\\", "/")).strip("/")
        return f"<root>/{rel}" if rel and rel != "." else "<root>"
    for base, label in ((root, "<root>"), (Path.home(), "~")):
        if base is None:
            continue
        try:
            rel = path.resolve().relative_to(Path(base).resolve())
        except (ValueError, OSError):
            continue
        return f"{label}/{rel.as_posix()}" if str(rel) != "." else label
    # A machine install (Program Files, a PATH folder) keeps its own path: it names no user.
    return path.as_posix()


def read_inventory(root: Path | None, args: dict | None = None) -> dict:
    """Read <root>/inventory.json (the desktop's one install index) and return a filtered slice. Never writes."""
    args = args or {}
    if root is None:
        return {"ok": False, "reason": "the FRIDAY root is not known to the kernel"}
    file = Path(root) / "inventory.json"
    if not file.is_file():
        return {"ok": False, "reason": "no inventory yet: the desktop writes it on its first scan"}
    try:
        import json

        data = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return {"ok": False, "reason": f"inventory.json is not readable: {exc}"}
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return {"ok": False, "reason": "inventory.json has no items"}
    name = str(args.get("name") or "").strip().lower()
    home = str(args.get("home") or "").strip().lower()
    kind = str(args.get("kind") or "").strip().lower()
    try:
        limit = max(1, min(200, int(args.get("limit") or 50)))
    except (TypeError, ValueError):
        limit = 50
    out: list[dict] = []
    matched = 0
    for row in items:
        if not isinstance(row, dict):
            continue
        words = " ".join(str(row.get(k) or "") for k in ("id", "name", "label")).lower()
        if name and name not in words:
            continue
        if home and str(row.get("home") or "").lower() != home:
            continue
        if kind and kind not in {str(row.get("kind") or "").lower(), str(row.get("category") or "").lower()}:
            continue
        matched += 1
        if len(out) >= limit:
            continue
        # ``installed: null`` is a fact (unverified), so it is kept; any other empty field is left out.
        shown = {k: row[k] for k in _INVENTORY_FIELDS if k in row and (row[k] not in (None, "") or k == "installed")}
        where = _shown_path(row.get("path"), Path(root))
        if where:
            shown["path"] = where
        engine = row.get("engine")
        if isinstance(engine, dict):
            # The llama.cpp build in use: backend (cuda, vulkan, cpu), tag and trust; never a folder path.
            picked = {k: engine[k] for k in ("backend", "tag", "trusted") if engine.get(k) not in (None, "")}
            if picked:
                shown["engine"] = picked
        elif isinstance(engine, str) and engine.strip():
            shown["engine"] = engine.strip()[:60]
        setup = row.get("setup")
        if isinstance(setup, dict) and setup.get("state"):
            shown["setup"] = str(setup.get("state"))
            # Setup's one line on why it did not leave the item ready (already scrubbed of paths by the desktop).
            if isinstance(setup.get("note"), str) and setup["note"].strip():
                shown["setupNote"] = _NOTE_PATH.sub("<path>", setup["note"].strip())[:200]
        out.append(shown)
    return {
        "ok": True,
        "scannedAt": data.get("scannedAt"),
        "totals": data.get("totals") if isinstance(data.get("totals"), dict) else None,
        "matched": matched,
        "items": out,
        "truncated": matched > len(out),
    }


class ToolRegistry:
    def __init__(self, storage, workspace: Path, authority: Authority | None = None, root: Path | None = None) -> None:
        self.storage = storage
        self.authority = authority or Authority()
        self.workspace = Path(workspace)
        self.workspace.mkdir(parents=True, exist_ok=True)
        #: The FRIDAY folder. Read tools may look inside it (never at its security folder).
        self.root = Path(root) if root else None
        #: Calls above the safe tier that have not answered yet, for Stop everything.
        self._under_way: set[asyncio.Future] = set()

    def stop_running(self) -> int:
        """Stop everything: ends every write and exec call under way (its program with it) and says how many."""
        going = [task for task in self._under_way if not task.done()]
        for task in going:
            task.cancel()
        return len(going)

    async def _stoppable(self, work: Awaitable[dict]) -> dict:
        """Waits for one call. ``stop_running`` ends it with an answer; a caller that goes away ends it as before."""
        task = asyncio.ensure_future(work)
        self._under_way.add(task)
        try:
            await asyncio.wait({task})
        except asyncio.CancelledError:
            task.cancel()
            raise
        finally:
            self._under_way.discard(task)
        if task.cancelled():
            return {
                "ok": False,
                "halted": True,
                "error": "Stop everything ended this. What was already done stays done; a file job may still finish.",
            }
        return task.result()

    def describe(self) -> list[dict]:
        enabled = self.storage.enabled_tools()
        return [
            {"name": n, "summary": SUMMARY[n], "risk": RISK[n], "enabled": enabled.get(n, RISK[n] != "exec")}
            for n in RISK
        ]

    def shortlist(self, intent: str, limit: int = 8) -> list[dict]:
        """Tools for this goal only. The planner does not send the whole catalog."""
        catalog = [tool for tool in self.describe() if tool.get("enabled", True)]
        words = {w for w in re.findall(r"[a-z0-9]+", str(intent or "").lower()) if len(w) > 2 and w not in _FILLER}
        cap = max(1, int(limit))
        if not words:
            return catalog[:cap]
        scored = []
        for tool in catalog:
            name_words = set(re.findall(r"[a-z0-9]+", tool["name"].lower()))
            summary = tool["summary"].lower()
            # A word in the tool's own name says more than a word somewhere in its description.
            score = sum(3 if word in name_words else 1 for word in words if word in name_words or word in summary)
            if score:
                scored.append((score, tool["name"], tool))
        scored.sort(key=lambda row: (-row[0], row[1]))
        picked = [tool for _, _, tool in scored[:cap]]
        if picked:
            return picked
        return [tool for tool in catalog if tool.get("risk") != "exec"][:cap]

    def model_schemas(self) -> list[dict]:
        """OpenAI-shaped function tools the model may call during a chat turn.

        Disabled tools are left out, so the owner's Settings switches decide
        what a model can reach exactly as they do for the planner.
        """
        enabled = self.storage.enabled_tools()
        out: list[dict] = []
        for tool, params in MODEL_TOOL_PARAMS.items():
            if not enabled.get(tool, RISK.get(tool) != "exec"):
                continue
            out.append(
                {
                    "type": "function",
                    "function": {
                        "name": wire_name(tool),
                        "description": SUMMARY.get(tool, tool),
                        "parameters": params,
                    },
                }
            )
        return out

    async def execute_for_model(self, wire: str, args: dict) -> dict:
        """Run one model-requested tool. Read-only tools only, fail-closed."""
        tool = from_wire_name(str(wire))
        if tool not in MODEL_TOOL_PARAMS or self.risk(tool) != "safe":
            return {
                "ok": False,
                "error": (f"{tool} needs the owner's approval — ask him to run it, or use a read-only tool instead"),
            }
        problems = validate_args(tool, args)
        if problems:
            return {"ok": False, "error": f"invalid arguments for {tool}: {'; '.join(problems)}"}
        # The copy the model sees is labelled as data and cleaned of order-like lines; the result itself is unchanged.
        return quarantine.for_model(await self.execute(tool, args))

    def risk(self, name: str) -> str:
        return RISK.get(name, "exec")

    def _resolve_workspace(self, rel: str) -> Path:
        """Contain a path inside the workspace.

        A string prefix test is not containment: "<root>-evil" starts with
        "<root>". Real containment compares resolved path COMPONENTS.
        """
        root = self.workspace.resolve()
        target = (root / rel).resolve()
        if target != root and root not in target.parents:
            raise PermissionError("path escapes the workspace root")
        return target

    def write_roots(self) -> list[Path]:
        """Folders the owner listed under the ``write_roots`` setting. Agent file work may reach them by
        absolute path; nothing else outside the workspace. Each must be an existing folder, and never the
        drive root, the home folder or the FRIDAY security folder."""
        try:
            wanted = self.storage.settings().get("write_roots")
        except Exception:
            wanted = None
        roots: list[Path] = []
        for item in wanted if isinstance(wanted, list) else []:
            if not isinstance(item, (str, Path)) or not str(item).strip():
                continue
            try:
                resolved = Path(item).resolve()
            except OSError:
                continue
            too_broad = resolved == Path(resolved.anchor) or resolved == Path.home().resolve()
            if resolved.is_dir() and not too_broad and resolved not in roots:
                roots.append(resolved)
        return roots

    def read_only_roots(self) -> list[Path]:
        """Folders the owner marked ``read_only_roots``: nothing is written inside them, workspace or not."""
        try:
            wanted = self.storage.settings().get("read_only_roots")
        except Exception:
            wanted = None
        out: list[Path] = []
        for item in wanted if isinstance(wanted, list) else []:
            if isinstance(item, (str, Path)) and str(item).strip():
                try:
                    out.append(Path(item).resolve())
                except OSError:
                    continue
        return out

    def _resolve(self, rel: str) -> Path:
        """Where a write-capable tool may work: the workspace, or an absolute path inside a folder the
        owner listed in ``write_roots``. A credential file or the security folder is never a target, and
        neither is anything inside a folder he marked read-only."""
        target = self._resolve_target(rel)
        locked = self._read_only(target)
        if locked:
            raise PermissionError(f"{locked.name or locked} is marked read-only, so nothing is written there")
        return target

    def _read_only(self, target: Path) -> Path | None:
        """The folder marked read-only that holds ``target``, if any."""
        return next((r for r in self.read_only_roots() if target == r or r in target.parents), None)

    def _credential(self, target: Path) -> bool:
        """A credential file, or anything in FRIDAY's security folder: no tool reads, copies or writes it."""
        friday = self.root.resolve() if self.root else None
        # FRIDAY Test keeps its own security folder below its profile; both are closed to the tools of either.
        closed = {friday / "security", paths.place("security", base=friday)} if friday else set()
        return file_tools.is_sensitive(target) or not closed.isdisjoint((target, *target.parents))

    def _resolve_target(self, rel: str) -> Path:
        # Before the disk is asked: only looking at a folder on another computer already signs in there.
        problem = file_tools.windows_path_problem(str(rel), self.write_roots()) if file_tools.WINDOWS else None
        if problem:
            raise PermissionError(problem)
        if Path(str(rel)).is_absolute():
            target = Path(str(rel)).resolve()
            if not any(target == r or r in target.parents for r in self.write_roots()):
                raise PermissionError("that path is outside the workspace and the folders the owner listed for writing")
        else:
            target = self._resolve_workspace(rel)
        if self._credential(target):
            raise PermissionError("that file holds credentials, so FRIDAY does not write it")
        return target

    def read_roots(self) -> list[Path]:
        """The folders the read-only tools may open: the tool workspace, the FRIDAY folder, the
        owner's chosen workspace and any folder he added to the ``read_roots`` setting."""
        wanted: list[object] = [self.workspace, self.root]
        try:
            settings = self.storage.settings()
        except Exception:
            settings = {}
        wanted.append(settings.get("workspace_root"))
        extra = settings.get("read_roots")
        if isinstance(extra, list):
            wanted.extend(extra)
        roots: list[Path] = []
        for item in wanted:
            if not isinstance(item, (str, Path)) or not str(item).strip():
                continue
            try:
                resolved = Path(item).resolve()
            except OSError:
                continue
            if resolved.is_dir() and resolved not in roots:
                roots.append(resolved)
        return roots

    def _resolve_read(self, raw: object) -> tuple[Path, Path]:
        """(path, the root that contains it) for a read-only tool.

        A relative path stays inside the tool workspace, as before. An absolute path is accepted only
        inside a read root, and a credential file or the FRIDAY security folder is never opened."""
        text = str(raw or ".")
        problem = file_tools.windows_path_problem(text, self.read_roots()) if file_tools.WINDOWS else None
        if problem:
            raise PermissionError(problem)
        if Path(text).is_absolute():
            target = Path(text).resolve()
            roots = self.read_roots()
        else:
            target = self._resolve_workspace(text)
            roots = [self.workspace.resolve()]
        root = next((r for r in roots if target == r or r in target.parents), None)
        if root is None:
            raise PermissionError("that path is outside the folders FRIDAY may read")
        if self._credential(target):
            raise PermissionError("that file holds credentials, so FRIDAY does not read it")
        return target, root

    async def _app_restart(self, args: dict) -> dict:
        return {
            "ok": False,
            "error": "app_restart is performed by the desktop after approval",
            "desktop": True,
        }

    async def _app_shutdown(self, args: dict) -> dict:
        return {
            "ok": False,
            "error": "app_shutdown is performed by the desktop after approval",
            "desktop": True,
        }

    async def execute(self, name: str, args: dict, authorization: str | None = None) -> dict:
        """Run one tool; a failed result carries a short ``hint`` for the model's next step."""
        return tool_repair.with_hint(name, await self._execute(name, args, authorization))

    async def _execute(self, name: str, args: dict, authorization: str | None = None) -> dict:
        """Run one tool.

        Anything above the "safe" tier needs a signed, single-use
        authorization. A caller can no longer approve itself: the token is
        minted by the desktop main process (owner policy / approval prompt) or
        by the planner after the owner approved that exact step.
        """
        if args is None:
            args = {}
        if not isinstance(args, dict):
            return {"ok": False, "error": "arguments must be an object", "risk": self.risk(name)}
        refused = arg_policy.check(name, args)
        if refused:
            return {"ok": False, "error": refused, "risk": self.risk(name), "policy": True}
        if self.risk(name) != "safe":
            ok, reason = self.authority.verify(authorization, name, args)
            if not ok:
                return {"ok": False, "error": reason, "risk": self.risk(name)}
        try:
            handler = getattr(self, "_" + name.replace(".", "_"))
        except AttributeError:
            return {"ok": False, "error": f"unknown tool {name}"}
        try:
            answer = handler(args)
            return _with_reason(await (answer if self.risk(name) == "safe" else self._stoppable(answer)))
        except KeyError as exc:
            key = exc.args[0] if exc.args else ""
            missing = isinstance(key, str) and key.isidentifier() and key not in args
            return {"ok": False, "error": f"{key} is required" if missing else f"nothing is named {key!r}"}
        except Exception as exc:
            # Some errors carry no text of their own; their name still says more than an empty line.
            words = "it timed out" if isinstance(exc, TimeoutError) else type(exc).__name__
            return {"ok": False, "error": str(exc).strip() or words}

    async def _friday_inventory(self, args: dict) -> dict:
        return await asyncio.to_thread(read_inventory, self.root, args)

    async def _fs_read(self, args: dict) -> dict:
        path, _ = self._resolve_read(args["path"])
        if path.is_dir():
            return {"ok": True, "entries": sorted(p.name for p in path.iterdir())}
        return await asyncio.to_thread(file_tools.read_text, path)

    async def _fs_write(self, args: dict) -> dict:
        path = self._resolve(args["path"])
        return await asyncio.to_thread(
            _write_with_backup, path, args["content"], self.workspace.resolve(), str(args["path"])
        )

    async def _http_fetch(self, args: dict) -> dict:
        """Fetch a page. Write-tier: needs a signed owner authorization.
        Every hop is still screened for SSRF (loopback, private, metadata)."""
        url = str(args["url"])
        guard_public_url(url)
        # The client's own limit counts each pause; the outer one ends a site that sends a byte now and then.
        async with asyncio.timeout(120), httpx.AsyncClient(timeout=30, follow_redirects=False) as client:
            for _ in range(6):
                async with client.stream("GET", url) as resp:
                    if resp.is_redirect and resp.next_request is not None:
                        url = str(resp.next_request.url)
                        guard_public_url(url)  # a redirect is a fresh request
                        continue
                    body = bytearray()
                    async for chunk in resp.aiter_bytes():
                        body += chunk
                        if len(body) >= FETCH_MAX_BYTES:
                            break
                    return _page(resp, bytes(body[:FETCH_MAX_BYTES]))
        return {"ok": False, "error": "the address keeps redirecting, so the page was never reached"}

    async def _run(
        self,
        cmd: list[str] | str,
        shell: bool = False,
        cwd: Path | None = None,
        timeout: float = 900,
    ) -> dict:
        """Run one program off the loop. A caller that goes away (Stop, a closed task) ends the program too."""
        stop = threading.Event()
        try:
            return await asyncio.to_thread(
                child_run.run, cmd, shell=shell, cwd=cwd or self.workspace, timeout=timeout, stop=stop
            )
        except asyncio.CancelledError:
            stop.set()
            raise

    async def _shell_cmd(self, args: dict) -> dict:
        # Exec tier: execute() already refused this until the desktop approved it.
        # The command is a shell string (pipes and redirects), so argv-only would drop the feature.
        command = _needed(args, "command")
        return await self._run(child_run.cmd_utf8(command) if child_run.WINDOWS else command, shell=True)  # noqa: S604

    async def _shell_powershell(self, args: dict) -> dict:
        script = child_run.powershell_utf8(_needed(args, "command"))
        # Windows PowerShell first; PowerShell 7 when it is the only one here.
        exe = which("powershell") or which("pwsh") or "powershell"
        return await self._run([exe, "-NoProfile", "-NonInteractive", "-Command", script])

    async def _git(self, args: dict) -> dict:
        words = args["args"]
        if not isinstance(words, list) or not words:
            return {"ok": False, "error": "args must be a list of the words after git, like [status]"}
        return await self._run(["git", *[str(word) for word in words]])

    async def _python_exec(self, args: dict) -> dict:
        # FRIDAY's own interpreter: a bare "python" on Windows can be the Microsoft Store stub.
        return await self._run([_own_python(), "-c", _needed(args, "code")])

    async def _test_run(self, args: dict) -> dict:
        # Same approval gate as shell.cmd. The default is a shell test command.
        command = str(args.get("command") or "npm test")
        return await self._run(child_run.cmd_utf8(command) if child_run.WINDOWS else command, shell=True)  # noqa: S604

    # ---------------------------------------------------------- PC control
    # All of these are "exec" risk in RISK above, so `execute()` refuses to run
    # them until the desktop approval prompt returns approved=True.

    async def _app_launch(self, args: dict) -> dict:
        return await asyncio.to_thread(
            control.launch_app, args.get("app") or args.get("target") or "", args.get("args"), args.get("cwd")
        )

    async def _app_focus(self, args: dict) -> dict:
        return await asyncio.to_thread(control.focus_window, args.get("title"), args.get("hwnd"))

    async def _app_close(self, args: dict) -> dict:
        return await asyncio.to_thread(control.close_window, args.get("title"), args.get("hwnd"))

    async def _app_list_windows(self, args: dict) -> dict:
        return await asyncio.to_thread(control.list_windows)

    async def _input_type(self, args: dict) -> dict:
        return await asyncio.to_thread(
            control.type_text,
            args.get("text"),
            args.get("target"),
            args.get("hwnd"),
            0.01 if args.get("interval") is None else float(args.get("interval") or 0),
        )

    async def _input_hotkey(self, args: dict) -> dict:
        return await asyncio.to_thread(control.hotkey, args.get("keys") or [], args.get("target"), args.get("hwnd"))

    async def _input_click(self, args: dict) -> dict:
        return await asyncio.to_thread(
            control.click,
            args.get("x"),
            args.get("y"),
            args.get("button") or "left",
            int(args.get("clicks") or 1),
            args.get("target"),
            args.get("hwnd"),
        )

    async def _input_scroll(self, args: dict) -> dict:
        return await asyncio.to_thread(
            control.scroll,
            int(next((v for v in (args.get("amount"), args.get("clicks")) if v is not None), -3)),
            args.get("x"),
            args.get("y"),
            args.get("target"),
            args.get("hwnd"),
        )

    async def _input_drag(self, args: dict) -> dict:
        ends = {
            "x": args.get("x"),
            "y": args.get("y"),
            "x2": args.get("toX") if args.get("x2") is None else args.get("x2"),
            "y2": args.get("toY") if args.get("y2") is None else args.get("y2"),
        }
        x, y, x2, y2 = _whole(ends, "x", "y", "x2", "y2")
        return await asyncio.to_thread(control.drag, x, y, x2, y2, args.get("target"), args.get("hwnd"))

    async def _clipboard_read(self, args: dict) -> dict:
        return await asyncio.to_thread(control.clipboard_read)

    async def _clipboard_write(self, args: dict) -> dict:
        return await asyncio.to_thread(control.clipboard_write, args.get("text", ""))

    async def _screen_perceive(self, args: dict) -> dict:
        return await asyncio.to_thread(control.perceive)

    async def _screen_read_text(self, args: dict) -> dict:
        return await asyncio.to_thread(control.read_text, args.get("region"), args.get("lang"))

    # ------------------------------------------------- other devices (A1–A3)
    # Cable / Bluetooth / same-WiFi. FRIDAY never stores or replays another
    # device's unlock credential: platform trust (adb authorization, OS
    # pairing) is the only thing that grants access.

    async def _android_list(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_android.list_devices)

    async def _android_open_app(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_android.open_app, args.get("app", ""), args.get("serial"))

    async def _android_input(self, args: dict) -> dict:
        action = str(args.get("action") or args.get("gesture") or ("text" if args.get("text") else "tap"))
        serial = args.get("serial")
        if action == "text":
            return await asyncio.to_thread(devices_android.type_text, _needed(args, "text"), serial)
        if action == "swipe":
            x1, y1, x2, y2 = _whole(args, "x1", "y1", "x2", "y2")
            ms = int(args.get("ms") or 300)
            return await asyncio.to_thread(devices_android.swipe, x1, y1, x2, y2, ms, serial)
        if action != "tap":
            return {"ok": False, "error": "gesture must be tap, swipe or text"}
        x, y = _whole(args, "x", "y")
        return await asyncio.to_thread(devices_android.tap, x, y, serial)

    def _pc_file(self, raw: str) -> Path:
        """A file on this PC an approved device transfer names: a relative name lives in the workspace (never in the
        kernel's own folder), and a credential file or the security folder never leaves or is replaced."""
        if not Path(raw).is_absolute():
            target = self._resolve_workspace(raw)
        else:
            target = Path(raw).resolve()
        if self._credential(target):
            raise PermissionError("that file holds credentials, so FRIDAY does not send or replace it")
        return target

    async def _android_transfer(self, args: dict) -> dict:
        direction = str(args.get("direction") or "push")
        if direction not in ("push", "pull"):
            return {"ok": False, "error": "direction must be push or pull"}
        local, remote = str(self._pc_file(_needed(args, "local"))), _needed(args, "remote")
        if direction == "pull":
            if self._read_only(Path(local)):
                raise PermissionError("that folder is marked read-only, so nothing is written there")
            return await asyncio.to_thread(devices_android.pull, remote, local, args.get("serial"))
        return await asyncio.to_thread(devices_android.push, local, remote, args.get("serial"))

    async def _android_mirror(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_android.mirror, args.get("serial"))

    async def _bluetooth_list(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_bluetooth.paired_devices)

    async def _bluetooth_scan(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_bluetooth.scan, _seconds(args, 6))

    async def _bluetooth_media(self, args: dict) -> dict:
        return await asyncio.to_thread(devices_bluetooth.media, _needed(args, "command"))

    async def _bluetooth_send_file(self, args: dict) -> dict:
        return await asyncio.to_thread(
            devices_bluetooth.send_file, str(self._pc_file(_needed(args, "path"))), str(args.get("device") or "")
        )

    async def _network_discover(self, args: dict) -> dict:
        kind = str(args.get("kind") or "all")
        looks = {"mdns": devices_network.discover_mdns, "dlna": devices_network.discover_dlna}
        if kind != "all" and kind not in looks:
            return {"ok": False, "error": "kind must be all, mdns or dlna"}
        result: dict = {"ok": True, "mdns": [], "dlna": [], "self": devices_network.lan_address()}
        problems: list[str] = []
        asked = [name for name in looks if kind in ("all", name)]
        for name in asked:
            found = await asyncio.to_thread(looks[name], _seconds(args, 4 if name == "mdns" else 3))
            result[name] = found.get("devices", [])
            if not found.get("ok"):
                result[f"{name}Error"] = found.get("error")
                problems.append(str(found.get("error")))
        if len(problems) == len(asked):
            # Nothing could look at all: an empty list would read as "no devices here".
            return {**result, "ok": False, "error": "; ".join(dict.fromkeys(problems))}
        return result

    async def _network_cast(self, args: dict) -> dict:
        control_url = _needed(args, "controlUrl")
        if args.get("stop"):
            return await asyncio.to_thread(devices_network.stop, control_url)
        return await asyncio.to_thread(devices_network.cast, control_url, _needed(args, "mediaUrl"))

    async def _planned(self, plan: dict) -> dict:
        if plan.get("ok") and plan.get("dryRun"):
            return {
                **plan,
                "note": "Nothing was installed: this is the command that would run. Send confirm: true to run it.",
            }
        if not plan.get("ok") or not plan.get("argv"):
            return plan
        timeout = int(plan.get("timeout") or 900)
        return await self._run(plan["argv"], cwd=Path(plan["cwd"]) if plan.get("cwd") else None, timeout=timeout)

    # Which program runs is decided here, on this PC, and never by the caller: some of these tools are read-only
    # ("safe", no approval), so an argument naming any program would run it without the owner's yes.

    async def _pip(self, action: str, args: dict) -> dict:
        full = {**args, "python": _own_python(), "confirm": _wants_change(args)}
        plan = toolchain_gate.plan_pip(action, full, self.workspace)
        if plan.get("ok") and action == "uninstall":
            plan["argv"] = [*plan["argv"], "-y"]  # approved already; pip has no keyboard to ask at
        return await self._planned(plan)

    async def _node(self, action: str, args: dict) -> dict:
        full = {**args, "node": which("node") or "", "npm": which("npm") or "npm", "confirm": _wants_change(args)}
        return await self._planned(toolchain_gate.plan_node(action, full, self.workspace))

    async def _cpp(self, action: str, args: dict) -> dict:
        plain_c = str(args.get("source") or "").lower().endswith(".c")
        names = ("gcc", "clang", "g++", "clang++") if plain_c else ("g++", "clang++")
        compiler = next((found for found in map(which, names) if found), "")
        if action == "run":
            compiler = compiler or "none"  # running a finished program needs no compiler
        return await self._planned(toolchain_gate.plan_cpp(action, {**args, "compiler": compiler}, self.workspace))

    async def _git_plan(self, action: str, args: dict) -> dict:
        plan = toolchain_gate.plan_git(action, {**args, "git": which("git") or ""}, self.workspace)
        if plan.get("ok"):
            # Git writes a Hindi file name as \340\244 and so on unless told not to.
            plan["argv"] = [plan["argv"][0], "-c", "core.quotepath=false", *plan["argv"][1:]]
        name = str(args.get("name") or args.get("branch") or "").strip()
        if plan.get("ok") and action == "branch" and name:
            if not re.fullmatch(r"[A-Za-z0-9][\w./-]*", name):
                return {"ok": False, "error": f"{name} is not a valid branch name"}
            plan["argv"] = [*plan["argv"], name]
        return await self._planned(plan)

    async def _java(self, action: str, args: dict) -> dict:
        full = {**args, "java": which("java") or "", "javac": which("javac") or ""}
        plan = toolchain_gate.plan_java(action, full, self.workspace)
        if plan.get("ok") and action == "run":
            # java takes a class name and the folder it is in, not a path; a lone .java file runs from source.
            unit = Path(str(plan["argv"][-1]))
            source = unit.with_suffix(".java")
            compiled = unit.with_suffix(".class").is_file()
            tail = ["-cp", str(unit.parent), unit.name] if compiled or not source.is_file() else [str(source)]
            plan["argv"] = [plan["argv"][0], *tail]
        return await self._planned(plan)

    async def _pip_list(self, args: dict) -> dict:
        return await self._pip("list", args)

    async def _pip_show(self, args: dict) -> dict:
        return await self._pip("show", {**args, "package": _needed(args, "package")})

    async def _pip_freeze(self, args: dict) -> dict:
        return await self._pip("freeze", args)

    async def _pip_install(self, args: dict) -> dict:
        return await self._pip("install", args)

    async def _pip_uninstall(self, args: dict) -> dict:
        return await self._pip("uninstall", args)

    async def _node_run(self, args: dict) -> dict:
        return await self._node("script", {**args, "script": _needed(args, "script")})

    async def _npm_install(self, args: dict) -> dict:
        return await self._node("install", args)

    async def _npm_run(self, args: dict) -> dict:
        return await self._node("npm-run", {**args, "script": _needed(args, "script")})

    async def _cpp_build(self, args: dict) -> dict:
        return await self._cpp("build", {**args, "source": _needed(args, "source")})

    async def _cpp_run(self, args: dict) -> dict:
        return await self._cpp("run", args)

    async def _git_status(self, args: dict) -> dict:
        return await self._git_plan("status", args)

    async def _git_diff(self, args: dict) -> dict:
        return await self._git_plan("diff", args)

    async def _git_log(self, args: dict) -> dict:
        return await self._git_plan("log", args)

    async def _git_branch(self, args: dict) -> dict:
        return await self._git_plan("branch", args)

    async def _git_commit(self, args: dict) -> dict:
        return await self._git_plan("commit", args)

    async def _git_push(self, args: dict) -> dict:
        return await self._git_plan("push", args)

    async def _java_run(self, args: dict) -> dict:
        return await self._java("run", args)

    async def _java_compile(self, args: dict) -> dict:
        return await self._java("compile", args)

    async def _ci_run(self, args: dict) -> dict:
        return await self._planned(toolchain_gate.plan_ci(args, self.workspace))

    # ------------------------------------------------------ files and archives

    def _under(self, args: dict, key: str = "path", default: str = "") -> Path:
        """The place a change lands. With no default a missing name is an error, never the whole workspace."""
        return self._resolve(str(args.get(key) or default) or _needed(args, key))

    def _source(self, raw: object) -> Path:
        """A file or folder a change only reads from. It may sit in a folder FRIDAY may write, may read, or that the
        owner marked read-only: only the place the result goes to must be writable."""
        text = str(raw or "").strip()
        if not text:
            raise ValueError("from is required")
        try:
            target = self._resolve_target(text)
        except PermissionError:
            target = self._resolve_read(text)[0]
        friday = self.root.resolve() if self.root else None
        if friday is not None and (friday / "security").is_relative_to(target):
            raise PermissionError("that folder holds FRIDAY's own keys; name the folders inside it you want")
        return target

    def _not_a_root(self, target: Path) -> Path:
        """A folder the owner listed as a whole is never deleted or moved, only what is inside it."""
        if target == self.workspace.resolve() or target in self.write_roots():
            raise PermissionError("that is a whole folder FRIDAY works in; it is not deleted or moved")
        return target

    def _under_read(self, args: dict, key: str = "path") -> tuple[Path, Path]:
        return self._resolve_read(args.get(key) or ".")

    async def _fs_list(self, args: dict) -> dict:
        path, root = self._under_read(args)
        return await asyncio.to_thread(file_tools.list_dir, path, root, int(args.get("depth") or 1))

    async def _fs_info(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.info, self._under_read(args)[0])

    async def _fs_identify(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.identify, self._under_read(args)[0])

    async def _fs_find(self, args: dict) -> dict:
        path, root = self._under_read(args)
        return await asyncio.to_thread(
            file_tools.find,
            path,
            root,
            str(args.get("pattern") or "*"),
            str(args.get("contains") or ""),
        )

    async def _code_map(self, args: dict) -> dict:
        path, _ = self._under_read(args)
        focus = args.get("focus")
        return await asyncio.to_thread(
            code_map.build_map,
            path,
            int(args.get("budget") or 2000),
            [str(item) for item in focus] if isinstance(focus, list) else [],
        )

    async def _code_impact(self, args: dict) -> dict:
        path, _ = self._under_read(args)
        return await asyncio.to_thread(code_map.impact, path, str(args["file"]))

    async def _fs_extract(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.extract_text, self._under_read(args)[0])

    async def _fs_make(self, args: dict) -> dict:
        spec = args.get("spec")
        if not isinstance(spec, dict):
            return {"ok": False, "error": "spec must be an object; see kernel/doc_writer.py for the shape of each kind"}
        return await asyncio.to_thread(
            doc_writer.write_document,
            self._under(args),
            self.workspace.resolve(),
            spec,
            str(args["kind"]) if args.get("kind") else None,
            bool(args.get("overwrite")),
        )

    async def _doc_work(self, args: dict) -> dict:
        op = str(args.get("op") or "")
        overwrite = bool(args.get("overwrite"))

        def target(key: str = "out") -> Path:
            if not args.get(key):
                raise office_tools.JobError(f"say where to save the result ({key})")
            path = self._resolve(str(args[key]))
            if path.exists() and not overwrite and op != "split":
                raise office_tools.JobError(f"{path.name} already exists; say overwrite to replace it")
            return path

        def source(key: str = "path") -> Path:
            if not args.get(key):
                raise office_tools.JobError(f"say which file to use ({key})")
            return self._resolve_read(args[key])[0]

        def run() -> dict:
            if op == "merge":
                paths = args.get("paths")
                if not isinstance(paths, list):
                    raise office_tools.JobError("paths must be a list of PDF files")
                out = target()
                done = office_tools.pdf_merge([self._resolve_read(p)[0] for p in paths], out)
            elif op == "split":
                done = office_tools.pdf_split(source(), str(args.get("pages") or ""), target())
            elif op == "clean":
                done = office_tools.clean_table(source(), target())
            elif op == "invoice":
                data = args.get("data")
                if not isinstance(data, dict):
                    raise office_tools.JobError("data must be an object with the invoice details")
                spec, totals = office_tools.invoice_spec(data)
                made = doc_writer.write_document(target(), self.workspace.resolve(), spec, None, overwrite)
                if not made.get("ok"):
                    return made
                done = {**made, "totals": totals}
            else:
                raise office_tools.JobError("op must be merge, split, clean or invoice")
            return done

        try:
            return await asyncio.to_thread(run)
        except office_tools.JobError as exc:
            return {"ok": False, "error": str(exc)}

    async def _dev_check(self, args: dict) -> dict:
        diff = str(args.get("diff") or "")
        if not diff.strip():
            return {"ok": False, "error": "diff is empty: give the proposal as a unified diff"}
        repo = Path(__file__).resolve().parents[1]
        return await asyncio.to_thread(
            dev_check.check_proposal,
            repo,
            diff,
            str(args.get("check") or "pytest"),
            args.get("baseline") is not False,
        )

    async def _sqlite_query(self, args: dict) -> dict:
        return await asyncio.to_thread(
            sqlite_read.query,
            self._under_read(args)[0],
            str(args["sql"]) if args.get("sql") else None,
            int(args.get("limit") or 50),
        )

    async def _media_probe(self, args: dict) -> dict:
        return await asyncio.to_thread(media_tools.probe, self._under_read(args)[0])

    async def _media_transcribe(self, args: dict) -> dict:
        return await asyncio.to_thread(
            media_tools.transcribe, self._under_read(args)[0], str(args.get("language") or "")
        )

    async def _media_frames(self, args: dict) -> dict:
        source = self._source(args.get("from"))
        return await asyncio.to_thread(
            media_tools.sample_frames,
            source,
            self._under(args, "to", f"{source.stem}-frames"),
            self.workspace.resolve(),
            int(args.get("count") or 6),
            bool(args.get("overwrite")),
        )

    async def _media_convert(self, args: dict) -> dict:
        raw = args.get("from")
        names = [str(raw)] if isinstance(raw, str) else [str(item) for item in (raw or [])]
        raw_options = args.get("options")
        options: dict = raw_options if isinstance(raw_options, dict) else {}
        return await asyncio.to_thread(
            media_tools.convert,
            str(args.get("operation") or "convert"),
            [self._source(name) for name in names],
            self._under(args, "to"),
            self.workspace.resolve(),
            options,
            bool(args.get("overwrite")),
        )

    async def _fs_mkdir(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.make_dir, self._under(args))

    async def _fs_copy(self, args: dict) -> dict:
        return await asyncio.to_thread(
            file_tools.copy, self._source(args.get("from")), self._under(args, "to"), bool(args.get("overwrite"))
        )

    async def _fs_move(self, args: dict) -> dict:
        return await asyncio.to_thread(
            file_tools.move,
            self._not_a_root(self._under(args, "from")),
            self._under(args, "to"),
            bool(args.get("overwrite")),
        )

    async def _fs_delete(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.trash, self._not_a_root(self._under(args)), self.workspace.resolve())

    async def _archive_list(self, args: dict) -> dict:
        return await asyncio.to_thread(file_tools.list_archive, self._under_read(args)[0])

    async def _archive_extract(self, args: dict) -> dict:
        path = self._source(_needed(args, "path"))
        dest = self._under(args, "to", path.stem if path.suffix else f"{path.name}-files")
        return await asyncio.to_thread(file_tools.extract_archive, path, dest, bool(args.get("overwrite")))

    async def _archive_create(self, args: dict) -> dict:
        raw = args.get("sources")
        names = [str(raw)] if isinstance(raw, str) else [str(item) for item in (raw or [])]
        if not names:
            return {"ok": False, "error": "sources is empty: name the files or folders to pack"}
        return await asyncio.to_thread(
            file_tools.create_archive,
            [self._source(name) for name in names],
            self._under(args, "to", "archive.zip"),
            self.workspace.resolve(),
            bool(args.get("overwrite")),
        )

    async def _docker_status(self, args: dict) -> dict:
        return await self._planned(toolchain_gate.plan_docker("status", {**args, "docker": ""}, self.workspace))

    async def _docker_pull(self, args: dict) -> dict:
        return await self._planned(toolchain_gate.plan_docker("pull", {**args, "docker": ""}, self.workspace))

    async def _docker_run(self, args: dict) -> dict:
        return await self._planned(toolchain_gate.plan_docker("run", {**args, "docker": ""}, self.workspace))

    async def _sandbox_run(self, args: dict) -> dict:
        return await asyncio.to_thread(
            sandbox_runner.run,
            self.workspace.resolve(),
            str(args.get("command") or ""),
            bool(args.get("network")),
            int(args.get("timeout") or 300),
        )

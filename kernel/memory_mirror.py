"""The owner-readable Markdown mirror of FRIDAY's memory (`<FRIDAY_ROOT>/memory/`).

The database stays the truth. This module renders it as plain files the owner can open, read and search:

- `OWNER.md`     curated digest of permanent, pinned and preference rows and the profile notes; capped at 2000 chars.
- `MEMORY.md`    every other current fact and preference, grouped by subject; each line ends with `<!--id:...-->`.
- `daily/YYYY-MM-DD.md`  one digest per day of episodes.
- `runbooks/<app>.md`  one file per app with a runbook (steps learned from verified runs).
- `imports/`     files the owner drops here. They are read into a review queue, marked tainted, and never merged
                 until the owner approves each one. The folder is never scanned for instructions.

SENSITIVE rows are never rendered: a stub line keeps the id so the line still round-trips. A hand edit of `OWNER.md`
or `MEMORY.md` is detected by hash and offered as a proposed change; nothing is applied here. Files are written
through a temp file and `os.replace` (retried), so a failed write leaves the old file in place.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

OWNER_CAP = 2000
IMPORT_SUFFIXES = (".md", ".txt", ".json")
IMPORT_MAX_BYTES = 256 * 1024
IMPORT_PREVIEW = 400
IMPORT_LINE_CAP = 400
WRITE_TRIES = 4
STATE_NAME = ".mirror-state.json"
STUB = "[sensitive: kept in the vault, not written here]"
_ID_TAG = re.compile(r"\s*<!--id:([^>\s]+)-->\s*$")
_LINE = re.compile(r"^- (.*?)\s*<!--id:([^>\s]+)-->\s*$")
_SAFE_ID = re.compile(r"[^A-Za-z0-9_.-]")
_DAY = 86_400.0

OWNER_TIERS = {"permanent"}
OWNER_KINDS = {"preference"}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _one_line(text: Any) -> str:
    return " ".join(str(text or "").split())


def _safe_id(value: Any) -> str:
    """An id as a file-name-safe tag: `:` (a Windows drive or stream mark), slashes and the rest become `_`."""
    return _SAFE_ID.sub("_", str(value))


def normalise_rows(rows: Iterable[Any]) -> list[dict[str, Any]]:
    """Rows arrive as plain dicts or as `{id, body}` with the body as JSON text (the shape of the SQLite store)."""
    out: list[dict[str, Any]] = []
    for row in rows or []:
        data: Any = row
        if isinstance(row, dict) and isinstance(row.get("body"), str):
            try:
                data = json.loads(row["body"])
            except ValueError:
                continue
        elif isinstance(row, dict) and isinstance(row.get("body"), dict):
            data = row["body"]
        if isinstance(data, dict) and data.get("id"):
            out.append(data)
    return out


def _live(row: dict[str, Any]) -> bool:
    return row.get("tier") != "archived" and not row.get("supersededAt") and not row.get("taint")


def _sensitive(row: dict[str, Any]) -> bool:
    return row.get("sensitivity") == "sensitive"


def _line(row: dict[str, Any], *, include_sensitive: bool) -> str:
    body = STUB if _sensitive(row) and not include_sensitive else _one_line(row.get("text") or row.get("title"))
    return f"- {body} <!--id:{_safe_id(row['id'])}-->"


def _subject(row: dict[str, Any]) -> str:
    subject = _one_line(row.get("subject"))
    if subject:
        return subject.title()
    kind = _one_line(row.get("kind"))
    return kind.title() if kind else "General"


def is_owner_row(row: dict[str, Any]) -> bool:
    return bool(row.get("pinned")) or row.get("tier") in OWNER_TIERS or row.get("kind") in OWNER_KINDS


def render_owner(rows: list[dict[str, Any]], profile_notes: Iterable[str] = ()) -> str:
    """OWNER.md: the short always-in-prompt digest. Lines are added most important first until the cap is reached."""
    head = "# About the owner\n\n"
    lines: list[str] = [f"- {_one_line(n)}" for n in profile_notes if _one_line(n)]
    chosen = sorted(
        (r for r in rows if _live(r) and is_owner_row(r) and not _sensitive(r)),
        key=lambda r: (not r.get("pinned"), -float(r.get("importance") or 0), -float(r.get("updatedAt") or 0)),
    )
    lines += [_line(r, include_sensitive=False) for r in chosen]
    text = head
    for line in lines:
        if len(text) + len(line) + 1 > OWNER_CAP:
            break
        text += line + "\n"
    return text[:OWNER_CAP]


def render_memory(rows: list[dict[str, Any]], *, include_sensitive: bool = False) -> str:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if not _live(row) or row.get("tier") in {"episodic", "working", "temporary"}:
            continue
        if is_owner_row(row):
            continue
        groups.setdefault(_subject(row), []).append(row)
    out = ["# Memory"]
    for name in sorted(groups):
        out.append(f"\n## {name}\n")
        for row in sorted(groups[name], key=lambda r: str(r["id"])):
            out.append(_line(row, include_sensitive=include_sensitive))
    return "\n".join(out) + "\n"


def _day(at: Any) -> str:
    try:
        stamp = float(at) / (1000.0 if float(at) > 1e11 else 1.0)
    except (TypeError, ValueError):
        stamp = 0.0
    return datetime.fromtimestamp(stamp, tz=UTC).strftime("%Y-%m-%d")


def render_daily(rows: list[dict[str, Any]], *, include_sensitive: bool = False) -> dict[str, str]:
    """One digest per UTC day from the episodic rows (words from outside the owner are not digested)."""
    days: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if row.get("tier") == "episodic" and _live(row):
            days.setdefault(_day(row.get("createdAt") or row.get("updatedAt")), []).append(row)
    return {
        day: f"# {day}\n\n"
        + "\n".join(_line(r, include_sensitive=include_sensitive) for r in sorted(items, key=lambda r: str(r["id"])))
        + "\n"
        for day, items in days.items()
    }


def parse_lines(text: str) -> dict[str, str]:
    """`id -> line text` for every mirror line that carries an id tag."""
    found: dict[str, str] = {}
    for raw in text.splitlines():
        match = _LINE.match(raw.strip())
        if match:
            found[match.group(2)] = match.group(1).strip()
    return found


def untagged_lines(text: str) -> list[str]:
    """Bullet lines the owner added by hand (no id tag)."""
    out = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("- ") and not _ID_TAG.search(line) and len(line) > 2:
            out.append(line[2:].strip())
    return out


class MemoryMirror:
    def __init__(
        self, root: Path, clock: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep
    ) -> None:
        self.root = Path(root)
        self.clock = clock
        self.sleep = sleep
        self.state_path = self.root / STATE_NAME

    # state ---------------------------------------------------------------
    def _state(self) -> dict[str, Any]:
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        data.setdefault("hashes", {})
        data.setdefault("pending", [])
        data.setdefault("imports", {})
        data.setdefault("rebuiltAt", None)
        return data

    def _save_state(self, state: dict[str, Any]) -> None:
        self._write(self.state_path, json.dumps(state, ensure_ascii=False, sort_keys=True, indent=1))

    # files ---------------------------------------------------------------
    def _write(self, path: Path, text: str) -> bool:
        """Temp file in the same folder, then `os.replace`, retried. A failure leaves the old file and no temp file."""
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        last: Exception | None = None
        for attempt in range(WRITE_TRIES):
            try:
                temp.write_text(text, encoding="utf-8", newline="\n")
                os.replace(temp, path)
                return True
            except OSError as exc:
                last = exc
                self.sleep(0.05 * (attempt + 1))
        try:
            temp.unlink()
        except OSError:
            pass
        raise OSError(f"could not write {path.name}: {last}")

    @staticmethod
    def _unlink(path: Path) -> None:
        try:
            path.unlink()
        except OSError:
            pass

    def _read(self, name: str) -> str | None:
        try:
            return (self.root / name).read_text(encoding="utf-8")
        except OSError:
            return None

    def ensure_folders(self) -> None:
        for sub in ("daily", "runbooks", "imports"):
            (self.root / sub).mkdir(parents=True, exist_ok=True)

    # rebuild -------------------------------------------------------------
    def rebuild(
        self,
        rows: Iterable[Any],
        profile_notes: Iterable[str] = (),
        *,
        include_sensitive: bool = False,
    ) -> dict[str, Any]:
        data = normalise_rows(rows)
        self.ensure_folders()
        state = self._state()
        proposals = self._collect_edits(state)
        files = {
            "OWNER.md": render_owner(data, profile_notes),
            "MEMORY.md": render_memory(data, include_sensitive=include_sensitive),
        }
        written: list[str] = []
        for name, text in files.items():
            current = self._read(name)
            if current is not None and state["hashes"].get(name) not in (None, _sha(current)):
                # The owner edited the file. Keep his copy beside it; the proposals below carry the change.
                self._write(self.root / f"{name}.edited", current)
            else:
                self._unlink(self.root / f"{name}.edited")
            self._write(self.root / name, text)
            state["hashes"][name] = _sha(text)
            written.append(name)
        daily = render_daily(data, include_sensitive=include_sensitive)
        for day, text in daily.items():
            self._write(self.root / "daily" / f"{day}.md", text)
            written.append(f"daily/{day}.md")
        # A day whose episodes are all forgotten leaves no file behind (only inside memory/daily, only `*.md`).
        for path in sorted((self.root / "daily").glob("*.md")):
            if path.name[:-3] not in daily:
                self._unlink(path)
        known = {p["id"] for p in state["pending"]}
        state["pending"] += [p for p in proposals if p["id"] not in known]
        state["lines"] = {name: parse_lines(text) for name, text in files.items()}
        state["rebuiltAt"] = self.clock()
        self._save_state(state)
        return {"ok": True, "written": written, "pending": len(state["pending"]), "rows": len(data)}

    # runbooks --------------------------------------------------------------
    def write_runbooks(self, runbooks: Iterable[Any]) -> dict[str, Any]:
        """One Markdown file per app under `runbooks/`. Files of apps that are no longer listed (a demoted or forgotten
        runbook) are removed, so the folder is always exactly the active set."""
        self.ensure_folders()
        folder = self.root / "runbooks"
        keep: set[str] = set()
        for entry in runbooks:
            if not isinstance(entry, dict):
                continue
            app = _safe_id(entry.get("app_id") or "")
            if not app:
                continue
            steps = [_one_line(step) for step in entry.get("steps") or [] if _one_line(step)]
            stamp = entry.get("last_verified_at")
            verified = (
                datetime.fromtimestamp(float(stamp) / 1000.0, tz=UTC).strftime("%Y-%m-%d")
                if isinstance(stamp, int | float)
                else "never"
            )
            lines = [
                f"# Runbook: {_one_line(entry.get('name') or app)}",
                "",
                f"Learned from verified runs. Last verified {verified}; "
                f"failed runs since: {int(entry.get('fail_count') or 0)}.",
                "",
                *(f"{n}. {step}" for n, step in enumerate(steps, 1)),
                "",
            ]
            self._write(folder / f"{app}.md", "\n".join(lines))
            keep.add(f"{app}.md")
        removed = 0
        for path in sorted(folder.glob("*.md")):
            if path.name not in keep:
                self._unlink(path)
                removed += 1
        return {"ok": True, "written": sorted(keep), "removed": removed}

    # edits ---------------------------------------------------------------
    def _collect_edits(self, state: dict[str, Any]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for name in ("OWNER.md", "MEMORY.md"):
            current = self._read(name)
            recorded = state["hashes"].get(name)
            if current is None or recorded is None or recorded == _sha(current):
                continue
            previous = self._previous_lines(name, state)
            now = parse_lines(current)
            for item_id, text in now.items():
                if item_id in previous and previous[item_id] != text:
                    out.append(self._edit(name, "edit", item_id, text, previous[item_id]))
            for item_id, text in previous.items():
                if item_id not in now:
                    out.append(self._edit(name, "remove", item_id, "", text))
            for text in untagged_lines(current):
                out.append(self._edit(name, "add", "", text, ""))
        return out

    def _previous_lines(self, name: str, state: dict[str, Any]) -> dict[str, str]:
        return {k: v for k, v in (state.get("lines", {}).get(name, {})).items()}

    def _edit(self, name: str, kind: str, item_id: str, text: str, before: str) -> dict[str, Any]:
        key = _sha(f"{name}|{kind}|{item_id}|{text}")[:16]
        return {"id": key, "file": name, "kind": kind, "rowId": item_id, "text": text, "before": before}

    def edits(self) -> dict[str, Any]:
        """Hand edits found right now, plus the ones kept from earlier rebuilds. Nothing is applied."""
        state = self._state()
        found = self._collect_edits(state)
        known = {p["id"] for p in state["pending"]}
        state["pending"] += [p for p in found if p["id"] not in known]
        self._save_state(state)
        return {"ok": True, "edits": state["pending"]}

    def decide_edit(self, edit_id: str, approve: bool) -> dict[str, Any]:
        """Takes one proposal off the queue and hands it back; the desktop applies it to the database on approval."""
        state = self._state()
        pick = next((p for p in state["pending"] if p["id"] == edit_id), None)
        if pick is None:
            return {"ok": False, "error": "no such proposed change"}
        state["pending"] = [p for p in state["pending"] if p["id"] != edit_id]
        self._save_state(state)
        return {"ok": True, "approved": bool(approve), "edit": pick if approve else None}

    # status / verify -----------------------------------------------------
    def status(self) -> dict[str, Any]:
        state = self._state()
        files = {}
        for name in ("OWNER.md", "MEMORY.md"):
            text = self._read(name)
            files[name] = (
                None
                if text is None
                else {"chars": len(text), "edited": state["hashes"].get(name) not in (None, _sha(text))}
            )
        daily = sorted(p.name for p in (self.root / "daily").glob("*.md")) if (self.root / "daily").is_dir() else []
        return {
            "ok": True,
            "root": str(self.root),
            "files": files,
            "daily": daily,
            "pendingEdits": len(state["pending"]),
            "pendingImports": sum(1 for v in state["imports"].values() if v.get("status") == "pending"),
            "rebuiltAt": state["rebuiltAt"],
        }

    def _all_files(self) -> list[Path]:
        out = [
            self.root / "OWNER.md",
            self.root / "MEMORY.md",
            self.root / "OWNER.md.edited",
            self.root / "MEMORY.md.edited",
        ]
        for sub in ("daily", "runbooks"):
            folder = self.root / sub
            if folder.is_dir():
                out += sorted(folder.glob("*.md"))
        return [p for p in out if p.is_file()]

    def verify_absent(self, ids: Iterable[str] = (), texts: Iterable[str] = ()) -> dict[str, Any]:
        """Counts mirror lines (and the pending-edit queue) that still carry a forgotten id or sentence."""
        wanted_ids = {_safe_id(i) for i in ids if i}
        wanted_texts = [_one_line(t).lower() for t in texts if len(_one_line(t)) >= 6]
        hits = 0
        for path in self._all_files():
            for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
                match = _ID_TAG.search(raw)
                low = _one_line(raw).lower()
                if (match and match.group(1) in wanted_ids) or any(t in low for t in wanted_texts):
                    hits += 1
        for item in self._state()["pending"]:
            if item.get("rowId") in wanted_ids or any(t in _one_line(item.get("text")).lower() for t in wanted_texts):
                hits += 1
        return {"ok": True, "hits": hits}

    def forget(self, ids: Iterable[str] = (), texts: Iterable[str] = ()) -> dict[str, Any]:
        """Drops proposed changes and hand-edit copies that still carry a forgotten id or sentence."""
        wanted_ids = {_safe_id(i) for i in ids if i}
        wanted_texts = [_one_line(t).lower() for t in texts if len(_one_line(t)) >= 6]
        state = self._state()
        keep = [
            p
            for p in state["pending"]
            if p.get("rowId") not in wanted_ids
            and not any(t in _one_line(f"{p.get('text')} {p.get('before')}").lower() for t in wanted_texts)
        ]
        dropped = len(state["pending"]) - len(keep)
        state["pending"] = keep
        for name in ("OWNER.md", "MEMORY.md"):
            self._unlink(self.root / f"{name}.edited")
        self._save_state(state)
        return {"ok": True, "dropped": dropped}

    # imports -------------------------------------------------------------
    def scan_imports(self) -> dict[str, Any]:
        """Reads the files dropped into `imports/` into a review queue. Nothing is merged; the text is data."""
        folder = self.root / "imports"
        folder.mkdir(parents=True, exist_ok=True)
        state = self._state()
        for path in sorted(folder.iterdir()):
            if not path.is_file() or path.suffix.lower() not in IMPORT_SUFFIXES or path.name.startswith("."):
                continue
            try:
                if path.stat().st_size > IMPORT_MAX_BYTES:
                    continue
                raw = self._read_import(path)
            except OSError:
                continue
            if raw is None:
                continue
            # Same text (and so the same id) as a universal-newline read of the file.
            text = raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
            digest = _sha(text)[:16]
            if digest in state["imports"]:
                continue
            state["imports"][digest] = {
                "id": digest,
                "name": path.name,
                "chars": len(text),
                "sha256": hashlib.sha256(raw).hexdigest(),
                "preview": text[:IMPORT_PREVIEW],
                "taint": True,
                "status": "pending",
                "seenAt": self.clock(),
            }
        self._save_state(state)
        return self.imports()

    def imports(self) -> dict[str, Any]:
        state = self._state()
        items = sorted(state["imports"].values(), key=lambda v: (v.get("seenAt") or 0, v["id"]))
        return {"ok": True, "imports": items}

    @staticmethod
    def _read_import(path: Path) -> bytes | None:
        """The file's bytes, or None when it holds more than the import cap (one byte past is enough to know)."""
        with path.open("rb") as handle:
            data = handle.read(IMPORT_MAX_BYTES + 1)
        return None if len(data) > IMPORT_MAX_BYTES else data

    def decide_import(self, import_id: str, approve: bool, digest: str | None = None) -> dict[str, Any]:
        """Approve hands the lines back for the desktop to store as owner-approved rows; reject only marks it.

        Approval reads the file again and refuses when its bytes differ from what the owner reviewed: the `digest`
        the desktop sends (sha256 hex of the reviewed bytes) or, without one, the digest recorded at the scan."""
        state = self._state()
        entry = state["imports"].get(import_id)
        if entry is None or entry.get("status") != "pending":
            return {"ok": False, "error": "no such pending import"}
        lines: list[str] = []
        if approve:
            path = self.root / "imports" / str(entry["name"])
            try:
                raw = self._read_import(path)
            except OSError:
                return {"ok": False, "error": "the file is no longer there"}
            if raw is None:
                return {"ok": False, "error": "the file is too large to import"}
            reviewed = str(digest or entry.get("sha256") or "").lower()
            if reviewed and hashlib.sha256(raw).hexdigest() != reviewed:
                return {"ok": False, "error": "changed since review", "reason": "changed since review"}
            lines = self._import_lines(path.suffix.lower(), raw.decode("utf-8", errors="replace"))
        entry["status"] = "approved" if approve else "rejected"
        entry["decidedAt"] = self.clock()
        self._save_state(state)
        return {"ok": True, "approved": bool(approve), "name": entry["name"], "lines": lines}

    @staticmethod
    def _import_lines(suffix: str, text: str) -> list[str]:
        if suffix == ".json":
            try:
                data = json.loads(text)
            except ValueError:
                data = None
            if isinstance(data, list):
                values = [v if isinstance(v, str) else (v.get("text") if isinstance(v, dict) else None) for v in data]
                return [_one_line(v)[:IMPORT_LINE_CAP] for v in values if isinstance(v, str) and _one_line(v)]
            if isinstance(data, dict):
                return [
                    _one_line(f"{k}: {v}")[:IMPORT_LINE_CAP]
                    for k, v in data.items()
                    if isinstance(v, (str, int, float))
                ]
            return []
        out = []
        for raw in text.splitlines():
            line = _one_line(raw.lstrip("-*# ").strip())
            if len(line) >= 4:
                out.append(line[:IMPORT_LINE_CAP])
        return out

    # export --------------------------------------------------------------
    def export(
        self, rows: Iterable[Any], profile_notes: Iterable[str] = (), *, include_sensitive: bool = False
    ) -> dict[str, Any]:
        data = normalise_rows(rows)
        daily = render_daily(data, include_sensitive=include_sensitive)
        parts = [
            render_owner(data, profile_notes),
            render_memory(data, include_sensitive=include_sensitive),
            *[daily[d] for d in sorted(daily)],
        ]
        return {"ok": True, "markdown": "\n---\n\n".join(parts), "rows": len(data)}

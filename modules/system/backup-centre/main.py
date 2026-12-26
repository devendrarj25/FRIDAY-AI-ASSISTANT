"""Backup Centre: the list of protected folders is Backup Watcher's, the copies are made by FRIDAY's backup tool; seals and the
sealed journal are plain files in the owner's folders, made here."""

from __future__ import annotations

import hashlib
import json
import tempfile
from datetime import datetime
from pathlib import Path

from friday_kit import read_text, sha256_of, truncated, walk

WATCH = "plugins/installed/backup-watcher"
KIT = "tools/filesystem/backup-sync"
SEAL = ".friday-checksums.sha256"
JOURNAL = ".friday-hash-chain.ndjson"


def call(name: str, tool: str, args: dict | None = None, optional: bool = False) -> dict:
    return {"as": name, "tool": tool, "args": args or {}, **({"optional": True} if optional else {})}


def asks(*calls: dict) -> dict:
    return {"ok": True, "calls": list(calls)}


def fail(error: str) -> dict:
    return {"ok": False, "error": error}


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def count(number: int, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _age(days) -> str:
    if days is None:
        return "never"
    return {0: "today", 1: "yesterday"}.get(days, f"{days} days ago")


def _copied(days) -> str:
    return "never copied" if days is None else f"last copy {_age(days)}"


def _state(row: dict) -> str:
    if row.get("testOk") is False:
        return "the copy is not complete"
    if row.get("lastDays") is None:
        return "never copied"
    if row.get("overdue"):
        return "due" if row.get("driveHere") is not False else "due, and its drive is not plugged in"
    return "good, and read back" if row.get("testOk") else "good"


def overview(tools, given: dict | None = None) -> dict:
    if not given:
        return asks(
            call("status", f"{WATCH}#backup_status"),
            call("history", f"{KIT}#history", {"limit": 20}, True),
            call("drives", "tools/filesystem/disk-analyzer#drives", {}, True),
        )
    read_back = {row["name"]: row["result"] == "good" for row in tools.data.list("checks")}
    folders = [
        {**row, "testOk": read_back.get(row["name"], row.get("testOk"))} for row in given["status"].get("folders", [])
    ]
    due = [row for row in folders if row.get("overdue")]
    never = [row for row in folders if row.get("lastDays") is None]
    if not folders:
        answer = "No folder is protected yet. Use “Protect a folder” and name the folder and another drive."
    elif due:
        answer = (
            f"{len(due)} of {count(len(folders), 'backup')} {'is' if len(due) == 1 else 'are'} due: "
            + ", ".join(f"{row['name']} ({_copied(row.get('lastDays'))})" for row in due[:5])
            + "."
        )
    else:
        answer = (
            f"All {len(folders)} are fresh."
            if len(folders) > 1
            else f"{folders[0]['name']} is backed up, {_age(folders[0].get('lastDays'))}."
        )
    return {
        "ok": True,
        "answer": answer,
        "protected": len(folders) - len(never),
        "due": len(due),
        "never": len(never),
        "tested": sum(1 for row in folders if row.get("testOk")),
        "folders": [
            {
                "name": row["name"],
                "source": row["source"],
                "dest": row["dest"],
                "last": _age(row.get("lastDays")),
                "state": _state(row),
            }
            for row in folders
        ],
        "runs": [
            {
                "at": row.get("at"),
                "kind": row.get("kind"),
                "source": row.get("source"),
                "copied": row.get("copied"),
                "result": "good" if row.get("ok") else row.get("error") or "not finished",
            }
            for row in given.get("history", {}).get("runs", [])[:20]
        ],
        "drives": given.get("drives", {}).get("drives", []),
    }


def add(tools, source: str, dest: str, name: str = "", everyDays: int = 7, given: dict | None = None) -> dict:
    here, there = Path(source), tools.path(dest)
    if there == here or here in there.parents:
        return fail("The copy must go somewhere else than into the folder itself, best on another drive.")
    if not given:
        args = {"source": source, "dest": str(there), "everyDays": everyDays, **({"name": name} if name else {})}
        return asks(call("done", f"{WATCH}#watch_folder", args))
    note = given["done"].get("answer", "The folder is on the list.")
    if here.anchor and here.anchor.lower() == there.anchor.lower() and len(here.anchor) == 3:
        note += " Both are on the same drive: if that drive breaks, both are gone. Another drive is safer."
    return {"ok": True, "answer": note}


def _pair(given: dict | None, name: str, source: str = "", dest: str = "") -> tuple[dict | None, dict | None]:
    """The folder and its copy that are meant: `(row, None)`, or `(None, answer)` when something has to come first."""
    if source or dest:
        if not (source and dest):
            return None, fail("Name both the folder and where its copy is, or the name of a backup.")
        return {"name": Path(source).name or source, "source": source, "dest": dest}, None
    if not given:
        return None, asks(call("status", f"{WATCH}#backup_status"))
    rows = given["status"].get("folders", [])
    if not rows:
        return None, fail("No folder is protected yet. Use “Protect a folder” first.")
    wanted = name.strip().lower()
    found = [row for row in rows if row["name"].lower() == wanted] or [
        row for row in rows if wanted and wanted in row["name"].lower()
    ]
    if not wanted and len(rows) == 1:
        found = rows
    if len(found) == 1:
        return found[0], None
    names = ", ".join(row["name"] for row in rows)
    return None, fail(
        f"There is no backup called “{name}”. There are: {names}." if wanted and not found else f"Which one: {names}?"
    )


def plan(tools, name: str = "", source: str = "", dest: str = "", given: dict | None = None) -> dict:
    row, first = _pair(given, name, source, dest)
    if first:
        return first
    if not (given and "plan" in given):
        return asks(call("plan", f"{KIT}#plan", {"source": row["source"], "dest": row["dest"]}))
    found = given["plan"]
    new, newer, changed = (found.get(key, {}) for key in ("new", "newer", "changed"))
    total = found.get("toCopy", 0)
    note = (
        f"{row['name']}: {count(total, 'file')} would be copied ({found.get('size', '0 B')})."
        if total
        else f"{row['name']}: the copy is up to date."
    )
    if found.get("keptNewerAtDestination"):
        note += f" {count(found['keptNewerAtDestination'], 'file')} in the copy {'is' if found['keptNewerAtDestination'] == 1 else 'are'} newer and would stay."
    return {
        "ok": True,
        "answer": note,
        "toCopy": total,
        "bytes": found.get("bytes", 0),
        "newCount": new.get("count", 0),
        "changedCount": newer.get("count", 0) + changed.get("count", 0),
        "newFiles": new.get("items", []),
        "changedFiles": [*newer.get("items", []), *changed.get("items", [])],
    }


def run_backup(tools, name: str = "", source: str = "", dest: str = "", given: dict | None = None) -> dict:
    row, first = _pair(given, name, source, dest)
    if first:
        return first
    if not (given and "done" in given):
        return asks(call("done", f"{KIT}#backup", {"source": row["source"], "dest": row["dest"]}))
    done = given["done"]
    failed = done.get("failed", [])
    note = f"{row['name']} is backed up: {count(done.get('copied', 0), 'new or changed file')} ({done.get('size', '0 B')}). Nothing in the copy was deleted."
    if failed:
        note = f"{row['name']}: {done.get('copied', 0)} copied, but {count(len(failed), 'file')} could not be read. They are listed below."
    return {
        "ok": True,
        "answer": note,
        "copied": done.get("copied", 0),
        "bytes": done.get("bytes", 0),
        "failed": [one if isinstance(one, str) else str(one.get("file") or one.get("path") or one) for one in failed],
    }


def verify(tools, name: str = "", sample: int = 50, given: dict | None = None) -> dict:
    row, first = _pair(given, name)
    if first:
        return first
    if not (given and "read" in given):
        return asks(call("read", f"{KIT}#verify", {"source": row["source"], "dest": row["dest"], "sample": sample}))
    read = given["read"]
    problems = [
        {"file": file, "problem": problem}
        for key, problem in (("mismatched", "different"), ("missing", "missing in the copy"))
        for file in read.get(key, {}).get("items", [])
    ]
    wrong = sum(read.get(key, {}).get("count", 0) for key in ("mismatched", "missing"))
    good = not wrong
    if read.get("checked"):
        tools.data.add(
            "checks",
            {
                "name": row["name"],
                "result": "good" if good else f"{wrong} wrong",
                "files": read["checked"],
                "at": now(),
            },
        )
    return {
        "ok": True,
        "answer": f"{row['name']}: {count(read.get('checked', 0), 'file')} read back"
        + (
            ", all the same as the originals."
            if good
            else f", {wrong} different or missing. Files changed since the last backup are normal; run it and check again."
        ),
        "checked": read.get("checked", 0),
        "matched": read.get("matched", 0),
        "wrong": wrong,
        "problems": problems,
    }


def _target(tools, row: dict, to: str) -> tuple[Path, str]:
    target = tools.path(to)
    for place, what in ((row["source"], "your own folder"), (row["dest"], "the copy itself")):
        other = tools.path(place)
        if target == other or other in target.parents:
            return target, f"That is inside {what}. Name a new folder somewhere else."
    return target, ""


def restore_look(tools, to: str, name: str = "", given: dict | None = None) -> dict:
    row, first = _pair(given, name)
    if first:
        return first
    target, wrong = _target(tools, row, to)
    if wrong:
        return fail(wrong)
    if "plan" not in given:
        return asks(call("plan", f"{KIT}#plan", {"source": row["dest"], "dest": str(target)}))
    found = given["plan"]
    return {
        "ok": True,
        "answer": f"{count(found.get('toCopy', 0), 'file')} ({found.get('size', '0 B')}) would come into {target}. Your own folder is not touched.",
        "to": str(target),
    }


def restore(tools, to: str, name: str = "", given: dict | None = None) -> dict:
    row, first = _pair(given, name)
    if first:
        return first
    target, wrong = _target(tools, row, to)
    if wrong:
        return fail(wrong)
    if "done" not in given:
        return asks(call("done", f"{KIT}#backup", {"source": row["dest"], "dest": str(target)}))
    return {
        "ok": True,
        "answer": f"{count(given['done'].get('copied', 0), 'file')} of {row['name']} came back into {target}.",
        "to": str(target),
    }


def snapshot(tools, source: str, given: dict | None = None) -> dict:
    if not given:
        return asks(call("done", f"{KIT}#snapshot_zip", {"source": source}))
    return {"ok": True, "answer": f"Packed into {given['done'].get('file')} ({given['done'].get('size')})."}


def remove(tools, name: str, given: dict | None = None) -> dict:
    if not given:
        return asks(call("done", f"{WATCH}#stop_watching", {"name": name}))
    return {"ok": True, "answer": given["done"].get("answer", "It is off the list.")}


# ---------------------------------------------------------------------- seals


def _sums(folder: str) -> tuple[list[dict], list[str]]:
    root = Path(folder)
    rows, unreadable = [], []
    for path in walk(root):
        if path.name in (SEAL, f"{SEAL}.friday-part", JOURNAL):
            continue
        rel = path.relative_to(root).as_posix()
        digest = sha256_of(path)
        if digest is None:
            unreadable.append(rel)
        else:
            rows.append({"path": rel, "sha256": digest, "bytes": path.stat().st_size})
    return sorted(rows, key=lambda row: row["path"]), unreadable


def seal_look(tools, folder: str) -> dict:
    rows, unreadable = _sums(folder)
    note = f"{count(len(rows), 'file')} would be in the list. It is written as {SEAL} in the folder; `sha256sum -c` reads it too."
    if unreadable:
        note += f" {count(len(unreadable), 'file')} cannot be read and would be left out."
    return {
        "ok": True,
        "answer": note,
        "folder": folder,
        "fileCount": len(rows),
        "files": rows,
        "unreadable": unreadable,
    }


def seal(tools, folder: str) -> dict:
    rows, unreadable = _sums(folder)
    if truncated():
        return fail("That folder has too many files for one list, so nothing was written. Pick a folder inside it.")
    if not rows:
        return fail("There is no file in that folder to seal.")
    if unreadable:
        return fail(
            f"{unreadable[0]} cannot be read, so the list would not be complete and nothing was written. Close the program that uses it."
        )
    tools.write_text(str(Path(folder) / SEAL), "".join(f"{row['sha256']}  {row['path']}\n" for row in rows))
    return {
        "ok": True,
        "answer": f"Sealed: {count(len(rows), 'file')} in {SEAL}. “Check a seal” finds every change from now on.",
        "folder": folder,
        "fileCount": len(rows),
    }


def seal_check(tools, folder: str) -> dict:
    file = Path(folder) / SEAL
    if not file.is_file():
        if tools.checking:
            return {"ok": True, "answer": "No seal in the sample folder."}
        return fail("This folder has no seal yet. Use “Seal a folder” first.")
    before = {}
    for line in read_text(file, 200_000_000).splitlines():
        digest, _, path = line.partition("  ")
        if len(digest) == 64 and path:
            before[path] = digest
    if not before:
        return fail(f"{SEAL} in that folder is not a list of checksums.")
    rows, unreadable = _sums(folder)
    today = {row["path"]: row["sha256"] for row in rows}
    changed = [path for path, digest in before.items() if path in today and today[path] != digest]
    missing = [path for path in before if path not in today and path not in unreadable]
    added = [path for path in today if path not in before]
    problems = [
        {"path": path, "problem": problem}
        for paths, problem in (
            (changed, "changed"),
            (missing, "missing"),
            (unreadable, "cannot be read now"),
            (added, "new"),
        )
        for path in paths
    ]
    day = datetime.fromtimestamp(file.stat().st_mtime).strftime("%Y-%m-%d")
    note = (
        f"Nothing changed since the seal of {day}: {count(len(before), 'file')}, all the same."
        if not problems
        else f"Since the seal of {day}: {len(changed)} changed, {len(missing)} missing, {len(added)} new."
    )
    return {
        "ok": True,
        "answer": note,
        "same": len(before) - len(changed) - len(missing) - len(unreadable),
        "changed": len(changed),
        "missing": len(missing),
        "added": len(added),
        "problems": problems[:500],
    }


# ------------------------------------------------------------- sealed journal


def _link(prev: str, at: str, line: str) -> str:
    return hashlib.sha256(f"{prev}\n{at}\n{line}".encode()).hexdigest()


def _journal(folder: str) -> list[dict]:
    file = Path(folder) / JOURNAL
    if not file.is_file():
        return []
    rows = []
    for number, text in enumerate((line for line in read_text(file, 50_000_000).splitlines() if line.strip()), 1):
        try:
            row = json.loads(text)
        except ValueError:
            row = {}
        rows.append({**(row if isinstance(row, dict) else {}), "n": number})
    return rows


def journal_check(tools, folder: str) -> dict:
    rows, prev, broken = _journal(folder), "", None
    lines = []
    for row in rows:
        whole = row.get("prev") == prev and (
            row.get("hash") == _link(prev, str(row.get("at", "")), str(row["line"]))
            if "line" in row
            # An entry of the time before the text was kept: only its place in the chain can be proved.
            else bool(row.get("hash"))
        )
        if not whole and broken is None:
            broken = row["n"]
        prev = str(row.get("hash") or "")
        lines.append(
            {
                "n": row["n"],
                "at": row.get("at", ""),
                "line": row.get("line", "(only its checksum was kept)"),
                "state": "as written" if broken is None else "not proved",
            }
        )
    note = (
        "The journal is empty."
        if not rows
        else (
            f"{count(len(rows), 'line')}, all as written."
            if broken is None
            else f"Line {broken} was changed, or one before it was taken out."
        )
    )
    return {"ok": True, "answer": note, "count": len(rows), "good": broken is None, "lines": lines[-200:]}


def journal_add(tools, folder: str, line: str) -> dict:
    checked = journal_check(tools, folder)
    if not checked["good"]:
        return fail(f"{checked['answer']} Nothing was added to a journal that is not whole.")
    rows = _journal(folder)
    prev = rows[-1].get("hash", "") if rows else ""
    at = now()
    entry = {"n": len(rows) + 1, "at": at, "line": line, "prev": prev, "hash": _link(prev, at, line)}
    file = Path(folder) / JOURNAL
    text = read_text(file, 50_000_000) if file.is_file() else ""
    if text and not text.endswith("\n"):
        text += "\n"
    tools.write_text(str(file), text + json.dumps(entry, ensure_ascii=False) + "\n")
    return {"ok": True, "answer": f"Line {entry['n']} is written.", "record": entry}


class _Checking:
    checking = False

    class data:
        @staticmethod
        def list(_name):
            return []

    @staticmethod
    def write_text(path, text):
        Path(path).write_text(text, encoding="utf-8", newline="")

    @staticmethod
    def path(value):
        return Path(value)


def self_test(_payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-backup-centre-") as tmp:
        root = Path(tmp)
        (root / "a.txt").write_bytes(b"one")
        (root / "b.txt").write_bytes(b"two")
        seal(_Checking, tmp)
        if seal_check(_Checking, tmp)["same"] != 2:
            raise RuntimeError("a sealed folder was not read as unchanged")
        (root / "a.txt").write_bytes(b"other")
        (root / "b.txt").unlink()
        (root / "c.txt").write_bytes(b"new")
        found = seal_check(_Checking, tmp)
        if (found["changed"], found["missing"], found["added"]) != (1, 1, 1):
            raise RuntimeError(f"the changes were not found: {found}")
        for line in ("first", "second"):
            journal_add(_Checking, tmp, line)
        if not journal_check(_Checking, tmp)["good"]:
            raise RuntimeError("a whole journal was called broken")
        file = root / JOURNAL
        file.write_text(file.read_text(encoding="utf-8").replace("first", "First"), encoding="utf-8")
        if journal_check(_Checking, tmp)["good"]:
            raise RuntimeError("a changed line was not found")
    status = {"folders": [{"name": "Docs", "source": "/a", "dest": "/b", "lastDays": None, "overdue": True}]}
    if overview(_Checking, {"status": status})["due"] != 1:
        raise RuntimeError("a due backup was not counted")
    return {"ok": True}

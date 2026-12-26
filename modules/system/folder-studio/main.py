"""Folder Studio: one folder in full. The code only reads; files go to the Recycle Bin and names change through FRIDAY's tools."""

from __future__ import annotations

import os
import re
import stat
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

from friday_kit import SKIP_DIRS, file_bytes, sha256_of, truncated, walk

KINDS = {
    "Photos": "png jpg jpeg gif webp bmp svg ico heic tif tiff raw cr2 nef psd",
    "Videos": "mp4 mkv webm avi mov wmv m4v 3gp",
    "Music and sound": "mp3 wav flac ogg m4a aac opus wma",
    "Documents": "pdf doc docx xls xlsx csv txt md rtf odt ods ppt pptx odp epub",
    "Archives": "zip rar 7z tar gz tgz bz2 xz iso friday",
    "Programs": "exe msi msix apk dll jar deb",
    "Code": "py ts tsx js jsx cjs mjs go rs c h cpp java kt html css json yml yaml toml xml sql sh ps1 bat ipynb",
    "AI models": "gguf safetensors onnx pt bin",
}
KIND_OF = {ending: kind for kind, endings in KINDS.items() for ending in endings.split()}
WANTED = {
    "photos": {"Photos"},
    "videos and music": {"Videos", "Music and sound"},
    "documents": {"Documents"},
    "archives": {"Archives"},
}
TEXT = set("py ts tsx js jsx json md txt yml yaml toml css html csv cjs mjs xml ini ps1 bat sh".split())
MARKS = ((b"\xef\xbb\xbf", "UTF-8 mark"), (b"\xff\xfe", "UTF-16 mark"), (b"\xfe\xff", "UTF-16 mark"))
MAX_RECYCLE = 200


def _rel(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def _day(seconds: float) -> str:
    return datetime.fromtimestamp(seconds).strftime("%Y-%m-%d")


def _ending(path: Path) -> str:
    return path.suffix.lower().lstrip(".")


def size_text(value: float) -> str:
    units = ("B", "KB", "MB", "GB", "TB")
    size, unit = float(value), 0
    while abs(size) >= 1024 and unit < len(units) - 1:
        size, unit = size / 1024, unit + 1
    return f"{size:.1f}".removesuffix(".0") + f" {units[unit]}"


def count(number: int, word: str) -> str:
    return f"{number} {word if number == 1 else word + ('es' if word.endswith(('s', 'x')) else 's')}"


def _files(root: Path):
    """(path, stat) of every file; one that disappears while we look is left out."""
    for path in walk(root):
        try:
            yield path, path.stat()
        except OSError:
            continue


def _folders(root: Path):
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(name for name in dirs if name not in SKIP_DIRS)
        yield Path(base), dirs, files


def _links(root: Path) -> list[Path]:
    found = []
    for base, dirs, files in _folders(root):
        found += [base / name for name in (*dirs, *files) if (base / name).is_symlink()]
    return found


def _empty(root: Path) -> list[Path]:
    return [base for base, dirs, files in _folders(root) if not dirs and not files and base != root]


def _partly(note: str) -> str:
    return f"{note} The folder is larger than one look can hold, so this is not all of it." if truncated() else note


def scan(tools, folder: str, top: int = 15) -> dict:
    root = Path(folder)
    total = files = folders = 0
    kinds: dict[str, dict] = {}
    types: dict[str, dict] = {}
    dirs: dict[str, dict] = {}
    largest: list[dict] = []
    for path, facts in _files(root):
        size = facts.st_size
        files += 1
        total += size
        ending = _ending(path)
        for table, name in ((kinds, KIND_OF.get(ending, "Other")), (types, f".{ending}" if ending else "(none)")):
            row = table.setdefault(name, {"files": 0, "bytes": 0})
            row["files"] += 1
            row["bytes"] += size
        # A folder counts everything below it, so the biggest ones really are where the space is.
        parts = path.relative_to(root).parts[:-1]
        for depth in range(1, min(len(parts), 3) + 1):
            row = dirs.setdefault("/".join(parts[:depth]), {"files": 0, "bytes": 0})
            row["files"] += 1
            row["bytes"] += size
        largest.append({"path": path.relative_to(root).as_posix(), "bytes": size, "changed": _day(facts.st_mtime)})
        if len(largest) > 4 * top + 400:
            largest = sorted(largest, key=lambda row: -row["bytes"])[:top]
    folders = sum(len(names) for _base, names, _files_here in _folders(root))
    empty = _empty(root)
    broken = [link for link in _links(root) if not link.exists()]

    def ranked(table: dict, name: str) -> list[dict]:
        rows = [{name: key, **row} for key, row in table.items()]
        return sorted(rows, key=lambda row: (-row["bytes"], -row["files"], row[name]))

    before = [row for row in tools.data.list("scans") if row.get("folder") == str(root)]
    last = before[-1] if before else None
    grown = total - last["bytes"] if last and not truncated() else None
    if not truncated() and not tools.checking:
        tools.data.add(
            "scans",
            {"folder": str(root), "bytes": total, "files": files, "at": datetime.now().isoformat(timespec="seconds")},
        )
    rows = ranked(kinds, "kind")
    note = f"{root.name or root}: {count(files, 'file')}, {size_text(total)}."
    if rows and total:
        note += f" Most of it is {rows[0]['kind'].lower()} ({round(100 * rows[0]['bytes'] / total)}%)."
    if grown:
        note += f" That is {size_text(abs(grown))} {'more' if grown > 0 else 'less'} than on {last['at'][:10]}."
    return {
        "ok": True,
        "answer": _partly(note),
        "folder": str(root),
        "bytes": total,
        "files": files,
        "folders": folders,
        "grown": grown,
        "emptyCount": len(empty),
        "brokenCount": len(broken),
        "kinds": rows,
        "types": [
            {**row, "percent": round(100 * row["bytes"] / total, 1) if total else 0} for row in ranked(types, "type")
        ][:40],
        "topDirs": ranked(dirs, "dir")[:top],
        "largest": sorted(largest, key=lambda row: (-row["bytes"], row["path"]))[:top],
    }


def _doubles(root: Path, min_kb: int) -> list[dict]:
    """Groups of files with the same bytes. Only files of the same size are read."""
    sizes: dict[int, list[tuple[Path, float]]] = {}
    for path, facts in _files(root):
        # A second name of the same file on the disk (a hard link) takes no space of its own.
        if facts.st_size >= max(1, min_kb * 1024) and not path.is_symlink():
            sizes.setdefault(facts.st_size, []).append((path, facts.st_mtime))
    groups = []
    for size, rows in sizes.items():
        if len(rows) < 2:
            continue
        same: dict[str, list[tuple[Path, float]]] = {}
        for path, changed in rows:
            digest = sha256_of(path)
            if digest:
                same.setdefault(digest, []).append((path, changed))
        for files in same.values():
            if len(files) > 1:
                files.sort(key=lambda row: (row[1], len(str(row[0])), str(row[0])))
                groups.append({"size": size, "files": [path for path, _changed in files]})
    return sorted(groups, key=lambda one: -one["size"] * (len(one["files"]) - 1))


def duplicates(tools, folder: str, minKB: int = 1) -> dict:
    root = Path(folder)
    groups = _doubles(root, minKB)
    extra = sum(len(one["files"]) - 1 for one in groups)
    wasted = sum(one["size"] * (len(one["files"]) - 1) for one in groups)
    note = (
        f"{count(len(groups), 'file')} {'is' if len(groups) == 1 else 'are'} there more than once. "
        f"{count(extra, 'extra copy').replace('copys', 'copies')} {'takes' if extra == 1 else 'take'} {size_text(wasted)}. "
        "The oldest one of each group would stay."
        if groups
        else f"No file in {root.name or root} is there twice."
    )
    return {
        "ok": True,
        "answer": _partly(note),
        "folder": str(root),
        "groupCount": len(groups),
        "extraCount": extra,
        "wasted": wasted,
        "groups": [
            {
                "keep": _rel(one["files"][0], root),
                "copies": len(one["files"]),
                "extra": [_rel(path, root) for path in one["files"][1:]],
                "wasted": one["size"] * (len(one["files"]) - 1),
            }
            for one in groups[:300]
        ],
    }


def _recycle(paths: list[str], given: dict | None, done: str) -> dict:
    if not given:
        return {
            "ok": True,
            "calls": [{"as": "bin", "tool": "tools/filesystem/disk-analyzer#recycle", "args": {"paths": paths}}],
        }
    note = given["bin"].get("answer") or f"{done} They are in the Recycle Bin; Folder Studio cannot empty it."
    return {"ok": True, "answer": note, "paths": paths}


def clear_doubles(tools, folder: str, minKB: int = 1, given: dict | None = None) -> dict:
    paths = [str(path) for one in _doubles(Path(folder), minKB) for path in one["files"][1:]] if not given else []
    if not given and not paths:
        return {"ok": True, "answer": "No doubles are left; nothing was moved."}
    if given:
        left = sum(len(one["files"]) - 1 for one in _doubles(Path(folder), minKB))
        note = given["bin"].get("answer") or "The extra copies are in the Recycle Bin."
        return {"ok": True, "answer": note + (f" {left} more are left for the next time." if left else "")}
    return _recycle(paths[:MAX_RECYCLE], None, "")


def find(tools, folder: str, kind: str = "largest", days: int = 365, minMB: float = 0, limit: int = 100) -> dict:
    root = Path(folder)
    rows: list[dict] = []

    def add(path: Path, facts=None, note: str = "") -> None:
        row = {"path": _rel(path, root), "note": note}
        if facts is not None:
            row |= {"bytes": facts.st_size, "changed": _day(facts.st_mtime), "at": facts.st_mtime}
        rows.append(row)

    if kind == "empty folders":
        for path in _empty(root):
            add(path, note="empty")
    elif kind in ("links", "broken links"):
        for path in _links(root):
            if kind == "links" or not path.exists():
                try:
                    target = os.readlink(path)
                except OSError:
                    target = "?"
                add(path, note=f"leads to {target}" + ("" if path.exists() else ", which is not there"))
    elif kind == "open rights" and os.name == "nt":
        return {
            "ok": False,
            "unsupported": True,
            "error": "Windows has no “everyone may write” mark on a file; its rights are in Properties, Security.",
        }
    else:
        old = (datetime.now() - timedelta(days=days)).timestamp()
        for path, facts in _files(root):
            name = path.name.lower()
            ending = _ending(path)
            if kind in WANTED:
                wanted, note = KIND_OF.get(ending) in WANTED[kind], f".{ending}"
            elif kind == "old":
                wanted, note = (
                    facts.st_mtime < old,
                    f"not changed for {int((datetime.now().timestamp() - facts.st_mtime) / 86400)} days",
                )
            elif kind == "backup copies":
                wanted = (
                    name.endswith((".bak", ".old", "~", ".orig"))
                    or ".bak." in name
                    or name.startswith("copy of ")
                    or bool(re.search(r" - copy(?: \(\d+\))?(?:\.|$)", name))
                )
                note = "backup copy"
            elif kind == "unfinished downloads":
                wanted, note = ending in ("crdownload", "part", "partial", "download", "tmp"), "not complete"
            elif kind == "local AI models":
                wanted, note = (
                    ending in ("gguf", "safetensors", "onnx"),
                    "with a settings file" if path.with_suffix(".json").is_file() else "",
                )
            elif kind == "open rights":
                mode = facts.st_mode
                wanted = bool(mode & (stat.S_IWOTH | stat.S_ISUID))
                note = "everyone may change it" if mode & stat.S_IWOTH else "runs with its owner's rights"
            else:
                wanted, note = kind == "recent" or facts.st_size >= minMB * 1024 * 1024, ""
            if wanted:
                add(path, facts, note)
    if kind in ("recent",):
        rows.sort(key=lambda row: -row["at"])
    elif kind == "old":
        rows.sort(key=lambda row: row["at"])
    else:
        rows.sort(key=lambda row: (-row.get("bytes", 0), row["path"]))
    size = sum(row.get("bytes", 0) for row in rows)
    for row in rows:
        row.pop("at", None)
    note = f"{len(rows)} found ({kind})" + (f", {size_text(size)} in all" if size else "") + "."
    if kind == "recent":
        note = "The files that changed last."
    if len(rows) > limit:
        note += f" The first {limit} are shown."
    return {
        "ok": True,
        "answer": _partly(note),
        "folder": str(root),
        "kind": kind,
        "count": len(rows),
        "bytes": size,
        "found": rows[:limit],
    }


def _weigh(path: Path) -> int:
    if path.is_dir() and not path.is_symlink():
        return sum(facts.st_size for _path, facts in _files(path))
    return path.stat().st_size


def _named(tools, paths: list[str]) -> tuple[list[dict], list[str]]:
    items, missing = [], []
    for value in dict.fromkeys(one.strip().strip('"') for one in paths if one.strip()):
        path = tools.path(value)
        try:
            items.append({"path": str(path), "kind": "folder" if path.is_dir() else "file", "bytes": _weigh(path)})
        except OSError as error:
            if isinstance(error, PermissionError) and not error.errno:
                raise
            missing.append(value)
    return items, missing


def recycle_look(tools, paths: list[str]) -> dict:
    items, missing = _named(tools, paths)
    if not items:
        return {"ok": False, "error": f"None of them is there: {', '.join(missing[:5]) or 'nothing was named'}."}
    note = f"{len(items)} would go to the Recycle Bin and free {size_text(sum(row['bytes'] for row in items))}."
    if missing:
        note += f" Not there: {', '.join(missing[:5])}."
    return {"ok": True, "answer": note, "items": items, "missing": missing}


def recycle(tools, paths: list[str], given: dict | None = None) -> dict:
    items, missing = ([], []) if given else _named(tools, paths)
    if not given and not items:
        return {"ok": False, "error": f"None of them is there: {', '.join(missing[:5]) or 'nothing was named'}."}
    return _recycle([row["path"] for row in items], given, "Moved.")


def _rule(folder: str, change: str, ext: str = "", **words: str) -> tuple[str, dict]:
    """The rename tool's action for a change said in plain words, with its parameters."""
    only = {"folder": folder, **({"types": [ext.strip().lstrip(".*").lower()]} if ext.strip(" .*") else {})}
    if change == "clean up names":
        return "clean_names", only
    if change == "small letters":
        return "change_case", {**only, "style": "lower"}
    if change == "date first":
        return "date_prefix", only
    if change == "number them":
        if not words["text"].strip():
            raise ValueError("Say the new name, like Goa for Goa-01, Goa-02.")
        return "number", {**only, "text": words["text"].strip(), "position": "replace"}
    if change == "find and replace":
        if not words["find"]:
            raise ValueError("Say which words to find in the names.")
        return "replace", {**only, "find": words["find"], "replace": words["replace"]}
    if not (words["prefix"] or words["suffix"]):
        raise ValueError("Say the text that goes before or after the names.")
    safe = [words["prefix"].replace("$", "$$"), words["suffix"].replace("$", "$$")]
    return "replace", {**only, "find": "^(.*)$", "replace": f"{safe[0]}$1{safe[1]}", "regex": True, "scope": "name"}


def rename_look(
    tools, folder: str, change: str, prefix="", suffix="", find="", replace="", text="", ext="", given=None
) -> dict:
    try:
        rule, args = _rule(folder, change, ext, prefix=prefix, suffix=suffix, find=find, replace=replace, text=text)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    if not given:
        return {
            "ok": True,
            "calls": [{"as": "names", "tool": "tools/filesystem/bulk-rename#preview", "args": {**args, "rule": rule}}],
        }
    names = given["names"]
    return {
        "ok": True,
        "answer": names.get("answer", ""),
        "changes": names.get("changes", []),
        "problems": names.get("problems", []),
    }


def rename(
    tools, folder: str, change: str, prefix="", suffix="", find="", replace="", text="", ext="", given=None
) -> dict:
    try:
        rule, args = _rule(folder, change, ext, prefix=prefix, suffix=suffix, find=find, replace=replace, text=text)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    if not given:
        return {"ok": True, "calls": [{"as": "names", "tool": f"tools/filesystem/bulk-rename#{rule}", "args": args}]}
    return {
        "ok": True,
        "answer": given["names"].get("answer") or "The names are changed.",
        "count": given["names"].get("count"),
    }


def undo_names(tools, given=None) -> dict:
    if not given:
        return {"ok": True, "calls": [{"as": "names", "tool": "tools/filesystem/bulk-rename#undo_last", "args": {}}]}
    return {"ok": True, "answer": given["names"].get("answer") or "The old names are back."}


def _line_ends(raw: bytes) -> str:
    crlf = raw.count(b"\r\n")
    rest = raw.replace(b"\r\n", b"")
    kinds = [name for name, count in (("CRLF", crlf), ("LF", rest.count(b"\n")), ("CR", rest.count(b"\r"))) if count]
    return " and ".join(kinds)


def text_check(tools, folder: str) -> dict:
    root = Path(folder)
    problems, scripts, ends = [], [], {}
    counts = {"checked": 0, "invalidCount": 0, "mixedCount": 0, "markCount": 0}
    for path in walk(root):
        ending = _ending(path)
        head = file_bytes(path, 200)
        if head is None:
            continue
        if head.startswith(b"#!"):
            scripts.append(
                {"path": _rel(path, root), "line": head.split(b"\n", 1)[0].decode("utf-8", "replace").strip()}
            )
        if ending not in TEXT:
            continue
        raw = file_bytes(path, 20_000_000)
        if raw is None:
            continue
        counts["checked"] += 1
        where = _rel(path, root)
        mark = next((label for start, label in MARKS if raw.startswith(start)), "")
        if mark:
            counts["markCount"] += 1
            problems.append({"path": where, "problem": f"starts with a {mark}"})
        if not mark.startswith("UTF-16"):
            try:
                raw.decode("utf-8")
            except UnicodeDecodeError as error:
                counts["invalidCount"] += 1
                line = raw.count(b"\n", 0, error.start) + 1
                problems.append({"path": where, "problem": f"is no proper UTF-8 (line {line})"})
            kind = _line_ends(raw)
            ends[kind or "none"] = ends.get(kind or "none", 0) + 1
            if " and " in kind:
                counts["mixedCount"] += 1
                problems.append({"path": where, "problem": f"mixes line ends ({kind})"})
    note = f"{count(counts['checked'], 'text file')} read. " + (
        f"{count(len(problems), 'thing')} to look at." if problems else "All are in order."
    )
    return {
        "ok": True,
        "answer": _partly(note),
        "folder": str(root),
        **counts,
        "lineEnds": ends,
        "problems": problems[:300],
        "scripts": scripts[:100],
    }


class _Checking:
    checking = True

    class data:
        @staticmethod
        def list(_name):
            return []


def self_test(_payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-folder-studio-") as tmp:
        root = Path(tmp)
        (root / "a").mkdir()
        (root / "empty").mkdir()
        (root / "one.txt").write_bytes(b"x" * 3000)
        (root / "a" / "two.txt").write_bytes(b"x" * 3000)
        (root / "a" / "mixed.md").write_bytes(b"one\r\ntwo\n")
        seen = scan(_Checking, tmp)
        doubles = duplicates(_Checking, tmp)
        if (seen["bytes"], seen["files"], seen["emptyCount"]) != (6009, 3, 1) or seen["topDirs"][0]["bytes"] != 3009:
            raise RuntimeError(f"the sizes are wrong: {seen}")
        if (doubles["extraCount"], doubles["wasted"]) != (1, 3000):
            raise RuntimeError(f"the doubles are wrong: {doubles}")
        if text_check(_Checking, tmp)["mixedCount"] != 1 or len(find(_Checking, tmp, "empty folders")["found"]) != 1:
            raise RuntimeError("a file or folder was missed")
    return {"ok": True}

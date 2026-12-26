"""Data Workbench: opens a data file and says what is in it. It only reads; saving goes through FRIDAY's own tools."""

from __future__ import annotations

import configparser
import csv
import difflib
import io
import json
import re
import sqlite3
import tarfile
import tempfile
import tomllib
import zipfile
from datetime import datetime
from email import message_from_bytes, policy
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

from friday_kit import read_text, walk

EXCEL = (".xlsx", ".xlsm", ".xls", ".ods")
SQLITE = (".sqlite", ".sqlite3", ".db", ".db3")
SECRET = re.compile(r"pass(?:word|wd|code)?$|secret|token|api[_-]?key|private[_-]?key|credential", re.I)
MAX_BYTES = 60_000_000
MAX_ROWS = 200_000
SHEET_ROWS = 5000


class Unreadable(ValueError):
    """The file is not what its name says; the message is the sentence the owner reads."""


def fail(error: object) -> dict:
    return {"ok": False, "error": str(error)}


def count(number: int, word: str) -> str:
    return f"{number:,} {word}{'' if number == 1 else 's'}"


def row(name: object, value: object = "", note: object = "") -> dict:
    return {
        "name": str(name)[:300],
        "value": value if isinstance(value, (int, float)) else str(value)[:300],
        "note": str(note)[:300],
    }


# -------------------------------------------------------------------- tables


def number_of(value: object) -> float | None:
    """The number in a cell: 1,20,000 and ₹450.50 count, a date, a phone number with a plus or a code does not."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace("₹", "").replace("Rs.", "").strip()
    negative = text.startswith("(") and text.endswith(")")
    text = text.strip("()").strip()
    if not re.fullmatch(r"-?(?:\d+|\d{1,3}(?:,\d{2,3})+)(?:\.\d+)?(?:[eE][+-]?\d+)?|-?\.\d+", text):
        return None
    return -float(text.replace(",", "")) if negative else float(text.replace(",", ""))


DATES = (
    "%Y-%m-%d",
    "%d/%m/%Y",
    "%d-%m-%Y",
    "%d.%m.%Y",
    "%d/%m/%y",
    "%d-%m-%y",
    "%d %b %Y",
    "%d-%b-%Y",
    "%Y/%m/%d",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M:%S",
)


def date_of(value: object) -> datetime | None:
    text = str(value or "").strip()[:19]
    if not re.match(r"^\d{1,4}[-/. ]", text):
        return None
    for form in DATES:
        try:
            return datetime.strptime(text, form)
        except ValueError:
            continue
    return None


def blank(value: object) -> bool:
    return value is None or str(value).strip() == ""


def delimiter_of(text: str) -> str:
    """The mark that splits the first lines into the same number of cells, and into the most of them."""
    lines = [line for line in text.splitlines()[:30] if line.strip()][:20]
    best, best_score = ",", 0.0
    for mark in (",", ";", "\t", "|"):
        widths = [len(cells) for cells in csv.reader(lines, delimiter=mark)]
        if widths and max(widths) > 1:
            usual = max(set(widths), key=widths.count)
            score = (usual - 1) * widths.count(usual) / len(widths)
            if usual > 1 and score > best_score:
                best, best_score = mark, score
    return best


def _names(header: list) -> list[str]:
    names: list[str] = []
    for index, cell in enumerate(header, 1):
        name = " ".join(str(cell if cell is not None else "").split()).replace(".", "·") or f"Column {index}"
        while name in names:
            name += " (2)"
        names.append(name)
    return names


def _csv(text: str, tab: bool = False) -> dict:
    mark = "\t" if tab else delimiter_of(text)
    try:
        lines = [
            cells for cells in csv.reader(io.StringIO(text), delimiter=mark) if any(not blank(cell) for cell in cells)
        ]
    except csv.Error as error:
        raise Unreadable(f"This CSV cannot be read: {error}.") from error
    if not lines:
        raise Unreadable("The file is empty.")
    names = _names(lines[0])
    odd = [number for number, cells in enumerate(lines[1:], 2) if len(cells) != len(names)]
    width = max(len(names), max(len(cells) for cells in lines))
    names += [f"Column {index}" for index in range(len(names) + 1, width + 1)]
    return {
        "columns": names,
        "rows": [cells + [""] * (width - len(cells)) for cells in lines[1 : MAX_ROWS + 1]],
        "total": len(lines) - 1,
        "uneven": odd,
        "mark": {"\t": "tab"}.get(mark, mark),
    }


def _records(items: list) -> dict:
    names: list[str] = []
    for item in items[:2000]:
        for key in item if isinstance(item, dict) else ["value"]:
            if key not in names:
                names.append(key)
    rows = [
        [item.get(name) if isinstance(item, dict) else item if name == "value" else None for name in names]
        for item in items[:MAX_ROWS]
    ]
    return {"columns": _names(names), "rows": rows, "total": len(items)}


def _json_lines(text: str) -> tuple[list, list[dict]]:
    items, odd = [], []
    for number, line in enumerate(text.splitlines(), 1):
        if line.strip():
            try:
                items.append(json.loads(line))
            except ValueError as error:
                odd.append({"where": f"line {number}", "problem": f"is no JSON: {error}"})
    return items, odd


def _sqlite(path: Path, table: str) -> dict:
    base = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        tables = [
            name
            for (name,) in base.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY 1"
            )
        ]
        if not tables:
            raise Unreadable("This database has no table yet.")
        name = (
            next((one for one in tables if one.lower() == table.strip().lower()), None) if table.strip() else tables[0]
        )
        if not name:
            raise Unreadable(f"There is no table “{table}”. There are: {', '.join(tables[:20])}.")

        def quoted(one: str) -> str:
            return '"' + one.replace('"', '""') + '"'

        outline = [
            row(
                one,
                base.execute(f"SELECT COUNT(*) FROM {quoted(one)}").fetchone()[0],
                ", ".join(f"{col[1]} {col[2]}".strip() for col in base.execute(f"PRAGMA table_info({quoted(one)})")),
            )
            for one in tables
        ]
        found = base.execute(f"SELECT * FROM {quoted(name)} LIMIT {MAX_ROWS}")
        names = [one[0] for one in found.description]
        rows = [
            [
                "(hidden)"
                if SECRET.search(key) and value is not None
                else value
                if not isinstance(value, bytes)
                else f"{len(value)} bytes"
                for key, value in zip(names, cells, strict=True)
            ]
            for cells in found
        ]
        return {
            "columns": _names(names),
            "rows": rows,
            "total": next(one["value"] for one in outline if one["name"] == name),
            "outline": outline,
            "sheet": name,
        }
    except sqlite3.DatabaseError as error:
        raise Unreadable(f"This is no SQLite database that can be read: {error}.") from error
    finally:
        base.close()


def _load(path: Path, sheet: str, given: dict | None) -> dict:
    """The table in a file: `{kind, columns, rows, total}`, or `calls` when FRIDAY's Excel reader has to open it."""
    ending = path.suffix.lower()
    if ending in EXCEL:
        if not given:
            return {
                "calls": [
                    {
                        "as": "sheet",
                        "tool": "tools/documents/spreadsheets#read",
                        "args": {"path": str(path), "limit": SHEET_ROWS, **({"sheet": sheet} if sheet else {})},
                    }
                ]
            }
        read = given["sheet"]
        return {
            "kind": "Excel",
            "sheet": read.get("sheet"),
            "columns": _names(read.get("columns", [])),
            "rows": read.get("rows", []),
            "total": read.get("totalRows", len(read.get("rows", []))),
        }
    if path.stat().st_size > MAX_BYTES:
        raise Unreadable("The file is larger than 60 MB. Load it into a database first, then ask in SQL.")
    with open(path, "rb") as opened:
        head = opened.read(16)
    if ending in SQLITE or head.startswith(b"SQLite format 3"):
        return {"kind": "SQLite", **_sqlite(path, sheet)}
    text = read_text(path, MAX_BYTES)
    if ending in (".ndjson", ".jsonl"):
        items, odd = _json_lines(text)
        return {"kind": "JSON lines", **_records(items), "problems": odd}
    if ending == ".json":
        try:
            value = json.loads(text)
        except ValueError as error:
            items, odd = _json_lines(text)
            if len(items) > 1 and not odd:
                return {"kind": "JSON lines", **_records(items)}
            raise Unreadable(f"This JSON is broken: {error}.") from error
        if isinstance(value, list) and value and any(isinstance(item, dict) for item in value):
            return {"kind": "JSON list", **_records(value)}
        raise LookupError
    if ending in (".csv", ".tsv", ".tab") or (
        ending in (".txt", ".dat") and delimiter_of(text) in text and _looks_like_table(text)
    ):
        return {"kind": "TSV" if ending in (".tsv", ".tab") else "CSV", **_csv(text, ending in (".tsv", ".tab"))}
    raise LookupError


def _looks_like_table(text: str) -> bool:
    lines = [line for line in text.splitlines()[:20] if line.strip()]
    mark = delimiter_of(text)
    return len(lines) > 2 and all(line.count(mark) == lines[0].count(mark) >= 1 for line in lines)


def _kind(values: list) -> str:
    filled = [value for value in values if not blank(value)]
    if not filled:
        return "empty"
    kinds = {"number": number_of, "date": date_of}
    for name, read in kinds.items():
        fits = sum(1 for value in filled if read(value) is not None)
        if fits == len(filled):
            return name
        if fits >= 0.7 * len(filled):
            return f"{name}, with {len(filled) - fits} other"
    if all(str(value).strip().lower() in ("true", "false", "yes", "no", "0", "1") for value in filled):
        return "yes or no"
    return "text"


def _plain(value: float) -> float | int:
    value = round(value, 6)
    return int(value) if value == int(value) else value


def _describe(table: dict) -> tuple[list[dict], list[dict]]:
    columns, odd = [], []
    for index, name in enumerate(table["columns"]):
        values = [cells[index] if index < len(cells) else None for cells in table["rows"]]
        filled = [value for value in values if not blank(value)]
        kind = _kind(values)
        one = {
            "name": name,
            "type": kind,
            "blank": len(values) - len(filled),
            "different": len({str(value).strip() for value in filled}),
        }
        if kind.startswith("number"):
            numbers = [number for value in filled if (number := number_of(value)) is not None]
            one |= {"smallest": _plain(min(numbers)), "largest": _plain(max(numbers)), "sum": _plain(sum(numbers))}
            ranked = sorted(numbers)
            low, high = ranked[len(ranked) // 4], ranked[(3 * len(ranked)) // 4]
            far = [
                number
                for number in numbers
                if high > low and (number > high + 3 * (high - low) or number < low - 3 * (high - low))
            ]
            if len(numbers) >= 8 and far:
                odd.append(
                    {
                        "where": name,
                        "problem": f"{count(len(far), 'value')} far away from the others, like {_plain(max(far, key=abs)):,}",
                    }
                )
        elif kind.startswith("date"):
            days = [day for value in filled if (day := date_of(value))]
            one |= {"smallest": min(days).strftime("%Y-%m-%d"), "largest": max(days).strftime("%Y-%m-%d")}
        else:
            spaced = sum(1 for value in filled if isinstance(value, str) and value != value.strip())
            if spaced:
                odd.append({"where": name, "problem": f"{count(spaced, 'value')} with a space before or after"})
        if "other" in kind:
            read = number_of if kind.startswith("number") else date_of
            at = next(line for line, value in enumerate(values, 2) if not blank(value) and read(value) is None)
            odd.append(
                {"where": f"{name}, row {at}", "problem": f"“{str(values[at - 2])[:60]}” is no {kind.split(',')[0]}"}
            )
        one["sample"] = (
            "(hidden)"
            if SECRET.search(name)
            else ", ".join(dict.fromkeys(str(value).strip()[:40] for value in filled[:40]))[:120]
        )
        columns.append(one)
    for line in table.get("uneven", [])[:20]:
        odd.append({"where": f"line {line}", "problem": "has another number of cells than the head"})
    return columns, odd + table.get("problems", [])


def _shown(table: dict, rows: list[list], limit: int) -> list[dict]:
    return [
        {
            name: ("(hidden)" if SECRET.search(name) and not blank(value) else value)
            for name, value in zip(table["columns"], cells, strict=False)
        }
        for cells in rows[:limit]
    ]


# ------------------------------------------------------------- other files


def _tree(value: object, prefix: str = "", deep: int = 0) -> list[dict]:
    if isinstance(value, dict) and deep < 6:
        rows = []
        for key, inner in value.items():
            name = f"{prefix}.{key}" if prefix else str(key)
            if isinstance(inner, (dict, list)):
                rows.append(row(name, f"{len(inner)} {'inside' if isinstance(inner, dict) else 'in the list'}"))
                rows += _tree(inner, name, deep + 1)
            else:
                rows.append(row(name, "(hidden)" if SECRET.search(str(key)) else "nothing" if inner is None else inner))
        return rows
    if isinstance(value, list) and value and isinstance(value[0], (dict, list)):
        return _tree(value[0], f"{prefix}[]", deep + 1)
    return []


def _yaml(text: str) -> list[dict]:
    rows = []
    for line in text.splitlines():
        match = re.match(r"^([^\s#:-][^:]*):(?:\s+(.*))?$", line)
        if match:
            key = match.group(1).strip("\"' ")
            rows.append(
                row(key, "(hidden)" if SECRET.search(key) and match.group(2) else (match.group(2) or "").strip("\"' "))
            )
    return rows


def _ini(text: str) -> list[dict]:
    config = configparser.ConfigParser(interpolation=None, strict=False, allow_no_value=True)
    try:
        config.read_string(text if re.search(r"^\s*\[", text, re.M) else f"[settings]\n{text}")
    except configparser.Error as error:
        raise Unreadable(f"This settings file is broken: {str(error).splitlines()[0]}") from error
    return [
        row(key, "(hidden)" if SECRET.search(key) else config[section][key] or "", section)
        for section in config.sections()
        for key in config[section]
    ]


def _xml(text: str) -> list[dict]:
    if re.search(r"<!(?:DOCTYPE|ENTITY)", text, re.I) and re.search(r"<!ENTITY", text, re.I):
        raise Unreadable(
            "This XML defines entities of its own, which can blow up when it is read, so it was not opened."
        )
    try:
        top = ElementTree.fromstring(text)
    except ElementTree.ParseError as error:
        raise Unreadable(f"This XML is broken: {error}.") from error
    tags: dict[str, int] = {}
    for element in top.iter():
        name = str(element.tag).split("}")[-1]
        tags[name] = tags.get(name, 0) + 1
    title = next(
        (element.text.strip() for element in top.iter() if str(element.tag).split("}")[-1] == "title" and element.text),
        "",
    )
    return ([row("title", title)] if title else []) + [
        row(name, number, "times") for name, number in sorted(tags.items(), key=lambda one: -one[1])
    ]


class _Headings(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[dict] = []
        self.tag = ""
        self.words: list[str] = []

    def handle_starttag(self, tag, attrs):
        if re.fullmatch(r"h[1-6]|title", tag):
            self.tag, self.words = tag, []
        elif tag == "a" and dict(attrs).get("href", "").startswith(("http://", "https://")):
            self.rows.append(row(dict(attrs)["href"], "link"))

    def handle_endtag(self, tag):
        if tag == self.tag:
            if text := " ".join("".join(self.words).split()):
                self.rows.append(row(text, "title" if tag == "title" else f"heading {tag[1]}"))
            self.tag = ""

    def handle_data(self, data):
        if self.tag:
            self.words.append(data)


def _html(text: str) -> list[dict]:
    parser = _Headings()
    parser.feed(text)
    return sorted(parser.rows, key=lambda one: one["value"] == "link")


def _markdown(text: str) -> list[dict]:
    rows, links, fenced = [], [], False
    for line in text.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        if fenced:
            continue
        head = re.match(r"^(#{1,6})\s+(.*?)\s*#*$", line)
        if head and head.group(2):
            rows.append(
                row(
                    head.group(2),
                    f"heading {len(head.group(1))}",
                    "#" + re.sub(r"\s+", "-", re.sub(r"[^\w\s-]", "", head.group(2).lower()).strip()),
                )
            )
        links += [
            row(url, "link" if re.match(r"https?:", url, re.I) else "file", name)
            for name, url in re.findall(r"(?<!!)\[([^\]]+)\]\(([^)\s]+)[^)]*\)", line)
        ]
    return rows + links


def _calendar(text: str) -> list[dict]:
    rows, event = [], None
    for line in re.sub(r"\r?\n[ \t]", "", text).splitlines():
        if line == "BEGIN:VEVENT":
            event = {}
        elif line == "END:VEVENT" and event is not None:
            at = re.match(r"^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?", event.get("DTSTART", ""))
            when = f"{at[1]}-{at[2]}-{at[3]}" + (f" {at[4]}:{at[5]}" if at[4] else "") if at else ""
            rows.append(row(event.get("SUMMARY", "(no title)"), when, event.get("LOCATION", "")))
            event = None
        elif event is not None and ":" in line:
            key, _, value = line.partition(":")
            event[key.split(";")[0].upper()] = re.sub(r"\\([,;\\])", r"\1", value).replace("\\n", " ")
    return sorted(rows, key=lambda one: one["value"])


def _mail(raw: bytes) -> list[dict]:
    message = message_from_bytes(raw, policy=policy.default)
    rows = [
        row(key, message.get(key)) for key in ("From", "To", "Cc", "Subject", "Date", "Message-ID") if message.get(key)
    ]
    if not rows:
        raise Unreadable("This is no mail that can be read.")
    body = message.get_body(preferencelist=("plain", "html"))
    text = " ".join(re.sub(r"<[^>]+>", " ", body.get_content()).split()) if body else ""
    rows += [
        row("Attached", part.get_filename() or "file", f"{len(part.get_payload(decode=True) or b'')} bytes")
        for part in message.iter_attachments()
    ]
    return [*rows, row("Text", text[:300])]


LEVELS = (
    ("errors", re.compile(r"\b(error|fatal|critical|exception)\b", re.I)),
    ("warnings", re.compile(r"\bwarn(?:ing)?\b", re.I)),
    ("information", re.compile(r"\binfo(?:rmation)?\b", re.I)),
)


def _log(text: str) -> list[dict]:
    lines = [line for line in text.splitlines() if line.strip()]
    counts, last = {name: 0 for name, _ in LEVELS}, []
    for number, line in enumerate(lines, 1):
        name = next((name for name, pattern in LEVELS if pattern.search(line)), None)
        if name:
            counts[name] += 1
        if name == "errors":
            last.append(row(line.strip(), f"line {number}", "error"))
    return [row("lines", len(lines)), *(row(name, number) for name, number in counts.items()), *last[-20:]]


def _archive(path: Path) -> list[dict] | None:
    try:
        if zipfile.is_zipfile(path):
            with zipfile.ZipFile(path) as opened:
                return [
                    row(one.filename, "folder" if one.is_dir() else one.file_size, "" if one.is_dir() else "bytes")
                    for one in opened.infolist()
                ]
        if tarfile.is_tarfile(path):
            with tarfile.open(path) as opened:
                return [
                    row(
                        one.name,
                        "folder" if one.isdir() else one.size,
                        "link" if one.issym() else "" if one.isdir() else "bytes",
                    )
                    for one in opened.getmembers()
                ]
    except (zipfile.BadZipFile, tarfile.TarError, OSError, EOFError) as error:
        raise Unreadable(f"This archive is damaged: {error}.") from error
    return None


def _outline(path: Path) -> tuple[str, list[dict]]:
    ending = path.suffix.lower()
    if ending in (".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".docx", ".pptx", ".jar", ".apk", ".epub"):
        rows = _archive(path)
        if rows is None:
            raise Unreadable("This archive cannot be opened: it is damaged, or of a kind FRIDAY does not read.")
        return "Archive", rows
    if ending == ".eml":
        with open(path, "rb") as opened:
            return "Mail", _mail(opened.read(MAX_BYTES))
    text = read_text(path, MAX_BYTES)
    if "\0" in text[:4000]:
        raise Unreadable(f"A {ending or 'file of this kind'} is no data file FRIDAY can open here.")
    if ending == ".json":
        value = json.loads(text)
        rows = _tree(value)
        return "JSON", rows or [row("value", json.dumps(value, ensure_ascii=False))]
    if ending == ".toml":
        try:
            return "TOML", _tree(tomllib.loads(text))
        except tomllib.TOMLDecodeError as error:
            raise Unreadable(f"This TOML is broken: {error}.") from error
    readers = {
        "YAML": ((".yaml", ".yml"), _yaml),
        "Settings": ((".ini", ".cfg", ".conf", ".properties"), _ini),
        "XML": ((".xml", ".svg", ".rss", ".opml", ".kml", ".gpx", ".plist"), _xml),
        "Web page": ((".html", ".htm"), _html),
        "Markdown": ((".md", ".markdown"), _markdown),
        "Calendar": ((".ics",), _calendar),
        "Log": ((".log",), _log),
    }
    for kind, (endings, read) in readers.items():
        if ending in endings:
            return kind, read(text)
    if ending in (".txt", "") and LEVELS[0][1].search(text) and len(text.splitlines()) > 20:
        return "Log", _log(text)
    lines = text.splitlines()
    return "Text", [
        row("lines", len(lines)),
        row("words", len(text.split())),
        row("letters", len(text)),
        *(row(line.strip(), f"line {number}") for number, line in enumerate(lines[:20], 1) if line.strip()),
    ]


# ------------------------------------------------------------------- actions


def _remember(tools, path: Path, kind: str, rows: int | None) -> None:
    if not tools.checking:
        tools.data.put(
            "files",
            {
                "path": str(path),
                "name": path.name,
                "kind": kind,
                "at": datetime.now().isoformat(timespec="seconds"),
                **({"rows": rows} if rows is not None else {}),
            },
        )


def open_file(tools, path: str, sheet: str = "", sample: int = 20, given: dict | None = None) -> dict:
    file = Path(path)
    base = {"ok": True, "path": path, "bytes": file.stat().st_size}
    try:
        try:
            table = _load(file, sheet, given)
        except LookupError:
            kind, rows = _outline(file)
            _remember(tools, file, kind, None)
            return {
                **base,
                "kind": kind,
                "answer": f"{file.name} ({kind if kind.isupper() else kind.lower()}): {count(len(rows), 'thing')} in it.",
                "outline": rows[:500],
                "columns": [],
                "odd": [],
                "sample": [],
            }
    except Unreadable as error:
        return fail(error)
    if "calls" in table:
        return {"ok": True, "calls": table["calls"]}
    columns, odd = _describe(table)
    keys = [json.dumps(cells, default=str) for cells in table["rows"]]
    doubles = len(keys) - len(set(keys))
    _remember(tools, file, table["kind"], table["total"])
    blanks = [one for one in columns if one["blank"]]
    note = f"{file.name}: {count(table['total'], 'row')} and {count(len(columns), 'column')} ({', '.join(one['name'] for one in columns[:8])}{'…' if len(columns) > 8 else ''})."
    if doubles:
        note += f" {count(doubles, 'row')} {'is' if doubles == 1 else 'are'} there twice."
    if blanks:
        note += f" Blank cells in {', '.join(one['name'] for one in blanks[:5])}."
    if odd:
        note += f" {count(len(odd), 'thing')} to look at."
    if len(table["rows"]) < table["total"]:
        note += f" The columns were read from the first {len(table['rows']):,} rows."
    return {
        **base,
        "kind": table["kind"],
        "sheet": table.get("sheet"),
        "delimiter": table.get("mark"),
        "answer": note,
        "rowCount": table["total"],
        "columnCount": len(columns),
        "doubles": doubles,
        "columns": columns,
        "odd": odd[:100],
        "outline": table.get("outline", []),
        "sample": _shown(table, table["rows"], sample),
    }


def _table(path: str, sheet: str, given: dict | None) -> dict:
    try:
        return _load(Path(path), sheet, given)
    except LookupError as error:
        raise Unreadable(f"{Path(path).name} holds no table. Open it to see its outline.") from error


def _column(table: dict, name: str) -> int:
    wanted = " ".join(name.split()).lower().replace(".", "·")
    names = [one.lower() for one in table["columns"]]
    hits = [index for index, one in enumerate(names) if one == wanted] or [
        index for index, one in enumerate(names) if wanted and wanted in one
    ]
    if len(hits) == 1:
        return hits[0]
    raise Unreadable(
        f"There is no column “{name}”. There are: {', '.join(table['columns'][:20])}."
        if not hits
        else f"“{name}” fits several columns: {', '.join(table['columns'][index] for index in hits)}. Which one?"
    )


def _partly(table: dict) -> str:
    return (
        ""
        if len(table["rows"]) >= table["total"]
        else f" Only the first {len(table['rows']):,} of {table['total']:,} rows were read."
    )


def filter_rows(
    tools, path: str, column: str, value: str = "", sheet: str = "", limit: int = 100, given: dict | None = None, **more
) -> dict:
    test = more.get("is", "is")
    try:
        table = _table(path, sheet, given)
        if "calls" in table:
            return {"ok": True, "calls": table["calls"]}
        index = _column(table, column)
        wanted = str(value).strip()
        if test not in ("is blank", "is not blank") and not wanted:
            raise Unreadable("Say the value to compare with.")
        number = number_of(wanted)
        day = date_of(wanted)

        def fits(cell: object) -> bool:
            if test in ("is blank", "is not blank"):
                return blank(cell) == (test == "is blank")
            if test in ("more than", "less than"):
                pairs = ((number_of(cell), number), (date_of(cell), day))
                here, there = next(((a, b) for a, b in pairs if a is not None and b is not None), (None, None))
                return here is not None and (here > there if test == "more than" else here < there)
            text = str(cell if cell is not None else "").strip().lower()
            if test == "contains":
                return wanted.lower() in text
            same = text == wanted.lower() or (number is not None and number_of(cell) == number)
            return same if test == "is" else not same

        if test in ("more than", "less than") and number is None and day is None:
            raise Unreadable(f"“{wanted}” is no number and no date, so nothing can be {test} it.")
    except Unreadable as error:
        return fail(error)
    rows = [cells for cells in table["rows"] if fits(cells[index] if index < len(cells) else None)]
    said = f"{table['columns'][index]} {test}{f' {wanted}' if 'blank' not in test else ''}"
    return {
        "ok": True,
        "answer": f"{len(rows):,} of {count(len(table['rows']), 'row')}: {said}.{_partly(table)}",
        "count": len(rows),
        "sample": _shown(table, rows, limit),
    }


def _groups(table: dict, by: str, value: str, how: str) -> tuple[list[dict], str, int]:
    key = _column(table, by)
    amount = _column(table, value) if value.strip() else None
    if amount is None:
        how = "count"
    keys = [cells[key] if key < len(cells) else None for cells in table["rows"]]
    dates = _kind(keys).startswith("date")
    groups: dict[str, list[float]] = {}
    skipped = 0
    for cells, one in zip(table["rows"], keys, strict=True):
        day = date_of(one) if dates else None
        name = day.strftime("%Y-%m") if day else "(blank)" if blank(one) else " ".join(str(one).split())
        number = 1.0 if amount is None or how == "count" else number_of(cells[amount] if amount < len(cells) else None)
        if number is None:
            skipped += not blank(cells[amount] if amount < len(cells) else None)
            groups.setdefault(name, [])
            continue
        groups.setdefault(name, []).append(number)
    work = {"sum": sum, "count": len, "average": lambda all_: sum(all_) / len(all_), "smallest": min, "largest": max}[
        how
    ]
    rows = [
        {"group": name, "result": _plain(work(numbers)) if numbers else 0, "rows": len(numbers)}
        for name, numbers in groups.items()
    ]
    rows.sort(key=(lambda one: one["group"]) if dates else (lambda one: (-one["result"], one["group"])))
    title = (
        f"Rows by {table['columns'][key]}"
        if amount is None
        else f"{how.capitalize()} of {table['columns'][amount]} by {table['columns'][key]}{' and month' if dates else ''}"
    )
    return rows, title, skipped


def group(
    tools, path: str, by: str, value: str = "", how: str = "sum", sheet: str = "", given: dict | None = None
) -> dict:
    try:
        table = _table(path, sheet, given)
        if "calls" in table:
            return {"ok": True, "calls": table["calls"]}
        rows, title, skipped = _groups(table, by, value, how)
    except Unreadable as error:
        return fail(error)
    note = (
        f"{title}: "
        + "; ".join(f"{one['group']} {one['result']:,}" for one in rows[:5])
        + (f"; and {len(rows) - 5} more" if len(rows) > 5 else "")
        + "."
    )
    if skipped:
        note += f" {count(skipped, 'cell')} had no number and {'was' if skipped == 1 else 'were'} left out."
    return {
        "ok": True,
        "answer": note + _partly(table),
        "title": title,
        "groups": rows[:1000],
        "total": _plain(sum(one["result"] for one in rows)) if how in ("sum", "count") else None,
    }


def ask(tools, path: str, sql: str, name: str = "", given: dict | None = None) -> dict:
    ending = Path(path).suffix.lower()
    if not given:
        if ending in (".csv", ".tsv", ".txt"):
            source = re.search(r"\bfrom\s+([a-z_]\w*)", sql, re.IGNORECASE)
            if source and source[1].lower() != "t" and not re.match(r"\s*with\b", sql, re.IGNORECASE):
                return fail(f"The rows of a CSV file are the table t. Write “from t” instead of “from {source[1]}”.")
            return {
                "ok": True,
                "calls": [
                    {
                        "as": "found",
                        "tool": "tools/data/database#csv_query",
                        "args": {"csvPath": path, "sql": sql, "limit": 500},
                    }
                ],
            }
        if ending in EXCEL:
            return fail(
                "SQL works on SQLite and CSV files. For Excel use Group and Filter, or save the sheet as CSV first."
            )
        return {
            "ok": True,
            "calls": [
                {"as": "found", "tool": "tools/data/database#query", "args": {"path": path, "sql": sql, "limit": 500}}
            ],
        }
    found = given["found"]
    names = _names(found.get("columns", []))
    if name:
        tools.data.put("questions", {"name": name, "sql": sql, "path": path})
    rows = found.get("rows", [])
    return {
        "ok": True,
        "answer": f"{count(len(rows), 'row')}{', and more were cut off' if found.get('truncated') else ''}."
        + (f" Kept as “{name}”." if name else ""),
        "sample": _shown({"columns": names}, rows, 500),
    }


def compare(tools, left: str, right: str, context: int = 3) -> dict:
    a, b = Path(left), Path(right)
    tables = [None, None]
    if a.suffix.lower() == b.suffix.lower() and a.suffix.lower() in (".csv", ".tsv"):
        tables = [_csv(read_text(one, MAX_BYTES), a.suffix.lower() == ".tsv") for one in (a, b)]
    if all(tables):
        rows, counts = _compare_tables(*tables)
        note = (
            f"{a.name} and {b.name} hold the same rows."
            if not rows
            else f"From {a.name} to {b.name}: {count(counts['added'], 'row')} added, {counts['removed']} removed, {counts['changed']} changed."
        )
        return {"ok": True, "answer": note, "identical": not rows, **counts, "rows": rows[:500], "text": ""}
    texts = [read_text(one, MAX_BYTES) for one in (a, b)]
    if any("\0" in text[:4000] for text in texts):
        same = a.read_bytes() == b.read_bytes()
        return {
            "ok": True,
            "answer": "Both files are exactly the same."
            if same
            else "The files are different. They are no text, so the lines cannot be shown.",
            "identical": same,
            "rows": [],
            "text": "",
        }
    lines = [text.splitlines() for text in texts]
    diff = list(difflib.unified_diff(*lines, fromfile=a.name, tofile=b.name, lineterm="", n=context))
    added = sum(1 for line in diff[2:] if line.startswith("+"))
    removed = sum(1 for line in diff[2:] if line.startswith("-"))
    return {
        "ok": True,
        "answer": f"From {a.name} to {b.name}: {count(added, 'line')} added, {removed} removed."
        if diff
        else "Both files say the same.",
        "identical": not diff,
        "added": added,
        "removed": removed,
        "rows": [],
        "text": "\n".join(diff[:400]),
    }


def _compare_tables(old: dict, new: dict) -> tuple[list[dict], dict]:
    """Rows by the first column when it names each row once, else as whole rows."""
    first = [[str(cells[0]).strip() for cells in table["rows"]] for table in (old, new)]
    keyed = old["columns"][:1] == new["columns"][:1] and all(
        len(set(keys)) == len(keys) and all(keys) for keys in first
    )

    def said(cells: list) -> str:
        return ", ".join(str(cell) for cell in cells)

    rows, counts = [], {"added": 0, "removed": 0, "changed": 0}

    def note(state: str, text: str) -> None:
        counts[state] += 1
        rows.append({"state": state, "row": text})

    if keyed:
        before, after = (
            dict(zip(keys, table["rows"], strict=True)) for keys, table in zip(first, (old, new), strict=True)
        )
        for key, cells in before.items():
            if key not in after:
                note("removed", said(cells))
            elif [str(cell).strip() for cell in cells] != [str(cell).strip() for cell in after[key]]:
                parts = [
                    f"{name}: {a} → {b}"
                    for name, a, b in zip(new["columns"], cells, after[key], strict=False)
                    if str(a).strip() != str(b).strip()
                ]
                note("changed", f"{key}: {'; '.join(parts) or 'another number of cells'}")
        for key, cells in after.items():
            if key not in before:
                note("added", said(cells))
        return rows, counts
    left = [said(cells) for cells in old["rows"]]
    for text in (said(cells) for cells in new["rows"]):
        if text in left:
            left.remove(text)
        else:
            note("added", text)
    for text in left:
        note("removed", text)
    return rows, counts


LINK = re.compile(r"https?://[^\s)<>\]\"'`]+", re.I)
MAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b")
STYLE = re.compile(r"(?<![0-9A-Za-z_-])\.(-?[A-Za-z_][\w-]*)")
READ = {
    "links": set("md txt html htm csv eml json py ts js tsx jsx rst ics".split()),
    "mail addresses": set("md txt html htm csv eml vcf ics".split()),
    "style names": {"css"},
    "drawing titles": {"svg"},
    "settings files": {"json"},
}


def gather(tools, folder: str, what: str = "links") -> dict:
    root = Path(folder)
    found: dict[str, dict] = {}

    def add(name: str, where: str, note: str = "") -> None:
        one = found.setdefault(name, {"name": name, "file": where, "times": 0, "note": note})
        one["times"] += 1

    files = 0
    for path in walk(root):
        where = path.relative_to(root).as_posix()
        ending = path.suffix.lower().lstrip(".")
        if what == "host names":
            if path.name.lower() != "hosts":
                continue
        elif what == "prompt files":
            if "prompt" not in where.lower() or ending not in ("md", "txt", "json", "yaml", "yml", "prompt"):
                continue
        elif ending not in READ[what]:
            continue
        files += 1
        text = read_text(path)
        if what == "links":
            for link in LINK.findall(text):
                add(link.rstrip(".,;:!?*"), where)
        elif what == "mail addresses":
            for mail in MAIL.findall(text):
                add(mail.lower(), where)
        elif what == "style names":
            for name in STYLE.findall(re.sub(r"/\*[\s\S]*?\*/|url\([^)]*\)|\"[^\"]*\"|:\s*[^;{}]*;", " ", text)):
                add(name, where)
        elif what == "drawing titles":
            title = re.search(r"<title[^>]*>([\s\S]*?)</title>", text, re.I)
            add(where, where, " ".join(title.group(1).split()) if title else "no title")
        elif what == "prompt files":
            add(where, where, next((line.strip() for line in text.splitlines() if line.strip()), "")[:160])
        elif what == "host names":
            for line in text.splitlines():
                words = line.split("#")[0].split()
                for name in words[1:]:
                    add(name, where, words[0])
        else:
            try:
                value = json.loads(text)
            except ValueError:
                add(where, where, "is no JSON that can be read")
                continue
            keys = (
                [
                    f"{key}={value[key]}"
                    if not SECRET.search(key) and isinstance(value[key], (str, int, float))
                    else str(key)
                    for key in value
                ]
                if isinstance(value, dict)
                else []
            )
            add(where, where, ", ".join(keys)[:300])
    rows = sorted(found.values(), key=lambda one: (-one["times"], one["name"]))
    return {
        "ok": True,
        "answer": f"{len(rows)} found ({what}) in {count(files, 'file')}."
        + (" The first 500 are shown." if len(rows) > 500 else ""),
        "folder": folder,
        "what": what,
        "count": len(rows),
        "found": rows[:500],
    }


def _result(path: str, sheet: str, by: str, value: str, given: dict | None) -> dict:
    """The table to save: `{calls}`, or `{names, rows, title}`."""
    table = _table(path, sheet, given)
    if "calls" in table:
        return table
    if len(table["rows"]) < table["total"]:
        raise Unreadable(
            f"The table has {table['total']:,} rows and only {len(table['rows']):,} can be read at once, so nothing is saved that would look complete."
        )
    if not by.strip():
        return {"names": table["columns"], "rows": table["rows"], "title": Path(path).stem}
    rows, title, _skipped = _groups(table, by, value, "sum")
    return {
        "names": [by, title, "Rows"],
        "rows": [[one["group"], one["result"], one["rows"]] for one in rows],
        "title": title,
        "groups": rows,
    }


def _out(title: str, ending: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\s\x00-\x1f.]+', "-", title.lower()).strip("-")[:60] or "table"
    return f"exports/{name}-{datetime.now():%Y-%m-%d-%H%M%S}.{ending}"


def save_look(tools, path: str, sheet: str = "", by: str = "", value: str = "", given: dict | None = None) -> dict:
    try:
        made = _result(path, sheet, by, value, given)
    except Unreadable as error:
        return fail(error)
    if "calls" in made:
        return {"ok": True, "calls": made["calls"]}
    return {
        "ok": True,
        "answer": f"{count(len(made['rows']), 'row')} with the columns {', '.join(made['names'][:8])} would go into a new Excel file in exports.",
        "groups": made.get("groups", []),
    }


def save(tools, path: str, sheet: str = "", by: str = "", value: str = "", given: dict | None = None) -> dict:
    if given and "saved" in given:
        return {
            "ok": True,
            "answer": f"Saved as {given['saved'].get('file')} in the FRIDAY folder.",
            "file": given["saved"].get("file"),
        }
    try:
        made = _result(path, sheet, by, value, given)
    except Unreadable as error:
        return fail(error)
    if "calls" in made:
        return {"ok": True, "calls": made["calls"]}
    text = io.StringIO()
    writer = csv.writer(text, lineterminator="\n")
    writer.writerow(made["names"])
    writer.writerows(made["rows"])
    return {
        "ok": True,
        "calls": [
            {
                "as": "saved",
                "tool": "tools/documents/spreadsheets#from_csv",
                "args": {"csv": text.getvalue(), "out": _out(made["title"], "xlsx")},
            }
        ],
    }


def picture(
    tools, path: str, by: str, value: str = "", kind: str = "bar", sheet: str = "", given: dict | None = None
) -> dict:
    if given and "drawn" in given:
        file = given["drawn"].get("file") or given["drawn"].get("path") or given["drawn"].get("out")
        return {"ok": True, "answer": f"The chart is saved as {file}.", "file": file}
    try:
        table = _table(path, sheet, given)
        if "calls" in table:
            return {"ok": True, "calls": table["calls"]}
        rows, title, _skipped = _groups(table, by, value, "sum")
    except Unreadable as error:
        return fail(error)
    if not rows:
        return fail("There is nothing to draw.")
    shown = rows[:24]
    if len(rows) > 24 and kind != "line":
        shown.append({"group": "Other", "result": _plain(sum(one["result"] for one in rows[24:])), "rows": 0})
    data = {
        "labels": [one["group"][:40] for one in shown],
        "series": [{"name": title, "values": [one["result"] for one in shown]}],
    }
    return {
        "ok": True,
        "calls": [
            {
                "as": "drawn",
                "tool": "tools/data/charts#chart",
                "args": {"kind": kind, "data": data, "title": title, "out": _out(title, "svg")},
            }
        ],
    }


def _sorted(path: str) -> tuple[str, str]:
    text = read_text(path, 5_000_000)
    try:
        value = json.loads(text)
    except ValueError as error:
        raise Unreadable(f"This JSON is broken: {error}.") from error
    return text, json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def json_look(tools, path: str) -> dict:
    try:
        before, after = _sorted(path)
    except Unreadable as error:
        return fail(error)
    return {
        "ok": True,
        "answer": "It is in order already."
        if before.strip() == after.strip()
        else "The names would be put in order; no value changes.",
        "changed": before.strip() != after.strip(),
        "text": after[:20000],
    }


def json_save(tools, path: str, given: dict | None = None) -> dict:
    if given:
        return {"ok": True, "answer": f"{Path(path).name} is in order. The old version is kept as a backup."}
    try:
        before, after = _sorted(path)
    except Unreadable as error:
        return fail(error)
    if before.strip() == after.strip():
        return {"ok": True, "answer": "It is in order already; nothing was written."}
    try:
        inside = str(Path(path).relative_to(tools.workspace)).replace("\\", "/")
    except ValueError:
        return fail("FRIDAY writes a file only inside her own folder. Copy it there first.")
    return {
        "ok": True,
        "calls": [
            {"as": "written", "tool": "tools/filesystem/files#write", "args": {"path": inside, "content": after}}
        ],
    }


class _Checking:
    checking = True


def self_test(_payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-data-workbench-") as tmp:
        sales, other = Path(tmp, "sales.csv"), Path(tmp, "new.csv")
        sales.write_text("id;city;amount\n1;Pune;1,20,000\n2;Goa;50\n3;Pune;30\n", encoding="utf-8")
        other.write_text("id;city;amount\n1;Pune;1,20,000\n3;Pune;40\n4;Surat;1\n", encoding="utf-8")
        seen = open_file(_Checking, str(sales))
        if seen["columnCount"] != 3 or seen["columns"][2]["sum"] != 120080:
            raise RuntimeError(f"the table was read wrong: {seen}")
        rows = group(_Checking, str(sales), "city", "amount")["groups"]
        if [(one["group"], one["result"]) for one in rows] != [("Pune", 120030), ("Goa", 50)]:
            raise RuntimeError(f"the groups are wrong: {rows}")
        if filter_rows(_Checking, str(sales), "amount", "40", **{"is": "more than"})["count"] != 2:
            raise RuntimeError("the filter is wrong")
        found = compare(_Checking, str(sales), str(other))
        if (found["added"], found["removed"], found["changed"]) != (1, 1, 1):
            raise RuntimeError(f"the comparison is wrong: {found}")
    return {"ok": True}

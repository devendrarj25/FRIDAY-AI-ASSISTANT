"""FRIDAY · tools/data/database · SQLite and CSV helper.

Run by the desktop with the kernel's Python (``-I``): one JSON request on stdin, one JSON answer on stdout.
Paths arrive already checked against the granted folders. Standard library only.

Reads open the file with a ``file:...?mode=ro`` URI and ``PRAGMA query_only=ON``, so the connection itself
cannot write; an authorizer is a second layer that denies ATTACH, DETACH, load_extension and any PRAGMA that
sets a value. Python's ``execute`` runs one statement only. Writes (create, import_csv, execute) open the file
read-write; ``execute`` first copies the database with SQLite's online backup API and names the copy.
"""

from __future__ import annotations

import codecs
import csv
import json
import os
import re
import sqlite3
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

MAX_SAMPLE = 500
MAX_QUERY = 5000
MAX_CELL = 4000
CSV_MAX_ROWS = 200_000

DENY_ALWAYS = {sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH}
READ_CODES = {
    sqlite3.SQLITE_SELECT,
    sqlite3.SQLITE_READ,
    sqlite3.SQLITE_FUNCTION,
    sqlite3.SQLITE_PRAGMA,
    getattr(sqlite3, "SQLITE_RECURSIVE", 33),
}


def _authorizer(read_only: bool):
    def check(code: int, arg1: Any, arg2: Any, _db: Any, _trigger: Any) -> int:
        if code in DENY_ALWAYS:
            return sqlite3.SQLITE_DENY
        if code == sqlite3.SQLITE_FUNCTION and str(arg2 or "").lower() == "load_extension":
            return sqlite3.SQLITE_DENY
        if code == sqlite3.SQLITE_PRAGMA and arg2 is not None:
            # A PRAGMA with a value sets something; reading one (table_info, index_list ...) is fine.
            if str(arg1 or "").lower() not in {
                "table_info",
                "table_xinfo",
                "index_list",
                "index_info",
                "foreign_key_list",
            }:
                return sqlite3.SQLITE_DENY
        if read_only and code not in READ_CODES:
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    return check


def _uri(path: str) -> str:
    return Path(path).resolve().as_uri() + "?mode=ro"


def open_ro(path: str) -> sqlite3.Connection:
    if not os.path.isfile(path):
        raise ValueError(f"No database file at {path}.")
    con = sqlite3.connect(_uri(path), uri=True, timeout=5)
    con.execute("PRAGMA query_only=ON")
    con.set_authorizer(_authorizer(True))
    return con


def open_rw(path: str) -> sqlite3.Connection:
    con = sqlite3.connect(path, timeout=5)
    con.set_authorizer(_authorizer(False))
    return con


def one_statement(sql: str) -> str:
    text = str(sql or "").strip()
    if not text:
        raise ValueError("A SQL statement is required.")
    while text.endswith(";"):
        text = text[:-1].rstrip()
    if not sqlite3.complete_statement(text + "\n;"):
        raise ValueError("The SQL statement is not complete.")
    # Python's execute() also refuses a second statement; this gives the clearer message first.
    probe = re.sub(r"'(?:[^']|'')*'|\"(?:[^\"]|\"\")*\"|--[^\n]*|/\*.*?\*/", "", text, flags=re.S)
    if ";" in probe:
        raise ValueError("Run one statement at a time.")
    return text


def cell(value: Any) -> Any:
    if isinstance(value, (bytes, bytearray, memoryview)):
        return f"<blob {len(bytes(value))} bytes>"
    if isinstance(value, str) and len(value) > MAX_CELL:
        return value[:MAX_CELL] + "…"
    return value


def rows_of(cur: sqlite3.Cursor, limit: int) -> dict[str, Any]:
    columns = [d[0] for d in (cur.description or [])]
    rows = []
    more = False
    for row in cur:
        if len(rows) >= limit:
            more = True
            break
        rows.append([cell(v) for v in row])
    return {"columns": columns, "rows": rows, "count": len(rows), "truncated": more}


def qident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def user_tables(con: sqlite3.Connection) -> list[str]:
    cur = con.execute(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    return [r[0] for r in cur.fetchall()]


def need_table(con: sqlite3.Connection, table: str) -> str:
    names = user_tables(con)
    if table not in names:
        raise ValueError(f'No table "{table}". Tables: {", ".join(names) or "(none)"}.')
    return table


def op_tables(req: dict[str, Any]) -> dict[str, Any]:
    with open_ro(req["path"]) as con:
        out = []
        for row in con.execute(
            "SELECT name, type FROM sqlite_master"
            " WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ):
            # Identifiers come from sqlite_master and are quoted by qident; values are always bound.
            count = con.execute(f"SELECT COUNT(*) FROM {qident(row[0])}").fetchone()[0]  # noqa: S608
            out.append({"name": row[0], "type": row[1], "rows": count})
    return {"ok": True, "tables": out, "count": len(out)}


def op_schema(req: dict[str, Any]) -> dict[str, Any]:
    with open_ro(req["path"]) as con:
        names = [need_table(con, req["table"])] if req.get("table") else user_tables(con)
        out = []
        for name in names:
            cols = [
                {"name": c[1], "type": c[2], "notNull": bool(c[3]), "default": c[4], "primaryKey": bool(c[5])}
                for c in con.execute(f"PRAGMA table_info({qident(name)})")
            ]
            sql = con.execute("SELECT sql FROM sqlite_master WHERE name = ?", (name,)).fetchone()
            out.append({"table": name, "columns": cols, "sql": sql[0] if sql else None})
    return {"ok": True, "schema": out}


def op_sample(req: dict[str, Any]) -> dict[str, Any]:
    limit = max(1, min(MAX_SAMPLE, int(req.get("limit") or 20)))
    with open_ro(req["path"]) as con:
        table = need_table(con, req["table"])
        cur = con.execute(f"SELECT * FROM {qident(table)} LIMIT ?", (limit + 1,))  # noqa: S608 (quoted identifier)
        return {"ok": True, "table": table, **rows_of(cur, limit)}


def op_query(req: dict[str, Any]) -> dict[str, Any]:
    limit = max(1, min(MAX_QUERY, int(req.get("limit") or 200)))
    sql = one_statement(req["sql"])
    with open_ro(req["path"]) as con:
        cur = con.execute(sql)
        return {"ok": True, **rows_of(cur, limit)}


def op_explain(req: dict[str, Any]) -> dict[str, Any]:
    sql = one_statement(req["sql"])
    with open_ro(req["path"]) as con:
        plan = [{"id": r[0], "parent": r[1], "detail": r[3]} for r in con.execute("EXPLAIN QUERY PLAN " + sql)]
    return {"ok": True, "plan": plan, "answer": "\n".join(p["detail"] for p in plan)}


def csv_encoding(path: str) -> str:
    """UTF-8 (with or without a mark), UTF-16 with its mark, or the old Windows code page Excel's plain CSV uses."""
    with open(path, "rb") as handle:
        head = handle.read(2)
        if head in (b"\xff\xfe", b"\xfe\xff"):
            return "utf-16"
        handle.seek(0)
        decoder = codecs.getincrementaldecoder("utf-8")()
        try:
            while block := handle.read(1 << 20):
                decoder.decode(block)
            decoder.decode(b"", True)
        except UnicodeDecodeError:
            return "cp1252"
    return "utf-8-sig"


def read_csv(path: str) -> tuple[list[str], list[list[str]]]:
    if not os.path.isfile(path):
        raise ValueError(f"No CSV file at {path}.")
    with open(path, newline="", encoding=csv_encoding(path), errors="replace") as handle:
        sample = handle.read(65536)
        handle.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        reader = csv.reader(handle, dialect)
        header = next(reader, None)
        if not header:
            raise ValueError("The CSV file is empty.")
        rows = []
        for row in reader:
            if len(rows) >= CSV_MAX_ROWS:
                raise ValueError(f"The CSV file has more than {CSV_MAX_ROWS} rows.")
            rows.append(row)
    names: list[str] = []
    for i, raw in enumerate(header):
        name = re.sub(r"\s+", " ", str(raw).strip()) or f"column{i + 1}"
        base, n = name, 2
        while name in names:
            name, n = f"{base}_{n}", n + 1
        names.append(name)
    width = len(names)
    fixed = [(r + [""] * width)[:width] for r in rows]
    return names, fixed


_MONEY = re.compile(
    r"([-+]?)\s*(?:₹|\$|€|£|rs\.?|inr)?\s*([-+]?)(\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(\.\d+)?\s*(?:/-)?",
    re.IGNORECASE,
)


def money_value(text: str) -> Any:
    """A cell of a query over a CSV: "₹1,50,000", "2,500" and "(300)" count as numbers, so > and SUM are right."""
    value = guess_value(text)
    if not isinstance(value, str):
        return value
    t = value.strip()
    negative = t.startswith("(") and t.endswith(")")
    hit = _MONEY.fullmatch(t[1:-1].strip() if negative else t)
    if not hit or re.fullmatch(r"[-+]?\d+", t):
        return value
    number = float(hit[3].replace(",", "") + (hit[4] or ""))
    if negative or "-" in (hit[1], hit[2]):
        number = -number
    return int(number) if number.is_integer() else number


def guess_value(text: str) -> Any:
    t = text.strip()
    # A phone number, a PIN code or an account number keeps its leading zero or plus: it is not an amount.
    if re.fullmatch(r"\+\d+|[-+]?0\d+", t):
        return text
    if re.fullmatch(r"[-+]?\d{1,18}", t):
        return int(t)
    if re.fullmatch(r"[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?", t):
        try:
            return float(t)
        except ValueError:
            return text
    return text


Guess = Callable[[str], Any]


def load_table(
    con: sqlite3.Connection,
    table: str,
    names: list[str],
    rows: list[list[str]],
    create: bool,
    guess: Guess = guess_value,
) -> int:
    if create:
        con.execute(f"CREATE TABLE {qident(table)} ({', '.join(qident(n) for n in names)})")
    marks = ", ".join("?" for _ in names)
    cols = ", ".join(qident(n) for n in names)
    con.executemany(
        f"INSERT INTO {qident(table)} ({cols}) VALUES ({marks})",  # noqa: S608 (quoted identifiers, bound values)
        ([guess(v) for v in row] for row in rows),
    )
    return len(rows)


def op_csv_query(req: dict[str, Any]) -> dict[str, Any]:
    limit = max(1, min(MAX_QUERY, int(req.get("limit") or 200)))
    names, rows = read_csv(req["csvPath"])
    sql = one_statement(req["sql"])
    con = sqlite3.connect(":memory:")
    try:
        load_table(con, "t", names, rows, True, money_value)
        con.execute("PRAGMA query_only=ON")
        con.set_authorizer(_authorizer(True))
        cur = con.execute(sql)
        return {"ok": True, "table": "t", "columnsInCsv": names, **rows_of(cur, limit)}
    finally:
        con.close()


def op_export_csv(req: dict[str, Any]) -> dict[str, Any]:
    sql = one_statement(req["sql"])
    out = req["out"]
    tmp = out + ".part"
    count = 0
    with open_ro(req["path"]) as con:
        cur = con.execute(sql)
        columns = [d[0] for d in (cur.description or [])]
        with open(tmp, "w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(columns)
            for row in cur:
                writer.writerow(["" if v is None else cell(v) for v in row])
                count += 1
    os.replace(tmp, out)
    return {"ok": True, "out": out, "rows": count, "columns": columns}


def op_create(req: dict[str, Any]) -> dict[str, Any]:
    path = req["path"]
    if os.path.exists(path):
        raise ValueError(f"{path} already exists.")
    con = sqlite3.connect(path)
    try:
        con.execute("PRAGMA user_version = 0")
        con.commit()
    finally:
        con.close()
    return {"ok": True, "path": path, "created": True}


def op_import_csv(req: dict[str, Any]) -> dict[str, Any]:
    mode = req.get("mode") or "create"
    table = str(req["table"]).strip()
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_ ]{0,63}", table):
        raise ValueError("The table name may use letters, digits, spaces and _ (64 characters at most).")
    names, rows = read_csv(req["csvPath"])
    con = open_rw(req["dbPath"])
    try:
        exists = table in user_tables(con)
        if mode == "create" and exists:
            raise ValueError(f'Table "{table}" already exists. Use mode "append".')
        if mode == "append":
            if not exists:
                raise ValueError(f'No table "{table}" to append to. Use mode "create".')
            have = [c[1] for c in con.execute(f"PRAGMA table_info({qident(table)})")]
            missing = [n for n in names if n not in have]
            if missing:
                raise ValueError(f"The table has no column {', '.join(missing)}.")
        count = load_table(con, table, names, rows, mode == "create")
        con.commit()
    finally:
        con.close()
    return {"ok": True, "table": table, "rows": count, "columns": names, "mode": mode}


def op_execute(req: dict[str, Any]) -> dict[str, Any]:
    path = req["path"]
    if not os.path.isfile(path):
        raise ValueError(f"No database file at {path}.")
    sql = one_statement(req["sql"])
    backup = f"{path}.{time.strftime('%Y%m%d-%H%M%S')}.bak"
    n = 2
    while os.path.exists(backup):
        backup = f"{path}.{time.strftime('%Y%m%d-%H%M%S')}-{n}.bak"
        n += 1
    src = sqlite3.connect(_uri(path), uri=True)
    dst = sqlite3.connect(backup)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    con = open_rw(path)
    try:
        cur = con.execute(sql)
        result = rows_of(cur, 200) if cur.description else None
        changes = con.total_changes
        con.commit()
    finally:
        con.close()
    answer: dict[str, Any] = {
        "ok": True,
        "changes": changes,
        "backup": backup,
        "restore": f"To undo, close FRIDAY's use of the file and copy {backup} over {path}.",
    }
    if result:
        answer.update(result)
    return answer


OPS = {
    "tables": op_tables,
    "schema": op_schema,
    "sample": op_sample,
    "query": op_query,
    "explain": op_explain,
    "csv_query": op_csv_query,
    "export_csv": op_export_csv,
    "create": op_create,
    "import_csv": op_import_csv,
    "execute": op_execute,
}


def handle(req: dict[str, Any]) -> dict[str, Any]:
    op = OPS.get(str(req.get("op") or ""))
    if not op:
        return {"ok": False, "error": f"Unknown database operation {req.get('op')!r}."}
    try:
        return op(req)
    except (sqlite3.Error, ValueError, KeyError, OSError, csv.Error) as error:
        text = str(error)
        if "not authorized" in text or "authorization denied" in text:
            text = (
                "Refused: this statement is not allowed here (read-only, no ATTACH, no extensions, no PRAGMA writes)."
            )
        elif "readonly" in text or "read-only" in text:
            text = "Refused: the database is opened read-only. Use the execute action (it asks) to change it."
        return {"ok": False, "error": text}


def main() -> None:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        req = {}
    out = handle(req if isinstance(req, dict) else {})
    sys.stdout.write(json.dumps(out, default=str))


if __name__ == "__main__":
    main()

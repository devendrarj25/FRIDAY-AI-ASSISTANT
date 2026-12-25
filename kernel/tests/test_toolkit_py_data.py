"""The Database Explorer's fixed Python helper (`tools/data/database/py/sqlite_ro.py`).

The desktop runs it with the kernel's Python as `python -I <script>` (one JSON request on stdin, one JSON answer on
stdout). Reads open the file read-only through the connection itself (`mode=ro` and `query_only`), with an
authorizer as a second layer; a write statement copies the database first. Standard library only, so nothing skips.
"""

from __future__ import annotations

import importlib.util
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SQLITE_PY = REPO / "tools" / "data" / "database" / "py" / "sqlite_ro.py"


def _load(path: Path, name: str):
    # No bytecode cache is left inside the shipped toolkit folder.
    before = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.dont_write_bytecode = before


sqlite_ro = _load(SQLITE_PY, "friday_toolkit_sqlite_ro")


@pytest.fixture()
def shop(tmp_path: Path) -> Path:
    db = tmp_path / "shop.db"
    con = sqlite3.connect(db)
    con.executescript(
        "CREATE TABLE orders(id INTEGER PRIMARY KEY, status TEXT, total REAL);"
        "INSERT INTO orders(status, total) VALUES ('new', 10), ('done', 20.5), ('new', 4);"
    )
    con.commit()
    con.close()
    return db


def _count(db: Path) -> int:
    con = sqlite3.connect(db)
    try:
        return con.execute("SELECT COUNT(*) FROM orders").fetchone()[0]
    finally:
        con.close()


def test_reads_tables_schema_sample_and_query(shop: Path) -> None:
    tables = sqlite_ro.handle({"op": "tables", "path": str(shop)})
    assert tables == {"ok": True, "tables": [{"name": "orders", "type": "table", "rows": 3}], "count": 1}
    schema = sqlite_ro.handle({"op": "schema", "path": str(shop), "table": "orders"})
    assert [c["name"] for c in schema["schema"][0]["columns"]] == ["id", "status", "total"]
    sample = sqlite_ro.handle({"op": "sample", "path": str(shop), "table": "orders", "limit": 2})
    assert sample["count"] == 2 and sample["truncated"] is True
    query = sqlite_ro.handle(
        {"op": "query", "path": str(shop), "sql": "SELECT status, SUM(total) FROM orders GROUP BY status;"}
    )
    assert query["rows"] == [["done", 20.5], ["new", 14.0]]
    plan = sqlite_ro.handle({"op": "explain", "path": str(shop), "sql": "SELECT * FROM orders WHERE id = 2"})
    assert plan["ok"] and "orders" in plan["answer"]
    missing = sqlite_ro.handle({"op": "sample", "path": str(shop), "table": "nope"})
    assert missing["ok"] is False and "orders" in missing["error"]


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO orders(status) VALUES ('x')",
        "UPDATE orders SET total = 0",
        "DELETE FROM orders",
        "DROP TABLE orders",
        "CREATE TABLE t(x)",
        "PRAGMA query_only = OFF",
        "PRAGMA journal_mode = DELETE",
        "WITH x AS (SELECT 1) INSERT INTO orders(status) SELECT 'y' FROM x",
    ],
)
def test_the_read_only_connection_refuses_every_write(shop: Path, sql: str) -> None:
    result = sqlite_ro.handle({"op": "query", "path": str(shop), "sql": sql})
    assert result["ok"] is False, sql
    assert _count(shop) == 3


def test_attach_extensions_and_second_statements_are_refused(shop: Path, tmp_path: Path) -> None:
    other = tmp_path / "other.db"
    attach = sqlite_ro.handle({"op": "query", "path": str(shop), "sql": f"ATTACH '{other}' AS o"})
    assert attach["ok"] is False and "not allowed" in attach["error"]
    assert not other.exists()
    ext = sqlite_ro.handle({"op": "query", "path": str(shop), "sql": "SELECT load_extension('evil')"})
    assert ext["ok"] is False
    two = sqlite_ro.handle({"op": "query", "path": str(shop), "sql": "SELECT 1; DELETE FROM orders"})
    assert two == {"ok": False, "error": "Run one statement at a time."}
    # A semicolon inside a string is part of the one statement.
    quoted = sqlite_ro.handle({"op": "query", "path": str(shop), "sql": "SELECT 'a;b' AS v"})
    assert quoted["rows"] == [["a;b"]]
    # Even a write statement cannot attach another file.
    attach_rw = sqlite_ro.handle({"op": "execute", "path": str(shop), "sql": f"ATTACH '{other}' AS o"})
    assert attach_rw["ok"] is False and not other.exists()
    # VACUUM INTO writes a copy anywhere; it is refused read-only and under execute, with the clear message.
    for op in ("query", "execute"):
        vac = sqlite_ro.handle({"op": op, "path": str(shop), "sql": f"VACUUM INTO '{other}'"})
        assert vac["ok"] is False and "not allowed" in vac["error"]
        assert not other.exists()


def test_csv_query_reads_a_csv_as_table_t(tmp_path: Path) -> None:
    csv_file = tmp_path / "rows.csv"
    csv_file.write_text('\ufeffname;qty\nalpha;1\nbeta;5\n"gam;ma";3\n', encoding="utf-8")
    result = sqlite_ro.handle(
        {"op": "csv_query", "csvPath": str(csv_file), "sql": "SELECT name, qty * 2 FROM t WHERE qty > 2 ORDER BY qty"}
    )
    assert result["columnsInCsv"] == ["name", "qty"]
    assert result["rows"] == [["gam;ma", 6], ["beta", 10]]
    refused = sqlite_ro.handle({"op": "csv_query", "csvPath": str(csv_file), "sql": "DELETE FROM t"})
    assert refused["ok"] is False


def test_csv_cells_keep_codes_and_count_money(tmp_path: Path) -> None:
    csv_file = tmp_path / "people.csv"
    csv_file.write_text(
        'phone,pin,due\n09812345678,001234,"₹1,50,000"\n+919812345678,302001,"2,500"\n1,2,(300)\n', encoding="utf-8"
    )
    both = sqlite_ro.handle({"op": "csv_query", "csvPath": str(csv_file), "sql": "SELECT phone, pin FROM t LIMIT 2"})
    assert both["rows"] == [["09812345678", "001234"], ["+919812345678", 302001]]
    big = sqlite_ro.handle({"op": "csv_query", "csvPath": str(csv_file), "sql": "SELECT due FROM t WHERE due > 2000"})
    assert big["rows"] == [[150000], [2500]]
    # What goes into a database for good keeps its zeros, and its money as it was written.
    db = str(tmp_path / "people.db")
    done = sqlite_ro.handle(
        {"op": "import_csv", "csvPath": str(csv_file), "dbPath": db, "table": "people", "mode": "create"}
    )
    assert done["ok"] is True
    kept = sqlite_ro.handle({"op": "query", "path": db, "sql": "SELECT phone, pin, due FROM people LIMIT 1"})
    assert kept["rows"] == [["09812345678", "001234", "₹1,50,000"]]


def test_csv_in_the_encodings_windows_writes(tmp_path: Path) -> None:
    for name, raw in {
        "ansi.csv": "n,a\ncafé,1\n".encode("cp1252"),
        "wide.csv": "n,a\ncafé,1\n".encode("utf-16"),
    }.items():
        file = tmp_path / name
        file.write_bytes(raw)
        got = sqlite_ro.handle({"op": "csv_query", "csvPath": str(file), "sql": "SELECT n FROM t"})
        assert got["rows"] == [["café"]], name


def test_execute_backs_up_first_and_names_the_restore(shop: Path) -> None:
    result = sqlite_ro.handle({"op": "execute", "path": str(shop), "sql": "DELETE FROM orders WHERE status = 'new'"})
    assert result["ok"] is True and result["changes"] == 2
    backup = Path(result["backup"])
    assert backup.exists() and backup.name.startswith("shop.db.") and backup.suffix == ".bak"
    assert _count(shop) == 1
    assert _count(backup) == 3  # the copy was taken before the change
    assert str(backup) in result["restore"]
    second = sqlite_ro.handle({"op": "execute", "path": str(shop), "sql": "DELETE FROM orders"})
    assert Path(second["backup"]) != backup  # a later write never overwrites an earlier copy


def test_create_import_and_export(tmp_path: Path) -> None:
    db = tmp_path / "new.db"
    assert sqlite_ro.handle({"op": "create", "path": str(db)})["created"] is True
    assert sqlite_ro.handle({"op": "create", "path": str(db)})["ok"] is False
    csv_file = tmp_path / "items.csv"
    csv_file.write_text("name,qty,name\nalpha,1,x\nbeta,2.5,y\n", encoding="utf-8")
    imported = sqlite_ro.handle({"op": "import_csv", "csvPath": str(csv_file), "dbPath": str(db), "table": "items"})
    assert imported["rows"] == 2 and imported["columns"] == ["name", "qty", "name_2"]
    again = sqlite_ro.handle({"op": "import_csv", "csvPath": str(csv_file), "dbPath": str(db), "table": "items"})
    assert again["ok"] is False and "append" in again["error"]
    appended = sqlite_ro.handle(
        {"op": "import_csv", "csvPath": str(csv_file), "dbPath": str(db), "table": "items", "mode": "append"}
    )
    assert appended["rows"] == 2
    bad = sqlite_ro.handle(
        {"op": "import_csv", "csvPath": str(csv_file), "dbPath": str(db), "table": "x; DROP TABLE items"}
    )
    assert bad["ok"] is False
    out = tmp_path / "out.csv"
    exported = sqlite_ro.handle(
        {"op": "export_csv", "path": str(db), "sql": "SELECT name, qty FROM items ORDER BY qty", "out": str(out)}
    )
    assert exported["rows"] == 4
    assert out.read_text(encoding="utf-8").splitlines()[:2] == ["name,qty", "alpha,1"]


def test_runs_the_way_the_desktop_runs_it(shop: Path) -> None:
    done = subprocess.run(
        [sys.executable, "-I", str(SQLITE_PY)],
        input=json.dumps({"op": "query", "path": str(shop), "sql": "SELECT COUNT(*) AS n FROM orders"}),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    answer = json.loads(done.stdout.strip().splitlines()[-1])
    assert answer == {"ok": True, "columns": ["n"], "rows": [[3]], "count": 1, "truncated": False}
    unknown = subprocess.run(
        [sys.executable, "-I", str(SQLITE_PY)], input="{}", capture_output=True, text=True, timeout=60, check=False
    )
    assert json.loads(unknown.stdout)["ok"] is False

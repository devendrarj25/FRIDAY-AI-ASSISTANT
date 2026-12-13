"""Schema v2 of the SQLite memory store: a v1 file keeps every row when it gains the people, commitments and runbooks
tables, the step is idempotent, the three tables upsert, list and remove, and a removed person leaves no copy in a
rolling backup."""

import json
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import memory_store  # noqa: E402
from memory_store import MemoryStore  # noqa: E402

T0 = 1_700_000_000.0


def make_v1(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(memory_store._TABLES)
    conn.execute("INSERT INTO meta(key, value) VALUES ('schema_version', '1')")
    for n in range(3):
        body = json.dumps({"id": f"m{n}", "text": f"fact {n}"})
        conn.execute(
            "INSERT INTO memory_items(id, tier, title, text, body) VALUES (?, 'semantic', ?, ?, ?)",
            (f"m{n}", f"t{n}", f"fact {n}", body),
        )
    conn.commit()
    conn.close()


def test_v1_file_keeps_every_row_and_gains_the_tables(tmp_path):
    path = tmp_path / "memory" / "memory.sqlite3"
    path.parent.mkdir()
    make_v1(path)
    store = MemoryStore(path, tmp_path / "backup", clock=lambda: T0)
    status = store.status(check=True)
    assert status["schemaVersion"] == 2 and status["count"] == 3
    tables = {r[0] for r in store.conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"people", "commitments", "runbooks"} <= tables
    assert [r["id"] for r in store.export()["rows"]] == ["m0", "m1", "m2"]
    first = store._meta("v2_migrated_at")
    before = store.status(check=True)["bodyChecksum"]
    store.close()
    again = MemoryStore(path, tmp_path / "backup", clock=lambda: T0 + 99)
    assert again._meta("v2_migrated_at") == first
    assert again.status(check=True)["bodyChecksum"] == before and again.status()["count"] == 3
    again.close()


@pytest.fixture
def store(tmp_path):
    s = MemoryStore(tmp_path / "memory" / "memory.sqlite3", tmp_path / "backup", clock=lambda: T0)
    yield s
    s.close()


def test_people_round_trip_with_aliases(store):
    person = {"id": "p1", "name": "Rahul", "aliases": ["Rahul bhai", "RK"], "relation": "bhabhi", "updated_at": 5}
    assert store.v2_upsert("people", [person])["count"] == 1
    got = store.v2_list("people")["rows"][0]
    assert got["name"] == "Rahul" and got["aliases"] == ["Rahul bhai", "RK"] and got["sensitivity"] == "normal"
    store.v2_upsert("people", [{**person, "role": "family"}])
    assert store.v2_list("people")["total"] == 1 and store.v2_list("people")["rows"][0]["role"] == "family"


def test_commitments_status_filter_and_validation(store):
    rows = [
        {"id": "c1", "text": "Rahul ko call", "due_at": 10, "expires_at": 99, "status": "open", "updated_at": 1},
        {"id": "c2", "text": "old", "status": "done", "closed_at": 7, "updated_at": 2},
    ]
    store.v2_upsert("commitments", rows)
    assert [r["id"] for r in store.v2_list("commitments", status="open")["rows"]] == ["c1"]
    with pytest.raises(ValueError):
        store.v2_upsert("commitments", [{"id": "c3", "text": "x", "status": "weird"}])
    with pytest.raises(ValueError):
        store.v2_upsert("commitments", [{"id": "c3", "text": ""}])
    with pytest.raises(ValueError):
        store.v2_upsert("nope", [])


def test_runbooks_keyed_by_app(store):
    store.v2_upsert("runbooks", [{"app_id": "notepad", "steps": ["open", "type"], "fail_count": 1}])
    store.v2_upsert("runbooks", [{"app_id": "notepad", "steps": ["open", "type", "save"], "fail_count": 0}])
    out = store.v2_list("runbooks")
    assert out["total"] == 1 and out["rows"][0]["steps"] == ["open", "type", "save"]


def test_remove_reaches_the_backups(store, tmp_path):
    store.v2_upsert("people", [{"id": "p1", "name": "Rahul"}, {"id": "p2", "name": "Sita"}])
    backup = store.backup()
    assert backup["ok"]
    out = store.v2_remove("people", ["p1"])
    assert out["removed"] == 1 and out["count"] == 1
    for path in (tmp_path / "backup").glob("memory-*.sqlite3"):
        conn = sqlite3.connect(path)
        assert conn.execute("SELECT count(*) FROM people WHERE id = 'p1'").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM people WHERE id = 'p2'").fetchone()[0] == 1
        conn.close()

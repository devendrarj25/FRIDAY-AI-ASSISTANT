"""The SQLite memory store: idempotent schema, upsert, remove, FTS5 search in Devanagari, Roman and mixed text,
a forget that reaches the index, the tombstone and every rolling backup, damage set aside and rebuilt from a payload,
the degraded no-FTS mode, WAL checkpoint and backup rotation on an injected clock."""

import json
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from memory_store import KEEP_BACKUPS, MemoryStore  # noqa: E402

DAY = 86_400.0
T0 = 1_700_000_000.0


def row(item_id: str, title: str, text: str, **extra) -> dict:
    body = {
        "id": item_id,
        "tier": extra.pop("tier", "semantic"),
        "title": title,
        "text": text,
        "tags": extra.pop("tags", []),
        "source": "test",
        "confidence": 0.9,
        "createdAt": 1,
        "updatedAt": extra.pop("updatedAt", 2),
        "lastUsedAt": 3,
        "uses": 0,
        "pinned": False,
        **extra,
    }
    return {"id": item_id, "body": json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)}


@pytest.fixture
def store(tmp_path):
    clock = {"now": T0}
    made = MemoryStore(tmp_path / "memory" / "memory.sqlite3", tmp_path / "backup" / "memory", lambda: clock["now"])
    made.clock = clock  # type: ignore[attr-defined]
    yield made
    made.close()


def test_schema_create_is_idempotent(tmp_path):
    path = tmp_path / "memory" / "memory.sqlite3"
    first = MemoryStore(path, tmp_path / "b")
    first.upsert([row("a", "Alpha", "first fact")])
    first.close()
    second = MemoryStore(path, tmp_path / "b")
    assert second.status()["count"] == 1
    assert second.status()["schemaVersion"] == 2
    second.close()


def test_upsert_search_remove(store):
    store.upsert([row("a", "Coffee", "owner drinks black coffee"), row("b", "Tea", "no tea at night")])
    assert store.upsert([row("a", "Coffee", "owner drinks black coffee")])["count"] == 2
    hit = store.search("coffee")["results"]
    assert [entry["id"] for entry in hit] == ["a"]
    store.upsert([row("a", "Drink", "owner now drinks green tea", updatedAt=9)])
    assert store.search("coffee")["results"] == []
    assert [entry["id"] for entry in store.search("green")["results"]] == ["a"]
    assert store.remove(["a"])["removed"] == 1
    assert store.search("green")["results"] == []


def test_devanagari_roman_and_mixed_hits(store):
    store.upsert(
        [
            row("hi", "पसंद", "मुझे सुबह की चाय पसंद है"),
            row("en", "Route", "the quiet road to the office"),
            row("mix", "Hinglish", "kal meeting hai, मीटिंग का समय बदल गया"),
        ]
    )
    assert [e["id"] for e in store.search("चाय")["results"]] == ["hi"]
    assert [e["id"] for e in store.search("सुबह की चाय पसंद")["results"]][0] == "hi"
    assert [e["id"] for e in store.search("office")["results"]] == ["en"]
    assert {e["id"] for e in store.search("meeting मीटिंग")["results"]} == {"mix"}
    # A question with FTS punctuation and keywords stays plain text.
    assert store.search('"AND" NOT (office) *')["results"][0]["id"] == "en"


def test_filters(store):
    store.upsert(
        [
            row("a", "Plan", "ship the plan", tier="permanent", scope="owner"),
            row("b", "Plan old", "ship the plan", tier="episodic", scope="project", supersededAt=5),
            row("c", "Plan win", "ship the plan", tier="episodic", scope="project", validFrom=100, validUntil=200),
        ]
    )
    assert {e["id"] for e in store.search("plan", tier="episodic")["results"]} == {"b", "c"}
    assert {e["id"] for e in store.search("plan", scope="owner")["results"]} == {"a"}
    assert {e["id"] for e in store.search("plan", at=150)["results"]} == {"a", "c"}
    assert {e["id"] for e in store.search("plan", at=250)["results"]} == {"a"}


def test_forget_purges_row_index_and_every_backup(store):
    store.upsert([row("keep", "Keep", "stay"), row("gone", "Secret", "uniquetoken forget me")])
    for day in range(3):
        store.clock["now"] = T0 + day * DAY  # type: ignore[attr-defined]
        assert store.backup()["ok"]
    out = store.remove(["gone"], tombstone=True, fingerprints={"gone": "fp1:abc"})
    assert out["removed"] == 1
    assert all(count == 1 for count in out["backups"].values()) and len(out["backups"]) == 3
    assert store.search("uniquetoken")["results"] == []
    check = store.verify_absent(["gone"], ["fp1:abc"])
    assert check["absent"] and check["memory_items"] == 0 and check["fts_orphans"] == 0
    assert set(check["backups"].values()) == {0}
    assert check["tombstonesKept"] == 2
    # The bytes left the backup files too.
    for path in store._backup_files():
        assert b"uniquetoken" not in path.read_bytes()
    # Teaching the same id again lifts the tombstone.
    store.upsert([row("gone", "Back", "taught again")])
    assert store.status()["tombstones"] == 0


def test_forget_leaves_no_bytes_in_the_main_file(store):
    store.upsert([row("keep", "Keep", "stay"), row("gone", "Secret", "zebrafishtoken forget me")])
    assert store.remove(["gone"], tombstone=True, fingerprints={"gone": "fp1:abc"})["removed"] == 1
    # No manual checkpoint: the forget itself folds the write-ahead log, as it does in production.
    files = list(store.path.parent.glob("memory.sqlite3*"))
    assert files
    for path in files:
        assert b"zebrafishtoken" not in path.read_bytes()


def test_a_forget_leaves_the_words_in_no_wal_before_any_manual_checkpoint(store):
    store.upsert([row("keep", "Keep", "stay"), row("gone", "Secret", "quokkatoken forget me")])
    wal = Path(str(store.path) + "-wal")
    assert wal.exists() and b"quokkatoken" in wal.read_bytes()
    store.remove(["gone"], tombstone=True)
    assert b"quokkatoken" not in wal.read_bytes()
    assert store.verify_absent(["gone"])["wal"] == 0


def test_a_plain_remove_does_not_touch_the_corrupt_copies(store):
    aside = Path(str(store.path) + ".corrupt-20240101-000000")
    aside.write_bytes(b"old bytes gonetoken")
    store.upsert([row("gone", "Secret", "gonetoken")])
    store.remove(["gone"])
    assert aside.exists()


def test_a_forget_deletes_the_corrupt_copies_and_verify_absent_reads_them(store):
    store.upsert([row("keep", "Keep", "stay"), row("gone-item", "Secret", "pangolintoken forget me")])
    aside = Path(str(store.path) + ".corrupt-20240101-000000")
    aside.write_bytes(b"damaged pages ... gone-item ... pangolintoken")
    aside_wal = Path(str(aside) + "-wal")
    aside_wal.write_bytes(b"gone-item")
    seen = store.verify_absent(["gone-item"])
    assert seen["absent"] is False and seen["corrupt_copies"] == 2
    store.remove(["gone-item"], tombstone=True)
    assert not aside.exists() and not aside_wal.exists()
    after = store.verify_absent(["gone-item"])
    assert after["absent"] is True and after["corrupt_copies"] == 0 and after["wal"] == 0


def test_corrupt_file_is_set_aside_and_rebuilt_from_payload(tmp_path):
    path = tmp_path / "memory" / "memory.sqlite3"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"this is not a database at all" * 200)
    store = MemoryStore(path, tmp_path / "backup" / "memory", lambda: T0)
    health = store.status()["health"]
    assert health["state"] == "recreated"
    aside = Path(health["corruptPath"])
    assert aside.exists() and aside.read_bytes().startswith(b"this is not")
    assert store.status()["count"] == 0
    payload = [row(f"r{n}", f"T{n}", f"payload row {n}") for n in range(25)]
    out = store.rebuild(payload, from_json=True)
    assert out["count"] == 25
    assert store.status()["migratedFromJsonAt"] == int(T0 * 1000)
    assert store.search("payload", k=50)["results"] and len(store.search("payload", k=50)["results"]) == 25
    store.close()


def test_rebuild_round_trip_is_bit_identical_and_replaces(store):
    payload = [row(f"r{n:04d}", f"Title {n}", f"text {n} चाय", updatedAt=n + 1) for n in range(1700)]
    for start in range(0, len(payload), 500):
        store.upsert(payload[start : start + 500])
    first = store.status(check=True)
    out = store.rebuild(payload, from_json=True)
    assert (out["idChecksum"], out["bodyChecksum"]) == (first["idChecksum"], first["bodyChecksum"])
    exported: list[dict] = []
    while len(exported) < 1700:
        page = store.export(offset=len(exported), limit=500)
        exported += page["rows"]
    assert exported == sorted(payload, key=lambda r: r["id"])
    store.rebuild(payload[:10])
    assert store.status()["count"] == 10 and store.search("चाय", k=50)["results"].__len__() == 10


def test_no_fts_mode_is_degraded_but_searches(tmp_path, monkeypatch):
    monkeypatch.setattr(MemoryStore, "_probe_fts", lambda self: False)
    store = MemoryStore(tmp_path / "m" / "memory.sqlite3", tmp_path / "b", lambda: T0)
    store.upsert([row("a", "Chai", "सुबह की चाय"), row("b", "Road", "quiet road")])
    status = store.status()
    assert status["degraded"] and not status["fts"]
    found = store.search("चाय")
    assert found["degraded"] and [e["id"] for e in found["results"]] == ["a"]
    assert store.remove(["a"])["removed"] == 1 and store.search("चाय")["results"] == []
    store.close()


def test_wal_checkpoint_and_clean_mark(tmp_path):
    path = tmp_path / "memory" / "memory.sqlite3"
    store = MemoryStore(path, tmp_path / "b", lambda: T0)
    store.upsert([row("a", "A", "wal row")])
    assert store.checkpoint()
    store.close()
    assert Path(str(path) + ".clean").exists()
    reopened = MemoryStore(path, tmp_path / "b", lambda: T0)
    assert reopened.status()["count"] == 1 and not Path(str(path) + ".clean").exists()
    reopened.close()


def test_backup_rotation_keeps_seven(store):
    store.upsert([row("a", "A", "kept")])
    for day in range(10):
        store.clock["now"] = T0 + day * DAY  # type: ignore[attr-defined]
        out = store.backup()
    assert len(out["kept"]) == KEEP_BACKUPS
    assert out["kept"] == sorted(out["kept"])
    assert out["file"] == out["kept"][-1]
    one = sqlite3.connect(store.backup_dir / out["file"])
    assert one.execute("SELECT count(*) FROM memory_items").fetchone()[0] == 1
    one.close()
    # The same day overwrites its own file.
    assert store.backup()["kept"] == out["kept"]


def test_bad_rows_are_refused(store):
    with pytest.raises(ValueError):
        store.upsert([{"id": "", "body": "{}"}])
    with pytest.raises(ValueError):
        store.upsert([{"id": "x", "body": "not json"}])
    with pytest.raises(ValueError):
        store.upsert([{"id": "x", "body": '{"id":"y"}'}])
    assert store.status()["count"] == 0

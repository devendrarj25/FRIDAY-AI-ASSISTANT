"""A damaged database comes back from its newest sound copy, and never beside a journal that is not its own."""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import failure_guard  # noqa: E402
from db import Storage  # noqa: E402
from memory_store import MemoryStore  # noqa: E402

DAMAGE = b"this is not a sqlite database at all" * 200


def _open(root: Path) -> Storage:
    storage = Storage(root / "database" / "friday.sqlite3", root / "backup" / "database")
    storage.migrate()
    return storage


def _texts(storage: Storage, session: str = "s") -> list[str]:
    return [row["text"] for row in storage.chat_history(session)]


def _names(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


def test_one_checked_copy_a_day_and_the_newest_seven_stay(tmp_path):
    root = tmp_path / "मेरा FRIDAY & App (1)"
    storage = _open(root)
    storage.append_chat("s", "user", "hello")
    assert storage.daily_copy("2026-01-01") == "friday-2026-01-01.sqlite3"
    assert storage.daily_copy("2026-01-01") == ""  # once a day
    for day in range(2, 11):
        assert storage.daily_copy(f"2026-01-{day:02d}")
    copies = root / "backup" / "database"
    assert _names(copies) == [f"friday-2026-01-{day:02d}.sqlite3" for day in range(4, 11)]  # and nothing beside them
    one = sqlite3.connect(copies / "friday-2026-01-10.sqlite3")
    assert one.execute("SELECT text FROM chats").fetchall() == [("hello",)]
    assert one.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
    one.close()
    storage.close()


def test_a_copy_does_not_hold_up_a_write(tmp_path):
    storage = _open(tmp_path)
    storage._lock.acquire()  # another thread is in the middle of a long call
    try:
        import threading

        done: list[str] = []
        worker = threading.Thread(target=lambda: done.append(storage.daily_copy("2026-01-01")))
        worker.start()
        worker.join(10)
        assert done == ["friday-2026-01-01.sqlite3"]
    finally:
        storage._lock.release()
        storage.close()


def test_a_copy_that_does_not_read_back_or_does_not_fit_leaves_the_ones_before(monkeypatch, tmp_path):
    storage = _open(tmp_path)
    storage.daily_copy("2026-01-01")
    copies = tmp_path / "backup" / "database"
    with monkeypatch.context() as patch:
        patch.setattr(failure_guard, "database_is_sound", lambda _path: False)
        assert storage.daily_copy("2026-01-02") == ""
    with monkeypatch.context() as patch:

        def full(*_args):
            raise OSError(28, "no space left on device")

        patch.setattr(failure_guard.os, "fsync", full)
        assert storage.daily_copy("2026-01-02") == ""
    assert _names(copies) == ["friday-2026-01-01.sqlite3"]
    storage.close()


def test_a_damaged_database_comes_back_from_the_newest_sound_copy(tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("s", "user", "old")
    storage.daily_copy("2026-01-01")
    storage.append_chat("s", "user", "new")
    storage.daily_copy("2026-01-02")
    storage.daily_copy("2026-01-03")
    storage.close()
    (tmp_path / "backup" / "database" / "friday-2026-01-03.sqlite3").write_bytes(DAMAGE)
    live = tmp_path / "database" / "friday.sqlite3"
    live.write_bytes(DAMAGE)
    storage = _open(tmp_path)
    report = storage.health()
    assert report["state"] == "restored" and report["restoredFrom"] == "friday-2026-01-02.sqlite3"
    assert Path(report["corruptPath"]).read_bytes() == DAMAGE  # his bytes are kept
    assert _texts(storage) == ["old", "new"]
    storage.append_chat("s", "user", "after")
    storage.close()


@pytest.mark.parametrize("state", ["cut to nothing", "gone between setting aside and putting back"])
def test_a_lost_file_is_not_taken_for_a_new_one(tmp_path, state):
    storage = _open(tmp_path)
    storage.append_chat("s", "user", "kept")
    storage.daily_copy("2026-01-01")
    storage.close()
    live = tmp_path / "database" / "friday.sqlite3"
    if state == "cut to nothing":
        live.write_bytes(b"")
    else:
        live.replace(f"{live}.corrupt-20260101-000000")
    storage = _open(tmp_path)
    assert storage.health()["state"] == "restored" and _texts(storage) == ["kept"]
    storage.close()


def test_a_folder_he_emptied_himself_starts_fresh(tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("s", "user", "kept")
    storage.daily_copy("2026-01-01")
    storage.close()
    (tmp_path / "database" / "friday.sqlite3").unlink()
    storage = _open(tmp_path)
    assert storage.health()["state"] == "ok" and _texts(storage) == []
    storage.close()


def _with_foreign_wal(root: Path) -> tuple[Path, bytes]:
    """A damaged main file beside the valid write-ahead log of another life of the database."""
    storage = _open(root)
    storage.append_chat("s", "user", "in the copy")
    storage.daily_copy("2026-01-01")
    storage.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()  # the log then holds the later pages only
    for n in range(50):
        storage.append_chat("other", "user", f"only in the log {n}")
    live = root / "database" / "friday.sqlite3"
    wal = Path(f"{live}-wal").read_bytes()
    assert len(wal) > 4096
    storage.close()
    live.write_bytes(DAMAGE)
    Path(f"{live}-wal").write_bytes(wal)
    return live, wal


def test_the_copy_is_never_put_beside_a_foreign_journal(tmp_path):
    live, wal = _with_foreign_wal(tmp_path)
    storage = _open(tmp_path)
    assert storage.health()["state"] == "restored"
    assert _texts(storage) == ["in the copy"] and _texts(storage, "other") == []
    assert storage._passes_quick_check(storage.conn)
    aside = Path(storage.health()["corruptPath"])
    assert Path(f"{aside}-wal").read_bytes() == wal  # set aside with its file, not lost
    storage.close()
    assert live.is_file()


@pytest.mark.parametrize("stuck", ["friday.sqlite3-wal", "friday.sqlite3-shm", "friday.sqlite3"])
def test_a_journal_in_use_leaves_everything_where_it_was(monkeypatch, tmp_path, stuck):
    live, wal = _with_foreign_wal(tmp_path)
    Path(f"{live}-shm").write_bytes(b"shm")
    before = _names(live.parent)
    real = Path.replace

    def deny(self, target):
        if self.name == stuck:
            raise PermissionError("[WinError 32] file in use")
        return real(self, target)

    monkeypatch.setattr(Path, "replace", deny)
    assert failure_guard.set_database_aside(live, "20260101-000000") is None
    assert _names(live.parent) == before
    assert live.read_bytes() == DAMAGE and Path(f"{live}-wal").read_bytes() == wal


def test_a_deleted_conversation_leaves_the_copies_too(tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("gone", "user", "quokkatoken")
    storage.append_chat("s", "user", "stays")
    storage.daily_copy("2026-01-01")
    storage.backup_database()
    assert storage.replace_chat("gone", []) == 0
    assert storage.forget_chat_in_copies("gone") == 2
    copies = [tmp_path / "backup" / "database" / "friday-2026-01-01.sqlite3", Path(f"{storage.path}.bak")]
    for copy in copies:
        assert b"quokkatoken" not in copy.read_bytes() and b"stays" in copy.read_bytes()
    storage.close()


def test_a_saved_chat_deleted_while_another_is_open_leaves_the_copies(tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("main", "user", " quokkatoken\n")
    storage.append_chat("main", "assistant", "stays")
    storage.daily_copy("2026-01-01")
    storage.replace_chat("main", [{"role": "user", "text": "another chat"}])
    assert storage.forget_chat_in_copies("main", ["quokkatoken", " "]) == 1
    assert storage.forget_chat_in_copies("main", []) == 0
    body = (tmp_path / "backup" / "database" / "friday-2026-01-01.sqlite3").read_bytes()
    assert b"quokkatoken" not in body and b"stays" in body
    storage.close()


def _memory(root: Path) -> MemoryStore:
    return MemoryStore(root / "memory" / "memory.sqlite3", root / "backup" / "memory", lambda: 1_800_000_000.0)


def _row(row_id: str, text: str) -> dict:
    return {"id": row_id, "body": f'{{"id":"{row_id}","text":"{text}"}}'}


def test_a_damaged_memory_comes_back_without_what_was_forgotten(tmp_path):
    store = _memory(tmp_path)
    store.upsert([_row("keep", "chai"), _row("gone", "quokkatoken")])
    assert store.backup()["ok"]
    store.remove(["gone"], tombstone=True)
    store.close()
    (tmp_path / "memory" / "memory.sqlite3").write_bytes(DAMAGE)
    store = _memory(tmp_path)
    assert store.status()["health"]["state"] == "restored"
    assert [row["id"] for row in store.export()["rows"]] == ["keep"]
    assert store.search("chai")["results"]
    store.close()


def test_a_memory_whose_copies_are_all_damaged_starts_fresh(tmp_path):
    store = _memory(tmp_path)
    store.upsert([_row("keep", "chai")])
    copy = tmp_path / "backup" / "memory" / store.backup()["file"]
    store.close()
    copy.write_bytes(DAMAGE)
    (tmp_path / "memory" / "memory.sqlite3").write_bytes(DAMAGE)
    store = _memory(tmp_path)
    assert store.status()["health"]["state"] == "recreated" and store.status()["count"] == 0
    store.close()


def test_a_wrong_clock_makes_no_old_copy_the_newest(tmp_path):
    storage = _open(tmp_path)
    copies = tmp_path / "backup" / "database"
    storage.append_chat("s", "user", "when the clock was ahead")
    storage.daily_copy("2099-01-01")
    for day in range(1, 8):
        storage.append_chat("s", "user", f"day {day}")
        assert storage.daily_copy(f"2026-01-{day:02d}")
    assert "friday-2099-01-01.sqlite3" not in _names(copies)  # the oldest one went, whatever it is called
    # An empty battery on the board: the PC says 2005, and the copy of that day is still the newest one.
    storage.append_chat("s", "user", "the last words")
    assert storage.daily_copy("2005-01-01") == "friday-2005-01-01.sqlite3"
    assert "friday-2005-01-01.sqlite3" in _names(copies) and len(_names(copies)) == 7
    assert storage.daily_copy("2005-01-01") == ""
    storage.close()
    (tmp_path / "database" / "friday.sqlite3").write_bytes(DAMAGE)
    storage = _open(tmp_path)
    assert storage.health()["restoredFrom"] == "friday-2005-01-01.sqlite3"
    assert _texts(storage)[-1] == "the last words"
    storage.close()


def test_a_full_disk_never_leaves_an_empty_database_in_place_of_the_copies(monkeypatch, tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("s", "user", "kept")
    storage.daily_copy("2026-01-01")
    storage.close()
    store = MemoryStore(tmp_path / "memory" / "memory.sqlite3", tmp_path / "backup" / "memory")
    store.backup()
    store.close()
    for live in ("database/friday.sqlite3", "memory/memory.sqlite3"):
        (tmp_path / live).write_bytes(DAMAGE)

    def full(*_args):
        raise OSError(28, "no space left on device")

    with monkeypatch.context() as patch:
        patch.setattr(failure_guard.shutil, "copyfile", full)
        storage = _open(tmp_path)
        store = MemoryStore(tmp_path / "memory" / "memory.sqlite3", tmp_path / "backup" / "memory")
        assert storage.health()["state"] == store._health["state"] == "unavailable"
        storage.append_chat("s", "user", "not kept")
        assert storage.daily_copy("2026-01-02") == ""
        storage.close()
        store.close()
    assert not (tmp_path / "database" / "friday.sqlite3").exists()
    storage = _open(tmp_path)
    assert storage.health()["state"] == "restored" and _texts(storage) == ["kept"]
    storage.close()


def test_a_scan_that_holds_the_copy_for_a_moment_costs_nothing(monkeypatch, tmp_path):
    storage = _open(tmp_path)
    storage.append_chat("s", "user", "kept")
    storage.daily_copy("2026-01-01")
    storage.close()
    (tmp_path / "database" / "friday.sqlite3").write_bytes(DAMAGE)
    real, tries = failure_guard.shutil.copyfile, []

    def held(*args):
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(13, "used by another process")
        return real(*args)

    monkeypatch.setattr(failure_guard.shutil, "copyfile", held)
    monkeypatch.setattr(failure_guard.time, "sleep", lambda _seconds: None)
    storage = _open(tmp_path)
    assert storage.health()["state"] == "restored" and _texts(storage) == ["kept"]
    storage.close()


def test_a_conversation_deleted_while_a_copy_is_written_leaves_that_copy_too(monkeypatch, tmp_path):
    import threading

    storage = _open(tmp_path)
    storage.append_chat("gone", "user", "secret")
    written, go_on = threading.Event(), threading.Event()
    real = failure_guard.database_is_sound

    def slow(path):
        written.set()
        go_on.wait(10)
        return real(path)

    monkeypatch.setattr(failure_guard, "database_is_sound", slow)
    copier = threading.Thread(target=storage.daily_copy, args=("2026-01-01",))
    copier.start()
    assert written.wait(10)
    storage.replace_chat("gone", [])
    forget = threading.Thread(target=storage.forget_chat_in_copies, args=("gone",))
    forget.start()
    forget.join(0.3)
    go_on.set()
    copier.join(10)
    forget.join(10)
    one = sqlite3.connect(tmp_path / "backup" / "database" / "friday-2026-01-01.sqlite3")
    assert one.execute("SELECT count(*) FROM chats").fetchone()[0] == 0
    one.close()
    storage.close()

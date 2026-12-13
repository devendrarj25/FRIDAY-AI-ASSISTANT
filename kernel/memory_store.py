"""The durable SQLite copy of FRIDAY's memory (`<FRIDAY_ROOT>/memory/memory.sqlite3`).

The desktop memory engine keeps the synchronous hot cache and, until the owner flips the setting, the source of
truth. This module is the second copy it dual-writes to: one row per memory with every column the recall needs, the
full row body kept verbatim for a lossless round trip, and an FTS5 index (Devanagari, Roman and mixed text) that is
kept in step by triggers. Opening, damage and backup follow the policy of `kernel/db.py`: WAL, `busy_timeout`,
`quick_check`, a damaged file is set aside (never deleted) and a fresh one starts, and a forgotten row is purged from
the database, its index and every rolling backup file.
"""

# ruff: noqa: S608 - the SQL built here joins fixed column names and expressions; every value is a bound parameter
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
import time
import unicodedata
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from db import Storage

SCHEMA_VERSION = 2
BUSY_TIMEOUT_MS = 5000
KEEP_BACKUPS = 7
BATCH_LIMIT = 2000
MIN_BYTE_SCAN = 4  # an id shorter than this is not searched for in raw file bytes (too many false hits)
SEARCH_LIMIT = 200
PREFIX_MIN = 3
NEAR_WINDOW = 10
QUICK_CHECK_MAX_BYTES = 64 * 1024 * 1024
BACKUP_PREFIX = "memory-"
BACKUP_SUFFIX = ".sqlite3"

# unicode61 treats a Devanagari vowel sign (a combining mark) as a separator, which would cut a word into pieces.
# Listing the marks as token characters keeps a Hindi word whole in both the index and the query.
_DEVANAGARI_MARKS = "".join(
    chr(code) for code in range(0x0900, 0x0980) if unicodedata.category(chr(code)) in {"Mn", "Mc"}
)
_TOKEN = re.compile(r"[\w" + _DEVANAGARI_MARKS + r"]+", re.UNICODE)

_COLUMNS = (
    "id, tier, kind, title, text, tags, source, provenance, scope, project_id, confidence, importance, "
    "sensitivity, trust, verified, pinned, uses, created_at, updated_at, last_used_at, freshness_at, valid_from, "
    "valid_until, expires_at, superseded_at, supersedes_id, invalid_reason, related_ids, tombstoned, body"
)

_TABLES = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memory_items (
  id TEXT PRIMARY KEY, tier TEXT NOT NULL DEFAULT 'semantic', kind TEXT, title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', source TEXT, provenance TEXT, scope TEXT,
  project_id TEXT, confidence REAL, importance REAL, sensitivity TEXT NOT NULL DEFAULT 'normal', trust TEXT,
  verified INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER, updated_at INTEGER, last_used_at INTEGER, freshness_at INTEGER, valid_from INTEGER,
  valid_until INTEGER, expires_at INTEGER, superseded_at INTEGER, supersedes_id TEXT, invalid_reason TEXT,
  related_ids TEXT NOT NULL DEFAULT '[]', tombstoned INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_items_tier ON memory_items(tier, updated_at);
CREATE INDEX IF NOT EXISTS idx_memory_items_scope ON memory_items(scope, project_id);
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY, at INTEGER, source_kind TEXT, source_ref TEXT, session TEXT, digest TEXT,
  sensitivity TEXT NOT NULL DEFAULT 'normal', taint INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, fingerprint TEXT, at INTEGER, reason TEXT);
CREATE INDEX IF NOT EXISTS idx_tombstones_fingerprint ON tombstones(fingerprint);
"""

# Schema v2 adds three tables beside the v1 ones. They are created with IF NOT EXISTS, so a v1 file keeps every row it
# had and gains empty tables; nothing is rewritten. Each row keeps the owner's own facts on this PC only.
_TABLES_V2 = """
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', relation TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '', address_as TEXT NOT NULL DEFAULT '', last_contact_at INTEGER,
  sensitivity TEXT NOT NULL DEFAULT 'normal', source_ref TEXT NOT NULL DEFAULT '', updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS commitments (
  id TEXT PRIMARY KEY, text TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', due_at INTEGER, expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open', source_ref TEXT NOT NULL DEFAULT '', created_at INTEGER, closed_at INTEGER,
  surfaced_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_commitments_status ON commitments(status, due_at);
CREATE TABLE IF NOT EXISTS runbooks (
  app_id TEXT PRIMARY KEY, steps TEXT NOT NULL DEFAULT '[]', trigger TEXT NOT NULL DEFAULT '',
  last_verified_at INTEGER, fail_count INTEGER NOT NULL DEFAULT 0, source_ref TEXT NOT NULL DEFAULT '',
  updated_at INTEGER
);
"""

COMMITMENT_STATUSES = ("open", "done", "dropped", "expired")

# table -> (key column, [(column, kind)]) ; kind: t text, i integer, j json list of strings
_V2_TABLES: dict[str, tuple[str, list[tuple[str, str]]]] = {
    "people": (
        "id",
        [
            ("name", "t"),
            ("aliases", "j"),
            ("relation", "t"),
            ("role", "t"),
            ("address_as", "t"),
            ("last_contact_at", "i"),
            ("sensitivity", "t"),
            ("source_ref", "t"),
            ("updated_at", "i"),
        ],
    ),
    "commitments": (
        "id",
        [
            ("text", "t"),
            ("who", "t"),
            ("due_at", "i"),
            ("expires_at", "i"),
            ("status", "t"),
            ("source_ref", "t"),
            ("created_at", "i"),
            ("closed_at", "i"),
            ("surfaced_at", "i"),
            ("updated_at", "i"),
        ],
    ),
    "runbooks": (
        "app_id",
        [
            ("steps", "j"),
            ("trigger", "t"),
            ("last_verified_at", "i"),
            ("fail_count", "i"),
            ("source_ref", "t"),
            ("updated_at", "i"),
        ],
    ),
}

_TRIGGERS = """
CREATE TRIGGER IF NOT EXISTS memory_items_ai AFTER INSERT ON memory_items BEGIN
  INSERT INTO memory_fts(rowid, title, text, tags) VALUES (new.rowid, new.title, new.text, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS memory_items_ad AFTER DELETE ON memory_items BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, title, text, tags)
    VALUES ('delete', old.rowid, old.title, old.text, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS memory_items_au AFTER UPDATE ON memory_items BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, title, text, tags)
    VALUES ('delete', old.rowid, old.title, old.text, old.tags);
  INSERT INTO memory_fts(rowid, title, text, tags) VALUES (new.rowid, new.title, new.text, new.tags);
END;
"""


def canonical_body(body: Any) -> str:
    """The row body as text. The desktop sends text and it is stored byte for byte; a dict is made canonical."""
    if isinstance(body, str):
        return body
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _text(value: Any, default: str = "") -> str:
    return value if isinstance(value, str) else default


def _json_list(value: Any) -> str:
    items = [str(entry) for entry in value] if isinstance(value, list) else []
    return json.dumps(items, ensure_ascii=False)


def _flatten(values: Any) -> list[str]:
    if values is None:
        return []
    if isinstance(values, str):
        return [values]
    return [str(value) for value in values]


def _tokens(query: str) -> list[str]:
    return [token for token in _TOKEN.findall(query.casefold()) if token][:24]


def _quoted(token: str) -> str:
    return '"' + token.replace('"', '""') + '"'


def _fts_query(tokens: list[str], *, prefix: bool = False) -> str:
    """Every word is a quoted phrase (so punctuation and FTS keywords in a question stay plain text), OR-joined.
    With `prefix`, a word of three letters or more also matches the start of a longer word."""
    return " OR ".join(_quoted(token) + ("*" if prefix and len(token) >= PREFIX_MIN else "") for token in tokens)


def _fts_near(tokens: list[str]) -> str:
    """All the words within NEAR_WINDOW words of each other."""
    return f"NEAR({' '.join(_quoted(token) for token in tokens)}, {NEAR_WINDOW})"


def _timeout_seconds(value: Any) -> float | None:
    """A hard query limit in seconds from milliseconds; none when it was not asked for or is not a number."""
    ms = _int(value)
    if ms is None or ms <= 0:
        return None
    return max(10, min(5000, ms)) / 1000.0


class MemoryStore:
    def __init__(self, path: Path, backup_dir: Path, clock: Callable[[], float] = time.time) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.backup_dir = backup_dir
        self._clock = clock
        # The hard query limit is measured on a clock that never jumps back; a test replaces it.
        self._monotonic: Callable[[], float] = time.monotonic
        self._lock = threading.RLock()
        self._conn: sqlite3.Connection | None = None
        self._memory_only = False
        self._fts = False
        self._health: dict[str, Any] = {"state": "ok", "corruptPath": None}
        self._open()
        self._create_schema()

    # open and recover ---------------------------------------------------
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False, timeout=BUSY_TIMEOUT_MS / 1000)
        conn.row_factory = sqlite3.Row
        return conn

    def _clean_mark(self) -> Path:
        return Path(str(self.path) + ".clean")

    def _took_clean_mark(self) -> bool:
        mark = self._clean_mark()
        present = mark.exists()
        try:
            mark.unlink(missing_ok=True)
        except OSError:  # noqa: S110 - an undeletable mark only makes the next boot scan in full
            pass
        return present

    def _boot_check(self, conn: sqlite3.Connection) -> bool:
        clean = self._took_clean_mark()
        try:
            large = self.path.stat().st_size > QUICK_CHECK_MAX_BYTES
        except OSError:
            large = False
        if large and clean:
            return Storage._passes_header_probe(conn)
        return Storage._passes_quick_check(conn)

    def _set_aside(self) -> Path | None:
        """Rename the damaged file (and its journal files) to `<name>.corrupt-<stamp>`; the bytes are kept."""
        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime(self._clock()))
        aside = Path(f"{self.path}.corrupt-{stamp}")
        count = 1
        while aside.exists():
            count += 1
            aside = Path(f"{self.path}.corrupt-{stamp}-{count}")
        try:
            self.path.replace(aside)
        except OSError:
            return None
        for suffix in ("-wal", "-shm"):
            leftover = Path(str(self.path) + suffix)
            try:
                if leftover.exists():
                    leftover.replace(Path(str(aside) + suffix))
            except OSError:  # noqa: S112 - a journal file still in use is harmless once the main file moved
                continue
        return aside

    def _open(self) -> None:
        conn = self._connect()
        if not self._boot_check(conn):
            conn.close()
            aside = self._set_aside()
            if aside is None:
                # The file cannot be moved: leave it untouched and serve a throw-away in-memory database.
                self._memory_only = True
                conn = sqlite3.connect(":memory:", check_same_thread=False)
                conn.row_factory = sqlite3.Row
                self._health = {"state": "unavailable", "corruptPath": None}
                self._conn = conn
                return
            conn = self._connect()
            self._health = {"state": "recreated", "corruptPath": str(aside)}
        self._conn = conn
        try:
            conn.execute("PRAGMA journal_mode=WAL")
        except sqlite3.DatabaseError:  # noqa: S110 - a read-only folder keeps the default journal
            pass
        conn.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
        # A forgotten row is overwritten with zeros in the main file, not left in a free page.
        conn.execute("PRAGMA secure_delete=ON")

    @property
    def conn(self) -> sqlite3.Connection:
        conn = self._conn
        if conn is None:
            raise RuntimeError("memory store is closed")
        return conn

    def _probe_fts(self) -> bool:
        try:
            self.conn.execute("CREATE VIRTUAL TABLE temp.memstore_fts_probe USING fts5(x)")
            self.conn.execute("DROP TABLE temp.memstore_fts_probe")
            return True
        except sqlite3.Error:
            return False

    def _create_schema(self) -> None:
        with self._lock:
            conn = self.conn
            conn.executescript(_TABLES)
            self._migrate_v2()
            self._fts = self._probe_fts()
            if self._fts:
                tokenizer = f"unicode61 remove_diacritics 2 tokenchars '{_DEVANAGARI_MARKS}'"
                try:
                    conn.executescript(
                        "CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(title, text, tags, "
                        f"content='memory_items', content_rowid='rowid', tokenize=\"{tokenizer}\");" + _TRIGGERS
                    )
                except sqlite3.Error:
                    self._fts = False
            conn.execute(
                "INSERT INTO meta(key, value) VALUES ('schema_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(value AS INTEGER) < ?",
                (str(SCHEMA_VERSION), SCHEMA_VERSION),
            )
            conn.commit()

    def _migrate_v2(self) -> None:
        """v1 to v2: add the people, commitments and runbooks tables. Additive and idempotent: a repeat does nothing."""
        self.conn.executescript(_TABLES_V2)
        if self._meta("v2_migrated_at") is None:
            self._set_meta("v2_migrated_at", str(int(self._clock() * 1000)))

    def mark_clean(self) -> None:
        """Called on a normal shutdown: fold the WAL into the file and leave the mark the next boot reads."""
        conn = self._conn
        if conn is None or self._memory_only:
            return
        try:
            conn.commit()
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
            self._clean_mark().write_text("clean", encoding="ascii")
        except (sqlite3.Error, OSError):  # noqa: S110
            pass

    def checkpoint(self) -> bool:
        with self._lock:
            try:
                row = self.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            except sqlite3.Error:
                return False
            return bool(row) and int(row[0]) == 0

    def close(self) -> None:
        with self._lock:
            conn = self._conn
            if conn is None:
                return
            self.mark_clean()
            self._conn = None
            try:
                conn.close()
            except sqlite3.Error:  # noqa: S110
                pass

    # meta ---------------------------------------------------------------
    def _meta(self, key: str) -> str | None:
        row = self.conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return None if row is None else str(row[0])

    def _set_meta(self, key: str, value: str) -> None:
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    # rows ---------------------------------------------------------------
    @staticmethod
    def _row_values(row: dict[str, Any]) -> tuple[Any, ...]:
        """One incoming `{id, body, importance?, sensitivity?, trust?}` as the column tuple; the body stays verbatim."""
        row_id = row.get("id")
        if not isinstance(row_id, str) or not row_id:
            raise ValueError("a memory row needs an id")
        body_text = canonical_body(row.get("body"))
        try:
            parsed = json.loads(body_text)
        except ValueError as exc:
            raise ValueError(f"memory row {row_id} has a body that is not JSON") from exc
        if not isinstance(parsed, dict):
            raise ValueError(f"memory row {row_id} has a body that is not an object")
        if parsed.get("id") not in (None, row_id):
            raise ValueError(f"memory row {row_id} has a body with another id")
        return (
            row_id,
            _text(parsed.get("tier"), "semantic"),
            _text(parsed.get("kind")) or None,
            _text(parsed.get("title")),
            _text(parsed.get("text")),
            _json_list(parsed.get("tags")),
            _text(parsed.get("source")) or None,
            _text(parsed.get("provenance")) or None,
            _text(parsed.get("scope")) or None,
            _text(parsed.get("projectId")) or None,
            _float(parsed.get("confidence")),
            _float(row.get("importance", parsed.get("importance"))),
            _text(row.get("sensitivity", parsed.get("sensitivity")), "normal") or "normal",
            _text(row.get("trust", parsed.get("trust"))) or None,
            1 if parsed.get("verified") else 0,
            1 if parsed.get("pinned") else 0,
            _int(parsed.get("uses")) or 0,
            _int(parsed.get("createdAt")),
            _int(parsed.get("updatedAt")),
            _int(parsed.get("lastUsedAt")),
            _int(parsed.get("freshnessAt")),
            _int(parsed.get("validFrom")),
            _int(parsed.get("validUntil")),
            _int(parsed.get("expiresAt")),
            _int(parsed.get("supersededAt")),
            _text(parsed.get("supersedesId")) or None,
            _text(parsed.get("invalidReason")) or None,
            _json_list(parsed.get("relatedIds")),
            0,
            body_text,
        )

    def _write_rows(self, rows: list[dict[str, Any]]) -> int:
        values = [self._row_values(row) for row in rows]
        placeholders = ", ".join("?" for _ in range(len(_COLUMNS.split(","))))
        updates = ", ".join(
            f"{name.strip()} = excluded.{name.strip()}" for name in _COLUMNS.split(",") if name.strip() != "id"
        )
        self.conn.executemany(
            f"INSERT INTO memory_items({_COLUMNS}) VALUES ({placeholders}) ON CONFLICT(id) DO UPDATE SET {updates}",
            values,
        )
        # A row the owner teaches again is no longer forgotten under that id.
        self.conn.executemany("DELETE FROM tombstones WHERE id = ?", [(row[0],) for row in values])
        return len(values)

    def upsert(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        """Insert or replace rows by id in one transaction. Repeating a batch changes nothing."""
        if not isinstance(rows, list):
            raise ValueError("upsert needs a list of rows")
        if len(rows) > BATCH_LIMIT:
            raise ValueError(f"upsert takes at most {BATCH_LIMIT} rows at a time")
        with self._lock:
            try:
                with self.conn:
                    written = self._write_rows(rows)
            except sqlite3.Error as exc:
                raise RuntimeError(f"memory store write failed: {exc}") from exc
            return {"ok": True, "written": written, "count": self._count()}

    def _count(self) -> int:
        return int(self.conn.execute("SELECT count(*) FROM memory_items").fetchone()[0])

    def remove(
        self,
        ids: Iterable[str],
        *,
        tombstone: bool = False,
        fingerprints: dict[str, str] | None = None,
        reason: str = "forgotten",
        purge_backups: bool | None = None,
    ) -> dict[str, Any]:
        """Delete rows. A forget (`tombstone`) also keeps the one-way fingerprint and reaches the rolling backups."""
        wanted = [str(entry) for entry in ids if str(entry)]
        prints = fingerprints or {}
        now = int(self._clock() * 1000)
        with self._lock:
            removed = 0
            try:
                with self.conn:
                    for row_id in wanted:
                        removed += self.conn.execute("DELETE FROM memory_items WHERE id = ?", (row_id,)).rowcount
                        if tombstone:
                            self.conn.execute(
                                "INSERT INTO tombstones(id, fingerprint, at, reason) VALUES (?, ?, ?, ?) "
                                "ON CONFLICT(id) DO UPDATE SET fingerprint = excluded.fingerprint, "
                                "at = excluded.at, reason = excluded.reason",
                                (row_id, prints.get(row_id, ""), now, reason),
                            )
            except sqlite3.Error as exc:
                raise RuntimeError(f"memory store remove failed: {exc}") from exc
            if tombstone and self._fts:
                self._rebuild_index(self.conn)
            if tombstone:
                # A forgotten body may still sit in the write-ahead log: fold it into the file now, and drop the
                # damaged copies set aside earlier (they hold the old pages, bodies included).
                self.checkpoint()
                self._delete_corrupt_copies()
            purged = (
                self.purge_ids_from_backups(wanted) if (tombstone if purge_backups is None else purge_backups) else {}
            )
            return {"ok": True, "removed": removed, "count": self._count(), "backups": purged}

    def _corrupt_copies(self) -> list[Path]:
        """The files `_set_aside` kept (`memory.sqlite3.corrupt-*` and their `-wal` and `-shm` companions)."""
        try:
            return sorted(path for path in self.path.parent.glob(f"{self.path.name}.corrupt-*") if path.is_file())
        except OSError:
            return []

    def _delete_corrupt_copies(self) -> int:
        gone = 0
        for path in self._corrupt_copies():
            try:
                path.unlink()
                gone += 1
            except OSError:  # noqa: S112 - verify_absent still reports a copy that could not be deleted
                continue
        return gone

    @staticmethod
    def _bytes_hold(path: Path, needles: list[bytes]) -> bool:
        try:
            data = path.read_bytes()
        except OSError:
            return False
        return any(needle in data for needle in needles)

    # search -------------------------------------------------------------
    def search(
        self,
        query: str = "",
        *,
        k: int = 8,
        tier: Any = None,
        scope: Any = None,
        kind: Any = None,
        sensitivity: Any = None,
        project_id: Any = None,
        at: int | None = None,
        prefix: bool = True,
        near: bool = False,
        timeout_ms: Any = None,
    ) -> dict[str, Any]:
        """Best matches first (FTS5 bm25, title weighted). With `at`, only rows true at that moment are returned.

        `prefix` lets a word of three letters or more match the start of a longer word ("rehta" finds "rehta hoon").
        `near` puts rows that hold all the words close together (within 10 words) ahead of rows that hold some of them.
        `timeout_ms` is a hard limit: the query is interrupted when it runs over and the answer says `timedOut`.
        """
        limit = max(1, min(SEARCH_LIMIT, int(k)))
        filters: list[str] = []
        args: list[Any] = []
        for column, wanted in (
            ("tier", tier),
            ("scope", scope),
            ("kind", kind),
            ("sensitivity", sensitivity),
            ("project_id", project_id),
        ):
            values = _flatten(wanted)
            if values:
                filters.append(f"m.{column} IN ({', '.join('?' for _ in values)})")
                args.extend(values)
        if at is not None:
            filters.append(
                "m.superseded_at IS NULL AND (m.valid_from IS NULL OR m.valid_from <= ?) "
                "AND (m.valid_until IS NULL OR m.valid_until >= ?)"
            )
            args.extend([int(at), int(at)])
        where = (" AND " + " AND ".join(filters)) if filters else ""
        tokens = _tokens(query)
        budget = _timeout_seconds(timeout_ms)
        with self._lock:
            timed_out = False
            conn = self.conn
            if budget is not None:
                deadline = self._monotonic() + budget
                conn.set_progress_handler(lambda: 1 if self._monotonic() > deadline else 0, 1000)
            try:
                if not tokens:
                    sql = (
                        f"SELECT m.*, 0.0 AS score FROM memory_items m WHERE 1 = 1{where} "
                        "ORDER BY m.updated_at DESC LIMIT ?"
                    )
                    rows = conn.execute(sql, [*args, limit]).fetchall()
                elif self._fts:
                    rows = self._fts_search(conn, tokens, where, args, limit, prefix=prefix, near=near)
                else:
                    rows = self._like_search(tokens, where, args, limit)
            except sqlite3.OperationalError as exc:
                rows = []
                timed_out = "interrupt" in str(exc).lower()
            finally:
                if budget is not None:
                    conn.set_progress_handler(None, 0)
        return {
            "ok": True,
            "degraded": not self._fts,
            "timedOut": timed_out,
            "results": [self._result(row) for row in rows],
        }

    def _fts_search(
        self,
        conn: sqlite3.Connection,
        tokens: list[str],
        where: str,
        args: list[Any],
        limit: int,
        *,
        prefix: bool,
        near: bool,
    ) -> list[sqlite3.Row]:
        sql = (
            "SELECT m.*, bm25(memory_fts, 3.0, 1.0, 1.0) AS score FROM memory_fts "
            "JOIN memory_items m ON m.rowid = memory_fts.rowid "
            f"WHERE memory_fts MATCH ?{where} ORDER BY score LIMIT ?"
        )

        def run(match: str) -> list[sqlite3.Row]:
            try:
                return conn.execute(sql, [match, *args, limit]).fetchall()
            except sqlite3.OperationalError as exc:
                if "interrupt" in str(exc).lower():
                    raise
                return []

        rows: list[sqlite3.Row] = []
        if near and len(tokens) > 1:
            rows = run(_fts_near(tokens))
        seen = {row["id"] for row in rows}
        for row in run(_fts_query(tokens, prefix=prefix)):
            if len(rows) >= limit:
                break
            if row["id"] not in seen:
                rows.append(row)
                seen.add(row["id"])
        return rows

    def _like_search(self, tokens: list[str], where: str, args: list[Any], limit: int) -> list[sqlite3.Row]:
        """Without FTS5: any word present counts, and a row holding more of the words ranks first."""
        score = " + ".join("(instr(lower(m.title || ' ' || m.text || ' ' || m.tags), ?) > 0)" for _ in tokens)
        match = " OR ".join("instr(lower(m.title || ' ' || m.text || ' ' || m.tags), ?) > 0" for _ in tokens)
        sql = (
            f"SELECT m.*, -({score}) AS score FROM memory_items m WHERE ({match}){where} "
            "ORDER BY score, m.updated_at DESC LIMIT ?"
        )
        return self.conn.execute(sql, [*tokens, *tokens, *args, limit]).fetchall()

    @staticmethod
    def _result(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "score": float(row["score"]),
            "tier": row["tier"],
            "kind": row["kind"],
            "scope": row["scope"],
            "title": row["title"],
            "text": row["text"],
            "body": row["body"],
        }

    # whole-store operations ----------------------------------------------
    def export(self, *, offset: int = 0, limit: int = BATCH_LIMIT) -> dict[str, Any]:
        """Stored rows as `{id, body}` in id order, paged: the way back to the desktop JSON."""
        with self._lock:
            rows = self.conn.execute(
                "SELECT id, body FROM memory_items ORDER BY id LIMIT ? OFFSET ?",
                (max(1, min(BATCH_LIMIT, int(limit))), max(0, int(offset))),
            ).fetchall()
            total = self._count()
        return {"ok": True, "total": total, "rows": [{"id": row["id"], "body": row["body"]} for row in rows]}

    def rebuild(
        self,
        rows: list[dict[str, Any]],
        *,
        from_json: bool = False,
        tombstones: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Replace every row from a payload in one transaction (the index is rebuilt with it). Tombstones stay."""
        if not isinstance(rows, list):
            raise ValueError("rebuild needs a list of rows")
        with self._lock:
            try:
                with self.conn:
                    self.conn.execute("DELETE FROM memory_items")
                    self._write_rows(rows)
                    for entry in tombstones or []:
                        self.conn.execute(
                            "INSERT INTO tombstones(id, fingerprint, at, reason) VALUES (?, ?, ?, ?) "
                            "ON CONFLICT(id) DO UPDATE SET fingerprint = excluded.fingerprint",
                            (
                                str(entry.get("id") or ""),
                                str(entry.get("fingerprint") or ""),
                                _int(entry.get("at")),
                                str(entry.get("reason") or "forgotten"),
                            ),
                        )
                    if from_json:
                        self._set_meta("migrated_from_json_at", str(int(self._clock() * 1000)))
                        self._set_meta("migrated_count", str(len(rows)))
                    self._set_meta("migrated_checksum", self._checksums()["bodyChecksum"])
            except sqlite3.Error as exc:
                raise RuntimeError(f"memory store rebuild failed: {exc}") from exc
            checks = self._checksums()
            return {"ok": True, "count": self._count(), **checks}

    def _checksums(self) -> dict[str, str]:
        ids = hashlib.sha256()
        bodies = hashlib.sha256()
        for row in self.conn.execute("SELECT id, body FROM memory_items ORDER BY id"):
            ids.update(row["id"].encode("utf-8") + b"\n")
            bodies.update(row["id"].encode("utf-8") + b"\n" + row["body"].encode("utf-8") + b"\n")
        return {"idChecksum": ids.hexdigest(), "bodyChecksum": bodies.hexdigest()}

    def status(self, *, check: bool = False) -> dict[str, Any]:
        with self._lock:
            tiers = {
                row["tier"]: int(row["n"])
                for row in self.conn.execute("SELECT tier, count(*) AS n FROM memory_items GROUP BY tier")
            }
            info: dict[str, Any] = {
                "ok": True,
                "available": True,
                "fts": self._fts,
                "degraded": not self._fts,
                "schemaVersion": SCHEMA_VERSION,
                "count": self._count(),
                "tiers": tiers,
                "tombstones": int(self.conn.execute("SELECT count(*) FROM tombstones").fetchone()[0]),
                "health": dict(self._health),
                "migratedFromJsonAt": _int(self._meta("migrated_from_json_at")),
                "migratedCount": _int(self._meta("migrated_count")),
                "backups": [path.name for path in self._backup_files()],
            }
            if check:
                info.update(self._checksums())
            return info

    # backups ------------------------------------------------------------
    def _backup_files(self) -> list[Path]:
        try:
            return sorted(self.backup_dir.glob(f"{BACKUP_PREFIX}*{BACKUP_SUFFIX}"))
        except OSError:
            return []

    def backup(self) -> dict[str, Any]:
        """A copy through the SQLite online backup into `backup/memory/`: one file per UTC day, newest 7 kept."""
        with self._lock:
            if self._memory_only:
                return {"ok": False, "error": "the memory file is not available"}
            day = time.strftime("%Y-%m-%d", time.gmtime(self._clock()))
            self.backup_dir.mkdir(parents=True, exist_ok=True)
            target = self.backup_dir / f"{BACKUP_PREFIX}{day}{BACKUP_SUFFIX}"
            partial = self.backup_dir / f"{target.name}.partial"
            partial.unlink(missing_ok=True)
            dest = sqlite3.connect(partial)
            try:
                self.conn.backup(dest)
            finally:
                dest.close()
            partial.replace(target)
            files = self._backup_files()
            for stale in files[: max(0, len(files) - KEEP_BACKUPS)]:
                stale.unlink(missing_ok=True)
            return {"ok": True, "file": target.name, "kept": [path.name for path in self._backup_files()]}

    @staticmethod
    def _rebuild_index(conn: sqlite3.Connection) -> None:
        """An FTS5 delete only marks the old words; a rebuild writes the index again from the rows that remain."""
        try:
            with conn:
                conn.execute("INSERT INTO memory_fts(memory_fts) VALUES ('rebuild')")
        except sqlite3.Error:  # noqa: S110 - a file without the index (no FTS5 when it was written) has nothing to rebuild
            pass

    def purge_ids_from_backups(self, ids: Iterable[str]) -> dict[str, int]:
        """Delete the rows from every rolling backup file, then VACUUM so the bytes leave the file."""
        wanted = [str(entry) for entry in ids if str(entry)]
        purged: dict[str, int] = {}
        if not wanted:
            return purged
        for path in self._backup_files():
            dest = sqlite3.connect(path)
            try:
                dest.row_factory = sqlite3.Row
                try:
                    count = 0
                    with dest:
                        for row_id in wanted:
                            count += dest.execute("DELETE FROM memory_items WHERE id = ?", (row_id,)).rowcount
                    if count:
                        self._rebuild_index(dest)
                        dest.execute("VACUUM")
                    purged[path.name] = count
                except sqlite3.Error:
                    purged[path.name] = -1
            finally:
                dest.close()
        return purged

    def verify_absent(self, ids: Iterable[str] = (), fingerprints: Iterable[str] = ()) -> dict[str, Any]:
        """Copies of the ids that still exist (table, index, each backup file). Zero everywhere is a clean forget."""
        wanted = [str(entry) for entry in ids if str(entry)]
        prints = [str(entry) for entry in fingerprints if str(entry)]
        with self._lock:
            live = sum(
                int(self.conn.execute("SELECT count(*) FROM memory_items WHERE id = ?", (row_id,)).fetchone()[0])
                for row_id in wanted
            )
            orphans = 0
            if self._fts:
                try:
                    indexed = int(self.conn.execute("SELECT count(*) FROM memory_fts_docsize").fetchone()[0])
                    orphans = max(0, indexed - self._count())
                except sqlite3.Error:
                    orphans = 0
            kept = sum(
                int(self.conn.execute("SELECT count(*) FROM tombstones WHERE id = ?", (row_id,)).fetchone()[0])
                for row_id in wanted
            ) + sum(
                int(self.conn.execute("SELECT count(*) FROM tombstones WHERE fingerprint = ?", (fp,)).fetchone()[0])
                for fp in prints
            )
        backups: dict[str, int] = {}
        for path in self._backup_files():
            dest = sqlite3.connect(path)
            try:
                backups[path.name] = sum(
                    int(dest.execute("SELECT count(*) FROM memory_items WHERE id = ?", (row_id,)).fetchone()[0])
                    for row_id in wanted
                )
            except sqlite3.Error:
                backups[path.name] = -1
            finally:
                dest.close()
        # The write-ahead log and the damaged copies set aside hold old pages, so their bytes are read too. An id
        # shorter than four characters cannot be told from other bytes and is skipped here.
        needles = [entry.encode("utf-8") for entry in wanted if len(entry) >= MIN_BYTE_SCAN]
        wal = int(self._bytes_hold(Path(str(self.path) + "-wal"), needles)) if needles else 0
        copies = sum(1 for path in self._corrupt_copies() if self._bytes_hold(path, needles)) if needles else 0
        total = live + orphans + wal + copies + sum(max(0, count) for count in backups.values())
        return {
            "ok": True,
            "absent": total == 0,
            "memory_items": live,
            "fts_orphans": orphans,
            "wal": wal,
            "corrupt_copies": copies,
            "backups": backups,
            "tombstonesKept": kept,
        }

    # people, commitments, runbooks (schema v2) ------------------------------
    def _v2_row(self, table: str, row: dict[str, Any]) -> tuple[str, list[Any]]:
        key_col, columns = _V2_TABLES[table]
        key = row.get(key_col)
        if not isinstance(key, str) or not key.strip():
            raise ValueError(f"a {table} row needs {key_col}")
        values: list[Any] = []
        for name, kind in columns:
            raw = row.get(name)
            if kind == "j":
                values.append(_json_list(raw))
            elif kind == "i":
                values.append(_int(raw) if name not in {"fail_count"} else (_int(raw) or 0))
            else:
                default = "open" if name == "status" else ("normal" if name == "sensitivity" else "")
                values.append(_text(raw, default) or default)
        if table == "commitments" and values[[n for n, _ in columns].index("status")] not in COMMITMENT_STATUSES:
            raise ValueError("a commitment status is open, done, dropped or expired")
        if table in {"people", "commitments"} and not values[0]:
            raise ValueError(f"a {table} row needs a {'name' if table == 'people' else 'text'}")
        return key.strip(), values

    def v2_upsert(self, table: str, rows: list[dict[str, Any]]) -> dict[str, Any]:
        """Insert or replace rows of `people`, `commitments` or `runbooks` by key, in one transaction."""
        if table not in _V2_TABLES:
            raise ValueError(f"unknown memory table {table}")
        if not isinstance(rows, list):
            raise ValueError("upsert needs a list of rows")
        if len(rows) > BATCH_LIMIT:
            raise ValueError(f"upsert takes at most {BATCH_LIMIT} rows at a time")
        key_col, columns = _V2_TABLES[table]
        names = [key_col, *[name for name, _ in columns]]
        prepared = []
        for row in rows:
            key, values = self._v2_row(table, row)
            prepared.append((key, *values))
        updates = ", ".join(f"{name} = excluded.{name}" for name in names[1:])
        sql = (
            f"INSERT INTO {table}({', '.join(names)}) VALUES ({', '.join('?' for _ in names)}) "
            f"ON CONFLICT({key_col}) DO UPDATE SET {updates}"
        )
        with self._lock:
            try:
                with self.conn:
                    self.conn.executemany(sql, prepared)
            except sqlite3.Error as exc:
                raise RuntimeError(f"memory store write failed: {exc}") from exc
            return {"ok": True, "written": len(prepared), "count": self._v2_count(table)}

    def _v2_count(self, table: str) -> int:
        return int(self.conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])

    @staticmethod
    def _v2_out(table: str, row: sqlite3.Row) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for name in row.keys():  # noqa: SIM118 - sqlite3.Row exposes its columns through keys()
            value = row[name]
            kind = dict(_V2_TABLES[table][1]).get(name)
            if kind == "j":
                try:
                    value = json.loads(value)
                except (TypeError, ValueError):
                    value = []
            out[name] = value
        return out

    def v2_list(self, table: str, *, status: str | None = None, limit: int = BATCH_LIMIT) -> dict[str, Any]:
        """Every row of a v2 table (newest first), a commitment table filtered by status when asked."""
        if table not in _V2_TABLES:
            raise ValueError(f"unknown memory table {table}")
        key_col = _V2_TABLES[table][0]
        where, args = "", []
        if status is not None and table == "commitments":
            where, args = " WHERE status = ?", [status]
        with self._lock:
            rows = self.conn.execute(
                f"SELECT * FROM {table}{where} ORDER BY COALESCE(updated_at, 0) DESC, {key_col} LIMIT ?",
                [*args, max(1, min(BATCH_LIMIT, int(limit)))],
            ).fetchall()
            return {"ok": True, "total": self._v2_count(table), "rows": [self._v2_out(table, row) for row in rows]}

    def v2_remove(self, table: str, keys: Iterable[str]) -> dict[str, Any]:
        """Delete rows by key, and from every rolling backup file too (a forgotten person leaves no copy)."""
        if table not in _V2_TABLES:
            raise ValueError(f"unknown memory table {table}")
        key_col = _V2_TABLES[table][0]
        wanted = [str(entry) for entry in keys if str(entry)]
        with self._lock:
            removed = 0
            try:
                with self.conn:
                    for key in wanted:
                        removed += self.conn.execute(f"DELETE FROM {table} WHERE {key_col} = ?", (key,)).rowcount
            except sqlite3.Error as exc:
                raise RuntimeError(f"memory store remove failed: {exc}") from exc
            purged = self._v2_purge_backups(table, key_col, wanted) if wanted else {}
            return {"ok": True, "removed": removed, "count": self._v2_count(table), "backups": purged}

    def _v2_purge_backups(self, table: str, key_col: str, wanted: list[str]) -> dict[str, int]:
        purged: dict[str, int] = {}
        for path in self._backup_files():
            dest = sqlite3.connect(path)
            try:
                try:
                    count = 0
                    with dest:
                        for key in wanted:
                            count += dest.execute(f"DELETE FROM {table} WHERE {key_col} = ?", (key,)).rowcount
                    if count:
                        dest.execute("VACUUM")
                    purged[path.name] = count
                except sqlite3.Error:  # a backup written before schema v2 has no such table: nothing to purge
                    purged[path.name] = 0
            finally:
                dest.close()
        return purged

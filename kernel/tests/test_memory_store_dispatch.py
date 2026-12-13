"""The kernel's `memstore.*` methods reach the SQLite memory store under the FRIDAY folder (never the checkout), the
file is created on the first call only, and a bad row is a refused request, not a stored one."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

_root = Path(tempfile.mkdtemp(prefix="friday-memstore-"))
os.environ["FRIDAY_DATA_DIR"] = str(_root / "data")
os.environ["FRIDAY_WORKSPACE_ROOT"] = str(_root)
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import main  # noqa: E402


@pytest.fixture(autouse=True, scope="module")
def _own_root(tmp_path_factory):
    """Point main's lazily opened store at a folder of this file, whatever test file imported `main` first."""
    global _root
    previous = _root
    _root = tmp_path_factory.mktemp("friday-memstore")
    mp = pytest.MonkeyPatch()
    mp.setattr(main, "WORKSPACE_ROOT", str(_root))
    mp.setattr(main, "_MEMSTORE", None)
    yield
    opened = main._MEMSTORE
    if opened is not None:
        opened.close()
    mp.undo()
    _root = previous


def call(method: str, params: dict | None = None) -> dict:
    async def send(*_args, **_kwargs):
        return None

    return asyncio.run(main.dispatch(method, params or {}, send))


def row(item_id: str, text: str) -> dict:
    body = {"id": item_id, "tier": "semantic", "title": item_id, "text": text, "updatedAt": 1}
    return {"id": item_id, "body": json.dumps(body, sort_keys=True, separators=(",", ":"))}


def test_dispatch_round_trip_under_the_friday_folder():
    path = _root / "memory" / "memory.sqlite3"
    assert call("memstore.status")["count"] == 0 and path.exists()
    assert call("memstore.upsert", {"rows": [row("a", "alpha fact"), row("b", "beta fact")]})["count"] == 2
    assert [hit["id"] for hit in call("memstore.search", {"query": "alpha"})["results"]] == ["a"]
    assert call("memstore.export")["total"] == 2
    assert call("memstore.rebuild", {"rows": [row("c", "gamma fact")], "fromJson": True})["count"] == 1
    assert call("memstore.status", {"check": True})["migratedFromJsonAt"]
    day = call("memstore.backup")
    assert day["ok"] and (_root / "backup" / "memory" / day["file"]).exists()
    gone = call("memstore.remove", {"ids": ["c"], "tombstone": True, "fingerprints": {"c": "fp1:z"}})
    assert gone["removed"] == 1
    assert call("memstore.verify_absent", {"ids": ["c"], "fingerprints": ["fp1:z"]})["absent"] is True


def test_dispatch_refuses_a_bad_row():
    with pytest.raises(ValueError):
        call("memstore.upsert", {"rows": [{"id": "x", "body": "nope"}]})


def test_dispatch_passes_the_search_options_through():
    call(
        "memstore.upsert",
        {"rows": [row("near1", "delta epsilon together"), row("far1", "delta " + "x " * 40 + "epsilon")]},
    )
    both = call("memstore.search", {"query": "delta epsilon", "near": True, "prefix": False, "timeoutMs": 2000})
    assert both["timedOut"] is False
    assert [hit["id"] for hit in both["results"]][0] == "near1"
    assert call("memstore.search", {"query": "delt", "prefix": False})["results"] == []
    assert {hit["id"] for hit in call("memstore.search", {"query": "delt"})["results"]} >= {"near1", "far1"}


def test_dispatch_reaches_the_people_commitment_and_runbook_tables():
    assert call("memstore.people.upsert", {"rows": [{"id": "p1", "name": "Rahul"}]})["count"] == 1
    assert call("memstore.commitments.upsert", {"rows": [{"id": "c1", "text": "call", "due_at": 5}]})["count"] == 1
    assert call("memstore.runbooks.upsert", {"rows": [{"app_id": "notepad", "steps": ["a"]}]})["count"] == 1
    assert call("memstore.commitments.list", {"status": "open"})["rows"][0]["id"] == "c1"
    assert call("memstore.people.remove", {"ids": ["p1"]})["removed"] == 1
    assert call("memstore.runbooks.list")["rows"][0]["steps"] == ["a"]
    with pytest.raises(ValueError):
        call("memstore.people.drop", {})

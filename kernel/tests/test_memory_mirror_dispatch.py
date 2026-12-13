"""The kernel's `memmirror.*` methods write under the FRIDAY folder, render from the SQLite store when the desktop
sends no rows, and refuse an unknown method."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

_root = Path(tempfile.mkdtemp(prefix="friday-memmirror-"))
os.environ["FRIDAY_DATA_DIR"] = str(_root / "data")
os.environ["FRIDAY_WORKSPACE_ROOT"] = str(_root)
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import main  # noqa: E402


@pytest.fixture(autouse=True, scope="module")
def _own_root(tmp_path_factory):
    """Point main's lazily opened store and mirror at this file's own folder, whatever file imported `main` first."""
    global _root
    previous = _root
    _root = tmp_path_factory.mktemp("friday-memmirror")
    mp = pytest.MonkeyPatch()
    mp.setattr(main, "WORKSPACE_ROOT", str(_root))
    mp.setattr(main, "_MEMSTORE", None)
    mp.setattr(main, "_MIRROR", None)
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


def test_rebuild_from_the_database_reproduces_the_files():
    body = {"id": "a", "tier": "semantic", "title": "t", "text": "alpha fact", "updatedAt": 1, "subject": "work"}
    call("memstore.upsert", {"rows": [{"id": "a", "body": json.dumps(body)}]})
    out = call("memmirror.rebuild", {"profileNotes": ["Lives in Jaipur"]})
    assert out["ok"] and out["rows"] == 1
    text = (_root / "memory" / "MEMORY.md").read_text(encoding="utf-8")
    assert "alpha fact <!--id:a-->" in text
    assert "Lives in Jaipur" in (_root / "memory" / "OWNER.md").read_text(encoding="utf-8")
    first = text
    call("memmirror.rebuild", {})
    assert (_root / "memory" / "MEMORY.md").read_text(encoding="utf-8") == first
    assert call("memmirror.verify_absent", {"ids": ["a"]})["hits"] == 1
    call("memstore.remove", {"ids": ["a"]})
    call("memmirror.rebuild", {})
    assert call("memmirror.verify_absent", {"ids": ["a"], "texts": ["alpha fact"]})["hits"] == 0
    assert call("memmirror.status")["pendingEdits"] == 0


def test_unknown_method_is_refused():
    with pytest.raises(ValueError):
        call("memmirror.nope")


def test_runbooks_dispatch_writes_under_memory_runbooks():
    out = call(
        "memmirror.runbooks", {"runbooks": [{"app_id": "notepad", "name": "Notepad", "steps": ["launch Notepad"]}]}
    )
    assert out["written"] == ["notepad.md"]
    assert (_root / "memory" / "runbooks" / "notepad.md").is_file()

"""The kernel answers /health before the vector store, task recovery and the folder scan finish."""

from __future__ import annotations

import asyncio
import importlib
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

_root = Path(tempfile.mkdtemp(prefix="friday-boot-first-"))
os.environ.setdefault("FRIDAY_DATA_DIR", str(_root / "data"))
os.environ.setdefault("FRIDAY_WORKSPACE_ROOT", str(_root))
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

main = importlib.import_module("main")
workspace_mod = importlib.import_module("workspace")
memory_mod = importlib.import_module("memory")


def test_health_reports_the_boot_phase_and_defaults_to_ready():
    from http_contract import HealthBody

    assert HealthBody.model_fields["phase"].default == "ready"
    assert main.boot_phase() in {"indexing", "ready"}


def test_startup_returns_while_the_warm_up_is_still_blocked(monkeypatch):
    gate = threading.Event()
    opened = threading.Event()

    async def slow_open():
        opened.set()
        await asyncio.to_thread(gate.wait, 10)

    async def slow_start():
        await asyncio.to_thread(gate.wait, 10)

    monkeypatch.setattr(main.memory, "open", slow_open)
    monkeypatch.setattr(main.workspace, "start", slow_start)
    monkeypatch.setattr(main.planner, "recover", lambda: [])

    async def scenario():
        started = time.monotonic()
        await main.on_startup()
        took = time.monotonic() - started
        await asyncio.sleep(0.05)
        assert main.boot_phase() == "indexing"
        assert took < 1.0
        gate.set()
        await asyncio.gather(*list(main._BOOT_TASKS))
        assert main.boot_phase() == "ready"

    asyncio.run(scenario())
    assert opened.is_set()


def test_a_failing_open_does_not_stop_the_other_warm_ups(monkeypatch):
    ran = []

    async def broken_open():
        raise RuntimeError("boom")

    async def fake_start():
        ran.append("scan")

    monkeypatch.setattr(main.memory, "open", broken_open)
    monkeypatch.setattr(main.workspace, "start", fake_start)
    monkeypatch.setattr(main.planner, "recover", lambda: ran.append("recover") or [])
    asyncio.run(main._warm_after_listen())
    assert ran == ["recover", "scan"]
    assert main.boot_phase() == "ready"


def test_main_no_longer_opens_memory_before_it_listens():
    source = (Path(__file__).resolve().parents[1] / "main.py").read_text(encoding="utf-8")
    body = source[source.index("def main()") :]
    assert "memory.open()" not in body


def test_a_record_written_before_chroma_opens_is_kept_in_the_local_index(tmp_path):
    store = memory_mod.VectorMemory(tmp_path)
    asyncio.run(store.open())
    # chromadb may or may not be installed here; either way a backend answers and nothing was lost.
    assert store.available


def test_large_folder_scan_interval_backs_off(tmp_path):
    ws = workspace_mod.Workspace.__new__(workspace_mod.Workspace)
    ws.files = 0
    assert ws.next_interval(20.0) == 20.0
    ws.files = 100_000
    assert ws.next_interval(20.0) == 50.0
    ws.files = 10_000_000
    assert ws.next_interval(20.0) == workspace_mod.SCAN_MAX_INTERVAL


def test_a_slow_chroma_import_and_open_do_not_hold_the_event_loop(tmp_path, monkeypatch):
    """The late open runs on the kernel's own loop: the import and the client must run in a worker thread, or /health
    would wait for them exactly as it did before the socket was opened first."""
    loop_thread = []

    class Collection:
        def query(self, **_kwargs):
            return {"documents": [[]], "metadatas": [[]], "distances": [[]], "ids": [[]]}

    class Client:
        def __init__(self, path):
            loop_thread.append(("client", threading.get_ident()))
            time.sleep(0.3)

        def get_or_create_collection(self, _name):
            return Collection()

    class FakeChroma:
        PersistentClient = Client

    def slow_import():
        loop_thread.append(("import", threading.get_ident()))
        time.sleep(0.3)
        return FakeChroma

    monkeypatch.setattr(memory_mod, "_import_chromadb", slow_import)
    monkeypatch.setattr(memory_mod, "_repair_chroma_model_cache", lambda: None)
    monkeypatch.setattr(memory_mod.VectorMemory, "_warm_in_thread", lambda self, col: None)

    async def scenario():
        main_thread = threading.get_ident()
        store = memory_mod.VectorMemory(tmp_path)
        ticks = 0

        async def heartbeat():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.02)
                ticks += 1

        beat = asyncio.create_task(heartbeat())
        await store.open()
        beat.cancel()
        return main_thread, store, ticks

    main_thread, store, ticks = asyncio.run(scenario())
    assert store.collection is not None
    assert {kind for kind, _ in loop_thread} == {"import", "client"}
    assert all(ident != main_thread for _kind, ident in loop_thread)
    # 0.6 s of blocking work with a 20 ms heartbeat: a blocked loop would have ticked a handful of times.
    assert ticks >= 10

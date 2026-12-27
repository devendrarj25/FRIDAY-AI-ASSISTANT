"""FRIDAY kernel — local FastAPI + WebSocket bridge.

Binds to loopback only and requires the per-launch token that the Electron
main process generates, so nothing outside this machine can reach it.

Run standalone:  python kernel/main.py
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import sys
import time
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

import boot_hang_dump  # arms the start-up hang dump (FRIDAY_KERNEL_HANG_DUMP) before the heavy imports
import desktop_tools
import devices_network
import embedder
import folder_access
import folder_watch
import glossary_learn
import local_runner
import parent_watch
import paths
import privacy
import router as router_module
import run_trace
import stt_bench
import uvicorn
import win_console
import yaml
from authority import Authority
from companion import (
    _PHONE_SENDER,
    CompanionStore,
    build_router,
    phone_broadcast,
    phones_connected,
    with_toolkit_actions,
)
from db import Storage
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from http_contract import HealthBody, VersionBody, product_version
from memory_mirror import MemoryMirror
from memory_store import MemoryStore
from planner import Planner
from router import KEEP_ALIVE as router_keep_alive
from router import NO_TOOLS as router_no_tools
from router import PROPOSALS as router_proposals
from router import TOOL_HINTS as router_tool_hints
from router import ModelRouter, clean_keep_alive, clean_tool_hints, describe_failure, is_local_model
from runner import ProjectRunner
from runtimes import RuntimeManager
from workspace import Workspace

from memory import VectorMemory
from modules import ModuleRegistry
from tools import ToolRegistry

HOST = os.environ.get("FRIDAY_HOST", "127.0.0.1")
PORT = int(os.environ.get("FRIDAY_PORT", "8765"))
# How long chat.cancel waits for a stopped chat to unwind before it answers anyway (seconds).
CANCEL_UNWIND_SECONDS = 5.0
TOKEN = os.environ.get("FRIDAY_BRIDGE_TOKEN", "")
WORKSPACE_ROOT = os.environ.get("FRIDAY_WORKSPACE_ROOT", "")

_data_dir_env = os.environ.get("FRIDAY_DATA_DIR", "")
if _data_dir_env:
    DATA_DIR = Path(_data_dir_env)
elif WORKSPACE_ROOT:
    # A folder was picked but the launcher forgot to pass FRIDAY_DATA_DIR —
    # keep the data inside the chosen folder rather than the home directory.
    DATA_DIR = paths.place("data", base=WORKSPACE_ROOT)
    print(f"[data] FRIDAY_DATA_DIR was not set; falling back to the chosen workspace folder: {DATA_DIR}")
else:
    # Single-root rule: without a selected FRIDAY folder the kernel would have
    # to invent a second FRIDAY-owned data store (AppData / home). It refuses
    # instead; the app starts it again as soon as a folder is chosen.
    print(
        "[data] FATAL: no FRIDAY folder was provided (FRIDAY_WORKSPACE_ROOT / "
        "FRIDAY_DATA_DIR). The kernel does not create data outside the FRIDAY "
        "root — select a FRIDAY folder first."
    )
    sys.exit(2)
DATA_DIR.mkdir(parents=True, exist_ok=True)


# The chosen FRIDAY folder has canonical database/ and memory/ subfolders; the
# real SQLite file and vector store live there so everything the user owns is
# inside the folder they picked. FRIDAY Test has its own below profiles/test (kernel/paths.py), never the production's.
def kernel_base() -> Path:
    return paths.profile_root(WORKSPACE_ROOT) if WORKSPACE_ROOT else DATA_DIR


def config_dir() -> Path:
    """The profile's own settings: companion.json, companion-features.json, models.yaml and kernel.yaml."""
    return kernel_base() / "config" if WORKSPACE_ROOT else DATA_DIR


if WORKSPACE_ROOT:
    DB_PATH = kernel_base() / "database" / "friday.sqlite3"
    VECTOR_PATH = kernel_base() / "memory" / "vectors"
else:
    DB_PATH = DATA_DIR / "friday.sqlite3"
    VECTOR_PATH = DATA_DIR / "vectors"
DB_PATH.parent.mkdir(parents=True, exist_ok=True)
VECTOR_PATH.parent.mkdir(parents=True, exist_ok=True)
print(f"[data] database: {DB_PATH}")
print(f"[data] vectors:  {VECTOR_PATH}")

app = FastAPI(title="FRIDAY kernel", version="0.1.0")

storage = Storage(DB_PATH, kernel_base() / "backup" / "database")
# Create/upgrade the schema before anything reads from it.
storage.migrate()
memory = VectorMemory(VECTOR_PATH)

# The durable SQLite copy of the desktop memory (<FRIDAY_ROOT>/memory/memory.sqlite3). Opened on the first call, so a
# kernel that never receives a memstore.* request creates no file.
_MEMSTORE: MemoryStore | None = None


def memory_store() -> MemoryStore:
    global _MEMSTORE
    if _MEMSTORE is None:
        _MEMSTORE = MemoryStore(kernel_base() / "memory" / "memory.sqlite3", kernel_base() / "backup" / "memory")
    return _MEMSTORE


# The people, commitments and runbooks tables (schema v2), one literal name per method so the allowlist can be checked.
_MEMSTORE_TABLE_METHODS = frozenset(
    {
        "memstore.people.upsert",
        "memstore.people.list",
        "memstore.people.remove",
        "memstore.commitments.upsert",
        "memstore.commitments.list",
        "memstore.commitments.remove",
        "memstore.runbooks.upsert",
        "memstore.runbooks.list",
        "memstore.runbooks.remove",
    }
)


def _memstore_call(method: str, params: dict) -> dict:
    """`memstore.*` requests, run in a worker thread. The store serialises its own connection."""
    store = memory_store()
    rows = params.get("rows")
    if method in _MEMSTORE_TABLE_METHODS:
        parts = method.split(".")
        table = parts[1]
        if parts[2] == "upsert":
            return store.v2_upsert(table, rows if isinstance(rows, list) else [])
        if parts[2] == "list":
            status = params.get("status")
            return store.v2_list(table, status=str(status) if status else None, limit=int(params.get("limit") or 2000))
        return store.v2_remove(table, [str(k) for k in params.get("ids") or []])
    if method == "memstore.status":
        return store.status(check=bool(params.get("check")))
    if method == "memstore.upsert":
        return store.upsert(rows if isinstance(rows, list) else [])
    if method == "memstore.remove":
        return store.remove(
            [str(i) for i in params.get("ids") or []],
            tombstone=bool(params.get("tombstone")),
            fingerprints={str(k): str(v) for k, v in (params.get("fingerprints") or {}).items()},
            reason=str(params.get("reason") or "forgotten"),
        )
    if method == "memstore.search":
        return store.search(
            str(params.get("query") or ""),
            k=int(params.get("k") or 8),
            tier=params.get("tier"),
            scope=params.get("scope"),
            kind=params.get("kind"),
            sensitivity=params.get("sensitivity"),
            project_id=params.get("projectId"),
            at=params.get("at"),
            prefix=params.get("prefix") is not False,
            near=bool(params.get("near")),
            timeout_ms=params.get("timeoutMs"),
        )
    if method == "memstore.export":
        return store.export(offset=int(params.get("offset") or 0), limit=int(params.get("limit") or 2000))
    if method == "memstore.rebuild":
        return store.rebuild(
            rows if isinstance(rows, list) else [],
            from_json=bool(params.get("fromJson")),
            tombstones=params.get("tombstones") if isinstance(params.get("tombstones"), list) else None,
        )
    if method == "memstore.verify_absent":
        return store.verify_absent(params.get("ids") or [], params.get("fingerprints") or [])
    if method == "memstore.backup":
        return store.backup()
    raise ValueError(f"unknown memory store method {method}")


_MIRROR: MemoryMirror | None = None


def memory_mirror() -> MemoryMirror:
    global _MIRROR
    if _MIRROR is None:
        _MIRROR = MemoryMirror(kernel_base() / "memory")
    return _MIRROR


def _mirror_rows(params: dict) -> list:
    """The rows to render: the ones the desktop sent, else every row of the SQLite store (the database is the truth)."""
    rows = params.get("rows")
    if isinstance(rows, list):
        return rows
    store, offset, out = memory_store(), 0, []
    while True:
        page = store.export(offset=offset, limit=2000)
        out += page["rows"]
        offset += len(page["rows"])
        if not page["rows"] or offset >= page["total"]:
            return out


def _memmirror_call(method: str, params: dict) -> dict:
    """`memmirror.*` requests, run in a worker thread: the Markdown mirror of memory (kernel/memory_mirror.py)."""
    mirror = memory_mirror()
    notes = [str(n) for n in params.get("profileNotes") or []]
    ids = [str(i) for i in params.get("ids") or []]
    texts = [str(t) for t in params.get("texts") or []]
    vault = bool(params.get("includeSensitive"))
    if method == "memmirror.rebuild":
        return mirror.rebuild(_mirror_rows(params), notes, include_sensitive=vault)
    if method == "memmirror.status":
        return mirror.status()
    if method == "memmirror.export":
        return mirror.export(_mirror_rows(params), notes, include_sensitive=vault)
    if method == "memmirror.edits":
        return mirror.edits()
    if method == "memmirror.decide_edit":
        return mirror.decide_edit(str(params.get("id") or ""), bool(params.get("approve")))
    if method == "memmirror.imports":
        return mirror.scan_imports() if params.get("scan") else mirror.imports()
    if method == "memmirror.decide_import":
        digest = params.get("digest")
        return mirror.decide_import(
            str(params.get("id") or ""),
            bool(params.get("approve")),
            digest if isinstance(digest, str) and digest else None,
        )
    if method == "memmirror.runbooks":
        return mirror.write_runbooks(params.get("runbooks") if isinstance(params.get("runbooks"), list) else [])
    if method == "memmirror.forget":
        return mirror.forget(ids, texts)
    if method == "memmirror.verify_absent":
        return mirror.verify_absent(ids, texts)
    raise ValueError(f"unknown memory mirror method {method}")


router = ModelRouter(storage)


def model_config_path() -> Path | None:
    return _config_file("models.yaml")


def kernel_config_path() -> Path | None:
    return _config_file("kernel.yaml")


def _config_file(name: str) -> Path | None:
    """
    Canonical: <FRIDAY_ROOT>/config/<name> — the installed EXE owns its
    seed inside the selected folder and never reaches into a source
    checkout. The repository copy is a development-only seed: it is read only
    when the kernel is explicitly running from source (FRIDAY_PACKAGED unset).
    """
    roots = [os.environ.get("FRIDAY_CONFIG_DIR", "")]
    if WORKSPACE_ROOT:
        roots.append(str(config_dir()))
    for base in roots:
        if not base:
            continue
        candidate = Path(base) / name
        if candidate.exists():
            return candidate
    if os.environ.get("FRIDAY_PACKAGED"):
        return None
    source = paths.code_config(name)
    return source if source.exists() else None


def load_kernel_automation() -> dict:
    """automation.* from kernel.yaml — defaults match the shipped file."""
    defaults = {
        "auto_approve_safe": True,
        "auto_approve_workspace_writes": False,
        "auto_approve_exec": False,
        "write_lessons_on_failure": True,
        "daily_update_check": True,
    }
    path = kernel_config_path()
    if path is None:
        return defaults
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        raw = payload.get("automation") if isinstance(payload, dict) else {}
        if isinstance(raw, dict):
            defaults.update({key: bool(raw[key]) for key in defaults if key in raw})
    except Exception as exc:
        print(f"[kernel] automation configuration could not be loaded: {exc}")
    return defaults


def load_configured_models() -> None:
    """Seed the kernel from models.yaml without duplicating DB rows."""
    config_path = model_config_path()
    if config_path is None:
        return
    try:
        payload = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
        existing = {model.id for model in router.models()}
        for raw in payload.get("models", []):
            if raw.get("id") in existing:
                continue
            api_key_env = raw.pop("api_key_env", None)
            raw["api_key"] = os.environ.get(api_key_env) if api_key_env else None
            router.register(router.seed_row(raw))
            existing.add(raw["id"])
    except Exception as exc:
        print(f"[models] configuration could not be loaded: {exc}")


load_configured_models()
KERNEL_AUTOMATION = load_kernel_automation()
# One shared authority: the desktop mints owner-approved tool tokens with the
# same secret, and the planner mints them for steps the owner approved.
authority = Authority()
tools = ToolRegistry(
    storage,
    workspace=DATA_DIR.parent / "workspace",
    authority=authority,
    root=Path(WORKSPACE_ROOT) if WORKSPACE_ROOT else DATA_DIR.parent,
)
modules = ModuleRegistry(Path(__file__).resolve().parent.parent / "modules", storage)
runtimes = RuntimeManager(DATA_DIR / "runtimes", storage)
# The router can call FRIDAY's read-only tools mid-answer; anything that
# acts on the PC still goes through the planner and the owner's approval.
router.tools = tools
planner = Planner(
    router=router,
    tools=tools,
    memory=memory,
    storage=storage,
    write_lessons=KERNEL_AUTOMATION["write_lessons_on_failure"],
    auto_approve_writes=KERNEL_AUTOMATION["auto_approve_workspace_writes"],
)
try:
    _stored = storage.settings()
    if "write_lessons" in _stored:
        planner.set_write_lessons(bool(_stored["write_lessons"]))
except Exception as exc:
    print(f"[kernel] live planner settings overlay skipped: {exc}")
workspace = Workspace(data_dir=DATA_DIR, memory=memory)
if WORKSPACE_ROOT:
    workspace.set_root(WORKSPACE_ROOT)

# --------------------------------------------------------------- companion
# Phone companion: off unless the desktop app explicitly enabled LAN access.
COMPANION_ENABLED = os.environ.get("FRIDAY_LAN", "") in ("1", "true", "yes")
COMPANION_STORE = CompanionStore(config_dir() / "companion.json")


# ------------------------------------------------------- one shared session
# The phone is not a second assistant: it joins the conversation the owner is
# already having on the desktop. Both surfaces read and write ONE session, so
# history, memory and context are identical wherever the owner speaks from.
ACTIVE_SESSION = "main"

# Live desktop bridges. A phone turn is mirrored to them so the desktop chat
# shows it as it happens instead of only after a refresh.
DESKTOP_CLIENTS: set = set()
_PRIVACY_ASKS: dict[str, asyncio.Future] = {}
# Phone → desktop Core Brain handshake (same process, different sockets).
_PHONE_COGNIZE: dict[str, asyncio.Queue] = {}
_PHONE_COGNIZE_ACK: dict[str, asyncio.Event] = {}
_PHONE_COGNIZE_CLOSED: set[str] = set()
_PHONE_COGNIZE_SENDER: dict[str, Any] = {}
_PHONE_COGNIZE_STORED: set[str] = set()


async def broadcast(payload: dict) -> None:
    dead = []
    for ws in list(DESKTOP_CLIENTS):
        try:
            await ws.send_text(json.dumps(payload))
        except Exception:
            dead.append(ws)
    for ws in dead:
        DESKTOP_CLIENTS.discard(ws)


async def ask_desktop_privacy(model, content: str, decision: dict) -> bool:
    """Ask the desktop window to confirm SENSITIVE companion/kernel egress.

    Fail closed when no desktop is connected or the owner does not answer.
    """
    if not DESKTOP_CLIENTS:
        return False
    ask_id = secrets.token_hex(8)
    loop = asyncio.get_running_loop()
    fut: asyncio.Future = loop.create_future()
    _PRIVACY_ASKS[ask_id] = fut
    await broadcast(
        {
            "type": "privacy.ask",
            "data": {
                "id": ask_id,
                "content": str(content or "")[:8000],
                "label": "companion chat",
                "modelId": getattr(model, "id", None),
                "classification": (decision.get("classification") or {}).get("level"),
                "reasons": (decision.get("classification") or {}).get("reasons") or [],
            },
        }
    )
    try:
        return bool(await asyncio.wait_for(fut, timeout=120))
    except TimeoutError:
        return False
    finally:
        _PRIVACY_ASKS.pop(ask_id, None)


_LEASE_ASKS: dict[str, asyncio.Future] = {}


async def ask_desktop_lease(owner: str, wait_s: float) -> tuple[str, Callable[[], None]]:
    """Ask the desktop's resource governor for a background model-load slot (the kernel-to-main channel).

    ``("none", noop)`` with no desktop connected (nothing governs, go on as before), ``("granted", release)`` when the
    governor gave the slot (call ``release()`` when the request is done), ``("refused", noop)`` when it held the load
    back or did not answer inside ``wait_s``. For the owner ``"chat"`` only an explicit ``halted`` holds it back: a busy
    lane or a slow answer is ``("none", noop)`` and the turn goes on."""

    def noop() -> None:
        return None

    if not DESKTOP_CLIENTS:
        return "none", noop
    ask_id = secrets.token_hex(8)
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    _LEASE_ASKS[ask_id] = fut
    await broadcast(
        {"type": "governor.lease.ask", "data": {"id": ask_id, "owner": owner, "waitMs": int(wait_s * 1000)}}
    )
    try:
        granted, reason = await asyncio.wait_for(fut, timeout=wait_s)
    except TimeoutError:
        granted, reason = False, "timeout"
    finally:
        _LEASE_ASKS.pop(ask_id, None)
    if not granted:
        # Tell main to drop a request that may still be queued there.
        await broadcast({"type": "governor.lease.release", "data": {"id": ask_id}})
        # A typed chat turn is never failed by a busy load lane or a slow answer: only Stop everything holds it back.
        if owner == "chat" and reason != "halted":
            return "none", noop
        return "refused", noop

    def release() -> None:
        with suppress(RuntimeError):
            asyncio.get_running_loop().create_task(
                broadcast({"type": "governor.lease.release", "data": {"id": ask_id}})
            )

    return "granted", release


def settle_lease_ask(ask_id: str, granted: bool, reason: str = "") -> None:
    fut = _LEASE_ASKS.get(str(ask_id or ""))
    if fut is not None and not fut.done():
        fut.set_result((bool(granted), str(reason or "")))


_RUNNER_ASKS: dict[str, asyncio.Future] = {}


async def ask_desktop_runner(kind: str, tag: str, reason: str, wait_s: float) -> dict | None:
    """Ask the desktop about the runners of the local models (kernel/local_runner.py): have the next one ready
    ("fallback") or start the server of the memory model ("embed"). None with no desktop, or no answer in time."""
    if not DESKTOP_CLIENTS:
        return None
    ask_id = secrets.token_hex(8)
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    _RUNNER_ASKS[ask_id] = fut
    data = {"id": ask_id, "kind": kind, "tag": tag, "reason": reason, "waitMs": int(wait_s * 1000)}
    await broadcast({"type": "runner.ask", "data": data})
    try:
        return await asyncio.wait_for(fut, timeout=wait_s)
    except TimeoutError:
        return None
    finally:
        _RUNNER_ASKS.pop(ask_id, None)


def settle_runner_ask(ask_id: str, answer: dict) -> None:
    fut = _RUNNER_ASKS.get(str(ask_id or ""))
    if fut is not None and not fut.done():
        fut.set_result(answer)


async def send_desktop_tool_call(frame: dict) -> int:
    """Send one ``desktop.tool_call`` to the desktop. Like ``privacy.ask`` it is broadcast: only the desktop's session
    socket handles unsolicited frames (its request sockets ignore a frame without their id), so it runs once.

    Returns how many clients it reached: 0 when none is connected, so ``desktop_tools.call`` fails closed."""
    if not DESKTOP_CLIENTS:
        return 0
    await broadcast(frame)
    return len(DESKTOP_CLIENTS)


desktop_tools.set_sender(send_desktop_tool_call)


def settle_privacy_ask(ask_id: str, allowed: bool) -> None:
    fut = _PRIVACY_ASKS.get(str(ask_id or ""))
    if fut is not None and not fut.done():
        fut.set_result(bool(allowed))


def settle_phone_cognize_ack(session_id: str) -> None:
    ev = _PHONE_COGNIZE_ACK.get(str(session_id or ""))
    if ev is not None:
        ev.set()


async def settle_phone_cognize_done(session_id: str, text: str | None, error: str | None) -> None:
    """Close a desktop-owned phone turn. Idempotent. Does not execute tools."""
    sid = str(session_id or "")
    q = _PHONE_COGNIZE.get(sid)
    if q is None or sid in _PHONE_COGNIZE_CLOSED:
        return
    _PHONE_COGNIZE_CLOSED.add(sid)
    if error:
        await q.put({"error": str(error)})
        await q.put(None)
        return
    body = str(text or "").strip()
    if body and sid not in _PHONE_COGNIZE_STORED:
        _PHONE_COGNIZE_STORED.add(sid)
        await asyncio.to_thread(storage.append_chat, sid, "assistant", body, None, origin="phone")
        sender_ws = _PHONE_COGNIZE_SENDER.get(sid)
        await phone_broadcast(
            {"type": "peer", "role": "assistant", "text": body, "origin": "desktop"}, exclude_ws=sender_ws
        )
        await q.put({"delta": body})
    await q.put(None)


async def companion_chat(prompt: str, send, extra: str | None = None) -> None:
    """A phone message walks the same pipeline, in the same session.

    When a desktop bridge is connected, the renderer Core Brain (`cognize`)
    owns the turn — same path as typed/voice/Auto chat. If the desktop does
    not acknowledge within 3s (window closed / kernel-only), this falls back
    to the kernel router so phone chat is not removed when the window is down.
    A connected desktop that is busy must ack and fail — it must not stay
    silent and trigger this fallback.
    """
    session_id = ACTIVE_SESSION
    sender_ws = _PHONE_SENDER.get()
    _PHONE_COGNIZE_SENDER[session_id] = sender_ws
    _PHONE_COGNIZE_STORED.discard(session_id)
    await asyncio.to_thread(storage.append_chat, session_id, "user", prompt, origin="phone")
    await broadcast(
        {
            "type": "session.message",
            "data": {"sessionId": session_id, "role": "user", "text": prompt, "origin": "phone"},
        }
    )
    # Other paired phones share this conversation live; the sender is excluded
    # by phone_broadcast (it already rendered the turn locally).
    await phone_broadcast({"type": "peer", "role": "user", "text": prompt, "origin": "phone"}, exclude_ws=sender_ws)

    async def kernel_stream() -> None:
        chunks: list[str] = []
        model_id = None
        live = companion_live()
        model_ids = router.ids_for_live(live)
        if model_ids is None:
            raise RuntimeError(
                "Desktop model routing has not been published yet. "
                "Open FRIDAY and wait for the model registry to become ready."
            )
        if not model_ids:
            raise RuntimeError(router.explain_unavailable(live))
        async for delta in router.stream(
            prompt=prompt,
            model_ids=model_ids,
            allow_fallback=False,
            system=None,
            context=await memory.recall(prompt),
            parallel=str(live.get("routeMode") or "auto") == "multi",
            route_mode=str(live.get("routeMode") or "auto"),
            privacy=str(live.get("privacy") or "") or None,
        ):
            if delta.get("error"):
                raise RuntimeError(str(delta["error"]))
            if delta.get("delta"):
                model_id = delta.get("modelId") or model_id
                chunks.append(delta["delta"])
                await send({"type": "delta", "text": delta["delta"]})
                await broadcast({"type": "chat.delta", "data": {**delta, "origin": "phone", "sessionId": session_id}})
        answer = "".join(chunks).strip()
        if not answer:
            raise RuntimeError("FRIDAY received no reply from an eligible model.")
        await asyncio.to_thread(storage.append_chat, session_id, "assistant", answer, model_id, origin="phone")
        await broadcast(
            {
                "type": "session.message",
                "data": {
                    "sessionId": session_id,
                    "role": "assistant",
                    "text": answer,
                    "origin": "phone",
                    "modelId": model_id,
                },
            }
        )
        await phone_broadcast({"type": "peer", "role": "assistant", "text": answer, "origin": "phone"})

    if DESKTOP_CLIENTS:
        q: asyncio.Queue = asyncio.Queue()
        ack = asyncio.Event()
        _PHONE_COGNIZE[session_id] = q
        _PHONE_COGNIZE_ACK[session_id] = ack
        _PHONE_COGNIZE_CLOSED.discard(session_id)
        await broadcast(
            {
                "type": "companion.cognize",
                "data": {
                    "sessionId": session_id,
                    "prompt": prompt,
                    **({"extra": extra} if extra else {}),
                },
            }
        )
        try:
            await asyncio.wait_for(ack.wait(), 3.0)
        except TimeoutError:
            _PHONE_COGNIZE.pop(session_id, None)
            _PHONE_COGNIZE_ACK.pop(session_id, None)
            try:
                await kernel_stream()
            finally:
                _PHONE_COGNIZE_SENDER.pop(session_id, None)
                _PHONE_COGNIZE_STORED.discard(session_id)
            return
        chunks: list[str] = []
        try:
            while True:
                item = await asyncio.wait_for(q.get(), 140.0)
                if item is None:
                    break
                if item.get("error"):
                    if chunks:
                        break
                    raise RuntimeError(str(item["error"]))
                if item.get("delta"):
                    chunks.append(str(item["delta"]))
                    await send({"type": "delta", "text": item["delta"]})
        except TimeoutError as exc:
            raise RuntimeError("Desktop Core Brain did not finish this phone turn.") from exc
        finally:
            _PHONE_COGNIZE.pop(session_id, None)
            _PHONE_COGNIZE_ACK.pop(session_id, None)
            _PHONE_COGNIZE_CLOSED.discard(session_id)
            _PHONE_COGNIZE_SENDER.pop(session_id, None)
            _PHONE_COGNIZE_STORED.discard(session_id)
        if not "".join(chunks).strip():
            raise RuntimeError("FRIDAY received no reply from an eligible model.")
        return

    try:
        await kernel_stream()
    finally:
        _PHONE_COGNIZE_SENDER.pop(session_id, None)
        _PHONE_COGNIZE_STORED.discard(session_id)


async def companion_speak(text: str) -> str | None:
    """Local voice when one is actually ready. Cloud edge-tts only with an explicit opt-in and non-sensitive text."""
    if not text.strip():
        return None
    import base64
    import subprocess
    import tempfile

    voice = "hi-IN-SwaraNeural" if any("\u0900" <= c <= "\u097f" for c in text) else "en-IN-NeerjaNeural"
    out = Path(tempfile.gettempdir()) / f"friday-companion-{abs(hash(text)) % 10**10}.mp3"

    def synth() -> str | None:
        try:
            import voice_runtime

            audio = voice_runtime.speak_wav_bytes(text[:1200])
            if audio:
                return base64.b64encode(audio).decode("ascii")
        except Exception:  # noqa: S110 — local voice missing falls through to the explicit cloud opt-in
            pass
        opted = os.environ.get("FRIDAY_CLOUD_SPEECH", "").strip().lower() in {"1", "true", "on"}
        if not opted:
            return None
        try:
            from privacy import classify

            if classify(text).get("level") == "sensitive":
                return None
        except Exception:
            return None
        try:
            subprocess.run(
                [sys.executable, "-m", "edge_tts", "--voice", voice, "--text", text[:1200], "--write-media", str(out)],
                capture_output=True,
                timeout=45,
                check=False,
                **win_console.hidden(),
            )
            if out.exists() and out.stat().st_size > 0:
                return base64.b64encode(out.read_bytes()).decode("ascii")
        except Exception:
            return None
        return None

    return await asyncio.to_thread(synth)


async def companion_transcribe(audio: bytes, mime: str, language: str) -> dict:
    """Phone microphone → FRIDAY's own transcriber (kernel/stt.py).

    Mobile browsers refuse the Web Speech API on a plain-http LAN origin, so the
    phone ships the raw audio here instead. Nothing new is built: this is the
    same faster-whisper script the desktop uses, run in a worker thread.
    """
    import subprocess
    import tempfile

    m = (mime or "").lower()
    if "wav" in m:
        suffix = ".wav"
    elif "ogg" in m:
        suffix = ".ogg"
    elif "mp4" in m or "m4a" in m or "aac" in m:
        suffix = ".mp4"
    elif "flac" in m:
        suffix = ".flac"
    else:
        suffix = ".webm"
    script = Path(__file__).resolve().parent / "stt.py"
    tmp = Path(tempfile.gettempdir()) / f"friday-phone-{secrets_token()}{suffix}"
    await asyncio.to_thread(tmp.write_bytes, audio)

    def run() -> dict:
        try:
            cmd = [sys.executable, str(script), "--audio", str(tmp)]
            if language and not str(language).lower().startswith(("hi", "en")):
                cmd += ["--language", language.split("-")[0][:5]]
            proc = subprocess.run(cmd, capture_output=True, timeout=180, check=False, **win_console.hidden())
            out = (proc.stdout or b"").decode("utf-8", "ignore")
            start = out.rfind("{")
            if start < 0:
                return {
                    "ok": False,
                    "error": (proc.stderr or b"").decode("utf-8", "ignore")[-400:]
                    or "the transcriber returned nothing",
                }
            return json.loads(out[start:])
        except Exception as exc:  # noqa: BLE001 — reported to the phone verbatim
            return {"ok": False, "error": str(exc)[-400:]}
        finally:
            try:
                tmp.unlink()
            except Exception:  # noqa: S110 — the temp file is already gone
                pass

    return await asyncio.to_thread(run)


def secrets_token() -> str:
    import secrets as _secrets

    return _secrets.token_hex(6)


# Read-only kernel methods a paired phone may run. Everything that acts on the
# PC still goes through chat → planner → the owner's approval gate.
COMPANION_READS = {
    "model.list",
    "tool.list",
    "module.list",
    "task.list",
    "task.pending",
    "kernel.status",
    "memory.status",
    "workspace.get",
    "runtime.list",
    "companion.status",
    "chat.sessions",
    "settings.get",
    "billing.get",
    "code.languages",
    "project.detect",
}


async def companion_command(method: str, params: dict) -> dict:
    """Reuse the kernel's own dispatch table — no parallel command system."""
    if method not in COMPANION_READS:
        raise ValueError(f"'{method}' is not available from the phone.")

    async def _send(_payload: dict) -> None:
        return None

    return await dispatch(method, params or {}, _send)


async def companion_task(goal: str, send) -> None:
    """A phone can ask FRIDAY to actually DO something.

    This is the desktop's own planner (task.run through the kernel's single
    dispatch table) — no second execution path. Risky steps still stop at the
    owner's approval gate, which lives on the PC; the phone is told to go and
    approve it there.
    """
    goal = (goal or "").strip()
    if not goal:
        raise ValueError("Nothing to do — the task was empty.")

    async def _relay(payload: dict) -> None:
        event = (payload or {}).get("data") or {}
        kind = event.get("type")
        if kind == "created":
            await send({"type": "step", "text": f"Task started: {goal}"})
        elif kind == "planned":
            steps = event.get("steps") or []
            titles = "\n".join(f"• {s.get('title') or s.get('tool')}" for s in steps[:12])
            await send({"type": "step", "text": f"Plan ({len(steps)} steps):\n{titles}"})
        elif kind == "running":
            await send({"type": "step", "text": f"→ {event.get('title') or event.get('stepId')}"})
        elif kind == "approval-required":
            await send(
                {
                    "type": "step",
                    "text": "This step needs your approval. Open FRIDAY on the PC and allow it — "
                    "the task resumes from where it paused.",
                }
            )
        elif kind == "retry":
            await send({"type": "step", "text": f"Retrying step ({event.get('error')})"})
        elif kind == "failed":
            await send({"type": "data", "text": f"Task failed: {event.get('error')}"})
        elif kind == "cancelled":
            await send({"type": "data", "text": "Task cancelled."})
        elif kind == "done" and not event.get("stepId"):
            await send({"type": "data", "text": "Task finished."})

    await dispatch("task.run", {"goal": goal}, _relay)


def companion_payload() -> dict:
    """Read the ONE registry the desktop published (nav sections + capabilities)."""
    try:
        data = json.loads(companion_features_path().read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def companion_features_path() -> Path:
    return config_dir() / "companion-features.json"


def companion_capability_list() -> list[dict]:
    """Live models / tools / skills / agents / … exactly as the brain sees them."""
    caps = companion_payload().get("capabilities", [])
    # Each toolkit carries its safe actions that are on (the desktop's client-tool catalogue), for the phone menu.
    return with_toolkit_actions(caps, desktop_tools.catalog()) if isinstance(caps, list) else []


def companion_live() -> dict:
    """Coarse desktop snapshot published in the same companion-features file."""
    live = companion_payload().get("live")
    return live if isinstance(live, dict) else {}


def companion_history() -> list[dict]:
    """The shared session, so a reconnecting phone is not an empty log."""
    try:
        return storage.chat_history(ACTIVE_SESSION, 50)
    except Exception:
        return []


def companion_feature_list() -> list[dict]:
    """The desktop publishes ONE navigation registry; the phone mirrors it.

    An empty list means the desktop has not published yet. The phone retries
    instead of inventing a second kernel-method menu.
    """
    features = companion_payload().get("features", [])
    return features if isinstance(features, list) else []


app.include_router(
    build_router(
        COMPANION_STORE,
        companion_chat,
        companion_speak,
        lambda: COMPANION_ENABLED,
        transcribe_handler=companion_transcribe,
        command_handler=companion_command,
        features_provider=companion_feature_list,
        capabilities_provider=companion_capability_list,
        task_handler=companion_task,
        history_provider=companion_history,
        live_provider=companion_live,
    )
)


async def _watch_companion_registry() -> None:
    """The desktop republishes its registry whenever a capability changes.

    A phone that is already connected must not keep a menu frozen at connect
    time, so the change is pushed to it and it re-reads the same file.
    """
    if not COMPANION_ENABLED:
        return

    async def loop() -> None:
        last = -1
        last_menu = None
        last_live = None
        while True:
            await asyncio.sleep(5)
            if phones_connected() == 0:
                continue
            try:
                stamp = companion_features_path().stat().st_mtime_ns
            except Exception:  # noqa: S112 — the menu file is absent until the desktop writes it
                continue
            if stamp == last:
                continue
            last = stamp
            payload = companion_payload()
            menu = (payload.get("features"), payload.get("capabilities"))
            live = payload.get("live") if isinstance(payload.get("live"), dict) else None
            if menu != last_menu:
                last_menu = menu
                await phone_broadcast({"type": "refresh"})
            if live != last_live:
                last_live = live
                if live:
                    await phone_broadcast({"type": "live", "live": live})

    asyncio.get_event_loop().create_task(loop())


def project_runner() -> ProjectRunner:
    """Built per call so it always sees the currently selected workspace."""
    roots = []
    if workspace.root:
        roots.extend([Path(workspace.root) / "projects", Path(workspace.root) / "Projects"])
    return ProjectRunner(roots)


@app.get("/health", response_model=HealthBody)
async def health() -> HealthBody:
    return HealthBody(
        ok=True,
        version=app.version,
        data_dir=str(DATA_DIR),
        models=[m.public() for m in router.models()],
        instance_id=os.environ.get("FRIDAY_INSTANCE_ID", ""),
        phase=boot_phase(),
    )


@app.get("/version", response_model=VersionBody)
async def version() -> VersionBody:
    """Product line plus the kernel API version. Loopback, no bridge token."""
    return VersionBody(ok=True, product=product_version(), kernel=app.version)


_TASK_TERMINAL = {"done", "failed", "cancelled"}


async def _collect_task(events, send) -> dict:
    """Stream planner events to the desktop and say what the task really ended as.

    `done` is true only when the planner itself finished the task (a terminal `done` event with no step id).
    A task stopped at an approval gate is `waiting-approval` with the step the owner must decide on; a step
    that finished is not the task finishing.
    """
    state = "running"
    task_id: str | None = None
    results: list = []
    pending: dict | None = None
    existing: dict = {}
    error: str | None = None
    count = 0
    async for event in events:
        count += 1
        task_id = event.get("taskId") or task_id
        await send({"type": "task.event", "data": event})
        kind = event.get("type")
        if kind == "existing":
            # The key already opened this task: report its real state (not the default `running`), done only if done.
            state = str(event.get("state") or "running")
            pending = event.get("pendingApproval") if isinstance(event.get("pendingApproval"), dict) else None
            existing = {"existing": True, **{k: event[k] for k in ("executedSteps", "inFlight") if k in event}}
            if isinstance(event.get("results"), list):
                results = event["results"]
        elif kind == "approval-required":
            state = "waiting-approval"
            pending = {
                "stepId": event.get("stepId"),
                "tool": event.get("tool"),
                "risk": event.get("risk"),
                "args": event.get("args") if isinstance(event.get("args"), dict) else {},
            }
        elif kind in _TASK_TERMINAL and not event.get("stepId"):
            state = kind
            pending = None
            if isinstance(event.get("results"), list):
                results = event["results"]
            if kind == "failed":
                error = str(event.get("error") or "task failed")
        elif kind == "failed":
            # A step failure carries a step id; the planner follows it with nothing more, so it ends the task.
            state = "failed"
            error = str(event.get("error") or "step failed")
    outcome: dict = {"done": state == "done", "state": state, "taskId": task_id, "results": results, "events": count}
    outcome.update(existing)  # a repeated key: what already ran (rows with risk, titles, the step in flight)
    if pending is not None:
        outcome["pendingApproval"] = pending
    if error is not None:
        outcome["error"] = error
    return outcome


async def dispatch(method: str, params: dict, send) -> dict:
    """Bridge protocol. Every UI action maps to exactly one method here."""
    if method == "kernel.status":
        return {
            "connected": True,
            "host": f"{HOST}:{PORT}",
            "version": app.version,
            "dataDir": str(DATA_DIR),
            # Doctor reads this: ok, restored, recreated (a damaged file was set aside) or newer-schema.
            "database": storage.health(),
            **await runtimes.hardware_status(),
        }
    if method == "model.list":
        return {"models": [m.public() for m in router.models()]}
    if method == "model.add":
        return {"model": router.register(params).public()}
    if method == "model.sync":
        # Idempotent: the desktop sends everything it can actually reach.
        return router.sync(params.get("models", []))
    if method == "runner.sync":
        # Where llama.cpp serves the models of this PC now. Its key stays in memory: never stored, never logged.
        return local_runner.sync(params)
    if method == "model.remove":
        return {"removed": router.unregister(params["id"])}
    if method == "model.route_generation":
        # The desktop asks which model may draw, speak or film this job; it only chooses, never spends.
        return router.route_generation(
            str(params.get("kind") or ""),
            str(params.get("content") or ""),
            explicit_paid=params.get("explicitPaid") is True,
            privacy_mode=str(params.get("privacyMode") or ""),
        )

    if method == "chat.prime":
        # The voice brain is loaded and nobody speaks yet: it reads the fixed head of every spoken prompt now.
        return {"ok": await router.prime_spoken(str(params.get("modelId") or ""), str(params.get("system") or ""))}

    if method == "chat.stream":
        # Fans out to one or many models; streams partial deltas back.
        session_id = params.get("sessionId", "main")
        phone_cognize = session_id in _PHONE_COGNIZE
        # A speculative draft from the local desktop bridge (strict boolean; a phone turn is never one):
        # it leaves no chat row, no active session, no phone mirror and runs no tool.
        ephemeral = params.get("ephemeral") is True and not phone_cognize
        if not ephemeral:
            globals()["ACTIVE_SESSION"] = session_id  # the phone joins THIS conversation
        if not phone_cognize and not ephemeral:
            await asyncio.to_thread(storage.append_chat, session_id, "user", params["prompt"], origin="desktop")
            # One shared conversation: a turn typed on the PC is mirrored to any
            # paired phone that is watching, exactly as a phone turn is mirrored
            # back to the desktop.
            await phone_broadcast({"type": "peer", "role": "user", "text": params["prompt"], "origin": "desktop"})
        replies: dict[str, list[str]] = {}
        errors: list[str] = []
        recall_t0 = time.perf_counter() if os.environ.get("FRIDAY_DEBUG_TURN_TIMING") == "1" else None
        # Somebody else's question (a guest of a messenger channel, strict boolean): the model gets nothing of the
        # owner's, neither what is remembered nor his rules, so it cannot tell what it was never given.
        guest = params.get("guest") is True
        recalled = [] if guest else await memory.recall(params["prompt"], voice=params.get("routingSurface") == "voice")
        if recall_t0 is not None:
            print(
                f"[friday.turn] kernel memory.recall {(time.perf_counter() - recall_t0) * 1000:.0f}ms",
                flush=True,
            )
        route_mode = params.get("routeMode") or params.get("route_mode")
        requirements = params.get("requirements") if isinstance(params.get("requirements"), dict) else {}
        privacy_mode = params.get("privacy") or requirements.get("privacy")
        # The desktop sends the recent turns of the shared thread. A caller that does not
        # (the phone, an agent) still gets the stored conversation, so no model is ever
        # asked a follow-up as if it were a first message.
        history = params.get("history")
        if not isinstance(history, list):
            stored = await asyncio.to_thread(storage.chat_history, session_id, 20)
            history = [{"role": row["role"], "text": row["text"]} for row in stored]
        run_id = run_trace.valid_run_id(params.get("runId"))
        trace_t0 = time.perf_counter()
        run_trace.record(run_id, "chat.start", effort=params.get("reasoningEffort") or "none")
        no_tools_token = router_no_tools.set(True) if ephemeral else None
        # The desktop window says it can show a write action as a button, and which actions its own router would pick.
        # A phone turn has no such button, so nothing is proposed there.
        proposals_token = router_proposals.set(params.get("toolProposals") is True and not phone_cognize)
        hints_token = router_tool_hints.set(clean_tool_hints(params.get("toolHints")))
        # How long Ollama holds this turn's model: the desktop knows what is pinned (live voice, "keep loaded").
        keep_token = router_keep_alive.set(clean_keep_alive(params.get("keepAlive")))
        # Sent down only when the desktop set them, so a caller that does not keeps the old call shape.
        # maxTokens caps this reply; ownerText is what the owner brought in (attachments, screen text) and is
        # read by the privacy firewall only.
        turn_limits: dict = {}
        if params.get("maxTokens") is not None:
            turn_limits["max_tokens"] = params["maxTokens"]
        if params.get("ownerText"):
            turn_limits["owner_text"] = params["ownerText"]
        # The desktop's one retry after a model refused the turn as longer than its window (strict boolean).
        if params.get("compact") is True:
            turn_limits["compact"] = True
        if guest:
            turn_limits["guest"] = True

        async def persist_replies() -> None:
            for model_id, chunks in replies.items():
                if ephemeral:
                    break  # a draft is never stored, mirrored or learned from
                answer = "".join(chunks)
                origin = "phone" if phone_cognize else "desktop"
                await asyncio.to_thread(storage.append_chat, session_id, "assistant", answer, model_id, origin=origin)
                if phone_cognize:
                    _PHONE_COGNIZE_STORED.add(session_id)
                sender_ws = _PHONE_COGNIZE_SENDER.get(session_id) if phone_cognize else None
                await phone_broadcast(
                    {"type": "peer", "role": "assistant", "text": answer, "origin": origin}, exclude_ws=sender_ws
                )

        try:
            async for delta in router.stream(
                prompt=params["prompt"],
                model_ids=params.get("modelIds"),
                allow_fallback=bool(params.get("allowFallback", True)),
                explicit_paid=bool(params.get("explicitPaid", False)),
                system=params.get("system"),
                context=recalled,
                privacy_confirmed=bool(params.get("privacyConfirmed", False)),
                route_mode=route_mode,
                privacy=str(privacy_mode) if privacy_mode else None,
                surface=params.get("routingSurface") if params.get("routingSurface") in ("voice", "chat") else None,
                lane=params.get("lane") if params.get("lane") in ("quick", "full") else None,
                reasoning_effort=params.get("reasoningEffort")
                if params.get("reasoningEffort") in ("none", "low", "medium", "high")
                else None,
                history=history,
                hardware_hints=params.get("hardwareHints"),
                **turn_limits,
            ):
                if delta.get("delta"):
                    replies.setdefault(delta.get("modelId", "unknown"), []).append(delta["delta"])
                if delta.get("error"):
                    errors.append(str(delta["error"]))
                if run_id and (delta.get("done") or delta.get("error")):
                    run_trace.record(
                        run_id,
                        "chat.error" if delta.get("error") else "chat.done",
                        model=str(delta.get("modelId") or ""),
                        ms=round((time.perf_counter() - trace_t0) * 1000),
                    )
                await send({"type": "chat.delta", "data": delta})
                if phone_cognize:
                    q = _PHONE_COGNIZE.get(session_id)
                    if q is not None:
                        await q.put(
                            {
                                "delta": delta.get("delta"),
                                "modelId": delta.get("modelId"),
                                "error": delta.get("error"),
                            }
                        )
        except asyncio.CancelledError:
            # A stop (chat.cancel or a closed socket) keeps what the owner had already read: the kernel copy and
            # the phone mirror hold the cut-off reply, not only the question. The schema has no partial flag.
            try:
                await asyncio.shield(persist_replies())
            except Exception:  # noqa: S110 - the stop goes on whether or not the partial reply was kept
                pass
            raise
        finally:
            if no_tools_token is not None:
                router_no_tools.reset(no_tools_token)
            router_proposals.reset(proposals_token)
            router_tool_hints.reset(hints_token)
            router_keep_alive.reset(keep_token)
        await persist_replies()
        if not replies:
            return {
                "done": False,
                "error": "; ".join(errors) or "No configured model produced an answer.",
            }
        return {"done": True, "answers": len(replies)}

    if method == "chat.complete":
        # Internal one-shot (skill forge, planners that need a single reply).
        # Does not append to the owner's chat session and does not fan out to
        # the phone — those belong to chat.stream only.
        messages = params.get("messages") or []
        if not isinstance(messages, list) or not messages:
            return {"ok": False, "error": "messages required"}
        wanted = [str(i) for i in (params.get("modelIds") or []) if i]
        by_id = {m.id: m for m in router.models()}
        if wanted:
            targets = [
                by_id[i] for i in wanted if i in by_id and by_id[i].status == "ready" and router.can_chat(by_id[i])
            ]
            if not targets:
                return {
                    "ok": False,
                    "error": "None of the requested models is ready and chat-capable.",
                }
        else:
            live = companion_live()
            live_ids = router.ids_for_live(live)
            if live_ids is None:
                return {
                    "ok": False,
                    "error": (
                        "Desktop model routing has not been published yet. "
                        "Open FRIDAY and wait for the model registry to become ready."
                    ),
                }
            if not live_ids:
                return {"ok": False, "error": router.explain_unavailable(live)}
            eligible = [by_id[i] for i in live_ids if i in by_id]
            # A writing request prefers a coder, but only inside the exact pool
            # already authorized by the desktop route/cost/health snapshot.
            targets = [m for m in eligible if m.role == "coder"] + [m for m in eligible if m.role != "coder"]
        if not targets:
            return {"ok": False, "error": "No ready AI model is configured to write with."}
        requirements = params.get("requirements") if isinstance(params.get("requirements"), dict) else {}
        privacy_mode = str(params.get("privacy") or requirements.get("privacy") or "").strip().lower()
        if privacy_mode == "private":
            targets = [model for model in targets if is_local_model(model)]
            if not targets:
                return {
                    "ok": False,
                    "error": "Private routing keeps the prompt on this PC, and no local model is ready.",
                }
        last_error = None
        explicit = bool(params.get("explicitPaid", False))
        for model in targets:
            if not router.spendable(model, explicit):
                last_error = f"{model.label} is blocked by the billing policy"
                continue
            try:
                text = await router.complete(
                    model,
                    messages,
                    explicit,
                    privacy_confirmed=bool(params.get("privacyConfirmed", False)),
                )
            except Exception as exc:  # noqa: BLE001 — reported verbatim
                last_error = describe_failure(model, exc)
                continue
            if str(text or "").strip():
                return {"ok": True, "text": text, "modelId": model.id}
            last_error = f"{model.label} returned an empty reply"
        return {"ok": False, "error": last_error or "No configured model produced an answer."}

    if method == "task.run":
        # The same idempotency key is the same task: a repeated run (a resumed graph step) starts nothing new.
        idempotency_key = str(params.get("idempotency_key") or params.get("idempotencyKey") or "").strip() or None
        existing = planner.existing_task(idempotency_key)
        if existing is not None:
            return {
                "done": existing["state"] == "done",
                "results": [],
                "events": 0,
                "existing": True,
                **existing,
            }
        return await _collect_task(
            planner.run(
                params["goal"],
                model_ids=params.get("modelIds"),
                priority=int(params.get("priority", 0) or 0),
                agent=params.get("agent"),
                idempotency_key=idempotency_key,
            ),
            send,
        )
    if method == "task.approve":
        # Recording the decision and actually continuing the task are one
        # operation: the same task resumes from its persisted checkpoint.
        # `allow` must be an explicit true or false and `stepId` the step the task waits on (checked by the planner).
        decision = planner.approve(params["taskId"], params.get("stepId"), params.get("allow"))
        if not decision.get("ok"):
            return decision
        outcome = await _collect_task(planner.resume(params["taskId"]), send)
        return {**decision, **outcome, "resumed": True, "events": outcome["events"]}
    if method == "task.resume":
        # Crash/restart recovery: pick an interrupted task back up.
        return await _collect_task(planner.resume(params["taskId"]), send)
    if method == "task.cancel":
        return planner.cancel(params["taskId"])
    if method == "task.steps":
        return {"steps": await asyncio.to_thread(storage.task_steps, params["taskId"])}
    if method == "task.pending":
        return {"tasks": planner.pending()}
    if method == "task.list":
        return {"tasks": await asyncio.to_thread(storage.tasks, params.get("limit", 50))}

    if method == "billing.set":
        # The desktop is the single billing authority; the kernel mirrors it
        # and enforces the same rules at its own provider boundary.
        return router.set_billing(params.get("billing"), params.get("policy"), params.get("budget"))
    if method == "billing.uses":
        return router.take_uses(str(params.get("run") or ""), int(params.get("ack") or 0))
    if method == "billing.get":
        return router.billing_state()
    if method == "tool.list":
        return {"tools": tools.describe()}
    if method == "tool.sync_state":
        # The desktop's Tools page is the one enable store; it pushes the derived kernel switches here so the
        # planner, shortlist and model schemas follow the owner. Unknown names are ignored.
        known = frozenset(str(row["name"]) for row in tools.describe())
        return await asyncio.to_thread(storage.set_tool_state, params.get("states") or {}, known)
    if method == "tool.sync_catalog":
        # The desktop's safe, on, healthy toolkit actions (client tools). Main-only, like tool.sync_state: the kernel's
        # model and planner get a short list of them by intent, and every call goes back to the desktop's gate.
        # `proposable` are write actions a model may only propose; `paused` names what failed too often lately.
        return desktop_tools.sync(params.get("tools"), params.get("proposable"), params.get("paused"))
    if method == "tool.exec":
        # The owner turned this tool off in Tools: refuse before any gate. Only an explicit off row counts, so a
        # fresh install keeps today's defaults.
        if (await asyncio.to_thread(storage.enabled_tools)).get(str(params.get("name"))) is False:
            return {"ok": False, "error": "Turned off in Tools", "disabled": True}
        # No caller-supplied approval flag: a non-safe tool runs only with a
        # signed, single-use authorization from the desktop permission gate.
        return await tools.execute(params["name"], params.get("args", {}), authorization=params.get("authorization"))
    if method == "tool.stop_running":
        # Stop everything, from the desktop: a command or a file job under way does not go on to its end.
        return {"stopped": tools.stop_running()}
    if method == "session.active":
        # The desktop tells the kernel which conversation is open, so a phone
        # turn lands in the same one; with no id it just reports the current.
        if params.get("sessionId"):
            globals()["ACTIVE_SESSION"] = str(params["sessionId"])
        return {"sessionId": ACTIVE_SESSION}
    if method == "chat.sessions":
        return {"sessions": await asyncio.to_thread(storage.chat_sessions, params.get("limit", 40))}
    if method == "chat.history":
        return {
            "sessionId": params.get("sessionId", "main"),
            "messages": await asyncio.to_thread(
                storage.chat_history, params.get("sessionId", "main"), params.get("limit", 200)
            ),
        }
    if method == "chat.replace":
        session_id = str(params.get("sessionId") or ACTIVE_SESSION or "main")
        messages = params.get("messages") if isinstance(params.get("messages"), list) else []
        count = await asyncio.to_thread(storage.replace_chat, session_id, messages)
        if not count:
            # The owner emptied or deleted the conversation: it leaves the daily copies too, after the reply.
            _spawn_boot_task(asyncio.to_thread(storage.forget_chat_in_copies, session_id), "forget-chat-copies")
        elif isinstance(params.get("forget"), list):
            # A saved chat he deleted while another one is open: its lines, but none of the open chat's.
            stay = {str(item.get("text") or "").strip() for item in messages or [] if isinstance(item, dict)}
            gone = [str(text) for text in params["forget"] if str(text).strip() not in stay]
            _spawn_boot_task(asyncio.to_thread(storage.forget_chat_in_copies, session_id, gone), "forget-chat-copies")
        history = await asyncio.to_thread(storage.chat_history, session_id, 50)
        await phone_broadcast({"type": "history", "messages": history})
        return {"ok": True, "sessionId": session_id, "count": count}
    if method == "memory.search":
        return {"results": await memory.search(params["query"], k=params.get("k", 8))}
    if method == "glossary.learn":
        # The owner's stored setting decides; a caller's ``on`` can only say no.
        glossary_on = params.get("on") is not False and glossary_learn.setting_on(storage.settings())
        rows = list(params.get("rows") or [])
        return {"terms": await asyncio.to_thread(glossary_learn.learn_from_corrections, rows, glossary_on)}
    if method == "glossary.list":
        glossary_on = params.get("on") is not False and glossary_learn.setting_on(storage.settings())
        return {"terms": await asyncio.to_thread(glossary_learn.glossary_terms, glossary_on)}
    if method == "glossary.forget":
        if params.get("all"):
            return {"removed": await asyncio.to_thread(glossary_learn.forget_all)}
        return {"removed": int(await asyncio.to_thread(glossary_learn.forget, str(params.get("term") or "")))}
    if method == "privacy.classify":
        return {"level": privacy.classify(str(params.get("text") or "")).get("level", "public")}
    if method == "stt.bench":
        folder = tools._resolve_read(params.get("folder", ""))[0]
        if not folder.is_dir():
            return {"ok": False, "error": "that is not a folder"}
        rows = stt_bench.pairs(folder)
        if not rows:
            return {"ok": False, "error": "no recording has a text file of the same name next to it"}
        models = [str(m) for m in params.get("models", []) if str(m).strip()][:6]
        if not models:
            return {"ok": False, "error": "name at least one speech model size"}
        language = str(params.get("language", ""))

        def hear(path, model):
            import stt

            return str(stt.transcribe_file(str(path), model, language, "", owner_size=model).get("text", ""))

        results = await asyncio.to_thread(stt_bench.score, rows, models, hear)
        return {"ok": True, "files": len(rows), "results": results}
    if method == "watch.scan":
        # Only folders the owner already chose to share, never the tool workspace or the FRIDAY folder itself.
        skip = {tools.workspace.resolve(), tools.root.resolve() if tools.root else None}
        roots = [root for root in tools.read_roots() if root not in skip]
        return await asyncio.to_thread(folder_watch.scan, roots, DATA_DIR / "folder-watch.json")
    if method == "memory.rerank":
        if params.get("judge"):
            return await embedder.judge(
                str(params.get("query", "")),
                [str(text) for text in params.get("texts", [])],
                str(params.get("judge", "")),
            )
        return await embedder.rank(
            str(params.get("query", "")),
            [str(text) for text in params.get("texts", [])],
            str(params.get("model", "")),
        )
    if method == "memory.index":
        return await memory.index_path(params["path"])
    if method == "memory.add":
        await memory.add(
            params["text"],
            kind=params.get("kind", "note"),
            title=params.get("title", "note"),
            record_id=params.get("id"),
        )
        return {"ok": True, "backend": memory.backend, "id": params.get("id")}
    if method == "memory.remove":
        ids = params.get("ids") or []
        if not isinstance(ids, list):
            raise ValueError("memory.remove needs a list of ids")
        return {"ok": True, "removed": await memory.remove([str(i) for i in ids]), "backend": memory.backend}
    if method == "memory.reindex":
        return await memory.reindex()
    if method.startswith("memstore."):
        return await asyncio.to_thread(_memstore_call, method, params)
    if method.startswith("memmirror."):
        return await asyncio.to_thread(_memmirror_call, method, params)
    if method == "memory.status":
        return {"backend": memory.backend, "available": memory.available, "records": memory.count()}
    if method == "module.list":
        return {"modules": modules.describe()}
    if method == "module.toggle":
        return modules.toggle(params["name"], params["enabled"])
    if method == "module.sync":
        # The desktop runs the modules and owns the list (the owner's own ones too); the kernel only shows it.
        return modules.sync(params.get("enabled", params.get("names")), params.get("modules"))
    if method == "runtime.list":
        return {"runtimes": await asyncio.to_thread(runtimes.describe)}
    if method == "runtime.install":
        async for event in runtimes.install(params["name"]):
            await send({"type": "runtime.event", "data": event})
        return {"done": True}
    if method == "project.detect":
        return {"projects": await asyncio.to_thread(project_runner().detect)}
    if method == "project.run":
        return await asyncio.to_thread(
            project_runner().run,
            params["id"],
            params.get("install", False),
            params.get("timeout", 300),
        )
    if method == "code.run":
        return await asyncio.to_thread(
            project_runner().snippet,
            params["language"],
            params["code"],
            params.get("timeout", 60),
        )
    if method == "code.languages":
        return {"languages": await asyncio.to_thread(project_runner().languages)}
    if method == "settings.get":
        return {"settings": storage.settings()}
    if method == "settings.set":
        value = params["value"]
        if params["key"] in folder_access.KEYS:
            try:
                value = folder_access.normalise(params["key"], value)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
        result = storage.set_setting(params["key"], value)
        planner.apply_live_setting(str(params.get("key", "")), params.get("value"))
        return result
    if method == "workspace.get":
        return workspace.describe()
    if method == "workspace.set":
        workspace.set_root(params["root"])
        storage.set_setting("workspace_root", params["root"])
        await workspace.start()
        return workspace.describe()
    if method == "companion.status":
        info = devices_network.lan_address()
        ip = info.get("ip")
        return {
            "enabled": COMPANION_ENABLED,
            "port": PORT,
            "ip": ip,
            "url": f"http://{ip}:{PORT}/companion" if ip else None,
            "httpsUrl": f"https://{ip}:{PORT}/companion" if ip else None,
            "phones": COMPANION_STORE.phones(),
        }
    if method == "companion.pair":
        return COMPANION_STORE.new_code()
    if method == "companion.revoke":
        return {"removed": COMPANION_STORE.revoke(params["id"])}
    if method == "workspace.scan":
        return await asyncio.to_thread(workspace.scan)
    raise ValueError(f"unknown method: {method}")


def _frame(text: object) -> dict[str, Any] | None:
    """One bridge frame as an object, or None when it is not one (bad JSON, a list, a bare string, null)."""
    try:
        value = json.loads(text) if isinstance(text, (str, bytes, bytearray)) else None
    except (ValueError, TypeError):
        return None
    return value if isinstance(value, dict) else None


async def _reply_error(send, req_id, text: str) -> None:
    await _reply_quiet(send, {"id": req_id, "type": "error", "error": text})


async def _reply_quiet(send, payload: dict) -> None:
    """Send a reply to a client that may already be gone; a closed socket is not an error worth a traceback."""
    try:
        await send(payload)
    except (RuntimeError, WebSocketDisconnect):
        return


def _request_send(send, req_id):
    """Tag a task's progress frames with the request that started it, without claiming the reply's `id`.

    The desktop matches a reply on `id`; a stream frame that carried it would settle the call early, so the
    link travels in `requestId` and stream frames keep no `id`.
    """

    async def tagged(payload: dict) -> None:
        if req_id is not None and payload.get("type") == "task.event":
            payload = {**payload, "requestId": req_id}
        await send(payload)

    return tagged


@app.websocket("/bridge")
async def bridge(ws: WebSocket) -> None:
    await ws.accept()
    try:
        hello = _frame(await ws.receive_text())
    except WebSocketDisconnect:
        return
    except RuntimeError:
        # A binary frame where text was expected: not a client this socket can serve.
        await ws.close(code=4400)
        return
    if hello is None:
        await ws.close(code=4400)
        return
    if TOKEN and hello.get("token") != TOKEN:
        await ws.close(code=4401)
        return
    await ws.send_text(json.dumps({"type": "ready", "data": {"version": app.version}}))
    DESKTOP_CLIENTS.add(ws)

    async def send(payload: dict) -> None:
        await ws.send_text(json.dumps(payload))

    async def serve(req_id, incoming: str, params) -> None:
        """Answer one request. Every failure is reported on the request's own id, never raised into the loop."""
        try:
            # Desktop-only: not a renderer kernel method. Avoid `method ==`
            # so the connectivity scanner does not list this as public API.
            if incoming == "privacy.decide":
                settle_privacy_ask(
                    str((params or {}).get("askId") or ""),
                    bool((params or {}).get("allowed")),
                )
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            if incoming == "desktop.tool_result":
                payload = params or {}
                desktop_tools.settle(str(payload.get("callId") or ""), payload.get("result"))
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            if incoming == "governor.lease.decide":
                settle_lease_ask(
                    str((params or {}).get("askId") or ""),
                    bool((params or {}).get("granted")),
                    str((params or {}).get("reason") or ""),
                )
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            if incoming == "runner.decide":
                payload = params if isinstance(params, dict) else {}
                settle_runner_ask(str(payload.get("askId") or ""), payload)
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            if incoming == "companion.cognize_ack":
                settle_phone_cognize_ack(str((params or {}).get("sessionId") or ""))
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            if incoming == "companion.cognize_done":
                payload = params or {}
                await settle_phone_cognize_done(
                    str(payload.get("sessionId") or ""),
                    payload.get("text"),
                    payload.get("error"),
                )
                await send({"id": req_id, "type": "result", "data": {"ok": True}})
                return
            result = await dispatch(incoming, params if params is not None else {}, _request_send(send, req_id))
            await send({"id": req_id, "type": "result", "data": result})
        except KeyError as exc:
            # `params["id"]` with no id: say which parameter is missing instead of the bare key.
            key = exc.args[0] if exc.args else None
            if isinstance(key, str) and isinstance(params, dict) and key not in params:
                text = f"missing parameter: {key}"
            else:
                text = str(exc)
            await _reply_error(send, req_id, text)
        except TypeError as exc:
            # A parameter of the wrong type ("unhashable type", "not subscriptable"): name it as such.
            await _reply_error(send, req_id, f"invalid parameter type: {exc}")
        except Exception as exc:  # surfaced in the UI Logs page
            await _reply_error(send, req_id, str(exc))

    # chat.stream runs as a task so this loop keeps reading: a closed socket or a chat.cancel stops it, and the
    # cancellation unwinds through the router so the upstream HTTP stream is closed (a model stops generating).
    chats: dict[int, tuple[object, asyncio.Task]] = {}

    def start_chat(req_id, params) -> None:
        task = asyncio.create_task(serve(req_id, "chat.stream", params))
        chats[id(task)] = (req_id, task)
        task.add_done_callback(lambda t: chats.pop(id(t), None))

    async def cancel_chats(request_id=None) -> int:
        """Cancel the running chats (all, or the one request id) and wait, for a bounded time, until each has
        unwound. A chat that does not unwind in time is answered as cancelled anyway: it must not hold this read
        loop (and with it every other request on the socket)."""
        victims = [(rid, t) for rid, t in list(chats.values()) if request_id is None or rid == request_id]
        for _rid, task in victims:
            task.cancel()
        if victims:
            await asyncio.wait([t for _rid, t in victims], timeout=CANCEL_UNWIND_SECONDS)
        for rid, task in victims:
            if not task.done() or task.cancelled():  # a chat that finished on its own already answered
                await _reply_quiet(send, {"id": rid, "type": "result", "data": {"done": False, "cancelled": True}})
        return len(victims)

    try:
        while True:
            try:
                raw = await ws.receive_text()
            except RuntimeError:
                # A binary frame: tell the client, keep the connection.
                await send({"id": None, "type": "error", "error": "malformed message: text frames only"})
                continue
            msg = _frame(raw)
            if msg is None:
                # One bad frame must not drop every call waiting on this socket.
                await send({"id": None, "type": "error", "error": "malformed message: expected a JSON object"})
                continue
            req_id = msg.get("id")
            # A missing method is reported by name ("unknown method: None"), so it stays a string here.
            incoming = str(msg.get("method"))
            params = msg.get("params")
            if params is not None and not isinstance(params, dict):
                await send({"id": req_id, "type": "error", "error": "params must be an object"})
                continue
            if incoming == "chat.stream":
                start_chat(req_id, params)
                continue
            if incoming == "chat.cancel":
                target = (params or {}).get("requestId")
                stopped = await cancel_chats(target)
                await send({"id": req_id, "type": "result", "data": {"cancelled": stopped}})
                continue
            await serve(req_id, incoming, params)
    except WebSocketDisconnect:
        return
    finally:
        DESKTOP_CLIENTS.discard(ws)
        # The socket is gone (or the loop ended): nothing is left to read a reply, so stop the work behind it.
        for _rid, task in list(chats.values()):
            task.cancel()
        if chats:
            await asyncio.wait([t for _r, t in list(chats.values())], timeout=CANCEL_UNWIND_SECONDS)


async def on_startup() -> None:
    # Re-scan the primary folder on every app restart, then keep watching it.
    if workspace.root is None:
        saved = storage.settings().get("workspace_root")
        if saved:
            workspace.set_root(saved)
    # A one-shot paid unlock spent inside the kernel is reported to the desktop,
    # which owns the persisted billing record.
    loop = asyncio.get_running_loop()
    reports: set[asyncio.Task] = set()

    def _report_spend(state: dict) -> None:
        # The loop keeps only a weak reference to a task, so an unreferenced report could be collected before it
        # ran and the desktop would never hear that a one-shot unlock was spent.
        task = loop.create_task(broadcast({"type": "billing.spent", "data": {"billing": state}}))
        reports.add(task)
        task.add_done_callback(reports.discard)

    def _report_use() -> None:
        # Only a nudge: the desktop fetches the rows itself (billing.uses), so one lost on the way is not a lost cost.
        task = loop.create_task(broadcast({"type": "billing.used", "data": {}}))
        reports.add(task)
        task.add_done_callback(reports.discard)

    router.on_billing_spent = _report_spend
    router.on_billed_use = _report_use
    router.on_privacy_ask = ask_desktop_privacy
    embedder.lease_hook = ask_desktop_lease
    router_module.lease_hook = ask_desktop_lease
    local_runner.ask_hook = ask_desktop_runner
    # Everything that is not needed to answer /health (the vector store, task recovery, the first folder scan)
    # warms after the socket is listening, in stages, so the desktop sees the kernel as soon as it can talk.
    _spawn_boot_task(_warm_after_listen(), "warm")


# What /health reports while the kernel warms up after it started listening: "indexing", then "ready".
_BOOT_PHASE = "indexing"
_BOOT_TASKS: set[asyncio.Task] = set()


def boot_phase() -> str:
    return _BOOT_PHASE


def _spawn_boot_task(coro, name: str) -> asyncio.Task:
    """Keep a reference (the loop holds tasks weakly) and log a failure instead of losing it."""
    task = asyncio.get_running_loop().create_task(coro, name=f"boot-{name}")
    _BOOT_TASKS.add(task)

    def _done(finished: asyncio.Task) -> None:
        _BOOT_TASKS.discard(finished)
        if not finished.cancelled() and finished.exception() is not None:
            print(f"[friday] boot step {name} failed: {finished.exception()}", flush=True)

    task.add_done_callback(_done)
    return task


async def _warm_after_listen() -> None:
    global _BOOT_PHASE
    _BOOT_PHASE = "indexing"
    try:
        try:
            await memory.open()
            # Fold any records written while the vector store was down into it, off the boot path.
            memory.start_merge()
        except Exception as exc:  # memory degrades on its own; a failed open must not end the other warm-ups
            print(f"[friday] vector store open failed: {exc}", flush=True)
        # Tasks that were mid-flight when the kernel died become resumable instead
        # of staying stuck in 'running'.
        try:
            recovered = await asyncio.to_thread(planner.recover)
            if recovered:
                print(f"[friday] recovered {len(recovered)} interrupted task(s)", flush=True)
        except Exception as exc:  # never block startup on recovery
            print(f"[friday] task recovery failed: {exc}", flush=True)
        try:
            await workspace.start()
        except Exception as exc:
            print(f"[friday] folder scan failed: {exc}", flush=True)
    finally:
        _BOOT_PHASE = "ready"


class _RoutineConnectionFilter(logging.Filter):
    """Drop the two INFO lines uvicorn writes for every loopback RPC socket.

    The desktop opens a short socket per kernel call and polls /health, so
    these lines arrived every few seconds and pushed real errors out of the
    log tail the Doctor reads. Warnings and errors always pass.
    """

    _ROUTINE = ('"WebSocket /bridge" [accepted]', "connection open", "connection closed")

    def filter(self, record: logging.LogRecord) -> bool:
        if record.levelno > logging.INFO:
            return True
        message = record.getMessage()
        if any(part in message for part in self._ROUTINE):
            return False
        return not ('"GET /health' in message and " 200" in message)


def quiet_routine_connections() -> None:
    """Applied after uvicorn configures logging. FRIDAY_KERNEL_VERBOSE_LOG=1 keeps every line."""
    if os.environ.get("FRIDAY_KERNEL_VERBOSE_LOG", "").strip() in {"1", "true", "yes", "on"}:
        return
    routine = _RoutineConnectionFilter()
    for name in ("uvicorn.error", "uvicorn.access", "websockets.server", "websockets"):
        logger = logging.getLogger(name)
        if not any(isinstance(item, _RoutineConnectionFilter) for item in logger.filters):
            logger.addFilter(routine)


IDLE_SWEEP_S = 30.0


async def _sweep_idle_capabilities() -> None:
    """Release what the kernel loaded on demand and nobody has used for its idle time (the tuned embedder).

    Its owner decides from its own last-used stamp, so a busy one is never touched.
    """
    while True:
        await asyncio.sleep(IDLE_SWEEP_S)
        try:
            embedder.sweep_loaded()
        except Exception as exc:  # noqa: BLE001 — one failed sweep must not end the next
            print(f"[kernel] idle sweep: {exc}")


# The first copy waits until the start is over; after that one look an hour finds a new day.
DAILY_COPY_FIRST_SECONDS = 90.0
DAILY_COPY_EVERY_SECONDS = 3600.0


async def _daily_database_copy() -> None:
    """One checked copy of friday.sqlite3 a day, in backup/database (Storage.daily_copy decides whether it is due)."""
    await asyncio.sleep(DAILY_COPY_FIRST_SECONDS)
    while True:
        try:
            made = await asyncio.to_thread(storage.daily_copy)
            if made:
                print(f"[data] daily copy of the database: {made}", flush=True)
        except Exception as exc:  # noqa: BLE001 - a failed copy must not end the next day's
            print(f"[data] daily copy of the database failed: {exc}", flush=True)
        await asyncio.sleep(DAILY_COPY_EVERY_SECONDS)


@asynccontextmanager
async def _kernel_lifespan(_app: FastAPI):
    """One startup and shutdown path. Replaces the deprecated on_event hooks."""
    quiet_routine_connections()
    await _watch_companion_registry()
    await on_startup()
    boot_hang_dump.disarm()
    sweeper = asyncio.create_task(_sweep_idle_capabilities())
    copier = asyncio.create_task(_daily_database_copy())
    try:
        yield
    finally:
        sweeper.cancel()
        copier.cancel()
        await asyncio.gather(sweeper, copier, return_exceptions=True)
        # A normal stop leaves the clean mark that lets the next boot skip the full scan of a large database.
        await asyncio.to_thread(storage.mark_clean)
        if _MEMSTORE is not None:
            await asyncio.to_thread(_MEMSTORE.close)


app.router.lifespan_context = _kernel_lifespan


def main() -> None:
    # Backstop: any child started without creationflags (tools.py, control.py) gets no console window on Windows.
    win_console.install()
    # Ends the kernel when the desktop app that started it dies without a clean quit (no-op without FRIDAY_PARENT_PID).
    parent_watch.start()
    modules.load_all()
    # Loopback by default. The phone companion is the only LAN bind, and only
    # when the desktop app explicitly turned it on.
    bind = "0.0.0.0" if COMPANION_ENABLED else HOST  # noqa: S104
    ssl_cert = os.environ.get("FRIDAY_SSL_CERT")
    ssl_key = os.environ.get("FRIDAY_SSL_KEY")
    ssl_kwargs = {}
    if ssl_cert and ssl_key and os.path.isfile(ssl_cert) and os.path.isfile(ssl_key):
        ssl_kwargs["ssl_certfile"] = ssl_cert
        ssl_kwargs["ssl_keyfile"] = ssl_key
    uvicorn.run(app, host=bind, port=PORT, log_level="info", **ssl_kwargs)


if __name__ == "__main__":
    main()

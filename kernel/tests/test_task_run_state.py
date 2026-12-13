"""task.run reports what the planner really did: waiting-approval is not done, and frames carry the request id."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

_root = Path(tempfile.mkdtemp(prefix="friday-taskrun-"))
os.environ["FRIDAY_DATA_DIR"] = str(_root / "data")
os.environ["FRIDAY_WORKSPACE_ROOT"] = str(_root)
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import main  # noqa: E402


def _fake_run(events):
    async def run(goal, **kwargs):
        for event in events:
            yield event

    return run


def _dispatch(monkeypatch, events):
    monkeypatch.setattr(main.planner, "run", _fake_run(events))
    sent: list[dict] = []

    async def send(payload):
        sent.append(payload)

    result = asyncio.run(main.dispatch("task.run", {"goal": "write a file"}, send))
    return result, sent


def test_approval_required_is_waiting_not_done(monkeypatch):
    events = [
        {"taskId": "t1", "type": "created", "goal": "g"},
        {"taskId": "t1", "type": "planned", "steps": []},
        {
            "taskId": "t1",
            "stepId": "s1",
            "type": "approval-required",
            "tool": "fs.write",
            "risk": "write",
            "args": {"path": "a.txt"},
        },
    ]
    result, sent = _dispatch(monkeypatch, events)
    assert result["done"] is False
    assert result["state"] == "waiting-approval"
    assert result["taskId"] == "t1"
    assert result["pendingApproval"] == {
        "stepId": "s1",
        "tool": "fs.write",
        "risk": "write",
        "args": {"path": "a.txt"},
    }
    assert [frame["type"] for frame in sent] == ["task.event"] * 3


def test_terminal_done_is_done_with_results(monkeypatch):
    events = [
        {"taskId": "t2", "type": "created", "goal": "g"},
        {"taskId": "t2", "stepId": "s1", "type": "done", "result": {"ok": True}},
        {"taskId": "t2", "type": "done", "results": [{"stepId": "s1", "result": {"ok": True}}]},
    ]
    result, _ = _dispatch(monkeypatch, events)
    assert result["done"] is True
    assert result["state"] == "done"
    assert result["results"] == [{"stepId": "s1", "result": {"ok": True}}]
    assert "pendingApproval" not in result


def test_a_step_done_event_alone_is_not_the_task_done(monkeypatch):
    events = [
        {"taskId": "t3", "type": "created", "goal": "g"},
        {"taskId": "t3", "stepId": "s1", "type": "done", "result": {"ok": True}},
    ]
    result, _ = _dispatch(monkeypatch, events)
    assert result["done"] is False
    assert result["state"] != "done"


@pytest.mark.parametrize("kind", ["failed", "cancelled"])
def test_failed_and_cancelled_are_not_done(monkeypatch, kind):
    events = [
        {"taskId": "t4", "type": "created", "goal": "g"},
        {"taskId": "t4", "type": kind, "error": "boom", "results": []},
    ]
    result, _ = _dispatch(monkeypatch, events)
    assert result["done"] is False
    assert result["state"] == kind
    if kind == "failed":
        assert result["error"] == "boom"


def test_stream_without_a_terminal_event_is_not_done(monkeypatch):
    result, _ = _dispatch(monkeypatch, [{"taskId": "t5", "type": "created", "goal": "g"}])
    assert result["done"] is False


def test_bridge_stamps_request_id_on_task_event_frames(monkeypatch):
    from starlette.testclient import TestClient

    monkeypatch.setattr(
        main.planner,
        "run",
        _fake_run([{"taskId": "t6", "type": "created", "goal": "g"}, {"taskId": "t6", "type": "done", "results": []}]),
    )
    with TestClient(main.app).websocket_connect("/bridge") as ws:
        ws.send_text(json.dumps({"token": main.TOKEN}))
        assert json.loads(ws.receive_text())["type"] == "ready"
        ws.send_text(json.dumps({"id": "req-9", "method": "task.run", "params": {"goal": "g"}}))
        frames = []
        while True:
            frame = json.loads(ws.receive_text())
            frames.append(frame)
            if frame.get("type") == "result":
                break
    events = [f for f in frames if f["type"] == "task.event"]
    assert len(events) == 2
    assert all(f["requestId"] == "req-9" for f in events)
    # The result frame keeps the single `id` the desktop matches on; event frames must not claim it.
    assert all("id" not in f or f["id"] is None for f in events)
    assert frames[-1]["id"] == "req-9" and frames[-1]["data"]["done"] is True


def _seed_waiting(task_id, key=None, state="waiting-approval"):
    main.storage.create_task(task_id, "seeded goal", idempotency_key=key)
    main.storage.save_checkpoint(
        task_id,
        {
            "goal": "seeded goal",
            "plan": [{"title": "a", "tool": None}, {"title": "b", "tool": "fs.write"}, {"title": "c", "tool": None}],
            "stepIndex": 1,
            "state": state,
        },
    )


def _checkpoint(task_id):
    row = main.storage.load_checkpoint(task_id)
    assert row is not None
    return row


def _existing(planner, key):
    found = planner.existing_task(key)
    assert found is not None
    return found


def _approve(monkeypatch, params):
    resumed: list[str] = []

    async def fake_resume(task_id):
        resumed.append(task_id)
        yield {"taskId": task_id, "type": "done", "results": []}

    monkeypatch.setattr(main.planner, "resume", fake_resume)

    async def send(payload):
        return None

    return asyncio.run(main.dispatch("task.approve", params, send)), resumed


def test_approve_requires_explicit_allow(monkeypatch):
    _seed_waiting("t-appr-1")
    for params in (
        {"taskId": "t-appr-1", "stepId": "s2"},
        {"taskId": "t-appr-1", "stepId": "s2", "allow": "false"},
        {"taskId": "t-appr-1", "stepId": "s2", "allow": None},
    ):
        result, resumed = _approve(monkeypatch, params)
        assert result["ok"] is False and result["error"]
        assert resumed == []
    assert _checkpoint("t-appr-1")["state"] == "waiting-approval"


def test_approve_wrong_step_refused(monkeypatch):
    _seed_waiting("t-appr-2")
    for step in ("s1", "s3", "s99", "", None):
        result, resumed = _approve(monkeypatch, {"taskId": "t-appr-2", "stepId": step, "allow": True})
        assert result["ok"] is False and result["error"]
        assert resumed == []
    assert _checkpoint("t-appr-2")["state"] == "waiting-approval"


def test_approve_matching_step_and_explicit_allow_still_approves(monkeypatch):
    _seed_waiting("t-appr-3")
    result, resumed = _approve(monkeypatch, {"taskId": "t-appr-3", "stepId": "s2", "allow": True})
    assert result["ok"] is True and result["approved"] is True and result["resumed"] is True
    assert resumed == ["t-appr-3"]


def test_approve_explicit_deny_is_recorded(monkeypatch):
    _seed_waiting("t-appr-4")
    result, _ = _approve(monkeypatch, {"taskId": "t-appr-4", "stepId": "s2", "allow": False})
    assert result["ok"] is True and result["approved"] is False


def _run_with_key(monkeypatch, key):
    created: list[dict] = []

    async def run(goal, **kwargs):
        created.append(kwargs)
        yield {"taskId": "t-new", "type": "created", "goal": goal}
        yield {"taskId": "t-new", "type": "done", "results": []}

    monkeypatch.setattr(main.planner, "run", run)

    async def send(payload):
        return None

    params = {"goal": "g", **({"idempotencyKey": key, "idempotency_key": key} if key else {})}
    return asyncio.run(main.dispatch("task.run", params, send)), created


def test_run_same_idempotency_key_returns_existing_task(monkeypatch):
    main.storage.create_task("t-idem-run", "g", idempotency_key="k-running")
    monkeypatch.setattr(main.planner, "live", {"t-idem-run"})  # a running task has a run generator alive
    _seed_waiting("t-idem-wait", key="k-wait")
    main.storage.create_task("t-idem-done", "g", idempotency_key="k-done")
    main.storage.finish_task("t-idem-done", "done")
    for key, task_id, state in (
        ("k-running", "t-idem-run", "running"),
        ("k-wait", "t-idem-wait", "waiting-approval"),
        ("k-done", "t-idem-done", "done"),
    ):
        result, created = _run_with_key(monkeypatch, key)
        assert created == []  # nothing was started
        assert result["taskId"] == task_id
        assert result["state"] == state
        assert result["existing"] is True
        assert result["done"] is (state == "done")


def test_run_new_idempotency_key_starts_the_task_and_passes_the_key(monkeypatch):
    result, created = _run_with_key(monkeypatch, "k-fresh")
    assert len(created) == 1 and created[0]["idempotency_key"] == "k-fresh"
    assert result["taskId"] == "t-new" and result["done"] is True


def test_run_without_a_key_keeps_the_old_behaviour(monkeypatch):
    for _ in range(2):
        result, created = _run_with_key(monkeypatch, None)
        assert len(created) == 1 and created[0].get("idempotency_key") is None
        assert result["done"] is True and "existing" not in result


class _OneStepTools:
    def __init__(self):
        from tests.test_planner_resume import FakeAuthority

        self.authority = FakeAuthority()

    def describe(self):
        return [{"name": "read", "risk": "safe"}]

    def risk(self, name):
        return "safe"

    async def execute(self, name, args, authorization=None):
        return {"ok": True}


def _own_planner(monkeypatch, router):
    """A planner over the kernel's own storage with fake model, memory and tools, installed as main.planner."""
    from planner import Planner
    from tests.test_planner_resume import FakeMemory

    own = Planner(router, _OneStepTools(), FakeMemory(), main.storage)
    monkeypatch.setattr(main, "planner", own)
    return own


async def _send_nothing(payload):
    return None


_PLAN_ONE = '{"steps":[{"title":"one","tool":"read","args":{}}]}'


def test_existing_task_running_without_live_executor_reports_interrupted(monkeypatch):
    main.storage.create_task("t-zombie", "g", idempotency_key="k-zombie")  # a row `running`, nothing executes it
    result, created = _run_with_key(monkeypatch, "k-zombie")
    assert created == []
    assert result["existing"] is True and result["taskId"] == "t-zombie"
    assert result["state"] == "interrupted" and result["done"] is False


def test_existing_task_running_with_live_executor_reports_running(monkeypatch):
    from tests.test_planner_lifecycle import GateRouter

    router = GateRouter(_PLAN_ONE)
    own = _own_planner(monkeypatch, router)

    async def scenario():
        gen = own.run("g", idempotency_key="k-live-run")
        created = await gen.__anext__()
        waiting = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0)
        reply = await main.dispatch("task.run", {"goal": "g", "idempotencyKey": "k-live-run"}, _send_nothing)
        router.gate.set()
        await waiting
        async for _ in gen:
            pass
        return created["taskId"], reply

    task_id, reply = asyncio.run(scenario())
    assert reply["existing"] is True and reply["taskId"] == task_id
    assert reply["state"] == "running" and reply["done"] is False


def test_live_set_cleared_after_run_ends_or_is_closed(monkeypatch):
    from tests.test_planner_lifecycle import GateRouter, ScriptedRouter

    async def drain(gen):
        return [e async for e in gen]

    ok = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    asyncio.run(drain(ok.run("g")))
    assert ok.live == set()

    failed = _own_planner(monkeypatch, ScriptedRouter([ConnectionError("down")]))
    asyncio.run(drain(failed.run("g")))
    assert failed.live == set()

    closed = _own_planner(monkeypatch, GateRouter(_PLAN_ONE))

    async def close_midway():
        gen = closed.run("g")
        await gen.__anext__()
        assert len(closed.live) == 1  # alive while the run is open
        await gen.aclose()

    asyncio.run(close_midway())
    assert closed.live == set()


@pytest.mark.parametrize("state", ["running", "waiting-approval", "done", "failed", "cancelled", "interrupted"])
def test_repeated_key_returns_existing_task_in_any_state(monkeypatch, state):
    key, task_id = f"k-any-{state}", f"t-any-{state}"
    if state == "waiting-approval":
        _seed_waiting(task_id, key=key)
    else:
        main.storage.create_task(task_id, "g", idempotency_key=key)
        if state == "running":
            monkeypatch.setattr(main.planner, "live", {task_id})
        else:
            main.storage.finish_task(task_id, state)
    result, created = _run_with_key(monkeypatch, key)
    assert created == []  # the planner starts nothing
    assert result["existing"] is True and result["taskId"] == task_id
    assert result["state"] == state
    assert result["done"] is (state == "done")
    count = main.storage.conn.execute("SELECT COUNT(*) FROM tasks WHERE idempotency_key=?", (key,)).fetchone()[0]
    assert count == 1


@pytest.mark.parametrize("state", ["failed", "cancelled", "done", "interrupted"])
def test_existing_event_reports_real_state(monkeypatch, state):
    from tests.test_planner_lifecycle import ScriptedRouter

    key, task_id = f"k-ev-{state}", f"t-ev-{state}"
    main.storage.create_task(task_id, "g", idempotency_key=key)
    main.storage.finish_task(task_id, state)
    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))

    async def scenario():
        events = [e async for e in own.run("g", idempotency_key=key)]
        outcome = await main._collect_task(own.run("g", idempotency_key=key), _send_nothing)
        return events, outcome

    events, outcome = asyncio.run(scenario())
    assert [e["type"] for e in events] == ["existing"]
    assert events[0]["taskId"] == task_id and events[0]["state"] == state
    assert outcome["state"] == state
    assert outcome["done"] is (state == "done")
    assert outcome["taskId"] == task_id


_RISK_PLAN = [
    {"title": "Save note", "tool": "fs.write", "args": {"path": "n.txt"}},
    {"title": "Read note", "tool": "fs.read"},
]
_WROTE = {"stepId": "s1", "tool": "fs.write", "result": {"ok": True}, "risk": "write"}


def _seed_checkpoint(task_id, key, state, step_index, results, plan=None):
    main.storage.create_task(task_id, "seeded goal", idempotency_key=key)
    main.storage.save_checkpoint(
        task_id,
        {
            "goal": "seeded goal",
            "plan": _RISK_PLAN if plan is None else plan,
            "stepIndex": step_index,
            "state": state,
            "results": results,
        },
    )


def _run_existing(key):
    return asyncio.run(main.dispatch("task.run", {"goal": "g", "idempotencyKey": key}, _send_nothing))


def test_existing_reply_carries_step_results_with_risk():
    _seed_checkpoint("t-risk", "k-risk", "interrupted", 1, [_WROTE])
    reply = _run_existing("k-risk")
    assert reply["existing"] is True and reply["state"] == "interrupted" and reply["done"] is False
    assert reply["results"] == [_WROTE]  # the write that already ran keeps its risk
    assert reply["executedSteps"] == ["Save note"]


def test_existing_reply_reports_in_flight_step_risk():
    _seed_checkpoint("t-flight", "k-flight", "running", 0, [])
    reply = _run_existing("k-flight")
    assert reply["state"] == "interrupted"
    assert reply["inFlight"] == {"stepId": "s1", "tool": "fs.write", "risk": "write"}
    assert reply["results"] == [] and reply["executedSteps"] == []
    # An approved step is in flight too; a step that names no tool, a task paused at the gate and a done task are not.
    _seed_checkpoint("t-flight-ok", "k-flight-ok", "approved", 0, [])
    assert _run_existing("k-flight-ok")["inFlight"]["tool"] == "fs.write"
    _seed_checkpoint("t-flight-none", "k-flight-none", "running", 0, [], plan=[{"title": "think", "tool": None}])
    assert "inFlight" not in _run_existing("k-flight-none")
    _seed_checkpoint("t-flight-wait", "k-flight-wait", "waiting-approval", 0, [])
    assert "inFlight" not in _run_existing("k-flight-wait")
    main.storage.create_task("t-flight-done", "g", idempotency_key="k-flight-done")
    main.storage.finish_task("t-flight-done", "done")
    done = _run_existing("k-flight-done")
    assert "inFlight" not in done and done["results"] == [] and done["done"] is True


_STOP_PLAN = [{"title": "Read note", "tool": "fs.read"}, {"title": "Save note", "tool": "fs.write"}]
_STOP_ROW = {"stepId": "s1", "tool": "fs.read", "result": {"ok": True}, "risk": "safe"}
_STOP_FLIGHT = {"stepId": "s2", "tool": "fs.write", "risk": "write"}


@pytest.mark.parametrize("state", ["interrupted", "running", "approved", "waiting-approval"])
def test_cancelled_task_keeps_the_in_flight_step_in_the_existing_reply(state):
    key = f"k-stop-{state}"
    task_id = f"t-stop-{state}"
    _seed_checkpoint(task_id, key, state, 1, [_STOP_ROW], plan=_STOP_PLAN)
    if state != "waiting-approval":  # a task paused at the gate reports pendingApproval, not inFlight
        assert _run_existing(key)["inFlight"] == _STOP_FLIGHT
    assert task_id not in main.planner.live
    assert main.planner.cancel(task_id)["state"] == "cancelled"
    reply = _run_existing(key)
    assert reply["state"] == "cancelled" and reply["existing"] is True
    assert reply["inFlight"] == _STOP_FLIGHT  # fail closed: Stop never hides the step that may have run
    assert reply["results"] == [_STOP_ROW] and reply["executedSteps"] == ["Read note"]


def test_cancelled_step_without_a_tool_has_no_in_flight():
    plan = [{"title": "Read note", "tool": "fs.read"}, {"title": "Think", "tool": None}]
    _seed_checkpoint("t-stop-none", "k-stop-none", "interrupted", 1, [_STOP_ROW], plan=plan)
    assert main.planner.cancel("t-stop-none")["state"] == "cancelled"
    reply = _run_existing("k-stop-none")
    assert reply["state"] == "cancelled" and "inFlight" not in reply
    assert reply["results"] == [_STOP_ROW]


def test_existing_event_outcome_marks_existing(monkeypatch):
    from tests.test_planner_lifecycle import ScriptedRouter

    _seed_checkpoint("t-ev-risk", "k-ev-risk", "interrupted", 1, [_WROTE])
    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    outcome = asyncio.run(main._collect_task(own.run("g", idempotency_key="k-ev-risk"), _send_nothing))
    assert outcome["existing"] is True and outcome["state"] == "interrupted" and outcome["done"] is False
    assert outcome["taskId"] == "t-ev-risk"
    assert outcome["results"] == [_WROTE] and outcome["executedSteps"] == ["Save note"]
    main.storage.create_task("t-ev-done", "g", idempotency_key="k-ev-done")
    main.storage.finish_task("t-ev-done", "done")
    done = asyncio.run(main._collect_task(own.run("g", idempotency_key="k-ev-done"), _send_nothing))
    assert done["existing"] is True and done["done"] is True and done["state"] == "done" and done["results"] == []


@pytest.mark.parametrize("allow", [True, False])
def test_approved_task_is_not_reported_interrupted_before_resume(allow):
    key = f"k-appr-live-{allow}"
    _seed_waiting(f"t-appr-live-{allow}", key=key)
    assert main.planner.approve(f"t-appr-live-{allow}", "s2", allow)["ok"] is True
    assert _existing(main.planner, key)["state"] == "running"  # the owner just decided: not a dead task
    main.planner.live.discard(f"t-appr-live-{allow}")


@pytest.mark.parametrize("allow", [True, False])
def test_approved_task_reports_interrupted_after_a_restart(allow):
    from planner import Planner

    key = f"k-appr-restart-{allow}"
    _seed_waiting(f"t-appr-restart-{allow}", key=key)
    assert main.planner.approve(f"t-appr-restart-{allow}", "s2", allow)["ok"] is True
    main.planner.live.discard(f"t-appr-restart-{allow}")
    fresh = Planner(main.planner.router, main.planner.tools, main.planner.memory, main.storage)
    assert fresh.live == set()
    assert _existing(fresh, key)["state"] == "interrupted"


def test_live_set_empty_after_resume_and_cancel(monkeypatch):
    from tests.test_planner_lifecycle import ScriptedRouter

    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    one = [{"title": "one", "tool": "read", "args": {}}]

    def seed(task_id):
        main.storage.create_task(task_id, "g")
        main.storage.save_checkpoint(
            task_id, {"goal": "g", "plan": one, "stepIndex": 0, "state": "waiting-approval", "results": []}
        )
        assert own.approve(task_id, "s1", True)["ok"] is True
        assert task_id in own.live

    async def drain(gen):
        return [event async for event in gen]

    seed("t-live-resume")
    assert asyncio.run(drain(own.resume("t-live-resume")))[-1]["type"] == "done"
    assert own.live == set()

    main.storage.create_task("t-live-denied", "g")
    main.storage.save_checkpoint(
        "t-live-denied", {"goal": "g", "plan": one, "stepIndex": 0, "state": "waiting-approval", "results": []}
    )
    assert own.approve("t-live-denied", "s1", False)["ok"] is True
    assert "t-live-denied" in own.live
    assert [e["type"] for e in asyncio.run(drain(own.resume("t-live-denied")))] == ["cancelled"]
    assert own.live == set()

    seed("t-live-cancel")
    assert own.cancel("t-live-cancel")["state"] == "cancelled"
    assert own.live == set()
    row = main.storage.conn.execute("SELECT state FROM tasks WHERE id='t-live-cancel'").fetchone()
    assert row["state"] == "cancelled"


class _Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def _approved_task(own, task_id, key):
    one = [{"title": "one", "tool": "read", "args": {}}]
    main.storage.create_task(task_id, "g", idempotency_key=key)
    main.storage.save_checkpoint(
        task_id, {"goal": "g", "plan": one, "stepIndex": 0, "state": "waiting-approval", "results": []}
    )
    assert own.approve(task_id, "s1", True)["ok"] is True


def test_approve_without_a_resume_does_not_leak_the_live_flag(monkeypatch):
    from planner import APPROVE_LIVE_GRACE
    from tests.test_planner_lifecycle import ScriptedRouter

    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    own.clock = clock = _Clock()
    _approved_task(own, "t-leak", "k-leak")
    assert APPROVE_LIVE_GRACE == 30
    assert _existing(own, "k-leak")["state"] == "running"  # inside the grace: the resume is about to start
    clock.now += APPROVE_LIVE_GRACE - 1
    assert _existing(own, "k-leak")["state"] == "running"
    clock.now += 2  # the RPC was dropped: nothing ever resumed it
    assert _existing(own, "k-leak")["state"] == "interrupted"
    assert "t-leak" not in own.live


def test_resume_after_the_grace_still_runs_the_approved_step(monkeypatch):
    from planner import APPROVE_LIVE_GRACE
    from tests.test_planner_lifecycle import ScriptedRouter

    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    own.clock = clock = _Clock()
    _approved_task(own, "t-late", "k-late")
    clock.now += APPROVE_LIVE_GRACE + 5
    assert _existing(own, "k-late")["state"] == "interrupted"

    async def drain(gen):
        return [event async for event in gen]

    events = asyncio.run(drain(own.resume("t-late")))
    assert events[-1]["type"] == "done"  # the recorded decision is still valid after the grace
    assert "t-late" not in own.live


def test_resume_within_the_grace_clears_the_deadline(monkeypatch):
    from tests.test_planner_lifecycle import ScriptedRouter

    own = _own_planner(monkeypatch, ScriptedRouter([_PLAN_ONE]))
    own.clock = clock = _Clock()
    _approved_task(own, "t-grace", "k-grace")
    assert "t-grace" in own.live and "t-grace" in own._live_deadline
    seen: list[bool] = []

    async def scenario():
        async for event in own.resume("t-grace"):
            if event["type"] == "resumed":
                clock.now += 600  # a long resume is never expired by the grace
                seen.append("t-grace" in own.live)
                seen.append(_existing(own, "k-grace")["state"] == "running")
                seen.append("t-grace" not in own._live_deadline)

    asyncio.run(scenario())
    assert seen == [True, True, True]
    assert "t-grace" not in own.live and "t-grace" not in own._live_deadline


def test_a_denied_task_never_reads_as_retry_safe_after_the_grace(monkeypatch):
    from planner import APPROVE_LIVE_GRACE, Planner

    own = main.planner  # the kernel's real tools say fs.write is a write
    clock = _Clock()
    monkeypatch.setattr(own, "clock", clock)
    plan = [{"title": "Save note", "tool": "fs.write", "args": {"path": "n.txt"}}]
    main.storage.create_task("t-denied", "g", idempotency_key="k-denied")
    main.storage.save_checkpoint(
        "t-denied", {"goal": "g", "plan": plan, "stepIndex": 0, "state": "waiting-approval", "results": []}
    )
    assert own.approve("t-denied", "s1", False)["ok"] is True
    clock.now += APPROVE_LIVE_GRACE + 1  # the resume never came
    found = _existing(own, "k-denied")
    assert found["state"] in {"interrupted", "cancelled"}
    assert found["inFlight"] == {"stepId": "s1", "tool": "fs.write", "risk": "write"}  # never retry-safe
    fresh = Planner(own.router, own.tools, own.memory, main.storage)  # a restart between approve and resume
    assert _existing(fresh, "k-denied")["inFlight"]["risk"] == "write"

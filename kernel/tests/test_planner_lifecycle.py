"""A kernel task is stoppable while it plans, and a model error always ends in a terminal failed state."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from db import Storage  # noqa: E402
from planner import MAX_PLAN_STEPS, RESULT_CAP, TOTAL_RESULT_CAP, Planner  # noqa: E402
from tests.test_planner_control import PLAN_SAFE, FlakyTools  # noqa: E402
from tests.test_planner_resume import FakeAuthority, FakeMemory, FakeRouter  # noqa: E402


@pytest.fixture
def storage():
    with tempfile.TemporaryDirectory() as tmp:
        store = Storage(Path(tmp) / "friday.sqlite3")
        store.migrate()
        yield store
        store.close()


class ScriptedRouter(FakeRouter):
    """Answers each `complete` call from a script; an Exception in the script is raised."""

    def __init__(self, script):
        super().__init__("")
        self.script = list(script)
        self.calls = 0

    async def complete(self, model, messages, explicit_paid: bool = False) -> str:
        self.calls += 1
        item = self.script[min(self.calls, len(self.script)) - 1]
        if isinstance(item, Exception):
            raise item
        return item


class GateRouter(FakeRouter):
    """The plan call waits until the test releases it, so the task is observably mid-planning."""

    def __init__(self, plan_json: str):
        super().__init__(plan_json)
        self.gate = asyncio.Event()

    async def complete(self, model, messages, explicit_paid: bool = False) -> str:
        await self.gate.wait()
        return self.plan_json


async def _drain(gen):
    return [event async for event in gen]


def _state(storage, task_id):
    return [t for t in storage.tasks() if t["id"] == task_id][0]["state"]


def test_stop_during_planning_lists_task(storage):
    async def scenario():
        router = GateRouter(PLAN_SAFE)
        tools = FlakyTools(failures=0)
        planner = Planner(router, tools, FakeMemory(), storage)
        gen = planner.run("go")
        first = await gen.__anext__()
        assert first["type"] == "created"
        task = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0)  # the generator is now inside router.complete
        listed = planner.pending()
        assert [c["taskId"] for c in listed] == [first["taskId"]]
        assert listed[0]["state"] == "planning"
        planner.cancel(first["taskId"])
        router.gate.set()
        events = [await task]
        events += [e async for e in gen]
        return first["taskId"], events, tools

    task_id, events, tools = asyncio.run(scenario())
    assert events[-1]["type"] == "cancelled"
    assert tools.calls == 0
    assert _state(storage, task_id) == "cancelled"


def test_cancel_flag_honoured_before_step1(storage):
    planner = Planner(FakeRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)

    async def scenario():
        gen = planner.run("go")
        created = await gen.__anext__()
        planner.cancel(created["taskId"])
        return created["taskId"], [created, *[e async for e in gen]]

    task_id, events = asyncio.run(scenario())
    kinds = [e["type"] for e in events]
    assert kinds[-1] == "cancelled"
    assert "planned" not in kinds  # the flag is honoured before the plan is announced or step 1 starts
    assert "running" not in kinds
    assert planner.tools.calls == 0
    assert _state(storage, task_id) == "cancelled"


def _failed_model_error(storage, events, task_id):
    assert events[-1]["type"] == "failed"
    assert events[-1]["reason"] == "model_error"
    assert _state(storage, task_id) == "failed"


def test_model_error_on_plan_call_ends_failed(storage):
    planner = Planner(ScriptedRouter([ConnectionError("engine down")]), FlakyTools(0), FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    _failed_model_error(storage, events, events[0]["taskId"])
    assert planner.pending() == []


def test_model_error_on_retry_call_ends_failed(storage):
    router = ScriptedRouter(["not json at all", RuntimeError("429")])
    planner = Planner(router, FlakyTools(0), FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    _failed_model_error(storage, events, events[0]["taskId"])
    assert router.calls == 2


def test_unparsable_output_still_ends_failed_without_model_error(storage):
    planner = Planner(ScriptedRouter(["nope", "still nope"]), FlakyTools(0), FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    assert events[-1]["type"] == "failed"
    assert "reason" not in events[-1]
    assert _state(storage, events[0]["taskId"]) == "failed"


def test_model_error_on_lesson_call_ends_failed(storage):
    router = ScriptedRouter([PLAN_SAFE, RuntimeError("429")])
    tools = FlakyTools(failures=99)
    planner = Planner(router, tools, FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    _failed_model_error(storage, events, events[0]["taskId"])


def test_step_output_capped_and_json_intact(storage):
    class BigTools(FlakyTools):
        async def execute(self, name, args, authorization=None):
            return {"ok": True, "text": "x" * 250_000}

    plan = json.dumps({"steps": [{"title": "read", "tool": "read", "args": {}}, {"title": "w", "tool": "write"}]})

    class MixedTools(BigTools):
        def risk(self, name: str) -> str:
            return "safe"

        def describe(self):
            return [{"name": "read", "risk": "safe"}, {"name": "write", "risk": "safe"}]

    tools = MixedTools(0)
    tools.authority = FakeAuthority()
    planner = Planner(FakeRouter(plan), tools, FakeMemory(), storage)

    async def scenario():
        gen = planner.run("go")
        events = []
        async for event in gen:
            events.append(event)
            if event.get("stepId") == "s2" and event["type"] == "running":  # the s2 checkpoint holds the s1 result
                break
        await gen.aclose()
        return events

    events = asyncio.run(scenario())
    task_id = events[0]["taskId"]
    open_rows = storage.open_checkpoints()
    assert [row["taskId"] for row in open_rows] == [task_id]
    stored = open_rows[0]["results"][0]["result"]
    assert stored["truncated"] is True
    assert stored["bytes"] > 250_000
    assert len(stored["output"]) <= RESULT_CAP
    assert RESULT_CAP == 8000


def _checkpoint_state(storage, task_id):
    row = storage.load_checkpoint(task_id)
    return row["state"] if row else None


def test_closed_generator_mid_plan_finishes_planning_task_cancelled(storage):
    async def scenario():
        planner = Planner(GateRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)
        gen = planner.run("go")
        created = await gen.__anext__()  # the checkpoint is `planning` and the plan call has not returned
        assert _checkpoint_state(storage, created["taskId"]) == "planning"
        await gen.aclose()
        return planner, created["taskId"]

    planner, task_id = asyncio.run(scenario())
    assert _state(storage, task_id) == "cancelled"
    assert _checkpoint_state(storage, task_id) == "cancelled"
    assert task_id not in [c["taskId"] for c in planner.pending()]
    assert planner.live == set()


def test_cancelled_task_inside_the_plan_call_finishes_cancelled(storage):
    async def scenario():
        planner = Planner(GateRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)
        gen = planner.run("go")
        created = await gen.__anext__()
        waiting = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0)  # the generator is inside router.complete
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        return planner, created["taskId"]

    planner, task_id = asyncio.run(scenario())
    assert _state(storage, task_id) == "cancelled"
    assert _checkpoint_state(storage, task_id) == "cancelled"
    assert planner.live == set()


def test_cancel_finishes_planning_task(storage):
    planner = Planner(FakeRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)
    storage.create_task("t-plan", "g")
    storage.save_checkpoint("t-plan", {"goal": "g", "plan": [], "stepIndex": 0, "state": "planning"})
    planner.cancel("t-plan")
    assert _state(storage, "t-plan") == "cancelled"
    assert _checkpoint_state(storage, "t-plan") == "cancelled"
    assert planner.pending() == []


def test_cancel_during_planning_stays_cancelled(storage):
    async def scenario():
        router = GateRouter(PLAN_SAFE)
        tools = FlakyTools(failures=0)
        planner = Planner(router, tools, FakeMemory(), storage)
        gen = planner.run("go")
        created = await gen.__anext__()
        waiting = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0)
        planner.cancel(created["taskId"])
        assert _state(storage, created["taskId"]) == "cancelled"
        router.gate.set()
        events = [created, await waiting]
        events += [e async for e in gen]
        return created["taskId"], events, tools

    task_id, events, tools = asyncio.run(scenario())
    assert [e["type"] for e in events][-1] == "cancelled"
    assert "planned" not in [e["type"] for e in events]
    assert tools.calls == 0
    assert _state(storage, task_id) == "cancelled"  # the run did not undo the cancel
    assert _checkpoint_state(storage, task_id) == "cancelled"


class GateMemory(FakeMemory):
    """Recall waits until the test releases it."""

    def __init__(self):
        self.gate = asyncio.Event()

    async def recall(self, goal):
        await self.gate.wait()
        return []


def test_stop_during_recall_leaves_planning_checkpoint(storage):
    async def scenario():
        memory = GateMemory()
        tools = FlakyTools(failures=0)
        planner = Planner(FakeRouter(PLAN_SAFE), tools, memory, storage)
        gen = planner.run("go")
        waiting = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0)  # the generator is inside memory.recall
        listed = planner.pending()
        assert [c["state"] for c in listed] == ["planning"]
        task_id = listed[0]["taskId"]
        planner.cancel(task_id)
        memory.gate.set()
        events = []
        try:
            events.append(await waiting)
        except StopAsyncIteration:
            pass
        events += [e async for e in gen]
        return task_id, events, tools

    task_id, events, tools = asyncio.run(scenario())
    assert events[-1]["type"] == "cancelled"
    assert "running" not in [e["type"] for e in events]
    assert tools.calls == 0
    assert _state(storage, task_id) == "cancelled"
    assert _checkpoint_state(storage, task_id) == "cancelled"


class _BigTools(FlakyTools):
    def __init__(self, size: int, risks=None):
        super().__init__(0)
        self.size = size
        self.risks = risks or {}

    def describe(self):
        return [{"name": "read", "risk": "safe"}]

    def risk(self, name: str) -> str:
        return self.risks.get(name, "safe")

    async def execute(self, name, args, authorization=None):
        return {"ok": True, "text": "x" * self.size}


def _until_step_runs(planner, goal, step_id):
    async def scenario():
        gen = planner.run(goal)
        events = []
        async for event in gen:
            events.append(event)
            if event.get("stepId") == step_id and event["type"] == "running":
                break
        await gen.aclose()
        return events

    return asyncio.run(scenario())


def test_thirty_step_plan_checkpoint_stays_readable(storage):
    plan = json.dumps({"steps": [{"title": f"s{i}", "tool": "read", "args": {}} for i in range(31)]})
    tools = _BigTools(7900)
    tools.authority = FakeAuthority()
    planner = Planner(FakeRouter(plan), tools, FakeMemory(), storage)
    events = _until_step_runs(planner, "go", "s31")  # the s31 checkpoint holds the 30 results before it
    task_id = events[0]["taskId"]
    rows = storage.open_checkpoints()  # old code: json.JSONDecodeError (the stored text was cut mid-string)
    assert [row["taskId"] for row in rows] == [task_id]
    results = rows[0]["results"]
    assert len(results) == 30
    assert len(json.dumps(results)) < 150_000 and TOTAL_RESULT_CAP == 120_000
    assert results[0]["result"]["truncated"] is True and results[0]["result"]["bytes"] >= 7900
    assert "truncated" not in results[-1]["result"]  # the newest outputs stay whole
    assert [c["taskId"] for c in planner.recover()] == [task_id]  # recover() reads and rewrites it without raising
    assert _checkpoint_state(storage, task_id) == "interrupted"


def test_plan_over_step_cap_is_cut(storage):
    plan = json.dumps({"steps": [{"title": f"s{i}", "tool": "read", "args": {}} for i in range(60)]})
    tools = FlakyTools(failures=0)
    planner = Planner(FakeRouter(plan), tools, FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    planned = [e for e in events if e["type"] == "planned"][0]
    assert MAX_PLAN_STEPS == 40
    assert len(planned["steps"]) == 40 and planned["truncatedSteps"] == 20
    assert tools.calls == 40
    assert events[-1]["type"] == "done"


def test_plan_within_step_cap_has_no_truncated_marker(storage):
    planner = Planner(FakeRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)
    events = asyncio.run(_drain(planner.run("go")))
    assert "truncatedSteps" not in [e for e in events if e["type"] == "planned"][0]


def test_step_results_carry_tool_risk(storage):
    plan = json.dumps(
        {
            "steps": [
                {"title": "r", "tool": "read", "args": {}},
                {"title": "w", "tool": "write", "args": {}},
                {"title": "n", "tool": "odd", "args": {}},
                {"title": "r2", "tool": "read", "args": {}},
            ]
        }
    )
    tools = _BigTools(10, risks={"write": "write", "odd": "mutating"})
    tools.authority = FakeAuthority()
    planner = Planner(FakeRouter(plan), tools, FakeMemory(), storage, auto_approve_writes=True)
    _until_step_runs(planner, "go", "s4")
    stored = storage.open_checkpoints()[0]["results"]
    assert [(row["tool"], row.get("risk")) for row in stored] == [("read", "safe"), ("write", "write"), ("odd", None)]
    assert "risk" not in stored[2]  # a tool whose risk is not safe, write or exec carries no risk key
    done = asyncio.run(
        _drain(Planner(FakeRouter(plan), tools, FakeMemory(), storage, auto_approve_writes=True).run("go2"))
    )
    final = [e for e in done if e["type"] == "done" and not e.get("stepId")][0]
    assert [row.get("risk") for row in final["results"]] == ["safe", "write", None, "safe"]


def _existing(planner, key):
    found = planner.existing_task(key)
    assert found is not None
    return found


def test_recover_finishes_stranded_running_rows(storage):
    planner = Planner(FakeRouter(PLAN_SAFE), FlakyTools(failures=0), FakeMemory(), storage)
    storage.create_task("t-with-cp", "g", idempotency_key="k-with-cp")
    storage.save_checkpoint(
        "t-with-cp", {"goal": "g", "plan": [{"title": "a", "tool": "read"}], "stepIndex": 0, "state": "running"}
    )
    storage.create_task("t-no-cp", "g", idempotency_key="k-no-cp")
    storage.create_task("t-waiting", "g", idempotency_key="k-waiting")
    storage.save_checkpoint(
        "t-waiting",
        {"goal": "g", "plan": [{"title": "a", "tool": "read"}], "stepIndex": 0, "state": "waiting-approval"},
    )
    storage.create_task("t-live", "g", idempotency_key="k-live")
    planner.live.add("t-live")
    planner.recover()
    assert _state(storage, "t-with-cp") == "interrupted"
    assert _state(storage, "t-no-cp") == "failed"
    assert [t for t in storage.tasks() if t["id"] == "t-no-cp"][0]["error"] == "interrupted"
    assert _state(storage, "t-live") == "running"  # a live executor is not a stranded row
    assert _existing(planner, "k-with-cp")["state"] == "interrupted"
    assert _existing(planner, "k-no-cp")["state"] == "failed"
    assert _existing(planner, "k-waiting")["state"] == "waiting-approval"

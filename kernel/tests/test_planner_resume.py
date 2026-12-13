"""Approval must resume the SAME task, from disk, after a restart."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from db import Storage  # noqa: E402
from planner import Planner  # noqa: E402


class FakeRouter:
    def __init__(self, plan_json: str):
        self.plan_json = plan_json

    def by_role(self, role: str):
        return object()

    async def complete(self, model, messages, explicit_paid: bool = False) -> str:
        return self.plan_json


class FakeAuthority:
    """Stands in for the shared signing authority the planner mints with."""

    def issue(self, tool, args=None, risk="exec", requester="planner"):
        return f"token:{tool}"


class FakeTools:
    def __init__(self):
        self.calls: list[str] = []
        self.authority = FakeAuthority()
        self.authorizations: list[str | None] = []

    def describe(self):
        return [{"name": "read", "risk": "safe"}, {"name": "write", "risk": "mutating"}]

    def risk(self, name: str) -> str:
        return "safe" if name == "read" else "mutating"

    async def execute(self, name, args, authorization=None):
        self.calls.append(name)
        self.authorizations.append(authorization)
        if self.risk(name) != "safe" and not authorization:
            return {"ok": False, "error": "approval required"}
        return {"ok": True, "name": name}


class FakeMemory:
    async def recall(self, goal):
        return []

    async def add_lesson(self, text, context=""):
        return None


PLAN = (
    '{"steps":[{"title":"look","tool":"read","args":{}},'
    '{"title":"change","tool":"write","args":{}},'
    '{"title":"confirm","tool":"read","args":{}}]}'
)


async def drain(gen):
    return [event async for event in gen]


def _checkpoint(storage, task_id):
    row = storage.load_checkpoint(task_id)
    assert row is not None
    return row


class PlannerResumeTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.db = Path(self.dir.name) / "friday.sqlite3"
        self.storage = Storage(self.db)
        self.storage.migrate()
        self.tools = FakeTools()
        self.planner = Planner(FakeRouter(PLAN), self.tools, FakeMemory(), self.storage)

    def tearDown(self):
        self.storage.close()
        for extra in getattr(self, "_extra_storage", []):
            extra.close()
        self.dir.cleanup()

    def test_pause_persists_and_approval_finishes_the_same_task(self):
        events = asyncio.run(drain(self.planner.run("do the thing")))
        kinds = [e["type"] for e in events]
        self.assertIn("approval-required", kinds)
        task_id = events[0]["taskId"]
        self.assertEqual(self.tools.calls, ["read"])  # stopped before the risky step

        # The pause is on disk, not in memory.
        checkpoint = _checkpoint(self.storage, task_id)
        self.assertEqual(checkpoint["state"], "waiting-approval")
        self.assertEqual(checkpoint["stepIndex"], 1)
        self.assertEqual(len(checkpoint["plan"]), 3)
        self.assertEqual([c["taskId"] for c in self.planner.pending()], [task_id])

        # Simulate a kernel restart: a brand new planner over the same file.
        restarted_storage = Storage(self.db)
        self._extra_storage = [restarted_storage]
        restarted = Planner(FakeRouter(PLAN), self.tools, FakeMemory(), restarted_storage)
        decision = restarted.approve(task_id, "s2", True)
        self.assertTrue(decision["ok"])

        resumed = asyncio.run(drain(restarted.resume(task_id)))
        kinds = [e["type"] for e in resumed]
        self.assertEqual(kinds[0], "resumed")
        self.assertIn("done", kinds)
        # The remaining steps really executed, in order, exactly once.
        self.assertEqual(self.tools.calls, ["read", "write", "read"])
        self.assertIsNone(self.storage.load_checkpoint(task_id))
        state = [t for t in self.storage.tasks() if t["id"] == task_id][0]["state"]
        self.assertEqual(state, "done")

    def test_denial_cancels_instead_of_pretending(self):
        events = asyncio.run(drain(self.planner.run("do the thing")))
        task_id = events[0]["taskId"]
        self.planner.approve(task_id, "s2", False)
        resumed = asyncio.run(drain(self.planner.resume(task_id)))
        self.assertEqual([e["type"] for e in resumed], ["cancelled"])
        self.assertEqual(self.tools.calls, ["read"])
        state = [t for t in self.storage.tasks() if t["id"] == task_id][0]["state"]
        self.assertEqual(state, "cancelled")

    def test_approval_without_a_pending_step_is_rejected(self):
        self.assertFalse(self.planner.approve("task-nope", "s1", True)["ok"])


class PlannerRecoverCancelTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = Storage(Path(self.dir.name) / "friday.sqlite3")
        self.storage.migrate()
        self.planner = Planner(FakeRouter(PLAN), FakeTools(), FakeMemory(), self.storage)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def _seed(self, task_id, state):
        self.storage.create_task(task_id, "g")
        self.storage.save_checkpoint(
            task_id,
            {"goal": "g", "plan": [{"title": "a", "tool": "read"}], "stepIndex": 0, "state": state, "results": []},
        )

    def _row(self, task_id):
        return [t for t in self.storage.tasks() if t["id"] == task_id][0]["state"]

    def test_recover_honours_a_cancel_flag_left_without_an_executor(self):
        self._seed("task-flagged", "running")
        self.storage.request_cancel("task-flagged", "owner cancelled")
        self._seed("task-plain", "running")
        recovered = self.planner.recover()
        self.assertEqual([c["taskId"] for c in recovered], ["task-plain"])  # the flagged task is not resumable
        self.assertEqual(self._row("task-flagged"), "cancelled")
        self.assertEqual(_checkpoint(self.storage, "task-flagged")["state"], "cancelled")
        self.assertNotIn("task-flagged", [c["taskId"] for c in self.planner.pending()])
        self.assertEqual(self._row("task-plain"), "interrupted")  # no flag: resumable as before

    def _stop_without_executor(self, state):
        plan = [{"title": "Read note", "tool": "read"}, {"title": "Save note", "tool": "write"}]
        row = {"stepId": "s1", "tool": "read", "result": {"ok": True}, "risk": "safe"}
        self.storage.create_task("t-stop", "g", idempotency_key="k-stop")
        self.storage.save_checkpoint(
            "t-stop", {"goal": "g", "plan": plan, "stepIndex": 1, "state": state, "results": [row]}
        )
        self.storage.request_cancel("t-stop", "owner cancelled")
        self.planner.recover()
        self.assertEqual(self._row("t-stop"), "cancelled")
        found = self.planner.existing_task("k-stop")
        assert found is not None
        self.assertEqual(found["state"], "cancelled")
        self.assertEqual(found["inFlight"], {"stepId": "s2", "tool": "write", "risk": "mutating"})
        self.assertEqual(found["results"], [row])
        self.assertEqual(found["executedSteps"], ["Read note"])

    def test_recover_cancel_flag_keeps_the_in_flight_step_running(self):
        self._stop_without_executor("running")

    def test_recover_cancel_flag_keeps_the_in_flight_step_interrupted(self):
        self._stop_without_executor("interrupted")

    def test_a_recovering_checkpoint_reports_the_in_flight_step(self):
        plan = [{"title": "Read note", "tool": "read"}, {"title": "Save note", "tool": "write"}]
        self.storage.create_task("t-recovering", "g", idempotency_key="k-recovering")
        self.storage.save_checkpoint(
            "t-recovering", {"goal": "g", "plan": plan, "stepIndex": 1, "state": "recovering", "results": []}
        )
        found = self.planner.existing_task("k-recovering")
        assert found is not None
        self.assertEqual(found["inFlight"], {"stepId": "s2", "tool": "write", "risk": "mutating"})

    def test_a_stored_non_string_tool_never_raises_and_is_never_safe(self):
        plan = [{"title": "Odd", "tool": ["write"]}]
        self.storage.create_task("t-odd", "g", idempotency_key="k-odd")
        self.storage.save_checkpoint("t-odd", {"goal": "g", "plan": plan, "stepIndex": 0, "state": "running"})
        found = self.planner.existing_task("k-odd")
        assert found is not None
        self.assertNotEqual(found["inFlight"]["risk"], "safe")  # the real tool table answers exec for an unknown name
        events = asyncio.run(drain(self.planner.resume("t-odd")))  # no TypeError, nothing runs without approval
        self.assertNotIn("done", [e["type"] for e in events])
        self.assertEqual(self.planner.tools.calls, [])

    def test_recover_skips_a_live_planning_checkpoint(self):
        self._seed("task-live-plan", "planning")
        self._seed("task-live-run", "running")
        self.planner.live.update({"task-live-plan", "task-live-run"})
        self.assertEqual(self.planner.recover(), [])
        self.assertEqual(self._row("task-live-plan"), "running")
        self.assertEqual(_checkpoint(self.storage, "task-live-plan")["state"], "planning")
        self.assertEqual(self._row("task-live-run"), "running")  # a live executor is not marked interrupted
        self.assertEqual(_checkpoint(self.storage, "task-live-run")["state"], "running")

    def test_recover_fails_a_dead_planning_checkpoint(self):
        self._seed("task-dead-plan", "planning")
        self.assertEqual(self.planner.recover(), [])
        row = [t for t in self.storage.tasks() if t["id"] == "task-dead-plan"][0]
        self.assertEqual(row["state"], "failed")
        self.assertEqual(row["error"], "interrupted while planning")
        self.assertIsNone(self.storage.load_checkpoint("task-dead-plan"))

    def test_recover_cancelled_checkpoint_with_running_row(self):
        self._seed("task-cancelled-cp", "cancelled")  # the row is still running: the executor died before finishing it
        self.planner.recover()
        self.assertEqual(self._row("task-cancelled-cp"), "cancelled")


if __name__ == "__main__":
    unittest.main()

"""Which toolkit actions a model is offered for a request, measured on the shipped manifests: recall over a fixed set of
requests in English, Hinglish and Devanagari, the places write actions may take, the schemas and examples, the argument
check and a run that outlives its wait."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import desktop_tools  # noqa: E402
from hinglish_lexicon import tool_terms  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
REQUESTS = json.loads((Path(__file__).parent / "fixtures" / "tool-recall.json").read_text(encoding="utf-8"))


def shipped_rows() -> dict[str, list[dict]]:
    """The shipped actions in the shape the desktop sends them (``electron/tool-model-bridge.cjs`` ``buildToolCatalog``,
    whose own test checks this fixture's names against the real one)."""
    rows: dict[str, list[dict]] = {"safe": [], "write": []}
    for path in sorted((ROOT / "tools").glob("*/*/tool.json")):
        kit = json.loads(path.read_text(encoding="utf-8"))
        actions = kit.get("actions")
        for name, action in actions.items() if isinstance(actions, dict) else ():
            off = action.get("default") == "off" or action.get("sensitive") or action.get("private")
            tier = action.get("risk")
            if off or action.get("kernelTool") or tier not in rows:
                continue
            rows[tier].append(
                {
                    "wire": f"tk__{path.parent.name}__{name}",
                    "description": f"{kit['name']} · {action['summary']}",
                    "parameters": action.get("params"),
                    "phrases": action.get("phrases", []),
                    "keywords": action.get("keywords", []),
                    "topics": kit.get("keywords", []),
                    "category": kit.get("category", ""),
                    "toolkit": f"tools/{path.parent.parent.name}/{path.parent.name}",
                    "action": name,
                    "summary": action["summary"],
                    "risk": tier,
                    "name": kit["name"],
                    "prompt": action.get("approvalPrompt") or "",
                }
            )
    return rows


@pytest.fixture
def shipped():
    rows = shipped_rows()
    desktop_tools.sync(rows["safe"], rows["write"])
    yield rows
    desktop_tools.sync([])


def recall(rows: list[dict], cap: int, proposals: bool = False) -> tuple[float, list[str]]:
    missed = [
        row["ask"]
        for row in rows
        if not {e["wire"] for e in desktop_tools.shortlist(row["ask"], cap, proposals=proposals)} & set(row["want"])
    ]
    return 1 - len(missed) / len(rows), missed


def test_the_wanted_action_is_among_the_eight_offered(shipped):
    rows = REQUESTS["requests"]
    assert len(rows) >= 100
    assert all(any(desktop_tools.known(w) for w in row["want"]) for row in rows)
    share, missed = recall(rows, 8)
    assert share >= 0.95, missed
    assert recall(rows, 3)[0] >= 0.88
    for script in ("english", "hinglish", "devanagari"):
        part = [row for row in rows if row["script"] == script]
        assert len(part) >= 30, script
        share, missed = recall(part, 8)
        assert share >= 0.95, (script, missed)


def test_write_actions_take_at_most_three_places_and_cost_no_recall(shipped):
    rows = [*REQUESTS["requests"], *REQUESTS["proposals"]]
    share, missed = recall(rows, 8, proposals=True)
    assert share >= 0.95, missed
    for row in rows:
        offered = desktop_tools.shortlist(row["ask"], 8, proposals=True)
        assert len(offered) <= 8
        assert sum(e["risk"] == "write" for e in offered) <= desktop_tools.MAX_PROPOSABLE
        # Without a window that can show a proposal, no write action is ever offered.
        assert all(e["risk"] == "safe" for e in desktop_tools.shortlist(row["ask"], 8))


def test_small_talk_is_offered_nothing(shipped):
    for line in REQUESTS["talk"]:
        assert desktop_tools.shortlist(line, 8, proposals=True) == [], line


def test_words_match_whole_and_through_the_lexicon():
    assert tool_terms("मौसम") == tool_terms("mausam") == ("weather",)
    assert tool_terms("फोल्डर") == ("folder",)
    assert tool_terms("है") == tool_terms("the") == ()
    desktop_tools.sync(
        [
            {"wire": "tk__media__start", "description": "Start it"},
            {"wire": "tk__media__art", "description": "Make art"},
        ]
    )
    try:
        assert [e["wire"] for e in desktop_tools.shortlist("art")] == ["tk__media__art"]
        assert [e["wire"] for e in desktop_tools.shortlist("starting")] == ["tk__media__start"]
    finally:
        desktop_tools.sync([])


def test_the_desktop_routers_picks_come_first_and_reliability_only_breaks_ties():
    rows = [
        {"wire": f"tk__kit__{name}", "description": "Copy notes", "toolkit": "tools/a/kit", "action": name, **extra}
        for name, extra in (("aa", {"score": 0.2}), ("bb", {"score": 0.9}), ("cc", {}))
    ]
    desktop_tools.sync([*rows, {"wire": "tk__other__go", "description": "Unrelated", "toolkit": "tools/a/other"}])
    try:
        assert [e["action"] for e in desktop_tools.shortlist("copy notes")] == ["bb", "cc", "aa"]
        first = desktop_tools.shortlist("copy notes", 2, hints=["tools/a/other#go", "tk__files__delete", 7])
        assert [e["wire"] for e in first] == ["tk__other__go", "tk__kit__bb"]
        assert [e["wire"] for e in desktop_tools.shortlist("", 8, hints=["tk__kit__cc"])] == ["tk__kit__cc"]
    finally:
        desktop_tools.sync([])


SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["path"],
    "properties": {
        "path": {"type": "string", "description": "The file", "maxLength": 20},
        "width": {"type": "integer", "minimum": 1, "maximum": 100},
        "mode": {"type": "string", "enum": ["fit", "fill"]},
        "tags": {"type": "array", "items": {"type": "string"}},
        "on": {"type": "boolean"},
    },
}


def test_an_example_and_the_arguments_reach_the_model_in_short_form():
    row = {"wire": "tk__image__resize", "description": "Resize", "parameters": SCHEMA}
    desktop_tools.sync([{**row, "example": {"path": "a.png", "width": 80}}])
    try:
        about = desktop_tools.schemas("resize")[0]["function"]["description"]
        assert about == 'Resize Example: {"path": "a.png", "width": 80}'
        seen = desktop_tools.describe("resize")[0]
        assert seen["args"][0] == "path: string (The file)"
        assert "mode?: one of fit|fill" in seen["args"]
        # A long example is left out whole: half a call would teach a wrong one.
        desktop_tools.sync([{**row, "example": {"path": "x" * 300}}])
        assert desktop_tools.schemas("resize")[0]["function"]["description"] == "Resize"
    finally:
        desktop_tools.sync([])


@pytest.mark.parametrize(
    ("args", "problem"),
    [
        ({"path": "a.png", "width": "80", "on": "true", "tags": ["x"]}, None),
        ({}, "path is required"),
        ({"path": ""}, "path is required"),
        ({"path": "a", "width": 500}, "width must be at most 100"),
        ({"path": "a", "width": "wide"}, "width must be integer"),
        ({"path": "a", "mode": "crop"}, "mode must be one of fit, fill"),
        ({"path": "a" * 21}, "path is longer than 20 characters"),
        ({"path": "a", "tags": [{}]}, "tags[0] must be string"),
        ({"path": "a", "size": 3}, "size is not a parameter"),
        ("a", "arguments must be an object"),
    ],
)
def test_the_argument_check_reads_like_the_desktops(args, problem):
    assert desktop_tools.check_args(SCHEMA, args) == ([problem] if problem else [])


def test_a_proposal_is_a_checked_call_that_never_runs():
    sent: list[dict] = []

    async def sender(frame):
        sent.append(frame)
        return 1

    row = {
        "wire": "tk__image__resize",
        "description": "Image · Resize",
        "parameters": SCHEMA,
        "toolkit": "tools/media/image",
        "action": "resize",
        "name": "Image",
        "summary": "Resize",
        "prompt": "Resize {path} to {width}?",
        "risk": "write",
    }
    assert desktop_tools.sync([], [row, {**row, "wire": "tk__image__wipe", "risk": "exec"}]) == {
        "count": 0,
        "proposable": 1,
    }
    desktop_tools.set_sender(sender)
    try:
        assert not desktop_tools.known(row["wire"]) and desktop_tools.proposable(row["wire"])
        assert not desktop_tools.proposable("tk__image__wipe")
        out = desktop_tools.propose(row["wire"], {"path": "a.png"})
        assert out["ok"] is False and out["needsOwner"] is True and out["ran"] is False
        assert out["proposal"] == {
            "id": "tools/media/image#resize",
            "wire": row["wire"],
            "name": "Image",
            "action": "resize",
            "summary": "Resize",
            "risk": "write",
            "args": {"path": "a.png"},
            "prompt": "Resize a.png to …?",
        }
        assert "path is required" in desktop_tools.propose(row["wire"], {})["error"]
        assert desktop_tools.propose("tk__image__wipe", {})["disabled"] is True
        # The run path refuses it too: a write action has no way to run from the kernel.
        assert asyncio.run(desktop_tools.call(row["wire"], {"path": "a.png"}))["disabled"] is True
        assert sent == []
    finally:
        desktop_tools.sync([])
        desktop_tools.set_sender(None)


def test_a_paused_action_says_why_it_does_not_run():
    desktop_tools.sync([], [], ["tk__weather__current"])
    try:
        assert asyncio.run(desktop_tools.call("tk__weather__current", {}))["paused"] is True
    finally:
        desktop_tools.sync([])


def test_the_same_call_after_a_timeout_reads_the_running_one():
    sent: list[str] = []

    async def sender(frame):
        sent.append(frame["data"]["callId"])
        return 1

    async def go():
        first = await desktop_tools.call("tk__web__read", {"url": "a"}, timeout=0.01)
        other = await desktop_tools.call("tk__web__read", {"url": "b"}, timeout=0.01)
        again = await desktop_tools.call("tk__web__read", {"url": "a"}, timeout=0.01)
        assert desktop_tools.settle(sent[0], {"ok": True, "output": "page a"}) is True
        assert desktop_tools.settle(sent[0], {"ok": True, "output": "again"}) is False
        late = await desktop_tools.call("tk__web__read", {"url": "a"}, timeout=0.01)
        fresh = await desktop_tools.call("tk__web__read", {"url": "a"}, timeout=0.01)
        return first, other, again, late, fresh

    desktop_tools.sync([{"wire": "tk__web__read", "description": "Read a page"}])
    desktop_tools.set_sender(sender)
    try:
        first, _other, again, late, fresh = asyncio.run(go())
        assert first["running"] is True and "timed out" in first["error"] and again["running"] is True
        assert late["ok"] is True and late["late"] is True and late["output"] == "page a"
        assert late["_untrusted_data"] is True
        # An answer is read once: the next same call is a new run (two urls and that one).
        assert fresh["ok"] is False and len(sent) == 3
    finally:
        desktop_tools.sync([])
        desktop_tools.set_sender(None)
        desktop_tools._LATE.clear()
        desktop_tools._PENDING.clear()

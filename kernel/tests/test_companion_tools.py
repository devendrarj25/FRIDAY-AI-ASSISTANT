"""The phone menu shows each toolkit's safe actions that are on, and a tap is an ordinary chat turn (G2)."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import desktop_tools  # noqa: E402
from companion import PHONE_ACTIONS_PER_TOOLKIT, with_toolkit_actions  # noqa: E402

CAPS = [
    {"id": "tool:tools/knowledge/weather", "type": "tool", "name": "Weather", "ref": "tools/knowledge/weather"},
    {"id": "tool:tools/filesystem/files", "type": "tool", "name": "Files", "ref": "tools/filesystem/files"},
    {"id": "model:qwen", "type": "model", "name": "Qwen", "ref": "qwen"},
]

CATALOG = [
    {
        "wire": "tk__weather__rain_check",
        "description": "Weather · Will it rain",
        "toolkit": "tools/knowledge/weather",
        "action": "rain_check",
        "summary": "Will it rain",
    },
    {"wire": "tk__weather__now", "toolkit": "tools/knowledge/weather", "action": "now", "summary": "Weather now"},
    # Never in the catalogue the desktop pushes; dropped here too if one ever arrives.
    {"wire": "tk__files__delete", "toolkit": "tools/filesystem/files", "action": "delete", "risk": "write"},
    {"wire": "tk__generators__password", "toolkit": "tools/data/generators", "action": "password", "private": True},
]


def test_toolkits_carry_only_their_safe_actions_and_a_chat_prompt():
    try:
        desktop_tools.sync(CATALOG)
        caps = with_toolkit_actions(CAPS, desktop_tools.catalog())
        weather, files, model = caps
        assert [a["name"] for a in weather["actions"]] == ["rain_check", "now"]
        assert weather["actions"][0]["run"] == "run the Weather tool rain check"
        assert weather["actions"][0]["summary"] == "Will it rain"
        # The write action and the private action never reach the phone.
        assert "actions" not in files
        assert "actions" not in model
        assert all(set(a) == {"name", "summary", "run"} for a in weather["actions"])
    finally:
        desktop_tools.sync([])


def test_no_catalogue_means_no_actions_and_bad_rows_are_ignored():
    caps = with_toolkit_actions(CAPS + ["not a dict"], [])
    assert all("actions" not in c for c in caps if isinstance(c, dict))
    assert caps[-1] == "not a dict"
    assert with_toolkit_actions(None, CATALOG) == []


def test_one_toolkit_shows_a_bounded_number_of_actions():
    many = [
        {"wire": f"tk__weather__a{i}", "toolkit": "tools/knowledge/weather", "action": f"a{i}", "risk": "safe"}
        for i in range(40)
    ]
    caps = with_toolkit_actions(CAPS[:1], many)
    assert len(caps[0]["actions"]) == PHONE_ACTIONS_PER_TOOLKIT


def test_the_phone_page_renders_actions_as_chat_turns():
    source = Path(__file__).resolve().parents[1].joinpath("companion.py").read_text(encoding="utf-8")
    assert "Array.isArray(c.actions)?c.actions:[]" in source
    assert "function runToolAction(a)" in source
    run = source[source.index("function runToolAction(a)") :]
    run = run[: run.index("\n}\n")]
    # A tap is a chat (routed and gated on the desktop), never a direct tool or task call.
    assert "type:'chat'" in run
    assert "tool.exec" not in run and "type:'task'" not in run


def test_main_attaches_actions_from_the_client_tool_catalogue():
    source = Path(__file__).resolve().parents[1].joinpath("main.py").read_text(encoding="utf-8")
    assert "with_toolkit_actions(caps, desktop_tools.catalog())" in source

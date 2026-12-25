"""A surface cap (a spoken reply) is the answer room after a thinking budget: budget + cap, never budget + 2048."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import reasoning_control as rc  # noqa: E402


def test_a_budget_with_a_surface_cap_is_budget_plus_cap():
    spec = rc.Spec("budget", "low", 1024, False)
    assert rc.anthropic_fields(spec, {"max_tokens": 8000}, cap=300)["max_tokens"] == 1324
    assert rc.anthropic_fields(spec, {"max_tokens": 100}, cap=300)["max_tokens"] == 1324


def test_effort_with_a_surface_cap_is_the_effort_budget_plus_cap():
    spec = rc.Spec("effort", "medium", 4096, False)
    body = rc.anthropic_fields(spec, {"max_tokens": 2048}, cap=400)
    assert body["max_tokens"] == 4096 + 400 and body["thinking"] == {"type": "adaptive"}


def test_without_a_cap_the_old_room_stays():
    spec = rc.Spec("budget", "low", 1024, False)
    assert rc.anthropic_fields(spec, {"max_tokens": 100})["max_tokens"] == 1024 + rc.ANSWER_ROOM
    assert rc.anthropic_fields(spec, {"max_tokens": 9000})["max_tokens"] == 9000
    assert rc.anthropic_fields(spec, {}, cap=0)["max_tokens"] == 1024 + 2048  # no cap is no cap


def test_no_control_sends_nothing():
    assert rc.anthropic_fields(rc.NONE, {"max_tokens": 50}, cap=300) == {"max_tokens": 50}


def _spec(control: str, effort: str = "none") -> rc.Spec:
    return rc.spec_for({"reasoningControl": {"control": control}}, effort)


def test_none_effort_turns_thinking_off_and_sends_no_budget():
    budget = _spec("budget")
    assert budget == rc.NONE
    assert rc.anthropic_fields(budget, {"max_tokens": 300}, cap=300) == {"max_tokens": 300}
    effort = _spec("effort")
    assert effort.effort == "none" and effort.budget == 0
    assert rc.anthropic_fields(effort, {"max_tokens": 300}, cap=300) == {"max_tokens": 300}
    toggle = _spec("enable_thinking")
    assert rc.ollama_fields(toggle, {})["think"] is False
    assert rc.ollama_fields(toggle, {}, recorded_think=True)["think"] is False
    assert rc.openai_fields(toggle, {})["chat_template_kwargs"] == {"enable_thinking": False}


def test_none_effort_is_the_lowest_effort_where_thinking_cannot_be_turned_off():
    effort = _spec("effort")
    assert rc.openai_fields(effort, {})["reasoning_effort"] == "low"
    assert rc.ollama_fields(effort, {})["think"] == "low"


def test_other_unknown_efforts_still_fall_back_to_medium():
    assert _spec("effort", "extreme").effort == "medium"
    assert _spec("budget", "low").budget == 1024

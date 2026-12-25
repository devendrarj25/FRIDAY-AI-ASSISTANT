"""The fixed Python helper of the Holidays toolkit (`tools/time/holidays/py/holidays_tool.py`): dates, states, long
weekends, exchanges and working-day maths, all offline. The desktop runs it as `python -I <script>` (JSON on stdin, JSON
on stdout); here it is imported from its toolkit folder and also run once as the desktop runs it. `today` is always
given, so no test depends on the day it runs."""

from __future__ import annotations

import importlib.util
import json
import subprocess
from datetime import date
from pathlib import Path

import pytest
from isolated_python import isolated_argv  # noqa: E402

SCRIPT = Path(__file__).resolve().parents[2] / "tools" / "time" / "holidays" / "py" / "holidays_tool.py"
TODAY = "2026-12-25"


def _load():
    spec = importlib.util.spec_from_file_location("friday_toolkit_holidays", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = _load()
needs_package = pytest.mark.skipif(not tool.HAVE_HOLIDAYS, reason="the holidays package is not installed")


def ask(op: str, **params) -> dict:
    return tool.handle({"op": op, "today": TODAY, **params})


def test_a_missing_package_is_said_plainly(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tool, "HAVE_HOLIDAYS", False)
    got = ask("next")
    assert got["ok"] is False and got["needsPython"] is True and got["missingPackage"] == "holidays"
    assert "Doctor" in got["error"]


def test_dates_are_read_day_first_and_a_bare_date_is_the_next_one() -> None:
    today = date(2026, 12, 25)
    read = lambda text: tool.read_date(text, today).isoformat()  # noqa: E731
    assert read("2027-01-26") == "2027-01-26"
    assert read("today") == TODAY and read("कल") == "2026-12-26" and read("aaj") == TODAY
    assert read("5/6/2027") == "2027-06-05"
    assert read("15 August") == "2027-08-15" and read("aug 15th, 2026") == "2026-08-15"
    for wrong in ("", "2027-02-30", "31/4", "someday", "12 foo"):
        with pytest.raises(tool.ToolError):
            tool.read_date(wrong, today)


def test_the_desktop_must_say_the_day() -> None:
    if tool.HAVE_HOLIDAYS:
        assert tool.handle({"op": "next"})["ok"] is False
    assert tool.handle({"op": "nope", "today": TODAY})["ok"] is False


@needs_package
def test_lists_a_states_holidays_in_hindi_with_the_moon_dates_marked() -> None:
    got = ask("list", year=2027, month=3, state="राजस्थान", language="hindi")
    assert got["ok"] is True and got["state"] == "RJ" and got["language"] == "hi"
    rows = {row["date"]: row for row in got["holidays"]}
    assert rows["2027-03-23"]["name"] == "होली" and rows["2027-03-23"]["english"] == "Holi"
    assert any(row.get("mayMove") for row in got["holidays"])
    assert "can move by a day" in got["notice"]


@needs_package
def test_the_home_city_chooses_the_state_and_all_turns_it_off() -> None:
    assert ask("list", year=2027, home="Jaipur, Rajasthan")["state"] == "RJ"
    assert ask("list", year=2027, home="Bengaluru")["state"] == "KA"
    national = ask("list", year=2027, home="Jaipur", state="all")
    assert "state" not in national and "name your state" in national["notice"]
    # A home town the table does not know is not an error; a state the owner names wrongly is.
    assert "state" not in ask("list", year=2027, home="Smallville")
    assert "not a state I know in India" in ask("list", year=2027, state="Texas")["error"]
    assert ask("list", year=2027, country="usa", home="Jaipur")["place"] == "United States"


@needs_package
def test_next_counts_today_and_crosses_the_year() -> None:
    got = ask("next", count=2)
    assert [row["date"] for row in got["holidays"]] == ["2026-12-25", "2027-01-26"]
    assert got["holidays"][0]["inDays"] == 0 and "(today)" in got["answer"]
    assert ask("next", after="2027-01-01", count=1)["holidays"][0]["name"] == "Republic Day"


@needs_package
def test_is_holiday_tells_a_holiday_an_optional_day_a_weekend_and_a_working_day() -> None:
    assert ask("is_holiday", date="2027-01-26")["holiday"] is True
    optional = ask("is_holiday", date="2027-01-15")
    assert (
        optional["holiday"] is False and optional["optional"] is True and "Most offices stay open" in optional["answer"]
    )
    sunday = ask("is_holiday", date="2027-01-24")
    assert sunday["dayOff"] is True and "weekend day" in sunday["answer"]
    assert ask("is_holiday", date="2027-01-25")["answer"].startswith("No, ")
    # A six-day week: Saturday is a working day.
    assert ask("is_holiday", date="2027-01-23", weekend="sun")["dayOff"] is False


@needs_package
def test_long_weekends_with_and_without_a_leave_day() -> None:
    got = ask("long_weekends", year=2027, state="all")
    runs = {(row["from"], row["to"]): row for row in got["longWeekends"]}
    # Good Friday, Friday 26 March 2027: three days without leave.
    assert runs[("2027-03-26", "2027-03-28")]["leave"] == []
    # Republic Day is a Tuesday: the Monday bridges it.
    bridge = runs[("2027-01-23", "2027-01-26")]
    assert bridge["leave"] == ["2027-01-25"] and bridge["days"] == 4
    assert all(row["leave"] == [] for row in ask("long_weekends", year=2027, leaveDays=0)["longWeekends"])
    # The running year starts from today, unless the whole year is asked for.
    late = tool.handle({"op": "long_weekends", "today": "2027-10-01", "state": "all"})
    assert all(row["to"] >= "2027-10-01" for row in late["longWeekends"])
    whole = tool.handle({"op": "long_weekends", "today": "2027-10-01", "state": "all", "wholeYear": True})
    assert len(whole["longWeekends"]) > len(late["longWeekends"])
    assert ask("long_weekends", year=2027, weekend="none")["ok"] is False


@needs_package
def test_market_holidays_know_nse_by_default_and_refuse_an_unknown_exchange() -> None:
    got = ask("market_holidays")
    assert got["market"] == "XNSE" and got["closedToday"] is True and "closed today" in got["answer"]
    assert any(row["date"] == "2026-10-02" for row in got["holidays"])
    assert ask("market_holidays", market="Sensex", year=2027)["market"] == "XBOM"
    assert ask("market_holidays", market="nyse", year=2027)["name"].startswith("Ny")
    assert "closedToday" not in ask("market_holidays", year=2027)
    # Beyond the festival tables the list is said to be incomplete, not passed off as the whole year.
    assert "not complete" in ask("market_holidays", year=2060)["notice"]
    assert "not complete" not in ask("market_holidays", year=2027)["notice"]
    assert "has no calendar here" in ask("market_holidays", market="moon exchange")["error"]


@needs_package
def test_working_days_count_both_ends_and_skip_holidays() -> None:
    got = ask("workdays_between", **{"from": "2027-01-25", "to": "2027-01-31", "state": "all"})
    # Seven days, one weekend, Republic Day.
    assert (got["workdays"], got["weekendDays"], len(got["holidays"])) == (4, 2, 1)
    back = ask("workdays_between", **{"from": "2027-01-31", "to": "2027-01-25", "state": "all"})
    assert back["workdays"] == 4 and back["from"] == "2027-01-25"
    six = ask("workdays_between", **{"from": "2027-01-25", "to": "2027-01-31", "state": "all", "weekend": "sun"})
    assert six["workdays"] == 5
    assert ask("workdays_between", **{"from": "2000-01-01", "to": "2027-01-01"})["ok"] is False


@needs_package
def test_adding_working_days_forward_back_and_across_a_year() -> None:
    assert ask("add_workdays", days=1, **{"from": "2027-01-25", "state": "all"})["date"] == "2027-01-27"
    assert ask("add_workdays", days=-1, **{"from": "2027-01-27", "state": "all"})["date"] == "2027-01-25"
    assert ask("add_workdays", days=5, state="all")["date"] == "2027-01-01"
    far = ask("add_workdays", days=2500, state="all")
    assert far["ok"] is True and far["date"] > "2035"
    assert ask("add_workdays", days=0)["ok"] is False and ask("add_workdays")["ok"] is False
    # The two ways of counting agree.
    end = ask("add_workdays", days=20, **{"from": "2027-02-28", "state": "all"})["date"]
    assert ask("workdays_between", **{"from": "2027-03-01", "to": end, "state": "all"})["workdays"] == 20


@needs_package
def test_countries_states_and_a_year_outside_the_calendar() -> None:
    everything = ask("countries")
    assert everything["count"] > 200 and any(row["code"] == "IN" for row in everything["countries"])
    india = ask("countries", query="भारत")
    assert {"code": "GA", "name": "Goa"} in india["states"] and "hi" in india["languages"]
    assert len(ask("countries", query="island")["countries"]) > 5
    assert "no holiday calendar" in ask("countries", query="narnia")["error"]
    assert "covers" in ask("list", year=1900)["error"]
    # A year the calendar knows only in part is answered with that said.
    assert "complete only from" in ask("list", year=2060)["notice"]
    assert "complete only" not in ask("list", year=2027)["notice"]


def test_runs_as_the_desktop_runs_it() -> None:
    request = json.dumps({"op": "list", "today": TODAY, "year": 2027, "month": 1, "language": "hi"}, ensure_ascii=False)
    done = subprocess.run(  # noqa: S603
        isolated_argv(SCRIPT, "holidays"), input=request.encode("utf-8"), capture_output=True, timeout=60, check=False
    )
    assert done.returncode == 0, done.stderr.decode("utf-8", "replace")
    got = json.loads(done.stdout.decode("ascii"))
    if tool.HAVE_HOLIDAYS:
        assert got["ok"] is True and got["holidays"][0]["name"] == "गणतंत्र दिवस"
    else:
        assert got["needsPython"] is True


@needs_package
def test_a_year_past_the_known_dates_says_so_in_the_answer() -> None:
    got = ask("list", year=2050, month=3)
    assert got["ok"] is True and "complete only from" in got["answer"]
    # No holiday is known for that day, but nobody can say it is a working day.
    day = ask("is_holiday", date="2050-03-09")
    assert "complete only from" in day["answer"]
    assert "complete only from" in ask("workdays_between", **{"from": "2050-03-01", "to": "2050-03-31"})["answer"]
    assert "complete only from" not in ask("list", year=2027)["answer"]


@needs_package
def test_hindi_months_and_towns_are_read() -> None:
    assert ask("is_holiday", date="25 दिसंबर")["date"] == "2026-12-25"
    assert ask("is_holiday", date="15 अगस्त 2027")["date"] == "2027-08-15"
    assert ask("next", state="मुंबई")["state"] == "MH"
    assert ask("next", state="पटना")["state"] == "BR"

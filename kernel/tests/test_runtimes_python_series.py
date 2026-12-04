"""The winget id of the Python row is derived from the python-fit answer, never typed.

Same rule as electron/toolchain-pack.cjs `pythonSeries`: the kept answer under <FRIDAY_ROOT>/cache when valid, else
`pythonFallback`, else the newest candidate below it.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import runtimes  # noqa: E402

VERSIONS = {
    "pythonMinimum": "3.12.10",
    "pythonPrefer": ["3.15", "3.14", "3.13", "3.12"],
    "pythonFallback": "3.14",
}


def config(tmp_path: Path, versions: dict | None = None) -> str:
    folder = tmp_path / "config"
    folder.mkdir()
    (folder / "toolchain-versions.json").write_text(json.dumps(VERSIONS if versions is None else versions))
    return str(folder)


def keep(tmp_path: Path, minor: str, **override) -> str:
    cache = tmp_path / "data" / "cache"
    cache.mkdir(parents=True)
    answer = {"schema": 1, "minor": minor, "checkedAt": "2026-12-04T00:00:00.000Z", "inputs": "0123456789abcdef"}
    answer.update(override)
    (cache / "python-fit.json").write_text(json.dumps(answer))
    return str(tmp_path / "data")


def test_fallback_without_an_answer(tmp_path):
    assert runtimes.python_series(root=str(tmp_path), config_dir=config(tmp_path)) == "3.14"


def test_follows_the_kept_answer_for_3_13_and_3_15(tmp_path):
    folder = config(tmp_path)
    assert runtimes.python_series(root=keep(tmp_path, "3.13"), config_dir=folder) == "3.13"
    other = tmp_path / "other"
    other.mkdir()
    assert runtimes.python_series(root=keep(other, "3.15"), config_dir=folder) == "3.15"


def test_a_series_outside_the_candidates_or_a_bad_answer_is_ignored(tmp_path):
    folder = config(tmp_path)
    assert runtimes.python_series(root=keep(tmp_path, "3.99"), config_dir=folder) == "3.14"
    bad = tmp_path / "bad"
    bad.mkdir()
    assert runtimes.python_series(root=keep(bad, "3.13", inputs="nope"), config_dir=folder) == "3.14"


def test_a_fallback_that_is_not_a_candidate_takes_the_newest_below_it(tmp_path):
    folder = config(tmp_path, {**VERSIONS, "pythonFallback": "3.99"})
    assert runtimes.python_series(root=str(tmp_path), config_dir=folder) == "3.15"


def test_no_config_uses_the_running_interpreter(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_PACKAGED", "1")
    monkeypatch.delenv("FRIDAY_CONFIG_DIR", raising=False)
    monkeypatch.delenv("FRIDAY_ROOT", raising=False)
    here = f"{sys.version_info.major}.{sys.version_info.minor}"
    assert runtimes.python_series(root="", config_dir=str(tmp_path / "missing")) == here


def test_the_catalog_row_derives_its_winget_id(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_CONFIG_DIR", config(tmp_path))
    monkeypatch.setenv("FRIDAY_ROOT", keep(tmp_path, "3.13"))
    assert runtimes.winget_id("Python") == "Python.Python.3.13"
    assert runtimes.winget_id("Git") == "Git.Git"
    assert runtimes.winget_id("llama.cpp") is None

"""kernel/paths.py: one root, the profile's own stores, and whose a path is."""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

KERNEL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KERNEL))

import embedder  # noqa: E402
import glossary_learn  # noqa: E402
import paths  # noqa: E402
import workspace  # noqa: E402

import memory  # noqa: E402

ODD = "मेरा FRIDAY & App (1)"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("FRIDAY_ROOT", "FRIDAY_WORKSPACE_ROOT", "FRIDAY_PROFILE", "FRIDAY_DATA_DIR"):
        monkeypatch.delenv(name, raising=False)


def test_the_root_is_the_folder_the_desktop_named_whatever_it_is_called(monkeypatch, tmp_path):
    assert paths.known_root() is None and paths.root() == Path.home() / ".friday"
    monkeypatch.setenv("FRIDAY_WORKSPACE_ROOT", str(tmp_path / "other"))
    assert paths.root() == tmp_path / "other"
    monkeypatch.setenv("FRIDAY_ROOT", f' "{tmp_path / ODD}" ')
    assert paths.root() == tmp_path / ODD
    assert paths.place("models", "wake") == tmp_path / ODD / "models" / "wake"


def test_friday_test_shares_the_weights_and_keeps_its_own_data(monkeypatch, tmp_path):
    root = tmp_path / ODD
    monkeypatch.setenv("FRIDAY_ROOT", str(root))
    for name in ("database", "memory", "config", "glossary", "state", "backup", "security"):
        assert paths.place(name) == root / name
    monkeypatch.setenv("FRIDAY_PROFILE", "test")
    for name in ("database", "memory", "config", "glossary", "state", "backup", "security"):
        assert paths.place(name) == root / "profiles" / "test" / name
    for name in ("models", "runtime", "cache", "voices", "brain-data"):
        assert paths.place(name) == root / name
    assert glossary_learn.glossary_path() == root / "profiles" / "test" / "glossary" / "learned.json"
    assert paths.settings_databases() == [root / "profiles" / "test" / "database" / "friday.sqlite3"]


def test_a_worker_of_friday_test_reads_the_test_settings_not_the_production_ones(monkeypatch, tmp_path):
    from db import Storage

    for base, value in ((tmp_path, True), (tmp_path / "profiles" / "test", False)):
        storage = Storage(base / "database" / "friday.sqlite3")
        storage.migrate()
        storage.set_setting(embedder.TUNED_SETTING, value)
        storage.set_setting(glossary_learn.SETTING_KEY, value)
        storage.close()
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    assert embedder.tuned_enabled() is True and glossary_learn.setting_on() is True
    monkeypatch.setenv("FRIDAY_PROFILE", "test")
    assert embedder.tuned_enabled() is False and glossary_learn.setting_on() is False


def test_no_kernel_module_makes_up_a_root_of_its_own():
    typed = re.compile(r'["\']\.friday["\']')
    offenders = [p.name for p in KERNEL.glob("*.py") if p.name != "paths.py" and typed.search(p.read_text("utf-8"))]
    assert offenders == []


@pytest.mark.parametrize(
    ("rel", "kind"),
    [
        ("database/friday.sqlite3", "data"),
        ("Database\\friday.sqlite3-wal", "data"),
        ("config/kernel.yaml", "shipped"),
        ("config/kernel.yaml.bak", "shipped"),
        ("config/something-of-his.json", "settings"),
        ("plugins/installed/mine/plugin.json", "custom"),
        ("projects/house/plan.md", "custom"),
        ("mere-kaagaz/patta.pdf", "unknown"),
        ("", "unknown"),
    ],
)
def test_the_class_of_a_path(rel, kind):
    assert paths.class_of(rel) == kind


def test_an_unreadable_table_calls_everything_his(monkeypatch, tmp_path):
    monkeypatch.setattr(paths, "code_config", lambda name: tmp_path / name)
    paths._table.cache_clear()
    try:
        assert paths.class_of("database/friday.sqlite3") == "unknown"
    finally:
        paths._table.cache_clear()


def _friday_folder(root: Path) -> None:
    for name in (
        "database",
        "memory",
        "data",
        "logs",
        "security",
        "config",
        "preferences",
        "conversations",
        "profiles",
    ):
        (root / name).mkdir(parents=True)
        (root / name / "hers.txt").write_text("x", "utf-8")
    (root / "inventory.json").write_text("{}", "utf-8")
    for rel in (
        "projects/house/plan.md",
        "workspace/todo.txt",
        "plugins/installed/mine/plugin.json",
        "mere/kaagaz.txt",
    ):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text("his", "utf-8")


def test_an_idle_friday_folder_never_reports_a_change_and_his_work_is_watched(tmp_path):
    root = tmp_path / ODD
    _friday_folder(root)
    watch = workspace.Workspace(data_dir=root / "data")
    watch.set_root(str(root))
    first = watch.scan()
    assert first["files"] == 4
    for _ in range(3):
        (root / "logs" / "main.log").write_text(str(_), "utf-8")
        assert watch.scan()["changedSinceLastRun"] == 0
    (root / "projects" / "house" / "new.md").write_text("n", "utf-8")
    assert watch.scan()["changedSinceLastRun"] == 1


def test_a_source_folder_does_not_watch_fridays_own_program(tmp_path):
    _friday_folder(tmp_path)
    for rel in ("package.json", "electron/main.cjs", "kernel/main.py", "docs/a.md", "plugins/core/her/plugin.json"):
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text("x", "utf-8")
    watch = workspace.Workspace(data_dir=tmp_path / "data")
    watch.set_root(str(tmp_path))
    assert watch.scan()["files"] == 4


def test_the_index_of_a_folder_that_holds_friday_takes_his_files_only(tmp_path):
    root = tmp_path / ODD
    _friday_folder(root)
    (root / "state").mkdir()
    (root / "state" / "friday.chat.v1.json").write_text('{"a": 1}', "utf-8")
    walk = memory.VectorMemory._walk
    for base in (tmp_path, root):
        found = {p.relative_to(root).as_posix() for p in walk(base)[0]}
        assert "projects/house/plan.md" in found and "mere/kaagaz.txt" in found
        assert not any(rel.split("/")[0] in {"state", "data", "logs", "profiles", "inventory.json"} for rel in found)
    assert walk(root / "state")[0] == []


def test_the_tools_never_open_the_security_folder_of_either_profile(monkeypatch, tmp_path):
    from db import Storage

    from tools import ToolRegistry

    monkeypatch.setenv("FRIDAY_PROFILE", "test")
    storage = Storage(tmp_path / "database" / "friday.sqlite3")
    storage.migrate()
    registry = ToolRegistry(storage, workspace=tmp_path / "workspace", root=tmp_path)
    assert registry._credential(tmp_path / "security" / "a.txt")
    assert registry._credential(tmp_path / "profiles" / "test" / "security" / "a.txt")
    assert not registry._credential(tmp_path / "projects" / "a.txt")
    storage.close()

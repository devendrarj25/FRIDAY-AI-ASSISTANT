"""The safe unpacker of the pinned data archives (scripts/unpack-data-archive.py): a normal archive, then every way an
archive can try to leave its folder or grow past its cap. Archives are built in a temp folder; nothing is downloaded."""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
import tarfile
from collections.abc import Sequence
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "unpack-data-archive.py"
spec = importlib.util.spec_from_file_location("unpack_data_archive", SCRIPT)
assert spec is not None and spec.loader is not None
unpacker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(unpacker)

FOLDER = "espeak-ng-data"


def _archive(path: Path, entries: Sequence[tuple[str, str, bytes | str]]) -> Path:
    """``(name, kind, payload)``: kind is file, dir, sym, hard or fifo; payload is the bytes or the link target."""
    with tarfile.open(path, "w:bz2") as tar:
        for name, kind, payload in entries:
            item = tarfile.TarInfo(name)
            if kind == "dir":
                item.type = tarfile.DIRTYPE
                tar.addfile(item)
            elif kind == "file":
                data = payload if isinstance(payload, bytes) else payload.encode()
                item.size = len(data)
                tar.addfile(item, io.BytesIO(data))
            elif kind in ("sym", "hard"):
                item.type = tarfile.SYMTYPE if kind == "sym" else tarfile.LNKTYPE
                item.linkname = str(payload)
                tar.addfile(item)
            else:
                item.type = tarfile.FIFOTYPE
                tar.addfile(item)
    return path


GOOD = [(FOLDER, "dir", b""), (f"{FOLDER}/phontab", "file", b"abc"), (f"{FOLDER}/lang/en", "file", b"hello")]


def _leftovers(parent: Path) -> list[str]:
    return sorted(p.name for p in parent.iterdir() if p.name != FOLDER and p.name != "a.tar.bz2")


def test_a_normal_archive_is_unpacked_with_one_rename(tmp_path):
    parent = tmp_path / "models" / "kokoro"
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", GOOD), parent, FOLDER)
    assert out == {"ok": True, "files": 2, "bytes": 8}
    assert (parent / FOLDER / "phontab").read_bytes() == b"abc"
    assert (parent / FOLDER / "lang" / "en").read_bytes() == b"hello"
    assert _leftovers(parent) == []  # the temp folder is gone


def test_an_older_copy_is_replaced_only_by_a_whole_new_one(tmp_path):
    parent = tmp_path / "kokoro"
    (parent / FOLDER).mkdir(parents=True)
    (parent / FOLDER / "stale").write_text("old")
    assert unpacker.unpack(_archive(tmp_path / "a.tar.bz2", GOOD), parent, FOLDER)["ok"] is True
    assert not (parent / FOLDER / "stale").exists() and (parent / FOLDER / "phontab").is_file()
    # a refused archive leaves the older copy alone
    bad = _archive(tmp_path / "b.tar.bz2", [(f"{FOLDER}/../x", "file", b"1")])
    assert unpacker.unpack(bad, parent, FOLDER)["ok"] is False
    assert (parent / FOLDER / "phontab").is_file() and _leftovers(parent) == []


@pytest.mark.parametrize(
    "name",
    [
        f"{FOLDER}/../escape",
        "../escape",
        f"/{FOLDER}/abs",
        "/etc/passwd",
        "C:/Windows/evil",
        f"{FOLDER}\\..\\evil",
        f"{FOLDER}/ok/../../evil",
        f"{FOLDER}//double",
        "other-folder/file",
    ],
)
def test_a_name_that_leaves_the_folder_refuses_the_whole_archive(tmp_path, name):
    parent = tmp_path / "kokoro"
    archive = _archive(tmp_path / "a.tar.bz2", [(f"{FOLDER}/first", "file", b"1"), (name, "file", b"2")])
    out = unpacker.unpack(archive, parent, FOLDER)
    assert out["ok"] is False and out["cause"] == "refused"
    assert not (parent / FOLDER).exists() and _leftovers(parent) == []
    assert not (tmp_path / "escape").exists()


@pytest.mark.parametrize(
    "name",
    [
        f"{FOLDER}/CON",
        f"{FOLDER}/con.txt",
        f"{FOLDER}/lang/Aux.dat",
        f"{FOLDER}/nul.tar.gz",
        f"{FOLDER}/PRN",
        f"{FOLDER}/COM1",
        f"{FOLDER}/lpt9.bin",
        f"{FOLDER}/com\u00b9",
        f"{FOLDER}/CONIN$",
        f"{FOLDER}/dir/NUL",
        f"{FOLDER}/trailing.",
        f"{FOLDER}/trailing ",
        f"{FOLDER}/dir./file",
        f"{FOLDER}/sub /file",
    ],
)
def test_a_windows_reserved_or_unkeepable_name_refuses_the_whole_archive(tmp_path, name):
    parent = tmp_path / "kokoro"
    archive = _archive(tmp_path / "a.tar.bz2", [(f"{FOLDER}/first", "file", b"1"), (name, "file", b"2")])
    out = unpacker.unpack(archive, parent, FOLDER)
    assert out["ok"] is False and out["cause"] == "refused"
    assert not (parent / FOLDER).exists() and _leftovers(parent) == []


@pytest.mark.parametrize("name", ["console", "com0", "com10", "auxiliary.txt", "lpt", "a.con", "nulled"])
def test_names_that_only_look_like_devices_stay_allowed(name):
    assert unpacker.safe_parts(f"{FOLDER}/{name}", FOLDER) == (FOLDER, name)


@pytest.mark.parametrize("kind", ["sym", "hard", "fifo"])
def test_a_link_or_special_file_refuses_the_whole_archive(tmp_path, kind):
    parent = tmp_path / "kokoro"
    entries = [*GOOD, (f"{FOLDER}/link", kind, "/etc/passwd" if kind == "sym" else f"{FOLDER}/phontab")]
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", entries), parent, FOLDER)
    assert out["ok"] is False and "plain file" in out["error"]
    assert not (parent / FOLDER).exists() and _leftovers(parent) == []


def test_an_oversize_archive_is_stopped_by_its_declared_size(tmp_path):
    parent = tmp_path / "kokoro"
    big = _archive(tmp_path / "a.tar.bz2", [(f"{FOLDER}/big", "file", b"\0" * 5000)])
    out = unpacker.unpack(big, parent, FOLDER, max_bytes=1000)
    assert out["ok"] is False and "limit 1000" in out["error"]
    assert not (parent / FOLDER).exists() and _leftovers(parent) == []


def test_too_many_entries_and_a_corrupt_archive_are_refused(tmp_path):
    parent = tmp_path / "kokoro"
    many = _archive(tmp_path / "a.tar.bz2", [(f"{FOLDER}/f{i}", "file", b"1") for i in range(20)])
    out = unpacker.unpack(many, parent, FOLDER, max_members=10)
    assert out["ok"] is False and "limit 10" in out["error"]
    broken = tmp_path / "broken.tar.bz2"
    broken.write_bytes(b"BZh9 this is not an archive")
    out = unpacker.unpack(broken, parent, FOLDER)
    assert out["ok"] is False and out["cause"] == "corrupt"
    assert not (parent / FOLDER).exists()
    assert [p.name for p in parent.iterdir()] == []  # no temp folder left behind


def test_an_archive_without_the_folder_or_without_files_is_refused(tmp_path):
    parent = tmp_path / "kokoro"
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", [(FOLDER, "dir", b"")]), parent, FOLDER)
    assert out["ok"] is False and "no espeak-ng-data folder" in out["error"]
    assert unpacker.unpack(_archive(tmp_path / "b.tar.bz2", GOOD), parent, "../up")["ok"] is False


def test_the_command_line_prints_one_json_line(tmp_path):
    parent = tmp_path / "kokoro"
    archive = _archive(tmp_path / "a.tar.bz2", GOOD)
    run = subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(archive), str(parent), "--folder", FOLDER],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0 and json.loads(run.stdout)["ok"] is True
    bad = _archive(tmp_path / "bad.tar.bz2", [("../x", "file", b"1")])
    run = subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(bad), str(parent), "--folder", FOLDER],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 1 and json.loads(run.stdout)["ok"] is False


def test_a_locked_older_copy_is_named_locked_not_corrupt_and_stays_whole(tmp_path, monkeypatch):
    """Windows: the running app holds a file of the old folder open, so moving it aside fails with a sharing error."""
    parent = tmp_path / "kokoro"
    (parent / FOLDER).mkdir(parents=True)
    (parent / FOLDER / "phontab").write_text("old")
    real_rename = Path.rename

    def rename(self, target):
        if self == parent / FOLDER:
            raise PermissionError(32, "The process cannot access the file because it is being used by another process")
        return real_rename(self, target)

    monkeypatch.setattr(Path, "rename", rename)
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", GOOD), parent, FOLDER)
    assert out["ok"] is False and out["cause"] == "locked"
    assert "close the app and retry" in out["error"]
    assert (parent / FOLDER / "phontab").read_text() == "old" and _leftovers(parent) == []


def test_a_locked_destination_on_the_final_move_is_locked_too(tmp_path, monkeypatch):
    parent = tmp_path / "kokoro"
    real_replace = unpacker.os.replace

    def replace(src, dst):
        if Path(dst) == parent / FOLDER:
            raise PermissionError(5, "Access is denied")
        return real_replace(src, dst)

    monkeypatch.setattr(unpacker.os, "replace", replace)
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", GOOD), parent, FOLDER)
    assert out["ok"] is False and out["cause"] == "locked" and _leftovers(parent) == []


def test_leftovers_of_a_killed_run_are_swept_and_an_old_whole_copy_is_kept_until_replaced(tmp_path):
    parent = tmp_path / "kokoro"
    stale = parent / f".{FOLDER}.unpack-abc123" / FOLDER
    stale.mkdir(parents=True)
    (stale / "phontab").write_text("half")
    aside = parent / f".{FOLDER}.old-4242"  # a run killed between the two renames: the only whole copy
    aside.mkdir()
    (aside / "phontab").write_text("old")
    (parent / "unrelated").mkdir()
    out = unpacker.unpack(_archive(tmp_path / "a.tar.bz2", GOOD), parent, FOLDER)
    assert out["ok"] is True and (parent / FOLDER / "phontab").read_bytes() == b"abc"
    assert sorted(p.name for p in parent.iterdir()) == [FOLDER, "unrelated"]


def test_a_refused_archive_keeps_the_aside_copy_of_a_killed_run(tmp_path):
    parent = tmp_path / "kokoro"
    aside = parent / f".{FOLDER}.old-4242"
    aside.mkdir(parents=True)
    (aside / "phontab").write_text("old")
    bad = _archive(tmp_path / "b.tar.bz2", [(f"{FOLDER}/../x", "file", b"1")])
    assert unpacker.unpack(bad, parent, FOLDER)["ok"] is False
    assert (aside / "phontab").read_text() == "old"

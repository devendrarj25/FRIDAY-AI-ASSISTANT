"""The kernel tools through their real handlers in a temporary workspace: right results, a reason for each failure."""

import asyncio
import gzip
import importlib
import os
import sys
import types
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import file_tools  # noqa: E402
from authority import Authority  # noqa: E402

httpx = pytest.importorskip("httpx", reason="tool registry needs the kernel runtime deps")
# By name: the repository root also has a `tools/` folder, and the kernel module is meant here.
tools = importlib.import_module("tools")

HINDI = "नमस्ते दुनिया ₹500 😀\n"


class _Storage:
    def __init__(self, settings=None):
        self._settings = settings or {}

    def enabled_tools(self):
        return {}

    def settings(self):
        return self._settings


@pytest.fixture
def reg(tmp_path):
    return tools.ToolRegistry(_Storage(), tmp_path / "ws", Authority("test"), root=tmp_path)


def run(coro):
    return asyncio.run(coro)


def safe(reg, name, **args):
    assert tools.RISK[name] == "safe"
    return run(reg.execute(name, args))


# ------------------------------------------------------------------ a failure says why


def test_a_missing_argument_is_named(reg):
    assert safe(reg, "fs.read")["error"] == "path is required"
    assert safe(reg, "pip.show")["error"] == "package is required"
    assert safe(reg, "code.impact")["error"] == "file is required"
    assert run(reg.execute("fs.read", ["a"]))["error"] == "arguments must be an object"


def test_a_reason_kept_elsewhere_becomes_the_error():
    assert tools._with_reason({"ok": False, "reason": "no list yet"})["error"] == "no list yet"
    assert tools._with_reason({"ok": False, "error": "", "note": "Windows only"})["error"] == "Windows only"
    assert "no reason" in tools._with_reason({"ok": False})["error"]
    assert tools._with_reason({"ok": True, "note": "x"}) == {"ok": True, "note": "x"}
    assert tools._with_reason(None)["ok"] is False


def test_an_error_without_words_is_not_an_empty_line(reg, monkeypatch):
    async def quiet(_args):
        raise TimeoutError

    monkeypatch.setattr(reg, "_fs_info", quiet)
    assert safe(reg, "fs.info")["error"] == "it timed out"


# ------------------------------------------------------------------ text in every shape


def test_text_files_in_every_encoding_are_read(reg):
    (reg.workspace / "u8.txt").write_bytes(b"\xef\xbb\xbf" + HINDI.encode())
    (reg.workspace / "u16.txt").write_bytes(HINDI.encode("utf-16"))
    (reg.workspace / "ansi.txt").write_bytes("café £5".encode("cp1252"))
    for name in ("u8.txt", "u16.txt"):
        assert safe(reg, "fs.read", path=name)["content"] == HINDI
        assert safe(reg, "fs.extract", path=name)["text"] == HINDI
        assert safe(reg, "fs.identify", path=name)["text"] is True
    assert safe(reg, "fs.read", path="ansi.txt")["content"] == "café £5"
    found = safe(reg, "fs.find", pattern="*.txt", contains="दुनिया")
    assert sorted(row["path"] for row in found["matches"]) == ["u16.txt", "u8.txt"]


@pytest.mark.parametrize("size", [3000, 3001, 3002])
def test_a_long_hindi_file_is_text_wherever_the_sample_ends(reg, size):
    (reg.workspace / "long.txt").write_bytes(("x" * (size % 3) + "क" * size).encode())
    assert safe(reg, "fs.identify", path="long.txt")["kind"] == "text"


def test_a_cut_file_ends_on_a_whole_letter(reg, monkeypatch):
    monkeypatch.setattr(file_tools, "MAX_TEXT_BYTES", 10)
    (reg.workspace / "a.txt").write_text("क" * 10, encoding="utf-8")
    result = safe(reg, "fs.read", path="a.txt")
    assert result["content"] == "क" * 3 and result["truncated"] is True


def test_a_file_that_is_not_text_is_named(reg):
    (reg.workspace / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n" + bytes(64))
    result = safe(reg, "fs.read", path="pic.png")
    assert result["ok"] is False and result["error"] == "pic.png is a png file, not text"
    assert safe(reg, "fs.read", path="gone.txt")["error"] == "gone.txt does not exist"


def test_a_write_is_exact_and_counts_bytes(reg):
    text = HINDI + "a\r\nb\n"
    result = run(reg._fs_write({"path": "a.txt", "content": text}))
    assert (reg.workspace / "a.txt").read_bytes() == text.encode()
    assert result["bytes"] == len(text.encode())


def test_text_that_cannot_be_saved_leaves_the_old_file(reg):
    (reg.workspace / "a.txt").write_text("keep me", encoding="utf-8")
    for bad in ("\ud800", {"a": 1}, None):
        assert run(reg._fs_write({"path": "a.txt", "content": bad}))["ok"] is False
    assert (reg.workspace / "a.txt").read_text(encoding="utf-8") == "keep me"
    (reg.workspace / "d").mkdir()
    assert "folder" in run(reg._fs_write({"path": "d", "content": "x"}))["error"]


# ------------------------------------------------------------------ copy, move, delete


def test_overwrite_never_puts_the_file_inside_the_folder(reg):
    ws = reg.workspace
    (ws / "a.txt").write_text("a")
    (ws / "d").mkdir()
    for act in (reg._fs_copy, reg._fs_move):
        result = run(act({"from": "a.txt", "to": "d", "overwrite": True}))
        assert result["ok"] is False and "is a folder" in result["error"]
    (ws / "e").mkdir()
    assert "already exists" in run(reg._fs_move({"from": "d", "to": "e", "overwrite": True}))["error"]
    assert list((ws / "d").iterdir()) == [] and list((ws / "e").iterdir()) == []


def test_a_folder_cannot_go_into_itself(reg):
    (reg.workspace / "d").mkdir()
    (reg.workspace / "d" / "a.txt").write_text("a")
    for act in (reg._fs_copy, reg._fs_move):
        assert "into itself" in run(act({"from": "d", "to": "d/e/f"}))["error"]
    assert not (reg.workspace / "d" / "e").exists()


def test_a_missing_name_is_never_the_whole_workspace(reg):
    (reg.workspace / "a.txt").write_text("a")
    for act, args in (
        (reg._fs_mkdir, {}),
        (reg._fs_copy, {"to": "x"}),
        (reg._fs_copy, {"from": "a.txt"}),
        (reg._fs_move, {"to": "x"}),
        (reg._fs_delete, {}),
        (reg._archive_extract, {}),
        (reg._media_convert, {"from": "a.txt"}),
    ):
        with pytest.raises(ValueError, match="is required"):
            run(act(args))
    assert (reg.workspace / "a.txt").exists()


def test_a_listed_folder_as_a_whole_is_not_deleted_or_moved(tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "a.txt").write_text("a")
    reg = tools.ToolRegistry(_Storage({"write_roots": [str(mine)]}), tmp_path / "ws", Authority("t"), root=tmp_path)
    with pytest.raises(PermissionError, match="whole folder"):
        run(reg._fs_delete({"path": str(mine)}))
    with pytest.raises(PermissionError, match="whole folder"):
        run(reg._fs_move({"from": str(mine), "to": "x"}))
    assert run(reg._fs_delete({"path": str(mine / "a.txt")}))["ok"] is True
    assert "already in the trash" in file_tools.trash(reg.workspace / file_tools.TRASH, reg.workspace)["error"]


def test_a_read_only_folder_can_be_copied_from_but_not_to(tmp_path):
    frozen = tmp_path / "ws" / "frozen"
    frozen.mkdir(parents=True)
    (frozen / "a.txt").write_text("a")
    reg = tools.ToolRegistry(_Storage({"read_only_roots": [str(frozen)]}), tmp_path / "ws", Authority("t"))
    assert run(reg._fs_copy({"from": "frozen/a.txt", "to": "b.txt"}))["ok"] is True
    with pytest.raises(PermissionError, match="read-only"):
        run(reg._fs_copy({"from": "b.txt", "to": "frozen/b.txt"}))
    with pytest.raises(PermissionError, match="read-only"):
        run(reg._fs_move({"from": "frozen/a.txt", "to": "c.txt"}))


def test_a_copy_source_outside_every_folder_or_holding_keys_is_refused(tmp_path):
    shared, other = tmp_path / "shared", tmp_path / "other"
    for folder in (shared, other):
        folder.mkdir()
        (folder / "a.txt").write_text("a")
    (shared / ".env").write_text("TOKEN=x")
    reg = tools.ToolRegistry(_Storage({"read_roots": [str(shared)]}), tmp_path / "ws", Authority("t"))
    assert run(reg._fs_copy({"from": str(shared / "a.txt"), "to": "a.txt"}))["ok"] is True
    for path in (shared / ".env", other / "a.txt"):
        with pytest.raises(PermissionError):
            run(reg._fs_copy({"from": str(path), "to": "b.txt"}))


def test_a_pattern_may_name_a_folder_and_a_hidden_parent_hides_nothing(tmp_path):
    base = tmp_path / file_tools.TRASH / "ws"
    (base / "src").mkdir(parents=True)
    (base / "src" / "a.py").write_text("x")
    (base / "b.py").write_text("x")
    assert [r["path"] for r in file_tools.find(base, base, "src/*.py")["matches"]] == ["src/a.py"]
    assert len(file_tools.find(base, base, "*.py")["matches"]) == 2


# ------------------------------------------------------------------ archives


def test_an_archive_in_a_listed_folder_is_made_and_reported(tmp_path):
    mine = tmp_path / "mine"
    (mine / "p").mkdir(parents=True)
    (mine / "p" / "a.txt").write_text("a")
    reg = tools.ToolRegistry(_Storage({"write_roots": [str(mine)]}), tmp_path / "ws", Authority("t"), root=tmp_path)
    made = run(reg._archive_create({"sources": [str(mine / "p")], "to": str(mine / "p.zip")}))
    # It used to be written and then reported as a failure, because the path was not under the workspace.
    assert made["ok"] is True and (mine / "p.zip").is_file()
    assert run(reg._archive_extract({"path": str(mine / "p.zip"), "to": "out"}))["files"] == 1


def test_an_archive_keeps_empty_folders_and_old_dates_and_refuses_a_lost_file(tmp_path):
    for name in ("one", "two"):
        (tmp_path / name / "empty").mkdir(parents=True)
        (tmp_path / name / "s.txt").write_text(name)
    os.utime(tmp_path / "one" / "s.txt", (0, 0))  # 1970: a zip cannot say that, and used to fail on it
    made = file_tools.create_archive([tmp_path / "one"], tmp_path / "a.zip", tmp_path)
    assert made["ok"] is True and made["files"] == 1
    assert file_tools.extract_archive(tmp_path / "a.zip", tmp_path / "out")["ok"] is True
    assert (tmp_path / "out" / "one" / "empty").is_dir()
    twice = file_tools.create_archive(
        [tmp_path / "one" / "s.txt", tmp_path / "two" / "s.txt"], tmp_path / "b.zip", tmp_path
    )
    assert twice["ok"] is False and "same name" in twice["error"] and not (tmp_path / "b.zip").exists()


def test_a_failed_pack_leaves_the_old_archive(tmp_path, monkeypatch):
    (tmp_path / "a.txt").write_text("a")
    (tmp_path / "a.zip").write_bytes(b"old")

    def broken(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr(file_tools.zipfile.ZipFile, "write", broken)
    with pytest.raises(OSError, match="disk full"):
        file_tools.create_archive([tmp_path / "a.txt"], tmp_path / "a.zip", tmp_path, overwrite=True)
    assert (tmp_path / "a.zip").read_bytes() == b"old"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.txt", "a.zip"]


def test_a_damaged_archive_leaves_no_half_file_and_no_lost_one(tmp_path):
    (tmp_path / "log.gz").write_bytes(gzip.compress(os.urandom(5000))[:3000])
    listed = file_tools.list_archive(tmp_path / "log.gz")
    assert listed["ok"] is False and listed["cause"] == "corrupt"
    (tmp_path / "out").mkdir()
    (tmp_path / "out" / "log").write_text("old")
    done = file_tools.extract_archive(tmp_path / "log.gz", tmp_path / "out", overwrite=True)
    assert done["ok"] is False and done["cause"] == "corrupt"
    assert (tmp_path / "out" / "log").read_text() == "old" and len(list((tmp_path / "out").iterdir())) == 1


def test_a_refused_or_unknown_archive_makes_no_folder(tmp_path):
    (tmp_path / "a.txt").write_text("a")
    assert file_tools.extract_archive(tmp_path / "a.txt", tmp_path / "x")["ok"] is False
    assert file_tools.extract_archive(tmp_path / "gone.zip", tmp_path / "x")["error"] == "gone.zip does not exist"
    assert file_tools.list_archive(tmp_path / "gone.zip")["ok"] is False
    assert not (tmp_path / "x").exists()


def test_the_size_of_a_lone_packed_file_is_real(tmp_path):
    (tmp_path / "a.log.gz").write_bytes(gzip.compress(b"abc" * 1000))
    assert file_tools.list_archive(tmp_path / "a.log.gz")["bytes"] == 3000


def test_a_hidden_stream_name_is_refused_on_windows(monkeypatch):
    monkeypatch.setattr(file_tools, "WINDOWS", True)
    with pytest.raises(file_tools.ArchiveRefused):
        file_tools._safe_member("notes.txt:hidden")
    monkeypatch.setattr(file_tools, "WINDOWS", False)
    assert file_tools._safe_member("12:30.txt").name == "12:30.txt"


# ------------------------------------------------------------------ documents

MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
WORD = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
REL = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'


def _zip(path: Path, parts: dict[str, str]) -> Path:
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in parts.items():
            archive.writestr(name, text)
    return path


def _book(path: Path, sheet: str, prefix: str = "") -> Path:
    return _zip(
        path,
        {
            "xl/workbook.xml": f"<workbook {MAIN} {REL}>{prefix}<sheets>"
            '<sheet name="बिक्री" r:id="rId9"/><sheet name="Notes" r:id="rId2"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/'
            'relationships"><Relationship Id="rId9" Target="worksheets/sheet10.xml"/>'
            '<Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
            "xl/sharedStrings.xml": f"<sst {MAIN}><si><r><t>Rich </t></r><r><t>text</t></r><rPh><t>no</t></rPh></si>"
            "<si><t>second</t></si></sst>",
            "xl/styles.xml": f'<styleSheet {MAIN}><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>'
            '<numFmt numFmtId="165" formatCode="0.00&quot; days&quot;"/></numFmts><cellXfs><xf numFmtId="0"/>'
            '<xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="20"/></cellXfs></styleSheet>',
            "xl/worksheets/sheet10.xml": f"<worksheet {MAIN}><sheetData>{sheet}</sheetData></worksheet>",
            "xl/worksheets/sheet2.xml": f'<worksheet {MAIN}><sheetData><row><c r="A1" t="inlineStr"><is><t>inline</t>'
            "</is></c></row></sheetData></worksheet>",
        },
    )


def test_a_workbook_keeps_its_names_columns_words_and_dates(tmp_path):
    sheet = (
        '<row><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
        '<row><c r="A2" s="1"><v>46112</v></c><c r="B2" s="2"><v>46112.604166666664</v></c>'
        '<c r="C2" s="3"><v>5</v></c><c r="D2" s="4"><v>0.5</v></c><c r="E2" t="b"><v>1</v></c>'
        '<c r="F2"><v>7</v></c></row>'
    )
    text = file_tools.extract_text(_book(tmp_path / "b.xlsx", sheet))["text"]
    assert text.split("\n") == [
        "# बिक्री",
        "Rich text\t\tsecond",
        "2026-03-31\t2026-03-31 14:30\t5\t12:00\tTRUE\t7",
        "# Notes",
        "inline",
    ]


def test_a_workbook_that_counts_from_1904(tmp_path):
    book = _book(tmp_path / "b.xlsx", '<row><c s="1"><v>0</v></c></row>', '<workbookPr date1904="1"/>')
    assert file_tools._excel_date("44650", True) == "2026-03-31"
    assert file_tools._excel_date("1", False) == "1900-01-01" and file_tools._excel_date("61", False) == "1900-03-01"
    assert file_tools.extract_text(book)["ok"] is True


def test_word_text_keeps_tabs_breaks_and_says_a_text_box_once(tmp_path):
    body = (
        f"<w:document {WORD} xmlns:mc='http://schemas.openxmlformats.org/markup-compatibility/2006'><w:body>"
        "<w:p><w:r><w:t>Name</w:t><w:tab/><w:t>Asha</w:t><w:br/><w:t>next</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>Outer</w:t></w:r><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>Box</w:t></w:r></w:p>"
        "</mc:Choice><mc:Fallback><w:p><w:r><w:t>Box</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:p>"
        "</w:body></w:document>"
    )
    path = _zip(tmp_path / "a.docx", {"word/document.xml": body})
    assert file_tools.extract_text(path)["text"] == "Name\tAsha\nnext\nOuter\nBox"


def test_a_slide_line_is_one_line_however_it_is_styled(tmp_path):
    draw = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    slide = (
        f"<sld {draw}><a:p><a:r><a:t>Hel</a:t></a:r><a:r><a:t>lo</a:t></a:r></a:p><a:p/>"
        "<a:p><a:r><a:t>two</a:t></a:r></a:p></sld>"
    )
    path = _zip(tmp_path / "a.pptx", {"ppt/presentation.xml": "<p/>", "ppt/slides/slide1.xml": slide})
    assert file_tools.extract_text(path)["text"] == "# slide 1\nHello\ntwo"


def test_a_book_is_read_in_its_own_order_with_html_names(tmp_path):
    page = "<html><head><title>T</title><style>p{{}}</style></head><body><li><p>{}&nbsp;₹5</p></li></body></html>"
    opf = (
        '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="z%20first.xhtml"/>'
        '<item id="b" href="a.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>'
    )
    path = _zip(
        tmp_path / "b.epub",
        {
            "mimetype": "application/epub+zip",
            "OPS/book.opf": opf,
            "OPS/a.xhtml": page.format("second"),
            "OPS/z first.xhtml": page.format("first"),
        },
    )
    assert file_tools.extract_text(path)["text"] == "first ₹5\nsecond ₹5"


def test_open_document_spaces_are_kept(tmp_path):
    text = 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"'
    body = (
        f'<x {text}><text:p>a<text:s text:c="3"/>b<text:tab/>c<text:line-break/><text:span>d</text:span>e</text:p></x>'
    )
    path = _zip(tmp_path / "a.odt", {"mimetype": "application/vnd.oasis.opendocument.text", "content.xml": body})
    assert file_tools.extract_text(path)["text"] == "a   b\tc\nde"


def test_rich_text_from_word_reads_accents_hindi_and_signs(tmp_path):
    raw = (
        rb"{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\*\generator Riched20;}\uc1 caf\'e9 \u2344\'3f\u2350\'3f"
        rb"{\b bold} 50\~km\par {\uc0\u8377 5} \{x\} \u-10179?\u-8704?\ldblquote q\rdblquote}"
    )
    (tmp_path / "a.rtf").write_bytes(raw)
    assert file_tools.extract_text(tmp_path / "a.rtf")["text"] == "café नमbold 50\u00a0km\n₹5 {x} 😀“q”"


def test_a_large_rich_text_file_is_read_quickly(tmp_path):
    import time

    (tmp_path / "a.rtf").write_bytes(rb"{\rtf1 " + rb"{\b word}\par " * 60_000 + rb"}")
    began = time.monotonic()
    assert file_tools.extract_text(tmp_path / "a.rtf")["ok"] is True
    assert time.monotonic() - began < 10  # each brace used to copy the rest of the file


@pytest.mark.parametrize("sep", [";", "\t", ","])
def test_a_table_is_split_where_its_own_header_says(tmp_path, sep):
    text = f'name{sep}"a,b;c"\nराम{sep}"x{sep}y"\n'
    (tmp_path / "t.csv").write_bytes(text.encode("utf-16"))
    rows = file_tools._csv_text(tmp_path / "t.csv").split("\n")
    assert rows == ["name\ta,b;c", f"राम\tx{sep}y"]


# ------------------------------------------------------------------ programs


def _spy(reg, monkeypatch):
    seen: list[list[str]] = []

    async def fake(cmd, shell=False, cwd=None, timeout=900):
        seen.append(cmd)
        return {"ok": True, "stdout": ""}

    monkeypatch.setattr(reg, "_run", fake)
    monkeypatch.setattr(tools, "which", lambda name: f"/bin/{name}")
    return seen


def test_a_read_only_tool_never_runs_a_program_the_caller_names(reg, monkeypatch):
    seen = _spy(reg, monkeypatch)
    evil = "C:/evil.exe"
    safe(reg, "pip.list", python=evil)
    safe(reg, "pip.show", package="httpx", python=evil)
    safe(reg, "pip.freeze", python=evil)
    safe(reg, "git.status", git=evil)
    safe(reg, "git.log", git=evil)
    safe(reg, "git.diff", git=evil)
    safe(reg, "docker.status", docker=evil)
    assert len(seen) >= 6
    assert all(evil not in argv for argv in seen)
    assert seen[0][0] == sys.executable and seen[3][0] == "/bin/git"


def test_an_install_is_a_plan_until_it_is_confirmed(reg, monkeypatch):
    seen = _spy(reg, monkeypatch)
    for act, package in ((reg._pip_install, "numpy"), (reg._npm_install, "left-pad")):
        for args in ({}, {"dryRun": True}, {"dryRun": True, "confirm": True}):
            plan = run(act({"package": package, **args}))
            assert plan["dryRun"] is True and "Nothing was installed" in plan["note"]
        assert seen == []
        run(act({"package": package, "confirm": True}))
        assert package in seen.pop()
    run(reg._pip_uninstall({"package": "numpy"}))
    assert seen[-1][-2:] == ["numpy", "-y"]


def test_a_java_class_is_run_by_name_from_its_folder(reg, monkeypatch):
    seen = _spy(reg, monkeypatch)
    (reg.workspace / "app").mkdir()
    (reg.workspace / "app" / "Main.java").write_text("class Main {}")
    run(reg._java_run({"source": "app/Main.java"}))
    assert seen[-1] == ["/bin/java", str((reg.workspace / "app" / "Main.java").resolve())]
    (reg.workspace / "app" / "Main.class").write_bytes(b"x")
    run(reg._java_run({"source": "app/Main.java"}))
    assert seen[-1] == ["/bin/java", "-cp", str((reg.workspace / "app").resolve()), "Main"]


def test_a_branch_that_was_named_is_made(reg, monkeypatch):
    seen = _spy(reg, monkeypatch)
    run(reg._git_branch({"name": "work/one"}))
    assert seen[-1][-2:] == ["branch", "work/one"] and "core.quotepath=false" in seen[-1]
    assert run(reg._git_branch({"name": "--delete"}))["ok"] is False
    run(reg._git_branch({}))
    assert seen[-1][-1] == "branch"


def test_python_code_with_hindi_comes_back_whole(reg):
    done = run(reg._python_exec({"code": f"print({HINDI!r}, end='')"}))
    assert done["ok"] is True and done["stdout"] == HINDI


# ------------------------------------------------------------------ pages and devices


_CLIENT = httpx.AsyncClient


def _site(monkeypatch, handler):
    monkeypatch.setattr(tools, "guard_public_url", lambda url: _guard(url))
    monkeypatch.setattr(tools.httpx, "AsyncClient", lambda **k: _CLIENT(transport=httpx.MockTransport(handler), **k))


def _guard(url: str) -> None:
    if "192.168." in url:
        raise PermissionError("blocked URL")


def test_a_page_is_read_in_its_charset_and_a_refusal_has_a_reason(reg, monkeypatch):
    def handler(request):
        if request.url.path == "/hi":
            return httpx.Response(
                200, content="café".encode("latin-1"), headers={"content-type": "text/html; charset=latin-1"}
            )
        if request.url.path == "/odd":
            return httpx.Response(200, content=HINDI.encode(), headers={"content-type": "text/html; charset=nope"})
        return httpx.Response(404, text="gone")

    _site(monkeypatch, handler)
    assert run(reg._http_fetch({"url": "https://site.example/hi"}))["text"] == "café"
    assert run(reg._http_fetch({"url": "https://site.example/odd"}))["text"] == HINDI
    gone = run(reg._http_fetch({"url": "https://site.example/x"}))
    assert gone["ok"] is False and "404" in gone["error"] and gone["text"] == "gone"


def test_a_page_has_a_size_limit_and_redirects_have_an_end(reg, monkeypatch):
    monkeypatch.setattr(tools, "FETCH_MAX_BYTES", 1000)
    _site(monkeypatch, lambda _r: httpx.Response(200, content=b"x" * 50_000))
    big = run(reg._http_fetch({"url": "https://site.example/"}))
    assert len(big["text"]) == 1000 and big["truncated"] is True
    hops: list[str] = []

    def loop(request):
        hops.append(str(request.url))
        return httpx.Response(302, headers={"location": f"/{len(hops)}"})

    _site(monkeypatch, loop)
    assert "redirect" in run(reg._http_fetch({"url": "https://site.example/"}))["error"] and len(hops) == 6
    _site(monkeypatch, lambda _r: httpx.Response(302, headers={"location": "http://192.168.1.1/admin"}))
    with pytest.raises(PermissionError):
        run(reg._http_fetch({"url": "https://site.example/"}))


def test_a_place_on_a_screen_is_never_guessed(reg, monkeypatch):
    monkeypatch.setattr(tools.devices_android, "tap", lambda *_a: pytest.fail("no tap may be sent"))
    monkeypatch.setattr(tools.control, "drag", lambda *_a: pytest.fail("no drag may be sent"))
    with pytest.raises(ValueError, match="x, y are required"):
        run(reg._android_input({"action": "tap"}))
    with pytest.raises(ValueError, match="y2 is required"):
        run(reg._android_input({"action": "swipe", "x1": 1, "y1": 1, "x2": 2}))
    with pytest.raises(ValueError, match="required"):
        run(reg._input_drag({"x": 1, "y": 2}))
    assert run(reg._android_input({"action": "shake"}))["ok"] is False


def test_a_device_transfer_uses_the_workspace_and_never_a_key_file(reg, monkeypatch):
    sent: list[str] = []
    monkeypatch.setattr(tools.devices_android, "push", lambda local, *_a: sent.append(local) or {"ok": True})
    monkeypatch.setattr(tools.devices_bluetooth, "send_file", lambda path, _d: sent.append(path) or {"ok": True})
    run(reg._android_transfer({"direction": "push", "local": "a.jpg", "remote": "/sdcard/a.jpg"}))
    run(reg._bluetooth_send_file({"path": "a.jpg"}))
    assert sent == [str((reg.workspace / "a.jpg").resolve())] * 2
    for name in ("id_rsa", str(reg.root / "security" / "vault.bin"), "../../x"):
        with pytest.raises(PermissionError):
            run(reg._bluetooth_send_file({"path": name}))
    assert len(sent) == 2


def test_a_search_that_could_not_look_is_not_an_empty_network(reg, monkeypatch):
    down = {"ok": False, "error": "this network cannot be searched"}
    fake = types.SimpleNamespace(
        discover_mdns=lambda _s: down, discover_dlna=lambda _s: down, lan_address=lambda: {"ok": False}
    )
    monkeypatch.setattr(tools, "devices_network", fake)
    result = safe(reg, "network.discover")
    assert result["ok"] is False and result["error"] == "this network cannot be searched"
    fake.discover_dlna = lambda _s: {"ok": True, "devices": []}
    half = safe(reg, "network.discover")
    assert half["ok"] is True and half["mdnsError"]
    assert safe(reg, "network.discover", kind="radio")["ok"] is False


def test_cast_needs_a_media_address_unless_it_stops(reg, monkeypatch):
    monkeypatch.setattr(tools.devices_network, "_soap", lambda *_a: {"ok": True, "status": 200})
    with pytest.raises(ValueError, match="mediaUrl is required"):
        run(reg._network_cast({"controlUrl": "http://192.0.2.1/av"}))
    assert run(reg._network_cast({"controlUrl": "http://192.0.2.1/av", "stop": True}))["ok"] is True

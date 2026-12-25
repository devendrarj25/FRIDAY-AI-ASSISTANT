"""The fixed Python helpers of the documents toolkits: PDF Studio (`py/pdf_tool.py`) and the Format Converter
(`py/data_convert.py`), plus the Spreadsheets toolkit's workbook writer read back by an independent reader.

The helpers run with the kernel's Python as `python -I <script>` (JSON on stdin, JSON on stdout); here they are imported
from their toolkit folders and also run once each the way the desktop runs them. Pillow and pypdfium2 are optional in a
bare checkout, so the PDF tests skip visibly without them."""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import xml.etree.ElementTree as ET  # the workbook parsed here is the one this test just wrote
import zipfile
from pathlib import Path

import pytest
from isolated_python import isolated_argv  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
PDF_PY = REPO / "tools" / "documents" / "pdf-studio" / "py" / "pdf_tool.py"
DATA_PY = REPO / "tools" / "documents" / "format-convert" / "py" / "data_convert.py"
XLSX_CJS = REPO / "electron" / "xlsx-book.cjs"


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pdf_tool = _load(PDF_PY, "friday_toolkit_pdf_tool")
data_convert = _load(DATA_PY, "friday_toolkit_data_convert")


def _xml(data: bytes) -> ET.Element:
    return ET.fromstring(data)  # noqa: S314 - FRIDAY's own writer made it a moment ago


def _run(script: Path, payload: dict) -> dict:
    """As the desktop runs a helper: isolated (-I), JSON in, the last stdout line is the JSON answer."""
    done = subprocess.run(
        isolated_argv(script, "PIL", "pdfplumber", "pypdfium2"),
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    lines = [line for line in done.stdout.strip().splitlines() if line.strip()]
    assert lines, done.stderr
    return json.loads(lines[-1])


# ---------------------------------------------------------------- data_convert

TABLE = {
    "json": '{"people":[{"name":"Asha","age":30},{"name":"Ravi","age":25}]}',
    "yaml": "people:\n  - name: Asha\n    age: 30\n  - name: Ravi\n    age: 25\n",
    "toml": '[[people]]\nname = "Asha"\nage = 30\n\n[[people]]\nname = "Ravi"\nage = 25\n',
    "xml": (
        "<people><person><name>Asha</name><age>30</age></person>"
        "<person><name>Ravi</name><age>25</age></person></people>"
    ),
    "csv": "name,age\nAsha,30\nRavi,25\n",
    "ini": "[Asha]\nage = 30\n\n[Ravi]\nage = 25\n",
}


@pytest.mark.parametrize("src", data_convert.READ)
@pytest.mark.parametrize("dst", data_convert.WRITE)
def test_every_pair_converts_and_keeps_the_names(src: str, dst: str) -> None:
    out = data_convert.convert(TABLE[src], src, dst)
    assert "Asha" in out and "Ravi" in out
    # Every readable output reads back.
    if dst in data_convert.READ:
        data_convert.parse(out, dst)


def test_tables_become_rows() -> None:
    assert data_convert.convert(TABLE["json"], "json", "csv") == "name,age\r\nAsha,30\r\nRavi,25\r\n"
    assert data_convert.convert(TABLE["xml"], "xml", "csv") == "name,age\r\nAsha,30\r\nRavi,25\r\n"
    assert data_convert.convert(TABLE["ini"], "ini", "csv") == "section,age\r\nAsha,30\r\nRavi,25\r\n"
    md = data_convert.convert('[{"a":"x|y","b":1}]', "json", "markdown_table")
    assert md == "| a | b |\n| --- | --- |\n| x\\|y | 1 |\n"
    # TOML has no top-level list, so a table of rows becomes [[rows]].
    toml = data_convert.convert(TABLE["csv"], "csv", "toml")
    assert toml.startswith("[[rows]]")
    assert data_convert.parse(toml, "toml")["rows"][1]["name"] == "Ravi"


@pytest.mark.parametrize(
    "xml",
    [
        '<!DOCTYPE lolz [<!ENTITY lol "lol">]><lolz>&lol;</lolz>',
        '<?xml version="1.0"?><!DOCTYPE x SYSTEM "file:///etc/passwd"><x/>',
        "<!ENTITY x 'y'><a/>",
    ],
)
def test_xml_with_a_doctype_or_entity_is_refused_before_parsing(xml: str) -> None:
    with pytest.raises(ValueError, match="DOCTYPE or an ENTITY"):
        data_convert.parse(xml, "xml")


def test_yaml_is_safe_loaded() -> None:
    yaml = pytest.importorskip("yaml")
    with pytest.raises(yaml.YAMLError):
        data_convert.parse("!!python/object/apply:os.system ['echo hi']", "yaml")


def test_helper_answers_as_the_desktop_runs_it() -> None:
    pytest.importorskip("yaml")
    out = _run(DATA_PY, {"text": "a: 1\n", "from": "yaml", "to": "json"})
    assert out == {"ok": True, "from": "yaml", "to": "json", "text": '{\n  "a": 1\n}\n'}
    bad = _run(DATA_PY, {"text": "<!DOCTYPE x><x/>", "from": "xml", "to": "json"})
    assert bad["ok"] is False and "DOCTYPE" in bad["error"]
    probe = _run(DATA_PY, {"op": "probe"})
    assert probe["ok"] is True and probe["modules"]["tomllib"] is True


# ---------------------------------------------------------------- pdf_tool


def test_page_segments_expand_against_the_page_count() -> None:
    assert pdf_tool.expand(None, 3) == [0, 1, 2]
    assert pdf_tool.expand([[1, 2], [3, None]], 5) == [0, 1, 2, 3, 4]
    assert pdf_tool.expand([[3, 3], [1, 1]], 3) == [2, 0]
    with pytest.raises(ValueError, match="outside"):
        pdf_tool.expand([[4, 4]], 3)


@pytest.fixture()
def two_page_pdf(tmp_path: Path) -> Path:
    image = pytest.importorskip("PIL.Image")
    pytest.importorskip("pypdfium2")
    paths = []
    for index, color in enumerate(("red", "blue")):
        file = tmp_path / f"page{index}.png"
        image.new("RGB", (200, 300), color).save(file)
        paths.append(str(file))
    out = tmp_path / "two.pdf"
    res = pdf_tool.op_images_to_pdf({"paths": paths, "out": str(out)})
    assert res["ok"] is True and res["pages"] == 2
    return out


def test_info_select_rotate_render_and_watermark(two_page_pdf: Path, tmp_path: Path) -> None:
    info = pdf_tool.op_info({"path": str(two_page_pdf)})
    assert info["ok"] is True and info["pages"] == 2 and info["encrypted"] is False

    picked = tmp_path / "picked.pdf"
    res = pdf_tool.op_select({"path": str(two_page_pdf), "segments": [[2, 2]], "out": str(picked)})
    assert res["ok"] is True
    assert pdf_tool.op_info({"path": str(picked)})["pages"] == 1

    rotated = tmp_path / "rotated.pdf"
    res = pdf_tool.op_rotate({"path": str(two_page_pdf), "segments": [[1, 1]], "degrees": 90, "out": str(rotated)})
    assert res["ok"] is True
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(str(rotated))
    try:
        assert doc[0].get_rotation() == 90 and doc[1].get_rotation() == 0
    finally:
        doc.close()

    folder = tmp_path / "pages"
    res = pdf_tool.op_render({"path": str(two_page_pdf), "segments": None, "dpi": 72, "outDir": str(folder)})
    assert res["ok"] is True and res["count"] == 2
    assert sorted(p.name for p in folder.iterdir()) == ["page-001.png", "page-002.png"]

    marked = tmp_path / "marked.pdf"
    res = pdf_tool.op_watermark(
        {"path": str(two_page_pdf), "text": "DRAFT", "opacity": 0.2, "segments": None, "out": str(marked)}
    )
    assert res["ok"] is True and res["pages"] == 2
    assert pdf_tool.op_info({"path": str(marked)})["pages"] == 2

    # Letters the stamp's font does not have would print as question marks, so nothing is written.
    hindi = tmp_path / "hindi.pdf"
    res = pdf_tool.op_watermark(
        {"path": str(two_page_pdf), "text": "गोपनीय", "opacity": 0.2, "segments": None, "out": str(hindi)}
    )
    assert res["ok"] is False and "Latin letters" in res["error"] and not hindi.exists()


def test_merge_and_split_keep_every_page_in_order(two_page_pdf: Path, tmp_path: Path) -> None:
    joined = tmp_path / "joined.pdf"
    res = pdf_tool.op_merge({"paths": [str(two_page_pdf), str(two_page_pdf)], "out": str(joined)})
    assert res["ok"] is True and res["pages"] == 4 and res["counts"] == [2, 2]
    broken = tmp_path / "broken.pdf"
    broken.write_bytes(b"not a pdf")
    with pytest.raises(ValueError, match="broken.pdf could not be opened"):
        pdf_tool.op_merge({"paths": [str(two_page_pdf), str(broken)], "out": str(tmp_path / "x.pdf")})
    assert not (tmp_path / "x.pdf").exists()

    parts = tmp_path / "parts"
    res = pdf_tool.op_split({"path": str(joined), "segments": None, "every": 3, "outDir": str(parts), "stem": "joined"})
    assert res["files"] == ["joined-p001-003.pdf", "joined-p004.pdf"]
    assert [pdf_tool.op_info({"path": str(parts / name)})["pages"] for name in res["files"]] == [3, 1]
    res = pdf_tool.op_split(
        {"path": str(joined), "segments": [[1, 1], [2, None]], "outDir": str(tmp_path / "cut"), "stem": "joined"}
    )
    assert res["files"] == ["joined-p001.pdf", "joined-p002-004.pdf"]
    with pytest.raises(ValueError, match="outside"):
        pdf_tool.op_split({"path": str(joined), "segments": [[9, 9]], "outDir": str(tmp_path / "no"), "stem": "j"})


def test_pdf_helper_answers_as_the_desktop_runs_it(two_page_pdf: Path) -> None:
    out = _run(PDF_PY, {"op": "info", "path": str(two_page_pdf)})
    assert out["ok"] is True and out["pages"] == 2
    missing = _run(PDF_PY, {"op": "info", "path": str(two_page_pdf.parent / "nope.pdf")})
    assert missing["ok"] is False
    unknown = _run(PDF_PY, {"op": "format_disk"})
    assert unknown["ok"] is False and "Unknown op" in unknown["error"]


# ---------------------------------------------------------------- xlsx round trip


def test_the_spreadsheet_writer_makes_a_workbook_an_independent_reader_opens(tmp_path: Path) -> None:
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not on PATH, so the workbook writer cannot run here.")
    out = tmp_path / "book.xlsx"
    script = (
        f"const x = require({json.dumps(str(XLSX_CJS))});"
        f"require('fs').writeFileSync({json.dumps(str(out))}, x.writeWorkbook(["
        "{name: 'People', rows: [['name','age','ok'], ['Asha & Co', 30, true], ['Ravi <1>', 25.5, false]]},"
        "{name: 'Two', rows: [['x'], [1]]}]));"
    )
    done = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=60, check=False)
    assert done.returncode == 0, done.stderr

    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(out) as book:
        assert book.testzip() is None
        names = set(book.namelist())
        for part in ("[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"):
            assert part in names
        for name in names:
            if name.endswith(".xml") or name.endswith(".rels"):
                _xml(book.read(name))  # every part is well-formed XML
        workbook = _xml(book.read("xl/workbook.xml"))
        assert [s.get("name") for s in workbook.findall("m:sheets/m:sheet", ns)] == ["People", "Two"]
        sheet_parts = sorted(n for n in names if n.startswith("xl/worksheets/sheet"))
        sheet = _xml(book.read(sheet_parts[0]))
        shared = []
        if "xl/sharedStrings.xml" in names:
            sst = _xml(book.read("xl/sharedStrings.xml"))
            shared = ["".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t")) for si in sst.findall("m:si", ns)]

        def value(cell: ET.Element) -> str:
            kind = cell.get("t")
            if kind == "inlineStr":
                return "".join(t.text or "" for t in cell.iter(f"{{{ns['m']}}}t"))
            raw = cell.findtext("m:v", default="", namespaces=ns)
            return shared[int(raw)] if kind == "s" else raw

        rows = [[value(c) for c in row.findall("m:c", ns)] for row in sheet.findall("m:sheetData/m:row", ns)]
    assert rows == [["name", "age", "ok"], ["Asha & Co", "30", "1"], ["Ravi <1>", "25.5", "0"]]

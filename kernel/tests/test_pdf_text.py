"""The PDF reader: pdfplumber and pypdfium2 first, PyMuPDF (AGPL, on demand) only when it is installed.

No PDF library is needed: each engine is a fake module that answers like the real one, so the order, the fallback and
the plain sentence for a PC with none of them are tested without a document.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import document_ocr  # noqa: E402
import file_tools  # noqa: E402
import pdf_text  # noqa: E402

ALL = ("pdfplumber", "pypdfium2", "pymupdf", "fitz")


@pytest.fixture(autouse=True)
def _none_installed(monkeypatch):
    for name in ALL:
        monkeypatch.setitem(sys.modules, name, None)  # a None entry makes the import raise ImportError


def _install(monkeypatch, name: str, module: ModuleType) -> None:
    monkeypatch.setitem(sys.modules, name, module)


def _plumber(pages: list[str]) -> ModuleType:
    module = ModuleType("pdfplumber")
    rows = [SimpleNamespace(extract_text=lambda text=text: text) for text in pages]

    class Doc:
        def __init__(self):
            self.pages = rows

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    module.open = lambda path: Doc()  # type: ignore[attr-defined]
    return module


def _pdfium(pages: list[str]) -> ModuleType:
    module = ModuleType("pypdfium2")

    class Text:
        def __init__(self, text):
            self.text = text

        def get_text_range(self):
            return self.text

        def close(self):
            pass

    class Page:
        def __init__(self, text):
            self.text = text

        def get_textpage(self):
            return Text(self.text)

        def close(self):
            pass

    class Doc:
        def __init__(self, path):
            self.pages = [Page(t) for t in pages]

        def __len__(self):
            return len(self.pages)

        def __getitem__(self, index):
            return self.pages[index]

        def close(self):
            pass

    module.PdfDocument = Doc  # type: ignore[attr-defined]
    return module


def _mupdf(pages: list[str]) -> ModuleType:
    module = ModuleType("pymupdf")

    class Doc(list):
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    module.open = lambda path: Doc(SimpleNamespace(get_text=lambda text=t: text) for t in pages)  # type: ignore[attr-defined]
    return module


def test_the_default_engine_is_pdfplumber(monkeypatch):
    _install(monkeypatch, "pdfplumber", _plumber(["one", "two"]))
    _install(monkeypatch, "pypdfium2", _pdfium(["other"]))
    assert pdf_text.read_pages("a.pdf") == (["one", "two"], "pdfplumber")


def test_pypdfium2_reads_when_pdfplumber_is_absent_and_the_limit_holds(monkeypatch):
    _install(monkeypatch, "pypdfium2", _pdfium(["a", "b", "c"]))
    assert pdf_text.read_pages("a.pdf", 2) == (["a", "b"], "pypdfium2")


def test_pymupdf_is_only_the_last_resort(monkeypatch):
    _install(monkeypatch, "pymupdf", _mupdf(["x"]))
    assert pdf_text.read_pages("a.pdf") == (["x"], "pymupdf")


def test_a_broken_first_engine_hands_over_to_the_next(monkeypatch):
    broken = ModuleType("pdfplumber")

    def refuse(path):
        raise ValueError("not a pdf")

    broken.open = refuse  # type: ignore[attr-defined]
    _install(monkeypatch, "pdfplumber", broken)
    _install(monkeypatch, "pypdfium2", _pdfium(["rescued"]))
    assert pdf_text.read_pages("a.pdf") == (["rescued"], "pypdfium2")


def test_with_no_engine_there_is_one_plain_sentence_never_a_crash():
    with pytest.raises(pdf_text.PdfUnavailable) as caught:
        pdf_text.read_pages("a.pdf")
    assert "pdfplumber" in str(caught.value) and "PyMuPDF" not in str(caught.value)
    assert file_tools._pdf_text(Path("a.pdf")) == {"ok": False, "error": pdf_text.MISSING}


def test_file_tools_joins_the_pages(monkeypatch):
    _install(monkeypatch, "pdfplumber", _plumber(["alpha", "beta"]))
    assert file_tools._pdf_text(Path("a.pdf")) == "alpha\n\nbeta"


def test_document_ocr_reports_the_engine_that_read_it(monkeypatch):
    _install(monkeypatch, "pypdfium2", _pdfium(["The ward office meeting is on Monday"]))
    got = document_ocr.extract("a.pdf")
    assert got == {"ok": True, "text": "The ward office meeting is on Monday", "ocr": False, "engine": "pypdfium2"}


def test_document_ocr_without_any_engine_is_an_honest_error():
    got = document_ocr.extract("a.pdf")
    assert got["ok"] is False and "pdfplumber" in got["error"] and "Tesseract" in got["error"]


def test_a_scanned_pdf_without_a_renderer_says_so(monkeypatch):
    _install(monkeypatch, "pdfplumber", _plumber(["", ""]))
    got = document_ocr.extract("a.pdf")
    assert got["ok"] is False and "no page renderer" in got["error"]


def test_the_probe_names_each_engine_and_keeps_the_old_pymupdf_key(monkeypatch):
    found = document_ocr.probe()
    assert {"pymupdf", "pdfplumber", "pdfium", "pytesseract", "tesseract"} <= set(found)
    monkeypatch.setattr(
        pdf_text, "engines_installed", lambda: {"pdfplumber": True, "pypdfium2": False, "pymupdf": False}
    )
    assert document_ocr.probe()["pdfplumber"] is True and document_ocr.probe()["pymupdf"] is False


def _refusing(name: str, error: Exception) -> ModuleType:
    module = ModuleType(name)

    def refuse(*_args, **_kwargs):
        raise error

    module.open = refuse  # type: ignore[attr-defined]
    module.PdfDocument = refuse  # type: ignore[attr-defined]
    return module


def test_an_encrypted_pdf_is_one_plain_sentence_not_an_exception(monkeypatch):
    _install(monkeypatch, "pdfplumber", _refusing("pdfplumber", RuntimeError("password required")))
    _install(monkeypatch, "pypdfium2", _refusing("pypdfium2", RuntimeError("Incorrect password error")))
    with pytest.raises(pdf_text.PdfUnavailable) as caught:
        pdf_text.read_pages("locked.pdf")
    assert "could not be opened" in str(caught.value)
    assert "password required" not in str(caught.value)  # the sentence names the engine and class, not file internals
    assert file_tools._pdf_text(Path("locked.pdf")) == {"ok": False, "error": str(caught.value)}
    got = document_ocr.extract("locked.pdf")
    assert got["ok"] is False and "could not be opened" in got["error"]


def test_corrupt_bytes_never_raise_out_of_the_reader(tmp_path, monkeypatch):
    broken = tmp_path / "broken.pdf"
    broken.write_bytes(b"\x00\xffnot a pdf at all\x00")
    _install(monkeypatch, "pdfplumber", _refusing("pdfplumber", ValueError("no /Root object")))
    _install(monkeypatch, "pypdfium2", _refusing("pypdfium2", OSError("Failed to load document")))
    _install(monkeypatch, "pymupdf", _refusing("pymupdf", RuntimeError("cannot open broken document")))
    with pytest.raises(pdf_text.PdfUnavailable) as caught:
        pdf_text.read_pages(broken)
    assert str(caught.value) == "This PDF could not be opened (pymupdf: RuntimeError)."
    assert pdf_text.render_pages(broken, 3) is None


def test_a_pdf_with_no_pages_reads_as_empty_text_and_says_so_when_ocr_is_asked(monkeypatch):
    _install(monkeypatch, "pdfplumber", _plumber([]))
    assert pdf_text.read_pages("empty.pdf") == ([], "pdfplumber")
    assert file_tools._pdf_text(Path("empty.pdf")) == ""
    got = document_ocr.extract("empty.pdf")
    assert got["ok"] is False and got["error"]  # an honest sentence, never invented text

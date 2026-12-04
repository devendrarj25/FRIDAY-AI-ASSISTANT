"""One PDF text reader for the kernel: pdfplumber, then pypdfium2, then PyMuPDF only when it is installed.

pdfplumber with pypdfium2 (MIT, BSD-3, Apache-2.0) is the default PDF path; PyMuPDF is AGPL-3.0, so it is an on-demand
Install Manager package (``kernel/requirements-ondemand.txt``) and never a requirement. Every import is lazy and a
missing package is skipped, so a PC with none of them gets one plain sentence instead of a crash. Nothing here opens a
network connection.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

MISSING = (
    "PDF reading needs pdfplumber and pypdfium2: they are part of FRIDAY's Python runtime; "
    "repair the runtime from the Install Manager"
)


class PdfUnavailable(Exception):
    """No PDF engine is installed, or none could open this file."""


def _plumber(path: Path, limit: int) -> list[str]:
    import pdfplumber  # type: ignore[import-not-found]

    with pdfplumber.open(path) as document:
        pages = document.pages[:limit] if limit else document.pages
        return [page.extract_text() or "" for page in pages]


def _pdfium(path: Path, limit: int) -> list[str]:
    import pypdfium2  # type: ignore[import-not-found]

    document = pypdfium2.PdfDocument(str(path))
    try:
        count = min(len(document), limit) if limit else len(document)
        return [_pdfium_page_text(document[i]) for i in range(count)]
    finally:
        document.close()


def _pdfium_page_text(page: Any) -> str:
    textpage = page.get_textpage()
    try:
        return textpage.get_text_range() or ""
    finally:
        textpage.close()
        page.close()


def _pymupdf(path: Path, limit: int) -> list[str]:
    try:
        import pymupdf  # type: ignore[import-not-found]
    except ImportError:
        import fitz as pymupdf  # type: ignore[import-not-found,no-redef]

    with pymupdf.open(path) as document:
        return [page.get_text() for index, page in enumerate(document) if not limit or index < limit]


ENGINES: tuple[tuple[str, Callable[[Path, int], list[str]]], ...] = (
    ("pdfplumber", _plumber),
    ("pypdfium2", _pdfium),
    ("pymupdf", _pymupdf),
)


def read_pages(path: str | Path, limit: int = 0) -> tuple[list[str], str]:
    """``(text of each page, engine name)`` from the first engine that opens the file (``limit`` 0 reads every page).

    Raises ``PdfUnavailable`` with a sentence for the owner: no engine installed, or every installed one failed."""
    location = Path(path)
    failure = ""
    for name, reader in ENGINES:
        try:
            return reader(location, limit), name
        except ImportError:
            continue
        except Exception as exc:  # noqa: BLE001 - a broken file: try the next engine, then say so
            failure = f"{name}: {type(exc).__name__}"
    raise PdfUnavailable(f"This PDF could not be opened ({failure})." if failure else MISSING)


def engines_installed() -> dict[str, bool]:
    """Which engines import here, for the probe: ``{"pdfplumber": ..., "pypdfium2": ..., "pymupdf": ...}``."""
    import importlib.util

    return {
        "pdfplumber": importlib.util.find_spec("pdfplumber") is not None,
        "pypdfium2": importlib.util.find_spec("pypdfium2") is not None,
        "pymupdf": importlib.util.find_spec("pymupdf") is not None or importlib.util.find_spec("fitz") is not None,
    }


class _Pixmap:
    def __init__(self, image: Any) -> None:
        self._image = image

    def tobytes(self, fmt: str = "png") -> bytes:
        from io import BytesIO

        buffer = BytesIO()
        self._image.save(buffer, format=fmt.upper())
        return buffer.getvalue()


class PdfiumPage:
    """A pypdfium2 page with the one method ``document_ocr`` needs: ``get_pixmap(dpi, alpha).tobytes("png")``."""

    def __init__(self, page: Any) -> None:
        self._page = page

    def get_pixmap(self, dpi: int = 200, alpha: bool = False) -> _Pixmap:
        return _Pixmap(self._page.render(scale=dpi / 72).to_pil())


def render_pages(path: str | Path, limit: int) -> tuple[list[Any], str] | None:
    """The pages of a PDF as objects ``document_ocr`` can render, from pypdfium2 first, else PyMuPDF; None when neither
    is installed or the file does not open. The document stays open for the life of the process (a short-lived
    extraction script)."""
    try:
        import pypdfium2  # type: ignore[import-not-found]

        document = pypdfium2.PdfDocument(str(path))
        return [PdfiumPage(document[i]) for i in range(min(len(document), limit))], "pypdfium2"
    except Exception:  # noqa: BLE001, S110 - not installed, or not a PDF this engine opens: PyMuPDF may
        pass
    try:
        try:
            import pymupdf  # type: ignore[import-not-found]
        except ImportError:
            import fitz as pymupdf  # type: ignore[import-not-found,no-redef]

        document = pymupdf.open(path)
        return [page for index, page in enumerate(document) if index < limit], "pymupdf"
    except Exception:  # noqa: BLE001
        return None

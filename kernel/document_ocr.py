"""Optional PDF text/OCR fallback for electron/document-extract.cjs.

pdfplumber and pypdfium2 are the default PDF path (``pdf_text``); PyMuPDF (AGPL) is an
optional on-demand package that is used only when it is installed. Pillow,
pytesseract and the Tesseract binary are Install Manager packages, not kernel
startup requirements. This module never invents text: it returns the digital
text when the PDF actually has it, then OCR, then an honest failure.
"""

from __future__ import annotations

import json
import sys
from io import BytesIO

import pdf_text
from env_guard import which

MAX_PAGES = 15
MIN_CHARS = 8


def _emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=True), flush=True)


def probe() -> dict:
    engines = pdf_text.engines_installed()
    pytesseract_ok = False
    try:
        import pytesseract  # noqa: F401

        pytesseract_ok = True
    except Exception:
        pytesseract_ok = False
    tesseract = _tesseract_binary()
    return {
        "ok": True,
        "pymupdf": engines["pymupdf"],
        "pdfplumber": engines["pdfplumber"],
        "pdfium": engines["pypdfium2"],
        "pytesseract": pytesseract_ok,
        "tesseract": bool(tesseract),
        "tesseractPath": tesseract,
    }


def _usable(text: str) -> bool:
    cleaned = " ".join((text or "").split())
    letters = sum(1 for ch in cleaned if ch.isalpha())
    return letters >= MIN_CHARS


def _tesseract_binary() -> str | None:
    """The Tesseract engine: this process's PATH first, then the screen reader's search.

    The screen reader also looks in the PATH folders FRIDAY manages and where the UB-Mannheim installer puts
    the engine (Program Files, which that installer does not add to PATH), so a scanned PDF finds the same
    engine the screen reader does.
    """
    found = which("tesseract")
    if found:
        return found
    try:
        from control import _tesseract_binary as screen_binary

        return screen_binary()
    except Exception:
        return None


def _ocr_language(binary: str | None) -> str:
    """The screen reader's language (`hin+eng` when the Hindi data is installed), never worse than English."""
    if not binary:
        return "eng"
    try:
        from control import ocr_language

        return ocr_language(binary) or "eng"
    except Exception:
        return "eng"


def _ocr_page(page) -> tuple[str, str | None]:
    """Render the page and OCR it. Returns (text, error)."""
    try:
        pix = page.get_pixmap(dpi=200, alpha=False)
        png = pix.tobytes("png")
    except Exception as exc:
        return "", f"page render failed: {exc}"
    try:
        import pytesseract
        from PIL import Image
    except Exception as exc:
        try:
            tp = page.get_textpage_ocr(language=_ocr_language(_tesseract_binary()), dpi=200, full=True)
            text = page.get_text("text", textpage=tp) or ""
            return text, None if text.strip() else "OCR textpage was empty"
        except Exception as exc2:
            return "", f"pytesseract/Pillow missing ({exc}); textpage OCR failed ({exc2})"
    binary = _tesseract_binary()
    holder = getattr(pytesseract, "pytesseract", None)
    configured = getattr(holder, "tesseract_cmd", None)
    default_cmd = configured in (None, "", "tesseract")
    if binary and default_cmd and holder is not None:
        # pytesseract's default command is the bare name, which fails when the engine is not on PATH.
        holder.tesseract_cmd = binary
    elif not binary and default_cmd:
        return "", "the Tesseract OCR engine was not found on PATH or in its install folder"
    # The language is read from the engine that really runs: the owner's own command when he set one.
    engine = binary if default_cmd else str(configured)
    try:
        image = Image.open(BytesIO(png))
        return pytesseract.image_to_string(image, lang=_ocr_language(engine)) or "", None
    except Exception as exc:
        return "", str(exc)


def extract(path: str) -> dict:
    try:
        parts, engine = pdf_text.read_pages(path, MAX_PAGES)
    except pdf_text.PdfUnavailable as exc:
        return {"ok": False, "error": f"{exc} Install Tesseract OCR from the Install Manager for scanned pages."}
    digital = "\n".join(parts).strip()
    if _usable(digital):
        return {"ok": True, "text": digital, "ocr": False, "engine": engine}

    rendered = pdf_text.render_pages(path, MAX_PAGES)
    if rendered is None:
        return {
            "ok": False,
            "error": (
                "This PDF has no extractable text and no page renderer is installed (pypdfium2 is the default, "
                "PyMuPDF the optional one). Install Tesseract OCR from the Install Manager if it is missing."
            ),
        }
    ocr_parts: list[str] = []
    last_error = None
    for page in rendered[0]:
        text, error = _ocr_page(page)
        if error:
            last_error = error
        if text:
            ocr_parts.append(text)
    ocr_text = "\n".join(ocr_parts).strip()
    if _usable(ocr_text):
        return {"ok": True, "text": ocr_text, "ocr": True, "engine": "tesseract"}

    detail = last_error or "OCR produced no usable words"
    return {
        "ok": False,
        "error": (
            "This PDF has no extractable text (it may be scanned or compressed "
            f"in a way the first parser cannot unpack) and OCR failed: {detail}. "
            "Install Tesseract OCR from the Install Manager if it is missing."
        ),
    }


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        _emit({"ok": False, "error": "A PDF path is required."})
        return 0
    if argv[1] == "--probe":
        _emit(probe())
        return 0
    _emit(extract(argv[1]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

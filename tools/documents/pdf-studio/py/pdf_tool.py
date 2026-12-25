"""FRIDAY PDF Studio helper (tools/documents/pdf-studio).

Run by the toolkit with the kernel's Python (`-I`): one JSON request on stdin, one JSON answer on stdout.
Uses only the default PDF stack FRIDAY bundles (pypdfium2, pdfplumber, Pillow; no AGPL PyMuPDF).

Pages arrive as segments: a list of [start, end] (1-based, end null = the last page), already parsed and
checked by the toolkit's page-range parser, so this file only expands them against the page count.
"""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile

MAX_TEXT = 200_000


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=True))
    sys.stdout.flush()


def expand(segments, count: int) -> list[int]:
    """[[1, 3], [5, None]] with 7 pages -> [0, 1, 2, 4, 5, 6] (0-based, in the order given)."""
    if not segments:
        return list(range(count))
    out: list[int] = []
    for seg in segments:
        start = int(seg[0])
        end = count if seg[1] is None else int(seg[1])
        if start < 1 or end > count or start > end:
            raise ValueError(f"Pages {start}-{seg[1] if seg[1] is not None else ''} are outside 1-{count}.")
        out.extend(range(start - 1, end))
    return out


def _open(path: str, password: str | None = None):
    import pypdfium2 as pdfium

    try:
        return pdfium.PdfDocument(path, password=password)
    except pdfium.PdfiumError as error:
        if "password" in str(error).lower():
            raise PermissionError("This PDF is password-protected.") from error
        raise


def _save(pdf, out: str, flags: int = 0) -> None:
    """Write next to the target and rename, so a failed save never leaves half a file."""
    folder = os.path.dirname(os.path.abspath(out)) or "."
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(suffix=".pdf", dir=folder)
    os.close(fd)
    try:
        with open(tmp, "wb") as handle:
            pdf.save(handle, flags=flags)
        os.replace(tmp, out)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def op_info(req: dict) -> dict:
    path = req["path"]
    size = os.path.getsize(path)
    try:
        pdf = _open(path)
    except PermissionError:
        return {"ok": True, "pages": None, "bytes": size, "encrypted": True, "metadata": {}}
    try:
        w, h = pdf.get_page_size(0) if len(pdf) else (0, 0)
        meta = {k: v for k, v in pdf.get_metadata_dict(skip_empty=True).items()}
        return {
            "ok": True,
            "pages": len(pdf),
            "bytes": size,
            "encrypted": False,
            "version": pdf.get_version(),
            "pageSize": {"width": round(w, 1), "height": round(h, 1), "unit": "pt"},
            "metadata": meta,
        }
    finally:
        pdf.close()


def op_page_text(req: dict) -> dict:
    import pdfplumber

    with pdfplumber.open(req["path"], password=req.get("password") or None) as doc:
        indices = expand(req.get("segments"), len(doc.pages))
        pages = []
        total = 0
        for index in indices:
            text = doc.pages[index].extract_text() or ""
            if total + len(text) > MAX_TEXT:
                text = text[: max(0, MAX_TEXT - total)]
            total += len(text)
            pages.append({"page": index + 1, "text": text})
            if total >= MAX_TEXT:
                break
        return {"ok": True, "count": len(doc.pages), "pages": pages, "truncated": total >= MAX_TEXT}


def op_render(req: dict) -> dict:
    pdf = _open(req["path"])
    try:
        indices = expand(req.get("segments"), len(pdf))
        scale = float(req.get("dpi") or 150) / 72.0
        folder = req["outDir"]
        os.makedirs(folder, exist_ok=True)
        files = []
        for index in indices:
            page = pdf[index]
            image = page.render(scale=scale).to_pil()
            name = f"page-{index + 1:03d}.png"
            image.save(os.path.join(folder, name), "PNG")
            files.append(name)
            page.close()
        return {"ok": True, "files": files, "count": len(files)}
    finally:
        pdf.close()


def op_rotate(req: dict) -> dict:
    pdf = _open(req["path"])
    try:
        indices = expand(req.get("segments"), len(pdf))
        degrees = int(req["degrees"])
        for index in indices:
            page = pdf[index]
            page.set_rotation((page.get_rotation() + degrees) % 360)
        _save(pdf, req["out"])
        return {"ok": True, "rotated": len(indices), "engine": "pdfium"}
    finally:
        pdf.close()


def op_select(req: dict) -> dict:
    import pypdfium2 as pdfium

    src = _open(req["path"])
    try:
        indices = expand(req.get("segments"), len(src))
        out = pdfium.PdfDocument.new()
        out.import_pages(src, indices)
        _save(out, req["out"])
        out.close()
        return {"ok": True, "pages": len(indices), "of": len(src), "engine": "pdfium"}
    finally:
        src.close()


def op_images_to_pdf(req: dict) -> dict:
    from PIL import Image

    frames = []
    for path in req["paths"]:
        with Image.open(path) as image:
            frames.append(image.convert("RGB"))
    if not frames:
        return {"ok": False, "error": "No images were given."}
    folder = os.path.dirname(os.path.abspath(req["out"])) or "."
    os.makedirs(folder, exist_ok=True)
    frames[0].save(req["out"], "PDF", save_all=True, append_images=frames[1:], resolution=150.0)
    return {"ok": True, "pages": len(frames)}


def _pdf_string(text: str) -> str:
    raw = text.encode("latin-1", "replace").decode("latin-1")
    return raw.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def watermark_page(width: float, height: float, text: str, opacity: float, diagonal: bool = True) -> bytes:
    """A one-page PDF of the given size with `text` across it at `opacity` (Helvetica), diagonal by default."""
    size = max(12.0, min(120.0, (width**2 + height**2) ** 0.5 / max(4, len(text)) * 1.4))
    approx = 0.5 * size * len(text)
    # Rotate 45 degrees about the page centre, then centre the text on the baseline.
    c, s = (0.7071, 0.7071) if diagonal else (1.0, 0.0)
    cx, cy = width / 2.0, height / 2.0
    tx = cx - c * approx / 2.0 + s * size / 3.0
    ty = cy - s * approx / 2.0 - c * size / 3.0
    content = (
        f"q /GS1 gs 0.5 0.5 0.5 rg BT /F1 {size:.1f} Tf "
        f"{c} {s} {-s} {c} {tx:.2f} {ty:.2f} Tm ({_pdf_string(text)}) Tj ET Q"
    ).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width:.2f} {height:.2f}] "
            f"/Resources << /Font << /F1 4 0 R >> /ExtGState << /GS1 5 0 R >> >> /Contents 6 0 R >>"
        ).encode("latin-1"),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        f"<< /Type /ExtGState /ca {opacity:.2f} /CA {opacity:.2f} >>".encode("latin-1"),
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        out.write(f"{offset:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


def op_watermark(req: dict) -> dict:
    import pypdfium2 as pdfium

    text = str(req.get("text") or "").strip()
    if not text:
        return {"ok": False, "error": "Say what the watermark should read."}
    opacity = max(0.05, min(1.0, float(req.get("opacity") or 0.2)))
    pdf = _open(req["path"])
    stamps: dict = {}
    try:
        indices = expand(req.get("segments"), len(pdf))
        for index in indices:
            page = pdf[index]
            w, h = page.get_size()
            key = (round(w, 1), round(h, 1))
            if key not in stamps:
                stamps[key] = pdfium.PdfDocument(watermark_page(w, h, text, opacity))
            xobject = stamps[key].page_as_xobject(0, pdf)
            page.insert_obj(xobject.as_pageobject())
            page.gen_content()
        _save(pdf, req["out"])
        latin = text.encode("latin-1", "replace").decode("latin-1") == text
        return {
            "ok": True,
            "pages": len(indices),
            "engine": "pdfium",
            **(
                {}
                if latin
                else {"note": "Letters outside Western European text are shown as '?' in the watermark font."}
            ),
        }
    finally:
        pdf.close()
        for doc in stamps.values():
            doc.close()


def op_unlock(req: dict) -> dict:
    import pypdfium2.raw as raw

    try:
        pdf = _open(req["path"], password=req.get("password") or None)
    except PermissionError:
        return {"ok": False, "error": "That password does not open this PDF."}
    try:
        _save(pdf, req["out"], flags=raw.FPDF_REMOVE_SECURITY)
        return {"ok": True, "pages": len(pdf), "engine": "pdfium"}
    finally:
        pdf.close()


def op_probe(_req: dict) -> dict:
    import importlib.util as util

    return {"ok": True, "modules": {m: bool(util.find_spec(m)) for m in ("pypdfium2", "pdfplumber", "PIL")}}


OPS = {
    "info": op_info,
    "page_text": op_page_text,
    "render": op_render,
    "rotate": op_rotate,
    "select": op_select,
    "images_to_pdf": op_images_to_pdf,
    "watermark": op_watermark,
    "unlock": op_unlock,
    "probe": op_probe,
}


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        _emit({"ok": False, "error": "The request was not JSON."})
        return 0
    op = OPS.get(str(req.get("op") or ""))
    if op is None:
        _emit({"ok": False, "error": f"Unknown op {req.get('op')!r}."})
        return 0
    try:
        _emit(op(req))
    except ModuleNotFoundError as error:
        _emit(
            {
                "ok": False,
                "needsPython": True,
                "error": f"The Python package {error.name} is missing; run Setup or Doctor.",
            }
        )
    except (ValueError, PermissionError, FileNotFoundError) as error:
        _emit({"ok": False, "error": str(error)})
    except Exception as error:  # noqa: BLE001 - the toolkit shows the message, never a traceback
        _emit({"ok": False, "error": f"{type(error).__name__}: {error}"[:400]})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

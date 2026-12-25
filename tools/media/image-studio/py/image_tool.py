"""FRIDAY Image Studio helper: one fixed script, JSON on stdin, JSON on stdout.

The desktop runs it with the kernel's Python (`-I`), after the Tools gate. Every path it receives is already
resolved and checked by the desktop (inside the FRIDAY folder or a granted folder; outputs never overwrite unless
asked). It only reads the input image and writes the one output file it was given; it never reaches the network.

Ops: info, metadata, ocr, colors, resize, convert, crop, rotate, flip, compress, strip_metadata, thumbnail,
contact_sheet, batch, watermark. A format Pillow cannot open answers {"ok": false, "unsupportedFormat": true} so the
desktop can convert it with ImageMagick first (HEIC, for example).
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import sys
import unicodedata
from pathlib import Path

try:
    from PIL import ExifTags, Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError

    HAVE_PIL = True
except ImportError:  # pragma: no cover - reported to the desktop as a missing package
    HAVE_PIL = False

BATCH_LIMIT = 500
# Windows' own fonts for Indian and other scripts first, then what a Linux machine has.
FONTS = (
    "Nirmala.ttc",
    "Nirmala.ttf",
    "segoeui.ttf",
    "mangal.ttf",
    "seguisym.ttf",
    "msgothic.ttc",
    "NotoSansDevanagari-Regular.ttf",
    "FreeSans.ttf",
    "DejaVuSans.ttf",
)
FORMATS = {
    "png": "PNG",
    "jpg": "JPEG",
    "jpeg": "JPEG",
    "webp": "WEBP",
    "bmp": "BMP",
    "tiff": "TIFF",
    "ico": "ICO",
    "pdf": "PDF",
}
LOSSY = {"JPEG", "WEBP"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif", ".ico", ".heic", ".heif", ".avif"}
# The largest image an edit may make: a side and a total pixel count (about 180 megapixels, Pillow's own bomb limit).
MAX_SIDE = 20000
MAX_PIXELS = 178_956_970
GPS_IFD = 0x8825
EXIF_IFD = 0x8769


class ToolError(Exception):
    """A problem the owner can act on; becomes {"ok": false, "error": ...}."""

    def __init__(self, message: str, **extra: object) -> None:
        super().__init__(message)
        self.extra = extra


def _open(path: str):
    if not HAVE_PIL:
        raise ToolError("Pillow is not installed in FRIDAY's Python. Repair Python from Doctor.", needsPython=True)
    try:
        image = Image.open(path)
        image.load()
        return image
    except FileNotFoundError as error:
        raise ToolError(f"File not found: {path}") from error
    except UnidentifiedImageError as error:
        raise ToolError("Pillow cannot read this image format.", unsupportedFormat=True) from error


def _upright(image):
    """Apply the camera's orientation tag, so edits act on what the owner sees."""
    try:
        return ImageOps.exif_transpose(image)
    except Exception:
        return image


def _format_for(out: str, fallback: str = "PNG") -> str:
    ext = Path(out).suffix.lower().lstrip(".")
    return FORMATS.get(ext, fallback)


def _prepare_for(image, fmt: str):
    """JPEG and PDF have no alpha channel and no palette; the rest keep what they can."""
    if fmt in {"JPEG", "PDF"}:
        if image.mode in {"RGBA", "LA"} or (image.mode == "P" and "transparency" in image.info):
            base = Image.new("RGB", image.size, (255, 255, 255))
            rgba = image.convert("RGBA")
            base.paste(rgba, mask=rgba.split()[-1])
            return base
        if image.mode != "RGB":
            return image.convert("RGB")
    if fmt == "BMP" and image.mode not in {"RGB", "L", "P", "1"}:
        return image.convert("RGB")
    if fmt == "ICO" and image.mode not in {"RGBA", "RGB"}:
        return image.convert("RGBA")
    return image


def _save(image, out: str, *, fmt: str | None = None, quality: int | None = None, keep_meta: bool = False) -> dict:
    """Write atomically (temp file, then replace) and report what was written."""
    target = Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    fmt = fmt or _format_for(out)
    image = _prepare_for(image, fmt)
    options: dict = {}
    if fmt in LOSSY:
        options["quality"] = int(quality or 85)
        if fmt == "JPEG":
            options["optimize"] = True
    if fmt == "PNG":
        options["optimize"] = True
    if fmt == "ICO":
        side = min(256, max(image.size))
        options["sizes"] = [(s, s) for s in (16, 32, 48, 64, 128, 256) if s <= side] or [(side, side)]
    if keep_meta and "exif" in image.info and fmt in {"JPEG", "WEBP", "PNG", "TIFF"}:
        options["exif"] = image.info["exif"]
    temp = target.with_name(f".{target.name}.part")
    image.save(temp, format=fmt, **options)
    os.replace(temp, target)
    return {"out": str(target), "bytes": target.stat().st_size, "width": image.size[0], "height": image.size[1]}


# ------------------------------------------------------------------ reads


def op_info(req: dict) -> dict:
    image = _open(req["path"])
    dpi = image.info.get("dpi")
    return {
        "ok": True,
        "format": image.format,
        "width": image.size[0],
        "height": image.size[1],
        "mode": image.mode,
        "dpi": [round(float(v), 2) for v in dpi] if dpi else None,
        "frames": int(getattr(image, "n_frames", 1) or 1),
        "animated": bool(getattr(image, "is_animated", False)),
        "hasAlpha": image.mode in {"RGBA", "LA"} or "transparency" in image.info,
        "bytes": os.path.getsize(req["path"]),
    }


def _ratio(value) -> float | None:
    try:
        if isinstance(value, tuple) and len(value) == 2:
            return float(value[0]) / float(value[1]) if float(value[1]) else None
        return float(value)  # type: ignore[arg-type]
    except Exception:  # noqa: BLE001 - an unreadable number is simply unknown
        return None


def _gps_decimal(gps: dict) -> dict | None:
    def degrees(parts) -> float | None:
        try:
            d, m, s = (_ratio(p) for p in parts)
            return None if d is None or m is None or s is None else d + m / 60 + s / 3600
        except Exception:
            return None

    lat = degrees(gps.get(2)) if gps.get(2) is not None else None
    lon = degrees(gps.get(4)) if gps.get(4) is not None else None
    if lat is None or lon is None:
        return None
    if str(gps.get(1, "N")).upper().startswith("S"):
        lat = -lat
    if str(gps.get(3, "E")).upper().startswith("W"):
        lon = -lon
    return {"latitude": round(lat, 6), "longitude": round(lon, 6)}


def _plain(value):
    if isinstance(value, bytes):
        return value[:64].hex() if any(b < 9 for b in value[:64]) else value[:256].decode("utf-8", "replace")
    if isinstance(value, tuple):
        return [_plain(v) for v in value]
    if hasattr(value, "numerator") and hasattr(value, "denominator"):
        return _ratio((value.numerator, value.denominator))
    if isinstance(value, (int, float, str)) or value is None:
        return value
    return str(value)


def op_metadata(req: dict) -> dict:
    image = _open(req["path"])
    exif = image.getexif()
    tags: dict = {}
    for key, value in exif.items():
        if key in (GPS_IFD, EXIF_IFD):
            continue
        tags[ExifTags.TAGS.get(key, str(key))] = _plain(value)
    try:
        inner = dict(exif.get_ifd(EXIF_IFD))
    except Exception:  # noqa: BLE001 - a damaged EXIF block still answers with the top-level tags
        inner = {}
    for key, value in inner.items():
        tags[ExifTags.TAGS.get(key, str(key))] = _plain(value)
    gps_raw: dict = {}
    try:
        gps_raw = dict(exif.get_ifd(GPS_IFD))
    except Exception:
        gps_raw = {}
    gps = _gps_decimal(gps_raw) if gps_raw else None
    return {
        "ok": True,
        "engine": "pillow",
        "format": image.format,
        "tags": tags,
        "count": len(tags),
        "location": bool(gps_raw),
        "gps": gps,
        "note": "This photo carries its location (GPS). Strip metadata before sharing it." if gps_raw else None,
    }


def op_ocr(req: dict) -> dict:
    lang = str(req.get("lang") or "").lower()
    path = req["path"]
    _open(path)  # a clear error for a missing or unreadable image
    want_tesseract = bool(lang) and lang not in {"en", "eng", "ch", "zh"}
    engines_tried = []
    if not want_tesseract:
        try:
            from rapidocr import RapidOCR

            sink = io.StringIO()
            with contextlib.redirect_stdout(sink):
                result = RapidOCR()(path)
            lines = [str(t) for t in (getattr(result, "txts", None) or ())]
            return {"ok": True, "engine": "rapidocr", "text": "\n".join(lines), "lines": len(lines)}
        except ImportError:
            engines_tried.append("rapidocr (not installed)")
        except Exception as error:  # noqa: BLE001 - the next engine is tried
            engines_tried.append(f"rapidocr ({error})")
    binary = shutil.which("tesseract") or req.get("tesseract")
    if binary:
        try:
            import pytesseract

            pytesseract.pytesseract.tesseract_cmd = binary
            languages = {"hi": "hin+eng", "hin": "hin+eng", "en": "eng", "eng": "eng"}.get(lang, lang or "hin+eng")
            try:
                text = pytesseract.image_to_string(_upright(_open(path)), lang=languages)
            except pytesseract.TesseractError:
                languages = "eng"
                text = pytesseract.image_to_string(_upright(_open(path)), lang=languages)
            text = text.strip()
            return {"ok": True, "engine": "tesseract", "lang": languages, "text": text, "lines": len(text.splitlines())}
        except ImportError:
            engines_tried.append("pytesseract (not installed)")
        except Exception as error:  # noqa: BLE001
            engines_tried.append(f"tesseract ({error})")
    raise ToolError(
        "No OCR engine could read this image. Install Tesseract OCR from the Install Manager, then try again.",
        needsInstall={"catalogId": "Tesseract OCR", "name": "Tesseract OCR", "bin": "tesseract"},
        tried=engines_tried,
    )


def op_colors(req: dict) -> dict:
    count = max(1, min(12, int(req.get("count") or 6)))
    image = _upright(_open(req["path"])).convert("RGB")
    image.thumbnail((256, 256))
    quant = image.quantize(colors=count, method=Image.Quantize.MEDIANCUT)
    palette = quant.getpalette() or []
    counts = sorted(quant.getcolors() or [], reverse=True)
    total = sum(n for n, _ in counts) or 1
    colors = []
    for n, index in counts[:count]:
        at = int(index) * 3  # type: ignore[arg-type]
        r, g, b = palette[at : at + 3]
        colors.append({"hex": f"#{r:02x}{g:02x}{b:02x}", "rgb": [r, g, b], "share": round(n / total, 4)})
    return {"ok": True, "colors": colors}


# ------------------------------------------------------------------ edits


def _size_for(image, req: dict) -> tuple[int, int]:
    w, h = image.size
    percent = req.get("percent")
    width, height = req.get("width"), req.get("height")
    if percent:
        f = float(percent) / 100
        size = max(1, round(w * f)), max(1, round(h * f))
    elif width and height:
        size = int(width), int(height)
    elif width:
        size = int(width), max(1, round(h * int(width) / w))
    elif height:
        size = max(1, round(w * int(height) / h)), int(height)
    else:
        raise ToolError("Give a width, a height or a percent.")
    if min(size) < 1:
        raise ToolError("The new size must be at least 1 pixel.")
    if max(size) > MAX_SIDE or size[0] * size[1] > MAX_PIXELS:
        raise ToolError(
            f"That would be {size[0]}x{size[1]} pixels; "
            f"the largest is {MAX_SIDE} pixels a side and about 180 megapixels."
        )
    return size


def op_resize(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    size = _size_for(image, req)
    resized = image.resize(size, Image.Resampling.LANCZOS)
    return {"ok": True, **_save(resized, req["out"], fmt=_format_for(req["out"], image.format or "PNG"))}


def op_convert(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    fmt = FORMATS.get(str(req.get("to") or "").lower())
    if not fmt:
        raise ToolError(f"Cannot convert to {req.get('to')}.")
    if fmt != "PDF" and getattr(image, "n_frames", 1) > 1:
        image.seek(0)
    return {"ok": True, "format": fmt, **_save(image, req["out"], fmt=fmt, quality=req.get("quality"))}


def op_crop(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    x, y, w, h = (int(req[k]) for k in ("x", "y", "w", "h"))
    if w < 1 or h < 1 or x < 0 or y < 0 or x + w > image.size[0] or y + h > image.size[1]:
        raise ToolError(f"The crop box is outside the {image.size[0]}x{image.size[1]} image.")
    return {"ok": True, **_save(image.crop((x, y, x + w, y + h)), req["out"])}


def op_rotate(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    degrees = float(req.get("degrees") or 0)
    fill = (255, 255, 255, 0) if image.mode == "RGBA" else None
    rotated = image.rotate(-degrees, expand=True, resample=Image.Resampling.BICUBIC, fillcolor=fill)
    return {"ok": True, "degrees": degrees, **_save(rotated, req["out"])}


def op_flip(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    axis = str(req.get("axis") or "horizontal")
    flipped = ImageOps.mirror(image) if axis == "horizontal" else ImageOps.flip(image)
    return {"ok": True, "axis": axis, **_save(flipped, req["out"])}


def _encoded_size(image, fmt: str, quality: int) -> int:
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, quality=quality, optimize=True)
    return buffer.tell()


def op_compress(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    out = req["out"]
    fmt = _format_for(out, "JPEG")
    before = os.path.getsize(req["path"])
    if fmt not in LOSSY:
        # PNG and the other lossless formats: the best lossless encoding, and a palette when maxKB asks for less.
        if req.get("maxKB") and image.mode in {"RGB", "RGBA"}:
            image = image.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
        saved = _save(image, out, fmt=fmt)
        return {"ok": True, "before": before, "after": saved["bytes"], "format": fmt, **saved}
    prepared = _prepare_for(image, fmt)
    quality = max(10, min(95, int(req.get("quality") or 80)))
    max_kb = req.get("maxKB")
    if max_kb:
        limit = int(max_kb) * 1024
        low, high, best = 10, quality, 10
        while low <= high:
            mid = (low + high) // 2
            if _encoded_size(prepared, fmt, mid) <= limit:
                best, low = mid, mid + 1
            else:
                high = mid - 1
        quality = best
    saved = _save(prepared, out, fmt=fmt, quality=quality)
    met = None if not max_kb else saved["bytes"] <= int(max_kb) * 1024
    return {"ok": True, "before": before, "after": saved["bytes"], "quality": quality, "metTarget": met, **saved}


def op_strip_metadata(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    had = bool(image.getexif()) or bool(image.info.get("exif"))
    # A fresh image from the pixels alone: no EXIF, no XMP, no comments, no GPS.
    clean = Image.frombytes(image.mode, image.size, image.tobytes())
    if image.mode == "P":
        clean.putpalette(image.getpalette() or [])
        if "transparency" in image.info:
            clean.info["transparency"] = image.info["transparency"]
    saved = _save(clean, req["out"], fmt=_format_for(req["out"], image.format or "PNG"), quality=95)
    return {"ok": True, "removed": had, **saved}


def op_thumbnail(req: dict) -> dict:
    image = _upright(_open(req["path"]))
    side = max(16, min(2048, int(req.get("size") or 256)))
    thumb = image.copy()
    thumb.thumbnail((side, side), Image.Resampling.LANCZOS)
    return {"ok": True, **_save(thumb, req["out"])}


def _has_letters(font, text: str) -> bool:
    """Does the font draw every letter, instead of the empty box it draws for one it does not know?"""
    try:
        box = bytes(font.getmask("\uffff"))
        letters = [ch for ch in set(text) if unicodedata.category(ch)[0] in "LNSP"]
        return all(bytes(font.getmask(ch)) != box for ch in letters)
    except (OSError, UnicodeError):
        return False


def _font(size: int, text: str = ""):
    """The built-in font, or the first font of this PC that has the letters (Hindi, for example)."""
    try:
        font = ImageFont.load_default(size)
    except TypeError:  # an older Pillow without a sized default font
        return ImageFont.load_default()
    if not text or _has_letters(font, text):
        return font
    for name in FONTS:
        try:
            other = ImageFont.truetype(name, size)
        except OSError:
            continue
        if _has_letters(other, text):
            return other
    return None


def op_contact_sheet(req: dict) -> dict:
    paths = [p for p in (req.get("paths") or []) if p][:BATCH_LIMIT]
    if not paths:
        raise ToolError("No images were found for the contact sheet.")
    columns = max(1, min(12, int(req.get("columns") or 4)))
    cell, label = 240, 22
    rows = (len(paths) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * cell, rows * (cell + label)), (255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = _font(14)
    placed, skipped = 0, []
    for i, p in enumerate(paths):
        try:
            image = _upright(_open(p)).convert("RGB")
        except ToolError:
            skipped.append(Path(p).name)
            continue
        image.thumbnail((cell - 8, cell - 8))
        cx, cy = (i % columns) * cell, (i // columns) * (cell + label)
        sheet.paste(image, (cx + (cell - image.size[0]) // 2, cy + (cell - image.size[1]) // 2))
        draw.text((cx + 6, cy + cell + 2), Path(p).name[:30], fill=(40, 40, 40), font=font)
        placed += 1
    return {"ok": True, "images": placed, "skipped": skipped, **_save(sheet, req["out"])}


def op_watermark(req: dict) -> dict:
    image = _upright(_open(req["path"])).convert("RGBA")
    text = str(req.get("text") or "").strip()
    if not text:
        raise ToolError("Give the watermark text.")
    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    font = _font(max(12, image.size[0] // 24), text)
    if font is None:
        raise ToolError("No font on this PC has all of these letters. Write the watermark in Latin letters.")
    box = draw.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    pad = max(8, image.size[0] // 60)
    w, h = image.size
    spots = {
        "bottom-right": (w - tw - pad, h - th - pad),
        "bottom-left": (pad, h - th - pad),
        "top-right": (w - tw - pad, pad),
        "top-left": (pad, pad),
        "center": ((w - tw) // 2, (h - th) // 2),
    }
    xy = spots.get(str(req.get("position") or "bottom-right"), spots["bottom-right"])
    draw.text((xy[0] + 1, xy[1] + 1), text, font=font, fill=(0, 0, 0, 110))
    draw.text(xy, text, font=font, fill=(255, 255, 255, 170))
    marked = Image.alpha_composite(image, layer)
    return {"ok": True, **_save(marked, req["out"])}


BATCH_OPS = {"resize": op_resize, "convert": op_convert, "compress": op_compress, "strip_metadata": op_strip_metadata}


def op_batch(req: dict) -> dict:
    """Every item is {path, out}: the desktop listed the folder, capped it and named the outputs.

    `batchOp` is the edit run on each item.
    """
    items = list(req.get("items") or [])
    if len(items) > BATCH_LIMIT:
        raise ToolError(f"A batch is at most {BATCH_LIMIT} images; this folder has {len(items)}.")
    op = str(req.get("batchOp") or "")
    fn = BATCH_OPS.get(op)
    if not fn:
        raise ToolError(f"A batch can resize, convert, compress or strip_metadata, not {op}.")
    options = {k: v for k, v in dict(req.get("options") or {}).items() if k not in {"path", "out", "op", "items"}}
    done, failed = [], []
    for item in items:
        try:
            result = fn({**options, "path": item["path"], "out": item["out"]})
            done.append({"path": item["path"], "out": result.get("out"), "bytes": result.get("bytes")})
        except ToolError as error:
            failed.append({"path": item["path"], "error": str(error)})
        except Exception as error:  # noqa: BLE001 - one bad file never stops the batch
            failed.append({"path": item["path"], "error": str(error)})
    return {"ok": not failed or bool(done), "op": op, "done": len(done), "failed": failed, "files": done}


OPS = {
    "info": op_info,
    "metadata": op_metadata,
    "ocr": op_ocr,
    "colors": op_colors,
    "resize": op_resize,
    "convert": op_convert,
    "crop": op_crop,
    "rotate": op_rotate,
    "flip": op_flip,
    "compress": op_compress,
    "strip_metadata": op_strip_metadata,
    "thumbnail": op_thumbnail,
    "contact_sheet": op_contact_sheet,
    "watermark": op_watermark,
    "batch": op_batch,
}


def handle(req: dict) -> dict:
    op = str((req or {}).get("op") or "")
    fn = OPS.get(op)
    if not fn:
        return {"ok": False, "error": f"Unknown image op {op}."}
    try:
        return fn(req)
    except ToolError as error:
        return {"ok": False, "error": str(error), **error.extra}
    except (OSError, ValueError, KeyError, TypeError) as error:
        return {"ok": False, "error": str(error)}
    except MemoryError:
        return {"ok": False, "error": "This image is too large to edit in memory."}
    except Exception as error:  # noqa: BLE001 - Pillow's own errors (a decompression bomb) answer as JSON, never a traceback
        if HAVE_PIL and isinstance(error, Image.DecompressionBombError):
            return {"ok": False, "error": "This image is too large to open safely (a decompression bomb guard)."}
        raise


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError as error:
        print(json.dumps({"ok": False, "error": f"Bad request: {error}"}))
        return 1
    sys.stdout.write(json.dumps(handle(req), ensure_ascii=True))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

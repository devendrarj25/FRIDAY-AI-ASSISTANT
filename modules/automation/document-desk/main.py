"""Document Desk: one page for the paper jobs of an office. FRIDAY's PDF, picture and document tools do the work; only the
photo for a form, which has to meet a size and a KB limit at once, is made here. The original is never changed."""

from __future__ import annotations

import io
import re
from datetime import datetime
from pathlib import Path

PDF = "tools/documents/pdf-studio"
IMAGE = "tools/media/image-studio"
CONVERT = "tools/documents/format-convert"
PICTURES = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"}
WRITTEN = {".docx", ".odt", ".md", ".html", ".htm", ".rtf", ".epub", ".txt", ".pptx", ".xlsx"}
PRINT_DPI = 300


def call(name: str, tool: str, args: dict) -> dict:
    return {"ok": True, "calls": [{"as": name, "tool": tool, "args": args}]}


def fail(error: str, **more) -> dict:
    return {"ok": False, "error": error, **more}


def plain_name(text: str, usual: str) -> str:
    """A file name Windows takes, in any script."""
    return re.sub(r'[<>:"/\\|?*\s\x00-\x1f.]+', "-", text).strip("-")[:80] or usual


def size_text(value: float) -> str:
    if value < 1024:
        return f"{value:.0f} bytes"
    return f"{value / 1024:.0f} KB" if value < 1024 * 1024 else f"{value / 1024 / 1024:.1f} MB"


def _kept(tools, what: str, source: str, file: str, before: int | None, now: int | None) -> dict:
    tools.data.add(
        "made",
        {
            "what": what,
            "from": source,
            "file": str(file),
            "at": datetime.now().isoformat(timespec="seconds"),
            **({"bytes": now} if now else {}),
        },
    )
    note = f"{what}: {file}"
    if now:
        note += f" ({size_text(now)}{f', before {size_text(before)}' if before else ''})"
    return {
        "ok": True,
        "answer": f"{note}. The original is unchanged.",
        "file": str(file),
        "bytes": now,
        "before": before,
    }


def _folder_of(done: dict) -> str:
    return done.get("file") or done.get("out") or done.get("folder") or ""


def look(tools, path: str, given: dict | None = None) -> dict:
    file = Path(path)
    ending = file.suffix.lower()
    if not given and ending == ".pdf":
        return call("info", f"{PDF}#info", {"path": path})
    if not given and ending in PICTURES:
        return call("info", f"{IMAGE}#info", {"path": path})
    info = (given or {}).get("info", {})
    if ending == ".pdf":
        kind = "PDF with a password" if info.get("encrypted") else "PDF"
        can = ["Join PDFs", "Cut a PDF", "Make smaller", "Read the text"]
    elif ending in PICTURES:
        kind = f"{info.get('format', ending[1:].upper())} picture"
        can = [
            "Photo or signature for a form",
            "Make smaller",
            "Read the text",
            "Make a PDF",
            "Take out hidden details",
        ]
    elif ending in WRITTEN:
        kind = f"{ending[1:].upper()} document"
        can = ["Read the text", "Change the kind", "Make a PDF"]
    else:
        kind, can = f"{ending or 'unknown'} file", []
    size = file.stat().st_size
    pages = info.get("pages")
    note = f"{file.name}: {kind}, {size_text(size)}"
    if pages:
        note += f", {pages} {'page' if pages == 1 else 'pages'}"
    if info.get("width"):
        note += f", {info['width']} × {info['height']} pixels"
    return {
        "ok": True,
        "answer": f"{note}." + ("" if can else " This desk has no job for that kind."),
        "kind": kind,
        "bytes": size,
        "pages": pages,
        "width": info.get("width"),
        "height": info.get("height"),
        "can": [{"job": job} for job in can],
    }


# ----------------------------------------------------------- photo for a form


def _open(path: str):
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return None, fail("The picture part of FRIDAY's Python is missing. Open Doctor and repair Python packages.")
    try:
        image = Image.open(path)
        image.load()
    except Exception:  # noqa: BLE001 - whatever is wrong with the file, the owner needs one sentence
        return None, fail(f"{Path(path).name} is no picture that can be opened.")
    # A phone stores a turned photo with a note beside it; the note is followed, then dropped.
    return ImageOps.exif_transpose(image).convert("RGB"), None


def _pixels(width: float, height: float, unit: str) -> tuple[int, int]:
    if unit == "cm":
        return round(width / 2.54 * PRINT_DPI), round(height / 2.54 * PRINT_DPI)
    return round(width), round(height)


def _plan(
    image, width: float, height: float, unit: str, fit: str
) -> tuple[tuple[int, int], tuple[int, int, int, int], float]:
    """The new size, the part of the photo that is used, and the share of it that is lost."""
    size = _pixels(width, height, unit)
    here = (0, 0, image.width, image.height)
    if fit == "keep all on white":
        return size, here, 0.0
    want, have = size[0] / size[1], image.width / image.height
    if have > want:
        used = round(image.height * want)
        left = (image.width - used) // 2
        here = (left, 0, left + used, image.height)
    elif have < want:
        used = round(image.width / want)
        # A face sits high in a portrait, so less is taken from the top than from the bottom.
        top = round((image.height - used) * 0.3)
        here = (0, top, image.width, top + used)
    share = 1 - ((here[2] - here[0]) * (here[3] - here[1])) / (image.width * image.height)
    return size, here, share


def form_photo_look(
    tools, path: str, width: float, height: float, unit="pixels", maxKB: int = 50, minKB: int = 0, fit="cut the edges"
) -> dict:
    image, wrong = _open(path)
    if wrong:
        return wrong
    size, here, share = _plan(image, width, height, unit, fit)
    if min(size) < 8 or max(size) > 6000:
        return fail(
            f"{size[0]} × {size[1]} pixels is no size for a form. Check the numbers and whether they are pixels or cm."
        )
    if minKB > maxKB:
        return fail("The smallest KB is above the largest.")
    notes = [f"{image.width} × {image.height} becomes {size[0]} × {size[1]} pixels, at most {maxKB} KB."]
    if share > 0.02:
        notes.append(
            f"{round(share * 100)}% of the photo is cut away at the edges."
            + (" That is a lot: look at the result." if share > 0.35 else "")
        )
    if here[2] - here[0] < size[0] * 0.8:
        notes.append("The photo is smaller than the form asks, so the result will look soft. A larger photo is better.")
    notes.append("The limits differ from form to form: take them from the page of the form.")
    return {
        "ok": True,
        "answer": " ".join(notes),
        "from": f"{image.width} × {image.height}",
        "to": f"{size[0]} × {size[1]}",
        "limit": f"{f'{minKB} to ' if minKB else ''}{maxKB} KB",
        "cut": f"{round(share * 100)}%",
    }


def _jpeg(image, quality: int, dpi: int) -> bytes:
    out = io.BytesIO()
    image.save(out, "JPEG", quality=quality, optimize=True, dpi=(dpi, dpi), subsampling=0 if quality >= 85 else 2)
    return out.getvalue()


def _under(image, limit: int, dpi: int) -> tuple[bytes, int] | None:
    """The best quality that stays under the limit, or None when not even the lowest does."""
    low, high, best = 10, 96, None
    while low <= high:
        middle = (low + high) // 2
        data = _jpeg(image, middle, dpi)
        if len(data) <= limit:
            best, low = (data, middle), middle + 1
        else:
            high = middle - 1
    return best


def _free(folder: Path, stem: str) -> Path:
    number, target = 2, folder / f"{stem}.jpg"
    while target.exists():
        target, number = folder / f"{stem}-{number}.jpg", number + 1
    return target


def form_photo(
    tools, path: str, width: float, height: float, unit="pixels", maxKB: int = 50, minKB: int = 0, fit="cut the edges"
) -> dict:
    checked = form_photo_look(tools, path, width, height, unit, maxKB, minKB, fit)
    if not checked["ok"]:
        return checked
    from PIL import Image, ImageOps

    image, _ = _open(path)
    size, here, _share = _plan(image, width, height, unit, fit)
    if fit == "keep all on white":
        made = ImageOps.pad(image, size, Image.Resampling.LANCZOS, color="white")
    else:
        made = image.crop(here).resize(size, Image.Resampling.LANCZOS)
    dpi = PRINT_DPI if unit == "cm" else 200
    best = _under(made, maxKB * 1024, dpi)
    if not best:
        return fail(
            f"{size[0]} × {size[1]} pixels cannot be under {maxKB} KB. Ask for a smaller size or allow more KB."
        )
    data, quality = best
    if len(data) < minKB * 1024:
        # The form wants a bigger file than the picture needs. Plain bytes after the end of the picture change nothing in it.
        data += b"\0" * (minKB * 1024 - len(data))
    folder = tools.workspace / "exports" if not tools.checking else tools.workspace
    folder.mkdir(parents=True, exist_ok=True)
    target = _free(folder, f"{plain_name(Path(path).stem, 'photo')}-{size[0]}x{size[1]}")
    tools.path(target).write_bytes(data)
    done = _kept(
        tools, "Photo for a form", Path(path).name, target.relative_to(tools.workspace).as_posix(), None, len(data)
    )
    return {**done, "size": f"{size[0]} × {size[1]}", "kb": round(len(data) / 1024, 1), "quality": quality}


# ------------------------------------------------------- jobs of FRIDAY's tools


def join(tools, paths: list[str], given: dict | None = None) -> dict:
    wrong = [Path(one).name for one in paths if Path(one).suffix.lower() != ".pdf"]
    if len(paths) < 2 or wrong:
        return fail(
            f"{', '.join(wrong[:3])} is no PDF. Make a PDF of it first." if wrong else "Name at least two PDFs."
        )
    if not given:
        return call("done", f"{PDF}#merge", {"paths": paths})
    done = given["done"]
    return _kept(
        tools,
        f"Joined {done.get('merged', len(paths))} PDFs, {done.get('pages')} pages",
        Path(paths[0]).name,
        _folder_of(done),
        None,
        done.get("bytes"),
    )


def cut(tools, path: str, pages: str = "", every: int = 1, given: dict | None = None) -> dict:
    if Path(path).suffix.lower() != ".pdf" and not tools.checking:
        return fail(f"{Path(path).name} is no PDF.")
    if not given:
        if pages.strip():
            return call("done", f"{PDF}#extract_pages", {"path": path, "pages": pages})
        return call("done", f"{PDF}#split", {"path": path, "every": every})
    done = given["done"]
    what = f"Pages {pages}" if pages.strip() else f"Cut into {done.get('count')} parts"
    return _kept(tools, what, Path(path).name, _folder_of(done), None, done.get("bytes"))


def shrink(tools, path: str, maxKB: int | None = None, given: dict | None = None) -> dict:
    ending, before = Path(path).suffix.lower(), Path(path).stat().st_size
    if not given:
        if ending == ".pdf":
            return call("done", f"{PDF}#compress", {"path": path})
        if ending in PICTURES:
            return call("done", f"{IMAGE}#compress", {"path": path, **({"maxKB": maxKB} if maxKB else {})})
        return fail("Only a PDF or a picture can be made smaller here.")
    now = given["done"].get("bytes") or given["done"].get("after")
    done = _kept(tools, "Made smaller", Path(path).name, _folder_of(given["done"]), before, now)
    if ending == ".pdf" and maxKB and now and now > maxKB * 1024:
        done["answer"] += (
            f" It is still above {maxKB} KB: a scan gets small only with fewer dots per inch. Scan it again at 150 dpi, or cut it into parts."
        )
    return done


def read(tools, path: str, given: dict | None = None) -> dict:
    ending = Path(path).suffix.lower()
    if not given:
        tool = f"{PDF}#ocr" if ending == ".pdf" else f"{IMAGE}#ocr" if ending in PICTURES else f"{CONVERT}#to_markdown"
        return call("done", tool, {"path": path})
    text = given["done"].get("text") or given["done"].get("markdown") or ""
    words = len(text.split())
    return {
        "ok": True,
        "answer": f"{words} {'word' if words == 1 else 'words'} read from {Path(path).name}."
        if words
        else f"No text was found in {Path(path).name}.",
        "words": words,
        "text": text,
    }


def to_pdf(tools, paths: list[str], name: str = "", given: dict | None = None) -> dict:
    kinds = {Path(one).suffix.lower() for one in paths}
    stem = plain_name(name or Path(paths[0]).stem, "document")
    pictures = kinds <= PICTURES
    if not pictures and len(paths) > 1:
        return fail("Name only photos, or one single document. Make a PDF of each document, then join them.")
    if not pictures and not kinds <= WRITTEN:
        return fail(f"A {kinds.pop() or 'file of this kind'} cannot be turned into a PDF here.")
    if not given:
        out = f"exports/{stem}-{datetime.now():%Y%m%d-%H%M%S}.pdf"
        if pictures:
            return call("done", f"{PDF}#images_to_pdf", {"paths": paths, "out": out})
        return call("done", f"{CONVERT}#document", {"path": paths[0], "to": "pdf", "out": out})
    done = given["done"]
    return _kept(tools, "PDF", Path(paths[0]).name, _folder_of(done), None, done.get("bytes"))


def convert(tools, path: str, to: str, given: dict | None = None) -> dict:
    if Path(path).suffix.lower().lstrip(".") == to:
        return fail(f"It is a {to} already.")
    if not given:
        return call("done", f"{CONVERT}#document", {"path": path, "to": to})
    return _kept(tools, f"As {to}", Path(path).name, _folder_of(given["done"]), None, given["done"].get("bytes"))


def clean(tools, path: str, given: dict | None = None) -> dict:
    if not given:
        return call("done", f"{IMAGE}#strip_metadata", {"path": path})
    done = _kept(
        tools, "Without hidden details", Path(path).name, _folder_of(given["done"]), None, given["done"].get("bytes")
    )
    if given["done"].get("removed") is False:
        done["answer"] = f"There was nothing hidden in it. A clean copy is {done['file']}."
    return done


def self_test(_payload=None) -> dict:
    class _Seen:
        checking = True

        class data:
            @staticmethod
            def add(_name, record):
                return record

    if join(_Seen, ["a.pdf", "b.txt"])["ok"] or join(_Seen, ["a.pdf"])["ok"]:
        raise RuntimeError("a wrong list of files was accepted")
    if to_pdf(_Seen, ["a.png", "b.jpg"])["calls"][0]["tool"] != f"{PDF}#images_to_pdf":
        raise RuntimeError("photos were sent to the wrong tool")
    try:
        from PIL import Image
    except ImportError:
        return {"ok": True, "note": "the photo part was not tried: the picture package is missing"}
    size, here, share = _plan(Image.new("RGB", (400, 300)), 200, 230, "pixels", "cut the edges")
    if (
        size != (200, 230)
        or here[3] - here[1] != 300
        or abs((here[2] - here[0]) / 300 - 200 / 230) > 0.01
        or not 0.3 < share < 0.4
    ):
        raise RuntimeError(f"the cut is wrong: {size} {here} {share}")
    if _pixels(3.5, 4.5, "cm") != (413, 531):
        raise RuntimeError("centimetres were turned into the wrong pixels")
    data, _quality = _under(Image.effect_noise((200, 230), 80).convert("RGB"), 20 * 1024, 200)
    if len(data) > 20 * 1024:
        raise RuntimeError("the limit was not kept")
    return {"ok": True}

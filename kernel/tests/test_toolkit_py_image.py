"""Image Studio helper (tools/media/image-studio/py/image_tool.py): every op on a generated image.

The script is imported by path, the way the desktop runs it (a fixed helper, JSON in and out). Pillow is required;
the OCR test runs where an engine is installed and skips visibly where none is.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest
from isolated_python import isolated_argv  # noqa: E402

Image = pytest.importorskip("PIL.Image")

SCRIPT = Path(__file__).resolve().parents[2] / "tools" / "media" / "image-studio" / "py" / "image_tool.py"


def _load():
    spec = importlib.util.spec_from_file_location("friday_image_tool", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = _load()


@pytest.fixture()
def photo(tmp_path: Path) -> Path:
    """A 640x480 JPEG with a camera make and a GPS location in its EXIF."""
    from PIL import ImageDraw

    image = Image.new("RGB", (640, 480), (30, 120, 200))
    ImageDraw.Draw(image).rectangle((100, 100, 300, 300), fill=(250, 200, 20))
    exif = image.getexif()
    exif[0x010F] = "TestCam"
    exif[0x8825] = {1: "N", 2: (28.0, 36.0, 50.0), 3: "E", 4: (77.0, 12.0, 30.0)}
    target = tmp_path / "photo.jpg"
    image.save(target, exif=exif)
    return target


def run(op: str, **req) -> dict:
    return tool.handle({"op": op, **{k: str(v) if isinstance(v, Path) else v for k, v in req.items()}})


def test_info_reads_format_size_and_mode(photo: Path) -> None:
    got = run("info", path=photo)
    assert got["ok"] is True
    assert (got["format"], got["width"], got["height"], got["mode"]) == ("JPEG", 640, 480, "RGB")
    assert got["hasAlpha"] is False and got["bytes"] == photo.stat().st_size


def test_metadata_flags_the_gps_location(photo: Path) -> None:
    got = run("metadata", path=photo)
    assert got["ok"] is True and got["engine"] == "pillow"
    assert got["tags"]["Make"] == "TestCam"
    assert got["location"] is True
    assert got["gps"] == {"latitude": 28.613889, "longitude": 77.208333}
    assert "location" in got["note"]


def test_strip_metadata_removes_the_location(photo: Path, tmp_path: Path) -> None:
    out = tmp_path / "clean.jpg"
    got = run("strip_metadata", path=photo, out=out)
    assert got["ok"] is True and got["removed"] is True
    again = run("metadata", path=out)
    assert again["location"] is False and again["gps"] is None and again["tags"] == {}


def test_colors_returns_a_palette_with_shares(photo: Path) -> None:
    got = run("colors", path=photo, count=3)
    assert got["ok"] is True and 1 <= len(got["colors"]) <= 3
    assert got["colors"][0]["hex"].startswith("#") and len(got["colors"][0]["rgb"]) == 3
    assert sum(c["share"] for c in got["colors"]) <= 1.0001


def test_resize_by_width_percent_and_both(photo: Path, tmp_path: Path) -> None:
    assert run("resize", path=photo, width=320, out=tmp_path / "w.jpg")["height"] == 240
    assert run("resize", path=photo, percent=50, out=tmp_path / "p.png")["width"] == 320
    both = run("resize", path=photo, width=100, height=100, out=tmp_path / "b.png")
    assert (both["width"], both["height"]) == (100, 100)
    assert run("resize", path=photo, out=tmp_path / "none.png")["ok"] is False


def test_resize_refuses_a_size_that_would_exhaust_memory(photo: Path, tmp_path: Path) -> None:
    huge = run("resize", path=photo, width=100000, height=100000, out=tmp_path / "huge.png")
    assert huge["ok"] is False and "largest" in huge["error"]
    assert run("resize", path=photo, percent=5000, out=tmp_path / "pct.png")["ok"] is False
    assert not (tmp_path / "huge.png").exists()


@pytest.mark.parametrize("to", ["png", "jpg", "webp", "bmp", "tiff", "ico", "pdf"])
def test_convert_to_every_target(photo: Path, tmp_path: Path, to: str) -> None:
    out = tmp_path / f"c.{to}"
    got = run("convert", path=photo, to=to, out=out)
    assert got["ok"] is True and out.exists() and out.stat().st_size > 0
    assert got["format"] == tool.FORMATS[to]


def test_convert_keeps_transparency_off_for_jpeg(tmp_path: Path) -> None:
    src = tmp_path / "alpha.png"
    Image.new("RGBA", (40, 40), (255, 0, 0, 0)).save(src)
    out = tmp_path / "alpha.jpg"
    assert run("convert", path=src, to="jpg", out=out)["ok"] is True
    with Image.open(out) as im:
        assert im.mode == "RGB" and im.getpixel((5, 5)) == (255, 255, 255)
    assert run("convert", path=src, to="gifv", out=tmp_path / "x.gifv")["ok"] is False


def test_crop_rotate_flip(photo: Path, tmp_path: Path) -> None:
    crop = run("crop", path=photo, x=10, y=20, w=200, h=100, out=tmp_path / "c.png")
    assert (crop["width"], crop["height"]) == (200, 100)
    outside = run("crop", path=photo, x=600, y=0, w=100, h=100, out=tmp_path / "o.png")
    assert outside["ok"] is False and "outside" in outside["error"]
    rot = run("rotate", path=photo, degrees=90, out=tmp_path / "r.png")
    assert (rot["width"], rot["height"]) == (480, 640)
    src = tmp_path / "half.png"
    im = Image.new("RGB", (4, 2), (0, 0, 0))
    im.putpixel((0, 0), (255, 0, 0))
    im.save(src)
    flipped = tmp_path / "f.png"
    assert run("flip", path=src, axis="horizontal", out=flipped)["ok"] is True
    with Image.open(flipped) as f:
        assert f.getpixel((3, 0)) == (255, 0, 0)
    vflipped = tmp_path / "v.png"
    run("flip", path=src, axis="vertical", out=vflipped)
    with Image.open(vflipped) as f:
        assert f.getpixel((0, 1)) == (255, 0, 0)


def test_compress_meets_a_size_target(tmp_path: Path) -> None:
    import random

    rng = random.Random(7)  # noqa: S311 - test pixels, not a secret
    noisy = Image.new("RGB", (400, 400))
    noisy.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(400 * 400)])
    src = tmp_path / "noisy.png"
    noisy.save(src)
    got = run("compress", path=src, maxKB=60, out=tmp_path / "small.jpg")
    assert got["ok"] is True and got["metTarget"] is True
    assert got["after"] <= 60 * 1024 < got["before"]
    lossless = run("compress", path=src, out=tmp_path / "small.png")
    assert lossless["ok"] is True and lossless["format"] == "PNG"


def test_thumbnail_and_watermark(photo: Path, tmp_path: Path) -> None:
    thumb = run("thumbnail", path=photo, size=128, out=tmp_path / "t.jpg")
    assert max(thumb["width"], thumb["height"]) == 128
    marked = tmp_path / "m.png"
    got = run("watermark", path=photo, text="Sample", position="center", out=marked)
    assert got["ok"] is True
    with Image.open(photo) as before, Image.open(marked) as after:
        assert before.convert("RGB").tobytes() != after.convert("RGB").tobytes()
    assert run("watermark", path=photo, text="  ", out=tmp_path / "n.png")["ok"] is False


def test_contact_sheet_skips_unreadable_files(photo: Path, tmp_path: Path) -> None:
    bad = tmp_path / "bad.png"
    bad.write_bytes(b"not an image")
    got = run("contact_sheet", paths=[str(photo), str(bad), str(photo)], columns=2, out=str(tmp_path / "sheet.png"))
    assert got["ok"] is True and got["images"] == 2 and got["skipped"] == ["bad.png"]
    assert (got["width"], got["height"]) == (480, 2 * (240 + 22))


def test_batch_runs_each_item_and_caps_at_500(photo: Path, tmp_path: Path) -> None:
    out_dir = tmp_path / "out"
    items = [{"path": str(photo), "out": str(out_dir / f"p{i}.png")} for i in range(3)]
    got = run("batch", batchOp="convert", items=items, options={"to": "png"})
    assert got["ok"] is True and got["done"] == 3 and got["failed"] == []
    assert sorted(p.name for p in out_dir.iterdir()) == ["p0.png", "p1.png", "p2.png"]
    too_many = run("batch", batchOp="resize", items=[{"path": "x", "out": "y"}] * 501, options={})
    assert too_many["ok"] is False and "500" in too_many["error"]
    assert run("batch", batchOp="watermark", items=items, options={})["ok"] is False


def test_unknown_format_asks_for_imagemagick(tmp_path: Path) -> None:
    heic = tmp_path / "photo.heic"
    heic.write_bytes(b"\x00\x00\x00\x18ftypheic" + b"\x00" * 64)
    got = run("info", path=heic)
    assert got["ok"] is False and got["unsupportedFormat"] is True


def test_missing_file_and_unknown_op(tmp_path: Path) -> None:
    assert run("info", path=tmp_path / "nope.png")["ok"] is False
    assert tool.handle({"op": "explode"}) == {"ok": False, "error": "Unknown image op explode."}


def test_ocr_reads_text_or_names_the_install_row(tmp_path: Path) -> None:
    from PIL import ImageDraw, ImageFont

    image = Image.new("RGB", (900, 200), "white")
    try:
        font = ImageFont.load_default(48)
    except TypeError:
        pytest.skip("this Pillow has no sized default font")
    ImageDraw.Draw(image).text((20, 60), "Invoice 4521", fill="black", font=font)
    src = tmp_path / "scan.png"
    image.save(src)
    got = run("ocr", path=src)
    if not got["ok"]:
        assert got["needsInstall"]["catalogId"] == "Tesseract OCR"
        pytest.skip("no OCR engine on this machine")
    assert "4521" in got["text"].replace(" ", "")


def test_runs_as_a_script_with_json_in_and_out(photo: Path) -> None:
    proc = subprocess.run(
        isolated_argv(SCRIPT, "PIL"),
        input=json.dumps({"op": "info", "path": str(photo)}),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0
    answer = json.loads(proc.stdout.strip().splitlines()[-1])
    assert answer["ok"] is True and answer["width"] == 640
    bad = subprocess.run(
        isolated_argv(SCRIPT, "PIL"),
        input="{not json",
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert json.loads(bad.stdout)["ok"] is False


def test_helper_never_touches_the_network() -> None:
    source = SCRIPT.read_text(encoding="utf-8")
    for word in ("urllib", "requests", "httpx", "socket", "http.client"):
        assert f"import {word}" not in source and f"from {word}" not in source


def test_watermark_in_letters_the_font_has_or_not_at_all(photo: Path, tmp_path: Path, monkeypatch) -> None:
    from PIL import ImageFont

    # With no other font on the PC, empty boxes are never drawn over the owner's photo.
    monkeypatch.setattr(tool, "FONTS", ())
    out = tmp_path / "hindi.png"
    refused = run("watermark", path=photo, text="गोपनीय", out=out)
    assert refused["ok"] is False and "font" in refused["error"] and not out.exists()
    monkeypatch.undo()
    for name in tool.FONTS:
        try:
            font = ImageFont.truetype(name, 20)
        except OSError:
            continue
        if tool._has_letters(font, "गोपनीय"):
            assert run("watermark", path=photo, text="गोपनीय", out=out)["ok"] is True
            return
    # No font with Hindi letters on this machine: the same honest no, and no picture of empty boxes.
    assert run("watermark", path=photo, text="गोपनीय", out=out)["ok"] is False and not out.exists()

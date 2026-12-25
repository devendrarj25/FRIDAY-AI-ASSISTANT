"""FRIDAY · tools/documents/slides-studio · py/slides.py

Makes and edits PowerPoint files (.pptx) with the standard library only. JSON in on stdin ({"op", ...}), one JSON object
out on stdout. An edit opens the file as the set of parts it is and rewrites only the parts it touches: charts,
animations, media and anything unknown are carried over byte for byte. XML with a DTD is refused, and the unpacked size
is capped, so a hostile file cannot expand or read anything. The caller resolves every path; this helper only opens the
files it is given and writes to the one output (or folder) named.
"""

# The fixed XML templates below read better on one line each.
# ruff: noqa: E501

from __future__ import annotations

import hashlib
import json
import posixpath
import re
import struct
import sys
import zipfile
from pathlib import Path
from xml.dom import minidom
from xml.parsers import expat
from xml.sax.saxutils import escape

A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main"
CT = "application/vnd.openxmlformats-officedocument.presentationml."
MAX_PARTS = 20000
MAX_UNPACKED = 1024 * 1024 * 1024
MAX_XML = 40 * 1024 * 1024
MAX_SLIDES = 500
WIDTH, HEIGHT = 12192000, 6858000
HINDI = re.compile("[\u0900-\u097f]")
CONTROL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]")
HINDI_FONT = "Nirmala UI"
IMAGE_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
}


class DeckError(Exception):
    """A reason the owner can read."""


def esc(value: object) -> str:
    return escape(CONTROL.sub("", str(value)), {'"': "&quot;"})


# ------------------------------------------------------------------ XML


def _refuse_dtd(*_args: object) -> None:
    raise DeckError("This file declares its own XML entities, so it was not opened.")


def parse(data: bytes) -> minidom.Document:
    if len(data) > MAX_XML:
        raise DeckError("One part of this file is too big to edit safely.")
    probe = expat.ParserCreate()
    probe.StartDoctypeDeclHandler = _refuse_dtd
    try:
        probe.Parse(data, True)
        return minidom.parseString(data)  # noqa: S318 - the pass above refused any DTD, so there are no entities
    except expat.ExpatError as error:
        raise DeckError(f"This file is damaged ({error}).") from error


def dump(doc: minidom.Document) -> bytes:
    return doc.toxml(encoding="UTF-8", standalone=True)


def kids(node, name: str, ns: str = P) -> list:
    return [n for n in node.childNodes if n.nodeType == n.ELEMENT_NODE and n.localName == name and n.namespaceURI == ns]


def kid(node, *names: str, ns: str = P):
    """The element down a path of child names, or None."""
    for name in names:
        found = kids(node, name, ns) if node is not None else []
        if not found:
            return None
        node = found[0]
    return node


def every(node, name: str, ns: str = P) -> list:
    return list(node.getElementsByTagNameNS(ns, name))


def fragment(doc, xml: str):
    """One element of new XML, with the usual prefixes declared on it."""
    text = f'<x xmlns:a="{A}" xmlns:p="{P}" xmlns:r="{R}">{xml}</x>'
    made = minidom.parseString(text.encode("utf-8")).documentElement.firstChild  # noqa: S318 - our own template
    node = doc.importNode(made, True)
    for prefix, ns in (("a", A), ("p", P), ("r", R)):
        node.setAttribute(f"xmlns:{prefix}", ns)
    return node


def drop(node) -> None:
    node.parentNode.removeChild(node)


# -------------------------------------------------------------- package


class Rel:
    __slots__ = ("id", "type", "target", "external")

    def __init__(self, ident: str, kind: str, target: str, external: bool) -> None:
        self.id, self.type, self.target, self.external = ident, kind, target, external

    @property
    def kind(self) -> str:
        return self.type.rsplit("/", 1)[-1]


class Package:
    """The parts of an Office file, with their relationships and content types."""

    def __init__(self) -> None:
        self.parts: dict[str, bytes] = {}
        self.defaults: dict[str, str] = {}
        self.overrides: dict[str, str] = {}

    @classmethod
    def open(cls, path: str) -> Package:
        self = cls()
        try:
            with zipfile.ZipFile(path) as pack:
                rows = [i for i in pack.infolist() if not i.is_dir()]
                if len(rows) > MAX_PARTS or sum(i.file_size for i in rows) > MAX_UNPACKED:
                    raise DeckError("This file unpacks to more than 1 GB, so it was not opened.")
                if any(i.flag_bits & 1 for i in rows):
                    raise DeckError("This file is locked with a password.")
                for info in rows:
                    with pack.open(info) as source:
                        body = source.read(info.file_size + 1)
                    if len(body) > info.file_size:
                        raise DeckError("This file is damaged.")
                    self.parts[info.filename.lstrip("/")] = body
        except (zipfile.BadZipFile, NotImplementedError, EOFError) as error:
            with open(path, "rb") as source:
                old = source.read(8) == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
            raise DeckError(
                "This is an old .ppt file or one locked with a password. Save it as .pptx without a password first."
                if old
                else "This is not a PowerPoint file (.pptx), or it is damaged."
            ) from error
        types = self.parts.pop("[Content_Types].xml", None)
        if types is None:
            raise DeckError("This is not a PowerPoint file (.pptx).")
        for node in parse(types).documentElement.childNodes:
            if node.nodeType != node.ELEMENT_NODE:
                continue
            if node.localName == "Default":
                self.defaults[node.getAttribute("Extension").lower()] = node.getAttribute("ContentType")
            else:
                self.overrides[node.getAttribute("PartName").lstrip("/")] = node.getAttribute("ContentType")
        return self

    def save(self, path: str) -> None:
        rows = "".join(f'<Default Extension="{esc(k)}" ContentType="{esc(v)}"/>' for k, v in self.defaults.items())
        rows += "".join(
            f'<Override PartName="/{esc(k)}" ContentType="{esc(v)}"/>'
            for k, v in self.overrides.items()
            if k in self.parts
        )
        types = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="{TYPES}">{rows}</Types>'
        stored = {"png", "jpg", "jpeg", "gif", "mp4", "mp3", "m4a", "wmv", "webp"}
        with zipfile.ZipFile(path, "w") as pack:
            for name, body in [("[Content_Types].xml", types.encode("utf-8")), *self.parts.items()]:
                info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                packed = name.rsplit(".", 1)[-1].lower() in stored
                info.compress_type = zipfile.ZIP_STORED if packed else zipfile.ZIP_DEFLATED
                pack.writestr(info, body)

    def type_of(self, name: str) -> str:
        return self.overrides.get(name) or self.defaults.get(
            name.rsplit(".", 1)[-1].lower(), "application/octet-stream"
        )

    def add(self, name: str, body: bytes | str, content_type: str) -> str:
        self.parts[name] = body.encode("utf-8") if isinstance(body, str) else body
        ext = name.rsplit(".", 1)[-1].lower()
        if self.defaults.get(ext) != content_type:
            if ext in IMAGE_TYPES and ext not in self.defaults:
                self.defaults[ext] = content_type
            else:
                self.overrides[name] = content_type
        return name

    @staticmethod
    def rels_name(part: str) -> str:
        folder, _, name = part.rpartition("/")
        return f"{folder}/_rels/{name}.rels" if folder else f"_rels/{name}.rels"

    def rels(self, part: str) -> list[Rel]:
        body = self.parts.get(self.rels_name(part))
        if body is None:
            return []
        base = posixpath.dirname(part)
        out = []
        for node in parse(body).documentElement.childNodes:
            if node.nodeType != node.ELEMENT_NODE:
                continue
            external = node.getAttribute("TargetMode") == "External"
            target = node.getAttribute("Target")
            if not external:
                target = posixpath.normpath(
                    target.lstrip("/") if target.startswith("/") else posixpath.join(base, target)
                )
            out.append(Rel(node.getAttribute("Id"), node.getAttribute("Type"), target, external))
        return out

    def set_rels(self, part: str, rels: list[Rel]) -> None:
        base = posixpath.dirname(part) or "."
        rows = ""
        for rel in rels:
            target = rel.target if rel.external else posixpath.relpath(rel.target, base)
            mode = ' TargetMode="External"' if rel.external else ""
            rows += f'<Relationship Id="{esc(rel.id)}" Type="{esc(rel.type)}" Target="{esc(target)}"{mode}/>'
        xml = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="{PKG_REL}">{rows}</Relationships>'
        self.parts[self.rels_name(part)] = xml.encode("utf-8")
        self.defaults.setdefault("rels", "application/vnd.openxmlformats-package.relationships+xml")

    def relate(self, part: str, kind: str, target: str) -> str:
        rels = self.rels(part)
        used = {rel.id for rel in rels}
        n = len(rels) + 1
        while f"rId{n}" in used:
            n += 1
        rels.append(Rel(f"rId{n}", f"{R}/{kind}", target, False))
        self.set_rels(part, rels)
        return f"rId{n}"

    def target(self, part: str, kind: str) -> str | None:
        return next(
            (r.target for r in self.rels(part) if r.kind == kind and not r.external and r.target in self.parts), None
        )

    def reachable(self) -> set[str]:
        seen: set[str] = set()
        queue = [""]
        while queue:
            part = queue.pop()
            for rel in self.rels(part):
                if not rel.external and rel.target in self.parts and rel.target not in seen:
                    seen.add(rel.target)
                    queue.append(rel.target)
        return seen

    def sweep(self, before: set[str]) -> None:
        """Drops the parts that an edit left without any reference (a removed slide's notes and pictures)."""
        for name in before - self.reachable():
            self.parts.pop(name, None)
            self.parts.pop(self.rels_name(name), None)
            self.overrides.pop(name, None)

    def free(self, like: str) -> str:
        """The next free name in the family of `like`: slide7.xml → slide12.xml."""
        folder, _, name = like.rpartition("/")
        stem, dot, ext = name.partition(".")
        stem = re.sub(r"\d+$", "", stem) or "part"
        pattern = re.compile(re.escape(f"{folder}/{stem}") + r"(\d+)\.")
        taken = [int(m.group(1)) for m in map(pattern.match, self.parts) if m]
        return f"{folder}/{stem}{max(taken, default=0) + 1}{dot}{ext}"


# ----------------------------------------------------------------- deck


class Deck:
    def __init__(self, pack: Package) -> None:
        self.pack = pack
        main = pack.target("", "officeDocument")
        if not main or "presentation" not in pack.type_of(main):
            raise DeckError("This is not a PowerPoint file (.pptx).")
        self.main = main
        self.doc = parse(pack.parts[main])
        self.root = self.doc.documentElement
        self.docs: dict[str, minidom.Document] = {}

    def slides(self) -> list[tuple[object, str]]:
        """`(sldId element, part name)` in the order they are shown."""
        rels = {r.id: r.target for r in self.pack.rels(self.main)}
        listing = kid(self.root, "sldIdLst")
        out = []
        for node in kids(listing, "sldId") if listing is not None else []:
            part = rels.get(node.getAttributeNS(R, "id"), "")
            if part in self.pack.parts:
                out.append((node, part))
        return out

    def open(self, part: str) -> minidom.Document:
        if part not in self.docs:
            self.docs[part] = parse(self.pack.parts[part])
        return self.docs[part]

    def flush(self) -> None:
        for part, doc in self.docs.items():
            if part in self.pack.parts:
                self.pack.parts[part] = dump(doc)
        self.pack.parts[self.main] = dump(self.doc)
        self.docs = {}

    def pick(self, number: object) -> tuple[object, str]:
        slides = self.slides()
        if not isinstance(number, int) or not 1 <= number <= len(slides):
            raise DeckError(f"There is no slide {number}; the deck has {len(slides)}.")
        return slides[number - 1]

    def size(self) -> tuple[int, int]:
        node = kid(self.root, "sldSz")
        return (int(node.getAttribute("cx")), int(node.getAttribute("cy"))) if node is not None else (WIDTH, HEIGHT)

    def sections(self) -> list:
        return every(self.root, "section", P14)

    def list_slide(self, part: str, at: int) -> None:
        """Puts a slide part into the show at position `at` (0 is first)."""
        rid = self.pack.relate(self.main, "slide", part)
        listing = kid(self.root, "sldIdLst")
        if listing is None:
            listing = fragment(self.doc, "<p:sldIdLst/>")
            after = (
                kid(self.root, "handoutMasterIdLst")
                or kid(self.root, "notesMasterIdLst")
                or kid(self.root, "sldMasterIdLst")
            )
            self.root.insertBefore(listing, after.nextSibling if after is not None else self.root.firstChild)
        rows = kids(listing, "sldId")
        ident = max([255, *(int(n.getAttribute("id") or 0) for n in rows)]) + 1
        node = fragment(self.doc, f'<p:sldId id="{ident}" r:id="{rid}"/>')
        listing.insertBefore(node, rows[at] if at < len(rows) else None)
        # A deck with sections names every slide in one of them: the new one joins its neighbour's.
        near = str(rows[min(max(at - 1, 0), len(rows) - 1)].getAttribute("id")) if rows else ""
        for row in every(self.root, "sldId", P14):
            if row.getAttribute("id") == near:
                mate = row.cloneNode(False)
                mate.setAttribute("id", str(ident))
                row.parentNode.insertBefore(mate, row.nextSibling if at > 0 else row)
                break


# ---------------------------------------------------------------- text


def text_of(paragraph) -> str:
    out = ""
    for node in paragraph.childNodes:
        if node.nodeType != node.ELEMENT_NODE or node.namespaceURI != A:
            continue
        if node.localName in ("r", "fld"):
            run = kid(node, "t", ns=A)
            out += "".join(c.data for c in run.childNodes if c.nodeType == c.TEXT_NODE) if run is not None else ""
        elif node.localName == "br":
            out += "\v"
    return out


def body_text(body) -> list[dict]:
    rows = []
    for paragraph in kids(body, "p", A):
        text = text_of(paragraph).replace("\v", " ").strip()
        props = kid(paragraph, "pPr", ns=A)
        level = int(props.getAttribute("lvl") or 0) if props is not None else 0
        if text:
            rows.append({"text": text, "level": level})
    return rows


def place_of(shape) -> tuple[str, str] | None:
    """A shape's placeholder as (type, idx); None when it is an ordinary shape."""
    for name in ("nvSpPr", "nvPicPr", "nvGraphicFramePr"):
        mark = kid(shape, name, "nvPr", "ph")
        if mark is not None:
            return (mark.getAttribute("type") or "obj", mark.getAttribute("idx") or "0")
    return None


SMALL = {"dt", "ftr", "sldNum", "hdr"}


def shape_name(shape) -> str:
    node = kid(shape, "nvSpPr", "cNvPr")
    return node.getAttribute("name") if node is not None else ""


def shapes_of(doc) -> tuple[object, object, list]:
    """The title shape, the main text shape and the other shapes with text of a slide."""
    tree = kid(doc.documentElement, "cSld", "spTree")
    if tree is None:
        raise DeckError("A slide in this file is damaged.")
    shapes = [s for s in every(tree, "sp") if kid(s, "txBody") is not None]
    title = next((s for s in shapes if (place_of(s) or ("",))[0] in ("title", "ctrTitle")), None)
    if title is None:
        # Decks without placeholders (exports from other programs) name their boxes instead.
        title = next((s for s in shapes if place_of(s) is None and re.match(r"title\b", shape_name(s), re.I)), None)
    rest = [s for s in shapes if s is not title and (place_of(s) or ("",))[0] not in SMALL]
    body = next((s for s in rest if (place_of(s) or ("",))[0] in ("body", "obj", "subTitle")), None)
    if body is None and rest:
        body = max(rest, key=lambda s: sum(len(r["text"]) for r in body_text(kid(s, "txBody"))))
    return title, body, [s for s in rest if s is not body]


def plain_bullet(text: str) -> str:
    return re.sub(r"^[\u2022\u25cf\u25aa\u2013-]\s+", "", text)


def set_body(doc, body, lines: list[tuple[str, int]]) -> None:
    """Writes new paragraphs with the look of the old ones: the first of the same level lends its properties."""
    old = kids(body, "p", A)
    looks: dict[int, tuple[object, object]] = {}
    typed = False
    for paragraph in old:
        props = kid(paragraph, "pPr", ns=A)
        level = int(props.getAttribute("lvl") or 0) if props is not None else 0
        run = kid(paragraph, "r", "rPr", ns=A)
        looks.setdefault(level, (props, run if run is not None else kid(paragraph, "endParaRPr", ns=A)))
        typed = typed or bool(re.match(r"\u2022\s", text_of(paragraph)))
    for paragraph in old:
        drop(paragraph)
    for text, level in lines or [("", 0)]:
        paragraph = fragment(doc, "<a:p/>")
        props, run_look = looks.get(level) or looks.get(0) or (None, None)
        if props is not None:
            props = props.cloneNode(True)
        elif level:
            props = fragment(doc, "<a:pPr/>")
        if props is not None:
            if level:
                props.setAttribute("lvl", str(level))
            paragraph.appendChild(props)
        if text:
            # A deck whose bullets are typed characters, not a list, keeps them that way.
            add_run(doc, paragraph, f"\u2022 {text}" if typed else text, run_look)
        body.appendChild(paragraph)


def add_run(doc, paragraph, text: str, look=None) -> None:
    run = fragment(doc, "<a:r><a:rPr/><a:t/></a:r>")
    if look is not None:
        # Schema order inside a run: the properties come first; an end-of-paragraph set becomes a run's own.
        props = run.firstChild
        for name, value in list(look.attributes.items()):
            if not name.startswith("xmlns"):
                props.setAttribute(name, value)
        for child in look.childNodes:
            props.appendChild(child.cloneNode(True))
    kid(run, "t", ns=A).appendChild(doc.createTextNode(CONTROL.sub("", text)))
    hindi_font(doc, run.firstChild, text)
    paragraph.appendChild(run)


def hindi_font(doc, props, text: str) -> None:
    """Names a font that has Devanagari on runs that need one, unless the deck chose its own."""
    if not HINDI.search(text) or kid(props, "cs", ns=A) is not None:
        return
    props.setAttribute("lang", "hi-IN")
    node = fragment(doc, f'<a:cs typeface="{HINDI_FONT}"/>')
    later = next(
        (c for c in props.childNodes if c.localName in ("sym", "hlinkClick", "hlinkMouseOver", "rtl", "extLst")), None
    )
    props.insertBefore(node, later)


def lines_of(bullets: object, where: str) -> list[tuple[str, int]]:
    """Bullets as (text, level); two leading spaces or a tab go one level deeper."""
    if not isinstance(bullets, list):
        raise DeckError(f"{where}: bullets must be a list of lines.")
    out = []
    for raw in bullets:
        text = str(raw).replace("\r", "").rstrip()
        if not text.strip():
            continue
        lead = re.match(r"[ \t]*", text).group(0)
        level = min(4, lead.count("\t") + lead.replace("\t", "").count("  "))
        out.append((plain_bullet(" ".join(text.split())), level))
    return out


# ------------------------------------------------------------- new decks

THEMES = {
    "blue": ("1D4ED8", "0F172A", "FFFFFF", "1E293B"),
    "green": ("047857", "052E2B", "FFFFFF", "1F2937"),
    "purple": ("7C3AED", "1E1B4B", "FFFFFF", "1F2937"),
    "orange": ("C2410C", "292524", "FFFFFF", "292524"),
    "red": ("B91C1C", "2A0E0E", "FFFFFF", "292524"),
    "teal": ("0E7490", "083344", "FFFFFF", "1E293B"),
    "dark": ("38BDF8", "020617", "0F172A", "F1F5F9"),
}
TREE_HEAD = (
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/>'
    '<a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
)
NS = f'xmlns:a="{A}" xmlns:r="{R}" xmlns:p="{P}"'
XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
CLR_MAP = (
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" '
    'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
)


def frame(x: int, y: int, cx: int, cy: int) -> str:
    return f'<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'


def bar(ident: int, x: int, y: int, cx: int, cy: int, colour: str) -> str:
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ident}" name="Accent {ident}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr>'
        f'<p:spPr>{frame(x, y, cx, cy)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="{colour}"/>'
        '</a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
    )


def holder(
    ident: int, name: str, kind: str, box: tuple | None, body: str = "", style: str = "", anchor: str = ""
) -> str:
    """A placeholder shape: `kind` is the ph element's attributes."""
    geometry = f'<p:spPr>{frame(*box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' if box else "<p:spPr/>"
    paras = body or '<a:p><a:endParaRPr lang="en-US"/></a:p>'
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ident}" name="{esc(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph {kind}/></p:nvPr></p:nvSpPr>'
        f"{geometry}<p:txBody><a:bodyPr{anchor}><a:normAutofit/></a:bodyPr><a:lstStyle>{style}</a:lstStyle>{paras}</p:txBody></p:sp>"
    )


def paras_xml(lines: list[tuple[str, int]], size: int = 0) -> str:
    out = ""
    for text, level in lines:
        hindi = bool(HINDI.search(text))
        lvl = f' lvl="{level}"' if level else ""
        sz = f' sz="{size - 200 * level}"' if size else ""
        font = f'<a:cs typeface="{HINDI_FONT}"/>' if hindi else ""
        out += (
            f'<a:p><a:pPr{lvl}/><a:r><a:rPr lang="{"hi-IN" if hindi else "en-US"}"{sz} dirty="0">{font}</a:rPr>'
            f"<a:t>{esc(text)}</a:t></a:r></a:p>"
        )
    return out


def theme_xml(accent: str, deep: str, paper: str, ink: str) -> str:
    shades = [accent, "0891B2", "059669", "D97706", "DB2777", "7C3AED"]
    fonts = f'<a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="{HINDI_FONT}"/><a:font script="Deva" typeface="{HINDI_FONT}"/>'
    fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
    line = "".join(f'<a:ln w="{w}">{fill}</a:ln>' for w in (6350, 12700, 19050))
    accents = "".join(f'<a:accent{n}><a:srgbClr val="{c}"/></a:accent{n}>' for n, c in enumerate(shades, 1))
    return (
        f'{XML}<a:theme xmlns:a="{A}" name="FRIDAY"><a:themeElements><a:clrScheme name="FRIDAY">'
        f'<a:dk1><a:srgbClr val="{ink}"/></a:dk1><a:lt1><a:srgbClr val="{paper}"/></a:lt1><a:dk2><a:srgbClr val="{deep}"/></a:dk2>'
        f'<a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>{accents}<a:hlink><a:srgbClr val="{accent}"/></a:hlink>'
        f'<a:folHlink><a:srgbClr val="64748B"/></a:folHlink></a:clrScheme><a:fontScheme name="FRIDAY"><a:majorFont>{fonts}</a:majorFont>'
        f'<a:minorFont>{fonts}</a:minorFont></a:fontScheme><a:fmtScheme name="FRIDAY"><a:fillStyleLst>{fill * 3}</a:fillStyleLst>'
        f"<a:lnStyleLst>{line}</a:lnStyleLst><a:effectStyleLst>{'<a:effectStyle><a:effectLst/></a:effectStyle>' * 3}</a:effectStyleLst>"
        f"<a:bgFillStyleLst>{fill * 3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"
    )


def level_styles(sizes: list[int]) -> str:
    out = ""
    for n, size in enumerate(sizes, 1):
        left = 342900 + 400050 * (n - 1)
        out += (
            f'<a:lvl{n}pPr marL="{left}" indent="-342900" algn="l" rtl="0"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="900"/></a:spcBef>'
            f'<a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="{"•" if n % 2 else "–"}"/>'
            f'<a:defRPr sz="{size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl{n}pPr>'
        )
    return out


TITLE_BOX = (609600, 365125, 10972800, 1005840)
BODY_BOX = (609600, 1600200, 10972800, 4525963)
HALF_BOX = (609600, 1600200, 5257800, 4525963)
PICTURE_BOX = (6172200, 1600200, 5410200, 4525963)


def new_deck(theme: str) -> Package:
    accent, deep, paper, ink = THEMES.get(theme) or (theme.lstrip("#").upper(), "0F172A", "FFFFFF", "1E293B")
    pack = Package()
    pack.defaults = {"rels": "application/vnd.openxmlformats-package.relationships+xml", "xml": "application/xml"}
    title_style = (
        '<a:lvl1pPr algn="l" rtl="0"><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr>'
    )
    number = holder(
        20,
        "Slide Number",
        'type="sldNum" sz="quarter" idx="12"',
        (10058400, 6356350, 1524000, 365125),
        '<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld></a:p>',
        '<a:lvl1pPr algn="r"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:alpha val="60000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>',
    )
    master = (
        f'{XML}<p:sldMaster {NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>{TREE_HEAD}'
        + holder(2, "Title", 'type="title"', TITLE_BOX, paras_xml([("Title", 0)]), "", ' anchor="ctr"')
        + holder(3, "Text", 'type="body" idx="1"', BODY_BOX, paras_xml([("Text", 0)]))
        + number
        + f'</p:spTree></p:cSld>{CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/>'
        f'<p:sldLayoutId id="2147483651" r:id="rId3"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>{title_style}</p:titleStyle><p:bodyStyle>{level_styles([2400, 2000, 1800, 1600, 1600])}</p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>'
    )
    pack.add("ppt/slideMasters/slideMaster1.xml", master, f"{CT}slideMaster+xml")
    white = '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'
    layouts = [
        (
            'type="title"',
            "Title Slide",
            '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>',
            bar(7, 914400, 3657600, 1828800, 57150, "accent1")
            + holder(
                2,
                "Title",
                'type="ctrTitle"',
                (914400, 1524000, 10363200, 1981200),
                "",
                f'<a:lvl1pPr algn="l"><a:defRPr sz="4800" b="1">{white}</a:defRPr></a:lvl1pPr>',
                ' anchor="b"',
            )
            + holder(
                3,
                "Subtitle",
                'type="subTitle" idx="1"',
                (914400, 3886200, 10363200, 1371600),
                "",
                f'<a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="2200">{white}</a:defRPr></a:lvl1pPr>',
            ),
        ),
        (
            'type="obj"',
            "Title and Content",
            "",
            bar(7, 0, 0, 152400, HEIGHT, "accent1")
            + holder(2, "Title", 'type="title"', None)
            + holder(3, "Content", 'idx="1"', None)
            + number,
        ),
        (
            'type="twoObj"',
            "Content and Picture",
            "",
            bar(7, 0, 0, 152400, HEIGHT, "accent1")
            + holder(2, "Title", 'type="title"', None)
            + holder(3, "Content", 'sz="half" idx="1"', HALF_BOX)
            + number,
        ),
    ]
    for n, (kind, name, back, shapes) in enumerate(layouts, 1):
        part = f"ppt/slideLayouts/slideLayout{n}.xml"
        pack.add(
            part,
            f'{XML}<p:sldLayout {NS} {kind} preserve="1"><p:cSld name="{name}">{back}<p:spTree>{TREE_HEAD}{shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>',
            f"{CT}slideLayout+xml",
        )
        pack.relate("ppt/slideMasters/slideMaster1.xml", "slideLayout", part)
        pack.relate(part, "slideMaster", "ppt/slideMasters/slideMaster1.xml")
    pack.add(
        "ppt/theme/theme1.xml",
        theme_xml(accent, deep, paper, ink),
        "application/vnd.openxmlformats-officedocument.theme+xml",
    )
    pack.relate("ppt/slideMasters/slideMaster1.xml", "theme", "ppt/theme/theme1.xml")
    pack.add(
        "ppt/presentation.xml",
        f'{XML}<p:presentation {NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
        f'<p:sldIdLst/><p:sldSz cx="{WIDTH}" cy="{HEIGHT}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
        f"{CT}presentation.main+xml",
    )
    pack.relate("ppt/presentation.xml", "slideMaster", "ppt/slideMasters/slideMaster1.xml")
    pack.relate("ppt/presentation.xml", "theme", "ppt/theme/theme1.xml")
    pack.relate("", "officeDocument", "ppt/presentation.xml")
    return pack


def slide_xml(shapes: str) -> str:
    return f"{XML}<p:sld {NS}><p:cSld><p:spTree>{TREE_HEAD}{shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"


def picture_size(data: bytes) -> tuple[str, int, int]:
    """Kind, width and height of a PNG, JPEG or GIF, from its header."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) > 24:
        width, height = struct.unpack(">II", data[16:24])
        return "png", width, height
    if data[:6] in (b"GIF87a", b"GIF89a"):
        width, height = struct.unpack("<HH", data[6:10])
        return "gif", width, height
    if data[:2] == b"\xff\xd8":
        at = 2
        while at + 9 < len(data) and data[at] == 0xFF:
            mark = data[at + 1]
            if 0xC0 <= mark <= 0xCF and mark not in (0xC4, 0xC8, 0xCC):
                height, width = struct.unpack(">HH", data[at + 5 : at + 9])
                return "jpeg", width, height
            at += 2 + struct.unpack(">H", data[at + 2 : at + 4])[0]
    raise DeckError("A picture must be a PNG, JPG or GIF file.")


def add_picture(deck: Deck, part: str, file: str, number: int) -> str:
    data = Path(file).read_bytes()
    try:
        ext, width, height = picture_size(data)
    except struct.error as error:
        raise DeckError("A picture could not be read.") from error
    if not width or not height:
        raise DeckError("A picture could not be read.")
    media = next((n for n, b in deck.pack.parts.items() if n.startswith("ppt/media/") and b == data), None)
    if media is None:
        media = deck.pack.add(deck.pack.free(f"ppt/media/image1.{ext}"), data, IMAGE_TYPES[ext])
    rid = deck.pack.relate(part, "image", media)
    x, y, cx, cy = PICTURE_BOX
    scale = min(cx / width, cy / height)
    w, h = int(width * scale), int(height * scale)
    return (
        f'<p:pic><p:nvPicPr><p:cNvPr id="{number}" name="Picture {number}" descr="{esc(Path(file).stem)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>'
        f'<p:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        f'<p:spPr>{frame(x + (cx - w) // 2, y + (cy - h) // 2, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    )


def height_of(lines: list[tuple[str, int]], size: int, width: int) -> float:
    """About how many points tall the lines are at a font size (width in points)."""
    total = 0.0
    for text, level in lines:
        # Devanagari letters carry marks that take no width of their own.
        letters = sum(1 for c in text if not 0x093A <= ord(c) <= 0x094D or c == "\u093d")
        room = max(10, (width - 32 * (level + 1)) / (size * 0.52))
        total += (int(letters / room) + 1) * size * 1.2 + 9
    return total


def fit(lines: list[tuple[str, int]], half: bool) -> int:
    width = (HALF_BOX if half else BODY_BOX)[2] / 12700
    for size in (24, 20, 18, 16):
        if height_of(lines, size, width) <= BODY_BOX[3] / 12700:
            return size
    return 0


def pages_of(lines: list[tuple[str, int]], half: bool) -> list[list[tuple[str, int]]]:
    """The bullets of one slide, on as many slides as they need to stay readable."""
    if fit(lines, half) or len(lines) < 2:
        return [lines]
    # A point and its sub-points stay together where that is possible.
    middle = len(lines) // 2
    cuts = [i for i in range(1, len(lines)) if lines[i][1] == 0] or list(range(1, len(lines)))
    cut = min(cuts, key=lambda i: abs(i - middle))
    return pages_of(lines[:cut], half) + pages_of(lines[cut:], half)


def op_make(job: dict) -> dict:
    slides = job.get("slides")
    if not isinstance(slides, list) or not slides:
        raise DeckError("A deck needs at least one slide.")
    pack = new_deck(str(job.get("theme") or "blue"))
    deck = Deck(pack)
    layout = "ppt/slideLayouts/slideLayout{}.xml".format
    split = 0

    def add(kind: int, shapes, notes: str) -> None:
        if len(deck.slides()) >= MAX_SLIDES:
            raise DeckError(f"More than {MAX_SLIDES} slides.")
        part = pack.add(pack.free("ppt/slides/slide1.xml"), slide_xml(""), f"{CT}slide+xml")
        pack.relate(part, "slideLayout", layout(kind))
        pack.parts[part] = slide_xml(shapes(part)).encode("utf-8")
        deck.list_slide(part, len(deck.slides()))
        if notes:
            write_notes(deck, part, notes)

    title = " ".join(str(job.get("title") or "").split())
    if title:
        under = " ".join(str(job.get("subtitle") or "").split())
        add(
            1,
            lambda _part: (
                holder(2, "Title", 'type="ctrTitle"', None, paras_xml([(title, 0)]))
                + holder(3, "Subtitle", 'type="subTitle" idx="1"', None, paras_xml([(under, 0)]) if under else "")
            ),
            "",
        )
    for number, slide in enumerate(slides, 1):
        if not isinstance(slide, dict):
            raise DeckError(f"Slide {number} is not an object with a title and bullets.")
        head = " ".join(str(slide.get("title") or "").split())
        lines = lines_of(slide.get("bullets") or [], f"Slide {number}")
        image = str(slide.get("image") or "")
        if not head and not lines and not image:
            raise DeckError(f"Slide {number} is empty.")
        pages = pages_of(lines, bool(image))
        split += len(pages) - 1
        for n, page in enumerate(pages, 1):
            name = f"{head} ({n})" if len(pages) > 1 and head else head
            size = fit(page, bool(image))
            body = paras_xml(page, size * 100 if size and size != 24 else (0 if size else 1600))

            def shapes(part: str, name=name, body=body, image=image, first=n == 1) -> str:
                out = holder(2, "Title", 'type="title"', None, paras_xml([(name, 0)]) if name else "")
                out += holder(3, "Content", 'sz="half" idx="1"' if image else 'idx="1"', None, body)
                if image and first:
                    out += add_picture(deck, part, image, 4)
                return out + (
                    '<p:sp><p:nvSpPr><p:cNvPr id="5" name="Slide Number"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr/>'
                    '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld></a:p></p:txBody></p:sp>'
                )

            add(3 if image else 2, shapes, str(slide.get("notes") or "") if n == 1 else "")
    pack.add(
        "docProps/core.xml",
        f'{XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{esc(title)}</dc:title></cp:coreProperties>',
        "application/vnd.openxmlformats-package.core-properties+xml",
    )
    rels = pack.rels("")
    rels.append(
        Rel(
            "rId2",
            "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
            "docProps/core.xml",
            False,
        )
    )
    pack.set_rels("", rels)
    deck.flush()
    pack.save(job["out"])
    return {"slides": len(deck.slides()), "split": split}


# --------------------------------------------------------------- notes


def notes_shape(doc):
    return next(
        (s for s in every(doc, "sp") if (place_of(s) or ("",))[0] == "body" and kid(s, "txBody") is not None), None
    )


def notes_text(deck: Deck, part: str) -> str:
    notes = deck.pack.target(part, "notesSlide")
    if not notes:
        return ""
    shape = notes_shape(deck.open(notes))
    if shape is None:
        return ""
    return "\n".join(text_of(p).replace("\v", "\n") for p in kids(kid(shape, "txBody"), "p", A)).strip()


def notes_master(deck: Deck) -> str:
    found = deck.pack.target(deck.main, "notesMaster")
    if found:
        return found
    pack = deck.pack
    part = pack.add(
        "ppt/notesMasters/notesMaster1.xml",
        f'{XML}<p:notesMaster {NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>{TREE_HEAD}'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr>'
        f'<p:spPr>{frame(685800, 1143000, 5486400, 3086100)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>'
        + holder(3, "Notes", 'type="body" sz="quarter" idx="3"', (685800, 4400550, 5486400, 3600450))
        + f'</p:spTree></p:cSld>{CLR_MAP}<p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>',
        f"{CT}notesMaster+xml",
    )
    theme = pack.add(
        pack.free("ppt/theme/theme1.xml"),
        theme_xml(*THEMES["blue"]),
        "application/vnd.openxmlformats-officedocument.theme+xml",
    )
    pack.relate(part, "theme", theme)
    rid = pack.relate(deck.main, "notesMaster", part)
    node = fragment(deck.doc, f'<p:notesMasterIdLst><p:notesMasterId r:id="{rid}"/></p:notesMasterIdLst>')
    masters = kid(deck.root, "sldMasterIdLst")
    deck.root.insertBefore(node, masters.nextSibling if masters is not None else deck.root.firstChild)
    return part


def write_notes(deck: Deck, part: str, text: str) -> None:
    lines = [(line.strip(), 0) for line in str(text).replace("\r", "").split("\n")]
    pack = deck.pack
    notes = pack.target(part, "notesSlide")
    if notes:
        doc = deck.open(notes)
        shape = notes_shape(doc)
        if shape is None:
            tree = kid(doc.documentElement, "cSld", "spTree")
            shape = tree.appendChild(fragment(doc, holder(next_id(tree), "Notes", 'type="body" idx="1"', None)))
        set_body(doc, kid(shape, "txBody"), lines)
        return
    if not text.strip():
        return
    master = notes_master(deck)
    body = "".join(paras_xml([line]) if line[0] else '<a:p><a:endParaRPr lang="en-US"/></a:p>' for line in lines)
    notes = pack.add(
        pack.free("ppt/notesSlides/notesSlide1.xml"),
        f"{XML}<p:notes {NS}><p:cSld><p:spTree>{TREE_HEAD}"
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>'
        + holder(3, "Notes", 'type="body" idx="1"', None, body)
        + "</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>",
        f"{CT}notesSlide+xml",
    )
    pack.relate(notes, "notesMaster", master)
    pack.relate(notes, "slide", part)
    pack.relate(part, "notesSlide", notes)


# --------------------------------------------------------------- reading


def next_id(tree) -> int:
    ids = [int(n.getAttribute("id") or 0) for n in every(tree, "cNvPr")]
    return max([1, *ids]) + 1


def tables_of(doc) -> list[list[list[str]]]:
    return [
        [
            [
                " ".join(text_of(p).replace("\v", " ") for p in every(cell, "p", A)).strip()
                for cell in kids(row, "tc", A)
            ]
            for row in kids(table, "tr", A)
        ]
        for table in every(doc, "tbl", A)
    ]


def op_read(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    out = []
    for number, (_node, part) in enumerate(deck.slides(), 1):
        doc = deck.open(part)
        title, body, others = shapes_of(doc)
        row: dict = {
            "number": number,
            "title": " ".join(r["text"] for r in body_text(kid(title, "txBody"))) if title is not None else "",
            "bullets": ["  " * r["level"] + plain_bullet(r["text"]) for r in body_text(kid(body, "txBody"))]
            if body is not None
            else [],
        }
        more = [r["text"] for shape in others for r in body_text(kid(shape, "txBody"))]
        if more:
            row["otherText"] = more
        tables = tables_of(doc)
        if tables:
            row["tables"] = tables
        pictures = sum(1 for r in deck.pack.rels(part) if r.kind == "image")
        if pictures:
            row["pictures"] = pictures
        if any(r.kind == "chart" for r in deck.pack.rels(part)):
            row["charts"] = sum(1 for r in deck.pack.rels(part) if r.kind == "chart")
        notes = notes_text(deck, part)
        if notes:
            row["notes"] = notes
        if doc.documentElement.getAttribute("show") in ("0", "false"):
            row["hidden"] = True
        out.append(row)
    width, height = deck.size()
    return {"slides": out, "count": len(out), "shape": f"{round(width / height, 2)}:1"}


# --------------------------------------------------------------- editing


def finish(deck: Deck, job: dict, extra: dict) -> dict:
    deck.flush()
    deck.pack.save(job["out"])
    return {"count": len(deck.slides()), **extra}


def op_edit(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    _node, part = deck.pick(job.get("slide"))
    doc = deck.open(part)
    title, body, _others = shapes_of(doc)
    tree = kid(doc.documentElement, "cSld", "spTree")
    width, height = deck.size()
    changed = []
    if job.get("title") is not None:
        if title is None:
            box = (width // 20, height // 19, width * 9 // 10, height // 7)
            title = tree.appendChild(fragment(doc, holder(next_id(tree), "Title", 'type="title"', box)))
        set_body(doc, kid(title, "txBody"), [(" ".join(str(job["title"]).split()), 0)])
        changed.append("title")
    if job.get("bullets") is not None:
        lines = lines_of(job["bullets"], "The slide")
        if body is None:
            box = (width // 20, height * 23 // 100, width * 9 // 10, height * 66 // 100)
            body = tree.appendChild(fragment(doc, holder(next_id(tree), "Content", 'idx="1"', box)))
        set_body(doc, kid(body, "txBody"), lines)
        changed.append("bullets")
    return finish(deck, job, {"slide": job["slide"], "changed": changed})


def layout_for(deck: Deck, near: str | None) -> tuple[str, bool]:
    """A layout with a title and a text place: the neighbour's own if it has both, else its master's best. Else any."""
    pack = deck.pack

    def rank(layout: str) -> int:
        doc = deck.open(layout)
        marks = [m for s in every(doc, "sp") if (m := place_of(s))]
        kinds = {kind for kind, _idx in marks}
        texts = sum(1 for kind, idx in marks if kind in ("obj", "body") and idx == "1")
        return (2 if "title" in kinds else 0) + (2 if texts else 0) + (1 if len(marks) <= 6 else 0)

    own = pack.target(near, "slideLayout") if near else None
    if own and rank(own) >= 4:
        return own, True
    master = pack.target(own, "slideMaster") if own else pack.target(deck.main, "slideMaster")
    options = (
        [r.target for r in pack.rels(master) if r.kind == "slideLayout" and r.target in pack.parts] if master else []
    )
    if own and own not in options:
        options.append(own)
    if not options:
        raise DeckError("This deck has no slide layout, so a slide cannot be added.")
    best = max(options, key=rank)
    return best, rank(best) >= 4


def op_add(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    slides = deck.slides()
    if len(slides) >= MAX_SLIDES:
        raise DeckError(f"The deck already has {len(slides)} slides.")
    after = job.get("after")
    at = len(slides) if after is None else int(after)
    if not 0 <= at <= len(slides):
        raise DeckError(f"There is no slide {after}; the deck has {len(slides)}.")
    near = slides[max(0, at - 1)][1] if slides else None
    layout, holders = layout_for(deck, near)
    width, height = deck.size()
    head = " ".join(str(job.get("title") or "").split())
    lines = lines_of(job.get("bullets") or [], "The slide")
    if not head and not lines:
        raise DeckError("Give the new slide a title or bullets.")
    boxes = (
        (None, None)
        if holders
        else (
            (width // 20, height // 19, width * 9 // 10, height // 7),
            (width // 20, height * 23 // 100, width * 9 // 10, height * 66 // 100),
        )
    )
    shapes = holder(
        2, "Title", 'type="title"', boxes[0], paras_xml([(head, 0)], 0 if holders else 3600) if head else ""
    )
    shapes += holder(3, "Content", 'idx="1"', boxes[1], paras_xml(lines, 0 if holders else 2400))
    part = deck.pack.add(deck.pack.free("ppt/slides/slide1.xml"), slide_xml(shapes), f"{CT}slide+xml")
    deck.pack.relate(part, "slideLayout", layout)
    deck.list_slide(part, at)
    if job.get("notes"):
        write_notes(deck, part, str(job["notes"]))
    return finish(deck, job, {"slide": at + 1})


def unlink(deck: Deck, part: str) -> None:
    """Links to a slide that goes away are taken out of the slides that stay."""
    for _node, other in deck.slides():
        if other == part:
            continue
        rels = deck.pack.rels(other)
        gone = {r.id for r in rels if not r.external and r.target == part}
        if not gone:
            continue
        doc = deck.open(other)
        for name in ("hlinkClick", "hlinkHover", "hlinkMouseOver"):
            for link in every(doc, name, A):
                if link.getAttributeNS(R, "id") in gone:
                    drop(link)
        deck.pack.set_rels(other, [r for r in rels if r.id not in gone])


def op_remove(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    slides = deck.slides()
    numbers = sorted({int(n) for n in job.get("slides") or []})
    if not numbers:
        raise DeckError("Say which slide.")
    picked = [deck.pick(n) for n in numbers]
    if len(picked) == len(slides):
        raise DeckError("That would leave no slide. Delete the file instead.")
    before = deck.pack.reachable()
    titles = []
    for node, part in picked:
        title, _body, _others = shapes_of(deck.open(part))
        titles.append(" ".join(r["text"] for r in body_text(kid(title, "txBody"))) if title is not None else "")
        unlink(deck, part)
        ident, rid = node.getAttribute("id"), node.getAttributeNS(R, "id")
        drop(node)
        for row in every(deck.root, "sldId", P14):
            if row.getAttribute("id") == ident:
                drop(row)
        for row in every(deck.root, "sld"):  # custom shows name slides by relationship
            if row.getAttributeNS(R, "id") == rid:
                drop(row)
        deck.pack.set_rels(deck.main, [r for r in deck.pack.rels(deck.main) if r.id != rid])
        deck.docs.pop(part, None)
    deck.flush()
    deck.pack.sweep(before)
    deck.pack.save(job["out"])
    return {
        "count": len(slides) - len(picked),
        "removed": [{"slide": n, "title": t} for n, t in zip(numbers, titles, strict=True)],
    }


def op_reorder(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    slides = deck.slides()
    total = len(slides)
    if job.get("order"):
        order = [int(n) for n in job["order"]]
        if len(set(order)) != len(order) or any(not 1 <= n <= total for n in order):
            raise DeckError(f"The order names each slide once, from 1 to {total}.")
        # Slides that are not named follow in the order they had.
        order += [n for n in range(1, total + 1) if n not in order]
    else:
        move, to = job.get("slide"), job.get("to")
        deck.pick(move)
        if not isinstance(to, int) or not 1 <= to <= total:
            raise DeckError(f"The new place is from 1 to {total}.")
        order = [n for n in range(1, total + 1) if n != move]
        order.insert(to - 1, move)
    if order == list(range(1, total + 1)):
        raise DeckError("The slides are already in that order.")
    listing = kid(deck.root, "sldIdLst")
    nodes = [slides[n - 1][0] for n in order]
    for node in nodes:
        listing.removeChild(node)
    for node in nodes:
        listing.appendChild(node)
    # Sections stay when each still holds slides that follow one another; otherwise the grouping no longer means anything.
    ids = [node.getAttribute("id") for node in nodes]
    dropped = False
    sections = deck.sections()
    if sections:
        groups = [[row.getAttribute("id") for row in every(s, "sldId", P14)] for s in sections]
        flat = [i for group in groups for i in sorted(group, key=lambda i: ids.index(i) if i in ids else 0)]
        if flat == ids:
            for section in sections:
                rows = sorted(every(section, "sldId", P14), key=lambda row: ids.index(row.getAttribute("id")))
                for row in rows:
                    row.parentNode.appendChild(row)
        else:
            dropped = True
            listing14 = sections[0].parentNode
            holder_node = listing14.parentNode
            drop(holder_node if holder_node.localName == "ext" else listing14)
    return finish(deck, job, {"order": order, **({"sectionsRemoved": True} if dropped else {})})


def replace_in(paragraph, pattern: re.Pattern, new: str, doc) -> int:
    """Replaces in one paragraph even when the words are split over several runs; the first run's look is kept."""
    runs = []
    for run in kids(paragraph, "r", A) + kids(paragraph, "fld", A):
        node = kid(run, "t", ns=A)
        if node is not None and run.localName == "r":
            runs.append((run, node, "".join(c.data for c in node.childNodes if c.nodeType == c.TEXT_NODE)))
    whole = "".join(text for _r, _n, text in runs)
    hits = list(pattern.finditer(whole))
    if not hits:
        return 0
    starts = []
    at = 0
    for _run, _node, text in runs:
        starts.append(at)
        at += len(text)
    texts = [text for _r, _n, text in runs]
    for hit in reversed(hits):
        first = max(i for i, s in enumerate(starts) if s <= hit.start() and (texts[i] or i == 0))
        for i in range(len(runs) - 1, -1, -1):
            begin = max(hit.start(), starts[i]) - starts[i]
            size = len(runs[i][2])
            end = min(hit.end(), starts[i] + size) - starts[i]
            if begin < end:
                texts[i] = texts[i][:begin] + (new if i == first else "") + texts[i][end:]
    for (run, node, old), text in zip(runs, texts, strict=True):
        if text == old:
            continue
        if not text:
            drop(run)
            continue
        for child in list(node.childNodes):
            node.removeChild(child)
        node.appendChild(doc.createTextNode(CONTROL.sub("", text)))
        props = kid(run, "rPr", ns=A)
        if HINDI.search(text):
            if props is None:
                props = run.insertBefore(fragment(doc, "<a:rPr/>"), run.firstChild)
            hindi_font(doc, props, text)
    return len(hits)


def op_replace(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    find = str(job.get("find") or "")
    if not find:
        raise DeckError("Say which text to replace.")
    new = str(job.get("replace") or "")
    pattern = re.compile(re.escape(find), 0 if job.get("matchCase") else re.IGNORECASE)
    where = {}
    for number, (_node, part) in enumerate(deck.slides(), 1):
        count = 0
        notes = deck.pack.target(part, "notesSlide") if job.get("notes", True) else None
        for name in [part, *([notes] if notes else [])]:
            doc = deck.open(name)
            for paragraph in every(doc, "p", A):
                count += replace_in(paragraph, pattern, new, doc)
        if count:
            where[number] = count
    total = sum(where.values())
    if not total:
        raise DeckError(f'"{find}" is not in this deck.')
    return finish(deck, job, {"replaced": total, "slides": [{"slide": n, "times": c} for n, c in where.items()]})


def op_notes(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    _node, part = deck.pick(job.get("slide"))
    had = notes_text(deck, part)
    text = str(job.get("text") or "")
    if job.get("append") and had:
        text = f"{had}\n{text}"
    write_notes(deck, part, text)
    return finish(deck, job, {"slide": job["slide"], "had": bool(had)})


def op_merge(job: dict) -> dict:
    paths = job.get("paths") or []
    deck = Deck(Package.open(paths[0]))
    pack = deck.pack
    media = {hashlib.sha256(b).digest(): n for n, b in pack.parts.items() if n.startswith("ppt/media/")}
    counts = [len(deck.slides())]
    notes: list[str] = []
    for path in paths[1:]:
        other = Deck(Package.open(path))
        source = other.pack
        rows = other.slides()
        if len(deck.slides()) + len(rows) > MAX_SLIDES:
            raise DeckError(f"Together that is more than {MAX_SLIDES} slides.")
        if other.size() != deck.size() and "size" not in notes:
            notes.append("size")
        showing = {part for _n, part in rows}
        done: dict[str, str] = {}
        master_of_notes = notes_master(deck) if any(source.target(p, "notesSlide") for p in showing) else None

        def copy(name: str, source=source, done=done, showing=showing, notes_target=master_of_notes) -> str:
            """One part and all it needs, under free names; a picture both decks have is shared."""
            if name in done:
                return done[name]
            body = source.parts[name]
            kind = source.type_of(name)
            if notes_target and kind == f"{CT}notesMaster+xml":
                done[name] = notes_target
                return notes_target
            if name.startswith("ppt/media/"):
                digest = hashlib.sha256(body).digest()
                if digest not in media:
                    media[digest] = pack.add(pack.free(name), body, kind)
                done[name] = media[digest]
                return media[digest]
            fresh = pack.add(pack.free(name), body, kind)
            done[name] = fresh
            rels = []
            for rel in source.rels(name):
                if rel.external:
                    rels.append(rel)
                    continue
                if rel.target not in source.parts:
                    continue
                if rel.kind == "comments" or "comment" in rel.kind.lower():
                    if "comments" not in notes:
                        notes.append("comments")
                    continue
                rels.append(Rel(rel.id, rel.type, copy(rel.target), False))
            pack.set_rels(fresh, rels)
            return fresh

        for _node, part in rows:
            fresh = copy(part)
            deck.list_slide(fresh, len(deck.slides()))
        for name in [done[n] for n in done if source.type_of(n) == f"{CT}slideMaster+xml"]:
            register_master(deck, name)
        counts.append(len(rows))
    return finish(deck, job, {"from": counts, "notes": notes})


def register_master(deck: Deck, part: str) -> None:
    """Lists a copied master, with numbers no other master or layout of the deck has."""
    pack = deck.pack
    listing = kid(deck.root, "sldMasterIdLst")
    used = [int(n.getAttribute("id") or 0) for n in kids(listing, "sldMasterId")]
    masters = [r.target for r in pack.rels(deck.main) if r.kind == "slideMaster" and r.target != part]
    for name in masters:
        used += [int(n.getAttribute("id") or 0) for n in every(deck.open(name), "sldLayoutId")]
    free = max([2147483647, *used]) + 1
    rid = pack.relate(deck.main, "slideMaster", part)
    listing.appendChild(fragment(deck.doc, f'<p:sldMasterId id="{free}" r:id="{rid}"/>'))
    for node in every(deck.open(part), "sldLayoutId"):
        free += 1
        node.setAttribute("id", str(free))


def op_images(job: dict) -> dict:
    deck = Deck(Package.open(job["path"]))
    folder = Path(job["folder"])
    pack = deck.pack
    out = []
    seen: dict[str, dict] = {}
    for number, (_node, part) in enumerate(deck.slides(), 1):
        n = 0
        for rel in pack.rels(part):
            if rel.kind != "image" or rel.external or rel.target not in pack.parts:
                continue
            if rel.target in seen:
                if number not in seen[rel.target]["slides"]:
                    seen[rel.target]["slides"].append(number)
                continue
            n += 1
            ext = re.sub(r"[^a-z0-9]", "", rel.target.rsplit(".", 1)[-1].lower())[:5] or "bin"
            body = pack.parts[rel.target]
            row = {"file": f"slide-{number:02d}-{n}.{ext}", "slides": [number], "bytes": len(body)}
            seen[rel.target] = row
            out.append((row, body))
    rows = [row for row, _body in out]
    if job.get("write"):
        folder.mkdir(parents=True, exist_ok=True)
        for row, body in out:
            with open(folder / row["file"], "wb" if job.get("overwrite") else "xb") as target:
                target.write(body)
    return {"images": rows, "count": len(rows), "slides": len(deck.slides())}


OPS = {
    "make": op_make,
    "read": op_read,
    "edit": op_edit,
    "add": op_add,
    "remove": op_remove,
    "reorder": op_reorder,
    "replace": op_replace,
    "notes": op_notes,
    "merge": op_merge,
    "images": op_images,
}


def run(job: dict) -> dict:
    op = OPS.get(str(job.get("op") or ""))
    if op is None:
        return {"ok": False, "error": "Unknown operation."}
    try:
        return {"ok": True, **op(job)}
    except DeckError as error:
        return {"ok": False, "error": str(error)}
    except FileExistsError as error:
        return {
            "ok": False,
            "exists": True,
            "error": f"{Path(str(error.filename)).name} already exists. Say overwrite, or give another folder.",
        }
    except RecursionError:
        return {"ok": False, "error": "This file is nested too deeply to read."}
    except (OSError, ValueError, KeyError) as error:
        return {"ok": False, "error": f"The file could not be handled: {error}"}


def main() -> None:
    try:
        job = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        job = {}
    sys.stdout.write(json.dumps(run(job if isinstance(job, dict) else {}), ensure_ascii=True))


if __name__ == "__main__":
    main()

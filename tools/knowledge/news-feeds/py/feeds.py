"""FRIDAY · tools/knowledge/news-feeds · py/feeds.py

Feed parsing for the News & Feeds toolkit, with the standard library only:
- "parse": RSS 2.0, Atom and RSS 1.0 (RDF) into one item shape (title, link, guid, published, summary as plain text).
- "opml_parse": the feed list of an OPML file.
- "opml_build": an OPML file from a feed list.
A document with a DOCTYPE or an ENTITY declaration is refused before parsing, so no entity is ever expanded.
JSON in on stdin, JSON out on stdout (ASCII-escaped, so any console code page reads it).
"""

from __future__ import annotations

import html
import json
import re
import sys
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from xml.sax.saxutils import escape, quoteattr

MAX_XML = 8 * 1024 * 1024
MAX_ITEMS = 200
ATOM = "{http://www.w3.org/2005/Atom}"
RSS1 = "{http://purl.org/rss/1.0/}"
RDF = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
DC = "{http://purl.org/dc/elements/1.1/}"
CONTENT = "{http://purl.org/rss/1.0/modules/content/}"
TAG = re.compile(r"<[^>]+>")
SPACE = re.compile(r"\s+")


class Refused(ValueError):
    pass


def is_web_page(upper: str) -> bool:
    """Is the first real tag <!DOCTYPE HTML> or <HTML>? The XML line and comments before it are stepped over."""
    at = 0
    while True:
        at = upper.find("<", at)
        if at < 0:
            return False
        for start, end in (("<?", "?>"), ("<!--", "-->")):
            if upper.startswith(start, at):
                at = upper.find(end, at)
                break
        else:
            return re.match(r"<!DOCTYPE\s+HTML\b|<HTML\b", upper[at : at + 200]) is not None
        if at < 0:
            return False


def _root(text: str) -> ET.Element:
    if len(text) > MAX_XML:
        raise Refused("The feed is larger than 8 MB.")
    upper = text.upper()
    if is_web_page(upper):
        raise Refused(
            "That address is a web page, not a feed. Look for the site's RSS or Atom link and give that address."
        )
    if "<!DOCTYPE" in upper or "<!ENTITY" in upper:
        raise Refused("A feed with a DOCTYPE or ENTITY declaration is refused.")
    try:
        return ET.fromstring(text.lstrip("\ufeff").strip())  # noqa: S314 - DOCTYPE and ENTITY are refused above
    except ET.ParseError as exc:
        raise Refused(f"This is not a well-formed feed: {exc}") from exc


def plain(value: str | None, limit: int = 600) -> str:
    text = html.unescape(TAG.sub(" ", html.unescape(value or "")))
    return SPACE.sub(" ", text).strip()[:limit]


def iso_date(value: str | None) -> str | None:
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        return parsedate_to_datetime(raw).isoformat()
    except (TypeError, ValueError, IndexError):
        return raw


def _text(node: ET.Element | None, *names: str) -> str:
    if node is None:
        return ""
    for name in names:
        child = node.find(name)
        if child is not None and (child.text or "").strip():
            return (child.text or "").strip()
    return ""


def _item(title: str, link: str, guid: str, published: str | None, summary: str) -> dict:
    return {
        "title": plain(title, 300) or "(untitled)",
        "link": link.strip(),
        "guid": (guid or link).strip(),
        "published": iso_date(published),
        "summary": plain(summary),
    }


def parse(text: str) -> dict:
    root = _root(text)
    tag = root.tag
    items: list[dict] = []
    if tag == "rss" or root.find("channel") is not None and tag != f"{RDF}RDF":
        channel = root.find("channel")
        if channel is None:
            raise Refused("The RSS file has no channel.")
        for node in channel.findall("item")[:MAX_ITEMS]:
            guid = _text(node, "guid")
            items.append(
                _item(
                    _text(node, "title"),
                    _text(node, "link"),
                    guid,
                    _text(node, "pubDate", f"{DC}date"),
                    _text(node, "description", f"{CONTENT}encoded"),
                )
            )
        return {"ok": True, "kind": "rss", "title": plain(_text(channel, "title"), 200), "items": items}
    if tag == f"{ATOM}feed":
        for node in root.findall(f"{ATOM}entry")[:MAX_ITEMS]:
            link = ""
            for candidate in node.findall(f"{ATOM}link"):
                if candidate.get("rel", "alternate") == "alternate" and candidate.get("href"):
                    link = candidate.get("href", "")
                    break
            items.append(
                _item(
                    _text(node, f"{ATOM}title"),
                    link,
                    _text(node, f"{ATOM}id"),
                    _text(node, f"{ATOM}published", f"{ATOM}updated"),
                    _text(node, f"{ATOM}summary", f"{ATOM}content"),
                )
            )
        return {"ok": True, "kind": "atom", "title": plain(_text(root, f"{ATOM}title"), 200), "items": items}
    if tag == f"{RDF}RDF":
        channel = root.find(f"{RSS1}channel")
        for node in root.findall(f"{RSS1}item")[:MAX_ITEMS]:
            link = _text(node, f"{RSS1}link")
            items.append(
                _item(
                    _text(node, f"{RSS1}title"),
                    link,
                    node.get(f"{RDF}about", "") or link,
                    _text(node, f"{DC}date"),
                    _text(node, f"{RSS1}description"),
                )
            )
        return {"ok": True, "kind": "rdf", "title": plain(_text(channel, f"{RSS1}title"), 200), "items": items}
    raise Refused("This is not an RSS, Atom or RDF feed.")


def opml_parse(text: str) -> dict:
    root = _root(text)
    if root.tag != "opml":
        raise Refused("This is not an OPML file.")
    feeds = []
    for node in root.iter("outline"):
        url = (node.get("xmlUrl") or "").strip()
        if not url:
            continue
        feeds.append(
            {
                "url": url,
                "name": plain(node.get("title") or node.get("text") or url, 120),
                "topic": plain(node.get("category") or "", 60) or None,
            }
        )
    return {"ok": True, "feeds": feeds[:500]}


def opml_build(feeds: list, title: str = "FRIDAY feeds") -> dict:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<opml version="2.0">',
        f"  <head><title>{escape(title)}</title></head>",
        "  <body>",
    ]
    for feed in feeds if isinstance(feeds, list) else []:
        if not isinstance(feed, dict) or not feed.get("url"):
            continue
        name = str(feed.get("name") or feed["url"])
        attrs = f'type="rss" text={quoteattr(name)} title={quoteattr(name)} xmlUrl={quoteattr(str(feed["url"]))}'
        if feed.get("topic"):
            attrs += f" category={quoteattr(str(feed['topic']))}"
        lines.append(f"    <outline {attrs}/>")
    lines += ["  </body>", "</opml>", ""]
    return {"ok": True, "xml": "\n".join(lines)}


def handle(payload: dict) -> dict:
    op = str(payload.get("op") or "")
    try:
        if op == "parse":
            return parse(str(payload.get("xml") or ""))
        if op == "opml_parse":
            return opml_parse(str(payload.get("xml") or ""))
        if op == "opml_build":
            return opml_build(payload.get("feeds") or [], str(payload.get("title") or "FRIDAY feeds"))
    except Refused as exc:
        return {"ok": False, "refused": True, "error": str(exc)}
    return {"ok": False, "error": "op must be parse, opml_parse or opml_build."}


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        payload = {}
    sys.stdout.write(json.dumps(handle(payload if isinstance(payload, dict) else {})))


if __name__ == "__main__":
    main()

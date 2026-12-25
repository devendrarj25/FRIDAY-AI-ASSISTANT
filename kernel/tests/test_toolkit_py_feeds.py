"""The fixed Python helpers of the knowledge toolkits: News & Feeds (`py/feeds.py`) and Knowledge & Dictionary
(`py/translit.py`). Both run with the kernel's Python as `python -I <script>` (JSON on stdin, JSON on stdout); here
they are imported from their toolkit folders and also run once each as the desktop runs them."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest
from isolated_python import isolated_argv  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "core" / "__tests__" / "fixtures" / "toolkits"
FEEDS_PY = REPO / "tools" / "knowledge" / "news-feeds" / "py" / "feeds.py"
TRANSLIT_PY = REPO / "tools" / "knowledge" / "knowledge" / "py" / "translit.py"


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


feeds = _load(FEEDS_PY, "friday_toolkit_feeds")
translit = _load(TRANSLIT_PY, "friday_toolkit_translit")


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def test_rss_items_are_plain_text_with_iso_dates() -> None:
    out = feeds.handle({"op": "parse", "xml": _fixture("feed-rss.xml")})
    assert out["ok"] is True and out["kind"] == "rss"
    assert out["title"] == "FRIDAY Test News"
    first = out["items"][0]
    assert first["title"] == "Monsoon reaches Kerala"
    assert first["guid"] == "a-1"
    assert first["link"] == "https://news.example.org/a"
    # HTML in a description is stripped to words, and the RFC 822 date becomes ISO 8601.
    assert first["summary"] == "The monsoon arrived early."
    assert first["published"].startswith("2026-12-19T08:00:00")
    # The parser keeps every item; the desktop dedupes by GUID or link (the duplicate shares guid b-2).
    assert [item["guid"] for item in out["items"]] == ["a-1", "b-2", "b-2"]


def test_atom_and_rdf_share_the_item_shape() -> None:
    atom = feeds.handle({"op": "parse", "xml": _fixture("feed-atom.xml")})
    assert atom["ok"] is True and atom["kind"] == "atom"
    assert atom["items"][0] == {
        "title": "Rust 2.0 notes",
        "link": "https://atom.example.org/e1",
        "guid": "urn:friday:e1",
        "published": "2026-12-20T10:00:00Z",
        "summary": "Faster builds",
    }
    rdf = feeds.handle({"op": "parse", "xml": _fixture("feed-rdf.xml")})
    assert rdf["ok"] is True and rdf["kind"] == "rdf"
    assert rdf["title"] == "FRIDAY RDF"
    assert rdf["items"][0]["guid"] == "https://rdf.example.org/1"
    assert rdf["items"][0]["summary"] == "From RSS 1.0"


@pytest.mark.parametrize(
    "xml",
    [
        _fixture("feed-doctype.xml"),
        # A DOCTYPE anywhere is refused, not only in the first bytes.
        "<?xml version='1.0'?>" + "<!-- pad -->" * 600 + "<!DOCTYPE rss SYSTEM 'http://x/evil.dtd'><rss/>",
        "<rss><!ENTITY x 'y'></rss>",
    ],
)
def test_doctype_and_entity_are_refused_before_parsing(xml: str) -> None:
    out = feeds.handle({"op": "parse", "xml": xml})
    assert out["ok"] is False and out["refused"] is True
    assert "DOCTYPE" in out["error"]


def test_a_web_page_is_named_as_one() -> None:
    comments = "<!-- pad -->" * 5000
    for page in ("<!doctype html><html><body/></html>", f"<?xml version='1.0'?>{comments}<HTML lang='hi'></HTML>"):
        out = feeds.handle({"op": "parse", "xml": page})
        assert out["ok"] is False and "web page" in out["error"]


def test_not_a_feed_and_bad_xml_are_plain_refusals() -> None:
    assert feeds.handle({"op": "parse", "xml": "<html><body/></html>"})["ok"] is False
    broken = feeds.handle({"op": "parse", "xml": "<rss><channel>"})
    assert broken["ok"] is False and "well-formed" in broken["error"]
    assert feeds.handle({"op": "nope"})["ok"] is False


def test_opml_round_trip_keeps_names_urls_and_topics() -> None:
    parsed = feeds.handle({"op": "opml_parse", "xml": _fixture("feeds.opml")})
    assert parsed["ok"] is True
    assert parsed["feeds"] == [
        {"url": "https://news.example.org/rss", "name": "FRIDAY Test News", "topic": "news"},
        {"url": "https://atom.example.org/feed", "name": "Atom Blog", "topic": None},
    ]
    built = feeds.handle(
        {"op": "opml_build", "feeds": parsed["feeds"] + [{"name": 'A & "B"', "url": "https://x.example/?a=1&b=2"}]}
    )
    assert built["ok"] is True
    again = feeds.handle({"op": "opml_parse", "xml": built["xml"]})
    assert again["feeds"][:2] == parsed["feeds"]
    # Attribute values are escaped, so a name or URL with & and quotes survives the round trip.
    assert again["feeds"][2] == {"url": "https://x.example/?a=1&b=2", "name": 'A & "B"', "topic": None}


def test_feeds_script_runs_as_the_desktop_runs_it() -> None:
    proc = subprocess.run(
        [sys.executable, "-I", str(FEEDS_PY)],
        input=json.dumps({"op": "parse", "xml": _fixture("feed-atom.xml")}),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout)["items"][0]["title"] == "Rust 2.0 notes"


def test_translit_refuses_unknown_scripts_and_empty_text() -> None:
    assert translit.transliterate("namaste", "itrans", "klingon")["ok"] is False
    assert translit.transliterate("  ", "itrans", "devanagari")["ok"] is False
    assert translit.transliterate("x" * 20001, "itrans", "devanagari")["ok"] is False
    assert translit.transliterate("namaste", "itrans", "itrans") == {"ok": True, "text": "namaste"}


def test_translit_between_devanagari_itrans_hk_and_iast() -> None:
    pytest.importorskip("indic_transliteration")
    assert translit.transliterate("namaste duniyA", "itrans", "devanagari")["text"] == "नमस्ते दुनिया"
    assert translit.transliterate("भारत", "devanagari", "iast")["text"] == "bhārata"
    assert translit.transliterate("bhArata", "hk", "devanagari")["text"] == "भारत"
    proc = subprocess.run(
        isolated_argv(TRANSLIT_PY, "indic_transliteration"),
        input=json.dumps({"text": "namaste", "from": "itrans", "to": "devanagari"}),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout) == {"ok": True, "text": "नमस्ते"}

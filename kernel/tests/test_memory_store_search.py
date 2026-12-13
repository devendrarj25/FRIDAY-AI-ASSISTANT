"""Memory store search: bm25 order with the title weighted, prefix words, NEAR for a multi-word question, filters,
the project filter, and the hard time limit. Every case runs on a throwaway store and an injected clock."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from memory_store import MemoryStore  # noqa: E402


def row(item_id: str, title: str, text: str, **extra) -> dict:
    body = {
        "id": item_id,
        "tier": extra.pop("tier", "semantic"),
        "title": title,
        "text": text,
        "tags": [],
        "source": "test",
        "confidence": 0.9,
        "createdAt": 1,
        "updatedAt": extra.pop("updatedAt", 2),
        "lastUsedAt": 3,
        "uses": 0,
        "pinned": False,
        **extra,
    }
    return {"id": item_id, "body": json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)}


@pytest.fixture
def store(tmp_path):
    made = MemoryStore(tmp_path / "memory" / "memory.sqlite3", tmp_path / "backup" / "memory", lambda: 1_700_000_000.0)
    yield made
    made.close()


def ids(result: dict) -> list[str]:
    return [entry["id"] for entry in result["results"]]


def test_title_match_outranks_body_match(store):
    store.upsert(
        [
            row("body", "Notes", "jaipur trip planned for march with the family"),
            row("title", "Jaipur", "a city"),
        ]
    )
    assert ids(store.search("jaipur"))[0] == "title"


def test_rarer_word_ranks_first(store):
    rows = [row(f"c{n}", "Common", "the owner likes chai every morning") for n in range(6)]
    rows.append(row("rare", "Common", "the owner has a saxophone lesson"))
    store.upsert(rows)
    assert ids(store.search("owner saxophone", k=3))[0] == "rare"


def test_prefix_words_match_longer_words(store):
    store.upsert([row("a", "City", "rehta hoon jaipur mein"), row("b", "Other", "nothing here")])
    assert ids(store.search("jaip")) == ["a"]
    assert ids(store.search("jaip", prefix=False)) == []
    # A word shorter than three letters is never a prefix: it would match half the store.
    assert ids(store.search("ja")) == []


def test_prefix_works_for_devanagari(store):
    store.upsert([row("hi", "नाम", "मेरा नाम देवेंद्र है")])
    assert ids(store.search("देवें")) == ["hi"]


def test_near_puts_close_words_ahead(store):
    far = "alpha " + "filler " * 30 + "beta"
    store.upsert(
        [
            row("far", "Far", far, updatedAt=900),
            row("close", "Close", "alpha then beta right here", updatedAt=1),
            row("one", "One", "only alpha is here", updatedAt=1000),
        ]
    )
    assert ids(store.search("alpha beta", near=True))[0] == "close"
    assert set(ids(store.search("alpha beta", near=True))) == {"close", "far", "one"}


def test_filters_narrow_the_result(store):
    store.upsert(
        [
            row("w", "Coffee", "coffee at nine", tier="working"),
            row("s", "Coffee", "coffee at ten", tier="semantic", scope="owner"),
            row("p", "Coffee", "coffee at eleven", tier="semantic", scope="project", projectId="proj-1"),
        ]
    )
    assert set(ids(store.search("coffee"))) == {"w", "s", "p"}
    assert ids(store.search("coffee", tier="working")) == ["w"]
    assert ids(store.search("coffee", scope="owner")) == ["s"]
    assert ids(store.search("coffee", project_id="proj-1")) == ["p"]
    assert ids(store.search("coffee", tier=["working", "semantic"], project_id=["proj-1"])) == ["p"]


def test_at_keeps_only_rows_true_then(store):
    store.upsert(
        [
            row("old", "Home", "lives in Delhi", validFrom=10, validUntil=20),
            row("new", "Home", "lives in Pune", validFrom=21),
        ]
    )
    assert ids(store.search("lives", at=15)) == ["old"]
    assert ids(store.search("lives", at=30)) == ["new"]


def test_a_question_with_fts_keywords_stays_plain_text(store):
    store.upsert([row("a", "Note", "this and that near or not")])
    assert ids(store.search('AND OR NOT NEAR "quote" (paren')) == ["a"]


def test_hard_timeout_interrupts_and_says_so(store):
    store.upsert([row(f"r{n}", "Row", f"filler row number {n}") for n in range(1500)])
    ticks = {"now": 0.0}

    def jump() -> float:
        ticks["now"] += 10.0
        return ticks["now"]

    store._monotonic = jump  # type: ignore[assignment]
    result = store.search("", k=100, timeout_ms=50)
    assert result["ok"] is True
    assert result["timedOut"] is True
    assert result["results"] == []
    # The handler is cleared again: the next, unlimited query completes.
    store._monotonic = lambda: 0.0  # type: ignore[assignment]
    done = store.search("", k=5)
    assert done["timedOut"] is False
    assert len(done["results"]) == 5


def test_no_timeout_asked_means_no_limit(store):
    store.upsert([row("a", "Row", "plain text")])
    assert store.search("plain", timeout_ms=0)["timedOut"] is False
    assert store.search("plain", timeout_ms="soon")["timedOut"] is False

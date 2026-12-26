"""Client tools: the desktop's safe toolkit actions, offered to the kernel's model and planner by intent.

The desktop (Electron main) owns every toolkit action and its gate. It pushes a catalogue here with
``tool.sync_catalog``: only actions that are on, safe, not sensitive, not private, healthy and online. This module
stores that catalogue, offers a short list of it by intent (never the whole catalogue), and runs one action by asking
the desktop over the ``/bridge`` socket (``desktop.tool_call``), settled by the desktop-only ``desktop.tool_result``.

A second list, ``proposable``, holds the write actions that are on, not sensitive and not private. None of them ever
runs from here: ``propose`` checks the arguments and returns a ``needsOwner`` proposal the chat shows as a button, and
the owner's press goes through the desktop's own gate.

It fails closed: no desktop connected, a name not in the catalogue, or no answer in time gives ``ok: False``. A
result is data for the model, never an instruction: it goes through ``quarantine.for_model`` like a kernel tool's.
"""

from __future__ import annotations

import asyncio
import json
import math
import re
import secrets
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Iterable
from typing import Any

import quarantine
from hinglish_lexicon import tool_terms

PREFIX = "tk__"
#: The most catalogue entries kept; a desktop never sends more than its own catalogue, this is a bound.
MAX_CATALOG = 1000
#: A model tool call waits at most this long for the desktop's answer.
CALL_TIMEOUT_SECONDS = 60.0
_WIRE = re.compile(r"^tk__[a-z0-9][a-z0-9_-]{0,63}__[a-z0-9][a-z0-9_]{0,63}$")
#: At most this many of one shortlist's places go to write actions the model may only propose.
MAX_PROPOSABLE = 3
#: What one action may add to the usual wait of a model call when its manifest or the network needs longer.
MAX_WAIT_SECONDS = 45.0
EXAMPLE_CHARS = 200
#: A run that outlived its wait is kept this long, so the same call reads its answer instead of starting it again.
LATE_KEEP_SECONDS = 300.0
LATE_FRESH_SECONDS = 120.0
MAX_LATE = 16

_CATALOG: dict[str, dict[str, Any]] = {}
_PROPOSABLE: dict[str, dict[str, Any]] = {}
#: Actions the desktop paused after repeated failures: known by name, so a call gets that reason.
_PAUSED: set[str] = set()
_PENDING: dict[str, asyncio.Future] = {}
_LATE: dict[tuple[str, str], dict[str, Any]] = {}
#: Set by main.py: sends one frame to every desktop client; returns how many received it.
_sender: Callable[[dict], Awaitable[int]] | None = None


def set_sender(sender: Callable[[dict], Awaitable[int]] | None) -> None:
    """main.py wires the bridge broadcaster here (kept out of this module, so it imports nothing of main)."""
    global _sender
    _sender = sender


def is_desktop_tool(name: object) -> bool:
    return isinstance(name, str) and name.startswith(PREFIX)


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not _finite(value):
        return None
    return float(value)


def _finite(value: int | float) -> bool:
    """A number the desktop can read: a model may write one with hundreds of digits, or NaN, which is not JSON."""
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _clean_example(raw: object) -> str:
    """One valid call as short JSON, or nothing: a cut example would teach a broken call."""
    if not isinstance(raw, dict) or not raw:
        return ""
    text = json.dumps(raw, ensure_ascii=False)
    return text if len(text) + len("Example: ") <= EXAMPLE_CHARS else ""


def _clean_entry(raw: object, tier: str = "safe") -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    wire = str(raw.get("wire") or "")
    if not _WIRE.match(wire):
        return None
    # The catalogue holds safe actions only and the proposal list write actions only; anything else the desktop might
    # send is dropped, never offered. A proposal row must say its tier: a missing one is not read as write.
    if str(raw.get("risk") or "safe") != tier or raw.get("private") or raw.get("sensitive"):
        return None
    params = raw.get("parameters")
    if not isinstance(params, dict) or params.get("type") != "object":
        params = {"type": "object", "properties": {}}
    phrases = [str(p)[:120] for p in (raw.get("phrases") or []) if isinstance(p, str)][:8]
    keywords = [str(k)[:60] for k in (raw.get("keywords") or []) if isinstance(k, str)][:12]
    topics = [str(k)[:60] for k in (raw.get("topics") or []) if isinstance(k, str)][:12]
    entry = {
        "wire": wire,
        "description": str(raw.get("description") or wire)[:400],
        "parameters": params,
        "phrases": phrases,
        "keywords": keywords,
        "topics": topics,
        "category": str(raw.get("category") or "")[:40],
        "toolkit": str(raw.get("toolkit") or "")[:200],
        "action": str(raw.get("action") or wire.rsplit("__", 1)[-1])[:64],
        "summary": str(raw.get("summary") or "")[:200],
        "risk": tier,
        "network": raw.get("network") is True,
    }
    if example := _clean_example(raw.get("example")):
        entry["example"] = example
    wait_ms = _number(raw.get("waitMs"))
    if wait_ms and wait_ms > 0:
        entry["wait"] = min(MAX_WAIT_SECONDS, wait_ms / 1000)
    score = _number(raw.get("score"))
    if score is not None:
        entry["score"] = max(0.0, min(1.0, score))
    if tier != "safe":
        entry["name"] = str(raw.get("name") or entry["action"])[:80]
        entry["prompt"] = str(raw.get("prompt") or "")[:300]
    return entry


def _cleaned(rows: object, tier: str) -> dict[str, dict[str, Any]]:
    fresh: dict[str, dict[str, Any]] = {}
    for raw in rows if isinstance(rows, list) else []:
        entry = _clean_entry(raw, tier)
        if entry is not None and len(fresh) < MAX_CATALOG:
            fresh[entry["wire"]] = entry
    return fresh


def sync(tools: object, proposable: object = None, paused: object = None) -> dict[str, int]:
    """Replace the catalogue with the desktop's lists. Bad rows are dropped; the counts kept are returned."""
    safe = _cleaned(tools, "safe")
    # A name is in one list only: an action that is safe is never also a proposal.
    writes = {wire: entry for wire, entry in _cleaned(proposable, "write").items() if wire not in safe}
    _CATALOG.clear()
    _CATALOG.update(safe)
    _PROPOSABLE.clear()
    _PROPOSABLE.update(writes)
    _PAUSED.clear()
    _PAUSED.update(
        str(wire)
        for wire in (paused if isinstance(paused, list) else [])[:MAX_CATALOG]
        if isinstance(wire, str) and _WIRE.match(wire) and wire not in safe
    )
    _index.clear()
    return {"count": len(_CATALOG), **({"proposable": len(_PROPOSABLE)} if proposable is not None else {})}


def known(wire: object) -> bool:
    return isinstance(wire, str) and wire in _CATALOG


def proposable(wire: object) -> bool:
    """True for a write action the model may propose to the owner. It never runs from here."""
    return isinstance(wire, str) and wire in _PROPOSABLE


def parameters(wire: object) -> dict[str, Any] | None:
    entry = _CATALOG.get(str(wire)) or _PROPOSABLE.get(str(wire))
    return entry["parameters"] if entry else None


def uses_network(wire: object) -> bool:
    entry = _CATALOG.get(str(wire))
    return bool(entry and entry["network"])


def wait_seconds(wire: object, usual: float) -> float:
    """How long a model call may wait for this action: the usual cap, or the longer time the action declares."""
    entry = _CATALOG.get(str(wire))
    return max(float(usual), float(entry.get("wait") or 0.0)) if entry else float(usual)


def refusal(wire: object) -> dict[str, Any]:
    """Why a name outside the catalogue does not run."""
    if proposable(wire):
        why = "It changes something, so only the owner can start it"
        return {"ok": False, "needsOwner": True, "disabled": True, "error": why}
    if str(wire) in _PAUSED:
        return {"ok": False, "paused": True, "error": "Paused after repeated failures; try another way for now"}
    return {"ok": False, "error": "Turned off in Tools", "disabled": True}


def has_catalog() -> bool:
    return bool(_CATALOG)


def catalog() -> list[dict[str, Any]]:
    return [dict(entry) for entry in _CATALOG.values()]


# ------------------------------------------------------------------------------------------ the shortlist by intent

_TOKEN = re.compile("[a-z0-9]+|[०-९]+|[\u0900-\u0963\u0970-\u097f]+|[^\\W_]+")
_PLACEHOLDER = re.compile(r"\{[^{}]*\}")
_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
#: What a file ending, a link or a colour code in the request says about the tool it needs.
_ENDINGS = {
    "pdf": "pdf",
    "docx": "word docx document",
    "doc": "word docx document",
    "xlsx": "excel spreadsheet workbook",
    "xls": "excel spreadsheet workbook",
    "csv": "csv",
    "tsv": "tsv",
    "json": "json",
    "jsonl": "ndjson",
    "md": "markdown",
    "png": "image photo",
    "jpg": "image photo",
    "jpeg": "image photo",
    "webp": "image photo",
    "heic": "image photo",
    "mp4": "video media",
    "mkv": "video media",
    "mov": "video media",
    "webm": "video media",
    "mp3": "audio media",
    "wav": "audio media",
    "m4a": "audio media",
    "flac": "audio media",
    "zip": "archive zip",
    "rar": "archive",
    "7z": "archive",
    "gz": "archive",
    "db": "database",
    "sqlite": "database",
    "ics": "calendar ics",
    "exe": "program",
}
_FILE_END = re.compile(r"\.([a-z0-9]{2,6})(?![\w.])")
_LINK = re.compile(r"\bhttps?://\S+")
#: The folders of a full path (C:\\Users\\Dev Singh\\) say nothing about the tool; the name at its end does.
_FOLDERS = re.compile(r"(?<!\w)[a-z]:[\\/](?:[^\\/:*?\"<>|\n]{1,200}[\\/])*|\\\\(?:[^\\/:*?\"<>|\n]{1,200}\\)+")
#: A longer request (a pasted page) is matched by its start.
INTENT_CHARS = 20_000
_REQUEST = re.compile(r"\b(?:get|post|put|patch|head)\s+https?://")
_ABOUT = re.compile(
    r"\bwho (?:is|was)\b|\btell me about\b|\bke (?:baare|bare) (?:me|mein)\b|\bkaun (?:hai|tha|thi)\b"
    r"|के बारे में|कौन (?:है|था|थी)"
)
_COLOR = re.compile(r"(?<!\w)#(?:[0-9a-f]{3}){1,2}(?!\w)")
#: What a word read out of a link or a file ending weighs next to a word the owner said.
CLUE_WEIGHT = 0.5
_SUM = re.compile(r"\d\s*[-+*/x×÷^]\s*\d")


def _stem(word: str) -> str:
    """One word on its shared stem, so ``files``, ``converting`` and ``compressed`` meet ``file``, ``convert`` and
    ``compress``. Latin words only; short words stay whole."""
    if len(word) < 4 or not word.isascii() or word.isdigit():
        return word
    if word.endswith("ies") and len(word) > 4:
        word = word[:-3] + "y"
    elif word.endswith("es") and word[:-2].endswith(("s", "x", "z", "ch", "sh")):
        word = word[:-2]
    elif word.endswith("s") and not word.endswith(("ss", "us", "is")):
        word = word[:-1]
    for ending in ("ing", "ed"):
        root = word[: -len(ending)]
        if word.endswith(ending) and len(root) >= 4 and re.search("[aeiouy]", root):
            word = root[:-1] if root[-1] == root[-2] and root[-1] not in "ls" else root
            break
    return word[:-1] if word.endswith("e") and len(word) > 4 else word


def _tokens(text: object) -> list[str]:
    """The tool words of one text in order: Hindi and Hinglish read through the shared lexicon, fillers dropped."""
    out: list[str] = []
    for word in _TOKEN.findall(str(text or "").lower().translate(_DIGITS)):
        for term in tool_terms(word):
            if len(term) > 1 and not term.isdigit():
                out.append(_stem(term))
    return out


def _intent_words(intent: str) -> dict[str, float]:
    """Each word of a request once, with its weight: a word said counts whole, one read out of a link, a colour code
    or a file ending counts less."""
    text = str(intent or "")[:INTENT_CHARS].lower()
    plain = _FOLDERS.sub(" ", _LINK.sub(" ", text))
    said = dict.fromkeys(_tokens(plain), 1.0)
    clues = [_ENDINGS.get(ending, "") for ending in _FILE_END.findall(plain)]
    if _REQUEST.search(text):
        clues.append("http api request")
    elif _LINK.search(text):
        clues.append("url web page link")
    if _COLOR.search(text):
        clues.append("color hex")
    if _ABOUT.search(plain):
        clues.append("wikipedia summary")
    if _SUM.search(plain):
        clues.append("evaluate expression calculate")
    for word in _tokens(" ".join(clues)):
        said.setdefault(word, CLUE_WEIGHT)
    return said


def _document(name: str, strong: Iterable[str], weak: str) -> dict[str, Any]:
    phrases = [set(words) for text in strong if (words := _tokens(_PLACEHOLDER.sub(" ", text)))]
    return {
        "name": set(_tokens(name.replace("_", " "))),
        "strong": set().union(*phrases) if phrases else set(),
        "phrases": [p for p in phrases if len(p) > 1],
        "weak": set(_tokens(weak)),
    }


def _entry_document(entry: dict[str, Any]) -> dict[str, Any]:
    return _document(
        entry["wire"].removeprefix(PREFIX),
        [*entry["phrases"], *entry["keywords"]],
        f"{entry['description']} {entry['category']} {' '.join(entry['topics'])}",
    )


def _rarity(documents: Iterable[dict[str, Any]]) -> dict[str, float]:
    """How much one word says: a word few tools use says more than one they all use."""
    seen: Counter[str] = Counter()
    total = 0
    for doc in documents:
        total += 1
        seen.update(doc["name"] | doc["strong"] | doc["weak"])
    return {word: math.log(1 + (total + 1) / count) for word, count in seen.items()}


_index: dict[str, Any] = {}


def _documents() -> dict[str, dict[str, Any]]:
    """The word index of the whole catalogue, built once per sync."""
    if not _index:
        _index["docs"] = {wire: _entry_document(e) for wire, e in {**_PROPOSABLE, **_CATALOG}.items()}
        _index["rarity"] = _rarity(_index["docs"].values())
    return _index["docs"]


def _score(doc: dict[str, Any], words: dict[str, float], rarity: dict[str, float]) -> float:
    """Whole words only. A word in the tool's own name counts three, in its phrases or keywords two, in its description
    one; a phrase of the tool said in full or in most of its words counts again."""
    total = 0.0
    for word, weight in words.items():
        worth = weight * rarity.get(word, 0.0)
        if word in doc["name"]:
            total += 3 * worth
        elif word in doc["strong"]:
            total += 2 * worth
        elif word in doc["weak"]:
            total += worth
    best = 0.0
    for phrase in doc["phrases"]:
        hit = [w for w in phrase if w in words]
        if len(hit) > 1:
            best = max(best, sum(words[w] * rarity.get(w, 0.0) for w in hit) * (len(hit) / len(phrase)) ** 2)
    return total + 2 * best


def _hinted(hints: Iterable[object], allowed: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """The desktop router's own picks for this turn, as catalogue entries: a wire name or ``<toolkit id>#<action>``."""
    names = [str(h) for h in hints][:8]
    if not names:
        return []
    by_id = {f"{e['toolkit']}#{e['action']}": e for e in allowed.values()}
    found = [allowed.get(name) or by_id.get(name) for name in names]
    return list({e["wire"]: e for e in found if e}.values())


def hinted_names(hints: Iterable[object]) -> set[str]:
    """The wire names behind the desktop router's picks for this turn."""
    return {str(h) for h in hints} | {e["wire"] for e in _hinted(hints, {**_PROPOSABLE, **_CATALOG})}


def shortlist(
    intent: str, limit: int = 8, *, hints: Iterable[object] = (), proposals: bool = False
) -> list[dict[str, Any]]:
    """The catalogue entries that match the intent best, at most ``limit``; none when nothing matches.

    ``hints`` are the desktop router's picks for the same words and come first. With ``proposals`` the write actions
    compete for the same places, at most ``MAX_PROPOSABLE`` of them. A more reliable action wins a tie."""
    cap = max(0, int(limit))
    if not cap:
        return []
    allowed = {**(_PROPOSABLE if proposals else {}), **_CATALOG}
    picked = _hinted(hints, allowed)
    words = _intent_words(intent)
    if words:
        docs = _documents()
        rarity = _index["rarity"]
        scored = [(round(s, 3), e) for w, e in allowed.items() if (s := _score(docs[w], words, rarity)) > 0]
        scored.sort(key=lambda row: (-row[0], -row[1].get("score", 0.5), row[1]["wire"]))
        taken = {e["wire"] for e in picked}
        picked += [e for _, e in scored if e["wire"] not in taken]
    out: list[dict[str, Any]] = []
    writes = 0
    for entry in picked:
        if len(out) >= cap:
            break
        if entry["risk"] != "safe":
            if writes >= MAX_PROPOSABLE:
                continue
            writes += 1
        out.append(entry)
    return out


def rank_schemas(tools: list[dict[str, Any]], intent: str) -> list[float]:
    """One score per tool definition (kernel or desktop) for the intent, by the rules of ``shortlist``."""
    entries = {**_PROPOSABLE, **_CATALOG}
    docs = []
    for tool in tools:
        inner = tool.get("function")
        fn = inner if isinstance(inner, dict) else tool
        name = str(fn.get("name") or "")
        entry = entries.get(name)
        docs.append(_entry_document(entry) if entry else _document(name, [], str(fn.get("description") or "")))
    words = _intent_words(intent)
    rarity = _rarity(docs)
    return [_score(doc, words, rarity) for doc in docs]


def english_intent(intent: str) -> str:
    """The request with the English tool words its Hindi words stand for, for a scorer that reads English only."""
    text = str(intent or "")
    extra = [term for word in _TOKEN.findall(text.lower()) for term in tool_terms(word) if term.isascii()]
    fresh = [term for term in dict.fromkeys(extra) if term not in text.lower()]
    return f"{text} {' '.join(fresh)}" if fresh else text


#: Said in front of a write action's description, so the model knows its call only asks.
PROPOSE_NOTE = "Needs the owner's yes: calling this only shows him a button, nothing runs. "


def _schema(entry: dict[str, Any]) -> dict[str, Any]:
    note = PROPOSE_NOTE if entry["risk"] != "safe" else ""
    example = f" Example: {entry['example']}" if entry.get("example") else ""
    return {
        "type": "function",
        "function": {
            "name": entry["wire"],
            "description": f"{note}{entry['description']}{example}",
            "parameters": entry["parameters"],
        },
    }


def schemas(
    intent: str, limit: int = 8, *, hints: Iterable[object] = (), proposals: bool = False
) -> list[dict[str, Any]]:
    """OpenAI-shaped function tools for the shortlist: never the whole catalogue."""
    return [_schema(e) for e in shortlist(intent, limit, hints=hints, proposals=proposals)]


def schemas_of(wires: Iterable[str]) -> list[dict[str, Any]]:
    """The definitions of named actions still in the catalogue, in the order asked."""
    rows = [_CATALOG.get(wire) or _PROPOSABLE.get(wire) for wire in wires]
    return [_schema(e) for e in rows if e]


def all_schemas(proposals: bool = False) -> list[dict[str, Any]]:
    """Every catalogue entry as a schema: only for sizing the prompt budget, never sent to a model."""
    return [_schema(e) for e in [*_CATALOG.values(), *(_PROPOSABLE.values() if proposals else [])]]


def _spec_line(name: str, spec: object, required: bool) -> str:
    spec = spec if isinstance(spec, dict) else {}
    kind = spec.get("type")
    kind = "/".join(map(str, kind)) if isinstance(kind, list) else str(kind or "any")
    if isinstance(spec.get("enum"), list):
        kind = "one of " + "|".join(map(str, spec["enum"][:12]))
    about = str(spec.get("description") or "")[:80]
    return f"{name}{'' if required else '?'}: {kind}{f' ({about})' if about else ''}"


def signature(params: object) -> list[str]:
    """A schema as one short line per argument, for a prompt: ``path: string (the file)``, ``days?: integer``."""
    params = params if isinstance(params, dict) else {}
    raw = params.get("properties")
    props = raw if isinstance(raw, dict) else {}
    needed = params.get("required") or []
    ordered = sorted(props, key=lambda name: name not in needed)
    return [_spec_line(name, props[name], name in needed) for name in ordered[:12]]


def describe(intent: str, limit: int = 8) -> list[dict[str, Any]]:
    """The planner's view of the shortlist: name, summary, risk and arguments, the shape of ``tools.shortlist``."""
    return [
        {
            "name": e["wire"],
            "summary": e["description"],
            "risk": "safe",
            "enabled": True,
            "args": signature(e["parameters"]),
            **({"example": e["example"]} if e.get("example") else {}),
        }
        for e in shortlist(intent, limit)
    ]


#: The model's own "is there a tool for this" call: a read of the catalogue above, never of anything else.
FIND_TOOL = "tools_find"
FIND_LIMIT = 5


def find_schema() -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": FIND_TOOL,
            "description": "Look for another tool when none of the offered ones fits. The matches can be called next.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "What the tool must do, in a few words."}},
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    }


# ------------------------------------------------------------------------------------------------ argument checking


def _fits(kind: str, value: object) -> bool:
    if kind == "null":
        return value is None
    if kind == "boolean":
        return isinstance(value, bool)
    if kind in ("number", "integer"):
        if isinstance(value, str):  # the desktop reads a number a model sent as text
            try:
                value = float(value.strip())
            except ValueError:
                return False
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not _finite(value):
            return False
        return kind == "number" or float(value).is_integer()
    if kind == "string":
        # The desktop writes a plain number or a yes as text.
        return isinstance(value, str) or (isinstance(value, (int, float)) and _finite(value))
    if kind == "array":
        return isinstance(value, list)
    return isinstance(value, dict) if kind == "object" else True


def _check(schema: object, value: object, where: str, problems: list[str], depth: int) -> None:
    if not isinstance(schema, dict) or depth > 8:
        return
    kind = schema.get("type")
    kinds = [str(k) for k in kind] if isinstance(kind, list) else [str(kind)] if kind else []
    if kinds and not any(_fits(k, value) for k in kinds):
        if not (value in ("true", "false", "True", "False") and "boolean" in kinds):
            problems.append(f"{where} must be {' or '.join(kinds)}")
            return
    options = schema.get("enum")
    if isinstance(options, list) and str(value) not in {str(o) for o in options}:
        problems.append(f"{where} must be one of {', '.join(map(str, options[:20]))}")
        return
    if any(k in ("number", "integer") for k in kinds) and not isinstance(value, bool):
        try:
            number = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            number = None
        low, high = _number(schema.get("minimum")), _number(schema.get("maximum"))
        if number is not None and low is not None and number < low:
            problems.append(f"{where} must be at least {low:g}")
        if number is not None and high is not None and number > high:
            problems.append(f"{where} must be at most {high:g}")
    longest = _number(schema.get("maxLength"))
    if isinstance(value, str) and longest is not None and len(value) > longest:
        problems.append(f"{where} is longer than {longest:g} characters")
    if isinstance(value, list):
        for index, item in enumerate(value[:200]):
            _check(schema.get("items"), item, f"{where}[{index}]", problems, depth + 1)
    if isinstance(value, dict) and (schema.get("properties") or schema.get("required")):
        _check_object(schema, value, f"{where}.", problems, depth + 1)


def _check_object(schema: dict, value: dict, prefix: str, problems: list[str], depth: int) -> None:
    raw = schema.get("properties")
    props = raw if isinstance(raw, dict) else {}
    for key, item in value.items():
        if key in props:
            _check(props[key], item, f"{prefix}{key}", problems, depth)
        elif schema.get("additionalProperties") is False:
            problems.append(f"{prefix}{key} is not a parameter")
    for key in schema.get("required") or []:
        spec = props.get(key)
        has_default = isinstance(spec, dict) and spec.get("default") is not None
        if value.get(key) in (None, "") and not has_default:
            problems.append(f"{prefix}{key} is required")


def check_args(params: object, args: object) -> list[str]:
    """Problems with a call's arguments against an action's schema (the subset ``tools.cjs`` ``validateArgs`` reads),
    empty when they fit. The desktop checks again: this only spares a call that cannot work."""
    if not isinstance(params, dict):
        return []
    if not isinstance(args, dict):
        return ["arguments must be an object"]
    problems: list[str] = []
    _check_object(params, args, "", problems, 0)
    return problems[:12]


# ----------------------------------------------------------------------------------------------------- the proposal

PROPOSAL_ARGS_CHARS = 8000
#: Characters nobody sees, some of which turn the text after them around: the owner would read another file's name.
_HIDDEN = re.compile(r"[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]")


def _asked(prompt: str, args: dict) -> str:
    """The action's own question with its ``{key}`` places filled from the call, each value short and on one line."""

    def value(match: re.Match[str]) -> str:
        raw = args.get(match.group(1))
        text = "" if raw is None or isinstance(raw, (dict, list)) else " ".join(_HIDDEN.sub("", str(raw)).split())
        return text[:120] or "…"

    return re.sub(r"\{(\w+)\}", value, prompt)


def propose(wire: object, args: object) -> dict[str, Any]:
    """A write action the model asked for, as a proposal: nothing runs. ``proposal`` is what the chat shows as a
    button; the owner's press goes through the desktop's gate, which asks and checks again."""
    entry = _PROPOSABLE.get(str(wire or ""))
    if entry is None:
        return refusal(wire)
    problems = check_args(entry["parameters"], args)
    if not isinstance(args, dict):
        args = {}
    if not problems and len(json.dumps(args, ensure_ascii=False)) > PROPOSAL_ARGS_CHARS:
        problems = ["the arguments are too long to show to the owner"]
    if problems:
        return {"ok": False, "error": f"invalid arguments for {entry['wire']}: {'; '.join(problems)}"}
    return {
        "ok": False,
        "needsOwner": True,
        "ran": False,
        "error": "It has not run. The owner sees a button for it: say what it would do and that it waits for his yes.",
        "proposal": {
            "id": f"{entry['toolkit']}#{entry['action']}",
            "wire": entry["wire"],
            "name": entry["name"],
            "action": entry["action"],
            "summary": entry["summary"],
            "risk": entry["risk"],
            "args": args,
            "prompt": _asked(entry["prompt"], args),
        },
    }


# --------------------------------------------------------------------------------------------------------- the call


#: The desktop's fence around an action's output (``electron/tool-model-bridge.cjs`` ``fenceForModel``).
FENCED = re.compile(r"(<<<TOOL_DATA\s)(.*)(\sTOOL_DATA>>>)", re.S)


def _for_model(result: dict) -> dict:
    """The quarantined copy of a desktop answer. Data inside the fence is cleaned value by value first, so one line that
    reads like an order costs that value and not the shape of the rest; the whole text then passes the same rules."""
    output = result.get("output")
    fenced = FENCED.search(output) if isinstance(output, str) else None
    cut = 0
    if fenced:
        head, body, tail = fenced.groups()
        try:
            data, cut = quarantine.clean_value(json.loads(body))
        except (ValueError, RecursionError):
            cut = 0
        if cut:
            text = json.dumps(data, ensure_ascii=False, indent=2)
            before, after = fenced.string[: fenced.start()], fenced.string[fenced.end() :]
            result = {**result, "output": f"{before}{head}{text}{tail}{after}"}
    answer = quarantine.for_model(result)
    return {**answer, "_lines_removed": answer.get("_lines_removed", 0) + cut} if cut else answer


def settle(call_id: object, result: object) -> bool:
    """The desktop's answer to one call. Unknown or finished ids are ignored."""
    key = str(call_id or "")
    fut = _PENDING.get(key)
    if fut is None or fut.done():
        return False
    fut.set_result(result if isinstance(result, dict) else {"ok": False, "error": "the desktop sent no result"})
    for job in _LATE.values():
        if job["id"] == key:
            job["settled"] = time.monotonic()
            _PENDING.pop(key, None)
    return True


def _drop_late(key: tuple[str, str]) -> None:
    job = _LATE.pop(key, None)
    if job is not None:
        _PENDING.pop(job["id"], None)


def _late_job(key: tuple[str, str]) -> dict[str, Any] | None:
    """The run of this very call that outlived its wait, while its answer is still worth reading."""
    now = time.monotonic()
    loop = asyncio.get_running_loop()
    for other, job in list(_LATE.items()):
        settled = job.get("settled")
        old = now - settled > LATE_FRESH_SECONDS if settled else now - job["at"] > LATE_KEEP_SECONDS
        if old or job["future"].get_loop() is not loop:
            _drop_late(other)
    return _LATE.get(key)


def _keep_late(key: tuple[str, str], call_id: str, fut: asyncio.Future) -> None:
    while len(_LATE) >= MAX_LATE:
        _drop_late(next(iter(_LATE)))
    _LATE[key] = {"id": call_id, "future": fut, "at": time.monotonic()}


async def call(wire: str, args: object, timeout: float = CALL_TIMEOUT_SECONDS) -> dict:
    """Run one catalogue action on the desktop. Fails closed; the model gets the quarantined copy.

    A run that is not back in time goes on at the desktop. The same call made again joins that run and reads its answer
    (marked ``late``) instead of starting a second one."""
    name = str(wire or "")
    if not known(name):
        return refusal(name)
    if _sender is None:
        return {"ok": False, "error": "desktop not connected"}
    given = args if isinstance(args, dict) else {}
    try:
        json.dumps(given, allow_nan=False)
    except ValueError:
        return {"ok": False, "error": f"invalid arguments for {name}: every number must be a real one"}
    key = (name, json.dumps(given, sort_keys=True, default=str))
    job = _late_job(key)
    call_id = job["id"] if job else secrets.token_hex(8)
    fut: asyncio.Future = job["future"] if job else asyncio.get_running_loop().create_future()
    keep = job is not None
    if not job:
        _PENDING[call_id] = fut
    try:
        if not job:
            reached = await _sender(
                {"type": "desktop.tool_call", "data": {"callId": call_id, "wire": name, "args": given}}
            )
            if not reached:
                return {"ok": False, "error": "desktop not connected"}
        result = await asyncio.wait_for(asyncio.shield(fut), timeout=max(0.01, float(timeout)))
        keep = False
    except TimeoutError:
        keep = True
        if not job:
            _keep_late(key, call_id, fut)
        return {
            "ok": False,
            "running": True,
            "error": f"{name} timed out after {float(timeout):.0f}s; it still runs on the desktop. "
            "Make the same call again later to read its answer.",
        }
    except Exception as exc:  # noqa: BLE001 — a broken socket fails closed
        return {"ok": False, "error": f"desktop not connected ({type(exc).__name__})"}
    finally:
        if not keep:
            _PENDING.pop(call_id, None)
            if job:
                _drop_late(key)
    answer = _for_model(result)
    return {**answer, "late": True} if job else answer

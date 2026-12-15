"""FRIDAY · the owner's manual ear pick (``voice.earEngines``) as the speech worker reads it.

Settings, Voice, Engines (manual) stores one ear per declared language. The renderer sends the pick for the turn's
language as ``ear_pick`` (a registry id); this module turns it into one plan for the turn and, afterwards, into one
plain account of what really happened, so a pick that could not listen is said, never dropped in silence.

Pure: no model, no file, no clock. Only local ears are named here, so a pick can reorder the ears on this PC and can
never send audio anywhere (an unknown id, a cloud ear included, plans nothing). Auto (no pick) changes nothing.
"""

from __future__ import annotations

import re
from typing import Any, NamedTuple

_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

# What the kernel does with the pick.
NONE = ""  # no pick, or one this worker does not know: the usual order, nothing said
DEFAULT = "default"  # the usual order already puts this ear first
SWIFT_FIRST = "swift-first"  # FRIDAY Ear Swift reads before the Hindi ear
ENGLISH_FIRST = "english-first"  # this English ear reads before the others of the English chain
WHISPER_EAR = "whisper-ear"  # the own faster-whisper folder (Hinglish, Hindi backup), no other own ear first
GENERIC = "generic"  # the generic faster-whisper model of this size, no own ear first
UNSUPPORTED = "unsupported"  # a known ear that cannot read this kind of turn here: the usual order, with the reason

# The faster-whisper size rows of the registry, by id.
SIZE_PICKS = {
    "faster-whisper-tiny": "tiny",
    "faster-whisper-base": "base",
    "faster-whisper-small": "small",
    "faster-whisper-medium": "medium",
    "faster-whisper": "large-v3",
    "faster-whisper-large-v3-turbo": "large-v3-turbo",
}

# The engine name a reply carries when that ear heard the turn.
ENGINE_OF = {
    "hindi-ear": "hindi-ear",
    "shruti-ear": "friday-ear-swift",
    "hinglish-ear-pro": "friday-ear-hinglish-pro",
    "hinglish-ear": "hinglish-ear",
    "hindi-fallback-ear": "hindi-fallback-ear",
    "parakeet-ear": "friday-ear-english",
    "moonshine-ear": "friday-ear-quick",
    "moonshine-en": "moonshine-en",
}

# (the owner's listening mode, the picked ear) -> what the worker does. Every other pairing is `UNSUPPORTED`.
_TABLE = {
    ("hi", "hindi-ear"): DEFAULT,
    ("hi", "shruti-ear"): SWIFT_FIRST,
    ("hi", "hindi-fallback-ear"): WHISPER_EAR,
    ("roman", "hinglish-ear-pro"): DEFAULT,
    ("roman", "hinglish-ear"): WHISPER_EAR,
    ("en", "parakeet-ear"): ENGLISH_FIRST,
    ("en", "moonshine-ear"): ENGLISH_FIRST,
    ("en", "moonshine-en"): ENGLISH_FIRST,
}

_MODE_WORDS = {"hi": "Hindi", "roman": "Hinglish", "en": "English"}


class Plan(NamedTuple):
    asked: str  # the pick, or "" when there is none
    action: str  # one of the constants above
    note: str  # why the usual order is used for this turn, or ""
    size: str  # the generic size, for GENERIC


NO_PLAN = Plan("", NONE, "", "")


def clean(value: Any) -> str:
    """The pick as a registry-shaped id, or "" (also for "auto")."""
    text = value.strip() if isinstance(value, str) else ""
    return text if _ID.match(text) and text != "auto" else ""


def plan(value: Any, mode: str) -> Plan:
    """The plan of one turn: ``mode`` is the listen mode of ``hindi_ear.listen_mode`` (hi, roman, en, auto, other)."""
    asked = clean(value)
    if not asked:
        return NO_PLAN
    known = asked in ENGINE_OF or asked in SIZE_PICKS
    if not known:
        return Plan(asked, NONE, "", "")
    if mode not in _MODE_WORDS:
        return Plan(asked, UNSUPPORTED, "a manual ear applies to a declared language; Auto keeps its own order", "")
    if asked in SIZE_PICKS:
        return Plan(asked, GENERIC, "", SIZE_PICKS[asked])
    action = _TABLE.get((mode, asked))
    if action is None:
        return Plan(asked, UNSUPPORTED, f"that ear does not read a {_MODE_WORDS[mode]} turn here", "")
    return Plan(asked, action, "", "")


def account(result: dict, chosen: Plan) -> dict | None:
    """What happened to the pick: ``asked``, ``heardBy`` (the engine of the reply), ``honoured`` and a ``note`` that is
    empty when the picked ear heard the turn and otherwise says why the usual order did. None when nothing was asked
    that this worker knows."""
    if not chosen.asked or chosen.action == NONE:
        return None
    heard = str(result.get("engine") or "")
    if chosen.action == UNSUPPORTED:
        return {"asked": chosen.asked, "heardBy": heard, "honoured": False, "note": chosen.note}
    if chosen.action == GENERIC:
        model = str(result.get("model") or "")
        honoured = heard == "faster-whisper" and model == chosen.size
        note = "" if honoured else f"the {chosen.size} size could not listen, so {model or heard} heard it"
    else:
        honoured = heard == ENGINE_OF.get(chosen.asked)
        note = (
            ""
            if honoured
            else "it is not installed, was refused for memory or could not open, so the usual order heard it"
        )
    return {"asked": chosen.asked, "heardBy": heard, "honoured": honoured, "note": note}


def attach(result: Any, value: Any, mode: str) -> None:
    """Put the account of the pick on a worker reply (a dict) when one was asked; any other reply is left alone."""
    if not isinstance(result, dict) or not result.get("ok"):
        return
    accounted = account(result, plan(value, mode))
    if accounted is not None:
        result["earPick"] = accounted

"""The prompt of a spoken turn, laid out so that a local engine reads almost nothing before the first word.

An engine keeps what it has read as long as the next prompt begins with the same text (llama.cpp's prompt cache, the one
Ollama uses too). A processor reads 100 to 150 tokens a second, so what changes from turn to turn may not stand before
what does not:

  1. the head: who she is, his rules and the voice rules (src/lib/friday/brain/identity.ts), the same in every turn;
  2. the talk so far, which only grows;
  3. the notes of this one answer together with his words, in one message: models with a recurrent or a sliding memory
     (Qwen 3.5, Gemma) can only go back to a point the engine marked, and it marks the start of the last message.

Tool definitions stand in front of everything in most chat templates, so they void all of that. Of 69 spoken lines, 47
carried one to four of them by a match of single words, almost all wrong ("ek joke sunao" got the news headlines). A
turn on this PC therefore carries only what the desktop's own router named for it, and talk carries none. A fixed list,
and tools named in the notes and called in a line of text, were tried with Qwen 3.5 2B on 2026-12-27: it called the
fixed one for "how are you", and with the line of text it invented the answer instead of asking for it.
"""

from __future__ import annotations

#: The line between the head and the notes (src/lib/friday/conversation-style.ts ``SPOKEN_NOTES``).
NOTES_MARK = "Notes for this one answer (facts from FRIDAY, not his words):"
HIS_WORDS = "He says: "
#: The most tool definitions a spoken turn on this PC carries: each is about a second of reading on a processor.
TOOL_LIMIT = 3
#: The conversation a spoken turn may carry: five questions with their answers, a memory block and his words.
TURN_LIMIT = 12

#: The last line of the head of a turn that carries no tool. A small model makes up a battery level without it.
NO_TOOL_RULE = (
    "You have no tool in this answer: never say you opened, set, sent or changed something, and never make up a state "
    "of this PC, his calendar or the weather: only what the notes or the talk say."
)

_LANGUAGE = "Reply language for this turn:"


def _system(messages: list[dict]) -> str:
    return "\n\n".join(
        text for m in messages if m.get("role") == "system" and (text := str(m.get("content") or "").strip())
    )


def is_laid_out(messages: list[dict]) -> bool:
    """True when the system text says where its fixed part ends, so the turn can be laid out for the cache."""
    return any(m.get("role") == "system" and NOTES_MARK in str(m.get("content") or "") for m in messages)


def lay_out(messages: list[dict], rule: str, *, local: bool) -> list[dict]:
    """The same turn with the head first and alone (``rule`` is its last line), and everything that belongs to this one
    answer last. A cloud model gets the notes in a message of their own. The caller's list is never changed."""
    if not messages or not is_laid_out(messages):
        return messages
    head, _, notes = _system(messages).partition(NOTES_MARK)
    last = messages[-1]
    talk = [m for m in messages[:-1] if m.get("role") != "system"]
    # What was recalled for this turn is a user message of its own right before his words (router.memory_message).
    recalled = talk.pop() if talk and str(talk[-1].get("content") or "").startswith("Relevant memory:") else None
    lines = [line for line in notes.strip().split("\n") if not line.startswith(_LANGUAGE)]
    language = [line for line in notes.split("\n") if line.startswith(_LANGUAGE)][-1:]
    if recalled:
        lines.append(str(recalled.get("content") or ""))
    # Small models follow what they read last: the language of the answer stands right before his words.
    block = "\n".join([NOTES_MARK, *lines, *language]).strip()
    first = {"role": "system", "content": f"{head.strip()}\n\n{rule}"}
    said = last.get("content")
    if local and isinstance(said, str):
        return [first, *talk, {**last, "content": f"{block}\n\n{HIS_WORDS}{said}"}]
    return [first, *talk, {"role": "user", "content": block}, last]

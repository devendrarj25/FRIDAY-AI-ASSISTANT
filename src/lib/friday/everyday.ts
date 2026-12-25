import { resetCorrections } from "./asr-bias";
import { arcSnapshot, forgetArc, recallArc } from "./conversation-arc";
import { resetStyleCorrection } from "./response-policy";
import { understandSpoken } from "./speech-understand";
import { addOpenLoop } from "./brain/open-loops";
import { retrievalTerms } from "./brain/retrieval";
import { memory } from "./self/memory-engine";
import { forgetVerified, whatDidYouUse } from "./self/memory-controls";

export type EverydayPlan = {
  kind: "note" | "draft" | "digest" | "convert" | "calendar" | "calc" | "recall" | "forget";
  text: string;
  needsApproval: boolean;
  undo: boolean;
};

/** How long a recalled memory stays "that" for a spoken "forget that". */
const FORGET_TARGET_MS = 10 * 60_000;
// "don't forget that" is the opposite of a command, so the cue must not follow a negation. JS \b is ASCII-only,
// so the Devanagari cues carry no \b.
const FORGET_ALL =
  /(?<!\b(?:don'?t|do not|never|mat|kabhi na)\s+)(?:\b(?:bhool jao sab|forget everything|forget all)\b|सब भूल जाओ)/i;
const FORGET_LAST =
  /(?<!\b(?:don'?t|do not|never|mat|kabhi na)\s+)(?:\b(?:bhool jao|forget that)\b|भूल जाओ)/i;
// "what did you use" asks which stored memory the last answer drew on; the recall packet answers it with real ids.
const USED_CUE =
  /^\s*what did you use\s*\??\s*$|\b(?:what|which) memor(?:y|ies) did you use\b|\bwhat did you use from memory\b|\bkya (?:tum |aap )?yaad se bol rahe ho?\b|क्या (?:तुम |आप )?याद से बोल रहे हो/i;
const RECALL_CUE = /\byaad hai\b|याद है/i;
const NOTE_WITH_FACT = /\b(?:yaad rakh(?:na|o)?|याद रख(?:ना|ो)?)(?:\s+(?:ki|कि))?\s+\S/i;

/** A line that is only an amount and its unit ("dhai ghante", "do kilo", "haan paanch minute"). */
const AMOUNT_ONLY =
  /^(?:(?:haan|ha|yes|bas|sirf|only|about|lagbhag)\s+)?[\w.]+\s+(?:ghante|ghanta|minute|min|kilo)(?:\s+(?:ka|ki|ke|hai|bas))?[.!]*$/i;

function recallFromArc(value: string): EverydayPlan | null {
  const notes = arcSnapshot();
  const rest = retrievalTerms(value.replace(RECALL_CUE, " "));
  const hit = rest.length
    ? [...notes].reverse().find((note) => {
        const topic = new Set(retrievalTerms(note.topic));
        return rest.some((word) => topic.has(word));
      })
    : notes[notes.length - 1];
  if (!hit) return null;
  const last = recallArc(0);
  const age = last && last.text === hit.topic ? last.age : "age unknown";
  return {
    kind: "recall",
    text: `Saved earlier (${age}, ${hit.source}): ${hit.topic}`,
    needsApproval: false,
    undo: false,
  };
}

function forgetThat(now: number): EverydayPlan {
  const recent = memory.lastRetrieval();
  const id = recent.ids[0];
  const target =
    id && now - recent.at <= FORGET_TARGET_MS
      ? memory.getSnapshot().items.find((item) => item.id === id)
      : undefined;
  if (target) {
    // The purge itself runs now; the read-back of every store finishes behind it and is shown on the Memory page.
    void forgetVerified({ id: target.id });
    return {
      kind: "forget",
      text: `Forgot "${target.title}" everywhere: memory, knowledge and the vector copy.`,
      needsApproval: false,
      undo: false,
    };
  }
  const note = forgetArc("last");
  return {
    kind: "forget",
    text: note
      ? "Dropped the last session note. It was not a saved memory."
      : "Nothing matched, so nothing was forgotten.",
    needsApproval: false,
    undo: false,
  };
}

export function everydayPlan(text: string, now: number = Date.now()): EverydayPlan | null {
  const value = String(text || "").trim();
  if (!value) return null;
  // A question about a remembered fact is the brain's job (memory.retrieve). Only a note from this session
  // answers here, and only when one matches; otherwise nothing is claimed and the turn goes on.
  if (USED_CUE.test(value)) {
    return { kind: "recall", text: whatDidYouUse().text, needsApproval: false, undo: false };
  }
  if (RECALL_CUE.test(value)) return recallFromArc(value);
  if (FORGET_ALL.test(value)) {
    const removed = forgetArc("all");
    resetCorrections();
    resetStyleCorrection();
    return {
      kind: "forget",
      text: removed
        ? "Cleared the session notes and corrections. Your saved memories stay; forget them one at a time."
        : "Cleared the corrections. Your saved memories stay; forget them one at a time.",
      needsApproval: false,
      undo: false,
    };
  }
  if (FORGET_LAST.test(value)) return forgetThat(now);
  // "chrome kholo" and "open notepad" are not answered here: nothing is opened by this file, so it says nothing
  // and the real tool path (approval, undo journal) handles the request.
  if (/\b(calendar|kalender)\b/i.test(value) && /\b(add|daal|daalo|meeting)\b/i.test(value)) {
    return {
      kind: "calendar",
      text: "Calendar draft only. Adding it waits for your approval.",
      needsApproval: true,
      undo: true,
    };
  }
  // Only the sum itself: "resize a.png to 800x600" or "cut 3 into 4 parts" is a request, not a product.
  const product =
    /^(?:(?:what(?:'s| is)|calculate|how much is)\s+)?(\d+)\s*(?:times|x|into)\s*(\d+)(?:\s+(?:kitna|kya)(?:\s+(?:hota|hua))?(?:\s+hai)?)?\s*[?.!=]*$/i.exec(
      value,
    );
  if (product) {
    const left = Number(product[1]);
    const right = Number(product[2]);
    return {
      kind: "calc",
      text: `${left * right}.`,
      needsApproval: false,
      undo: false,
    };
  }
  const spoken = understandSpoken(value);
  // "5 minute" alone is noted; with a thing to do ("10 minute ka timer", "10 kilo kitne pound") it is a request.
  if (spoken.quantity != null && spoken.unit && AMOUNT_ONLY.test(value)) {
    return {
      kind: "note",
      text: `Noted ${spoken.quantity} ${spoken.unit}.`,
      needsApproval: false,
      undo: true,
    };
  }
  // "yaad rakhna <fact>" is a request to remember that fact: the settings path stages it and asks to confirm.
  if (NOTE_WITH_FACT.test(value)) return null;
  if (/\b(note this|yaad rakhna|likh lo)\b/i.test(value)) {
    addOpenLoop("task", value.slice(0, 200));
    return {
      kind: "note",
      text: "Saved on the open-loop list. Nothing was deleted.",
      needsApproval: false,
      undo: true,
    };
  }
  if (/\b(draft (?:a |the |this )?(?:message|text)|message likho)\b/i.test(value)) {
    return {
      kind: "draft",
      text: "Draft only. Sending waits for your approval.",
      needsApproval: true,
      undo: true,
    };
  }
  if (/\bwhat did you do today|aaj kya kiya\b/i.test(value)) {
    return {
      kind: "digest",
      text: "Today's record is the Tasks digest: done, waiting, undone, and tomorrow.",
      needsApproval: false,
      undo: false,
    };
  }
  return null;
}

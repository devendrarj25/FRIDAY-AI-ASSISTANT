/**
 * FRIDAY - speech markup for the voices that take SSML (Azure Speech and the Windows system voice).
 *
 * One builder, so both speak the same identity: a pace, a pitch offset and a few delivery cues, all as plain numbers
 * that are clamped here again (the renderer clamps them first; a value that arrives from anywhere is bounded once
 * more). Nothing a model wrote is ever passed on as markup:
 *
 *   - the text is escaped, so `<`, `&` and quotes are only ever text;
 *   - the only cues read from it are the allow-listed delivery tags (`[warm]`, `[soft]`, `[pause:300]`, ...), each
 *     of which becomes a fixed element built here from digits and words of this file, never from the text;
 *   - a tag is never spoken: an unknown bracket word stays text, a known one is consumed;
 *   - a pause becomes `<break time="Nms"/>`, N a whole number up to 2000.
 *
 * Pure functions: no process, no file, no network.
 */

const MAX_PAUSE_MS = 2000;
const PITCH_MAX_ST = 2;
const RATE_MIN = 0.5;
const RATE_MAX = 2;

const escapeXml = (text) =>
  String(text).replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c],
  );

const clamp = (value, min, max, fallback) => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const TAG = /\[(warm|soft|excited|calm|breath|sigh|laugh-soft|slow|fast|pause(?::(\d{1,4}))?)\]/gi;

/** What a style cue does to the clause after it, as relative prosody (percent and semitones are the SSML units). */
const STYLE_PROSODY = Object.freeze({
  warm: { rate: -3 },
  soft: { volume: "soft" },
  calm: { rate: -8 },
  excited: { rate: 8, pitchSt: 1 },
  slow: { rate: -15 },
  fast: { rate: 15 },
});

/** A cue that is a short silence instead of a voice change. `laugh-soft` has no sound in SSML and is dropped. */
const BREAK_CUES = Object.freeze({ breath: 250, sigh: 400, "laugh-soft": 0 });

const signed = (n, unit) => `${n >= 0 ? "+" : "-"}${Math.abs(Math.round(n * 10) / 10)}${unit}`;

/** The pace as the relative percent SSML takes (0.5 to 2.0 times: -50% to +100%). */
function ratePercent(rate) {
  const value = clamp(rate, RATE_MIN, RATE_MAX, 1);
  return Math.round((value - 1) * 100);
}

/**
 * The text as ordered pieces: `{ kind: "text", text, cue }` (the words, and the style cue that applies to them) and
 * `{ kind: "pause", ms }`. Every tag is consumed.
 */
function splitDeliveryText(text) {
  const source = String(text ?? "");
  const pieces = [];
  let cue = "";
  let at = 0;
  const push = (chunk) => {
    if (!chunk.trim()) return;
    pieces.push({ kind: "text", text: chunk, cue });
    cue = "";
  };
  for (const found of source.matchAll(TAG)) {
    push(source.slice(at, found.index));
    at = found.index + found[0].length;
    const word = String(found[1]).toLowerCase();
    if (word.startsWith("pause")) {
      const ms = found[2] === undefined ? 400 : Math.min(MAX_PAUSE_MS, Number(found[2]));
      if (ms > 0) pieces.push({ kind: "pause", ms });
    } else if (Object.prototype.hasOwnProperty.call(BREAK_CUES, word)) {
      const ms = BREAK_CUES[word];
      if (ms > 0) pieces.push({ kind: "pause", ms });
    } else {
      cue = word;
    }
  }
  push(source.slice(at));
  return pieces;
}

/** The same text for an engine with no markup: every tag removed, a pause kept as punctuation (never spoken). */
function plainWithPauses(text) {
  const out = splitDeliveryText(text)
    .map((piece) => (piece.kind === "pause" ? (piece.ms >= 700 ? ". " : ", ") : piece.text))
    .join(" ")
    .replace(/\s+([,.])/g, "$1")
    .replace(/([,.])\s*([,.])+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return out;
}

/** One `<prosody>` open and close tag for a set of relative values, or empty strings when nothing changes. */
function prosodyTags({ rate, pitchSt, volume }) {
  const attrs = [];
  if (Number.isFinite(rate) && rate !== 0)
    attrs.push(`rate="${signed(clamp(rate, -50, 100, 0), "%")}"`);
  if (Number.isFinite(pitchSt) && Math.abs(pitchSt) >= 0.05)
    attrs.push(`pitch="${signed(clamp(pitchSt, -PITCH_MAX_ST, PITCH_MAX_ST, 0), "st")}"`);
  if (volume === "soft" || volume === "loud") attrs.push(`volume="${volume}"`);
  if (!attrs.length) return { open: "", close: "" };
  return { open: `<prosody ${attrs.join(" ")}>`, close: "</prosody>" };
}

/**
 * The content of a `<voice>` element for this text: every piece escaped, the delivery cues turned into prosody and
 * breaks, the whole wrapped in the identity's pace and pitch. `options.rate` is a multiplier (1 = the voice's own
 * pace); `options.pitchSt` is semitones, bounded to +-2.
 */
function buildVoiceContent(text, options = {}) {
  const base = prosodyTags({
    rate: ratePercent(options.rate ?? 1),
    pitchSt: clamp(options.pitchSt, -PITCH_MAX_ST, PITCH_MAX_ST, 0),
  });
  let body = "";
  for (const piece of splitDeliveryText(text)) {
    if (piece.kind === "pause") {
      body += `<break time="${Math.min(MAX_PAUSE_MS, Math.max(0, Math.round(piece.ms)))}ms"/>`;
      continue;
    }
    const style = STYLE_PROSODY[piece.cue];
    const inner = style ? prosodyTags(style) : { open: "", close: "" };
    body += `${inner.open}${escapeXml(piece.text)}${inner.close}`;
  }
  return `${base.open}${body}${base.close}`;
}

/** True when the text carries a tag, so plain `Speak` is not enough. */
const hasDeliveryCue = (text) => new RegExp(TAG.source, "i").test(String(text ?? ""));

module.exports = {
  buildVoiceContent,
  plainWithPauses,
  splitDeliveryText,
  hasDeliveryCue,
  ratePercent,
  escapeXml,
  MAX_PAUSE_MS,
  PITCH_MAX_ST,
};

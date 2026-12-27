/**
 * FRIDAY · the caption rows of what this PC's voice says (pure).
 *
 * One row is one thing she says: a reply of many sentences or a single line. Its parts are the lines handed to the voice,
 * in order. A part knows three spellings of the same words: `raw` as the answer has them (what the memory of the reply
 * keeps), `shown` in the script he picked (Roman by default) and `spoken` as they went to the voice ("₹500" is said as
 * four words). How far a part is comes from the caption of the playback clock (`spoken-captions.ts`) and from nothing
 * else, so a word is never on the screen before its sound, and a stop leaves the same words on the screen, in the
 * transcript and in memory.
 *
 *   · playing: every word whose sound began is shown;
 *   · held (his voice is being judged): the row stands at the last word heard to its end, and goes on after a nod;
 *   · cut: it stays there for good; a line she never began is a note, so it is shown whole;
 *   · settled: she finished, so the whole answer is shown, also what was only for the screen.
 *
 * No clock, timer or store here.
 */
import { captionWords as inScript, type CaptionScript } from "./roman-caption";

const words = (text: string): string[] => String(text ?? "").match(/\S+/g) ?? [];
const plain = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
/** Above this many cells the words are matched in step instead of one by one. */
const MATCH_CELLS = 60_000;

/** For every shown word, the spoken words it stands for: it begins with number `from` and is over after `to`. */
export type WordSpan = { from: number; to: number };

/** Pairs of the same word in both lists, in order (the longest common run of words). */
function anchors(shown: readonly string[], spoken: readonly string[]): Array<[number, number]> {
  const n = shown.length;
  const m = spoken.length;
  if (!n || !m || n * m > MATCH_CELLS) return [];
  const a = shown.map(plain);
  const b = spoken.map(plain);
  const best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      best[i]![j] =
        a[i] && a[i] === b[j]
          ? best[i + 1]![j + 1]! + 1
          : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) pairs.push([i++, j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * Which spoken words each shown word stands for. The same word in both is its own pair; between two pairs the words are
 * shared out in order, so "₹500" waits for "five" and is over after "rupees". A sign nobody says goes with the word
 * before it.
 */
export function wordSpans(shown: readonly string[], spoken: readonly string[]): WordSpan[] {
  const spans: WordSpan[] = [];
  const gap = (i0: number, i1: number, j0: number, j1: number) => {
    const n = i1 - i0;
    const m = j1 - j0;
    for (let k = 0; k < n; k += 1) {
      if (m > 0) {
        const from = j0 + Math.floor((k * m) / n);
        spans.push({ from, to: Math.max(from + 1, j0 + Math.floor(((k + 1) * m) / n)) });
      } else {
        const last = spans[spans.length - 1];
        spans.push(last ? { ...last } : { from: 0, to: 1 });
      }
    }
    // Spoken words that stand for no shown one belong to the word before them.
    if (n === 0 && m > 0 && spans.length) spans[spans.length - 1]!.to = j1;
  };
  let i = 0;
  let j = 0;
  for (const [a, b] of anchors(shown, spoken)) {
    gap(i, a, j, b);
    spans.push({ from: b, to: b + 1 });
    i = a + 1;
    j = b + 1;
  }
  gap(i, shown.length, j, spoken.length);
  return spans;
}

type PartState = "waiting" | "playing" | "held" | "done";

type Part = {
  key: string;
  raw: string[];
  shown: string[];
  spans: WordSpan[];
  state: PartState;
  /** Shown words now, and the ones heard to their end. */
  lit: number;
  heard: number;
};

type Row = {
  id: string;
  runId: string;
  parts: Part[];
  /** More of this reply may still come. */
  open: boolean;
  /** What stands there once she has finished: the whole answer. */
  whole: string | null;
  /** No voice could say it: it is read, not heard. */
  silent: boolean;
  /** The playback clock has reported on it, so what was heard of it is known here. */
  followed: boolean;
};

/** What the screen shows of a row. `live` while she says it; `text` empty means: nothing was heard yet. */
export type SpeechRowView = {
  id: string;
  runId: string;
  text: string;
  live: boolean;
  /** She finished it (or no voice could say it). */
  settled: boolean;
};

export class SpeechRows {
  private readonly rows = new Map<string, Row>();
  private readonly owner = new Map<string, Row>();
  /** What was heard when a voice was noticed over hers: with the gate, only that much counts if it was a real one. */
  private mark: Map<string, number> | null = null;

  constructor(private readonly publish: (view: SpeechRowView) => void) {}

  has(id: string): boolean {
    return this.rows.has(id);
  }

  /** The row of a reply that is being said, by its run. */
  forRun(runId: string): string {
    for (const row of this.rows.values()) if (runId && row.runId === runId) return row.id;
    return "";
  }

  /** A row for one line, or for a reply (`runId`) whose sentences come one after another. */
  begin(id: string, runId = ""): void {
    if (this.rows.has(id)) return;
    this.rows.set(id, {
      id,
      runId,
      parts: [],
      open: runId !== "",
      whole: null,
      silent: false,
      followed: false,
    });
  }

  /** A line was accepted by the voice queue as `key`. `resume`: it says again what a pause held back. */
  add(
    id: string,
    key: string,
    line: { raw: string; spoken: string; script: CaptionScript },
    resume = false,
  ): void {
    const row = this.rows.get(id);
    if (!row) return;
    const held = resume ? row.parts.filter((part) => part.state === "held") : [];
    const raw = held.length ? held.flatMap((part) => part.raw) : words(line.raw);
    const shown = held.length ? held.flatMap((part) => part.shown) : inScript(raw, line.script);
    if (held.length) row.parts = row.parts.filter((part) => part.state !== "held");
    if (!raw.length) return;
    row.parts.push({
      key,
      raw,
      shown,
      spans: wordSpans(raw, words(line.spoken)),
      state: "waiting",
      // Said again from the start of the sentence: what he read already stays where it is.
      lit: held.reduce((sum, part) => sum + part.heard, 0),
      heard: 0,
    });
    this.owner.set(key, row);
    this.tell(row);
  }

  /** The speaker reached `lit` spoken words of the part, `heard` of them to their end. */
  reach(key: string, lit: number, heard: number): void {
    const row = this.owner.get(key);
    const part = row?.parts.find((item) => item.key === key);
    if (!row || !part || part.state === "done" || part.state === "held") return;
    part.state = "playing";
    row.followed = true;
    const before = part.lit;
    while (part.lit < part.shown.length && part.spans[part.lit]!.from < lit) part.lit += 1;
    while (part.heard < part.shown.length && part.spans[part.heard]!.to <= heard) part.heard += 1;
    if (part.lit !== before) this.tell(row);
  }

  /** The part was said to its end; `sounded` false: no voice could say it. */
  ended(key: string, sounded = true): void {
    const row = this.owner.get(key);
    const part = row?.parts.find((item) => item.key === key);
    if (!row || !part || part.state === "held") return;
    part.state = "done";
    part.lit = part.heard = part.shown.length;
    if (!sounded) row.silent = true;
    if (!this.settleIfOver(row)) this.tell(row);
  }

  /** The answer is complete; `whole` stands there as soon as she has said what she says of it. */
  finish(id: string, whole: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    row.open = false;
    row.whole = whole;
    this.settleIfOver(row);
  }

  /** A voice is heard over hers: remember what was heard at full loudness, or forget it (`false`: it was nothing). */
  noteVoiceOver(on: boolean): void {
    if (!on) {
      this.mark = null;
      return;
    }
    if (this.mark) return;
    this.mark = new Map();
    for (const row of this.rows.values())
      for (const part of row.parts) this.mark.set(part.key, part.heard);
  }

  /** She pauses to hear what he says. Lines the queue keeps (`kept`: an open question) wait for their turn. */
  hold(kept: ReadonlySet<string> = new Set()): void {
    for (const row of this.rows.values()) {
      for (const part of row.parts) {
        if (kept.has(part.key)) {
          part.state = "waiting";
          part.lit = part.heard = 0;
          continue;
        }
        const heard = this.mark?.get(part.key) ?? (this.mark ? 0 : part.heard);
        if (part.state === "done" && heard >= part.shown.length) continue;
        part.state = "held";
        part.heard = Math.min(part.heard, heard);
        part.lit = part.heard;
      }
      this.tell(row);
    }
    this.mark = null;
  }

  /** Her voice was stopped for good: every row ends at the last word that was heard. */
  cut(kept: ReadonlySet<string> = new Set()): void {
    this.hold(kept);
    for (const row of [...this.rows.values()]) {
      if (row.parts.some((part) => part.state === "waiting")) continue;
      const cut = row.parts.some((part) => part.state === "held");
      if (!cut && !row.open) this.settle(row);
      else if (row.runId || this.heardWords(row) > 0) this.close(row, this.text(row, "shown"));
      // A line of its own that she never began: a note he can still read.
      else this.settle(row);
    }
  }

  /** The reply was rewritten: it is said again from its first word. */
  restart(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    for (const part of row.parts) this.owner.delete(part.key);
    row.parts = [];
  }

  /** No sound will come for these rows any more (the voice engine was reset): the words are shown instead. */
  settleAll(): void {
    for (const row of [...this.rows.values()]) this.settle(row);
  }

  /** The heard words of a reply as its answer has them: what the memory of the reply keeps. Null: not known here. */
  heardOf(runId: string): string | null {
    const row = this.rows.get(this.forRun(runId));
    return row?.followed ? this.text(row, "raw") : null;
  }

  /** The row that was paused in the middle of a line: what is said again goes on there. */
  heldRow(): string {
    for (const row of this.rows.values())
      if (row.parts.some((part) => part.state === "held")) return row.id;
    return "";
  }

  /** Lines the queue let go of (an older progress line, a hold line that came too late): he reads them instead. */
  sweep(alive: ReadonlySet<string>): void {
    for (const row of [...this.rows.values()])
      for (const part of [...row.parts])
        if (part.state === "waiting" && !alive.has(part.key)) this.ended(part.key);
  }

  /** The captions were cleared: nothing of these rows comes back. */
  forget(): void {
    this.rows.clear();
    this.owner.clear();
    this.mark = null;
  }

  private heardWords(row: Row): number {
    return row.parts.reduce((sum, part) => sum + part.heard, 0);
  }

  private text(row: Row, as: "raw" | "shown"): string {
    const out: string[] = [];
    for (const part of row.parts) {
      const count = part.state === "held" ? part.heard : as === "raw" ? part.heard : part.lit;
      out.push(...part[as].slice(0, count));
      if (count < part.shown.length) break;
    }
    return out.join(" ");
  }

  private settleIfOver(row: Row): boolean {
    if (row.open || row.parts.some((part) => part.state !== "done")) return false;
    this.settle(row);
    return true;
  }

  private settle(row: Row): void {
    this.close(row, row.whole ?? row.parts.flatMap((part) => part.shown).join(" "), true);
  }

  private close(row: Row, text: string, settled = false): void {
    this.rows.delete(row.id);
    for (const part of row.parts) this.owner.delete(part.key);
    this.publish({ id: row.id, runId: row.runId, text, live: false, settled });
  }

  private tell(row: Row): void {
    this.publish({
      id: row.id,
      runId: row.runId,
      text: row.silent
        ? row.parts.flatMap((part) => part.shown).join(" ")
        : this.text(row, "shown"),
      live: true,
      settled: false,
    });
  }
}

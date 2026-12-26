/**
 * FRIDAY · the caption of a streamed answer, word by word with the sound (pure).
 *
 * A Live engine sends sound and words on their own schedules and names no time for any word. This keeps, for one answer,
 * the words so far and how much sound has arrived, and answers one question: which words has the speaker reached? The
 * words are weighed by syllable (Devanagari and Latin alike, `played-text.ts`), so a long word takes longer. It is an
 * ESTIMATE of where each word sits; it can be off by a word or two, but three things always hold:
 *   · a word is never shown before the speaker is `LEAD_MS` from it by that estimate, and nothing is shown in silence;
 *   · the shown part only grows;
 *   · once the answer is complete, its last word comes when the last sound does.
 * At an interruption `cut` freezes the words at the played moment: the same words stay on the screen, in the chat and in
 * memory. No clock, no timer, no speaker here: the caller asks with the milliseconds the speaker really played.
 */
import { ESTIMATED_UNIT_MS, firstWords, pauseUnits, wordUnits } from "./played-text";

/** A word may appear this much before its sound: a frame of the screen and the eye. */
export const LEAD_MS = 80;
/** One syllable of real speech lies between these, whatever the arrival of sound and words suggests. */
const UNIT_MIN_MS = 110;
const UNIT_MAX_MS = 320;

export type LiveCaptionView = {
  /** The words reached so far, exactly as written. */
  text: string;
  words: number;
  /** The whole answer is shown. */
  complete: boolean;
};

export class LiveCaptionClock {
  private text = "";
  private audioMs = 0;
  private ended = false;
  private shown = 0;
  private frozen: string | null = null;
  /** Start of every word in syllable units, and the units of the whole text; made again only when words arrived. */
  private starts: number[] = [];
  private units = 0;
  private stale = false;

  /** A new answer begins; the last one is forgotten. */
  begin(): void {
    this.text = "";
    this.audioMs = 0;
    this.ended = false;
    this.shown = 0;
    this.frozen = null;
    this.starts = [];
    this.units = 0;
    this.stale = false;
  }

  /** All words of the answer the engine has sent (the whole text so far, not a piece). */
  setText(text: string): void {
    if (text === this.text || this.frozen !== null) return;
    this.text = text;
    this.stale = true;
  }

  addAudio(ms: number): void {
    if (ms > 0 && this.frozen === null) this.audioMs += ms;
  }

  /** The engine finished the answer: no more sound or words come. */
  end(): void {
    this.ended = true;
  }

  get fullText(): string {
    return this.text.trim();
  }

  get receivedMs(): number {
    return this.audioMs;
  }

  private weigh(): void {
    if (!this.stale) return;
    this.stale = false;
    this.starts = [];
    let at = 0;
    for (const token of this.text.match(/\S+/g) ?? []) {
      this.starts.push(at);
      at += wordUnits(token) + pauseUnits(token);
    }
    this.units = at;
  }

  /** Milliseconds one unit takes: exact once everything arrived, held to what a mouth can do while it still comes. */
  private unitMs(): number {
    if (this.units <= 0) return ESTIMATED_UNIT_MS;
    const even = this.audioMs / this.units;
    if (this.ended) return even;
    return Math.min(UNIT_MAX_MS, Math.max(UNIT_MIN_MS, even));
  }

  /** What the caption shows when the speaker has played `playedMs` of this answer. */
  at(playedMs: number): LiveCaptionView {
    if (this.frozen !== null)
      return { text: this.frozen, words: this.shown, complete: this.frozen === this.fullText };
    this.weigh();
    const total = this.starts.length;
    if (playedMs > 0 && total) {
      const done = this.ended && playedMs >= this.audioMs - 1;
      if (done) this.shown = total;
      else {
        const reached = (playedMs + LEAD_MS) / this.unitMs();
        while (this.shown < total && (this.starts[this.shown] ?? 0) <= reached) this.shown += 1;
      }
    }
    return {
      text: firstWords(this.text, this.shown).trimStart(),
      words: this.shown,
      complete: this.ended && this.shown >= total,
    };
  }

  /** The answer was cut when the speaker had played `playedMs`: these words are what was heard, for good. */
  cut(playedMs: number): string {
    const view = this.at(playedMs);
    this.frozen = view.text;
    return view.text;
  }
}

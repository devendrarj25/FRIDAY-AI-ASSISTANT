/**
 * FRIDAY · captions that run with the sound.
 *
 * Every clause FRIDAY speaks is opened here by the player that plays it, with the words as they are shown, how each is
 * spoken (Devanagari for a Roman Hindi word, a number in words) and where each begins on the clause's own clock. What is
 * lit is read from the playback clock alone: a word is lit when the speaker has reached it, never because it was
 * written, made or sent. The same list serves this PC's voice, a cloud voice and the system voice.
 *
 * When her voice is stopped, the caption is cut to the words that were heard to their end, by the same rule the memory
 * of the reply uses (`PlayedTextTracker`): sound, caption and memory end at the same word.
 *
 * `read()` gives the caption of this moment and may be called on every frame. `subscribe` calls back when a word is lit
 * or a clause opens, closes or is cut; between those moments nothing runs.
 */

import { estimateWordTimes } from "./played-text";

export type SpokenWord = {
  /** The word as it is shown. */
  shown: string;
  /** The word as it is spoken; the same as `shown` when the voice reads it as written. */
  said: string;
  /** Where it begins and ends on the clause's own clock, in milliseconds; Infinity while the voice has not got there. */
  startMs: number;
  endMs: number;
};

export type CaptionClause = {
  id: number;
  /** The line of the speech queue this clause belongs to ("" for a clause nobody named, a test line for example). */
  line: string;
  words: readonly SpokenWord[];
  /** Words whose sound has begun. */
  lit: number;
  /** Words heard to their end. */
  heard: number;
  /** The clause was played to its end. */
  done: boolean;
};

export type SpokenCaption = {
  /** The reply these clauses belong to. */
  replyId: string;
  clauses: readonly CaptionClause[];
  /** The lit words of the whole reply so far, as they are shown. */
  text: string;
  /** The same words as they are spoken (Hindi in Devanagari). */
  said: string;
  /** A clause is being played now. */
  speaking: boolean;
  /** Her voice was stopped before the end: `text` ends at the last word that was heard. */
  cut: boolean;
};

/** Where a clause's clock stands: the milliseconds of it the speaker has played. */
export type CaptionClock = () => number;

export type ClauseCaption = {
  /** The voice reached word `index`: it begins at `startMs`. A word it skipped begins there too. */
  begins: (index: number, startMs: number, said?: string) => void;
  /** All times are known now (the clause is made to its end). */
  times: (rows: ReadonlyArray<{ startMs: number; endMs: number; said?: string }>) => void;
  /** Played to its end. */
  end: () => void;
  /** Its voice broke off after `count` words: the rest is not part of it (another clause says it). */
  keep: (count: number) => void;
  /** It never made a sound: it leaves the caption. */
  drop: () => void;
};

type OpenClause = {
  id: number;
  line: string;
  words: SpokenWord[];
  clock: CaptionClock;
  /** The length of a clause whose voice gives no word times: the words are spread over it once it is known. */
  length: (() => number) | null;
  done: boolean;
  cutAt: number | null;
};

export type CaptionTimers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

const realTimers: CaptionTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** A listener is asked again at most this often, and at least this often while the clock is behind its word. */
const MIN_WAIT_MS = 8;
const MAX_WAIT_MS = 500;
/** While a clip does not know its length yet (an audio element that is still loading). */
const LENGTH_WAIT_MS = 40;
/** A reply longer than this keeps its newest clauses. */
const MAX_CLAUSES = 400;

export const captionWords = (text: string): string[] => text.match(/\S+/g) ?? [];

export class SpokenCaptions {
  private replyId = "";
  private line = "";
  private clauses: OpenClause[] = [];
  private cut = false;
  private nextId = 1;
  private readonly listeners = new Set<(caption: SpokenCaption) => void>();
  private timer: unknown = null;
  private told = "";

  constructor(private readonly timers: CaptionTimers = realTimers) {}

  /** A reply starts: the caption of the one before it is gone. The same id again keeps what is there. */
  begin(replyId: string, force = false): void {
    if (!force && replyId === this.replyId) return;
    this.replyId = replyId;
    this.clauses = [];
    this.cut = false;
    this.changed();
  }

  /** The clauses opened from now on belong to this line of the speech queue. */
  setLine(line: string): void {
    this.line = line;
  }

  /**
   * A clause starts to play. `words` are the shown words, `clock` the milliseconds of it that were really played (the
   * audio clock less the speaker's own delay). Times come at once in `times` or one by one through `begins`.
   */
  open(input: {
    words: readonly string[];
    clock: CaptionClock;
    times?: ReadonlyArray<{ startMs: number; endMs: number; said?: string }>;
    length?: () => number;
  }): ClauseCaption {
    const clause: OpenClause = {
      id: this.nextId,
      line: this.line,
      words: input.words.map((shown) => ({
        shown,
        said: shown,
        startMs: Number.POSITIVE_INFINITY,
        endMs: Number.POSITIVE_INFINITY,
      })),
      clock: input.clock,
      length: input.length ?? null,
      done: false,
      cutAt: null,
    };
    this.nextId += 1;
    this.cut = false;
    this.clauses.push(clause);
    if (this.clauses.length > MAX_CLAUSES)
      this.clauses.splice(0, this.clauses.length - MAX_CLAUSES);
    const live = () => !clause.done && clause.cutAt === null && this.clauses.includes(clause);
    const handle: ClauseCaption = {
      begins: (index, startMs, said) => {
        if (!live() || !Number.isInteger(index) || index < 0 || !Number.isFinite(startMs)) return;
        const last = Math.min(index, clause.words.length - 1);
        for (let k = last; k >= 0; k -= 1) {
          const word = clause.words[k]!;
          if (Number.isFinite(word.startMs)) {
            if (!Number.isFinite(word.endMs)) word.endMs = Math.max(word.startMs, startMs);
            break;
          }
          word.startMs = startMs;
          if (k < last) word.endMs = startMs;
        }
        if (said && last === index) clause.words[last]!.said = said;
        this.changed();
      },
      times: (rows) => {
        if (!live()) return;
        rows.slice(0, clause.words.length).forEach((row, k) => {
          if (!Number.isFinite(row.startMs) || !Number.isFinite(row.endMs)) return;
          const word = clause.words[k]!;
          word.startMs = row.startMs;
          word.endMs = Math.max(row.startMs, row.endMs);
          if (row.said) word.said = row.said;
        });
        this.changed();
      },
      end: () => {
        if (!live()) return;
        clause.done = true;
        this.changed();
      },
      keep: (count) => {
        if (!live()) return;
        clause.words.length = Math.max(0, Math.min(clause.words.length, Math.floor(count)));
        this.changed();
      },
      drop: () => {
        const at = this.clauses.indexOf(clause);
        if (at < 0) return;
        this.clauses.splice(at, 1);
        this.changed();
      },
    };
    if (input.times) handle.times(input.times);
    else this.changed();
    return handle;
  }

  /**
   * Her voice was stopped now. The clause that was playing keeps the words heard to their end, and nothing after it
   * is shown. Call it before the player is flushed, while its clock still stands at the moment of the stop.
   */
  stop(): SpokenCaption {
    let open = false;
    for (const clause of this.clauses) {
      if (clause.done || clause.cutAt !== null) continue;
      clause.cutAt = open ? 0 : this.count(clause, "endMs");
      open = true;
    }
    if (open) this.cut = true;
    this.changed();
    return this.read();
  }

  /** The caption of this moment. */
  read(): SpokenCaption {
    const text: string[] = [];
    const said: string[] = [];
    let speaking = false;
    const clauses = this.clauses.map((clause): CaptionClause => {
      const all = clause.words.length;
      const heard = clause.done ? all : (clause.cutAt ?? this.count(clause, "endMs"));
      const lit = clause.done ? all : (clause.cutAt ?? this.count(clause, "startMs"));
      if (!clause.done && clause.cutAt === null) speaking = true;
      for (const word of clause.words.slice(0, lit)) {
        text.push(word.shown);
        said.push(word.said);
      }
      return {
        id: clause.id,
        line: clause.line,
        words: clause.words,
        lit,
        heard,
        done: clause.done,
      };
    });
    return {
      replyId: this.replyId,
      clauses,
      text: text.join(" "),
      said: said.join(" "),
      speaking,
      cut: this.cut,
    };
  }

  subscribe(listener: (caption: SpokenCaption) => void): () => void {
    this.listeners.add(listener);
    this.arm();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.disarm();
    };
  }

  /** How many words have begun (`startMs`) or ended (`endMs`) by now. */
  private count(clause: OpenClause, edge: "startMs" | "endMs"): number {
    const at = this.at(clause);
    // Nothing is lit before the first sample is out of the speaker.
    if (!(at > 0)) return 0;
    this.spread(clause);
    let n = 0;
    while (n < clause.words.length && clause.words[n]![edge] <= at) n += 1;
    return n;
  }

  /** Words without times of their own, once the length of the clause is known: by weight, as the record counts them. */
  private spread(clause: OpenClause): void {
    const length = clause.length?.() ?? 0;
    if (!(length > 0) || !Number.isFinite(length)) return;
    clause.length = null;
    const rows = estimateWordTimes(clause.words.map((word) => word.shown).join(" "), length);
    rows.forEach((row, k) => {
      const word = clause.words[k];
      if (word) Object.assign(word, { startMs: row.startMs, endMs: row.endMs });
    });
  }

  private at(clause: OpenClause): number {
    try {
      const at = Number(clause.clock());
      return Number.isFinite(at) ? at : 0;
    } catch {
      return 0;
    }
  }

  /** What a listener would see differently: the clauses, their lit words and whether it was cut. */
  private changed(): void {
    if (!this.listeners.size) return;
    const caption = this.read();
    const key = JSON.stringify([
      caption.replyId,
      caption.cut,
      caption.clauses.map((clause) => [clause.id, clause.lit, clause.done]),
    ]);
    if (key !== this.told) {
      this.told = key;
      for (const listener of [...this.listeners]) {
        try {
          listener(caption);
        } catch {
          /* one listener never stops the caption for the others */
        }
      }
    }
    this.arm();
  }

  /** Wake up when the next word is due, and not before. */
  private arm(): void {
    this.disarm();
    if (!this.listeners.size) return;
    const clause = this.clauses.find((row) => !row.done && row.cutAt === null);
    if (!clause) return;
    const next = clause.words[this.count(clause, "startMs")];
    if (!next) return; // all its words are lit: its end or the next clause calls back
    const wait = next.startMs - this.at(clause);
    const ms = Number.isFinite(wait) ? wait : clause.length ? LENGTH_WAIT_MS : MAX_WAIT_MS;
    this.timer = this.timers.setTimeout(
      () => {
        this.timer = null;
        this.changed();
      },
      Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, ms)),
    );
  }

  private disarm(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The one caption of the page: what FRIDAY is saying right now, whatever voice says it. */
export const spokenCaptions = new SpokenCaptions();

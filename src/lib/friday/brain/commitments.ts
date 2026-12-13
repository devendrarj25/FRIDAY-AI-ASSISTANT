/**
 * FRIDAY · promises she made in an answer, and what the owner asked her to remind him of
 *
 * "I'll remind you tomorrow", "main kal bata dungi". When an accepted answer promises something later, the
 * promise is kept in the conversation's commitments so the next turn, the digest and the open-loop list can see
 * it, and she does not forget what she said she would do. Only the first-person future in the answer counts; a
 * quoted line or a question does not.
 *
 * `promisesIn` is pure. The rest of this file is the commitment book: a promise or a "kal 5 baje Rahul ko call yaad
 * dilana" becomes a row (the `commitments` table, `self/memory-tables.ts`) with a due time read by the shared time
 * reader, an expiry (30 days by default), a status (open, done, dropped, expired), and a review window after it is
 * closed before it is archived. A row is surfaced once, by the digest job, when it is due.
 */

import { dueFromText } from "../speech-parse";
import { MirroredTable, type TableDeps, defaultTableDeps } from "../self/memory-tables";
import { scrubState } from "../persist";
import { peopleMemory } from "./people-memory";

const PROMISE =
  /\b(?:i(?:'ll| will| am going to)|let me)\b[^.?!\n]{3,120}|\bmain\b[^.?!\n]{0,60}\b(?:dunga|dungi|karunga|karungi|bataunga|batati|bhejunga|bhejungi|yaad dilaunga|yaad dilaungi)\b[^.?!\n]{0,40}/gi;

/** Up to two promises, trimmed, from an accepted answer. */
export function promisesIn(answer: string): string[] {
  const text = String(answer || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^>.*$/gm, " ");
  const found: string[] = [];
  for (const match of text.matchAll(PROMISE)) {
    const line = match[0].replace(/\s+/g, " ").trim();
    if (line.length >= 12 && !found.includes(line)) found.push(line.slice(0, 160));
    if (found.length === 2) break;
  }
  return found;
}

/* ------------------------------------------------------------------ the commitment book */

export type CommitmentStatus = "open" | "done" | "dropped" | "expired";

export type Commitment = {
  id: string;
  text: string;
  who: string;
  dueAt: number | null;
  expiresAt: number | null;
  status: CommitmentStatus;
  sourceRef: string;
  createdAt: number;
  closedAt: number | null;
  /** When the digest job offered it (once). */
  surfacedAt: number | null;
  updatedAt: number;
};

export const COMMITMENTS_KEY = "friday.memory.commitments.v1";
export const COMMITMENTS_ARCHIVE_KEY = "friday.memory.commitments.archive.v1";
/** A commitment nobody closed expires this long after it was made (or a day after its due time, if later). */
export const COMMITMENT_TTL_MS = 30 * 86_400_000;
/** A closed commitment stays on the list this long, then it is archived. */
export const COMMITMENT_REVIEW_MS = 14 * 86_400_000;
const ARCHIVE_CAP = 200;
const DAY = 86_400_000;

const STATUSES: readonly CommitmentStatus[] = ["open", "done", "dropped", "expired"];

export function commitmentRow(raw: Record<string, unknown>): Commitment | null {
  const id = typeof raw["id"] === "string" ? raw["id"] : "";
  const text = typeof raw["text"] === "string" ? raw["text"] : "";
  const status = STATUSES.find((entry) => entry === raw["status"]);
  if (!id || !text || !status) return null;
  const num = (...keys: string[]): number | null => {
    for (const key of keys) if (typeof raw[key] === "number") return raw[key] as number;
    return null;
  };
  const str = (...keys: string[]): string => {
    for (const key of keys) if (typeof raw[key] === "string") return raw[key] as string;
    return "";
  };
  return {
    id,
    text,
    who: str("who"),
    dueAt: num("due_at", "dueAt"),
    expiresAt: num("expires_at", "expiresAt"),
    status,
    sourceRef: str("source_ref", "sourceRef"),
    createdAt: num("created_at", "createdAt") ?? 0,
    closedAt: num("closed_at", "closedAt"),
    surfacedAt: num("surfaced_at", "surfacedAt"),
    updatedAt: num("updated_at", "updatedAt") ?? 0,
  };
}

const encodeCommitment = (c: Commitment): Record<string, unknown> => ({
  id: c.id,
  text: c.text,
  who: c.who,
  due_at: c.dueAt,
  expires_at: c.expiresAt,
  status: c.status,
  source_ref: c.sourceRef,
  created_at: c.createdAt,
  closed_at: c.closedAt,
  surfaced_at: c.surfacedAt,
  updated_at: c.updatedAt,
});

const fold = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A short stable key for a sentence (djb2): the same words always give the same source reference. */
function sentenceKey(text: string): string {
  let hash = 5381;
  for (const ch of fold(text)) hash = ((hash << 5) + hash + ch.codePointAt(0)!) >>> 0;
  return hash.toString(36);
}

const REMIND =
  /\b(?:yaad\s*dila(?:na|o|dena|dijiye)?|yaad\s*dilana|remind\s+me|bhool\s*mat\s*jana|bhoolna\s*mat)\b/i;
const CLOSE =
  /\b(?:ho\s*gaya|ho\s*gya|ho\s*gayi|kar\s*diya|kar\s*liya|done|finished|completed?)\b/i;
const TIME_WORDS =
  /\b(?:kal|parso|aaj|subah|shaam|dopahar|raat|savere|tomorrow|today|tonight|morning|evening|at|by|baje|baj|am|pm|[0-9]{1,2}(?::[0-9]{2})?)\b/giu;

/** The words of a reminder without the "remind me" phrase and the time words: "kal 5 baje Rahul ko call yaad dilana" -> "Rahul ko call". */
export function reminderSubject(text: string): string {
  const subject = String(text || "")
    .replace(REMIND, " ")
    .replace(/\b(?:please|plz|mujhe|mere ko|ki|to)\b/giu, " ")
    .replace(TIME_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return subject || String(text || "").trim();
}

const words = (text: string): string[] =>
  fold(text)
    .split(" ")
    .filter((word) => word.length >= 3);

/** The sentence names this commitment: it shares two of its words (one, when it only has one). */
const names = (row: Commitment, named: string[]): boolean => {
  const mine = [...new Set(words(row.text))];
  const shared = mine.filter((word) => named.includes(word)).length;
  return shared >= Math.min(2, mine.length) && shared > 0;
};

export type CommitmentInput = {
  text: string;
  who?: string;
  dueAt?: number | null;
  expiresAt?: number | null;
  sourceRef?: string;
};

export type CommitmentBookDeps = TableDeps & { now?: () => number };

export class CommitmentBook {
  private readonly table: MirroredTable<Commitment>;
  private readonly deps: CommitmentBookDeps;

  constructor(deps: CommitmentBookDeps = defaultTableDeps()) {
    this.deps = deps;
    this.table = new MirroredTable<Commitment>(
      {
        table: "commitments",
        key: COMMITMENTS_KEY,
        keyOf: (row) => row.id,
        encode: encodeCommitment,
        decode: commitmentRow,
      },
      deps,
    );
  }

  private clock(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  subscribe(fn: () => void): () => void {
    return this.table.subscribe(fn);
  }

  async sync(): Promise<void> {
    await this.table.flush();
    await this.table.hydrate();
  }

  list(status?: CommitmentStatus): Commitment[] {
    return this.table
      .list()
      .filter((row) => !status || row.status === status)
      .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.createdAt - b.createdAt);
  }

  private archived(): Commitment[] {
    const saved = this.deps.load<{ rows?: Commitment[] }>(COMMITMENTS_ARCHIVE_KEY);
    return Array.isArray(saved?.rows) ? saved.rows : [];
  }

  /** Make one. The same sentence (same source reference) is never stored twice, open or closed or archived. */
  add(input: CommitmentInput, now = this.clock()): Commitment | null {
    const text = String(input.text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
    if (!text) return null;
    const sourceRef = input.sourceRef || `said:${sentenceKey(text)}`;
    const seen = [...this.table.list(), ...this.archived()].find(
      (row) =>
        row.sourceRef === sourceRef || (row.status === "open" && fold(row.text) === fold(text)),
    );
    if (seen) return seen;
    const dueAt = input.dueAt ?? null;
    const row: Commitment = {
      id: `commitment-${now.toString(36)}-${sentenceKey(sourceRef + text)}`,
      text,
      who: input.who ?? peopleMemory().mentioned(text)[0]?.name ?? "",
      dueAt,
      expiresAt:
        input.expiresAt ?? Math.max(now + COMMITMENT_TTL_MS, dueAt === null ? 0 : dueAt + DAY),
      status: "open",
      sourceRef,
      createdAt: now,
      closedAt: null,
      surfacedAt: null,
      updatedAt: now,
    };
    this.table.put(row);
    return row;
  }

  /** "kal 5 baje Rahul ko call yaad dilana": a row with the due time the shared reader finds in it. */
  captureFromUtterance(utterance: string, now = this.clock()): Commitment | null {
    const said = String(utterance || "").trim();
    if (!said || said.length > 400 || !REMIND.test(said)) return null;
    const subject = reminderSubject(said);
    return this.add(
      {
        text: subject,
        dueAt: dueFromText(said, now, { defaultHour: 9 }),
        sourceRef: `said:${sentenceKey(said)}`,
      },
      now,
    );
  }

  private close(row: Commitment, status: "done" | "dropped" | "expired", now: number): Commitment {
    const next = { ...row, status, closedAt: now, updatedAt: now };
    this.table.put(next);
    return next;
  }

  /**
   * "ho gaya", "Rahul ko call ho gaya": closes the open commitments the sentence names. A bare "ho gaya" closes the one
   * that was offered last (the owner is answering it). Returns the rows it closed.
   */
  closeFromUtterance(utterance: string, now = this.clock()): Commitment[] {
    const said = String(utterance || "");
    if (!CLOSE.test(said) || said.length > 200) return [];
    const open = this.list("open");
    const named = words(said.replace(CLOSE, " "));
    const hit = named.length
      ? open.filter((row) => names(row, named))
      : open
          .filter((row) => row.surfacedAt !== null)
          .sort((a, b) => (b.surfacedAt ?? 0) - (a.surfacedAt ?? 0))
          .slice(0, 1);
    return hit.map((row) => this.close(row, "done", now));
  }

  /** Closes the open commitments whose words match a resolved open loop. */
  closeMatching(text: string, now = this.clock()): Commitment[] {
    const named = words(text);
    if (!named.length) return [];
    return this.list("open")
      .filter((row) => names(row, named))
      .map((row) => this.close(row, "done", now));
  }

  drop(id: string, now = this.clock()): Commitment | null {
    const row = this.table.get(id);
    return row && row.status === "open" ? this.close(row, "dropped", now) : null;
  }

  /** Open, due, not offered yet and not expired. */
  due(now = this.clock()): Commitment[] {
    return this.list("open").filter(
      (row) =>
        row.dueAt !== null &&
        row.dueAt <= now &&
        row.surfacedAt === null &&
        (row.expiresAt === null || row.expiresAt > now),
    );
  }

  markSurfaced(id: string, now = this.clock()): void {
    const row = this.table.get(id);
    if (row && row.surfacedAt === null) this.table.put({ ...row, surfacedAt: now, updatedAt: now });
  }

  /** Expires what ran out, and archives what stayed closed past the review window. */
  review(now = this.clock()): { expired: number; archived: number } {
    let expired = 0;
    for (const row of this.list("open")) {
      if (row.expiresAt !== null && row.expiresAt <= now) {
        this.close(row, "expired", now);
        expired += 1;
      }
    }
    const old = this.table
      .list()
      .filter(
        (row) =>
          row.status !== "open" &&
          row.closedAt !== null &&
          row.closedAt + COMMITMENT_REVIEW_MS <= now,
      );
    if (old.length) {
      const kept = [...this.archived(), ...old].slice(-ARCHIVE_CAP);
      this.deps.save(COMMITMENTS_ARCHIVE_KEY, { v: 1, rows: kept });
      this.table.drop(old.map((row) => row.id));
    }
    return { expired, archived: old.length };
  }

  archive(): Commitment[] {
    return this.archived();
  }

  /** Forget every commitment: the rows, the archive, the kernel copy and the saved-state file copies. */
  forgetAll(): number {
    const ids = [...this.table.list(), ...this.archived()].map((row) => row.id);
    const texts = [...this.table.list(), ...this.archived()].map((row) => row.text);
    const gone = this.table.drop(this.table.list().map((row) => row.id));
    this.deps.save(COMMITMENTS_ARCHIVE_KEY, { v: 1, rows: [] });
    if (ids.length) {
      void scrubState(COMMITMENTS_KEY, { ids, texts }).catch(() => undefined);
      void scrubState(COMMITMENTS_ARCHIVE_KEY, { ids, texts }).catch(() => undefined);
    }
    return gone;
  }
}

let book: CommitmentBook | null = null;

/** The one commitment book of this app. */
export function commitmentBook(): CommitmentBook {
  book ??= new CommitmentBook();
  return book;
}

/** A test installs its own book (an injected store and clock), or clears the shared one with null. */
export function setCommitmentBookForTests(next: CommitmentBook | null): void {
  book = next;
}

/** A promise from an accepted answer, kept as a commitment (the time in it is read when there is one). */
export function keepPromise(promise: string, now = Date.now()): Commitment | null {
  return commitmentBook().add(
    {
      text: promise,
      dueAt: dueFromText(promise, now, { defaultHour: 9 }),
      sourceRef: `promise:${sentenceKey(promise)}`,
    },
    now,
  );
}

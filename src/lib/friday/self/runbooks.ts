/**
 * FRIDAY · per-app runbooks learned from verified runs
 *
 * When FRIDAY drives an app twice in the same way and both runs were checked (success and every step verified), the
 * sequence becomes that app's runbook: the ordered steps, a trigger phrase, when it was last verified and how many
 * times it failed since. A runbook is kept as a `procedural` memory row, a row of the `runbooks` table (saved state and
 * the kernel's SQLite copy), and a Markdown file under `memory/runbooks/<app>.md` that the owner can read.
 *
 * The rules that keep it honest:
 * - only a run whose request the owner wrote himself, with no web, screen, MCP or file text in its context, can teach a
 *   runbook; a step is only the kind and target of an action ("launch Notepad"), never the text it typed;
 * - the app must be a known profile (`config/app-profiles.json`), and its id keys the runbook;
 * - two failed runs (`fail_count` 2) demote the runbook to archived: it is no longer recalled, and a new pair of
 *   verified runs can teach it again;
 * - a runbook is recalled (one calm line) when that app takes focus; it is never run by itself.
 */

import { forgetEverywhere } from "../brain/memory-fabric";
import { looksSensitive } from "../brain/memory-policy";
import { scrubState } from "../persist";
import { appProfiles, profileFor } from "./app-profiles";
import { memory } from "./memory-engine";
import { MirroredTable, type TableDeps, defaultTableDeps } from "./memory-tables";

export type Runbook = {
  /** The app id again, so the saved-state scrub (which matches rows by `id`) reaches a runbook. */
  id: string;
  appId: string;
  steps: string[];
  trigger: string;
  lastVerifiedAt: number | null;
  failCount: number;
  sourceRef: string;
  updatedAt: number;
};

export const RUNBOOKS_KEY = "friday.memory.runbooks.v1";
export const RUNBOOK_CANDIDATES_KEY = "friday.memory.runbook-candidates.v1";
/** Verified runs of the same sequence it takes to learn a runbook. */
export const RUNBOOK_RUNS_TO_LEARN = 2;
/** Failed runs that demote a runbook to archived. */
export const RUNBOOK_FAILS_TO_DEMOTE = 2;
const MAX_STEPS = 12;
const CANDIDATE_CAP = 40;

/** Untrusted kinds: a run whose context held any of these never teaches a runbook. */
const OUTSIDE = new Set(["web", "screen", "mcp", "file", "email", "calendar", "transcript"]);

export type RunInput = {
  /** The owner's request, as he wrote it. */
  request: string;
  /** Each action as "kind target" (the payload is never part of a step). */
  steps: string[];
  success: boolean;
  /** Every step was checked against its postcondition. */
  verified: boolean;
  /** "owner" only when the owner typed or said the request this turn. */
  promptAuthor: string;
  contextKinds?: string[];
  sourceRef?: string;
  now?: number;
};

export type RunbookVerdict =
  { kept: true; runbook: Runbook; learned: boolean } | { kept: false; reason: string };

const STEP =
  /^(launch|focus|click|type|hotkey|scroll|drag|close|clipboard-write|file-write)\s+(.{0,80})$/i;

/** The step as it is kept: its kind and target. Anything else (a read, a secret, an odd line) is not a step. */
export function cleanStep(raw: string): string | null {
  const line = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  const match = STEP.exec(line);
  if (!match?.[1] || looksSensitive(line)) return null;
  return `${match[1].toLowerCase()} ${(match[2] ?? "").trim()}`.trim();
}

const nameOf = (appId: string): string =>
  appProfiles().profiles.find((profile) => profile.id === appId)?.name ?? appId;

/** The app a run is about: the first launch or focus step that names a known profile. */
export function appOfSteps(steps: readonly string[]): { id: string; name: string } | null {
  for (const step of steps) {
    const match = /^(?:launch|focus)\s+(.+)$/i.exec(step);
    if (!match?.[1]) continue;
    const profile = profileFor({ name: match[1].trim(), title: match[1].trim() });
    if (profile) return { id: profile.id, name: profile.name };
  }
  return null;
}

const rowOf = (raw: Record<string, unknown>): Runbook | null => {
  const appId = typeof raw["app_id"] === "string" ? raw["app_id"] : (raw["appId"] as unknown);
  if (typeof appId !== "string" || !appId) return null;
  const steps = Array.isArray(raw["steps"])
    ? raw["steps"].filter((step): step is string => typeof step === "string")
    : [];
  const num = (...keys: string[]): number | null => {
    for (const key of keys) if (typeof raw[key] === "number") return raw[key] as number;
    return null;
  };
  const str = (...keys: string[]): string => {
    for (const key of keys) if (typeof raw[key] === "string") return raw[key] as string;
    return "";
  };
  return {
    id: appId,
    appId,
    steps,
    trigger: str("trigger"),
    lastVerifiedAt: num("last_verified_at", "lastVerifiedAt"),
    failCount: num("fail_count", "failCount") ?? 0,
    sourceRef: str("source_ref", "sourceRef"),
    updatedAt: num("updated_at", "updatedAt") ?? 0,
  };
};

const encode = (r: Runbook): Record<string, unknown> => ({
  app_id: r.appId,
  steps: r.steps,
  trigger: r.trigger,
  last_verified_at: r.lastVerifiedAt,
  fail_count: r.failCount,
  source_ref: r.sourceRef,
  updated_at: r.updatedAt,
});

type Candidate = {
  id: string;
  appId: string;
  sig: string;
  steps: string[];
  runs: number;
  at: number;
};

export type RunbookBookDeps = TableDeps & { now?: () => number };

/** A runbook that failed twice is archived: still on the table, never recalled. */
export const isArchived = (runbook: Runbook): boolean =>
  runbook.failCount >= RUNBOOK_FAILS_TO_DEMOTE;

export class RunbookBook {
  private readonly table: MirroredTable<Runbook>;
  private readonly candidates: MirroredTable<Candidate>;
  private readonly deps: RunbookBookDeps;

  constructor(deps: RunbookBookDeps = defaultTableDeps()) {
    this.deps = deps;
    this.table = new MirroredTable<Runbook>(
      {
        table: "runbooks",
        key: RUNBOOKS_KEY,
        keyOf: (row) => row.appId,
        encode,
        decode: rowOf,
      },
      deps,
    );
    this.candidates = new MirroredTable<Candidate>(
      {
        table: null,
        key: RUNBOOK_CANDIDATES_KEY,
        keyOf: (row) => row.id,
        encode: (row) => ({ ...row }),
        decode: () => null,
      },
      deps,
    );
  }

  private clock(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  async sync(): Promise<void> {
    await this.table.flush();
    await this.table.hydrate();
  }

  list(): Runbook[] {
    return this.table.list();
  }

  /** The runbook of an app that may be recalled (not archived), or null. */
  active(appId: string): Runbook | null {
    const row = this.table.get(appId);
    return row && !isArchived(row) ? row : null;
  }

  /** Learn from one finished run. A run that cannot teach says why. */
  observeRun(run: RunInput): RunbookVerdict {
    const now = run.now ?? this.clock();
    if (!run.success || !run.verified) return { kept: false, reason: "the run was not verified" };
    if (run.promptAuthor !== "owner")
      return { kept: false, reason: "the request was not the owner's own" };
    if ((run.contextKinds ?? []).some((kind) => OUTSIDE.has(String(kind).toLowerCase())))
      return { kept: false, reason: "outside text was in the context" };
    if (looksSensitive(run.request)) return { kept: false, reason: "the request looks private" };
    const steps = run.steps.map(cleanStep);
    if (!steps.length || steps.some((step) => step === null))
      return { kept: false, reason: "a step is not one FRIDAY keeps" };
    const clean = (steps as string[]).slice(0, MAX_STEPS);
    const app = appOfSteps(clean);
    if (!app) return { kept: false, reason: "no known app in the steps" };
    const sig = clean.join(">").toLowerCase();
    const id = `${app.id}:${sig}`.slice(0, 200);
    const old = this.candidates.get(id);
    const runs = (old?.runs ?? 0) + 1;
    this.candidates.put({ id, appId: app.id, sig, steps: clean, runs, at: now });
    if (this.candidates.list().length > CANDIDATE_CAP)
      this.candidates.drop(
        this.candidates
          .list()
          .sort((a, b) => a.at - b.at)
          .slice(0, this.candidates.list().length - CANDIDATE_CAP)
          .map((row) => row.id),
      );
    const existing = this.table.get(app.id);
    const same = existing && existing.steps.join(">").toLowerCase() === sig;
    if (same && existing) {
      // The same sequence verified again: it is fresh, and a demoted one stands up only after a full pair.
      if (isArchived(existing) && runs < RUNBOOK_RUNS_TO_LEARN)
        return { kept: false, reason: "archived: it needs two verified runs to stand again" };
      const next: Runbook = { ...existing, failCount: 0, lastVerifiedAt: now, updatedAt: now };
      this.table.put(next);
      this.writeMemory(next, app.name);
      void this.mirror();
      return { kept: true, runbook: next, learned: isArchived(existing) };
    }
    if (runs < RUNBOOK_RUNS_TO_LEARN)
      return { kept: false, reason: `seen ${runs} of ${RUNBOOK_RUNS_TO_LEARN} verified runs` };
    const next: Runbook = {
      id: app.id,
      appId: app.id,
      steps: clean,
      trigger: `${app.name.toLowerCase()} ${clean[clean.length - 1] ?? ""}`.trim().slice(0, 80),
      lastVerifiedAt: now,
      failCount: 0,
      sourceRef: run.sourceRef ?? `runs:${id.slice(0, 60)}`,
      updatedAt: now,
    };
    this.table.put(next);
    this.writeMemory(next, app.name);
    void this.mirror();
    return { kept: true, runbook: next, learned: true };
  }

  /** A run that used the app's runbook (or tried the same steps) failed. Two failures demote it. */
  observeFailure(appId: string, now = this.clock()): Runbook | null {
    const row = this.table.get(appId);
    if (!row) return null;
    const next = { ...row, failCount: row.failCount + 1, updatedAt: now };
    this.table.put(next);
    if (isArchived(next)) {
      const id = this.memoryId(appId);
      if (id) memory.archive(id);
    }
    // A demoted sequence must be verified twice again before it stands.
    for (const cand of this.candidates.list().filter((entry) => entry.appId === appId)) {
      this.candidates.put({ ...cand, runs: 0 });
    }
    void this.mirror();
    return next;
  }

  private memoryId(appId: string): string | null {
    const tag = `runbook:${appId}`;
    return memory.getSnapshot().items.find((item) => item.tags.includes(tag))?.id ?? null;
  }

  private writeMemory(runbook: Runbook, appName: string): void {
    const text = `${appName}: ${runbook.steps.join(" -> ")}`;
    const id = this.memoryId(runbook.appId);
    if (id) {
      memory.update(id, { text, tier: "semantic" });
      return;
    }
    memory.remember({
      tier: "semantic",
      kind: "procedural",
      title: `Runbook - ${appName}`,
      text,
      tags: ["runbook", `runbook:${runbook.appId}`],
      source: "runbook",
      confidence: 0.85,
      verified: true,
    });
  }

  /** The one line recalled when the app takes focus, or null (no runbook, or an archived one). */
  recall(appId: string): { runbook: Runbook; line: string } | null {
    const runbook = this.active(appId);
    if (!runbook) return null;
    const name = nameOf(runbook.appId);
    return {
      runbook,
      line: `Runbook for ${name} (verified ${runbook.steps.length} step${runbook.steps.length === 1 ? "" : "s"}): ${runbook.steps.join(" -> ")}`,
    };
  }

  /** The app that took focus (its exe, name or window title) and the line for it. */
  onAppFocus(window: {
    exe?: string;
    name?: string;
    title?: string;
  }): { appId: string; line: string } | null {
    const profile = profileFor(window);
    if (!profile) return null;
    const hit = this.recall(profile.id);
    return hit ? { appId: profile.id, line: hit.line } : null;
  }

  /** The readable Markdown copy under `memory/runbooks/` (active runbooks only; the files of the rest are removed). */
  async mirror(): Promise<boolean> {
    const rows = this.table
      .list()
      .filter((row) => !isArchived(row))
      .map((row) => ({
        app_id: row.appId,
        name: nameOf(row.appId),
        steps: row.steps,
        trigger: row.trigger,
        last_verified_at: row.lastVerifiedAt,
        fail_count: row.failCount,
      }));
    const done = await this.deps.call("memmirror.runbooks", { runbooks: rows }).catch(() => null);
    return Boolean(done);
  }

  /** Forget one app's runbook, or all: rows, the memory row, the kernel copy and backups, the Markdown file. */
  forget(appId?: string): number {
    const ids = appId ? [appId] : this.table.list().map((row) => row.appId);
    for (const id of ids) {
      const memId = this.memoryId(id);
      if (memId) forgetEverywhere(memId);
    }
    const gone = this.table.drop(ids);
    for (const cand of this.candidates.list().filter((c) => ids.includes(c.appId))) {
      this.candidates.drop([cand.id]);
    }
    if (ids.length) void scrubState(RUNBOOKS_KEY, { ids, texts: [] }).catch(() => undefined);
    void this.mirror();
    return gone;
  }
}

let shared: RunbookBook | null = null;

/** The one runbook book of this app. */
export function runbookBook(): RunbookBook {
  shared ??= new RunbookBook();
  return shared;
}

export function setRunbookBookForTests(next: RunbookBook | null): void {
  shared = next;
}

/** What a finished desktop run teaches (or unteaches). The request and context say who wrote it and what was read. */
export function learnFromDesktopRun(
  run: {
    request: string;
    /** Each evidence line as "kind target". */
    done: string[];
    checked: boolean[];
    ok: boolean;
    needsOwner: boolean;
    promptAuthor: string;
    contextKinds?: string[];
    planned: string[];
  },
  book: RunbookBook = runbookBook(),
): RunbookVerdict | null {
  if (run.ok) {
    return book.observeRun({
      request: run.request,
      steps: run.done,
      success: true,
      verified:
        run.done.length > 0 && run.checked.length === run.done.length && run.checked.every(Boolean),
      promptAuthor: run.promptAuthor,
      ...(run.contextKinds ? { contextKinds: run.contextKinds } : {}),
    });
  }
  // A run that ended on the owner (an approval, a handoff, Stop everything) is not a failure of the runbook.
  if (run.needsOwner) return null;
  const app = appOfSteps(
    run.planned.map((step) => cleanStep(step)).filter((step): step is string => step !== null),
  );
  if (app) book.observeFailure(app.id);
  return null;
}

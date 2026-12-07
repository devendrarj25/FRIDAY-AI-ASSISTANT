/**
 * FRIDAY · notification policy
 *
 * The one place that decides what the owner is told, when, and how often. Everything here is pure (no timers of its
 * own, no storage, no React), so the tests read the same rules the app runs:
 *
 *  - `classifyNotice`: blocking, needs-action, useful-info or internal-noise. Internal noise is never shown.
 *  - `noticeKey`: `<source>:<subject>`, without status, level or counts, so a condition that changes status is one
 *    notice, not three.
 *  - `shouldReRaise` and `AckBook`: a notice is raised again only when its level rises or its title changes, and
 *    never again for six hours after the owner dealt with it.
 *  - `NoticeGate`: nothing user-facing before the boot screen has gone and the start-up flow has finished.
 *  - `ToastQueue`: popups leave one at a time, 1.2 s apart, two on screen at most, five a minute at most; the rest
 *    collapses into one bell row. A blocking notice jumps the queue.
 *
 * Text is never decided here; only whether, when and how many.
 */

import type { NotifyLevel } from "./notifications";

/* --------------------------------------------------------------- classes */

export type NoticeClass = "blocking" | "needs-action" | "useful-info" | "internal-noise";

export type NoticeFacts = {
  id: string;
  source: string;
  level: NotifyLevel;
  title?: string;
  route?: string;
  /** A button on the notice (Restart now, Undo, Open): the owner is asked to do something. */
  hasAction?: boolean;
};

/** Add-ons FRIDAY works without. Missing is a note in Setup & Doctor, never a notice. */
const OPTIONAL_PACKS =
  "w64devkit|jdk|openjdk|mingit|git-portable|gh|d2|graphviz|diagram[\\w-]*|plantuml";
const INTERNAL_ID: RegExp[] = [
  // Hot reload and watcher chatter.
  /^toast:reloaded-/,
  /^reloaded-/,
  // Optional or on-demand packs, in Doctor or in the self assessment.
  new RegExp(`^(self:)?doctor:(${OPTIONAL_PACKS})(:|$)`, "i"),
  /^self:capabilities:offline/,
  /^self:models:cooldown/,
  /^self:brain:turn-stages/,
];
const INTERNAL_TITLE: RegExp[] = [
  /\breloaded$/i,
  /\bcapabilit(y|ies)\b.*\boffline\b/i,
  /\bnot checked yet\b/i,
  /\bsetup (is )?pending\b/i,
];
/** Notices that mean FRIDAY cannot do its core job until the owner acts. */
const BLOCKING_ID: RegExp[] = [
  /^doctor:kernel(:|$)/,
  /^toast:kernel-recover$/,
  /^toast:gpu-fallback/,
  /^toast:boot-blocked/,
];

export function classifyNotice(facts: NoticeFacts): NoticeClass {
  const { id, title = "" } = facts;
  if (INTERNAL_ID.some((re) => re.test(id)) || INTERNAL_TITLE.some((re) => re.test(title))) {
    return "internal-noise";
  }
  if (
    BLOCKING_ID.some((re) => re.test(id)) &&
    (facts.level === "error" || facts.level === "warn")
  ) {
    return "blocking";
  }
  if (facts.level === "action" || facts.hasAction || facts.route) return "needs-action";
  if (facts.level === "error" || facts.level === "warn") return "needs-action";
  return "useful-info";
}

/* ------------------------------------------------------------------- keys */

/** Trailing segments that are a status, severity or stage and not a subject. */
const STATUS_TAIL =
  /^(ready|running|missing|outdated|error|warning|repairing|starting|critical|info|warn|success|action|open|resolved|pending|approved|rejected|waiting|waiting-approval|trying|failed|recovered|discovered|analyzed|proposed|tested|applied|verified|completed|rolled-back|review)$/i;

/**
 * The subject of an id: `doctor:kernel:Warning` and `doctor:kernel:Missing` are both `doctor:kernel`.
 * Counts, timestamps and status never take part in the key.
 */
export function noticeSubject(id: string): string {
  const parts = id.split(":");
  while (
    parts.length > 2 &&
    (STATUS_TAIL.test(parts[parts.length - 1] ?? "") ||
      /^\d{6,}$/.test(parts[parts.length - 1] ?? ""))
  ) {
    parts.pop();
  }
  return parts.join(":");
}

/** `<source>:<subject>`: the identity of one condition. */
export function noticeKey(source: string, id: string): string {
  return `${source.toLowerCase().replace(/\s+/g, "-")}:${noticeSubject(id)}`;
}

const RANK: Record<NotifyLevel, number> = { info: 0, success: 0, action: 1, warn: 2, error: 3 };
export const levelRank = (level: NotifyLevel): number => RANK[level] ?? 0;

/** Same condition seen again: raise it again only when it got worse or its title changed. */
export function shouldReRaise(
  previous: { level: NotifyLevel; title: string } | undefined,
  next: { level: NotifyLevel; title: string },
): boolean {
  if (!previous) return true;
  return levelRank(next.level) > levelRank(previous.level) || next.title !== previous.title;
}

/* ----------------------------------------------------------- acknowledgement */

/** How long the same condition stays quiet after the owner read or dismissed it (ms). */
export const ACK_COOLDOWN_MS = 6 * 60 * 60 * 1000;
/** The same condition is not raised again this soon (ms). */
export const RAISE_COOLDOWN_MS = 30_000;

export type AckRecord = { at: number; level: NotifyLevel };

/** Persisted with the notification store, so an acknowledged notice stays quiet across launches. */
export class AckBook {
  private entries: Record<string, AckRecord>;

  constructor(initial?: Record<string, AckRecord> | null) {
    this.entries = { ...(initial ?? {}) };
  }

  acknowledge(key: string, level: NotifyLevel, now: number): void {
    this.entries[key] = { at: now, level };
    const keys = Object.keys(this.entries);
    if (keys.length > 200) {
      keys
        .sort((a, b) => (this.entries[a]?.at ?? 0) - (this.entries[b]?.at ?? 0))
        .slice(0, keys.length - 200)
        .forEach((old) => delete this.entries[old]);
    }
  }

  /** True while an acknowledged condition must stay quiet: inside the cooldown and not worse than before. */
  quiet(key: string, level: NotifyLevel, now: number): boolean {
    const entry = this.entries[key];
    if (!entry) return false;
    if (now - entry.at >= ACK_COOLDOWN_MS) return false;
    return levelRank(level) <= levelRank(entry.level);
  }

  /** The cause cleared: a return of the same condition is news again. */
  clear(keyPrefix: string): void {
    for (const key of Object.keys(this.entries)) {
      if (key === keyPrefix || key.startsWith(`${keyPrefix}:`)) delete this.entries[key];
    }
  }

  toJSON(): Record<string, AckRecord> {
    return { ...this.entries };
  }
}

/* --------------------------------------------------------------------- gate */

export type StartupLike = { background?: boolean } | null | undefined;

/** The start-up flow has finished its background stages (a failed flow report has no `background` flag). */
export const startupComplete = (state: StartupLike): boolean =>
  Boolean(state) && state?.background !== true;

/**
 * Nothing user-facing until the boot screen has gone AND the start-up flow is complete. `desktop` is false in the
 * browser preview, which has neither a boot screen nor a start-up flow.
 */
export class NoticeGate {
  private bootDone = false;
  private startupDone: boolean;
  private waiting: Array<() => void> = [];

  constructor(desktop = true) {
    this.startupDone = !desktop;
  }

  get isOpen(): boolean {
    return this.bootDone && this.startupDone;
  }

  markBootDone(): void {
    this.bootDone = true;
    this.release();
  }

  markStartup(state: StartupLike): void {
    if (startupComplete(state)) this.startupDone = true;
    this.release();
  }

  /** Runs `fn` once the gate is open (at once when it already is). */
  whenOpen(fn: () => void): void {
    if (this.isOpen) fn();
    else this.waiting.push(fn);
  }

  private release(): void {
    if (!this.isOpen) return;
    const run = this.waiting;
    this.waiting = [];
    for (const fn of run) fn();
  }
}

/* -------------------------------------------------------------------- queue */

export const QUEUE_SPACING_MS = 1200;
export const QUEUE_MAX_VISIBLE = 2;
export const QUEUE_MAX_PER_MINUTE = 5;

export type QueuedToast<T> = {
  payload: T;
  cls: NoticeClass;
  /** How long it stays on screen (ms); Infinity is counted as 30 s of occupancy. */
  durationMs: number;
};

/**
 * First in, first out. `drain(now)` returns what may leave now (at most one per call: the spacing) and `nextAt`
 * says when to look again, so the caller needs a timer only while something waits. Blocking notices go to the front
 * and ignore the per-minute cap; the rest that does not fit is counted in `overflow` for the bell row.
 */
export class ToastQueue<T> {
  private waiting: Array<QueuedToast<T>> = [];
  private shown: Array<{ at: number; until: number }> = [];
  private lastAt = Number.NEGATIVE_INFINITY;
  overflow = 0;

  enqueue(item: QueuedToast<T>): void {
    if (item.cls === "blocking") {
      const firstOther = this.waiting.findIndex((entry) => entry.cls !== "blocking");
      this.waiting.splice(firstOther < 0 ? this.waiting.length : firstOther, 0, item);
    } else this.waiting.push(item);
  }

  /** Takes waiting items out of the queue (the owner dismissed the popup before it showed). */
  remove(match: (payload: T) => boolean): void {
    this.waiting = this.waiting.filter((entry) => !match(entry.payload));
  }

  get pending(): number {
    return this.waiting.length;
  }

  private prune(now: number): void {
    this.shown = this.shown.filter((entry) => now - entry.at < 60_000 || entry.until > now);
  }

  drain(now: number): QueuedToast<T> | null {
    this.prune(now);
    const next = this.waiting[0];
    if (!next) return null;
    const blocking = next.cls === "blocking";
    const lastMinute = this.shown.filter((entry) => now - entry.at < 60_000).length;
    if (!blocking && lastMinute >= QUEUE_MAX_PER_MINUTE) {
      // Over the cap: this one goes to the bell row only.
      this.waiting.shift();
      this.overflow += 1;
      return this.drain(now);
    }
    if (now - this.lastAt < QUEUE_SPACING_MS) return null;
    const visible = this.shown.filter((entry) => entry.until > now).length;
    if (!blocking && visible >= QUEUE_MAX_VISIBLE) return null;
    this.waiting.shift();
    this.lastAt = now;
    const occupancy = Number.isFinite(next.durationMs) ? next.durationMs : 30_000;
    this.shown.push({ at: now, until: now + Math.min(occupancy, 30_000) });
    return next;
  }

  /** When to call `drain` again, or null when nothing waits. */
  nextAt(now: number): number | null {
    if (!this.waiting.length) return null;
    this.prune(now);
    const spacing = this.lastAt + QUEUE_SPACING_MS;
    const visible = this.shown.filter((entry) => entry.until > now);
    const free =
      visible.length >= QUEUE_MAX_VISIBLE ? Math.min(...visible.map((e) => e.until)) : now;
    return Math.max(now, spacing, free);
  }

  /** The count behind the "N more notices" bell row; reading it resets it. */
  takeOverflow(): number {
    const count = this.overflow;
    this.overflow = 0;
    return count;
  }
}

/* -------------------------------------------------------------- self report */

/**
 * Which problems of the self assessment may become a notice. Doctor rows are raised by the Doctor source itself
 * (with its optional-pack filter); information-only findings fold into one summary row.
 */
export function selfProblemRaises(problem: {
  id: string;
  severity: "critical" | "warning" | "info";
}): boolean {
  if (problem.severity === "info") return false;
  if (problem.id.startsWith("doctor:")) return false;
  return !classifyIsNoise(`self:${problem.id}`);
}

function classifyIsNoise(id: string): boolean {
  return INTERNAL_ID.some((re) => re.test(id));
}

/* ------------------------------------------------------------ restart notice */

/** The restart notice stays quiet this long after the app started, unless the reason is blocking (ms). */
export const RESTART_QUIET_MS = 90_000;

/** A restart FRIDAY cannot do without: the graphics fallback, a crash. Everything else can wait for the owner. */
export const isBlockingRestartReason = (reason: string): boolean =>
  /\b(gpu|graphics|crash(ed)?|cannot start|will not start)\b/i.test(reason);

/** A short stable hash of the reasons, so "Later" is remembered for the same reasons and not for new ones. */
export function reasonsHash(reasons: readonly string[]): string {
  const text = [...reasons].sort().join("|");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

/** Show the restart notice now, look again later (inside the quiet period), or never (the owner already waved it off). */
export function restartNoticeDecision(input: {
  sinceAppStartMs: number;
  blocking: boolean;
  acknowledged: boolean;
}): { action: "show" } | { action: "later"; inMs: number } | { action: "skip" } {
  if (input.acknowledged && !input.blocking) return { action: "skip" };
  if (!input.blocking && input.sinceAppStartMs < RESTART_QUIET_MS) {
    return { action: "later", inMs: RESTART_QUIET_MS - input.sinceAppStartMs + 500 };
  }
  return { action: "show" };
}

/* ------------------------------------------------------------ kernel restarts */

/** The voice self-heal does not restart the local AI service this soon after the app started (ms). */
export const VOICE_HEAL_KERNEL_QUIET_MS = 3 * 60_000;

/**
 * May a kernel restart asked for by `reason` go ahead? The voice self-heal ("voice-heal") never restarts the service
 * in the first three minutes after start or while it answers its health probe (`healthOk` true); `null` means the
 * caller cannot tell, and the main process decides with the real probe. Any other reason is not limited here.
 */
export function kernelRestartAllowed(input: {
  reason: string;
  sinceBootMs: number;
  healthOk: boolean | null;
}): boolean {
  if (input.reason !== "voice-heal") return true;
  if (input.sinceBootMs < VOICE_HEAL_KERNEL_QUIET_MS) return false;
  return input.healthOk !== true;
}

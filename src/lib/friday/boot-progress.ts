/**
 * Boot progress: how far start-up really is, and when the boot screen may leave.
 *
 * The main process names the stages once (`electron/boot-plan.cjs`) and then reports a step for each piece of work
 * it finishes. Everything here is a pure function of that plan and those steps, so the screen shows the real state
 * (never a made-up timer) and a test can read every rule.
 */

export type BootMode = "first-run" | "restart" | "sign-in" | "start";

export type BootStage = {
  id: string;
  label: string;
  weight: number;
  /** Skipped when the owner has not chosen a FRIDAY folder yet. */
  needsWorkspace?: boolean;
  /** What the stage says while it works, before it has a detail of its own. */
  running?: string;
  /**
   * Carries on after "FRIDAY ready" and never holds the screen: it is not part of the bar's weight, the stage total or
   * the "never reported" flip to skipped; the screen shows it as one "Background: n of m" line.
   */
  background?: boolean;
};

export type BootPlan = {
  mode: BootMode;
  title: string;
  detail: string;
  stages: BootStage[];
  /** When the process started (ms since the epoch); the screen counts the owner's whole wait from it. */
  startedAt?: number;
};

export type BootStepLike = {
  label: string;
  /** "running" announces that the stage has started; the report that follows finishes it. */
  status: "ok" | "warn" | "missing" | "running" | "skipped";
  detail?: string;
  at: number;
  stage?: string | null;
  /** Report number from the main process: orders two reports that share a millisecond. */
  seq?: number;
  /** How long the step itself took. */
  ms?: number;
};

export type StageState = "done" | "warn" | "missing" | "active" | "waiting" | "skipped";

export type StageRow = {
  id: string;
  label: string;
  state: StageState;
  detail?: string;
  /** A background stage (see BootStage.background). */
  background?: boolean;
  /** Finished stages: how long they took. Working stages: when they started (ms since the epoch). */
  ms?: number;
  startedAt?: number;
};

export type BootProgress = {
  /** What is really finished, 0 to 100. */
  percent: number;
  stages: StageRow[];
  /** The stage being worked on now (or "Ready"). */
  currentLabel: string;
  currentDetail: string;
  /** The "FRIDAY ready" step arrived. */
  ready: boolean;
  /** …and it said everything required is up. */
  readyOk: boolean;
  /** Why FRIDAY is not fully ready, when `ready` is true and `readyOk` is false. */
  blockers: string;
  /** The share of the bar (in percent points) the active stage may still add while it works. */
  headroom: number;
  /** How many stages are working at the same time (the runtimes, providers and acceleration run together). */
  concurrent: number;
  /** When the current stage began (ms since the epoch), or 0 when it never announced a start. */
  currentStartedAt: number;
  /** The background stages: how many have ended (done, warned, missing or skipped) of how many there are. */
  backgroundDone: number;
  backgroundTotal: number;
  /** The background stage working now, for the one "Background: n of m" line. */
  backgroundActive: string;
};

const toState = (status: BootStepLike["status"]): StageState =>
  status === "ok"
    ? "done"
    : status === "warn"
      ? "warn"
      : status === "running"
        ? "active"
        : status === "skipped"
          ? "skipped"
          : "missing";

/** A report replaces the one it follows: the later one wins, and a finish beats a start that shares its moment. */
const newer = (next: BootStepLike, seen: BootStepLike): boolean => {
  if (next.seq !== undefined && seen.seq !== undefined) return next.seq >= seen.seq;
  if (next.at !== seen.at) return next.at > seen.at;
  return next.status !== "running" || seen.status === "running";
};

export function computeBootProgress(plan: BootPlan, steps: BootStepLike[]): BootProgress {
  // The latest step of each stage wins (a restart of the kernel reports "Starting services" again).
  const latest = new Map<string, BootStepLike>();
  for (const step of steps) {
    if (!step.stage) continue;
    const seen = latest.get(step.stage);
    if (!seen || newer(step, seen)) latest.set(step.stage, step);
  }
  const workspaceMissing = latest.get("workspace")?.status === "missing";
  const readyStep = latest.get("ready");
  const ready = Boolean(readyStep);

  const considered = plan.stages.filter(
    (stage) => !stage.background && !(stage.needsWorkspace && workspaceMissing),
  );
  const total = considered.reduce((sum, stage) => sum + stage.weight, 0) || 1;
  let finished = 0;
  let firstWaiting = null as BootStage | null;
  const working: Array<{ stage: BootStage; step: BootStepLike }> = [];
  const behind = plan.stages.filter(
    (stage) => stage.background && !(stage.needsWorkspace && workspaceMissing),
  );
  let backgroundDone = 0;
  let backgroundActive = "";
  const rows: StageRow[] = plan.stages.map((stage) => {
    const flag = stage.background ? { background: true as const } : {};
    if (stage.needsWorkspace && workspaceMissing) {
      return { id: stage.id, label: stage.label, state: "skipped" as const, ...flag };
    }
    const step = latest.get(stage.id);
    if (step && step.status === "running") {
      // A background stage working is never "the stage being worked on": the bar and the headline follow the essential ones.
      if (stage.background) {
        backgroundActive ||= stage.label;
      } else working.push({ stage, step });
      return {
        id: stage.id,
        label: stage.label,
        state: "active" as const,
        startedAt: step.at,
        ...(step.detail ? { detail: step.detail } : {}),
        ...flag,
      };
    }
    if (step) {
      if (stage.background) backgroundDone += 1;
      else finished += stage.weight;
      return {
        id: stage.id,
        label: stage.label,
        state: toState(step.status),
        ...(step.detail ? { detail: step.detail } : {}),
        ...(step.ms !== undefined ? { ms: step.ms } : {}),
        ...flag,
      };
    }
    // A background stage that has not reported is still on its way: it is never waited for and never flipped to skipped.
    if (stage.background)
      return { id: stage.id, label: stage.label, state: "waiting" as const, ...flag };
    // Everything the startup flow needs is behind "FRIDAY ready": an essential stage that never reported is not waited for.
    if (ready) return { id: stage.id, label: stage.label, state: "skipped" as const };
    if (!firstWaiting) firstWaiting = stage;
    return { id: stage.id, label: stage.label, state: "waiting" as const };
  });

  // The stage being worked on is the one that announced itself last; with no announcement it is the first that has
  // not reported (older reports, and stages that only report when they finish).
  const newest = working.length ? working.reduce((a, b) => (b.step.at >= a.step.at ? b : a)) : null;
  const guess = !ready && !newest ? firstWaiting : null;
  if (guess) {
    const row = rows.find((candidate) => candidate.id === guess.id);
    if (row) row.state = "active";
  }
  const headStage = newest?.stage ?? guess;
  const workingWeight = working.reduce((sum, w) => sum + w.stage.weight, 0) || (guess?.weight ?? 0);
  const percent = ready ? 100 : Math.min(99, Math.round((finished / total) * 100));
  const lastDone = [...rows]
    .reverse()
    .find((row) => !row.background && (row.state === "done" || row.state === "warn"));
  const currentDetail = ready
    ? String(readyStep?.detail || "")
    : String(newest?.step.detail || headStage?.running || lastDone?.detail || "").slice(0, 120);
  return {
    percent,
    stages: rows,
    currentLabel: ready ? "Ready" : (headStage?.label ?? "Finishing"),
    currentDetail,
    ready,
    readyOk: ready && readyStep?.status !== "missing",
    blockers: ready && readyStep?.status === "missing" ? String(readyStep.detail || "") : "",
    headroom: ready ? 0 : (workingWeight / total) * 100,
    concurrent: ready ? 0 : working.length,
    currentStartedAt: ready ? 0 : (newest?.step.at ?? 0),
    backgroundDone,
    backgroundTotal: behind.length,
    backgroundActive,
  };
}

/**
 * The bar between two real reports. It never reaches the next stage on its own: a stage that has been running for
 * `msInStage` may show up to 85% of its own share, easing in (about 6 s to the first two thirds), so a long stage
 * still looks alive and a short one is never overtaken by the lie.
 */
export function creepPercent(progress: BootProgress, msInStage: number): number {
  if (progress.ready) return 100;
  const eased = 1 - Math.exp(-Math.max(0, msInStage) / 6000);
  return Math.min(99, progress.percent + progress.headroom * 0.85 * eased);
}

export type BootGate = "wait" | "leave" | "stuck";

export const BOOT_MIN_SHOWN_MS = 700;
export const BOOT_BLOCKED_LINGER_MS = 6000;
export const BOOT_STUCK_MS = 45_000;
export const BOOT_GIVE_UP_MS = 90_000;

/**
 * When the boot screen leaves.
 *  - "leave": FRIDAY reported ready (and it has been on screen long enough not to flash), a blocked start has
 *    shown its reason for a few seconds, or it has been far too long.
 *  - "stuck": slower than usual; the screen offers "continue" and keeps waiting.
 */
export function bootGate(
  progress: BootProgress,
  elapsedMs: number,
  sinceReadyMs: number,
): BootGate {
  if (elapsedMs >= BOOT_GIVE_UP_MS) return "leave";
  if (progress.ready) {
    if (progress.readyOk) return elapsedMs >= BOOT_MIN_SHOWN_MS ? "leave" : "wait";
    return sinceReadyMs >= BOOT_BLOCKED_LINGER_MS ? "leave" : "wait";
  }
  return elapsedMs >= BOOT_STUCK_MS ? "stuck" : "wait";
}

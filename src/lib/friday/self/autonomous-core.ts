/**
 * FRIDAY · autonomous core worker
 *
 * The background half of FRIDAY's brain: it watches her own health and her own
 * project, researches what it does not know (only from allowed sources) and
 * files every possible improvement into the governance queue.
 *
 * It never applies anything itself — it discovers, analyses and proposes; the
 * approval gate in `governance.ts` decides what actually happens. The loop is
 * idle-driven and cheap: one timer, respecting the owner's `idleCycleMinutes`,
 * skipped while FRIDAY is busy. Health / project / research still wait for
 * autonomy to be on; enabled agents are planned on the same timer in Manual
 * idle and Auto Mode, and still only apply through the approval queue.
 *
 * Observe → understand → plan → authorize → act → monitor → verify → recover
 * → learn. "Act" here means filing a proposal; destructive/system actions
 * never skip governance.
 */

export const AUTONOMY_LOOP = [
  "observe",
  "understand",
  "plan",
  "authorize",
  "act",
  "monitor",
  "verify",
  "recover",
  "learn",
] as const;

import { doctor, isProblem, type DoctorCheck } from "../doctor-engine";
import { browserAvailable, webSearch } from "../browser-engine";
import { autonomy } from "./autonomy";
import { governance, type GovRisk } from "./governance";
import { ledger } from "./task-ledger";
import { whenBootDone } from "../desktop";
import { selfBridgeAvailable, selfHealth } from "./maintenance-bridge";
import {
  createAgentPlanCache,
  desktopAgentHost,
  reviewEnabledAgents,
  type AgentSchedulerHost,
} from "./agent-scheduler";
import { dispatchPluginHook } from "../plugin-hooks";
import { planStudy } from "./skill-loop";
import { askVerified } from "../ask";
import { sandboxToolPort } from "../sandbox-agent";
import { practiceInSandbox, studySuccesses } from "./study-practice";
import { mayOffer } from "./suggestion-feedback";
import { batteryReading, hardwareReading } from "../brain/pc-awareness";
import { shouldPauseOnBattery } from "../settings-runtime";
import { fileFailurePatterns, mineFailurePatterns, recordReflections } from "./failure-patterns";
import {
  anticipationNotices,
  newAnticipationMemory,
  type AnticipationInput,
  type AnticipationMemory,
  type AtlasNotice,
  type OfferableCapability,
  type PatternWatch,
  type RunnerWatch,
} from "../atlas-notices";
import { suggestDisabledCapabilities } from "../brain/capability-registry";
import {
  listCapabilities,
  readToolHealth,
  readToolUsage,
  type ToolkitHealth,
  type ToolReliabilityStat,
} from "../capability-trees";
import type { ToolPackManifest } from "../brain/tool-forge";
import { notifications } from "../notifications";
import { readLocalState, writeState } from "../persist";
import { runtimeSnapshot } from "../capability-runtime";
import type { GovernorStatusWithRunners, RunnerRow } from "../runner-status";
import { inQuietHours } from "../settings-runtime";
import { listWorkflowPacks, runWorkflowPack } from "../brain/workflow-forge";
import { runDueWorkflows, type ScheduleHost, type ScheduleOutcome } from "./workflow-schedule";

export type CoreCycle = {
  at: number;
  discovered: number;
  researched: number;
  note: string;
};

export type CoreState = {
  running: boolean;
  cycles: CoreCycle[];
  lastCycleAt: number;
  health: { id: string; label: string; ok: boolean; detail: string }[];
};

const MAX_CYCLES = 20;
/** The first idle pass waits this long after the boot screen has gone, then for an idle slot (at most this long). */
const FIRST_PASS_SETTLE_MS = 8_000;
const FIRST_PASS_IDLE_MS = 10_000;

/** Below this charge, on battery, even the owner who allows battery work gets only the light pass. */
export const LOW_BATTERY = 0.2;

/**
 * Which idle work may run now. Planning agents and mining failures are light and always allowed. The heavy
 * pass (health, project review, research, study) waits when the owner asked to pause on battery and the
 * machine is discharging, and always waits when the charge is very low. The owner's own work is never
 * affected: this only decides FRIDAY's background work.
 */
export function idleWorkAllowed(input: {
  battery: { level: number; charging: boolean } | null;
  pauseOnBattery: boolean;
}): { light: true; heavy: boolean; reason: string } {
  const { battery } = input;
  if (!battery || battery.charging) return { light: true, heavy: true, reason: "" };
  if (battery.level <= LOW_BATTERY) {
    return { light: true, heavy: false, reason: "battery is low" };
  }
  if (input.pauseOnBattery) return { light: true, heavy: false, reason: "paused on battery" };
  return { light: true, heavy: true, reason: "" };
}

/* ------------------------------------------------------- self-health review */

/** How often the self-health review looks again. It rides the idle timer; this only spaces it out. */
export const REVIEW_EVERY_MS = 6 * 60 * 60 * 1000;
const REVIEW_KEY = "friday.health-review.v1";

/** What one review reads of this machine and her runners. Names and numbers only. */
export type AwarenessSample = {
  gpus: string[];
  diskFreeGb: number | null;
  battery: { level: number; charging: boolean } | null;
  runners: { id: string; name: string; installed: boolean; breaker: RunnerWatch["breaker"] }[];
};

export type DriftFinding = { id: string; title: string; detail: string; runnerId?: string };

/** What the last review saw, kept so the next one can tell what changed. */
export type ReviewMemory = { at: number; gpus: string[]; runners: string[] };

/**
 * What changed since the last look: a GPU that appeared or went, a runner that was installed and is not now.
 * The first look has nothing to compare with and reports nothing. Names are compared as written.
 */
export function detectAwarenessDrift(
  previous: ReviewMemory | null,
  sample: AwarenessSample,
): DriftFinding[] {
  if (!previous) return [];
  const found: DriftFinding[] = [];
  const gpuNow = new Set(sample.gpus);
  const gpuBefore = new Set(previous.gpus);
  for (const name of sample.gpus) {
    if (!gpuBefore.has(name)) {
      found.push({
        id: `gpu-added:${name}`,
        title: "A new graphics card was found",
        detail: `${name} was not here at the last review. I will include it when I judge which local models fit.`,
      });
    }
  }
  for (const name of previous.gpus) {
    if (!gpuNow.has(name)) {
      found.push({
        id: `gpu-gone:${name}`,
        title: "A graphics card is no longer seen",
        detail: `${name} was here at the last review and is not now. Local models will be judged on what is left.`,
      });
    }
  }
  const installed = new Map(sample.runners.map((row) => [row.id, row]));
  for (const id of previous.runners) {
    const row = installed.get(id);
    if (!row || !row.installed) {
      found.push({
        id: `runner-missing:${id}`,
        title: `The ${row?.name ?? id} runner is missing`,
        detail: `${row?.name ?? id} was installed at the last review and is not now. A repair proposal is waiting for your review.`,
        runnerId: id,
      });
    }
  }
  return found;
}

export type ReviewHost = {
  now: () => number;
  sample: () => Promise<AwarenessSample>;
  patterns: () => PatternWatch[];
  offerable: () => Promise<OfferableCapability[]>;
  plannedDownloadGb: () => number | null;
  heavyRunPlanned: () => boolean;
  push: (notice: AtlasNotice) => void;
  memory: { read: () => ReviewMemory | null; write: (value: ReviewMemory) => void };
};

export type ReviewOutcome = {
  skipped: string;
  drift: DriftFinding[];
  notices: AtlasNotice[];
};

function defaultReviewHost(): ReviewHost {
  return {
    now: () => Date.now(),
    sample: async () => {
      const [hardware, battery] = await Promise.all([hardwareReading(), batteryReading()]);
      return {
        gpus: hardware?.gpus ?? [],
        diskFreeGb: hardware?.diskFreeGb ?? null,
        battery,
        runners: (
          ((runtimeSnapshot().status as GovernorStatusWithRunners | null)?.runners?.runners ??
            []) as RunnerRow[]
        ).map((row) => ({
          id: row.id,
          name: row.name,
          installed: row.installed,
          breaker: row.breaker,
        })),
      };
    },
    patterns: () =>
      mineFailurePatterns(ledger.list()).map((pattern) => ({
        fingerprint: pattern.fingerprint,
        kind: pattern.kind,
        count: pattern.count,
        suggestion: pattern.suggestion,
      })),
    offerable: async () => {
      const failed = ledger
        .list()
        .filter((task) => task.status === "failed" || task.status === "timeout")
        .slice(0, 10)
        .map((task) => `${task.kind} ${task.title}`)
        .join(" ");
      if (!failed) return [];
      const items = (await listCapabilities())?.items ?? [];
      return suggestDisabledCapabilities(failed, items, 1);
    },
    plannedDownloadGb: () => null,
    heavyRunPlanned: () => ledger.list().some((task) => task.status === "running"),
    push: (notice) =>
      notifications.push({ ...notice, source: "Self-check", route: "/self-management" }),
    memory: {
      read: () => readLocalState<ReviewMemory>(REVIEW_KEY),
      write: (value) => writeState(REVIEW_KEY, value),
    },
  };
}

/** The workflows the schedule runner reads and runs, on the real stores. */
function defaultScheduleHost(): ScheduleHost {
  return {
    list: listWorkflowPacks,
    run: (id, options) => runWorkflowPack(id, { dryRun: options.dryRun }),
    submit: (action) => governance.submit(action),
    has: (id) => Boolean(governance.get(id)),
  };
}

/** What the tool review reads. Nothing in it can change a tool. */
export type ToolReviewHost = {
  now: () => number;
  tools: () => Promise<ToolPackManifest[]>;
  reliability: () => Promise<Record<string, ToolReliabilityStat> | null>;
  health: () => Promise<Record<string, ToolkitHealth> | null>;
};

const defaultToolReviewHost: ToolReviewHost = {
  now: () => Date.now(),
  // Loaded on use, and only once something did fail: the forge is not part of the home screen.
  tools: async () => (await import("../brain/tool-forge")).listToolPacks(),
  reliability: async () => (await readToolUsage())?.reliability ?? null,
  health: () => readToolHealth(),
};

const DAY_MS = 86_400_000;
/** One tool action is proposed again only this long after the last proposal about it was settled. */
const TOOL_PROPOSAL_EVERY_MS = 7 * DAY_MS;
const SETTLED_STAGES = new Set(["completed", "rolled-back", "rejected", "failed"]);

class AutonomousCore {
  private state: CoreState = { running: false, cycles: [], lastCycleAt: 0, health: [] };
  private snapshot: CoreState = this.state;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Cancels the first pass that is still waiting for the boot screen, the settle delay or an idle slot. */
  private cancelFirstPass: (() => void) | null = null;
  private busy = false;
  private agentHost: AgentSchedulerHost | null = null;
  /** What the idle agent pass remembers: a quiet agent is not planned again until its time is up. */
  private agentPlans = createAgentPlanCache();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = {
      ...this.state,
      cycles: [...this.state.cycles],
      health: [...this.state.health],
    };
    this.listeners.forEach((l) => l());
  }

  start(): void {
    if (this.timer || typeof window === "undefined") return;
    this.state.running = true;
    const minutes = Math.max(5, autonomy.getSnapshot().idleCycleMinutes);
    this.timer = setInterval(() => void this.cycle().catch(() => undefined), minutes * 60_000);
    this.emit();
    this.cancelFirstPass = this.scheduleFirstPass();
  }

  /** The first pass runs once the boot screen has gone and the UI has settled, in an idle slot, never during start-up. */
  private scheduleFirstPass(): () => void {
    let settle: ReturnType<typeof setTimeout> | null = null;
    let idle: number | null = null;
    const idleApi = globalThis as {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    const run = () => void this.cycle().catch(() => undefined);
    const offBoot = whenBootDone(() => {
      settle = setTimeout(() => {
        if (idleApi.requestIdleCallback) {
          idle = idleApi.requestIdleCallback(run, { timeout: FIRST_PASS_IDLE_MS });
        } else run();
      }, FIRST_PASS_SETTLE_MS);
    });
    return () => {
      offBoot();
      if (settle) clearTimeout(settle);
      if (idle !== null) idleApi.cancelIdleCallback?.(idle);
    };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cancelFirstPass?.();
    this.cancelFirstPass = null;
    this.state.running = false;
    this.emit();
  }

  /** Tests inject a host so plan()/run() can run without Electron IPC. */
  setAgentHost(host: AgentSchedulerHost | null): void {
    this.agentHost = host;
  }

  /** One idle pass: enabled agents → (when autonomy is on) health → project → research. */
  async cycle(): Promise<CoreCycle | null> {
    const settings = autonomy.getSnapshot();
    if (this.busy) return null;
    const active = ledger.list().filter((t) => t.status === "running").length;
    if (active >= settings.maxConcurrentTasks) return null;

    this.busy = true;
    let discovered = 0;
    let researched = 0;
    let powerNote = "";
    let failure = "";
    try {
      // Same timer in Manual idle and Auto Mode. Agents always plan; they never
      // apply without the existing governance approval path.
      const power = idleWorkAllowed({
        battery: await batteryReading(),
        pauseOnBattery: shouldPauseOnBattery(),
      });
      // Planning agents runs real work on this PC, so on battery (when the owner paused idle work there) it waits.
      if (power.heavy) discovered += await this.checkAgents();
      discovered += this.mineFailures();
      // Read-only and gated: the self-health review and the schedule runner share this idle pass and its timer.
      await this.reviewSelf().catch(() => undefined);
      discovered += await this.reviewTools().catch(() => 0);
      if (power.heavy) await this.runSchedules().catch(() => undefined);
      if (settings.autonomyEnabled && !power.heavy) powerNote = power.reason;
      if (settings.autonomyEnabled && power.heavy) {
        discovered += await this.checkHealth();
        discovered += await this.reviewProject();
        researched = await this.research(settings.researchDepth);
        discovered += this.study(settings);
      }
    } catch (error) {
      // A pass that fails is a recorded failed pass, not an unhandled rejection from the timer.
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      this.busy = false;
    }

    const cycle: CoreCycle = {
      at: Date.now(),
      discovered,
      researched,
      note: failure
        ? `idle pass failed — ${failure}`
        : discovered
          ? `${discovered} improvement(s) queued for approval`
          : settings.autonomyEnabled
            ? powerNote
              ? `light pass only — ${powerNote}`
              : "no new work — FRIDAY is healthy"
            : "idle agent pass — no actionable plans",
    };
    this.state.cycles = [cycle, ...this.state.cycles].slice(0, MAX_CYCLES);
    this.state.lastCycleAt = cycle.at;
    this.emit();
    dispatchPluginHook("on-idle", {
      at: cycle.at,
      discovered: cycle.discovered,
      researched: cycle.researched,
      note: cycle.note,
    });
    return cycle;
  }

  /* --------------------------------------------------------- self review */

  private reviewHost: ReviewHost | null = null;
  private scheduleHost: ScheduleHost | null = null;
  /** Made on first use: this module and the notices module reach each other through the conduct rules. */
  private anticipation: AnticipationMemory | null = null;

  /** Tests inject the machine reading so the review runs without a desktop. */
  setReviewHost(host: ReviewHost | null): void {
    this.reviewHost = host;
    this.anticipation = null;
  }

  setScheduleHost(host: ScheduleHost | null): void {
    this.scheduleHost = host;
  }

  /**
   * The scheduled self-health review, on this one idle timer. It compares the machine and her runners with the
   * last look, files a repair proposal for what went missing, and may say one calm line about what it sees coming.
   * It reads and files only: nothing is applied, and Stop everything skips it. `force` ignores the spacing.
   */
  async reviewSelf(force = false): Promise<ReviewOutcome> {
    const host = this.reviewHost ?? defaultReviewHost();
    const settings = autonomy.getSnapshot();
    const out: ReviewOutcome = { skipped: "", drift: [], notices: [] };
    if (settings.halted) {
      out.skipped = "Stop everything is on";
      return out;
    }
    const now = host.now();
    const before = host.memory.read();
    if (!force && before && now - before.at < REVIEW_EVERY_MS) {
      out.skipped = "reviewed recently";
      return out;
    }
    let sample: AwarenessSample;
    try {
      sample = await host.sample();
    } catch {
      out.skipped = "the machine could not be read";
      return out;
    }
    out.drift = detectAwarenessDrift(before, sample);
    if (settings.autonomyEnabled) {
      for (const found of out.drift) {
        if (!found.runnerId) continue;
        this.propose({
          id: `gov:drift:${found.id}`,
          kind: "repair",
          title: found.title,
          rationale: found.detail,
          risk: "review",
          evidence: [`self-health review: ${found.id}`],
        });
      }
    }
    const input: AnticipationInput = {
      now,
      hour: new Date(now).getHours(),
      diskFreeGb: sample.diskFreeGb,
      plannedDownloadGb: host.plannedDownloadGb(),
      battery: sample.battery,
      heavyRunPlanned: host.heavyRunPlanned(),
      runners: sample.runners.map((row) => ({ id: row.id, name: row.name, breaker: row.breaker })),
      patterns: host.patterns(),
      offerable: await host.offerable().catch(() => []),
      drift: out.drift.map(({ id, title, detail }) => ({ id, title, detail })),
      level: settings.approvalLevel,
      halted: settings.halted,
      quiet: inQuietHours(now),
      mayOfferCapability: mayOffer("capability", now),
    };
    this.anticipation ??= newAnticipationMemory();
    out.notices = anticipationNotices(input, this.anticipation);
    for (const notice of out.notices) host.push(notice);
    host.memory.write({
      at: now,
      gpus: sample.gpus,
      runners: sample.runners.filter((row) => row.installed).map((row) => row.id),
    });
    return out;
  }

  private toolReviewHost: ToolReviewHost = defaultToolReviewHost;

  /** Tests inject the run journal's reading so the review runs without a desktop. */
  setToolReviewHost(host: ToolReviewHost | null): void {
    this.toolReviewHost = host ?? defaultToolReviewHost;
  }

  /**
   * Tool actions that keep failing, on this one idle timer: one review item each, never two for the same action while
   * one is open or was settled this week. It files only; fixing, installing and switching stay the owner's.
   */
  async reviewTools(): Promise<number> {
    if (autonomy.getSnapshot().halted) return 0;
    const host = this.toolReviewHost;
    const reliability = await host.reliability();
    if (!Object.values(reliability ?? {}).some((row) => row.failures > 1)) return 0;
    const { repeatedToolFailures } = await import("../brain/tool-manager");
    const now = host.now();
    const [tools, health] = await Promise.all([host.tools(), host.health().catch(() => null)]);
    let queued = 0;
    for (const found of repeatedToolFailures(tools, reliability, health, now)) {
      const base = `gov:tool-failing:${found.key}`;
      const known = governance
        .list()
        .some(
          (item) =>
            (item.id === base || item.id.startsWith(`${base}:`)) &&
            (!SETTLED_STAGES.has(item.stage) || now - item.updatedAt < TOOL_PROPOSAL_EVERY_MS),
        );
      if (known) continue;
      queued += this.propose({
        id: governance.get(base) ? `${base}:${Math.floor(now / DAY_MS)}` : base,
        kind: "repair",
        title: found.title,
        rationale: found.detail,
        risk: "review",
        evidence: [found.evidence],
      });
    }
    return queued;
  }

  /** Due workflows the owner enabled, on this same timer. Dry-run for safe ones; the rest go through governance. */
  async runSchedules(now = Date.now()): Promise<ScheduleOutcome> {
    const settings = autonomy.getSnapshot();
    return runDueWorkflows(
      this.scheduleHost ?? defaultScheduleHost(),
      { halted: settings.halted, level: settings.approvalLevel },
      now,
    );
  }

  /* -------------------------------------------------------------- agents */

  /** Plan enabled agents on this idle tick; file actionable work for approval. */
  async checkAgents(): Promise<number> {
    // At most four agents are planned per pass (the rest follow on the next, in rotation), one after another.
    return reviewEnabledAgents(this.agentHost ?? desktopAgentHost(), {
      cache: this.agentPlans,
      concurrency: 1,
      maxPerPass: 4,
    });
  }

  /* -------------------------------------------------------------- health */

  /** Continuous health: core, models, runtimes, database, bridge. */
  async checkHealth(): Promise<number> {
    const checks: CoreState["health"] = [];
    const doc = doctor.getSnapshot();
    const problems = (doc.checks ?? []).filter((c: DoctorCheck) => isProblem(c.status));

    checks.push({
      id: "diagnostics",
      label: "Environment",
      ok: problems.length === 0,
      detail: doc.checks?.length
        ? `${problems.length} problem(s) across ${doc.checks.length} checks`
        : "not diagnosed yet",
    });

    if (selfBridgeAvailable()) {
      const health = await selfHealth();
      checks.push({
        id: "core",
        label: "Core runtime",
        ok: Boolean(health?.ok),
        detail: health?.detail ?? "no response from the desktop core",
      });
    }

    const failures = ledger
      .list()
      .filter(
        (t) =>
          Date.now() - t.startedAt < 3_600_000 && (t.status === "failed" || t.status === "timeout"),
      );
    checks.push({
      id: "tasks",
      label: "Task health",
      ok: failures.length < 2,
      detail: `${failures.length} failed task(s) in the last hour`,
    });

    this.state.health = checks;
    this.emit();

    let queued = 0;
    for (const check of problems.slice(0, 5)) {
      queued += this.propose({
        id: `gov:repair:${check.id}`,
        kind: "repair",
        title: `Repair ${check.label}`,
        rationale: check.detail || `${check.label} reported ${check.status}.`,
        risk: check.fixable ? "safe" : "review",
        evidence: [`doctor/${check.id} → ${check.status}`, check.fix ?? ""].filter(Boolean),
      });
    }
    if (failures.length >= 2) {
      queued += this.propose({
        id: `gov:learn:${new Date().toISOString().slice(0, 10)}`,
        kind: "code-change",
        title: "Study repeated task failures and store a working pattern",
        rationale:
          "Several tasks failed in the last hour. FRIDAY can read the failure logs, reproduce them in the sandbox and propose a fix instead of repeating the mistake.",
        risk: "safe",
        evidence: failures.slice(0, 4).map((f) => `${f.kind}: ${f.title} — ${f.error ?? f.status}`),
      });
    }
    return queued;
  }

  /* ------------------------------------------------------------- project */

  /** Reads FRIDAY's own architecture index, sandbox verify cache, and AUDIT.md. */
  async reviewProject(): Promise<number> {
    const { inspectSourceHealth, proposeSourceFix } = await import("../brain/self-diagnosis");
    const problems = await inspectSourceHealth({ verify: false });
    let queued = 0;
    for (const problem of problems) {
      queued += proposeSourceFix(problem).queued ? 1 : 0;
    }
    return queued;
  }

  /* ------------------------------------------------------------ research */

  /**
   * Looks up what FRIDAY is missing. Searching is read-only, but every result
   * she wants to *use* is filed as an approval-gated item first.
   */
  async research(depth: number): Promise<number> {
    const settings = autonomy.getSnapshot();
    if (!settings.researchEnabled || !browserAvailable()) return 0;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;

    const topics = this.researchTopics().slice(0, Math.max(1, depth));
    let count = 0;
    for (const topic of topics) {
      const response = await webSearch(topic.query, 5);
      if (!response.ok) continue;
      const allowed = response.results.filter((r) => autonomy.allowsSource(r.url));
      if (!allowed.length) continue;
      count += 1;
      this.propose({
        id: `gov:research:${topic.id}`,
        kind: "research",
        title: `Learn: ${topic.title}`,
        rationale: `${topic.reason} FRIDAY found ${allowed.length} allowed source(s) and can read them, extract the steps and propose the change.`,
        risk: "review",
        evidence: allowed.slice(0, 3).map((r) => `${r.title} — ${r.url}`),
      });
    }
    return count;
  }

  private researchTopics(): { id: string; query: string; title: string; reason: string }[] {
    const doc = doctor.getSnapshot();
    const problems = (doc.checks ?? []).filter((c: DoctorCheck) => isProblem(c.status));
    return problems.slice(0, 4).map((check) => ({
      id: check.id,
      query: `${check.label} ${check.status} windows fix ${check.cause ?? ""}`.trim(),
      title: check.label,
      reason: `${check.label} is ${check.status}: ${check.detail || "no local fix known yet"}.`,
    }));
  }

  /* --------------------------------------------------------------- study */

  private lastStudyAt = 0;

  /**
   * Idle study: tasks that failed in the last day become practice items, filed through the same
   * approval queue. It rides this one idle timer, never starts its own, and does nothing while the
   * kill switch is on. Nothing here runs or applies work; the owner approves what gets done.
   */
  /** A fault that keeps coming back across tasks is filed once for review. Event-driven: no extra timer. */
  private mineFailures(): number {
    try {
      // One short, scrubbed reflection note per new error signature goes to memory as data; nothing runs from it.
      recordReflections(ledger.list());
      const filed = fileFailurePatterns(mineFailurePatterns(ledger.list()));
      return filed.filter((item) => item.queued).length;
    } catch {
      return 0;
    }
  }

  private study(settings: ReturnType<typeof autonomy.getSnapshot>): number {
    const day = Date.now() - 86_400_000;
    const findings = ledger
      .list()
      .filter((t) => t.startedAt > day && (t.status === "failed" || t.status === "timeout"))
      .map((t) => ({ id: `study-${t.kind}`, title: t.title }));
    const plan = planStudy({
      findings,
      level:
        settings.approvalLevel === "strict"
          ? "ask"
          : settings.approvalLevel === "full"
            ? "full"
            : "balanced",
      busy: false,
      killSwitch: settings.halted,
      idleCycleMinutes: settings.idleCycleMinutes,
      lastRunAt: this.lastStudyAt,
      now: Date.now(),
      successes: studySuccesses(),
    });
    const tasks = [...plan.run, ...plan.propose];
    if (!tasks.length) return 0;
    this.lastStudyAt = Date.now();
    let queued = 0;
    for (const task of tasks) {
      if (governance.get(task.id) || !mayOffer("practice")) continue;
      queued += 1;
      // The practice itself is real work, so it goes through the approval gate like any other: the owner's
      // dial decides whether it waits for a yes or runs in idle time.
      void governance
        .submit({
          id: task.id,
          kind: "skill",
          title: `Practise: ${task.title}`,
          rationale: `${task.task} (${plan.reason}). It failed in the last day; practising it in the sandbox is the next step.`,
          risk: "review",
          evidence: [`band ${task.band}`],
          dryRun: async () => ({
            ok: true,
            detail:
              "a short practice program will be written and run in the scratch sandbox once approved",
          }),
          apply: async () => {
            const done = await practiceInSandbox(task, {
              ask: (prompt, options) => askVerified(prompt, { timeoutMs: 90_000, ...options }),
              port: sandboxToolPort("full", false),
            });
            return done;
          },
        })
        .catch(() => undefined);
    }
    return queued;
  }

  /* ----------------------------------------------------------- proposals */

  private propose(input: {
    id: string;
    kind: Parameters<typeof governance.discover>[0]["kind"];
    title: string;
    rationale: string;
    risk: GovRisk;
    evidence: string[];
  }): number {
    const before = governance.get(input.id);
    if (before) return 0;
    governance.discover(input);
    return 1;
  }

  /** Tests and self-knowledge: this worker never applies, only proposes. */
  appliesDirectly(): boolean {
    return false;
  }
}

export const autonomousCore = new AutonomousCore();

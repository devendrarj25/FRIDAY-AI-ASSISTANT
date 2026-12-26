/**
 * FRIDAY · continuous background work
 *
 * A single, cheap scheduler that keeps FRIDAY working while nothing is being
 * asked of her. It owns one timer for all jobs (no per-job intervals, no
 * polling storms), skips a job when the app is hidden or a job is still
 * running, and records every run so the owner can see what she actually did.
 *
 * The app shell starts it once, whatever page is open first (shell-services.ts). Two kinds of job share the timer: her
 * own upkeep, which the owner may pause, and the light jobs he counts on (`always`: reminders, workflow and agent
 * times), which a pause never touches. A job he switched off, the pause and the time of each upkeep run are kept, so a
 * restart changes none of them.
 *
 * Each job calls a real subsystem — there is no synthetic activity here.
 */

import { tidyFabric } from "../brain/memory-fabric";
import { inspectSelf } from "../brain/self-diagnosis";
import { doctor, isProblemCheck } from "../doctor-engine";
import { networkMeter } from "../network";
import { notifications } from "../notifications";
import { autonomy } from "./autonomy";
import { MEMORY_STORE_MODE_KEY, memory } from "./memory-engine";
import { readLocalState, restoreFromDisk, writeState } from "../persist";
import { taskGraph } from "./task-graph";
import { ensureIdleWork, registerTaskRunners } from "./task-runners";
import { personalDesk } from "../personal-desk";
import { commitmentBook } from "../brain/commitments";
import { peopleMemory } from "../brain/people-memory";
import { deliverDigest, deliverDueCommitments } from "../proactive-digest";
import { runDueAgents } from "./agent-scheduler";
import { runbookBook } from "./runbooks";
import { dreamNow } from "./dreaming";
import { consolidateSkills, pruneSkills } from "./skill-loop";
import { scanFolders } from "../folder-watch";
import { refreshWatch } from "../connector-watch";
import { listConnectors } from "../connectors";
import {
  prefNumber,
  prefOn,
  shouldOptimizeMemory,
  shouldMirrorMemory,
  shouldPauseOnBattery,
  shouldRunBackground,
  shouldSnapshotMemory,
  shouldStayOffRecord,
} from "../settings-runtime";

export type BackgroundRun = {
  id: string;
  jobId: string;
  job: string;
  at: number;
  ms: number;
  ok: boolean;
  note: string;
};

export type BackgroundJob = {
  id: string;
  label: string;
  /** How often it may run, in minutes. */
  everyMinutes: number;
  lastAt: number;
  enabled: boolean;
  /**
   * A light job the owner is counting on (a reminder at the time he set). It runs on every tick, also while the
   * window is hidden in the tray and while a long job is running, and never waits behind another job.
   */
  always?: boolean;
  run: () => Promise<string>;
};

export type BackgroundJobView = Pick<
  BackgroundJob,
  "id" | "label" | "everyMinutes" | "lastAt" | "enabled"
> & {
  /** The owner counts on it: a pause of the upkeep leaves it alone. */
  always: boolean;
  running: boolean;
  /** How its last run of this session went. */
  last?: BackgroundRun;
};

export type BackgroundState = {
  /** The timer is on and the upkeep is not paused. */
  running: boolean;
  /** The timer is on: reminders and times are looked at. */
  started: boolean;
  jobs: BackgroundJobView[];
  runs: BackgroundRun[];
};

/** What a restart must not forget. */
type StoredJobs = { off?: string[]; paused?: boolean; lastAt?: Record<string, number> };
const STORE_KEY = "friday.background-jobs.v1";

const TICK_MS = 60_000;
const MAX_RUNS = 40;
/** A job that runs at most this often keeps its last time over a restart, so a daily one is not run at every start. */
const KEEP_TIME_MINUTES = 120;

/** The SQLite copy of memory keeps itself in step and backs up once a day; its client loads only when the mode is on. */
async function maintainStoredMemory(): Promise<string> {
  const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
  if (mode !== "dual" && mode !== "sqlite") return "";
  return (await import("./memory-store")).memoryStore.maintain();
}

class BackgroundTasks {
  private jobs: BackgroundJob[] = [];
  private state: BackgroundState = { running: false, started: false, jobs: [], runs: [] };
  private snapshot: BackgroundState = this.state;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private busyId = "";
  private stored: Required<StoredJobs> = { off: [], paused: false, lastAt: {} };

  constructor() {
    this.takeStored(readLocalState<StoredJobs>(STORE_KEY));
    restoreFromDisk<StoredJobs>(STORE_KEY, (disk) => {
      this.takeStored(disk);
      this.applyStored();
      this.emit();
    });
    this.register({
      id: "health",
      label: "Health watch",
      everyMinutes: 10,
      run: async () => {
        await doctor.scan();
        const checks = doctor.getSnapshot().checks ?? [];
        const bad = checks.filter((c) => isProblemCheck(c)).length;
        // The doctor is only the machine half. Her own self-assessment folds in
        // the system map, models and capabilities too — and the doctor.subscribe
        // wiring in notification-wiring.ts turns each problem into a real
        // notification, so this note reports the whole picture, not a subset.
        let mine = 0;
        try {
          mine = inspectSelf().problems.length;
        } catch {
          /* stores not hydrated yet */
        }
        if (bad || mine) {
          return `${bad} environment problem(s), ${mine} issue(s) I'm tracking overall`;
        }
        return `${checks.length} checks healthy, nothing flagged`;
      },
    });

    this.register({
      id: "memory",
      label: "Memory upkeep",
      everyMinutes: 30,
      run: async () => {
        // Snapshot first (so it holds the record before this pass), but never over a good one when memory shrank.
        const kept =
          shouldSnapshotMemory() || shouldOptimizeMemory() ? memory.backup({ guard: true }) : 0;
        const archived = shouldOptimizeMemory() ? memory.decayStale() : 0;
        const dropped = shouldOptimizeMemory() ? memory.optimize() : 0;
        const stored = await maintainStoredMemory();
        const tidy = tidyFabric();
        if (tidy.contradictions)
          return `${tidy.contradictions} pair(s) of memories contradict each other: review them`;
        if (tidy.promoted) return `${tidy.promoted} verified memory(ies) settled as knowledge`;
        if (kept && dropped) return `${kept} memories backed up, ${dropped} compacted`;
        if (archived) return `${archived} stale record(s) archived`;
        if (stored) return stored;
        if (kept) return `${kept} memories backed up`;
        if (dropped) return `${dropped} memories compacted`;
        return "nothing new to back up";
      },
    });
    this.register({
      id: "memory-mirror",
      label: "Memory Markdown mirror",
      everyMinutes: 5,
      run: async () => {
        if (!shouldMirrorMemory()) return "the Markdown mirror is switched off in Settings";
        if (shouldStayOffRecord()) return "off the record: nothing is written";
        const { syncMirror } = await import("./memory-controls");
        const status = await syncMirror();
        if (!status) return "waiting: the kernel did not answer";
        return status.pendingEdits
          ? `${status.pendingEdits} hand edit(s) in the mirror wait for your decision`
          : "mirror files are up to date";
      },
    });
    this.register({
      id: "memory-consolidate",
      label: "Nightly memory tidy-up",
      // The shared poller asks again every couple of idle cycles; the pass itself runs once a night (see
      // `consolidationDue`), only while nothing of the owner's is running and Stop everything is off.
      everyMinutes: Math.max(30, autonomy.getSnapshot().idleCycleMinutes * 2),
      run: async () => {
        const settings = autonomy.getSnapshot();
        if (settings.halted) return "paused: Stop everything is on";
        if (!settings.autonomyEnabled) return "background work is switched off";
        if (!shouldOptimizeMemory()) return "memory upkeep is switched off in Settings";
        if (taskGraph.busy()) return "waiting: owner work is running";
        const tidy = await import("./memory-consolidator");
        const now = Date.now();
        const due = tidy.consolidationDue({
          now,
          lastRunAt: tidy.lastConsolidationAt(),
          localHour: new Date(now).getHours(),
        });
        if (!due) return "not due yet";
        const report = await tidy.runConsolidation({ now });
        // A pass that looked and found nothing, held back, or asked the owner is done for tonight; one that did
        // not start (Stop everything, a failure) is tried again.
        if (["applied", "partial", "proposed", "empty", "guard"].includes(report.status)) {
          tidy.noteConsolidationChecked(now);
        }
        return report.note && report.status !== "applied" && report.status !== "proposed"
          ? `${tidy.reportLine(report)} (${report.note})`
          : tidy.reportLine(report);
      },
    });
    this.register({
      id: "digest",
      label: "Morning and evening digest",
      everyMinutes: 20,
      run: async () => {
        // The saved copies of the owner's people, reminders and runbooks catch up with the kernel's first (a poll, not a timer).
        await Promise.all([
          commitmentBook().sync(),
          peopleMemory().sync(),
          runbookBook().sync(),
        ]).catch(() => undefined);
        const out = deliverDigest();
        const due = deliverDueCommitments();
        const said = [
          out.delivered ? `${out.lines.length} line(s) offered` : "",
          due.delivered ? `${due.lines.length} reminder(s) offered` : "",
        ].filter(Boolean);
        return said.length ? said.join("; ") : out.delivered ? "" : out.reason;
      },
    });
    this.register({
      id: "folders",
      label: "New files in shared folders",
      everyMinutes: 10,
      run: async () => (await scanFolders()).note,
    });
    this.register({
      id: "connectors",
      label: "Mail and calendar",
      everyMinutes: 30,
      run: async () => (await refreshWatch(await listConnectors())).note,
    });
    this.register({
      id: "skills-tidy",
      label: "Tidy learned skills",
      everyMinutes: 24 * 60,
      run: async () => {
        const merged = consolidateSkills().merged;
        const pruned = pruneSkills();
        const bits = [
          merged ? `${merged} near-duplicate skill(s) merged` : "",
          pruned.archived ? `${pruned.archived} stale skill(s) archived` : "",
          pruned.expired ? `${pruned.expired} unvalidated candidate(s) retired` : "",
        ].filter(Boolean);
        return bits.length ? bits.join(", ") : "skills already tidy";
      },
    });
    this.register({
      id: "dreaming",
      label: "Look back at what worked",
      everyMinutes: 24 * 60,
      run: async () => {
        const out = dreamNow();
        return out.filed
          ? `${out.filed} lesson(s) offered for approval`
          : `${out.found} recurring success(es), none new`;
      },
    });
    this.register({
      id: "desk-reminders",
      label: "Due reminders",
      everyMinutes: 1,
      always: true,
      run: async () => {
        const imported = await personalDesk.importToolReminders();
        const due = personalDesk.fireDueReminders();
        const note = imported ? `, ${imported} added from tools` : "";
        return due.length ? `${due.length} reminder(s) due${note}` : `nothing due${note}`;
      },
    });
    this.register({
      id: "agents",
      label: "Agents at their time",
      everyMinutes: 1,
      always: true,
      run: async () => {
        const ran = await runDueAgents();
        return ran.length ? `${ran.length} agent(s) started at their time` : "no agent is due";
      },
    });
    this.register({
      id: "network",
      label: "Connection watch",
      everyMinutes: 5,
      run: async () => {
        await networkMeter.probeLatency();
        const net = networkMeter.getSnapshot();
        return net.online ? `online · ${Math.round(net.latencyMs)}ms` : "offline";
      },
    });
    this.register({
      id: "improve",
      label: "Self-improvement pass",
      everyMinutes: Math.max(15, autonomy.getSnapshot().idleCycleMinutes),
      run: async () => {
        // Idle self-work now runs as a low-priority graph so it checkpoints and
        // pauses the instant the owner sends something. Same pipeline, just
        // interruptible.
        if (taskGraph.busy()) return "skipped — owner work is queued or running";
        ensureIdleWork();
        await taskGraph.pump();
        const idle = taskGraph
          .list()
          .find((graph) => graph.priority === "idle" && graph.finishedAt);
        return idle?.nodes.at(-1)?.checkpoint?.result ?? "idle pass scheduled";
      },
    });

    // Safety net: after a restart (or a paused/queued graph) this brings the
    // durable task graph back to life without a second scheduler.
    this.register({
      id: "graph",
      label: "Task graph",
      everyMinutes: 2,
      run: async () => {
        registerTaskRunners();
        await taskGraph.pump();
        const snapshot = taskGraph.getSnapshot();
        const running = snapshot.runningId ? 1 : 0;
        return `${running} running · ${snapshot.queue.length} queued`;
      },
    });
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private takeStored(raw: StoredJobs | null): void {
    const lastAt = raw?.lastAt && typeof raw.lastAt === "object" ? raw.lastAt : {};
    this.stored = {
      off: Array.isArray(raw?.off) ? raw.off.filter((id) => typeof id === "string") : [],
      paused: raw?.paused === true,
      // A clock that was set back must not hold a job until it catches up.
      lastAt: Object.fromEntries(
        Object.entries(lastAt).filter(([, at]) => Number.isFinite(at) && at <= Date.now()),
      ),
    };
  }

  private applyStored(): void {
    for (const job of this.jobs) {
      job.enabled = !this.stored.off.includes(job.id);
      job.lastAt = Math.max(job.lastAt, this.stored.lastAt[job.id] ?? 0);
    }
  }

  private save(): void {
    writeState(STORE_KEY, { ...this.stored });
  }

  private emit() {
    this.state.started = this.timer !== null;
    this.state.running = this.state.started && !this.stored.paused;
    this.state.jobs = this.jobs.map(({ id, label, everyMinutes, lastAt, enabled, always }) => {
      const last = this.state.runs.find((run) => run.jobId === id);
      return {
        id,
        label,
        everyMinutes,
        lastAt,
        enabled,
        always: always === true,
        running: this.busyId === id || this.alwaysRunning.has(id),
        ...(last ? { last } : {}),
      };
    });
    this.snapshot = { ...this.state, jobs: [...this.state.jobs], runs: [...this.state.runs] };
    this.listeners.forEach((l) => l());
  }

  register(job: Omit<BackgroundJob, "lastAt" | "enabled"> & { enabled?: boolean }): void {
    if (this.jobs.some((j) => j.id === job.id)) return;
    this.jobs.push({
      ...job,
      lastAt: this.stored.lastAt[job.id] ?? 0,
      enabled: (job.enabled ?? true) && !this.stored.off.includes(job.id),
    });
    this.emit();
  }

  setEnabled(id: string, enabled: boolean): void {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.enabled === enabled) return;
    job.enabled = enabled;
    this.stored.off = [...this.stored.off.filter((off) => off !== id), ...(enabled ? [] : [id])];
    this.save();
    this.emit();
  }

  /** The timer, once for the whole app. A pause of the upkeep the owner made before a restart stays. */
  begin(): void {
    if (this.timer || typeof window === "undefined") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.emit();
    // Let the window settle before the first pass.
    setTimeout(() => void this.tick(), 20_000);
  }

  /** The owner's Resume: the upkeep runs again. */
  start(): void {
    if (this.stored.paused) {
      this.stored.paused = false;
      this.save();
    }
    this.begin();
    this.emit();
  }

  /** The owner's Pause: her own upkeep waits, also after a restart. His reminders and times go on. */
  stop(): void {
    if (!this.stored.paused) {
      this.stored.paused = true;
      this.save();
    }
    this.emit();
  }

  private alwaysRunning = new Set<string>();

  /** The light jobs the owner counts on. They are not held back by a hidden window or a job already running. */
  private async runAlways(): Promise<void> {
    const now = Date.now();
    for (const job of this.jobs) {
      if (!job.always || !job.enabled || this.alwaysRunning.has(job.id)) continue;
      // Half a tick of slack: a timer that fires a moment early must not make a one-minute job run every other minute.
      if (now - job.lastAt < job.everyMinutes * 60_000 - TICK_MS / 2) continue;
      await this.runAlwaysJob(job);
    }
  }

  private async runAlwaysJob(job: BackgroundJob): Promise<BackgroundRun> {
    this.alwaysRunning.add(job.id);
    const started = Date.now();
    // Counted from the start: a job that takes a while still comes back at its next minute.
    job.lastAt = started;
    let ok = true;
    let note: string;
    try {
      note = await job.run();
    } catch (error) {
      ok = false;
      note = error instanceof Error ? error.message : String(error);
    } finally {
      this.alwaysRunning.delete(job.id);
    }
    return this.record(job, started, ok, note);
  }

  private record(job: BackgroundJob, started: number, ok: boolean, note: string): BackgroundRun {
    const run: BackgroundRun = {
      id: `${job.id}-${started}`,
      jobId: job.id,
      job: job.label,
      at: started,
      ms: Date.now() - started,
      ok,
      note,
    };
    // A minute job says "nothing due" all day: one row of it is kept, so it never pushes the other runs out.
    const before = job.always
      ? this.state.runs.filter((row) => row.jobId !== job.id || !row.ok)
      : this.state.runs;
    this.state.runs = [run, ...before].slice(0, MAX_RUNS);
    this.emit();
    if (!ok) {
      notifications.push({
        id: `background:${job.id}:failed`,
        level: "warn",
        title: `${job.label} could not finish`,
        detail: note,
        source: "Background work",
        route: "/automations?section=upkeep",
      });
    }
    return run;
  }

  /** Runs one named job immediately (owner-triggered), bypassing the schedule. */
  async runNow(id: string): Promise<BackgroundRun | null> {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return null;
    if (job.always) return this.alwaysRunning.has(id) ? null : this.runAlwaysJob(job);
    if (this.busy) return null;
    return this.tick(job);
  }

  /** One scheduler pass — runs at most one due job so the UI never stalls. */
  async tick(forced?: BackgroundJob): Promise<BackgroundRun | null> {
    if (typeof document === "undefined") return null;
    if (!forced) await this.runAlways();
    if (this.busy) return null;

    if (!forced && document.hidden) return null;
    if (!forced && (this.stored.paused || !shouldRunBackground())) return null;
    const now = Date.now();
    const due =
      forced ??
      this.jobs
        .filter((j) => j.enabled && !j.always && now - j.lastAt >= j.everyMinutes * 60_000)
        .sort((a, b) => a.lastAt - b.lastAt)[0];
    if (!due) return null;
    if (!forced && shouldPauseOnBattery() && due.id === "improve") {
      if (await deviceOnBattery()) return null;
    }
    if (!forced && due.id === "improve" && prefOn("throttleFullscreen", false)) {
      if (typeof document !== "undefined" && (!document.hasFocus() || document.fullscreenElement)) {
        return null;
      }
    }
    if (!forced && due.id === "improve" && (await cpuOverBudget())) return null;

    this.busy = true;
    this.busyId = due.id;
    this.emit();
    const started = Date.now();
    let ok = true;
    let note: string;
    try {
      note = await due.run();
    } catch (error) {
      ok = false;
      note = error instanceof Error ? error.message : String(error);
    } finally {
      due.lastAt = Date.now();
      this.busy = false;
      this.busyId = "";
      // Only what runs rarely: a health look or a digest is wanted again soon after every start.
      if (due.everyMinutes >= KEEP_TIME_MINUTES) {
        this.stored.lastAt = { ...this.stored.lastAt, [due.id]: due.lastAt };
        this.save();
      }
    }

    const run = this.record(due, started, ok, note);
    return run;
  }
}

export const backgroundTasks = new BackgroundTasks();

async function deviceOnBattery(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ charging: boolean }>;
    };
    if (!nav.getBattery) return false;
    const battery = await nav.getBattery();
    return Boolean(battery) && battery.charging === false;
  } catch {
    return false;
  }
}

async function cpuOverBudget(): Promise<boolean> {
  const budget = prefNumber("cpuBudget", 50, 10, 100);
  if (budget >= 100) return false;
  try {
    const api = (
      window as unknown as {
        friday?: { systemMetrics?: () => Promise<{ cpu?: { percent?: number | null } } | null> };
      }
    ).friday;
    const sample = await api?.systemMetrics?.();
    const percent = sample?.cpu?.percent;
    return typeof percent === "number" && percent > budget;
  } catch {
    return false;
  }
}

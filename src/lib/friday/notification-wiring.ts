/**
 * FRIDAY · notification wiring
 *
 * Connects the notification centre to the real subsystems already running in
 * the app. Everything is subscription-based — no polling, no timers, and each
 * source publishes stable ids so a persistent condition never spams the list.
 *
 * Sources: environment doctor, self-governance approvals, task ledger,
 * autonomous background cycles and network availability.
 */

import { inspectSelf, type SelfProblem, type SelfReport } from "./brain/self-diagnosis";
import { DOCTOR_ADDRESS } from "./doctor-sections";
import { doctor, isProblem, isProblemCheck, isWarning, type DoctorCheck } from "./doctor-engine";

/** What FRIDAY puts on screen when she needs the owner to understand a fault. */
function describeProblem(problem: SelfProblem): string {
  const lines = [problem.detail];
  const fix = problem.fix ?? problem.knowledge?.steps?.[0];
  if (fix) lines.push("", `Fix: ${fix}`);
  if (problem.knowledge?.source) lines.push(`Source: ${problem.knowledge.source}`);
  return lines.join("\n");
}

import { agentRunIn, agentRunRoute } from "./agents-sections";
import { atlasNotices, newNoticeMemory } from "./atlas-notices";
import { latestReliability, subscribeSelfAtlas } from "./self-atlas";
import { githubUpdateState, onGithubUpdate, onGithubUpdateHealth } from "./github-updates";
import { networkMeter } from "./network";
import { noticeGate, startNoticeGate } from "./notification-gate";
import { selfProblemRaises } from "./notification-policy";
import { notifications } from "./notifications";
import { autonomousCore, type CoreCycle } from "./self/autonomous-core";
import { governance } from "./self/governance";
import { systemMap } from "./system-map";
import { installToastMirror } from "./toast-bridge";
import { ledger } from "./self/task-ledger";
import { taskGraph, type TaskGraph } from "./self/task-graph";
import { announceBackgroundTask, type TaskUpdate } from "./voice-engine/voice-tasks";

let wired = false;

/** The tab each kind of notice is about, so it opens on the matter and not on the front of the page. */
const SELF_APPROVALS = "/self-management?section=autonomy&part=approvals";
const SELF_ATLAS = "/self-management?section=health&part=atlas";
const SUBSYSTEM_PROBLEMS = "/status?section=subsystems&status=problems";
const UPDATES = "/settings?section=updates";

type Notice = Parameters<typeof notifications.push>[0];

/** Where a notice about a task leads: the run itself when an agent did the work, else the Tasks page. */
const graphRoute = (graph: TaskGraph): string => {
  const run = graph.nodes.map((node) => agentRunIn(node.instruction)).find(Boolean);
  return run ? agentRunRoute(run) : "/tasks";
};

/**
 * What an idle pass has to say. One that broke off is a warning, under one id however often it repeats, and never good
 * news; one that finished says something only when it put work in front of the owner.
 */
export function cycleNotice(cycle: CoreCycle): Notice | null {
  if (cycle.failed)
    return {
      id: "core:cycle:failed",
      level: "warn",
      title: "Idle self-work failed",
      detail: cycle.note,
      source: "Autonomous core",
      route: "/self-management?section=autonomy&part=core",
    };
  if (cycle.discovered <= 0) return null;
  return {
    id: `core:cycle:${cycle.at}`,
    level: "info",
    title: "FRIDAY prepared new improvements",
    detail: cycle.note,
    source: "Autonomous core",
    route: "/self-management?section=improvements&part=proposals",
  };
}

/** What an installed FRIDAY found about its own folder in the background (electron/github-sync.cjs checkFolder). */
export interface FolderUpdateState {
  stale?: boolean;
  behind?: boolean;
  folderCommit?: string;
  builtCommit?: string;
  remoteCommit?: string;
  remoteTitle?: string;
}

type FolderBridge = {
  onRootUpdateStale?: (fn: (state: FolderUpdateState) => void) => (() => void) | void;
};

const folderBridge = (): FolderBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window.friday as unknown as FolderBridge | undefined);

// The id carries the whole commit, as the release notice carries its whole ref: a 7-character prefix of only digits
// would be read as a counter by noticeSubject, so two different commits could share one notice key.
const noticeCommit = (commit: string | undefined) =>
  String(commit ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-z]/g, "");

/**
 * The notices for the folder: one per commit (a new commit is news again, the same one never stacks), routed to
 * Settings → Updates → Update the folder. They only inform: nothing is updated or built without the owner.
 */
/** Settings > Updates, opened on the folder ("root") tab: where "Update the folder" lives. */
export const FOLDER_UPDATE_ROUTE = "/settings?section=updates&tab=root";

export function folderUpdateNotices(state: FolderUpdateState | null | undefined): Notice[] {
  if (!state) return [];
  const notices: Notice[] = [];
  const remote = noticeCommit(state.remoteCommit);
  if (state.behind && remote) {
    const title = clip(String(state.remoteTitle ?? "").trim(), 80);
    notices.push({
      id: `folder-update:behind:${remote}`,
      level: "action",
      title: `Folder update available — commit ${remote.slice(0, 7)}`,
      detail: `${title ? `${title}\n` : ""}GitHub has a newer FRIDAY than this FRIDAY folder. Open Settings → Updates → Update the folder to check and update it. Nothing changes without your go-ahead.`,
      source: "Updates",
      route: FOLDER_UPDATE_ROUTE,
    });
  }
  const folder = noticeCommit(state.folderCommit) || noticeCommit(state.builtCommit);
  if (state.stale && folder) {
    notices.push({
      id: `folder-update:stale:${folder}`,
      level: "action",
      title: "Installed FRIDAY is older than the FRIDAY folder",
      detail:
        "The folder has changes this FRIDAY was not built from. Open Settings → Updates → Update the folder to build it, or run npm run build:win, then the Setup EXE. Nothing runs without your go-ahead.",
      source: "Updates",
      route: FOLDER_UPDATE_ROUTE,
    });
  }
  return notices;
}

const DONE_NODE = new Set(["completed", "verified"]);
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** What a graph has to say now: finished, failed, or waiting on the owner. Null while it is simply working. */
function graphOutcome(graph: TaskGraph): "completed" | "failed" | "needs-approval" | null {
  if (graph.state === "completed") return "completed";
  if (graph.state === "failed") return "failed";
  if (graph.nodes.some((node) => node.state === "waiting")) return "needs-approval";
  return null;
}

/**
 * One short line, from what the subtasks recorded: how many finished with a checked postcondition, the failed step
 * and its error, or the step waiting on the owner. A finish that was not checked is never counted.
 */
export function graphOutcomeLine(graph: TaskGraph): string {
  const subject = clip(graph.request.replace(/\s+/g, " ").trim(), 70);
  const total = graph.nodes.length;
  const outcome = graphOutcome(graph);
  if (outcome === "failed") {
    const failed = graph.nodes.find((node) => node.state === "failed");
    const why = failed?.error ? `: ${clip(failed.error, 60)}` : "";
    return clip(`${subject} failed at ${failed?.title ?? "a step"}${why}.`, 160);
  }
  if (outcome === "needs-approval") {
    const waiting = graph.nodes.find((node) => node.state === "waiting");
    const tool = waiting?.checkpoint?.pendingApproval?.tool;
    return clip(
      `${subject} is waiting on you${tool ? ` to approve ${tool}` : ""} at ${waiting?.title ?? "a step"}.`,
      160,
    );
  }
  const checked = graph.nodes.filter(
    (node) => DONE_NODE.has(node.state) && node.checkpoint?.checked === true,
  ).length;
  return clip(`Done: ${subject}. ${checked} of ${total} step(s) checked.`, 160);
}

/** Waiting notices raised this session (a waiting graph does not use up its completion notice). */
const waitingNoticed = new Set<string>();
/** Final notices shown on screen while the voice has not taken the line yet. */
const finalNoticed = new Set<string>();

/**
 * Raises the notice for each graph that finished, failed or is waiting: a visual row in the notification centre and
 * one spoken line through the voice desk. A finished or failed graph is marked announced only after the voice took
 * the line (spoken or queued), so a line is not lost while no voice is attached.
 */
export function announceGraphs(
  graphs: readonly TaskGraph[],
  deps: {
    notify: (notice: Notice) => void;
    speak: (update: TaskUpdate, label: string) => boolean;
    markAnnounced: (graphId: string) => void;
  },
): void {
  for (const graph of graphs) {
    if (graph.announced) continue;
    const outcome = graphOutcome(graph);
    if (!outcome) continue;
    const line = graphOutcomeLine(graph);
    const label = clip(graph.request.replace(/\s+/g, " ").trim(), 60);
    if (outcome === "needs-approval") {
      const waiting = graph.nodes.find((node) => node.state === "waiting");
      const key = `${graph.id}:${waiting?.id ?? ""}:${waiting?.attempts ?? 0}`;
      if (waitingNoticed.has(key)) continue;
      waitingNoticed.add(key);
      deps.notify({
        id: `graph:${graph.id}:waiting:${waiting?.id ?? ""}`,
        level: "action",
        title: "Background task is waiting for you",
        detail: line,
        source: "Tasks",
        route: graphRoute(graph),
      });
      deps.speak({ taskId: `graph:${graph.id}`, kind: "needs-approval", text: line }, label);
      continue;
    }
    const key = `${graph.id}:${outcome}`;
    if (!finalNoticed.has(key)) {
      finalNoticed.add(key);
      deps.notify({
        id: `graph:${graph.id}:${outcome === "completed" ? "done" : "failed"}`,
        level: outcome === "completed" ? "success" : "error",
        title:
          outcome === "completed"
            ? "Background task finished"
            : "Background task needs you — it failed",
        detail: `${graph.request.slice(0, 160)}\n${line}`,
        source: "Tasks",
        route: graphRoute(graph),
      });
    }
    if (deps.speak({ taskId: `graph:${graph.id}`, kind: outcome, text: line }, label)) {
      deps.markAnnounced(graph.id);
    }
  }
}

/**
 * The Doctor row a notice may come from. The Python kernel row raises one only when the fault is real and FRIDAY has
 * already tried to heal it (`meta.notice`, set by the main process: boot over, kernel down for over 45 s, no recovery
 * in flight, automatic restart failed or Setup still pending). A kernel that is merely starting raises nothing.
 */
export function doctorNotice(check: DoctorCheck): Notice | null {
  if (check.status === "Starting") return null;
  if (check.id === "kernel") {
    if (check.meta?.["notice"] !== true) return null;
    return {
      id: `doctor:kernel:${check.status}`,
      level: "error",
      title: "Local AI service is not running",
      detail:
        "FRIDAY tried to restart it automatically and it did not come back. Repair Python in Setup & Doctor.",
      source: "Doctor",
      route: DOCTOR_ADDRESS.route({ section: "checks", item: "kernel" }),
      hasAction: true,
    };
  }
  if (!isProblemCheck(check) && !isWarning(check.status)) return null;
  return {
    id: `doctor:${check.id}:${check.status}`,
    level: isProblem(check.status) ? "error" : "warn",
    title: `${check.label} — ${check.status}`,
    detail: check.detail || check.fix || "Open Setup & Doctor to repair.",
    source: "Doctor",
    route: DOCTOR_ADDRESS.route({ section: "checks", item: check.id }),
  };
}

/**
 * Idempotent — safe to call from every mount. Popups and the store are held from the first call; the sources below
 * start only once the boot screen has gone and the start-up flow has finished, then one settle scan re-checks every
 * condition and drops what is no longer true.
 */
export function wireNotifications(): void {
  if (wired || typeof window === "undefined") return;
  wired = true;

  startNoticeGate();
  // Every corner popup is also recorded, so nothing is lost when it fades.
  installToastMirror();
  noticeGate.whenOpen(startSources);
}

function startSources(): void {
  /* ------------------------------------------------------------- doctor */
  doctor.subscribe(() => {
    const checks: DoctorCheck[] = doctor.getSnapshot().checks ?? [];
    for (const check of checks) {
      const notice = doctorNotice(check);
      if (notice) {
        notifications.push(notice);
        continue;
      }
      // Healthy or still starting: any earlier notice about this row, in any status, is over.
      if (check.status === "Ready" || check.status === "Running") {
        notifications.resolve(`doctor:${check.id}`);
        notifications.resolve(`self:doctor:${check.id}`);
      } else if (check.id === "kernel") {
        notifications.resolve("doctor:kernel");
      }
    }
  });

  /* ------------------------------------------------------ PC reliability */
  // Event-driven on the shared atlas poller: a row is raised when it turns worse, then stays quiet.
  const atlasMemory = newNoticeMemory();
  subscribeSelfAtlas(() => {
    for (const notice of atlasNotices(latestReliability(), atlasMemory, Date.now())) {
      notifications.push({ ...notice, source: "PC health", route: SELF_ATLAS });
    }
  });

  /* --------------------------------------------------------- governance */
  governance.subscribe(() => {
    for (const item of governance.waiting()) {
      const agentRun = agentRunIn(item.id);
      notifications.push({
        id: `gov:${item.id}:${item.stage}`,
        level: "action",
        title: `Approval needed — ${item.title}`,
        detail: item.rationale,
        source: "Self-management",
        route: agentRun ? agentRunRoute(agentRun) : SELF_APPROVALS,
      });
    }
  });

  /* -------------------------------------------------------------- tasks */
  ledger.subscribe(() => {
    const state = ledger.getSnapshot();
    for (const task of state.tasks) {
      if (task.status === "failed" || task.status === "timeout") {
        notifications.push({
          id: `task:${task.id}:${task.status}`,
          level: "error",
          title: `Task failed — ${task.title}`,
          detail: task.error ?? `${task.kind} ended as ${task.status}.`,
          source: "Tasks",
          route: "/tasks?section=queue",
        });
      }
    }
    for (const approval of state.approvals) {
      notifications.push({
        id: `task-approval:${approval.taskId}`,
        level: "action",
        title: "A task is waiting for your decision",
        detail: approval.question,
        source: "Tasks",
        route: "/tasks?section=waiting",
      });
    }
  });

  /* ------------------------------------------------------- task graph */
  // Long background jobs report themselves here, so a task that finished (or
  // stalled) while the owner was elsewhere is waiting for them when they return.
  // The same outcome is also said once by voice, through the narrator's rules.
  taskGraph.subscribe(() => {
    announceGraphs(taskGraph.list(), {
      notify: (notice) => notifications.push(notice),
      speak: announceBackgroundTask,
      markAnnounced: (id) => taskGraph.markAnnounced(id),
    });
  });

  /* ------------------------------------------------------- autonomy log */
  autonomousCore.subscribe(() => {
    const state = autonomousCore.getSnapshot();
    const cycle = state.cycles[0];
    const notice = cycle ? cycleNotice(cycle) : null;
    if (notice) notifications.push(notice);
    for (const check of state.health) {
      if (check.ok) continue;
      notifications.push({
        id: `core:health:${check.id}`,
        level: "warn",
        title: `${check.label} needs attention`,
        detail: check.detail,
        source: "Autonomous core",
        route: SUBSYSTEM_PROBLEMS,
      });
    }
  });

  /* --------------------------------------------- FRIDAY's own assessment */
  // Her self-diagnosis merges Doctor, system map, models and capabilities into
  // problems she understands, with the fix she would apply. Publishing it here
  // is what lets her raise upgrades, warnings and suggestions herself, and put
  // an explanation card on screen when something is critical.
  let selfTimer: ReturnType<typeof setTimeout> | undefined;
  const publishSelfReport = () => {
    if (selfTimer) clearTimeout(selfTimer);
    // Debounced: several subsystems settle in the same tick after a scan.
    selfTimer = setTimeout(() => {
      let report: SelfReport;
      try {
        report = inspectSelf();
      } catch {
        return;
      }
      if (!report.inspected) return;
      let optional = 0;
      for (const problem of report.problems) {
        if (!selfProblemRaises(problem)) {
          if (!problem.id.startsWith("doctor:") || problem.severity === "info") optional += 1;
          continue;
        }
        const fix = problem.fix ?? problem.knowledge?.steps?.[0];
        const level = problem.severity === "critical" ? "error" : "warn";
        notifications.push({
          id: `self:${problem.id}:${problem.severity}`,
          level,
          title: `${problem.area} — ${problem.title}`,
          detail: fix ? `${problem.detail}\nFix: ${fix}` : problem.detail,
          source: "FRIDAY",
          route: "/doctor",
          ...(problem.severity === "critical"
            ? {
                present: {
                  kind: "text" as const,
                  title: problem.title,
                  body: describeProblem(problem),
                  source: "FRIDAY",
                },
              }
            : {}),
        });
      }
      // Optional packs, offline capabilities and information-only findings are one quiet summary row.
      if (optional > 0) {
        notifications.push({
          id: "self:optional-summary",
          level: "info",
          title: `${optional} optional item${optional === 1 ? "" : "s"} available in Setup & Doctor`,
          detail: "FRIDAY works without them. Open Setup & Doctor to add or review them.",
          source: "FRIDAY",
          route: DOCTOR_ADDRESS.route({ section: "checks", status: "optional" }),
          quiet: true,
        });
      } else {
        notifications.resolve("self:optional-summary");
      }
    }, 1200);
  };
  doctor.subscribe(publishSelfReport);
  autonomousCore.subscribe(publishSelfReport);
  // Her own subsystem map is the third input to inspectSelf(); without this a
  // component going missing or degraded only surfaced once the doctor happened
  // to re-scan. Now she raises it as soon as she notices it herself.
  systemMap.subscribe(publishSelfReport);

  /* ------------------------------------------------------------ updates */
  // The background check runs without the Updates panel open. This is what lets
  // a new release reach the owner anyway. It only informs: nothing installs.
  onGithubUpdate((check) => {
    if (!check.updateAvailable) return;
    const what = check.version ? `FRIDAY ${check.version}` : check.title || "A new FRIDAY version";
    notifications.push({
      id: `update:${check.updateChannel ?? "stable"}:${check.ref ?? check.version ?? "latest"}`,
      level: "action",
      title: `${check.testBuild ? "Test build" : "Update"} available — ${what}`,
      detail: check.staged
        ? "Downloaded and checked in the background. Open Settings → Updates and press Install. Nothing is installed without your go-ahead."
        : "Open Settings → Updates to download and install it. Nothing is installed without your go-ahead.",
      source: "Updates",
      route: UPDATES,
    });
  });

  // A launch after an update that did not come up, or whose Setup never ran, reaches the owner even when the Updates
  // panel is closed. The text is the one main wrote; the rollback itself stays on Settings → Updates.
  onGithubUpdateHealth((health) => {
    if (health.state === "updated" && health.version) {
      notifications.push({
        id: `update-health:updated:${health.version}`,
        level: "success",
        title: `FRIDAY updated to ${health.version}`,
        detail:
          "The new version started healthy. Your data, installs and downloads were left as they were.",
        source: "Updates",
        route: UPDATES,
      });
      return;
    }
    if ((health.state !== "failed" && health.state !== "setup-not-run") || !health.message) return;
    notifications.push({
      id: `update-health:${health.state}:${health.expected ?? health.version ?? "last"}`,
      level: "error",
      title: health.message,
      source: "Updates",
      route: UPDATES,
    });
  });
  // An installed FRIDAY beside its own folder: the folder moved past the build, or GitHub moved past the folder.
  folderBridge()?.onRootUpdateStale?.((state) => {
    for (const notice of folderUpdateNotices(state)) notifications.push(notice);
  });
  void githubUpdateState().then((saved) => {
    if (saved.pending?.state !== "failed") return;
    notifications.push({
      id: `update-health:failed:${saved.pending.version ?? "last"}`,
      level: "error",
      title: saved.message ?? "The last update did not start.",
      source: "Updates",
      route: UPDATES,
    });
  });

  /* ------------------------------------------------------------ network */
  let wasOnline = true;
  networkMeter.subscribe(() => {
    const online = networkMeter.getSnapshot().online;
    if (online === wasOnline) return;
    wasOnline = online;
    notifications.push({
      id: `network:${online ? "online" : "offline"}:${Date.now()}`,
      level: online ? "success" : "warn",
      title: online ? "Back online" : "Network unavailable",
      detail: online
        ? "Cloud models, research and updates are reachable again."
        : "FRIDAY is running on local models and stored knowledge only.",
      source: "Network",
      route: "/status",
    });
  });

  /* -------------------------------------------------------- settle scan */
  // One fresh scan now that FRIDAY is up: it confirms what is still true and every row left over from the last
  // session that it does not confirm is deleted.
  void doctor.scan({ deep: false }).finally(() => {
    notifications.sweepStale();
  });
}

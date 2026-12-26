/**
 * FRIDAY · a workflow a Windows task asked for (`FRIDAY.exe --run-workflow <id>`)
 *
 * Main reads the argument, checks that the workflow is installed and on, and hands it over once. Here it takes the same
 * way as a workflow the clock starts (`startByItself`): one that only reads runs, anything with a write or exec step (and
 * every one under Ask every time) is filed in the governance queue and runs only after the owner's yes, as the dial
 * decides, and Stop everything holds it. The owner always reads what happened.
 */
import type { WorkflowPackManifest } from "../brain/workflow-forge";
import { startByItself, type ScheduleGate, type ScheduleHost } from "./workflow-schedule";
import type { TriggerBridge } from "./workflow-triggers";

export type LaunchedWorkflow = { ok: boolean; id: string; name?: string; error?: string };

export type WorkflowLaunchBridge = {
  /** The workflows waiting for the page; each is handed over once. */
  takeLaunchWorkflows?: () => Promise<{ ok: boolean; workflows?: LaunchedWorkflow[] }>;
  onLaunchWorkflow?: (cb: (payload: unknown) => void) => () => void;
};

export type WorkflowLaunchHost = ScheduleHost & {
  gate: () => ScheduleGate;
  /** `action` needs the owner, `warn` did not run or failed, `info` finished. */
  notice: (title: string, detail: string, level: "info" | "warn" | "action") => void;
  now?: () => number;
};

export type LaunchOutcome = "ran" | "failed" | "filed" | "held";

/** Runs or files one launched workflow and tells the owner. Never throws. */
export async function runLaunchedWorkflow(
  request: LaunchedWorkflow,
  host: WorkflowLaunchHost,
): Promise<LaunchOutcome> {
  const label = request.name || request.id;
  const held = (why: string): LaunchOutcome => {
    host.notice("Scheduled workflow not run", why, "warn");
    return "held";
  };
  if (!request.ok) return held(request.error || `"${label}" could not be run.`);
  const gate = host.gate();
  if (gate.halted) return held(`Stop everything is on, so ${label} was not run.`);
  let pack: WorkflowPackManifest | undefined;
  try {
    pack = (await host.list()).find((item) => item.id === request.id);
  } catch {
    pack = undefined;
  }
  if (!pack || !pack.enabled) return held(`${label} is not installed or is turned off.`);
  const at = (host.now ?? Date.now)();
  const { name } = pack;
  const outcome = await startByItself(
    pack,
    {
      key: `gov:workflow-launch:${pack.id}:${at}`,
      trigger: { kind: "windows-task", label: "a Windows task", at },
      because: "was asked for by a Windows task",
      halted: () => host.gate().halted,
    },
    {
      ...host,
      submit: (action) => {
        host.notice(
          `${name} needs your yes`,
          "A Windows task started it. It runs as your autonomy setting allows; see Approvals.",
          "action",
        );
        return host.submit(action);
      },
      tell: (_pack, result) => {
        if (result.state === "waiting")
          host.notice(
            `${name} waits for you`,
            result.waitingFor?.question ?? result.summary,
            "action",
          );
        else if (result.ok) host.notice(`${name} finished`, result.summary, "info");
        else
          host.notice(`${name} failed`, String(result.error || "A step did not finish."), "warn");
      },
    },
    gate,
  );
  return outcome === "known" ? "filed" : outcome;
}

/** The real stores, loaded only when a workflow was really asked for. */
async function defaultHost(): Promise<WorkflowLaunchHost> {
  const [forge, { governance }, { autonomy }, { notifications }] = await Promise.all([
    import("../brain/workflow-forge"),
    import("./governance"),
    import("./autonomy"),
    import("../notifications"),
  ]);
  return {
    list: forge.listWorkflowPacks,
    run: (id, options) => forge.runWorkflowPack(id, options),
    submit: (action) => governance.submit(action),
    has: (id) => Boolean(governance.get(id)),
    gate: () => {
      const now = autonomy.getSnapshot();
      return { halted: now.halted, level: now.approvalLevel };
    },
    notice: (title, detail, level) =>
      void notifications.push({
        id: `workflow-launch:${title}`,
        title,
        detail,
        level,
        source: "Workflows",
        route: "/workflows?section=activity",
      }),
  };
}

/**
 * Takes what is waiting now (a first start) and whatever a second start brings later, and starts the watch for the other
 * triggers (workflow-watch.ts). The answer unsubscribes. A bridge without the calls (the web preview) does nothing.
 */
export function attachWorkflowLaunch(
  bridge: WorkflowLaunchBridge | null | undefined,
  loadHost: () => Promise<WorkflowLaunchHost> = defaultHost,
): () => void {
  if (!bridge?.takeLaunchWorkflows) return () => undefined;
  let live = true;
  let chain: Promise<unknown> = Promise.resolve();
  let offTriggers: (() => void) | undefined;
  if (loadHost === defaultHost)
    void import("./workflow-watch")
      .then(({ attachWorkflowTriggers }) => attachWorkflowTriggers(bridge as TriggerBridge))
      .then((off) => (live ? (offTriggers = off) : off()))
      .catch(() => undefined);
  const drain = () => {
    chain = chain.then(async () => {
      if (!live) return;
      const answer = await bridge.takeLaunchWorkflows!();
      const waiting = answer?.ok && Array.isArray(answer.workflows) ? answer.workflows : [];
      if (!waiting.length) return;
      const host = await loadHost();
      for (const request of waiting) await runLaunchedWorkflow(request, host);
    });
    chain = chain.catch(() => undefined);
  };
  const off = bridge.onLaunchWorkflow?.(() => drain());
  drain();
  return () => {
    live = false;
    off?.();
    offTriggers?.();
  };
}

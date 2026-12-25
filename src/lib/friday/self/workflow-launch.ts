/**
 * FRIDAY · a workflow a Windows task asked for (`FRIDAY.exe --run-workflow <id>`)
 *
 * Main reads the argument, checks that the workflow is installed and on, and hands it over once. Here it takes the same
 * way as a workflow the schedule runner finds due: a read-only one runs its safe steps, anything with a write or exec
 * step (and every one under Ask every time) is filed in the governance queue and runs only after the owner's yes, as
 * the dial decides, and Stop everything holds it. The owner always reads what happened.
 */
import type { WorkflowPackManifest } from "../brain/workflow-forge";
import { packIsReadOnly, type ScheduleGate, type ScheduleHost } from "./workflow-schedule";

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
  const notRun = (why: string) => host.notice("Scheduled workflow not run", why, "warn");
  if (!request.ok) {
    notRun(request.error || `"${label}" could not be run.`);
    return "held";
  }
  const gate = host.gate();
  if (gate.halted) {
    notRun(`Stop everything is on, so ${label} was not run.`);
    return "held";
  }
  let pack: WorkflowPackManifest | undefined;
  try {
    pack = (await host.list()).find((item) => item.id === request.id);
  } catch {
    pack = undefined;
  }
  if (!pack || !pack.enabled) {
    notRun(`${label} is not installed or is turned off.`);
    return "held";
  }
  const { id, name, steps } = pack;
  if (packIsReadOnly(pack) && gate.level !== "strict") {
    const result = await host
      .run(id, { dryRun: true })
      .catch((error: unknown) => ({ ok: false, steps: [], error: String(error) }));
    if (result.ok) host.notice(`${name} finished`, `${result.steps.length} step(s) ran.`, "info");
    else host.notice(`${name} failed`, String(result.error || "A step did not finish."), "warn");
    return result.ok ? "ran" : "failed";
  }
  const detailOf = (result: { ok: boolean; steps: unknown[]; error?: string }, verb: string) => ({
    ok: result.ok,
    detail: result.ok ? `${result.steps.length} step(s) ${verb}` : (result.error ?? "failed"),
  });
  const writes = steps.filter((step) => step.risk !== "safe").length;
  host.notice(
    `${name} needs your yes`,
    "A Windows task started it. It runs as your autonomy setting allows; see Approvals.",
    "action",
  );
  try {
    await host.submit({
      id: `gov:workflow-launch:${id}:${(host.now ?? Date.now)()}`,
      kind: "system",
      title: `Scheduled workflow — ${name}`,
      rationale: `A Windows task asked for ${name}. ${
        writes ? `${writes} step(s) write or run something` : "It runs under Ask every time"
      }, so it waits for your yes.`,
      risk: pack.risk === "exec" ? "risky" : "review",
      evidence: ["started by a Windows task", ...steps.slice(0, 5).map((step) => step.label)],
      dryRun: async () => detailOf(await host.run(id, { dryRun: true }), "checked"),
      apply: async () => {
        // The yes may come much later: Stop everything still wins.
        if (host.gate().halted) return { ok: false, detail: "Stop everything is on." };
        return detailOf(await host.run(id, { dryRun: false }), "ran");
      },
    });
  } catch (error) {
    notRun(`${name}: ${String(error)}`);
    return "failed";
  }
  return "filed";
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
    run: (id, options) => forge.runWorkflowPack(id, { dryRun: options.dryRun }),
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
        route: "/workflows",
      }),
  };
}

/**
 * Takes what is waiting now (a first start) and whatever a second start brings later. The answer unsubscribes. A bridge
 * without the two calls (the web preview) does nothing.
 */
export function attachWorkflowLaunch(
  bridge: WorkflowLaunchBridge | null | undefined,
  loadHost: () => Promise<WorkflowLaunchHost> = defaultHost,
): () => void {
  if (!bridge?.takeLaunchWorkflows) return () => undefined;
  let live = true;
  let chain: Promise<unknown> = Promise.resolve();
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
  };
}

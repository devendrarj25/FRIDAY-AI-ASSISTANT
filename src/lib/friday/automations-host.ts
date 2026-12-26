/**
 * FRIDAY · the automations, read from their owners and switched there
 *
 * One look asks every owner (the capability list, the agents' own times, the plugin host, the owner's desk, the
 * background jobs, n8n, the Windows task folder) and answers rows of one shape; every switch, time and removal is
 * written back to that owner. Nothing is kept here, and one owner that does not answer never hides the others.
 */
import { agentItems, type AgentItem } from "./agent-runtime";
import {
  activityRows,
  agentRows,
  n8nRows,
  pluginRows,
  reminderRows,
  ruleWords,
  scheduleTextOf,
  sortAutomations,
  upkeepRows,
  windowsRows,
  workflowRows,
  SOURCES,
  type ActivityRow,
  type Automation,
  type AutomationSource,
  type WindowsTask,
} from "./automations";
import type { WorkflowPackManifest } from "./brain/workflow-forge";
import type { WorkflowRunRecord } from "./brain/workflow-engine";
import { normalizeTriggers } from "./brain/workflow-model";
import { invokeToolPack } from "./brain/tool-forge";
import { setCapabilityEnabled } from "./capability-trees";
import {
  grantPlugin,
  isDesktopApp,
  listPlugins,
  pluginFacts,
  setPluginEnabled,
  type DesktopPlugin,
  type PluginFacts,
} from "./desktop";
import { uninstallPack } from "./marketplace";
import { n8nRuns, n8nWorkflows, runN8nWorkflow, switchN8nWorkflow } from "./n8n";
import { listConnectors } from "./connectors";
import { personalDesk } from "./personal-desk";
import { preferences } from "./preferences";
import { agentMemory } from "./self/agent-memory";
import { agentRuns } from "./self/agent-run-store";
import { agentSchedule } from "./self/agent-scheduler";
import { backgroundTasks } from "./self/background-tasks";
import { governance, type GovAction } from "./self/governance";
import { resumeTriggers, workflowPause } from "./self/workflow-triggers";
import { dueFromText, nextOccurrence, parseRecurrence } from "./speech-parse";
import { whenOf } from "./workflow-agenda";
import { setTriggerSwitch } from "./workflow-trigger-switches";

export const DESKTOP_ONLY = "This needs the FRIDAY desktop app on your PC.";
const SCHEDULER = "tools/system/task-scheduler";

export type AutomationList = {
  /** Everything but her own upkeep, what needs a look first. */
  rows: Automation[];
  upkeep: Automation[];
  /** Owners that did not answer, with the reason. */
  problems: { source: AutomationSource; error: string }[];
  table: PluginFacts | null;
  /** The kinds of trigger of each row (a workflow's triggers, a plugin's hooks). */
  kinds: ReadonlyMap<string, readonly string[]>;
  activity: ActivityRow[];
  /** n8n is set up and answers. */
  n8n: boolean;
};

const reason = (error: unknown) => String((error as Error)?.message || error || "no answer");
const onWindows = () =>
  typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent ?? "");

/** The Windows tasks of FRIDAY as they were last read: Windows takes a second to answer, so a poll never asks. */
let windowsTasks: WindowsTask[] = [];

async function readWindowsTasks(): Promise<WindowsTask[]> {
  const answer = await invokeToolPack(`${SCHEDULER}#tasks`, { folder: "\\FRIDAY\\" });
  if (!answer.ok) throw new Error(answer.error || "Windows did not answer.");
  return ((answer.value as { tasks?: WindowsTask[] } | undefined)?.tasks ?? []).filter(
    (task) => typeof task?.name === "string" && task.name,
  );
}

/** Reads every owner. `fresh` also asks Windows and n8n, which are slow or outside; a live refresh does not. */
let n8nKnown: Awaited<ReturnType<typeof n8nWorkflows>> | null = null;
export async function loadAutomations(options: { fresh?: boolean } = {}): Promise<AutomationList> {
  const problems: AutomationList["problems"] = [];
  const read = async <T>(source: AutomationSource, job: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await job();
    } catch (error) {
      problems.push({ source, error: reason(error) });
      return none;
    }
  };
  const desktop = isDesktopApp();
  const forge = await import("./brain/workflow-forge");
  const engine = await import("./brain/workflow-engine");
  const [packs, runs, agents, plugins, table] = await Promise.all([
    read("workflow", forge.listWorkflowPacks, [] as WorkflowPackManifest[]),
    read("workflow", () => engine.workflowRuns("", 100), [] as WorkflowRunRecord[]),
    read("agent", agentItems, [] as AgentItem[]),
    read("plugin", listPlugins, [] as DesktopPlugin[]),
    read(
      "plugin",
      async () => {
        const facts = await pluginFacts();
        return facts.ok ? facts : null;
      },
      null as PluginFacts | null,
    ),
    read("reminder", () => personalDesk.ready(), undefined),
    options.fresh && desktop && onWindows()
      ? read("windows", async () => void (windowsTasks = await readWindowsTasks()), undefined)
      : undefined,
    options.fresh && desktop
      ? read(
          "n8n",
          async () => {
            const connector = (await listConnectors()).find((row) => row.id === "n8n");
            n8nKnown = connector?.connected ? await n8nWorkflows() : null;
            if (n8nKnown && !n8nKnown.ok) throw new Error(n8nKnown.error);
          },
          undefined,
        )
      : undefined,
  ]);
  const now = Date.now();
  const { toggles } = preferences.getSnapshot();
  const desk = personalDesk.getSnapshot().tasks;
  const jobs = backgroundTasks.getSnapshot();
  const agentHistory = agentRuns.list();
  const flows = n8nKnown?.ok ? n8nKnown.workflows : [];
  const rows = [
    ...workflowRows(packs, { toggles, runs, paused: workflowPause, now }),
    ...agentRows(agents, {
      schedule: agentSchedule,
      paused: (id) => agentMemory.choice(id).held === true,
      chosen: (id) => Boolean(agentMemory.choice(id).schedule),
      runs: agentHistory,
      now,
    }),
    ...pluginRows(plugins, { table, toggles }),
    ...reminderRows(desk, now),
    ...windowsRows(windowsTasks),
    ...n8nRows(flows, n8nRuns()),
  ];
  const kinds = new Map<string, readonly string[]>([
    ...packs.map(
      (pack) =>
        [
          `workflow:${pack.id}`,
          normalizeTriggers(pack.triggers, pack.schedule).map((trigger) => trigger.kind),
        ] as const,
    ),
    ...plugins.map((plugin) => [`plugin:${plugin.id}`, plugin.hooks] as const),
  ]);
  return {
    rows: sortAutomations(rows, now),
    upkeep: upkeepRows(jobs.jobs, jobs.started && !jobs.running),
    problems,
    table,
    kinds,
    activity: activityRows({
      workflows: runs,
      agents: agentHistory,
      plugins,
      jobs: jobs.runs,
      n8n: n8nRuns(),
      reminders: desk,
    }),
    n8n: Boolean(n8nKnown?.ok),
  };
}

/* ------------------------------------------------------------------ the changes */

export type Change = { ok: boolean; text: string };
const said = (text: string): Change => ({ ok: true, text });
const refused = (text: string): Change => ({ ok: false, text });

const tool = async (action: string, input: Record<string, unknown>, done: string) => {
  // The owner pressed it himself; the main process still asks before Windows is changed.
  const answer = await invokeToolPack(`${SCHEDULER}#${action}`, input, { allowDisabled: true });
  return answer.ok ? said(done) : refused(answer.error || "Windows did not do that.");
};

async function switchWorkflow(row: Automation, on: boolean): Promise<Change> {
  const { listWorkflowPacks } = await import("./brain/workflow-forge");
  const pack = (await listWorkflowPacks()).find((item) => item.id === row.ref);
  if (!pack) return refused(`${row.name} is not there any more.`);
  // Pausing holds what starts it, never the workflow: the owner can still run it himself.
  const alone = normalizeTriggers(pack.triggers, pack.schedule).filter(
    (trigger) => trigger.kind !== "phrase",
  );
  if (!on) {
    for (const trigger of alone) setTriggerSwitch(pack.id, trigger, false);
    return said(`${row.name} no longer starts by itself. You can still run it.`);
  }
  if (!pack.enabled && !(await setCapabilityEnabled(pack.id, true)))
    return refused(`${row.name} could not be turned on. Its page says why.`);
  if (alone.every((trigger) => trigger.enabled === false))
    for (const trigger of alone) setTriggerSwitch(pack.id, trigger, true);
  if (row.gaveUp || workflowPause(pack.id)) resumeTriggers(pack.id);
  return said(
    row.asks
      ? `${row.name} is on. It changes something, so each start asks you first.`
      : `${row.name} is on.`,
  );
}

/** Switches one automation where it lives. */
export async function switchAutomation(row: Automation, on: boolean): Promise<Change> {
  switch (row.source) {
    case "workflow":
      return switchWorkflow(row, on);
    case "agent": {
      if (on && !(await setCapabilityEnabled(row.ref, true)))
        return refused(`${row.name} could not be turned on. Its page says why.`);
      agentMemory.choose(row.ref, { held: !on });
      return said(
        on
          ? `${row.name} runs at its time again.`
          : `${row.name} waits for you: its time is held, you can still ask it.`,
      );
    }
    case "plugin": {
      const done = (await setPluginEnabled(row.ref, on)) as {
        ok: boolean;
        declined?: boolean;
        error?: string;
      };
      if (!done.ok)
        return refused(
          done.declined
            ? `Nothing changed: ${row.name} stays silent.`
            : done.error || "That could not be saved.",
        );
      return said(`${row.name} is ${on ? "on" : "off"}.`);
    }
    case "reminder":
      return personalDesk.setPaused(row.ref, !on)
        ? said(
            on ? `“${row.name}” rings again.` : `“${row.name}” does not ring until you turn it on.`,
          )
        : refused("That reminder is not there any more.");
    case "upkeep":
      backgroundTasks.setEnabled(row.ref, on);
      return said(`${row.name} is ${on ? "on" : "off"}, also after a restart.`);
    case "windows": {
      const done = await tool(
        on ? "enable" : "disable",
        { name: row.ref },
        `${row.name} is ${on ? "on" : "off"} in Windows.`,
      );
      if (done.ok) windowsTasks = await readWindowsTasks().catch(() => windowsTasks);
      return done;
    }
    default: {
      const done = await switchN8nWorkflow(row.ref, on);
      if (!done.ok) return refused(done.error);
      n8nKnown = await n8nWorkflows();
      return said(`${row.name} is ${on ? "on" : "off"} in n8n.`);
    }
  }
}

/** The owner's yes to what a plugin asks for: the main process shows him the list and takes the answer. */
export async function allowAutomation(row: Automation): Promise<Change> {
  const done = (await grantPlugin(row.ref, true)) as {
    ok: boolean;
    declined?: boolean;
    error?: string;
  };
  if (done.ok) return said(`${row.name} may work now.`);
  return done.declined
    ? said(`Nothing changed: ${row.name} stays silent.`)
    : refused(done.error || "That could not be saved.");
}

/** Why Run now has nothing to do for this row, or "". */
export const cannotRun = (row: Automation): string =>
  row.source === "plugin"
    ? "A plugin acts on its event. Its page has a Test that shows what it does."
    : row.source === "reminder"
      ? "A reminder only rings at its time."
      : "";

/** Runs it once now, asked for by the owner. A change still waits for his yes in its own runtime. */
export async function runAutomation(row: Automation, trigger: "page" | "chat" | "voice" = "page") {
  const why = cannotRun(row);
  if (why) return refused(why);
  switch (row.source) {
    case "workflow": {
      const { runWorkflowPack } = await import("./brain/workflow-forge");
      const run = await runWorkflowPack(row.ref, {
        dryRun: false,
        trigger: { kind: trigger },
        allowDisabled: true,
      });
      if (run.needsInput?.length)
        return refused(
          `${row.name} needs ${run.needsInput.map((input) => input.label || input.name).join(", ")} first. Its page asks for it.`,
        );
      if (run.state === "waiting")
        return said(`${row.name} waits for you: ${run.waitingFor?.question ?? run.summary}`);
      const text = run.private ? "Done. Its result is private; its page shows it." : run.summary;
      return run.ok ? said(text || `${row.name} finished.`) : refused(run.error || text);
    }
    case "agent": {
      const { startAgentRun } = await import("./self/agent-task");
      const started = await startAgentRun({
        agentId: row.ref,
        goal: "",
        trigger,
        allowDisabled: true,
      });
      return started.ok
        ? said(`${row.name} is at work. It stops before its first change and asks you.`)
        : refused(started.error);
    }
    case "upkeep": {
      const run = await backgroundTasks.runNow(row.ref);
      if (!run) return refused("Another job is running right now. Try again in a moment.");
      return { ok: run.ok, text: `${run.job}: ${run.note || "done"}` };
    }
    case "windows":
      return tool("run", { name: row.ref }, `Windows started ${row.name}.`);
    default: {
      const done = await runN8nWorkflow({ id: row.ref, name: row.name });
      return done.ok ? said(`${row.name}: ${done.detail}`) : refused(done.error);
    }
  }
}

/** The owner saw exactly what is made and said yes to it: that yes is written down like every other one. */
export async function submitWithYes(action: GovAction & { id?: string }) {
  const work = governance.submit(action);
  // Filed at once and first in the list. Another question may carry the same title: his yes is for this one alone.
  const filed = action.id ?? governance.list()[0]?.id ?? "";
  await Promise.resolve();
  const waiting = () => {
    const item = governance.get(filed);
    return item?.stage === "waiting-approval" ? item : undefined;
  };
  for (let tries = 0; tries < 20; tries += 1) {
    const item = waiting();
    if (item) {
      governance.approve(item.id);
      break;
    }
    const done = await Promise.race([
      work.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
    ]);
    if (done) break;
  }
  return work;
}

/** Another time for a reminder, an agent, or a workflow of the owner's own, in his own words. */
export async function changeTime(row: Automation, words: string): Promise<Change> {
  const rule = parseRecurrence(words);
  const now = Date.now();
  if (row.source === "reminder") {
    const at = rule ? nextOccurrence(rule, now) : dueFromText(words, now);
    if (at === null || at <= now)
      return refused(
        `I cannot read “${words}” as a time. Try “tomorrow 5 pm” or “every Monday 9 am”.`,
      );
    return personalDesk.edit(row.ref, { dueAt: at, repeat: rule })
      ? said(`“${row.name}” rings ${whenOf(at, now)}${rule ? `, then ${ruleWords(rule)}` : ""}.`)
      : refused("That reminder is not there any more.");
  }
  if (!rule)
    return refused(
      `I cannot read “${words}” as a time that comes again. Try “daily 9 am”, “every Monday 8 am” or “every 15 minutes”.`,
    );
  const when = scheduleTextOf(rule);
  if (row.source === "agent") {
    agentMemory.choose(row.ref, { schedule: when });
    return said(`${row.name} runs ${when}.`);
  }
  if (row.source !== "workflow" || !row.own)
    return refused(`The time of ${row.name} is changed on the ${SOURCES[row.source].page} page.`);
  const { listWorkflowPacks, saveWorkflowPack } = await import("./brain/workflow-forge");
  const pack = (await listWorkflowPacks()).find((item) => item.id === row.ref);
  if (!pack) return refused(`${row.name} is not there any more.`);
  const { enabled, origin: _origin, risk: _risk, recommended: _best, ...draft } = pack;
  const others = normalizeTriggers(pack.triggers, pack.schedule).filter(
    (trigger) => trigger.kind !== "schedule",
  );
  const run = await saveWorkflowPack(
    { ...draft, schedule: "on demand", triggers: [{ kind: "schedule", when }, ...others] },
    { host: { submit: submitWithYes } },
  );
  if (run.stage !== "done" || !run.workflowId)
    return refused(run.error || "The new time could not be saved.");
  // Saving writes a workflow switched off; this one was on, and only its time is new.
  if (enabled && !(await setCapabilityEnabled(run.workflowId, true)))
    return refused(`The new time is saved, but ${row.name} is off now. Turn it on again.`);
  return said(`${row.name} starts ${when}.`);
}

/** Takes away what the owner made. What ships with FRIDAY is switched off instead. */
export async function removeAutomation(row: Automation): Promise<Change> {
  if (row.source === "reminder")
    return personalDesk.remove(row.ref)
      ? said(`“${row.name}” is gone.`)
      : refused("That reminder is not there any more.");
  if (row.source === "windows") {
    const done = await tool("delete", { name: row.ref }, `${row.name} is out of Windows.`);
    if (done.ok) windowsTasks = windowsTasks.filter((task) => task.name !== row.ref);
    return done;
  }
  if (row.source === "workflow" && row.own) {
    const gone = await uninstallPack(row.ref);
    return gone.ok
      ? said(`${row.name} is gone.`)
      : refused(gone.error || "It could not be removed.");
  }
  if (row.source === "agent" && agentMemory.choice(row.ref).schedule) {
    agentMemory.choose(row.ref, { schedule: "", held: false });
    return said(`${row.name} keeps no time of yours any more.`);
  }
  return refused(
    `${row.name} came with FRIDAY or lives elsewhere, so it can only be switched off here.`,
  );
}

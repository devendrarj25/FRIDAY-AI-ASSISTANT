/**
 * FRIDAY · agents at work, on the task graph
 *
 * A run of an agent is one graph with four steps (plan, work, check, report) in the graph's side lane: a few run beside
 * each other and none waits behind a long task. Pause, cancel, resume after a restart and Stop everything are the
 * graph's own; what a run knows is its record (agent-run-store.ts), so it goes on from the last finished step.
 *
 * The main brain uses agents as tools: `runAgentAsTool` gives the result back to the caller, who keeps the
 * conversation. An agent may use another one the same way, one level deep; that one only looks.
 */
import { agentItems, recordAgentRun, undoAgentRun, type AgentItem } from "../agent-runtime";
import { agentHost, appDoors, type AgentDoors } from "./agent-host";
import { agentMemory } from "./agent-memory";
import { actPhase, checkPhase, planPhase, reportPhase, type AgentRunContext } from "./agent-run";
import {
  agentRuns,
  isOpen,
  type AgentMode,
  type AgentRunRecord,
  type AgentRunStatus,
  type AgentTrigger,
} from "./agent-run-store";
import { readRequest, type AgentInput } from "./agent-words";
import { autonomy } from "./autonomy";
import { learning } from "./learning-engine";
import { taskGraph, type RunnerContext, type RunnerResult, type TaskGraph } from "./task-graph";

export { appDoors };

const HALTED = "Stop everything is on, so no agent runs. Resume FRIDAY to run it.";
const DESKTOP_ONLY = "Agents run in the FRIDAY desktop app.";
const NODES = [
  { title: "Plan", kind: "agent-plan" },
  { title: "Work", kind: "agent-act" },
  { title: "Check", kind: "agent-check" },
  { title: "Report", kind: "agent-report" },
];
const ENDED = new Set<AgentRunStatus>(["done", "partial", "failed", "cancelled"]);

let doorsNow: (() => AgentDoors) | null = null;
const doors = () => (doorsNow ?? appDoors)();
/** Test seam: other doors than the app's. */
export function setAgentDoors(make: (() => AgentDoors) | null): void {
  doorsNow = make;
}

type Live = {
  run: AgentRunRecord;
  context: Omit<AgentRunContext, "signal">;
};
const live = new Map<string, Live>();
const finished = new Set<(run: AgentRunRecord) => void>();

/** Called once for every run that ended. */
export function onAgentRunFinished(listener: (run: AgentRunRecord) => void): () => void {
  finished.add(listener);
  return () => void finished.delete(listener);
}

/** The names an owner may call an agent by. */
export const namesOf = (item: Pick<AgentItem, "id" | "name" | "spec">): string[] => [
  item.name,
  (item.id.split("/").pop() ?? item.id).replace(/-/g, " "),
  ...(item.spec?.aliases ?? []).map((alias) =>
    (alias.split("/").pop() ?? alias).replace(/-/g, " "),
  ),
];

/** The words of an id this agent took over, when that is what it was called by; its own name says no work. */
function oldNameIn(item: Pick<AgentItem, "spec">, called: string): string {
  const line = ` ${called
    .toLowerCase()
    .split("/")
    .pop()!
    .replace(/[-_\s]+/g, " ")} `;
  const words = (item.spec?.aliases ?? []).map((id) => id.split("/").pop()!.replace(/-/g, " "));
  return (
    words.filter((name) => line.includes(` ${name} `)).sort((a, b) => b.length - a.length)[0] ?? ""
  );
}

const spaceOf = (item: AgentItem) =>
  item.spec?.memory?.namespace ? `shared/${item.spec.memory.namespace}` : item.id;

let count = 0;
const newRunId = () => `agent-${Date.now().toString(36)}-${(count += 1).toString(36)}`;

export type AgentStart = {
  agentId: string;
  /** What the owner said, or the goal. */
  goal: string;
  trigger: AgentTrigger;
  mode?: AgentMode;
  input?: AgentInput;
  /** The owner picked this agent by name. */
  named?: boolean;
  /** The page's Test may run an agent that is off. */
  allowDisabled?: boolean;
  /** The agent as the caller already read it. */
  item?: AgentItem;
  /** What the agents before it in a chain found. */
  previous?: { agent: string; text: string }[];
  /** The doors of this one run (the app's own without it). */
  doors?: AgentDoors;
  /** The run this one works for. */
  parent?: AgentRunRecord;
};
export type AgentStarted =
  { ok: true; runId: string } | { ok: false; error: string; runId?: undefined };

function liveContext(item: AgentItem, run: AgentRunRecord, options: Partial<AgentStart>): Live {
  const base = options.doors ?? doors();
  const own = { ...base };
  if (run.allowDisabled) {
    // This one agent only: what it uses keeps its own switches.
    const allow = (id: string) => (id === run.agentId ? { allowDisabled: true } : {});
    own.plan = (id, input, call) => base.plan(id, input, { ...call, ...allow(id) });
    own.run = (id, input, call) => base.run(id, input, { ...call, ...allow(id) });
  }
  if (options.parent) delete own.child;
  else
    own.child = (agentId, goal, parent, signal) =>
      runAgentAsTool(agentId, goal, { trigger: "agent", parent, signal, named: true });
  const entry: Live = {
    run,
    context: {
      run,
      spec: item.spec!,
      space: spaceOf(item),
      risk: item.risk,
      host: agentHost({ item, doors: own, ...(options.named ? { named: true } : {}) }),
      save: () => agentRuns.put(run),
    },
  };
  live.set(run.id, entry);
  return entry;
}

/** Starts one agent and answers at once; the run goes on by itself. */
export async function startAgentRun(options: AgentStart): Promise<AgentStarted> {
  if (autonomy.getSnapshot().halted) return { ok: false, error: HALTED };
  wireAgentRuns();
  const wanted = options.agentId;
  const items = options.item ? [options.item] : await doors().agents();
  if (!items.length) return { ok: false, error: DESKTOP_ONLY };
  const item =
    items.find((row) => row.id === wanted) ??
    items.find((row) => row.id.endsWith(`/${wanted}`)) ??
    items.find((row) =>
      row.spec?.aliases.some((alias) => alias === wanted || alias.endsWith(`/${wanted}`)),
    );
  if (!item) return { ok: false, error: "That agent is not on this PC." };
  if (!item.enabled && !options.allowDisabled)
    return { ok: false, error: `${item.name} is switched off. Turn it on in Agents.` };
  if (!item.spec) return { ok: false, error: `${item.name} could not be read.` };
  if (item.specErrors?.length)
    return { ok: false, error: `${item.name} is not complete: ${item.specErrors[0]}.` };
  const said = readRequest(options.goal, namesOf(item));
  const request = said.text
    ? said
    : { ...said, text: oldNameIn(item, wanted) || oldNameIn(item, options.goal) };
  const choice = agentMemory.choice(item.id);
  const folder = request.input.folder ?? options.input?.folder ?? choice.folder;
  const run: AgentRunRecord = {
    id: newRunId(),
    graphId: "",
    agentId: item.id,
    agentName: item.name,
    goal: request.text,
    trigger: options.trigger,
    mode: options.mode ?? "look",
    ...(options.allowDisabled ? { allowDisabled: true } : {}),
    status: "queued",
    phase: "plan",
    input: {
      ...options.input,
      ...request.input,
      ...(folder
        ? { folder }
        : item.spec.folder.default
          ? { folder: item.spec.folder.default }
          : {}),
    },
    ...(options.previous?.length ? { previous: options.previous } : {}),
    steps: [],
    plannedBy: "",
    rounds: 0,
    progress: { done: 0, total: 0, line: "Waiting for its turn" },
    checks: [],
    report: "",
    evidence: [],
    files: [],
    usage: { steps: 0, modelCalls: 0, ms: 0 },
    startedAt: Date.now(),
  };
  liveContext(item, run, options);
  agentRuns.put(run);
  const graph = taskGraph.submit(
    `${item.name}: ${run.goal || item.spec.goal || "its usual work"}`,
    {
      lane: "side",
      maxAttempts: 1,
      nodes: NODES.map((node) => ({ ...node, instruction: run.id })),
    },
  );
  if (!graph.id) {
    live.delete(run.id);
    run.status = "failed";
    run.error = "It could not be started.";
    agentRuns.put(run);
    return { ok: false, error: run.error };
  }
  run.graphId = graph.id;
  agentRuns.put(run);
  return { ok: true, runId: run.id };
}

/* ------------------------------------------------------------------- runners */

/** The run of a graph step; after a restart its agent is read again and it goes on from its record. */
async function liveOf(runId: string): Promise<Live | null> {
  const known = live.get(runId);
  if (known) return known;
  const stored = agentRuns.get(runId);
  if (!stored) return null;
  const item = (await doors().agents()).find((row) => row.id === stored.agentId);
  if (!item?.spec || item.specErrors?.length) return null;
  const run: AgentRunRecord = structuredClone(stored);
  return liveContext(item, run, { named: true });
}

type Phase = (context: AgentRunContext) => Promise<boolean | void>;

/** Runs one phase as a graph step. A phase that answers false waits for the owner, or was paused. */
const runnerOf =
  (phase: Phase) =>
  async ({ node, signal }: RunnerContext): Promise<RunnerResult> => {
    const entry = await liveOf(node.instruction);
    if (!entry) return { ok: false, result: "The record of this run, or its agent, is gone." };
    const { run, context } = entry;
    if (!run.graphId) run.graphId = node.id.replace(/-n\d+$/, "");
    if (ENDED.has(run.status)) return { ok: true, checked: true, result: run.status };
    run.status = "running";
    delete run.waiting;
    context.save();
    const goesOn = await phase({ ...context, signal });
    if (signal.aborted) return { ok: true, result: run.progress.line };
    const { waiting } = entry.run;
    if (goesOn === false && waiting) {
      // It shows as waiting once the graph has parked it (follow), so an answer never comes too early.
      return { ok: false, waiting: true, result: waiting.question };
    }
    if (phase === reportPhase) close(run);
    return {
      ok: true,
      checked: true,
      result: run.private || run.sensitive ? "done" : run.progress.line || "done",
      tools: [
        ...new Set(run.steps.filter((step) => step.state === "done").map((step) => step.use)),
      ],
    };
  };

/** The end of a run: its row in the run log, what the agent remembers, and whoever waits for it. */
function close(run: AgentRunRecord): void {
  const entry = live.get(run.id);
  if (!entry) return;
  live.delete(run.id);
  run.endedAt ??= Date.now();
  agentRuns.put(run);
  const ok = run.status === "done";
  const nothingFit = !run.steps.some((step) => step.state === "done" || step.state === "failed");
  void recordAgentRun({
    id: run.agentId,
    runId: run.id,
    trigger: run.trigger,
    ok,
    ms: run.usage.ms || run.endedAt - run.startedAt,
    ...(ok
      ? {}
      : { error: run.error || run.checks.find((check) => !check.ok)?.detail || run.status }),
    ...(ok
      ? {}
      : {
          failure:
            run.status === "cancelled"
              ? "cancelled"
              : run.steps.some((step) => step.refused)
                ? "denied"
                : nothingFit
                  ? "input"
                  : "tool",
        }),
    ...(run.private || run.sensitive ? { private: true } : { summary: run.progress.line }),
  });
  learning.evaluate({
    taskId: `agent-route-${run.agentId}-${run.id}`,
    kind: "agent-route",
    title: run.agentName,
    success: ok,
    verified: ok,
    ms: run.usage.ms,
    tools: [run.agentId],
    detail: run.private ? run.status : run.error || run.progress.line,
  });
  if ((ok || run.status === "partial") && !run.private && !run.sensitive)
    agentMemory.remember(
      entry.context.space,
      {
        at: run.endedAt,
        goal: run.goal.slice(0, 200),
        ...(run.input.folder ? { folder: run.input.folder } : {}),
        line: run.report.replace(/\s+/g, " ").slice(0, 300),
      },
      entry.context.spec.memory?.keep ?? 5,
    );
  for (const listener of finished) {
    try {
      listener(run);
    } catch {
      /* one listener failing must not keep the others from hearing it */
    }
  }
}

const working = (graph: TaskGraph) => graph.nodes.some((node) => node.state === "running");

/** Resolves when no step of the graph is running any more: what was under way at a pause ends first. */
function parked(graphId: string): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      const graph = taskGraph.get(graphId);
      if (graph && working(graph)) return;
      off();
      resolve();
    };
    const off = taskGraph.subscribe(look);
    look();
  });
}

/** What the graph decided (pause, cancel, an end after a fault) shown on the record. */
function follow(): void {
  for (const shown of agentRuns.list()) {
    if (!isOpen(shown) || !shown.graphId) continue;
    const graph = taskGraph.get(shown.graphId);
    if (!graph) continue;
    const run = live.get(shown.id)?.run ?? { ...shown };
    const set = (status: AgentRunStatus, line: string) => {
      if (run.status === status) return;
      run.status = status;
      run.progress = { ...run.progress, line };
      agentRuns.put(run);
    };
    if (graph.state === "cancelled" || graph.state === "failed") {
      if (graph.state === "failed") run.error ||= graph.error || "It broke off.";
      set(graph.state, graph.state === "failed" ? "It broke off" : "Cancelled");
      delete run.waiting;
      if (live.has(run.id)) close(run);
      else agentRuns.put({ ...run, endedAt: run.endedAt ?? Date.now() });
    } else if (graph.state === "paused" && !working(graph))
      set(run.waiting ? "waiting" : "paused", run.waiting ? run.waiting.question : "Paused");
    else if (graph.state === "interrupted")
      set("interrupted", "FRIDAY was closed while it worked. Resume goes on from the last step");
  }
}

let wired = false;
/** Registers the four phases. Called by the first agent, and at the start when a run of an earlier session is open. */
export function wireAgentRuns(): void {
  if (wired) return;
  wired = true;
  const phases: [string, Phase][] = [
    ["agent-plan", planPhase],
    ["agent-act", actPhase],
    ["agent-check", checkPhase],
    ["agent-report", reportPhase],
  ];
  taskGraph.subscribe(follow);
  for (const [kind, phase] of phases) taskGraph.registerRunner(kind, runnerOf(phase));
  follow();
}

/* ------------------------------------------------------------------ controls */

const NOT_OPEN = { ok: false as const, error: "That run is over." };
export type AgentControl = { ok: true } | { ok: false; error: string };

export function pauseAgentRun(runId: string): AgentControl {
  const run = agentRuns.get(runId);
  if (!run || !isOpen(run)) return NOT_OPEN;
  wireAgentRuns();
  taskGraph.pause(run.graphId);
  return { ok: true };
}

export function cancelAgentRun(runId: string): AgentControl {
  const run = agentRuns.get(runId);
  if (!run || !isOpen(run)) return NOT_OPEN;
  wireAgentRuns();
  taskGraph.cancel(run.graphId);
  return { ok: true };
}

async function goOn(runId: string, change: (run: AgentRunRecord) => void): Promise<AgentControl> {
  if (autonomy.getSnapshot().halted) return { ok: false, error: HALTED };
  wireAgentRuns();
  const entry = await liveOf(runId);
  if (!entry || !isOpen(entry.run)) return NOT_OPEN;
  await parked(entry.run.graphId);
  if (!isOpen(entry.run)) return NOT_OPEN;
  change(entry.run);
  delete entry.run.waiting;
  entry.run.status = "queued";
  entry.context.save();
  taskGraph.resume(entry.run.graphId);
  return { ok: true };
}

export async function resumeAgentRun(runId: string): Promise<AgentControl> {
  const run = agentRuns.get(runId);
  if (run?.waiting) return { ok: false, error: run.waiting.question };
  return goOn(runId, () => undefined);
}

/**
 * The owner pressed "Do it": the run goes on to its change. The main process still shows the exact list and asks; this
 * alone changes nothing. `only` is the part of the listed files (`waiting.paths`) he ticked.
 */
export async function approveAgentRun(
  runId: string,
  { only }: { only?: string[] } = {},
): Promise<AgentControl> {
  const waiting = agentRuns.get(runId)?.waiting;
  if (waiting?.reason !== "approval") return NOT_OPEN;
  if (only && !only.length) return declineAgentRun(runId);
  if (only?.some((file) => !waiting.paths?.includes(file)))
    return { ok: false, error: "That is not on the list you were shown." };
  return goOn(runId, (run) => {
    run.mode = "act";
    if (only) for (const step of run.steps) if (step.id === "do") step.only = only;
  });
}

/** The owner does not want the change: what was found stays, and the run ends with its report. */
export async function declineAgentRun(runId: string): Promise<AgentControl> {
  if (agentRuns.get(runId)?.waiting?.reason !== "approval") return NOT_OPEN;
  return goOn(runId, (run) => {
    for (const step of run.steps)
      if (run.waiting?.steps.includes(step.id)) {
        step.state = "skipped";
        step.refused = true;
        step.detail = "you said no";
      }
  });
}

/** The value a run waits for ("which folder?"). */
export async function answerAgentRun(runId: string, input: AgentInput): Promise<AgentControl> {
  if (agentRuns.get(runId)?.waiting?.reason !== "input") return NOT_OPEN;
  return goOn(runId, (run) => {
    run.input = { ...run.input, ...input };
  });
}

/** Puts the files back that a run moved. */
export async function undoRun(runId: string): Promise<{ ok: boolean; error?: string }> {
  const run = agentRuns.get(runId);
  if (!run?.undo) return { ok: false, error: "There is nothing to undo." };
  const result = await undoAgentRun(run.undo.id);
  if (result.ok) {
    const { undo: _undo, ...rest } = run;
    agentRuns.put(rest);
  }
  return result;
}

/* ------------------------------------------------------------------- as tools */

const quiet = (run: AgentRunRecord) =>
  (ENDED.has(run.status) && !live.has(run.id)) ||
  run.status === "waiting" ||
  run.status === "paused";

/** The run as soon as it ended or waits for the owner, or as it is when the time is up. */
export function waitForAgentRun(
  runId: string,
  waitMs: number,
  signal?: AbortSignal,
): Promise<AgentRunRecord> {
  return new Promise((resolve) => {
    let off: () => void = () => undefined;
    const now = () => agentRuns.get(runId)!;
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      off();
      resolve(now());
    };
    const stop = () => {
      cancelAgentRun(runId);
      finish();
    };
    const timer = setTimeout(finish, waitMs);
    off = agentRuns.subscribe(() => quiet(now()) && finish());
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    if (quiet(now())) finish();
  });
}

const CHILD_MS = 5 * 60_000;

/**
 * One agent as a tool of the caller: starts it, waits, and gives its record. When the time is up the record is still
 * open ("running") and the run goes on; `onAgentRunFinished` tells its end.
 */
export async function runAgentAsTool(
  agentId: string,
  goal: string,
  options: Omit<AgentStart, "agentId" | "goal"> & { waitMs?: number; signal?: AbortSignal },
): Promise<AgentRunRecord> {
  const { waitMs = CHILD_MS, signal, ...rest } = options;
  const started = await startAgentRun({ ...rest, agentId, goal });
  if (started.ok) return waitForAgentRun(started.runId, waitMs, signal);
  const now = Date.now();
  return {
    id: "",
    graphId: "",
    agentId,
    agentName: options.item?.name ?? agentId.split("/").pop() ?? agentId,
    goal,
    trigger: options.trigger,
    mode: options.mode ?? "look",
    status: "failed",
    phase: "plan",
    input: {},
    steps: [],
    plannedBy: "",
    rounds: 0,
    progress: { done: 0, total: 0, line: started.error },
    checks: [],
    report: "",
    evidence: [],
    files: [],
    usage: { steps: 0, modelCalls: 0, ms: 0 },
    error: started.error,
    startedAt: now,
    endedAt: now,
  };
}

/** Test seam: forgets what is running here, as a restart does. */
export function resetAgentTasks(): void {
  live.clear();
}

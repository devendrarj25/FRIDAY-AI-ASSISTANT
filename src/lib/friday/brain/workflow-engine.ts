/**
 * FRIDAY · the one engine that runs a workflow
 *
 * The page, chat, a schedule, an event and a Windows task all come here. A run walks the steps in order and keeps what
 * each one answered, so the same walk can go on after an answer from the owner, a wait or a restart: a step that already
 * has its result is not done again.
 *
 *   preview    does the reading steps, and says what the others would change.
 *   read-only  a schedule or an event: does the reading steps; a step that would change something needs the owner.
 *   real       does everything. Before the first change it works out the changes ahead, and the main process puts the
 *              exact list to the owner once (electron/workflow-plan.cjs). Every call still passes the one gate.
 *
 * After a step failed nothing is changed any more, reading goes on, and the run says so. Stop everything ends a run. What
 * a private step answered stays on this PC: it may fill another local tool, a local model or a notice, never a service,
 * a skill, an agent, a log or the saved record.
 */
import { agentItems, runAgent } from "../agent-runtime";
import { listCapabilities, maxRisk, type ToolRisk } from "../capability-trees";
import {
  connectorTools,
  invokeApprovedConnectorAction,
  knownConnectors,
  listConnectors,
  runConnectorAction,
  type ConnectorCaller,
  type ConnectorTool,
} from "../connectors";
import { notifications } from "../notifications";
import { autonomy } from "../self/autonomy";
import { looksSensitive } from "./memory-policy";
import { invokeModulePack } from "./module-forge";
import { invokeSkill } from "./skill-forge";
import { invokeToolPack, listToolPacks, type ToolPackManifest } from "./tool-forge";
import { fenceToolOutput, needsNetwork, WITHHELD_OUTPUT } from "./tool-router";
import { listWorkflowPacks, type WorkflowPackManifest } from "./workflow-forge";
import {
  childLists,
  flattenSteps,
  REF_KINDS,
  workSteps,
  type WorkflowInput,
  type WorkflowRunPolicy,
  type WorkflowStep,
  type WorkflowStepKind,
} from "./workflow-model";
import {
  fillTemplate,
  fillText,
  given,
  holds,
  templateRefs,
  textOf,
  valueAt,
  type TemplateContext,
} from "./workflow-template";
import {
  namedFile,
  planToolCall,
  resolveToolStep,
  stepRisk,
  type PreviousStep,
} from "./workflow-tools";

/* ------------------------------------------------------------------- what a run says */

export type StepState = "done" | "previewed" | "needs-you" | "skipped" | "failed";
export type RunState =
  "done" | "partly" | "failed" | "stopped" | "waiting" | "previewed" | "nothing" | "running";

export type StepHint = { kind: "connect" | "install" | "enable"; ref: string };

export type WorkflowStepResult = {
  id: string;
  label: string;
  kind: WorkflowStepKind;
  ref: string;
  action?: string;
  /** Where in the run: the step's id, or `loop[2]/s4` inside a for each. */
  key: string;
  state: StepState;
  /** False only for a failure that counts. */
  ok: boolean;
  skipped?: boolean;
  /** It failed and the workflow says to go on. */
  tolerated?: boolean;
  detail: string;
  value?: unknown;
  /** The answer is the owner's alone: read it with `privateStepValue`. */
  private?: boolean;
  /** The answer was too large to keep, or private: this step is read again when the run goes on. */
  trimmed?: boolean;
  hint?: StepHint;
  parent?: string;
  /** Which item of a for each, from 0. */
  item?: number;
  ms?: number;
};

export type RunTrigger = {
  kind: "page" | "chat" | "voice" | "schedule" | "event" | "windows-task" | "workflow" | "undo";
  /** What set it off, in words ("daily 9am", "new file in Downloads"). */
  label?: string;
  at?: number;
  /** Set for a workflow inside another one that nobody pressed: the owner is not there for it either. */
  alone?: boolean;
  /** The workflows before this one, when a workflow started it. */
  chain?: string[];
  /** What `{{trigger.x}}` reads. */
  data?: Record<string, unknown>;
};

/** Started by the clock, by something that happened or by Windows: nobody pressed it. */
const WITHOUT_OWNER: ReadonlySet<RunTrigger["kind"]> = new Set([
  "schedule",
  "event",
  "windows-task",
]);
const ranAlone = (trigger: RunTrigger): boolean =>
  trigger.alone === true || WITHOUT_OWNER.has(trigger.kind);

/** One change a real run is about to make, as the owner reads it. */
export type WorkflowChange = {
  key: string;
  step: string;
  label: string;
  kind: WorkflowStepKind;
  /** The tool, skill, module, plugin or connector. */
  id: string;
  action?: string;
  risk: ToolRisk;
  args: Record<string, unknown>;
  /** Arguments a change before it still has to give. */
  open: string[];
};

export type RunWaiting = {
  key: string;
  step: string;
  kind: "ask" | "wait" | "approval" | "workflow";
  since: number;
  question?: string;
  /** The question holds a private answer: it stands on the run's page, never in a file, a notice, the chat or a phone. */
  private?: boolean;
  fields?: WorkflowInput[];
  resumeAt?: number;
  expiresAt?: number;
  childRunId?: string;
};

export type WorkflowRunResult = {
  ok: boolean;
  runId: string;
  id: string;
  name: string;
  state: RunState;
  steps: WorkflowStepResult[];
  error?: string;
  /** One plain sentence. */
  summary: string;
  changes: WorkflowChange[];
  /** The values the owner has to give before it can start. */
  needsInput?: WorkflowInput[];
  waitingFor?: RunWaiting;
  /** A stop step asked for no notice. */
  silent?: boolean;
  private?: boolean;
  ms: number;
};

type UndoEntry = {
  key: string;
  label: string;
  ref: string;
  action?: string;
  args?: Record<string, unknown>;
};

/** What is kept of a run (electron/workflow-runs.cjs), enough to go on after a restart. */
export type WorkflowRunRecord = {
  version: 1;
  runId: string;
  id: string;
  name: string;
  mode: RunMode;
  trigger: RunTrigger;
  prompt: string;
  inputs: Record<string, unknown>;
  steps: WorkflowStep[];
  onFail: WorkflowStep[];
  notify?: string;
  state: RunState;
  results: WorkflowStepResult[];
  changes: WorkflowChange[];
  waiting?: RunWaiting;
  /** The change that was being made; still here after a crash, it may or may not have happened. */
  inFlight?: { key: string; label: string };
  undo: UndoEntry[];
  undone?: boolean;
  startedAt: number;
  endedAt?: number;
  ms: number;
  error?: string;
  summary: string;
  private?: boolean;
  silent?: boolean;
  allowDisabled?: boolean;
};

export type RunMode = "preview" | "read-only" | "real";

/* ------------------------------------------------------------------- what a run uses */

type CallAnswer = {
  ok?: boolean;
  error?: string;
  value?: unknown;
  ms?: number;
  private?: boolean;
  sensitive?: boolean;
  denied?: boolean;
  timedOut?: boolean;
  halted?: boolean;
  disabled?: boolean;
  needsInstall?: unknown;
  needsInput?: string[];
  offline?: boolean;
};
export type StepCallOptions = {
  allowDisabled?: boolean;
  /** The workflow whose step this is: main lets its shipped reading steps run although they are off. */
  workflow?: string;
  trigger?: "workflow";
};

export type RunItem = {
  id: string;
  tree: string;
  name: string;
  risk: ToolRisk;
  enabled: boolean;
  origin?: string;
  kind?: string;
};

export type WorkflowRunHost = {
  list?: () => Promise<WorkflowPackManifest[]>;
  items?: () => Promise<RunItem[]>;
  invokeSkill?: (
    id: string,
    input?: Record<string, unknown>,
    options?: StepCallOptions,
  ) => Promise<CallAnswer>;
  listTools?: () => Promise<ToolPackManifest[]>;
  invokeTool?: (id: string, input?: unknown, options?: StepCallOptions) => Promise<CallAnswer>;
  runAgent?: (
    id: string,
    input?: Record<string, unknown>,
    options?: StepCallOptions,
  ) => Promise<CallAnswer>;
  invokeModule?: (id: string, input?: unknown, options?: StepCallOptions) => Promise<CallAnswer>;
  listConnectors?: () => Promise<{ id: string; name: string; connected: boolean }[]>;
  connectorTools?: () => ConnectorTool[];
  invokeConnector?: (
    tool: ConnectorTool,
    params?: Record<string, unknown>,
    approved?: boolean,
    by?: ConnectorCaller,
  ) => Promise<CallAnswer & { data?: unknown; lines?: string[] }>;
  think?: (request: { prompt: string; localOnly: boolean; signal: AbortSignal }) => Promise<string>;
  /** What the collections given to a workflow say about a question. Data, and nothing private. */
  given?: (workflow: string, question: string) => Promise<{ title: string; text: string }[]>;
  /** Puts the listed changes to the owner. Absent: each call asks for itself. */
  approve?: (plan: {
    runId: string;
    id: string;
    name: string;
    changes: WorkflowChange[];
  }) => Promise<{ ok: boolean; granted?: boolean; timedOut?: boolean; error?: string } | null>;
  notify?: (notice: {
    title: string;
    text: string;
    level: string;
    runId: string;
    id: string;
  }) => void;
  save?: (record: WorkflowRunRecord) => Promise<unknown> | void;
  load?: (runId: string) => Promise<WorkflowRunRecord | null>;
  /** The last finished run of a workflow, for `{{last.x}}`. */
  lastRun?: (id: string) => Promise<WorkflowRunRecord | null>;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  halted?: () => boolean;
  onHalt?: (stop: () => void) => () => void;
};

/* ---------------------------------------------------------------------- the live runs */

export type LiveRun = {
  runId: string;
  id: string;
  name: string;
  state: RunState;
  mode: RunMode;
  trigger: RunTrigger;
  startedAt: number;
  steps: WorkflowStepResult[];
  current?: string;
  total: number;
  waitingFor?: RunWaiting;
};
type Live = {
  record: WorkflowRunRecord;
  abort: AbortController;
  current: string;
  finished: Promise<WorkflowRunResult>;
  host: WorkflowRunHost;
};

const live = new Map<string, Live>();
type WaitingRun = { record: WorkflowRunRecord; host: WorkflowRunHost; off?: () => void };
const waiting = new Map<string, WaitingRun>();
/**
 * Keeps a run that stands still. One that would go on by itself at its time ends with Stop everything: after Resume
 * nothing starts again that the owner did not start. One that waits for his answer goes on only with it.
 */
function park(record: WorkflowRunRecord, host: WorkflowRunHost): void {
  unpark(record.runId);
  const entry: WaitingRun = { record, host };
  waiting.set(record.runId, entry);
  if (record.waiting?.kind !== "wait") return;
  const full = fullHost(host);
  entry.off = full.onHalt(() => {
    if (waiting.get(record.runId) === entry) void finishEarly(record, full, "stopped", STOPPED);
  });
}
function unpark(runId: string): void {
  waiting.get(runId)?.off?.();
  waiting.delete(runId);
}
const listeners = new Set<() => void>();
const finishedListeners = new Set<(record: WorkflowRunRecord) => void>();
/** Private answers, in memory only, for the owner's own screen and the steps after them. */
const privateValues = new Map<string, unknown>();
const PRIVATE_RUNS = 20;
let snapshot: { running: LiveRun[]; waiting: LiveRun[] } = { running: [], waiting: [] };

function rowOf(record: WorkflowRunRecord, current?: string): LiveRun {
  return {
    runId: record.runId,
    id: record.id,
    name: record.name,
    state: record.state,
    mode: record.mode,
    trigger: record.trigger,
    startedAt: record.startedAt,
    steps: record.results,
    total: workSteps(record.steps).length,
    ...(current ? { current } : {}),
    ...(record.waiting ? { waitingFor: record.waiting } : {}),
  };
}
function emit(): void {
  snapshot = {
    running: [...live.values()].map((run) => rowOf({ ...run.record }, run.current)),
    waiting: [...waiting.values()].map((run) => rowOf(run.record)),
  };
  for (const listener of listeners) listener();
}
export const workflowRunStore = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: () => snapshot,
};
/** Called once for every run that ended (a preview does not count). */
export function onWorkflowFinished(listener: (record: WorkflowRunRecord) => void): () => void {
  finishedListeners.add(listener);
  return () => void finishedListeners.delete(listener);
}
export const privateStepValue = (runId: string, stepKey: string): unknown =>
  privateValues.get(`${runId}/${stepKey}`);

/** Private answers are kept for the newest runs only. */
function dropOldPrivate(): void {
  const runs = [...new Set([...privateValues.keys()].map((key) => key.split("/")[0]!))];
  for (const runId of runs.slice(0, Math.max(0, runs.length - PRIVATE_RUNS)))
    if (!live.has(runId) && !waiting.has(runId))
      for (const key of [...privateValues.keys()])
        if (key.startsWith(`${runId}/`)) privateValues.delete(key);
}

/** Tests start from nothing. */
export function resetWorkflowRuns(): void {
  for (const run of live.values()) run.abort.abort();
  live.clear();
  for (const runId of [...waiting.keys()]) unpark(runId);
  privateValues.clear();
  emit();
}

/* ------------------------------------------------------------------------- the real host */

type RunBridge = {
  approveWorkflowPlan?: (plan: unknown) => Promise<{
    ok: boolean;
    granted?: boolean;
    timedOut?: boolean;
    error?: string;
  }>;
  saveWorkflowRun?: (record: unknown) => Promise<unknown>;
  workflowRuns?: (id?: string, limit?: number) => Promise<{ ok: boolean; runs?: unknown[] }>;
  workflowRunRecord?: (runId: string) => Promise<{ ok: boolean; run?: unknown; error?: string }>;
};
const runBridge = (): RunBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : ((window as { friday?: unknown }).friday as RunBridge);

const abortable = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

type FullHost = Required<Omit<WorkflowRunHost, "approve">> & Pick<WorkflowRunHost, "approve">;

function fullHost(given_: WorkflowRunHost): FullHost {
  const bridge = runBridge();
  const approve =
    given_.approve ??
    (bridge?.approveWorkflowPlan
      ? (plan: unknown) => bridge.approveWorkflowPlan!(plan)
      : undefined);
  return {
    list: listWorkflowPacks,
    items: async () =>
      ((await listCapabilities())?.items ?? []).map((item) => ({
        id: item.id,
        tree: item.tree,
        name: item.name,
        risk: item.risk,
        enabled: item.enabled,
        origin: item.origin,
        ...(typeof (item as { kind?: unknown }).kind === "string"
          ? { kind: (item as { kind?: unknown }).kind as string }
          : {}),
      })),
    listTools: listToolPacks,
    invokeTool: (id, input, options) =>
      invokeToolPack(id, input, options as Parameters<typeof invokeToolPack>[2]),
    invokeSkill: (id, input, options) => invokeSkill(id, input, options),
    invokeModule: (id, input, options) => invokeModulePack(id, input, options),
    runAgent: async (id, input, options) => {
      const item = (await agentItems()).find((row) => row.id === id || row.id.endsWith(`/${id}`));
      if (item?.kind !== "goal") return runAgent(id, input, options);
      // An agent with a goal plans, works and checks itself on the task graph; its report is the answer.
      const { runAgentAsTool } = await import("../self/agent-task");
      const run = await runAgentAsTool(item.id, String(input?.["prompt"] ?? item.name), {
        trigger: "workflow",
        mode: input?.["dryRun"] === false ? "act" : "look",
        named: true,
        item,
        waitMs: AGENT_WAIT_MS,
        ...(options?.allowDisabled ? { allowDisabled: true } : {}),
      });
      const ok = run.status === "done" || run.status === "partial";
      return {
        ok,
        value: { text: run.report, files: run.files, status: run.status },
        ...(ok
          ? {}
          : {
              error:
                run.status === "waiting"
                  ? `${run.agentName} waits for you on the Agents page: ${run.waiting?.question ?? ""}`.trim()
                  : run.error || `${run.agentName} did not finish.`,
            }),
        ...(run.private ? { private: true } : {}),
        ...(run.sensitive ? { sensitive: true } : {}),
      };
    },
    listConnectors: listConnectors,
    connectorTools: () => connectorTools(),
    // The owner's yes for the listed plan covers a write to a service; without it the service asks through governance.
    invokeConnector: async (tool, params, approved, by) => {
      if (approved || tool.action.risk === "safe")
        return invokeApprovedConnectorAction(tool, params, by);
      const connector = knownConnectors().find((item) => item.id === tool.connectorId);
      return connector
        ? runConnectorAction(connector, tool.action, params, by)
        : { ok: false, error: `${tool.connectorName} is not connected.` };
    },
    given: async (workflow, question) =>
      (await import("./collection-evidence")).givenRows(
        { kind: "workflow", id: workflow },
        question,
      ),
    think: async ({ prompt, localOnly, signal }) => {
      const { askFriday, canAsk } = await import("../ask");
      if (!canAsk()) throw new Error("no model");
      if (signal.aborted) throw new Error("stopped");
      return askFriday(prompt, {
        ephemeral: true,
        timeoutMs: 120_000,
        ...(localOnly ? { routeMode: "local-only" as const } : {}),
      });
    },
    notify: ({ title, text, level, runId, id }) =>
      void notifications.push({
        id: `workflow-step:${id}:${title}`,
        title,
        detail: text,
        level: level === "warn" ? "warn" : level === "action" ? "action" : "info",
        source: "Workflows",
        route: `/workflows?section=activity&run=${encodeURIComponent(runId)}`,
      }),
    save: (record) => bridge?.saveWorkflowRun?.(record) ?? undefined,
    load: async (runId) => {
      const answer = await bridge?.workflowRunRecord?.(runId);
      return answer?.ok && answer.run ? (answer.run as WorkflowRunRecord) : null;
    },
    lastRun: async (id) => {
      const answer = await bridge?.workflowRuns?.(id, 10);
      return (
        ((answer?.runs ?? []) as WorkflowRunRecord[]).find(
          (run) => run.endedAt && (run.state === "done" || run.state === "partly"),
        ) ?? null
      );
    },
    now: () => Date.now(),
    sleep: abortable,
    halted: () => autonomy.getSnapshot().halted,
    onHalt: (stop) => autonomy.subscribe(() => autonomy.getSnapshot().halted && stop()),
    ...given_,
    ...(approve ? { approve } : {}),
  };
}

/* ----------------------------------------------------------------------------- inputs */

const TYPE_SCHEMA: Record<WorkflowInput["type"], string> = {
  text: "string",
  choice: "string",
  date: "string",
  time: "string",
  file: "string",
  folder: "string",
  number: "number",
  yesno: "boolean",
  list: "array",
};

/** A given value as its input's type, or why it does not fit. */
export function readInput(
  input: WorkflowInput,
  value: unknown,
): { value?: unknown; error?: string } {
  if (!given(value)) return {};
  const said = textOf(value).trim();
  if (!said) return {};
  switch (input.type) {
    case "number": {
      const number = Number(said.replace(/[,\s₹]/g, ""));
      return Number.isFinite(number)
        ? { value: number }
        : { error: `${input.label} must be a number.` };
    }
    case "yesno":
      if (/^(?:yes|y|true|1|on|haan|ha|हाँ|हां)$/i.test(said)) return { value: true };
      if (/^(?:no|n|false|0|off|nahi|nahin|नहीं)$/i.test(said)) return { value: false };
      return { error: `${input.label} must be yes or no.` };
    case "choice": {
      const option = input.options?.find((item) => item.toLowerCase() === said.toLowerCase());
      return option
        ? { value: option }
        : { error: `${input.label} must be one of ${(input.options ?? []).join(", ")}.` };
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(said)
        ? { value: said }
        : { error: `${input.label} must be a date like 2026-04-30.` };
    case "time":
      return /^\d{1,2}:\d{2}$/.test(said)
        ? { value: said }
        : { error: `${input.label} must be a time like 18:30.` };
    case "list":
      return {
        value: Array.isArray(value)
          ? value
          : said
              .split(/\r?\n|,/)
              .map((item) => item.trim())
              .filter(Boolean),
      };
    default:
      return { value: said };
  }
}

/** The inputs of a run: what was given, then what the owner's words say, then the defaults. */
export function gatherInputs(
  specs: readonly WorkflowInput[],
  givenInputs: Record<string, unknown>,
  prompt: string,
  now = new Date(),
): { inputs: Record<string, unknown>; missing: WorkflowInput[]; errors: string[] } {
  const inputs: Record<string, unknown> = {};
  const missing: WorkflowInput[] = [];
  const errors: string[] = [];
  for (const spec of specs) {
    let value = givenInputs[spec.name];
    if (!given(value) && spec.type === "file" && prompt) value = namedFile(prompt);
    if (!given(value) && spec.type === "choice" && prompt)
      value = spec.options?.find((option) =>
        ` ${prompt.toLowerCase()} `.includes(` ${option.toLowerCase()} `),
      );
    if (!given(value)) value = fillTemplate(spec.default, { input: inputs, prompt, now });
    const read = readInput(spec, value);
    if (read.error) errors.push(read.error);
    else if (read.value !== undefined) inputs[spec.name] = read.value;
    else if (spec.required) missing.push(spec);
  }
  return { inputs, missing, errors };
}

/* --------------------------------------------------------------------- a brain step */

type OutputField = { name: string; type: string; options?: string[] };

/** `{"total":"number","kind":"one of bill,letter"}` or a JSON schema, as fields. */
export function outputFields(raw: unknown): OutputField[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const record = raw as Record<string, unknown>;
  const properties =
    record["properties"] && typeof record["properties"] === "object"
      ? (record["properties"] as Record<string, { type?: string; enum?: unknown[] }>)
      : null;
  if (properties)
    return Object.entries(properties).map(([name, schema]) => ({
      name,
      type:
        schema?.type === "number" || schema?.type === "integer"
          ? "number"
          : schema?.type === "boolean"
            ? "yesno"
            : schema?.type === "array"
              ? "list"
              : "text",
      ...(Array.isArray(schema?.enum) ? { options: schema.enum.map(String) } : {}),
    }));
  return Object.entries(record).map(([name, value]) => {
    const words = String(value);
    const options = /^one of\s+(.+)$/i
      .exec(words)?.[1]
      ?.split(/\s*,\s*/)
      .filter(Boolean);
    const type = /^(number|yesno|list)\b/i.exec(words)?.[1]?.toLowerCase() ?? "text";
    return { name, type, ...(options?.length ? { options } : {}) };
  });
}

const FIELD_WORDS: Record<string, string> = {
  text: "a string",
  number: "a number",
  yesno: "true or false",
  list: "an array of strings or objects",
};

function readOutput(text: string, fields: OutputField[]): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (!Object.hasOwn(parsed, field.name)) return null;
    const value = parsed[field.name];
    if (field.type === "number") {
      const number = Number(String(value ?? "").replace(/[,\s₹]/g, ""));
      if (value === null || value === "" || !Number.isFinite(number)) return null;
      out[field.name] = number;
    } else if (field.type === "yesno") {
      if (typeof value !== "boolean" && !/^(?:yes|no|true|false)$/i.test(String(value)))
        return null;
      out[field.name] = value === true || /^(?:yes|true)$/i.test(String(value));
    } else if (field.type === "list") {
      if (!Array.isArray(value)) return null;
      out[field.name] = value;
    } else {
      const words = textOf(value);
      const option = field.options?.find((item) => item.toLowerCase() === words.toLowerCase());
      if (field.options && !option) return null;
      out[field.name] = option ?? words;
    }
  }
  return out;
}

const cell = (value: unknown): string =>
  (value && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""))
    .replace(/\s+/g, " ")
    .slice(0, 80);

/** The data as plain lines, for when no model can read it. */
export function plainTable(value: unknown): string {
  if (Array.isArray(value)) {
    if (
      value.length &&
      value.every((row) => row && typeof row === "object" && !Array.isArray(row))
    ) {
      const keys = [
        ...new Set(value.slice(0, 50).flatMap((row) => Object.keys(row as object))),
      ].slice(0, 6);
      return [
        keys.join(" | "),
        ...value
          .slice(0, 50)
          .map((row) => keys.map((key) => cell((row as Record<string, unknown>)[key])).join(" | ")),
        ...(value.length > 50 ? [`and ${value.length - 50} more`] : []),
      ].join("\n");
    }
    return value.slice(0, 50).map(cell).join("\n");
  }
  if (value && typeof value === "object")
    return Object.entries(value as Record<string, unknown>)
      .slice(0, 40)
      .map(([key, item]) =>
        Array.isArray(item)
          ? `${key}:\n${plainTable(item)
              .split("\n")
              .map((line) => `  ${line}`)
              .join("\n")}`
          : `${key}: ${cell(item)}`,
      )
      .join("\n");
  return String(value ?? "");
}

/* ----------------------------------------------------------------------------- the walk */

class Parked extends Error {
  constructor(readonly waiting: RunWaiting) {
    super("waiting");
  }
}
class Ended extends Error {
  constructor(
    readonly how: "done" | "failed" | "stopped",
    readonly say: string,
    readonly silent = false,
  ) {
    super(say);
  }
}

type Scope = { prefix: string; parent?: string; item?: unknown; index?: number; private?: boolean };
/** One step's answer before it is written down. */
type Answer = Omit<WorkflowStepResult, "id" | "label" | "kind" | "ref" | "key"> & {
  /** Trying again would not help, or could do a change twice. */
  final?: boolean;
};

const MAX_DEPTH = 3;
const STOPPED = "It was stopped.";
const PRIVATE_END = "It ended. What it says is private: open the run to read it.";
const PRIVATE_QUESTION = "It asks you something private. Open the run to answer it.";
const AGENT_WAIT_MS = 30 * 60_000;
const LONG_TOOL_MS = 90_000;
const PARK_AFTER_MS = 30_000;
const PLAN_LIMIT = 40;
const MAX_KEPT_VALUE = 256 * 1024;
const DEFAULT_TIMEOUT: Record<string, number> = {
  tool: 30 * 60,
  agent: 30 * 60,
  module: 10 * 60,
  skill: 3 * 60,
  plugin: 2 * 60,
  connector: 60,
  brain: 4 * 60,
};
const PARALLEL_KINDS = new Set<WorkflowStepKind>([
  "tool",
  "skill",
  "agent",
  "module",
  "connector",
  "plugin",
  "brain",
  "note",
]);

function preview(value: unknown): string {
  if (value === null || value === undefined) return "(no output)";
  if (typeof value === "string") return value.slice(0, 400);
  try {
    return JSON.stringify(value).slice(0, 400);
  } catch {
    return String(value).slice(0, 400);
  }
}
const failed = (detail: string, extra: Partial<Answer> = {}): Answer => ({
  state: "failed",
  ok: false,
  detail,
  ...extra,
});
const skipped = (detail: string, extra: Partial<Answer> = {}): Answer => ({
  state: "skipped",
  ok: true,
  skipped: true,
  detail,
  ...extra,
});
const wouldRun = (detail: string): Answer => ({
  state: "previewed",
  ok: true,
  skipped: true,
  detail,
});

/** How much text one look for something private reads, and how far two looks overlap. */
const SCREEN = 20_000;
const SCREEN_OVERLAP = 300;
/** Does a value hold something private anywhere, not only in its first part? */
function holdsSensitive(value: unknown): boolean {
  const text = textOf(value);
  for (let at = 0; at === 0 || at < text.length; at += SCREEN - SCREEN_OVERLAP)
    if (looksSensitive(text.slice(at, at + SCREEN))) return true;
  return false;
}

/** Did filling in its values make a text private? The workflow's own words ("a password was found") are not. */
const filledSensitive = (written: unknown, filled: unknown): boolean =>
  holdsSensitive(filled) && !holdsSensitive(written);

const sizeOf = (value: unknown): number => {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

/** Everything a walk shares: the packs, tools and services as they are now, read once. */
class Facts {
  private cache = new Map<string, Promise<unknown>>();
  constructor(readonly host: FullHost) {}
  private once<T>(key: string, read: () => Promise<T>, none: T): Promise<T> {
    if (!this.cache.has(key))
      this.cache.set(
        key,
        read().catch(() => none),
      );
    return this.cache.get(key) as Promise<T>;
  }
  tools = () => this.once("tools", this.host.listTools, [] as ToolPackManifest[]);
  items = () => this.once("items", this.host.items, [] as RunItem[]);
  packs = () => this.once("packs", this.host.list, [] as WorkflowPackManifest[]);
  connectors = () =>
    this.once(
      "connectors",
      this.host.listConnectors,
      [] as { id: string; name: string; connected: boolean }[],
    );
}

class Walk {
  /** What the last run's steps answered, read when a step asks for it. */
  last: Record<string, unknown> = {};
  /** Results by place, so a walk that goes on finds what is already done. */
  private memo = new Map<string, WorkflowStepResult>();
  private memoItems = new Map<string, unknown[]>();
  readonly results: WorkflowStepResult[] = [];
  readonly changes: WorkflowChange[] = [];
  private values: Record<string, unknown> = {};
  private hidden = new Set<string>();
  private previewed = new Set<string>();
  /** The steps this walk really did, not the ones it took over. */
  private worked = new Set<string>();
  private previous: (PreviousStep & { private?: boolean; state: StepState }) | undefined;
  broken: { id: string; label: string; error: string } | null = null;

  constructor(
    readonly record: WorkflowRunRecord,
    readonly facts: Facts,
    readonly mode: RunMode,
    readonly signal: AbortSignal,
    private readonly hooks: {
      progress?: (current: string) => void;
      /** What the owner said yes to: the place of a change, with its exact values. */
      approved?: Map<string, string>;
      /** What the brain said, by what it was asked: looking ahead asks nothing twice. */
      thoughts?: Map<string, string>;
      looking?: boolean;
      childDepth: number;
    },
    known: readonly WorkflowStepResult[] = record.results,
  ) {
    for (const result of known) if (this.kept(result)) this.memo.set(result.key, result);
  }

  private get host(): FullHost {
    return this.facts.host;
  }

  /** A result a walk takes over: a finished step. A preview, a wait and a reading step whose answer was not kept are redone. */
  private kept(result: WorkflowStepResult): boolean {
    if (result.state === "previewed" || result.state === "needs-you") return false;
    if (result.trimmed && !privateValues.has(`${this.record.runId}/${result.key}`)) return false;
    return true;
  }

  context(scope: Scope, extra: Partial<TemplateContext> = {}): TemplateContext {
    return {
      prompt: this.record.prompt,
      file: () => namedFile(this.record.prompt),
      input: this.record.inputs,
      steps: this.values,
      trigger: this.record.trigger.data ?? {},
      now: new Date(this.host.now()),
      last: this.last,
      ...(scope.item !== undefined ? { item: scope.item } : {}),
      ...(scope.index !== undefined ? { index: scope.index } : {}),
      previous: this.previous?.ok ? this.previous.value : undefined,
      ...extra,
    };
  }

  /** Does this value use a private answer? */
  private usesPrivate(value: unknown, scope: Scope): boolean {
    return templateRefs(value).some(
      (ref) =>
        (ref.root === "steps" && this.hidden.has(ref.name)) ||
        (ref.root === "previous" && this.previous?.private === true) ||
        (ref.root === "item" && scope.private === true),
    );
  }
  /** Does it wait for a change that a preview does not make? */
  private usesPreviewed(value: unknown): boolean {
    return templateRefs(value).some(
      (ref) =>
        (ref.root === "steps" && this.previewed.has(ref.name)) ||
        (ref.root === "previous" && this.previous?.state === "previewed"),
    );
  }

  private stopped(): boolean {
    return this.signal.aborted || this.host.halted();
  }

  async list(steps: readonly WorkflowStep[], scope: Scope): Promise<void> {
    let index = 0;
    while (index < steps.length) {
      const step = steps[index]!;
      if (this.stopped()) throw new Ended("stopped", STOPPED);
      if (step.parallel && this.readsTogether(steps, index)) {
        const group: WorkflowStep[] = [];
        while (index < steps.length && steps[index]!.parallel === step.parallel)
          group.push(steps[index++]!);
        const before = this.previous;
        const answers = await Promise.allSettled(
          group.map((item) => this.answer(item, scope, before)),
        );
        let stop: unknown;
        for (const [at, settled] of answers.entries())
          if (settled.status === "fulfilled") this.write(group[at]!, scope, settled.value);
          else stop ??= settled.reason;
        if (stop) throw stop;
        continue;
      }
      const answer = await this.answer(step, scope, this.previous).catch((error: unknown) => {
        // The step the run stands still at is part of its story: it waits, or the owner said no to it.
        if (!childLists(step).length && (error instanceof Parked || error instanceof Ended))
          this.write(step, scope, {
            state: error instanceof Ended && error.say === STOPPED ? "skipped" : "needs-you",
            ok: error instanceof Parked,
            skipped: true,
            detail: error instanceof Parked ? questionOf(error.waiting) || "It waits." : error.say,
          });
        throw error;
      });
      const handled = !answer.ok && steps[index + 1]?.when === "previous-failed";
      this.write(step, scope, answer, handled);
      if (!answer.ok && step.onError === "stop" && !handled)
        throw new Ended("failed", answer.detail);
      if (step.kind === "stop" && answer.state === "done")
        throw new Ended(
          step.as === "failed" ? "failed" : "done",
          answer.detail,
          step.silent === true,
        );
      index += 1;
    }
  }

  /** Steps of one group run side by side only when none of them changes anything; questions come one at a time. */
  private readsTogether(steps: readonly WorkflowStep[], from: number): boolean {
    const name = steps[from]!.parallel;
    for (let at = from; at < steps.length && steps[at]!.parallel === name; at += 1)
      if (steps[at]!.risk !== "safe" || !PARALLEL_KINDS.has(steps[at]!.kind)) return false;
    return true;
  }

  private write(step: WorkflowStep, scope: Scope, answer: Answer, handled = false): void {
    const key = `${scope.prefix}${step.id}`;
    let result: WorkflowStepResult = {
      id: step.id,
      label: step.label,
      kind: step.kind,
      ref: step.ref,
      ...(step.action ? { action: step.action } : {}),
      key,
      ...(scope.parent ? { parent: scope.parent } : {}),
      ...(scope.index !== undefined ? { item: scope.index } : {}),
      ...answer,
    };
    if (!result.ok && step.onError === "continue")
      result = {
        ...result,
        ok: true,
        tolerated: true,
        skipped: true,
        detail: `continued after: ${result.detail}`,
      };
    const at = this.results.findIndex((item) => item.key === key);
    if (at >= 0) this.results[at] = result;
    else this.results.push(result);
    this.memo.set(key, result);

    const value = result.private ? privateValues.get(`${this.record.runId}/${key}`) : result.value;
    if (value === undefined) delete this.values[step.id];
    else this.values[step.id] = value;
    if (result.private) this.hidden.add(step.id);
    else this.hidden.delete(step.id);
    if (result.state === "previewed") this.previewed.add(step.id);
    else this.previewed.delete(step.id);
    if (!result.ok && !handled)
      this.broken ??= { id: step.id, label: step.label, error: result.detail };
    // A note between two steps does not hide what the step before it answered.
    if (step.kind !== "note" || !this.previous)
      this.previous = {
        ref: step.ref,
        label: step.label,
        ok: result.ok && !result.tolerated,
        detail: result.detail,
        state: result.state,
        ...(value !== undefined ? { value } : {}),
        ...(result.private ? { private: true } : {}),
      };
    if (this.worked.delete(key)) this.hooks.progress?.(step.label);
  }

  /** What this step does now: nothing, its kept result, or the work itself. */
  private async answer(
    step: WorkflowStep,
    scope: Scope,
    previous: Walk["previous"],
  ): Promise<Answer> {
    const key = `${scope.prefix}${step.id}`;
    const known = this.memo.get(key);
    if (known && !childLists(step).length) {
      const { id: _i, label: _l, kind: _k, ref: _r, key: _y, ...rest } = known;
      return rest;
    }
    if (step.when === "previous-ok" && previous && !previous.ok)
      return skipped("skipped — the previous step did not succeed");
    if (step.when === "previous-failed" && (!previous || previous.ok))
      return skipped("skipped — the previous step succeeded");
    // The condition of a branch picks its side, and the one of a waiting check ends the wait.
    if (step.if && step.kind !== "branch" && !(step.kind === "wait" && step.check)) {
      if (this.usesPreviewed(step.if))
        return wouldRun("It depends on a change that is not made in a preview.");
      if (!holds(step.if, this.context(scope)))
        return skipped("skipped — its condition does not hold");
    }
    if (step.approvesSelf && step.risk === "exec")
      return failed("An exec step cannot approve itself.");
    // Looking ahead reads what comes after a change too (the run reads it again), but gives no agent work.
    if (this.hooks.looking && step.kind === "agent") return wouldRun("It runs after a change.");
    this.worked.add(key);
    this.hooks.progress?.(step.label);

    const started = this.host.now();
    const tries = Math.max(step.retry?.times ?? 0, (step.loopMax ?? 1) - 1) + 1;
    let answer = await this.work(step, scope, key);
    for (let attempt = 2; attempt <= tries; attempt += 1) {
      // Only a step that changes nothing is tried again: a change that failed may still have happened.
      if (answer.ok || step.risk !== "safe" || answer.hint || answer.final) break;
      await this.host.sleep((step.retry?.waitSeconds ?? 2) * 1000 * (attempt - 1), this.signal);
      if (this.stopped()) break;
      answer = await this.work(step, scope, key);
    }
    delete answer.final;
    if (answer.state === "done" && step.expect) {
      const result = answer.private
        ? privateValues.get(`${this.record.runId}/${key}`)
        : answer.value;
      if (!holds(step.expect, this.context(scope, { result })))
        answer = {
          ...answer,
          state: "failed",
          ok: false,
          detail: `It ran, but the check after it does not hold${step.postcondition ? `: ${step.postcondition}` : "."}`,
        };
    }
    return { ...answer, ms: Math.max(0, this.host.now() - started) };
  }

  /** A change needs the owner. Returns why it is not made now, or null to go ahead. */
  private async mayChange(
    step: WorkflowStep,
    scope: Scope,
    key: string,
    risk: ToolRisk,
    change: Omit<WorkflowChange, "key" | "step" | "label" | "kind" | "risk">,
    note = "",
  ): Promise<Answer | null> {
    if (this.broken && step.when !== "previous-failed")
      return skipped(`Not done, because “${this.broken.label}” failed first.`);
    const row: WorkflowChange = {
      key,
      step: step.id,
      label: step.label,
      kind: step.kind,
      risk,
      ...change,
    };
    if (this.mode === "preview") {
      this.changes.push(row);
      return wouldRun(`dry-run — ${risk} step “${step.label}” was not executed${note}`);
    }
    if (this.mode === "read-only")
      return {
        state: "needs-you",
        ok: true,
        skipped: true,
        detail: `“${step.label}” changes something, so it waits for you: run the workflow yourself.`,
      };
    const approved = this.hooks.approved!;
    const exact = JSON.stringify(row.args);
    if (approved.get(key) === exact || !this.host.approve) return null;
    // The changes from here on in one question, each with its exact values. One that needs what a change before it gives
    // is asked when it is known.
    const ahead = (await this.lookAhead()).filter(
      (item) =>
        approved.get(item.key) !== JSON.stringify(item.args) &&
        item.key !== key &&
        !item.open.length,
    );
    const ask = [row, ...ahead].slice(0, PLAN_LIMIT);
    const said = await this.host.approve({
      runId: this.record.runId,
      id: this.record.id,
      name: this.record.name,
      changes: ask,
    });
    if (this.stopped()) throw new Ended("stopped", STOPPED);
    if (said?.granted) {
      for (const item of ask) approved.set(item.key, JSON.stringify(item.args));
      this.changes.push(...ask);
      return null;
    }
    if (said?.timedOut)
      throw new Parked({
        key,
        step: step.id,
        kind: "approval",
        since: this.host.now(),
        question: `${ask.length} change${ask.length === 1 ? "" : "s"} wait for your yes.`,
      });
    throw new Ended("stopped", said?.error || "You said no, so nothing more was changed.");
  }

  private async lookAhead(): Promise<WorkflowChange[]> {
    const ahead = new Walk(
      this.record,
      this.facts,
      "preview",
      this.signal,
      {
        looking: true,
        childDepth: this.hooks.childDepth,
        thoughts: this.hooks.thoughts ?? new Map<string, string>(),
      },
      this.results,
    );
    ahead.last = this.last;
    try {
      await ahead.list(this.record.steps, { prefix: "" });
    } catch (error) {
      if (!(error instanceof Ended) && !(error instanceof Parked)) throw error;
    }
    return ahead.changes;
  }

  /** Runs one call with its time limit; a run that is stopped does not wait for it. */
  private async call(step: WorkflowStep, run: () => Promise<CallAnswer | null | undefined>) {
    const seconds = step.timeoutSeconds ?? DEFAULT_TIMEOUT[step.kind] ?? 600;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        run().catch((error: unknown): CallAnswer => ({
          ok: false,
          error: String((error as Error)?.message || error),
        })),
        new Promise<CallAnswer>((resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                ok: false,
                timedOut: true,
                error: `It gave no answer in ${seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} seconds`}.`,
              }),
            seconds * 1000,
          );
          onAbort = () => resolve({ ok: false, halted: true, error: STOPPED });
          this.signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (onAbort) this.signal.removeEventListener("abort", onAbort);
    }
  }

  /** What a call answered, as this step's result. */
  private read(
    step: WorkflowStep,
    key: string,
    result: CallAnswer | null | undefined,
    facts: { private?: boolean; sensitive?: boolean } = {},
  ): Answer {
    if (this.stopped() || result?.halted) throw new Ended("stopped", STOPPED);
    const inner =
      result?.value && typeof result.value === "object" && !Array.isArray(result.value)
        ? (result.value as { ok?: unknown; error?: unknown; private?: unknown })
        : null;
    // A capability that answers "it did not work" did not work, whatever the call around it says.
    const ok = result?.ok === true && inner?.ok !== false;
    if (!ok) {
      const why = String(
        result?.error || (inner?.error ? textOf(inner.error) : "") || `${step.kind} failed`,
      );
      if (result?.denied && !result.timedOut) throw new Ended("stopped", why);
      if (result?.disabled)
        return step.optional
          ? skipped(`Left out: ${why}`, { hint: { kind: "enable", ref: step.ref } })
          : failed(why, { state: "needs-you", hint: { kind: "enable", ref: step.ref } });
      if (result?.needsInstall)
        return step.optional
          ? skipped(`Left out: ${why}`, { hint: { kind: "install", ref: step.ref } })
          : failed(why, { hint: { kind: "install", ref: step.ref } });
      if (result?.offline && step.optional) return skipped(`Left out: ${why}`);
      return failed(why, result?.needsInput?.length ? { final: true } : {});
    }
    if (facts.sensitive || result?.sensitive === true)
      return { state: "done", ok: true, detail: WITHHELD_OUTPUT, private: true };
    if (
      facts.private ||
      result?.private === true ||
      inner?.private === true ||
      holdsSensitive(result?.value)
    )
      return this.keepPrivate(key, result?.value);
    return { state: "done", ok: true, detail: preview(result?.value), value: result?.value };
  }

  private keepPrivate(key: string, value: unknown): Answer {
    if (value !== undefined) privateValues.set(`${this.record.runId}/${key}`, value);
    return { state: "done", ok: true, detail: WITHHELD_OUTPUT, private: true, trimmed: true };
  }

  /** Marks a change as being made, so a crash in the middle is told honestly after the restart. */
  private async changing<T>(step: WorkflowStep, key: string, run: () => Promise<T>): Promise<T> {
    this.record.inFlight = { key, label: step.label };
    await this.host.save(this.record);
    try {
      return await run();
    } finally {
      delete this.record.inFlight;
    }
  }

  private noteUndo(step: WorkflowStep, scope: Scope, key: string, value: unknown): void {
    let entry: UndoEntry | null = null;
    if (step.undoStep) {
      const args = fillTemplate(step.undoStep.args ?? {}, this.context(scope, { result: value }));
      if (args)
        entry = {
          key,
          label: step.undo || `Undo: ${step.label}`,
          ref: step.undoStep.ref,
          ...(step.undoStep.action ? { action: step.undoStep.action } : {}),
          args: args as Record<string, unknown>,
        };
    }
    if (entry) this.record.undo.push(entry);
  }

  private async itemOf(step: WorkflowStep): Promise<RunItem | undefined> {
    const items = await this.facts.items();
    const tree = `${step.kind}s`;
    return items.find(
      (item) => item.tree === tree && (item.id === step.ref || item.id.endsWith(`/${step.ref}`)),
    );
  }

  private callOptions(): StepCallOptions {
    return {
      trigger: "workflow",
      workflow: this.record.id,
      ...(this.record.allowDisabled ? { allowDisabled: true } : {}),
    };
  }

  private async work(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    if (step.kind === "tool") return this.tool(step, scope, key);
    if (REF_KINDS.has(step.kind) && step.kind !== "connector" && step.kind !== "workflow")
      return this.capability(step, scope, key);
    switch (step.kind) {
      case "connector":
        return this.connector(step, scope, key);
      case "brain":
        return this.brain(step, scope, key);
      case "branch":
        return this.branch(step, scope);
      case "for-each":
        return this.forEach(step, scope, key);
      case "wait":
        return this.wait(step, scope, key);
      case "ask":
        return this.ask(step, scope, key);
      case "workflow":
        return this.child(step, scope, key);
      case "notify":
        return this.notify(step, scope, key);
      case "stop": {
        const said = fillText(step.message ?? step.label, this.context(scope));
        // Its words end in the run log, a notice and the chat: a private answer in them is read on the run's page only.
        if (this.usesPrivate(step.message, scope) || filledSensitive(step.message, said))
          return { ...this.keepPrivate(key, { text: said }), detail: PRIVATE_END };
        return { state: "done", ok: true, detail: said };
      }
      default:
        return {
          state: "skipped",
          ok: true,
          detail:
            this.previous && !this.previous.private
              ? `${step.label} (after: ${preview(this.previous.value ?? this.previous.detail)})`
              : step.label,
        };
    }
  }

  /* -------------------------------------------------------------------------- the kinds */

  private async tool(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const tools = await this.facts.tools();
    const found = tools.length ? resolveToolStep(step, tools) : null;
    if (found && "error" in found)
      return step.optional
        ? skipped(`Left out: ${found.error}`, { hint: { kind: "install", ref: step.ref } })
        : failed(`not run: ${found.error}`);
    const entry = found?.entry;
    const risk = entry ? stepRisk(step, entry) : step.risk;
    if (step.approvesSelf && risk === "exec") return failed("An exec step cannot approve itself.");
    const usesPrivate = this.usesPrivate(step.args, scope);
    if (usesPrivate && entry && needsNetwork(entry.action))
      return failed(`${entry.tool.name} uses the internet, and a private answer stays on this PC.`);
    const prompt = this.record.prompt.trim();
    const previous =
      this.previous && !this.previous.private
        ? this.previous
        : // A private answer is used only where the step names it.
          this.previous && usesPrivate
          ? this.previous
          : undefined;
    const call = entry
      ? planToolCall(step, entry, { prompt, previous, values: this.context(scope) })
      : // No catalogue to check against: the main process reads and checks the step itself.
        {
          ok: true as const,
          id: step.ref,
          input: step.action
            ? { action: step.action, ...step.args }
            : { prompt: prompt || step.label, ...step.args },
        };
    const waits = !call.ok && this.usesPreviewed(step.args);
    if (risk !== "safe") {
      const open = call.ok ? [] : (call.empty ?? []);
      if (!call.ok && !waits && this.mode !== "preview")
        return call.idle ? skipped(call.detail) : failed(call.detail, { final: true });
      if (!call.ok && call.idle && !waits && this.mode === "preview") return skipped(call.detail);
      const {
        action: _action,
        prompt: _prompt,
        ...args
      } = call.ok ? call.input : (step.args ?? {});
      const no = await this.mayChange(
        step,
        scope,
        key,
        risk,
        {
          id: entry?.tool.id ?? step.ref,
          ...(entry?.action || step.action ? { action: entry?.action?.name ?? step.action! } : {}),
          args,
          open,
        },
        call.ok ? "" : ` (${call.detail})`,
      );
      if (no) return no;
    }
    if (!call.ok) {
      if (waits) return wouldRun("It needs what a change before it gives, so it runs after that.");
      return call.idle ? skipped(call.detail) : failed(call.detail, { final: true });
    }
    if (this.hooks.looking && Number(entry?.action?.limits?.timeoutMs) > LONG_TOOL_MS)
      return wouldRun("It takes long, so it runs once, after the change before it.");
    const invoke = () => this.host.invokeTool(call.id, call.input, this.callOptions());
    const result = await (risk === "safe"
      ? this.call(step, invoke)
      : this.changing(step, key, () => this.call(step, invoke)));
    const answer = this.read(step, key, result, {
      sensitive: Boolean(entry?.action?.sensitive),
      private: usesPrivate || (entry?.action as { private?: boolean } | null)?.private === true,
    });
    if (risk !== "safe" && !answer.ok) answer.final = true;
    if (answer.state === "done" && risk !== "safe") {
      this.noteUndo(step, scope, key, result?.value);
      const undoId = valueAt(result?.value, ["undo"]);
      const back = entry?.tool.actions?.find((action) => /^undo(?:_last)?$/.test(action.name));
      if (!step.undoStep && back && typeof undoId === "string" && undoId)
        this.record.undo.push({
          key,
          label: `Undo: ${step.label}`,
          ref: entry!.tool.id,
          action: back.name,
          args: back.params?.properties?.["id"] ? { id: undoId } : {},
        });
    }
    return answer;
  }

  /** A skill, a plugin command, an agent or a module. */
  private async capability(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const item = await this.itemOf(step);
    const risk = item ? maxRisk(step.risk, item.risk) : step.risk;
    if (this.usesPrivate(step.args, scope))
      return failed(
        `A private answer is not given to ${step.kind === "agent" ? "an" : "a"} ${step.kind}.`,
      );
    const args = fillTemplate(step.args ?? {}, this.context(scope)) as
      Record<string, unknown> | undefined;
    const open = args
      ? []
      : Object.keys(step.args ?? {}).filter((name) => {
          const value = fillTemplate(step.args![name], this.context(scope));
          return value === undefined;
        });
    if (!args && !this.usesPreviewed(step.args))
      return skipped(`skipped — nothing to use as ${open.join(", ")}`);
    const prior = this.previous
      ? `Previous step output:\n${preview(
          this.previous.private
            ? this.previous.detail
            : (this.previous.value ?? this.previous.detail),
        )}`
      : "";
    const words = [this.record.prompt || step.label, prior].filter(Boolean).join("\n\n");
    const folder = this.record.inputs["folder"];
    const input: Record<string, unknown> = {
      ...(step.kind === "plugin" || step.kind === "module" || !given(folder) ? {} : { folder }),
      ...(args && Object.keys(args).length && step.kind !== "agent" ? {} : { prompt: words }),
      ...(args ?? step.args),
    };
    if (step.kind === "agent" && !given(args?.["prompt"]) && given(args?.["goal"]))
      input["prompt"] = [textOf(args!["goal"]), prior].filter(Boolean).join("\n\n");
    if (risk !== "safe") {
      // A writing agent works out its own list and main puts that list to the owner, so it is not asked twice.
      if (step.kind !== "agent" || this.mode !== "real") {
        const no = await this.mayChange(step, scope, key, risk, {
          id: item?.id ?? step.ref,
          ...(step.action ? { action: step.action } : {}),
          args: args ?? step.args ?? {},
          open,
        });
        if (no) return no;
      } else if (this.broken && step.when !== "previous-failed")
        return skipped(`Not done, because “${this.broken.label}” failed first.`);
    }
    if (!args) return wouldRun("It needs what a change before it gives, so it runs after that.");
    const options = this.callOptions();
    const run = (): Promise<CallAnswer> => {
      if (step.kind === "skill") return this.host.invokeSkill(step.ref, input, options);
      if (step.kind === "agent")
        return this.host.runAgent(step.ref, { ...input, dryRun: risk === "safe" }, options);
      if (step.kind === "module")
        return this.host.invokeModule(
          step.ref,
          step.action ? { action: step.action, args } : input,
          options,
        );
      return this.host.invokeTool(`${item?.id ?? step.ref}#${step.action ?? ""}`, args, options);
    };
    const result = await (risk === "safe"
      ? this.call(step, run)
      : this.changing(step, key, () => this.call(step, run)));
    const answer = this.read(step, key, result);
    if (risk !== "safe" && !answer.ok) answer.final = true;
    if (answer.state === "done" && risk !== "safe") this.noteUndo(step, scope, key, result?.value);
    return answer;
  }

  private async connector(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const connector = (await this.facts.connectors()).find(
      (item) => item.id === step.ref || item.name.toLowerCase() === step.ref.toLowerCase(),
    );
    if (!connector) return failed(`Unknown connector “${step.ref}”.`);
    const hint: StepHint = { kind: "connect", ref: connector.id };
    if (!connector.connected)
      return step.optional
        ? skipped(`Left out: ${connector.name} is not connected.`, { hint })
        : failed(`${connector.name} is not connected.`, { hint });
    const actions = this.host.connectorTools().filter((item) => item.connectorId === connector.id);
    const tool = step.action
      ? actions.find((item) => item.action.id === step.action)
      : actions.find((item) => item.action.risk === "safe") || actions[0];
    if (!tool)
      return failed(
        step.action
          ? `${connector.name} has no action "${step.action}". Pick one of: ${actions.map((item) => item.action.id).join(", ")}.`
          : `${connector.name} has no callable action.`,
      );
    if (this.usesPrivate(step.args, scope))
      return failed(`A private answer stays on this PC, so it is not sent to ${connector.name}.`);
    const risk = maxRisk(step.risk, tool.action.risk);
    const args = fillTemplate(step.args ?? {}, this.context(scope)) as
      Record<string, unknown> | undefined;
    if (!args && !this.usesPreviewed(step.args))
      return skipped("skipped — nothing to use for its details");
    if (risk !== "safe") {
      const no = await this.mayChange(step, scope, key, risk, {
        id: connector.id,
        action: tool.action.id,
        args: args ?? step.args ?? {},
        open: args ? [] : Object.keys(step.args ?? {}),
      });
      if (no) return no;
    }
    if (!args) return wouldRun("It needs what a change before it gives, so it runs after that.");
    const run = async (): Promise<CallAnswer> => {
      const result = await this.host.invokeConnector(
        tool,
        args,
        this.hooks.approved?.get(key) === JSON.stringify(args),
        {
          kind: "workflow",
          id: this.record.id,
          name: this.record.name,
          // Nobody pressed it: the owner's rule for this service decides in the main process.
          unattended: ranAlone(this.record.trigger),
        },
      );
      return { ...result, value: result.value ?? serviceValue(result) };
    };
    const result = await (risk === "safe"
      ? this.call(step, run)
      : this.changing(step, key, () => this.call(step, run)));
    const answer = this.read(step, key, {
      ...result,
      error: result?.error || `${connector.name} call failed`,
    });
    if (risk !== "safe" && !answer.ok) answer.final = true;
    return answer;
  }

  private async brain(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const context = this.context(scope);
    const source = [step.prompt, step.data];
    const usesPrivate = step.private === true || this.usesPrivate(source, scope);
    if (step.data !== undefined && this.usesPreviewed(step.data))
      return wouldRun("It reads what a change before it gives, so it runs after that.");
    // What is missing is left out: a report without the mail step is still a report.
    const data = Array.isArray(step.data)
      ? step.data.map((item) => fillTemplate(item, context) ?? null)
      : step.data && typeof step.data === "object"
        ? Object.fromEntries(
            Object.entries(step.data).map(([name, item]) => [
              name,
              fillTemplate(item, context) ?? "(nothing)",
            ]),
          )
        : (fillTemplate(step.data, context) ?? null);
    const fields = outputFields(step.output);
    const localOnly = usesPrivate || holdsSensitive(data);
    const question = fillText(step.prompt ?? step.label, context);
    const given =
      (await this.host
        .given?.(this.record.id, `${this.record.prompt} ${question}`)
        .catch(() => [])) ?? [];
    const ask = [
      question,
      data === null || data === undefined
        ? ""
        : fenceToolOutput(step.label, textOf(data).slice(0, 24_000)),
      given.length
        ? fenceToolOutput(
            "collections",
            given.map((row) => `${row.title}\n${row.text}`).join("\n\n"),
          )
        : "",
      fields.length
        ? `Answer with one JSON object and nothing else: {${fields
            .map(
              (field) =>
                `"${field.name}": ${field.options ? `one of ${field.options.map((option) => `"${option}"`).join(", ")}` : FIELD_WORDS[field.type]}`,
            )
            .join(", ")}}`
        : "Answer in plain text, short. Use only what is in the data.",
    ]
      .filter(Boolean)
      .join("\n\n");
    // The same question on the same data has the answer the owner's list was made from.
    const { thoughts } = this.hooks;
    const known = thoughts?.get(ask);
    let value: unknown =
      known === undefined
        ? undefined
        : fields.length
          ? (readOutput(known, fields) ?? undefined)
          : { text: known };
    for (let attempt = 0; attempt < 2 && value === undefined; attempt += 1) {
      const said = await this.call(step, async () => ({
        ok: true,
        value: await this.host.think({
          prompt: attempt
            ? `${ask}\n\nThe last answer was not that JSON object. Give only the object.`
            : ask,
          localOnly,
          signal: this.signal,
        }),
      }));
      if (this.stopped()) throw new Ended("stopped", STOPPED);
      if (!said?.ok) break;
      const words = String(said.value ?? "").trim();
      if (!words) continue;
      thoughts?.set(ask, words);
      if (!fields.length) value = { text: words };
      else value = readOutput(words, fields) ?? undefined;
    }
    let detail = "";
    if (value === undefined) {
      const table = plainTable(data);
      if (!table) return failed("No model answered, and there is nothing to list.");
      const first = fields.find((field) => field.type === "text" && !field.options);
      value = { text: table, fallback: true, ...(first ? { [first.name]: table } : {}) };
      detail = "No model answered, so this is the plain list.";
    }
    if (localOnly) return { ...this.keepPrivate(key, value), ...(detail ? { detail } : {}) };
    return { state: "done", ok: true, detail: detail || preview(value), value };
  }

  private async branch(step: WorkflowStep, scope: Scope): Promise<Answer> {
    if (!step.if) return failed("Its condition is missing.");
    const inner = { ...scope, parent: step.id };
    if (this.mode === "preview" && this.usesPreviewed(step.if)) {
      // Which side runs is only known after a change, so the owner sees the changes of both.
      await this.list(step.then ?? [], inner);
      await this.list(step.else ?? [], inner);
      return wouldRun("Which way it goes is known after a change before it.");
    }
    const side = holds(step.if, this.context(scope));
    await this.list((side ? step.then : step.else) ?? [], inner);
    return { state: "done", ok: true, detail: side ? "Yes" : "No", value: { yes: side } };
  }

  private async forEach(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    if (this.usesPreviewed(step.items))
      return wouldRun("Its list comes from a change before it, so it runs after that.");
    const kept = this.memoItems.get(key);
    const found = kept ?? fillTemplate(step.items, this.context(scope));
    const list = Array.isArray(found)
      ? found
      : typeof found === "string"
        ? found
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
    if (!list.length) return skipped("skipped — the list is empty");
    this.memoItems.set(key, list);
    const limit = step.limit ?? 20;
    const hidden = scope.private === true || this.usesPrivate(step.items, scope);
    const results: unknown[] = [];
    let wrong = 0;
    for (const [index, item] of list.slice(0, limit).entries()) {
      const before = this.broken;
      this.broken = null;
      await this.list(step.steps ?? [], {
        prefix: `${key}[${index}]/`,
        parent: step.id,
        item,
        index,
        ...(hidden ? { private: true } : {}),
      });
      if (this.broken) wrong += 1;
      this.broken = before;
      const last = (step.steps ?? []).filter((child) => child.kind !== "note").at(-1);
      if (last && !this.hidden.has(last.id)) results.push(this.values[last.id] ?? null);
    }
    const done = Math.min(list.length, limit);
    const left = list.length - done;
    return {
      state: wrong === done ? "failed" : "done",
      ok: wrong === 0,
      detail: `${done - wrong} of ${done} done${left > 0 ? `, ${left} more left out (at most ${limit})` : ""}`,
      value: { count: done, results, failed: wrong, left },
    };
  }

  private async wait(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    if (this.mode === "preview") return wouldRun("It waits here.");
    const now = this.host.now();
    const parked = this.record.waiting?.key === key ? this.record.waiting : undefined;
    const since = parked?.since ?? now;
    if (step.check && step.if) {
      const answer = await this.work(step.check, scope, `${key}/check`);
      const result = answer.private
        ? privateValues.get(`${this.record.runId}/${key}/check`)
        : answer.value;
      if (answer.ok && holds(step.if, this.context(scope, { result })))
        return {
          ...answer,
          state: "done",
          detail: answer.private ? answer.detail : preview(result),
        };
      const limit = (step.limitMinutes ?? 60) * 60_000;
      if (now - since >= limit)
        return failed(`It did not happen in ${step.limitMinutes ?? 60} minutes.`);
      throw new Parked({
        key,
        step: step.id,
        kind: "wait",
        since,
        resumeAt: now + (step.everyMinutes ?? 5) * 60_000,
        expiresAt: since + limit,
      });
    }
    let until = since + ((step.minutes ?? 0) * 60 + (step.seconds ?? 0)) * 1000;
    if (step.until) {
      const [hour = 0, minute = 0] = step.until.split(":").map(Number);
      const at = new Date(since);
      at.setHours(hour, minute, 0, 0);
      if (at.getTime() <= since) at.setDate(at.getDate() + 1);
      until = at.getTime();
    }
    if (until - now > PARK_AFTER_MS)
      throw new Parked({ key, step: step.id, kind: "wait", since, resumeAt: until });
    if (until > now) await this.host.sleep(until - now, this.signal);
    if (this.stopped()) throw new Ended("stopped", STOPPED);
    return { state: "done", ok: true, detail: "Waited." };
  }

  private async ask(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const context = this.context(scope);
    const question = fillText(step.question ?? step.label, context);
    const fields = (step.fields ?? []).map((field) =>
      field.default === undefined
        ? field
        : { ...field, default: fillTemplate(field.default, context) },
    );
    if (this.mode === "preview") return wouldRun(`It asks: ${question}`);
    if (this.mode === "read-only" && this.record.trigger.kind === "undo") return skipped(question);
    const parked = this.record.waiting?.key === key ? this.record.waiting : undefined;
    const since = parked?.since ?? this.host.now();
    const hidden =
      this.usesPrivate([step.question, step.fields], scope) ||
      filledSensitive(
        [step.question, step.fields],
        [question, fields.map((field) => field.default)],
      );
    throw new Parked({
      key,
      step: step.id,
      kind: "ask",
      since,
      question,
      ...(hidden ? { private: true } : {}),
      ...(fields.length ? { fields } : {}),
      expiresAt: since + (step.expiresMinutes ?? 1440) * 60_000,
    });
  }

  private async child(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    if (this.usesPrivate(step.inputs, scope))
      return failed("A private answer is not given to another workflow.");
    const chain = [...(this.record.trigger.chain ?? []), this.record.id];
    const packs = await this.facts.packs();
    const pack = packs.find((item) => item.id === step.ref || item.id.endsWith(`/${step.ref}`));
    if (!pack) return failed(`The workflow “${step.ref}” is not installed.`);
    if (chain.includes(pack.id)) return failed(`“${pack.name}” would run itself again.`);
    if (chain.length >= MAX_DEPTH + 1) return failed("Too many workflows inside each other.");
    const inputs = fillTemplate(step.inputs ?? {}, this.context(scope)) as
      Record<string, unknown> | undefined;
    if (!inputs)
      return this.usesPreviewed(step.inputs)
        ? wouldRun("It needs what a change before it gives, so it runs after that.")
        : skipped("skipped — nothing to use for its inputs");
    const waitingFor =
      this.record.waiting?.key === key ? this.record.waiting.childRunId : undefined;
    let result: Pick<
      WorkflowRunResult,
      "ok" | "state" | "runId" | "summary" | "changes" | "error" | "steps" | "private"
    >;
    const old = waitingFor
      ? (waiting.get(waitingFor)?.record ?? (await this.host.load(waitingFor)))
      : null;
    if (old) result = resultOf(old);
    else
      result = await startRun(pack, {
        mode: this.mode,
        inputs,
        prompt: this.record.prompt,
        host: this.host,
        trigger: {
          kind: "workflow",
          label: this.record.name,
          chain,
          ...(ranAlone(this.record.trigger) ? { alone: true } : {}),
        },
        looking: this.hooks.looking === true || this.mode === "preview",
        ...(this.record.allowDisabled ? { allowDisabled: true } : {}),
        signal: this.signal,
      });
    if (this.stopped()) throw new Ended("stopped", STOPPED);
    if (result.state === "waiting")
      throw new Parked({
        key,
        step: step.id,
        kind: "workflow",
        since: this.host.now(),
        childRunId: result.runId,
        question: `“${pack.name}” waits for you.`,
      });
    for (const change of result.changes)
      // Looking ahead leaves them out: the workflow inside asks for its own.
      if (this.mode === "preview" && !this.hooks.looking)
        this.changes.push({ ...change, key: `${key}/${change.key}` });
    if (result.state === "previewed") return wouldRun(result.summary);
    if (!result.ok) return failed(result.error || result.summary);
    const last = result.steps
      .filter((item) => item.state === "done" && item.kind !== "stop")
      .at(-1);
    return {
      state: "done",
      ok: true,
      detail: result.summary,
      value: last && !last.private ? last.value : undefined,
    };
  }

  private async notify(step: WorkflowStep, scope: Scope, key: string): Promise<Answer> {
    const context = this.context(scope);
    const title = fillText(step.title ?? step.label, context).slice(0, 200);
    const words = fillText(step.text ?? "", context).slice(0, 2000);
    if (this.mode === "preview")
      return wouldRun(`It tells you: ${title}${words ? `: ${words}` : ""}`.slice(0, 400));
    const hidden =
      this.usesPrivate([step.title, step.text], scope) || looksSensitive(`${title} ${words}`);
    this.host.notify({
      title: hidden ? this.record.name : title,
      text: hidden ? "The answer is private. Open the run to read it." : words,
      level: step.level ?? "info",
      runId: this.record.runId,
      id: this.record.id,
    });
    if (hidden) {
      const kept = this.keepPrivate(key, { title, text: words });
      return { ...kept, detail: "Told you. The answer is private." };
    }
    return { state: "done", ok: true, detail: words ? `${title}: ${words}`.slice(0, 400) : title };
  }
}

/* ------------------------------------------------------------------------ one whole run */

let counter = 0;
const newRunId = (now: number) => `wf-${now.toString(36)}-${(counter += 1).toString(36)}`;

/** What a service answered: its data, with the lines the connector wrote from it as the text a person or a model reads. */
function serviceValue({ data, lines }: { data?: unknown; lines?: string[] }): unknown {
  if (!lines?.length || data === undefined || data === null) return data ?? lines;
  const record = data && typeof data === "object" && !Array.isArray(data) ? data : { items: data };
  return { ...record, lines, answer: lines.join("\n") };
}

function countOf(results: readonly WorkflowStepResult[], state: StepState): number {
  return results.filter((item) => item.state === state && item.kind !== "note").length;
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The question of a run that waits, as it may be told outside the run's own page. */
export const questionOf = (waiting: RunWaiting | undefined): string =>
  waiting?.private ? PRIVATE_QUESTION : (waiting?.question ?? "");

function summaryOf(record: WorkflowRunRecord): string {
  const done = countOf(record.results, "done");
  const need = countOf(record.results, "needs-you");
  const left = record.results.filter((item) => item.state === "skipped" && item.skipped).length;
  const bits = [
    `${plural(done, "step")} done`,
    left ? `${left} skipped` : "",
    need ? `${need} need you` : "",
  ].filter(Boolean);
  switch (record.state) {
    case "nothing":
      return `${record.name} has only notes, so there was nothing to run.`;
    case "previewed":
      return record.changes.length
        ? `Preview of ${record.name}: it would make ${plural(record.changes.length, "change")}. Nothing was changed.`
        : `Preview of ${record.name}: ${bits.join(", ")}. It changes nothing.`;
    case "waiting":
      return record.waiting?.kind === "wait"
        ? `${record.name} waits and goes on by itself.`
        : `${record.name} waits for you: ${questionOf(record.waiting)}`.trim();
    case "stopped":
      return `${record.name} was stopped: ${record.error || "stopped"} ${bits.join(", ")}.`;
    case "failed":
      return `${record.name} failed: ${record.error || "a step did not finish"}`;
    case "partly":
      return `${record.name} is partly done: ${bits.join(", ")}. ${record.error || ""}`.trim();
    default:
      return (
        record.results.find((item) => item.kind === "stop" && item.state === "done")?.detail ||
        `${record.name} finished: ${bits.join(", ")}.`
      );
  }
}

function resultOf(record: WorkflowRunRecord): WorkflowRunResult {
  const ok =
    record.state !== "failed" &&
    record.state !== "stopped" &&
    record.results.every((step) => step.ok);
  return {
    ok,
    runId: record.runId,
    id: record.id,
    name: record.name,
    state: record.state,
    steps: record.results,
    summary: record.summary,
    changes: record.changes,
    ms: record.ms,
    ...(ok ? {} : { error: record.error || record.summary }),
    // Whoever started it tells this on (a notice, the chat, the Automations page); the run's own page reads the store.
    ...(record.waiting
      ? {
          waitingFor: record.waiting.private
            ? { ...record.waiting, question: PRIVATE_QUESTION }
            : record.waiting,
        }
      : {}),
    ...(record.private ? { private: true } : {}),
    ...(record.silent ? { silent: true } : {}),
  };
}

/** The record as it is kept: no private text, and no answer too large for a file. */
function keptRecord(record: WorkflowRunRecord): WorkflowRunRecord {
  const results = record.results.map((result) =>
    result.value !== undefined && sizeOf(result.value) > MAX_KEPT_VALUE
      ? { ...result, value: undefined, trimmed: true }
      : result,
  );
  const secret = new Set(
    record.results.filter((result) => result.private).map((result) => result.id),
  );
  const changes = record.changes.map((change) =>
    secret.size ? { ...change, args: hideSensitive(change.args) } : change,
  );
  const { waiting: asks } = record;
  return {
    ...record,
    ...(record.trigger.data
      ? { trigger: { ...record.trigger, data: hideSensitive(record.trigger.data) } }
      : {}),
    // A private question is asked again from the steps before it when the run goes on after a restart.
    ...(asks?.private
      ? {
          waiting: {
            ...asks,
            question: PRIVATE_QUESTION,
            ...(asks.fields
              ? { fields: asks.fields.map(({ default: _default, ...field }) => field) }
              : {}),
          },
        }
      : {}),
    results,
    changes,
    prompt: looksSensitive(record.prompt) ? "" : record.prompt,
    inputs: hideSensitive(record.inputs),
    undo: record.undo.map((entry) =>
      entry.args ? { ...entry, args: hideSensitive(entry.args) } : entry,
    ),
  };
}
function hideSensitive(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => !holdsSensitive(value)));
}

async function drive(
  record: WorkflowRunRecord,
  host: FullHost,
  options: {
    signal?: AbortSignal;
    looking?: boolean;
    onProgress?: (result: WorkflowRunResult) => void;
  },
): Promise<WorkflowRunResult> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  options.signal?.addEventListener("abort", stop, { once: true });
  if (options.signal?.aborted) stop();
  const offHalt = options.looking ? undefined : host.onHalt(stop);
  const facts = new Facts(host);
  const begun = host.now();
  const before = record.ms;
  const keep = !options.looking && record.mode !== "preview";
  record.state = "running";
  unpark(record.runId);
  let settle: (result: WorkflowRunResult) => void = () => undefined;
  const entry: Live = {
    record,
    abort,
    current: "",
    host,
    finished: new Promise((resolve) => (settle = resolve)),
  };
  if (!options.looking) live.set(record.runId, entry);

  const walk = new Walk(record, facts, record.mode, abort.signal, {
    approved: new Map<string, string>(),
    thoughts: new Map<string, string>(),
    looking: options.looking === true,
    childDepth: record.trigger.chain?.length ?? 0,
    progress: (current) => {
      entry.current = current;
      record.results = [...walk.results];
      emit();
      options.onProgress?.({ ...resultOf(record), state: "running" });
      if (keep) void host.save(keptRecord(record));
    },
  });
  if (templateRefs([record.steps, record.onFail]).some((ref) => ref.root === "last")) {
    const before = await host.lastRun(record.id).catch(() => null);
    walk.last = Object.fromEntries(
      (before?.results ?? []).filter((item) => item.ok).map((item) => [item.id, item.value]),
    );
  }
  let ended: Ended | null = null;
  let parked: RunWaiting | undefined;
  try {
    await walk.list(record.steps, { prefix: "" });
  } catch (error) {
    if (error instanceof Ended) ended = error;
    else if (error instanceof Parked) parked = error.waiting;
    else ended = new Ended("failed", String((error as Error)?.message || error));
  }
  record.results = [...walk.results];
  if (record.mode === "preview") record.changes = walk.changes;
  else
    for (const change of walk.changes)
      if (!record.changes.some((item) => item.key === change.key)) record.changes.push(change);

  if (parked) {
    record.waiting = parked;
    record.state = "waiting";
  } else {
    delete record.waiting;
    const works = record.results.some((item) => item.kind !== "note" && item.kind !== "stop");
    const error = ended && ended.how !== "done" ? ended.say : (walk.broken?.error ?? "");
    if (error) record.error = error;
    else delete record.error;
    if (ended?.silent) record.silent = true;
    if (ended?.how === "stopped") record.state = "stopped";
    else if (!works && !ended) record.state = "nothing";
    else if (ended?.how === "failed" || walk.broken || record.results.some((item) => !item.ok))
      record.state = countOf(record.results, "done") ? "partly" : "failed";
    else record.state = record.mode === "preview" ? "previewed" : "done";
    if (
      record.mode === "read-only" &&
      record.state === "done" &&
      countOf(record.results, "needs-you")
    )
      record.state = "partly";
    // The steps for a run that went wrong: they tell the owner or tidy up, and see what failed.
    if (
      record.onFail.length &&
      record.mode !== "preview" &&
      ["partly", "failed"].includes(record.state) &&
      error
    ) {
      const rescue = new Walk({ ...record, results: [] }, facts, record.mode, abort.signal, {
        approved: new Map<string, string>(),
        thoughts: new Map<string, string>(),
        childDepth: record.trigger.chain?.length ?? 0,
      });
      const failedAt = { step: walk.broken?.label ?? "", error };
      const context = rescue.context.bind(rescue);
      rescue.context = (scope, extra) => context(scope, { ...extra, failed: failedAt });
      await rescue
        .list(record.onFail, { prefix: "onFail/", parent: "onFail" })
        .catch(() => undefined);
      record.results.push(...rescue.results);
    }
    record.endedAt = host.now();
  }
  if (record.results.some((item) => item.private)) record.private = true;
  record.ms = before + Math.max(0, host.now() - begun);
  record.summary = summaryOf(record);
  options.signal?.removeEventListener("abort", stop);
  offHalt?.();
  live.delete(record.runId);
  dropOldPrivate();
  const result = resultOf(record);
  if (parked && !options.looking) park(record, host);
  if (keep) await Promise.resolve(host.save(keptRecord(record))).catch(() => undefined);
  if (!options.looking) emit();
  settle(result);
  options.onProgress?.(result);
  if (keep && !parked) {
    for (const listener of finishedListeners) listener(record);
    // A workflow that waited for this one goes on.
    for (const [runId, other] of [...waiting])
      if (other.record.waiting?.childRunId === record.runId) void resumeWorkflowRun(runId);
  }
  return result;
}

type StartOptions = {
  mode: RunMode;
  inputs?: Record<string, unknown>;
  prompt?: string;
  host: FullHost;
  trigger: RunTrigger;
  allowDisabled?: boolean;
  looking?: boolean;
  signal?: AbortSignal;
  onProgress?: (result: WorkflowRunResult) => void;
};

const refusal = (
  pack: { id: string; name: string },
  error: string,
  extra: Partial<WorkflowRunResult> = {},
): WorkflowRunResult => ({
  ok: false,
  runId: "",
  id: pack.id,
  name: pack.name,
  state: "failed",
  steps: [],
  error,
  summary: error,
  changes: [],
  ms: 0,
  ...extra,
});

async function startRun(
  pack: WorkflowPackManifest,
  options: StartOptions,
): Promise<WorkflowRunResult> {
  const { host, trigger } = options;
  if (!pack.enabled && !options.allowDisabled)
    return refusal(
      pack,
      `${pack.name} is off, and it changes something, so it needs your switch first. Say "turn on the ${pack.name} workflow", or "preview the ${pack.name} workflow" to see what it would do.`,
    );
  if (!pack.steps.length) return refusal(pack, "This workflow declares no steps.");
  if (host.halted())
    return refusal(pack, "Stop everything is on. Resume FRIDAY to run it.", { state: "stopped" });
  const now = host.now();
  const gathered = gatherInputs(
    pack.inputs ?? [],
    { ...(trigger.data ?? {}), ...(options.inputs ?? {}) },
    options.prompt ?? "",
    new Date(now),
  );
  if (gathered.errors.length) return refusal(pack, gathered.errors.join(" "));
  if (gathered.missing.length && options.mode !== "preview")
    return refusal(
      pack,
      `${pack.name} needs: ${gathered.missing.map((input) => input.label).join(", ")}.`,
      { state: "waiting", needsInput: gathered.missing },
    );
  if (!options.looking) {
    const same = [...live.values()].find((run) => run.record.id === pack.id);
    const policy: WorkflowRunPolicy = pack.ifRunning ?? "skip";
    if (same && policy === "skip")
      return refusal(pack, `${pack.name} is already running.`, { state: "stopped" });
    if (same && policy === "restart") {
      same.abort.abort();
      await same.finished;
    } else if (same) await same.finished;
  }
  const record: WorkflowRunRecord = {
    version: 1,
    runId: newRunId(now),
    id: pack.id,
    name: pack.name,
    mode: options.mode,
    trigger: { ...trigger, at: trigger.at ?? now },
    prompt: options.prompt ?? "",
    inputs: gathered.inputs,
    steps: pack.steps,
    onFail: pack.onFail ?? [],
    ...(pack.notify ? { notify: pack.notify } : {}),
    state: "running",
    results: [],
    changes: [],
    undo: [],
    startedAt: now,
    ms: 0,
    summary: "",
    ...(options.allowDisabled ? { allowDisabled: true } : {}),
  };
  return drive(record, host, options);
}

export type RunWorkflowOptions = {
  allowDisabled?: boolean;
  /** Left out or true: nothing is changed. With a trigger, the reading steps are a real run; without one, a preview. */
  dryRun?: boolean;
  prompt?: string;
  inputs?: Record<string, unknown>;
  trigger?: RunTrigger;
  host?: WorkflowRunHost;
  signal?: AbortSignal;
  onProgress?: (result: WorkflowRunResult) => void;
};

/** Runs one workflow by its id, its short id, an older id or its name. Never throws. */
export async function runWorkflow(
  id: string,
  options: RunWorkflowOptions = {},
): Promise<WorkflowRunResult> {
  const host = fullHost(options.host ?? {});
  let packs: WorkflowPackManifest[];
  try {
    packs = await host.list();
  } catch (error) {
    return refusal({ id, name: id }, String((error as Error)?.message || error));
  }
  const pack =
    packs.find((item) => item.id === id) ??
    packs.find(
      (item) =>
        item.id.endsWith(`/${id}`) ||
        item.name === id ||
        item.aliases?.some((alias) => alias === id || alias.endsWith(`/${id}`)),
    );
  if (!pack) return refusal({ id, name: id }, "That workflow is not installed.");
  return startRun(pack, {
    mode: options.dryRun === false ? "real" : options.trigger ? "read-only" : "preview",
    host,
    trigger: options.trigger ?? { kind: "page" },
    ...(options.inputs ? { inputs: options.inputs } : {}),
    ...(options.prompt ? { prompt: options.prompt } : {}),
    ...(options.allowDisabled ? { allowDisabled: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
}

/* --------------------------------------------------------------- answer, stop, go on, undo */

async function recordFor(runId: string, host?: WorkflowRunHost) {
  const parked = waiting.get(runId);
  if (parked) return { record: parked.record, host: fullHost(host ?? parked.host) };
  const full = fullHost(host ?? {});
  return { record: await full.load(runId), host: full };
}

const notFound = (runId: string) =>
  refusal({ id: runId, name: "That run" }, "That run is no longer kept.");

/** The owner's answer to an ask step. `declined` ends the run. */
export async function answerWorkflowRun(
  runId: string,
  answers: Record<string, unknown> & { declined?: boolean },
  options: { host?: WorkflowRunHost } = {},
): Promise<WorkflowRunResult> {
  const { record, host } = await recordFor(runId, options.host);
  if (!record) return notFound(runId);
  const place = record.waiting;
  if (record.state !== "waiting" || place?.kind !== "ask")
    return {
      ...resultOf(record),
      ok: false,
      error: `${record.name} is not waiting for an answer.`,
    };
  if (answers.declined) return finishEarly(record, host, "stopped", "You said no.");
  if (place.expiresAt && host.now() > place.expiresAt)
    return finishEarly(record, host, "failed", "There was no answer in time.");
  const value: Record<string, unknown> = {};
  const errors: string[] = [];
  if (!place.fields?.length)
    value["answer"] = answers["answer"] !== false && answers["answer"] !== "no";
  for (const field of place.fields ?? []) {
    const read = readInput(field, answers[field.name] ?? field.default);
    if (read.error) errors.push(read.error);
    else if (read.value !== undefined) value[field.name] = read.value;
    else if (field.required) errors.push(`${field.label} is empty.`);
  }
  if (errors.length)
    return { ...resultOf(record), ok: false, state: "waiting", error: errors.join(" ") };
  const step = flattenSteps(record.steps).find((item) => item.id === place.step);
  const hidden = looksSensitive(textOf(value));
  if (hidden) privateValues.set(`${runId}/${place.key}`, value);
  record.results = [
    ...record.results.filter((item) => item.key !== place.key),
    {
      id: place.step,
      label: step?.label ?? place.step,
      kind: "ask",
      ref: "ask",
      key: place.key,
      state: "done",
      ok: true,
      ...(hidden
        ? { detail: WITHHELD_OUTPUT, private: true, trimmed: true }
        : { detail: plainTable(value).slice(0, 400), value }),
    },
  ];
  delete record.waiting;
  return drive(record, host, {});
}

async function finishEarly(
  record: WorkflowRunRecord,
  host: FullHost,
  state: "stopped" | "failed",
  error: string,
): Promise<WorkflowRunResult> {
  record.state = state;
  record.error = error;
  record.endedAt = host.now();
  delete record.waiting;
  record.summary = summaryOf(record);
  unpark(record.runId);
  await Promise.resolve(host.save(keptRecord(record))).catch(() => undefined);
  emit();
  for (const listener of finishedListeners) listener(record);
  return resultOf(record);
}

/** Stops a running or waiting run. */
export async function stopWorkflowRun(runId: string): Promise<boolean> {
  const running = live.get(runId);
  if (running) {
    running.abort.abort();
    await running.finished;
    return true;
  }
  const parked = waiting.get(runId);
  if (!parked) return false;
  await finishEarly(parked.record, fullHost(parked.host), "stopped", "You stopped it.");
  return true;
}

/**
 * Goes on with a run that waits, was cut off or failed. `from` is the step to do again (its id or its place); without it
 * the steps that failed or were left out because of them are done again. What is done stays done.
 */
export async function resumeWorkflowRun(
  runId: string,
  options: { from?: string; host?: WorkflowRunHost } = {},
): Promise<WorkflowRunResult> {
  if (live.has(runId)) return notFound(runId);
  const { record, host } = await recordFor(runId, options.host);
  if (!record) return notFound(runId);
  if (host.halted())
    return {
      ...resultOf(record),
      ok: false,
      error: "Stop everything is on. Resume FRIDAY to go on.",
    };
  if (record.state !== "waiting") {
    const at = options.from
      ? record.results.findIndex((item) => item.key === options.from || item.id === options.from)
      : -1;
    const kept = at >= 0 ? record.results.slice(0, at) : record.results;
    record.results = kept.filter(
      (item) =>
        !item.key.startsWith("onFail/") &&
        !(item.state === "failed" || item.state === "needs-you") &&
        !(
          item.state === "skipped" &&
          (item.detail === STOPPED || item.detail.startsWith("Not done, because"))
        ),
    );
    delete record.endedAt;
  }
  return drive(record, host, {});
}

/** Takes back what a run changed, newest first, through the same question and gate as any change. */
export async function undoWorkflowRun(
  runId: string,
  options: { host?: WorkflowRunHost } = {},
): Promise<WorkflowRunResult> {
  const { record, host } = await recordFor(runId, options.host);
  if (!record) return notFound(runId);
  if (!record.undo.length)
    return refusal(record, `Nothing in this run of ${record.name} can be taken back.`);
  if (record.undone) return refusal(record, `This run of ${record.name} was already taken back.`);
  const result = await startRun(
    {
      id: record.id,
      name: `Undo of ${record.name}`,
      description: "",
      category: "",
      schedule: "",
      risk: "write",
      enabled: true,
      steps: [...record.undo].reverse().map((entry, index) => ({
        id: `u${index + 1}`,
        label: entry.label,
        kind: "tool" as const,
        ref: entry.ref,
        risk: "write" as const,
        ...(entry.action ? { action: entry.action } : {}),
        args: entry.args ?? {},
      })),
    },
    { mode: "real", host, trigger: { kind: "undo", label: record.name } },
  );
  if (result.ok) {
    record.undone = true;
    await Promise.resolve(host.save(keptRecord(record))).catch(() => undefined);
  }
  return result;
}

/** Runs whose waiting is over: a wait that is due goes on, a question nobody answered ends. Called by the minute job. */
export async function resumeDueRuns(now = Date.now()): Promise<number> {
  let count = 0;
  for (const [runId, { record, host }] of [...waiting]) {
    const place = record.waiting;
    if (!place) continue;
    if (place.kind === "wait" && place.resumeAt !== undefined && now >= place.resumeAt) {
      const full = fullHost(host);
      if (full.halted()) continue;
      count += 1;
      void resumeWorkflowRun(runId).catch(() => undefined);
    } else if (place.kind === "ask" && place.expiresAt !== undefined && now >= place.expiresAt) {
      count += 1;
      await finishEarly(record, fullHost(host), "failed", "There was no answer in time.");
    }
  }
  return count;
}

/**
 * After a restart: the runs that were waiting wait again, one cut off between two steps goes on, and one cut off in the
 * middle of a change is not repeated: it is told as it is. Returns the ones the owner should read.
 */
export async function restoreWorkflowRuns(
  records: readonly WorkflowRunRecord[],
  options: { host?: WorkflowRunHost } = {},
): Promise<WorkflowRunRecord[]> {
  const cut: WorkflowRunRecord[] = [];
  const host = fullHost(options.host ?? {});
  for (const record of records) {
    if (record.endedAt || live.has(record.runId) || waiting.has(record.runId)) continue;
    if (record.state === "waiting" && record.waiting) {
      park(record, options.host ?? {});
      if (host.halted() && record.waiting.kind === "wait")
        await finishEarly(record, host, "stopped", STOPPED);
      continue;
    }
    if (record.inFlight) {
      const label = record.inFlight.label;
      delete record.inFlight;
      await finishEarly(
        record,
        host,
        "failed",
        `FRIDAY closed while “${label}” was running. Look whether it happened before you run it again.`,
      );
      cut.push(record);
      continue;
    }
    if (!host.halted()) void drive(record, host, {}).catch(() => undefined);
  }
  emit();
  return cut;
}

/** The kept runs, newest first (all, or of one workflow). */
export async function workflowRuns(id = "", limit = 20): Promise<WorkflowRunRecord[]> {
  const answer = await runBridge()?.workflowRuns?.(id, limit);
  if (answer && !answer.ok) throw new Error("The run history could not be read.");
  return (answer?.runs ?? []) as WorkflowRunRecord[];
}
export async function workflowRunRecord(runId: string): Promise<WorkflowRunRecord | null> {
  const parked = waiting.get(runId) ?? live.get(runId);
  if (parked) return parked.record;
  const answer = await runBridge()?.workflowRunRecord?.(runId);
  return answer?.ok && answer.run ? (answer.run as WorkflowRunRecord) : null;
}

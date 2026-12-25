/**
 * FRIDAY · the shape of a workflow
 *
 * What a workflow.json may hold (inputs, triggers, steps), how an older file is read, what the step form draws for each
 * kind, and what is wrong with a draft before anything is saved. Pure and light: pages, the forge and the run engine
 * (workflow-engine.ts) all read this one description. The main process keeps the same fields
 * (electron/workflow-model.cjs) and does the full check against what is installed (electron/workflow-check.cjs).
 */
import type { ToolRisk } from "../capability-trees";
import { templateRefs } from "./workflow-template";

export { templateRefs };

export type WorkflowStepKind =
  | "skill"
  | "tool"
  | "plugin"
  | "agent"
  | "module"
  | "connector"
  | "brain"
  | "branch"
  | "for-each"
  | "wait"
  | "ask"
  | "workflow"
  | "notify"
  | "stop"
  | "note";

export type ConditionOp =
  | "equals"
  | "not-equals"
  | "contains"
  | "not-contains"
  | "greater"
  | "less"
  | "at-least"
  | "at-most"
  | "empty"
  | "not-empty"
  | "yes"
  | "no";

export type Condition =
  { value: unknown; op: ConditionOp; than?: unknown } | { all: Condition[] } | { any: Condition[] };

export type WorkflowInputType =
  "text" | "number" | "yesno" | "choice" | "date" | "time" | "file" | "folder" | "list";

/** One value the owner gives before a run, or in an ask step. */
export type WorkflowInput = {
  name: string;
  label: string;
  type: WorkflowInputType;
  required: boolean;
  default?: unknown;
  options?: string[];
  help?: string;
};

export type WorkflowUndoStep = { ref: string; action?: string; args?: Record<string, unknown> };

export type WorkflowStep = {
  id: string;
  label: string;
  kind: WorkflowStepKind;
  ref: string;
  risk: ToolRisk;
  when?: "always" | "previous-ok" | "previous-failed";
  parallel?: string;
  /** The older spelling of `retry`: how many times a safe step is tried. */
  loopMax?: number;
  onError?: "stop" | "continue";
  approvesSelf?: boolean;
  /** What must be true after the step, in words. A playbook step always has one. */
  postcondition?: string;
  /** How a reversible step is undone, in words. A move always has one. */
  undo?: string;
  /** The toolkit's action, a plugin's command, a module's or a connector's action. */
  action?: string;
  /** Its arguments; templates are filled when it runs. */
  args?: Record<string, unknown>;
  /** Runs only when this holds; for a branch it decides the side, for a waiting check it ends the wait. */
  if?: Condition;
  /** Checked on `{{result.x}}` after the step: when it does not hold, the step failed. */
  expect?: Condition;
  retry?: { times: number; waitSeconds: number };
  timeoutSeconds?: number;
  /** A service that is not connected or a program that is missing skips the step instead of failing it. */
  optional?: boolean;
  undoStep?: WorkflowUndoStep;
  /* brain */
  prompt?: string;
  data?: unknown;
  output?: unknown;
  private?: boolean;
  /* branch, for-each */
  then?: WorkflowStep[];
  else?: WorkflowStep[];
  steps?: WorkflowStep[];
  items?: unknown;
  limit?: number;
  /* wait */
  seconds?: number;
  minutes?: number;
  until?: string;
  check?: WorkflowStep;
  everyMinutes?: number;
  limitMinutes?: number;
  /* ask */
  question?: string;
  fields?: WorkflowInput[];
  expiresMinutes?: number;
  /* run workflow */
  inputs?: Record<string, unknown>;
  /* notify, stop */
  title?: string;
  text?: string;
  level?: "info" | "warn" | "action";
  message?: string;
  as?: "done" | "failed";
  silent?: boolean;
};

export type TriggerKind =
  | "schedule"
  | "file"
  | "download"
  | "app-start"
  | "unlock"
  | "return"
  | "battery"
  | "network"
  | "clipboard"
  | "calendar"
  | "app"
  | "phrase"
  | "workflow";

export type WorkflowTrigger = {
  kind: TriggerKind;
  enabled?: boolean;
  days?: string[];
  minGapMinutes?: number;
  oncePerDay?: boolean;
  when?: string;
  folder?: string;
  pattern?: string;
  quietSeconds?: number;
  batch?: boolean;
  after?: string;
  below?: number;
  on?: string;
  minutes?: number;
  like?: string;
  contains?: string;
  minutesBefore?: number;
  matching?: string;
  say?: string[];
  ref?: string;
};

export type WorkflowRunPolicy = "skip" | "wait" | "restart";
export type WorkflowNotify = "always" | "problems" | "never";

export const STEP_KINDS: readonly WorkflowStepKind[] = [
  "tool",
  "brain",
  "ask",
  "branch",
  "for-each",
  "wait",
  "notify",
  "connector",
  "skill",
  "agent",
  "module",
  "plugin",
  "workflow",
  "stop",
  "note",
];
const KINDS = new Set<string>(STEP_KINDS);
/** These run something installed, so they carry a ref that must exist. */
export const REF_KINDS: ReadonlySet<WorkflowStepKind> = new Set([
  "tool",
  "skill",
  "plugin",
  "agent",
  "module",
  "connector",
  "workflow",
]);
export const TRIGGER_KINDS: readonly TriggerKind[] = [
  "schedule",
  "file",
  "download",
  "app-start",
  "unlock",
  "return",
  "battery",
  "network",
  "clipboard",
  "calendar",
  "app",
  "phrase",
  "workflow",
];
export const INPUT_TYPES: readonly WorkflowInputType[] = [
  "text",
  "number",
  "yesno",
  "choice",
  "date",
  "time",
  "file",
  "folder",
  "list",
];
export const CONDITION_OPS: readonly { op: ConditionOp; label: string; needsValue: boolean }[] = [
  { op: "equals", label: "is", needsValue: true },
  { op: "not-equals", label: "is not", needsValue: true },
  { op: "contains", label: "contains", needsValue: true },
  { op: "not-contains", label: "does not contain", needsValue: true },
  { op: "greater", label: "is more than", needsValue: true },
  { op: "less", label: "is less than", needsValue: true },
  { op: "at-least", label: "is at least", needsValue: true },
  { op: "at-most", label: "is at most", needsValue: true },
  { op: "empty", label: "is empty", needsValue: false },
  { op: "not-empty", label: "is not empty", needsValue: false },
  { op: "yes", label: "is yes", needsValue: false },
  { op: "no", label: "is no", needsValue: false },
];
const OPS = new Set<string>(CONDITION_OPS.map((row) => row.op));

const MAX_STEPS = 200;
const MAX_NESTING = 4;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const ACTION = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 4000): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const amount = (value: unknown, min: number, max: number): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : undefined;
};
/** Plain JSON, or undefined for what is not. */
function plain<T>(value: T): T | undefined {
  try {
    const copy = JSON.stringify(value);
    return copy === undefined ? undefined : (JSON.parse(copy) as T);
  } catch {
    return undefined;
  }
}

/** `tools/x/kit#action` as its two parts. */
export function splitToolRef(ref: string): { id: string; action?: string } {
  const [id = "", action = ""] = String(ref).split("#");
  return action ? { id: id.trim(), action: action.trim() } : { id: id.trim() };
}

export function normalizeCondition(raw: unknown, depth = 0): Condition | undefined {
  if (!isRecord(raw) || depth > 3) return undefined;
  for (const key of ["all", "any"] as const)
    if (Array.isArray(raw[key])) {
      const list = (raw[key] as unknown[])
        .slice(0, 12)
        .map((item) => normalizeCondition(item, depth + 1))
        .filter((item): item is Condition => Boolean(item));
      return list.length ? (key === "all" ? { all: list } : { any: list }) : undefined;
    }
  const op = String(raw["op"] ?? "");
  if (!OPS.has(op) || !("value" in raw)) return undefined;
  const value = plain(raw["value"]) ?? null;
  return raw["than"] === undefined
    ? { value, op: op as ConditionOp }
    : { value, op: op as ConditionOp, than: plain(raw["than"]) ?? null };
}

/** Inputs as they are declared: plain names of an older file, or full rows. */
export function normalizeInputs(raw: unknown): WorkflowInput[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkflowInput[] = [];
  for (const item of raw.slice(0, 20)) {
    const row: Record<string, unknown> = isRecord(item) ? item : { name: item };
    const name = String(row["name"] ?? "").trim();
    if (!NAME.test(name) || out.some((entry) => entry.name === name)) continue;
    const type = INPUT_TYPES.includes(row["type"] as WorkflowInputType)
      ? (row["type"] as WorkflowInputType)
      : "text";
    const options = Array.isArray(row["options"])
      ? row["options"].map((option) => String(option).slice(0, 120)).slice(0, 40)
      : [];
    out.push({
      name,
      label: text(row["label"], 120) || name.replace(/_/g, " "),
      type: type === "choice" && !options.length ? "text" : type,
      required: row["required"] === true,
      ...(row["default"] !== undefined ? { default: plain(row["default"]) } : {}),
      ...(options.length ? { options } : {}),
      ...(text(row["help"], 240) ? { help: text(row["help"], 240) } : {}),
    });
  }
  return out;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const WEEKDAY_KEYS: readonly string[] = DAYS;

/** The triggers of a pack: its `triggers`, and its older one-line `schedule` as one more. */
export function normalizeTriggers(raw: unknown, schedule?: string): WorkflowTrigger[] {
  const out: WorkflowTrigger[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 12) : []) {
    if (!isRecord(item) || !TRIGGER_KINDS.includes(item["kind"] as TriggerKind)) continue;
    const kind = item["kind"] as TriggerKind;
    const trigger: WorkflowTrigger = { kind };
    if (item["enabled"] === false) trigger.enabled = false;
    if (item["oncePerDay"] === true) trigger.oncePerDay = true;
    if (item["batch"] === true) trigger.batch = true;
    const days = Array.isArray(item["days"])
      ? item["days"]
          .map((day) => String(day).toLowerCase().slice(0, 3))
          .filter((day) => DAYS.includes(day))
      : [];
    if (days.length) trigger.days = [...new Set(days)];
    for (const key of [
      "when",
      "folder",
      "pattern",
      "after",
      "on",
      "like",
      "contains",
      "matching",
      "ref",
    ] as const)
      if (text(item[key], 240)) trigger[key] = text(item[key], 240);
    const numbers: [keyof WorkflowTrigger, number, number][] = [
      ["minGapMinutes", 0, 100_000],
      ["quietSeconds", 0, 3600],
      ["below", 1, 100],
      ["minutes", 0, 1440],
      ["minutesBefore", 0, 1440],
    ];
    for (const [key, min, max] of numbers) {
      const value = amount(item[key], min, max);
      if (value !== undefined) (trigger as Record<string, unknown>)[key] = value;
    }
    const say = Array.isArray(item["say"])
      ? item["say"].map((line) => text(line, 120)).filter(Boolean)
      : [];
    if (say.length) trigger.say = say.slice(0, 12);
    out.push(trigger);
  }
  const line = String(schedule ?? "").trim();
  if (
    line &&
    !/^(on demand|manual(ly)?|event|webhook|none|never|by hand)$/i.test(line) &&
    !out.some((trigger) => trigger.kind === "schedule" && trigger.when === line)
  )
    out.unshift({ kind: "schedule", when: line });
  return out;
}

function normalizeStep(item: unknown, index: number, depth: number, prefix: string): WorkflowStep {
  const fallbackId = `${prefix}s${index + 1}`;
  if (typeof item === "string") {
    const label = item.trim() || `step-${index + 1}`;
    return { id: fallbackId, label, kind: "note", ref: label, risk: "safe" };
  }
  const rec = isRecord(item) ? item : {};
  const kind = KINDS.has(String(rec["kind"] ?? "")) ? (rec["kind"] as WorkflowStepKind) : "note";
  const risk: ToolRisk = rec["risk"] === "write" || rec["risk"] === "exec" ? rec["risk"] : "safe";
  const label = String(
    rec["label"] || rec["name"] || rec["ref"] || (kind === "note" ? `step-${index + 1}` : kind),
  ).trim();
  const id = String(rec["id"] || fallbackId).trim() || fallbackId;
  const rawRef = String(
    rec["ref"] || (REF_KINDS.has(kind) || kind === "note" ? rec["id"] || label : kind),
  ).trim();
  const hashed = kind === "tool" || kind === "plugin" || kind === "connector";
  const split = hashed ? splitToolRef(rawRef) : { id: rawRef };
  const step: WorkflowStep = { id, label, kind, ref: split.id, risk };

  const action = String(rec["action"] || split.action || "").trim();
  const actionShape = kind === "tool" ? /^[a-z][a-z0-9_]{0,47}$/ : ACTION;
  if (["tool", "plugin", "module", "connector"].includes(kind) && actionShape.test(action))
    step.action = action;
  if (REF_KINDS.has(kind) && kind !== "workflow" && isRecord(rec["args"])) {
    const args = plain(rec["args"]);
    if (args) step.args = args;
  }

  const when = rec["when"];
  if (when === "previous-ok" || when === "previous-failed" || when === "always") step.when = when;
  if (typeof rec["parallel"] === "string" && rec["parallel"])
    step.parallel = rec["parallel"].slice(0, 40);
  const loopMax = Number(rec["loopMax"]);
  if (Number.isFinite(loopMax) && loopMax > 1) step.loopMax = Math.min(8, Math.floor(loopMax));
  if (rec["onError"] === "continue" || rec["onError"] === "stop") step.onError = rec["onError"];
  if (rec["approvesSelf"] === true) step.approvesSelf = true;
  if (text(rec["postcondition"])) step.postcondition = text(rec["postcondition"], 240);
  if (text(rec["undo"])) step.undo = text(rec["undo"], 240);

  const condition = normalizeCondition(rec["if"]);
  if (condition) step.if = condition;
  const expect = normalizeCondition(rec["expect"]);
  if (expect) step.expect = expect;
  if (isRecord(rec["retry"]))
    step.retry = {
      times: Math.round(amount(rec["retry"]["times"], 1, 5) ?? 1),
      waitSeconds: amount(rec["retry"]["waitSeconds"], 0, 300) ?? 5,
    };
  const timeout = amount(rec["timeoutSeconds"], 1, 6 * 3600);
  if (timeout !== undefined) step.timeoutSeconds = timeout;
  if (rec["optional"] === true) step.optional = true;
  if (isRecord(rec["undoStep"]) && text(rec["undoStep"]["ref"])) {
    const target = splitToolRef(text(rec["undoStep"]["ref"], 240));
    const verb = String(rec["undoStep"]["action"] || target.action || "").trim();
    const args = isRecord(rec["undoStep"]["args"]) ? plain(rec["undoStep"]["args"]) : undefined;
    step.undoStep = {
      ref: target.id,
      ...(ACTION.test(verb) ? { action: verb } : {}),
      ...(args ? { args } : {}),
    };
  }

  const nested = (value: unknown, part: string): WorkflowStep[] =>
    Array.isArray(value) && depth < MAX_NESTING
      ? value
          .slice(0, MAX_STEPS)
          .map((child, childIndex) => normalizeStep(child, childIndex, depth + 1, `${id}-${part}`))
      : [];
  switch (kind) {
    case "brain":
      step.prompt = text(rec["prompt"], 8000) || label;
      if (rec["data"] !== undefined) step.data = plain(rec["data"]);
      if (rec["output"] !== undefined) step.output = plain(rec["output"]);
      if (rec["private"] === true) step.private = true;
      break;
    case "branch":
      step.then = nested(rec["then"], "t");
      step.else = nested(rec["else"], "e");
      break;
    case "for-each":
      step.items = plain(rec["items"]) ?? "";
      step.steps = nested(rec["steps"], "i");
      step.limit = Math.round(amount(rec["limit"], 1, 200) ?? 20);
      break;
    case "wait": {
      const seconds = amount(rec["seconds"], 0, 86_400);
      const minutes = amount(rec["minutes"], 0, 43_200);
      if (seconds !== undefined) step.seconds = seconds;
      if (minutes !== undefined) step.minutes = minutes;
      if (/^\d{1,2}:\d{2}$/.test(text(rec["until"]))) step.until = text(rec["until"]);
      if (isRecord(rec["check"])) {
        step.check = normalizeStep(rec["check"], 0, depth + 1, `${id}-c`);
        step.everyMinutes = amount(rec["everyMinutes"], 1, 1440) ?? 5;
        step.limitMinutes = amount(rec["limitMinutes"], 1, 43_200) ?? 60;
      }
      break;
    }
    case "ask":
      step.question = text(rec["question"], 1000) || label;
      step.fields = normalizeInputs(rec["fields"]);
      step.expiresMinutes = amount(rec["expiresMinutes"], 1, 43_200) ?? 24 * 60;
      break;
    case "workflow":
      if (isRecord(rec["inputs"])) step.inputs = plain(rec["inputs"]) ?? {};
      break;
    case "notify":
      step.title = text(rec["title"], 200) || label;
      step.text = text(rec["text"], 4000);
      step.level = rec["level"] === "warn" || rec["level"] === "action" ? rec["level"] : "info";
      break;
    case "stop":
      step.message = text(rec["message"], 1000) || label;
      step.as = rec["as"] === "failed" ? "failed" : "done";
      if (rec["silent"] === true) step.silent = true;
      break;
    default:
      break;
  }
  return step;
}

export function normalizeWorkflowSteps(raw: unknown): WorkflowStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_STEPS).map((item, index) => normalizeStep(item, index, 0, ""));
}

/** The lists of steps inside one step. */
export function childLists(
  step: WorkflowStep,
): { key: "then" | "else" | "steps"; list: WorkflowStep[] }[] {
  const out: { key: "then" | "else" | "steps"; list: WorkflowStep[] }[] = [];
  if (step.kind === "branch")
    out.push({ key: "then", list: step.then ?? [] }, { key: "else", list: step.else ?? [] });
  if (step.kind === "for-each") out.push({ key: "steps", list: step.steps ?? [] });
  return out;
}

/** Every step, the ones inside a branch, a for each and a waiting check included, in reading order. */
export function flattenSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
  return steps.flatMap((step) => [
    step,
    ...(step.check ? [step.check] : []),
    ...childLists(step).flatMap((part) => flattenSteps(part.list)),
  ]);
}

const RANK: Record<ToolRisk, number> = { safe: 0, write: 1, exec: 2 };
/** The highest tier any step declares. */
export const stepsRisk = (steps: readonly WorkflowStep[]): ToolRisk =>
  flattenSteps(steps).reduce<ToolRisk>(
    (top, step) => (RANK[step.risk] > RANK[top] ? step.risk : top),
    "safe",
  );

/** Steps that do something. A workflow of notes has nothing to run. */
export const workSteps = (steps: readonly WorkflowStep[]): WorkflowStep[] =>
  flattenSteps(steps).filter((step) => step.kind !== "note" && step.kind !== "stop");

/* ------------------------------------------------------------- the form of a step */

export type StepField = {
  key: keyof WorkflowStep;
  label: string;
  type:
    | "text"
    | "long-text"
    | "number"
    | "yesno"
    | "choice"
    | "pick"
    | "args"
    | "condition"
    | "steps"
    | "inputs"
    | "output"
    | "json"
    | "list";
  required?: boolean;
  options?: string[];
  help?: string;
};
export type StepForm = {
  kind: WorkflowStepKind;
  label: string;
  summary: string;
  fields: StepField[];
};

const REF: StepField = { key: "ref", label: "What to use", type: "pick", required: true };
const ACTION_FIELD: StepField = { key: "action", label: "Action", type: "pick", required: true };
const ARGS: StepField = {
  key: "args",
  label: "Details",
  type: "args",
  help: "A value can come from an earlier step, for example {{steps.s1.count}}.",
};

/** What the form shows for each kind; the page draws it and nothing else. */
export const STEP_FORMS: Record<WorkflowStepKind, StepForm> = {
  tool: {
    kind: "tool",
    label: "Use a tool",
    summary: "One action of a toolkit.",
    fields: [REF, ACTION_FIELD, ARGS],
  },
  brain: {
    kind: "brain",
    label: "Think",
    summary: "FRIDAY reads the data and answers. Without a model she lists it as a plain table.",
    fields: [
      { key: "prompt", label: "What to do with it", type: "long-text", required: true },
      { key: "data", label: "What to read", type: "json", help: "For example {{steps.s1}}." },
      { key: "output", label: "What to give back", type: "output" },
      { key: "private", label: "Only a model on this PC", type: "yesno" },
    ],
  },
  ask: {
    kind: "ask",
    label: "Ask me",
    summary: "The run waits for your answer, also after a restart.",
    fields: [
      { key: "question", label: "Question", type: "text", required: true },
      { key: "fields", label: "What to ask for", type: "inputs", help: "None is a yes or no." },
      { key: "expiresMinutes", label: "Give up after (minutes)", type: "number" },
    ],
  },
  branch: {
    kind: "branch",
    label: "If",
    summary: "One way or the other.",
    fields: [
      { key: "if", label: "When", type: "condition", required: true },
      { key: "then", label: "Then", type: "steps" },
      { key: "else", label: "Otherwise", type: "steps" },
    ],
  },
  "for-each": {
    kind: "for-each",
    label: "For each",
    summary: "The same steps for every item of a list. Use {{item}} inside.",
    fields: [
      { key: "items", label: "List", type: "json", required: true },
      { key: "steps", label: "Steps", type: "steps", required: true },
      { key: "limit", label: "At most", type: "number" },
    ],
  },
  wait: {
    kind: "wait",
    label: "Wait",
    summary: "For a time, until a clock time, or until a check holds.",
    fields: [
      { key: "minutes", label: "Minutes", type: "number" },
      { key: "seconds", label: "Seconds", type: "number" },
      { key: "until", label: "Until (HH:MM)", type: "text" },
      { key: "if", label: "Until this holds", type: "condition" },
      { key: "everyMinutes", label: "Look every (minutes)", type: "number" },
      { key: "limitMinutes", label: "Give up after (minutes)", type: "number" },
    ],
  },
  notify: {
    kind: "notify",
    label: "Tell me",
    summary: "A notice in FRIDAY.",
    fields: [
      { key: "title", label: "Title", type: "text", required: true },
      { key: "text", label: "Text", type: "long-text" },
      { key: "level", label: "Kind", type: "choice", options: ["info", "warn", "action"] },
    ],
  },
  connector: {
    kind: "connector",
    label: "Use a connected service",
    summary: "One action of a service you connected.",
    fields: [REF, ACTION_FIELD, ARGS],
  },
  skill: {
    kind: "skill",
    label: "Use a skill",
    summary: "Know-how for one job.",
    fields: [REF, ARGS],
  },
  agent: {
    kind: "agent",
    label: "Give an agent a goal",
    summary: "It plans, works and reports.",
    fields: [REF, ARGS],
  },
  module: {
    kind: "module",
    label: "Use a module",
    summary: "One action of a small app.",
    fields: [REF, { ...ACTION_FIELD, required: false }, ARGS],
  },
  plugin: {
    kind: "plugin",
    label: "Use a plugin command",
    summary: "One command of a plugin that is on.",
    fields: [REF, ACTION_FIELD, ARGS],
  },
  workflow: {
    kind: "workflow",
    label: "Run another workflow",
    summary: "Its result is this step's result.",
    fields: [REF, { key: "inputs", label: "Its inputs", type: "args" }],
  },
  stop: {
    kind: "stop",
    label: "Stop here",
    summary: "Ends the run with a message.",
    fields: [
      { key: "message", label: "Message", type: "text", required: true },
      { key: "as", label: "Counts as", type: "choice", options: ["done", "failed"] },
      { key: "silent", label: "Say nothing", type: "yesno" },
    ],
  },
  note: {
    kind: "note",
    label: "Note",
    summary: "Words for you. It runs nothing.",
    fields: [],
  },
};

/** The fields every kind has, shown under "More". */
export const COMMON_FIELDS: readonly StepField[] = [
  { key: "label", label: "Name", type: "text", required: true },
  { key: "if", label: "Only when", type: "condition" },
  { key: "onError", label: "If it fails", type: "choice", options: ["stop", "continue"] },
  { key: "retry", label: "Try again", type: "json", help: "Only a step that changes nothing." },
  { key: "timeoutSeconds", label: "Give up after (seconds)", type: "number" },
  { key: "optional", label: "Skip when it is not connected or installed", type: "yesno" },
  { key: "expect", label: "It worked when", type: "condition" },
];

/* ------------------------------------------------------------------ editing */

/** `change` applied to the step with this id, wherever it is nested. Null removes it. */
export function mapStep(
  steps: readonly WorkflowStep[],
  id: string,
  change: (step: WorkflowStep) => WorkflowStep | WorkflowStep[] | null,
): WorkflowStep[] {
  return steps.flatMap((step) => {
    if (step.id === id) {
      const next = change(step);
      return next === null ? [] : Array.isArray(next) ? next : [next];
    }
    const lists = childLists(step);
    if (!lists.length) return [step];
    const copy = { ...step };
    for (const part of lists) copy[part.key] = mapStep(part.list, id, change);
    return [copy];
  });
}
export const updateStep = (
  steps: readonly WorkflowStep[],
  id: string,
  patch: Partial<WorkflowStep>,
): WorkflowStep[] => mapStep(steps, id, (step) => ({ ...step, ...patch }));
export const removeStep = (steps: readonly WorkflowStep[], id: string): WorkflowStep[] =>
  mapStep(steps, id, () => null);

/** An id no step has yet. */
export function freeStepId(steps: readonly WorkflowStep[], base = "s"): string {
  const used = new Set(flattenSteps(steps).map((step) => step.id));
  let number = used.size + 1;
  while (used.has(`${base}${number}`)) number += 1;
  return `${base}${number}`;
}

/** Puts a step after `afterId`, at the end of a nested list (`into`), or at the end. */
export function insertStep(
  steps: readonly WorkflowStep[],
  step: WorkflowStep,
  place: { afterId?: string; into?: { id: string; list: "then" | "else" | "steps" } } = {},
): WorkflowStep[] {
  if (place.into) {
    const { id, list } = place.into;
    return mapStep(steps, id, (parent) => ({ ...parent, [list]: [...(parent[list] ?? []), step] }));
  }
  if (place.afterId) return mapStep(steps, place.afterId, (before) => [before, step]);
  return [...steps, step];
}

/** Moves a step up or down inside its own list. */
export function moveStep(steps: readonly WorkflowStep[], id: string, by: -1 | 1): WorkflowStep[] {
  const at = steps.findIndex((step) => step.id === id);
  if (at >= 0) {
    const to = at + by;
    if (to < 0 || to >= steps.length) return [...steps];
    const next = [...steps];
    [next[at], next[to]] = [next[to]!, next[at]!];
    return next;
  }
  return steps.map((step) => {
    const lists = childLists(step);
    if (!lists.length) return step;
    const copy = { ...step };
    for (const part of lists) copy[part.key] = moveStep(part.list, id, by);
    return copy;
  });
}

/* ------------------------------------------------------------------- checks */

export type StepProblem = { id: string; label: string; problem: string };

const hasText = (value: unknown) =>
  value !== undefined && value !== null && String(value).trim() !== "";

/**
 * What is wrong with the steps by themselves: a missing field, two steps with one id, and a template that names an
 * input or step that is not there yet. What is installed is checked by the main process (`checkWorkflow`).
 */
export function checkSteps(
  steps: readonly WorkflowStep[],
  options: { inputs?: readonly WorkflowInput[] } = {},
): StepProblem[] {
  const out: StepProblem[] = [];
  const inputs = new Set((options.inputs ?? []).map((input) => input.name));
  const everyId = new Set(flattenSteps(steps).map((step) => step.id));
  const seen = new Set<string>();

  const visit = (list: readonly WorkflowStep[], before: Set<string>, loop: boolean) => {
    const known = new Set(before);
    for (const step of list) {
      const say = (problem: string) => out.push({ id: step.id, label: step.label, problem });
      if (seen.has(step.id)) say(`Two steps are called "${step.id}".`);
      seen.add(step.id);
      for (const field of STEP_FORMS[step.kind].fields) {
        if (!field.required) continue;
        const value = step[field.key];
        if (field.type === "steps") {
          if (!Array.isArray(value) || !value.length) say(`"${field.label}" has no step.`);
        } else if (field.type !== "condition" && field.key !== "action" && !hasText(value))
          say(`"${field.label}" is empty.`);
      }
      if (step.kind === "branch" && !step.if) say("The condition is missing.");
      if (
        step.kind === "wait" &&
        !step.seconds &&
        !step.minutes &&
        !step.until &&
        !(step.check && step.if)
      )
        say("It does not say how long to wait.");
      if (step.retry && step.risk !== "safe")
        say("Only a step that changes nothing is tried again.");
      const own = {
        ...step,
        then: undefined,
        else: undefined,
        steps: undefined,
        check: undefined,
      };
      for (const ref of templateRefs(own)) {
        if (ref.root === "input" && ref.name && !inputs.has(ref.name))
          say(`{{input.${ref.name}}} is not an input of this workflow.`);
        else if (ref.root === "steps" && ref.name && !known.has(ref.name))
          say(
            everyId.has(ref.name)
              ? `{{steps.${ref.name}}} runs after this step.`
              : `There is no step "${ref.name}".`,
          );
        else if (ref.root === "last" && ref.name && !everyId.has(ref.name))
          say(`There is no step "${ref.name}".`);
        else if ((ref.root === "item" || ref.root === "index") && !loop)
          say(`{{${ref.root}}} only works inside a For each.`);
        else if (!ref.known) say(`{{${ref.text}}} is not something FRIDAY can fill.`);
      }
      if (step.check) visit([step.check], known, loop);
      for (const part of childLists(step)) {
        visit(part.list, known, loop || step.kind === "for-each");
        if (step.kind === "branch")
          for (const child of flattenSteps(part.list)) known.add(child.id);
      }
      known.add(step.id);
    }
  };
  visit(steps, new Set(), false);
  return out;
}

/** One line per kind, for the model that writes a workflow. */
export function workflowForgeGuide(): string {
  return [
    'A step is {"id","label","kind",...}. Kinds and their fields:',
    ...STEP_KINDS.filter((kind) => kind !== "note").map((kind) => {
      const form = STEP_FORMS[kind];
      return `- ${kind}: ${form.fields.map((field) => `${String(field.key)}${field.required ? "" : "?"}`).join(", ")}. ${form.summary}`;
    }),
    'Any step may have "if", "onError":"continue", "optional":true (a service that may not be connected), "retry":{"times":2,"waitSeconds":10} (safe steps only).',
    `A condition is {"value":"{{steps.s1.count}}","op":"greater","than":0}; op is one of ${CONDITION_OPS.map((row) => row.op).join(", ")}.`,
    'Templates: {{input.name}}, {{steps.s1.path}}, {{item}} and {{index}} inside for-each, {{trigger.file}}, {{now.date}}, {{last.s1.text}} (the same step in the last run), and {{a || "fallback"}}.',
    'inputs: [{"name","label","type":"text|number|yesno|choice|date|time|file|folder|list","required","default"}].',
    'triggers: [{"kind":"schedule","when":"daily 9am"}], or kind file {folder,pattern}, download {pattern}, app-start, unlock {after}, return, battery {below}, network {on}, clipboard {like}, calendar {minutesBefore}, phrase {say:[...]}, workflow {ref,on}.',
    "Never use a note step for work: a note runs nothing.",
  ].join("\n");
}

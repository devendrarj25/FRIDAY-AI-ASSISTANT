/**
 * FRIDAY · what a workflow.json holds, as the main process reads it.
 *
 * The one reader of steps, inputs and triggers for the listing, an install, an import and the check. It keeps every
 * field the run engine knows (src/lib/friday/brain/workflow-model.ts), also inside a branch, a for each and a waiting
 * check, as plain JSON, and drops everything else. Whether a step is right is the check's question (workflows.cjs).
 */
"use strict";

const STEP_KINDS = Object.freeze([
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
]);
const TRIGGER_KINDS = Object.freeze([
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
]);
const REF_KINDS = new Set(["tool", "skill", "plugin", "agent", "module", "connector", "workflow"]);
const TIERS = ["safe", "write", "exec"];
const MAX_STEPS = 200;
const MAX_NESTING = 4;
const MAX_STEP_BYTES = 200_000;

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const higher = (a, b) => (TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b);
/** Plain JSON without prototype keys, or undefined. */
function plain(value) {
  try {
    const text = JSON.stringify(value, (key, item) =>
      key === "__proto__" || key === "constructor" || key === "prototype" ? undefined : item,
    );
    return text === undefined || text.length > MAX_STEP_BYTES ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Text fields of a step and how long each may be. */
const TEXTS = {
  when: 40,
  parallel: 40,
  onError: 20,
  postcondition: 240,
  undo: 240,
  action: 80,
  until: 20,
  question: 1000,
  title: 200,
  text: 4000,
  prompt: 8000,
  message: 1000,
  as: 20,
  level: 20,
};
const NUMBERS = [
  "loopMax",
  "timeoutSeconds",
  "limit",
  "seconds",
  "minutes",
  "everyMinutes",
  "limitMinutes",
  "expiresMinutes",
];
const FLAGS = ["approvesSelf", "optional", "private", "silent"];
const VALUES = [
  "args",
  "if",
  "expect",
  "retry",
  "undoStep",
  "data",
  "output",
  "items",
  "fields",
  "inputs",
];
const LISTS = ["then", "else", "steps"];

function packStep(item, index, depth, prefix) {
  const fallback = `${prefix}s${index + 1}`;
  if (typeof item === "string") {
    const label = item.trim() || `step-${index + 1}`;
    return { id: fallback, label, kind: "note", ref: label, risk: "safe" };
  }
  const rec = isRecord(item) ? item : {};
  const kind = String(rec.kind || "note");
  const label = String(
    rec.label ||
      rec.name ||
      rec.ref ||
      (STEP_KINDS.includes(kind) && kind !== "note" ? kind : `step-${index + 1}`),
  );
  const id = String(rec.id || fallback);
  const step = {
    id,
    label,
    kind,
    ref: String(
      rec.ref ||
        (REF_KINDS.has(kind) || !STEP_KINDS.includes(kind) || kind === "note"
          ? rec.id || label
          : kind),
    ),
    risk: TIERS.includes(rec.risk) ? rec.risk : "safe",
  };
  for (const [key, max] of Object.entries(TEXTS))
    if (typeof rec[key] === "string" && rec[key].trim()) step[key] = rec[key].trim().slice(0, max);
  for (const key of NUMBERS) {
    const number = Number(rec[key]);
    if (rec[key] !== undefined && rec[key] !== null && rec[key] !== "" && Number.isFinite(number))
      step[key] = number;
  }
  if (step.loopMax !== undefined) {
    if (step.loopMax > 1) step.loopMax = Math.min(8, Math.floor(step.loopMax));
    else delete step.loopMax;
  }
  for (const key of FLAGS) if (rec[key] === true) step[key] = true;
  for (const key of VALUES) {
    if (rec[key] === undefined) continue;
    if (key === "args" && !isRecord(rec[key])) continue;
    const value = plain(rec[key]);
    if (value !== undefined) step[key] = value;
  }
  if (depth < MAX_NESTING) {
    for (const key of LISTS)
      if (Array.isArray(rec[key]))
        step[key] = rec[key]
          .slice(0, MAX_STEPS)
          .map((child, childIndex) => packStep(child, childIndex, depth + 1, `${id}-${key[0]}`));
    if (isRecord(rec.check)) step.check = packStep(rec.check, 0, depth + 1, `${id}-c`);
  }
  // A step that holds steps is as strong as the strongest of them.
  for (const child of children(step)) step.risk = higher(step.risk, child.risk);
  return step;
}

/** The steps directly inside one step. */
const children = (step) => [
  ...(isRecord(step.check) ? [step.check] : []),
  ...LISTS.flatMap((key) => (Array.isArray(step[key]) ? step[key] : [])),
];
/** Every step, nested ones included. */
const flatten = (steps) =>
  (Array.isArray(steps) ? steps : []).flatMap((step) => [step, ...flatten(children(step))]);

const listOf = (manifest, key) => {
  if (Array.isArray(manifest?.[key])) return manifest[key];
  return Array.isArray(manifest?.manifest?.[key]) ? manifest.manifest[key] : [];
};

/** The steps of a manifest, or of `{ steps }`. */
const packSteps = (manifest) =>
  listOf(manifest, "steps")
    .slice(0, MAX_STEPS)
    .map((item, index) => packStep(item, index, 0, ""));

/** `change(step)` on every step, the nested ones first. */
function mapSteps(steps, change) {
  return (Array.isArray(steps) ? steps : []).map((step) => {
    if (!isRecord(step)) return step;
    const copy = { ...step };
    for (const key of LISTS) if (Array.isArray(copy[key])) copy[key] = mapSteps(copy[key], change);
    if (isRecord(copy.check)) copy.check = mapSteps([copy.check], change)[0];
    const next = change(copy) ?? copy;
    const inner = children(next).reduce(
      (top, child) => higher(top, child.risk || "safe"),
      next.risk || "safe",
    );
    return inner === next.risk ? next : { ...next, risk: inner };
  });
}

/** The highest tier of all steps. */
const stepsRisk = (steps) =>
  flatten(steps).reduce(
    (top, step) => higher(top, TIERS.includes(step.risk) ? step.risk : "exec"),
    "safe",
  );

const words = (value, max = 40) =>
  (Array.isArray(value) ? value : isRecord(value) ? Object.keys(value) : [])
    .map((item) => String(item).trim())
    .filter(Boolean)
    .slice(0, max);

/** An input as it is declared: a plain name of an older file, or a full row. */
function inputSpecs(manifest) {
  const seen = new Set();
  return listOf(manifest, "inputs")
    .slice(0, 20)
    .map((item) => (isRecord(item) ? plain(item) : { name: String(item).trim() }))
    .filter((item) => {
      if (!item || typeof item.name !== "string" || !item.name || seen.has(item.name)) return false;
      seen.add(item.name);
      return true;
    });
}

const packTriggers = (manifest) =>
  listOf(manifest, "triggers")
    .slice(0, 12)
    .filter((item) => isRecord(item) && TRIGGER_KINDS.includes(item.kind))
    .map(plain)
    .filter(Boolean);

function packSchedule(manifest) {
  for (const from of [manifest, manifest?.manifest])
    for (const key of ["schedule", "trigger"])
      if (typeof from?.[key] === "string" && from[key].trim()) return from[key].trim();
  return "";
}

/** Everything the listing shows and an install writes about a workflow beside what every pack has. */
function workflowFields(manifest) {
  const triggers = packTriggers(manifest);
  const onFail = listOf(manifest, "onFail")
    .slice(0, 20)
    .map((item, index) => packStep(item, index, 0, "f-"));
  const specs = inputSpecs(manifest);
  const pick = (key, allowed) =>
    allowed.includes(manifest?.[key]) ? { [key]: manifest[key] } : {};
  return {
    steps: packSteps(manifest),
    schedule: packSchedule(manifest),
    inputs: specs.map((item) => item.name),
    ...(specs.length ? { inputSpecs: specs } : {}),
    ...(triggers.length ? { triggers } : {}),
    ...(onFail.length ? { onFail } : {}),
    ...pick("ifRunning", ["skip", "wait", "restart"]),
    ...pick("notify", ["always", "problems", "never"]),
    phrases: words(manifest?.phrases),
    aliases: words(manifest?.aliases),
  };
}

module.exports = {
  STEP_KINDS,
  TRIGGER_KINDS,
  REF_KINDS,
  packSteps,
  packSchedule,
  packTriggers,
  inputSpecs,
  workflowFields,
  flatten,
  mapSteps,
  children,
  stepsRisk,
  higher,
};

/**
 * FRIDAY · the tool steps of a workflow
 *
 * A tool step names a toolkit (`ref`), one of its actions (`action`) and its arguments (`args`). An older step names
 * only the tool: a legacy id leads to its action, and a toolkit with several actions is read by the step's label.
 * Arguments the step does not give are read from the owner's words and the step before with the router's own
 * `argsFor`, then everything is checked against the action's schema. Nothing runs here; workflow-forge.ts runs it.
 *
 * In `args`, `{{file}}` is a file the owner named, `{{prompt}}` his words, `{{previous}}` what the step before answered
 * and `{{steps.s1.paths.0}}` one value of a named step; workflow-template.ts reads and fills them.
 */
import { maxRisk, type ToolParamsSchema, type ToolRisk } from "../capability-trees";
import type { ToolPackManifest } from "./tool-forge";
import { splitToolRef } from "./workflow-model";
import { fillTemplate, given, hasTemplate, type TemplateContext } from "./workflow-template";
import {
  actionEntries,
  argsFor,
  candidateTools,
  extractArgs,
  extrasOf,
  MIN_SCORE,
  scoreEntry,
  validateArgs,
  type ActionEntry,
  type ToolRun,
} from "./tool-router";

export { fenceToolOutput, WITHHELD_OUTPUT } from "./tool-router";

export type ToolStep = {
  label: string;
  ref: string;
  risk: ToolRisk;
  action?: string;
  args?: Record<string, unknown>;
};

const TYPE_WORDS: Record<string, string> = {
  string: "text",
  integer: "whole number",
  number: "number",
  boolean: "true/false",
  array: "list",
  object: "object",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** An action's params on one line: `path: text, depth?: whole number 1-6, sort?: name|size`. */
export function paramsForm(params: ToolParamsSchema | null | undefined): string {
  const required = new Set(params?.required ?? []);
  return Object.entries(params?.properties ?? {})
    .map(([name, schema]) => {
      const kind = Array.isArray(schema.enum)
        ? schema.enum.map(String).join("|")
        : (TYPE_WORDS[schema.type ?? ""] ?? "value");
      const range =
        schema.minimum !== undefined && schema.maximum !== undefined
          ? ` ${schema.minimum}-${schema.maximum}`
          : "";
      return `${name}${required.has(name) ? "" : "?"}: ${kind}${range}`;
    })
    .join(", ");
}

const spoken = (name: string) => name.replace(/_/g, " ");

export const toolStepName = (entry: ActionEntry): string =>
  entry.action && entry.action.name !== "run"
    ? `${entry.tool.name} · ${spoken(entry.action.name)}`
    : entry.tool.name;

/** The action a step means, or why there is none. */
export function resolveToolStep(
  step: ToolStep,
  tools: ToolPackManifest[],
): { entry: ActionEntry } | { error: string } {
  const named = splitToolRef(step.ref);
  const wanted = step.action || named.action;
  const tool = tools.find((item) => item.id === named.id);
  if (!tool) {
    for (const owner of tools) {
      const entry = actionEntries(owner).find((item) => item.alias === named.id);
      if (entry && (!wanted || wanted === entry.action?.name)) return { entry };
    }
    return { error: `The tool ${named.id || "of this step"} is not installed.` };
  }
  const entries = actionEntries(tool).filter((entry) => !entry.alias);
  const pick = (names: ActionEntry[]) =>
    `Pick one of: ${names
      .slice(0, 12)
      .map((entry) => entry.action?.name)
      .join(", ")}.`;
  if (wanted) {
    const entry = entries.find((item) => item.action?.name === wanted);
    if (entry) return { entry };
    if (!tool.actions?.length) return { entry: entries[0]! };
    return { error: `${tool.name} has no action "${wanted}". ${pick(entries)}` };
  }
  if (entries.length === 1) return { entry: entries[0]! };
  // An older step names only the toolkit: its label says which action.
  const best = entries
    .map((entry) => ({ entry, score: scoreEntry(`${step.label} ${tool.name}`, entry) }))
    .sort((a, b) => b.score - a.score)[0];
  if (best && best.score >= MIN_SCORE) return { entry: best.entry };
  return { error: `This step names ${tool.name} but no action. ${pick(entries)}` };
}

/** The tier a step runs at: its own, or its action's when that is higher. */
export const stepRisk = (step: ToolStep, entry: ActionEntry): ToolRisk =>
  maxRisk(step.risk, entry.action?.effectiveRisk ?? entry.tool.risk);

/**
 * What is wrong with a step as it is written: a tool or action that is not there, an argument the action does not
 * take, or a value its schema refuses. `missing` are the required ones it leaves to the owner's words.
 */
export function checkToolStep(
  step: ToolStep,
  tools: ToolPackManifest[],
): { problems: string[]; missing: string[]; risk: ToolRisk; entry?: ActionEntry } {
  const found = resolveToolStep(step, tools);
  if ("error" in found) return { problems: [found.error], missing: [], risk: step.risk };
  const { entry } = found;
  const params = entry.action?.params;
  const properties = params?.properties ?? {};
  const args = step.args ?? {};
  const problems: string[] = [];
  const fixed: Record<string, unknown> = { ...(entry.preset ?? {}) };
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) {
      if (params?.additionalProperties === false)
        problems.push(
          `${name} is not an argument of ${toolStepName(entry)} (${paramsForm(params) || "it takes none"})`,
        );
    } else if (!hasTemplate(value)) fixed[name] = value;
  }
  const checked = validateArgs(params, fixed);
  problems.push(...checked.errors);
  return {
    problems,
    missing: checked.missing.filter((name) => !(name in args)),
    // What is written down is the declared tier: the effective one also knows this moment (a kernel that has not
    // answered reads as exec), and the runner reads it again each time.
    risk: maxRisk(step.risk, entry.action?.risk ?? entry.tool.risk),
    entry,
  };
}

/** The step before, as a placeholder and the router read it. */
export type PreviousStep = {
  ref: string;
  label: string;
  ok: boolean;
  detail: string;
  value?: unknown;
};

/** The file the owner names: in quotes (it may hold spaces), with its folder, or as the router reads a plain name. */
export function namedFile(prompt: string): unknown {
  const quoted = /["“']([^"“”'\n]{1,300}\.[A-Za-z0-9]{1,8})["”']/.exec(prompt);
  if (quoted) return quoted[1];
  const inFolder =
    /(?:^|\s)([^\s"'<>|?*:]+[\\/][^\s"'<>|?*:]+\.[A-Za-z0-9]{1,8})(?=$|[\s,;!?।])/.exec(prompt);
  if (inFolder) return inFolder[1];
  return extractArgs(prompt, {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  })["path"];
}

export type ToolStepCall =
  | { ok: true; id: string; input: Record<string, unknown> }
  /** `idle`: the step has nothing to work on (the step before found no file), which is not a failure. */
  | { ok: false; idle: boolean; detail: string; empty?: string[] };

/** The call a step makes now: its own arguments, then what the owner's words and the step before give. */
export function planToolCall(
  step: ToolStep,
  entry: ActionEntry,
  context: {
    prompt: string;
    previous?: PreviousStep | undefined;
    /** The other values of the run: its inputs, named steps, trigger and loop item. */
    values?: TemplateContext;
  },
): ToolStepCall {
  const { prompt, previous } = context;
  const values: TemplateContext = {
    ...context.values,
    prompt,
    file: () => namedFile(prompt),
    previous: previous?.ok ? previous.value : undefined,
  };
  const { tool, action } = entry;
  const params = action?.params;
  const own: Record<string, unknown> = {};
  const empty: string[] = [];
  for (const [name, value] of Object.entries(step.args ?? {})) {
    const filled = fillTemplate(value, values, params?.properties?.[name]);
    if (filled === undefined) empty.push(name);
    else own[name] = filled;
  }
  // An old single-purpose tool has no schema: it reads the words itself.
  if (!action) return { ok: true, id: tool.id, input: { prompt: prompt || step.label, ...own } };

  const before: ToolRun[] =
    previous?.ok && given(previous.value)
      ? [
          {
            id: previous.ref,
            name: previous.label,
            ok: true,
            detail: previous.detail,
            value: previous.value,
          },
        ]
      : [];
  const read = {
    ...argsFor(entry, prompt, before, { strict: true }).args,
    ...argsFor(entry, step.label, [], { strict: true }).args,
  };
  const required = new Set(params?.required ?? []);
  const merged: Record<string, unknown> = { ...(entry.preset ?? {}) };
  for (const [name, value] of Object.entries(read))
    // A step with arguments of its own gets only what it must have; the rest was left out on purpose.
    if (!step.args || (required.has(name) && !empty.includes(name))) merged[name] = value;
  Object.assign(merged, own);
  const checked = validateArgs(params, merged);
  if (empty.length)
    return {
      ok: false,
      idle: true,
      empty,
      detail: `skipped — nothing to use as ${empty.join(", ")}: no step before gave one and the request names none`,
    };
  if (!checked.ok)
    return {
      ok: false,
      idle: false,
      detail: `not run: ${[
        ...(checked.missing.length ? [`it needs ${checked.missing.join(", ")}`] : []),
        ...checked.errors,
      ].join("; ")}. ${toolStepName(entry)} takes ${paramsForm(params) || "no arguments"}.`,
    };
  return {
    ok: true,
    id: tool.id,
    input: {
      action: action.name,
      // A tool without a strict schema reads the request itself, as in the chat.
      ...(params?.additionalProperties === false ? {} : { prompt: prompt || step.label }),
      ...checked.args,
    },
  };
}

/** Its output is for the owner's own screen: it never becomes part of a prompt, a summary or a log. */
export const stepWithheld = (entry: ActionEntry): boolean =>
  Boolean(entry.action?.sensitive) || extrasOf(entry.action).private === true;

/** The enabled actions a goal may need, one per line with their arguments, for the workflow writer. */
export function toolCatalogLines(goal: string, tools: ToolPackManifest[], limit = 40): string[] {
  const near = candidateTools(goal, tools);
  // Reading and finding files is part of most workflows, so Files is always on the list.
  const files = tools.find((tool) => tool.id === "tools/filesystem/files");
  const listed = files && !near.includes(files) ? [...near, files] : near;
  return listed
    .flatMap((tool) =>
      actionEntries(tool)
        .filter((entry) => !entry.alias && entry.action?.enabled && !entry.action.sensitive)
        .map(
          (entry) =>
            `${tool.id} · ${entry.action!.name} (${paramsForm(entry.action!.params)}) [${entry.action!.risk}] ${entry.action!.summary}`,
        ),
    )
    .slice(0, limit);
}

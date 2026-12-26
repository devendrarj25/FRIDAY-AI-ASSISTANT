/**
 * FRIDAY · workflow forge and pack runner
 *
 * Writing a workflow is the one forge of every kind (tool-forge.ts, tool-forge-packs.ts); this file keeps the page's
 * own names for it and saves the workflow the owner drew.
 *
 * A written workflow runs by itself only after the owner switches it on.
 * Running one is workflow-engine.ts, loaded when it runs; its shape is workflow-model.ts.
 */

import { governance, type GovAction, type GovItem } from "../self/governance";
import { learning } from "../self/learning-engine";
import { isDesktopApp } from "../desktop";
import { listCapabilities } from "../capability-trees";
import {
  DESKTOP_ONLY,
  checkCapabilityDraft,
  forgeNamed,
  forgeRunsOf,
  listToolPacks,
  toolBridge,
  writeToolPack,
  type CapabilityDraftCheck,
  type ToolForgeOptions,
  type ToolForgeRun,
  type ToolPackManifest,
  type ToolWriteOptions,
  type ToolWriteResult,
} from "./tool-forge";
import { listConnectors } from "../connectors";
import type { RunWorkflowOptions, WorkflowRunResult } from "./workflow-engine";
import {
  checkSteps,
  childLists,
  flattenSteps,
  normalizeInputs,
  normalizeTriggers,
  normalizeWorkflowSteps,
  splitToolRef,
  stepsRisk,
  type WorkflowInput,
  type WorkflowNotify,
  type WorkflowRunPolicy,
  type WorkflowStep,
  type WorkflowStepKind,
  type WorkflowTrigger,
} from "./workflow-model";

export { normalizeWorkflowSteps, splitToolRef };
export type { WorkflowStep, WorkflowStepKind };
export type { WorkflowRunHost, WorkflowRunResult, WorkflowStepResult } from "./workflow-engine";

export type WorkflowForgeRun = ToolForgeRun & { workflowId: string | null };

export type WorkflowPackWrite = {
  tree: "workflows";
  segment: string;
  slug: string;
  id: string;
  name: string;
  description: string;
  category: string;
  version: string;
  author: string;
  permissions: string[];
  risk: "safe" | "write" | "exec";
  schedule: string;
  steps: WorkflowStep[];
  enabled: false;
} & WorkflowExtras;

export type WorkflowInstallResult = ToolWriteResult;

/** What a workflow says about itself beside its steps. */
export type WorkflowExtras = {
  inputs?: WorkflowInput[];
  triggers?: WorkflowTrigger[];
  ifRunning?: WorkflowRunPolicy;
  notify?: WorkflowNotify;
  /** The steps for a run that went wrong. */
  onFail?: WorkflowStep[];
  summary?: string;
  phrases?: string[];
  keywords?: string[];
  aliases?: string[];
};

export type WorkflowPackManifest = {
  id: string;
  name: string;
  description: string;
  category: string;
  schedule: string;
  steps: WorkflowStep[];
  risk: "safe" | "write" | "exec";
  enabled: boolean;
  origin?: "app" | "workspace";
  /** FRIDAY advises to turn it on first. */
  recommended?: boolean;
} & WorkflowExtras;

export type WorkflowSaveHost = {
  installPack: (
    pack: WorkflowPackWrite,
    options?: ToolWriteOptions,
  ) => Promise<WorkflowInstallResult>;
  sandboxVerify: (pack: WorkflowPackWrite) => Promise<CapabilityDraftCheck>;
  submit?: (action: GovAction) => Promise<GovItem>;
  /** The tool catalogue the steps are checked against. */
  listTools?: () => Promise<ToolPackManifest[]>;
};

export const BLANK_WORKFLOW_STEPS: WorkflowStep[] = [
  {
    id: "inspect",
    label: "Inspect local filenames",
    kind: "note",
    ref: "inspect",
    risk: "safe",
  },
  {
    id: "summarise",
    label: "Summarise findings locally",
    kind: "note",
    ref: "summarise",
    risk: "safe",
  },
  {
    id: "record",
    label: "Keep the plan in a local note — no publish",
    kind: "note",
    ref: "record",
    risk: "safe",
  },
];

export type WorkflowStepCatalogEntry = {
  kind: WorkflowStepKind;
  id: string;
  name: string;
  risk: "safe" | "write" | "exec";
  /** Tools: `id` is `toolkit#action`, and this is the action. */
  action?: string;
  /** Tools: the action's arguments on one line (`path: text, depth?: whole number 1-6`). */
  form?: string;
};

const TREE_KIND: Partial<Record<string, WorkflowStepKind>> = {
  skills: "skill",
  tools: "tool",
  agents: "agent",
  modules: "module",
  plugins: "plugin",
  workflows: "workflow",
};

export const workflowForgeAvailable = (): boolean =>
  Boolean(isDesktopApp() && toolBridge()?.writeToolPack && toolBridge()?.verifyToolPack);

function slug(goal: string): string {
  return (
    goal
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .split("-")
      .slice(0, 5)
      .join("-") || `workflow-${Date.now().toString(36)}`
  );
}

function slugId(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      // A name that ends with a full stop is no folder name on Windows.
      .replace(/^[-.]+|[-.]+$/g, "") || slug(value)
  );
}

/**
 * How a tool step finds its action and arguments, and the router's scoring behind it: loaded when a workflow with
 * tools is run, written, saved or edited, not with the first bundle.
 */
const stepTools = () => import("./workflow-tools");

const DELETE_STEP = /\b(delete|rmdir|unlink|rm|del)\b|\bremove\s+(the\s+|a\s+)?file\b/i;
const SEND_STEP = /\b(send|submit)\b/i;

function isSend(step: WorkflowStep): boolean {
  if (/\bdo not send\b/i.test(step.label)) return false;
  return SEND_STEP.test(step.label);
}

/** A daily playbook may move and draft. It does not delete, and it does not send by itself. */
export function checkPlaybook(steps: WorkflowStep[]): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!steps.length) reasons.push("empty");
  for (const step of steps) {
    const blob = `${step.label} ${step.ref} ${step.postcondition || ""} ${step.undo || ""}`;
    if (!step.postcondition) reasons.push(`${step.id}:postcondition`);
    if (DELETE_STEP.test(blob)) reasons.push(`${step.id}:delete`);
    if (/\bmove\b/i.test(step.label) && !step.undo) reasons.push(`${step.id}:undo`);
    if (isSend(step) && (step.risk !== "write" || step.approvesSelf === true)) {
      reasons.push(`${step.id}:approval`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

export type PlaybookDial = "strict" | "balanced" | "trusted" | "full";

/**
 * Full may run a move. A send still waits. A delete is refused at every dial.
 * Stop everything refuses the step.
 */
export function playbookMayRun(
  step: WorkflowStep,
  level: PlaybookDial,
  halted: boolean,
): "run" | "ask" | "refuse" {
  if (halted) return "refuse";
  if (!checkPlaybook([step]).ok) return "refuse";
  if (isSend(step)) return "ask";
  if (level === "full") return "run";
  if (step.risk === "safe" && level !== "strict") return "run";
  return "ask";
}

/**
 * The steps with each tool step's tier raised to its action's own, and what is wrong with them. An action that changes
 * things is never written down as safe, whatever the draft says. Without a catalogue nothing can be checked.
 */
export async function checkedSteps(
  steps: WorkflowStep[],
  tools: ToolPackManifest[],
  extras: WorkflowExtras = {},
): Promise<{ steps: WorkflowStep[]; problems: string[]; unknown: string[] }> {
  const problems = checkSteps(steps, { inputs: extras.inputs ?? [] }).map(
    (row) => `${row.label}: ${row.problem}`,
  );
  const unknown: string[] = [];
  if (!tools.length || !flattenSteps(steps).some((step) => step.kind === "tool"))
    return { steps, problems, unknown };
  const { checkToolStep } = await stepTools();
  const check = (list: WorkflowStep[], before = ""): WorkflowStep[] =>
    list.map((step, index) => {
      const place = `${before}${index + 1}`;
      const next = { ...step };
      if (step.kind === "tool") {
        const result = checkToolStep(step, tools);
        (result.entry ? problems : unknown).push(
          ...result.problems.map((why) => `Step ${place} (${step.label}): ${why}`),
        );
        next.risk = result.risk;
      }
      for (const part of childLists(step)) next[part.key] = check(part.list, `${place}.`);
      if (step.check) next.check = check([step.check], `${place}.`)[0]!;
      return next;
    });
  return { steps: check(steps), problems, unknown };
}

/** Saving a workflow the owner drew: the writer, the question, and the catalogue its steps are checked against. */
export type WorkflowSaveOptions = {
  onProgress?: (run: WorkflowForgeRun) => void;
  host?: Partial<WorkflowSaveHost>;
};

export type WorkflowForgeOptions = Omit<ToolForgeOptions, "onProgress"> & {
  onProgress?: (run: WorkflowForgeRun) => void;
};

function failLearn(run: WorkflowForgeRun, goal: string, detail: string) {
  learning.evaluate({
    taskId: run.id,
    kind: "workflow-forge",
    title: goal,
    success: false,
    verified: false,
    ms: 0,
    detail,
  });
}

/** Writes a new workflow through the one forge of every kind (tool-forge.ts, tool-forge-packs.ts). */
export const forgeWorkflow = (
  goal: string,
  options: WorkflowForgeOptions = {},
): Promise<WorkflowForgeRun> => forgeNamed("workflows", "workflowId", goal, options);

/** The workflows that were written, or are being written, since FRIDAY started. */
export const recentWorkflowGapDrafts = (limit = 10): ToolForgeRun[] =>
  forgeRunsOf("workflows").slice(0, Math.max(1, limit));

/** Inputs, triggers, words and the rest, from a listed item, a manifest or a draft. */
export function workflowExtras(raw: Record<string, unknown>): WorkflowExtras {
  const words = (value: unknown) =>
    (Array.isArray(value) ? value : value && typeof value === "object" ? Object.keys(value) : [])
      .map((item) => String(item).trim())
      .filter(Boolean)
      .slice(0, 40);
  const inputs = normalizeInputs(raw["inputSpecs"] ?? raw["inputs"]);
  const triggers = normalizeTriggers(raw["triggers"]);
  const onFail = normalizeWorkflowSteps(raw["onFail"]);
  const summary = String(raw["summary"] ?? "").trim();
  const [phrases, keywords, aliases] = [raw["phrases"], raw["keywords"], raw["aliases"]].map(words);
  const { ifRunning, notify } = raw;
  return {
    ...(inputs.length ? { inputs } : {}),
    ...(triggers.length ? { triggers } : {}),
    ...(ifRunning === "wait" || ifRunning === "restart" || ifRunning === "skip"
      ? { ifRunning }
      : {}),
    ...(notify === "always" || notify === "problems" || notify === "never" ? { notify } : {}),
    ...(onFail.length ? { onFail } : {}),
    ...(summary ? { summary } : {}),
    ...(phrases!.length ? { phrases: phrases! } : {}),
    ...(keywords!.length ? { keywords: keywords! } : {}),
    ...(aliases!.length ? { aliases: aliases! } : {}),
  };
}

export async function listWorkflowPacks(): Promise<WorkflowPackManifest[]> {
  const index = await listCapabilities();
  return (index?.items ?? [])
    .filter((item) => item.tree === "workflows")
    .map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description || item.summary || "",
      category: item.category,
      schedule: item.schedule || "on demand",
      steps: normalizeWorkflowSteps(item.steps),
      risk: item.risk,
      enabled: item.enabled,
      origin: item.origin,
      ...(item.recommended ? { recommended: true } : {}),
      ...workflowExtras(item as unknown as Record<string, unknown>),
    }));
}

/**
 * Runs a workflow (workflow-engine.ts, loaded when one runs). Without `dryRun: false` nothing is changed: with a trigger
 * the reading steps are a real run, without one it is a preview.
 */
export async function runWorkflowPack(
  id: string,
  options: RunWorkflowOptions = {},
): Promise<WorkflowRunResult> {
  return (await import("./workflow-engine")).runWorkflow(id, options);
}

export async function listWorkflowStepCatalog(): Promise<WorkflowStepCatalogEntry[]> {
  const note: WorkflowStepCatalogEntry[] = [
    { kind: "note", id: "note", name: "Local note — no publish", risk: "safe" },
  ];
  const [index, tools, { paramsForm, toolStepName }] = await Promise.all([
    listCapabilities().catch(() => null),
    listToolPacks().catch(() => [] as ToolPackManifest[]),
    stepTools(),
  ]);
  // A toolkit does nothing by itself: each of its actions that is on is one step, with its arguments.
  const fromTools: WorkflowStepCatalogEntry[] = tools.flatMap((tool) =>
    tool.actions?.length
      ? tool.actions
          .filter((action) => action.enabled)
          .map((action) => ({
            kind: "tool" as const,
            id: `${tool.id}#${action.name}`,
            name: toolStepName({ tool, action }),
            risk: action.risk,
            action: action.name,
            form: paramsForm(action.params),
          }))
      : [{ kind: "tool" as const, id: tool.id, name: tool.name, risk: tool.risk }],
  );
  const fromPacks: WorkflowStepCatalogEntry[] = (index?.items ?? [])
    .filter((item) => item.tree !== "tools" || !tools.length)
    .map((item) => {
      const kind = TREE_KIND[item.tree];
      if (!kind) return null;
      return {
        kind,
        id: item.id,
        name: item.name,
        risk: item.risk,
      } satisfies WorkflowStepCatalogEntry;
    })
    .filter((item): item is WorkflowStepCatalogEntry => Boolean(item));
  // A connected service does nothing by itself either: each of its actions is one step.
  const connectors = await listConnectors().catch(() => []);
  const fromConnectors: WorkflowStepCatalogEntry[] = connectors.flatMap((item) =>
    (item.actions ?? []).map((action) => ({
      kind: "connector" as const,
      id: `${item.id}#${action.id}`,
      name: `${item.name} · ${action.label}`,
      risk: action.risk,
      action: action.id,
      form: action.inputs.map((input) => `${input}?: text`).join(", "),
    })),
  );
  return [...note, ...fromTools, ...fromPacks, ...fromConnectors];
}

export type WorkflowDraft = {
  id?: string;
  name: string;
  description: string;
  category: string;
  schedule: string;
  steps: WorkflowStep[];
  risk?: "safe" | "write" | "exec";
} & WorkflowExtras;

export function blankWorkflowDraft(name = "New local workflow"): WorkflowDraft {
  return {
    name,
    description: "Owner-built local step chain. Stays disabled until enabled.",
    category: "saved",
    schedule: "on demand",
    steps: BLANK_WORKFLOW_STEPS.map((step) => ({ ...step })),
    risk: "safe",
  };
}

function parseWorkflowId(id: string): { segment: string; slug: string } {
  const parts = String(id || "")
    .split("/")
    .filter(Boolean);
  if (parts[0] === "workflows" && parts.length >= 3) {
    return { segment: parts[1] || "saved", slug: slugId(parts.slice(2).join("-")) };
  }
  return { segment: "saved", slug: slugId(id || "new-workflow") };
}

function resolveSaveHost(
  options: WorkflowSaveOptions,
): { host: Required<WorkflowSaveHost> } | { error: string } {
  const injected = options.host ?? {};
  if (!injected.installPack && !toolBridge()?.writeToolPack) return { error: DESKTOP_ONLY };
  return {
    host: {
      installPack: injected.installPack ?? writeToolPack,
      submit: injected.submit ?? ((action) => governance.submit(action)),
      listTools: injected.listTools ?? listToolPacks,
      sandboxVerify:
        injected.sandboxVerify ??
        (injected.installPack
          ? async () => ({ ok: true })
          : (pack) => checkCapabilityDraft("workflows", pack)),
    },
  };
}

/** Visual create/edit — no coder model. Writes workflow.json disabled via installPack. */
export async function saveWorkflowPack(
  draft: WorkflowDraft,
  options: WorkflowSaveOptions = {},
): Promise<WorkflowForgeRun> {
  const run: WorkflowForgeRun = {
    id: `workflow-save-${Date.now().toString(36)}`,
    goal: draft.name || "save workflow",
    stage: "writing",
    attempts: 1,
    pipeline: null,
    toolId: null,
    workflowId: null,
    log: [],
  };
  const step = (text: string, ok = true) => {
    run.log.push({ at: Date.now(), text, ok });
    options.onProgress?.({ ...run, log: [...run.log] });
  };

  const resolved = resolveSaveHost(options);
  if ("error" in resolved) {
    run.stage = "failed";
    run.error = resolved.error;
    step(resolved.error, false);
    return run;
  }
  const host = resolved.host;
  const name = String(draft.name || "").trim() || "New local workflow";
  const parsed = parseWorkflowId(draft.id || slugId(name));
  const steps = normalizeWorkflowSteps(draft.steps);
  const extras = workflowExtras(draft as unknown as Record<string, unknown>);
  const checked = await checkedSteps(
    steps.length ? steps : BLANK_WORKFLOW_STEPS.map((item) => ({ ...item })),
    await host.listTools().catch(() => [] as ToolPackManifest[]),
    extras,
  );
  if (checked.problems.length) {
    run.stage = "failed";
    run.error = checked.problems.join(" ");
    step(run.error, false);
    return run;
  }
  // A tool that is not installed now is the owner's to add later: the step is kept, and the log says so.
  for (const why of checked.unknown) step(why, false);
  const used = checked.steps;
  // The rating is what its steps do, not a word in the draft.
  const risk = stepsRisk(used);
  const pack: WorkflowPackWrite = {
    tree: "workflows",
    segment: parsed.segment,
    slug: parsed.slug,
    id: parsed.slug,
    name,
    description: String(draft.description || name).trim() || name,
    category: String(draft.category || "saved").trim() || "saved",
    version: "1.0.0",
    author: "friday",
    permissions: [],
    risk,
    schedule: String(draft.schedule || "on demand").trim() || "on demand",
    steps: used,
    ...extras,
    enabled: false,
  };
  step(`Saving ${pack.name} (${used.length} step(s))`);

  run.stage = "verifying";
  step("Checking every step in a throwaway folder");
  const verified = await host.sandboxVerify(pack);
  if (!verified?.ok) {
    run.stage = "failed";
    run.error = verified?.error || verified?.output || "the check failed";
    step(run.error, false);
    failLearn(run, name, run.error);
    return run;
  }
  step("Every step was checked");

  run.stage = "installing";
  step("Waiting for your approval before installing");
  const holder: { result: WorkflowInstallResult | null } = { result: null };
  const submit = host.submit!;
  const decision = await submit({
    kind: "install",
    title: `Save workflow — ${pack.name}`.slice(0, 80),
    rationale: `Writes workflows/${pack.segment}/${pack.slug}/workflow.json. It runs by itself only after you switch it on. A workflow that ships with FRIDAY is saved as your own copy.`,
    risk: "review",
    evidence: [`save:${run.id}`, `workflow:${pack.slug}`, `steps:${pack.steps.length}`],
    apply: async () => {
      // The owner edits this very workflow: the version before it is kept.
      holder.result = await host.installPack(pack, {
        replace: Boolean(draft.id),
        reason: "edited by you",
      });
      if (holder.result?.exists || (draft.id && !holder.result?.ok && holder.result?.suggestedId)) {
        // The name is taken, or it ships with FRIDAY: this one is kept beside it.
        const slug = holder.result.suggestedId!.split("/").pop()!;
        pack.slug = slug;
        pack.id = slug;
        holder.result = await host.installPack(pack);
      }
      if (!holder.result?.ok) {
        return { ok: false, detail: holder.result?.error ?? "write failed" };
      }
      return { ok: true, detail: `saved ${holder.result.id || pack.slug}` };
    },
  });
  if (decision.stage === "rejected") {
    run.stage = "failed";
    run.error = "You did not approve this workflow, so nothing was saved.";
    step(run.error, false);
    return run;
  }
  const written = holder.result;
  if (!written?.ok) {
    run.stage = "failed";
    run.error = written?.error ?? "could not write the workflow";
    step(run.error, false);
    return run;
  }
  run.workflowId = written.id ?? `workflows/${pack.segment}/${pack.slug}`;
  run.toolId = run.workflowId;
  run.stage = "done";
  step(`Saved as ${run.workflowId}. It runs by itself only after you switch it on.`);
  learning.evaluate({
    taskId: run.id,
    kind: "workflow-forge",
    title: name,
    success: true,
    verified: true,
    ms: 0,
    detail: `saved ${run.workflowId}`,
  });
  return run;
}

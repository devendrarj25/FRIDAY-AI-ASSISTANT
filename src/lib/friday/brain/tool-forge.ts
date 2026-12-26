/**
 * FRIDAY · tool forge
 *
 * What the rest of the app reads about tools: the catalogue, one invoke, the run log, the calls to the main process's
 * lifecycle (an id of any kind: tools, skills, plugins, agents, workflows, modules), and the forge runs of every kind.
 * The parts that write, test and install (tool-forge-engine.ts for tools, tool-forge-packs.ts for the other kinds) load
 * when the first one is written, so they are not in the first bundle.
 */

import type { ForgedManifest, ToolForgeOptions, ToolForgeSpec } from "./tool-forge-engine";
import type { ForgePack } from "./tool-forge-packs";
import type { CapabilityKindTree } from "./capability-words";
import type { Pipeline } from "./orchestrator";
import type { AgentSpec } from "../agent-runtime";
import {
  normalizeToolActions,
  normalizeToolAliases,
  toolStateSummary,
  type CapabilityVerificationState,
  type ToolActionInfo,
  type ToolAliasTarget,
  type ToolRisk,
  type ToolStateSummary,
  type ToolUsageReport,
} from "../capability-trees";

import { pluginToolCatalog } from "../plugin-hooks";
import { treeOf } from "./capability-words";

export type { PackForgeHost } from "./tool-forge-packs";
export type { ToolForgeHost, ToolForgeOptions, ToolForgeSpec } from "./tool-forge-engine";

/** Where an added tool came from, so it can be updated from there. */
export type ToolPackSource = { type: string; url?: string; ref?: string };

/** Text of an added tool that reads like an instruction: where it stands, the text and why it was noticed. */
export type ToolTextWarning = { where?: string; text: string; reason?: string };

export type ToolPackManifest = {
  id: string;
  name: string;
  description: string;
  category: string;
  permissions: string[];
  risk: "safe" | "write" | "exec";
  inputs: string[];
  enabled: boolean;
  origin?: "app" | "workspace";
  keywords?: string[];
  /** False when the pack has no loadable index.cjs / index.js / tool.cjs. */
  runnable?: boolean;
  healthy?: boolean;
  summary?: string;
  /** The toolkit's actions with their derived state; a v1 pack has none and runs as one tool. */
  actions?: ToolActionInfo[];
  /** Legacy ids that resolve to one action of this toolkit, with the preset merged under the caller's input. */
  aliases?: Record<string, ToolAliasTarget>;
  stateSummary?: ToolStateSummary;
  /** Added tools: where it came from. */
  source?: ToolPackSource;
  /** Added tools: the files on disk are no longer the ones that passed the test. */
  changedOnDisk?: boolean;
  /** Why the pin of an added tool does not hold, in main's own words. */
  changedReason?: string;
  /** Text of an added tool that reads like an instruction; FRIDAY picks it by herself only after the owner cleared it. */
  warnings?: ToolTextWarning[];
  /** Added tools: it has no code yet. */
  draft?: boolean;
  language?: ToolPackLanguage;
};

export type ToolPackLanguage = "js" | "python";

export type ToolForgeStage =
  "planning" | "writing" | "verifying" | "installing" | "done" | "failed";

export type ToolForgeRun = {
  id: string;
  /** What is being written; a tool when it is left out. */
  tree?: CapabilityKindTree;
  goal: string;
  stage: ToolForgeStage;
  attempts: number;
  pipeline: Pipeline | null;
  toolId: string | null;
  log: { at: number; text: string; ok: boolean }[];
  error?: string;
  /** The tier the pack was installed at: max(asked, declared, read from the code). */
  risk?: ToolRisk;
  /** Actions that are on after the installed copy passed its sandbox test (safe ones only). */
  enabledActions?: string[];
  /** Actions that stay off until the owner switches them on (write and exec). */
  waitingActions?: string[];
  /** One plain sentence about what is on and what waits. */
  summary?: string;
  /** The draft passed its test and waits for the owner's approval; nothing is being written meanwhile. */
  awaitingApproval?: boolean;
  /** Set when this run changes a tool the owner already has. */
  repairOf?: { id: string; name: string };
  /** Set when a new version took the place of this tool's previous one. */
  replaced?: { id: string; name: string; from: string; to: string };
  /** What the new version changes, for a tool that existed. */
  diff?: ToolDraftDiff;
  /** The last draft the coder model wrote; a failed run keeps it, so nothing is lost. */
  draft?: { code: string; manifest: ForgedManifest | null; pack?: ForgePack };
  /** Who asked (chat, voice, page), so the answer goes back there. */
  origin?: string;
};

/** What a new version changes: the actions, tiers and permissions, and a short line diff of the code. */
export type ToolDraftDiff = {
  addedActions: string[];
  raisedTiers: { action: string; from: ToolRisk; to: ToolRisk }[];
  newPermissions: string[];
  linesAdded: number;
  linesRemoved: number;
  /** The first changed lines, each starting with "+ " or "- ". */
  lines: string[];
};

/** One recorded run of a catalog action (`<workspace>/logs/tool-runs.jsonl`). */
export type ToolRunRecord = {
  at: number;
  id: string;
  action: string;
  risk: string;
  decision: string;
  ok: boolean;
  ms: number;
  error?: string;
  /** Why it did not work: "input", "needsInstall", "offline", "denied", "cancelled", "timeout", "tool". */
  failure?: string;
};

/** A draft the sandbox tries once, without installing it. */
export type ToolCandidate = {
  code: string;
  sample?: unknown;
  allowNetwork?: boolean;
  /** Only sent for a Python tool. */
  language?: ToolPackLanguage;
  /** The helper files the code loads, when the tool has any. */
  files?: { path: string; content: string }[];
  /** The tool's own settings declaration, so its code finds the values it reads. */
  settings?: unknown;
};
export type ToolCandidateResult = {
  ok: boolean;
  output?: string;
  value?: unknown;
  ms?: number;
  /** The tier the main process read from the code. */
  derivedRisk?: string;
  riskDerived?: string;
};

/** What the throwaway check of a draft of any other kind answers (its own examples, really run). */
export type CapabilityDraftCheck = {
  ok: boolean;
  error?: string;
  output?: string;
  checks?: { name: string; ok: boolean; detail?: string }[];
  derivedRisk?: string;
  risk?: string;
  ms?: number;
  /** An agent as main read it: its own examples run on it in the window (self/agent-evals.ts). */
  spec?: AgentSpec;
};

/** Every answer of a tool call that did not work: the plain reason. */
export type ToolCallFailure = { ok: false; error: string };

/** One file of an added tool; `text` only for a text file small enough to show. */
export type ToolPackFile = { path: string; size: number; text?: string };
export type ToolPackContent = {
  ok: true;
  id: string;
  name: string;
  version: string;
  origin: "app" | "workspace";
  editable: boolean;
  manifest: Record<string, unknown>;
  code: string;
  language: ToolPackLanguage;
  files: ToolPackFile[];
  source?: ToolPackSource | null;
  verification?: CapabilityVerificationState | null;
};
export type ToolPackVersion = {
  stamp: string;
  version: string;
  at: number;
  reason: string;
  actions: number | string[];
};
export type ToolVersionDiff = {
  addedActions: string[];
  removedActions: string[];
  raisedTiers: unknown[];
  newPermissions: string[];
};
export type ToolWriteOptions = { replace?: boolean; reason?: string };
export type ToolWriteResult = {
  ok: boolean;
  id?: string;
  version?: string;
  replaced?: boolean;
  /** The id is taken: nothing was written. */
  exists?: boolean;
  name?: string;
  suggestedId?: string;
  verification?: CapabilityVerificationState | null;
  error?: string;
};
export type ToolChangeResult = {
  ok: boolean;
  id?: string;
  version?: string;
  verification?: CapabilityVerificationState | null;
  error?: string;
};
export type ToolFileResult = { ok: boolean; path?: string; cancelled?: boolean; error?: string };
export type ToolUpdateCheck = {
  ok: boolean;
  available?: boolean;
  current?: string;
  latest?: string;
  diff?: ToolVersionDiff;
  source?: ToolPackSource | null;
  error?: string;
};
export type ToolUpdateResult = ToolChangeResult & { diff?: ToolVersionDiff; restored?: boolean };
/** The zip import's own answer (its shape belongs to the importer), with what was left out and what has no code. */
export type ToolImportResult = {
  ok: boolean;
  error?: string;
  skipped?: { file: string; reason: string }[];
  drafts?: string[];
  [key: string]: unknown;
};

type ToolBridge = {
  listToolPacks?: () => Promise<{ ok: boolean; tools: ToolPackManifest[] }>;
  writeToolPack?: (
    pack: Record<string, unknown>,
    options?: ToolWriteOptions,
  ) => Promise<ToolWriteResult>;
  verifyToolPack?: (candidate: ToolCandidate) => Promise<ToolCandidateResult>;
  invokeToolPack?: (
    id: string,
    input?: unknown,
    options?: { allowDisabled?: boolean },
  ) => Promise<{ ok: boolean; value?: unknown; error?: string; ms?: number }>;
  toolRuns?: (
    id: string,
    limit?: number,
  ) => Promise<{ ok?: boolean; runs?: ToolRunRecord[]; error?: string } | ToolRunRecord[] | null>;
  toolUsage?: () => Promise<ToolUsageReport>;
};

export const DESKTOP_ONLY = "This change needs the FRIDAY desktop app.";

export const toolBridge = (): ToolBridge | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as ToolBridge | undefined);

// ---------------------------------------------------------------------------------------------------------------
// The runs the page, the chat and the self-model read

const MAX_RUNS = 20;
let forgeRuns: ToolForgeRun[] = [];
let runCount = 0;
const announced = new Set<string>();
const storeListeners = new Set<() => void>();
const finishListeners = new Set<(run: ToolForgeRun) => void>();
const finished = (run: ToolForgeRun) => run.stage === "done" || run.stage === "failed";

function publish(run: ToolForgeRun): ToolForgeRun {
  const snapshot = { ...run, log: [...run.log] };
  forgeRuns = forgeRuns.some((item) => item.id === run.id)
    ? forgeRuns.map((item) => (item.id === run.id ? snapshot : item))
    : [snapshot, ...forgeRuns].slice(0, MAX_RUNS);
  for (const listener of [...storeListeners]) listener();
  return snapshot;
}

function announce(run: ToolForgeRun): void {
  if (announced.has(run.id)) return;
  announced.add(run.id);
  for (const listener of [...finishListeners]) {
    try {
      listener(run);
    } catch {
      /* one listener's failure is its own: the others still hear about the run */
    }
  }
}

/** Every forge run of this session, newest first. Snapshots only change when a run does (useSyncExternalStore). */
export const toolForgeStore = {
  get: (): ToolForgeRun | null => forgeRuns[0] ?? null,
  list: (): ToolForgeRun[] => forgeRuns,
  subscribe(fn: () => void): () => void {
    storeListeners.add(fn);
    return () => {
      storeListeners.delete(fn);
    };
  },
  /** FRIDAY is planning, writing, testing or installing one now. A draft that waits for the owner's yes is not. */
  running: (): boolean => forgeRuns.some((run) => !finished(run) && !run.awaitingApproval),
};

/** Called once for each run that ends, with its summary or its plain error. Returns the unsubscribe. */
export function onForgeFinished(cb: (run: ToolForgeRun) => void): () => void {
  finishListeners.add(cb);
  return () => {
    finishListeners.delete(cb);
  };
}

/** Writes a new item of one kind: a tool, a skill, a plugin, an agent, a workflow or a module. */
export const forgeCapability = (
  tree: CapabilityKindTree,
  goal: string,
  options: ToolForgeOptions = {},
): Promise<ToolForgeRun> => forgeTool({ goal, tree }, options);

/** The same, with the new item's id also under the name the page of that kind reads (`skillId`, `agentId` …). */
export async function forgeNamed<K extends string>(
  tree: CapabilityKindTree,
  key: K,
  spec: string | ToolForgeSpec,
  options: Omit<ToolForgeOptions, "onProgress"> & {
    onProgress?: (run: ToolForgeRun & Record<K, string | null>) => void;
  } = {},
): Promise<ToolForgeRun & Record<K, string | null>> {
  const named = (run: ToolForgeRun) =>
    ({ ...run, [key]: run.toolId }) as ToolForgeRun & Record<K, string | null>;
  const { onProgress, ...rest } = options;
  return named(
    await forgeTool(
      { ...(typeof spec === "string" ? { goal: spec } : spec), tree },
      { ...rest, ...(onProgress ? { onProgress: (run) => onProgress(named(run)) } : {}) },
    ),
  );
}

/** The runs of one kind, newest first. */
export const forgeRunsOf = (tree: CapabilityKindTree): ToolForgeRun[] =>
  forgeRuns.filter((run) => (run.tree ?? "tools") === tree);

/** Writes a new item, or a new version of an added one (`repairOf`). Never throws: the run says how it ended. */
export async function forgeTool(
  goalOrSpec: string | ToolForgeSpec,
  options: ToolForgeOptions = {},
): Promise<ToolForgeRun> {
  const spec: ToolForgeSpec =
    typeof goalOrSpec === "string" ? { goal: goalOrSpec } : { ...goalOrSpec };
  const tree = spec.tree ?? (spec.repairOf ? treeOf(spec.repairOf.id) : "tools");
  spec.tree = tree;
  runCount += 1;
  const run: ToolForgeRun = {
    id: `${tree === "tools" ? "tool" : tree.slice(0, -1)}-forge-${Date.now().toString(36)}-${runCount}`,
    ...(tree === "tools" ? {} : { tree }),
    goal: String(spec.goal || spec.change || "").trim(),
    stage: "planning",
    attempts: 0,
    pipeline: null,
    toolId: null,
    log: [],
    ...(spec.origin ? { origin: spec.origin } : {}),
  };
  const update = () => {
    const snapshot = publish(run);
    options.onProgress?.(snapshot);
  };
  publish(run);
  try {
    if (tree === "tools") {
      const { buildTool } = await import("./tool-forge-engine");
      await buildTool(run, spec, options, update);
    } else {
      const { buildPack } = await import("./tool-forge-packs");
      await buildPack(run, spec, options, update);
    }
  } catch (error) {
    run.stage = "failed";
    run.error = reasonOf(error);
  }
  delete run.awaitingApproval;
  const last = publish(run);
  announce(last);
  return run;
}

/** The catalog as the router and the tool manager read it: toolkits with their actions and legacy aliases. */
export async function listToolPacks(): Promise<ToolPackManifest[]> {
  const api = toolBridge();
  if (!api?.listToolPacks) return [];
  const result = await api.listToolPacks();
  return readPacks(result?.tools ?? []);
}

/** The tools the owner's plugins bring, in the shape of a toolkit each ("plugins/installed/x#tool" runs one). */
export async function listPluginTools(): Promise<ToolPackManifest[]> {
  if (!toolBridge()) return [];
  return readPacks((await pluginToolCatalog()) as unknown as ToolPackManifest[]).filter(
    (pack) => pack.actions?.length,
  );
}

function readPacks(tools: readonly ToolPackManifest[]): ToolPackManifest[] {
  return tools.map((item) => {
    const enabled = Boolean(item.enabled);
    const actions = normalizeToolActions((item as { actions?: unknown }).actions, enabled);
    const aliases = normalizeToolAliases((item as { aliases?: unknown }).aliases);
    const summary = (item as { summary?: unknown }).summary;
    const state = (item as { stateSummary?: unknown }).stateSummary;
    return {
      id: String(item.id || ""),
      name: String(item.name || item.id || "tool"),
      description: String(item.description || ""),
      category: String(item.category || "custom"),
      permissions: Array.isArray(item.permissions) ? item.permissions : [],
      // An unknown tier reads as exec, so the router (safe only) never runs it.
      risk: item.risk === "safe" || item.risk === "write" ? item.risk : "exec",
      inputs: Array.isArray(item.inputs) ? item.inputs : [],
      enabled,
      keywords: Array.isArray(item.keywords) ? item.keywords : [],
      ...(typeof summary === "string" && summary ? { summary } : {}),
      ...(actions.length ? { actions } : {}),
      ...(Object.keys(aliases).length ? { aliases } : {}),
      ...(actions.length
        ? {
            stateSummary:
              state === "on" || state === "partly" || state === "asks" || state === "off"
                ? state
                : toolStateSummary(actions),
          }
        : {}),
      ...(item.origin === "app" || item.origin === "workspace" ? { origin: item.origin } : {}),
      ...(typeof item.runnable === "boolean" ? { runnable: item.runnable } : {}),
      ...(typeof item.healthy === "boolean" ? { healthy: item.healthy } : {}),
      ...(item.source && typeof item.source === "object" ? { source: item.source } : {}),
      ...(item.changedOnDisk === true ? { changedOnDisk: true } : {}),
      ...(typeof item.changedReason === "string" && item.changedReason
        ? { changedReason: item.changedReason }
        : {}),
      ...(Array.isArray(item.warnings) && item.warnings.length ? { warnings: item.warnings } : {}),
      ...(item.draft === true ? { draft: true } : {}),
      ...(item.language === "js" || item.language === "python" ? { language: item.language } : {}),
    };
  });
}

export async function invokeToolPack(
  id: string,
  input?: unknown,
  options?: { allowDisabled?: boolean },
) {
  const api = toolBridge();
  if (!api?.invokeToolPack) return { ok: false as const, error: DESKTOP_ONLY };
  return api.invokeToolPack(id, input, options);
}

/**
 * The last runs of one toolkit (newest first), from the main process's run journal. A log that cannot be read throws
 * with the plain reason, so a page never shows a failed read as "no runs yet"; in the browser preview there is no log.
 */
export async function toolRuns(id: string, limit = 10): Promise<ToolRunRecord[]> {
  const api = toolBridge();
  if (!api?.toolRuns) return [];
  let result: Awaited<ReturnType<NonNullable<ToolBridge["toolRuns"]>>>;
  try {
    result = await api.toolRuns(id, limit);
  } catch (error) {
    throw new Error(`The run log could not be read: ${reasonOf(error)}`, { cause: error });
  }
  if (Array.isArray(result)) return result.slice(0, Math.max(1, limit));
  if (!result || result.ok === false || !Array.isArray(result.runs))
    throw new Error(`The run log could not be read: ${result?.error || "no reason given"}`);
  return result.runs.slice(0, Math.max(1, limit));
}

// ---------------------------------------------------------------------------------------------------------------
// The main process's tool lifecycle calls (electron/tool-lifecycle.cjs). Each answers a plain object, never throws.

export const reasonOf = (error: unknown): string =>
  String((error as { message?: unknown } | null)?.message ?? error ?? "no reason given");

async function callMain<T extends { ok: boolean }>(
  channel: string,
  ...args: unknown[]
): Promise<T | ToolCallFailure> {
  const call = (toolBridge() as unknown as Record<string, unknown> | undefined)?.[channel];
  if (typeof call !== "function") return { ok: false, error: DESKTOP_ONLY };
  try {
    const result = (await (call as (...a: unknown[]) => Promise<T | null>)(...args)) ?? null;
    if (!result || typeof result !== "object")
      return { ok: false, error: "FRIDAY gave no answer." };
    return result;
  } catch (error) {
    return { ok: false, error: reasonOf(error) };
  }
}

/** The code, manifest and files of a tool. A built-in toolkit reads as not editable. */
export const readToolPack = (id: string) => callMain<ToolPackContent>("readToolPack", id);

/** Writes a tool, every switch off. A taken id is refused (`exists`) unless `replace` is set. */
export const writeToolPack = (
  pack: Record<string, unknown>,
  options: ToolWriteOptions = {},
): Promise<ToolWriteResult> => callMain<ToolWriteResult>("writeToolPack", pack, options);

/**
 * Checks a draft of any other kind in a throwaway folder. Nothing is installed. An agent's own examples are then run
 * through the real run (plan, act, check, report) with their answers in place of the tools, so one that would skip a step
 * or say the wrong thing is found before it is offered.
 */
export async function checkCapabilityDraft(
  tree: CapabilityKindTree,
  pack: Record<string, unknown>,
): Promise<CapabilityDraftCheck> {
  const checked = await callMain<CapabilityDraftCheck>("verifyToolPack", { tree, pack });
  const spec = "spec" in checked ? checked.spec : undefined;
  if (tree !== "agents" || !checked.ok || !spec?.evals?.length) return checked;
  const { runAgentEvals } = await import("../self/agent-evals");
  const { ok, results } = await runAgentEvals(spec, {
    id: String(pack["id"] ?? "agents/custom/draft"),
    name: String(pack["name"] ?? "Draft"),
  });
  const bad = results.find((row) => !row.ok);
  return {
    ...checked,
    ok,
    checks: [
      ...(checked.checks ?? []),
      ...results.map((row) => ({ name: `Example: ${row.name}`, ok: row.ok, detail: row.detail })),
    ],
    ...(bad ? { error: `Example "${bad.name}": ${bad.detail}` } : {}),
  };
}

/** The kept previous versions of a tool, newest first. */
export const toolPackVersions = (id: string) =>
  callMain<{ ok: true; versions: ToolPackVersion[] }>("toolPackVersions", id);

export const restoreToolPack = (id: string, stamp: string): Promise<ToolChangeResult> =>
  callMain<ToolChangeResult>("restoreToolPack", id, stamp);

export const exportToolPack = (id: string): Promise<ToolFileResult> =>
  callMain<ToolFileResult>("exportToolPack", id);

export const duplicateToolPack = (id: string, name?: string): Promise<ToolChangeResult> =>
  callMain<ToolChangeResult>("duplicateToolPack", id, ...(name ? [name] : []));

export const checkToolUpdate = (id: string): Promise<ToolUpdateCheck> =>
  callMain<ToolUpdateCheck>("checkToolUpdate", id);

export const updateToolPackFromSource = (id: string): Promise<ToolUpdateResult> =>
  callMain<ToolUpdateResult>("updateToolPackFromSource", id);

export const importToolPaths = (
  paths: string[],
  tree?: CapabilityKindTree,
): Promise<ToolImportResult> =>
  callMain<ToolImportResult>("importToolPaths", paths, ...(tree ? [tree] : []));

/** A sample to start from: a tool by its language, or any other kind by its name. */
export const saveToolTemplate = (
  kind: ToolPackLanguage | CapabilityKindTree,
  language?: ToolPackLanguage,
): Promise<ToolFileResult> =>
  callMain<ToolFileResult>("saveToolTemplate", kind, ...(language ? [language] : []));

export const openToolFolder = (id: string): Promise<{ ok: boolean; error?: string }> =>
  callMain<{ ok: boolean; error?: string }>("openToolFolder", id);

export const resetToolReliability = (id: string): Promise<{ ok: boolean; error?: string }> =>
  callMain<{ ok: boolean; error?: string }>("resetToolReliability", id);

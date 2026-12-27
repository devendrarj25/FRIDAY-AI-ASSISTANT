/**
 * Renderer view of FRIDAY's manifest-driven capability trees.
 *
 * The desktop app reads real folders + manifests through the capability IPC
 * channels; in the browser preview `window.friday` is absent and the hook
 * reports "no desktop bridge", so callers keep their existing static preview
 * data and the page renders exactly as before.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { desktopApi, isDesktopApp, safeCall } from "./desktop";
import { deferEffect } from "./defer-effect";
import { capabilityFeed, type CapabilityCardIndex } from "./capability-feed";
import { triggerSwitches, withTriggerSwitches } from "./workflow-trigger-switches";

export type CapabilityTree =
  "agents" | "skills" | "tools" | "modules" | "plugins" | "workflows" | "models";

/** Which layer a listed item comes from; the main process computes it, the UI only shows it. */
export type CapabilityStatus =
  "builtin" | "custom" | "overridden" | "forked-stale" | "identical" | "removed" | "unbuilt";

export type CapabilityProvenance = "user" | "import" | "marketplace" | "forge" | "release-content";

/** Where an owner's fork was cut from (config/capabilities.json `forks`). */
export interface CapabilityFork {
  baseVersion?: string | null;
  baseSha256?: string;
  at?: number;
}

export interface CapabilityItem {
  id: string;
  tree: CapabilityTree;
  segment: string;
  origin: "app" | "workspace";
  name: string;
  version: string | null;
  /** Manifest `summary` when the pack declared one; empty string otherwise. */
  summary: string;
  description: string;
  category: string;
  path: string;
  manifestFile: string | null;
  entry: string | null;
  permissions: string[];
  /** Manifest `inputs` when declared; empty when the pack has none. */
  inputs: string[];
  /** Manifest `approvalPrompt` when declared; empty when the pack has none. */
  approvalPrompt: string;
  /** Declared module UI page label when the pack has `ui.page`; empty otherwise. */
  uiPage: string;
  /** Declared module UI icon name when the pack has `ui.icon`; empty otherwise. */
  uiIcon: string;
  /** Agent persona role when declared; empty otherwise. */
  role: string;
  /** Agent skill ids when declared; empty otherwise. */
  skills: string[];
  /** Agent workflow ids when declared; empty otherwise. */
  workflows: string[];
  /** Declared lifecycle hooks when the pack is a plugin; empty otherwise. */
  hooks: string[];
  /** Declared workflow steps when the pack is a workflow; empty otherwise. */
  steps: {
    id: string;
    label: string;
    kind: string;
    ref: string;
    risk: "safe" | "write" | "exec";
    /** A tool step's action and its arguments. */
    action?: string;
    args?: Record<string, unknown>;
  }[];
  /** Human schedule string when the pack is a workflow; empty otherwise. */
  schedule: string;
  risk: "safe" | "write" | "exec";
  enabled: boolean;
  configured: boolean;
  updatedAt: number;
  /** Layer of the item; a missing value reads as built-in or custom from `origin`. */
  status?: CapabilityStatus;
  /** Present on an owner's fork of a built-in. */
  fork?: CapabilityFork;
  /** Present when a workspace copy is byte-identical to the built-in. */
  identicalCopy?: { origin: "workspace"; path: string };
  /** Who put a workspace item there; missing reads as `user`. */
  provenance?: CapabilityProvenance | null;
  /** Works for other items and stands on no list; asked for by its id it still answers. */
  hidden?: boolean;
  /** Plugins only: how the owner asks for its tools. */
  toolPhrases?: string[];
  /** Shipped items only: what FRIDAY advises to turn on first. */
  recommended?: boolean;
  /** Tools only: the actions of a toolkit (manifest v2; a v1 pack lists one action `run`). */
  actions?: ToolActionInfo[];
  /** Tools only: legacy ids that resolve to one action of this toolkit. */
  aliases?: Record<string, ToolAliasTarget>;
  /** Tools only: the whole toolkit at a glance, from its actions' states. */
  stateSummary?: ToolStateSummary;
  /** The last sandbox verification, kept so a failed import keeps its reason. */
  verification?: CapabilityVerificationState | null;
  /** An item the owner added may be edited; what ships with FRIDAY is read only. */
  editable?: boolean;
  /** Where an added item came from, as the main process saw it. */
  source?: { type: string; url?: string; ref?: string };
  language?: "js" | "python";
  /** An added item nobody has checked: it is off until its test, or the owner's own switch. */
  untested?: boolean;
  untestedReason?: string;
  /** Its files are not the ones that passed the check, so it is off until a new test. */
  changedOnDisk?: boolean;
  changedReason?: string;
  /** It has nothing to run yet. */
  draft?: boolean;
  /** Its text reads as an order to the model or hides characters. */
  warnings?: { where: string; text: string; reason: string }[];
  /** What it needs that is not on this PC: programs, other items. */
  needs?: string[];
  /** Example requests, and words that mean this item (for a workflow `triggers` are the events that start it). */
  phrases?: string[];
  triggers?: unknown[];
  keywords?: string[];
  /** From the one run log: how often it ran, when last, how often it worked (percent), and how it does now. */
  uses?: number;
  lastRun?: number | null;
  success?: number | null;
  health?: "ok" | "warn" | "error" | null;
}

/** Risk tier of one tool action; an unknown tier reads as "exec". */
export type ToolRisk = "safe" | "write" | "exec";
/** Shipped default of one action: on (safe), ask (write, gated every call) or off. */
export type ToolActionDefault = "on" | "ask" | "off";
export type ToolStateSummary = "on" | "partly" | "asks" | "off";

/** One action of a toolkit, with the state the main process derived from the owner's switches. */
export interface ToolActionInfo {
  name: string;
  summary: string;
  description?: string;
  /** Declared tier. */
  risk: ToolRisk;
  /** max(declared tier, the kernel tool's tier); the gate and the router use this one. */
  effectiveRisk: ToolRisk;
  default: ToolActionDefault;
  /** Output never reaches a model; switched on only by the owner. */
  sensitive: boolean;
  enabled: boolean;
  keywords: string[];
  kernelTool: string | null;
  mirrors: string[];
  /** Strict JSON Schema of the action's arguments. */
  params: ToolParamsSchema | null;
  example: Record<string, unknown> | null;
  approvalPrompt: string;
  /** What the action needs on this PC (programs with their Install Manager row, Python modules, platform, network). */
  requires?: ToolRequires | null;
  /** The output is shown to the owner only: never a model, the voice or a log. Not the same as sensitive. */
  private?: boolean;
  /** It reaches the internet; offline it answers "offline" and the router skips it. */
  network?: boolean;
  /** Up to 8 example phrasings (English, Hinglish, Devanagari) the router and "Ask FRIDAY" read. */
  phrases?: string[];
  /** The time and output size the action runs within. */
  limits?: ToolLimits | null;
  /** Parameters that carry a secret the owner types (a PDF password): masked when asked, never stored or logged. */
  secretParams?: string[];
}

/** One program an action needs, and the Install Manager row (config/agent-toolkit.json id) that brings it. */
export interface ToolRequiredBin {
  bin: string;
  catalogId: string | null;
}

/** Manifest v2 `requires` of an action (its own keys over its toolkit's). */
export interface ToolRequires {
  bins?: ToolRequiredBin[];
  python?: string[];
  platform?: string[];
  network?: boolean;
  secrets?: string[];
}

export interface ToolLimits {
  timeoutMs?: number;
  maxOutputChars?: number;
}

/** What `toolpacks:health` says about one toolkit (and each of its actions). */
export interface ToolkitHealth {
  ok: boolean;
  partly?: boolean;
  missing: { bin: string; catalogId: string | null; name: string }[];
  python: string[];
  platformOk: boolean;
  network: boolean;
  actions?: Record<string, Omit<ToolkitHealth, "actions" | "partly">>;
}

/** Usage of a toolkit or an action, from the run journal (inputs and outputs are never kept). */
export interface ToolUsageStat {
  runs: number;
  ok: number;
  /** Runs that needed something the owner had to say: neither worked nor failed. */
  asked?: number;
  okPct: number;
  lastAt: number | null;
  avgMs: number;
}

/** How one action has done lately, from its recorded runs (`<toolkitId>#<action>`). */
export interface ToolReliabilityStat {
  /** `cooling`: paused for automatic use after failures; `trial`: one try is allowed; `new`: too few runs to say. */
  state: "ready" | "cooling" | "trial" | "new";
  score?: number | null;
  failures: number;
  counted?: number;
  lastError?: string | null;
  lastFailAt?: number | null;
  until?: number | null;
}

export interface ToolUsageReport {
  ok: boolean;
  total: number;
  today: number;
  toolkits: Record<string, ToolUsageStat & { actions: Record<string, ToolUsageStat> }>;
  actions: Record<string, ToolUsageStat>;
  /** Absent on an older main process. */
  reliability?: Record<string, ToolReliabilityStat>;
  error?: string;
}

/** One job a toolkit keeps running (electron/toolkit-jobs.cjs). */
export interface ToolkitJob {
  id: string;
  toolkitId: string;
  kind:
    | "timer"
    | "alarm"
    | "stopwatch"
    | "recording"
    | "download"
    | "keep-awake"
    | "media"
    | "setup"
    | "work"
    | "share";
  label: string;
  startedAt: number;
  meta: Record<string, unknown>;
}

/** The tool settings file "Export settings" writes and "Import settings" reads (checked by main both ways). */
export interface ToolSettingsTransferFile {
  kind: "friday-tool-settings";
  version: 1;
  exportedAt: string;
  enabled: Record<string, boolean>;
  policy: Record<string, "allow" | "ask" | "deny">;
  pinned: string[];
}

export interface ToolParamSchema {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: ToolParamSchema;
  properties?: Record<string, ToolParamSchema>;
  required?: string[];
  default?: unknown;
  description?: string;
}

export interface ToolParamsSchema extends ToolParamSchema {
  type?: "object";
  properties?: Record<string, ToolParamSchema>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolAliasTarget {
  action: string;
  preset?: Record<string, unknown>;
}

export interface CapabilityVerificationState {
  ok: boolean;
  error?: string | null;
  at?: number | null;
}

/** One switch change: a toolkit id, or `<toolkitId>#<action>`. `explicit` is the owner's own per-action switch. */
export interface CapabilityEnableChange {
  id: string;
  /** `null` removes the switch, so the item follows its default again. */
  enabled: boolean | null;
  explicit?: boolean;
  /** Removes the switch and, for a toolkit, every action switch under it. */
  reset?: boolean;
}

export interface CapabilityEnableManyResult {
  ok: boolean;
  /** The ids of the changes that were written. */
  applied: string[];
  refused: { id: string; reason: string }[];
  error?: string;
}

const TIERS: ToolRisk[] = ["safe", "write", "exec"];
const tierOf = (value: unknown): ToolRisk =>
  TIERS.includes(value as ToolRisk) ? (value as ToolRisk) : "exec";
/** The higher of two tiers. */
export const maxRisk = (a: ToolRisk, b: ToolRisk): ToolRisk =>
  TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b;

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * One action as the renderer reads it, whatever shape the main process sent (an array entry or a map value).
 * A missing state reads safely: unknown tier is exec, a missing switch is off when the action is sensitive or
 * defaults off.
 */
export function normalizeToolAction(raw: unknown, key = "", toolkitEnabled = true): ToolActionInfo {
  const item = asRecord(raw) ?? {};
  const state = asRecord(item["state"]) ?? {};
  const risk = tierOf(item["risk"]);
  const effectiveRisk = maxRisk(
    risk,
    tierOf(item["effectiveRisk"] ?? state["effectiveRisk"] ?? risk),
  );
  const sensitive = Boolean(item["sensitive"] ?? state["sensitive"]);
  const declaredDefault = String(item["default"] ?? state["default"] ?? "");
  const fallbackDefault: ToolActionDefault =
    risk === "safe" ? "on" : risk === "write" ? "ask" : "off";
  const def: ToolActionDefault = sensitive
    ? "off"
    : declaredDefault === "on" || declaredDefault === "ask" || declaredDefault === "off"
      ? declaredDefault
      : fallbackDefault;
  const enabledRaw = item["enabled"] ?? state["enabled"];
  const enabled =
    typeof enabledRaw === "boolean" ? enabledRaw : toolkitEnabled && def !== "off" && !sensitive;
  const params = asRecord(item["params"]) as ToolParamsSchema | null;
  return {
    name: String(item["name"] ?? item["id"] ?? item["action"] ?? key ?? "run") || "run",
    summary: String(item["summary"] ?? item["description"] ?? ""),
    ...(typeof item["description"] === "string" ? { description: item["description"] } : {}),
    risk,
    effectiveRisk,
    default: def,
    sensitive,
    enabled,
    keywords: asStrings(item["keywords"]),
    kernelTool:
      typeof item["kernelTool"] === "string" && item["kernelTool"] ? item["kernelTool"] : null,
    mirrors: asStrings(item["mirrors"]),
    params,
    example: asRecord(item["example"]),
    approvalPrompt: String(item["approvalPrompt"] ?? ""),
    requires: normalizeToolRequires(item["requires"]),
    private: item["private"] === true,
    network: item["network"] === true,
    phrases: asStrings(item["phrases"]).slice(0, 16),
    limits: normalizeToolLimits(item["limits"]),
    secretParams: asStrings(item["secretParams"]).slice(0, 8),
  };
}

/** An action's `requires`, whatever the main process sent; null when it declares nothing. */
export function normalizeToolRequires(raw: unknown): ToolRequires | null {
  const map = asRecord(raw);
  if (!map) return null;
  const out: ToolRequires = {};
  if (Array.isArray(map["bins"]))
    out.bins = map["bins"]
      .map((entry) => {
        const record = asRecord(entry);
        const bin = typeof entry === "string" ? entry : String(record?.["bin"] ?? "");
        const catalogId =
          record && typeof record["catalogId"] === "string" ? record["catalogId"] : null;
        return { bin, catalogId: catalogId || null };
      })
      .filter((entry) => entry.bin);
  if (Array.isArray(map["python"])) out.python = asStrings(map["python"]);
  if (Array.isArray(map["platform"])) out.platform = asStrings(map["platform"]);
  if (typeof map["network"] === "boolean") out.network = map["network"];
  if (Array.isArray(map["secrets"])) out.secrets = asStrings(map["secrets"]);
  return Object.keys(out).length ? out : null;
}

function normalizeToolLimits(raw: unknown): ToolLimits | null {
  const map = asRecord(raw);
  if (!map) return null;
  const out: ToolLimits = {};
  if (typeof map["timeoutMs"] === "number" && map["timeoutMs"] > 0)
    out.timeoutMs = map["timeoutMs"];
  if (typeof map["maxOutputChars"] === "number" && map["maxOutputChars"] > 0)
    out.maxOutputChars = map["maxOutputChars"];
  return Object.keys(out).length ? out : null;
}

/** The actions of a listed tool: an array or a map from the main process, or nothing for an old main process. */
export function normalizeToolActions(raw: unknown, toolkitEnabled = true): ToolActionInfo[] {
  if (Array.isArray(raw)) return raw.map((entry) => normalizeToolAction(entry, "", toolkitEnabled));
  const map = asRecord(raw);
  if (!map) return [];
  return Object.entries(map).map(([key, entry]) => normalizeToolAction(entry, key, toolkitEnabled));
}

/** The legacy alias map, whatever shape it came in. */
export function normalizeToolAliases(raw: unknown): Record<string, ToolAliasTarget> {
  const map = asRecord(raw);
  if (!map) return {};
  const out: Record<string, ToolAliasTarget> = {};
  for (const [legacy, target] of Object.entries(map)) {
    const record = asRecord(target);
    // An old id whose input chose the action stands for the one it did without any.
    const byInput = asRecord(record?.["presetByInput"]);
    const action =
      typeof target === "string"
        ? target
        : String(record?.["action"] ?? byInput?.["default"] ?? "");
    if (!action) continue;
    const preset = asRecord(record?.["preset"]);
    out[legacy] = preset ? { action, preset: { ...preset } } : { action };
  }
  return out;
}

/** Same rule as the main process: "off" when none is on, "partly" when some are, "asks" when all are and one asks. */
export function toolStateSummary(actions: ToolActionInfo[]): ToolStateSummary {
  const on = actions.filter((action) => action.enabled);
  if (!on.length) return "off";
  if (on.length < actions.length) return "partly";
  return on.some((action) => action.effectiveRisk !== "safe") ? "asks" : "on";
}

/** An item "Update content" skipped because this release already ships it. */
export interface AlreadyInRelease {
  id: string;
  tree: string;
  version: string | null;
  builtinVersion: string | null;
  reason: string;
}

/** An item "Update content" left alone because the owner's copy is theirs. */
export interface KeptYours {
  id: string;
  tree: string;
  version: string | null;
  incomingVersion: string | null;
  provenance: string;
  /** Why the copy was kept (importer.cjs `KEPT_REASON`); absent on an older main process. */
  reason?: string;
}

/** Result of `resetBuiltinCapability` (channel `capabilities:reset-builtin`). */
export interface ResetBuiltinResult {
  ok: boolean;
  id?: string;
  backup?: string;
  error?: string;
}

export const RESET_DESKTOP_ONLY = "desktop-only";

/** Only the owner's own copy of a built-in can be reset; the built-in itself stays untouched. */
export const canResetBuiltin = (status?: CapabilityStatus | null): boolean =>
  status === "overridden" || status === "forked-stale";

export interface CapabilityIndex {
  items: CapabilityItem[];
  counts: Record<string, { total: number; enabled: number }>;
  scannedAt: number;
  appRoot: string | null;
  workspaceRoot: string | null;
}

type Api = {
  setCapabilityEnabled?: (id: string, enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
  setCapabilitiesEnabled?: (
    changes: CapabilityEnableChange[],
  ) => Promise<Partial<CapabilityEnableManyResult> | null>;
  resetBuiltinCapability?: (id: string) => Promise<ResetBuiltinResult>;
  reloadCapabilities?: () => Promise<CapabilityIndex>;
  onCapabilitiesChanged?: (cb: (info: unknown) => void) => () => void;
  toolHealth?: (force?: boolean) => Promise<unknown>;
  onToolHealthChanged?: (cb: (info: unknown) => void) => () => void;
  toolUsage?: () => Promise<unknown>;
  clearToolRuns?: () => Promise<{ ok?: boolean; removed?: number; error?: string } | null>;
  onToolRunsChanged?: (cb: (info: unknown) => void) => () => void;
  onToolNotice?: (cb: (notice: unknown) => void) => () => void;
  onToolSpeak?: (cb: (line: unknown) => void) => () => void;
  toolJobs?: () => Promise<unknown>;
  stopToolJob?: (id: string) => Promise<{ ok?: boolean; error?: string } | null>;
  onToolJobsChanged?: (cb: (info: unknown) => void) => () => void;
  exportToolSettings?: (
    file: ToolSettingsTransferFile,
  ) => Promise<{ ok?: boolean; path?: string; error?: string } | null>;
  importToolSettings?: () => Promise<{
    ok?: boolean;
    data?: ToolSettingsTransferFile;
    text?: string;
    error?: string;
  } | null>;
  onInstallerEnqueueRequest?: (cb: (request: unknown) => void) => () => void;
};

const api = () => desktopApi() as unknown as Api | null;

/* ------------------------------------------------------------- tools runtime */

/** `{[toolkitId]: health}` from `toolpacks:health`; null on an older main process or a failed read. */
export async function readToolHealth(force = false): Promise<Record<string, ToolkitHealth> | null> {
  const result = await safeCall<unknown>(
    "toolpacks:health",
    () => api()?.toolHealth?.(force) ?? null,
    {
      fallback: null,
    },
  );
  const map = asRecord(asRecord(result)?.["health"]);
  return map ? (map as Record<string, ToolkitHealth>) : null;
}

/** Usage per toolkit and action from the run journal (`toolpacks:usage`); null when unavailable. */
export async function readToolUsage(): Promise<ToolUsageReport | null> {
  const result = await safeCall<unknown>("toolpacks:usage", () => api()?.toolUsage?.() ?? null, {
    fallback: null,
  });
  const map = asRecord(result);
  return map && map["ok"] !== false ? (map as unknown as ToolUsageReport) : null;
}

/** Clears the run journal ("Clear history"; main allows it from FRIDAY's own window only). */
export async function clearToolRunHistory(): Promise<boolean> {
  const result = await safeCall("toolpacks:runs-clear", () => api()?.clearToolRuns?.() ?? null, {
    fallback: null,
  });
  return Boolean(result?.ok);
}

/** The jobs toolkits keep running (`toolpacks:jobs`). */
export async function listToolkitJobs(): Promise<ToolkitJob[]> {
  const result = await safeCall<unknown>("toolpacks:jobs", () => api()?.toolJobs?.() ?? null, {
    fallback: null,
  });
  const jobs = asRecord(result)?.["jobs"];
  return Array.isArray(jobs) ? (jobs as ToolkitJob[]) : [];
}

/** Stops one toolkit job (`toolpacks:jobs-stop`). */
export async function stopToolkitJob(id: string): Promise<boolean> {
  const result = await safeCall(
    `toolpacks:jobs-stop:${id}`,
    () => api()?.stopToolJob?.(id) ?? null,
    {
      fallback: null,
    },
  );
  return Boolean(result?.ok);
}

let switched: { from: CapabilityIndex; key: string; index: CapabilityIndex } | null = null;

/** Every item in full, as it is now. Unchanged since the last call it is the same object and costs one small message. */
export async function listCapabilities(): Promise<CapabilityIndex | null> {
  const index = await capabilityFeed.index();
  if (!index?.items) return index;
  const key = JSON.stringify(triggerSwitches());
  if (switched?.from === index && switched.key === key) return switched.index;
  const items = withTriggerSwitches(index.items);
  switched = { from: index, key, index: items === index.items ? index : { ...index, items } };
  return switched.index;
}

export async function setCapabilityEnabled(id: string, enabled: boolean): Promise<boolean> {
  const result = await safeCall<{ ok: boolean } | null>(
    `capabilities:set-enabled:${id}`,
    () => api()?.setCapabilityEnabled?.(id, enabled) ?? null,
    { fallback: null },
  );
  return Boolean(result?.ok);
}

/**
 * Many switches in one write (channel `capabilities:set-enabled-many`): the main process applies them in one
 * pass, broadcasts `capabilities:changed` once and syncs the kernel. A change that would switch on an action
 * whose default is off is refused unless it carries `explicit` (the owner's own per-action switch).
 */
export async function setCapabilitiesEnabled(
  changes: CapabilityEnableChange[],
): Promise<CapabilityEnableManyResult> {
  const clean = changes
    .filter((change) => change && typeof change.id === "string" && change.id.trim())
    .map((change) => ({
      id: change.id.trim(),
      enabled: change.reset || change.enabled === null ? null : Boolean(change.enabled),
      ...(change.reset ? { reset: true } : {}),
      ...(change.explicit && !change.reset && change.enabled !== null ? { explicit: true } : {}),
    }));
  if (!clean.length) return { ok: true, applied: [], refused: [] };
  if (!isDesktopApp() || !api()?.setCapabilitiesEnabled)
    return { ok: false, applied: [], refused: [], error: RESET_DESKTOP_ONLY };
  const result = await safeCall<Partial<CapabilityEnableManyResult> | null>(
    "capabilities:set-enabled-many",
    () => api()?.setCapabilitiesEnabled?.(clean) ?? null,
    { fallback: null },
  );
  if (!result) return { ok: false, applied: [], refused: [], error: "FRIDAY got no answer." };
  return {
    ok: Boolean(result.ok),
    // The main process answers each applied change as an id or as `{id, key, enabled}`.
    applied: Array.isArray(result.applied)
      ? result.applied
          .map((entry: unknown) =>
            typeof entry === "string"
              ? entry
              : String((entry as { id?: unknown } | null)?.id ?? ""),
          )
          .filter(Boolean)
      : [],
    refused: Array.isArray(result.refused)
      ? result.refused.map((entry) => ({
          id: String(entry?.id ?? ""),
          reason: String(entry?.reason ?? ""),
        }))
      : [],
    ...(result.error ? { error: String(result.error) } : {}),
  };
}

/**
 * Remove the owner's copy of a built-in (a backup is saved first by the main
 * process) so the release version is used again. Outside the desktop app it
 * does nothing and says so.
 */
export async function resetBuiltin(id: string): Promise<ResetBuiltinResult> {
  const reset = isDesktopApp() ? api()?.resetBuiltinCapability : undefined;
  if (!reset) return { ok: false, error: RESET_DESKTOP_ONLY };
  try {
    const result = await reset(id);
    if (!result || typeof result !== "object") return { ok: false, error: RESET_NO_ANSWER_TEXT };
    return result.ok
      ? {
          ok: true,
          ...(result.id ? { id: result.id } : {}),
          ...(result.backup ? { backup: result.backup } : {}),
        }
      : { ok: false, error: result.error || RESET_UNFINISHED_TEXT };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export const RESET_CONFIRM_TEXT =
  "A backup is saved first. Then your copy is removed and the built-in version is used.";
/** The bridge gave no answer at all: the main process never ran the reset. */
export const RESET_NO_ANSWER_TEXT = "FRIDAY got no answer. Nothing was changed. Try again.";
/** The reset stopped without a reason, so what is on disk is not known: look first. */
export const RESET_UNFINISHED_TEXT =
  "The reset did not finish. Check the list before you try again.";
/** The list call failed or the desktop did not answer. */
export const LIST_ERROR_TEXT = "The list could not be read. Nothing was changed. Try again.";

/** The nearest row-like container of a control; focus returns there when the control goes away. */
export const ROW_SELECTOR = "tr, li, section, [data-capability-row]";

/** The row when it is still on the page, else the fallback (the page's main area). */
export function rowFocusTarget<T extends { isConnected: boolean }>(
  row: T | null,
  fallback: () => T | null,
): T | null {
  return row?.isConnected ? row : fallback();
}

/** "1 item" or "3 items". */
export const itemCount = (count: number): string => `${count} ${count === 1 ? "item" : "items"}`;
export const keptYoursSummary = (count: number): string =>
  `Kept your version of ${itemCount(count)}`;
export const alreadyInReleaseSummary = (count: number): string =>
  `${itemCount(count)} ${count === 1 ? "is" : "are"} already in this release`;
export const RESET_DESKTOP_TEXT = "This change needs the FRIDAY desktop app.";

export type BadgeSpec = { label: string; hint: string; tone: string };

const BADGES: Record<CapabilityStatus, BadgeSpec> = {
  builtin: { label: "Built-in", hint: "Ships with FRIDAY.", tone: "" },
  custom: { label: "Custom", hint: "Added by you.", tone: "" },
  identical: {
    label: "Same as built-in",
    hint: "Your copy is identical to the built-in version.",
    tone: "",
  },
  overridden: {
    label: "Your copy",
    hint: "Your copy wins over the built-in.",
    tone: "border-primary/40 text-primary",
  },
  "forked-stale": {
    label: "Out of date",
    hint: "The release changed this item; your copy is older.",
    tone: "border-warning/40 text-warning",
  },
  unbuilt: {
    label: "After the next build",
    hint: "The last update of the FRIDAY folder brought it. It is in the app once the EXE is built and installed.",
    tone: "text-muted-foreground",
  },
  removed: {
    label: "Not in release",
    hint: "This release no longer includes it. Your copy stays.",
    tone: "text-muted-foreground",
  },
};

/** The badge a row shows, or null when neither a status nor an origin is known. */
export function badgeSpec(
  status?: CapabilityStatus | null,
  origin?: string | null,
): BadgeSpec | null {
  if (status && Object.prototype.hasOwnProperty.call(BADGES, status)) return BADGES[status];
  if (origin === "app") return BADGES.builtin;
  if (origin === "workspace") return BADGES.custom;
  return null;
}

/** Shown when a reset fails; "desktop-only" is the wrapper's code for the browser preview. */
export const resetErrorText = (error?: string): string =>
  !error || error === RESET_DESKTOP_ONLY ? RESET_DESKTOP_TEXT : error;

export type ResetPhase =
  { kind: "idle" } | { kind: "confirm" } | { kind: "working" } | { kind: "error"; message: string };

/**
 * One reset: run the reset, say so on success, then re-read the list from its
 * source so the row changes status by itself. Everything is injected so the
 * flow runs under a fake bridge in tests.
 */
export async function runBuiltinReset(options: {
  id: string;
  name: string;
  refresh: () => Promise<unknown> | unknown;
  notify: { success: (message: string) => unknown; warning?: (message: string) => unknown };
  reset?: (id: string) => Promise<ResetBuiltinResult>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { id, name, refresh, notify, reset = resetBuiltin } = options;
  let result: ResetBuiltinResult;
  try {
    result = await reset(id);
  } catch {
    return { ok: false, error: RESET_UNFINISHED_TEXT };
  }
  if (!result.ok) return { ok: false, error: resetErrorText(result.error) };
  notify.success(`${name} is back to the built-in version. Your copy was backed up first.`);
  // The reset is done; a list that cannot be re-read is a warning, never a failed reset.
  try {
    await refresh();
  } catch {
    notify.warning?.(
      "The reset worked, but the list could not be refreshed. Reload it to see the new state.",
    );
  }
  return { ok: true };
}

/** What a refresh of the list came to. */
export type CapabilityRefreshResult = { ok: boolean; error?: string };
/** `refresh` answers its result; it also fits every handler that expects nothing back (onRetry, onImported). */
export type CapabilityRefresh = (() => Promise<CapabilityRefreshResult>) & (() => Promise<void>);

/** The next list state after a read: a failed read keeps what was shown and names the error. */
export function settleCapabilityList<T = CapabilityIndex>(
  previous: T | null,
  next: T | null,
): { index: T | null; error: string | null } {
  return next ? { index: next, error: null } : { index: previous, error: LIST_ERROR_TEXT };
}

/** The list as it was last read. `index` is null until a read worked. */
export type CapabilityListState<T = CapabilityIndex> = { index: T | null; error: string | null };
const NO_LIST: CapabilityListState<never> = { index: null, error: null };

/**
 * One list of the page: every reader shares it, so a screen that opens (or comes back) starts with the list that is
 * known instead of "0 of 0", and ten readers that arrive together cost one read. Read again when a reader arrives and
 * when the main process says that something changed; a read that brings nothing new wakes nobody.
 */
function listStore<T>(read: () => Promise<T | null>) {
  let state: CapabilityListState<T> = NO_LIST;
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  let asked = false;
  // The newest read wins: a slow one that was overtaken changes nothing.
  let turn = 0;
  const refresh = async (): Promise<CapabilityRefreshResult> => {
    if (!isDesktopApp()) return { ok: false, error: RESET_DESKTOP_TEXT };
    const mine = (turn += 1);
    const settled = settleCapabilityList(state.index, await read());
    if (mine === turn && (settled.index !== state.index || settled.error !== state.error)) {
      state = settled;
      for (const listener of [...listeners]) listener();
    }
    return settled.error ? { ok: false, error: settled.error } : { ok: true };
  };
  return {
    getSnapshot: (): CapabilityListState<T> => state,
    /** Reads the list again and says whether it worked; a failed read keeps the list that was shown. */
    refresh: refresh as CapabilityRefresh,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (isDesktopApp()) {
        if (listeners.size === 1) off = api()?.onCapabilitiesChanged?.(() => void refresh());
        if (!asked) {
          asked = true;
          deferEffect(() => {
            if (listeners.size === 0) {
              asked = false;
              return undefined;
            }
            return refresh().finally(() => (asked = false));
          });
        }
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        off?.();
        off = undefined;
      };
    },
    /** Tests start from no list. */
    reset(): void {
      turn += 1;
      asked = false;
      state = NO_LIST;
      capabilityFeed.reset();
    },
  };
}

/** Every item in full: the pages of the kinds. */
export const capabilityList = listStore(listCapabilities);
/** Names, counts and states only: the graphic, the chat window and every screen that shows no more than that. */
export const capabilityCards = listStore(() => capabilityFeed.cards());

/** The cards of every kind, with the counts. `supported` is false in the browser preview. */
export function useCapabilityCards() {
  const { index, error } = useSyncExternalStore(
    capabilityCards.subscribe,
    capabilityCards.getSnapshot,
    (): CapabilityListState<CapabilityCardIndex> => NO_LIST,
  );
  return {
    supported: isDesktopApp(),
    items: index?.items ?? NO_CARDS,
    counts: index?.counts ?? {},
    scannedAt: index?.scannedAt ?? 0,
    error,
    refresh: capabilityCards.refresh,
  };
}
const NO_CARDS: CapabilityCardIndex["items"] = [];

/**
 * Live capability list for one tree. `supported` is false in the browser
 * preview so pages can keep rendering their existing sample rows unchanged.
 */
export function useCapabilities(tree?: CapabilityTree) {
  const { index, error } = useSyncExternalStore(
    capabilityList.subscribe,
    capabilityList.getSnapshot,
    (): CapabilityListState => NO_LIST,
  );
  const loading = isDesktopApp() && index === null && error === null;
  const refresh = capabilityList.refresh;

  const items = useMemo(
    () => (index?.items ?? []).filter((item) => !tree || item.tree === tree),
    [index, tree],
  );
  /** The name of an item of any tree, for what one item says about another ("asked by Battery and Heat Guard"). */
  const nameOfAny = useCallback(
    (id: string) => index?.items.find((item) => item.id === id)?.name ?? "",
    [index],
  );

  // The main process broadcasts `capabilities:changed` after every switch, and the subscription above re-reads
  // the list once; a toggle does not read the whole list a second time.
  const toggle = useCallback(
    async (id: string, enabled: boolean) => setCapabilityEnabled(id, enabled),
    [],
  );
  const setMany = useCallback(
    async (changes: CapabilityEnableChange[]) => setCapabilitiesEnabled(changes),
    [],
  );

  return {
    supported: isDesktopApp(),
    loading,
    items,
    counts: index?.counts ?? {},
    scannedAt: index?.scannedAt ?? 0,
    error,
    refresh,
    toggle,
    setMany,
    nameOfAny,
  };
}

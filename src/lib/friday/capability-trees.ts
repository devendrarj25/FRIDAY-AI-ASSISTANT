/**
 * Renderer view of FRIDAY's manifest-driven capability trees.
 *
 * The desktop app reads real folders + manifests through the capability IPC
 * channels; in the browser preview `window.friday` is absent and the hook
 * reports "no desktop bridge", so callers keep their existing static preview
 * data and the page renders exactly as before.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, isDesktopApp, safeCall } from "./desktop";
import { deferEffect } from "./defer-effect";

export type CapabilityTree =
  "agents" | "skills" | "tools" | "modules" | "plugins" | "workflows" | "models";

/** Which layer a listed item comes from; the main process computes it, the UI only shows it. */
export type CapabilityStatus =
  "builtin" | "custom" | "overridden" | "forked-stale" | "identical" | "removed";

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
  /** Tools only: the actions of a toolkit (manifest v2; a v1 pack lists one action `run`). */
  actions?: ToolActionInfo[];
  /** Tools only: legacy ids that resolve to one action of this toolkit. */
  aliases?: Record<string, ToolAliasTarget>;
  /** Tools only: the whole toolkit at a glance, from its actions' states. */
  stateSummary?: ToolStateSummary;
  /** The last sandbox verification, kept so a failed import keeps its reason. */
  verification?: CapabilityVerificationState | null;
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
  };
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
    const action = typeof target === "string" ? target : String(record?.["action"] ?? "");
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
  listCapabilities?: () => Promise<CapabilityIndex>;
  setCapabilityEnabled?: (id: string, enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
  setCapabilitiesEnabled?: (
    changes: CapabilityEnableChange[],
  ) => Promise<Partial<CapabilityEnableManyResult> | null>;
  resetBuiltinCapability?: (id: string) => Promise<ResetBuiltinResult>;
  reloadCapabilities?: () => Promise<CapabilityIndex>;
  onCapabilitiesChanged?: (cb: (info: unknown) => void) => () => void;
};

const api = () => desktopApi() as unknown as Api | null;

export async function listCapabilities(): Promise<CapabilityIndex | null> {
  return safeCall<CapabilityIndex | null>(
    "capabilities:list",
    () => api()?.listCapabilities?.() ?? null,
    {
      fallback: null,
    },
  );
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

/** The next list state after a read: a failed read keeps what was shown and names the error. */
export function settleCapabilityList(
  previous: CapabilityIndex | null,
  next: CapabilityIndex | null,
): { index: CapabilityIndex | null; error: string | null } {
  return next ? { index: next, error: null } : { index: previous, error: LIST_ERROR_TEXT };
}

/**
 * Live capability list for one tree. `supported` is false in the browser
 * preview so pages can keep rendering their existing sample rows unchanged.
 */
export function useCapabilities(tree?: CapabilityTree) {
  const [index, setIndex] = useState<CapabilityIndex | null>(null);
  const [loading, setLoading] = useState(isDesktopApp());
  const [error, setError] = useState<string | null>(null);
  const indexRef = useRef<CapabilityIndex | null>(null);

  const refresh = useCallback(async () => {
    if (!isDesktopApp()) return;
    const next = await listCapabilities();
    const settled = settleCapabilityList(indexRef.current, next);
    indexRef.current = settled.index;
    setIndex(settled.index);
    setError(settled.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!isDesktopApp()) return;
    const stop = deferEffect(() => void refresh());
    const off = api()?.onCapabilitiesChanged?.(() => void refresh());
    return () => {
      stop();
      off?.();
    };
  }, [refresh]);

  const items = useMemo(
    () => (index?.items ?? []).filter((item) => !tree || item.tree === tree),
    [index, tree],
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
  };
}

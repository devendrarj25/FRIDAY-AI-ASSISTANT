/**
 * FRIDAY · module forge
 *
 * Writing a module is the one forge of every kind (tool-forge.ts, tool-forge-packs.ts). This file keeps the page's own
 * names for it, the list of modules and the run of one.
 */
import type { ToolParamsSchema } from "../capability-trees";
import { isDesktopApp } from "../desktop";
import {
  DESKTOP_ONLY,
  forgeNamed,
  forgeRunsOf,
  toolBridge,
  type ToolForgeOptions,
  type ToolForgeRun,
} from "./tool-forge";

export type ModuleForgeRun = ToolForgeRun & { moduleId: string | null };
export type ModuleForgeOptions = Omit<ToolForgeOptions, "onProgress"> & {
  onProgress?: (run: ModuleForgeRun) => void;
};

export type ModulePackManifest = {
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
  /** False when the pack has no loadable main.py. */
  runnable?: boolean;
  healthy?: boolean;
  title?: string;
  summary?: string;
  phrases?: string[];
  aliases?: string[];
  /** The module's own actions (manifest v2); an older one runs as a whole. */
  actions?: ModuleAction[];
};

export type ModuleAction = {
  name: string;
  title?: string;
  summary?: string;
  risk?: "safe" | "write" | "exec";
  enabled?: boolean;
  params?: ToolParamsSchema | null;
  phrases?: string[];
  example?: Record<string, unknown>;
};

export type ModuleInvokeResult = {
  ok: boolean;
  id?: string;
  value?: unknown;
  error?: string;
  /** Names of what it still needs from the owner. */
  needsInput?: string[];
  /** The view models of its report. */
  views?: unknown[];
  ms?: number;
};

type ModuleBridge = {
  listModulePacks?: () => Promise<{ ok?: boolean; modules?: ModulePackManifest[] }>;
  invokeModulePack?: (
    id: string,
    input?: unknown,
    options?: { allowDisabled?: boolean },
  ) => Promise<ModuleInvokeResult>;
};

const bridge = (): ModuleBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window.friday as unknown as ModuleBridge | undefined);

export const moduleForgeAvailable = (): boolean =>
  Boolean(isDesktopApp() && toolBridge()?.writeToolPack && toolBridge()?.verifyToolPack);

export const forgeModule = (
  goal: string,
  options: ModuleForgeOptions = {},
): Promise<ModuleForgeRun> => forgeNamed("modules", "moduleId", goal, options);

/** The modules that were written, or are being written, since FRIDAY started. */
export const recentModuleGapDrafts = (limit = 10): ToolForgeRun[] =>
  forgeRunsOf("modules").slice(0, Math.max(1, limit));

export async function listModulePacks(): Promise<ModulePackManifest[]> {
  const api = bridge();
  if (!api?.listModulePacks) return [];
  const result = await api.listModulePacks();
  const modules = result?.modules ?? [];
  return modules.map((item) => ({
    id: String(item.id || ""),
    name: String(item.name || item.id || "module"),
    description: String(item.description || ""),
    category: String(item.category || "custom"),
    permissions: Array.isArray(item.permissions) ? item.permissions : [],
    risk: item.risk === "write" || item.risk === "exec" ? item.risk : "safe",
    inputs: Array.isArray(item.inputs) ? item.inputs : [],
    enabled: Boolean(item.enabled),
    keywords: Array.isArray(item.keywords) ? item.keywords : [],
    ...(typeof item.title === "string" && item.title ? { title: item.title } : {}),
    ...(typeof item.summary === "string" && item.summary ? { summary: item.summary } : {}),
    ...(Array.isArray(item.phrases) ? { phrases: item.phrases } : {}),
    ...(Array.isArray(item.aliases) ? { aliases: item.aliases } : {}),
    ...(Array.isArray(item.actions) ? { actions: item.actions } : {}),
    ...(item.origin === "app" || item.origin === "workspace" ? { origin: item.origin } : {}),
    ...(typeof item.runnable === "boolean" ? { runnable: item.runnable } : {}),
    ...(typeof item.healthy === "boolean" ? { healthy: item.healthy } : {}),
  }));
}

export async function invokeModulePack(
  id: string,
  input?: unknown,
  options?: { allowDisabled?: boolean },
): Promise<ModuleInvokeResult> {
  const api = bridge();
  if (!api?.invokeModulePack) return { ok: false, error: DESKTOP_ONLY };
  return api.invokeModulePack(id, input, options);
}

/**
 * FRIDAY · plugin forge
 *
 * Writing a plugin is the one forge of every kind (tool-forge.ts, tool-forge-packs.ts): planned, written, checked in a
 * throwaway folder with its own examples, installed after the owner's yes. This file keeps the page's own names for it,
 * and the hook dispatch.
 */
import { isDesktopApp } from "../desktop";
import {
  DESKTOP_ONLY,
  forgeNamed,
  forgeRunsOf,
  toolBridge,
  type ToolForgeOptions,
  type ToolForgeRun,
} from "./tool-forge";

export type PluginForgeRun = ToolForgeRun & { pluginId: string | null };
export type PluginForgeOptions = Omit<ToolForgeOptions, "onProgress"> & {
  onProgress?: (run: PluginForgeRun) => void;
};

type PluginBridge = {
  dispatchPluginHooks?: (
    hook: string,
    payload?: Record<string, unknown>,
    options?: { allowDisabled?: boolean; pluginId?: string; test?: boolean },
  ) => Promise<{ ok?: boolean; hook?: string; fired?: unknown[]; error?: string }>;
};

const bridge = (): PluginBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window.friday as unknown as PluginBridge | undefined);

export const pluginForgeAvailable = (): boolean =>
  Boolean(isDesktopApp() && toolBridge()?.writeToolPack && toolBridge()?.verifyToolPack);

export const forgePlugin = (
  goal: string,
  options: PluginForgeOptions = {},
): Promise<PluginForgeRun> => forgeNamed("plugins", "pluginId", goal, options);

/** The plugins that were written, or are being written, since FRIDAY started. */
export const recentPluginGapDrafts = (limit = 10): ToolForgeRun[] =>
  forgeRunsOf("plugins").slice(0, Math.max(1, limit));

export async function dispatchPluginHooks(
  hook: string,
  payload: Record<string, unknown> = {},
  options?: { allowDisabled?: boolean; pluginId?: string; test?: boolean },
): Promise<{ ok?: boolean; hook?: string; fired?: unknown[]; error?: string }> {
  const api = bridge();
  if (!api?.dispatchPluginHooks) return { ok: false, error: DESKTOP_ONLY };
  return api.dispatchPluginHooks(hook, payload, options);
}

/**
 * Renderer-side call into the one plugin event table of the main process (electron/plugin-events.cjs), over
 * window.friday.dispatchPluginHooks. Not a second event bus: callers tell it what already happened at their own place.
 * What a plugin may hear, and the documented fields of each event, are decided in main; this never waits for a plugin.
 */

import { desktopApi, isDesktopApp } from "./desktop";

export { pluginFacts, pluginToolCatalog } from "./desktop";

/** Every event a plugin can hear. The order and the names are those of electron/plugin-events.cjs (a test holds them). */
export const PLUGIN_HOOKS = [
  "on-app-start",
  "on-app-quit",
  "on-turn-start",
  "on-turn-complete",
  "on-error",
  "on-idle",
  "on-skill-run",
  "on-tool-run",
  "on-workflow-run",
  "on-agent-run",
  "on-module-run",
  "on-before-tool",
  "on-file-change",
  "on-download",
  "on-clipboard",
  "on-window",
  "on-away",
  "on-return",
  "on-lock",
  "on-unlock",
  "on-power",
  "on-network",
  "on-calendar",
  "on-meeting-start",
  "on-meeting-end",
  "on-voice-start",
  "on-voice-end",
  "on-project-switch",
  "on-approval",
  "on-notice",
  "on-schedule",
] as const;

export type PluginHook = (typeof PLUGIN_HOOKS)[number];

/** Fire-and-forget so a plugin cannot stall a chat turn or idle cycle. */
export function dispatchPluginHook(hook: PluginHook, payload: Record<string, unknown> = {}): void {
  if (!isDesktopApp()) return;
  try {
    void desktopApi()
      ?.dispatchPluginHooks?.(hook, payload)
      .catch(() => {});
  } catch {
    /* a payload that cannot be sent is not worth a turn */
  }
}

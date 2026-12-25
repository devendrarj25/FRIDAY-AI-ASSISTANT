/**
 * FRIDAY · tools/text
 *
 * Real capability source: discovers every folder under `tools/text/`
 * on disk and registers it with the shared capability registry, so the UI and
 * the Core Brain see exactly what is installed — no hardcoded entries.
 */
import {
  capabilities,
  createTreeSource,
  type CapabilityEntry,
  type TreeSourceModule,
} from "../../core/discovery";
import type { ModuleContext } from "../../core/types";

export type TextModule = TreeSourceModule;

export const textModule: TextModule = createTreeSource("tools", "text");

/** Current on-disk entries for this folder. */
export const listToolsText = (): CapabilityEntry[] => textModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsText = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/text");
  return listToolsText();
};

export default textModule;

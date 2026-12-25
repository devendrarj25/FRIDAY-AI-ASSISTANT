/**
 * FRIDAY · tools/data
 *
 * Real capability source: discovers every folder under `tools/data/`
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

export type DataModule = TreeSourceModule;

export const dataModule: DataModule = createTreeSource("tools", "data");

/** Current on-disk entries for this folder. */
export const listToolsData = (): CapabilityEntry[] => dataModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsData = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/data");
  return listToolsData();
};

export default dataModule;

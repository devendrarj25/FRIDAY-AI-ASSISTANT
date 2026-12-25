/**
 * FRIDAY · tools/productivity
 *
 * Real capability source: discovers every folder under `tools/productivity/`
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

export type ProductivityModule = TreeSourceModule;

export const productivityModule: ProductivityModule = createTreeSource("tools", "productivity");

/** Current on-disk entries for this folder. */
export const listToolsProductivity = (): CapabilityEntry[] => productivityModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsProductivity = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/productivity");
  return listToolsProductivity();
};

export default productivityModule;

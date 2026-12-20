/**
 * FRIDAY · tools/math
 *
 * Real capability source: discovers every folder under `tools/math/`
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

export type MathModule = TreeSourceModule;

export const mathModule: MathModule = createTreeSource("tools", "math");

/** Current on-disk entries for this folder. */
export const listToolsMath = (): CapabilityEntry[] => mathModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsMath = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/math");
  return listToolsMath();
};

export default mathModule;

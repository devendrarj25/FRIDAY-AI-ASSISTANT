/**
 * FRIDAY · tools/media
 *
 * Real capability source: discovers every folder under `tools/media/`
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

export type MediaModule = TreeSourceModule;

export const mediaModule: MediaModule = createTreeSource("tools", "media");

/** Current on-disk entries for this folder. */
export const listToolsMedia = (): CapabilityEntry[] => mediaModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsMedia = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/media");
  return listToolsMedia();
};

export default mediaModule;

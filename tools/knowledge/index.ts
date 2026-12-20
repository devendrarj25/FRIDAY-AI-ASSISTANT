/**
 * FRIDAY · tools/knowledge
 *
 * Real capability source: discovers every folder under `tools/knowledge/`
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

export type KnowledgeModule = TreeSourceModule;

export const knowledgeModule: KnowledgeModule = createTreeSource("tools", "knowledge");

/** Current on-disk entries for this folder. */
export const listToolsKnowledge = (): CapabilityEntry[] => knowledgeModule.scan();

/** Re-scan after a file was added or removed. */
export const refreshToolsKnowledge = (ctx?: ModuleContext): CapabilityEntry[] => {
  if (ctx?.root) capabilities.setRoot(ctx.root);
  capabilities.refresh("tools/knowledge");
  return listToolsKnowledge();
};

export default knowledgeModule;

/**
 * FRIDAY · what typed slots are resolved against
 *
 * slot-understanding.ts finds the target of "chrome kholo", "use qwen for coding", "fix ollama". This module hands it
 * the real registries to resolve that target against, read when a turn is understood and never copied: the apps FRIDAY
 * has a profile for (config/app-profiles.json), her models (local, and cloud only while free: a paid or unknown-cost
 * model is never offered), her runners, and the folders of her own root (config/project-structure.json). A target that
 * fits more than one entry stays unresolved and is asked about; nothing is guessed.
 */

import { runtimeSnapshot } from "../capability-runtime";
import { modelRegistry } from "../model-registry";
import { visibleRunners } from "../runner-status";
import { appProfiles } from "../self/app-profiles";
import { setSlotResolvers, type SlotResolvers } from "./slot-understanding";

type Layout = { trees?: Record<string, { folders?: string[] }> };

/** The layout names every place of the root and is far too big for the first screen: it comes right after the brain starts. */
let layout: Layout = {};
export async function loadLayout(): Promise<void> {
  layout = (await import("../../../../config/project-structure.json")).default as Layout;
}

/** The folders of the source layout, relative to the FRIDAY root, with no user path in them. */
export function layoutFolders(): string[] {
  const out = new Set<string>();
  for (const tree of Object.values(layout.trees ?? {}))
    for (const folder of tree.folders ?? [])
      if (folder && !folder.startsWith("..")) out.add(folder);
  return [...out];
}

export function slotResolvers(): SlotResolvers {
  return {
    app: () => appProfiles().profiles.map((profile) => profile.name),
    model: () =>
      modelRegistry
        .getSnapshot()
        .models.filter((model) => model.type === "local" || model.access === "free")
        .map((model) => model.label),
    runner: () => visibleRunners(runtimeSnapshot().status).map((row) => row.name),
    folder: () => layoutFolders(),
  };
}

/** Called once when the brain starts. */
export function installSlotResolvers(): void {
  setSlotResolvers(slotResolvers());
  // Without it a folder is not recognised by name, and she asks: never a reason to stop the start.
  void loadLayout().catch(() => undefined);
}

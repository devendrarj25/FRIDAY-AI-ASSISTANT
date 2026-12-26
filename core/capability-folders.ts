/**
 * FRIDAY · core/capability-folders
 *
 * One module for each folder of the capability trees (agents, skills, tools, modules, plugins, workflows, models): it lists
 * what lies on the disk in that folder right now. The folders come from TREES of electron/friday-contract.cjs, so a new
 * segment needs no file here and none in the folder itself. The folders of the owner hold only what is his.
 */
import { TREES, createTreeSource, type CapabilityTree, type TreeSourceModule } from "./discovery";

/** The module of every segment of one tree, and of its loose manifests. */
export function treeModules(tree: CapabilityTree): TreeSourceModule[] {
  return [...TREES[tree].segments, "manifests"].map((segment) => createTreeSource(tree, segment));
}

/** The modules of all trees, in the order of the contract. */
export const CAPABILITY_FOLDERS: TreeSourceModule[] = (
  Object.keys(TREES) as CapabilityTree[]
).flatMap(treeModules);

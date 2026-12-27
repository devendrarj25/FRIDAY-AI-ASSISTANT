import { buildCapabilityGroups, type CapabilityGroup } from "./capabilities";
import { useCapabilities } from "./capability-trees";
import { useWorkspaceScan } from "./desktop";
import { useModels } from "./use-models";

type Inputs = Parameters<typeof buildCapabilityGroups>;
let held: { inputs: Inputs; groups: CapabilityGroup[] } | null = null;

/** The list for these inputs, built once however many readers ask. */
function groupsOf(...inputs: Inputs): CapabilityGroup[] {
  if (!held || held.inputs.some((value, i) => value !== inputs[i])) {
    held = { inputs, groups: buildCapabilityGroups(...inputs) };
  }
  return held.groups;
}

/** The capability catalog, built from what really exists; the menus and the suggestions read the same list object. */
export function useCapabilityGroups(): CapabilityGroup[] {
  const modelsState = useModels();
  const scan = useWorkspaceScan();
  const listing = useCapabilities();
  return groupsOf(modelsState, scan, listing.supported ? listing.items : undefined);
}

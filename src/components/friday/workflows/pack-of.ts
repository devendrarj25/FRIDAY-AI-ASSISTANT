/** A listed workflow as its manifest, and as a draft for the builder. Pure. */
import {
  normalizeWorkflowSteps,
  workflowExtras,
  type WorkflowDraft,
  type WorkflowPackManifest,
} from "@/lib/friday/brain/workflow-forge";
import {
  normalizeTriggers,
  stepsRisk,
  type WorkflowTrigger,
} from "@/lib/friday/brain/workflow-model";
import type { CapabilityItem } from "@/lib/friday/capability-trees";

const ON_DEMAND = "on demand";

/** Everything that starts it, the older one-line schedule too. */
export const triggersOf = (pack: WorkflowPackManifest): WorkflowTrigger[] =>
  normalizeTriggers(pack.triggers, pack.schedule);

export function packOf(item: CapabilityItem): WorkflowPackManifest {
  return {
    id: item.id,
    name: item.name,
    description: item.description || item.summary || "",
    category: item.category || item.segment || "saved",
    schedule: item.schedule || ON_DEMAND,
    steps: normalizeWorkflowSteps(item.steps),
    risk: item.risk,
    enabled: item.enabled,
    origin: item.origin,
    ...workflowExtras(item as unknown as Record<string, unknown>),
  };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** An installed workflow in the builder. As a copy it is a new one with another name, and the first stays as it is. */
export function draftOf(pack: WorkflowPackManifest, asCopy = false): WorkflowDraft {
  const { enabled: _enabled, origin: _origin, id, schedule, triggers, ...rest } = copy(pack);
  const all = normalizeTriggers(triggers, schedule);
  return {
    ...rest,
    ...(asCopy
      ? // The words that call the first one stay with it.
        { name: `${pack.name} copy`, phrases: [], aliases: [] }
      : { id }),
    // One list of triggers in the editor: the older one-line schedule is one of them.
    schedule: ON_DEMAND,
    ...(all.length ? { triggers: all } : {}),
  };
}

/** The draft as a workflow that can be previewed before it is saved. */
export const packOfDraft = (draft: WorkflowDraft): WorkflowPackManifest => ({
  ...draft,
  id: draft.id ?? "workflows/saved/draft",
  risk: stepsRisk(draft.steps),
  enabled: true,
});

/** A manifest from outside (an n8n export that main turned into steps) as a new draft. */
export function draftFromPack(raw: Record<string, unknown>): WorkflowDraft {
  const { id: _id, ...draft } = draftOf({
    id: "",
    name: String(raw["name"] ?? "Workflow"),
    description: String(raw["description"] ?? raw["summary"] ?? ""),
    category: String(raw["category"] ?? "saved"),
    schedule: String(raw["schedule"] ?? ON_DEMAND),
    steps: normalizeWorkflowSteps(raw["steps"]),
    risk: "safe",
    enabled: false,
    ...workflowExtras(raw),
  });
  return draft;
}

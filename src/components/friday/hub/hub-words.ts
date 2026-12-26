/** The Hub's states in plain words. Pure. */
import type { Tone } from "@/components/friday/tones";
import type { HubHealth, HubKind, HubResource, HubSource } from "@/lib/friday/hub-engine";

export const KIND_WORD: Record<HubKind, string> = {
  model: "Model",
  tool: "Tool",
  skill: "Skill",
  agent: "Agent",
  module: "Module",
  plugin: "Plugin",
  workflow: "Workflow",
  runtime: "Program",
  unknown: "Files",
};

export const SOURCE_WORD: Record<HubSource, string> = {
  github: "GitHub",
  zip: "Zip",
  folder: "Folder",
  file: "File",
};

const HEALTH: Record<HubHealth, string> = {
  ready: "works",
  testing: "being tested",
  degraded: "needs a look",
  failed: "failed its test",
  unknown: "not tested yet",
};
export const healthWord = (health: HubHealth): string => HEALTH[health];

/** One chip for a package: its step before it is installed, how it does after. */
export function statusWord(resource: HubResource): { label: string; tone: Tone } {
  switch (resource.status) {
    case "inspecting":
      return { label: "being inspected", tone: "primary" };
    case "awaiting-approval":
      return { label: "waits for your yes", tone: "warning" };
    case "installing":
      return { label: "installing", tone: "primary" };
    case "failed":
      return { label: "failed", tone: "destructive" };
    default:
      if (resource.health === "testing") return { label: "being tested", tone: "primary" };
      if (resource.health === "failed" || resource.health === "degraded")
        return { label: healthWord(resource.health), tone: "warning" };
      return resource.active ? { label: "on", tone: "accent" } : { label: "off", tone: "muted" };
  }
}

export type HubFilter = "all" | "waiting" | "installed" | "attention";

export function matchesHub(resource: HubResource, filter: HubFilter, text: string): boolean {
  const attention =
    resource.status === "failed" || resource.health === "failed" || resource.health === "degraded";
  if (filter === "waiting" && resource.status !== "awaiting-approval") return false;
  if (filter === "installed" && resource.status !== "installed") return false;
  if (filter === "attention" && !attention) return false;
  const wanted = text.trim().toLowerCase();
  return (
    !wanted ||
    `${resource.name} ${resource.origin} ${KIND_WORD[resource.kind]}`.toLowerCase().includes(wanted)
  );
}

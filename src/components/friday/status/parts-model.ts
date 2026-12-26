/** FRIDAY's parts as a list the owner can narrow: names, order, what counts as a problem, and the page that owns each. */
import type { FilterChoice } from "@/components/friday/capability/CapabilityToolbar";
import { DOCTOR_ADDRESS } from "@/lib/friday/doctor-sections";
import type { MapEntry, MapGroup, MapStatus } from "@/lib/friday/system-map";
import type { PartStatus } from "@/lib/friday/status-sections";

export const GROUP_NAME: Record<MapGroup, string> = {
  runtime: "Runtime",
  environment: "Environment",
  models: "Models",
  memory: "Memory",
  skills: "Skills",
  tools: "Tools",
  services: "Services",
  capability: "Abilities",
  development: "Development",
  governance: "Governance",
};

export const STATUS_NAME: Record<MapStatus, string> = {
  ready: "Ready",
  running: "Running",
  degraded: "Degraded",
  idle: "Idle",
  stopped: "Offline",
  missing: "Missing",
  unknown: "Unknown",
};

const PROBLEMS: readonly MapStatus[] = ["missing", "stopped", "degraded"];
/** Problems first, the worst on top; what was never set up last. */
const RANK: Record<MapStatus, number> = {
  missing: 0,
  stopped: 1,
  degraded: 2,
  unknown: 3,
  running: 4,
  ready: 5,
  idle: 6,
};

export const isPartProblem = (entry: Pick<MapEntry, "status">): boolean =>
  PROBLEMS.includes(entry.status);

const inStatus: Record<PartStatus, (entry: MapEntry) => boolean> = {
  used: (entry) => entry.status !== "idle",
  problems: isPartProblem,
  idle: (entry) => entry.status === "idle",
  all: () => true,
};

const STATUS_TABS: readonly { key: PartStatus; label: string }[] = [
  { key: "used", label: "In use" },
  { key: "problems", label: "Needs attention" },
  { key: "idle", label: "Not set up" },
  { key: "all", label: "All" },
];

export type PartFilter = { status: PartStatus; group: string; query: string };

/** The rows a filter leaves, problems first, then by name. Pure. */
export function shownParts(entries: readonly MapEntry[], filter: PartFilter): MapEntry[] {
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return entries
    .filter(
      (entry) =>
        inStatus[filter.status](entry) &&
        (filter.group === "all" || entry.group === filter.group) &&
        words.every((word) =>
          `${entry.label} ${entry.id} ${entry.detail} ${GROUP_NAME[entry.group]} ${STATUS_NAME[entry.status]}`
            .toLowerCase()
            .includes(word),
        ),
    )
    .sort((a, b) => RANK[a.status] - RANK[b.status] || a.label.localeCompare(b.label));
}

const matches = (entries: readonly MapEntry[], filter: PartFilter) =>
  shownParts(entries, filter).length;

/** The status chips; each number is what its press shows with the other filters kept. Pure. */
export const partStatusTabs = (entries: readonly MapEntry[], filter: PartFilter): FilterChoice[] =>
  STATUS_TABS.map(({ key, label }) => ({
    key,
    label: `${label} (${matches(entries, { ...filter, status: key })})`,
  }));

/** The group chips of the groups that have a part. Pure. */
export function partGroupTabs(entries: readonly MapEntry[], filter: PartFilter): FilterChoice[] {
  const present = (Object.keys(GROUP_NAME) as MapGroup[]).filter((group) =>
    entries.some((entry) => entry.group === group),
  );
  return [
    { key: "all", label: "All groups" },
    ...present.map((group) => ({
      key: group,
      label: `${GROUP_NAME[group]} (${matches(entries, { ...filter, group })})`,
    })),
  ];
}

const OWNER: Record<MapGroup, string> = {
  runtime: "/settings?section=updates",
  environment: "/install-manager",
  models: "/models",
  memory: "/memory",
  skills: "/skills",
  tools: "/tools",
  services: "/doctor",
  capability: "/self-management?section=tests&part=abilities",
  development: "/self-management?section=health&part=source",
  governance: "/self-management?section=autonomy&part=approvals",
};

/** The page where a part is set up or repaired. Pure. */
export function ownerRouteOf(entry: Pick<MapEntry, "id" | "group">): string {
  if (entry.id.startsWith("models/provider/")) return "/models?section=cloud";
  // A check of this PC opens itself in Setup & Doctor.
  if (entry.id.startsWith("services/"))
    return DOCTOR_ADDRESS.route({ section: "checks", item: entry.id.slice("services/".length) });
  if (entry.id === "development/tasks") return "/self-management?section=ledger&part=tasks";
  if (entry.id === "governance/data-egress") return "/settings?section=security";
  return OWNER[entry.group];
}

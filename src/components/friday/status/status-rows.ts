/** The rows of Detailed Status, from what each owner reported. No number is made up: nothing installed says so. */
import type { useCapabilityCards } from "@/lib/friday/capability-trees";
import type { StartupState } from "@/lib/friday/startup";
import {
  brainCoreStatus,
  checkedText,
  discoveryStatus,
  modelsPresence,
  presenceStatus,
} from "@/lib/friday/status-presentation";

export type StatusRow = {
  name: string;
  status: string;
  details: string;
  checked: string;
  /** The page that shows or repairs it. */
  route: string;
};

type Caps = Pick<
  ReturnType<typeof useCapabilityCards>,
  "counts" | "supported" | "items" | "scannedAt"
>;

export type StatusFacts = {
  connected: boolean;
  running: number;
  failed: number;
  /** Checks of this PC that failed (Setup & Doctor). */
  faults: number;
  memories: number;
  installedModels: number;
  modelsAt: number | null;
  kernelAt: number | null;
  caps: Caps;
  /** Only the desktop app has a verified start. */
  startup: StartupState | null;
};

const SERVICE: Record<string, string> = {
  running: "Online",
  started: "Online",
  repaired: "Recovered",
};
const START: Record<string, string> = { ready: "Ready", degraded: "Degraded" };

export function statusRows(facts: StatusFacts): StatusRow[] {
  const { caps, connected, failed, startup } = facts;
  const brain = brainCoreStatus(connected, facts.running);
  const at = checkedText(facts.kernelAt);
  const { faults } = facts;
  const wrong = [
    ...(faults ? [`${faults} failed check${faults === 1 ? "" : "s"}`] : []),
    ...(failed ? [`${failed} failed task${failed === 1 ? "" : "s"}`] : []),
  ];
  const scanned = checkedText(caps.scannedAt);
  const tree = (name: string, key: string): StatusRow => ({
    name,
    status: presenceStatus(caps.counts[key]?.enabled ?? 0),
    details: `${caps.counts[key]?.enabled ?? 0} of ${caps.counts[key]?.total ?? 0} enabled`,
    checked: scanned,
    route: `/${key}`,
  });
  return [
    {
      name: "Brain Core",
      status: brain.status,
      details: brain.details,
      checked: at,
      route: "/brain",
    },
    {
      name: "Memory System",
      status: facts.memories ? "Ready" : "Idle",
      details: `${facts.memories} records stored`,
      checked: at,
      route: "/memory",
    },
    tree("Agents", "agents"),
    tree("Plugins", "plugins"),
    {
      name: "Models",
      status: modelsPresence(facts.installedModels).status,
      details: facts.installedModels
        ? `${facts.installedModels} ${facts.installedModels === 1 ? "model" : "models"} installed`
        : "no models installed",
      checked: checkedText(facts.modelsAt),
      route: "/models",
    },
    tree("Workflows", "workflows"),
    {
      name: "Capability Discovery",
      status: discoveryStatus(caps.supported),
      details: caps.supported
        ? caps.scannedAt
          ? `${caps.items.length} capabilities found`
          : "not scanned yet"
        : "desktop app only",
      checked: scanned,
      route: "/status?section=wiring",
    },
    {
      name: "System Health",
      status: !connected ? "Offline" : wrong.length ? "Degraded" : "Ready",
      details: !connected ? "kernel not connected" : wrong.join(" · ") || "no issues detected",
      checked: at,
      route: faults ? "/doctor" : failed ? "/tasks?section=activity" : "/self-management",
    },
    ...(startup
      ? [
          {
            name: "Startup Flow",
            status: START[startup.state] ?? "Failed",
            details:
              [...startup.blockers, ...startup.warnings].join(" · ") ||
              `verified in ${Math.round((startup.ms ?? 0) / 100) / 10}s`,
            checked: checkedText(startup.at),
            route: "/doctor",
          },
          ...startup.services.map((service) => ({
            name: `Service · ${service.name}`,
            status: SERVICE[service.state] ?? "Offline",
            details: service.detail,
            checked: checkedText(startup.at),
            route: "/doctor",
          })),
        ]
      : []),
  ];
}

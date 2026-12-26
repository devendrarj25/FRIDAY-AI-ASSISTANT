/** How an automation stands, in one word. */
import { StatusPill } from "@/components/friday/ui";
import type { Automation } from "@/lib/friday/automations";

const SAID = {
  on: { label: "on", tone: "accent" },
  paused: { label: "paused", tone: "muted" },
  attention: { label: "look at it", tone: "warning" },
  ready: { label: "off", tone: "muted" },
} as const;

export const StatePill = ({ row }: { row: Pick<Automation, "state" | "why"> }) => (
  <span title={row.why || undefined}>
    <StatusPill {...SAID[row.state]} />
  </span>
);

/** The state of one service in a word. "Connected" is said only after the service itself accepted the keys. */
import { StatusPill } from "@/components/friday/ui";
import type { Connector } from "@/lib/friday/connectors";

export function ServiceStatePill({ service }: { service: Connector }) {
  if (service.connected)
    return <StatusPill label="Connected" tone={service.lastError ? "warning" : "accent"} />;
  if (service.lastError) return <StatusPill label="Failed" tone="destructive" />;
  if (service.configured) return <StatusPill label="Not verified" tone="warning" />;
  return <StatusPill label="Not set up" tone="muted" />;
}

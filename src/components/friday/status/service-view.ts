/** Which of the probed services FRIDAY needs, and how a local engine that is not started is said. */
import { serviceTone, type ServiceRecord } from "@/lib/friday/use-service-health";

const CORE = ["kernel", "workspace", "database"];

/** FRIDAY cannot work without these. A local model engine is the owner's choice: off is no fault. */
export const isCoreService = (service: Pick<ServiceRecord, "id">): boolean =>
  CORE.includes(service.id);

export function serviceView(service: ServiceRecord): {
  label: string;
  tone: "accent" | "warning" | "destructive" | "muted";
  detail: string;
} {
  if (!isCoreService(service) && service.state === "offline")
    return { label: "Not running", tone: "muted", detail: "not started on this PC" };
  return {
    label: serviceTone(service.state),
    tone: (
      { online: "accent", degraded: "warning", offline: "destructive", unknown: "muted" } as const
    )[service.state],
    detail: service.detail || "—",
  };
}

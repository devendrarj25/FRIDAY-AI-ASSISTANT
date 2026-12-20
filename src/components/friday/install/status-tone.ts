import { toneForStatus } from "@/components/friday/ui";

/**
 * The tone of a package's or a service's status on the Install Manager. "Not installed" is neutral: an optional tool
 * that is simply absent is not a failure, so it never wears the red of the shared `toneForStatus` (which other pages
 * keep). Everything else keeps the shared tone. Pure.
 */
export const statusTone = (status: string): ReturnType<typeof toneForStatus> =>
  status.trim().toLowerCase() === "not installed" ? "muted" : toneForStatus(status);

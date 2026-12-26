/** The sections of Logs and its address: `/logs?section=&status=&item=`; `status` is the level of the live stream. */
import { sectionLink } from "./section-link";

export const LOG_FILTERS = ["all", "error", "warn", "info", "debug"] as const;
export type LogFilter = (typeof LOG_FILTERS)[number];

export const LOGS_ADDRESS = sectionLink({
  path: "/logs",
  sections: [
    { key: "live", label: "Live" },
    { key: "calls", label: "Calls" },
    { key: "files", label: "Files" },
  ],
  statuses: LOG_FILTERS,
});
export type LogsSection = (typeof LOGS_ADDRESS.sections)[number]["key"];

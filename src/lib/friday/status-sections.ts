/**
 * The FRIDAY Status page's sections and its address: `/status?section=`; `status` narrows the list of parts, `item` opens
 * one of them, `group` keeps one group.
 */
import { sectionLink, withOwn } from "./section-link";

/** What the list of FRIDAY's parts can be narrowed to. */
export const PART_STATUSES = ["used", "problems", "idle", "all"] as const;
export type PartStatus = (typeof PART_STATUSES)[number];

export const STATUS_ADDRESS = withOwn(
  sectionLink({
    path: "/status",
    sections: [
      { key: "overview", label: "Overview" },
      { key: "subsystems", label: "Subsystems" },
      { key: "runtimes", label: "Runtimes" },
      { key: "wiring", label: "Wiring" },
    ],
    statuses: PART_STATUSES,
  }),
  ["group"],
);

export type StatusSection = (typeof STATUS_ADDRESS)["defaultSection"];

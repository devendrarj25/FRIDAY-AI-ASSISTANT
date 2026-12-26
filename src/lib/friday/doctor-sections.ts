/**
 * The sections of Setup & Doctor and its address: `/doctor?section=&status=&item=`. `status` is the filter of the check
 * list, `item` the id of the open check.
 */
import { sectionLink } from "./section-link";

export const DOCTOR_FILTERS = [
  "all",
  "problems",
  "warnings",
  "healthy",
  "fixable",
  "owner",
  "optional",
] as const;
export type DoctorFilter = (typeof DOCTOR_FILTERS)[number];

export const DOCTOR_ADDRESS = sectionLink({
  path: "/doctor",
  sections: [
    { key: "now", label: "Needs you" },
    { key: "checks", label: "All checks" },
    { key: "permissions", label: "Permissions" },
    { key: "repairs", label: "Repairs" },
    { key: "guide", label: "Install guide" },
  ],
  statuses: DOCTOR_FILTERS,
  details: [
    { key: "overview", label: "Overview" },
    { key: "measured", label: "Measured" },
    { key: "log", label: "Repair log" },
  ],
});
export type DoctorSection = (typeof DOCTOR_ADDRESS.sections)[number]["key"];

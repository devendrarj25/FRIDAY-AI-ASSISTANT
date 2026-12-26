/**
 * The Self-Management page's sections and its address: `/self-management?section=&part=`. A section that holds more than
 * one job is split into parts; the first part is shown when the address names none. In the map, `status` narrows the list
 * and `item` opens one part of FRIDAY.
 */
import { sectionLink, withOwn, type SectionDef } from "./section-link";
import { PART_STATUSES } from "./status-sections";

export const SELF_ADDRESS = withOwn(
  sectionLink({
    path: "/self-management",
    sections: [
      { key: "health", label: "Health" },
      { key: "improvements", label: "Improvements" },
      { key: "autonomy", label: "Autonomy" },
      { key: "tests", label: "Tests" },
      { key: "ledger", label: "Map & ledger" },
    ],
    statuses: PART_STATUSES,
  }),
  ["part", "group"],
);

export type SelfSection = (typeof SELF_ADDRESS)["defaultSection"];

export const SELF_PARTS = {
  health: [
    { key: "diagnosis", label: "Diagnosis" },
    { key: "atlas", label: "Self Atlas" },
    { key: "source", label: "Self-maintenance" },
  ],
  improvements: [
    { key: "proposals", label: "Proposals" },
    { key: "develop", label: "Development" },
    { key: "lifecycles", label: "Lifecycles" },
  ],
  autonomy: [
    { key: "approvals", label: "Approvals" },
    { key: "policy", label: "Policy" },
    { key: "core", label: "Autonomous core" },
  ],
  tests: [
    { key: "check", label: "Brain check" },
    { key: "abilities", label: "Abilities" },
    { key: "models", label: "Models & memory" },
    { key: "mine", label: "My tasks" },
    { key: "training", label: "Training" },
  ],
  ledger: [
    { key: "map", label: "Application map" },
    { key: "tasks", label: "Task ledger" },
    { key: "brain", label: "Brain internals" },
  ],
} as const satisfies Record<SelfSection, readonly SectionDef[]>;

export type SelfPart = (typeof SELF_PARTS)[SelfSection][number]["key"];

/** The part of a section an address asks for, or the section's first. Pure. */
export function selfPartOf(section: SelfSection, wanted: unknown): SelfPart {
  const parts: readonly { key: SelfPart }[] = SELF_PARTS[section];
  return (parts.find((part) => part.key === wanted) ?? parts[0]!).key;
}

/** The Brain page's sections and its address: `/brain?section=`. In Rules, `status` is the view and `item` an open rule. */
import { sectionLink } from "./section-link";

export const RULE_VIEWS = ["book", "ready", "try"] as const;
export type RuleViewKey = (typeof RULE_VIEWS)[number];

export const BRAIN_ADDRESS = sectionLink({
  path: "/brain",
  sections: [
    { key: "now", label: "Now" },
    { key: "rules", label: "Rules" },
    { key: "personality", label: "Personality" },
    { key: "knowledge", label: "Knowledge" },
    { key: "roles", label: "Roles & schedule" },
    { key: "improve", label: "Improve" },
    { key: "log", label: "Log" },
  ],
  statuses: RULE_VIEWS,
});

export type BrainSection = (typeof BRAIN_ADDRESS)["defaultSection"];

/**
 * The Automations page and its address: `/automations?section=&item=&status=`. An item is one row of the page,
 * `<source>:<its own id>`, or the name of a work setup.
 */
import { sectionLink } from "./section-link";

export const AUTOMATION_STATUSES = ["all", "on", "paused", "attention", "ready"] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];

export const AUTOMATIONS_ADDRESS = sectionLink({
  path: "/automations",
  sections: [
    { key: "all", label: "All" },
    { key: "week", label: "Next 7 days" },
    { key: "events", label: "Events" },
    { key: "setups", label: "Work setups" },
    { key: "upkeep", label: "Upkeep" },
    { key: "new", label: "New automation" },
    { key: "activity", label: "Activity" },
  ],
  statuses: AUTOMATION_STATUSES,
});
export type AutomationSection = (typeof AUTOMATIONS_ADDRESS.sections)[number]["key"];

/** The page opened at one automation, as text for a notice or an answer. */
export const automationRoute = (id: string): string =>
  AUTOMATIONS_ADDRESS.route({ section: "all", item: id });

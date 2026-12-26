/**
 * The sections of the Skills page and its address: `/skills?section=&item=&action=&status=`, and in Prompts one prompt
 * (`&prompt=friday/reply`) or one category (`&group=study`).
 */
import { CAPABILITY_DETAILS, sectionLink, withOwn } from "./section-link";

const [overview, ...rest] = CAPABILITY_DETAILS;

const address = sectionLink({
  path: "/skills",
  tree: "skills",
  sections: [
    { key: "skills", label: "Skills" },
    { key: "prompts", label: "Prompts" },
    { key: "learning", label: "Learning" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
  // A skill that is a method (SKILL.md) can be read, part by part.
  details: [overview, { key: "method", label: "Method" }, ...rest],
});

export const SKILLS_ADDRESS = withOwn(address, ["prompt", "group"]);

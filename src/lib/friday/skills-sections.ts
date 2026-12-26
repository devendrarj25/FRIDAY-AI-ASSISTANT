/** The sections of the Skills page and its address: `/skills?section=&item=&action=&status=`. */
import { CAPABILITY_DETAILS, sectionLink } from "./section-link";

const [overview, ...rest] = CAPABILITY_DETAILS;

export const SKILLS_ADDRESS = sectionLink({
  path: "/skills",
  tree: "skills",
  sections: [
    { key: "skills", label: "Skills" },
    { key: "learning", label: "Learning" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
  // A skill that is a method (SKILL.md) can be read, part by part.
  details: [overview, { key: "method", label: "Method" }, ...rest],
});

/** Friday Hub's sections and its address: `/hub?section=&item=<package>`. */
import { sectionLink } from "./section-link";

export const HUB_ADDRESS = sectionLink({
  path: "/hub",
  sections: [
    { key: "capabilities", label: "Capabilities" },
    { key: "changes", label: "Changes" },
    { key: "releases", label: "Releases" },
    { key: "revert", label: "Revert" },
    { key: "repositories", label: "Repositories" },
  ],
});

export type HubSection = (typeof HUB_ADDRESS)["defaultSection"];

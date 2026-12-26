/** The Sandbox page's sections and its address: `/sandbox?section=&item=<project>`. */
import { sectionLink } from "./section-link";

export const SANDBOX_ADDRESS = sectionLink({
  path: "/sandbox",
  sections: [
    { key: "projects", label: "Projects" },
    { key: "isolation", label: "Isolation" },
    { key: "runtimes", label: "Runtimes" },
    { key: "history", label: "History" },
  ],
});

export type SandboxSection = (typeof SANDBOX_ADDRESS)["defaultSection"];

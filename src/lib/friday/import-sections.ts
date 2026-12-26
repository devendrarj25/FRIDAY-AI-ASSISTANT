/** The sections of Import, Upgrade & Build and its address: `/import?section=&item=<import or run>`. */
import { sectionLink } from "./section-link";

export const IMPORT_ADDRESS = sectionLink({
  path: "/import",
  sections: [
    { key: "import", label: "Import" },
    { key: "sources", label: "Sources" },
    { key: "upgrade", label: "Self-upgrade" },
    { key: "build", label: "Build & package" },
    { key: "activity", label: "Activity" },
  ],
});

export type ImportSection = (typeof IMPORT_ADDRESS)["defaultSection"];

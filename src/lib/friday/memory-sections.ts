/** The Memory page's sections and its address: `/memory?section=`; `status` narrows the list, `item` opens a record. */
import { sectionLink } from "./section-link";

export const MEMORY_STATUSES = [
  "all",
  "pinned",
  "unverified",
  "contradiction",
  "archived",
] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const MEMORY_ADDRESS = sectionLink({
  path: "/memory",
  sections: [
    { key: "memories", label: "Memories" },
    { key: "teach", label: "Teach" },
    { key: "index", label: "Index" },
    { key: "privacy", label: "Privacy" },
    { key: "files", label: "Backup & files" },
  ],
  statuses: MEMORY_STATUSES,
});

export type MemorySection = (typeof MEMORY_ADDRESS)["defaultSection"];

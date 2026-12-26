/** The Folders page has one list; its filter is in the address: `/workspace?status=`. */
import { sectionLink } from "./section-link";

export const FOLDERS_ADDRESS = sectionLink({
  path: "/workspace",
  sections: [
    { key: "folders", label: "Folders" },
    { key: "how", label: "How it works" },
  ],
  statuses: ["all", "indexed", "skipped", "files"],
});

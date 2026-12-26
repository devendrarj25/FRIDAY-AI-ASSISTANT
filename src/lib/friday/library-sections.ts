/** The Library page's sections and its address: `/library?section=&item=&status=`. */
import { sectionLink } from "./section-link";

export const LIBRARY_ADDRESS = sectionLink({
  path: "/library",
  sections: [
    { key: "files", label: "Files" },
    { key: "collections", label: "Collections" },
    { key: "ready", label: "Ready-made" },
  ],
  statuses: ["all", "auto", "taught", "attention"],
  details: [
    { key: "preview", label: "Preview" },
    { key: "ask", label: "Ask" },
    { key: "about", label: "About" },
  ],
});

export type LibrarySection = (typeof LIBRARY_ADDRESS)["defaultSection"];
export type LibraryStatus = (typeof LIBRARY_ADDRESS)["statuses"][number];

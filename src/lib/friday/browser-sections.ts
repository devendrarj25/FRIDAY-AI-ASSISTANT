/** The side panels of the FRIDAY Browser and its address: `/browser?section=history` opens one beside the page. */
import { sectionLink } from "./section-link";

export const BROWSER_ADDRESS = sectionLink({
  path: "/browser",
  sections: [
    { key: "page", label: "Page" },
    { key: "bookmarks", label: "Bookmarks" },
    { key: "history", label: "History" },
    { key: "downloads", label: "Downloads" },
    { key: "ask", label: "Ask FRIDAY" },
    { key: "settings", label: "Browser settings" },
  ],
});

export type BrowserPanel = (typeof BROWSER_ADDRESS)["defaultSection"];

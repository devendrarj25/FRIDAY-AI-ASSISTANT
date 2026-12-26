import { createFileRoute } from "@tanstack/react-router";
import { BrowserPage } from "@/components/friday/browser/BrowserPage";
import { BROWSER_ADDRESS } from "@/lib/friday/browser-sections";

export { LIVE_GUEST_WEBPREFERENCES } from "@/components/friday/browser/browser-guest";

export const Route = createFileRoute("/browser")({
  validateSearch: BROWSER_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "FRIDAY Browser — Web" },
      {
        name: "description",
        content:
          "A real Chromium browser inside FRIDAY: tabs, bookmarks, history, downloads, find-in-page, zoom, proxy, Ask FRIDAY, and a persistent session shared with FRIDAY's own web tools.",
      },
      { property: "og:title", content: "FRIDAY Browser — Web" },
      {
        property: "og:description",
        content: "Tabs, downloads, bookmarks and one persistent session shared by you and FRIDAY.",
      },
    ],
  }),
  component: BrowserPage,
});

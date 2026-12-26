/** Install Manager. The page is components/friday/install/InstallManagerPage.tsx; its address is installer-sections.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { InstallManagerPage } from "@/components/friday/install/InstallManagerPage";
import { parseInstallSearch, type InstallLink } from "@/lib/friday/installer-sections";

export const Route = createFileRoute("/install-manager")({
  head: () => ({
    meta: [
      { title: "Install Manager — FRIDAY Console" },
      {
        name: "description",
        content:
          "Detect, verify, install, repair, update and roll back every runtime, GPU stack, library and developer tool FRIDAY depends on — from official sources only. Models and their runners live on the Models page.",
      },
      { property: "og:title", content: "Install Manager — FRIDAY Console" },
      {
        property: "og:description",
        content:
          "Live software management for the FRIDAY ecosystem: official installers, real-time download queue and honest update scopes.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // Every key is always returned (undefined when invalid): the router merges this over the raw search, so a key left
  // out would let ?section=bogus through to the page. Old keys (software, health, activity, own) land on their new
  // section.
  validateSearch: (search: Record<string, unknown>): InstallLink => {
    const link = parseInstallSearch(search);
    return { section: link.section, view: link.view, status: link.status, item: link.item };
  },
  component: InstallManagerPage,
});

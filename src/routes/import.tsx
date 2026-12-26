/** Import, Upgrade & Build. The page is components/friday/imports/ImportPage.tsx; see docs/FRIDAY_IMPORT_FORMAT.md. */
import { createFileRoute } from "@tanstack/react-router";
import { ImportPage } from "@/components/friday/imports/ImportPage";
import { IMPORT_ADDRESS } from "@/lib/friday/import-sections";

export const Route = createFileRoute("/import")({
  validateSearch: IMPORT_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Import, Upgrade & Build — FRIDAY Console" },
      {
        name: "description",
        content:
          "Upload files and folders, clone public GitHub repositories as intake, let FRIDAY recognise the code, place it locally, test and debug it, then package a ZIP or Windows EXE. FRIDAY's own GitHub repo is not edited here — that is Friday Hub.",
      },
      { property: "og:title", content: "Import, Upgrade & Build — FRIDAY Console" },
      {
        property: "og:description",
        content:
          "Self-upgrade pipeline: recognise, place, test, debug, apply locally, then build EXE / ZIP. No GitHub push from this page.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ImportPage,
});

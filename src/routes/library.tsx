/** The Library. The page is components/friday/library/LibraryPage.tsx; the files are kept by electron/library.cjs. */
import { createFileRoute } from "@tanstack/react-router";
import { LibraryPage } from "@/components/friday/library/LibraryPage";
import { LIBRARY_ADDRESS } from "@/lib/friday/library-sections";

export const Route = createFileRoute("/library")({
  head: () => ({
    meta: [
      { title: "Library — FRIDAY" },
      {
        name: "description",
        content:
          "Owner files FRIDAY uploaded, generated, or modified, and named collections of files, folders and web pages.",
      },
      { property: "og:title", content: "Library — FRIDAY" },
      { property: "og:description", content: "Local owner Library under FRIDAY_ROOT." },
    ],
  }),
  validateSearch: LIBRARY_ADDRESS.parse,
  component: LibraryPage,
});

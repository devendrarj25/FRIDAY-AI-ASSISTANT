/** Folders: the FRIDAY folder, part by part. The page is components/friday/folders/FoldersPage.tsx. */
import { createFileRoute } from "@tanstack/react-router";
import { FoldersPage } from "@/components/friday/folders/FoldersPage";
import { FOLDERS_ADDRESS } from "@/lib/friday/folder-sections";

export const Route = createFileRoute("/workspace")({
  head: () => ({
    meta: [
      { title: "Folders — FRIDAY" },
      {
        name: "description",
        content:
          "Pick FRIDAY's primary folder, review the code roots it recognised, and control auto-scan and file watching.",
      },
      { property: "og:title", content: "Folders — FRIDAY" },
      {
        property: "og:description",
        content: "Auto-detected code roots, indexed files and live change watching.",
      },
    ],
  }),
  validateSearch: FOLDERS_ADDRESS.parse,
  component: FoldersPage,
});

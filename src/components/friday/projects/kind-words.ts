import type { ProjectKind } from "@/lib/friday/project-workspace-engine";

/** What the owner reads for a project's kind. */
export const KIND_WORD: Record<ProjectKind, string> = {
  website: "Website",
  node: "Node app",
  python: "Python",
  "windows-exe": "Windows program",
  "android-apk": "Android app",
  documents: "Documents",
  mixed: "Mixed",
  other: "Other",
};

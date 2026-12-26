/** What the owner has typed for a project and not saved yet. */
import type { ProjectWorkspace } from "@/lib/friday/project-workspace-engine";

export type ProjectDraft = {
  instructions: string;
  language: string;
  stack: string;
  format: string;
  modelHint: string;
};
export const draftOf = (row: ProjectWorkspace): ProjectDraft => ({
  instructions: row.instructions,
  language: row.preferences.language,
  stack: row.preferences.stack,
  format: row.preferences.format,
  modelHint: row.preferences.modelHint ?? "",
});
export const patchOf = (row: ProjectWorkspace, draft: ProjectDraft) => ({
  instructions: draft.instructions,
  preferences: {
    ...row.preferences,
    language: draft.language,
    stack: draft.stack,
    format: draft.format,
    modelHint: draft.modelHint.trim(),
  },
});

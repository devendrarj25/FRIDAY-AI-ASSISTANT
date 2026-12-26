/** The words after "/" so far, or null when the line is no slash command (any more). Pure. */
export function slashTyped(draft: string): string | null {
  return /^\/([\p{L}\p{M}\p{N}-]*)$/u.exec(draft.trimStart())?.[1] ?? null;
}

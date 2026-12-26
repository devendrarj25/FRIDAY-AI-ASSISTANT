/** Which of the owner's prompts a "/…" in the chat box may become. Pure. */
import { byUse, type SavedPrompt } from "@/lib/friday/prompt-library";

const AS_TYPED = 6;

/** It has a word for chat and is not hidden. */
export const usable = (prompt: SavedPrompt): boolean => prompt.keyword !== "" && !prompt.hidden;

/** The prompts whose word or name begins with what was typed. Pure. */
export function promptsTyped(prompts: readonly SavedPrompt[], typed: string): SavedPrompt[] {
  const want = typed.toLowerCase();
  const starts = (prompt: SavedPrompt) =>
    prompt.keyword.toLowerCase().startsWith(want) ||
    [prompt.name, ...prompt.names].some((name) =>
      name
        .toLowerCase()
        .split(/\s+/)
        .some((word) => word.startsWith(want)),
    );
  return prompts
    .filter((prompt) => usable(prompt) && starts(prompt))
    .sort(
      (a, b) =>
        Number(b.keyword.toLowerCase().startsWith(want)) -
          Number(a.keyword.toLowerCase().startsWith(want)) || byUse(a, b),
    )
    .slice(0, AS_TYPED);
}

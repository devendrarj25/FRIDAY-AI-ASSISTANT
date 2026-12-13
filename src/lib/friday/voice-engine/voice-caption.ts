// The words a live caption adds about itself. Kept apart so the first screen does not load the voice test plan.

/** The script a heard line is written in: for the transcript's own label. */
export type ScriptLabel = "Devanagari" | "Roman" | "mixed" | "digits" | "";

export function scriptLabel(text: string): ScriptLabel {
  const value = String(text ?? "");
  const deva = /[ऀ-ॿ]/.test(value);
  const latin = /[A-Za-z]/.test(value);
  if (deva && latin) return "mixed";
  if (deva) return "Devanagari";
  if (latin) return "Roman";
  return /\d/.test(value) ? "digits" : "";
}

/** What a live caption says about itself beyond its text: still hearing or final, and the script it is written in. */
export function captionMetaWords(caption: {
  partial?: boolean;
  text: string;
  language?: string;
  who: "user" | "friday";
}): string[] {
  // Only what the ear heard carries these words; FRIDAY's own lines keep the look they have.
  if (caption.who !== "user") return [];
  const words: string[] = [caption.partial ? "hearing" : "heard"];
  const script = scriptLabel(caption.text);
  if (script) words.push(script);
  if (caption.language) words.push(caption.language);
  return words;
}

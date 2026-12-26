/** What a page calls its items. One set of words per kind, read by every part of the kit, so no part names a kind. */
import { createContext, useContext } from "react";

export interface CapabilityWords {
  /** One item as the owner names it: "tool", "plugin". */
  one: string;
  many: string;
  /** The same at the start of a sentence. */
  One: string;
  Many: string;
  /** What one row of the list is called, when that differs ("toolkit"). */
  unit: string;
  units: string;
  /** What a row is made of and what a switch turns on: a toolkit's "action"; the item itself elsewhere. */
  part: string;
  parts: string;
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function wordsOf(one: string, more: { unit?: string; part?: string } = {}): CapabilityWords {
  const unit = more.unit ?? one;
  const part = more.part ?? one;
  return {
    one,
    many: `${one}s`,
    One: capital(one),
    Many: `${capital(one)}s`,
    unit,
    units: `${unit}s`,
    part,
    parts: `${part}s`,
  };
}

/** "a tool", "an agent". */
export const aWord = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

/** "1 action", "3 actions". */
export const counted = (n: number, words: CapabilityWords) =>
  `${n} ${n === 1 ? words.part : words.parts}`;

export const TOOL_WORDS = wordsOf("tool", { unit: "toolkit", part: "action" });

export const WordsContext = createContext<CapabilityWords>(TOOL_WORDS);

export const useWords = (): CapabilityWords => useContext(WordsContext);

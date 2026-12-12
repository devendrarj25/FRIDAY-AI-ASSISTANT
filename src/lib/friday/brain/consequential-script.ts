/**
 * FRIDAY · the consequential check, in every script
 *
 * `isConsequential` (action-risk.ts, protected policy) reads English and Roman Hindi. A spoken Hindi turn reaches the
 * brain in Devanagari ("सब फाइलें हटा दो", "यह ऐप इंस्टॉल करो", "पीसी बंद कर दो"), where that check sees nothing.
 * This module is the additive layer callers consult: a line is consequential when the protected check says so, or
 * when the shared lexicon finds a delete, install, run, shutdown, send or pay verb in it. The set only grows, and a
 * question about the thing ("क्या डिलीट करना सुरक्षित है", "kaise install karte hain") is not an order, the same
 * guard the English path uses.
 */

import { isConsequential } from "./action-risk";
import {
  consequentialGroup,
  looksLikeQuestion,
  ROMAN_HI_CONSEQUENTIAL,
  ROMAN_HI_SCRIPTS,
  type LexGroupId,
} from "./lexicon";

/** The lexicon verb group that makes a non-English line consequential, or null. A question is never one. */
export function scriptConsequentialGroup(text: string): LexGroupId | null {
  const value = String(text ?? "");
  if (!value.trim() || looksLikeQuestion(value)) return null;
  return consequentialGroup(value);
}

/** True when the line asks to change the PC, send something out or spend money, in English, Hinglish or Devanagari. */
export function isConsequentialAnyScript(text: string): boolean {
  if (isConsequential(text)) return true;
  const value = String(text ?? "");
  if (!value.trim() || looksLikeQuestion(value)) return false;
  // A line with a non-ASCII letter adds every verb group; plain English is left to the protected check.
  if (/\P{ASCII}/u.test(value)) return scriptConsequentialGroup(value) !== null;
  // A Roman Hindi order ("pc band kar do", "file hatao") has no non-ASCII letter: read it with the Hindi words only.
  return consequentialGroup(value, ROMAN_HI_SCRIPTS, ROMAN_HI_CONSEQUENTIAL) !== null;
}

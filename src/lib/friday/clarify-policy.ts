/**
 * One question, and only when guessing would cost more than asking.
 *
 * The price of a wrong guess comes from what the request would do (`riskOf`: the protected consequential check,
 * extended to every script) and whether it could be undone; the sureness comes from the reading's confidence and the
 * catalog margin (two intents that tie are not sure). When the two best readings are known, the question names both
 * in the owner's language so a one-word answer settles it. Without readings the older plain question is kept.
 */

import { consequentialGroup, type LexGroupId } from "./brain/lexicon";
import { isConsequentialAnyScript } from "./brain/consequential-script";
import type { Register } from "./response-policy";

export type ActionEffect = "read" | "write" | "exec";

/** The verbs that cannot be taken back once done: a sent message, a deleted file, a payment, a shutdown. */
const IRREVERSIBLE: readonly LexGroupId[] = ["delete", "send", "pay", "shutdown"];
const EXEC: readonly LexGroupId[] = ["run", "install", "shutdown"];

/** What a request would do: read (nothing changes), write (changes something or sends it out), exec (runs or installs). */
export function riskOf(text: string): ActionEffect {
  const group = consequentialGroup(text);
  if (group && isConsequentialAnyScript(text)) return EXEC.includes(group) ? "exec" : "write";
  return isConsequentialAnyScript(text) ? "write" : "read";
}

/** True when what the request would do cannot be undone. */
export function isIrreversible(text: string): boolean {
  const group = consequentialGroup(text);
  return Boolean(group && IRREVERSIBLE.includes(group) && isConsequentialAnyScript(text));
}

/** The price of a wrong guess for this request: 1 for a read, more for a change, most when it cannot be undone. */
export function costWrongFor(text: string): number {
  if (riskOf(text) === "read") return 1;
  return isIrreversible(text) ? 8 : 5;
}

/** The older plain question, kept word for word when no two readings are known. */
const WHICH = "Which one should I use?";

function twoReadings(a: string, b: string, register: Register): string {
  if (register === "hi") return `क्या आपका मतलब ${a} था या ${b}?`;
  if (register === "hinglish") return `Aapka matlab ${a} tha ya ${b}?`;
  return `Did you mean ${a} or ${b}?`;
}

export function clarificationChoice(input: {
  confidence: number;
  costWrong: number;
  costAsk: number;
  /** Best intent weight minus the runner-up's. 0 or less means the words do not choose between two readings. */
  margin?: number;
  /** False when the action cannot be undone: the bar for guessing rises. */
  reversible?: boolean;
  /** The two best readings, named for the owner. */
  readings?: [string, string];
  register?: Register;
}): { ask: boolean; assumption: string | null; question: string | null } {
  let confidence = input.confidence;
  if (input.margin !== undefined && input.margin <= 0) confidence = Math.min(confidence, 0.5);
  const bar = input.reversible === false ? 0.75 : 0.6;
  const ask = input.costWrong > input.costAsk && confidence < bar;
  if (ask) {
    const register = input.register ?? "en";
    const [first, second] = input.readings ?? [];
    return {
      ask: true,
      assumption: null,
      question: first && second ? twoReadings(first, second, register) : WHICH,
    };
  }
  return {
    ask: false,
    assumption:
      confidence >= bar
        ? "I'll proceed with the last named thing."
        : "I'll use the safer local choice.",
    question: null,
  };
}

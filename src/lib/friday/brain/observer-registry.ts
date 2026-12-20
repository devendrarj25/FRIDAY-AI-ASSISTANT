/**
 * FRIDAY · the observers that answer from her own state, in the order they are asked
 *
 * baselineRespond (chat, voice and Auto share it) hands a question to the module that owns the facts: the self-model
 * for her own parts and documents, PC awareness for hardware, software, apps and ports, the decision trace for "why did
 * you do that", the learning summary for "what have you learned". Each owner brings a pattern, and a pattern added later
 * can steal a phrase an older owner answered. This is the one list of those owners, in ladder order, each with the probe
 * the ladder uses, so a test can say which observer claims a phrase and that no second one does.
 *
 * It is an index and an ordering contract: the answers still come from the owners, and the ladder in
 * baseline-responder.ts keeps its order (self, PC, decision, learning). Add an observer here with its probe and a row
 * in core/__tests__/observer-order.test.ts, and a regex that steals an older phrase fails that test.
 */

import { pcAwarenessKind } from "./apps-observe";
import { DECISION_ASK, LEARNING_ASK } from "./decision-trace";
import { selfTopic } from "./self-questions";

export type ObserverId = "self-model" | "pc-awareness" | "decision-trace" | "learning";

export type Observer = {
  id: ObserverId;
  /** What it answers, in one line. */
  answers: string;
  /** The same probe the ladder uses to claim a line. */
  claims: (text: string) => boolean;
};

/** In ladder order: the first observer that claims a line is the one baselineRespond hands it to. */
export const OBSERVERS: readonly Observer[] = [
  {
    id: "self-model",
    answers: "her own parts, pages, folders, last actions, documents and gaps",
    claims: (text) => selfTopic(text) !== null,
  },
  {
    id: "pc-awareness",
    answers:
      "this PC's hardware, Windows, installed software, running apps, ports and devices, and whether she computes on the GPU and which model sits on it",
    claims: (text) => pcAwarenessKind(text) !== null,
  },
  {
    id: "decision-trace",
    answers: "why she chose a model, a tool or a route",
    claims: (text) => DECISION_ASK.test(text),
  },
  {
    id: "learning",
    answers: "what she has learned, from the experience store",
    claims: (text) => LEARNING_ASK.test(text),
  },
];

/** Every observer that claims the line, in ladder order. More than one is a conflict the ladder resolves by order. */
export function claimants(text: string): ObserverId[] {
  const line = String(text || "");
  return OBSERVERS.filter((observer) => observer.claims(line)).map((observer) => observer.id);
}

/** The observer the ladder hands the line to, or null when none claims it. */
export function firstClaim(text: string): ObserverId | null {
  return claimants(text)[0] ?? null;
}

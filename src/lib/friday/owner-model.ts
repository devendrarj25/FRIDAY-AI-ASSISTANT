/** What the owner has said about himself. Local rows (brain/people-memory.ts), with a forget path. */

import { type OwnerCard, peopleMemory } from "./brain/people-memory";

export type { OwnerCard };

/** Reads goals, habits, people and the names he likes from one sentence of his own, and keeps them. */
export function noteOwnerUtterance(text: string): OwnerCard {
  return peopleMemory().noteUtterance(String(text || ""));
}

export function ownerSnapshot(): OwnerCard {
  return peopleMemory().snapshot();
}

export function forgetOwner(
  part: "goals" | "habits" | "people" | "vocabulary" | "all" = "all",
): void {
  peopleMemory().forget(part);
}

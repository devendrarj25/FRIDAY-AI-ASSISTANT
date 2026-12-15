/**
 * FRIDAY · one setting per behaviour: the two stored copies of "start thinking before I finish speaking".
 *
 * The behaviour had two stored keys, `voice.eagerTurn` (Settings > Voice) and `voice.ears.eagerTurn` (Listening front
 * end), and the Auto session starts a draft when EITHER is on. Both rows now write both keys, so they can never
 * disagree again. An install saved before that may hold one on and one off; it keeps the owner's "on" (the draft
 * already started in that case), and from then on the two keys move together. Pure.
 */
export type EagerCopies = {
  eagerTurn?: unknown;
  ears?: { eagerTurn?: unknown } | null | undefined;
};

/** The one value both keys should hold, and whether the stored pair disagreed. */
export function collapseEagerTurn(voice: EagerCopies): { eagerTurn: boolean; changed: boolean } {
  const own = voice.eagerTurn === true;
  const ears = voice.ears?.eagerTurn === true;
  return { eagerTurn: own || ears, changed: own !== ears };
}

/** The voice patch that writes the behaviour to both keys. */
export function eagerTurnPatch(
  on: boolean,
  ears: Record<string, unknown> | undefined,
): { eagerTurn: boolean; ears: Record<string, unknown> } {
  return { eagerTurn: on, ears: { ...(ears ?? {}), eagerTurn: on } };
}

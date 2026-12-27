import { useRef, useSyncExternalStore } from "react";
import { brain, type BrainState } from "./brain-engine";

const server: BrainState = brain.getSnapshot();

export function useBrain(): BrainState {
  return useSyncExternalStore(brain.subscribe, brain.getSnapshot, () => server);
}

/**
 * One part of the Brain's state: the component is drawn again only when that part changed. A selector that builds a new
 * object passes `isEqual`, and the previous object is kept while the new one is equal (as useAssistantSlice does).
 */
export function useBrainSlice<T>(
  select: (state: BrainState) => T,
  isEqual?: (previous: T, next: T) => boolean,
): T {
  const held = useRef<{ value: T } | null>(null);
  const read = (state: BrainState): T => {
    const next = select(state);
    if (!isEqual) return next;
    if (held.current && isEqual(held.current.value, next)) return held.current.value;
    held.current = { value: next };
    return next;
  };
  return useSyncExternalStore(
    brain.subscribe,
    () => read(brain.getSnapshot()),
    () => read(server),
  );
}

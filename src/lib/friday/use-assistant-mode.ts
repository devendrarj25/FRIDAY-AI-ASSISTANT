import { useRef, useSyncExternalStore } from "react";
import { assistantMode, type AssistantModeState } from "./assistant-mode";

const server: AssistantModeState = assistantMode.getSnapshot();

export function useAssistantMode(): AssistantModeState {
  return useSyncExternalStore(assistantMode.subscribe, assistantMode.getSnapshot, () => server);
}

/** Same keys, and every value the same by Object.is. Nothing below the first level is looked at. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => key in right && Object.is(left[key], right[key]));
}

/**
 * Re-render only when the selected value changes. React 19 compares the
 * snapshot with Object.is, so a selector that returns a string or another
 * value that keeps its identity needs nothing more. A selector that builds a
 * new object on every read passes `isEqual` (shallowEqual), and the previous
 * object is kept while the new one is equal.
 */
export function useAssistantSlice<T>(
  select: (state: AssistantModeState) => T,
  isEqual?: (previous: T, next: T) => boolean,
): T {
  const held = useRef<{ value: T } | null>(null);
  const read = (state: AssistantModeState): T => {
    const next = select(state);
    if (!isEqual) return next;
    if (held.current && isEqual(held.current.value, next)) return held.current.value;
    held.current = { value: next };
    return next;
  };
  return useSyncExternalStore(
    assistantMode.subscribe,
    () => read(assistantMode.getSnapshot()),
    () => read(server),
  );
}

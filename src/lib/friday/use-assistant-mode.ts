import { useRef, useSyncExternalStore } from "react";
import { ASSISTANT_AT_REST, assistantLive } from "./assistant-live";
import type { AssistantModeState } from "./assistant-mode";

const server: AssistantModeState = ASSISTANT_AT_REST;

export function useAssistantMode(): AssistantModeState {
  return useSyncExternalStore(assistantLive.subscribe, assistantLive.getSnapshot, () => server);
}

/**
 * Why a Hear button would stay silent now, "" when it speaks. One line for every page, and Mute is named as Mute: the
 * owner who is in Auto mode already must not be sent there.
 */
export function useHearBlocked(): string {
  return useAssistantSlice((state) =>
    state.mode !== "auto"
      ? "Hearing a voice works in Auto mode only"
      : state.muted
        ? "Voice is muted. Unmute to hear a voice"
        : "",
  );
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
    assistantLive.subscribe,
    () => read(assistantLive.getSnapshot()),
    () => read(server),
  );
}

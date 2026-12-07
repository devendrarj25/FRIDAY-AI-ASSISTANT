import { useSyncExternalStore } from "react";
import { visibilityStore, type VisibilityState } from "./visibility-store";

/** The window's visibility as React state (see visibility-store.ts). Re-renders only when it changes. */
export function useVisibilityState(): VisibilityState {
  return useSyncExternalStore(visibilityStore.subscribe, visibilityStore.get, visibilityStore.get);
}

/** True while the window is on screen. A UI-only effect keys on this to pause and resume. */
export function useVisibility(): boolean {
  return useVisibilityState().visible;
}

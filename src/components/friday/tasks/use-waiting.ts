/** The one list of open questions, followed live. The sources only the window knows join while the page is open. */
import { useEffect, useSyncExternalStore } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { readWaiting, subscribeWaiting, type WaitingItem } from "@/lib/friday/waiting";

let rows: readonly WaitingItem[] | null = null;
const NONE: readonly WaitingItem[] = [];

const store = {
  subscribe(listener: () => void) {
    rows = null;
    return subscribeWaiting(() => {
      rows = null;
      listener();
    });
  },
  get: (): readonly WaitingItem[] => (rows ??= readWaiting()),
};

export function useWaiting(): readonly WaitingItem[] {
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    const stop = deferEffect(
      () =>
        void import("@/lib/friday/waiting-sources").then(({ registerWindowSources }) => {
          if (!gone) off = registerWindowSources();
        }),
    );
    return () => {
      gone = true;
      stop();
      off?.();
    };
  }, []);
  return useSyncExternalStore(store.subscribe, store.get, () => NONE);
}

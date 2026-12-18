import { useSyncExternalStore } from "react";

/**
 * "Connect" and "Replace key" on a provider card open the Connect block with that provider chosen. The card and the form
 * are two blocks, so the choice travels through this one tiny store: a provider id and a counter, so asking for the same
 * provider twice still reacts. It carries no key and no secret.
 */
type Intent = { provider: string | null; seq: number };

let intent: Intent = { provider: null, seq: 0 };
const listeners = new Set<() => void>();

export const connectIntent = {
  ask(provider: string) {
    intent = { provider, seq: intent.seq + 1 };
    listeners.forEach((fn) => fn());
  },
  getSnapshot: (): Intent => intent,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  reset() {
    intent = { provider: null, seq: 0 };
  },
};

export function useConnectIntent(): Intent {
  return useSyncExternalStore(
    connectIntent.subscribe,
    connectIntent.getSnapshot,
    connectIntent.getSnapshot,
  );
}

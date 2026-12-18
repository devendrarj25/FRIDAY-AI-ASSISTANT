import { useEffect, useSyncExternalStore } from "react";

/**
 * A wall clock a component may read while it renders. The page reads "now" only to decide whether a time-limited paid
 * grant is still live, so the clock is one stored value that moves when a listener first attaches and when the grant is
 * due to end (one timeout, no interval). A render never calls the clock itself.
 */
let now = Date.now();
const listeners = new Set<() => void>();

const bump = () => {
  now = Date.now();
  listeners.forEach((fn) => fn());
};

function subscribe(fn: () => void) {
  if (listeners.size === 0) now = Date.now();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The time to compare against. Re-reads once `deadline` (epoch ms, 0 for none) has passed, so an ended grant closes. */
export function useClock(deadline = 0): number {
  const value = useSyncExternalStore(
    subscribe,
    () => now,
    () => now,
  );
  useEffect(() => {
    if (deadline <= value) return undefined;
    const id = window.setTimeout(bump, deadline - value + 50);
    return () => window.clearTimeout(id);
  }, [deadline, value]);
  return value;
}

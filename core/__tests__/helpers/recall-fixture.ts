/**
 * Shared set-up for the governed recall tests: a fixed corpus in the engine, the owner's store mode switched on or off
 * without a kernel, and a fake kernel that answers FTS and vector queries from a list. No clock, network or desktop.
 */
import { vi } from "vitest";

import {
  MEMORY_STORE_MODE_KEY,
  memory,
  type MemoryItem,
} from "../../../src/lib/friday/self/memory-engine";

export function teach(
  title: string,
  text: string,
  extra: Partial<Parameters<typeof memory.remember>[0]> = {},
) {
  return memory.remember({
    tier: "semantic",
    kind: "semantic",
    title,
    text,
    source: "user",
    verified: true,
    confidence: 0.9,
    ...extra,
  });
}

/** The owner's store mode as the renderer reads it. "json" (or none) is the default and means no FTS. */
export function stubStoreMode(mode: "json" | "dual" | "sqlite") {
  const local = new Map<string, string>();
  if (mode !== "json") local.set(MEMORY_STORE_MODE_KEY, JSON.stringify({ mode }));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => void local.set(key, value),
      removeItem: (key: string) => void local.delete(key),
    },
  });
}

export const ownRows = (rows: { item: MemoryItem }[]): MemoryItem[] =>
  rows.map((row) => row.item).filter((item) => item.source === "user");

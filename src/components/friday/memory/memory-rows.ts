/**
 * What the Memory page does with a row of the owner's memory (memory-list.ts joins the two stores): finding, sorting,
 * pinning, keeping, and how a single forget is taken back.
 */
import { brain } from "@/lib/friday/brain-engine";
import { forgetEverywhere } from "@/lib/friday/brain/memory-fabric";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import type { MemoryLayer } from "@/lib/friday/brain-catalog";
import type { MemoryRow } from "@/lib/friday/memory-list";
import { memory, type MemoryItem, type MemoryTier } from "@/lib/friday/self/memory-engine";
import { searchDurable, teachDurable } from "@/lib/friday/self/memory-teach";
import type { MemoryStatus } from "@/lib/friday/memory-sections";

export { memoryRows, QUICK, type MemoryRow } from "@/lib/friday/memory-list";

/** A tier, "recall" for the quick list alone, or everything. */
export type MemoryPlace = MemoryTier | "recall" | "all";
export type MemorySort = "newest" | "used" | "title";

export const hasMemoryStatus = (row: MemoryRow, status: MemoryStatus): boolean => {
  if (status === "pinned") return row.pinned;
  if (status === "unverified")
    return Boolean(row.item) && !row.verified && row.item!.tier !== "archived";
  if (status === "contradiction") return row.contradiction;
  if (status === "archived") return row.item?.tier === "archived";
  return true;
};

/**
 * The rows a search leaves, best first. The durable store ranks its own; the quick list is matched by its words, and
 * whatever holds the words as typed is found too (history the ranking leaves out). Reading only: looking a record up
 * here is no use of it, so nothing is counted.
 */
export function searchRows(
  rows: readonly MemoryRow[],
  query: string,
  items: MemoryItem[],
): MemoryRow[] {
  const wanted = query.trim();
  if (!wanted) return [...rows];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const found = searchDurable(wanted, items, "all", 1000).flatMap(
    (item) => byId.get(item.id) ?? [],
  );
  const seen = new Set(found.map((row) => row.id));
  const needle = wanted.toLowerCase();
  const words = meaningWords(wanted);
  const others = rows.flatMap((row) => {
    if (seen.has(row.id)) return [];
    const hay = `${row.title} ${row.text}`;
    const held = new Set(row.item ? [] : meaningWords(hay));
    const hits = words.filter((word) => held.has(word)).length;
    return hay.toLowerCase().includes(needle) || hits > 0 ? [{ row, hits }] : [];
  });
  return [...found, ...others.sort((a, b) => b.hits - a.hits).map((hit) => hit.row)];
}

export function sortRows(rows: MemoryRow[], sort: MemorySort): MemoryRow[] {
  const by: Record<MemorySort, (a: MemoryRow, b: MemoryRow) => number> = {
    newest: (a, b) => b.at - a.at,
    used: (a, b) => b.uses - a.uses || b.at - a.at,
    title: (a, b) => a.title.localeCompare(b.title),
  };
  return [...rows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || by[sort](a, b));
}

export const pinRow = (row: MemoryRow): void => {
  if (row.item) memory.pin(row.id);
  else brain.pin(row.id);
};

/** Forgets one record in every store. The way back teaches it again; a sensitive one has none, its words are gone. */
export function forgetRow(row: MemoryRow): (() => Promise<boolean>) | null {
  const { item } = row;
  if (!item) {
    brain.forget(row.id);
    return async () => {
      brain.remember(row.kind as MemoryLayer, row.title, row.text, row.pinned);
      return true;
    };
  }
  const { report } = forgetEverywhere(item.id);
  brain.forgetMatching(item.title, item.text);
  if (row.sensitive || !item.text) return null;
  return async () => {
    // The purge still clears the saved copies: only after that is the record written anew.
    await report.settled;
    const back = memory.remember({
      tier: item.tier,
      ...(item.kind ? { kind: item.kind } : {}),
      title: item.title,
      text: item.text,
      tags: item.tags,
      source: item.source,
      confidence: item.confidence,
      ...(item.projectId ? { projectId: item.projectId } : {}),
      ...(item.verified ? { verified: true } : {}),
      ...(item.taint ? { taint: true } : {}),
      reteach: true,
    });
    if (back.id === "withheld") return false;
    if (item.pinned && !back.pinned) memory.pin(back.id);
    return true;
  };
}

/** Takes a record of the quick list into the durable store. Throws with the reason when it is not kept. */
export function keepRow(row: MemoryRow): MemoryItem {
  return teachDurable(row.kind as MemoryLayer, row.title, row.text);
}

/** The records that disagree with this one. */
export const rivalsOf = (item: MemoryItem, items: readonly MemoryItem[]): MemoryItem[] =>
  items.filter(
    (row) => row.id !== item.id && row.contradiction && item.relatedIds?.includes(row.id),
  );

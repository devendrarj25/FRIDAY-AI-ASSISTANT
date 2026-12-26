/**
 * One list out of the two stores the owner sees as "her memory": the six-tier store, and the quick recall list of the
 * brain. A record that stands in both is shown once, as the durable one. What can be done to a row, and how a single
 * forget is taken back, is here too.
 */
import { brain, type MemoryRecord } from "@/lib/friday/brain-engine";
import { forgetEverywhere } from "@/lib/friday/brain/memory-fabric";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import type { MemoryLayer } from "@/lib/friday/brain-catalog";
import {
  memory,
  memoryTiers,
  type MemoryItem,
  type MemoryTier,
} from "@/lib/friday/self/memory-engine";
import { searchDurable, teachDurable } from "@/lib/friday/self/memory-teach";
import type { MemoryStatus } from "@/lib/friday/memory-sections";

export type MemoryRow = {
  id: string;
  title: string;
  text: string;
  /** Where it is kept, in words: "Semantic", "Quick recall". */
  place: string;
  kind: string;
  pinned: boolean;
  verified: boolean;
  contradiction: boolean;
  sensitive: boolean;
  source: string;
  uses: number;
  at: number;
  /** The durable record; absent for one that is only in the quick list. */
  item?: MemoryItem;
};

/** A tier, "recall" for the quick list alone, or everything. */
export type MemoryPlace = MemoryTier | "recall" | "all";
export type MemorySort = "newest" | "used" | "title";

export const QUICK = "Quick recall";
const TIER_LABEL = new Map(memoryTiers.map((tier) => [tier.id, tier.label]));
const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export const rowOfItem = (item: MemoryItem): MemoryRow => ({
  id: item.id,
  title: item.title,
  text: item.text,
  place: TIER_LABEL.get(item.tier) ?? item.tier,
  kind: item.kind ?? "",
  pinned: item.pinned,
  verified: item.verified === true,
  // Notes FRIDAY keeps on her own runs differ from each other by nature: only a fact is the owner's to settle.
  contradiction: item.contradiction === true && !item.source.startsWith("task/"),
  sensitive: item.sensitivity === "sensitive",
  source: item.source,
  uses: item.uses,
  at: item.updatedAt,
  item,
});

export const rowOfRecord = (record: MemoryRecord): MemoryRow => ({
  id: record.id,
  title: record.title,
  text: record.snippet,
  place: QUICK,
  kind: record.layer,
  pinned: record.pinned,
  verified: false,
  contradiction: false,
  sensitive: false,
  source: "quick recall",
  uses: 0,
  at: record.at,
});

/** Every record once: the durable ones, then what stands only in the quick list. */
export function memoryRows(
  items: readonly MemoryItem[],
  records: readonly MemoryRecord[],
): MemoryRow[] {
  const held = new Set(items.map((item) => squash(`${item.title} ${item.text}`)));
  return [
    ...items.map(rowOfItem),
    ...records
      .filter((record) => !held.has(squash(`${record.title} ${record.snippet}`)))
      .map(rowOfRecord),
  ];
}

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

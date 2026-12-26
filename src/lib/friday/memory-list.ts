/**
 * One list out of the two stores the owner sees as "her memory": the six-tier store, and the quick recall list of the
 * brain. A record that stands in both is shown once, as the durable one. Apart from the Memory page's own rows, because
 * the first screen counts them too.
 */
import type { MemoryRecord } from "./brain-engine";
import { memoryTiers, type MemoryItem } from "./self/memory-engine";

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

export const QUICK = "Quick recall";
const TIER_LABEL = new Map(memoryTiers.map((tier) => [tier.id, tier.label]));
const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

const rowOfItem = (item: MemoryItem): MemoryRow => ({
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

const rowOfRecord = (record: MemoryRecord): MemoryRow => ({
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

/**
 * What the palette finds: pages, their sections, settings, actions and every installed item, by what they are called,
 * by an older name, or by what they mean in English, Hinglish or Hindi. Pure.
 */
import { meaningWords } from "./brain/tool-phrases";

export type PaletteGroup = "Recent" | "Pages" | "Actions" | "Settings" | "Items";

export type PaletteEntry = {
  id: string;
  group: PaletteGroup;
  label: string;
  /** Said at the right: where it is, or what it is ("Tool", "Settings"). */
  kind: string;
  hint?: string;
  /** Other names and words it answers to. */
  words: readonly string[];
};

type Index = {
  label: string;
  /** The label, what it is and what it does. */
  said: string;
  saidMeaning: ReadonlySet<string>;
  /** Its other names and example phrases as well. */
  all: string;
  meaning: ReadonlySet<string>;
};
const indexes = new WeakMap<PaletteEntry, Index>();

function indexOf(entry: PaletteEntry): Index {
  const held = indexes.get(entry);
  if (held) return held;
  const said = [entry.label, entry.kind, entry.hint ?? ""];
  const all = [...said, ...entry.words];
  const index: Index = {
    label: entry.label.toLowerCase(),
    said: said.join("\n").toLowerCase(),
    saidMeaning: new Set(said.flatMap((text) => meaningWords(text))),
    all: all.join("\n").toLowerCase(),
    meaning: new Set(all.flatMap((text) => meaningWords(text))),
  };
  indexes.set(entry, index);
  return index;
}

/** How well an entry answers a search: 0 is not at all. Pure. */
export function paletteScore(entry: PaletteEntry, query: string): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const index = indexOf(entry);
  if (index.label === needle) return 100;
  if (index.label.startsWith(needle)) return 80;
  if (index.label.split(/[^\p{L}\p{M}\p{N}]+/u).some((word) => word.startsWith(needle))) return 60;
  if (index.label.includes(needle)) return 50;
  const typed = needle.split(/\s+/);
  if (typed.every((word) => index.label.includes(word))) return 45;
  if (typed.every((word) => index.said.includes(word))) return 40;
  const words = meaningWords(needle);
  const means = (meaning: ReadonlySet<string>, text: string) =>
    words.length > 0 && words.every((word) => meaning.has(word) || text.includes(word));
  if (means(index.saidMeaning, index.said)) return 35;
  if (typed.every((word) => index.all.includes(word))) return 25;
  if (means(index.meaning, index.all)) return 20;
  return 0;
}

/** Rows one group shows for a search. */
const PER_GROUP = 8;
const ORDER: readonly PaletteGroup[] = ["Recent", "Pages", "Actions", "Settings", "Items"];

/**
 * The rows for a search, group by group. With nothing typed: what was used last, then the pages and the actions; an
 * item is only named once something is typed. The group with the best answer comes first. Pure.
 */
export function paletteRows(
  entries: readonly PaletteEntry[],
  query: string,
  recent: readonly string[],
): { group: PaletteGroup; rows: PaletteEntry[] }[] {
  const typed = Boolean(query.trim());
  if (!typed) {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const last = recent.map((id) => byId.get(id)).filter((e): e is PaletteEntry => Boolean(e));
    const rest = entries.filter((entry) => !recent.includes(entry.id));
    return [
      { group: "Recent" as const, rows: last },
      { group: "Pages" as const, rows: rest.filter((e) => e.group === "Pages") },
      { group: "Actions" as const, rows: rest.filter((e) => e.group === "Actions") },
      { group: "Settings" as const, rows: rest.filter((e) => e.group === "Settings") },
    ].filter((group) => group.rows.length);
  }
  const scored = entries
    .map((entry, at) => ({ entry, at, score: paletteScore(entry, query) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at);
  return ORDER.map((group) => {
    const rows = scored.filter((row) => row.entry.group === group).slice(0, PER_GROUP);
    return { group, rows: rows.map((row) => row.entry), best: rows[0]?.score ?? 0 };
  })
    .filter((group) => group.rows.length)
    .sort((a, b) => b.best - a.best || ORDER.indexOf(a.group) - ORDER.indexOf(b.group))
    .map(({ group, rows }) => ({ group, rows }));
}

/** The used entries, newest first, with one more used. Pure. */
export const withRecent = (recent: readonly string[], id: string): string[] =>
  [id, ...recent.filter((other) => other !== id)].slice(0, 6);

/**
 * One row of a capability page, whatever its kind: the Tools view of a listed item (tool-model.ts) read for every tree.
 * An item that lists no actions of its own has one, itself, keyed by its id, so the switches, the search, the counts and
 * the run log work the same on every page. Everything here is pure.
 */
import type { CapabilityItem, CapabilityTree } from "@/lib/friday/capability-trees";
import { toolkitView, type ToolHealth, type ToolkitView } from "../tools/tool-model";

export type CapabilityKind = Exclude<CapabilityTree, "models">;
export type CapabilityView = ToolkitView & {
  /** FRIDAY advises to turn it on first. */
  recommended?: boolean;
};

/** Kinds that keep something for the owner in a place of their own (notes, counters, records). */
export const KEEPS_DATA: ReadonlySet<CapabilityTree> = new Set(["plugins", "modules"]);

/** Words the packs of one kind use for the same thing: one group each in the list, so nothing hides under its twin. */
const SAME_CATEGORY: Readonly<Record<string, string>> = {
  dev: "developer",
  code: "developer",
  coding: "developer",
  doc: "documents",
  filesystem: "files",
  ops: "system",
  finance: "money",
  markets: "money",
  legal: "law",
  office: "work",
  security: "safety",
  communication: "writing",
};

/** The group an item stands in on its page. Pure. */
export const categoryOf = (category: string): string =>
  SAME_CATEGORY[category.toLowerCase()] ?? category;

const singular = (kind: string) => kind.replace(/s$/, "");

export function capabilityView(item: CapabilityItem): CapabilityView {
  const view = toolkitView(item);
  if (item.tree === "tools") return view;
  const summary =
    item.summary || item.description ? view.summary : `${item.segment} ${singular(item.tree)}`;
  return {
    ...view,
    category: categoryOf(view.category),
    // The word of its own manifest still finds it.
    keywords: [...new Set([...view.keywords, view.category])],
    summary,
    requires: view.requires.length ? view.requires : needsOf(item),
    ...(item.recommended ? { recommended: true } : {}),
    // "Off by default" is a rule of a toolkit's actions. Here the row is the item itself: ticking it and pressing Turn
    // on is the owner's choice of exactly that item, and one that changes things still asks first.
    actions: view.single
      ? view.actions.map((action) => ({
          ...action,
          default: action.risk === "safe" ? ("on" as const) : ("ask" as const),
          phrases: view.phrases,
        }))
      : view.actions,
  };
}

/** What an item misses on this PC, by name, as the listing reports it. */
const needsOf = (item: CapabilityItem): string[] => {
  const { needs } = item as { needs?: unknown };
  return Array.isArray(needs)
    ? needs.filter((name): name is string => typeof name === "string")
    : [];
};

/**
 * The health of an item whose listing says what it misses (every kind but tools, whose programs main checks apart). An
 * item that says nothing has no health: a made-up "Ready" would be a claim.
 */
export function listedHealth(item: CapabilityItem): ToolHealth | undefined {
  if (!Array.isArray((item as { needs?: unknown }).needs)) return undefined;
  return {
    ok: needsOf(item).length === 0,
    platformOk: true,
    missing: needsOf(item).map((name) => ({ bin: name, catalogId: "", name })),
    python: [],
    network: (item.permissions ?? []).includes("network"),
  };
}

export { pinnedOf, togglePinned } from "@/lib/friday/preferences";

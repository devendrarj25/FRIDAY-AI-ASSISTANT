/**
 * One row of a capability page, whatever its kind: the Tools view of a listed item (tool-model.ts) read for every tree.
 * An item that lists no actions of its own has one, itself, keyed by its id, so the switches, the search, the counts and
 * the run log work the same on every page. Everything here is pure.
 */
import type { CapabilityItem, CapabilityTree } from "@/lib/friday/capability-trees";
import { toolkitView, type ToolHealth, type ToolkitView } from "../tools/tool-model";

export type CapabilityKind = Exclude<CapabilityTree, "models">;
export type CapabilityView = ToolkitView;

const singular = (kind: string) => kind.replace(/s$/, "");

export function capabilityView(item: CapabilityItem): CapabilityView {
  const view = toolkitView(item);
  if (item.tree === "tools") return view;
  const summary =
    item.summary || item.description ? view.summary : `${item.segment} ${singular(item.tree)}`;
  return {
    ...view,
    summary,
    requires: view.requires.length ? view.requires : needsOf(item),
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

/** The pinned ids of one tree, from its preferences field (comma separated). */
export function pinnedOf(value: unknown, kind: CapabilityKind): string[] {
  if (typeof value !== "string" || !value) return [];
  const ids = value.split(",").map((part) => part.trim());
  return [...new Set(ids.filter((id) => id.startsWith(`${kind}/`)))];
}

/** The same field with one item pinned or unpinned. */
export function togglePinned(value: unknown, kind: CapabilityKind, id: string): string {
  const held = pinnedOf(value, kind);
  return (held.includes(id) ? held.filter((other) => other !== id) : [...held, id]).join(",");
}

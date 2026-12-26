/**
 * The ids FRIDAY's own plugins, skills and workflows had up to 1.3.5.7, when they lay in the owner's folders, and the ones
 * they have now. The same rule as electron/friday-contract.cjs FORMER_HOMES (core/__tests__/owner-folders.test.ts holds
 * the two together). Main resolves an old id by the item's aliases; this is for what the window keeps by id: pins, trigger
 * switches, the last start of a schedule. Nothing the owner has stored is rewritten; it is read by both ids.
 */
const FORMER_HOMES: Readonly<Record<string, string>> = {
  plugins: "installed",
  skills: "custom",
  workflows: "saved",
};
const SHIPPED_HOME = "core";

const rehome = (id: string, toShipped: boolean): string => {
  const [tree = "", segment, ...rest] = String(id || "").split("/");
  const former = Object.hasOwn(FORMER_HOMES, tree) ? FORMER_HOMES[tree]! : "";
  if (!former || !rest.join("/") || segment !== (toShipped ? former : SHIPPED_HOME)) return "";
  return [tree, toShipped ? SHIPPED_HOME : former, ...rest].join("/");
};
/** "workflows/saved/x" -> "workflows/core/x"; "" for any other id. */
export const shippedIdOf = (id: string): string => rehome(id, true);
/** "workflows/core/x" -> "workflows/saved/x"; "" for any other id. */
export const formerIdOf = (id: string): string => rehome(id, false);

/** What a record holds for an item: under its id, or, when that says nothing, under the one it had before. */
export function heldFor<T>(record: Readonly<Record<string, T>>, id: string): T | undefined {
  if (Object.hasOwn(record, id)) return record[id];
  const former = formerIdOf(id);
  return former && Object.hasOwn(record, former) ? record[former] : undefined;
}

/**
 * A stored id as it is listed today: itself, or its other home when only that is listed: the new one of a shipped item, or
 * the one of his own copy that stands in its place. An item of his own keeps its id.
 */
export function listedId(id: string, listed: { has(id: string): boolean }): string {
  const other = listed.has(id) ? "" : shippedIdOf(id) || formerIdOf(id);
  return other && listed.has(other) ? other : id;
}

/**
 * A record whose keys are ids, or start with one before a "~", with the entries of moved items under their id of today as
 * well. The same record when there is none.
 */
export function withListedIds<T>(
  record: Record<string, T>,
  listed: { has(id: string): boolean },
): Record<string, T> {
  const moved: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    const [id = "", ...rest] = key.split("~");
    const today = [listedId(id, listed), ...rest].join("~");
    if (today !== key && !Object.hasOwn(record, today)) moved[today] = value;
  }
  return Object.keys(moved).length ? { ...record, ...moved } : record;
}

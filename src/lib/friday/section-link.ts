/**
 * One way to write a page's sections and its address, for every page: `/<page>?section=&item=&action=&status=`. A page
 * names its sections once with `sectionLink`; its route (`validateSearch`), its tab row, the links into it (chat,
 * notices, Permissions, the palette) and the tests then read an address the same way. Everything here is pure.
 */
import type { NavPath } from "./navigation";

export type SectionDef = { readonly key: string; readonly label: string };

/** The status filter of a capability list, the same on every capability page. */
export const CAPABILITY_STATUSES = [
  "all",
  "on",
  "asks",
  "off",
  "attention",
  "setup",
  "pinned",
] as const;
export type CapabilityStatusKey = (typeof CAPABILITY_STATUSES)[number];

/** The sections of an open item (the Details sheet), the same on every capability page. */
export const CAPABILITY_DETAILS = [
  { key: "overview", label: "Overview" },
  { key: "test", label: "Test" },
  { key: "runs", label: "Runs" },
  { key: "code", label: "Code" },
  { key: "versions", label: "Versions" },
  { key: "settings", label: "Settings" },
  { key: "about", label: "About" },
] as const satisfies readonly SectionDef[];

/** What an address may carry. Every key is always returned, so an invalid value never reaches the page. */
export type PageLink<S extends string = string, T extends string = string> = {
  section?: S | undefined;
  item?: string | undefined;
  action?: string | undefined;
  status?: T | undefined;
};

export interface SectionAddress<
  S extends string = string,
  T extends string = string,
  D extends string = string,
> {
  path: NavPath;
  /** The tree an item id belongs to; "" when the page's items have ids of their own. */
  tree: string;
  sections: readonly { readonly key: S; readonly label: string }[];
  /** Shown when the address names none: the first section. */
  defaultSection: S;
  statuses: readonly T[];
  details: readonly { readonly key: D; readonly label: string }[];
  isSection: (value: unknown) => value is S;
  isStatus: (value: unknown) => value is T;
  isDetail: (value: unknown) => value is D;
  parse: (raw: Record<string, unknown>) => PageLink<S, T>;
  /** The link for `<Link>` and `navigate`. */
  link(to: PageLink<S, T>): { to: NavPath; search: PageLink<S, T> };
  /** The same link as one address, for a notice or an answer that keeps a route as text. */
  route(to: PageLink<S, T>): string;
}

const ITEM_OF_TREE = /^[a-z0-9._-]{1,64}\/[a-z0-9._-]{1,96}$/i;
const NAME = /^[a-z0-9._-]{1,96}$/i;
const ANY_ITEM = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._:/@#+-]{0,199}$/u;
const ACTION = /^[a-z][a-z0-9_-]{0,63}$/i;

/** An item id as an address may carry it: a capability id of the page's own tree, or a plain id. Pure. */
export function itemIdOf(value: string, tree: string): string | undefined {
  if (value.includes("..")) return undefined;
  if (!tree) return ANY_ITEM.test(value) ? value : undefined;
  if (!value.startsWith(`${tree}/`)) return undefined;
  const rest = value.slice(tree.length + 1);
  // A module the owner added may sit directly under its tree.
  return ITEM_OF_TREE.test(rest) || (tree === "modules" && NAME.test(rest)) ? value : undefined;
}

/**
 * Names a page's sections and its address. An item may be written `<id>` or, on a capability page, `<id>#<action>`; an
 * action without an item is dropped, a status opens the first section (the list), and an item opens over whichever
 * section is shown.
 */
export function sectionLink<
  const S extends readonly SectionDef[],
  const T extends readonly string[] = typeof CAPABILITY_STATUSES,
  const D extends readonly SectionDef[] = typeof CAPABILITY_DETAILS,
>(page: {
  path: NavPath;
  tree?: string;
  sections: S;
  statuses?: T;
  details?: D;
}): SectionAddress<S[number]["key"], T[number], D[number]["key"]> {
  type Key = S[number]["key"];
  type Status = T[number];
  type Detail = D[number]["key"];
  const tree = page.tree ?? "";
  const sections = page.sections as SectionAddress<Key, Status, Detail>["sections"];
  const statuses = (page.statuses ?? CAPABILITY_STATUSES) as readonly Status[];
  const details = (page.details ?? CAPABILITY_DETAILS) as SectionAddress<
    Key,
    Status,
    Detail
  >["details"];
  const defaultSection = sections[0]!.key;
  const isSection = (value: unknown): value is Key => sections.some((s) => s.key === value);
  const isStatus = (value: unknown): value is Status =>
    (statuses as readonly unknown[]).includes(value);
  const isDetail = (value: unknown): value is Detail => details.some((d) => d.key === value);

  const parse = (raw: Record<string, unknown>): PageLink<Key, Status> => {
    const text = (key: string) => (typeof raw[key] === "string" ? raw[key].trim() : "");
    const [id = "", fromId = ""] = tree ? text("item").split("#") : [text("item")];
    const item = itemIdOf(id, tree);
    const named = text("action") || fromId;
    const status = text("status");
    const section = text("section");
    return {
      section: isSection(section) ? section : isStatus(status) ? defaultSection : undefined,
      item,
      action: item && ACTION.test(named) ? named : undefined,
      status: isStatus(status) ? status : undefined,
    };
  };
  const link = (to: PageLink<Key, Status>) => ({ to: page.path, search: parse({ ...to }) });
  const route = (to: PageLink<Key, Status>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(link(to).search))
      if (value !== undefined) query.set(key, value);
    const text = query.toString();
    return text ? `${page.path}?${text}` : page.path;
  };
  return {
    path: page.path,
    tree,
    sections,
    defaultSection,
    statuses,
    details,
    isSection,
    isStatus,
    isDetail,
    parse,
    link,
    route,
  };
}

/**
 * The same address with values of its own beside the shared ones: `/skills?section=prompts&prompt=friday/reply`. They
 * name something that lives in one section and is no item of the page's list. Pure.
 */
export function withOwn<A extends SectionAddress, const N extends string>(
  address: A,
  names: readonly N[],
): Omit<A, "parse"> & {
  parse: (
    raw: Record<string, unknown>,
  ) => ReturnType<A["parse"]> & { [K in N]?: string | undefined };
} {
  const own = (raw: Record<string, unknown>) =>
    Object.fromEntries(
      names.map((name) => {
        const value = typeof raw[name] === "string" ? raw[name].trim() : "";
        return [name, value && ANY_ITEM.test(value) ? value : undefined];
      }),
    );
  return {
    ...address,
    parse: (raw) =>
      ({ ...address.parse(raw), ...own(raw) }) as ReturnType<A["parse"]> & {
        [K in N]?: string | undefined;
      },
  };
}

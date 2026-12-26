/**
 * The Tools page's four sections and the link that opens one of them, one toolkit, one action or one filter:
 * `/tools?section=&tool=&action=&status=`. Everything here is pure, so the page, the links into it (Permissions, chat,
 * notices, the Install Manager) and the tests read an address the same way. The reading itself is the shared
 * `sectionLink`; this page also answers to its own older word for an item, `tool`.
 */
import { CAPABILITY_STATUSES, sectionLink, type CapabilityStatusKey } from "./section-link";

export const TOOL_SECTIONS = [
  { key: "tools", label: "Tools" },
  { key: "runtimes", label: "Runtimes" },
  { key: "create", label: "Add & create" },
  { key: "activity", label: "Activity" },
] as const;

export type ToolSection = (typeof TOOL_SECTIONS)[number]["key"];

/** The status filter of the toolkit list. */
export const TOOL_STATUSES = CAPABILITY_STATUSES;

export type ToolStatus = CapabilityStatusKey;

/** The sections of an open toolkit (the Details sheet). */
export const TOOL_DETAIL_SECTIONS = [
  { key: "actions", label: "Actions" },
  { key: "test", label: "Test" },
  { key: "runs", label: "Runs" },
  { key: "code", label: "Code" },
  { key: "versions", label: "Versions" },
  { key: "settings", label: "Settings" },
  { key: "about", label: "About" },
] as const;

export type ToolDetailSection = (typeof TOOL_DETAIL_SECTIONS)[number]["key"];

const ADDRESS = sectionLink({
  path: "/tools",
  tree: "tools",
  sections: TOOL_SECTIONS,
  statuses: TOOL_STATUSES,
  details: TOOL_DETAIL_SECTIONS,
});

export const DEFAULT_TOOL_SECTION: ToolSection = ADDRESS.defaultSection;
export const isToolSection = ADDRESS.isSection;
export const isToolStatus = ADDRESS.isStatus;
export const isToolDetailSection = ADDRESS.isDetail;

/** What a link may carry. Every key is always returned, so an invalid value never reaches the page. */
export type ToolsLink = {
  section?: ToolSection | undefined;
  tool?: string | undefined;
  action?: string | undefined;
  status?: ToolStatus | undefined;
};

/**
 * Reads an address. A tool may be named as `tools/<category>/<slug>` or `tools/<category>/<slug>#<action>`, under
 * `tool` or, as on every other capability page, under `item`; an action without a tool is dropped, a status opens the
 * list, and a tool opens over whichever section is shown. Pure.
 */
export function parseToolsSearch(raw: Record<string, unknown>): ToolsLink {
  const { item, ...rest } = ADDRESS.parse({ ...raw, item: raw["tool"] ?? raw["item"] });
  return { section: rest.section, tool: item, action: rest.action, status: rest.status };
}

/** The Tools page as the shared page kit reads it: the same address, its item written as `tool`. */
export const TOOLS_ADDRESS = {
  ...ADDRESS,
  parse: (raw: Record<string, unknown>) =>
    ADDRESS.parse({ ...raw, item: raw["tool"] ?? raw["item"] }),
  link: (to: Parameters<typeof ADDRESS.link>[0]) => ({
    to: ADDRESS.path,
    search: parseToolsSearch({ ...to }) as ReturnType<typeof ADDRESS.link>["search"],
  }),
};

/** The link that opens one toolkit (or one of its actions) in its Details. Pure. */
export const toolLink = (id: string, action?: string) => ({
  to: "/tools" as const,
  search: parseToolsSearch({ tool: id, ...(action ? { action } : {}) }),
});

/** The same link as one address, for a notice or an answer that keeps a route as text. Pure. */
export function toolRoute(id: string, action?: string): string {
  const { search } = toolLink(id, action);
  const query = new URLSearchParams();
  if (search.tool) query.set("tool", search.tool);
  if (search.action) query.set("action", search.action);
  const text = query.toString();
  return text ? `/tools?${text}` : "/tools";
}

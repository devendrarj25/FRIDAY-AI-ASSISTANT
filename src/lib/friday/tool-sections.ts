/**
 * The Tools page's four sections and the link that opens one of them, one toolkit, one action or one filter:
 * `/tools?section=&tool=&action=&status=`. Everything here is pure, so the page, the links into it (Permissions, chat,
 * notices, the Install Manager) and the tests read an address the same way.
 */
export const TOOL_SECTIONS = [
  { key: "tools", label: "Tools" },
  { key: "create", label: "Add & create" },
  { key: "activity", label: "Activity" },
  { key: "runtimes", label: "Runtimes" },
] as const;

export type ToolSection = (typeof TOOL_SECTIONS)[number]["key"];

export const DEFAULT_TOOL_SECTION: ToolSection = "tools";

/** The status filter of the toolkit list. */
export const TOOL_STATUSES = ["all", "on", "asks", "off", "attention", "setup", "pinned"] as const;

export type ToolStatus = (typeof TOOL_STATUSES)[number];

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

export const isToolSection = (value: unknown): value is ToolSection =>
  TOOL_SECTIONS.some((section) => section.key === value);

export const isToolStatus = (value: unknown): value is ToolStatus =>
  (TOOL_STATUSES as readonly unknown[]).includes(value);

export const isToolDetailSection = (value: unknown): value is ToolDetailSection =>
  TOOL_DETAIL_SECTIONS.some((section) => section.key === value);

/** What a link may carry. Every key is always returned, so an invalid value never reaches the page. */
export type ToolsLink = {
  section?: ToolSection | undefined;
  tool?: string | undefined;
  action?: string | undefined;
  status?: ToolStatus | undefined;
};

const TOOL_ID = /^tools\/[a-z0-9._-]{1,64}\/[a-z0-9._-]{1,96}$/i;
const ACTION = /^[a-z][a-z0-9_-]{0,63}$/i;

/**
 * Reads an address. A tool may be named as `tools/<category>/<slug>` or `tools/<category>/<slug>#<action>`; an action
 * without a tool is dropped, a status opens the list, and a tool opens over whichever section is shown. Pure.
 */
export function parseToolsSearch(raw: Record<string, unknown>): ToolsLink {
  const text = (key: string) => (typeof raw[key] === "string" ? raw[key].trim() : "");
  const [id = "", fromId = ""] = text("tool").split("#");
  const tool = TOOL_ID.test(id) ? id : undefined;
  const named = text("action") || fromId;
  const status = text("status");
  const section = text("section");
  return {
    section: isToolSection(section) ? section : isToolStatus(status) ? "tools" : undefined,
    tool,
    action: tool && ACTION.test(named) ? named : undefined,
    status: isToolStatus(status) ? status : undefined,
  };
}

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

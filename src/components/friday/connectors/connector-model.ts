/** What the Connectors page works out from the list of services. Everything here is pure. */
import type { Connector } from "@/lib/friday/connectors";

export type ServiceStatus = "all" | "connected" | "attention" | "open";
export type ServiceSort = "state" | "name" | "used";

/** It was set up and does not work now, or its last call failed. */
export const needsAttention = (row: Connector): boolean => Boolean(row.lastError);

export const matchesStatus = (row: Connector, status: ServiceStatus): boolean =>
  status === "connected"
    ? row.connected
    : status === "attention"
      ? needsAttention(row)
      : status === "open"
        ? !row.connected
        : true;

/** "home-automation" -> "Home automation". */
export const categoryLabel = (key: string): string => {
  const words = key.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Other";
};

/** Every word of the search is somewhere in the name, the category, the summary or what it can do. */
export function matchesSearch(row: Connector, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [
    row.name,
    row.id,
    row.category,
    row.description,
    row.account,
    row.authType ?? "",
    ...row.actions.map((action) => action.label),
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => hay.includes(word));
}

/** Connected first, then the ones that need him, then what is set up, then the rest; each by name. */
const rank = (row: Connector) =>
  row.connected ? (row.lastError ? 0 : 1) : row.lastError ? 2 : row.configured ? 3 : 4;

export function sortServices(rows: readonly Connector[], sort: ServiceSort): Connector[] {
  const byName = (a: Connector, b: Connector) => a.name.localeCompare(b.name);
  return [...rows].sort((a, b) =>
    sort === "name"
      ? byName(a, b)
      : sort === "used"
        ? (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || byName(a, b)
        : rank(a) - rank(b) || byName(a, b),
  );
}

/** "chat_id" -> "Chat id". */
export const inputLabel = (name: string): string => {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

/** What a failed start of an MCP server means for the owner, when the raw words are not enough. */
export function plainStartError(error: string): string {
  const missing =
    /spawn (npx|uvx|uv|node|python3?|docker)\S* ENOENT|'(npx|uvx|uv|docker)' is not recognized/i.exec(
      error,
    );
  const program = (missing?.[1] ?? missing?.[2] ?? "").toLowerCase();
  if (!program) return error;
  const name = /npx|node/.test(program) ? "Node.js" : /uv/.test(program) ? "uv" : program;
  return `${name} is not on this PC yet. Install it in the Install Manager, then read the tools again.`;
}

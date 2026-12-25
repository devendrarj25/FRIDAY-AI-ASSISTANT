/** What narrows the toolkit list. */
import type { ToolStatus } from "@/lib/friday/tool-sections";

export type ToolFilters = {
  status: ToolStatus;
  source: string;
  category: string;
  risk: string;
  query: string;
};

export const NO_FILTERS: ToolFilters = {
  status: "all",
  source: "all",
  category: "all",
  risk: "all",
  query: "",
};

export const isFiltered = (f: ToolFilters): boolean =>
  f.status !== "all" ||
  f.source !== "all" ||
  f.category !== "all" ||
  f.risk !== "all" ||
  Boolean(f.query.trim());

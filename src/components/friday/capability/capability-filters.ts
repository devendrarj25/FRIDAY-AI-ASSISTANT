/** What narrows a capability list. Pure. */
import type { CapabilityStatusKey } from "@/lib/friday/section-link";

export type CapabilityFilters = {
  status: CapabilityStatusKey;
  source: string;
  category: string;
  risk: string;
  query: string;
  /** The page's own selects, by their key; "all" or missing is off. */
  own: Readonly<Record<string, string>>;
};

export const NO_FILTERS: CapabilityFilters = {
  status: "all",
  source: "all",
  category: "all",
  risk: "all",
  query: "",
  own: {},
};

export const isFilteredBy = (f: CapabilityFilters): boolean =>
  f.status !== "all" ||
  f.source !== "all" ||
  f.category !== "all" ||
  f.risk !== "all" ||
  Object.values(f.own).some((value) => value !== "all") ||
  Boolean(f.query.trim());

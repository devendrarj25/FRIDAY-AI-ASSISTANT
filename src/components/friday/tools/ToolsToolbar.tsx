/**
 * Everything that narrows the toolkit list. The search, the status and the three selects stay in view while the list
 * scrolls; the categories wrap in one row under them. Every row says what it filters, and Clear filters is there
 * whenever a filter is on.
 */
import type { RefObject } from "react";
import { ListFilter, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterTabs } from "@/components/friday/ui";
import type { ToolStatus } from "@/lib/friday/tool-sections";
import { SELECT_CLASS } from "./tool-args";
import { NO_FILTERS, isFiltered, type ToolFilters } from "./tool-filters";

function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { key: string; label: string }[];
  onChange: (key: string) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-note text-muted-foreground">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={SELECT_CLASS}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ToolsToolbar({
  filters,
  onFilters,
  sort,
  onSort,
  searchRef,
  statuses,
  sources,
  categories,
}: {
  filters: ToolFilters;
  onFilters: (patch: Partial<ToolFilters>) => void;
  sort: string;
  onSort: (sort: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  statuses: { key: ToolStatus; label: string }[];
  sources: { builtin: number; installed: number };
  categories: { key: string; label: string }[];
}) {
  // No box around the two rows: the first one sticks for as long as the panel is on screen, not only while its own
  // wrapper is.
  return (
    <>
      <div className="sticky -top-3 z-20 mb-2 space-y-2 rounded-surface border border-primary/20 bg-card p-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={filters.query}
              onChange={(event) => onFilters({ query: event.target.value })}
              placeholder="Search tools, actions, or old tool names…"
              aria-label="Search tools"
              aria-keyshortcuts="/ Escape"
              title="Press / to search, Esc to clear. @mine, @builtin, @on, @off and @failed work as words here"
              className="h-8 pl-8 font-mono text-xs"
            />
          </div>
          <Pick
            label="Source"
            value={filters.source}
            onChange={(source) => onFilters({ source })}
            options={[
              { key: "all", label: "Any source" },
              { key: "builtin", label: `Built-in (${sources.builtin})` },
              { key: "installed", label: `Installed (${sources.installed})` },
            ]}
          />
          <Pick
            label="Risk"
            value={filters.risk}
            onChange={(risk) => onFilters({ risk })}
            options={[
              { key: "all", label: "Any risk" },
              { key: "safe", label: "Safe" },
              { key: "write", label: "Write" },
              { key: "exec", label: "Exec" },
            ]}
          />
          <Pick
            label="Sort"
            value={sort}
            onChange={onSort}
            options={[
              { key: "name", label: "Name" },
              { key: "used", label: "Most used" },
              { key: "recent", label: "Recently used" },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FilterTabs
            label="Status"
            value={filters.status}
            onChange={(key) => onFilters({ status: key as ToolStatus })}
            tabs={statuses}
          />
          {isFiltered(filters) ? (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto h-7 px-2 text-note"
              onClick={() => {
                onFilters(NO_FILTERS);
                // This button goes away with the filters: the keyboard stays in the toolbar.
                searchRef.current?.focus();
              }}
            >
              <X className="size-3.5" />
              Clear filters
            </Button>
          ) : null}
        </div>
      </div>
      <div className="mb-3 flex items-start gap-2">
        <ListFilter className="mt-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <FilterTabs
          label="Category"
          value={filters.category}
          onChange={(category) => onFilters({ category })}
          wrap
          tabs={categories}
        />
      </div>
    </>
  );
}

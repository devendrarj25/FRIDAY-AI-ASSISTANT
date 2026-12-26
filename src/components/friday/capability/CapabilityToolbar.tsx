/**
 * Everything that narrows a list. The search, the status and the selects stay in view while the list scrolls; the
 * categories wrap in one row under them. Every row says what it filters, and Clear filters is there whenever a filter
 * is on.
 */
import type { RefObject } from "react";
import { ListFilter, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterTabs } from "@/components/friday/ui";
import { SELECT_CLASS } from "../tools/tool-args";

export type FilterChoice = { key: string; label: string };

/** One select of the toolbar. A sort is one too: it orders the list, so Clear filters leaves it alone. */
export type FilterSelect = {
  label: string;
  value: string;
  options: readonly FilterChoice[];
  onChange: (key: string) => void;
};

export function CapabilityToolbar({
  search,
  searchRef,
  selects = [],
  status,
  category,
  filtered,
  onClear,
}: {
  search: {
    value: string;
    onChange: (text: string) => void;
    /** Names the field ("Search tools"); the open item gives the focus back to it. */
    label: string;
    placeholder: string;
    /** What may be typed besides words. */
    hint?: string;
  };
  searchRef: RefObject<HTMLInputElement | null>;
  selects?: readonly FilterSelect[];
  status?: { value: string; tabs: FilterChoice[]; onChange: (key: string) => void };
  category?: { value: string; tabs: FilterChoice[]; onChange: (key: string) => void };
  /** A filter or a search is on. */
  filtered: boolean;
  onClear: () => void;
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
              value={search.value}
              onChange={(event) => search.onChange(event.target.value)}
              placeholder={search.placeholder}
              aria-label={search.label}
              aria-keyshortcuts="/ Escape"
              title={["Press / to search, Esc to clear.", search.hint].filter(Boolean).join(" ")}
              className="h-8 pl-8 font-mono text-xs"
            />
          </div>
          {selects.map((select) => (
            <label
              key={select.label}
              className="flex items-center gap-1.5 text-note text-muted-foreground"
            >
              {select.label}
              <select
                value={select.value}
                onChange={(event) => select.onChange(event.target.value)}
                className={`${SELECT_CLASS} max-w-[11rem]`}
              >
                {select.options.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {status || filtered ? (
          <div className="flex flex-wrap items-center gap-2">
            {status ? (
              <FilterTabs
                label="Status"
                value={status.value}
                onChange={status.onChange}
                tabs={status.tabs}
              />
            ) : null}
            {filtered ? (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-7 px-2 text-note"
                onClick={() => {
                  onClear();
                  // This button goes away with the filters: the keyboard stays in the toolbar.
                  searchRef.current?.focus();
                }}
              >
                <X className="size-3.5" />
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {category ? (
        <div className="mb-3 flex items-start gap-2">
          <ListFilter
            className="mt-1.5 size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <FilterTabs
            label="Category"
            value={category.value}
            onChange={category.onChange}
            wrap
            tabs={category.tabs}
          />
        </div>
      ) : null}
    </>
  );
}

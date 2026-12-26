/** The live log: search, one level, one source, repeats folded; a press on a line opens it with what came around it. */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Activity } from "lucide-react";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { filterLogLines, foldRepeats, type LogLine } from "@/lib/friday/log-stream";
import { LOG_FILTERS, type LogFilter } from "@/lib/friday/logs-sections";
import { cn } from "@/lib/utils";
import { LogWords } from "./LogRow";
import type { LiveFilter } from "./use-live-filter";

const LEVEL_LABEL: Record<LogFilter, string> = {
  all: "All",
  error: "Errors",
  warn: "Warnings",
  info: "Info",
  debug: "Debug",
};

export function LiveSection({
  lines,
  filter,
  level,
  onLevel,
  follow,
  file,
  searchRef,
  openId,
  onOpen,
}: {
  lines: readonly LogLine[];
  filter: LiveFilter;
  level: LogFilter;
  onLevel: (level: LogFilter) => void;
  follow: boolean;
  file: string | null;
  searchRef: RefObject<HTMLInputElement | null>;
  openId: string | undefined;
  onOpen: (line: LogLine) => void;
}) {
  const stream = useRef<HTMLDivElement>(null);
  const { shown, fold } = filter;
  const rows = useMemo(
    () => (fold ? foldRepeats(shown) : shown.map((line) => ({ ...line, times: 1 }))),
    [shown, fold],
  );
  const sources = useMemo(() => [...new Set(lines.map((line) => line.source))].sort(), [lines]);
  // The filters of the other rows stay as they are, so each level says how many lines a press on it shows.
  const counts = useMemo(() => {
    const all = filterLogLines([...lines], { source: filter.source, query: filter.query });
    return Object.fromEntries(
      LOG_FILTERS.map((key) => [
        key,
        key === "all" ? all.length : all.filter((line) => line.level === key).length,
      ]),
    );
  }, [lines, filter.source, filter.query]);

  useEffect(() => {
    const el = stream.current;
    if (follow && el) el.scrollTop = el.scrollHeight;
  }, [rows, follow]);

  const filtered = Boolean(filter.query) || level !== "all" || filter.source !== "all";
  const clear = () => {
    filter.setQuery("");
    filter.setSource("all");
    onLevel("all");
  };
  return (
    <HudPanel
      title="Live log"
      icon={Activity}
      hint={`${shown.length} of ${lines.length} lines · ${file || "kept in memory"}`}
      className="overflow-visible"
    >
      <CapabilityToolbar
        search={{
          value: filter.query,
          onChange: filter.setQuery,
          label: "Search the live log",
          placeholder: "Search the live log…",
        }}
        searchRef={searchRef}
        selects={[
          {
            label: "Source",
            value: filter.source,
            onChange: filter.setSource,
            options: [
              { key: "all", label: "Every source" },
              ...sources.map((source) => ({ key: source, label: source })),
            ],
          },
          {
            label: "Show",
            value: fold ? "fold" : "each",
            onChange: (key) => filter.setFold(key === "fold"),
            options: [
              { key: "each", label: "Every line" },
              { key: "fold", label: "Repeats as one" },
            ],
          },
        ]}
        status={{
          value: level,
          onChange: (key) => onLevel(key as LogFilter),
          tabs: LOG_FILTERS.map((key) => ({
            key,
            label: `${LEVEL_LABEL[key]} (${counts[key]})`,
          })),
        }}
        filtered={filtered}
        onClear={clear}
      />
      {rows.length ? (
        <div
          ref={stream}
          role="log"
          aria-label="Log lines, oldest first"
          tabIndex={0}
          className="h-[max(14rem,calc(100vh-29rem))] overflow-auto rounded-ctl bg-background p-2 font-mono text-xs leading-relaxed"
        >
          {rows.map((line) => (
            <button
              key={line.id}
              type="button"
              data-log-line={line.id}
              title="Show it in full, with what came before and after"
              onClick={() => onOpen(line)}
              className={cn(
                "block w-full break-words rounded-ctl px-1 text-left hover:bg-primary/8 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                openId === line.id && "bg-primary/10",
              )}
            >
              <LogWords line={line} times={line.times} />
            </button>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Activity}
          title={lines.length ? "No line matches" : "Nothing logged yet"}
          hint={
            lines.length
              ? "Change the search, the level or the source."
              : "Lines appear here as FRIDAY works."
          }
        />
      )}
    </HudPanel>
  );
}

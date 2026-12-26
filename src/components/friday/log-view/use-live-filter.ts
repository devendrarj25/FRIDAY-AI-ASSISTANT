import { useDeferredValue, useMemo, useState } from "react";
import { filterLogLines, type LogLine } from "@/lib/friday/log-stream";
import type { LogFilter } from "@/lib/friday/logs-sections";

/** What the filters let through, shared with Copy in the header. */
export function useLiveFilter(lines: readonly LogLine[], level: LogFilter) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");
  const [fold, setFold] = useState(false);
  // Filtering a long list follows typing at low priority, so the field never lags.
  const wanted = useDeferredValue(query);
  const shown = useMemo(
    () => filterLogLines([...lines], { level, source, query: wanted }),
    [lines, level, source, wanted],
  );
  return { query, setQuery, source, setSource, fold, setFold, shown };
}
export type LiveFilter = ReturnType<typeof useLiveFilter>;

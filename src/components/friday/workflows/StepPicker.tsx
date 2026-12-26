/** Picks what a step uses from everything installed: search by name, by what it does or by its group. */
import { useMemo, useState } from "react";
import { ChevronsUpDown, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusPill } from "@/components/friday/ui";
import { riskTone } from "@/lib/friday/workflow-visual-model";
import type { StepChoice } from "./use-step-catalog";

const SHOWN = 60;

export function StepPicker({
  label,
  value,
  choices,
  loading,
  disabled = false,
  onPick,
}: {
  label: string;
  /** The id in the step now; it may name something that is not installed. */
  value: string;
  choices: readonly StepChoice[];
  loading: boolean;
  disabled?: boolean;
  onPick: (choice: StepChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const now = choices.find((row) => row.id === value || row.id.endsWith(`/${value}`));
  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return choices.filter((row) => words.every((word) => row.search.includes(word)));
  }, [choices, query]);
  const shown = rows.slice(0, SHOWN);
  const pick = (row: StepChoice | undefined) => {
    if (!row) return;
    onPick(row);
    setOpen(false);
    setQuery("");
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={label}
          className="h-8 w-full justify-between gap-2 px-2 text-xs font-normal"
        >
          <span className={`min-w-0 truncate ${now ? "" : "text-warning"}`}>
            {now?.name ?? (value ? `${value} (not on this PC)` : "Pick what to use…")}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(30rem,90vw)] p-2">
        <div className="relative">
          <Search
            className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            autoFocus
            value={query}
            placeholder="Search by name or by what it does…"
            aria-label={`Search: ${label}`}
            className="h-8 pl-7 text-xs"
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const by = event.key === "ArrowDown" ? 1 : -1;
                setAt((i) => Math.max(0, Math.min(shown.length - 1, i + by)));
              } else if (event.key === "Enter") {
                event.preventDefault();
                pick(shown[at]);
              }
            }}
          />
        </div>
        <ul className="mt-2 max-h-72 space-y-0.5 overflow-y-auto" aria-label={label}>
          {shown.map((row, index) => (
            <li key={row.id}>
              <button
                type="button"
                className={`friday-btn w-full rounded-ctl px-2 py-1 text-left transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${index === at ? "bg-primary/10" : ""}`}
                onClick={() => pick(row)}
              >
                <span className="flex flex-wrap items-center gap-1.5 text-meta text-foreground">
                  {row.name}
                  {row.risk !== "safe" ? (
                    <StatusPill label={row.risk} tone={riskTone(row.risk)} />
                  ) : null}
                  {row.off ? <StatusPill label="off" tone="muted" /> : null}
                </span>
                {row.summary ? (
                  <span className="line-clamp-2 text-note text-muted-foreground">
                    {row.summary}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        <p className="px-2 pt-1 text-note text-muted-foreground">
          {loading
            ? "Reading what is installed…"
            : !rows.length
              ? choices.length
                ? "Nothing fits those words."
                : "Nothing of this kind is installed."
              : rows.length > SHOWN
                ? `${rows.length} fit. Type more to see the rest.`
                : `${rows.length} to pick from`}
        </p>
      </PopoverContent>
    </Popover>
  );
}

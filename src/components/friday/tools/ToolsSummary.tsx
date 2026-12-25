/** The numbers at the top of the Tools page. Each tile opens what it counts: a filter of the list, or Activity. */
import { cn } from "@/lib/utils";
import type { ToolStatus } from "@/lib/friday/tool-sections";
import type { ToolCounts } from "./tool-model";

/** Said by a tile whose number has not been read yet: a 0 there would be a claim. */
const UNREAD = "not read yet";

type Tone = "accent" | "warning" | "destructive" | "muted";

const TONE: Record<Tone, string> = {
  accent: "text-accent",
  warning: "text-warning",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

export function ToolsSummary({
  counts,
  shown,
  setupCount,
  runsToday,
  status,
  onStatus,
  onActivity,
}: {
  /** The actions behind the tiles; null while the list has not been read. */
  counts: ToolCounts | null;
  /** How many toolkits a tile's filter lists: the tile shows the number its press opens. */
  shown: (status: ToolStatus) => number;
  /** Null while no check of the programs has been read. */
  setupCount: number | null;
  /** Null while the run log has not been read. */
  runsToday: number | null;
  /** The filter shown now, or null when the list is not open. */
  status: ToolStatus | null;
  onStatus: (status: ToolStatus) => void;
  onActivity: () => void;
}) {
  const tiles: {
    label: string;
    value: number | string;
    state: string;
    tone: Tone;
    status?: ToolStatus;
  }[] = [
    {
      label: "On",
      value: counts ? shown("on") : "—",
      state: counts ? `${counts.on} safe actions` : UNREAD,
      tone: "accent",
      status: "on",
    },
    {
      label: "Asks",
      value: counts ? shown("asks") : "—",
      state: counts ? `${counts.asks} ask you first` : UNREAD,
      tone: "warning",
      status: "asks",
    },
    {
      label: "Off",
      value: counts ? shown("off") : "—",
      state: counts ? `${counts.off} actions off` : UNREAD,
      tone: "muted",
      status: "off",
    },
    {
      label: "Needs attention",
      value: counts?.attention ?? "—",
      state: counts ? (counts.attention ? "failed a check" : "all fine") : UNREAD,
      tone: counts?.attention ? "destructive" : "muted",
      status: "attention",
    },
    {
      label: "Needs setup",
      value: setupCount ?? "—",
      state: setupCount === null ? UNREAD : setupCount ? "a program to install" : "all ready",
      tone: setupCount ? "warning" : "muted",
      status: "setup",
    },
    {
      label: "Runs today",
      value: runsToday ?? "—",
      state: runsToday === null ? UNREAD : "from the run log",
      tone: "muted",
    },
  ];
  return (
    <div
      role="group"
      aria-label="Tools at a glance"
      className="grid grid-cols-3 gap-2 md:grid-cols-6"
    >
      {tiles.map((tile) => {
        const open = tile.status;
        const on = open !== undefined && status === open;
        return (
          <button
            key={tile.label}
            type="button"
            aria-label={`${tile.label}: ${tile.value}, ${tile.state}. ${open ? "Show these tools" : "Open Activity"}`}
            aria-pressed={open ? on : undefined}
            onClick={() => (open ? onStatus(open) : onActivity())}
            className={cn(
              "hud-tile friday-btn flex min-w-0 flex-col gap-0.5 rounded-surface px-3 py-1.5 text-left transition-colors hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              on && "border-primary/60",
            )}
          >
            <span className={cn("label-xs truncate", TONE[tile.tone])}>{tile.label}</span>
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-display text-base font-bold leading-tight text-foreground">
                {tile.value}
              </span>
              <span className="truncate text-meta-sm text-muted-foreground" title={tile.state}>
                {tile.state}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

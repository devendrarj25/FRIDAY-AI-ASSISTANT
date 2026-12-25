/** The numbers at the top of the Tools page. Each tile opens what it counts: a filter of the list, or Activity. */
import { cn } from "@/lib/utils";
import type { ToolStatus } from "@/lib/friday/tool-sections";
import type { ToolCounts } from "./tool-model";

type Tone = "accent" | "warning" | "destructive" | "muted";

const TONE: Record<Tone, string> = {
  accent: "text-accent",
  warning: "text-warning",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

export function ToolsSummary({
  counts,
  setupCount,
  runsToday,
  status,
  onStatus,
  onActivity,
}: {
  counts: ToolCounts;
  setupCount: number;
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
    { label: "On", value: counts.on, state: "safe actions", tone: "accent", status: "on" },
    { label: "Asks", value: counts.asks, state: "ask you first", tone: "warning", status: "asks" },
    { label: "Off", value: counts.off, state: "not used", tone: "muted", status: "off" },
    {
      label: "Needs attention",
      value: counts.attention,
      state: counts.attention ? "failed a check" : "all fine",
      tone: counts.attention ? "destructive" : "muted",
      status: "attention",
    },
    {
      label: "Needs setup",
      value: setupCount,
      state: setupCount ? "a program to install" : "all ready",
      tone: setupCount ? "warning" : "muted",
      status: "setup",
    },
    { label: "Runs today", value: runsToday ?? "—", state: "from the run log", tone: "muted" },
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
              <span className="truncate text-meta-sm text-muted-foreground">{tile.state}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

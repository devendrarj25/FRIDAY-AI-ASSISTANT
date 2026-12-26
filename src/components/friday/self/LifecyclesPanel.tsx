/** Every repair, upgrade and improvement that ran, step by step. */
import { useState } from "react";
import { ListTree } from "lucide-react";
import { toast } from "sonner";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { self, type Lifecycle } from "@/lib/friday/self/self-manager";
import { TILE, stateTone, stepDot } from "./self-tones";

const TABS: { key: string; label: string; keep: (row: Lifecycle) => boolean }[] = [
  { key: "all", label: "All", keep: () => true },
  {
    key: "live",
    label: "Running",
    keep: (row) => row.state === "running" || row.state === "awaiting-approval",
  },
  { key: "done", label: "Done", keep: (row) => row.state === "done" },
  {
    key: "failed",
    label: "Failed",
    keep: (row) => row.state === "failed" || row.state === "rolled-back",
  },
];

export function LifecyclesPanel({ rows, now }: { rows: readonly Lifecycle[]; now: number }) {
  const [tab, setTab] = useState("all");
  const shown = rows.filter(TABS.find((one) => one.key === tab)!.keep);
  return (
    <HudPanel
      title="Lifecycles"
      icon={ListTree}
      hint={`${rows.length} since FRIDAY started`}
      actions={
        rows.length ? (
          <FilterTabs
            label="State"
            value={tab}
            onChange={setTab}
            tabs={TABS.map((one) => ({
              key: one.key,
              label: `${one.label} (${rows.filter(one.keep).length})`,
            }))}
          />
        ) : null
      }
    >
      {shown.length ? (
        <ul className="grid gap-3 xl:grid-cols-2">
          {shown.map((row) => (
            <li key={row.id} className={TILE}>
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm font-medium text-foreground">
                  {row.title}
                </p>
                <StatusPill label={row.state} tone={stateTone[row.state] ?? "muted"} />
              </div>
              <p className="mt-1 text-meta text-muted-foreground">
                {row.taskId} · {relativeTime(row.startedAt, now)}
              </p>
              <ol className="mt-2 grid gap-1">
                {row.stages.map((step) => (
                  <li key={step.id} className="flex items-start gap-2 text-xs">
                    <span
                      className={`mt-1 size-1.5 shrink-0 rounded-full ${stepDot[step.state] ?? ""}`}
                    />
                    <span className="min-w-0 break-words text-muted-foreground">
                      <span className="text-foreground/90">{step.label}</span>
                      {step.detail ? ` — ${step.detail}` : ""}
                      <span className="sr-only"> ({step.state})</span>
                    </span>
                  </li>
                ))}
              </ol>
              {row.summary ? (
                <p className="mt-2 text-xs text-muted-foreground">{row.summary}</p>
              ) : null}
              {row.state === "running" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2"
                  aria-label={`Cancel: ${row.title}`}
                  onClick={() => {
                    self.cancel(row.id);
                    toast.message(`Asked to stop: ${row.title}`);
                  }}
                >
                  Cancel
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={ListTree}
          title={rows.length ? "Nothing in this state" : "Nothing has run yet"}
          hint="Repairs, upgrades and improvements show every stage here as they happen."
        />
      )}
    </HudPanel>
  );
}

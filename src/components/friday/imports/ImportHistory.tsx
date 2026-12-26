/** What this page put into FRIDAY, with the way back, and everything the owner and FRIDAY did here. */
import { History, Loader2, PackageCheck, RotateCcw, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import type { ImportDesk } from "./use-import-desk";

const time = (at: number) => new Date(at).toLocaleString();

export function ImportHistory({ desk }: { desk: ImportDesk }) {
  return (
    <>
      <HudPanel
        title="Installed from here"
        icon={PackageCheck}
        hint="roll back takes the files out again"
      >
        {desk.installed.length ? (
          <ul className="space-y-2">
            {desk.installed.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-foreground">
                    {row.name}
                    {row.rolledBackAt ? <StatusPill label="rolled back" tone="muted" /> : null}
                  </p>
                  <p className="text-meta text-muted-foreground">
                    {time(row.at)} · {row.detail}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    !row.backup || Boolean(row.rolledBackAt) || desk.busyWith(`undo:${row.id}`)
                  }
                  title={
                    row.rolledBackAt
                      ? `Rolled back ${time(row.rolledBackAt)}`
                      : row.backup
                        ? undefined
                        : "No backup was kept"
                  }
                  onClick={() => desk.undoInstall(row)}
                >
                  {desk.busyWith(`undo:${row.id}`) ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="size-3.5" />
                  )}
                  Rollback
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={History}
            title="Nothing installed from here yet"
            hint="An import you install stands here with the button that takes it out again."
          />
        )}
      </HudPanel>
      <HudPanel title="What happened here" icon={ScrollText} hint="by you and by FRIDAY">
        {desk.activity.length ? (
          <DataTable
            step={20}
            columns={["When", "Who", "What"]}
            rows={desk.activity.map((line) => [
              <span key="t" className="whitespace-nowrap text-meta text-muted-foreground">
                {time(line.at)}
              </span>,
              <span key="w" className="text-xs text-primary">
                {line.actor === "owner" ? "You" : "FRIDAY"}
              </span>,
              <span key="x" className="text-xs text-foreground">
                {line.text}
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={ScrollText}
            title="Nothing yet"
            hint="Every import, test, install and build is written down here, whoever started it."
          />
        )}
      </HudPanel>
    </>
  );
}

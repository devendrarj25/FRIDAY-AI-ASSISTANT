/** What scans and repairs did, newest first, and the files a risky repair can put back. */
import { useEffect, useRef, useState } from "react";
import { Copy, Pause, Play, RotateCcw, ScrollText, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { toneText, type Tone } from "@/components/friday/tones";
import type { DoctorCheck, DoctorLog, RollbackPoint } from "@/lib/friday/doctor-engine";

const LOG_TONE: Record<DoctorLog["level"], Tone> = {
  info: "muted",
  ok: "accent",
  warn: "warning",
  error: "destructive",
};
const LEVELS = [
  { key: "all", label: "All" },
  { key: "ok", label: "Done" },
  { key: "warn", label: "Warnings" },
  { key: "error", label: "Errors" },
  { key: "info", label: "Info" },
] as const;

export function LogLines({ rows }: { rows: readonly DoctorLog[] }) {
  return (
    <ul className="space-y-1 text-data-sm">
      {rows.map((row) => (
        <li key={row.id} className={`break-words ${toneText(LOG_TONE[row.level])}`}>
          <span className="text-muted-foreground">{row.at}</span> {row.line}
        </li>
      ))}
    </ul>
  );
}

export function RepairsSection({
  log,
  rollbacks,
  checks,
  now,
  busy,
  follow,
  onFollow,
  onClear,
  onCopy,
  onRollback,
}: {
  log: readonly DoctorLog[];
  rollbacks: readonly RollbackPoint[];
  checks: readonly DoctorCheck[];
  now: number;
  busy: boolean;
  follow: boolean;
  onFollow: (follow: boolean) => void;
  onClear: () => void;
  onCopy: (text: string, what: string) => void;
  onRollback: (point: RollbackPoint, label: string) => void;
}) {
  const [level, setLevel] = useState<string>("all");
  const view = useRef<HTMLDivElement>(null);
  const shown = level === "all" ? log : log.filter((row) => row.level === level);
  useEffect(() => {
    if (follow && view.current) view.current.scrollTop = 0;
  }, [log, follow]);
  const nameOf = (point: RollbackPoint) =>
    checks.find((check) => check.id === point.checkId)?.label ?? point.checkId;
  return (
    <>
      <HudPanel
        title="Rollback points"
        icon={Undo2}
        hint="copies kept before a repair changed a file"
      >
        {rollbacks.length ? (
          <ul className="space-y-2">
            {rollbacks.map((point) => (
              <li
                key={point.id}
                className="flex items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-3 py-1.5"
              >
                <span
                  className="min-w-0 truncate text-sm"
                  title={point.entries.map((entry) => entry.file).join("\n")}
                >
                  {nameOf(point)}
                  <span className="ml-2 text-meta-sm text-muted-foreground">
                    {relativeTime(point.at, now)} · {point.entries.length}{" "}
                    {point.entries.length === 1 ? "file" : "files"}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={busy}
                  aria-label={`Roll back the repair of ${nameOf(point)}`}
                  onClick={() => onRollback(point, nameOf(point))}
                >
                  <RotateCcw className="size-3.5" /> Roll back
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            None. A repair that changes a file of yours keeps a copy here first.
          </p>
        )}
      </HudPanel>
      <HudPanel
        title="Repair log"
        icon={ScrollText}
        hint={`${shown.length} of ${log.length} lines, newest first`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={follow}
              title={follow ? "The list stays where you scroll" : "Always show the newest line"}
              onClick={() => onFollow(!follow)}
            >
              {follow ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {follow ? "Pause follow" : "Follow"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!shown.length}
              title={!shown.length ? "No line to copy" : undefined}
              onClick={() =>
                onCopy(
                  shown.map((row) => `${row.at} [${row.level}] ${row.line}`).join("\n"),
                  `${shown.length} lines`,
                )
              }
            >
              <Copy className="size-3.5" /> Copy
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={log.length < 2}
              title={log.length < 2 ? "No repair to clear" : undefined}
              onClick={onClear}
            >
              <Trash2 className="size-3.5" /> Clear log
            </Button>
          </div>
        }
      >
        <div className="mb-2">
          <FilterTabs
            label="Level"
            value={level}
            onChange={setLevel}
            tabs={LEVELS.map((tab) => ({
              key: tab.key,
              label: `${tab.label} (${tab.key === "all" ? log.length : log.filter((row) => row.level === tab.key).length})`,
            }))}
          />
        </div>
        {shown.length ? (
          <div
            ref={view}
            tabIndex={0}
            role="log"
            aria-label="Repair log, newest first"
            className="max-h-[max(16rem,calc(100vh-34rem))] overflow-auto rounded-ctl bg-background p-3"
          >
            <LogLines rows={shown} />
          </div>
        ) : (
          <EmptyState icon={ScrollText} title="No line of that kind" />
        )}
      </HudPanel>
    </>
  );
}

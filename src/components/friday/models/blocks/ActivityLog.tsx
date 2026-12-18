import { StatusPill } from "@/components/friday/ui";
import { useModelsPage } from "../use-models-page";

const logTone = {
  info: "text-muted-foreground",
  ok: "text-success",
  warn: "text-warning",
  error: "text-destructive",
} as const;

/** The model activity log (the latest 200 lines). It lives in the Activity popover only. */
export function ActivityLog() {
  const { state } = useModelsPage();
  return (
    <section aria-label="Model activity log" data-activity-log="" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-meta font-semibold uppercase tracking-wide text-muted-foreground">
          Model activity log
        </h3>
        <div className="flex items-center gap-2">
          <span className="text-meta text-muted-foreground">{state.log.length} lines</span>
          <StatusPill
            label={
              state.lastScanAt
                ? `scanned ${new Date(state.lastScanAt).toLocaleTimeString()}`
                : "never scanned"
            }
            tone="muted"
          />
        </div>
      </div>
      {state.log.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>
      ) : (
        <ul className="max-h-56 space-y-1 overflow-y-auto text-data">
          {state.log.map((l) => (
            <li key={l.id} className="flex gap-2">
              <span className="shrink-0 text-muted-foreground/70">{l.at}</span>
              <span className={logTone[l.level]}>{l.line}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

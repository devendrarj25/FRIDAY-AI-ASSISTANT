import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { useModelsPage } from "../use-models-page";

const logTone = {
  info: "text-muted-foreground",
  ok: "text-success",
  warn: "text-warning",
  error: "text-destructive",
} as const;

/** The model activity log. */
export function ActivityLog() {
  const { state } = useModelsPage();
  return (
    <ModelPanel
      title="Model activity log"
      hint={`${state.log.length} lines`}
      actions={
        <StatusPill
          label={
            state.lastScanAt
              ? `scanned ${new Date(state.lastScanAt).toLocaleTimeString()}`
              : "never scanned"
          }
          tone="muted"
        />
      }
    >
      <ul className="max-h-[28rem] space-y-1 overflow-y-auto text-data">
        {state.log.map((l) => (
          <li key={l.id} className="flex gap-2">
            <span className="shrink-0 text-muted-foreground/70">{l.at}</span>
            <span className={logTone[l.level]}>{l.line}</span>
          </li>
        ))}
      </ul>
    </ModelPanel>
  );
}

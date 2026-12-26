/** The last runs of one open item, read from the run log. A log that cannot be read says so; it is never "no runs". */
import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { EmptyState, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { toolRuns, type ToolRunRecord } from "@/lib/friday/brain/tool-forge";
import { decisionWords, tookWords } from "../tools/tool-model";
import { deferEffect } from "@/lib/friday/defer-effect";

const SHOWN = 20;

export function RunsList({
  id,
  runsVersion,
  actionOf = (action) => action,
}: {
  id: string;
  runsVersion: number;
  /** The action of a run in plain words. */
  actionOf?: ((action: string) => string) | undefined;
}) {
  const [runs, setRuns] = useState<ToolRunRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRuns(await toolRuns(id, SHOWN));
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The run log could not be read.");
    }
  }, [id]);
  // `runsVersion` rises when main journals a run (chat, voice, MCP or the Test box) or the log is cleared.
  useEffect(() => deferEffect(() => void load()), [load, runsVersion]);

  if (error)
    return (
      <ErrorState title="The run log could not be read" error={error} onRetry={() => void load()} />
    );
  if (runs === null) return <LoadingState label="Reading the run log…" rows={3} />;
  if (!runs.length)
    return (
      <EmptyState
        icon={History}
        title="No runs recorded yet."
        hint="Runs from chat, voice and the Test box show here, without their input."
      />
    );
  return (
    <ul className="divide-y divide-border/60" aria-label="Last runs">
      {runs.map((run, i) => (
        <li key={`${run.at}-${i}`} className="flex flex-wrap items-center gap-2 py-1.5 text-note">
          <span className="font-mono text-muted-foreground">
            {new Date(run.at).toLocaleString()}
          </span>
          <span className="font-mono text-foreground">
            {run.action ? actionOf(run.action) : "run"}
          </span>
          <StatusPill label={run.ok ? "ok" : "failed"} tone={run.ok ? "accent" : "destructive"} />
          {run.decision ? (
            <span className="text-muted-foreground">{decisionWords(run.decision)}</span>
          ) : null}
          {typeof run.ms === "number" ? (
            <span className="font-mono text-muted-foreground">{tookWords(run.ms)}</span>
          ) : null}
          {run.error ? (
            <span className="w-full break-words text-destructive">{run.error}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

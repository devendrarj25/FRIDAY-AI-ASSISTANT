import { useState } from "react";
import { toast } from "sonner";
import { Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import {
  RUN_STATE_LABELS,
  RUN_STATE_TONES,
  lastUsedText,
  liveById,
  runActions,
  runStateOf,
  startCapability,
  stopCapability,
  useRuntimeStatus,
} from "@/lib/friday/capability-runtime";

/**
 * The run state of one plugin or MCP server, from the capability host: cold, starting, ready, idle or failed, with
 * when it was last used. Shows nothing outside the desktop app (nothing runs there) or before the first read.
 */
export function RunStateBadge({ id }: { id: string }) {
  const { phase, status, at } = useRuntimeStatus();
  if (phase === "offline" || phase === "loading") return null;
  const row = liveById(status).get(id) ?? null;
  const state = runStateOf(row);
  const used = lastUsedText(row?.lastUsedAt, at);
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={row?.lastError ? `${RUN_STATE_LABELS[state]}: ${row.lastError}` : `Last used ${used}`}
    >
      <StatusPill label={RUN_STATE_LABELS[state]} tone={RUN_STATE_TONES[state]} />
      {state !== "cold" ? <span className="text-meta-sm text-muted-foreground">{used}</span> : null}
    </span>
  );
}

/** Start and Stop for one plugin or MCP server. A failed start names its reason and the button reads Retry. */
export function RunButtons({
  id,
  name,
  disabled = false,
}: {
  id: string;
  name: string;
  disabled?: boolean;
}) {
  const { phase, status } = useRuntimeStatus();
  const [busy, setBusy] = useState(false);
  if (phase === "offline" || phase === "loading") return null;
  const row = liveById(status).get(id) ?? null;
  const state = runStateOf(row);
  const allowed = runActions(state);

  const run = async (start: boolean) => {
    setBusy(true);
    const result = await (start ? startCapability(id) : stopCapability(id));
    setBusy(false);
    if (!result.ok) toast.error(result.error || `Could not ${start ? "start" : "stop"} ${name}`);
  };

  return (
    <>
      {allowed.start && state !== "idle" ? (
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          disabled={disabled || busy}
          aria-label={`${state === "failed" ? "Retry" : "Start"} ${name}`}
          onClick={() => run(true)}
        >
          <Play className="size-3" />
          {state === "failed" ? "Retry" : "Start"}
        </Button>
      ) : null}
      {allowed.stop ? (
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          disabled={disabled || busy}
          aria-label={`Stop ${name}`}
          onClick={() => run(false)}
        >
          <Square className="size-3" />
          Stop
        </Button>
      ) : null}
    </>
  );
}

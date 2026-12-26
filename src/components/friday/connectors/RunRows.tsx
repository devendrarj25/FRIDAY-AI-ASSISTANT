/** Lines of the run log of services: when, what, who asked, how it went. */
import { DataTable, StatusPill } from "@/components/friday/ui";
import { relativeTime } from "../tools/tool-model";
import { serviceOfRun, type ConnectorRun } from "./use-connector-runs";

const ASKED_BY: Record<string, string> = {
  chat: "chat or voice",
  voice: "voice",
  page: "you, on this page",
  workflow: "a workflow",
  agent: "an agent",
  event: "a plugin",
  channel: "a channel",
  schedule: "a schedule",
};

export function RunRows({
  runs,
  now,
  nameOf,
}: {
  runs: readonly ConnectorRun[];
  now: number;
  /** Leaves the service column out when it is left out: every line is of one service. */
  nameOf?: (id: string) => string;
}) {
  return (
    <DataTable
      step={20}
      rowKey={(index) => `${runs[index]?.at}-${runs[index]?.id}-${index}`}
      columns={["When", ...(nameOf ? ["Service"] : []), "What", "Asked by", "Result", "Time"]}
      rows={runs.map((run) => [
        <span
          key="when"
          className="text-note text-muted-foreground"
          title={new Date(run.at).toLocaleString()}
        >
          {relativeTime(run.at, now)}
        </span>,
        ...(nameOf
          ? [
              <span key="service" className="text-foreground">
                {nameOf(serviceOfRun(run))}
              </span>,
            ]
          : []),
        <span key="what" className="font-mono text-note text-foreground">
          {run.action || "run"}
        </span>,
        <span key="by" className="text-note text-muted-foreground">
          {run.via || ASKED_BY[run.trigger ?? ""] || "FRIDAY"}
        </span>,
        <span key="result" className="flex min-w-0 items-center gap-2 whitespace-normal">
          <StatusPill
            label={run.ok ? "ok" : run.failure === "denied" ? "refused" : "failed"}
            tone={run.ok ? "accent" : run.failure === "denied" ? "warning" : "destructive"}
          />
          <span className="max-w-md break-words text-note text-muted-foreground">
            {run.ok ? run.summary : run.error}
          </span>
        </span>,
        <span key="ms" className="font-mono text-note text-muted-foreground">
          {run.ms ? `${run.ms} ms` : "—"}
        </span>,
      ])}
    />
  );
}

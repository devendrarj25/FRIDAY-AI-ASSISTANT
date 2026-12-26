/** The runs: what n8n kept of every workflow, and the ones FRIDAY started. */
import { History, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { lengthOf } from "../workflows/run-model";
import { executionTone } from "./n8n-words";
import { NotReady } from "./NotReady";
import type { N8nState } from "./use-n8n";

const when = (at: number, now: number) => (
  <span
    key="w"
    className="text-note text-muted-foreground"
    title={at ? new Date(at).toLocaleString("en-GB") : ""}
  >
    {relativeTime(at, now)}
  </span>
);

export function N8nRuns({
  n8n,
  now,
  onSettings,
}: {
  n8n: N8nState;
  now: number;
  onSettings: () => void;
}) {
  const nameOf = (id: string) => n8n.workflows?.find((row) => row.id === id)?.name ?? `#${id}`;
  const { executions, runs, settings } = n8n;
  return (
    <>
      <HudPanel title="Runs in n8n" icon={History} hint="the newest 20 n8n kept">
        {!n8n.connected ? (
          <NotReady n8n={n8n} what="Runs" />
        ) : n8n.executionsError ? (
          <ErrorState
            title="The runs could not be read"
            error={n8n.executionsError}
            onRetry={() => void n8n.loadExecutions()}
          />
        ) : executions === null ? (
          <LoadingState label="Asking n8n…" rows={3} />
        ) : executions.length ? (
          <DataTable
            rowKey={(index) => executions[index]?.id || index}
            columns={["When", "Workflow", "Result", "Time"]}
            rows={executions.map((run) => [
              when(run.startedAt, now),
              <span key="n" className="text-foreground">
                {nameOf(run.workflowId)}
              </span>,
              <StatusPill key="r" label={run.status} tone={executionTone(run.status)} />,
              <span key="m" className="font-mono text-note text-muted-foreground">
                {run.ms ? lengthOf(run.ms) : "—"}
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={History}
            title="n8n has kept no runs yet"
            hint="A workflow that ran shows here, whoever started it."
          />
        )}
      </HudPanel>
      <HudPanel title="Started by FRIDAY" icon={Send} hint="the last 50, on this PC">
        {runs.length ? (
          <DataTable
            rowKey={(index) => `${runs[index]?.at}-${index}`}
            columns={["When", "Workflow", "Result"]}
            rows={runs.map((run) => [
              when(run.at, now),
              <span key="n" className="text-foreground">
                {run.name}
              </span>,
              <span key="r" className="flex max-w-[30rem] items-center gap-2 whitespace-normal">
                <StatusPill
                  label={run.ok ? "started" : "failed"}
                  tone={run.ok ? "accent" : "destructive"}
                />
                <span className="min-w-0 break-words text-note text-muted-foreground">
                  {run.detail}
                </span>
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={Send}
            title={settings.logRuns ? "FRIDAY started none yet" : "This list is switched off"}
            hint={
              settings.logRuns
                ? "A run you start under Workflows is kept here with what n8n answered."
                : "Turn on “Keep a list of the runs” in Settings to keep them."
            }
            {...(settings.logRuns
              ? {}
              : {
                  action: (
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      onClick={onSettings}
                    >
                      Open Settings
                    </Button>
                  ),
                })}
          />
        )}
      </HudPanel>
    </>
  );
}

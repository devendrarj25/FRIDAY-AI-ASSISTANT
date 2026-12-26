/**
 * "Running now" of a capability page: the long jobs its items keep going (timers, alarms, a stopwatch, a recording, a
 * download, the keep-awake hold), each with Stop. One owner in main (`electron/toolkit-jobs.cjs`) holds them; this
 * panel reads `toolpacks:jobs` once and then follows `toolpacks:jobs-changed`, with no timer of its own. Stop
 * everything stops them all in main. The panel shows only while something runs.
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2, Square, Timer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DataTable, HudPanel, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { normalizeJobs, relativeTime, type ToolJob } from "../tools/tool-model";
import { useWords } from "./words";

type JobsBridge = {
  toolJobs?: () => Promise<unknown>;
  stopToolJob?: (id: string) => Promise<{ ok?: boolean; error?: string } | null>;
  onToolJobsChanged?: (cb: (payload: unknown) => void) => () => void;
};

const bridge = () => desktopApi() as unknown as JobsBridge | null;

const KIND_LABEL: Record<string, string> = {
  timer: "timer",
  alarm: "alarm",
  stopwatch: "stopwatch",
  recording: "recording",
  download: "download",
  "keep-awake": "keep awake",
  media: "media",
  setup: "work setup",
  work: "working",
  share: "sharing",
};

export function JobsPanel({
  kind,
  nameOf,
  now,
}: {
  /** Only the jobs of this tree are shown. */
  kind: string;
  nameOf: (id: string) => string;
  now: number;
}) {
  const words = useWords();
  const [allJobs, setJobs] = useState<ToolJob[]>([]);
  // A job without an owner is a toolkit's, from before the other kinds had jobs.
  const jobs = allJobs.filter((job) =>
    job.toolkitId ? job.toolkitId.startsWith(`${kind}/`) : kind === "tools",
  );
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const supported = typeof bridge()?.toolJobs === "function";

  const load = useCallback(async () => {
    const api = bridge();
    if (!api?.toolJobs) return;
    const result = await safeCall("toolpacks:jobs", () => api.toolJobs?.(), { fallback: null });
    if (result === null) {
      setError("The running jobs could not be read.");
      return;
    }
    setError(null);
    setJobs(normalizeJobs(result));
  }, []);

  useEffect(() => deferEffect(() => void load()), [load]);
  // Main broadcasts every start and stop; the payload may carry the list, else the panel reads it again.
  useEffect(() => {
    const off = bridge()?.onToolJobsChanged?.((payload) => {
      // `{jobs: []}` is a real answer (the last job ended); only a payload without a list reads again.
      const carriesList =
        Array.isArray(payload) ||
        Boolean(
          payload &&
          typeof payload === "object" &&
          Array.isArray((payload as { jobs?: unknown }).jobs),
        );
      if (carriesList) {
        setError(null);
        setJobs(normalizeJobs(payload));
      } else void load();
    });
    return () => off?.();
  }, [load]);

  const stop = async (job: ToolJob) => {
    const api = bridge();
    if (!api?.stopToolJob) {
      toast.error("Stopping a job needs the newer FRIDAY desktop app.");
      return;
    }
    setStopping(job.id);
    try {
      const result = await safeCall(
        `toolpacks:jobs-stop:${job.id}`,
        () => api.stopToolJob?.(job.id),
        {
          fallback: null,
        },
      );
      if (!result?.ok) {
        toast.error(result?.error || `${job.label} could not be stopped.`, {
          action: { label: "Retry", onClick: () => void stop(job) },
        });
        return;
      }
      toast.success(`${job.label} stopped.`);
      setJobs((current) => current.filter((j) => j.id !== job.id));
    } finally {
      setStopping(null);
    }
  };

  if (!supported || (!jobs.length && !error)) return null;
  return (
    <HudPanel title="Running now" icon={Timer} hint="Stop everything stops these too">
      {error ? (
        <ErrorState
          title="The running jobs could not be read"
          error={error}
          onRetry={() => void load()}
        />
      ) : (
        <DataTable
          pinLast
          rowKey={(index) => jobs[index]?.id || index}
          columns={["Job", words.One, "Kind", "Started", "Do"]}
          rows={jobs.map((job) => [
            <span
              key="l"
              className="block max-w-[28rem] truncate text-foreground"
              title={job.label}
            >
              {job.label}
            </span>,
            <span key="t" className="text-muted-foreground">
              {job.toolkitId ? nameOf(job.toolkitId) : "—"}
            </span>,
            <StatusPill
              key="k"
              label={KIND_LABEL[job.kind] ?? (job.kind || "job")}
              tone="primary"
            />,
            <span key="s" className="text-note text-muted-foreground">
              {relativeTime(job.startedAt, now)}
            </span>,
            <Button
              key="a"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-note"
              disabled={stopping !== null}
              onClick={() => stop(job)}
            >
              {stopping === job.id ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Square className="size-3" />
              )}
              Stop
            </Button>,
          ])}
        />
      )}
    </HudPanel>
  );
}

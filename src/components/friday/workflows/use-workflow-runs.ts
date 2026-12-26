/**
 * Everything the Workflows page knows about runs: the ones going on or waiting (live, from the run engine), the kept
 * records, and the runs started here. The engine is fetched when the page opens, not with the app, and there is no timer
 * of its own: a finished run and the run log's own broadcast read the records again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { WorkflowRunRecord, WorkflowRunResult } from "@/lib/friday/brain/workflow-engine";
import { runWorkflowPack, type WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { deferEffect } from "@/lib/friday/defer-effect";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { factsOfLive, factsOfRecord, factsOfResult, type RunFacts } from "./run-model";

type Engine = typeof import("@/lib/friday/brain/workflow-engine");
type Live = ReturnType<Engine["workflowRunStore"]["get"]>;

const engine = (): Promise<Engine> => import("@/lib/friday/brain/workflow-engine");
const NO_RUNS: Live = { running: [], waiting: [] };
/** Records one read asks for; main keeps the newest 20 of each workflow. */
export const RECORDS = 80;

/** A run or a preview started from this page. */
export type Started = { mode: "preview" | "real"; busy: boolean; result: WorkflowRunResult | null };

const said = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure || "It did not work.");

export function useWorkflowRuns({
  supported,
  runsVersion,
}: {
  supported: boolean;
  /** Raised when main wrote a line in the run log. */
  runsVersion: number;
}) {
  const [live, setLive] = useState<Live>(NO_RUNS);
  const [records, setRecords] = useState<WorkflowRunRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<Readonly<Record<string, Started>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!supported) return;
    try {
      const { workflowRuns } = await engine();
      setRecords(await workflowRuns("", RECORDS));
      setError(null);
    } catch (failure) {
      setError(said(failure));
    }
  }, [supported]);

  useEffect(() => {
    let off: (() => void)[] = [];
    let gone = false;
    void engine().then(
      ({ workflowRunStore, onWorkflowFinished }) => {
        if (gone) return;
        const read = () => setLive(workflowRunStore.get());
        read();
        off = [workflowRunStore.subscribe(read), onWorkflowFinished(() => void load())];
      },
      () => undefined,
    );
    return () => {
      gone = true;
      for (const stop of off) stop();
    };
  }, [load]);
  useEffect(() => deferEffect(() => void load()), [load, runsVersion]);
  // The clock of a running run moves on the shared one-second clock, and only while one is on.
  const moving = live.running.length > 0;
  useEffect(() => (moving ? onVisibleSecond((at) => setNow(at)) : undefined), [moving]);

  /** The run as it is now: live first, then its record, then what the call answered. */
  const find = useCallback(
    (runId: string): RunFacts | null => {
      const going = [...live.running, ...live.waiting].find((run) => run.runId === runId);
      if (going) return factsOfLive(going, now);
      const kept = records?.find((run) => run.runId === runId);
      return kept ? factsOfRecord(kept) : null;
    },
    [live, records, now],
  );

  /** Starts a workflow, or shows what it would do. The question before its changes is the main process's own. */
  const start = async (
    pack: Pick<WorkflowPackManifest, "id" | "name">,
    mode: Started["mode"],
    inputs: Record<string, unknown> = {},
    draft?: WorkflowPackManifest,
  ): Promise<WorkflowRunResult | null> => {
    const put = (next: Started) => setStarted((all) => ({ ...all, [pack.id]: next }));
    put({ mode, busy: true, result: null });
    try {
      const result = await runWorkflowPack(pack.id, {
        allowDisabled: true,
        dryRun: mode !== "real",
        inputs,
        ...(mode === "real" ? { trigger: { kind: "page" as const } } : {}),
        // A draft that was not saved yet is previewed as it stands.
        ...(draft ? { host: { list: async () => [draft] } } : {}),
        onProgress: (next) => put({ mode, busy: next.state === "running", result: next }),
      });
      put({ mode, busy: false, result });
      if (mode === "real") {
        if (result.state === "done") toast.success(result.summary);
        else if (result.state === "waiting") toast.info(result.summary);
        else toast.error(result.error || result.summary);
        void load();
      }
      return result;
    } catch (failure) {
      put({ mode, busy: false, result: null });
      toast.error(said(failure));
      return null;
    }
  };
  const forget = (id: string) => setStarted(({ [id]: _gone, ...rest }) => rest);

  const working = useRef<string | null>(null);
  /** One button of a run at a time; what it answered is told once. */
  const act = async (
    key: string,
    work: (e: Engine) => Promise<WorkflowRunResult | boolean>,
    good: string,
  ): Promise<boolean> => {
    if (working.current) return false;
    working.current = key;
    setBusy(key);
    try {
      const answer = await work(await engine());
      const ok =
        typeof answer === "boolean"
          ? answer
          : answer.ok || (answer.state === "waiting" && !answer.error);
      if (ok) toast.success(typeof answer === "boolean" ? good : answer.summary || good);
      else
        toast.error(
          typeof answer === "boolean"
            ? "That run is no longer going."
            : answer.error || answer.summary,
        );
      return ok;
    } catch (failure) {
      toast.error(said(failure));
      return false;
    } finally {
      working.current = null;
      setBusy(null);
      void load();
    }
  };

  const recent = useMemo(() => (records ? records.map(factsOfRecord) : null), [records]);
  const running = useMemo(
    () => live.running.filter((run) => run.mode !== "preview").map((run) => factsOfLive(run, now)),
    [live, now],
  );
  const waiting = useMemo(() => live.waiting.map((run) => factsOfLive(run, now)), [live, now]);
  /** The newest run of each workflow, when that one ended part way: it can go on. */
  const cut = useMemo(() => {
    const seen = new Set<string>();
    return (recent ?? []).filter((run) => {
      if (run.preview || run.trigger?.kind === "undo" || seen.has(run.id)) return false;
      seen.add(run.id);
      return ["failed", "partly", "stopped"].includes(run.state);
    });
  }, [recent]);

  return {
    /** Going on, waiting for something, and ended part way. */
    running,
    waiting,
    cut,
    /** Kept runs, newest first; null while they are read. */
    recent,
    records,
    error,
    load,
    find,
    /** What this page started, by workflow id. */
    started,
    startedRun: (id: string): RunFacts | null => {
      const result = started[id]?.result;
      if (!result) return null;
      const known = result.runId && result.state !== "previewed" ? find(result.runId) : null;
      // The live row has no summary or list of changes; what the call answered has.
      return known && known.state !== result.state ? known : { ...known, ...factsOfResult(result) };
    },
    start,
    forget,
    /** `<run id>:<what>` of the button that works now. */
    busy,
    answer: (run: RunFacts, values: Record<string, unknown> & { declined?: boolean }) =>
      act(
        `${run.runId}:answer`,
        async (e) => {
          const result = await e.answerWorkflowRun(run.runId, values);
          // A no ends the run: that is what was asked for, not a failure.
          return values.declined && result.state === "stopped" ? true : result;
        },
        "Answered.",
      ),
    stop: (run: RunFacts) =>
      act(`${run.runId}:stop`, (e) => e.stopWorkflowRun(run.runId), `${run.name} was stopped.`),
    goOn: (run: RunFacts, from?: string) =>
      act(
        `${run.runId}:go`,
        (e) => e.resumeWorkflowRun(run.runId, from ? { from } : {}),
        `${run.name} went on.`,
      ),
    undo: (run: RunFacts) =>
      act(`${run.runId}:undo`, (e) => e.undoWorkflowRun(run.runId), `${run.name} was taken back.`),
    /** A private answer, for the owner's own screen; undefined after a restart. */
    privateValue: async (runId: string, stepKey: string) =>
      (await engine()).privateStepValue(runId, stepKey),
  };
}

export type WorkflowRuns = ReturnType<typeof useWorkflowRuns>;

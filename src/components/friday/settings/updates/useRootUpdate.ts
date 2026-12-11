/**
 * State of the whole-folder update for Settings > Updates: the folder's status (record, lock, snapshots), the live
 * events of a running job, and one function per engine job. The engine runs in main (electron/root-update.cjs); this
 * hook only sends choices and shows what comes back. No timer: it reads on mount, after each job and on each event.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  onRootUpdateProgress,
  rootUpdateApply,
  rootUpdateAvailable,
  rootUpdateCancel,
  rootUpdateCheck,
  rootUpdateRemoveSnapshot,
  rootUpdateRetrySetup,
  rootUpdateStatus,
  rootUpdateTrustFolder,
  rootUpdateUndo,
  describeRootResult,
  type RootApplyChoice,
  type RootEvent,
  type RootResult,
  type RootRow,
  type RootStatus,
} from "@/lib/friday/root-update";
import type { ListLoad } from "./shared";

export type RootRun = {
  op: "check" | "apply" | "undo" | "retry-setup";
  /** The step the engine is on (1..8) and its text, as the engine names them. */
  step: number;
  steps: number;
  text: string;
  /** What each step said when it started, by number, so finished steps stay readable. */
  stepTexts: Record<number, string>;
  rows: RootRow[];
  fetch: { phase: string; percent: number } | null;
  log: string[];
};

export function useRootUpdate() {
  const available = rootUpdateAvailable();
  const [status, setStatus] = useState<RootStatus | null>(null);
  const [load, setLoad] = useState<ListLoad>("idle");
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<RootRun | null>(null);
  const [result, setResult] = useState<{ result: RootResult; check: boolean; text: string } | null>(
    null,
  );
  const runRef = useRef<RootRun | null>(null);

  const refresh = useCallback(async () => {
    if (!rootUpdateAvailable()) return;
    setLoad((current) => (current === "ready" ? current : "loading"));
    setError(null);
    try {
      const next = await rootUpdateStatus();
      if (next.ok === false && next.error) {
        setError(next.error);
        setLoad("error");
        return;
      }
      setStatus(next);
      setLoad("ready");
    } catch (failure) {
      setError(String((failure as Error)?.message || failure));
      setLoad("error");
    }
  }, []);

  useEffect(() => deferEffect(() => void refresh()), [refresh]);

  useEffect(
    () =>
      onRootUpdateProgress((event: RootEvent) => {
        const base: RootRun = runRef.current ?? {
          op: (event.op as RootRun["op"]) || "apply",
          step: 0,
          steps: 8,
          text: "",
          stepTexts: {},
          rows: [],
          fetch: null,
          log: [],
        };
        const next: RootRun = { ...base };
        if (event.type === "step") {
          next.step = event.step;
          next.steps = event.steps;
          next.text = event.text;
          next.stepTexts = { ...base.stepTexts, [event.step]: event.text };
        } else if (event.type === "row") next.rows = [...base.rows, event.row].slice(-300);
        else if (event.type === "fetch") next.fetch = { phase: event.phase, percent: event.percent };
        else if (event.type === "log") next.log = [...base.log, event.line].slice(-40);
        runRef.current = next;
        setRun(next);
      }),
    [],
  );

  const job = useCallback(
    async (op: RootRun["op"], call: () => Promise<RootResult>) => {
      runRef.current = {
        op,
        step: 0,
        steps: 8,
        text: "",
        stepTexts: {},
        rows: [],
        fetch: null,
        log: [],
      };
      setRun(runRef.current);
      setResult(null);
      try {
        const out = await call();
        const text = describeRootResult(out, op === "check");
        setResult({ result: out, check: op === "check", text });
        if (out.code === 0 && !out.busy) toast.success(text);
        else if (!out.declined) toast.error(text);
        return out;
      } catch (failure) {
        const text = String((failure as Error)?.message || failure);
        setResult({ result: { ok: false, error: text }, check: op === "check", text });
        toast.error(text);
        return { ok: false, error: text } as RootResult;
      } finally {
        runRef.current = null;
        setRun(null);
        void refresh();
      }
    },
    [refresh],
  );

  return {
    available,
    status,
    load,
    error,
    run,
    result,
    running: run !== null || Boolean(status?.running),
    refresh,
    check: (choice?: RootApplyChoice) => job("check", () => rootUpdateCheck(choice)),
    apply: (choice?: RootApplyChoice) => job("apply", () => rootUpdateApply(choice)),
    undo: (snapshot?: string) => job("undo", () => rootUpdateUndo(snapshot)),
    retrySetup: () => job("retry-setup", () => rootUpdateRetrySetup()),
    cancel: async () => {
      await rootUpdateCancel();
      toast.message("Cancelling. Nothing is changed before the last, atomic step.");
    },
    trust: async () => {
      const out = await rootUpdateTrustFolder();
      if (out.ok) toast.success("Git now trusts this folder.");
      else if (!("declined" in out && out.declined)) toast.error(out.error || "Git was not changed.");
      void refresh();
    },
    removeSnapshot: async (name: string) => {
      const out = await rootUpdateRemoveSnapshot(name);
      if (!out.ok) toast.error(out.error || "The snapshot could not be removed.");
      void refresh();
    },
  };
}

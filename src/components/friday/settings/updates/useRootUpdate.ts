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
  rootUpdateBuild,
  rootUpdatePickZip,
  rootUpdateCancel,
  rootUpdateCheck,
  rootUpdateRemoveSnapshot,
  rootUpdateRetrySetup,
  rootUpdateStatus,
  rootUpdateTrustFolder,
  rootUpdateUndo,
  describeRootResult,
  type PickedZip,
  type RootApplyChoice,
  type RootEvent,
  type RootResult,
  type RootRunState,
  type RootStatus,
  foldRootEvent,
} from "@/lib/friday/root-update";
import type { ListLoad } from "./shared";

/** The run this page started: the step the engine is on, the rows, the fetch and the log (see foldRootEvent). */
export type RootRun = RootRunState;

export function useRootUpdate() {
  const available = rootUpdateAvailable();
  const [status, setStatus] = useState<RootStatus | null>(null);
  const [load, setLoad] = useState<ListLoad>("idle");
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<RootRun | null>(null);
  const [result, setResult] = useState<{
    result: RootResult;
    check: boolean;
    text: string;
    /** The engine's live output of that job (the build's npm lines), kept after the job ends. */
    log: string[];
    op: RootRun["op"];
  } | null>(null);
  const [zip, setZip] = useState<PickedZip | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const runRef = useRef<RootRun | null>(null);

  const refresh = useCallback(async () => {
    if (!rootUpdateAvailable()) return;
    setLoad((current) => (current === "ready" ? current : "loading"));
    setError(null);
    try {
      const next = await rootUpdateStatus();
      // A busy answer is not a broken folder: the last status stays on screen and the next read fills it in.
      if (next.busy) {
        setLoad((current) => (current === "loading" ? "idle" : current));
        return;
      }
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
        // Only the job this page started is shown: a status read, another op, an "end" or a late event never makes one.
        const next = foldRootEvent(runRef.current, event);
        if (!next || next === runRef.current) return;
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
        // The build job states its own outcome in full; every other job is told by the one describer.
        const text =
          op === "build" && out.message ? out.message : describeRootResult(out, op === "check");
        setResult({ result: out, check: op === "check", text, log: runRef.current?.log ?? [], op });
        if (out.code === 0 && !out.busy) toast.success(text);
        else if (!out.declined) toast.error(text);
        return out;
      } catch (failure) {
        const text = String((failure as Error)?.message || failure);
        setResult({
          result: { ok: false, error: text },
          check: op === "check",
          text,
          log: runRef.current?.log ?? [],
          op,
        });
        toast.error(text);
        return { ok: false, error: text } as RootResult;
      } finally {
        runRef.current = null;
        setRun(null);
        setCancelling(false);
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
    running: run !== null || status?.running === true,
    cancelling,
    zip,
    /** The native file dialog: the page gets the file's name and size and an opaque id, never its path. */
    pickZip: async () => {
      const picked = await rootUpdatePickZip();
      if (picked.ok && picked.id) setZip(picked);
      else if (!picked.declined) toast.error(picked.error || "The zip could not be chosen.");
      return picked;
    },
    clearZip: () => setZip(null),
    build: () => job("build", () => rootUpdateBuild()),
    refresh,
    check: (choice?: RootApplyChoice) => job("check", () => rootUpdateCheck(choice)),
    apply: (choice?: RootApplyChoice) => job("apply", () => rootUpdateApply(choice)),
    undo: (snapshot?: string) => job("undo", () => rootUpdateUndo(snapshot)),
    retrySetup: () => job("retry-setup", () => rootUpdateRetrySetup()),
    cancel: async () => {
      setCancelling(true);
      await rootUpdateCancel();
      toast.message("Cancelling. Nothing is changed before the last, atomic step; a started build is stopped.");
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

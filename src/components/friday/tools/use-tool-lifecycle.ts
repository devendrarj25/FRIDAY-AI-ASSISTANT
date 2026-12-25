/**
 * What the page does with one tool the owner added: test it again, share it, copy it, open its folder, update it from
 * its source, roll it back, let FRIDAY change it, or remove it. Work is tracked per tool, so one that waits never holds
 * the others, and a failure stays on the tool until the next try, not only in a toast.
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { Confirm } from "@/components/friday/install/ConfirmDialog";
import {
  duplicateToolPack,
  exportToolPack,
  forgeTool,
  openToolFolder,
  resetToolReliability,
  restoreToolPack,
  updateToolPackFromSource,
} from "@/lib/friday/brain/tool-forge";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { describeVerification, uninstallPack, verifyCapability } from "@/lib/friday/marketplace";
import { governance } from "@/lib/friday/self/governance";
import { diffLines } from "./tool-authoring";
import type { ToolkitView } from "./tool-model";

export type ToolWork =
  | "test"
  | "export"
  | "duplicate"
  | "folder"
  | "update"
  | "rollback"
  | "reset"
  | "trust"
  | "remove"
  | "forge";

const reasonOf = (failure: unknown, fallback: string) =>
  failure instanceof Error && failure.message ? failure.message : fallback;

export function useToolLifecycle({
  refresh,
  refreshUsage,
  ask,
  onOpen,
  onRemoved,
}: {
  refresh: () => Promise<unknown>;
  /** Reads usage and reliability again. */
  refreshUsage: () => Promise<unknown>;
  ask: (question: Confirm) => void;
  /** Opens the Details of a tool (a fresh copy). */
  onOpen: (id: string) => void;
  onRemoved: (id: string) => void;
}) {
  const [work, setWork] = useState<Readonly<Record<string, readonly ToolWork[]>>>({});
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [removeAsked, setRemoveAsked] = useState<string | null>(null);

  const setProblem = useCallback(
    (id: string, problem: string) =>
      setProblems(({ [id]: _old, ...rest }) => (problem ? { ...rest, [id]: problem } : rest)),
    [],
  );

  /** Runs one piece of work for one tool (it answers what went wrong, or "") and says whether it worked. */
  const run = async (id: string, kind: ToolWork, job: () => Promise<string>): Promise<boolean> => {
    if (work[id]?.includes(kind)) return false;
    setWork((current) => ({ ...current, [id]: [...(current[id] ?? []), kind] }));
    setProblem(id, "");
    try {
      const problem = await job();
      if (problem) {
        setProblem(id, problem);
        toast.error(problem);
      }
      return !problem;
    } catch (failure) {
      const problem = reasonOf(failure, "That did not work.");
      setProblem(id, problem);
      toast.error(problem);
      return false;
    } finally {
      setWork((current) => ({
        ...current,
        [id]: (current[id] ?? []).filter((entry) => entry !== kind),
      }));
    }
  };

  const testAgain = (t: ToolkitView) =>
    run(t.id, "test", async () => {
      const result = await verifyCapability(t.id);
      await refresh();
      if (!result.ok) return describeVerification(result);
      toast.success(`${t.name} passed its sandbox test. Its safe actions may run.`);
      return "";
    });

  const exportZip = (t: ToolkitView) =>
    run(t.id, "export", async () => {
      const result = await exportToolPack(t.id);
      if (result.cancelled) return "";
      if (!result.ok) return result.error || `${t.name} could not be exported.`;
      toast.success(result.path ? `Saved to ${result.path}.` : `${t.name} exported.`);
      return "";
    });

  const duplicate = (t: ToolkitView) =>
    run(t.id, "duplicate", async () => {
      const result = await duplicateToolPack(t.id);
      if (!result.ok || !result.id) return result.error || `${t.name} could not be copied.`;
      await refresh();
      onOpen(result.id);
      toast.success(`${t.name} copied. The copy is yours to change.`);
      return "";
    });

  const openFolder = (t: ToolkitView) =>
    run(t.id, "folder", async () => {
      const result = await openToolFolder(t.id);
      if (!result.ok) return result.error || "The folder could not be opened.";
      return "";
    });

  const resetPause = (t: ToolkitView) =>
    run(t.id, "reset", async () => {
      const result = await resetToolReliability(t.id);
      if (!result.ok) return result.error || `${t.name} is still paused.`;
      await refreshUsage();
      toast.success(`${t.name} may run again.`);
      return "";
    });

  /** The owner read the text that looks like an instruction: FRIDAY may describe and use the tool again. */
  const trustText = (t: ToolkitView) =>
    run(t.id, "trust", async () => {
      const result = await safeCall(
        `toolpacks:warnings-clear:${t.id}`,
        () => desktopApi()?.clearToolWarnings?.(t.id),
        { fallback: null },
      );
      if (!result?.ok) return result?.error || "That could not be saved.";
      await refresh();
      toast.success(`${t.name}: noted. A new version is looked at again.`);
      return "";
    });

  /** `lines` say what changes; the previous version is archived by main and comes back if the update fails. */
  const update = (t: ToolkitView, lines: string[], onDone: () => void) =>
    ask({
      title: `Update ${t.name}?`,
      lines: [
        ...lines,
        "The new version is tested in the sandbox first. If it fails, the version you have stays.",
      ],
      confirmLabel: "Update",
      run: () =>
        void run(t.id, "update", async () => {
          const result = await updateToolPackFromSource(t.id);
          await refresh();
          onDone();
          if (!result.ok)
            return (
              result.error ||
              `The update failed its sandbox test.${result.restored ? " Your previous version is back." : ""}`
            );
          toast.success(`${t.name} is now ${result.version ? `v${result.version}` : "updated"}.`, {
            description: diffLines(result.diff).join("\n") || undefined,
          });
          return "";
        }),
    });

  const rollBack = (
    t: ToolkitView,
    to: { stamp: string; version: string },
    lines: string[],
    onDone: () => void,
  ) =>
    ask({
      title: `Roll ${t.name} back to v${to.version}?`,
      lines: [
        ...lines,
        "The version you have now is kept in the list. The old one is tested again before its safe actions turn on.",
      ],
      confirmLabel: "Roll back",
      run: () =>
        void run(t.id, "rollback", async () => {
          const result = await restoreToolPack(t.id, to.stamp);
          await refresh();
          onDone();
          if (!result.ok) return result.error || `${t.name} could not be rolled back.`;
          const check = result.verification as { ok?: boolean } | null | undefined;
          if (check && check.ok === false) return describeVerification(check as never);
          toast.success(`${t.name} is back to v${result.version || to.version}.`);
          return "";
        }),
    });

  /** FRIDAY rewrites the tool: to fix what failed, or to make the change the owner describes. */
  const forgeChange = (t: ToolkitView, change?: string) =>
    run(t.id, "forge", async () => {
      const goal = change || `Fix ${t.name}: ${t.verification?.error || t.summary}`;
      const result = await forgeTool({
        goal,
        repairOf: { id: t.id },
        ...(change ? { change } : {}),
      });
      await refresh();
      if (result.stage !== "done") return result.error || `${t.name} was not changed.`;
      toast.success(result.summary || `${t.name} changed.`);
      return "";
    });

  /** The first press asks, the second files the removal; it waits for the approval without holding any other tool. */
  const remove = (t: ToolkitView) => {
    if (t.origin !== "workspace") return;
    if (removeAsked !== t.id) {
      setRemoveAsked(t.id);
      return;
    }
    setRemoveAsked(null);
    void run(t.id, "remove", async () => {
      const item = await governance.submit({
        kind: "install",
        title: `Remove tool — ${t.name}`,
        rationale: `Deletes the installed pack ${t.id} from this workspace. Tools that ship with FRIDAY are refused. This cannot be undone from the Tools page.`,
        risk: "risky",
        evidence: [`capability:${t.id}`],
        apply: async () => {
          const result = await uninstallPack(t.id);
          if (!result?.ok) return { ok: false, detail: result?.error || "Uninstall failed." };
          return { ok: true, detail: `removed ${t.id}` };
        },
      });
      if (item.stage === "rejected") return "You did not approve this change.";
      if (item.stage !== "completed") return item.error || "The change did not complete.";
      toast.success(`${t.name} removed.`);
      onRemoved(t.id);
      await refresh();
      return "";
    });
  };

  return {
    working: (id: string, kind: ToolWork) => work[id]?.includes(kind) === true,
    problemOf: (id: string) => problems[id] ?? "",
    testAgain,
    exportZip,
    duplicate,
    openFolder,
    resetPause,
    trustText,
    update,
    rollBack,
    forgeChange,
    remove,
    removeAsked,
    cancelRemove: () => setRemoveAsked(null),
  };
}

export type ToolLifecycle = ReturnType<typeof useToolLifecycle>;

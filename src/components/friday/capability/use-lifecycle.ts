/**
 * What the page does with one item the owner added: test it again, share it, copy it, open its folder, update it from
 * its source, roll it back, let FRIDAY change it, or remove it. Work is tracked per item, so one that waits never holds
 * the others, and a failure stays on it until the next try, not only in a toast.
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { reportRemoval } from "@/components/friday/capability-verification";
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
import {
  describeVerification,
  uninstallPack,
  verifyCapability,
  type CapabilityRemoval,
} from "@/lib/friday/marketplace";
import { governance } from "@/lib/friday/self/governance";
import { diffLines } from "../tools/tool-authoring";
import { KEEPS_DATA, type CapabilityKind, type CapabilityView } from "./capability-model";
import { useWords } from "./words";

export type CapabilityWork =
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

export function useLifecycle({
  kind,
  refresh,
  refreshUsage,
  ask,
  onOpen,
  onRemoved,
}: {
  kind: CapabilityKind;
  refresh: () => Promise<unknown>;
  /** Reads usage and reliability again. */
  refreshUsage: () => Promise<unknown>;
  ask: (question: Confirm) => void;
  /** Opens the Details of an item (a fresh copy). */
  onOpen: (id: string) => void;
  onRemoved: (id: string) => void;
}) {
  const words = useWords();
  const [work, setWork] = useState<Readonly<Record<string, readonly CapabilityWork[]>>>({});
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [removeAsked, setRemoveAsked] = useState<string | null>(null);

  const setProblem = useCallback(
    (id: string, problem: string) =>
      setProblems(({ [id]: _old, ...rest }) => (problem ? { ...rest, [id]: problem } : rest)),
    [],
  );

  /** Runs one piece of work for one item (it answers what went wrong, or "") and says whether it worked. */
  const run = async (
    id: string,
    kind: CapabilityWork,
    job: () => Promise<string>,
  ): Promise<boolean> => {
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

  const testAgain = (t: CapabilityView) =>
    run(t.id, "test", async () => {
      const result = await verifyCapability(t.id);
      await refresh();
      if (!result.ok) return describeVerification(result);
      if (result.waiting) {
        toast.message(`${t.name}: ${describeVerification(result)}`, { duration: 12000 });
        return "";
      }
      toast.success(
        `${t.name} passed its sandbox test. ${words.part === words.one ? "It may run once it is on." : `Its safe ${words.parts} may run.`}`,
      );
      return "";
    });

  const exportZip = (t: CapabilityView) =>
    run(t.id, "export", async () => {
      const result = await exportToolPack(t.id);
      if (result.cancelled) return "";
      if (!result.ok) return result.error || `${t.name} could not be exported.`;
      toast.success(result.path ? `Saved to ${result.path}.` : `${t.name} exported.`);
      return "";
    });

  const duplicate = (t: CapabilityView) =>
    run(t.id, "duplicate", async () => {
      const result = await duplicateToolPack(t.id);
      if (!result.ok || !result.id) return result.error || `${t.name} could not be copied.`;
      await refresh();
      onOpen(result.id);
      toast.success(`${t.name} copied. The copy is yours to change.`);
      return "";
    });

  const openFolder = (t: CapabilityView) =>
    run(t.id, "folder", async () => {
      const result = await openToolFolder(t.id);
      if (!result.ok) return result.error || "The folder could not be opened.";
      return "";
    });

  const resetPause = (t: CapabilityView) =>
    run(t.id, "reset", async () => {
      const result = await resetToolReliability(t.id);
      if (!result.ok) return result.error || `${t.name} is still paused.`;
      await refreshUsage();
      toast.success(`${t.name} may run again.`);
      return "";
    });

  /** The owner read the text that looks like an instruction: FRIDAY may describe and use it again. */
  const trustText = (t: CapabilityView) =>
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
  const update = (t: CapabilityView, lines: string[], onDone: () => void) =>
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
    t: CapabilityView,
    to: { stamp: string; version: string },
    lines: string[],
    onDone: () => void,
  ) =>
    ask({
      title: `Roll ${t.name} back to v${to.version}?`,
      lines: [
        ...lines,
        "The version you have now is kept in the list. The old one is tested again before it may run.",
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

  /** FRIDAY rewrites it: to fix what failed, or to make the change the owner describes. */
  const forgeChange = (t: CapabilityView, change?: string) =>
    run(t.id, "forge", async () => {
      const goal = change || `Fix ${t.name}: ${t.verification?.error || t.summary}`;
      const result = await forgeTool({
        ...(kind === "tools" ? {} : { tree: kind }),
        goal,
        repairOf: { id: t.id },
        ...(change ? { change } : {}),
      });
      await refresh();
      if (result.stage !== "done") return result.error || `${t.name} was not changed.`;
      toast.success(result.summary || `${t.name} changed.`);
      return "";
    });

  /**
   * The first press asks, the second files the removal; it waits for the approval without holding any other. A kind that
   * keeps something for the owner asks at once what becomes of it.
   */
  const remove = (t: CapabilityView) => {
    if (t.origin !== "workspace") return;
    if (KEEPS_DATA.has(kind)) {
      ask({
        title: `Remove ${t.name}?`,
        lines: [
          `The ${words.one} goes from your FRIDAY folder once you approve it. Undo stands in the notice that follows.`,
          "What it saved for you can stay for when you add it again.",
        ],
        confirmLabel: "Remove, keep its data",
        destructive: true,
        run: () => fileRemoval(t, "keep"),
        also: { label: "Remove with its data", run: () => fileRemoval(t, "remove") },
      });
      return;
    }
    if (removeAsked !== t.id) {
      setRemoveAsked(t.id);
      return;
    }
    setRemoveAsked(null);
    fileRemoval(t);
  };

  const fileRemoval = (t: CapabilityView, data?: "keep" | "remove") =>
    void run(t.id, "remove", async () => {
      let removal: CapabilityRemoval = { ok: true };
      const item = await governance.submit({
        kind: "install",
        title: `Remove ${words.one} — ${t.name}`,
        rationale: `Deletes the installed pack ${t.id} from this workspace. ${words.Many} that ship with FRIDAY are refused.${data === "remove" ? " What it saved goes with it." : ""} The notice that follows can undo it.`,
        risk: "risky",
        evidence: [`capability:${t.id}`],
        apply: async () => {
          removal = await uninstallPack(t.id, data ? { data } : {});
          if (!removal.ok) return { ok: false, detail: removal.error || "Uninstall failed." };
          return { ok: true, detail: `removed ${t.id}` };
        },
      });
      if (item.stage === "rejected") return "You did not approve this change.";
      if (item.stage !== "completed") return item.error || "The change did not complete.";
      onRemoved(t.id);
      await refresh();
      reportRemoval(removal, t.name, refresh);
      return "";
    });

  return {
    working: (id: string, kind: CapabilityWork) => work[id]?.includes(kind) === true,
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

export type Lifecycle = ReturnType<typeof useLifecycle>;

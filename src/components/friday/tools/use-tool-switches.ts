/**
 * Every on and off switch of the Tools page: one action, one toolkit, the ticked ones, or all. Each is one batch write
 * through the one enable store; an action that changes things or ships off waits for the owner's yes first.
 */
import { useState } from "react";
import { toast } from "sonner";
import type { Confirm } from "@/components/friday/install/ConfirmDialog";
import { setCapabilitiesEnabled } from "@/lib/friday/capability-trees";
import {
  actionChange,
  confirmBeforeOn,
  planBulk,
  planOwnTurnOn,
  planRestore,
  type BulkKind,
  type EnableChange,
  type GatedAction,
  type Tier,
  type ToolActionView,
  type ToolkitView,
} from "./tool-model";

export const DESKTOP_ONLY = "This change needs the FRIDAY desktop app.";
/** Lines a confirmation lists one by one before it sums up the rest. */
const CONFIRM_LIST = 10;
const TIER_LABEL: Record<Tier, string> = { safe: "Safe", write: "Write", exec: "Exec" };

const listed = (lines: string[]) =>
  lines.length > CONFIRM_LIST
    ? [...lines.slice(0, CONFIRM_LIST), `…and ${lines.length - CONFIRM_LIST} more.`]
    : lines;

const gatedLines = (list: GatedAction[]) =>
  listed(
    list.map(
      (g) => `${g.toolkit} · ${g.action} (${g.risk}) — ${g.prompt || "asks before each call"}`,
    ),
  );

const skippedLine = (skipped: GatedAction[]) =>
  `${skipped.length} action${skipped.length === 1 ? " stays" : "s stay"} off because ${skipped.length === 1 ? "it is" : "they are"} off by default (exec, sensitive, or added by you). Turn each on from its Details.`;

/** One batch write; the main process broadcasts the change once and the list re-reads itself. */
async function apply(supported: boolean, changes: EnableChange[], done: string): Promise<boolean> {
  if (!supported) {
    toast.error(DESKTOP_ONLY);
    return false;
  }
  if (!changes.length) {
    toast.info("Nothing to change: those switches are already set.");
    return false;
  }
  const result = await setCapabilitiesEnabled(changes);
  if (!result.ok && !result.applied.length) {
    toast.error(result.error || "The switches could not be saved. Nothing was changed.", {
      action: { label: "Retry", onClick: () => void apply(supported, changes, done) },
    });
    return false;
  }
  if (result.refused.length) {
    toast.warning(
      `${result.refused.length} switch${result.refused.length === 1 ? " was" : "es were"} refused.`,
      {
        duration: 12000,
        description: result.refused
          .slice(0, 4)
          .map((r) => `${r.id}: ${r.reason}`)
          .join("\n"),
      },
    );
  }
  if (result.applied.length) toast.success(done);
  return true;
}

export function useToolSwitches({
  toolkits,
  supported,
  ask,
  clearSelection,
}: {
  toolkits: ToolkitView[];
  supported: boolean;
  /** The page's one confirmation dialog. */
  ask: (question: Confirm) => void;
  clearSelection: () => void;
}) {
  // One entry per toolkit whose switch is being saved, so a slow row never holds the others.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState<BulkKind | "restore" | null>(null);
  const setBusy = (id: string, on: boolean) =>
    setBusyIds((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** `row` is the toolkit whose own switch was pressed; `hidden` counts ticked toolkits the filters do not show. */
  const runPlan = (kind: BulkKind, targets: ToolkitView[], row: string | null, hidden = 0) => {
    const plan = planBulk(kind, targets);
    const turningOn = kind === "on-selected" || kind === "on-safe";
    const what =
      targets.length === 1
        ? targets[0]!.name
        : kind === "on-safe" || kind === "off-all"
          ? "every toolkit"
          : `${targets.length} toolkits`;
    const go = async () => {
      if (row) setBusy(row, true);
      else setBulkBusy(kind);
      try {
        if (!plan.changes.length && plan.skipped.length) {
          toast.info(skippedLine(plan.skipped));
          return;
        }
        const saved = await apply(
          supported,
          plan.changes,
          `${what}: ${plan.changes.length} action${plan.changes.length === 1 ? "" : "s"} turned ${turningOn ? "on" : "off"}.`,
        );
        if (plan.skipped.length && plan.changes.length) toast.info(skippedLine(plan.skipped));
        // A write that failed keeps the ticks, so it can be tried again.
        if (row === null && saved) clearSelection();
      } finally {
        if (row) setBusy(row, false);
        else setBulkBusy(null);
      }
    };
    const hiddenLines = hidden
      ? [
          `${hidden} of the ${targets.length} ticked toolkit${targets.length === 1 ? " is" : "s are"} hidden by the filters. This changes: ${listed(targets.map((t) => t.name)).join(", ")}`,
        ]
      : [];
    if (turningOn && plan.confirm.length) {
      ask({
        title: `Turn on ${plan.confirm.length} action${plan.confirm.length === 1 ? "" : "s"} that change things?`,
        lines: [
          "These actions write files or settings, or run programs. FRIDAY still asks before each call unless autonomy is Full, and Stop everything halts them.",
          ...hiddenLines,
          ...gatedLines(plan.confirm),
          ...(plan.skipped.length ? [skippedLine(plan.skipped)] : []),
        ],
        confirmLabel: "Turn on",
        run: () => void go(),
      });
      return;
    }
    if (kind === "off-all") {
      ask({
        title: "Turn off every tool?",
        lines: [
          `${plan.changes.length} action${plan.changes.length === 1 ? "" : "s"} turn off. FRIDAY will not use any tool in chat or voice until you turn some back on.`,
        ],
        confirmLabel: "Turn off all",
        destructive: true,
        run: () => void go(),
      });
      return;
    }
    if (hidden && plan.changes.length) {
      ask({
        title: `Turn ${turningOn ? "on" : "off"} tools you cannot see now?`,
        lines: hiddenLines,
        confirmLabel: turningOn ? "Turn on" : "Turn off",
        run: () => void go(),
      });
      return;
    }
    void go();
  };

  const onToolkitSwitch = (t: ToolkitView) => {
    if (t.actions.some((a) => a.enabled)) {
      runPlan("off-selected", [t], t.id);
      return;
    }
    const own = planOwnTurnOn(t);
    if (!own) {
      runPlan("on-selected", [t], t.id);
      return;
    }
    ask({
      title: `Turn on ${t.name}?`,
      lines: [
        `You added this tool and it passed its sandbox test. These safe actions then run without asking: ${listed(own.confirm.map((g) => g.action)).join(", ")}.`,
        ...(own.skipped.length
          ? [
              `Still off, each with its own switch in Details: ${listed(own.skipped.map((g) => g.action)).join(", ")}.`,
            ]
          : []),
      ],
      confirmLabel: "Turn on",
      run: () => {
        setBusy(t.id, true);
        void apply(
          supported,
          own.changes,
          `${t.name}: ${own.changes.length} safe action${own.changes.length === 1 ? "" : "s"} turned on.`,
        ).finally(() => setBusy(t.id, false));
      },
    });
  };

  /** The per-action switch in Details: an off-by-default, sensitive, write or exec action asks first. */
  const onActionSwitch = (t: ToolkitView, a: ToolActionView, next: boolean) => {
    const label = t.single ? t.name : `${t.name} · ${a.name}`;
    const go = async () => {
      setBusy(t.id, true);
      try {
        await apply(supported, [actionChange(a, next)], `${label} turned ${next ? "on" : "off"}.`);
      } finally {
        setBusy(t.id, false);
      }
    };
    if (!next || !confirmBeforeOn(a)) {
      void go();
      return;
    }
    ask({
      title: `Turn on ${label}?`,
      lines: [
        `Risk: ${TIER_LABEL[a.risk]}${a.kernelTool ? ` (runs ${a.kernelTool})` : ""}.`,
        a.approvalPrompt || t.approvalPrompt || "FRIDAY asks before each call.",
        ...(a.default === "off" ? ["This action ships off. Only you can turn it on, here."] : []),
        ...(a.sensitive
          ? ["Sensitive: its output is never sent to a model; you see it only in the Test log."]
          : []),
        a.risk === "safe"
          ? "It runs without asking once it is on."
          : "FRIDAY still asks before each call unless autonomy is Full.",
      ],
      confirmLabel: "Turn on",
      run: () => void go(),
    });
  };

  const onRestore = () => {
    const changes = planRestore(toolkits);
    ask({
      title: "Restore every tool to its defaults?",
      lines: [
        "Safe actions go back on, write actions go back to asking, and exec and sensitive actions go back off.",
        "Tools you installed keep their switches. Your Allow, Ask and Deny permissions are kept.",
      ],
      confirmLabel: "Restore defaults",
      destructive: true,
      run: () => {
        setBulkBusy("restore");
        void apply(supported, changes, "Every tool is back to its defaults.").finally(() =>
          setBulkBusy(null),
        );
      },
    });
  };

  return { busyIds, bulkBusy, runPlan, onToolkitSwitch, onActionSwitch, onRestore };
}

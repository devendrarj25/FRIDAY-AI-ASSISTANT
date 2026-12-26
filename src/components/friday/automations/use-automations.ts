/** Everything the Automations page reads and does: the list of all owners, the yes that waits, and one press at a time. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import type { Automation } from "@/lib/friday/automations";
import {
  allowAutomation,
  loadAutomations,
  removeAutomation,
  runAutomation,
  switchAutomation,
  type AutomationList,
  type Change,
} from "@/lib/friday/automations-host";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, isDesktopApp } from "@/lib/friday/desktop";
import { personalDesk } from "@/lib/friday/personal-desk";
import { preferences } from "@/lib/friday/preferences";
import { agentRuns } from "@/lib/friday/self/agent-run-store";
import { governance, type GovItem, type GovState } from "@/lib/friday/self/governance";
import { useBackgroundTasks } from "@/lib/friday/self/use-self";
import { senseSwitch } from "@/lib/friday/senses";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { usePreferences } from "@/lib/friday/use-preferences";

const NO_GOV: GovState = { items: [], pending: [], lastChangeAt: 0 };
/** A run that started by itself and waits, or a workflow of this page that is being saved. */
const OURS = /^gov:(?:workflow-schedule|workflow-trigger|workflow-launch|agent-run|agent):/;
export const waitingYes = (pending: readonly GovItem[]): GovItem[] =>
  pending.filter((item) => item.stage === "waiting-approval" && OURS.test(item.id));

const EVERY = 30_000;
type Changes = { onCapabilitiesChanged?: (cb: () => void) => () => void };

export function useAutomations() {
  const supported = isDesktopApp();
  const navigate = useNavigate();
  const [list, setList] = useState<AutomationList | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<ReadonlyMap<string, string>>(() => new Map());
  const jobs = useBackgroundTasks();
  const { toggles } = usePreferences();
  const { pending } = useSyncExternalStore(
    governance.subscribe,
    governance.getSnapshot,
    () => NO_GOV,
  );
  const waiting = useMemo(() => waitingYes(pending), [pending]);

  // The newest look wins: a slow one that was overtaken changes nothing.
  const turn = useRef(0);
  const load = useCallback(
    async (fresh = false) => {
      if (!supported) return;
      const mine = (turn.current += 1);
      if (fresh) setReading(true);
      try {
        const next = await loadAutomations({ fresh });
        if (mine !== turn.current) return;
        setList(next);
        setError("");
        setNow(Date.now());
      } catch (failure) {
        if (mine === turn.current)
          setError(
            failure instanceof Error ? failure.message : "The automations could not be read.",
          );
      } finally {
        if (fresh) setReading(false);
      }
    },
    [supported],
  );
  // The first look asks every owner, also Windows and n8n; what changes later is read when its owner says so.
  useEffect(() => deferEffect(() => void load(true)), [load]);
  useEffect(() => {
    const again = () => void load();
    const stops = [
      personalDesk.subscribe(again),
      agentRuns.subscribe(again),
      (desktopApi() as unknown as Changes | null)?.onCapabilitiesChanged?.(again),
    ];
    return () => stops.forEach((stop) => stop?.());
  }, [load]);
  const last = jobs.runs[0]?.id ?? "";
  const switches =
    jobs.jobs.map((job) => (job.enabled ? "1" : "0")).join("") + String(jobs.running);
  useEffect(() => deferEffect(() => void load()), [load, last, switches, toggles, pending.length]);
  useLivePoll("automations", () => load(), EVERY, supported);

  const hold = useCallback(
    async (row: Automation, what: string, job: () => Promise<Change>) => {
      setBusy((map) => new Map(map).set(row.id, what));
      try {
        const done = await job();
        toast[done.ok ? "success" : "error"](done.text);
        await load();
        return done.ok;
      } catch (failure) {
        toast.error(failure instanceof Error ? failure.message : "That did not work.");
        return false;
      } finally {
        setBusy((map) => {
          const next = new Map(map);
          next.delete(row.id);
          return next;
        });
      }
    },
    [load],
  );

  const flip = async (row: Automation, on: boolean) => {
    if (
      row.source === "upkeep" &&
      !on &&
      ["desk-reminders", "workflows", "agents"].includes(row.ref)
    ) {
      const yes = await askConfirm({
        title: `Switch off “${row.name}”?`,
        lines: [
          row.ref === "desk-reminders"
            ? "No reminder will ring until you switch it on again."
            : row.ref === "workflows"
              ? "No workflow will start at its time or on an event until you switch it on again."
              : "No agent will start at its time until you switch it on again.",
        ],
        confirmLabel: "Switch it off",
      });
      if (!yes) return;
    }
    await hold(row, "switch", () => switchAutomation(row, on));
  };
  const allow = (row: Automation) => hold(row, "allow", () => allowAutomation(row));
  const run = (row: Automation) => hold(row, "run", () => runAutomation(row));
  const remove = async (row: Automation): Promise<boolean> => {
    const yes = await askConfirm({
      title: `Remove “${row.name}”?`,
      lines: [
        row.source === "workflow"
          ? "This workflow of yours is taken off this PC. Its versions stay in FRIDAY's backup folder."
          : row.source === "agent"
            ? "Only the time you gave it goes. The agent stays."
            : "It will not come back at its time.",
      ],
      confirmLabel: "Remove",
      destructive: true,
    });
    return yes ? hold(row, "remove", () => removeAutomation(row)) : false;
  };
  const watch = (toggle: string, on: boolean) => {
    preferences.setToggle(toggle, on);
    toast.success(
      `FRIDAY ${on ? "watches" : "no longer watches"} “${senseSwitch(toggle)?.label ?? toggle}”.`,
    );
  };
  const goto = (route: string) => {
    const url = new URL(route, "http://friday");
    void navigate({
      to: url.pathname,
      search: Object.fromEntries(url.searchParams),
    } as never);
  };

  return {
    supported,
    list,
    error,
    reading,
    now,
    jobs,
    toggles,
    waiting,
    busyOf: (id: string) => busy.get(id) ?? "",
    refresh: () => load(true),
    reload: () => load(),
    flip,
    allow,
    run,
    remove,
    hold,
    watch,
    goto,
  };
}
export type AutomationsState = ReturnType<typeof useAutomations>;

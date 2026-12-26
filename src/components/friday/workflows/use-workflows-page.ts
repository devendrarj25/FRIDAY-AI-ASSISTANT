/** What the Workflows page adds to the shared one: manifests, runs, the linked run, and the ways into the Builder. */
import { useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { openWorkflowInStudio } from "@/lib/friday/flow-workflow";
import { capabilityLink } from "@/lib/friday/page-addresses";
import { workflowPause } from "@/lib/friday/self/workflow-triggers";
import { workflowBuilder } from "@/lib/friday/workflow-builder-store";
import { parseWorkflowsSearch } from "@/lib/friday/workflows-sections";
import type { CapabilityPageState } from "../capability/use-capability-page";
import { leaveDraft } from "./leave-draft";
import { draftOf, packOf, triggersOf } from "./pack-of";
import type { RunFacts } from "./run-model";
import type { RunLinks } from "./RunView";
import { useWorkflowRuns } from "./use-workflow-runs";

const midnight = (now: number) => new Date(now).setHours(0, 0, 0, 0);

export function useWorkflowsPage(page: CapabilityPageState) {
  const navigate = useNavigate();
  const { rows, itemOf, supported, now } = page;
  const packs = useMemo(
    () =>
      rows.flatMap((row) => {
        const item = itemOf(row.id);
        return item ? [packOf(item)] : [];
      }),
    [rows, itemOf],
  );
  const byId = useMemo(() => new Map(packs.map((pack) => [pack.id, pack])), [packs]);
  const runs = useWorkflowRuns({ supported, runsVersion: page.runsVersion });

  // A linked run is applied once, while rendering; the shared page then clears the address.
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const { run: linked } = parseWorkflowsSearch(raw);
  const [seen, setSeen] = useState<string | undefined>();
  const [openRun, setOpenRun] = useState("");
  const [log, setLog] = useState("runs");
  if (seen !== linked) {
    setSeen(linked);
    if (linked) {
      setOpenRun(linked);
      setLog("runs");
    }
  }

  const packFor = (id: string): WorkflowPackManifest | undefined => byId.get(id);
  const paused = packs.filter((pack) => pack.enabled && workflowPause(pack.id) > 0);
  const timed = packs.filter((pack) => pack.enabled && triggersOf(pack).length).length;

  /** Opens a workflow in the Builder; a draft with changes is only left after a yes. */
  const edit = async (id: string, asCopy = false) => {
    const pack = byId.get(id);
    if (!pack) return;
    const same = !asCopy && workflowBuilder.get().draft?.id === id;
    if (!same && !(await leaveDraft())) return;
    if (!same) workflowBuilder.open(draftOf(pack, asCopy), { unsaved: asCopy });
    page.close();
    page.setSection("builder");
  };
  const studio = (pack: WorkflowPackManifest, run?: RunFacts) => {
    const record = run ? runs.records?.find((row) => row.runId === run.runId) : undefined;
    // A run is drawn with the steps it had then, not with those of today.
    openWorkflowInStudio(record ? { ...pack, steps: record.steps } : pack, record);
  };
  const links: RunLinks = {
    onOpen: (id) => page.openItem(id),
    onStudio: (run) => {
      const pack = byId.get(run.id);
      if (pack) studio(pack, run);
    },
    onHint: (hint) => {
      const to =
        hint.kind === "connect" || !/^[a-z]+\//.test(hint.ref)
          ? { to: hint.kind === "connect" ? "/connectors" : "/install-manager" }
          : capabilityLink(hint.ref);
      if (to.to === "/workflows") page.openItem(hint.ref);
      else void page.leave(() => navigate(to as never));
    },
  };
  /** Run in a row: starts at once when it needs nothing from the owner, else its form is open and waits. */
  const run = (id: string) => {
    const pack = byId.get(id);
    if (!pack) return;
    page.openItem(id, "test");
    const missing = (pack.inputs ?? []).some(
      (input) => input.required && !String(input.default ?? "").trim(),
    );
    if (!missing && !runs.started[id]?.busy) void runs.start(pack, "real");
  };

  return {
    packs,
    packFor,
    paused,
    timed,
    runs,
    links,
    openRun,
    setOpenRun,
    /** Which list Activity shows: the runs whole, or the run log. */
    log,
    setLog,
    edit,
    studio,
    run,
    /** Runs since midnight; null while they are read. */
    today: runs.recent
      ? runs.recent.filter((row) => !row.preview && (row.startedAt ?? 0) >= midnight(now)).length
      : null,
  };
}

export type WorkflowsExtra = ReturnType<typeof useWorkflowsPage>;

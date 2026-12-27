import { useCallback, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { installer, type Job } from "@/lib/friday/installer-engine";
import { runnerPackage } from "@/lib/friday/model-sections";
import { refreshRunners } from "@/lib/friday/use-runners";
import { refreshEngineList } from "./engine-list-status";
import { refreshRunnerStatus } from "./runner-flow-status";
import runnersFile from "../../../../../config/local-runners.json";

/** Read both engine views again (the launcher tiles and "More engines") after an action changed what runs or exists. */
function refreshEngines(): void {
  void refreshRunnerStatus();
  void refreshEngineList();
  void refreshRunners();
}

export type Runner = (typeof runnersFile.runners)[number];

/**
 * What the flow needs of an engine: a launcher tile of config/local-runners.json, or a row of "More engines" (which
 * names its installer package itself, and has no official page of its own when the catalog row is the source).
 */
export type FlowRunner = Pick<Runner, "id" | "name" | "officialPage" | "stopHint"> & {
  pkg?: string | null;
};

/** The line under an engine once its install or update job stops. Pure. */
export function settledLine(
  name: string,
  action: "install" | "update",
  job: Pick<Job, "phase" | "error" | "reason">,
): string {
  const done = action === "update" ? "updated" : "installed";
  switch (job.phase) {
    case "Done":
      return `${name} ${done}.`;
    case "Failed":
      return `failed: ${job.error || job.reason || `${name} was not ${done}`}`;
    case "Manual":
      return `${name} needs a step of yours: ${job.reason || job.error || "see the Install Manager"}`;
    case "Needs OK":
      return `${name} waits for your OK in the Install Manager.`;
    case "Cancelled":
      return `${name} was not ${done}: cancelled.`;
    default:
      return `${name}: ${job.phase.toLowerCase()}.`;
  }
}

/**
 * What the engine buttons do, shared by the chips in Live Runtime and the tiles in Engines and launchers. Start, Stop and
 * Install each ask for a second click before anything runs on this PC; every answer is a line under the engine, and the
 * engine status is read again when the action ends. Install and Update go through the Install Manager (the second click
 * is the owner's confirmed OK, so the job carries `consent`), Start and Stop through the desktop's engine commands.
 */
export function useRunnerFlow() {
  /** "start:ollama", "stop:ollama": the one action waiting for its second click. */
  const [confirming, setConfirming] = useState("");
  const [installing, setInstalling] = useState("");
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const note = useCallback(
    (id: string, text: string) => setNotes((prev) => ({ ...prev, [id]: text })),
    [],
  );

  const start = useCallback(
    (runner: FlowRunner, model?: { path: string; name: string }) => {
      const api = desktopApi();
      if (!api?.startModelEngine) {
        note(runner.id, "Start runs in the desktop app on this PC.");
        return;
      }
      if (confirming !== `start:${runner.id}`) {
        setConfirming(`start:${runner.id}`);
        note(
          runner.id,
          `FRIDAY will launch ${runner.name} on this PC${model ? ` with ${model.name}` : ""}. Click Start again to allow it.`,
        );
        return;
      }
      setConfirming("");
      setBusy(runner.id);
      note(runner.id, `Starting ${runner.name}…`);
      void api
        .startModelEngine(runner.id, ...(model ? [model.path] : []))
        .then((result) =>
          note(
            runner.id,
            result.ok
              ? `${runner.name} is running. Its models are now routable.`
              : `failed: ${result.error || "it did not start"}`,
          ),
        )
        .catch((error: unknown) =>
          note(runner.id, `failed: ${error instanceof Error ? error.message : String(error)}`),
        )
        .finally(() => {
          setBusy("");
          refreshEngines();
        });
    },
    [confirming, note],
  );

  const stop = useCallback(
    (runner: FlowRunner) => {
      const api = desktopApi();
      if (!api?.stopModelEngine) {
        note(runner.id, runner.stopHint);
        return;
      }
      if (confirming !== `stop:${runner.id}`) {
        setConfirming(`stop:${runner.id}`);
        note(
          runner.id,
          `FRIDAY will stop ${runner.name}. Models it holds are unloaded. Click Stop again to allow it.`,
        );
        return;
      }
      setConfirming("");
      setBusy(runner.id);
      note(runner.id, `Stopping ${runner.name}…`);
      void api
        .stopModelEngine(runner.id)
        .then((result) =>
          note(
            runner.id,
            result.ok
              ? `${runner.name} stopped.`
              : `${result.error || runner.stopHint} ${runner.name} may have been started outside FRIDAY.`.trim(),
          ),
        )
        .catch((error: unknown) =>
          note(runner.id, `failed: ${error instanceof Error ? error.message : String(error)}`),
        )
        .finally(() => {
          setBusy("");
          refreshEngines();
        });
    },
    [confirming, note],
  );

  const install = useCallback(
    (runner: FlowRunner, action: "install" | "update" = "install") => {
      const pkg = runner.pkg ?? runnerPackage(runner.id);
      if (!pkg) {
        note(runner.id, `${runner.name} installs from its official page: ${runner.officialPage}`);
        return;
      }
      const key = `${action}:${runner.id}`;
      if (installing !== key) {
        setInstalling(key);
        note(
          runner.id,
          action === "update"
            ? `FRIDAY will download the newest ${runner.name} from its official source and update it through the Install Manager. Click Update again to allow it.`
            : `FRIDAY will download ${runner.name} from its official source and install it through the Install Manager. Click Install again to allow it.`,
        );
        return;
      }
      setInstalling("");
      // The second click is the owner's confirmed yes: the autonomy gate in the main process takes it as the OK.
      const job = installer.enqueue(pkg, action, { consent: true });
      if (!job) {
        note(runner.id, `${runner.name} could not be queued.`);
        return;
      }
      note(
        runner.id,
        `${action === "update" ? "Updating" : "Installing"} ${runner.name}. Progress is in the Install Manager; the status above updates when it finishes.`,
      );
      void installer.whenSettled(job.id).then((done) => {
        if (done) note(runner.id, settledLine(runner.name, action, done));
        refreshEngines();
      });
    },
    [installing, note],
  );

  return {
    notes,
    note,
    busy,
    confirmingStart: (id: string) => confirming === `start:${id}`,
    confirmingStop: (id: string) => confirming === `stop:${id}`,
    confirmingInstall: (id: string) => installing === `install:${id}`,
    confirmingUpdate: (id: string) => installing === `update:${id}`,
    start,
    stop,
    install,
  };
}

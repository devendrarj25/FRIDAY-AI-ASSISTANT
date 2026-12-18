import { useCallback, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { installer } from "@/lib/friday/installer-engine";
import { runnerPackage } from "@/lib/friday/model-sections";
import { refreshRunnerStatus } from "./runner-flow-status";
import runnersFile from "../../../../../config/local-runners.json";

export type Runner = (typeof runnersFile.runners)[number];

/**
 * What the engine buttons do, shared by the chips in Live Runtime and the tiles in Engines and launchers. Start, Stop and
 * Install each ask for a second click before anything runs on this PC; every answer is a line under the engine, and the
 * engine status is read again when the action ends. Install goes through the Install Manager, Start and Stop through the
 * desktop's engine commands.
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
    (runner: Runner) => {
      const api = desktopApi();
      if (!api?.startModelEngine) {
        note(runner.id, "Start runs in the desktop app on this PC.");
        return;
      }
      if (confirming !== `start:${runner.id}`) {
        setConfirming(`start:${runner.id}`);
        note(
          runner.id,
          `FRIDAY will launch ${runner.name} on this PC. Click Start again to allow it.`,
        );
        return;
      }
      setConfirming("");
      setBusy(runner.id);
      note(runner.id, `Starting ${runner.name}…`);
      void api
        .startModelEngine(runner.id)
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
          void refreshRunnerStatus();
        });
    },
    [confirming, note],
  );

  const stop = useCallback(
    (runner: Runner) => {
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
          void refreshRunnerStatus();
        });
    },
    [confirming, note],
  );

  const install = useCallback(
    (runner: Runner) => {
      const pkg = runnerPackage(runner.id);
      if (!pkg) {
        note(runner.id, `${runner.name} installs from its official page: ${runner.officialPage}`);
        return;
      }
      if (installing !== runner.id) {
        setInstalling(runner.id);
        note(
          runner.id,
          `FRIDAY will download ${runner.name} from its official source and install it through the Install Manager. Click Install again to allow it.`,
        );
        return;
      }
      setInstalling("");
      const job = installer.enqueue(pkg, "install");
      note(
        runner.id,
        job
          ? `Installing ${runner.name}. Progress is in the Install Manager; the status above updates when it finishes.`
          : `${runner.name} could not be queued.`,
      );
    },
    [installing, note],
  );

  return {
    notes,
    note,
    busy,
    confirmingStart: (id: string) => confirming === `start:${id}`,
    confirmingStop: (id: string) => confirming === `stop:${id}`,
    confirmingInstall: (id: string) => installing === id,
    start,
    stop,
    install,
  };
}

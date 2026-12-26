/** What FRIDAY watches, and every sense, listener and recorder that runs now with its own Stop. */
import { Eye } from "lucide-react";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { cameraSnapshot, setCameraEnabled } from "@/lib/friday/camera-awareness";
import {
  controlNotes,
  controlRows,
  panicPlan,
  subscribeControl,
} from "@/lib/friday/control-center";
import { preferences } from "@/lib/friday/preferences";
import { setScreenVision, screenVisionSnapshot } from "@/lib/friday/screen-awareness";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useAutonomy, useLedger } from "@/lib/friday/self/use-self";
import {
  PLUGIN_SENSE_HINT,
  PLUGIN_SENSE_IDS,
  PLUGIN_SENSE_LABEL,
  PLUGIN_SENSE_TOGGLE,
  SENSE_IDS,
  SENSE_LABEL,
  SENSE_TOGGLE,
  approvedFolderList,
  isSenseId,
  senseHint,
  stopAllPatch,
  switchesFromToggles,
  watchingLine,
} from "@/lib/friday/senses";
import { usePreferences } from "@/lib/friday/use-preferences";

export function WatchingSettings() {
  const prefs = usePreferences();
  const dial = useAutonomy();
  const voice = useSyncExternalStore(
    assistantMode.subscribe,
    assistantMode.getSnapshot,
    assistantMode.getSnapshot,
  );
  const noted = useSyncExternalStore(subscribeControl, controlNotes, controlNotes);
  const ledger = useLedger();
  const latest = ledger.tasks.reduce<(typeof ledger.tasks)[number] | null>(
    (best, task) => (!best || task.startedAt > best.startedAt ? task : best),
    null,
  );
  const rows = controlRows({
    toggles: prefs.toggles,
    halted: dial.halted,
    level: dial.approvalLevel,
    listening: voice.mode === "auto" && voice.listening,
    handsFree: voice.handsFree,
    screenOn: screenVisionSnapshot().enabled,
    cameraOn: cameraSnapshot().enabled,
    consent: false,
    lastEventAt: noted.senseAt,
    lastReceipt: latest?.title ?? noted.receipt,
  });
  const stopRow = (id: string) => {
    if (id.startsWith("sense:")) {
      const sense = id.slice("sense:".length);
      if (isSenseId(sense)) preferences.setToggle(SENSE_TOGGLE[sense], false);
      return;
    }
    if (id === "listener:mic") {
      assistantMode.setMode("manual");
      return;
    }
    if (id === "listener:hands-free") {
      assistantMode.setHandsFree(false);
      return;
    }
    if (id === "recorder:screen") {
      void setScreenVision({ enabled: false });
      return;
    }
    if (id === "recorder:camera") {
      void setCameraEnabled(false);
      return;
    }
    if (id === "autonomy:dial") autonomy.stopEverything();
  };
  const panic = async () => {
    const plan = panicPlan();
    autonomy.stopEverything();
    preferences.update({ toggles: plan.toggles });
    assistantMode.setHandsFree(false);
    assistantMode.setMode("manual");
    const [screen, camera] = await Promise.allSettled([
      setScreenVision({ enabled: false }),
      setCameraEnabled(false),
    ]);
    if (screen.status === "rejected" || camera.status === "rejected")
      toast.error("Stopped, but the screen or the camera did not answer. Look at the list above.");
    else toast.success("Stopped. Senses are off.");
  };

  return (
    <>
      <HudPanel
        title="What FRIDAY is watching"
        icon={Eye}
        hint={watchingLine(switchesFromToggles(prefs.toggles), prefs.toggles)}
      >
        {SENSE_IDS.map((id) => (
          <ToggleRow
            key={id}
            label={SENSE_LABEL[id]}
            hint={senseHint(id)}
            on={prefs.toggles[SENSE_TOGGLE[id]] === true}
            onToggle={() =>
              preferences.setToggle(SENSE_TOGGLE[id], prefs.toggles[SENSE_TOGGLE[id]] !== true)
            }
          />
        ))}
        {PLUGIN_SENSE_IDS.map((id) => (
          <ToggleRow
            key={id}
            label={PLUGIN_SENSE_LABEL[id]}
            hint={PLUGIN_SENSE_HINT[id]}
            on={prefs.toggles[PLUGIN_SENSE_TOGGLE[id]] === true}
            onToggle={() =>
              preferences.setToggle(
                PLUGIN_SENSE_TOGGLE[id],
                prefs.toggles[PLUGIN_SENSE_TOGGLE[id]] !== true,
              )
            }
          />
        ))}
        <label className="mt-3 block text-meta text-muted-foreground">
          Approved folders ({approvedFolderList(prefs.fields["senseFolders"]).length})
          <input
            value={prefs.fields["senseFolders"] ?? ""}
            onChange={(event) => preferences.setField("senseFolders", event.target.value)}
            placeholder="notes, Downloads"
            className="mt-1 h-8 w-full rounded-ctl border border-border bg-background px-2 font-mono text-xs text-foreground"
          />
        </label>
        <div className="mt-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              preferences.update({ toggles: stopAllPatch() });
              toast.success("Nothing is watched now");
            }}
          >
            Stop all watching
          </Button>
        </div>
      </HudPanel>

      <HudPanel title="Owner control" hint="Each sense, listener, and recorder, with a stop">
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.id} className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{row.label}</p>
                <p className="text-meta text-muted-foreground">
                  {row.on ? "ON" : "OFF"} · {row.detail}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={!row.on}
                title={!row.on ? "It is not running" : undefined}
                onClick={() => stopRow(row.id)}
              >
                Stop
              </Button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" onClick={() => panic()}>
            Panic
          </Button>
          <span className="min-w-0 flex-1 text-note text-muted-foreground">
            Stops everything at once: every run, the microphone, the screen, the camera and every
            sense. Resume brings the runs back; the senses stay off.
          </span>
        </div>
      </HudPanel>
    </>
  );
}

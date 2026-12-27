/** Settings > Voice > Engines: pick any engine by hand, and the experiments that are not part of a normal talk. */
import { FlaskConical } from "lucide-react";
import { RealtimeCloudSession } from "@/components/friday/settings/VoiceEngineSettings";
import { VoiceEnginesManual } from "@/components/friday/settings/VoiceEnginesManual";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { RealtimeEngineNotes } from "./RealtimeEngineNotes";

export function VoiceEnginesTab() {
  const prefs = usePreferences();
  return (
    <>
      <VoiceEnginesManual />
      <HudPanel title="Experiments" icon={FlaskConical} hint="off, and not needed for a talk">
        <details>
          <summary className="cursor-pointer text-meta-sm text-muted-foreground">
            Show the experiments
          </summary>
          <div className="mt-3 space-y-3 text-meta-sm text-muted-foreground">
            <ToggleRow
              label="Realtime voice (experimental)"
              hint="Auto mode only. Closes a pause sooner and starts speaking at the first clause. Nothing leaves this PC; it only moves timing."
              on={prefs.voice.realtimeExperiment === true}
              onToggle={() =>
                preferences.setVoice({
                  realtimeExperiment: prefs.voice.realtimeExperiment !== true,
                })
              }
            />
            <RealtimeCloudSession />
            <p className="text-foreground">Realtime engines</p>
            <RealtimeEngineNotes />
          </div>
        </details>
      </HudPanel>
    </>
  );
}

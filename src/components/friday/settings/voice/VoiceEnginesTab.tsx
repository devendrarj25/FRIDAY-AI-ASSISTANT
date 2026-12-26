/** Settings > Voice > Engines: pick any engine by hand. */
import { VoiceEnginesManual } from "@/components/friday/settings/VoiceEnginesManual";
import { HudPanel } from "@/components/friday/ui";
import { RealtimeEngineNotes } from "./RealtimeEngineNotes";

export function VoiceEnginesTab() {
  return (
    <>
      <VoiceEnginesManual />
      <HudPanel title="Realtime engines">
        <div className="space-y-3">
          <RealtimeEngineNotes />
        </div>
      </HudPanel>
    </>
  );
}

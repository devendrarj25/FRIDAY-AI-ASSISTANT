/** Settings > Voice > Cloud voice: keys, limits and what may leave this PC. */
import { VoiceEngineSettings } from "@/components/friday/settings/VoiceEngineSettings";
import { HudPanel } from "@/components/friday/ui";

export function VoiceCloudTab() {
  return (
    <>
      <HudPanel title="Cloud voice" hint="off until you allow it">
        <div className="space-y-3">
          <VoiceEngineSettings />
        </div>
      </HudPanel>
    </>
  );
}

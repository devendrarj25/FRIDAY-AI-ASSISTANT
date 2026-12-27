/** Settings > Voice > Cloud voice: her voice in the cloud, the free online voices, keys, limits and what may leave this PC. */
import { Cloud } from "lucide-react";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { VoiceEngineSettings } from "@/components/friday/settings/VoiceEngineSettings";
import { CloudVoiceChoice } from "@/components/friday/settings/VoiceModePicker";
import { HudPanel } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { OnlineVoices } from "./OnlineVoices";

export function VoiceCloudTab() {
  return (
    <>
      <HudPanel title="Her voice in the cloud" icon={Cloud} hint="nearest to FRIDAY's own">
        <CloudVoiceChoice onChanged={() => void preferences.flush()} />
        <SettingLinks
          lead="Whether she hears, thinks or speaks in the cloud:"
          items={[{ label: "Voice runs on", section: "voice", tab: "overview" }]}
        />
      </HudPanel>
      <HudPanel title="Free online voice" hint="Hindi and Indian English">
        <OnlineVoices />
      </HudPanel>
      <HudPanel title="Cloud voice" hint="off until you allow it">
        <div className="space-y-3">
          <VoiceEngineSettings />
        </div>
      </HudPanel>
    </>
  );
}

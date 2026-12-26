/** Settings > Voice > Voices and words: the local voice, the library, and how words are said. */
import { BookA } from "lucide-react";
import { PronunciationSettings } from "@/components/friday/settings/VoiceEngineSettings";
import { EditField } from "@/components/friday/settings/fields";
import { HudPanel } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { LocalVoicePicker } from "./LocalVoicePicker";
import { VoiceLibraryPanel } from "./VoiceLibraryPanel";

export function VoiceLibraryTab() {
  const prefs = usePreferences();
  return (
    <>
      <HudPanel title="FRIDAY voice (default)" hint="which local voice speaks">
        <LocalVoicePicker />
      </HudPanel>
      <VoiceLibraryPanel />
      <HudPanel title="Names and words" icon={BookA} hint="how a word is said">
        <div className="space-y-3">
          <EditField
            label="Voice"
            value={prefs.voice.voiceName}
            onChange={(v) => preferences.setVoice({ voiceName: v })}
          />
          <PronunciationSettings />
        </div>
      </HudPanel>
    </>
  );
}

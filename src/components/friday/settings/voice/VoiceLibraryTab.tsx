/** Settings > Voice > Voices and words: the local voice, the library, and how words are said. */
import { BookA } from "lucide-react";
import { PronunciationSettings } from "@/components/friday/settings/VoiceEngineSettings";
import { EngineVoices } from "@/components/friday/settings/VoiceIdentityCard";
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
      <HudPanel title="FRIDAY voice (default)" hint="the voices that come with her">
        <LocalVoicePicker />
      </HudPanel>
      <VoiceLibraryPanel />
      <HudPanel title="Voices of the other engines" hint="used when one of them speaks">
        <EngineVoices />
      </HudPanel>
      <HudPanel
        title="How words are said"
        icon={BookA}
        hint="names, places and the voice Windows uses"
      >
        <div className="space-y-3">
          <PronunciationSettings />
          <EditField
            label="Voice"
            value={prefs.voice.voiceName}
            onChange={(v) => preferences.setVoice({ voiceName: v })}
          />
          <p className="text-meta-sm text-muted-foreground">
            The name of a Windows voice. It speaks only when none of FRIDAY's own voices can.
          </p>
        </div>
      </HudPanel>
    </>
  );
}

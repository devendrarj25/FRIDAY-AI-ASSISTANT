/** Settings > Voice > Clean-up: how the sound is cleaned and speech is found in it, and what was measured. */
import { AudioLines } from "lucide-react";
import { VoiceEarsSettings } from "@/components/friday/settings/VoiceEarsSettings";
import { HudPanel } from "@/components/friday/ui";
import { readEarsStats } from "@/lib/friday/voice-audio";

export function VoiceCleanupTab() {
  return (
    <HudPanel
      title="Listening front end"
      icon={AudioLines}
      hint="clean-up, detection and thresholds"
    >
      <VoiceEarsSettings readStats={readEarsStats} />
    </HudPanel>
  );
}

import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "voices": placeholder until its panel is built. */
export function VoiceVoices() {
  return (
    <PlaceholderPanel
      id="voices"
      title="Voices (speak)"
      note="The list of voices is still being added here. Until then pick a voice in Settings > Voice."
    />
  );
}

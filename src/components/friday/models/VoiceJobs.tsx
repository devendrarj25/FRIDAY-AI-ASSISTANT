import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "voice-jobs": placeholder until its panel is built. */
export function VoiceJobs() {
  return (
    <PlaceholderPanel
      id="voice-jobs"
      title="Voice jobs"
      note="Speech to text and Text to speech are in Chat > Manage > Task routing until this panel is added."
    />
  );
}

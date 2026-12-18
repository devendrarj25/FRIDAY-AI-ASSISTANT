import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "wake": placeholder until its panel is built. */
export function WakeWordSpeaker() {
  return (
    <PlaceholderPanel
      id="wake"
      title="Wake word and speaker"
      note="The wake word and speaker read-out is still being added here. Until then use Settings > Voice."
    />
  );
}

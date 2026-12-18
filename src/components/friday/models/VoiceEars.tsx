import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "ears": placeholder until its panel is built. */
export function VoiceEars() {
  return (
    <PlaceholderPanel
      id="ears"
      title="Ears (hear you)"
      note="The list of ears is still being added here. Until then pick an ear in Settings > Voice."
    />
  );
}

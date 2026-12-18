import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "pipeline": placeholder until its panel is built. */
export function VoicePipeline() {
  return (
    <PlaceholderPanel
      id="pipeline"
      title="Voice pipeline"
      note="The ear, brain and voice cards are still being added here. Until then use Settings > Voice."
    />
  );
}

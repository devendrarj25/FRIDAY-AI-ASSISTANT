import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "lanes": placeholder until its panel is built. */
export function CloudVoiceLanes() {
  return (
    <PlaceholderPanel
      id="lanes"
      title="Cloud voice lanes"
      note="The cloud voice lanes are still being added here. Cloud voice stays off until you allow it in Settings > Voice."
    />
  );
}

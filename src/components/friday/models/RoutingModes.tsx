import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "modes": placeholder until its panel is built. */
export function RoutingModes() {
  return (
    <PlaceholderPanel
      id="modes"
      title="Routing & Modes"
      note="Quality target and Multi strategy are still being added here. Until then they live in Settings > AI."
    />
  );
}

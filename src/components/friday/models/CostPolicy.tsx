import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "cost": placeholder until its panel is built. */
export function CostPolicy() {
  return (
    <PlaceholderPanel
      id="cost"
      title="Cost policy"
      note="The cost policy is still being added here. Until then it lives in Settings > AI."
    />
  );
}

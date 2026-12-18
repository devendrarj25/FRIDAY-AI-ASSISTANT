import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "usage": placeholder until its panel is built. */
export function UsageSpend() {
  return (
    <PlaceholderPanel
      id="usage"
      title="Usage and spend"
      note="Usage and spend are shown in Chat > Manage > Router health and usage until this panel is added."
    />
  );
}

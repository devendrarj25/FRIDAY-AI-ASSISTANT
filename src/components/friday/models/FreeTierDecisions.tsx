import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "decisions": placeholder until its panel is built. */
export function FreeTierDecisions() {
  return (
    <PlaceholderPanel
      id="decisions"
      title="Free-tier decisions"
      note="The free-tier decisions you declared are listed under Cloud > Manage > All cloud providers for now."
    />
  );
}

import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "allowed": placeholder until its panel is built. */
export function CloudModelsSummary() {
  return (
    <PlaceholderPanel
      id="allowed"
      title="Cloud models you allow"
      note="The summary of the cloud models you allow is still being added here. Edit the allowlist in Manage > Cloud models allowlist."
    />
  );
}

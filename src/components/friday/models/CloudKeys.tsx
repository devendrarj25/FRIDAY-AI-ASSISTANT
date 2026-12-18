import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "keys": placeholder until its panel is built. */
export function CloudKeys() {
  return (
    <PlaceholderPanel
      id="keys"
      title="Cloud keys"
      note="Your connected cloud providers are still being added here. Until then see Manage > All cloud providers."
    />
  );
}

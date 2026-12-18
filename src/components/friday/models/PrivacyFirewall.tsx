import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "privacy": placeholder until its panel is built. */
export function PrivacyFirewall() {
  return (
    <PlaceholderPanel
      id="privacy"
      title="Privacy firewall"
      note="The privacy read-outs are still being added here. SENSITIVE content never goes to a cloud model."
    />
  );
}

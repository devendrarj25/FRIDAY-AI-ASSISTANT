import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "stack": placeholder until its panel is built. */
export function VoiceStackLive() {
  return (
    <PlaceholderPanel
      id="stack"
      title="Voice stack (live)"
      note="The live voice lines are shown in Chat > Manage > Router health and usage until this panel is added."
    />
  );
}

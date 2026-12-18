import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "usable": placeholder until its panel is built. */
export function ChatModelsList() {
  return (
    <PlaceholderPanel
      id="usable"
      title="Chat models you can use"
      note="The list of chat models you can use is still being added here. Until then pick one from the chat dock menu."
    />
  );
}

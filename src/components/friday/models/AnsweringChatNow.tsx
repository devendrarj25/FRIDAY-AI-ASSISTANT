import { PlaceholderPanel } from "./PlaceholderPanel";

/** Block "now": placeholder until its panel is built. */
export function AnsweringChatNow() {
  return (
    <PlaceholderPanel
      id="now"
      title="Answering chat now"
      note="The model choice for chat is still being added here. Until then it lives in the chat dock menu and Settings > AI."
    />
  );
}

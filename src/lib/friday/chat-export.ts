import { brain } from "./brain-engine";

/** The open chat as plain text, read at the moment an item is used. */
export const transcriptText = () =>
  brain
    .getSnapshot()
    .messages.map((m) => `${m.role === "user" ? "YOU" : "FRIDAY"}: ${m.text}`)
    .join("\n\n");

export function downloadChat(ext: "md" | "json") {
  const messages = brain.getSnapshot().messages;
  const body =
    ext === "json" ? JSON.stringify(messages, null, 2) : `# FRIDAY chat\n\n${transcriptText()}`;
  const url = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `friday-chat-${Date.now()}.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
}

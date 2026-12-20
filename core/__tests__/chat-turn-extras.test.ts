// @vitest-environment jsdom
/**
 * A reply's owner-only output and suggested replies (src/lib/friday/brain-engine.ts turnExtras, ChatMessages.tsx):
 * a private toolkit result shows in that reply's bubble only, never in the message text a model or the voice reads,
 * and is never saved with the chat; a suggested reply is a button that sends its prompt as the owner's next turn.
 * Fake brain state; no model, no desktop.
 */
import { createElement } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { click, mount } from "./helpers/dom-mount";
import { ChatMessageRow } from "../../src/components/friday/ChatMessages";
import { brain, type Message } from "../../src/lib/friday/brain-engine";

const root = path.resolve(__dirname, "..", "..");
const reply: Message = {
  id: "m1",
  role: "friday",
  text: "Here is a new password.",
  at: 1,
  runId: "run-1",
};

describe("a reply's extras in the chat", () => {
  it("shows owner-only output and chips in the bubble, outside the message text", async () => {
    const onChip = vi.fn();
    const mounted = await mount(
      createElement(ChatMessageRow, {
        message: reply,
        userBubbleClass: "",
        showTimestamps: false,
        full: true,
        answerSize: "text-sm",
        canRegenerate: false,
        extras: {
          ownerOnly: [{ label: "password", text: "s3cret-Value" }],
          chips: [{ label: "Install qpdf", prompt: "install qpdf" }],
        },
        onChip,
      }),
    );
    const own = mounted.container.querySelector('[aria-label="Only for you: password"]');
    expect(own?.textContent).toContain("s3cret-Value");
    expect(reply.text).not.toContain("s3cret-Value");
    const chip = [...mounted.container.querySelectorAll("button")].find(
      (b) => b.textContent === "Install qpdf",
    );
    await click(chip);
    expect(onChip).toHaveBeenCalledWith("install qpdf");
    await mounted.unmount();
  });

  it("keeps extras for the last runs only, in memory, never in the saved chat", () => {
    const store = brain as unknown as {
      state: { turnExtras: Record<string, unknown> };
      noteTurnExtras: (runId: string, cognition: Record<string, unknown>) => void;
    };
    store.state.turnExtras = {};
    store.noteTurnExtras("r0", {});
    expect(store.state.turnExtras).toEqual({});
    for (let i = 1; i <= 15; i += 1)
      store.noteTurnExtras(`r${i}`, {
        chips: [
          { label: "Go", prompt: `go ${i}` },
          { label: "x", prompt: " " },
        ],
      });
    const ids = Object.keys(store.state.turnExtras);
    expect(ids).toHaveLength(12);
    expect(ids.at(-1)).toBe("r15");
    expect(store.state.turnExtras["r15"]).toEqual({ chips: [{ label: "Go", prompt: "go 15" }] });
    const src = readFileSync(path.join(root, "src/lib/friday/brain-engine.ts"), "utf8");
    const persist = src.slice(src.indexOf("  private persist() {"));
    expect(persist.slice(0, persist.indexOf("\n  }\n"))).not.toContain("turnExtras");
    store.state.turnExtras = {};
  });
});

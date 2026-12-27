// @vitest-environment jsdom
/** The Sunao button on the rows of both windows, and an answer that was cut: drawn, pressed, and what the owner reads. */
import { act, createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle } from "./helpers/dom-mount";
import { ChatMessageRow } from "../../src/components/friday/ChatMessages";
import {
  CaptionRow,
  DisplayPanel,
  VoiceTranscript,
} from "../../src/components/friday/VoiceTranscript";
import { assistantMode, type Caption } from "../../src/lib/friday/assistant-mode";
import type { Message } from "../../src/lib/friday/brain-engine";

let mounted: Awaited<ReturnType<typeof mount>> | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
});
const setReading = (readAloud: object) => {
  const store = assistantMode as unknown as { state: Record<string, unknown>; emit: () => void };
  store.state["readAloud"] = readAloud;
  store.emit();
};

const message = (over: Partial<Message> = {}): Message =>
  ({ id: "f1", role: "friday", text: "Haan, ho gaya.", at: 1, ...over }) as Message;
const chatRow = async (m: Message, over: object = {}) => {
  mounted = await mount(
    createElement(ChatMessageRow, {
      message: m,
      userBubbleClass: "",
      showTimestamps: false,
      full: true,
      answerSize: "text-sm",
      canRegenerate: false,
      ...over,
    }),
  );
  return mounted.container;
};
const button = (root: HTMLElement, name: string) =>
  root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

describe("Sunao on a chat answer", () => {
  it("stands on every FRIDAY answer with its word, not on his lines and not while the answer is written", async () => {
    expect(button(await chatRow(message()), "Sunao, read aloud")?.textContent).toBe("Sunao");
    await mounted!.unmount();
    expect(button(await chatRow(message({ role: "user" })), "Sunao, read aloud")).toBeNull();
    await mounted!.unmount();
    expect(button(await chatRow(message(), { live: true }), "Sunao, read aloud")).toBeNull();
  });

  it("the press hands over this answer and its privacy mark; the name says what the next press does", async () => {
    const read = vi.spyOn(assistantMode, "readAloud").mockImplementation(() => undefined);
    const root = await chatRow(message({ private: true }));
    await click(button(root, "Sunao, read aloud")!);
    expect(read).toHaveBeenCalledExactlyOnceWith("f1", "Haan, ho gaya.", { private: true });
    setReading({ id: "f1", phase: "speaking", error: "" });
    await settle();
    expect(button(root, "Stop reading aloud")?.textContent).toBe("Stop");
    setReading({ id: "f1", phase: "failed", error: "No voice is installed." });
    await settle();
    expect(root.querySelector('[role="status"]')?.textContent).toContain("No voice is installed.");
    expect(root.textContent).toContain("Open Voice settings");
    setReading({ id: "", phase: "off", error: "" });
    await settle();
    expect(root.textContent).not.toContain("No voice is installed.");
  });

  it("an answer he cut shows what he heard, and the rest on a press", async () => {
    const root = await chatRow(
      message({ text: "Ek do teen chaar.", interrupted: true, playedText: "Ek do" }),
    );
    expect(root.querySelector(".chat-answer")?.textContent).toBe("Ek do");
    const more = [...root.querySelectorAll("button")].find(
      (b) => b.textContent === "Show the rest",
    );
    await click(more!);
    expect(root.querySelector(".chat-answer")?.textContent).toBe("Ek do teen chaar.");
  });

  it("reads the part he heard as she wrote it, and the whole answer once the rest is shown", async () => {
    const read = vi.spyOn(assistantMode, "readAloud").mockImplementation(() => undefined);
    const whole = "मैं ठीक हूँ, आप बताओ.";
    const root = await chatRow(message({ text: whole, interrupted: true, playedText: "मैं ठीक हूँ" }));
    expect(root.querySelector(".chat-answer")?.textContent).not.toMatch(/[\u0900-\u097F]/);
    await click(button(root, "Sunao, read aloud")!);
    expect(read.mock.lastCall?.[1]).toBe("मैं ठीक हूँ");
    await click(
      [...root.querySelectorAll("button")].find((b) => b.textContent === "Show the rest")!,
    );
    await click(button(root, "Sunao, read aloud")!);
    expect(read.mock.lastCall?.[1]).toBe(whole);
  });
});

describe("the voice transcript", () => {
  const cap = (over: Partial<Caption>): Caption =>
    ({ id: "c1", who: "friday", text: "Haan ho", at: 1, ...over }) as Caption;

  it("has Sunao on her finished lines at every size, and none on a line she is saying or one of his", async () => {
    for (const layout of ["line", "bubble"] as const) {
      const row = async (caption: Caption) => {
        await mounted?.unmount();
        mounted = await mount(createElement(CaptionRow, { caption, layout, showTime: false }));
        return button(mounted.container, "Sunao, read aloud");
      };
      expect(await row(cap({})), layout).not.toBeNull();
      expect(await row(cap({ live: true })), layout).toBeNull();
      expect(await row(cap({ partial: true })), layout).toBeNull(); // a Live talk answer that still grows
      expect(await row(cap({ who: "user" })), layout).toBeNull();
    }
  });

  it("hands over the answer as it was written, not the letters of the screen, with its privacy mark", async () => {
    const read = vi.spyOn(assistantMode, "readAloud").mockImplementation(() => undefined);
    const caption = cap({ text: "Main theek hoon", written: "मैं ठीक हूँ", private: true });
    for (const layout of ["line", "bubble"] as const) {
      await mounted?.unmount();
      mounted = await mount(createElement(CaptionRow, { caption, layout, showTime: false }));
      await click(button(mounted.container, "Sunao, read aloud")!);
      expect(read).toHaveBeenLastCalledWith("c1", "मैं ठीक हूँ", { private: true });
    }
  });

  it("shows what the ear wrote in Devanagari in Roman letters, while he speaks and after, and leaves the stored line alone", async () => {
    const caption = cap({ who: "user", text: "प्रोजेक्ट का status बताओ" });
    mounted = await mount(
      createElement(VoiceTranscript, {
        captions: [caption],
        interim: "प्रोजेक्ट का",
        display: null,
        pending: null,
        layout: "bubble",
        showTime: false,
      } as never),
    );
    expect(mounted.container.textContent).toMatch(/project ka status batao/i);
    expect(mounted.container.textContent).not.toMatch(/[\u0900-\u097F]/);
    expect(caption.text).toBe("प्रोजेक्ट का status बताओ");
    await mounted.unmount();
    // The same line in the chat; what he typed himself stays as it is.
    const said = await chatRow(message({ role: "user", text: caption.text, source: "voice" }));
    expect(said.textContent).toMatch(/project ka status batao/i);
    await mounted!.unmount();
    const typed = await chatRow(message({ role: "user", text: caption.text, source: "chat" }));
    expect(typed.textContent).toContain(caption.text);
  });

  it("a growing line keeps its element and is not read word by word by a screen reader", async () => {
    let say: (text: string) => void = () => undefined;
    const Growing = () => {
      const [text, setText] = useState("Haan");
      say = setText;
      return createElement(CaptionRow, {
        caption: cap({ text, live: true }),
        layout: "line",
        showTime: false,
      });
    };
    mounted = await mount(createElement(Growing));
    const words = mounted.container.querySelector("[data-caption-live]")!;
    expect(words.getAttribute("aria-live")).toBe("off");
    await act(async () => say("Haan ho"));
    expect(words.textContent).toBe("Haan ho");
    expect(mounted.container.querySelector("[data-caption-live]")).toBe(words);
  });

  it("what she shows in her own box is drawn without its signs too", async () => {
    mounted = await mount(
      createElement(DisplayPanel, {
        display: { kind: "list", title: "Details", items: ["**Report** bhejna", "`run` it"] },
      }),
    );
    expect(mounted.container.textContent).toContain("Report bhejna");
    expect(mounted.container.textContent).not.toMatch(/\*\*|`/);
    expect(mounted.container.querySelector("strong")?.textContent).toBe("Report");
  });

  it("a settled answer with a list is drawn as one, not with its raw signs", async () => {
    mounted = await mount(
      createElement(VoiceTranscript, {
        captions: [cap({ text: "**Yeh lo:**\n- pehla\n- doosra" })],
        interim: "",
        display: null,
        pending: null,
        layout: "line",
        showTime: false,
      } as never),
    );
    expect(mounted.container.querySelectorAll("li")).toHaveLength(2);
    expect(mounted.container.textContent).not.toContain("**");
  });
});

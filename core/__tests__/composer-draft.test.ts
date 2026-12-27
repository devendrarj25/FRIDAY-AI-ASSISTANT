// @vitest-environment jsdom
/**
 * What the owner is writing lives in the composer store: the words, the files beside them and the one line that waits
 * for the running turn. Paste and drop bring files in, a line sent while she is busy goes out when the turn is done, and
 * after Stop or a failure it is back in the box.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { ChatDock } from "../../src/components/friday/ChatDock";
import { libraryAttachment, MAX_FILES } from "../../src/lib/friday/attachments";
import { brain } from "../../src/lib/friday/brain-engine";
import { composer } from "../../src/lib/friday/composer";
import { readLocalState } from "../../src/lib/friday/persist";
import { mountInRouter, type Mounted } from "./helpers/dom-mount";

const DRAFT_KEY = "friday.composer.draft.v1";
const file = (name: string, text = "hello") => new File([text], name, { type: "text/plain" });
const store = brain as unknown as {
  state: { runs: unknown[]; activeRunId: string | null };
  emit: (persist?: boolean) => void;
};
const settle = (ms = 30) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
const read = () => composer.getTurn();
const saved = () => readLocalState<string>(DRAFT_KEY) ?? "";

beforeEach(() => {
  composer.takeQueued();
  composer.clearFiles();
  composer.setEditing(null);
  composer.setDraft("x");
  composer.setDraft("");
  composer.flushDraft();
});

describe("the words in the box", () => {
  it("are kept on this PC when typing rests, and wake no listener", () => {
    vi.useFakeTimers();
    try {
      let woken = 0;
      const off = composer.subscribe(() => (woken += 1));
      composer.setDraft("kal ka plan");
      expect(saved()).not.toContain("kal ka plan");
      vi.advanceTimersByTime(1000);
      expect(saved()).toContain("kal ka plan");
      expect(woken).toBe(0);
      off();
    } finally {
      vi.useRealTimers();
    }
  });

  it("are never written down when they hold a password, and what was kept before goes away", () => {
    composer.setDraft("wifi");
    composer.flushDraft();
    expect(saved()).toContain("wifi");
    composer.setDraft("my password is hunter2");
    composer.flushDraft();
    expect(saved()).not.toContain("hunter2");
    expect(saved()).not.toContain("wifi");
    expect(composer.draft()).toBe("my password is hunter2");
  });
});

describe("the line that waits", () => {
  it("takes the words and the files of the box, a second one joins it, and it can go back", () => {
    composer.addAttachment({
      id: "a",
      name: "a.txt",
      kind: "text",
      size: 1,
      mime: "text/plain",
      text: "x",
    });
    composer.setDraft("pehla");
    composer.queue("pehla");
    expect(read().queued).toMatchObject({ text: "pehla", surface: "chat" });
    expect(read().queued?.files).toHaveLength(1);
    expect(read().files).toHaveLength(0);
    expect(composer.draft()).toBe("");
    composer.queue("doosra");
    expect(read().queued?.text).toBe("pehla\ndoosra");
    composer.setDraft("naya");
    expect(composer.unqueue()).toBe("pehla\ndoosra\nnaya");
    expect(read().queued).toBeNull();
    expect(read().files).toHaveLength(1);
  });
});

describe("a file of the Library as an attachment", () => {
  it("brings its text, capped, and never pretends to have read one without text", () => {
    const record = {
      id: "lib1",
      name: "notes.md",
      type: "doc",
      mime: "text/markdown",
      size: 5,
      text: "x".repeat(60_000),
    } as unknown as Parameters<typeof libraryAttachment>[0];
    const item = libraryAttachment(record);
    expect(item).toMatchObject({
      kind: "text",
      libraryId: "lib1",
      truncated: true,
      totalChars: 60_000,
    });
    expect(item.text!.length).toBeLessThan(30_000);
    const { text: _gone, ...bare } = record;
    expect(libraryAttachment({ ...bare, type: "other" } as typeof record)).toMatchObject({
      kind: "binary",
      name: "notes.md",
    });
    composer.addAttachment(item);
    composer.addAttachment(libraryAttachment(record));
    expect(read().files).toHaveLength(1);
  });
});

describe("the box in the chat", () => {
  let mounted: Mounted;
  let send: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true, message: null } as never);
    mounted = await mountInRouter(createElement(ChatDock));
    await settle();
  });
  afterEach(async () => {
    await mounted.unmount();
    store.state.runs = [];
    store.state.activeRunId = null;
    store.emit(false);
    vi.restoreAllMocks();
  });
  const box = () => mounted.container.querySelector<HTMLTextAreaElement>("textarea")!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        box(),
        text,
      );
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = () =>
    act(async () => {
      box().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  const running = (state: "running" | "done" | "failed") =>
    act(async () => {
      store.state.runs = [{ id: "r1", state, stages: [], agents: [], prompt: "x", answer: "" }];
      store.state.activeRunId = state === "running" ? "r1" : null;
      store.emit(false);
    });
  const fire = (target: Element, name: string, data: Record<string, unknown>) =>
    act(async () => {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.assign(event, data);
      target.dispatchEvent(event);
    });

  it("takes a pasted file, but pastes text as text", async () => {
    const paste = (text: string, files: File[]) =>
      fire(box(), "paste", { clipboardData: { files, getData: () => text } });
    await paste("", [file("shot.txt")]);
    await settle(60);
    expect(read().files.map((f) => f.name)).toEqual(["shot.txt"]);
    await paste("a cell", [file("cell.txt")]);
    await settle(60);
    expect(read().files).toHaveLength(1);
  });

  it("takes dropped files up to the limit and says how many did not fit", async () => {
    const files = Array.from({ length: MAX_FILES + 2 }, (_, i) => file(`f${i}.txt`));
    const section = mounted.container.querySelector("section")!;
    await fire(section, "drop", { dataTransfer: { types: ["Files"], files } });
    await settle(80);
    expect(read().files).toHaveLength(MAX_FILES);
    expect(mounted.container.textContent).toContain("2 files were not added");
    // Dragged words are not files: the page keeps its own way with them.
    await fire(section, "drop", { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(read().files).toHaveLength(MAX_FILES);
  });

  it("keeps a line that is sent while she is busy, and sends it when the turn is done", async () => {
    await running("running");
    await type("aur ek baat");
    await enter();
    expect(send).not.toHaveBeenCalled();
    expect(box().value).toBe("");
    expect(mounted.container.textContent).toContain("Next: aur ek baat");
    await running("done");
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe("aur ek baat");
    expect(send.mock.calls[0]![1]).toMatchObject({ routingSurface: "chat", promptOrigin: "typed" });
    expect(read().queued).toBeNull();
  });

  it("puts the waiting line back into the box after Stop or a failure", async () => {
    await running("running");
    await type("aur ek baat");
    await enter();
    await running("failed");
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(box().value).toBe("aur ek baat");
    expect(read().queued).toBeNull();
  });

  it("does not make a stop wait: the plain word stops the turn", async () => {
    const stop = vi.spyOn(brain, "stop").mockImplementation(() => undefined);
    await running("running");
    await type("ruko");
    await enter();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(read().queued).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("a stop typed over an edit ends the edit: the next line is a new message", async () => {
    vi.spyOn(brain, "stop").mockImplementation(() => undefined);
    await running("running");
    await type("ruko");
    composer.setEditing("u1");
    await enter();
    expect(read().editing).toBeNull();
  });

  it("shows Stop, and Send beside it as soon as there are words", async () => {
    const names = () =>
      [...mounted.container.querySelectorAll(".friday-send")].map((b) => b.textContent!.trim());
    await running("running");
    expect(names()).toEqual(["Stop"]);
    await type("next");
    expect(names()).toEqual(["Stop", "Send"]);
  });

  it("empties the box only when the line was taken", async () => {
    send.mockReturnValueOnce({ accepted: false, message: "Not now." } as never);
    await type("please");
    await enter();
    expect(box().value).toBe("please");
    expect(mounted.container.textContent).toContain("Not now.");
    await enter();
    expect(box().value).toBe("");
    expect(composer.draft()).toBe("");
  });
});

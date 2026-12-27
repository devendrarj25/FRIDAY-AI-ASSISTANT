// @vitest-environment jsdom
/**
 * The main window keeps one graphic: a change of mode, and going to the full chat and back, leave the very same element
 * in the page. What the owner was writing outlives those changes too, and a box that opens or closes moves with
 * transforms and ends where the layout rule says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import "../../src/components/friday/AutoMode";
import { MainWindow } from "../../src/components/friday/MainWindow";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { chatLevel, voiceLevel } from "../../src/lib/friday/chat-level";
import { composer } from "../../src/lib/friday/composer";
import { mountInRouter, type Mounted } from "./helpers/dom-mount";

type Store = { state: Record<string, unknown>; emit: () => void };
const voice = assistantMode as unknown as Store;
let mounted: Mounted;
let animate: PropertyDescriptor | undefined;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
const setMode = async (mode: "manual" | "auto") => {
  await act(async () => {
    voice.state["mode"] = mode;
    voice.emit();
  });
  await settle();
};
const setLevel = async (level: 1 | 2 | 3) => {
  await act(async () => {
    chatLevel.set(level);
    voiceLevel.set(level);
  });
};
const graphic = () => mounted.container.querySelector(".neural-circuit");
const dock = () => mounted.container.querySelector<HTMLElement>("[data-main-dock]")!;
const box = () => mounted.container.querySelector<HTMLTextAreaElement>("textarea");
const type = async (text: string) => {
  await act(async () => {
    const el = box()!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(async () => {
  animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  composer.setDraft("");
  composer.clearFiles();
  voice.state["mode"] = "manual";
  voice.state["expanded"] = false;
  voice.emit();
  chatLevel.set(1);
  voiceLevel.set(1);
  mounted = await mountInRouter(createElement(MainWindow));
  await settle();
});
afterEach(async () => {
  await mounted.unmount();
  if (animate) Object.defineProperty(Element.prototype, "animate", animate);
  else delete (Element.prototype as { animate?: unknown }).animate;
  voice.state["mode"] = "manual";
  vi.restoreAllMocks();
});

describe("one graphic for everything", () => {
  it("is the same element after a mode change and after the full chat", async () => {
    const first = graphic();
    expect(first).not.toBeNull();
    await setMode("auto");
    expect(mounted.container.querySelector(".voice-bar")).not.toBeNull();
    expect(graphic()).toBe(first);
    await setMode("manual");
    expect(graphic()).toBe(first);
    await setLevel(2);
    expect(graphic()).toBe(first);
    await setLevel(3);
    expect(graphic()).toBe(first);
    expect(first?.classList.contains("hud-parked")).toBe(true);
    await setLevel(2);
    expect(graphic()).toBe(first);
    expect(first?.classList.contains("hud-parked")).toBe(false);
    expect(mounted.container.querySelectorAll(".neural-circuit")).toHaveLength(1);
  });

  it("shows the same row of numbers in both modes, and one box under the graphic", async () => {
    for (const mode of ["manual", "auto"] as const) {
      await setMode(mode);
      expect(mounted.container.querySelectorAll(".hud-status")).toHaveLength(1);
      expect(mounted.container.querySelector(".hud-status")?.textContent).toMatch(/runs.*errors/);
      expect(mounted.container.querySelectorAll("[data-main-dock]")).toHaveLength(1);
    }
  });
});

describe("what he was writing", () => {
  it("is still in the box after Manual, Auto and back, with its files", async () => {
    await type("mera adhura draft");
    await act(async () => {
      composer.addAttachment({
        id: "a1",
        name: "bill.txt",
        kind: "text",
        size: 4,
        mime: "text/plain",
        text: "x",
      });
    });
    await setMode("auto");
    await setMode("manual");
    expect(box()?.value).toBe("mera adhura draft");
    expect(mounted.container.textContent).toContain("bill.txt");
    // The Send button knows of it without another key press.
    const send = [...mounted.container.querySelectorAll("button")].find(
      (b) => b.textContent === " Send",
    );
    expect(send?.disabled).toBe(false);
  });

  it("is the same line in the voice window's own box", async () => {
    await type("kal ka plan");
    await setLevel(2);
    await setMode("auto");
    expect(box()?.value).toBe("kal ka plan");
  });
});

describe("the glide between sizes", () => {
  const played: {
    el: Element;
    frames: { transform: string }[];
    done: () => void;
    cancelled: boolean;
  }[] = [];
  beforeEach(() => {
    played.length = 0;
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value(this: Element, frames: { transform: string }[]) {
        const entry = {
          el: this,
          frames,
          cancelled: false,
          done: () => (animation as { onfinish: (() => void) | null }).onfinish?.(),
        };
        const animation = { onfinish: null, cancel: () => (entry.cancelled = true) };
        played.push(entry);
        return animation;
      },
    });
    Element.prototype.getAnimations ??= () => [];
  });
  const moves = () => played.filter((p) => p.el === dock());

  it("an opening box stands at its new height at once and slides in from its old edge", async () => {
    const before = Number.parseFloat(dock().style.top);
    await setLevel(2);
    const after = Number.parseFloat(dock().style.top);
    expect(after).toBeLessThan(before);
    const move = moves()[0]!;
    expect(move.frames[0]!.transform).toBe(`translateY(${before - after}px)`);
    expect(move.frames[1]!.transform).toBe("translateY(0px)");
    // The composer moves against it, so it stands still on the screen.
    const hold = played.find((p) => p.el.matches("[data-glide-hold]"))!;
    expect(hold.frames[0]!.transform).toBe(`translateY(${after - before}px)`);
    await act(async () => move.done());
    expect(move.cancelled).toBe(true);
    expect(mounted.container.querySelector("[data-gliding]")).toBeNull();
  });

  it("a closing box keeps its height until it has arrived", async () => {
    const small = Number.parseFloat(dock().style.top);
    await setLevel(2);
    await act(async () => moves()[0]!.done());
    const tall = Number.parseFloat(dock().style.top);
    played.length = 0;
    await setLevel(1);
    expect(Number.parseFloat(dock().style.top)).toBe(tall);
    expect(moves()[0]!.frames[1]!.transform).toBe(`translateY(${small - tall}px)`);
    await act(async () => moves()[0]!.done());
    expect(Number.parseFloat(dock().style.top)).toBe(small);
  });

  it("goes straight there with motion off", async () => {
    document.documentElement.classList.add("no-motion");
    try {
      const before = Number.parseFloat(dock().style.top);
      await setLevel(2);
      expect(moves()).toHaveLength(0);
      expect(Number.parseFloat(dock().style.top)).toBeLessThan(before);
    } finally {
      document.documentElement.classList.remove("no-motion");
    }
  });
});

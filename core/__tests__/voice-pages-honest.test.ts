// @vitest-environment jsdom
/**
 * Settings, Voice, against the owner who presses fast, leaves early or changed the same thing elsewhere: a reason names
 * what is really in the way, the last pick is the one that is heard, and nothing keeps running behind a closed page.
 */
import { act, createElement, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceSettings } from "../../src/components/friday/settings/VoiceSettings";
import { VoiceEnrollment } from "../../src/components/friday/settings/VoiceEnrollment";
import { engineVoicePatch } from "../../src/components/friday/settings/voice-identity-model";
import { partLines, partLineText } from "../../src/components/friday/settings/voice-parts-model";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { ownVoiceList } from "../../src/lib/friday/her-voice";
import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";
import { modelRegistry } from "../../src/lib/friday/model-registry";
import type { VoiceTab } from "../../src/lib/friday/settings-sections";
import { voiceDesigner } from "../../src/lib/friday/voice-designer";
import {
  DEFAULT_IDENTITY_SETTINGS,
  identityFor,
} from "../../src/lib/friday/voice-engine/identity-for";
import { applyVoiceSetup, cloudEarFor } from "../../src/lib/friday/voice-engine/voice-setup";
import { adoptOwnVoice, removeVoiceModel } from "../../src/lib/friday/voice-library";
import { clearBridge, click, mountInRouter, settle } from "./helpers/dom-mount";

const microphone = vi.hoisted(() => ({
  opened: 0,
  closed: 0,
  open: null as null | (() => void),
}));
vi.mock("../../src/lib/friday/voice-enroll-recorder", async (real) => ({
  ...(await real<object>()),
  startEnrollRecording: async () => {
    microphone.opened += 1;
    await new Promise<void>((go) => (microphone.open = go));
    const close = () => void (microphone.closed += 1);
    return {
      ok: true,
      recorder: {
        cancel: close,
        stop: async () => {
          close();
          return { wavBytes: new Uint8Array(4), durationMs: 900, peakLevel: 1 };
        },
      },
    };
  },
}));

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => (node.getAttribute("aria-label") ?? text(node)) === name,
  );
const fill = async (node: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    const proto =
      node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(
      new Event(proto === HTMLSelectElement.prototype ? "change" : "input", { bubbles: true }),
    );
  });

let unmount: (() => Promise<void>) | null = null;
const mount = async (element: ReturnType<typeof createElement>, bridge: object = {}) => {
  (window as unknown as { friday: unknown }).friday = bridge;
  const view = await mountInRouter(element);
  unmount = view.unmount;
  await settle(6);
  return view;
};
const open = (tab: VoiceTab, bridge?: object) =>
  mount(createElement(VoiceSettings as ComponentType<{ tab: VoiceTab }>, { tab }), bridge);

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  localStorage.clear();
  assistantMode.setMode("manual");
  assistantMode.setMuted(false);
  preferences.setVoice({ ...DEFAULT_PREFERENCES.voice, models: [], activeId: "" });
  ownVoiceList.reset();
  voiceDesigner.reset();
  Object.assign(microphone, { opened: 0, closed: 0, open: null });
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  assistantMode.setMode("manual");
  assistantMode.setMuted(false);
  clearBridge();
  document.body.innerHTML = "";
});

describe("a silent button names its real reason", () => {
  it("in Auto with the voice muted it offers Unmute, not Auto", async () => {
    vi.spyOn(assistantMode, "setMode");
    assistantMode.setMode("auto");
    assistantMode.setMuted(true);
    const { container } = await open("overview");
    const hear = button(container, "Hear Hinglish")!;
    expect(hear.disabled).toBe(true);
    expect(hear.title).toContain("muted");
    expect(button(container, "Test voice")!.disabled).toBe(true);
    expect(text(container)).toContain("Voice is muted");
    await click(button(container, "Unmute to hear her"));
    await settle(3);
    expect(assistantMode.getSnapshot().muted).toBe(false);
    expect(button(container, "Hear Hinglish")!.disabled).toBe(false);
  });
});

describe("the last pick is the one that is heard", () => {
  const spoken = (language: "hi" | "en") => {
    const { engineVoices, hindiVoice, englishVoice } = preferences.getSnapshot().voice;
    return identityFor("edge", language, {
      ...DEFAULT_IDENTITY_SETTINGS,
      engineVoices,
      hindiVoice,
      englishVoice,
    }).voiceId;
  };
  it("an online voice chosen on the Cloud voice tab wins over one chosen under Voice of each engine", async () => {
    const voice = () => preferences.getSnapshot().voice;
    preferences.setVoice(engineVoicePatch(voice(), "edge", "en", "en-IN-PrabhatNeural"));
    const { container } = await open("cloud");
    const list = container.querySelector<HTMLSelectElement>('select[aria-label="English voice"]')!;
    expect(list.value).toBe("en-IN-PrabhatNeural");
    await fill(list, "en-IN-NeerjaExpressiveNeural");
    expect(spoken("en")).toBe("en-IN-NeerjaExpressiveNeural");
    preferences.setVoice(engineVoicePatch(voice(), "edge", "en", ""));
    expect(spoken("en")).toBe("en-IN-NeerjaNeural");
  });

  it("a keyed voice's name can be typed, and wins over the older pick", async () => {
    preferences.setVoice({ engineVoices: { sarvam: { hi: "ritu" } } });
    const { container } = await open("cloud");
    const box = [...container.querySelectorAll("label")]
      .find((label) => text(label) === "Sarvam voice")!
      .querySelector("input")!;
    for (const typed of ["p", "pr", "priya"]) {
      await fill(box, typed);
      expect(box.value).toBe(typed);
    }
    await act(async () => void box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    const { cloudVoice, engineVoices } = preferences.getSnapshot().voice;
    expect(cloudVoice?.sarvamSpeaker).toBe("priya");
    expect(engineVoices?.sarvam).toBeUndefined();
    await fill(box, "No Name!");
    await act(async () => void box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(text(container)).toContain("Not kept: this is not a valid name.");
    expect(preferences.getSnapshot().voice.cloudVoice?.sarvamSpeaker).toBe("priya");
  });
});

describe("where the parts run", () => {
  const facts = {
    keys: { gemini: true },
    online: true,
    billingAllowsPaid: false,
    liveReady: false,
  };
  const cloudEar = {
    ...DEFAULT_PREFERENCES.voice,
    earMode: "cloud" as const,
    cloudVoice: {
      ...DEFAULT_PREFERENCES.voice.cloudVoice,
      cloudEnabled: true,
      dailyRequests: 5,
      monthlyRequests: 5,
      monthlyAudioMinutes: 5,
      allowedProviders: [],
    },
  };
  it("the press beside 'no provider is allowed yet' asks him and then really opens the cloud ear", () => {
    const line = partLines(cloudEar, facts, {
      ear: "e",
      brain: "b",
      speaker: "s",
      brainLocal: true,
    })[0]!;
    expect(line.repair?.action).toBe("turn-on");
    const choice = { mode: "custom", parts: { ear: "cloud" } } as const;
    expect(applyVoiceSetup(cloudEar, choice, { keys: facts.keys }).ok).toBe(false);
    const done = applyVoiceSetup(cloudEar, choice, { keys: facts.keys, consent: true });
    if (!done.ok) throw new Error("not applied");
    expect(cloudEarFor({ ...cloudEar, ...done.patch }, facts).provider).toBe("gemini");
  });

  it("in Auto a cloud model that would answer is named as cloud, never as this PC", async () => {
    const registry = modelRegistry as unknown as { emit(patch: object): void };
    const model = {
      id: "gemini:flash",
      label: "Gemini Flash",
      choiceLabel: "Gemini Flash",
      provider: "gemini",
      providerId: "gemini",
      modelName: "flash",
      type: "cloud",
      access: "free",
      role: "chat",
      available: true,
      eligible: true,
      health: "ok",
      visibility: "show",
      priority: 1,
    };
    registry.emit({ at: 1, models: [model], routeMode: "auto" });
    try {
      const { container } = await open("overview");
      const line = text(container.querySelector('[data-voice-part="brain"]'));
      expect(line).toMatch(/^Thinking: .*\(cloud\)/);
      await act(async () => preferences.setVoice({ stageModes: { brain: "local" } }));
      await settle(3);
      expect(text(container.querySelector('[data-voice-part="brain"]'))).toContain(
        "no model is ready yet",
      );
    } finally {
      registry.emit({ at: 0, models: [] });
    }
  });

  it("with no model at all it does not name one, and leads to one", () => {
    const brain = partLines(DEFAULT_PREFERENCES.voice, facts, {
      ear: "e",
      brain: "the chat model",
      speaker: "s",
      brainLocal: true,
      noModel: true,
    })[1]!;
    expect(partLineText(brain)).toBe("Thinking: no model is ready yet");
    expect(brain.repair?.label).toBe("Get a model");
  });

  it("what is used now follows the mode of each part: hearing in the cloud names no cloud voice", async () => {
    preferences.setVoice({
      earMode: "cloud",
      speakerMode: "local",
      cloudVoice: { ...cloudEar.cloudVoice, allowedProviders: ["gemini"] },
    });
    const { container } = await open("cloud", {
      voiceCloudKeyStatus: async () => ({ gemini: true }),
    });
    const row = (label: string) =>
      [...container.querySelectorAll("p")].map(text).find((line) => line.startsWith(label));
    expect(row("Listening:")).toMatch(/Gemini.*\(cloud\)/);
    expect(row("Speaking:")).toContain("(local)");
  });
});

describe("upload a voice", () => {
  const pass = { ok: true, code: "", reason: "", seconds: 12, speechSeconds: 10, from: 0, to: 10 };
  const choose = async (name: string) => {
    const box = document.querySelector<HTMLInputElement>(
      'input[aria-label="Sound file of the voice"]',
    )!;
    Object.defineProperty(box, "files", {
      configurable: true,
      value: [new File(["x"], name, { type: "audio/wav" })],
    });
    await act(async () => void box.dispatchEvent(new Event("change", { bubbles: true })));
    await settle(4);
  };
  it("the answer about the first file is never taken for the second one", async () => {
    const answers: ((value: object) => void)[] = [];
    const { container } = await open("overview", {
      ownVoiceCheck: () => new Promise((done) => answers.push(done)),
    });
    await click(button(container, "Upload a voice"));
    await settle(3);
    await choose("one.wav");
    await choose("two.wav");
    await act(async () => answers[1]!({ ...pass, ok: false, code: "short", reason: "Too short." }));
    await act(async () => answers[0]!(pass));
    await settle(4);
    expect(text(document.body)).toContain("Too short.");
    expect(document.querySelector('[aria-label="Name of the voice"]')).toBeNull();
  });

  it("closed while it checks, it opens empty and can be used again", async () => {
    let done: (value: object) => void = () => undefined;
    const { container } = await open("overview", {
      ownVoiceCheck: () => new Promise((go) => (done = go)),
    });
    await click(button(container, "Upload a voice"));
    await settle(3);
    await choose("one.wav");
    await click(button(document, "Close"));
    await act(async () => done(pass));
    await settle(4);
    await click(button(container, "Upload a voice"));
    await settle(4);
    expect(document.querySelector('[aria-label="What was checked"]')).toBeNull();
    expect(button(document, "Choose a sound file")!.disabled).toBe(false);
  });
});

describe("his own voices", () => {
  const mine = { id: "meri-1", style: "own:meri-1", label: "Meri" };
  it("one that could not be deleted stays in the list with the reason; one deleted by hand goes", async () => {
    const answer = { ok: false, code: "failed", reason: "A program holds the file." };
    (window as unknown as { friday: unknown }).friday = { ownVoiceRemove: async () => answer };
    const model = adoptOwnVoice(mine);
    expect(await removeVoiceModel(model.id)).toBe("A program holds the file.");
    expect(preferences.getSnapshot().voice.models).toHaveLength(1);
    answer.code = "gone";
    expect(await removeVoiceModel(model.id)).toBe("");
    expect(preferences.getSnapshot().voice).toMatchObject({ models: [], activeId: "" });
  });
});

describe("recording his voice", () => {
  const bridge = {
    voiceEnrollStatus: async () => ({
      ok: true,
      samples: [],
      counts: { total: 0, speech: 0, wake: 0, seconds: 0 },
      profile: { built: true, summary: null, check: "neural" },
      speakerModel: true,
    }),
    voicePrivacyStatus: async () => ({
      ok: true,
      consent: { given: true, givenAt: 1 },
      wavs: { count: 0, bytes: 0 },
      enrolment: { samples: 0, profile: false },
      limits: { minDays: 1, maxDays: 90 },
    }),
  };
  it("a double press opens one microphone, and leaving while it opens lets it go", async () => {
    const { container } = await mount(createElement(VoiceEnrollment), bridge);
    const record = [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
      /^Record: /.test(node.getAttribute("aria-label") ?? ""),
    )!;
    expect(record.disabled).toBe(false);
    await act(async () => {
      record.click();
      record.click();
    });
    expect(microphone.opened).toBe(1);
    await unmount?.();
    unmount = null;
    await act(async () => microphone.open?.());
    await settle(3);
    expect(microphone.closed).toBe(1);
  });
});

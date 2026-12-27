// @vitest-environment jsdom
/**
 * The first page of Settings, Voice, pressed on screen: Custom opens a row for each part, her voice, mood and answers
 * are changed in one place, a recording becomes a voice only after the check and his yes, making a voice is refused in
 * plain words on a small PC, and the Test shows the times with one press for the slow part. Nothing opens a microphone.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceCloudTab } from "../../src/components/friday/settings/voice/VoiceCloudTab";
import { VoiceOverviewTab } from "../../src/components/friday/settings/voice/VoiceOverviewTab";
import { ownerQuestions } from "../../src/lib/friday/ask-owner";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { ownVoiceList } from "../../src/lib/friday/her-voice";
import { preferences, type VoicePreferences } from "../../src/lib/friday/preferences";
import { voiceDesigner } from "../../src/lib/friday/voice-designer";
import { clearBridge, click, mountInRouter, settle } from "./helpers/dom-mount";

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (root: ParentNode, name: string | RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => {
    const label = node.getAttribute("aria-label") ?? text(node);
    return typeof name === "string" ? label === name : name.test(label);
  });
const group = (root: ParentNode, name: string) =>
  root.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`);
const press = async (root: ParentNode, name: string, label: string) => {
  await click([...group(root, name)!.querySelectorAll("button")].find((b) => text(b) === label));
  await settle(3);
};
const type = async (label: string, value: string) => {
  const box = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const microphone = vi.fn(async () => Promise.reject(new Error("the page opened the microphone")));
let unmount: (() => Promise<void>) | null = null;
const show = async (
  bridge: Record<string, unknown> = {},
  page: typeof VoiceOverviewTab = VoiceOverviewTab,
) => {
  (window as unknown as { friday: unknown }).friday = bridge;
  const view = await mountInRouter(createElement(page));
  unmount = view.unmount;
  await settle(6);
  return view;
};

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: microphone, enumerateDevices: async () => [] },
  });
  // Auto mode is the only one that may listen, so nothing on this page may ask for the microphone.
  assistantMode.setMode("manual");
  preferences.setVoice({
    earMode: "auto",
    speakerMode: "auto",
    stageModes: { brain: "auto" },
    liveConversation: false,
    models: [],
    activeId: "",
    localVoiceStyle: "",
    voiceMood: "",
    replyLength: "short",
  });
  localStorage.clear();
  ownVoiceList.reset();
  voiceDesigner.reset();
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  clearBridge();
  document.body.innerHTML = "";
  expect(microphone).not.toHaveBeenCalled();
});

describe("where voice runs", () => {
  it("Custom opens one row for each part, and a part is changed alone", async () => {
    const { container } = await show();
    expect(group(container, "Listening mode")).toBeNull();
    await press(container, "Voice runs on", "Custom");
    for (const name of ["Listening mode", "Brain for voice mode", "Speaking mode"])
      expect([...group(container, name)!.querySelectorAll("button")].map(text), name).toEqual([
        "Auto",
        "PC",
        "Cloud",
      ]);
    // Only the brain in the cloud, hearing and speaking here: his own example.
    await press(container, "Brain for voice mode", "Cloud");
    await press(container, "Speaking mode", "PC");
    expect(preferences.getSnapshot().voice).toMatchObject({
      earMode: "auto",
      speakerMode: "local",
      stageModes: { brain: "cloud" },
    });
    await press(container, "Voice runs on", "Local");
    expect(group(container, "Listening mode")).toBeNull();
    expect(preferences.getSnapshot().voice).toMatchObject({
      earMode: "local",
      speakerMode: "local",
      stageModes: { brain: "local" },
    });
  });

  it("hearing in the cloud asks first, and a no changes nothing", async () => {
    const { container } = await show();
    await press(container, "Voice runs on", "Custom");
    const leave = ownerQuestions.attach();
    try {
      await press(container, "Listening mode", "Cloud");
      const question = ownerQuestions.get() as {
        ask: { lines?: string[] };
        answer: (yes: boolean) => void;
      };
      expect(question.ask.lines?.join(" ")).toContain("microphone audio goes to Google");
      await act(async () => question.answer(false));
      await settle(3);
      expect(preferences.getSnapshot().voice.earMode).toBe("auto");
    } finally {
      leave();
    }
  });
});

describe("her voice", () => {
  it("voice, mood and answer length are changed here", async () => {
    const { container } = await show();
    const list = [...container.querySelectorAll("label")]
      .find((label) => text(label).startsWith("Local voice"))!
      .querySelector("select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(
        list,
        "sister-e",
      );
      list.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await press(container, "How she sounds (mood)", "Cheerful");
    await press(container, "Spoken answers", "Long");
    expect(preferences.getSnapshot().voice).toMatchObject({
      localVoiceStyle: "sister-e",
      voiceMood: "cheerful",
      replyLength: "long",
    });
    await click(button(container, "Reset to the best voice"));
    expect(preferences.getSnapshot().voice).toMatchObject({ localVoiceStyle: "", voiceMood: "" });
  });

  it("a recording becomes a voice only after the check and his yes", async () => {
    const make = vi.fn(async () => ({
      ok: true,
      voice: {
        id: "a-1",
        style: "own:a-1",
        label: "Asha",
        seconds: 9,
        createdAt: "",
        consent: "permission",
      },
    }));
    const { container } = await show({
      ownVoiceList: async () => [],
      ownVoiceCheck: async () => ({
        ok: true,
        code: "",
        reason: "",
        seconds: 14.2,
        speechSeconds: 11,
        noiseDb: 31,
        from: 1,
        to: 12,
      }),
      ownVoiceMake: make,
    });
    await click(button(container, "Upload a voice"));
    await settle(3);
    const box = document.querySelector<HTMLInputElement>(
      'input[aria-label="Sound file of the voice"]',
    )!;
    const file = new File([new Uint8Array([1, 2, 3])], "asha.wav", { type: "audio/wav" });
    Object.defineProperty(box, "files", { configurable: true, value: [file] });
    await act(async () => void box.dispatchEvent(new Event("change", { bubbles: true })));
    await settle(6);
    const checked = document.querySelector('[aria-label="What was checked"]')!;
    expect(checked.querySelectorAll("li")).toHaveLength(5);
    expect(text(checked)).toContain("speech is 31 dB over the noise");
    expect(button(document, "Make this voice")!.disabled).toBe(true);
    await press(document, "Whose voice is it", "Somebody else's");
    expect(text(document.body)).toContain("It is not a famous person");
    await click(document.querySelector('[aria-label="I may use this voice"]'));
    await click(button(document, "Make this voice"));
    await settle(6);
    expect(make).toHaveBeenCalledWith(
      expect.objectContaining({ label: "asha", consent: "permission" }),
    );
    expect(preferences.getSnapshot().voice.models?.[0]?.style).toBe("own:a-1");
  });

  it("a recording that fails the check says why and cannot be made", async () => {
    const { container } = await show({
      ownVoiceCheck: async () => ({
        ok: false,
        code: "clipped",
        reason: "The recording is too loud and distorted.",
        seconds: 9,
        speechSeconds: 8,
        from: 0,
        to: 8,
      }),
    });
    await click(button(container, "Upload a voice"));
    await settle(3);
    const box = document.querySelector<HTMLInputElement>(
      'input[aria-label="Sound file of the voice"]',
    )!;
    Object.defineProperty(box, "files", { configurable: true, value: [new File(["x"], "x.mp3")] });
    await act(async () => void box.dispatchEvent(new Event("change", { bubbles: true })));
    await settle(6);
    expect(text(document.body)).toContain("too loud and distorted");
    // What was not reached any more is not called good.
    expect(document.querySelectorAll('[aria-label="What was checked"] li')).toHaveLength(3);
    expect(button(document, "Make this voice")!.disabled).toBe(true);
  });

  it("a good recording without her engine on this PC offers the engine instead of a dead button", async () => {
    const { container } = await show({
      ownVoiceCheck: async () => ({
        ok: true,
        code: "",
        reason: "",
        seconds: 12,
        speechSeconds: 10,
        from: 0,
        to: 10,
        engineReady: false,
      }),
    });
    await click(button(container, "Upload a voice"));
    await settle(3);
    const box = document.querySelector<HTMLInputElement>(
      'input[aria-label="Sound file of the voice"]',
    )!;
    Object.defineProperty(box, "files", { configurable: true, value: [new File(["x"], "x.wav")] });
    await act(async () => void box.dispatchEvent(new Event("change", { bubbles: true })));
    await settle(6);
    expect(text(document.body)).toContain("FRIDAY Voice Live is not on this PC yet");
    expect(button(document, "Get FRIDAY Voice Live")).toBeDefined();
    expect(button(document, "Make this voice")!.disabled).toBe(true);
  });
});

describe("what would be used right now", () => {
  it("names the ear and the voice that really run on this PC, not the router's generic one", async () => {
    const { container } = await show({}, VoiceCloudTab);
    const rows = [...container.querySelectorAll("p")].map((node) => text(node));
    const listening = rows.find((row) => row.startsWith("Listening:"))!;
    const speaking = rows.find((row) => row.startsWith("Speaking:"))!;
    expect(listening).toContain("(local)");
    expect(speaking).toContain("(local)");
    expect(`${listening} ${speaking}`).not.toMatch(/faster-whisper|Supertonic 3/);
  });
});

describe("make a voice", () => {
  const status = {
    installed: true,
    busy: false,
    fits: true,
    roomNow: true,
    device: "processor",
    downloadGb: 7,
    diskGb: 14,
    reason: "",
  };

  it("a PC that cannot is told so, and gets no button that would fail", async () => {
    const { container } = await show({
      voiceDesignerStatus: async () => ({
        ...status,
        fits: false,
        reason: "Making a voice from words needs a PC with 16 GB of memory; this one has 8 GB.",
      }),
    });
    await click(button(container, "Make a voice"));
    await settle(5);
    expect(text(document.body)).toContain("needs a PC with 16 GB");
    expect(button(document, "Make three voices")).toBeUndefined();
    expect(button(document, /Download the voice designer/)).toBeUndefined();
  });

  it("without the kit it names the size before anything is fetched", async () => {
    const { container } = await show({
      voiceDesignerStatus: async () => ({ ...status, installed: false }),
    });
    await click(button(container, "Make a voice"));
    await settle(5);
    expect(button(document, "Download the voice designer (7 GB)")).toBeTruthy();
    expect(button(document, "Make three voices")).toBeUndefined();
  });

  it("three voices, one kept under his name, and she speaks with it", async () => {
    const save = vi.fn(async () => ({
      ok: true,
      voice: {
        id: "n-1",
        style: "own:n-1",
        label: "Nayi",
        seconds: 8,
        createdAt: "",
        consent: "",
        origin: "made",
      },
    }));
    const design = vi.fn(async () => ({
      ok: true,
      id: "job",
      description: "d",
      candidates: [0, 1, 2].map((index) => ({ index, seconds: 8, ms: 1, audioBase64: "AAAA" })),
    }));
    const { container } = await show({
      voiceDesignerStatus: async () => status,
      voiceDesignerDesign: design,
      voiceDesignerSave: save,
      voiceDesignerDrop: async () => ({ ok: true }),
      ownVoiceList: async () => [],
    });
    await click(button(container, "Make a voice"));
    await settle(5);
    await press(document, "Voice", "Husky");
    await click(button(document, "Make three voices"));
    await settle(6);
    expect(design).toHaveBeenCalledWith(expect.objectContaining({ sound: "husky", age: "20s" }));
    expect(document.querySelectorAll('[aria-label="New voices"] li')).toHaveLength(3);
    expect(button(document, "Keep this voice")!.disabled).toBe(true);
    await click(document.querySelectorAll('input[type="radio"]')[1]);
    await type("Name of the voice", "Nayi");
    await click(button(document, "Keep this voice"));
    await settle(6);
    expect(save).toHaveBeenCalledWith({ id: "job", index: 1, label: "Nayi" });
    expect(preferences.getSnapshot().voice.models?.[0]?.style).toBe("own:n-1");
  });
});

describe("the Test", () => {
  const ok = (ms: number, over = {}) => ({ ok: true, ms, place: "pc", engine: "e", ...over });
  /** The main process: who would answer (`preview`), and the run itself. */
  const bridge =
    (run: (request: object) => Promise<object>, thinker: { cloud: boolean; model: string }) =>
    async (request: { preview?: boolean }) => (request.preview ? thinker : run(request));

  it("shows the three times, names the slow part and leads to what repairs it", async () => {
    const run = vi.fn(async (_request: object) => ({
      ok: true,
      stages: {
        hearing: ok(310),
        thinking: ok(2400, { model: "qwen3.5:9b", coldMs: 9000, text: "Main theek hoon." }),
        speaking: ok(120, { speed: 2.5 }),
      },
    }));
    const view = await show({
      voiceTurnTest: bridge(run, { cloud: false, model: "qwen3.5:9b" }),
    });
    const card = view.container.querySelector('[data-testid="voice-turn-test"]')!;
    await click(button(card, "Test"));
    await settle(8);
    expect(run.mock.calls[0]![0]).toMatchObject({
      speaker: "",
      cloudEar: false,
      cloudYes: false,
      routeMode: "local-only",
    });
    const seen = text(card);
    expect(seen).toContain("Hearing 0.31 s");
    expect(seen).toContain("Thinking 2.40 s");
    expect(seen).toContain("first time 9.00 s");
    expect(seen).toContain("Speaking 0.12 s");
    expect(seen).toContain("together 2.83 s");
    expect(seen).toContain("Thinking is the slowest part");
    // Numbers stay on this PC, her words of the test do not.
    expect(localStorage.getItem("friday.voice.turn-tests")).not.toContain("theek");
    await click(button(card, "Change in Models"));
    await settle(3);
    expect(view.path()).toBe("/models");
    expect(view.search()).toMatchObject({ section: "voice" });
  });

  it.each([
    ["his Cloud brain", { brain: "cloud" }],
    ["Auto, when the router would take a cloud model", {}],
  ])("asks first when something would leave this PC: %s", async (_name, stageModes) => {
    preferences.setVoice({ stageModes: stageModes as VoicePreferences["stageModes"] });
    const run = vi.fn(async (_request: object) => ({ ok: false, reason: "x" }));
    const { container } = await show({
      voiceTurnTest: bridge(run, { cloud: true, model: "Gemini Flash-Lite" }),
    });
    const leave = ownerQuestions.attach();
    const card = container.querySelector('[data-testid="voice-turn-test"]')!;
    const answer = async (yes: boolean) => {
      const question = ownerQuestions.get() as { answer: (yes: boolean) => void };
      expect(JSON.stringify(question)).toContain("one short question goes to Gemini Flash-Lite");
      await act(async () => question.answer(yes));
      await settle(4);
    };
    try {
      await click(button(card, "Test"));
      await settle(4);
      expect(run).not.toHaveBeenCalled();
      await answer(false);
      expect(run).not.toHaveBeenCalled();
      // The button is free again, and his yes is what lets the question out.
      await click(button(card, "Test"));
      await settle(4);
      await answer(true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]![0]).toMatchObject({ cloudYes: true });
      expect((run.mock.calls[0]![0] as { routeMode: string }).routeMode).not.toBe("local-only");
    } finally {
      leave();
    }
  });
});

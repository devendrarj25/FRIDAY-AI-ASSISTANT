// @vitest-environment jsdom
/**
 * The Voice tab of the Models page, mounted on the real stores (preferences, models engine, shared voice status) with
 * only the page context, the jump link, the router and the title bar's Auto/Manual state stubbed. It pins what the
 * owner asked for: the stage modes and the picks write the same stored settings as Settings > Voice, a row that is not
 * wired has no button, a hosted row says where the audio or text goes, Preview voice follows the title bar's Auto mode
 * and never opens the microphone, and loading, error with Retry and offline are told as they are.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";
import { modelsFiles } from "./helpers/models-sources";
import { readFileSync } from "node:fs";
import path from "node:path";

const page = vi.hoisted(() => ({
  jump: vi.fn(),
  /** Nothing of the speech stack is on this PC yet. */
  bare: false,
  navigate: vi.fn(),
  hear: vi.fn(async () => ({ ok: true as const })),
  assistant: {
    mode: "auto" as string,
    muted: false,
    wakeEngine: {
      engine: "transcript",
      installed: false,
      ready: false,
      model: null,
      wakeWord: "friday",
      reason: null,
    },
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));
vi.mock("../../src/components/friday/models/use-models-page", async () => {
  const { useModelRegistry } = await import("../../src/lib/friday/use-model-registry");
  const { useModels } = await import("../../src/lib/friday/use-models");
  return {
    useModelsPage: () => ({ state: useModels(), registry: useModelRegistry() }),
  };
});
vi.mock("../../src/lib/friday/use-models", async () => {
  const { models } = await import("../../src/lib/friday/models-engine");
  const { VOICE_ENGINES } = await import("../../src/lib/friday/voice-engine/voice-engine-registry");
  const installed = Object.fromEntries(
    VOICE_ENGINES.filter((e) => e.pinRepo).map((e) => [e.id, "/models/" + e.id]),
  );
  const none = {};
  const jobs: never[] = [];
  return {
    useModels: () => ({
      ...models.getSnapshot(),
      installed: page.bare ? none : installed,
      jobs,
      lastScanAt: 1,
    }),
  };
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate: page.navigate }),
}));
vi.mock("../../src/lib/friday/use-assistant-mode", () => ({
  useAssistantSlice: (select: (s: typeof page.assistant) => unknown) => select(page.assistant),
  useAssistantMode: () => page.assistant,
}));
vi.mock("../../src/lib/friday/voice-engine/voice-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/friday/voice-engine/voice-preview")>()),
  hearVoice: page.hear,
}));

import { preferences } from "../../src/lib/friday/preferences";
import { DEFAULT_VOICE_CLOUD_PREFS } from "../../src/lib/friday/voice-engine/voice-cloud-settings";
import { resetSharedVoiceStatusForTest } from "../../src/lib/friday/use-shared-voice-status";
import { resetVoiceFactsForTest } from "../../src/components/friday/models/voice/use-voice-facts";
import { models as engine } from "../../src/lib/friday/models-engine";
import { CloudVoiceLanes } from "../../src/components/friday/models/CloudVoiceLanes";
import { HelperEngines } from "../../src/components/friday/models/HelperEngines";
import { ownerQuestions } from "../../src/lib/friday/ask-owner";
import { modelRegistry } from "../../src/lib/friday/model-registry";
import { EarList, VoiceEars } from "../../src/components/friday/models/VoiceEars";
import { ImportedRow } from "../../src/components/friday/models/local/ImportedRow";
import { VoiceJobs } from "../../src/components/friday/models/VoiceJobs";
import { VoicePipeline } from "../../src/components/friday/models/VoicePipeline";
import { VoiceVoices } from "../../src/components/friday/models/VoiceVoices";
import { WakeWordSpeaker } from "../../src/components/friday/models/WakeWordSpeaker";

const STATUS = {
  ok: true,
  mode: "auto",
  privacyMode: false,
  paidAccess: false,
  hiddenLanes: 0,
  lanes: [],
  local: {
    stt: {
      engine: "faster-whisper",
      ready: true,
      available: true,
      model: "large-v3-turbo",
      moonshine: false,
      windowsSpeech: false,
      hinglishEar: false,
    },
    tts: {
      ok: true,
      chain: [
        { id: "supertonic", state: "ready", role: "tts" },
        { id: "kokoro", state: "ready", role: "tts" },
      ],
      hindiLight: null,
    },
  },
};

type Bridge = Record<string, unknown>;
const setBridge = (bridge: Bridge | undefined) => {
  (window as unknown as { friday?: Bridge | undefined }).friday = bridge;
};
const goodBridge = (over: Bridge = {}): Bridge => ({
  voiceModeStatus: vi.fn(async () => STATUS),
  voiceCloudKeyStatus: vi.fn(async () => ({})),
  voiceBudget: vi.fn(async () => ({ ok: true, sttSize: "small", speechBudgetGb: 4 })),
  ...over,
});

let view: Mounted | null = null;
const show = async (element: ReturnType<typeof createElement>) => {
  view = await mount(element);
  await settle(6);
  return view.container;
};
const text = (root: ParentNode) => root.textContent ?? "";
/** The lists show six rows and keep the not-wired ones behind a button; this opens both. */
const expandRows = async (root: ParentNode) => {
  for (const pattern of [/^Show \d+ more$/, /^Show not wired yet/]) {
    const button = [...root.querySelectorAll("button")].find((b) =>
      pattern.test(b.textContent?.trim() ?? ""),
    );
    if (button) {
      await click(button);
      await settle();
    }
  }
};
const byName = (root: ParentNode, name: string) =>
  root.querySelector<HTMLElement>(`[aria-label="${name}"]`);

beforeEach(() => {
  resetSharedVoiceStatusForTest();
  resetVoiceFactsForTest();
  page.jump.mockClear();
  page.navigate.mockClear();
  page.hear.mockClear();
  page.assistant.mode = "auto";
  page.assistant.muted = false;
  preferences.setVoice({
    earMode: "auto",
    speakerMode: "auto",
    earEngines: {},
    ownEar: "",
    speakingEngine: "auto",
    ttsEngine: "auto",
    sttSize: "auto",
    stageModes: { brain: "auto" },
    liveConversation: false,
    cloudVoice: { ...DEFAULT_VOICE_CLOUD_PREFS },
  });
  setBridge(goodBridge());
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  setBridge(undefined);
});

describe("Ears (hear you)", () => {
  it("lists the registry's ears; a not-wired ear has no button; hosted ears say the audio leaves this PC", async () => {
    const root = await show(createElement(VoiceEars));
    // Six rows first, the rest behind Show more, and the not-wired ones behind their own button.
    expect(root.querySelectorAll("[data-voice-row]").length).toBeLessThanOrEqual(6);
    expect(root.querySelector('[data-voice-row="deepgram-stt"]')).toBeNull();
    await expandRows(root);
    const rows = [...root.querySelectorAll("[data-voice-row]")];
    expect(rows.length).toBeGreaterThan(8);
    const deepgram = root.querySelector('[data-voice-row="deepgram-stt"]')!;
    expect(text(deepgram)).toContain("Not wired yet");
    expect(deepgram.querySelectorAll("button")).toHaveLength(0);
    const groq = root.querySelector('[data-voice-row="groq-whisper"]')!;
    expect(text(groq)).toContain("Audio leaves this PC");
    expect(text(groq)).toContain("Hosted by");
    expect(text(groq)).not.toContain("stays on this PC");
    expect(text(groq)).not.toContain("Use as ear");
  });

  it("filters by language and Use as ear writes the same per-language pick Settings writes", async () => {
    const root = await show(createElement(VoiceEars));
    const hindi = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (t) => text(t) === "Hindi",
    )!;
    await click(hindi);
    await settle();
    const use = root.querySelector<HTMLElement>(
      '[aria-label^="Use as ear:"][aria-label$="(Hindi)"]',
    );
    expect(use).not.toBeNull();
    await click(use);
    await settle();
    const picks = preferences.getSnapshot().voice.earEngines;
    expect(Object.keys(picks)).toEqual(["hi"]);
    expect(String(picks.hi)).not.toBe("");
    // the row is now the one in use and its button is gone
    expect(root.querySelector(`[data-voice-row="${picks.hi}"] [data-in-use]`)).not.toBeNull();
  });

  it("an own ear is taken only after it passed the hearing test, and one press gives listening back", async () => {
    const answers: object[] = [
      { ok: false, error: "it opened, but it heard no words in the test line" },
      { ok: true, text: "aap aa gaye", ms: 900 },
    ];
    const ownEar = vi.fn(async (name?: string) => (name ? answers.shift() : { ok: true }));
    setBridge(goodBridge({ ownEar }));
    const root = await show(
      createElement(ImportedRow, {
        own: [],
        row: {
          id: "i1",
          at: 1,
          name: "Mera Ear",
          path: "/models/imported/mera-ear",
          format: "CTranslate2",
          sizeGb: 0.1,
          provider: "ollama",
          state: "ready",
          kind: "ear",
          engine: "speech",
          registeredAs: "imported-mera-ear",
        } as never,
      }),
    );
    const press = async (label: string) => {
      await click([...root.querySelectorAll("button")].find((b) => text(b) === label));
      await settle(4);
    };
    await press("Use as ear");
    expect(ownEar).toHaveBeenCalledWith("mera-ear");
    expect(text(root.querySelector('[role="alert"]')!)).toContain("heard no words");
    expect(preferences.getSnapshot().voice.ownEar).toBe("");
    await press("Use as ear");
    expect(preferences.getSnapshot().voice.ownEar).toBe("mera-ear");
    expect(text(root)).toContain('In the test it heard: "aap aa gaye"');
    await press("Back to her own ears");
    expect(preferences.getSnapshot().voice.ownEar).toBe("");
  });

  it("the Ears list says that an own ear is picked, what is wrong with it, and gives the way back", async () => {
    preferences.setVoice({ ownEar: "mera-ear" });
    setBridge(
      goodBridge({
        ownEar: vi.fn(async () => ({
          ok: true,
          name: "mera-ear",
          state: "failed",
          note: "the folder has no tokenizer.json",
        })),
      }),
    );
    const root = await show(createElement(VoiceEars));
    const line = root.querySelector('[data-own-ear-line="failed"]')!;
    expect(text(line)).toContain("The ears below hear you");
    expect(text(line)).toContain("no tokenizer.json");
    await click([...line.querySelectorAll("button")][0]);
    await settle();
    expect(preferences.getSnapshot().voice.ownEar).toBe("");
    expect(root.querySelector("[data-own-ear-line]")).toBeNull();
  });

  it("shows the order read-only and the Settings shortcut navigates", async () => {
    const root = await show(createElement(VoiceEars));
    expect(text(root.querySelector("[data-voice-order]")!)).toMatch(
      /Order on this PC \(read-only\)/,
    );
    await click(
      [...root.querySelectorAll("button")].find((b) => text(b) === "Open Settings > Voice"),
    );
    // The tab that owns the ears, not the first page of ten.
    expect(page.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "voice", tab: "hearing" },
    });
  });

  it("tells the error with Retry, and offline", async () => {
    setBridge(
      goodBridge({
        voiceModeStatus: vi.fn(async () => {
          throw new Error("worker down");
        }),
      }),
    );
    let root = await show(createElement(VoiceEars));
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    const retry = [...root.querySelectorAll("button")].find((b) => text(b).includes("Retry"))!;
    const calls = (window as unknown as { friday: { voiceModeStatus: ReturnType<typeof vi.fn> } })
      .friday.voiceModeStatus.mock.calls.length;
    await click(retry);
    await settle(4);
    expect(
      (window as unknown as { friday: { voiceModeStatus: ReturnType<typeof vi.fn> } }).friday
        .voiceModeStatus.mock.calls.length,
    ).toBeGreaterThan(calls);
    await view?.unmount();
    resetSharedVoiceStatusForTest();
    resetVoiceFactsForTest();
    setBridge(undefined);
    root = await show(createElement(VoiceEars));
    expect(root.querySelector('[data-voice-phase="offline"]')).not.toBeNull();
    expect(text(root)).toMatch(/desktop app reports whether an online ear/);
  });
});

describe("ears and voices still to fetch", () => {
  it("stand in Get models with Download, and the Voice tab only says how many and leads there", async () => {
    page.bare = true;
    try {
      const root = await show(createElement(VoiceEars));
      await expandRows(root);
      expect([...root.querySelectorAll("[aria-label^='Download:']")]).toHaveLength(0);
      const more = [...root.querySelectorAll("button")].find((b) =>
        /^Get more ears \(\d+\)$/.test(text(b)),
      );
      await click(more);
      expect(page.jump).toHaveBeenCalledWith({ section: "local", open: "get", kind: "ears" });
      await view?.unmount();
      const get = await show(createElement(EarList, { show: "get" }));
      const rows = get.querySelectorAll("[data-voice-row]");
      expect(rows.length).toBeGreaterThan(0);
      expect(get.querySelectorAll("[aria-label^='Download:']")).toHaveLength(rows.length);
    } finally {
      page.bare = false;
    }
  });
});

describe("Voices (speak)", () => {
  it("a hosted voice says who hosts it and that the text leaves this PC", async () => {
    const root = await show(createElement(VoiceVoices));
    await expandRows(root);
    const edge = root.querySelector('[data-voice-row="edge-tts"]')!;
    expect(text(edge)).toContain("Hosted by Microsoft");
    expect(text(edge)).toContain("Text leaves this PC");
    expect(text(edge)).not.toContain("stays on this PC");
    const notWired = root.querySelector('[data-voice-row="elevenlabs-tts"]')!;
    expect(text(notWired)).toContain("Not wired yet");
    expect(notWired.querySelectorAll("button")).toHaveLength(0);
  });

  it("Use writes the speaking pick (the same store as Settings)", async () => {
    const root = await show(createElement(VoiceVoices));
    await expandRows(root);
    await click(
      root.querySelector<HTMLElement>(
        '[data-voice-row$="kokoro-82m-hindi-onnx"] [aria-label^="Use:"]',
      ) ?? root.querySelector<HTMLElement>('[aria-label^="Use: Kokoro"]'),
    );
    await settle();
    expect(preferences.getSnapshot().voice.speakingEngine).toBe("kokoro");
  });

  it("Preview voice is disabled in Manual with the reason, and enabled in Auto, speaking through the normal path without the microphone", async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    page.assistant.mode = "manual";
    let root = await show(createElement(VoiceVoices));
    const previews = [
      ...root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Preview voice:"]'),
    ];
    expect(previews.length).toBeGreaterThan(3);
    expect(previews.every((b) => b.disabled)).toBe(true);
    expect(text(root.querySelector("[data-voice-preview-gate]")!)).toContain(
      "Switch the title bar to Auto to hear a voice",
    );
    await view?.unmount();
    resetSharedVoiceStatusForTest();
    resetVoiceFactsForTest();
    page.assistant.mode = "auto";
    root = await show(createElement(VoiceVoices));
    expect(root.querySelector("[data-voice-preview-gate]")).toBeNull();
    const enabled = [
      ...root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Preview voice:"]'),
    ].filter((b) => !b.disabled);
    expect(enabled.length).toBeGreaterThan(0);
    await click(enabled[0]);
    await settle();
    expect(page.hear).toHaveBeenCalledTimes(1);
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});

describe("Voice pipeline", () => {
  it("shows Ear, Brain and Voice with the shared-setting caption and the microphone rule", async () => {
    const root = await show(createElement(VoicePipeline));
    for (const card of ["ear", "brain", "voice"]) {
      expect(root.querySelector(`[data-voice-card="${card}"]`)).not.toBeNull();
    }
    expect(text(root.querySelector('[data-voice-card="ear"]')!)).toContain("If it fails");
    expect(text(root.querySelector('[data-voice-card="voice"]')!)).toContain("If it fails");
    // Said once above the cards, not in each of them.
    expect(text(root).split("Same setting as Settings > Voice")).toHaveLength(2);
    expect(text(root.querySelector("[data-voice-mic-rule]")!)).toBe(
      "The microphone and speech run only in the title bar's Auto mode. Chat and Manual never open the microphone.",
    );
    expect(text(root)).toContain("Last turn");
  });

  it("the Listening and Speaking modes write the stored settings with the cloud switches Settings writes", async () => {
    const root = await show(createElement(VoicePipeline));
    const listening = byName(root, "Listening mode")!;
    const leave = ownerQuestions.attach();
    try {
      await click([...listening.querySelectorAll("button")].find((b) => text(b) === "Cloud"));
      await settle(2);
      // His voice leaves this PC only after his yes, whichever page he changes it on.
      expect(preferences.getSnapshot().voice.earMode).not.toBe("cloud");
      await act(async () =>
        (ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
      );
      await settle(4);
    } finally {
      leave();
    }
    const v = preferences.getSnapshot().voice;
    expect(v.earMode).toBe("cloud");
    expect(v.cloudVoice.cloudEnabled).toBe(true);
    const speaking = byName(root, "Speaking mode")!;
    await click([...speaking.querySelectorAll("button")].find((b) => text(b) === "PC"));
    await settle(4);
    expect(preferences.getSnapshot().voice.speakerMode).toBe("local");
  });

  it("the Brain card follows chat and links to Chat's jobs", async () => {
    const root = await show(createElement(VoicePipeline));
    expect(root.querySelector('[data-voice-brain="follow"]')).not.toBeNull();
    expect(byName(root, "Model choice for voice")).toBeNull();
    await click(byName(root, "Edit in Chat jobs: spoken turns"));
    expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "jobs" });
  });

  it("Own choice gives voice its own mode and leaves chat alone", async () => {
    const chat = modelRegistry.getSnapshot().routeMode;
    const root = await show(createElement(VoicePipeline));
    const press = async (group: string, label: string) => {
      await click(
        [...byName(root, group)!.querySelectorAll("button")].find((b) => text(b) === label),
      );
      await settle(3);
    };
    try {
      await press("Which model answers in voice", "Own choice");
      await press("Model choice for voice", "Local only");
      expect(modelRegistry.getSnapshot().voiceRoute).toMatchObject({
        follow: false,
        mode: "local-only",
      });
      expect(modelRegistry.getSnapshot().routeMode).toBe(chat);
      await press("Which model answers in voice", "Same as Chat");
      expect(modelRegistry.getSnapshot().voiceRoute.follow).toBe(true);
    } finally {
      await modelRegistry.setVoiceRoute({ follow: true });
    }
  });

  it("Voice runs on sets all three parts at once, says Custom when they differ, and asks before the cloud", async () => {
    const root = await show(createElement(VoicePipeline));
    const row = () =>
      root.querySelector("[data-voice-runs-on]")!.getAttribute("data-voice-runs-on");
    const press = async (label: string) => {
      await click(
        [...byName(root, "Voice runs on")!.querySelectorAll("button")].find(
          (b) => text(b) === label,
        ),
      );
      await settle(3);
    };
    expect(row()).toBe("auto");
    await press("Local");
    expect(row()).toBe("local");
    expect(preferences.getSnapshot().voice).toMatchObject({
      earMode: "local",
      speakerMode: "local",
      stageModes: { brain: "local" },
    });
    // One part of its own makes it Custom: here only the brain goes elsewhere.
    await click(
      [...byName(root, "Brain for voice mode")!.querySelectorAll("button")].find(
        (b) => text(b) === "Cloud",
      ),
    );
    await settle(2);
    expect(row()).toBe("custom");
    expect(preferences.getSnapshot().voice.stageModes.brain).toBe("cloud");
    const leave = ownerQuestions.attach();
    try {
      await press("Cloud");
      const question = ownerQuestions.get()!;
      expect(question.ask.lines?.join(" ")).toContain("microphone audio goes to Google");
      await act(async () => (question as { answer: (yes: boolean) => void }).answer(false));
      await settle(2);
      expect(preferences.getSnapshot().voice.earMode).toBe("local");
      await press("Cloud");
      await act(async () =>
        (ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
      );
      await settle(2);
      expect(row()).toBe("cloud");
    } finally {
      leave();
    }
  });

  it("Change ear and Change voice write the manual picks", async () => {
    const root = await show(createElement(VoicePipeline));
    await click(byName(root, "Change voice"));
    await settle();
    const pop = document.querySelector('[role="dialog"][aria-label="Change voice"]')!;
    const radios = [...pop.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.length).toBeGreaterThan(2);
    const kokoro = radios.find((r) => text(r.closest("label")!).includes("Kokoro"))!;
    await click(kokoro);
    await settle();
    expect(preferences.getSnapshot().voice.speakingEngine).toBe("kokoro");
  });

  it("Preview voice on the card is off in Manual and says why", async () => {
    page.assistant.mode = "manual";
    const root = await show(createElement(VoicePipeline));
    const preview = byName(root, "Preview voice") as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    expect(text(root)).toContain("Switch the title bar to Auto to hear a voice");
  });

  it("tells loading, error with Retry and offline", async () => {
    setBridge(goodBridge({ voiceModeStatus: vi.fn(() => new Promise(() => undefined)) }));
    let root = await show(createElement(VoicePipeline));
    expect(root.querySelector('[data-voice-phase="loading"]')).not.toBeNull();
    await view?.unmount();
    resetSharedVoiceStatusForTest();
    setBridge(
      goodBridge({
        voiceModeStatus: vi.fn(async () => {
          throw new Error("nope");
        }),
      }),
    );
    root = await show(createElement(VoicePipeline));
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    expect(text(root)).toContain("Retry");
    await view?.unmount();
    resetSharedVoiceStatusForTest();
    setBridge(undefined);
    root = await show(createElement(VoicePipeline));
    expect(text(root)).toContain("read by the FRIDAY desktop app");
  });
});

describe("Voice jobs", () => {
  it("Speech to text writes the same sttSize as Settings; Text to speech writes the speaking pick", async () => {
    let root = await show(createElement(VoiceJobs, { section: "ears" }));
    const stt = byName(root, "Model for Speech to text") as HTMLSelectElement;
    expect(stt).not.toBeNull();
    expect(byName(root, "Model for Text to speech")).toBeNull();
    const assign = vi.spyOn(engine, "assign");
    const setSize = async (value: string) => {
      stt.value = value;
      await import("react").then(async ({ act }) => {
        await act(async () => stt.dispatchEvent(new Event("change", { bubbles: true })));
      });
    };
    await setSize("small");
    expect(assign).toHaveBeenCalledWith("speech", "faster-whisper-small");
    expect(preferences.getSnapshot().voice.sttSize).toBe("small");
    await setSize("auto");
    expect(preferences.getSnapshot().voice.sttSize).toBe("auto");
    await view?.unmount();
    root = await show(createElement(VoiceJobs, { section: "voices" }));
    const tts = byName(root, "Model for Text to speech") as HTMLSelectElement;
    expect(byName(root, "Model for Speech to text")).toBeNull();
    tts.value = "kokoro";
    await import("react").then(async ({ act }) => {
      await act(async () => tts.dispatchEvent(new Event("change", { bubbles: true })));
    });
    expect(preferences.getSnapshot().voice.speakingEngine).toBe("kokoro");
    assign.mockRestore();
    expect(text(root)).toContain("Use in the list below sets the same choice");
  });
});

describe("Cloud voice lanes, helpers, wake word", () => {
  it("a key list that could not be read is not called a missing key", async () => {
    setBridge(
      goodBridge({
        voiceCloudKeyStatus: async () => {
          throw new Error("locked");
        },
      }),
    );
    const root = await show(createElement(CloudVoiceLanes));
    expect(text(root.querySelector('[data-voice-gate="key"]')!)).not.toContain(
      "needs your own key",
    );
  });

  it("lists the seven checks in order and a lanes table with a state for each lane", async () => {
    const root = await show(createElement(CloudVoiceLanes));
    const gates = [...root.querySelectorAll("[data-voice-gate]")].map((g) =>
      g.getAttribute("data-voice-gate"),
    );
    expect(gates).toEqual([
      "cloud-voice",
      "provider",
      "key",
      "privacy",
      "sensitive",
      "billing",
      "quota",
    ]);
    expect(text(root)).toContain("Keys are never shown here");
    expect(text(root)).toContain("Trains on data");
    expect(text(root)).toContain("Stops at check 1");
  });

  it("helper engines name the five roles and what is in use", async () => {
    const root = await show(createElement(HelperEngines));
    for (const label of ["VAD", "Turn end", "Denoise", "Punctuation", "Language ID"]) {
      expect(text(root)).toContain(label);
    }
    expect(text(root.querySelector('[data-helper="langid"]')!)).toContain("Not wired yet");
  });

  it("wake word and speaker are read-only and a speaker match never approves", async () => {
    const root = await show(createElement(WakeWordSpeaker));
    expect(text(root)).toContain("A speaker match never approves an action");
    expect(text(root)).toContain("friday");
    expect(root.querySelectorAll("input,select")).toHaveLength(0);
    await click(
      [...root.querySelectorAll("button")].find((b) => text(b) === "Open Settings > Voice"),
    );
    expect(page.navigate).toHaveBeenCalled();
  });
});

describe("the Voice tab never opens the microphone or writes a paid approval", () => {
  const files = modelsFiles().filter(
    (f) =>
      /models\/voice\//.test(f) ||
      /models\/(Voice|CloudVoiceLanes|WakeWordSpeaker|HelperEngines)/.test(f),
  );
  const source = files
    .map((f) => readFileSync(path.resolve(import.meta.dirname, "../..", f), "utf8"))
    .join("\n");
  it("covers the voice block files", () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });
  it("has no microphone, listening or paid-approval call", () => {
    expect(source).not.toMatch(
      /getUserMedia|startListening|assistantMode\.(start|set)|enumerateDevices/,
    );
    expect(source).not.toMatch(/paidApproved\s*:\s*true|explicitPaid|paidAllowed\s*:\s*true/);
    expect(source).not.toMatch(/voiceCloudKeySave|saveVoiceCloudKey|setVoiceCloudKey/);
  });
});

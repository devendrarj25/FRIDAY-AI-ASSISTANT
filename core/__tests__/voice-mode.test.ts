/**
 * Voice engine mode (Auto, Local, Cloud, Hybrid) and the manual ear and voice picks, end to end in code:
 * the stored word and its migration, what each mode allows (renderer router, main-process gate and speech engine
 * agree), privacy mode and SENSITIVE text forcing local in every mode, paid and unproven lanes staying hidden, and a
 * pinned Kokoro voice really reaching the kernel request. Nothing here opens a microphone, a worker or the network;
 * Windows, a real microphone and a real cloud call are not run.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENGINE_MODE_PICKS,
  engineModeFromCloudPrefs,
  isHardClip,
  modeGates,
  sanitizeEngineMode,
} from "../../src/lib/friday/voice-engine/voice-mode";
import {
  DEFAULT_CLOUD_SETTINGS,
  PROVIDERS,
  UsageLedger,
  routeVoice,
  visibleLanes,
  type VoiceCloudSettings,
} from "../../src/lib/friday/voice-engine/voice-provider-router";
import {
  DEFAULT_VOICE_CLOUD_PREFS,
  cloudPrefsForMode,
  toRouterSettings,
} from "../../src/lib/friday/voice-engine/voice-cloud-settings";
import {
  modeRows,
  ttsChoices,
  ttsEnginePlan,
} from "../../src/lib/friday/voice-engine/voice-choices";
import {
  DEFAULT_PREFERENCES,
  TTS_ENGINE_PICKS,
  preferences,
  sanitizeTtsEngine,
} from "../../src/lib/friday/preferences";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const modeCjs = req("../../electron/voice-mode.cjs");
const voiceCloud = req("../../electron/voice-cloud.cjs");
const neural = req("../../electron/neural-voice.cjs");

const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const MODES = ["auto", "local", "cloud", "hybrid"] as const;

describe("the stored word, its sanitiser and its migration", () => {
  it("ships Auto and lists exactly the four modes", () => {
    expect(DEFAULT_PREFERENCES.voice.engineMode).toBe("auto");
    expect([...ENGINE_MODE_PICKS]).toEqual([...MODES]);
    expect([...modeCjs.MODES]).toEqual([...MODES]);
  });

  it("an unknown or missing word reads Auto, a good one is kept (both implementations)", () => {
    for (const junk of ["", "Local", "everything", null, undefined, 3, {}]) {
      expect(sanitizeEngineMode(junk)).toBe("auto");
      expect(modeCjs.sanitizeMode(junk)).toBe("auto");
    }
    for (const mode of MODES) {
      expect(sanitizeEngineMode(mode)).toBe(mode);
      expect(modeCjs.sanitizeMode(mode)).toBe(mode);
    }
  });

  it("the store makes a stored odd value safe and keeps a later partial patch", () => {
    const before = preferences.getSnapshot().voice.engineMode;
    try {
      preferences.update({ voice: { engineMode: "bogus" } as never });
      expect(preferences.getSnapshot().voice.engineMode).toBe("auto");
      preferences.setVoice({ engineMode: "hybrid" });
      preferences.setVoice({ rate: 1 });
      expect(preferences.getSnapshot().voice.engineMode).toBe("hybrid");
    } finally {
      preferences.setVoice({ engineMode: before });
    }
  });

  it("migrates from the older cloud switches: cloud on with local off is Cloud, cloud and local on is Hybrid, the rest Auto", () => {
    expect(engineModeFromCloudPrefs({ cloudEnabled: true, localEnabled: false })).toBe("cloud");
    expect(engineModeFromCloudPrefs({ cloudEnabled: true, localEnabled: true })).toBe("hybrid");
    expect(engineModeFromCloudPrefs({ cloudEnabled: true })).toBe("hybrid");
    expect(engineModeFromCloudPrefs({ cloudEnabled: false, localEnabled: false })).toBe("auto");
    expect(engineModeFromCloudPrefs({})).toBe("auto");
    expect(engineModeFromCloudPrefs(null)).toBe("auto");
    expect(engineModeFromCloudPrefs(undefined)).toBe("auto");
    const source = read("src/lib/friday/preferences.ts");
    expect(source).toMatch(/engineModeFromCloudPrefs\(stored\.voice\.cloudVoice\)/);
    expect(source).toMatch(/hadMode/);
  });

  it("choosing Cloud or Hybrid is the owner's consent (cloud on, local kept); Local and Auto store nothing new", () => {
    const base = { ...DEFAULT_VOICE_CLOUD_PREFS, allowedProviders: ["azure-speech"] };
    for (const mode of ["cloud", "hybrid"] as const) {
      const next = cloudPrefsForMode(base, mode);
      expect(next.cloudEnabled).toBe(true);
      expect(next.localEnabled).toBe(true);
      // Nothing is allowed by choosing a mode: the allow list is exactly what the owner had.
      expect(next.allowedProviders).toEqual(["azure-speech"]);
    }
    for (const mode of ["local", "auto"] as const) {
      expect(cloudPrefsForMode(base, mode)).toEqual(base);
    }
  });
});

describe("mode to gates: the same answer in the renderer and in the main process", () => {
  const matrix = [
    { mode: "auto", cloudAllowed: true, cloudFirst: false, cloudOnHardOnly: false },
    { mode: "local", cloudAllowed: false, cloudFirst: false, cloudOnHardOnly: false },
    { mode: "cloud", cloudAllowed: true, cloudFirst: true, cloudOnHardOnly: false },
    { mode: "hybrid", cloudAllowed: true, cloudFirst: false, cloudOnHardOnly: true },
  ] as const;

  it("the matrix", () => {
    for (const row of matrix) {
      expect(modeGates(row.mode), row.mode).toMatchObject({
        cloudAllowed: row.cloudAllowed,
        cloudFirst: row.cloudFirst,
        cloudOnHardOnly: row.cloudOnHardOnly,
      });
      expect(modeCjs.modeGates(row.mode), row.mode).toMatchObject({
        cloudAllowed: row.cloudAllowed,
        cloudFirst: row.cloudFirst,
        cloudOnHardOnly: row.cloudOnHardOnly,
      });
    }
  });

  it("privacy mode and SENSITIVE text force local in every mode", () => {
    for (const mode of MODES) {
      for (const facts of [{ privacyMode: true }, { sensitive: true }]) {
        for (const gates of [modeGates(mode, facts), modeCjs.modeGates(mode, facts)]) {
          expect(gates.cloudAllowed, `${mode} ${JSON.stringify(facts)}`).toBe(false);
          expect(gates.cloudFirst).toBe(false);
          expect(gates.cloudOnHardOnly).toBe(false);
        }
      }
    }
  });

  it("the hard clip rule is the same number and the same cases on both sides", () => {
    expect(modeCjs.HYBRID_LOW_CONFIDENCE).toBe(0.55);
    const cases = [
      { text: "", noSpeechProb: 0.1 },
      { text: "", noSpeechProb: 0.9 },
      { text: "", emptyReason: "silence", noSpeechProb: 0.1 },
      { text: "", noSpeechProb: undefined },
      { text: "hello", avgLogprob: -1.4 },
      { text: "hello", avgLogprob: -0.3 },
      { text: "hello", confidence: 0.4 },
      { text: "hello", confidence: 0.9 },
      { text: "hello" },
    ];
    const expected = [true, false, false, false, true, false, true, false, false];
    cases.forEach((one, index) => {
      expect(isHardClip(one), `ts ${index}`).toBe(expected[index]);
      expect(modeCjs.isHardClip(one), `cjs ${index}`).toBe(expected[index]);
    });
  });
});

describe("the router: what each mode does with one call", () => {
  const open = (mode: "auto" | "local" | "cloud" | "hybrid"): VoiceCloudSettings => ({
    ...DEFAULT_CLOUD_SETTINGS,
    cloudEnabled: true,
    allowedProviders: ["azure-speech"],
    keyPresent: { "azure-speech": true },
    dailyRequests: 100,
    monthlyRequests: 1000,
    monthlyAudioMinutes: 100,
    mode,
  });
  const call = (mode: "auto" | "local" | "cloud" | "hybrid", extra: Record<string, unknown> = {}) =>
    routeVoice(
      {
        need: "stt",
        sensitive: false,
        privacyMode: false,
        billingAllowsPaid: false,
        online: true,
        ...extra,
      },
      open(mode),
      new UsageLedger(),
    );

  it("Auto is today's order: the allowed cloud lane first, local when none passes", () => {
    expect(call("auto").active).toBe("cloud");
  });

  it("Local never reaches the cloud, whatever is allowed and saved", () => {
    const decision = call("local");
    expect(decision.active).toBe("local");
    expect(decision.reason).toMatch(/Local/);
  });

  it("Cloud uses the allowed lane, and says local when none passes (no key)", () => {
    expect(call("cloud").active).toBe("cloud");
    const noKey = routeVoice(
      { need: "stt", sensitive: false, privacyMode: false, billingAllowsPaid: false, online: true },
      { ...open("cloud"), keyPresent: {} },
      new UsageLedger(),
    );
    expect(noKey.active).toBe("local");
    expect(noKey.refused.find((row) => row.id === "azure-speech")?.why).toMatch(/no key/);
  });

  it("Hybrid stays local until a clip is hard, then asks the allowed cloud lane", () => {
    const easy = call("hybrid");
    expect(easy.active).toBe("local");
    expect(easy.reason).toMatch(/Hybrid/);
    expect(call("hybrid", { hard: true }).active).toBe("cloud");
  });

  it("SENSITIVE text and privacy mode stay local in every mode, even for a hard clip", () => {
    for (const mode of MODES) {
      expect(call(mode, { sensitive: true, hard: true }).active, `${mode} sensitive`).toBe("local");
      expect(call(mode, { privacyMode: true, hard: true }).active, `${mode} privacy`).toBe("local");
    }
  });

  it("a paid or unproven lane is refused in every mode until paid use is allowed, approved and funded", () => {
    for (const mode of MODES) {
      const decision = routeVoice(
        {
          need: "stt",
          sensitive: false,
          privacyMode: false,
          billingAllowsPaid: true,
          online: true,
          hard: true,
        },
        {
          ...open(mode),
          allowedProviders: ["openai", "sarvam"],
          keyPresent: { openai: true, sarvam: true },
        },
        new UsageLedger(),
      );
      expect(decision.active, mode).toBe("local");
      // Local never even considers a cloud lane; the other modes refuse these two with the billing reason.
      if (mode === "local") continue;
      for (const id of ["openai", "sarvam"]) {
        expect(decision.refused.find((row) => row.id === id)?.why, `${mode} ${id}`).toMatch(
          /paid|trial|cost proof/,
        );
      }
    }
  });

  it("the settings page lists a no-proof lane only after paid access is on, in every mode", () => {
    const hidden = visibleLanes(PROVIDERS, { paidAllowed: false }).map((row) => row.id);
    expect(hidden).not.toContain("openai");
    expect(hidden).not.toContain("sarvam");
    const shown = visibleLanes(PROVIDERS, { paidAllowed: true }).map((row) => row.id);
    expect(shown).toContain("openai");
    expect(toRouterSettings(DEFAULT_VOICE_CLOUD_PREFS, {}, "hybrid").mode).toBe("hybrid");
    expect(toRouterSettings(DEFAULT_VOICE_CLOUD_PREFS, {}, "nope" as never).mode).toBe("auto");
  });
});

describe("the main-process gate and the status rows", () => {
  const open = (extra: Record<string, unknown> = {}) => ({
    engineMode: "auto",
    cloudVoice: { cloudEnabled: true, allowedProviders: ["sarvam", "azure-speech", "groq"] },
    ...extra,
  });
  const build = (
    prefs: Record<string, unknown>,
    paid = true,
    keys: Record<string, boolean> = { sarvam: true, "azure-speech": true, groq: true },
  ) =>
    voiceCloud.createVoiceCloud({
      fetchImpl: vi.fn(),
      getSecret: (id: string) => (keys[id.replace("voice-", "")] ? "k" : ""),
      prefs: () => prefs,
      paidUnlocked: () => paid,
    });

  it("voice mode Local closes every cloud speech call; the other modes leave the existing gate as it was", () => {
    expect(build(open({ engineMode: "local" })).gate("azure-speech").ok).toBe(false);
    expect(build(open({ engineMode: "local" })).gate("sarvam").ok).toBe(false);
    for (const mode of ["auto", "cloud", "hybrid"]) {
      expect(build(open({ engineMode: mode })).gate("azure-speech").ok, mode).toBe(true);
    }
    expect(build(open({ privacyMode: true, engineMode: "cloud" })).gate("azure-speech").ok).toBe(
      false,
    );
  });

  it("Groq has no recorded free-allowance proof, so it is paid-gated like the other unproven lanes", () => {
    expect(voiceCloud.PAID_PROVIDERS.has("groq")).toBe(true);
  });

  const makeMode = (prefs: Record<string, unknown>, paid: boolean) =>
    modeCjs.createVoiceMode({
      prefs: () => prefs,
      paidUnlocked: () => paid,
      costsMoney: (id: string) => voiceCloud.PAID_PROVIDERS.has(id),
      hasCloudKey: () => true,
      localState: async () => ({}),
    });

  it("status hides the paid and unproven lanes until paid access is on and says how many", async () => {
    const off = await makeMode(open(), false).status();
    expect(off.lanes).toEqual([]);
    expect(off.hiddenLanes).toBe(modeCjs.CLOUD_STT_LANES.length);
    const on = await makeMode(open(), true).status();
    expect(on.lanes.map((row: { id: string }) => row.id)).toEqual(["openai", "groq"]);
    expect(on.hiddenLanes).toBe(0);
  });

  it("a lane is Ready only when the mode, consent, allow list, billing and key all pass; Local blocks with the reason", async () => {
    const prefs = open({ cloudVoice: { cloudEnabled: true, allowedProviders: ["groq"] } });
    const ready = await makeMode(prefs, true).status();
    expect(ready.lanes.find((row: { id: string }) => row.id === "groq")).toMatchObject({
      state: "ready",
    });
    expect(ready.lanes.find((row: { id: string }) => row.id === "openai")).toMatchObject({
      state: "blocked",
      why: expect.stringMatching(/allowed list/),
    });
    const local = await makeMode({ ...prefs, engineMode: "local" }, true).status();
    expect(local.lanes.every((row: { state: string }) => row.state === "blocked")).toBe(true);
    expect(local.lanes[0].why).toMatch(/Local/);
    const privacy = await makeMode({ ...prefs, privacyMode: true }, true).status();
    expect(privacy.lanes.every((row: { state: string }) => row.state === "blocked")).toBe(true);
    expect(privacy.privacyMode).toBe(true);
  });

  it("a status that cannot read its inputs still answers and never throws", async () => {
    const broken = modeCjs.createVoiceMode({
      prefs: () => {
        throw new Error("no file");
      },
      localState: async () => {
        throw new Error("no runtime");
      },
    });
    const out = await broken.status();
    expect(out).toMatchObject({ ok: true, mode: "auto", lanes: [] });
  });

  it("the rows say In use, Ready, Missing or Blocked from what the runtime reports, and nothing without a report", () => {
    expect(modeRows(null, { ttsEngine: "auto" })).toEqual([]);
    const rows = modeRows(
      {
        local: {
          stt: {
            engine: "faster-whisper",
            ready: true,
            available: true,
            model: "small",
            hinglishEar: false,
          },
          tts: {
            chain: [
              { id: "supertonic-3", state: "ready", role: "first" },
              { id: "kokoro", state: "too-slow", role: "fallback" },
              { id: "windows-sapi", state: "ready", role: "last resort" },
            ],
            hindiLight: { ready: false },
          },
        },
        lanes: [
          {
            id: "groq",
            label: "Groq Whisper",
            state: "blocked",
            why: "no key is saved for that provider",
          },
        ],
      },
      { ttsEngine: "auto" },
    );
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId["ear"]).toMatchObject({ state: "in-use" });
    expect(byId["hinglish-ear"]).toMatchObject({ state: "missing" });
    expect(byId["supertonic-3"]).toMatchObject({ state: "in-use" });
    expect(byId["kokoro"]).toMatchObject({ state: "blocked", detail: "too slow" });
    expect(byId["windows-sapi"]).toMatchObject({ state: "ready" });
    expect(byId["hindi-light"]).toMatchObject({ state: "missing" });
    expect(byId["cloud-groq"]).toMatchObject({
      state: "blocked",
      detail: "no key is saved for that provider",
    });
    // A pinned system voice moves "In use" to it.
    const pinned = modeRows(
      {
        local: {
          tts: {
            chain: [
              { id: "supertonic-3", state: "ready", role: "" },
              { id: "windows-sapi", state: "ready", role: "" },
            ],
            hindiLight: null,
          },
        },
      },
      { ttsEngine: "sapi" },
    );
    expect(pinned.find((row) => row.id === "windows-sapi")?.state).toBe("in-use");
    expect(pinned.find((row) => row.id === "supertonic-3")?.state).toBe("ready");
  });
});

describe("the speech engine follows the mode", () => {
  const CLOUD = { id: "sarvam", model: "saarika", lane: true };
  const wire = (
    mode: string,
    upload: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      ok: true,
      text: "from the cloud",
      engine: "cloud:sarvam",
    })),
  ) => {
    stt.useForTests({ cloudEngine: () => CLOUD, cloudTranscribe: upload });
    stt.setRoute(() => mode);
    stt.setCloudGate(() => ({ ok: true }));
    return upload;
  };
  const hard = { ok: true, text: "", noSpeechProb: 0.1, emptyReason: "" };

  beforeEach(() => stt.useForTests());
  afterEach(() => {
    stt.setCloudGate(null);
    stt.useForTests();
  });

  it("Hybrid asks the cloud for a hard clip and takes its words, keeping the local text on the side", async () => {
    const upload = wire("hybrid");
    const out = await stt.hybridUpgrade({ language: "hi" }, hard, "clip.wav", false);
    expect(out).toMatchObject({ ok: true, text: "from the cloud", hybrid: "cloud", localText: "" });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("Hybrid keeps the local words for silence, a sure clip, a local-only clip and every other mode", async () => {
    const upload = wire("hybrid");
    const silence = { ...hard, noSpeechProb: 0.95 };
    const sure = { ok: true, text: "open notepad", avgLogprob: -0.2 };
    expect(await stt.hybridUpgrade({}, silence, "c.wav", false)).toBe(silence);
    expect(await stt.hybridUpgrade({}, sure, "c.wav", false)).toBe(sure);
    expect(await stt.hybridUpgrade({}, hard, "c.wav", true)).toBe(hard);
    for (const mode of ["auto", "local", "cloud"]) {
      stt.setRoute(() => mode);
      expect(await stt.hybridUpgrade({}, hard, "c.wav", false), mode).toBe(hard);
    }
    expect(upload).not.toHaveBeenCalled();
  });

  it("Hybrid never sends a clip whose local words are SENSITIVE, and a closed gate sends nothing", async () => {
    const upload = wire("hybrid");
    const sensitive = {
      ok: true,
      text: ["my card number", "4111", "1111", "1111", "1111"].join(" "),
      avgLogprob: -1.6,
    };
    const out = await stt.hybridUpgrade({}, sensitive, "c.wav", false);
    expect(out).toBe(sensitive);
    stt.setCloudGate(() => ({ ok: false }));
    expect(await stt.hybridUpgrade({}, hard, "c.wav", false)).toBe(hard);
    expect(upload).not.toHaveBeenCalled();
  });

  it("a failed or empty cloud answer leaves the local words in place", async () => {
    wire(
      "hybrid",
      vi.fn(async () => ({ ok: true, text: "  " })),
    );
    expect(await stt.hybridUpgrade({}, hard, "c.wav", false)).toBe(hard);
    wire(
      "hybrid",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await stt.hybridUpgrade({}, hard, "c.wav", false)).toBe(hard);
  });

  it("Local mode keeps a transcription on this PC even when the caller allowed the cloud", async () => {
    const upload = wire("local");
    stt.useForTests({
      python: async () => null,
      run: async () => ({ ok: false, stdout: "", stderr: "no python" }),
      cloudEngine: () => CLOUD,
      cloudTranscribe: upload,
    });
    stt.setRoute(() => "local");
    stt.setCloudGate(() => ({ ok: true }));
    const status = await stt.status(true, { localOnly: false });
    expect(String(status.engine)).not.toMatch(/^cloud:/);
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "rmSync").mockImplementation(() => undefined);
    const out = await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });
    expect(out).toMatchObject({ ok: false });
    expect(upload).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("with no local ear and a gate that says yes, Auto and Cloud may use the cloud ear; a wired route that throws reads Auto", async () => {
    const upload = wire("cloud");
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "rmSync").mockImplementation(() => undefined);
    stt.useForTests({
      python: async () => null,
      run: async () => ({ ok: false, stdout: "", stderr: "no python" }),
      cloudEngine: () => CLOUD,
      cloudTranscribe: upload,
    });
    stt.setCloudGate(() => ({ ok: true }));
    stt.setRoute(() => {
      throw new Error("route lost");
    });
    const out = await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });
    expect(out).toMatchObject({ ok: true, text: "from the cloud" });
    vi.restoreAllMocks();
  });

  it("main wires the route, the Sarvam lane and the status channel; the preload, the budget table and the bridge carry it", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(/engine\.setRoute\(\(\) => voiceModeApi\.mode\(\)\)/);
    expect(main).toMatch(/engine\.setSarvamLane\(voiceCloudApi\)/);
    expect(main).toMatch(
      /ipcMain\.handle\("voice:mode-status", \(\) => voiceModeApi\.status\(\)\)/,
    );
    expect(read("electron/preload.cjs")).toMatch(
      /voiceModeStatus: \(\) => ipcRenderer\.invoke\("voice:mode-status"\)/,
    );
    expect(read("electron/ipc-budget-table.cjs")).toMatch(/"voice:mode-status": "quick"/);
    expect(read("src/lib/friday/desktop.ts")).toMatch(
      /voiceModeStatus\?: \(\) => Promise<VoiceModeStatus>/,
    );
  });
});

describe("a manual voice pick reaches the kernel: Kokoro is no longer dropped", () => {
  const deps = (sent: Array<Record<string, unknown>>, engine = "kokoro") => ({
    resolvePy: async () => ["python", []],
    request: async (_py: unknown, payload: Record<string, unknown>) => {
      sent.push(payload);
      return {
        ok: true,
        pcm16: Buffer.from([1, 0, 2, 0]).toString("base64"),
        sampleRate: 24000,
        engine,
        voiceId: "",
        ...(engine === "kokoro" ? {} : { fallback: "kokoro-missing" }),
      };
    },
  });

  it("the engine word kokoro is sent to the speech runtime and the answer names the engine that spoke", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const out = await neural.speakPcm({ text: "hello", engine: "kokoro" }, deps(sent));
    expect(sent[0]).toMatchObject({ op: "speak-pcm", engine: "kokoro" });
    expect(out).toMatchObject({ ok: true, engine: "kokoro", cloud: false });
  });

  it("when Kokoro could not speak, the reply says which engine did and why, and the pick is still sent", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const out = await neural.speakPcm(
      { text: "hello", engine: "kokoro" },
      deps(sent, "supertonic-3"),
    );
    expect(sent[0]).toMatchObject({ engine: "kokoro" });
    expect(out).toMatchObject({ ok: true, engine: "supertonic-3", fallback: "kokoro-missing" });
  });

  it("the three local engines are the ones the kernel honours; any other word is not forwarded", async () => {
    expect([...neural.PCM_ENGINES].sort()).toEqual(["hindi-light", "kokoro", "supertonic"]);
    const kernel = read("kernel/voice_runtime.py");
    expect(kernel).toMatch(/asked == tts_chain\.KOKORO_ENGINE/);
    expect(kernel).toMatch(/asked == HINDI_LIGHT_ENGINE|elif asked == HINDI_LIGHT_ENGINE/);
    const sent: Array<Record<string, unknown>> = [];
    await neural.speakPcm({ text: "hello", engine: "edge" }, deps(sent));
    expect(sent[0]).not.toHaveProperty("engine");
  });

  it("the renderer pins the engine on every local clause and keeps the owner's online voice out", () => {
    const library = read("src/lib/friday/voice-library.ts");
    expect(library).toMatch(/ttsPlanNow\(\)\.engine/);
    expect(library).toMatch(/\.\.\.\(plan\.engine \? \{ engine: plan\.engine \} : \{\}\)/);
    expect(library).toMatch(/plan\.engine !== ""/);
    expect(library).toMatch(/voice\.privacyMode === true \? \{ \.\.\.plan, cloud: false \}/);
  });

  it("the engine picks and their plans: the local picks never ask an online voice and name their engine", () => {
    expect([...TTS_ENGINE_PICKS]).toEqual(["auto", "supertonic", "sapi", "kokoro", "hindi-light"]);
    expect(sanitizeTtsEngine("kokoro")).toBe("kokoro");
    expect(sanitizeTtsEngine("hindi-light")).toBe("hindi-light");
    expect(sanitizeTtsEngine("cloud")).toBe("auto");
    expect(ttsEnginePlan("kokoro")).toEqual({ cloud: false, neural: true, engine: "kokoro" });
    expect(ttsEnginePlan("hindi-light")).toEqual({
      cloud: false,
      neural: true,
      engine: "hindi-light",
    });
    expect(ttsEnginePlan("supertonic")).toEqual({ cloud: false, neural: true });
    expect(ttsEnginePlan("sapi")).toEqual({ cloud: false, neural: false });
  });

  it("voice mode Local closes the online voice for the automatic pick too; Cloud, Hybrid and Auto keep it", () => {
    expect(ttsEnginePlan("auto", "local")).toEqual({ cloud: false, neural: true });
    for (const mode of ["auto", "cloud", "hybrid"]) {
      expect(ttsEnginePlan("auto", mode), mode).toEqual({ cloud: true, neural: true });
    }
  });

  it("the picker rows follow the picks one for one and say what is ready, without a typed list", () => {
    const rows = ttsChoices({
      localReady: true,
      systemVoices: 3,
      kokoroReady: false,
      hindiLightReady: true,
    });
    expect(rows.map((row) => row.value)).toEqual([...TTS_ENGINE_PICKS]);
    expect(rows.find((row) => row.value === "kokoro")).toMatchObject({
      installed: false,
      privacy: "on-device",
    });
    expect(rows.find((row) => row.value === "kokoro")?.label).toMatch(/not ready on this PC/);
    expect(rows.find((row) => row.value === "hindi-light")).toMatchObject({ installed: true });
    const unread = ttsChoices({ localReady: null, systemVoices: null });
    expect(unread.find((row) => row.value === "kokoro")?.installed).toBeNull();
  });
});

describe("the page: one mode toggle, live rows, every state, same tokens", () => {
  const picker = read("src/components/friday/settings/VoiceModePicker.tsx");
  const pickers = read("src/components/friday/settings/VoiceAudioPickers.tsx");

  it("has a real toggle wired to the store, with the cloud switches moved by one tested helper", () => {
    expect(picker).toContain("<SegmentedControl");
    expect(picker).toMatch(/engineMode: next/);
    expect(picker).toMatch(/cloudPrefsForMode\(/);
    expect(picker).toMatch(/ENGINE_MODE_PICKS\.map/);
  });

  it("shows loading, an error with Retry, the browser-preview state and a refresh without a timer", () => {
    expect(picker).toContain("<LoadingState");
    expect(picker).toMatch(/<ErrorState[\s\S]*onRetry=\{onRetry\}/);
    expect(picker).toMatch(/phase === "offline"/);
    expect(picker).toMatch(/Refresh status/);
    expect(`${picker}${pickers}${read("src/lib/friday/use-voice-mode-status.ts")}`).not.toMatch(
      /setInterval|setTimeout/,
    );
  });

  it("is mounted in the voice pickers and refreshes after the choice is saved", () => {
    expect(pickers).toContain("<VoiceModePicker");
    expect(pickers).toMatch(/preferences\.flush\(\)\.then\(refreshMode\)/);
    expect(pickers).toMatch(/kokoroReady/);
  });

  it("uses only the shared primitives and token classes (no new colour, size or font)", () => {
    expect(picker).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(picker).not.toMatch(/style=\{\{/);
    expect(picker).toMatch(/from "@\/components\/friday\/ui"/);
  });
});

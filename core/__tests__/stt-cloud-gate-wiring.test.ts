/**
 * Speech-to-text cloud wiring in main and preload: a missing `localOnly` reaches stt.cjs unchanged (so it fails closed),
 * and the cloud transcriber is opened only through the same cloud-voice gate as the other cloud speech
 * (consent, allowed provider, privacy mode, saved key). The OpenAI and Groq ears use the Models key and are known to
 * the gate for the ear stage only; they open only with consent, the allowed list, voice mode, privacy off, paid access,
 * the owner's paid approval and spend limit, a saved key and quota left. Anything missing keeps them closed.
 */
import fs from "node:fs";
import Module from "node:module";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const voiceCloud = req("../../electron/voice-cloud.cjs");
const { createEarUsage } = req("../../electron/voice-ear-usage.cjs");

const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const CLOUD = { id: "openai", model: "gpt-4o-transcribe", base: "https://example.test", key: "k" };

function cloudOnlyPc() {
  const upload = vi.fn(async () => ({ ok: true, text: "uploaded", engine: "cloud:openai" }));
  stt.useForTests({
    python: async () => null,
    run: async () => ({ ok: false, stdout: "", stderr: "no python" }),
    cloudEngine: () => CLOUD,
    cloudTranscribe: upload,
  });
  return { upload };
}

/** The gate exactly as main wires it: the statement is cut out of main.cjs and run against a real voice-cloud gate. */
function mainGate(
  prefs: Record<string, unknown>,
  secrets: Record<string, string>,
  paidAccess = true,
  earUsage: unknown = earLedger(),
) {
  const source = read("electron/main.cjs");
  const statement = source.match(
    /loadHooks\.afterLoad\("stt",[^\n]*\n\s*engine\.setCloudGate\([\s\S]*?\n\);\n/,
  )?.[0];
  expect(statement, "main.cjs wires stt.setCloudGate").toBeTruthy();
  const voiceCloudApi = voiceCloud.createVoiceCloud({
    fetchImpl: vi.fn(),
    getSecret: (id: string) => secrets[id] || "",
    hasModelKey: (id: string) => Boolean(secrets[`models-${id}`]),
    earUsage,
    prefs: () => prefs,
    paidUnlocked: () => paidAccess,
  });
  let wired: ((provider: string) => unknown) | null = null;
  // The wiring runs when the speech engine loads (electron/lazy-hooks.cjs): the hook is run at once with a stand-in.
  const engine = {
    setCloudGate: (gate: (provider: string, facts?: object) => unknown) => (wired = gate),
  };
  new Function("loadHooks", "voiceCloudApi", statement as string)(
    { afterLoad: (_name: string, run: (loaded: typeof engine) => void) => run(engine) },
    voiceCloudApi,
  );
  expect(typeof wired).toBe("function");
  return wired as unknown as (provider: string, facts?: object) => { ok?: boolean };
}

const earLedger = (now = () => Date.UTC(2026, 11, 16)) => createEarUsage({ now });

const OPEN_PREFS = {
  cloudVoice: {
    cloudEnabled: true,
    allowedProviders: ["openai", "groq", "sarvam", "azure-speech"],
  },
};
const ALL_KEYS = { "voice-sarvam": "s", "voice-azure-speech": "a", "models-openai": "o" };
/** Everything an OpenAI or Groq ear needs besides the key: the owner's paid approval, a spend limit and quotas. */
const PAID_OPEN_PREFS = {
  cloudVoice: {
    ...OPEN_PREFS.cloudVoice,
    paidAllowed: true,
    paidApproved: true,
    spendLimitUsd: 5,
    dailyRequests: 3,
    monthlyRequests: 30,
    monthlyAudioMinutes: 10,
  },
};
const PAID_KEYS = { ...ALL_KEYS, "models-groq": "g" };

beforeEach(() => stt.useForTests());
afterEach(() => {
  vi.restoreAllMocks();
  stt.setCloudGate(null);
  stt.useForTests();
});

describe("main passes localOnly through unchanged (V-S3)", () => {
  it("the status handler no longer turns a missing value into false", () => {
    const src = read("electron/main.cjs");
    const handler = src.match(/ipcMain\.handle\("voice:stt-status"[\s\S]*?\n\}\);/)?.[0] || "";
    expect(handler).toMatch(/localOnly: options\.localOnly,/);
    expect(handler).not.toMatch(/Boolean\(options\.localOnly\)/);
  });

  it("the preload sends a boolean as it is and a missing value as missing", () => {
    const src = read("electron/preload.cjs");
    expect(src).not.toMatch(/localOnly: Boolean\(localOnly\)/);
    const calls: unknown[][] = [];
    const exposed: Record<string, any> = {};
    const load = (Module as any)._load;
    (Module as any)._load = function (request: string, ...rest: unknown[]) {
      if (request === "electron") {
        return {
          contextBridge: {
            exposeInMainWorld: (_n: string, api: object) => Object.assign(exposed, api),
          },
          ipcRenderer: {
            invoke: (...args: unknown[]) => calls.push(args),
            on: () => {},
            removeListener: () => {},
          },
          webUtils: {},
        };
      }
      return load.call(this, request, ...rest);
    };
    try {
      const file = req.resolve("../../electron/preload.cjs");
      delete req.cache[file];
      req(file);
    } finally {
      (Module as any)._load = load;
    }
    exposed["sttStatus"](true);
    exposed["sttStatus"](true, false, true);
    exposed["sttStatus"](false, true);
    const sent = calls.map((call) => (call[1] as { localOnly?: boolean }).localOnly);
    expect(sent).toEqual([undefined, false, true]);
  });
});

describe("the cloud transcriber opens only through the cloud-voice gate", () => {
  it("transcribe with no localOnly and only an openai key makes zero network calls", async () => {
    const { upload } = cloudOnlyPc();
    const net = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    stt.setCloudGate(mainGate(OPEN_PREFS, ALL_KEYS));
    const out = await stt.transcribe({ audioBytes: new Uint8Array(64) });
    expect(out).toMatchObject({ ok: false });
    expect(upload).not.toHaveBeenCalled();
    expect(net).not.toHaveBeenCalled();
  });

  it("status never reports a cloud engine ready while the gate refuses, even with consent, a key and paid access", async () => {
    cloudOnlyPc();
    stt.setCloudGate(mainGate(OPEN_PREFS, ALL_KEYS));
    const value = await stt.status(true, { localOnly: false });
    expect(String(value.engine)).not.toMatch(/^cloud:/);
    expect(value.ready).not.toBe(true);
  });

  it("an explicit cloud request is refused for openai and groq while the paid approval and quotas are not set", async () => {
    const { upload } = cloudOnlyPc();
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "rmSync").mockImplementation(() => undefined);
    stt.setCloudGate(mainGate(OPEN_PREFS, ALL_KEYS));
    const out = await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });
    expect(out).toMatchObject({ ok: false });
    expect(upload).not.toHaveBeenCalled();
  });

  it("the wired gate answers only ok:true or ok:false and never carries the key", () => {
    const gate = mainGate(OPEN_PREFS, ALL_KEYS);
    for (const provider of ["sarvam", "azure-speech"]) {
      const answer = gate(provider);
      expect(answer.ok).toBe(true);
      expect(JSON.stringify(answer)).not.toMatch(/"(key|cloud)"/);
    }
    for (const provider of ["openai", "groq", "", "nope"]) expect(gate(provider).ok).toBe(false);
  });

  it("openai and groq ears open through the Models key only with every condition met, and never as a speaker", async () => {
    const gate = mainGate(PAID_OPEN_PREFS, PAID_KEYS);
    expect(gate("openai", { audioMinutes: 0.1 }).ok).toBe(true);
    expect(gate("groq").ok).toBe(true);
    const api = voiceCloud.createVoiceCloud({
      fetchImpl: vi.fn(),
      getSecret: () => "k",
      hasModelKey: () => true,
      earUsage: earLedger(),
      prefs: () => PAID_OPEN_PREFS,
      paidUnlocked: () => true,
    });
    for (const provider of ["openai", "groq"]) {
      expect(api.gate(provider, "speaker")).toMatchObject({ ok: false });
      expect(api.gate(provider, "ear").key).toBeUndefined();
      const spoken = await api.speak(provider, { text: "hello", language: "en-IN" });
      expect(spoken.ok).toBe(false);
    }
  });

  it("each missing condition keeps an openai ear closed and says why", () => {
    const refuse = (prefs: Record<string, unknown>, keys: Record<string, string>, paid = true) =>
      (
        voiceCloud.createVoiceCloud({
          fetchImpl: vi.fn(),
          getSecret: () => "",
          hasModelKey: (id: string) => Boolean(keys[`models-${id}`]),
          earUsage: earLedger(),
          prefs: () => prefs,
          paidUnlocked: () => paid,
        }) as { gate: (p: string, s: string) => { ok: boolean; error?: string } }
      ).gate("openai", "ear");
    const cloud = PAID_OPEN_PREFS.cloudVoice;
    expect(refuse(PAID_OPEN_PREFS, PAID_KEYS, false).error).toMatch(/paid access is off/);
    expect(refuse({ cloudVoice: { ...cloud, paidApproved: false } }, PAID_KEYS).error).toMatch(
      /paid use is not approved/,
    );
    expect(refuse({ cloudVoice: { ...cloud, spendLimitUsd: 0 } }, PAID_KEYS).error).toMatch(
      /paid use is not approved/,
    );
    expect(refuse(PAID_OPEN_PREFS, {}).error).toMatch(/no key is saved/);
    expect(refuse({ cloudVoice: { ...cloud, dailyRequests: 0 } }, PAID_KEYS).error).toMatch(
      /daily quota/,
    );
    expect(refuse({ cloudVoice: { ...cloud, monthlyRequests: 0 } }, PAID_KEYS).error).toMatch(
      /monthly quota/,
    );
    expect(refuse({ cloudVoice: { ...cloud, monthlyAudioMinutes: 0 } }, PAID_KEYS).error).toMatch(
      /audio minutes/,
    );
    expect(refuse({ ...PAID_OPEN_PREFS, earMode: "local" }, PAID_KEYS).error).toMatch(/Local/);
    expect(refuse({ ...PAID_OPEN_PREFS, privacyMode: true }, PAID_KEYS).error).toMatch(
      /Keep speech on this PC/,
    );
    expect(
      refuse({ cloudVoice: { ...cloud, allowedProviders: ["groq"] } }, PAID_KEYS).error,
    ).toMatch(/allowed list/);
  });

  it("the main-process count closes the lane when a quota is used up, and a restart keeps the count", () => {
    let stored: Record<string, unknown> = {};
    const day = () => Date.UTC(2026, 11, 16);
    const make = () =>
      createEarUsage({
        now: day,
        load: () => stored,
        save: (rows: Record<string, unknown>) => {
          stored = rows;
        },
      });
    const first = make();
    const gate = (usage: unknown) =>
      mainGate(PAID_OPEN_PREFS, PAID_KEYS, true, usage)("openai", { audioMinutes: 1 });
    for (let i = 0; i < 3; i += 1) {
      expect(gate(first).ok).toBe(true);
      first.record("openai", 1);
    }
    expect(gate(first).ok).toBe(false);
    expect(gate(make()).ok).toBe(false);
    // The next day the daily count starts again; the month's audio minutes (3 of 10) still stand.
    expect(
      mainGate(
        PAID_OPEN_PREFS,
        PAID_KEYS,
        true,
        createEarUsage({ now: () => day() + 86_400_000, load: () => stored }),
      )("openai").ok,
    ).toBe(true);
    // With no counter wired at all the ear stays closed.
    expect(mainGate(PAID_OPEN_PREFS, PAID_KEYS, true, null)("openai").ok).toBe(false);
  });

  it("with paid access off, the gate refuses Sarvam (a signup credit is not a free allowance) and keeps Azure", () => {
    const gate = mainGate(OPEN_PREFS, ALL_KEYS, false);
    expect(gate("sarvam").ok).toBe(false);
    expect(gate("azure-speech").ok).toBe(true);
  });

  it("privacy mode, a missing consent and a missing key close the gate for every provider", () => {
    for (const provider of ["sarvam", "azure-speech", "openai", "groq"]) {
      expect(mainGate({ ...OPEN_PREFS, privacyMode: true }, ALL_KEYS)(provider).ok).toBe(false);
      expect(mainGate({ cloudVoice: { cloudEnabled: false } }, ALL_KEYS)(provider).ok).toBe(false);
      expect(mainGate(OPEN_PREFS, {})(provider).ok).toBe(false);
    }
  });

  it("with a gate that says yes and localOnly:false, a cloud call is allowed", async () => {
    const { upload } = cloudOnlyPc();
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "rmSync").mockImplementation(() => undefined);
    stt.setCloudGate(() => ({ ok: true }));
    const out = await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });
    expect(out).toMatchObject({ ok: true, text: "uploaded" });
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

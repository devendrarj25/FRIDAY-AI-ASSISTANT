/**
 * Settings > Voice tells the truth about the cloud ears. A lane is Ready only when the gate the speech engine itself
 * asks says yes (consent, allowed list, mode, privacy, paid access, the owner's paid approval and spend limit, the
 * Models key, quota left), the page says which paid lanes wait for paid access, and a lane that failed shows its
 * cooldown. A Models key never reaches the renderer. No network, no Windows (unverified on a real account).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const voiceCloud = req("../../electron/voice-cloud.cjs");
const modeCjs = req("../../electron/voice-mode.cjs");
const { createEarUsage } = req("../../electron/voice-ear-usage.cjs");

const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const CLOUD = {
  cloudEnabled: true,
  allowedProviders: ["openai", "groq", "sarvam", "azure-speech"],
  paidAllowed: true,
  paidApproved: true,
  spendLimitUsd: 5,
  dailyRequests: 10,
  monthlyRequests: 100,
  monthlyAudioMinutes: 30,
};

function build(
  voicePrefs: Record<string, unknown>,
  { paid = true, keys = ["openai", "groq"], health = {} as Record<string, unknown> } = {},
) {
  const prefs = { earMode: "cloud", ...voicePrefs };
  const cloud = voiceCloud.createVoiceCloud({
    fetchImpl: vi.fn(),
    getSecret: () => "",
    hasModelKey: (id: string) => keys.includes(id),
    earUsage: createEarUsage({ now: () => Date.UTC(2026, 11, 16) }),
    prefs: () => prefs,
    paidUnlocked: () => paid,
  });
  const mode = modeCjs.createVoiceMode({
    prefs: () => prefs,
    paidUnlocked: () => paid,
    costsMoney: (id: string) => voiceCloud.PAID_PROVIDERS.has(id),
    hasCloudKey: (id: string) => keys.includes(id),
    realGate: (id: string, stage: string) => cloud.gate(id, stage),
    laneHealth: () => health,
    localState: async () => ({}),
  });
  return { cloud, mode };
}

type Lane = { id: string; stage: string; state: string; why: string; health?: unknown };
const earLane = (status: { lanes: Lane[] }, id: string) =>
  status.lanes.find((lane) => lane.id === id && lane.stage === "ear");

describe("the status asks the real gate", () => {
  it("OpenAI and Groq ears are Ready exactly when the gate lets an upload through", async () => {
    const { cloud, mode } = build({ cloudVoice: CLOUD });
    const status = await mode.status();
    for (const id of ["openai", "groq"]) {
      expect(cloud.gate(id, "ear").ok).toBe(true);
      expect(earLane(status, id)).toMatchObject({ state: "ready", why: "" });
    }
  });

  it("a lane the gate refuses is never Ready, and the page carries the gate's own reason", async () => {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ["no paid approval", { cloudVoice: { ...CLOUD, paidApproved: false } }, /not approved/],
      ["no quota set", { cloudVoice: { ...CLOUD, dailyRequests: 0 } }, /daily quota/],
      ["not allowed", { cloudVoice: { ...CLOUD, allowedProviders: ["sarvam"] } }, /allowed list/],
    ];
    for (const [name, prefs, why] of cases) {
      const { cloud, mode } = build(prefs);
      const row = earLane(await mode.status(), "openai");
      expect(cloud.gate("openai", "ear").ok, name).toBe(false);
      expect(row?.state, name).toBe("blocked");
      expect(row?.why, name).toMatch(why);
    }
  });

  it("with no key saved the lane is blocked and says so", async () => {
    const { mode } = build({ cloudVoice: CLOUD }, { keys: [] });
    expect(earLane(await mode.status(), "openai")).toMatchObject({
      state: "blocked",
      why: expect.stringMatching(/no key/),
    });
  });

  it("Local mode and privacy mode block every cloud lane with their reason", async () => {
    for (const prefs of [{ earMode: "local" }, { privacyMode: true }]) {
      const status = await build({ cloudVoice: CLOUD, ...prefs }).mode.status();
      expect(status.lanes.every((lane: Lane) => lane.state === "blocked")).toBe(true);
    }
  });

  it("the speaker stage never lists OpenAI or Groq, and the gate refuses them as a speaker", async () => {
    const { cloud, mode } = build({ cloudVoice: CLOUD });
    const status = await mode.status();
    expect(
      status.lanes.filter((lane: Lane) => lane.stage === "speaker").map((l: Lane) => l.id),
    ).not.toEqual(expect.arrayContaining(["openai"]));
    expect(cloud.gate("openai", "speaker").ok).toBe(false);
    expect(cloud.gate("groq", "speaker").ok).toBe(false);
  });
});

describe("paid lanes that wait, and lanes that failed", () => {
  it("with paid access off the keyed paid ears are listed as waiting, never opened", async () => {
    const { cloud, mode } = build({ cloudVoice: CLOUD }, { paid: false });
    const status = await mode.status();
    expect(status.waitingPaid.ear).toEqual(expect.arrayContaining(["openai", "groq"]));
    expect(status.waitingPaid.speaker).toEqual([]);
    expect(earLane(status, "openai")).toBeUndefined();
    expect(cloud.gate("openai", "ear")).toMatchObject({ ok: false });
    expect(status.paidAccess).toBe(false);
  });

  it("a paid lane with no key is not reported as waiting (nothing to wait with)", async () => {
    const status = await build({ cloudVoice: CLOUD }, { paid: false, keys: [] }).mode.status();
    expect(status.waitingPaid.ear).toEqual([]);
  });

  it("a cooling ear shows its cooldown beside the lane", async () => {
    const health = { openai: { state: "cooling", retryInS: 42, lastError: "the key was refused" } };
    const status = await build({ cloudVoice: CLOUD }, { health }).mode.status();
    expect(earLane(status, "openai")?.health).toEqual(health.openai);
    expect(earLane(status, "groq")?.health).toBeUndefined();
  });

  it("a status that cannot read the real gate or the health blocks the lane or shows none, and never throws", async () => {
    const mode = modeCjs.createVoiceMode({
      prefs: () => ({ earMode: "cloud", cloudVoice: CLOUD }),
      paidUnlocked: () => true,
      costsMoney: () => true,
      hasCloudKey: () => true,
      realGate: () => {
        throw new Error("boom");
      },
      laneHealth: () => {
        throw new Error("boom");
      },
    });
    const status = await mode.status();
    expect(earLane(status, "openai")).toMatchObject({ state: "blocked" });
    expect(earLane(status, "openai")?.health).toBeUndefined();
  });
});

describe("main wires the honest gate and the key stays in the main process", () => {
  const main = read("electron/main.cjs");

  it("the mode status asks the same gate the speech engine does, and the ear health", () => {
    expect(main).toMatch(
      /realGate: \(id, stage\) => voiceCloudApi\.gate\(String\(id \|\| ""\), stage\)/,
    );
    expect(main).toMatch(
      /laneHealth: \(\) => \(loadHooks\.isLoaded\("stt"\) \? stt\.cloudEarLanes\(\) : \{\}\)/,
    );
  });

  it("the Models key is read in the main process only, by the same store the engine reads", () => {
    expect(main).toMatch(/hasModelKey: \(id\) => Boolean\(modelsApi\.readKeys\(keyStoreRoot\(\)\)/);
    const gateAnswer =
      main.match(/engine\.setCloudGate\(\(provider, facts\) => \{[\s\S]*?\n {2}\}\),/)?.[0] ?? "";
    expect(gateAnswer).toMatch(/ok: answer\.ok === true/);
    expect(gateAnswer).not.toMatch(/answer\.key/);
  });

  it("the save-key channel stays Sarvam and Azure only: OpenAI, Groq, OpenRouter and the Gemini speaker keep one credential store, in Models", () => {
    expect(Object.keys(voiceCloud.SECRET_IDS)).toEqual(["sarvam", "azure-speech"]);
    expect([...voiceCloud.MODEL_KEY_EARS]).toEqual(["openai", "groq", "openrouter"]);
    expect([...voiceCloud.MODEL_KEY_SPEAKERS]).toEqual(["gemini"]);
    for (const id of [...voiceCloud.MODEL_KEY_EARS, ...voiceCloud.MODEL_KEY_SPEAKERS])
      expect(voiceCloud.SECRET_IDS[id], id).toBeUndefined();
  });

  it("the speech engine is told when this PC is offline and counts each upload", () => {
    expect(main).toMatch(/offline: \(\) => netStatus\.isOffline\(\)/);
    expect(main).toMatch(
      /record: \(provider, minutes\) => earUsage\.record\(String\(provider \|\| ""\), minutes\)/,
    );
  });
});

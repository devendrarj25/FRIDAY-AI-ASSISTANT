/**
 * One press for where FRIDAY hears, thinks and speaks. The mode is read from the three stored parts, a cloud choice opens
 * every gate it needs in one write and only with his yes, paid access is never opened by it, and what was opened is
 * enough: the repository's own router then lets the Live lane, the Gemini ear and the Gemini voice through.
 */
import { describe, expect, it } from "vitest";
import {
  applyVoiceSetup,
  cloudEarFor,
  cloudSpeakerFor,
  CLOUD_CONSENT,
  liveFitsMode,
  pickCloudRoad,
  STARTER_LIMITS,
  voiceModeOf,
  type CloudFacts,
  type VoiceSetupPrefs,
} from "../../src/lib/friday/voice-engine/voice-setup";
import {
  DEFAULT_VOICE_CLOUD_PREFS,
  toRouterSettings,
} from "../../src/lib/friday/voice-engine/voice-cloud-settings";
import { routeVoice, UsageLedger } from "../../src/lib/friday/voice-engine/voice-provider-router";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";

const FRESH: VoiceSetupPrefs = {
  earMode: "auto",
  speakerMode: "auto",
  stageModes: { brain: "auto" },
  cloudVoice: { ...DEFAULT_VOICE_CLOUD_PREFS },
  liveConversation: false,
  privacyMode: false,
};
const FACTS: CloudFacts = { keys: { gemini: true }, online: true, billingAllowsPaid: false };
const after = (voice: VoiceSetupPrefs, choice: Parameters<typeof applyVoiceSetup>[1]) => {
  const out = applyVoiceSetup(voice, choice, { consent: true });
  if (!out.ok) throw new Error("refused");
  return { ...voice, ...out.patch } as VoiceSetupPrefs;
};
const live = (voice: VoiceSetupPrefs) =>
  routeVoice(
    {
      need: "realtime-audio",
      needInterruption: true,
      sensitive: false,
      privacyMode: false,
      billingAllowsPaid: false,
      online: true,
    },
    toRouterSettings(
      { ...DEFAULT_VOICE_CLOUD_PREFS, ...voice.cloudVoice },
      { gemini: true },
      "cloud",
    ),
    new UsageLedger(),
  );

describe("the one word for three parts", () => {
  it("is the mode all three share, else Custom; a fresh install is Auto", () => {
    expect(voiceModeOf(DEFAULT_PREFERENCES.voice)).toBe("auto");
    expect(
      voiceModeOf({ earMode: "cloud", speakerMode: "cloud", stageModes: { brain: "cloud" } }),
    ).toBe("cloud");
    expect(
      voiceModeOf({ earMode: "local", speakerMode: "local", stageModes: { brain: "cloud" } }),
    ).toBe("custom");
    // An install that only has the older single word reads it for hearing and speaking.
    expect(voiceModeOf({ engineMode: "local", stageModes: { brain: "local" } })).toBe("local");
  });

  it("Live talk fits Cloud and Auto, never a mode with a part on this PC", () => {
    for (const [mode, fits] of [
      ["auto", true],
      ["cloud", true],
      ["local", false],
      ["hybrid", false],
    ] as const)
      expect(liveFitsMode(after(FRESH, { mode })), mode).toBe(fits);
    expect(liveFitsMode(after(FRESH, { mode: "custom", parts: { ear: "local" } }))).toBe(false);
  });
});

describe("applyVoiceSetup", () => {
  it("changes nothing without his yes, and says what the yes is for", () => {
    for (const choice of [{ mode: "cloud" }, { mode: "hybrid" }, { live: true }] as const) {
      const out = applyVoiceSetup(FRESH, choice);
      expect(out).toEqual({ ok: false, ask: CLOUD_CONSENT });
    }
    expect(CLOUD_CONSENT.line).toMatch(/Google/);
    expect(CLOUD_CONSENT.line).toMatch(/improve its products/);
    // Going back to this PC needs no yes.
    expect(applyVoiceSetup(FRESH, { mode: "local" }).ok).toBe(true);
  });

  it("before: the switch alone was refused; after one yes the router lets the Live lane through", () => {
    expect(live({ ...FRESH, liveConversation: true })).toMatchObject({
      active: "none",
      reason: "cloud AI is switched off",
    });
    const cloud = after(FRESH, { mode: "cloud" });
    expect(cloud.liveConversation).toBe(true);
    expect(live(cloud)).toMatchObject({ active: "cloud", provider: { id: "gemini" } });
    expect(live(after(FRESH, { live: true }))).toMatchObject({ active: "cloud" });
  });

  it("opens cloud voice, the free provider and first limits, and never anything that costs money", () => {
    const { cloudVoice } = after(FRESH, { mode: "cloud" });
    expect(cloudVoice).toEqual({
      ...DEFAULT_VOICE_CLOUD_PREFS,
      cloudEnabled: true,
      allowedProviders: ["gemini"],
      ...STARTER_LIMITS,
    });
    expect(cloudVoice).toMatchObject({ paidAllowed: false, paidApproved: false, spendLimitUsd: 0 });
  });

  it("keeps the limits, providers and paid choices he set", () => {
    const mine: VoiceSetupPrefs = {
      ...FRESH,
      cloudVoice: {
        ...DEFAULT_VOICE_CLOUD_PREFS,
        allowedProviders: ["sarvam"],
        dailyRequests: 7,
        paidAllowed: true,
        paidApproved: true,
        spendLimitUsd: 3,
      },
    };
    const out = after(mine, { mode: "cloud" }).cloudVoice!;
    expect(out.dailyRequests).toBe(7);
    expect(out.monthlyRequests).toBe(STARTER_LIMITS.monthlyRequests);
    expect(out.allowedProviders).toEqual(["sarvam", "gemini"]);
    expect(out).toMatchObject({ paidAllowed: true, paidApproved: true, spendLimitUsd: 3 });
    // A part he already has served by his own key and approval brings no other provider in.
    const custom = applyVoiceSetup(
      mine,
      { mode: "custom", parts: { ear: "cloud" } },
      { consent: true, keys: { sarvam: true } },
    );
    expect(custom.ok && custom.patch.cloudVoice?.allowedProviders).toEqual(["sarvam"]);
  });

  it("Custom changes only the part he names; leaving Cloud ends Live talk; the brain alone asks nothing", () => {
    const cloud = after(FRESH, { mode: "cloud" });
    const custom = after(cloud, { mode: "custom", parts: { speaker: "local" } });
    expect(custom).toMatchObject({
      earMode: "cloud",
      speakerMode: "local",
      stageModes: { brain: "cloud" },
      liveConversation: false,
    });
    const brain = applyVoiceSetup(FRESH, { mode: "custom", parts: { brain: "cloud" } });
    expect(brain).toEqual({ ok: true, patch: { stageModes: { brain: "cloud" } } });
    expect(after(cloud, { mode: "local" })).toMatchObject({ liveConversation: false });
  });

  it("a part that goes out already asks nothing again when another part changes or comes home", () => {
    const first = after(FRESH, { mode: "custom", parts: { ear: "cloud" } });
    const home = applyVoiceSetup(first, { mode: "custom", parts: { speaker: "local" } });
    expect(home).toMatchObject({ ok: true, patch: { speakerMode: "local" } });
    // Nothing he set is touched by it.
    expect(home.ok && home.patch.cloudVoice).toBeFalsy();
    // Her words begin to leave with this one: asked.
    expect(applyVoiceSetup(first, { mode: "custom", parts: { speaker: "cloud" } }).ok).toBe(false);
    // Cloud voice switched off since: turning it on again is asked too.
    const off = { ...first, cloudVoice: { ...first.cloudVoice, cloudEnabled: false } };
    expect(applyVoiceSetup(off, { mode: "custom", parts: { ear: "cloud" } }).ok).toBe(false);
  });

  it("does not turn privacy mode off, and Live asked for from Custom means Cloud", () => {
    const priv = applyVoiceSetup(
      { ...FRESH, privacyMode: true },
      { mode: "cloud" },
      { consent: true },
    );
    expect(priv.ok && "privacyMode" in priv.patch).toBe(false);
    expect(voiceModeOf(after(after(FRESH, { mode: "local" }), { live: true }))).toBe("cloud");
  });
});

describe("the chain: ear, brain and voice each by itself", () => {
  it("Cloud with only a free Gemini key hears and speaks with Gemini", () => {
    const cloud = after(FRESH, { mode: "cloud" });
    expect(cloudEarFor(cloud, FACTS)).toEqual({ provider: "gemini", authority: true, why: "" });
    expect(cloudSpeakerFor(cloud, FACTS)).toEqual({ provider: "gemini", why: "" });
    expect(pickCloudRoad(cloud, { ...FACTS, liveReady: false })).toMatchObject({
      road: "chain",
      parts: {
        ear: { where: "cloud", provider: "gemini" },
        speaker: { where: "cloud", provider: "gemini" },
      },
    });
    expect(pickCloudRoad(cloud, { ...FACTS, liveReady: true }).road).toBe("live");
  });

  it("a part with no lane falls to this PC by itself, with the reason", () => {
    const cloud = after(FRESH, { mode: "cloud" });
    const road = pickCloudRoad(cloud, { ...FACTS, keys: {}, liveReady: false });
    expect(road.parts.ear).toEqual({ where: "pc", provider: "", why: "no key saved" });
    expect(road.parts.speaker.why).toBe("no key saved");
    expect(cloudEarFor(cloud, { ...FACTS, online: false })).toMatchObject({
      provider: "",
      why: "no network",
    });
    expect(cloudSpeakerFor({ ...cloud, privacyMode: true }, FACTS).provider).toBe("");
  });

  it("a paid voice waits for paid access, and Auto, Hybrid and Local bring no cloud voice of their own", () => {
    const cloud = after(FRESH, { mode: "cloud" });
    const sarvam = {
      ...cloud,
      cloudVoice: { ...cloud.cloudVoice, allowedProviders: ["sarvam"] },
    } as VoiceSetupPrefs;
    const keys = { sarvam: true };
    expect(cloudSpeakerFor(sarvam, { ...FACTS, keys }).provider).toBe("");
    const paid = {
      ...sarvam,
      cloudVoice: { ...sarvam.cloudVoice, paidAllowed: true, paidApproved: true, spendLimitUsd: 2 },
    } as VoiceSetupPrefs;
    expect(cloudSpeakerFor(paid, { ...FACTS, keys, billingAllowsPaid: true }).provider).toBe(
      "sarvam",
    );
    for (const mode of ["auto", "hybrid", "local"] as const) {
      const other = { ...cloud, speakerMode: mode, earMode: mode };
      expect(cloudSpeakerFor(other, FACTS).provider, mode).toBe("");
      expect(cloudEarFor(other, FACTS).provider, mode).toBe("");
    }
  });
});

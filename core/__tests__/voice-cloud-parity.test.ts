/**
 * The online ears and voices have one id vocabulary: the main process lane table (`CLOUD_LANES`), the ear uploader
 * (`CLOUD_STT`), the key and billing lists of voice-cloud.cjs, the provider router and the registry's lane rows. This
 * test reads the CommonJS files as data and fails on drift, so the registry can say which online ears and voices exist
 * and the "what would be used right now" preview never names a lane the main process refuses. No key, no network.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import {
  cloudLanes,
  laneBacksNeed,
  laneConnected,
  voiceEngineById,
} from "../../src/lib/friday/voice-engine/voice-engine-registry";
import {
  PROVIDERS,
  routeVoice,
  UsageLedger,
  DEFAULT_CLOUD_SETTINGS,
} from "../../src/lib/friday/voice-engine/voice-provider-router";
import { cloudTtsInfos } from "../../src/lib/friday/voice-engine/tts-provider";

const req = createRequire(import.meta.url);
const mode = req("../../electron/voice-mode.cjs") as {
  CLOUD_LANES: readonly { id: string; stage: "ear" | "speaker"; connected: boolean }[];
};
const cloud = req("../../electron/voice-cloud.cjs") as {
  SECRET_IDS: Record<string, string>;
  MODEL_KEY_EARS: Set<string>;
  MODEL_KEY_SPEAKERS: Set<string>;
  PAID_PROVIDERS: Set<string>;
};
const earSafety = req("../../electron/stt-cloud-ear.cjs") as {
  CLOUD_EAR_LANES: readonly { id: string; model: string }[];
};
const ROOT = path.resolve(__dirname, "..", "..");

/** The ids of `const CLOUD_STT = [ { id: "openai", ... }, ... ]` in electron/stt.cjs. */
function cloudSttIds(): string[] {
  const source = fs.readFileSync(path.join(ROOT, "electron/stt.cjs"), "utf8");
  const match = /const CLOUD_STT = \[([\s\S]*?)\n\];/.exec(source);
  expect(match, "CLOUD_STT is an array literal").toBeTruthy();
  return [...match![1]!.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]!);
}

const key = (lane: { id: string; stage: string; connected: boolean }) =>
  `${lane.id}/${lane.stage}/${lane.connected}`;

describe("the registry's lane rows are the main process lane table", () => {
  it("lists the same lanes with the same stage and the same connected flag", () => {
    const registry = cloudLanes().map((row) => key(row.lane!));
    expect(registry.sort()).toEqual(mode.CLOUD_LANES.map(key).sort());
  });

  it("every lane row is a hosted engine with a status that is not 'candidate' for a lane that runs", () => {
    for (const row of cloudLanes()) {
      expect(row.runtime, row.id).toBe("cloud");
      expect(row.status, row.id).toBe("cloud-lane");
      expect(row.role, row.id).toBe(row.lane!.stage === "ear" ? "stt" : "tts");
      if (row.lane!.connected) expect(row.wrapper, row.id).toBeTruthy();
      expect(
        PROVIDERS.some((p) => p.id === row.lane!.id && p.kind === "cloud"),
        row.id,
      ).toBe(true);
    }
    expect(voiceEngineById.get("sarvam-codemix-stt")!.status).toBe("cloud-lane");
  });

  it("the ears that upload a clip with the Models-store key are the connected OpenAI, Groq and OpenRouter ear lanes", () => {
    const ids = cloudSttIds();
    expect(ids).toEqual(["openai", "groq", "openrouter"]);
    // The uploader's literal and the cloud ear's own lane table name the same ears, in the same order.
    expect(earSafety.CLOUD_EAR_LANES.map((lane) => lane.id)).toEqual(ids);
    expect([...cloud.MODEL_KEY_EARS].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(laneConnected(id, "ear"), id).toBe(true);
  });

  it("the providers with their own saved key, and the Models-key speakers, are the connected speaker lanes", () => {
    expect([...Object.keys(cloud.SECRET_IDS), ...cloud.MODEL_KEY_SPEAKERS].sort()).toEqual(
      cloudLanes()
        .filter((row) => row.lane!.stage === "speaker" && row.lane!.connected)
        .map((row) => row.lane!.id)
        .sort(),
    );
  });

  it("every lane the registry lists but the main process does not connect is paid by default (never offered free)", () => {
    for (const row of cloudLanes().filter((r) => !r.lane!.connected)) {
      expect(
        cloud.PAID_PROVIDERS.has(row.lane!.id) || row.lane!.id === "azure-speech",
        row.id,
      ).toBe(true);
    }
  });
});

describe("the preview and the ranking never name a lane the main process refuses", () => {
  it("OpenAI hears but does not speak; Gemini hears and speaks; OpenRouter only hears; Azure speaks but has no ear here", () => {
    expect(laneBacksNeed("openai", "stt")).toBe(true);
    expect(laneBacksNeed("openai", "tts")).toBe(false);
    expect(laneBacksNeed("gemini", "stt")).toBe(true);
    expect(laneBacksNeed("gemini", "tts")).toBe(true);
    expect(laneBacksNeed("openrouter", "stt")).toBe(true);
    expect(laneBacksNeed("openrouter", "tts")).toBe(false);
    expect(laneBacksNeed("azure-speech", "stt")).toBe(false);
    expect(laneBacksNeed("azure-speech", "tts")).toBe(true);
    expect(laneBacksNeed("sarvam", "stt")).toBe(true);
    expect(laneBacksNeed("sarvam", "tts")).toBe(true);
    expect(laneBacksNeed("groq", "stt")).toBe(true);
    // A need that is not a lane stage (text, realtime) is never filtered here.
    expect(laneBacksNeed("gemini", "realtime-audio")).toBe(true);
  });

  it("routeVoice with the lane table refuses OpenAI as a speaker and Azure as an ear, with a reason", () => {
    const settings = {
      ...DEFAULT_CLOUD_SETTINGS,
      cloudEnabled: true,
      allowedProviders: ["openai", "gemini"],
      keyPresent: { openai: true, gemini: true },
      paidAllowed: true,
      paidApproved: true,
      spendLimitUsd: 5,
      dailyRequests: 10,
      monthlyRequests: 100,
      monthlyAudioMinutes: 100,
    };
    const request = { sensitive: false, privacyMode: false, billingAllowsPaid: true, online: true };
    const tts = routeVoice(
      { ...request, need: "tts", lanes: laneBacksNeed },
      settings,
      new UsageLedger(),
    );
    expect(tts.provider?.id).not.toBe("openai");
    expect(tts.refused.find((r) => r.id === "openai")?.why).toMatch(/no connection is built/);
    const azure = routeVoice(
      { ...request, need: "stt", lanes: laneBacksNeed },
      {
        ...settings,
        allowedProviders: ["azure-speech"],
        keyPresent: { ...settings.keyPresent, "azure-speech": true },
      },
      new UsageLedger(),
    );
    expect(azure.active).toBe("local");
    expect(azure.refused.find((r) => r.id === "azure-speech")?.why).toMatch(
      /no connection is built/,
    );
    const gemini = routeVoice(
      { ...request, need: "stt", lanes: laneBacksNeed, billingAllowsPaid: false },
      { ...settings, allowedProviders: ["gemini"], paidAllowed: false },
      new UsageLedger(),
    );
    expect(gemini.provider?.id).toBe("gemini");
    const stt = routeVoice(
      { ...request, need: "stt", lanes: laneBacksNeed },
      settings,
      new UsageLedger(),
    );
    expect(stt.provider?.id).toBe("openai");
    // Without the lane table the router keeps its older answer (the table is the provider's own capability list).
    const plain = routeVoice({ ...request, need: "stt" }, settings, new UsageLedger());
    expect(plain.provider).toBeTruthy();
  });

  it("the cloud voice ranking holds only the speaker lanes", () => {
    const ids = cloudTtsInfos().map((info) => info.id);
    expect(ids.sort()).toEqual(["azure-speech", "gemini", "sarvam"]);
  });
});

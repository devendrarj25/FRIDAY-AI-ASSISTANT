/**
 * The OpenRouter cloud ear: an OpenAI-compatible /api/v1/audio/transcriptions with its own transcription model list.
 * The lane is paid-gated (OpenRouter bills every audio model per use), keeps its key in the Models store, and its
 * model is read from the provider's own list at run time. Groq prefers its turbo Whisper. No network.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const ear = req("../../electron/stt-cloud-ear.cjs");
const voiceCloud = req("../../electron/voice-cloud.cjs");
const mode = req("../../electron/voice-mode.cjs");

describe("the OpenRouter ear lane", () => {
  it("is the third Models-key ear, with its own list address and a default replaced by the list", () => {
    expect(ear.CLOUD_EAR_LANES.map((lane: { id: string }) => lane.id)).toEqual([
      "openai",
      "groq",
      "openrouter",
    ]);
    expect(ear.earModelListUrl("openrouter", "https://openrouter.ai/api/v1/models")).toBe(
      "https://openrouter.ai/api/v1/audio/transcriptions/models",
    );
    expect(ear.earModelListUrl("groq", "https://api.groq.com/openai/v1/models")).toBe(
      "https://api.groq.com/openai/v1/models",
    );
    expect(voiceCloud.MODEL_KEY_EARS.has("openrouter")).toBe(true);
    expect(voiceCloud.SECRET_IDS.openrouter).toBeUndefined();
    expect(
      mode.CLOUD_LANES.find((lane: { id: string; stage: string }) => lane.id === "openrouter"),
    ).toMatchObject({ stage: "ear", connected: true });
  });

  it("is paid-gated: refused while paid access is off, and needs approval, a key and a quota counter", () => {
    expect(voiceCloud.PAID_PROVIDERS.has("openrouter")).toBe(true);
    const prefs = {
      cloudVoice: { cloudEnabled: true, allowedProviders: ["openrouter"] },
    };
    const make = (paid: boolean, extra: Record<string, unknown> = {}, keyed = true) =>
      voiceCloud.createVoiceCloud({
        getSecret: () => "",
        prefs: () => ({ ...prefs, cloudVoice: { ...prefs.cloudVoice, ...extra } }),
        paidUnlocked: () => paid,
        hasModelKey: () => keyed,
        earUsage: { refusal: () => null },
      });
    expect(make(false).gate("openrouter", "ear").ok).toBe(false);
    expect(make(true).gate("openrouter", "ear").error).toMatch(/paid use is not approved/);
    const approved = { paidAllowed: true, paidApproved: true, spendLimitUsd: 2 };
    expect(make(true, approved, false).gate("openrouter", "ear").error).toMatch(/no key/);
    expect(make(true, approved).gate("openrouter", "ear")).toMatchObject({ ok: true });
    // The Models key is never returned by the ear gate.
    expect(make(true, approved).gate("openrouter", "ear").key).toBeUndefined();
    // OpenRouter has no speaker here.
    expect(make(true, approved).gate("openrouter", "speaker").ok).toBe(false);
    // Privacy mode and voice mode Local close it whatever else is on.
    const privacy = voiceCloud.createVoiceCloud({
      getSecret: () => "",
      prefs: () => ({ ...prefs, privacyMode: true }),
      paidUnlocked: () => true,
      hasModelKey: () => true,
      earUsage: { refusal: () => null },
    });
    expect(privacy.gate("openrouter", "ear").ok).toBe(false);
  });

  it("picks a transcription model from its list, never a realtime or live one, newest first", () => {
    const rows = [
      { id: "openai/gpt-4o-realtime-preview", created: 900 },
      { id: "google/gemini-live-1", created: 950 },
      { id: "openai/whisper-1", created: 100 },
      { id: "openai/gpt-4o-transcribe", created: 500 },
      { id: "mistralai/voxtral-small", created: 700 },
    ];
    expect(ear.pickTranscribeModel("openrouter", rows)).toBe("openai/gpt-4o-transcribe");
    expect(ear.pickTranscribeModel("openrouter", rows, ["openai/gpt-4o-transcribe"])).toBe(
      "openai/whisper-1",
    );
    expect(ear.pickTranscribeModel("openrouter", [{ id: "openai/gpt-4o-realtime" }])).toBeNull();
  });

  it("reads a model list under data, models or as a bare array", () => {
    expect(ear.listRows({ data: [{ id: "a" }] })).toEqual([{ id: "a" }]);
    expect(ear.listRows({ models: [{ id: "b" }] })).toEqual([{ id: "b" }]);
    expect(ear.listRows([{ id: "c" }])).toEqual([{ id: "c" }]);
    expect(ear.listRows({ nothing: true })).toBeNull();
  });
});

describe("Groq prefers the turbo Whisper", () => {
  it("defaults to whisper-large-v3-turbo and ranks turbo before the full model", () => {
    expect(ear.CLOUD_EAR_LANES.find((lane: { id: string }) => lane.id === "groq").model).toBe(
      "whisper-large-v3-turbo",
    );
    expect(
      ear.pickTranscribeModel("groq", [
        { id: "whisper-large-v3", created: 200 },
        { id: "whisper-large-v3-turbo", created: 100 },
        { id: "distil-whisper-large-v3-en", created: 300 },
      ]),
    ).toBe("whisper-large-v3-turbo");
  });
});

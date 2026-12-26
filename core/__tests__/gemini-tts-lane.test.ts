/**
 * The Gemini speaker lane (electron/voice-cloud.cjs): generateContent with an AUDIO answer and a prebuilt voice
 * (Laomedeia by default, the nearest by Google's description to FRIDAY's own voice). A SENSITIVE line never leaves this PC; the billing firewall is asked per model through
 * electron/model-access.cjs (a speech model free on the official pricing page passes without paid access, any other
 * needs the paid unlock, approval and a spend limit); the key is a Models key read in main and rides in a header.
 * The pricing knowledge is read on a pinned clock. A stand-in fetch only; no live provider call.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

pinKnowledgeClock();

const req = createRequire(import.meta.url);
const voiceCloud = req("../../electron/voice-cloud.cjs");
const access = req("../../electron/model-access.cjs");
const mode = req("../../electron/voice-mode.cjs");

const PCM = Buffer.alloc(4800, 1);

type Call = {
  url: string;
  init: { method?: string; headers: Record<string, string>; body?: string };
};

function stub(answer: (call: Call) => unknown, list: string[] = ["gemini-3.8-flash-tts"]) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: Call["init"]) => {
    const call = { url, init };
    calls.push(call);
    if (init.method === "GET")
      return {
        ok: true,
        status: 200,
        json: async () => ({ models: list.map((id) => ({ name: `models/${id}` })) }),
      };
    return { ok: true, status: 200, json: async () => answer(call) };
  };
  return { calls, fetchImpl };
}

const audioAnswer = () => ({
  candidates: [
    {
      content: {
        parts: [
          {
            inlineData: {
              mimeType: "audio/L16;codec=pcm;rate=24000",
              data: PCM.toString("base64"),
            },
          },
        ],
      },
    },
  ],
});

const make = (
  over: {
    prefs?: Record<string, unknown>;
    paid?: boolean;
    key?: string;
    free?: (provider: string, model: string) => boolean;
    fetchImpl?: unknown;
  } = {},
) =>
  voiceCloud.createVoiceCloud({
    getSecret: () => "",
    prefs: () => ({
      cloudVoice: { cloudEnabled: true, allowedProviders: ["gemini"] },
      ...(over.prefs ?? {}),
    }),
    paidUnlocked: () => over.paid === true,
    getModelKey: () => over.key ?? "GKEY",
    modelIsFree:
      over.free ??
      ((provider: string, model: string) => access.modelFreeOnEvidence(provider, model)),
    fetchImpl: over.fetchImpl,
  });

describe("the Gemini speaker lane", () => {
  it("is a connected speaker lane with a Models key, not a saved voice key", () => {
    expect(voiceCloud.MODEL_KEY_SPEAKERS.has("gemini")).toBe(true);
    expect(voiceCloud.SECRET_IDS.gemini).toBeUndefined();
    expect(voiceCloud.PAID_PROVIDERS.has("gemini")).toBe(false);
    expect(
      mode.CLOUD_LANES.find(
        (lane: { id: string; stage: string }) => lane.id === "gemini" && lane.stage === "speaker",
      ),
    ).toMatchObject({ connected: true });
    expect(mode.DEFAULT_CLOUD_VOICE_BY_PROVIDER.gemini).toBe("Laomedeia");
  });

  it("speaks a plain line with FRIDAY's default voice through generateContent, the key in a header and never in the address", async () => {
    const { calls, fetchImpl } = stub(audioAnswer);
    const out = await make({ fetchImpl }).speak("gemini", {
      text: "Namaste, main FRIDAY hoon.",
      language: "hi-IN",
    });
    expect(out).toMatchObject({
      ok: true,
      provider: "gemini",
      voice: "Laomedeia",
      mime: "audio/wav",
    });
    expect(out.model).toBe("gemini-3.8-flash-tts");
    const post = calls.find((call) => call.init.method !== "GET")!;
    expect(post.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent",
    );
    expect(post.url).not.toContain("GKEY");
    expect(post.init.headers["x-goog-api-key"]).toBe("GKEY");
    const body = JSON.parse(post.init.body!);
    expect(body.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe(
      "Laomedeia",
    );
    expect(body.contents[0].parts[0].text).toContain("FRIDAY");
    // Raw 24 kHz PCM comes back as a WAV with a RIFF header.
    const wav = Buffer.from(out.audioBase64, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.length).toBe(PCM.length + 44);
  });

  it("uses the owner's prebuilt voice for Gemini, and ignores a name that is not a prebuilt voice", async () => {
    const { fetchImpl } = stub(audioAnswer);
    const owner = await make({
      fetchImpl,
      prefs: { cloudVoiceByProvider: { gemini: "Puck" } },
    }).speak("gemini", {
      text: "Hello",
      language: "en-IN",
    });
    expect(owner.voice).toBe("Puck");
    const odd = await make({ fetchImpl }).speak("gemini", {
      text: "Hello",
      language: "en-IN",
      voice: "Somebody",
    });
    expect(odd.voice).toBe("Laomedeia");
    expect(voiceCloud.chooseGeminiVoice("Zephyr", "Puck")).toBe("Zephyr");
  });

  it("a SENSITIVE line stays local: no key is read and nothing is sent", async () => {
    const { calls, fetchImpl } = stub(audioAnswer);
    let keyReads = 0;
    const cloud = voiceCloud.createVoiceCloud({
      getSecret: () => "",
      prefs: () => ({ cloudVoice: { cloudEnabled: true, allowedProviders: ["gemini"] } }),
      getModelKey: () => {
        keyReads += 1;
        return "GKEY";
      },
      modelIsFree: () => true,
      fetchImpl,
    });
    const out = await cloud.speak("gemini", { text: "my password is hunter2", language: "en-IN" });
    expect(out).toMatchObject({
      ok: false,
      sensitive: true,
      stayedLocal: "stayed local, sensitive",
    });
    const flagged = await cloud.speak("gemini", {
      text: "fine",
      language: "en-IN",
      sensitiveReply: true,
    });
    expect(flagged.sensitive).toBe(true);
    expect(calls).toHaveLength(0);
    expect(keyReads).toBe(0);
  });

  it("privacy mode, voice mode Local, cloud voice off and the allow list each refuse before any request", async () => {
    const { calls, fetchImpl } = stub(audioAnswer);
    for (const prefs of [
      { privacyMode: true },
      { speakerMode: "local", engineMode: "local" },
      { cloudVoice: { cloudEnabled: false, allowedProviders: ["gemini"] } },
      { cloudVoice: { cloudEnabled: true, allowedProviders: ["sarvam"] } },
    ]) {
      const out = await make({ fetchImpl, prefs }).speak("gemini", {
        text: "hello",
        language: "en-IN",
      });
      expect(out.ok, JSON.stringify(prefs)).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });

  it("billing per model: a free-proven model passes without paid access; an unproven one needs the paid unlock and approval", async () => {
    expect(access.modelFreeOnEvidence("gemini", "gemini-3.8-flash-tts")).toBe(true);
    expect(access.modelFreeOnEvidence("gemini", "gemini-3.8-flash-lite-tts")).toBe(true);
    expect(access.modelFreeOnEvidence("gemini", "gemini-3.0-pro")).toBe(false);
    const noProof = () => false;
    expect(make({ free: noProof }).gate("gemini", "speaker").ok).toBe(false);
    expect(make({ free: noProof, paid: true }).gate("gemini", "speaker").ok).toBe(false);
    expect(
      make({
        free: noProof,
        paid: true,
        prefs: {
          cloudVoice: {
            cloudEnabled: true,
            allowedProviders: ["gemini"],
            paidAllowed: true,
            paidApproved: true,
            spendLimitUsd: 1,
          },
        },
      }).gate("gemini", "speaker").ok,
    ).toBe(true);
    expect(make().gate("gemini", "speaker")).toMatchObject({ ok: true, free: true });
    expect(make({ key: "" }).gate("gemini", "speaker").error).toMatch(/no key/);
    // The ear with the same key is asked by the same rules, for the ear's own mode and model.
    expect(make().gate("gemini", "ear")).toMatchObject({ ok: true, free: true });
    expect(make({ free: noProof }).gate("gemini", "ear").ok).toBe(false);
    const localEar = {
      earMode: "local",
      cloudVoice: { cloudEnabled: true, allowedProviders: ["gemini"] },
    };
    expect(make({ prefs: localEar }).gate("gemini", "ear").ok).toBe(false);
    expect(make({ prefs: localEar }).gate("gemini", "speaker").ok).toBe(true);
  });

  it("takes the newest free-proven speech model the provider lists, released before preview", async () => {
    const list = [
      "gemini-3.1-flash-tts-preview",
      "gemini-3.8-flash-lite-tts",
      "gemini-3.8-flash-tts",
      "gemini-3.0-pro",
    ];
    const isFree = (id: string) => access.modelFreeOnEvidence("gemini", id);
    expect(
      voiceCloud.pickGeminiTtsModel(
        list.map((id) => ({ name: `models/${id}` })),
        isFree,
      ),
    ).toBe("gemini-3.8-flash-tts");
    expect(voiceCloud.pickGeminiTtsModel([{ name: "models/gemini-3.0-pro" }], isFree)).toBeNull();
    expect(
      voiceCloud.pickGeminiTtsModel([{ name: "models/gemini-9-tts" }], () => false),
    ).toBeNull();
  });

  it("a model list that cannot be read keeps the default and is not asked again on the next clause", async () => {
    const calls: Call[] = [];
    const fetchImpl = async (url: string, init: Call["init"]) => {
      calls.push({ url, init });
      if (init.method === "GET") return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => audioAnswer() };
    };
    const cloud = make({ fetchImpl });
    const first = await cloud.speak("gemini", { text: "Namaste", language: "hi-IN" });
    const second = await cloud.speak("gemini", { text: "Kaise ho", language: "hi-IN" });
    expect(first).toMatchObject({ ok: true, model: voiceCloud.GEMINI_TTS_DEFAULT_MODEL });
    expect(second).toMatchObject({ ok: true, model: voiceCloud.GEMINI_TTS_DEFAULT_MODEL });
    expect(calls.filter((call) => call.init.method === "GET")).toHaveLength(1);
  });

  it("an error text never carries the key, and an answer with no audio is refused", async () => {
    const { fetchImpl } = stub(() => ({ candidates: [] }));
    expect(
      await make({ fetchImpl }).speak("gemini", { text: "hello", language: "en-IN" }),
    ).toMatchObject({
      ok: false,
      error: "the provider returned no audio",
    });
    const throwing = async () => {
      throw new Error("socket hang up GKEY");
    };
    const out = await make({ fetchImpl: throwing }).speak("gemini", {
      text: "hello",
      language: "en-IN",
    });
    expect(out.ok).toBe(false);
    expect(String(out.error)).not.toContain("GKEY");
  });

  describe("heard while it is made", () => {
    const line = { text: "Aap aa gaye! Batao kya karna hai.", language: "hi-IN", style: "bright" };
    const event = (value: unknown) => `event: message\ndata: ${JSON.stringify(value)}\n\n`;
    const audio = (bytes: number) =>
      event({
        event_type: "step.delta",
        delta: { type: "audio", data: Buffer.alloc(bytes, 7).toString("base64") },
      });
    /** `pieces` are cut anywhere, as a network does. */
    const sse = (body: string, cut = 97, refuse = 0) => {
      const calls: Call[] = [];
      const fetchImpl = async (url: string, init: Call["init"]) => {
        calls.push({ url, init });
        if (init.method === "GET") return { ok: true, status: 200, json: async () => ({}) };
        if (!url.endsWith("/interactions"))
          return { ok: true, status: 200, json: async () => audioAnswer() };
        if (refuse) return { ok: false, status: refuse };
        const bytes = Buffer.from(body);
        let at = 0;
        return {
          ok: true,
          status: 200,
          body: new ReadableStream({
            pull(out) {
              if (at >= bytes.length) return out.close();
              out.enqueue(new Uint8Array(bytes.subarray(at, (at += cut))));
            },
          }),
        };
      };
      return { calls, fetchImpl };
    };

    it("hands whole samples on as they arrive and says how long the line was", async () => {
      const { calls, fetchImpl } = sse(audio(2401) + event({ event_type: "ping" }) + audio(4799));
      const pieces: number[] = [];
      const out = await make({ fetchImpl }).speak("gemini", line, ({ pcm, sampleRate }: any) => {
        expect(sampleRate).toBe(24_000);
        pieces.push(pcm.length);
      });
      expect(pieces.every((n) => n % 2 === 0)).toBe(true);
      expect(pieces.reduce((a, b) => a + b, 0)).toBe(7_200);
      expect(out).toMatchObject({ ok: true, streamed: true, durMs: 150 });
      expect(out.audioBase64).toBeUndefined();
      const body = JSON.parse(calls.at(-1)!.init.body!);
      expect(body).toMatchObject({
        stream: true,
        generation_config: { speech_config: [{ voice: "Laomedeia" }] },
        input: [{ content: [{ annotations: [{ type: "speech_metadata", style: "bright" }] }] }],
      });
      expect(calls.at(-1)!.init.headers["x-goog-api-key"]).toBe("GKEY");
    });

    it("comes whole the older way when no sample came, and is not asked twice after a used-up limit", async () => {
      const empty = sse(event({ event_type: "interaction.completed" }));
      const whole = await make({ fetchImpl: empty.fetchImpl }).speak("gemini", line, () => true);
      expect(whole).toMatchObject({ ok: true, mime: "audio/wav" });
      const used = sse("", 97, 429);
      const refused = await make({ fetchImpl: used.fetchImpl }).speak("gemini", line, () => true);
      expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/limit/) });
      expect(used.calls.filter((c) => c.init.method !== "GET")).toHaveLength(1);
    });

    it("a line that breaks off says how much was heard, without the key; nobody listening ends it", async () => {
      const broken = sse(
        audio(4_800) + event({ event_type: "error", error: { message: "overloaded GKEY" } }),
      );
      const out = await make({ fetchImpl: broken.fetchImpl }).speak("gemini", line, () => true);
      expect(out).toMatchObject({
        ok: false,
        streamed: true,
        durMs: 100,
        error: "overloaded [key]",
      });
      let heard = 0;
      const gone = sse(audio(4_800) + audio(4_800) + audio(4_800));
      const left = await make({ fetchImpl: gone.fetchImpl }).speak("gemini", line, () => {
        heard += 1;
        return false;
      });
      expect(heard).toBe(1);
      expect(left).toMatchObject({ ok: true, cancelled: true });
    });
  });

  it("a live line takes the lite model of the same version, a read-aloud the fuller one", async () => {
    const list = [
      "gemini-3.8-flash-tts",
      "gemini-3.8-flash-lite-tts",
      "gemini-3.1-flash-tts-preview",
    ];
    const { fetchImpl } = stub(audioAnswer, list);
    const cloud = make({ fetchImpl });
    const line = { text: "Namaste", language: "hi-IN" };
    expect((await cloud.speak("gemini", { ...line, fast: true })).model).toBe(
      "gemini-3.8-flash-lite-tts",
    );
    expect((await cloud.speak("gemini", line)).model).toBe("gemini-3.8-flash-tts");
  });

  it("the mood goes beside the words, only to a model that takes it, and never into the text", async () => {
    const { calls, fetchImpl } = stub(audioAnswer);
    await make({ fetchImpl }).speak("gemini", {
      text: "Aap aa gaye!",
      language: "hi-IN",
      style: "sweet, playful and quick-witted",
    });
    const part = JSON.parse(calls.find((c) => c.init.method !== "GET")!.init.body!).contents[0]
      .parts[0];
    expect(part).toEqual({
      text: "Aap aa gaye!",
      speech_metadata: { style: "sweet, playful and quick-witted" },
    });
    const old = JSON.parse(
      voiceCloud.buildGeminiTts({
        model: "gemini-3.1-flash-tts-preview",
        text: "Hi",
        voice: "Leda",
        style: "calm and steady",
      }).body,
    );
    expect(old.contents[0].parts[0]).toEqual({ text: "Hi" });
    const odd = JSON.parse(
      voiceCloud.buildGeminiTts({
        model: "gemini-3.8-flash-tts",
        text: "Hi",
        voice: "Leda",
        style: "x{}",
      }).body,
    );
    expect(odd.contents[0].parts[0]).toEqual({ text: "Hi" });
  });

  it("lists the published prebuilt voices, the nearest to FRIDAY's own first, with Kore among them", async () => {
    const voices = await make().listVoices("gemini");
    expect(voices.voices.slice(0, 5).map((v: { label: string }) => v.label)).toEqual([
      "Laomedeia (Upbeat)",
      "Leda (Youthful)",
      "Aoede (Breezy)",
      "Sulafat (Warm)",
      "Achird (Friendly)",
    ]);
    expect(voices.ok).toBe(true);
    expect(voices.voices.map((v: { id: string }) => v.id)).toContain("Kore");
    expect(voices.voices).toHaveLength(voiceCloud.GEMINI_PREBUILT_VOICES.length);
    expect(JSON.stringify(voices)).not.toContain("GKEY");
  });
});

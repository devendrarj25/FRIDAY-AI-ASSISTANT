import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ssml = require_("../../electron/voice-ssml.cjs");
const cloud = require_("../../electron/voice-cloud.cjs");
const sapi = require_("../../electron/sapi-voice.cjs");
const neural = require_("../../electron/neural-voice.cjs");

const temp: string[] = [];
const dirOf = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-identity-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("delivery tags become breaks, never speech (voice-ssml)", () => {
  it("turns a pause into a break and drops every other tag from the spoken text", () => {
    const out = ssml.buildVoiceContent("Hello [warm] there [pause:300] friend", {});
    expect(out).toContain("<break");
    expect(out).not.toMatch(/warm|pause/i);
    expect(ssml.plainWithPauses("Hi [sigh] you [pause:500] ok")).not.toMatch(/\[|sigh|pause/);
  });

  it("escapes the text and never lets model markup through", () => {
    const out = ssml.buildVoiceContent("a <break time='9s'/> & b", {});
    expect(out).not.toContain("<break time='9s'/>");
    expect(out).toContain("&lt;");
    expect(out).toContain("&amp;");
  });

  it("bounds a pause and the pitch of the prosody", () => {
    expect(ssml.MAX_PAUSE_MS).toBe(2000);
    expect(ssml.buildVoiceContent("a [pause:9999] b", {})).not.toMatch(/9999/);
    const prosody = ssml.buildVoiceContent("hello", { rate: 1.2, pitchSt: 9 });
    expect(prosody).toContain("<prosody");
    expect(prosody).toContain("+2");
    expect(prosody).not.toContain("+9");
  });
});

describe("Azure and Sarvam carry the identity", () => {
  it("uses the default Indian female pair when no voice is chosen", () => {
    expect(cloud.chooseAzureVoice("", "", "hi-IN")).toBe("hi-IN-SwaraNeural");
    expect(cloud.chooseAzureVoice("", "", "en-IN")).toBe("en-IN-NeerjaNeural");
    expect(cloud.chooseAzureVoice("hi-IN-MadhurNeural", "", "hi-IN")).toBe("hi-IN-MadhurNeural");
    // A malformed name never reaches the SSML.
    expect(cloud.chooseAzureVoice("x'><evil", "", "hi-IN")).toBe("hi-IN-SwaraNeural");
  });

  it("builds an SSML body with prosody, and a style only when asked in a valid shape", () => {
    const plain = cloud.buildAzureTts({
      region: "centralindia",
      voice: "hi-IN-SwaraNeural",
      language: "hi-IN",
      text: "नमस्ते [pause:300] आप कैसे हैं",
      rate: 1,
    });
    expect(plain.body).toContain("name='hi-IN-SwaraNeural'");
    expect(plain.body).not.toContain("express-as");
    expect(plain.body).not.toMatch(/\[pause/);
    const moved = cloud.buildAzureTts({
      region: "centralindia",
      voice: "hi-IN-SwaraNeural",
      language: "hi-IN",
      text: "hello",
      rate: 0.94,
      pitchSt: 0.5,
      style: "cheerful",
    });
    expect(moved.body).toContain("<prosody");
    expect(moved.body).toContain("express-as style='cheerful'");
    const bad = cloud.buildAzureTts({
      region: "centralindia",
      voice: "hi-IN-SwaraNeural",
      language: "hi-IN",
      text: "hello",
      style: "x' onload='",
    });
    expect(bad.body).not.toContain("express-as");
  });

  it("sends Sarvam pitch and loudness only off neutral, clamped, and never as spoken text", () => {
    const neutral = JSON.parse(cloud.buildSarvamTts({ text: "hi", language: "hi-IN" }).body);
    expect(neutral.pitch).toBeUndefined();
    expect(neutral.loudness).toBeUndefined();
    const moved = JSON.parse(
      cloud.buildSarvamTts({
        text: "hi [pause:400] there [warm]",
        language: "hi-IN",
        pitch: 5,
        loudness: 40,
      }).body,
    );
    expect(moved.pitch).toBeLessThanOrEqual(0.5);
    expect(moved.loudness).toBeLessThanOrEqual(2.5);
    expect(moved.text).not.toMatch(/\[|warm|pause/);
    const low = JSON.parse(
      cloud.buildSarvamTts({ text: "hi", language: "en-IN", pitch: -5, loudness: 0 }).body,
    );
    expect(low.pitch).toBeGreaterThanOrEqual(-0.5);
    expect(low.loudness).toBeGreaterThanOrEqual(0.1);
  });

  it("never puts a clone or reference voice input in a request body", () => {
    const bodies = [
      cloud.buildSarvamTts({ text: "hi", language: "hi-IN", pitch: 1, loudness: 2 }).body,
      cloud.buildAzureTts({
        region: "centralindia",
        voice: "hi-IN-SwaraNeural",
        language: "hi-IN",
        text: "hi",
      }).body,
    ].join(" ");
    expect(bodies).not.toMatch(/clone|reference_audio|speaker_wav|voice_sample/i);
  });
});

describe("voice lists are read at run time through the same gate", () => {
  const prefs = () => ({
    privacyMode: false,
    cloudVoice: {
      cloudEnabled: true,
      allowedProviders: ["azure-speech", "sarvam"],
      azureRegion: "centralindia",
    },
  });

  it("lists Azure's own Hindi and Indian English voices with their styles, nothing else", async () => {
    const asked: string[] = [];
    const api = cloud.createVoiceCloud({
      fetchImpl: async (url: string) => {
        asked.push(url);
        return new Response(
          JSON.stringify([
            {
              ShortName: "hi-IN-SwaraNeural",
              Locale: "hi-IN",
              Gender: "Female",
              StyleList: ["cheerful", "bad style!"],
            },
            { ShortName: "en-US-JennyNeural", Locale: "en-US", Gender: "Female" },
            { ShortName: "en-IN-NeerjaNeural", Locale: "en-IN", Gender: "Female" },
          ]),
          { status: 200 },
        );
      },
      getSecret: () => "az-SECRET",
      prefs,
      paidUnlocked: () => true,
    });
    const out = await api.listVoices("azure-speech");
    expect(out.ok).toBe(true);
    expect(out.voices.map((v: { id: string }) => v.id)).toEqual([
      "hi-IN-SwaraNeural",
      "en-IN-NeerjaNeural",
    ]);
    expect(out.voices[0].styles).toEqual(["cheerful"]);
    expect(asked[0]).toContain("centralindia.tts.speech.microsoft.com");
  });

  it("is refused where speech is refused (privacy mode), without asking the network", async () => {
    let called = false;
    const api = cloud.createVoiceCloud({
      fetchImpl: async () => {
        called = true;
        return new Response("[]");
      },
      getSecret: () => "az-SECRET",
      prefs: () => ({ ...prefs(), privacyMode: true }),
      paidUnlocked: () => true,
    });
    const out = await api.listVoices("azure-speech");
    expect(out.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("the Windows voice script (sapi-voice)", () => {
  it("cuts a long line into chunks of at most 400 characters at a sentence or comma", () => {
    const sentence = "यह एक वाक्य है, जो काफी लंबा है. ";
    const long = sentence.repeat(30);
    const chunks = sapi.chunkText(long, 400);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThanOrEqual(10);
    for (const chunk of chunks) expect([...chunk].length).toBeLessThanOrEqual(400);
    expect(chunks.join("").replace(/\s+/g, "")).toContain("यहएकवाक्यहै");
  });

  it("never splits a surrogate pair or a delivery tag", () => {
    const text = `${"😀".repeat(250)} [pause:300] ${"a".repeat(300)}`;
    for (const chunk of sapi.chunkText(text, 400)) {
      expect(chunk).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(chunk).not.toMatch(/\[pause:?\d*$/);
    }
  });

  it("asks only a Hindi voice to read Devanagari and says no-hindi when there is none", () => {
    expect(sapi.needsHindiVoice("नमस्ते दुनिया")).toBe(true);
    expect(sapi.needsHindiVoice("hello world")).toBe(false);
    const script = sapi.sapiScript("नमस्ते", { wav: "C:\\t\\a.wav" });
    expect(script).toContain("no-hindi");
  });

  it("uses SSML only when a pitch or a delivery cue is asked, and keeps the plain Speak otherwise", () => {
    const plain = sapi.sapiScript("hello there", { wav: "C:\\t\\a.wav" });
    expect(plain).toContain(".Speak(");
    expect(plain).not.toContain("SpeakSsml");
    const marked = sapi.sapiScript("hello [pause:300] there", { wav: "C:\\t\\a.wav", pitchSt: 1 });
    expect(marked).toContain("SpeakSsml");
    expect(marked).not.toMatch(/\[pause/);
  });
});

describe("the online voice is gated in the main process (neural-voice)", () => {
  const never = async () => {
    throw new Error("the network or the runner must not be reached");
  };

  it("refuses under privacy mode before any status check or process", async () => {
    const out = await neural.speakCloud(
      { text: "Good morning", voice: "en-IN-NeerjaNeural" },
      { prefs: () => ({ privacyMode: true }), runner: never, statusOf: never, python: never },
    );
    expect(out).toMatchObject({ ok: false, refused: true, cloud: true });
    expect(out.stayedLocal).toBeTruthy();
  });

  it("refuses in voice mode Local, and for the legacy engineMode word too", async () => {
    for (const voice of [{ speakerMode: "local" }, { engineMode: "local" }]) {
      const out = await neural.speakCloud(
        { text: "Good morning", voice: "en-IN-NeerjaNeural" },
        { prefs: () => voice, runner: never, statusOf: never, python: never },
      );
      expect(out).toMatchObject({ ok: false, refused: true });
    }
  });

  it("fails closed when the preferences cannot be read", async () => {
    const out = await neural.speakCloud(
      { text: "Good morning", voice: "en-IN-NeerjaNeural" },
      {
        prefs: () => {
          throw new Error("EACCES");
        },
        runner: never,
        statusOf: never,
        python: never,
      },
    );
    expect(out).toMatchObject({ ok: false, refused: true });
    expect(neural.edgeRefusal(() => ({}))).toBeNull();
  });

  it("never sends a sensitive line, whatever the caller said", async () => {
    const out = await neural.speakCloud(
      {
        text: "my password is hunter2 and my card number is 4111 1111 1111 1111",
        voice: "en-IN-NeerjaNeural",
      },
      { prefs: () => ({}), runner: never, statusOf: never, python: never },
    );
    expect(out).toMatchObject({ ok: false, sensitive: true });
  });

  it("a refused online voice leaves the local voice to speak, with a note", async () => {
    const out = await neural.speak(
      { text: "Good morning", voice: "en-IN-NeerjaNeural" },
      {
        cloud: async () => ({ ok: false, refused: true, stayedLocal: "kept on this PC" }),
        local: async () => ({ ok: true, engine: "friday-voice", cloud: false }),
        system: never,
      },
    );
    expect(out).toMatchObject({ ok: true, engine: "friday-voice", stayedLocal: "kept on this PC" });
  });

  it("a hand-picked Windows voice asks only the Windows voice", async () => {
    const out = await neural.speak(
      { text: "Good morning", voice: "en-IN-NeerjaNeural", prefer: "system" },
      {
        cloud: never,
        local: never,
        system: async () => ({ ok: true, engine: "sapi", cloud: false }),
      },
    );
    expect(out).toMatchObject({ ok: true, engine: "sapi" });
  });

  it("asks the local voice for its own pace when it differs from the online voice's", async () => {
    let seen: Record<string, unknown> = {};
    await neural.speak(
      { text: "Good morning", rate: 1.0, localRate: 1.03, lang: "en-IN" },
      {
        cloud: never,
        local: async (request: Record<string, unknown>) => {
          seen = request;
          return { ok: true, engine: "friday-voice", cloud: false };
        },
        system: never,
      },
    );
    expect(seen["rate"]).toBe(1.03);
  });
});

describe("the local clip cache follows the identity (neural-voice speakLocal)", () => {
  function rig() {
    const dir = dirOf();
    const sent: Array<Record<string, unknown>> = [];
    const request = async (_py: unknown, message: Record<string, unknown>) => {
      sent.push(message);
      fs.writeFileSync(String(message["out"]), Buffer.alloc(200, 1));
      return { ok: true, engine: "friday-voice", own: true };
    };
    const ask = (extra: Record<string, unknown>) =>
      neural.speakLocal(
        { text: "Good morning", rate: 1, lang: "en-IN", style: "friday", ...extra },
        { request, resolvePy: async () => ["python", []], cacheDir: () => dir },
      );
    return { sent, ask };
  }

  it("replays a clip made with the same identity, and makes a new one when the identity changes", async () => {
    const { sent, ask } = rig();
    await ask({ identityVersion: 11 });
    await ask({ identityVersion: 11 });
    expect(sent).toHaveLength(1);
    await ask({ identityVersion: 12 });
    expect(sent).toHaveLength(2);
    await ask({ identityVersion: 11, pitchSt: 1 });
    expect(sent).toHaveLength(3);
  });

  it("forwards a bounded pitch offset to the worker, and none when neutral", async () => {
    const { sent, ask } = rig();
    await ask({ pitchSt: 9, identityVersion: 1 });
    expect(sent[0]?.["pitchSt"]).toBe(2);
    await ask({ pitchSt: 0, identityVersion: 2 });
    expect(sent[1]).not.toHaveProperty("pitchSt");
    expect(neural.cleanPitchSt(Number.NaN)).toBe(0);
  });
});

describe("the system voice never reads Devanagari with no Hindi voice (speakSystem)", () => {
  const fakeSapi = {
    NO_HINDI_SPOKEN_NOTE: "No Hindi voice is installed.",
    sapiAvailable: () => true,
    sapiCommand: (_text: string, options: { wav: string }) => ["fake", options.wav],
  };

  it("refuses quietly, and speaks the English note at most once in ten minutes", async () => {
    let wrote = 0;
    const exec = (
      _exe: string,
      args: string[],
      _o: unknown,
      done: (e: Error | null, out: string) => void,
    ) => {
      wrote += 1;
      fs.writeFileSync(args[0] as string, Buffer.alloc(120, 1));
      done(null, "VOICE no-hindi");
    };
    let clock = 1_000_000_000;
    const first = await neural.speakSystem(
      "नमस्ते",
      {},
      { now: () => clock, exec, sapiModule: fakeSapi },
    );
    expect(first).toMatchObject({ ok: true, noHindiVoice: true });
    clock += 60_000;
    const exec2 = (
      _e: string,
      args: string[],
      _o: unknown,
      done: (e: Error | null, out: string) => void,
    ) => {
      void args;
      done(null, "VOICE no-hindi");
    };
    const second = await neural.speakSystem(
      "नमस्ते",
      {},
      { now: () => clock, exec: exec2, sapiModule: fakeSapi },
    );
    expect(second).toMatchObject({ ok: false, reason: "no-hindi-voice" });
    expect(wrote).toBe(1);
  });
});

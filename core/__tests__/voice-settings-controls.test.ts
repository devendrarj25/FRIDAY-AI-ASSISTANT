/**
 * Settings > Voice and the Auto strip: every new voice control is wired to a real handler and a real stored setting
 * (the brain-for-voice mode, the Gemini voice, the Live conversation switch, the Hinglish script), and the strip names
 * the ear, offers Retry on GPU only while the card is blocked and says the hands-free switch's state.
 */
import { styleContract } from "../../src/lib/friday/conversation-style";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GEMINI_VOICES } from "../../src/components/friday/settings/VoiceModePicker";
import {
  liveConversationRequest,
  LIVE_PERSONA,
} from "../../src/lib/friday/voice-engine/live-conversation-glue";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import { applyVoiceSetup } from "../../src/lib/friday/voice-engine/voice-setup";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("voice settings controls are wired to real handlers", () => {
  const picker = read("src/components/friday/settings/VoiceModePicker.tsx");
  const settings = voiceSettingsSource();

  it("the brain-for-voice mode is one of the three parts, written with the other two and explained for each choice", () => {
    const row = read("src/components/friday/models/voice/StageModeControl.tsx");
    expect(row).toContain("Brain for voice mode");
    expect(row).toMatch(/choose\(\{ mode: "custom", parts: \{ \[stage\]: next \} \}/);
    expect(row).toContain("Spoken turns are answered by this PC's models only.");
    expect(row).toContain("Spoken turns follow your model choice.");
    const made = applyVoiceSetup(DEFAULT_PREFERENCES.voice, {
      mode: "custom",
      parts: { brain: "cloud" },
    });
    expect(made).toMatchObject({ ok: true, patch: { stageModes: { brain: "cloud" } } });
  });

  it("the Gemini cloud voice select stores voice.cloudVoiceByProvider and defaults to the voice nearest to FRIDAY's own", () => {
    expect(picker).toMatch(
      /aria-label="Cloud voice \(Gemini speech\)"[\s\S]{0,120}onChange=\{\(e\) => pickGeminiVoice\(e\.target\.value\)\}/,
    );
    expect(picker).toContain("preferences.setVoice({ cloudVoiceByProvider: by });");
    expect(GEMINI_VOICES[0]).toBe("Laomedeia");
    expect(GEMINI_VOICES).toContain("Kore"); // a voice picked before stays on the list
  });

  it("the Live conversation switch toggles voice.liveConversation and carries the consent line", () => {
    expect(picker).toMatch(
      /label="Live conversation"[\s\S]{0,1200}applyVoiceSetup\(\s*prefs\.voice,\s*\{ live: prefs\.voice\.liveConversation !== true \},\s*\{ consent: true \},\s*\);\s*if \(setup\.ok\) preferences\.setVoice\(setup\.patch\)/,
    );
    expect(picker).toContain(
      "Turning it on is your yes to sending microphone audio to Google for these sessions; with a free key Google may use it to improve its products.",
    );
  });

  it("the Hinglish script select stores voice.hinglishScript (Devanagari by default)", () => {
    expect(settings).toMatch(
      /Hinglish script[\s\S]{0,400}preferences\.setVoice\(\{ hinglishScript: sanitizeHinglishScript\(e\.target\.value\) \}\)/,
    );
    expect(settings).toContain("Devanagari (default)");
  });

  it("the dictation request carries the Roman script only when the owner picked it", () => {
    const stt = read("src/lib/friday/voice-stt.ts");
    expect(stt).toContain(
      'preferences.getSnapshot().voice.hinglishScript === "roman" ? "roman" : ""',
    );
    expect(stt).toContain('...(script ? { script: "roman" as const } : {}),');
    const engine = read("electron/stt.cjs");
    expect(engine).toContain(
      '...(req.script === "roman" || req.script === "devanagari" ? { script: req.script } : {}),',
    );
    expect(engine).toContain(
      '...(req.lock === "en" || req.lock === "hi" ? { lock: req.lock } : {}),',
    );
  });
});

describe("the Auto strip names the ear and the voice", () => {
  const auto = read("src/components/friday/AutoMode.tsx");

  it("shows the named speech-to-text line from the ear's facts while Auto is on", () => {
    expect(auto).toContain(
      '<EarNamedChip on={voice.mode === "auto"} lang={earLangOf(faultLang)} />',
    );
    expect(auto).toContain("const line = on ? namedEarLine(facts, lang) : null;");
  });

  it("offers Retry on GPU only while the speech card is blocked, wired to voice:retry-gpu", () => {
    expect(auto).toMatch(
      /const blocked = Boolean\(facts\?\.cudaBlock\) && facts\?\.device !== "cuda";/,
    );
    expect(auto).toMatch(
      /\{blocked \? \([\s\S]{0,200}label=\{retrying \? "Retrying on GPU" : "Retry on GPU"\}/,
    );
    expect(read("src/lib/friday/use-ear-facts.ts")).toContain("desktopApi()?.retrySpeechGpu");
  });

  it("the hands-free button's label is its state; the wake hint is in the tooltip", () => {
    expect(auto).toContain('label={voice.handsFree ? "Hands-free on" : "Hands-free off"}');
    expect(auto).toMatch(/title=\{`Hands-free: speak without repeating the wake word\. Now: \$\{/);
  });

  it("the Voice flow opens the live watch while the speech model loads (no error line)", () => {
    expect(auto).toContain('!(heard.voiceState === "ERROR" && heard.error) &&');
  });
});

describe("the Live conversation request", () => {
  const voice = { ...DEFAULT_PREFERENCES.voice };

  it("is Gemini Live with no model named (main picks a free-proven one), consent from the switch", () => {
    const off = liveConversationRequest({ voice, paidAccess: false, online: true, digest: "" });
    expect(off.facts.enabled).toBe(false);
    expect(off.facts.sessionConsent).toBe(false);
    expect(off.cloud).toEqual({ provider: "gemini", model: "" });
    const on = liveConversationRequest({
      voice: { ...voice, liveConversation: true },
      paidAccess: false,
      online: true,
      digest: "likes tea",
    });
    expect(on.facts.enabled && on.facts.sessionConsent && on.gate.sessionConsent).toBe(true);
    expect(on.gate.surface).toBe("auto");
    expect(on.voice).toBe("Laomedeia");
    expect(on.language).toBe("hi-IN");
    expect(on.persona.startsWith(LIVE_PERSONA)).toBe(true);
    // One character for chat, the local voice and Live.
    expect(on.persona).toContain(styleContract());
    expect(on.memoryDigest).toBe("likes tea");
    expect(on.tools).toBeUndefined();
  });

  it("carries privacy mode so the session refuses, and the persona never claims to be human", () => {
    const priv = liveConversationRequest({
      voice: { ...voice, liveConversation: true, privacyMode: true },
      paidAccess: true,
      online: true,
      digest: "",
    });
    expect(priv.facts.privacyMode && priv.gate.privacyMode && priv.router.privacyMode).toBe(true);
    expect(LIVE_PERSONA).toMatch(/never claim to be human or to truly feel/);
  });

  it("speaks Hinglish with an Indian accent unless he fixed English, in the mood and length he picked", () => {
    const of = (patch: Record<string, unknown>) =>
      liveConversationRequest({
        voice: { ...voice, ...patch } as typeof voice,
        paidAccess: false,
        online: true,
        digest: "",
      });
    expect(of({ recognitionLang: "hi-IN" }).language).toBe("hi-IN");
    expect(of({ recognitionLang: "en-IN" }).language).toBe("en-IN");
    expect(of({ voiceMood: "calm" }).persona).toMatch(/calm, steady/);
    expect(of({}).persona).toMatch(/lightly playful/);
    expect(of({ replyLength: "long" }).persona).not.toBe(of({}).persona);
    expect(of({ cloudVoiceByProvider: { gemini: "Sulafat" } }).voice).toBe("Sulafat");
    expect(LIVE_PERSONA).toMatch(/You never approve anything/);
  });

  it("is attached by the shell's voice host only while the switch is on, and sends every tool call to main's gate", () => {
    const host = read("src/components/friday/TrayCommandHost.tsx");
    expect(host).toContain("if (!liveOn || !desktopApi()) return;");
    expect(host).toContain("detach = assistantMode.attachLiveConversation(source);");
    const glue = read("src/lib/friday/voice-engine/live-conversation-glue.ts");
    expect(glue).toContain("approve: (call) => liveToolVerdict(call),");
    expect(glue).toContain("tools: [...LIVE_OWN_TOOLS, ...(await liveToolsNow())],");
  });
});

describe("the ears and voices list never calls a loading ear blocked", () => {
  it("an installed ear that is still loading reads Loading", async () => {
    const { modeRows } = await import("../../src/lib/friday/voice-engine/voice-choices");
    const rows = modeRows(
      {
        lanes: [],
        local: {
          stt: {
            engine: "faster-whisper",
            ready: false,
            available: true,
            model: "large-v3-turbo",
            hinglishEar: false,
          },
          tts: null,
        },
      },
      { ttsEngine: "auto" },
    );
    expect(rows.find((row) => row.id === "ear")).toMatchObject({
      state: "loading",
      detail: "Loading or not verified yet (faster-whisper, large-v3-turbo)",
    });
    const picker = read("src/components/friday/settings/VoiceModePicker.tsx");
    expect(picker).toContain('loading: { label: "Loading", tone: "primary" },');
  });
});

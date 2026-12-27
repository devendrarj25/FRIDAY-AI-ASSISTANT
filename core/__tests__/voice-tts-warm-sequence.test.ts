/**
 * Why she may say nothing: the voice worker was warmed beside the speech engine's cold load, its first warm-up was
 * killed at 60 s, its health was invisible, and a line said while the boot screen held was dropped. Now the voice warms
 * after the speech engine has settled, the first warm-up is slow-not-dead, Voice Diagnostics names the speaker's own
 * state, and a repair, ready or failure line kept through the boot screen is spoken once it is gone (only in Auto).
 * Fake engines and a fake clock: no audio device, no Python, no Windows (playback itself is unverified here).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  Prewarm,
  type PrewarmIO,
  type PrewarmPlan,
} from "../../src/lib/friday/voice-engine/prewarm";
import {
  fridayVoiceRows,
  readFridayVoiceStatus,
} from "../../src/lib/friday/voice-diagnostics-rows";

vi.mock("../../src/lib/friday/kernel-api", () => ({
  kernelApi: { status: vi.fn(async () => ({ connected: true })) },
}));

const root = resolve(import.meta.dirname, "../..");
const source = (rel: string) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");

const PLAN: PrewarmPlan = {
  enabled: true,
  mode: "auto",
  micOpen: true,
  held: false,
  engines: { stt: true, brain: true, tts: true, turn: true },
  light: false,
};

function rig(over: Partial<PrewarmIO> = {}) {
  const calls: string[] = [];
  const done = async () => ({ ok: true });
  const io: PrewarmIO = {
    now: () => 0,
    sleep: async () => undefined,
    after: () => () => undefined,
    warmListening: async () => (calls.push("stt"), { ok: true }),
    warmBrain: async () => (calls.push("brain"), { ok: true }),
    warmSpeech: async () => (calls.push("tts"), { ok: true }),
    warmTurn: done,
    makeAck: done,
    ...over,
  };
  return { io, calls };
}

describe("the voice warms after the speech engine settled, in sequence", () => {
  it("waits for the settle before the first voice step, and not before the speech step", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const { io, calls } = rig({
      listeningSettled: async () => {
        calls.push("settle-start");
        await gate;
        calls.push("settle-end");
      },
    });
    const pass = new Prewarm(io).run(PLAN);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(calls).toEqual(["stt", "brain", "settle-start"]);
    release();
    await pass;
    expect(calls.slice(0, 5)).toEqual(["stt", "brain", "settle-start", "settle-end", "tts"]);
  });

  it("a settle that throws never stops the voice from warming", async () => {
    const { io, calls } = rig({
      listeningSettled: async () => {
        throw new Error("status failed");
      },
    });
    await new Prewarm(io).run(PLAN);
    expect(calls).toContain("tts");
  });

  it("is wired: the real settle polls the light status and is bounded", () => {
    const src = source("src/lib/friday/voice-prewarm.ts");
    expect(src).toMatch(/listeningSettled: async \(\) => \{/);
    expect(src).toMatch(/sttStatus\(true, true, false\)/);
    expect(src).toMatch(/LISTENING_SETTLE_MS = 120_000/);
  });
});

describe("the first voice warm-up is slow, not dead", () => {
  it("has its own generous hard limit and a soft miss that is only noted", () => {
    const src = source("electron/neural-voice.cjs");
    expect(src).toMatch(/SPEAK_FIRST_WARM_MS = 150000/);
    expect(src).toMatch(/SPEAK_FIRST_WARM_SOFT_MS = 20000/);
    expect(src).toMatch(
      /send\(\s*\{ op: "warm-up", style: "" \},\s*\{\s*hardMs: SPEAK_FIRST_WARM_MS,\s*softMs: SPEAK_FIRST_WARM_SOFT_MS,\s*onSlow:/,
    );
    expect(src).not.toMatch(/\{ op: "warm-up", style: "" \}, \{ hardMs: SPEAK_COLD_EXTRA_MS \}/);
  });
});

describe("Voice Diagnostics names the speaker's own state", () => {
  const engine = (speaker: unknown) =>
    fridayVoiceRows(
      readFridayVoiceStatus({
        engine: "friday-voice",
        own: true,
        ready: true,
        live: false,
        speaker,
      }),
    )[0]!;

  it("shows state, warm or not, the last slow request and the last failure", () => {
    const row = engine({
      state: "ready",
      warm: false,
      lastSlowMs: 31_000,
      lastFailure: "deadline",
    });
    expect(row.value).toContain("speaker ready, not warmed yet");
    expect(row.value).toContain("last slow request 31 s");
    expect(row.value).toContain("last failure deadline");
    expect(engine({ state: "ready", warm: true }).value).toContain("speaker ready, warm");
    expect(engine({ state: "cold", warm: false }).value).toContain("speaker cold");
  });

  it("keeps the two rows and ignores a speaker value of the wrong shape", () => {
    expect(
      fridayVoiceRows(readFridayVoiceStatus({ engine: "friday-voice", speaker: 7 })),
    ).toHaveLength(2);
    expect(engine("nonsense").value).not.toMatch(/ · speaker /);
  });

  it("the main-process status carries it", () => {
    const src = source("electron/neural-voice.cjs");
    expect(src).toMatch(/function withSpeaker\(value\)/);
    expect(src).toMatch(
      /fridayVoice: \{ \.\.\.\(value\.fridayVoice \|\| \{\}\), speaker: speakerSummary\(\) \}/,
    );
  });
});

describe("a line said while the boot screen holds is kept, not dropped", () => {
  const mode = source("src/lib/friday/assistant-mode.ts");

  it("keeps only repair, ready and failure lines, briefly, and never speaks before the boot screen is gone", () => {
    expect(mode).toMatch(/const BOOT_LINE_TTL_MS = 45_000/);
    expect(mode).toMatch(
      /if \(isBootHolding\(\)\) \{\s*markTurnStage\("spoken", false, "FRIDAY is still starting"\);\s*if \(meta\.keepWhileBooting\) this\.keepBootLine\(text, meta\);\s*return;\s*\}/,
    );
    // The kept line goes through speak() again when the screen is gone: every gate (mode, mute, kill switch) applies.
    expect(mode).toMatch(
      /whenBootDone\(\(\) => \{[\s\S]*?this\.state\.mode === "auto"[\s\S]*?this\.speak\(line\.text, line\.meta\)/,
    );
    expect(mode).toMatch(/\.slice\(-3\)/);
    expect(mode.match(/keepWhileBooting: true/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it("leaving Auto drops what was kept", () => {
    expect(mode).toMatch(
      /this\.autoCheckWaiting = false;\s*this\.dropHeldStart\(\);\s*this\.dropBootLines\(\);/,
    );
  });

  it("a failed Auto start says one failure line through the normal path (caption, once per cause, spoken)", () => {
    expect(mode).toMatch(
      /this\.reportFailure\(missing, "Local speech recognition not installed"\)/,
    );
    expect(mode).toMatch(
      /private reportFailure\([\s\S]*?this\.caption\("friday", spokenLine\);[\s\S]*?mayAnnounce\(cause, this\.spokenCauses\)[\s\S]*?this\.speak\(spokenLine, \{ keepWhileBooting: true \}\)/,
    );
  });
});

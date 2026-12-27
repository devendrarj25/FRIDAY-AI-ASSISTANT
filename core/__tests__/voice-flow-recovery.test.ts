/**
 * One spoken turn end to end: a hung speaker is rescued, a hung clip has a deadline, a voice turn does not wait for
 * the catalogue or a live probe, the saved speaker follows a device change, and the silent self-check says in plain
 * words what was spoken and heard. Pure helpers and source contracts only: no audio, no network, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  SPEAKER_HUNG_AFTER_MS,
  superviseVoice,
  type SupervisorInput,
} from "../../src/lib/friday/voice-supervisor";
import {
  PLAYBACK_GRACE_MS,
  PLAYBACK_MAX_MS,
  PLAYBACK_UNKNOWN_LENGTH_MS,
  playbackDeadlineMs,
} from "../../src/lib/friday/voice-engine/playback-deadline";
import { instantAckAdvice, earlyStartRows } from "../../src/lib/friday/voice-diagnostics-rows";
import { LatencyMonitor } from "../../src/lib/friday/voice-engine/latency-monitor";

const req = createRequire(import.meta.url);
const verify = req("../../electron/voice-verify.cjs");
const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const base: SupervisorInput = {
  mode: "auto",
  paused: false,
  state: "SPEAKING",
  ageMs: 60_000,
  brainActive: false,
  speechQueued: true,
  speaking: true,
  downloading: false,
};

describe("a hung speaker is rescued even with the speaking guard up", () => {
  it("acts when the guard is up, replies wait and no sound came for 45 s", () => {
    const verdict = superviseVoice({ ...base, silentMs: SPEAKER_HUNG_AFTER_MS + 5_000 });
    expect(verdict).toMatchObject({ act: true, remedy: "restart-tts", fault: "tts-engine-fail" });
  });

  it("never cuts a reply that is really sounding or only between two clauses", () => {
    expect(superviseVoice({ ...base, silentMs: 5_000 })).toEqual({ act: false });
    expect(superviseVoice({ ...base, silentMs: SPEAKER_HUNG_AFTER_MS - 1 })).toEqual({
      act: false,
    });
  });

  it("with no sound ever stamped it behaves as before and leaves a speaking guard alone", () => {
    expect(superviseVoice({ ...base })).toEqual({ act: false });
  });

  it("a hung guard with nothing waiting is released, not left Speaking", () => {
    const verdict = superviseVoice({
      ...base,
      speechQueued: false,
      silentMs: SPEAKER_HUNG_AFTER_MS + 1,
    });
    expect(verdict).toMatchObject({ act: true, remedy: "release" });
  });

  it("waiting replies without the guard still need the same silence", () => {
    expect(superviseVoice({ ...base, speaking: false, silentMs: 10_000 })).toEqual({ act: false });
    expect(
      superviseVoice({ ...base, speaking: false, silentMs: SPEAKER_HUNG_AFTER_MS }),
    ).toMatchObject({ act: true, remedy: "restart-tts" });
  });
});

describe("the supervisor's remedies end in a true state", () => {
  const source = read("src/lib/friday/assistant-mode.ts");
  const tick = source.slice(source.indexOf("private superviseTick()"));
  const tickBody = tick.slice(0, tick.indexOf("private ttsFailStreak"));

  it("passes the sound clock to the supervisor", () => {
    expect(tickBody).toContain("lastSoundAt()");
    expect(tickBody).toMatch(/silentMs: now - soundAt/);
  });

  it("lets go of the playback before it says Listening (release and restart-tts)", () => {
    expect(tickBody).toMatch(
      /verdict\.remedy === "release" \|\| verdict\.remedy === "restart-tts"\)\s*this\.dropPlayback\(false, "show"\)/,
    );
    expect(tickBody.indexOf('this.dropPlayback(false, "show")')).toBeLessThan(
      tickBody.indexOf("this.forceListening(verdict.reason)"),
    );
  });

  it("never forces Listening over a closed microphone", () => {
    const force = source.slice(source.indexOf("private forceListening(reason: string)"));
    const body = force.slice(0, force.indexOf("private lastCheck"));
    expect(body).toMatch(/if \(!this\.state\.micReady\) \{\s*this\.to\("mic-failed"\)/);
    expect(body.indexOf('this.to("mic-failed")')).toBeLessThan(
      body.indexOf('this.state.voiceState = "LISTENING"'),
    );
  });

  it("tells the owner once when a clip was cut at its deadline", () => {
    expect(source).toContain("takePlaybackStallNote()");
  });
});

describe("a clip played through the audio element has a deadline", () => {
  it("is the clip's own length plus the grace, and a fixed wait while the length is unknown", () => {
    expect(playbackDeadlineMs(2)).toBe(2_000 + PLAYBACK_GRACE_MS);
    expect(playbackDeadlineMs(12.5)).toBe(12_500 + PLAYBACK_GRACE_MS);
    for (const unknown of [Number.NaN, Number.POSITIVE_INFINITY, 0, -3]) {
      expect(playbackDeadlineMs(unknown)).toBe(PLAYBACK_UNKNOWN_LENGTH_MS);
    }
  });

  it("is capped, whatever the element claims", () => {
    expect(playbackDeadlineMs(10_000_000)).toBe(PLAYBACK_MAX_MS);
  });

  it("is armed in playBase64, re-armed when the length arrives and cleared with the clip", () => {
    const lib = read("src/lib/friday/voice-library.ts");
    const play = lib.slice(lib.indexOf("function playBase64("));
    const body = play.slice(0, play.indexOf("Raw-sample playback"));
    expect(body).toContain("playbackDeadlineMs(Number(audio.duration))");
    expect(body).toContain('"loadedmetadata"');
    expect(body).toContain('"durationchange"');
    expect(body).toContain("clearTimeout(deadline)");
    expect(body).toContain("playbackStall = PLAYBACK_STALL_NOTE");
  });
});

describe("the saved speaker follows a device change", () => {
  it("the debounced devicechange handler re-applies the saved speaker after reading the list", () => {
    const source = read("src/lib/friday/assistant-mode.ts");
    const handler = source.slice(source.indexOf('addEventListener?.("devicechange"'));
    const body = handler.slice(0, handler.indexOf("if (this.state.mode"));
    expect(body).toMatch(/refreshOutputDevices\(\)\s*\.then\(\(\) => applySpeakerChoice\(\)\)/);
  });
});

describe("a voice turn does not wait for the catalogue or a live probe", () => {
  const main = read("electron/main.cjs");
  const start = main.indexOf("async function resolveChatModels(");
  const body = main.slice(start, main.indexOf("return plan.models;", start));

  it("reads the last catalogue and refreshes it behind the turn", () => {
    expect(body).toContain('const spoken = extraOptions.surface === "voice";');
    expect(body).toMatch(/if \(warmCatalogue\) void refreshRoutable\(\)/);
    expect(body).toMatch(/warmCatalogue \? routableCache : await refreshRoutable\(\)/);
  });

  it("only a live catalogue that was not invalidated counts as warm: a policy, tier or billing change is honoured on a spoken turn", () => {
    expect(body).toMatch(
      /const warmCatalogue =\s*spoken && routableLive && routableCache\.at > 0 && routableCache\.models\.length > 0;/,
    );
    // Every change that must take effect now zeroes `at`; the boot snapshot never sets the live flag.
    expect(main).toContain("let routableLive = false;");
    expect(main.match(/routableLive = true;/g)).toHaveLength(1);
    expect(
      main.match(/routableCache = \{ \.\.\.routableCache, at: 0 \};/g)!.length,
    ).toBeGreaterThanOrEqual(4);
    const seed = main.slice(
      main.indexOf("function seedCatalogueFromDisk"),
      main.indexOf("function", main.indexOf("function seedCatalogueFromDisk") + 10),
    );
    expect(seed).not.toContain("routableLive");
  });

  it("starts the live probe without awaiting it on a voice turn and keeps awaiting it on a typed one", () => {
    expect(body).toMatch(
      /if \(spoken\) \{[\s\S]*void modelsApi\s*\.lazyVerifyForRoute\(models, routeOptions\)/,
    );
    expect(body).toMatch(
      /\} else \{\s*await modelsApi\.lazyVerifyForRoute\(models, routeOptions\);/,
    );
  });

  it("syncs the kernel mirror again when the background probe settles, so its billing firewall matches", () => {
    const spokenBranch = body.slice(body.indexOf("if (spoken) {"), body.indexOf("} else {"));
    expect(spokenBranch).toMatch(/\.then\(async \(\) => \{\s*await syncKernelModels\(\);\s*\}\)/);
    expect(spokenBranch).toContain(".catch(");
  });

  it("keeps both firewalls on the path: the router still gets the allow facts after the sync", () => {
    expect(body).toContain("firewallAllowsPaid: unlocked.allowed === true");
    expect(body).toContain("budgetAllows: budget.allows");
    expect(body.indexOf("await syncKernelModels();\n  const settings")).toBeGreaterThan(0);
  });
});

describe("the silent self-check says in plain words what was spoken and heard", () => {
  const speak = async () => ({ ok: true, pcm: Buffer.alloc(48_000), sampleRate: 24_000 });

  it("names the phrase, the silence of the check and what the ear read back", async () => {
    const loop = await verify.loopbackHearing({
      speakPcm: speak,
      transcribe: async () => ({
        ok: true,
        text: "Friday what time is it",
        engine: "faster-whisper",
      }),
    });
    const line: string = verify.loopbackSummary(loop);
    expect(line).toContain("faster-whisper");
    expect(line).toContain("Friday, what time is it");
    expect(line).toContain("silently (no speaker, no microphone)");
    expect(line).toContain('read it back as "Friday what time is it"');
  });

  it("says plainly when the ear returned no words", async () => {
    const loop = await verify.loopbackHearing({
      speakPcm: speak,
      transcribe: async () => ({ ok: true, text: "", engine: "faster-whisper" }),
    });
    expect(verify.loopbackSummary(loop)).toContain("returned no words for it");
  });

  it("is the detail of the transcription row Voice diagnostics prints", () => {
    const src = read("electron/voice-verify.cjs");
    expect(src).toMatch(/detail: answered\s*\? loopbackSummary\(loop\)/);
    const ui = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(ui).toContain("assistantMode.verifyVoiceRuntime()");
    expect(ui).toContain("{check.label} — {check.detail}");
  });
});

describe("the diagnostics suggest the instant acknowledgement only on measured, over-budget turns", () => {
  const slow = () => {
    const monitor = new LatencyMonitor();
    for (const ms of [1_400, 1_600, 1_500]) monitor.record("budget.firstSound", ms);
    return monitor;
  };

  it("says nothing before a turn was measured or while the turns fit the budget", () => {
    expect(instantAckAdvice({ instantAck: false }, new LatencyMonitor())).toBe("");
    const fast = new LatencyMonitor();
    for (const ms of [500, 600, 700]) fast.record("budget.firstSound", ms);
    expect(instantAckAdvice({ instantAck: false }, fast)).toBe("");
  });

  it("names the typical time and the switch when the turns are over the budget and the switch is off", () => {
    const line = instantAckAdvice({ instantAck: false }, slow());
    expect(line).toContain("1500 ms typical");
    expect(line).toContain("Instant acknowledgement");
  });

  it("says nothing when it is already on, and adds one row at the end otherwise (the first three stay)", () => {
    expect(instantAckAdvice({ instantAck: true }, slow())).toBe("");
    const on = earlyStartRows({ instantAck: true }, slow());
    const off = earlyStartRows({ instantAck: false }, slow());
    expect(on).toHaveLength(3);
    expect(off).toHaveLength(4);
    expect(off[3]?.label).toBe("turn timing advice");
  });
});

describe("the documents tell the truth", () => {
  const doc = read("docs/FRIDAY_VOICE_ENGINE.md");

  it("no longer claims an 800 ms first-word budget enforced in main.cjs", () => {
    expect(doc).not.toContain("the 800 ms first-word budget still applies");
    expect(doc).toContain("per-candidate first-delta deadline");
  });

  it("names Sarvam as a connected, paid-gated ear and Windows speech as unable to start Auto", () => {
    expect(doc).toMatch(/ears OpenAI, Groq and Sarvam \(connected/);
    expect(doc).toContain("it cannot start Auto");
  });
});

/**
 * The listening plan on the Settings page and in the Doctor: the select options and the patches they write (pure),
 * the Doctor rows (a missing measurement is a Warning, never a pass), and the bar a voice must clear while she speaks.
 */
import { describe, expect, it } from "vitest";
import {
  ECHO_OPTIONS,
  installIdFor,
  listeningAutoPatch,
  noiseOptions,
  pickPatch,
  picksOf,
  sourceLabel,
  summaryRows,
  TUNING_OPTIONS,
} from "../../src/components/friday/settings/voice-audio-plan-model";
import { advanceVad } from "../../src/lib/friday/voice-audio";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import {
  NO_FACTS,
  planAudio,
  type AudioFacts,
  type OwnerAudio,
} from "../../src/lib/friday/voice-engine/audio-plan";
import { audioPlanRows, type PlanRowView } from "../../src/lib/friday/voice-engine/audio-plan-rows";
import { DEFAULT_AUDIO_TUNING } from "../../src/lib/friday/voice-engine/latency-tuner";
import { voiceLayerChecks } from "../../src/lib/friday/voice-doctor";

const facts = (patch: Partial<AudioFacts> = {}): AudioFacts => ({
  ...NO_FACTS,
  probed: true,
  desktop: true,
  hardware: { cpuClass: "mid", threads: 8, ramGb: 16, gpu: false },
  inputLabel: "Microphone Array",
  outputLabel: "Speakers (Realtek)",
  plannedSize: "small",
  usableSizes: ["small"],
  installed: { "denoise-gtcrn": null, "denoise-dpdfnet": "1" },
  ...patch,
});
const owner: OwnerAudio = {
  echo: "auto",
  noise: "auto",
  vad: "auto",
  classifier: "shadow",
  eagerness: "normal",
  sttSize: "auto",
  tuningPin: "auto",
  tuning: { ...DEFAULT_AUDIO_TUNING },
};

describe("the select options", () => {
  const voice = { ...DEFAULT_PREFERENCES.voice };
  it("offer Auto first for every row and read Auto on a fresh install", () => {
    expect(ECHO_OPTIONS[0]?.value).toBe("auto");
    expect(TUNING_OPTIONS[0]?.value).toBe("auto");
    expect(noiseOptions(facts())[0]?.value).toBe("auto");
    expect(picksOf(voice)).toEqual({ echo: "auto", noise: "auto", tuning: "auto" });
  });
  it("list every engine FRIDAY has and say whether each is ready, needs a download, or is not on this PC", () => {
    const byValue = Object.fromEntries(noiseOptions(facts()).map((o) => [o.value, o.state]));
    expect(byValue).toMatchObject({
      auto: "ready",
      browser: "ready",
      off: "ready",
      gtcrn: "needs-download",
      dpdfnet2: "ready",
    });
    // RNNoise is gone from the picks: nothing ships or runs it.
    expect(Object.keys(byValue)).not.toContain("rnnoise");
    const preview = Object.fromEntries(
      noiseOptions(facts({ desktop: false })).map((o) => [o.value, o.state]),
    );
    expect(preview["gtcrn"]).toBe("not-on-this-pc");
    expect(preview["dpdfnet2"]).toBe("not-on-this-pc");
    const unread = Object.fromEntries(
      noiseOptions(facts({ installed: null })).map((o) => [o.value, o.state]),
    );
    expect(unread["gtcrn"]).toBe("ready");
  });
  it("name the Install Manager id of each engine that has one", () => {
    expect(installIdFor("gtcrn")).toBe("denoise-gtcrn");
    expect(installIdFor("dpdfnet2")).toBe("denoise-dpdfnet");
  });
  it("write a patch for each known word and refuse an unknown one", () => {
    expect(pickPatch("echo", "off", voice)?.audioPins.echo).toBe("off");
    expect(pickPatch("echo", "own", voice)?.echoReference).toBe(true);
    expect(pickPatch("noise", "gtcrn", voice)?.ears?.["denoise"]).toBe("gtcrn");
    expect(pickPatch("noise", "browser", voice)?.audioPins.noise).toBe("browser");
    expect(pickPatch("tuning", "frozen", voice)?.audioPins.tuning).toBe("frozen");
    expect(pickPatch("echo", "bogus", voice)).toBeNull();
    expect(pickPatch("noise", "dolby", voice)).toBeNull();
    expect(pickPatch("tuning", "sometimes", voice)).toBeNull();
  });
  it("put echo, noise and tuning back on Auto in one patch and leave the rest of the ears alone", () => {
    const pinned = {
      ...voice,
      echoReference: true,
      noiseSuppression: false,
      audioPins: {
        v: 1 as const,
        echo: "off" as const,
        noise: "browser" as const,
        tuning: "frozen" as const,
      },
      ears: { ...voice.ears, denoise: "gtcrn" as const, pcAudioRef: true, hpf: false },
    };
    const patch = listeningAutoPatch(pinned);
    expect(patch).toMatchObject({
      echoReference: false,
      noiseSuppression: true,
      audioPins: { echo: "auto", noise: "auto", tuning: "auto" },
    });
    expect(patch.ears["denoise"]).toBe("off");
    expect(patch.ears["pcAudioRef"]).toBe(false);
    expect(patch.ears["hpf"]).toBe(false);
  });
  it("show every choice in force with its source", () => {
    const plan = planAudio(facts(), { ...owner, echo: "off" });
    const rows = summaryRows(plan);
    expect(rows.map((r) => r.id)).toEqual(["echo", "noise", "vad", "classifier", "wait", "size"]);
    expect(rows[0]).toMatchObject({ source: "owner", value: "off" });
    expect(sourceLabel(rows[0]!)).toBe("Your pick");
    expect(sourceLabel(rows[1]!)).toBe("Auto");
  });
});

describe("the Doctor rows", () => {
  const view = (patch: Partial<PlanRowView> = {}, f = facts(), mine = owner): PlanRowView => ({
    plan: planAudio(f, mine),
    probe: "ready",
    problems: [],
    tuning: { ...DEFAULT_AUDIO_TUNING },
    echo: null,
    ...patch,
  });
  const byId = (rows: ReturnType<typeof audioPlanRows>) =>
    Object.fromEntries(rows.map((r) => [r.id, r]));

  it("says a PC that was not read, and a measurement nobody made, is a Warning, not a pass", () => {
    const rows = byId(audioPlanRows(view({ probe: "idle" })));
    expect(rows["audio-plan"]?.state).toBe("warn");
    expect(rows["audio-plan"]?.value).toContain("not been read");
    expect(rows["audio-tuning"]?.state).toBe("warn");
    expect(rows["audio-tuning"]?.value).toContain("No turn has been measured");
  });
  it("is Ready for a read PC with a normal gate, and names the part that could not be read", () => {
    const ok = byId(audioPlanRows(view({}, facts({ trackEcho: true }))));
    expect(ok["audio-plan"]?.state).toBe("ok");
    expect(ok["audio-echo"]?.state).toBe("ok");
    const partial = byId(audioPlanRows(view({ probe: "partial", problems: ["devices: gone"] })));
    expect(partial["audio-plan"]?.state).toBe("warn");
    expect(partial["audio-plan"]?.value).toContain("devices: gone");
  });
  it("warns on a raised gate and carries the advice as a step", () => {
    const rows = byId(audioPlanRows(view({}, facts({ trackEcho: false }))));
    expect(rows["audio-echo"]?.state).toBe("warn");
    expect(rows["audio-echo"]?.steps?.[0]).toContain("headset");
  });
  it("reports the subtractor counters, and says a fallen-back one passes sound through", () => {
    const working = byId(
      audioPlanRows(
        view(
          { echo: { cancelledFrames: 40, reductionDb: 12.34, fellBack: false } },
          facts({ trackEcho: true }),
        ),
      ),
    );
    expect(working["audio-echo"]?.value).toContain("40 frames");
    expect(working["audio-echo"]?.value).toContain("12.3 dB");
    expect(working["audio-echo"]?.value).toContain("a real room is not measured");
    const failed = byId(
      audioPlanRows(view({ echo: { cancelledFrames: 0, reductionDb: null, fellBack: true } })),
    );
    expect(failed["audio-echo"]?.value).toContain("passes the sound through");
  });
  it("warns when a loud room has no clean-up engine to use, naming the download", () => {
    const loud = { ...owner, tuning: { ...DEFAULT_AUDIO_TUNING, noisyRoom: true } };
    const f = facts({
      hardware: { cpuClass: "mid", threads: 8, ramGb: 16, gpu: false },
      cleanupProblems: {},
      installed: { "denoise-gtcrn": null },
    });
    const rows = byId(audioPlanRows(view({}, f, loud)));
    expect(rows["audio-noise"]?.state).toBe("warn");
    expect(rows["audio-noise"]?.value).toContain("Download FRIDAY Denoise Lite");
  });
  it("shows the measured figures and the steps taken", () => {
    const tuning = {
      ...DEFAULT_AUDIO_TUNING,
      sizeStep: -1,
      measured: {
        decodes: 8,
        decodeMsP50: 820,
        rtfP50: 0.4,
        firstPartialMsP50: 300,
        endWaitMsP50: 640,
        turns: 12,
        falseCutRate: 0.08,
      },
    };
    const row = byId(audioPlanRows(view({ tuning })))["audio-tuning"];
    expect(row?.state).toBe("ok");
    expect(row?.value).toContain("820 ms");
    expect(row?.value).toContain("8% closed too early");
    expect(row?.value).toContain("ear size -1");
  });
  it("reaches the Doctor list as voice rows with no fix button", () => {
    const rows = voiceLayerChecks(
      {},
      {
        prefs: DEFAULT_PREFERENCES.voice.ears,
        stats: null,
        plan: view(),
      },
    );
    const ids = rows.map((r) => r.id);
    for (const id of [
      "voice:audio-plan",
      "voice:audio-echo",
      "voice:audio-noise",
      "voice:audio-tuning",
    ]) {
      expect(ids).toContain(id);
    }
    expect(rows.find((r) => r.id === "voice:audio-tuning")?.status).toBe("Warning");
    expect(rows.every((r) => r.fixable === false)).toBe(true);
    const without = voiceLayerChecks({}, { prefs: DEFAULT_PREFERENCES.voice.ears, stats: null });
    expect(without.map((r) => r.id)).not.toContain("voice:audio-plan");
  });
});

describe("the bar a voice must clear while she speaks", () => {
  const step = (guardBoost: number | undefined, level: number, voiceFrames = 20) =>
    advanceVad({
      level,
      noiseFloor: 0.01,
      voiceFrames,
      speakingGuard: true,
      ducked: false,
      ...(guardBoost !== undefined ? { guardBoost } : {}),
    });
  it("is unchanged without a boost and with a boost of 1", () => {
    expect(step(undefined, 0.05).threshold).toBe(step(1, 0.05).threshold);
  });
  it("rises with the boost, so a faint echo no longer counts and a close loud voice still does", () => {
    const normal = step(1, 0.05).threshold;
    const careful = step(1.35, 0.05).threshold;
    const strict = step(1.8, 0.05).threshold;
    expect(careful).toBeGreaterThan(normal);
    expect(strict).toBeGreaterThan(careful);
    // One frame short of the usual start (8 frames) and of the strict start (11 frames).
    expect(step(1, 0.05, 7).speech).toBe(true);
    expect(step(1.8, 0.05, 7).speech).toBe(false);
    expect(step(1.8, 0.9, 10).speech).toBe(true);
    // A level under the raised bar does not count as voice at all.
    expect(step(1.8, 0.04, 7).voiceFrames).toBeLessThan(7);
  });
  it("needs more frames of voice to start while she speaks, and does not touch the bar when she is not speaking", () => {
    const quiet = advanceVad({
      level: 0.05,
      noiseFloor: 0.01,
      voiceFrames: 0,
      speakingGuard: false,
      ducked: false,
    });
    const boosted = advanceVad({
      level: 0.05,
      noiseFloor: 0.01,
      voiceFrames: 0,
      speakingGuard: false,
      ducked: false,
      guardBoost: 3,
    });
    expect(boosted.threshold).toBe(quiet.threshold);
    const frames = (boost: number) => {
      let n = 0;
      let v = 0;
      let mem: ReturnType<typeof advanceVad>["memory"] | undefined;
      for (; n < 40; n += 1) {
        const s = advanceVad({
          level: 0.9,
          noiseFloor: 0.01,
          voiceFrames: v,
          speakingGuard: true,
          ducked: false,
          guardBoost: boost,
          ...(mem ? { memory: mem } : {}),
        });
        v = s.voiceFrames;
        mem = s.memory;
        if (s.speech) return n + 1;
      }
      return n;
    };
    expect(frames(1.8)).toBeGreaterThan(frames(1));
  });
  it("never lowers the bar below the usual, whatever it is given", () => {
    expect(step(0.2, 0.05).threshold).toBe(step(1, 0.05).threshold);
    expect(step(50, 0.05).threshold).toBe(step(3, 0.05).threshold);
  });
});

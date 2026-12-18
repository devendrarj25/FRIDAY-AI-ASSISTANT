/**
 * The listening plan: the PC class, the sound route, the echo and noise choices with their reasons, the fallback gate
 * when no echo cancellation is working, the owner's picks winning, and the measured clean-up trouble. Facts only:
 * no device, no CPU, no clock.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyPc,
  classifyRoute,
  cleanupAvailable,
  cleanupTrouble,
  CLEANUP_MAX_RTF,
  echoPosture,
  frontEndOf,
  isThirdPartyMic,
  NO_FACTS,
  planAudio,
  planEcho,
  planLine,
  planNoise,
  POSTURE_BOOST,
  thirdPartySuppressors,
  type AudioFacts,
  type OwnerAudio,
} from "../../src/lib/friday/voice-engine/audio-plan";
import { CLEANUP_ENGINES } from "../../src/lib/friday/voice-engine/audio-pins";
import { DEFAULT_AUDIO_TUNING } from "../../src/lib/friday/voice-engine/latency-tuner";

const strongPc = { cpuClass: "high" as const, threads: 16, ramGb: 32, gpu: true };
const midPc = { cpuClass: "mid" as const, threads: 8, ramGb: 16, gpu: false };
const weakPc = { cpuClass: "low" as const, threads: 4, ramGb: 4, gpu: false };

const facts = (patch: Partial<AudioFacts> = {}): AudioFacts => ({
  ...NO_FACTS,
  probed: true,
  desktop: true,
  hardware: midPc,
  inputLabel: "Microphone Array (Realtek)",
  outputLabel: "Speakers (Realtek)",
  plannedSize: "small",
  usableSizes: ["tiny", "base", "small"],
  installed: { "denoise-gtcrn": "1", "denoise-dpdfnet": null, "silero-vad": "1" },
  ...patch,
});

const mine = (patch: Partial<OwnerAudio> = {}): OwnerAudio => ({
  echo: "auto",
  noise: "auto",
  vad: "auto",
  classifier: "shadow",
  eagerness: "normal",
  sttSize: "auto",
  tuningPin: "auto",
  tuning: { ...DEFAULT_AUDIO_TUNING },
  ...patch,
});

describe("the PC class", () => {
  it("is weak on a low-class CPU, 4 threads or under 8 GB, and names why", () => {
    expect(classifyPc(weakPc).pcClass).toBe("weak");
    expect(classifyPc({ ...midPc, threads: 4 }).reason).toContain("4 processor threads");
    expect(classifyPc({ ...midPc, ramGb: 6 }).pcClass).toBe("weak");
    expect(classifyPc({ ...midPc, cpuClass: "low" }).reason).toContain("low-class");
  });
  it("is strong only with a high-class CPU or a GPU and room to spare, else standard", () => {
    expect(classifyPc(strongPc).pcClass).toBe("strong");
    expect(classifyPc({ ...strongPc, ramGb: 8 }).pcClass).toBe("standard");
    expect(classifyPc(midPc).pcClass).toBe("standard");
    expect(classifyPc({ cpuClass: "high", threads: 4, ramGb: 32, gpu: true }).pcClass).toBe("weak");
  });
  it("draws the memory lines with the same ramSlack as the speech plan: 15.8 GB is a 16 GB PC, 7.8 GB is an 8 GB laptop", () => {
    // config/setup-thresholds.json ramSlack 0.93: strong from 16 x 0.93 = 14.88 GB, weak below 8 x 0.93 = 7.44 GB.
    expect(classifyPc({ cpuClass: "high", threads: 16, ramGb: 15.8, gpu: true }).pcClass).toBe(
      "strong",
    );
    expect(classifyPc({ cpuClass: "mid", threads: 8, ramGb: 15.8, gpu: true }).pcClass).toBe(
      "strong",
    );
    expect(classifyPc({ cpuClass: "high", threads: 16, ramGb: 14.5, gpu: true }).pcClass).toBe(
      "standard",
    );
    // A 7.8 GB reading is not weak by rounding; the threads and the processor class still decide.
    expect(classifyPc({ cpuClass: "mid", threads: 8, ramGb: 7.8, gpu: false }).pcClass).toBe(
      "standard",
    );
    expect(classifyPc({ cpuClass: "mid", threads: 8, ramGb: 7.2, gpu: false }).pcClass).toBe(
      "weak",
    );
    expect(
      JSON.parse(readFileSync(resolve(__dirname, "../../config/setup-thresholds.json"), "utf8"))
        .ramSlack,
    ).toBe(0.93);
  });
  it("is unknown when nothing could be read, and never guesses", () => {
    expect(classifyPc(null).pcClass).toBe("unknown");
    expect(classifyPc({ cpuClass: null, threads: null, ramGb: null, gpu: null }).pcClass).toBe(
      "unknown",
    );
  });
});

describe("the sound route", () => {
  const route = (inputLabel: string, outputLabel: string, trackRate: number | null = null) =>
    classifyRoute({ inputLabel, outputLabel, trackRate }).route;
  it("reads a headset by its output, a Bluetooth call profile by its rate, speakers otherwise", () => {
    expect(route("Microphone Array", "Headphones (Realtek)")).toBe("headset");
    expect(route("Headset Microphone (USB)", "")).toBe("headset");
    expect(route("Headset Hands-Free (Bluetooth)", "Headset (Bluetooth)", 16000)).toBe(
      "bluetooth-call",
    );
    expect(route("Microphone Array", "Speakers (Realtek)")).toBe("speakers");
    expect(route("USB Microphone", "LG HDMI Monitor")).toBe("speakers");
    expect(route("Microphone", "Something Else")).toBe("speakers");
  });
  it("is unknown while no device name is available", () => {
    expect(route("", "")).toBe("unknown");
  });
});

describe("third-party suppressors", () => {
  it("are found by the name of a virtual microphone", () => {
    expect(isThirdPartyMic("Microphone (NVIDIA Broadcast)")).toBe(true);
    expect(isThirdPartyMic("Krisp Microphone")).toBe(true);
    expect(isThirdPartyMic("Microphone Array (Realtek)")).toBe(false);
    expect(thirdPartySuppressors(["Microphone Array", "Krisp Microphone", "Headset Mic"])).toEqual([
      "Krisp Microphone",
    ]);
  });
});

describe("the echo choice", () => {
  it("is the browser's control on a headset, whatever the PC", () => {
    const d = planEcho(facts(), "headset", "strong", "auto");
    expect(d).toMatchObject({ value: "browser", source: "auto" });
    expect(d.reason).toContain("headset");
  });
  it("subtracts her own voice on speakers on a PC that can spare it, and says why", () => {
    for (const pc of ["standard", "strong", "unknown"] as const) {
      const d = planEcho(facts(), "speakers", pc, "auto");
      expect(d.value).toBe("own");
      expect(d.reason).toContain("memory only");
    }
    expect(planEcho(facts(), "unknown", "standard", "auto").value).toBe("own");
  });
  it("keeps the browser's control on a weak PC and without the raw-sample player", () => {
    expect(planEcho(facts(), "speakers", "weak", "auto").value).toBe("browser");
    expect(planEcho(facts({ pcmPlayback: false }), "speakers", "strong", "auto").value).toBe(
      "browser",
    );
  });
  it("is what it was before until the PC is read", () => {
    const d = planEcho({ ...NO_FACTS }, "speakers", "strong", "auto");
    expect(d.value).toBe("browser");
    expect(d.reason).toContain("not been read");
  });
  it("lets the owner's pick win, and says what happens when it cannot work here", () => {
    expect(planEcho(facts(), "headset", "weak", "own")).toMatchObject({
      value: "own",
      source: "owner",
      note: "",
    });
    expect(planEcho(facts(), "speakers", "strong", "off")).toMatchObject({
      value: "off",
      source: "owner",
    });
    const noTap = planEcho(facts({ pcmPlayback: false }), "speakers", "strong", "own");
    expect(noTap.source).toBe("owner");
    expect(noTap.note).toContain("browser's own control is used instead");
    const noDesktop = planEcho(facts({ desktop: false }), "speakers", "strong", "pc");
    expect(noDesktop.note).toContain("desktop app");
  });
  it("honours a stored pick before the PC is read, as before", () => {
    const d = planEcho({ ...NO_FACTS }, "unknown", "unknown", "pc");
    expect(d).toMatchObject({ value: "pc", source: "owner", note: "" });
  });
});

describe("the fallback gate while she speaks", () => {
  const live = (referenceTrusted: boolean, fellBack = false) => ({ referenceTrusted, fellBack });
  const posture = (
    route: "headset" | "speakers" | "bluetooth-call" | "unknown",
    choice: "off" | "browser" | "own" | "pc" | "both",
    trackEcho: boolean | null,
    l = live(false),
  ) => echoPosture({ route, choice, trackEcho, live: l });

  it("is normal on a headset, with a trusted subtractor, or when the browser reports cancellation", () => {
    expect(posture("headset", "browser", false).level).toBe("normal");
    expect(posture("bluetooth-call", "off", null).level).toBe("normal");
    expect(posture("speakers", "own", false, live(true)).level).toBe("normal");
    expect(posture("speakers", "browser", true).level).toBe("normal");
  });
  it("is careful when the browser does not say whether it cancels echo", () => {
    const p = posture("speakers", "browser", null);
    expect(p.level).toBe("careful");
    expect(p.guardBoost).toBe(POSTURE_BOOST.careful);
    expect(p.closeTalkerOnly).toBe(false);
  });
  it("is strict with advice when nothing cancels echo: the browser reports off, or echo control is off", () => {
    const p = posture("speakers", "browser", false);
    expect(p.level).toBe("strict");
    expect(p.guardBoost).toBe(POSTURE_BOOST.strict);
    expect(p.closeTalkerOnly).toBe(true);
    expect(p.advice).toContain("headset");
    expect(p.nonVoiceInterrupts).toEqual(["the Stop button", "the tray menu", "push-to-talk"]);
    expect(posture("speakers", "off", true).level).toBe("strict");
    expect(posture("unknown", "browser", false).level).toBe("strict");
  });
  it("does not trust a subtractor that fell back or has not converged", () => {
    expect(posture("speakers", "own", false, live(false)).level).toBe("strict");
    const failed = posture("speakers", "own", false, live(true, true));
    expect(failed.level).toBe("strict");
    expect(failed.reason).toContain("stopped itself");
  });
  it("only ever raises the bar, never lowers it below the usual", () => {
    for (const level of Object.values(POSTURE_BOOST)) expect(level).toBeGreaterThanOrEqual(1);
    expect(POSTURE_BOOST.normal).toBe(1);
    expect(POSTURE_BOOST.careful).toBeLessThan(POSTURE_BOOST.strict);
  });
  it("is left alone until the PC has been read", () => {
    const p = echoPosture({
      route: "speakers",
      choice: "off",
      trackEcho: false,
      live: live(false),
      probed: false,
    });
    expect(p.level).toBe("normal");
  });
});

describe("the noise choice", () => {
  const noise = (
    f: AudioFacts,
    pc: "weak" | "standard" | "strong",
    pick: "auto" | "browser" | "off" | "gtcrn" | "dpdfnet2",
    noisy: boolean,
    third = false,
  ) => planNoise(f, pc, pick, noisy, third);

  it("uses the browser's filter alone in a quiet room, and says a copy can hurt clean sound", () => {
    const { decision } = noise(facts(), "strong", "auto", false);
    expect(decision).toMatchObject({ value: "browser", source: "auto" });
    expect(decision.reason).toContain("quiet");
  });
  it("adds the best clean-up engine that is ready in a loud room, by PC class", () => {
    const f = facts({ installed: { "denoise-gtcrn": "1", "denoise-dpdfnet": "1" } });
    expect(noise(f, "strong", "auto", true).decision.value).toBe("dpdfnet2");
    // A light PC gets the 0.5 MB engine setup downloads for every profile; RNNoise is not an engine here any more.
    expect(noise(f, "weak", "auto", true).decision.value).toBe("gtcrn");
    expect(noise(f, "standard", "auto", true).decision.value).toBe("gtcrn");
  });
  it("never names RNNoise: a weak PC with only the large engine on disk is told to download the small one", () => {
    const large = facts({ installed: { "denoise-gtcrn": null, "denoise-dpdfnet": "1" } });
    const r = noise(large, "weak", "auto", true);
    expect(r.decision.value).toBe("browser");
    expect(r.suggest).toBe("gtcrn");
    expect(JSON.stringify(r)).not.toMatch(/rnnoise/i);
  });
  it("falls to the engine that is on disk, then to the browser's filter, and suggests the missing download", () => {
    const only = facts({ installed: { "denoise-gtcrn": "1", "denoise-dpdfnet": null } });
    expect(noise(only, "strong", "auto", true).decision.value).toBe("gtcrn");
    const none = facts({ installed: { "denoise-gtcrn": null, "denoise-dpdfnet": null } });
    const missing = noise(none, "standard", "auto", true);
    expect(missing.decision.value).toBe("browser");
    expect(missing.suggest).toBe("gtcrn");
    const browser = facts({ desktop: false });
    const r = noise(browser, "strong", "auto", true);
    expect(r.decision.value).toBe("browser");
    expect(r.suggest).toBeNull();
  });
  it("suggests a download in a loud room when the model is missing on a desktop, and says the engine that failed was skipped", () => {
    const f = facts({
      installed: { "denoise-gtcrn": null, "denoise-dpdfnet": null },
      cleanupProblems: { dpdfnet2: "it did not start" },
    });
    // A standard PC never tries dpdfnet2, so the skip note is only for a strong one; the suggestion is the small engine.
    const strong = noise(f, "strong", "auto", true);
    expect(strong.decision.reason).toContain("skipped");
    expect(strong.suggest).toBe("gtcrn");
    const r = noise(f, "standard", "auto", true);
    expect(r.decision.value).toBe("browser");
    expect(r.suggest).toBe("gtcrn");
  });
  it("does not stack a second filter on a microphone a third-party suppressor already cleans", () => {
    const f = facts({ inputLabel: "Microphone (NVIDIA Broadcast)" });
    const { decision } = noise(f, "strong", "auto", true, true);
    expect(decision).toMatchObject({ value: "off", source: "auto" });
    expect(decision.reason).toContain("NVIDIA Broadcast");
  });
  it("skips an engine measured too slow and says so", () => {
    const f = facts({
      installed: { "denoise-gtcrn": "1", "denoise-dpdfnet": "1" },
      cleanupProblems: { dpdfnet2: "it ran at 0.90 times the length of the sound" },
    });
    const { decision } = noise(f, "strong", "auto", true);
    expect(decision.value).toBe("gtcrn");
    expect(decision.reason).toContain("FRIDAY Denoise was skipped");
  });
  it("is the browser's filter until the PC is read", () => {
    expect(noise({ ...NO_FACTS }, "strong", "auto", true).decision.value).toBe("browser");
  });
  it("lets the owner's pick win, with a note and a download suggestion when its model is missing", () => {
    const f = facts({ installed: { "denoise-gtcrn": null } });
    const r = noise(f, "strong", "gtcrn", false);
    expect(r.decision).toMatchObject({ value: "gtcrn", source: "owner" });
    expect(r.decision.note).toContain("not on this PC yet");
    expect(r.suggest).toBe("gtcrn");
    expect(noise(facts(), "weak", "off", true).decision).toMatchObject({
      value: "off",
      source: "owner",
    });
    expect(noise(facts(), "weak", "browser", true).decision.reason).toContain("as it is");
  });
  it("knows whether an engine can run", () => {
    expect(CLEANUP_ENGINES).not.toContain("rnnoise");
    expect(cleanupAvailable("gtcrn", { desktop: true, installed: null })).toBeNull();
    expect(cleanupAvailable("gtcrn", { desktop: false, installed: { "denoise-gtcrn": "1" } })).toBe(
      false,
    );
    expect(
      cleanupAvailable("dpdfnet2", { desktop: true, installed: { "denoise-dpdfnet": "1" } }),
    ).toBe(true);
  });
});

describe("clean-up trouble measured at stream-open", () => {
  it("names an engine that did not start or ran too slowly", () => {
    expect(
      cleanupTrouble({ wanted: "gtcrn", engine: "passthrough", active: false, reason: "no model" }),
    ).toMatchObject({
      engine: "gtcrn",
    });
    const slow = cleanupTrouble({ engine: "dpdfnet2", active: true, rtf: CLEANUP_MAX_RTF + 0.2 });
    expect(slow?.engine).toBe("dpdfnet2");
    expect(slow?.reason).toContain("times the length");
  });
  it("is quiet for a healthy, unmeasured or unknown engine", () => {
    expect(cleanupTrouble({ engine: "gtcrn", active: true, rtf: 0.1 })).toBeNull();
    expect(cleanupTrouble({ engine: "gtcrn", active: true, rtf: null })).toBeNull();
    expect(cleanupTrouble({ engine: "other", active: false })).toBeNull();
  });
});

describe("the whole plan", () => {
  it("plans a headset on a standard PC with no subtractor and a normal gate", () => {
    const plan = planAudio(facts({ outputLabel: "Headphones (USB)" }), mine());
    expect(plan.pc.class).toBe("standard");
    expect(plan.route.kind).toBe("headset");
    expect(plan.echo.value).toBe("browser");
    expect(plan.posture.level).toBe("normal");
    expect(plan.advice).toEqual([]);
    expect(frontEndOf(plan)).toMatchObject({
      browserEcho: true,
      echoReference: false,
      pcAudioRef: false,
    });
  });
  it("plans speakers on a strong PC with the subtractor, and records every choice with its source", () => {
    const plan = planAudio(facts({ hardware: strongPc }), mine({ noise: "auto" }), {
      referenceTrusted: true,
      fellBack: false,
    });
    expect(plan.pc.class).toBe("strong");
    expect(plan.echo.value).toBe("own");
    expect(frontEndOf(plan).echoReference).toBe(true);
    const line = planLine(plan);
    expect(line).toContain("echo own (auto)");
    expect(line).toContain("PC strong");
    expect(line).toContain("gate normal");
  });
  it("records who levels the microphone in the plan line while her own voice is subtracted, and only then", () => {
    const own = planAudio(facts({ hardware: strongPc }), mine({ agc: "browser" }));
    expect(own.echo.value).toBe("own");
    expect(planLine(own)).toContain("echo own (auto) with browser gain");
    const leveled = planAudio(facts({ hardware: strongPc }), mine({ agc: "own" }));
    expect(planLine(leveled)).toContain("with own gain");
    // The browser's control alone: the gain is not part of the echo story, so the line reads as before.
    const browserOnly = planAudio(facts({ hardware: weakPc }), mine({ agc: "browser" }));
    expect(planLine(browserOnly)).not.toContain("gain");
    expect(planLine(planAudio(facts({ hardware: strongPc }), mine()))).not.toContain("gain");
  });
  it("adds the named advice when her voice and the microphone share one Bluetooth headset", () => {
    const plan = planAudio(
      facts({
        bluetoothAdvice:
          "Her voice and your microphone both use the headset. Pick the laptop microphone.",
      }),
      mine(),
    );
    expect(plan.advice).toContain(
      "Her voice and your microphone both use the headset. Pick the laptop microphone.",
    );
    expect(planAudio(facts(), mine()).advice.join(" ")).not.toContain("both use");
  });
  it("plans a weak PC on speakers with no subtractor, and a strict gate when the browser reports no cancellation", () => {
    const plan = planAudio(facts({ hardware: weakPc, trackEcho: false }), mine());
    expect(plan.pc.class).toBe("weak");
    expect(plan.echo.value).toBe("browser");
    expect(plan.posture.level).toBe("strict");
    expect(plan.advice[0]).toContain("headset");
  });
  it("advises on a Bluetooth call profile", () => {
    const plan = planAudio(
      facts({
        inputLabel: "Headset Hands-Free (Bluetooth)",
        outputLabel: "Headset (Bluetooth)",
        trackRate: 16000,
      }),
      mine(),
    );
    expect(plan.route.kind).toBe("bluetooth-call");
    expect(plan.advice.join(" ")).toContain("Bluetooth");
  });
  it("shows the owner's picks as theirs and an unused pick of a pending reader as stored", () => {
    const plan = planAudio(
      facts(),
      mine({
        echo: "off",
        noise: "off",
        vad: "energy",
        classifier: "off",
        sttSize: "medium",
        eagerness: "patient",
      }),
    );
    for (const d of [plan.echo, plan.noise, plan.vad, plan.classifier, plan.earSize]) {
      expect(d.source).toBe("owner");
    }
    expect(plan.earSize.value).toBe("medium");
    expect(frontEndOf(plan)).toMatchObject({
      browserEcho: false,
      browserNoise: false,
      earSize: null,
      classifier: "off",
    });
  });
  it("applies the measured steps to the wait and to the size on Auto only, and never when frozen", () => {
    const tuning = { ...DEFAULT_AUDIO_TUNING, sizeStep: -1, waitStep: 1 };
    const stepped = planAudio(facts(), mine({ tuning }));
    expect(stepped.earSize).toMatchObject({ value: "base", source: "auto" });
    expect(stepped.wait).toMatchObject({ value: "patient", source: "auto" });
    expect(frontEndOf(stepped)).toMatchObject({ earSize: "base", eagerness: "patient" });

    const frozen = planAudio(facts(), mine({ tuning, tuningPin: "frozen" }));
    expect(frozen.earSize.value).toBe("small");
    expect(frozen.wait.value).toBe("normal");
    expect(frontEndOf(frozen).earSize).toBeNull();

    const pinnedSize = planAudio(facts(), mine({ tuning, sttSize: "tiny" }));
    expect(pinnedSize.earSize).toMatchObject({ value: "tiny", source: "owner" });
  });
  it("keeps the planned size when the measured step has no installed size to go to", () => {
    const plan = planAudio(
      facts({ usableSizes: ["small"] }),
      mine({ tuning: { ...DEFAULT_AUDIO_TUNING, sizeStep: -1 } }),
    );
    expect(plan.earSize.value).toBe("small");
    expect(plan.earSize.reason).toContain("none is installed");
  });
  it("is, before the PC is read, exactly what the stored keys said", () => {
    const plan = planAudio({ ...NO_FACTS }, mine());
    const fe = frontEndOf(plan);
    expect(fe).toMatchObject({
      browserEcho: true,
      browserNoise: true,
      echoReference: false,
      pcAudioRef: false,
      denoise: "off",
      eagerness: "normal",
      earSize: null,
    });
    expect(plan.posture.guardBoost).toBe(1);
  });
  it("does not use an impossible pick: the readers get its fallback", () => {
    const plan = planAudio(facts({ pcmPlayback: false }), mine({ echo: "own" }));
    expect(plan.echo.note).not.toBe("");
    expect(frontEndOf(plan).echoReference).toBe(false);
    const noModel = planAudio(
      facts({ installed: { "denoise-gtcrn": null } }),
      mine({ noise: "gtcrn" }),
    );
    expect(frontEndOf(noModel).denoise).toBe("off");
  });
});

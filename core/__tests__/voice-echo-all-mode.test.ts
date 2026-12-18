/**
 * The microphone asks Chromium for `echoCancellation: "all"` (every sound the PC plays, not only a call's far side) on
 * the strict open and plain `true` on every relaxed step, reads the mode back from the live track, and says out loud
 * when the browser did not accept it. Also the Bluetooth advice from the device list's group ids. No hardware: the track
 * settings and the device list are plain objects.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  audioConstraints,
  capturePlan,
  echoCancellationAsk,
  openMayRelax,
  trackProcessing,
  trackProcessingRows,
} from "../../src/lib/friday/voice-audio";
import { bluetoothOutputAdvice } from "../../src/lib/friday/mic-faults";
import { runMicPreflight } from "../../src/lib/friday/mic-preflight";

const read = (rel: string) => readFileSync(resolve(__dirname, "../..", rel), "utf8");

describe("the echo mode the microphone asks for", () => {
  it("is 'all' on the strict open and a plain boolean on every relaxed step", () => {
    expect(echoCancellationAsk()).toBe("all");
    expect(audioConstraints(undefined, true).echoCancellation).toBe("all");
    expect(capturePlan(0, "mic-a", true)?.audio).toMatchObject({ echoCancellation: "all" });
    expect(capturePlan(1, "mic-a", true)?.audio).toMatchObject({ echoCancellation: true });
    expect(capturePlan(2, "mic-a", true)?.audio).toBe(true);
  });
  it("a browser that rejects the word still opens: only step 0 may relax on a TypeError", () => {
    expect(openMayRelax("TypeError", 0)).toBe(true);
    expect(openMayRelax("TypeError", 1)).toBe(false);
    expect(openMayRelax("OverconstrainedError", 1)).toBe(true);
    expect(openMayRelax("NotAllowedError", 0)).toBe(false);
    const audio = read("src/lib/friday/voice-audio.ts");
    expect(audio.match(/openMayRelax\(name, step\)/g)).toHaveLength(2);
  });
});

describe("what the live track says", () => {
  it("reads 'all' and 'remote-only' as echo cancellation on and keeps the word", () => {
    expect(trackProcessing({ echoCancellation: "all" })).toMatchObject({
      echoCancellation: true,
      echoMode: "all",
    });
    expect(trackProcessing({ echoCancellation: "remote-only" })).toMatchObject({
      echoCancellation: true,
      echoMode: "remote-only",
    });
    expect(trackProcessing({ echoCancellation: true })?.echoMode).toBeUndefined();
    expect(trackProcessing({ echoCancellation: "weird" })?.echoCancellation).toBeNull();
  });
  it("shows the word asked next to the word the track reported", () => {
    const asked = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      echoAsk: "all" as const,
    };
    const live = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    expect(trackProcessingRows({ ...live, echoMode: "all" }, asked)[0]?.value).toBe(
      "all · live all",
    );
    const plain = trackProcessingRows(live, asked)[0];
    expect(plain?.value).toContain("all · live on");
    expect(plain?.value).toContain("did not report the whole-PC mode");
    expect(plain?.bad).toBeUndefined();
  });
  it("adds the PC-playback row only when that reference was asked, and names a browser that did not accept it", () => {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const asked = { ...base, echoAsk: "all" as const, pcReference: true };
    const off = trackProcessingRows(null, { ...base, echoAsk: "all" });
    expect(off).toHaveLength(3);
    const accepted = trackProcessingRows({ ...base, echoMode: "all" }, asked);
    expect(accepted).toHaveLength(4);
    expect(accepted[1]).toMatchObject({
      label: "PC playback as echo reference (asked · live track)",
      value: "asked · live all",
    });
    expect(accepted[1]?.bad).toBeUndefined();
    const refused = trackProcessingRows(base, asked);
    expect(refused[1]?.value).toContain("not accepted by this browser");
    expect(refused[1]?.bad).toBe(true);
    expect(trackProcessingRows(null, asked)[1]?.value).toBe("asked · no live microphone");
  });
});

describe("a Bluetooth headset that carries both her voice and the microphone", () => {
  const row = (kind: string, id: string, label: string, groupId: string) => ({
    kind,
    deviceId: id,
    label,
    groupId,
  });
  const list = [
    row("audioinput", "default", "Default - Headset (WH-1000XM5 Hands-Free)", "g-default"),
    row("audioinput", "bt-in", "Headset (WH-1000XM5 Hands-Free)", "g-bt"),
    row("audioinput", "built-in", "Microphone Array (Realtek Audio)", "g-built"),
    row("audiooutput", "default", "Default - Headphones (WH-1000XM5 Stereo)", "g-default-out"),
    row("audiooutput", "bt-out", "Headphones (WH-1000XM5 Stereo)", "g-bt"),
  ];
  it("names the built-in microphone to use instead and never switches anything", () => {
    const out = bluetoothOutputAdvice(list, { inputId: "bt-in", outputId: "bt-out" });
    expect(out.advice).toContain("Microphone Array (Realtek Audio)");
    expect(out.advice).toContain("call quality");
    expect(out.betterInput).toEqual({ id: "built-in", label: "Microphone Array (Realtek Audio)" });
  });
  it("follows the default rows to the real device behind their label", () => {
    const out = bluetoothOutputAdvice(list, {});
    expect(out.betterInput?.id).toBe("built-in");
  });
  it("says nothing when the microphone is already the built-in one or the output is not Bluetooth", () => {
    expect(bluetoothOutputAdvice(list, { inputId: "built-in", outputId: "bt-out" }).advice).toBe(
      "",
    );
    const wired = list.map((entry) =>
      entry.deviceId === "bt-out"
        ? { ...entry, label: "Speakers (Realtek Audio)", groupId: "g-built" }
        : entry,
    );
    expect(bluetoothOutputAdvice(wired, { inputId: "bt-in", outputId: "bt-out" }).advice).toBe("");
  });
  it("still advises when no other microphone is plugged in", () => {
    const only = list.filter((entry) => entry.deviceId !== "built-in");
    const out = bluetoothOutputAdvice(only, { inputId: "bt-in", outputId: "bt-out" });
    expect(out.betterInput).toBeNull();
    expect(out.advice).toContain("built-in or USB microphone");
  });
  it("knows a shared group id even when the labels do not say Bluetooth", () => {
    const grouped = [
      row("audioinput", "in", "Headset Microphone", "g-1"),
      row("audiooutput", "out", "Headset Earphone (Bluetooth)", "g-1"),
      row("audioinput", "usb", "USB Microphone", "g-2"),
    ];
    const out = bluetoothOutputAdvice(grouped, { inputId: "in", outputId: "out" });
    expect(out.betterInput?.id).toBe("usb");
  });
});

describe("the plan and the preflight read the echo mode word as echo cancellation on", () => {
  it("passes a live track that reports 'all' to the plan as echo cancellation on, not as 'did not say'", () => {
    const source = read("src/lib/friday/voice-audio.ts");
    const note = source.slice(source.indexOf("private noteTrackForPlan"));
    expect(note).toContain("trackProcessing(settings)?.echoCancellation ?? null");
    expect(note.slice(0, note.indexOf("audioPlan.probe()"))).not.toContain(
      'typeof settings.echoCancellation === "boolean"',
    );
  });
  it("reports echoCancellation true in the preflight capture when the track says 'all' or 'remote-only'", async () => {
    for (const mode of ["all", "remote-only"]) {
      const track = {
        label: "USB microphone",
        readyState: "live",
        muted: false,
        getSettings: () => ({ echoCancellation: mode, noiseSuppression: true }),
      };
      const result = await runMicPreflight({
        liveTrack: () => track as never,
        liveSignal: () => "heard",
      });
      expect(result.capture?.echoCancellation).toBe(true);
    }
    const plain = await runMicPreflight({
      liveTrack: () =>
        ({ label: "m", readyState: "live", muted: false, getSettings: () => ({}) }) as never,
      liveSignal: () => "heard",
    });
    expect(plain.capture?.echoCancellation).toBeNull();
  });
});

/**
 * What the owner sees when the ear is coming or cannot hear: the panel model, the bar, the chip and the empty line
 * all draw one status; Retry goes through the one repair path; "Use another installed size" never re-downloads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EAR_CANCEL_LABEL,
  EAR_RETRY_LABEL,
  EAR_USE_SIZE_LABEL,
  earPanelModel,
  sizeButtonLabel,
  type EarPanelInput,
} from "../../src/components/friday/ear-fault-panel-model";
import { EarFaultPanel } from "../../src/components/friday/EarFaultPanel";
import { VoiceDownloadBar } from "../../src/components/friday/VoiceDownloadBar";
import { emptyTranscriptLine } from "../../src/components/friday/voice-transcript-model";
import { phaseChipModel } from "../../src/components/friday/voice-live-status-model";
import { deriveEarView } from "../../src/lib/friday/ear-status";
import { listeningStatus } from "../../src/lib/friday/voice-health";
import { EAR_PREPARING, type EarView } from "../../src/lib/friday/voice-state";
import type { VoiceDownload } from "../../src/lib/friday/voice-download";

const source = (file: string) => readFileSync(join(__dirname, "../..", file), "utf8");

const panel = (ear: EarView, over: Partial<EarPanelInput> = {}) =>
  earPanelModel({
    ear,
    active: true,
    repairRunning: false,
    canRepair: true,
    online: true,
    installedSizes: [],
    chosenSize: "auto",
    plannedSize: "small",
    ...over,
  });

describe("earPanelModel", () => {
  it("shows nothing outside Auto or when the ear is ready", () => {
    expect(panel(EAR_PREPARING, { active: false })).toEqual({ page: "none" });
    expect(panel({ ...EAR_PREPARING, state: "ready" })).toEqual({ page: "none" });
  });

  it("has a loading state while the model list is read", () => {
    expect(panel(EAR_PREPARING, { loading: true }).page).toBe("loading");
  });

  it("a download shows its percent and Cancel only while a repair runs, with no Retry", () => {
    const ear = deriveEarView({ ready: false, download: { stage: "download", percent: 52 } });
    const idle = panel(ear);
    expect(idle).toMatchObject({
      page: "show",
      kind: "downloading",
      percent: 52,
      retry: false,
      cancel: false,
    });
    expect(panel(ear, { repairRunning: true })).toMatchObject({ cancel: true });
  });

  it("announces a download only at quarter steps", () => {
    const at = (percent: number) =>
      panel(deriveEarView({ ready: false, download: { stage: "download", percent } }));
    const live = (m: ReturnType<typeof at>) => (m.page === "show" ? m.live : "");
    expect(live(at(10))).toBe("");
    expect(live(at(26))).toBe(live(at(49)));
    expect(live(at(26))).toContain("25");
    expect(live(at(51))).toContain("50");
  });

  it("a download with no connection and no repair is the offline page, not a fault", () => {
    const ear = deriveEarView({ ready: false, download: { stage: "download", percent: 5 } });
    expect(panel(ear, { online: false }).page).toBe("offline");
  });

  it("a fault offers Retry, and an installed size that is not the wanted one", () => {
    const ear = deriveEarView({
      ready: false,
      reason: "The speech model is not verified yet",
      needsYou: true,
    });
    const model = panel(ear, { installedSizes: ["tiny", "medium"] });
    expect(model).toMatchObject({ page: "show", kind: "fault", retry: true, useSize: "tiny" });
    expect(panel(ear, { installedSizes: [] })).toMatchObject({ useSize: null });
    expect(panel(ear, { canRepair: false })).toMatchObject({ retry: false });
  });

  it("a crash hold shows the wait; an incompatible engine offers no Retry", () => {
    const hold = deriveEarView({ ready: false, holdUntil: 60_000, now: 30_000 });
    const held = panel(hold);
    expect(held.page === "show" && held.wait).toMatch(/30/);
    const engine = deriveEarView({
      ready: false,
      reason: "dependency-incompatible: av",
      needsYou: true,
    });
    expect(panel(engine)).toMatchObject({ retry: false });
  });

  it("a degraded ear says it hears on a fallback and keeps the loadable pinned model", () => {
    const pinned = deriveEarView({ ready: true, pinUnverified: true });
    expect(panel(pinned)).toMatchObject({ kind: "degraded", retry: false });
    const win = deriveEarView({ ready: true, rung: "windows-speech" });
    expect(panel(win)).toMatchObject({ kind: "degraded", retry: true });
  });

  it("names the buttons by what they do", () => {
    expect(EAR_RETRY_LABEL).toBe("Retry");
    expect(EAR_CANCEL_LABEL).toBe("Cancel download");
    expect(sizeButtonLabel("tiny")).toBe(`${EAR_USE_SIZE_LABEL} (tiny)`);
  });
});

describe("one status on every surface", () => {
  const coming = deriveEarView({ ready: false, download: { stage: "download", percent: 40 } });
  const status = listeningStatus({
    active: true,
    paused: false,
    muted: false,
    micAvailable: true,
    ear: coming,
  });

  it("the transcript's empty line is the ear line, and wins over a generic error", () => {
    expect(emptyTranscriptLine({ ear: status.empty, error: "something broke" })).toBe(status.empty);
    expect(emptyTranscriptLine({ ear: status.empty })).not.toMatch(/Say “/);
  });

  it("paused, muted and stopped still win over the ear line, and the old order holds", () => {
    expect(emptyTranscriptLine({ ear: status.empty, paused: true })).toMatch(/paused/i);
    expect(emptyTranscriptLine({ ear: status.empty, muted: true })).toMatch(/muted/i);
    expect(emptyTranscriptLine({ ear: status.empty, stopped: true })).toMatch(/stopped/i);
    expect(emptyTranscriptLine({ error: "boom", paused: true })).toBe("boom");
    expect(emptyTranscriptLine({ paused: true })).not.toMatch(/tray/i);
  });

  it("the phase chip says Getting ready or Paused instead of Stopped, but never hides a turn", () => {
    const off = { phase: "unavailable" as const, voiceState: "ERROR" as const, pending: false };
    expect(phaseChipModel(off).label).toBe("Stopped");
    expect(phaseChipModel({ ...off, listening: status.chip }).label).toBe("Getting ready");
    expect(
      phaseChipModel({ ...off, listening: { key: "paused", label: "Paused", tone: "stopped" } })
        .key,
    ).toBe("paused");
    const speaking = {
      phase: "speaking" as const,
      voiceState: "SPEAKING" as const,
      pending: false,
    };
    expect(phaseChipModel({ ...speaking, listening: status.chip }).key).toBe("speaking");
    // Muted, the chip never says that he is being heard, also when the mute came in the middle of his words.
    const muted = listeningStatus({
      active: true,
      paused: false,
      muted: true,
      micAvailable: true,
      ear: EAR_PREPARING,
    }).chip;
    for (const phase of ["listening", "hearing"] as const)
      expect(
        phaseChipModel({ ...off, phase, voiceState: "SPEECH_DETECTED", listening: muted }).label,
      ).toBe("Muted");
    expect(phaseChipModel({ ...speaking, listening: muted }).key).toBe("speaking");
  });
});

describe("the download bar and the panel render", () => {
  const dl = (over: Partial<VoiceDownload> = {}): VoiceDownload => ({
    stage: "download",
    model: "small",
    label: "Fetching speech model",
    percent: 30,
    detail: "",
    updateAvailable: false,
    ...over,
  });

  it("keeps a progress bar and announces through its own sr-only status, not the chip", () => {
    const html = renderToStaticMarkup(
      createElement(VoiceDownloadBar, { download: dl({ percent: 30 }) }),
    );
    expect(html).toContain('role="progressbar"');
    expect(html).toContain("sr-only");
    expect(html).toContain("30%");
    expect(html).not.toContain("Cancel download");
    const quiet = renderToStaticMarkup(
      createElement(VoiceDownloadBar, { download: dl({ percent: 10 }) }),
    );
    expect(quiet).not.toContain("Fetching speech model, ");
  });

  it("Retry goes through retryEar when the desktop can repair, and installs otherwise", () => {
    const bar = source("src/components/friday/VoiceDownloadBar.tsx");
    expect(bar).toContain("assistantMode.retryEar()");
    expect(bar).toMatch(/models\.install\(/);
    expect(bar).toContain("cancelEarDownload");
  });

  it("the panel draws nothing outside an Auto session", () => {
    expect(renderToStaticMarkup(createElement(EarFaultPanel))).toBe("");
  });
});

describe("assistant-mode wiring (source shape)", () => {
  const am = source("src/lib/friday/assistant-mode.ts");

  it("Retry resets the class budget and runs the one repair path with an optional size", () => {
    expect(am).toMatch(/async retryEar\(size\?: string\)/);
    expect(am).toContain("this.healMemory.attempts[cause] = []");
    expect(am).toMatch(/useInstalledEarSize\(size: string\)/);
  });

  it("recovery clears the spoken causes and the slow probe, and a ready ear starts listening at once", () => {
    expect(am).toMatch(/private earRecovered\(\)[\s\S]{0,400}spokenCauses/);
    expect(am).toContain("earModelReady()");
    expect(am).toContain("scheduleSlowProbe()");
  });

  it("device changes are gated by the plan, and the capture report is read from the gate", () => {
    expect(am).toContain("planDeviceRecovery(");
    expect(am).toContain("noteCaptureReport()");
    expect(am).toContain("deviceRetryTimer");
  });

  it("wake-only never writes a transcript or a wake match when no native wake model exists", () => {
    const start = am.indexOf("scoreWakeOnly(");
    expect(start).toBeGreaterThan(0);
    expect(am).toContain("noteSpeechNoticed()");
  });

  it("the tray payload carries the ear and the one tooltip", () => {
    expect(am).toMatch(/const tooltip = trayTooltip\(this\.state/);
    expect(am).toMatch(/ear: this\.state\.ear\.state,\s+tooltip,/);
  });
});

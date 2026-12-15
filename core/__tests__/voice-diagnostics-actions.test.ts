/**
 * Voice diagnostics buttons never fail silently: a self-test that throws becomes an error with Retry, the wake recheck
 * says busy then what it found, Copy diagnostics says copied or failed. The probes are injected, so each failure is
 * made on purpose.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  copyDiagnosticsNote,
  errorLine,
  recheckWake,
  runSelfTest,
  wakeResultLine,
} from "../../src/lib/friday/voice-diagnostics-actions";
import type { WakeEngineStatus } from "../../src/lib/friday/wake-engine";

const status = (over: Partial<WakeEngineStatus> = {}): WakeEngineStatus => ({
  engine: "transcript",
  installed: false,
  ready: false,
  model: null,
  modelDir: null,
  wakeWord: "Friday",
  reason: null,
  ...over,
});

describe("self-test", () => {
  it("returns the value on success", async () => {
    expect(await runSelfTest(async () => ({ checks: [] }))).toEqual({
      ok: true,
      value: { checks: [] },
    });
  });

  it("turns a rejection into data for the ErrorState, one short line, never a throw", async () => {
    const out = await runSelfTest(async () => {
      throw new Error("  python\n  not   found ".repeat(40));
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.length).toBeLessThanOrEqual(160);
      expect(out.error).not.toContain("\n");
    }
    const odd = await runSelfTest(() => Promise.reject("plain text"));
    expect(odd).toEqual({ ok: false, error: "plain text" });
    expect(errorLine(undefined)).toBe("no reason given");
  });
});

describe("recheck wake engine", () => {
  it("reports a ready engine with its model", async () => {
    const note = await recheckWake(async () =>
      status({ ready: true, engine: "openwakeword", model: "friday.onnx" }),
    );
    expect(note.state).toBe("ok");
    expect(note.line).toContain("openwakeword");
    expect(note.line).toContain("friday.onnx");
  });

  it("says the transcript matcher answers when no model is ready, with the reason", async () => {
    const note = await recheckWake(async () => status({ reason: "no model for the word" }));
    expect(note.state).toBe("ok");
    expect(note.line).toContain("transcript matcher");
    expect(note.line).toContain("no model for the word");
    expect(wakeResultLine(status())).not.toContain("(null)");
  });

  it("reports a failed recheck instead of staying silent", async () => {
    const note = await recheckWake(async () => {
      throw new Error("kernel offline");
    });
    expect(note.state).toBe("failed");
    expect(note.line).toContain("kernel offline");
  });

  it("asks for a forced recheck", async () => {
    let forced: boolean | null = null;
    await recheckWake(async (force) => {
      forced = force;
      return status();
    });
    expect(forced).toBe(true);
  });
});

describe("copy diagnostics", () => {
  it("says copied", async () => {
    expect((await copyDiagnosticsNote("rows", async () => true)).state).toBe("ok");
  });

  it("says failed when the clipboard refuses, and when it throws, and when there is nothing", async () => {
    const refused = await copyDiagnosticsNote("rows", async () => false);
    expect(refused.state).toBe("failed");
    expect(refused.line).toContain("Copy failed");
    const thrown = await copyDiagnosticsNote("rows", async () => {
      throw new Error("denied");
    });
    expect(thrown.state).toBe("failed");
    expect(thrown.line).toContain("denied");
    expect((await copyDiagnosticsNote("   ", async () => true)).state).toBe("failed");
  });
});

describe("the panel uses them", () => {
  const ui = readFileSync(
    resolve(process.cwd(), "src/components/friday/VoiceDiagnostics.tsx"),
    "utf8",
  );

  it("shows an ErrorState with Retry when the self-test fails", () => {
    expect(ui).toContain("runSelfTest(() => assistantMode.verifyVoiceRuntime())");
    expect(ui).toContain("<ErrorState");
    expect(ui).toContain("onRetry={() => void runProbes()}");
  });

  it("the wake recheck is busy and leaves a result line; copy leaves a note", () => {
    expect(ui).toContain("disabled={wakeBusy}");
    expect(ui).toContain("Rechecking…");
    expect(ui).toContain("{wakeNote.line}");
    expect(ui).toContain("{copyNote.line}");
    expect(ui).toContain("copyDiagnosticsNote(");
  });

  it("has one keep-wavs switch that reads and writes the stored key, and the state row uses the plain label", () => {
    expect(ui).toContain("usePreferences().voice.keepUtteranceWavs === true");
    expect(ui).toContain("setKeepUtteranceWavs(event.target.checked)");
    expect(ui).not.toContain("setKeepWav");
    expect(ui).toContain('{ label: "state", value: plainStateLabel(voice.voiceState) }');
  });

  it("Reset microphone is disabled with its reason while muted, paused or stopped", () => {
    expect(ui).toContain("disabled={Boolean(resetBlocked)}");
    expect(ui).toContain("resetMicBlockedReason({");
  });
});

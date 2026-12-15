/**
 * The one-shot Windows-speech rung (System.Speech dictation, used while the speech worker's breaker is open) may be
 * served by Microsoft's online service. In the main process it never runs while privacy mode or Local mode forbids
 * online-backed speech, and wherever it is shown it is named "Windows speech (may use the online service)". Fake child,
 * fake PowerShell: no Python, no model, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, STATUS_OK } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const WAV = new Uint8Array(64);
const LABEL = "Windows speech (may use the online service)";
const turn = () => stt.transcribe({ audioBytes: WAV, mime: "audio/wav", localOnly: true });

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-privacy-"));
  paths.setRoot(root);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

function writePrefs(text: string) {
  const file = paths.preferencesFile();
  fs.mkdirSync(join(file, ".."), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A worker that crashes on every transcribe, with Windows speech seen ready and a PowerShell that hears `said`. */
function rig(said = "open the notes", extra: Record<string, unknown> = {}) {
  const r = installFakeWorker();
  r.control.respond = (msg, child) => {
    if (msg.op === "transcribe") {
      child.die(1, null);
      return undefined;
    }
    if (msg.op === "status") return { id: msg.id, ...STATUS_OK, windowsSpeech: true };
    if (msg.op === "load") return { id: msg.id, ok: true, loadCount: 1 };
    return { id: msg.id, ok: true };
  };
  const probe = JSON.stringify({ ok: true, dependency: "ready", available: true, model: "small" });
  const shell = vi.fn(async (exe: string) =>
    exe === "powershell"
      ? { ok: true, stdout: said, stderr: "" }
      : { ok: true, stdout: probe, stderr: "" },
  );
  stt.useForTests({
    spawn: r.spawn,
    killTree: r.killTree,
    python: async () => ["python-test", ["-3"]],
    run: shell,
    platform: "win32",
    weights: async (wanted: string) => ({ ok: true, dir: `/weights/${wanted}`, size: wanted }),
    ...extra,
  });
  return { powershell: () => shell.mock.calls.filter((c) => c[0] === "powershell") };
}

async function fiveTurns() {
  const out = [];
  for (let i = 0; i < 5; i += 1) out.push(await turn());
  return out;
}

describe("the Windows-speech one-shot never runs where online-backed speech is forbidden", () => {
  it("runs, and is labelled as possibly online, when nothing forbids it", async () => {
    const { powershell } = rig();
    const heard = (await fiveTurns()).find((t) => t.engine === "windows-speech");
    expect(powershell().length).toBeGreaterThan(0);
    expect(heard).toMatchObject({
      ok: true,
      text: "open the notes",
      engineLabel: LABEL,
      onlineBacked: true,
    });
    expect(heard.notice).toContain(LABEL);
  });

  it("does not run with privacy mode on (the saved Keep speech on this PC switch)", async () => {
    writePrefs(JSON.stringify({ voice: { privacyMode: true } }));
    const { powershell } = rig();
    const turns = await fiveTurns();
    expect(powershell()).toHaveLength(0);
    expect(turns.map((t) => t.engine)).not.toContain("windows-speech");
    const paused = turns.find((t) => t.reason === "crash-loop");
    expect(paused).toBeDefined();
    expect(paused.windowsSpeechSkipped).toContain(LABEL);
    expect(paused.windowsSpeechSkipped).toContain("Keep speech on this PC is on");
  });

  it("does not run in Local mode", async () => {
    const { powershell } = rig();
    stt.setRoute(() => "local");
    const turns = await fiveTurns();
    expect(powershell()).toHaveLength(0);
    expect(turns.find((t) => t.reason === "crash-loop")?.windowsSpeechSkipped).toContain(
      "voice mode is Local",
    );
  });

  it("does not run when the saved settings exist and cannot be read (fail closed)", async () => {
    writePrefs("{ not json");
    const { powershell } = rig();
    await fiveTurns();
    expect(powershell()).toHaveLength(0);
  });

  it("a fresh install with no settings file is not private, and privacy off runs it", async () => {
    writePrefs(JSON.stringify({ voice: { privacyMode: false } }));
    const { powershell } = rig();
    await fiveTurns();
    expect(powershell().length).toBeGreaterThan(0);
  });

  it("the one-shot itself refuses, whoever calls it", async () => {
    const { powershell } = rig("hello", { privacyMode: true });
    expect(await stt.windowsSpeechOneShot("x.wav")).toBeNull();
    expect(powershell()).toHaveLength(0);
    expect(stt.onlineSpeechForbidden()).toBe("Keep speech on this PC is on");
  });
});

describe("what the status and the worker request say", () => {
  it("the worker is told to keep its own Windows-speech fallback off under privacy mode", () => {
    rig("x", { privacyMode: true });
    expect(stt.decodeExtras({})).toMatchObject({ no_online_speech: true });
  });
  it("and is told nothing on a fresh install", () => {
    rig("x");
    expect(stt.decodeExtras({})).not.toHaveProperty("no_online_speech");
  });

  it("the status names the rung as possibly online, and does not offer it under privacy mode", async () => {
    const r = installFakeWorker();
    const probe = JSON.stringify({
      ok: false,
      dependency: "missing",
      available: false,
      windowsSpeech: true,
    });
    const shell = vi.fn(async () => ({ ok: true, stdout: probe, stderr: "" }));
    const base = {
      spawn: r.spawn,
      killTree: r.killTree,
      python: async () => ["python-test", ["-3"]],
      run: shell,
      platform: "win32",
    };
    stt.useForTests(base);
    const open = await stt.status(true, { localOnly: true });
    expect(open).toMatchObject({
      windowsSpeech: true,
      available: true,
      engine: "windows-speech",
      engineLabel: LABEL,
    });
    expect(open).not.toHaveProperty("windowsSpeechBlocked");
    stt.useForTests({ ...base, privacyMode: true });
    const closed = await stt.status(true, { localOnly: true });
    expect(closed).toMatchObject({
      windowsSpeech: true,
      available: false,
      windowsSpeechBlocked: "Keep speech on this PC is on",
    });
    expect(closed.engine).not.toBe("windows-speech");
    expect(closed).not.toHaveProperty("engineLabel");
  });
});

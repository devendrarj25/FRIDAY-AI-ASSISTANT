/**
 * The Hybrid race call site (electron/stt.cjs transcribeNow -> electron/stt-cloud-ear.cjs raceRead): in Hybrid, while
 * the local ear is known slow (a card plan on the CPU, or the last read over 2.5 s), the cloud reads the same clip
 * beside it and the first confident answer wins. It never runs for a local-only turn, outside Hybrid, through a closed
 * cloud gate, or for a turn the caller did not mark as not sensitive (the clip leaves before its words are known).
 * Fake child, fake cloud upload: no Python, no model, no network.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");

const CLOUD = {
  id: "groq",
  model: "whisper-large-v3-turbo",
  base: "https://example.test",
  key: "k",
};
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-race-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.setCloudGate(null);
  stt.setRoute(null);
  stt.useForTests();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const machineKey = () => {
  const os = req("node:os");
  const identity = req("../../electron/pc-identity.cjs");
  return identity.identityOf(
    identity.fromOs({ cpus: os.cpus(), totalmem: os.totalmem(), arch: process.arch }),
  ).hash as string;
};

/** A card plan whose card is blocked (speech on the CPU fallback: the local ear is slow), a slow local read. */
function slowLocalPc(mode = "hybrid") {
  fs.mkdirSync(join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    join(root, "runtime", "voice-budget.json"),
    JSON.stringify({
      key: machineKey(),
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      cudaBlock: {
        at: new Date().toISOString(),
        cause: "Could not locate cudnn_ops64_9.dll",
        kind: "cuda-libs",
        appVersion: "9",
      },
    }),
  );
  const r = installFakeWorker(stt);
  const upload = vi.fn(async () => ({ ok: true, text: "cloud words", language: "en" }));
  stt.useForTests({
    spawn: r.spawn,
    killTree: r.killTree,
    appVersion: "9",
    python: async () => ["python-test", ["-3"]],
    run: async () => ({
      ok: true,
      stdout: JSON.stringify({ ok: true, dependency: "ready", available: true }),
      stderr: "",
    }),
    weights: async (wanted: string) => ({ ok: true, dir: `/weights/${wanted}`, size: wanted }),
    cloudEngine: () => CLOUD,
    cloudTranscribe: upload,
  });
  r.control.respond = (msg, child) => {
    if (msg.op === "transcribe") {
      setTimeout(
        () => child.emitLine({ id: msg.id, ok: true, text: "local words", language: "en" }),
        150,
      );
      return undefined;
    }
    return healthyReplies(msg);
  };
  stt.setRoute(() => mode);
  stt.setCloudGate(() => ({ ok: true }));
  return { r, upload };
}
const clip = (extra: Record<string, unknown>) =>
  stt.transcribe({ audioBytes: new Uint8Array(64), mime: "audio/wav", ...extra });

describe("the Hybrid race", () => {
  it("a slow local ear in Hybrid races the cloud, and the cloud's confident answer wins", async () => {
    const { upload } = slowLocalPc();
    const heard = await clip({ localOnly: false, sensitive: false });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(heard).toMatchObject({ ok: true, text: "cloud words", hybrid: "race", heardBy: "groq" });
  });

  it("a turn not marked as not sensitive never races: the clip stays on this PC first", async () => {
    const { upload } = slowLocalPc();
    const heard = await clip({ localOnly: false });
    expect(heard).toMatchObject({ ok: true, text: "local words" });
    expect(upload).not.toHaveBeenCalled();
  });

  it("a local-only turn, another mode, or a closed gate never races", async () => {
    const local = slowLocalPc();
    expect(await clip({ localOnly: true, sensitive: false })).toMatchObject({
      text: "local words",
    });
    expect(local.upload).not.toHaveBeenCalled();
    stt.useForTests();
    const auto = slowLocalPc("auto");
    expect(await clip({ localOnly: false, sensitive: false })).toMatchObject({
      text: "local words",
    });
    expect(auto.upload).not.toHaveBeenCalled();
    stt.useForTests();
    const closed = slowLocalPc();
    stt.setCloudGate(() => ({ ok: false, reason: "privacy mode" }));
    expect(await clip({ localOnly: false, sensitive: false })).toMatchObject({
      text: "local words",
    });
    expect(closed.upload).not.toHaveBeenCalled();
  });

  it("an offline PC never starts the race: the clip does not leave before the local answer", async () => {
    const { upload } = slowLocalPc();
    stt.setCloudSupport({ offline: () => true });
    const heard = await clip({ localOnly: false, sensitive: false });
    expect(heard).toMatchObject({ ok: true, text: "local words" });
    expect(heard).not.toHaveProperty("hybrid", "race");
    stt.setCloudSupport(null);
  });
});

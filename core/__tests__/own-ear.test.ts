/**
 * The owner's own Whisper folder as FRIDAY's ear, in the main process: which folder a request names, what is
 * remembered when it could not hear, and that a test counts only its own words. A stand-in worker, no model.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeOwnEar } from "../../src/lib/friday/preferences";
import { healthyReplies, installFakeWorker } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const paths = req("../../electron/friday-paths.cjs");
const stt = req("../../electron/stt.cjs") as {
  transcribe: (r: Record<string, unknown>) => Promise<Record<string, unknown>>;
  useForTests: (hooks?: Record<string, unknown>) => void;
  setOwnEar: (read?: () => string) => void;
  ownEarStatus: () => { name: string; state: string; note: string };
  testOwnEar: (name: string, audio: Uint8Array) => Promise<Record<string, unknown>>;
};
const main = fs.readFileSync(new URL("../../electron/main.cjs", import.meta.url), "utf8");
const clip = () => new Uint8Array(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(16_000)]));

let root = "";
let pick = "";
const hears = (own?: { heard: boolean; note: string }, text = "aap aa gaye") => {
  const worker = installFakeWorker(stt);
  worker.control.respond = (msg) =>
    msg.op === "transcribe"
      ? { ...healthyReplies(msg), text, engine: "faster-whisper", ...(own ? { ownEar: own } : {}) }
      : healthyReplies(msg);
  return worker;
};
const turn = () => stt.transcribe({ audioBytes: clip(), mime: "audio/wav", localOnly: true });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), "friday-ear-"));
  const dir = path.join(root, "models", "imported", "mera-ear");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "model.bin"), "x");
  stt.useForTests();
  vi.spyOn(paths, "root").mockReturnValue(root);
  pick = "mera-ear";
  stt.setOwnEar(() => pick);
});
afterEach(() => {
  stt.setOwnEar();
  vi.restoreAllMocks();
  stt.useForTests();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the ear he picked", () => {
  it("goes with every read as a checked folder, and the reply says that it heard him", async () => {
    const worker = hears({ heard: true, note: "" });
    expect(stt.ownEarStatus()).toMatchObject({ name: "mera-ear", state: "waiting" });
    const out = await turn();
    expect(worker.sent("transcribe").at(-1)).toMatchObject({
      own_ear: path.join(root, "models", "imported", "mera-ear"),
    });
    expect(out).toMatchObject({ model: "mera-ear", ownEar: { heard: true } });
    expect(stt.ownEarStatus()).toMatchObject({ state: "ready", note: "" });
  });

  it("keeps his words when it cannot hear, and remembers why", async () => {
    hears({ heard: false, note: "not a Whisper model" }, "kaam ho gaya");
    expect(await turn()).toMatchObject({ ok: true, text: "kaam ho gaya" });
    expect(stt.ownEarStatus()).toMatchObject({ state: "failed", note: "not a Whisper model" });
  });

  it("is not asked for when its folder is gone, when none is picked, or for a name that is no folder name", async () => {
    const worker = hears();
    for (const name of ["", "gone", "../mera-ear", "/etc"]) {
      pick = name;
      await turn();
      expect(worker.sent("transcribe").at(-1), name).not.toHaveProperty("own_ear");
    }
    pick = "gone";
    expect(stt.ownEarStatus()).toMatchObject({ state: "missing" });
    pick = "";
    expect(stt.ownEarStatus()).toMatchObject({ state: "none" });
    expect(["mera-ear", "../x", "a b", 7, ""].map(sanitizeOwnEar)).toEqual([
      "mera-ear",
      "",
      "",
      "",
      "",
    ]);
  });
});

describe("the hearing test before it is taken", () => {
  it("passes with its own words, before it is the pick", async () => {
    pick = "";
    const worker = hears({ heard: true, note: "" });
    expect(await stt.testOwnEar("mera-ear", clip())).toMatchObject({
      ok: true,
      text: "aap aa gaye",
    });
    expect(worker.sent("transcribe").at(-1)).toMatchObject({ own_ear_test: true });
  });

  it("fails with the reason when another ear stepped in, when it heard nothing, and when the folder is gone", async () => {
    hears({ heard: false, note: "the folder has no tokenizer.json" });
    expect(await stt.testOwnEar("mera-ear", clip())).toEqual({
      ok: false,
      error: "the folder has no tokenizer.json",
    });
    hears({ heard: true, note: "" }, "");
    expect(await stt.testOwnEar("mera-ear", clip())).toMatchObject({ ok: false });
    expect(await stt.testOwnEar("gone", clip())).toMatchObject({
      ok: false,
      error: expect.stringContaining("not on this PC"),
    });
  });
});

it("main reads the pick from his stored settings and tests an import before it is ready", () => {
  expect(main).toMatch(/engine\.setOwnEar\(\(\) => settingsCache\.get\(paths\.preferencesFile\(\)/);
  expect(main).toContain("speech: { test: (slug) => stt.testOwnEar(slug, ownEarTestClip()) }");
});

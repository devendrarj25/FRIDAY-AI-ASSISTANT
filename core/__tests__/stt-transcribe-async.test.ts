/**
 * Every heard utterance used to make the capture folder twice, write the clip, stat it and remove it with synchronous
 * file calls on the thread that owns the window. On Windows a freshly written file is scanned as it is closed, so each
 * of those could hold the window for tens of milliseconds, on every utterance including the empty ones. The clip is now
 * written and removed off the thread, its size comes from the bytes, and the folder is made once per run.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, settle } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs") as {
  transcribe: (r: Record<string, unknown>) => Promise<Record<string, unknown>>;
  useForTests: (hooks?: Record<string, unknown>) => void;
};

/** A 16 kHz mono 16-bit WAV header plus a second of silence: what the capture ring sends. */
function wav(seconds = 1): Uint8Array {
  const data = 32000 * seconds;
  const out = Buffer.alloc(44 + data);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + data, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24);
  out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(data, 40);
  return new Uint8Array(out);
}

beforeEach(() => stt.useForTests());
afterEach(() => {
  vi.restoreAllMocks();
  stt.useForTests();
});

describe("a heard utterance makes no synchronous file call for its clip", () => {
  it("writes, sizes and removes the clip off the thread, and makes the folder only once", async () => {
    const r = installFakeWorker(stt);
    // The first turn starts the worker; the folder may be made then.
    expect(
      await stt.transcribe({ audioBytes: wav(), mime: "audio/wav", localOnly: true }),
    ).toMatchObject({
      ok: true,
      text: "hello",
    });
    const writeFileSync = vi.spyOn(fs, "writeFileSync");
    const statSync = vi.spyOn(fs, "statSync");
    const rmSync = vi.spyOn(fs, "rmSync");
    const mkdirSync = vi.spyOn(fs, "mkdirSync");
    const mkdir = vi.spyOn(fs.promises, "mkdir");
    const written: string[] = [];
    // Through the real asynchronous writer (taken before the spy): the worker gets a real file.
    const real = fs.promises.writeFile.bind(fs.promises);
    vi.spyOn(fs.promises, "writeFile").mockImplementation(async (file, bytes) => {
      written.push(String(file));
      return real(file as string, bytes as Uint8Array);
    });
    for (let i = 0; i < 3; i += 1) {
      const out = await stt.transcribe({ audioBytes: wav(), mime: "audio/wav", localOnly: true });
      expect(out).toMatchObject({ ok: true, text: "hello" });
    }
    await settle();
    expect(writeFileSync).not.toHaveBeenCalled();
    expect(statSync).not.toHaveBeenCalled();
    expect(rmSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(written).toHaveLength(3);
    // Each clip is gone once its turn is answered.
    for (const file of written) expect(fs.existsSync(file)).toBe(false);
    expect(r.sent("transcribe").length).toBeGreaterThanOrEqual(4);
  });

  it("the worker's deadline is sized from the bytes it was given, not from the disk", () => {
    const source = fs.readFileSync(require.resolve("../../electron/stt.cjs"), "utf8");
    const uses = source
      .split("\n")
      .filter((line) => line.includes("transcribeDeadlineMs(") && !line.includes("function "));
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const call of uses) expect(call).toContain("bytes.length");
    const body = source.slice(source.indexOf("async function transcribeNow("));
    const own = body.slice(0, body.indexOf("\n}\n"));
    expect(own).not.toMatch(/writeFileSync|rmSync|audioDir\(\)/);
  });
});

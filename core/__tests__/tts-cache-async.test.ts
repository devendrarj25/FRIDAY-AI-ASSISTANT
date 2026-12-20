/**
 * A new spoken line never walks the spoken-reply cache on the main thread. The bound is kept by an index built once
 * off the thread and then updated by each write, so the HUD does not stutter while FRIDAY speaks. Same limits and
 * rules as the synchronous bound (voice-tts-cache-bound.test.ts): oldest FRIDAY-named file first, the line just
 * written always stays, a link is never removed. A temp folder stands in for the PC; no Python, no speaker.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const paths = req("../../electron/friday-paths.cjs") as {
  setRoot: (dir: string | null) => string | null;
  setFallbackRoot: (dir?: string) => string;
};
type Bound = { removed: number; freed: number; kept: number; keptBytes: number };
const privacy = req("../../electron/voice-privacy.cjs") as {
  boundTtsCacheAsync: (o?: {
    maxBytes?: number;
    maxFiles?: number;
    keep?: string[];
    added?: string[];
  }) => Promise<Bound>;
  resetTtsCacheIndex: () => void;
  TTS_CACHE_MAX_FILES: number;
  useForTests: (deps: Record<string, unknown>) => void;
};
const neuralVoice = req("../../electron/neural-voice.cjs") as {
  speakLocal: (
    o: { text: string },
    deps: Record<string, unknown>,
  ) => Promise<{ ok: boolean; path?: string; audioBase64?: string }>;
};

let tmp = "";
let root = "";
let ttsDir = "";
let previousFallback = "";
const hex40 = (n: number) => n.toString(16).padStart(40, "0");
const seed = (count: number) => {
  fs.mkdirSync(ttsDir, { recursive: true });
  const base = 1_700_000_000;
  for (let n = 1; n <= count; n += 1) {
    const file = path.join(ttsDir, `${hex40(n)}.wav`);
    fs.writeFileSync(file, Buffer.alloc(64, 1));
    fs.utimesSync(file, base + n, base + n);
  }
};
const wavCount = () => fs.readdirSync(ttsDir).filter((name) => name.endsWith(".wav")).length;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tts-async-"));
  root = path.join(tmp, "friday");
  ttsDir = path.join(root, "cache", "tts");
  fs.mkdirSync(root, { recursive: true });
  previousFallback = paths.setFallbackRoot();
  paths.setFallbackRoot(path.join(tmp, "boot"));
  paths.setRoot(root);
  privacy.useForTests({ tmpdir: () => path.join(tmp, "system-temp") });
  privacy.resetTtsCacheIndex();
});
afterEach(() => {
  vi.restoreAllMocks();
  privacy.resetTtsCacheIndex();
  privacy.useForTests({});
  paths.setRoot(null);
  paths.setFallbackRoot(previousFallback);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the spoken-reply cache bound on the speaking path", () => {
  it("20 new lines over a full cache of 2000 make no synchronous folder walk and stay inside the limit", async () => {
    seed(privacy.TTS_CACHE_MAX_FILES);
    const readdirSync = vi.spyOn(fs, "readdirSync");
    const lstatSync = vi.spyOn(fs, "lstatSync");
    const readFileSync = vi.spyOn(fs, "readFileSync");
    let n = 0;
    const deps = {
      cacheDir: () => ttsDir,
      resolvePy: async () => ["python", []],
      request: async (_py: unknown, payload: Record<string, unknown>) => {
        n += 1;
        await fs.promises.writeFile(String(payload["out"]), Buffer.alloc(64 + n, 2));
        return { ok: true, engine: "friday-voice", own: true, recipeVersion: 9 };
      },
    };
    const kept: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const out = await neuralVoice.speakLocal({ text: `line number ${i}` }, deps);
      expect(out.ok).toBe(true);
      expect(typeof out.audioBase64).toBe("string");
      kept.push(String(out.path));
    }
    // The bound runs one call after another: this one returns after every trim the lines started.
    await privacy.boundTtsCacheAsync();
    expect(readdirSync).not.toHaveBeenCalled();
    expect(lstatSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(wavCount()).toBeLessThanOrEqual(privacy.TTS_CACHE_MAX_FILES);
    // Every line just made is kept; the oldest seeded files went first.
    for (const file of kept) expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(path.join(ttsDir, `${hex40(1)}.wav`))).toBe(false);
    expect(fs.existsSync(path.join(ttsDir, `${hex40(privacy.TTS_CACHE_MAX_FILES)}.wav`))).toBe(
      true,
    );
  });

  it("builds its index once: a second bound reads no folder at all", async () => {
    seed(5);
    await privacy.boundTtsCacheAsync({ maxFiles: 10 });
    const readdir = vi.spyOn(fs.promises, "readdir");
    const out = await privacy.boundTtsCacheAsync({ maxFiles: 3 });
    expect(readdir).not.toHaveBeenCalled();
    expect(out).toMatchObject({ removed: 2, kept: 3 });
    expect(wavCount()).toBe(3);
  });

  it("keeps the protected file and never removes a link put there after the index was built", async () => {
    seed(3);
    await privacy.boundTtsCacheAsync({ maxFiles: 10 });
    const outside = path.join(tmp, "precious.wav");
    fs.writeFileSync(outside, Buffer.alloc(10, 1));
    const oldest = path.join(ttsDir, `${hex40(1)}.wav`);
    fs.rmSync(oldest);
    let linked = true;
    try {
      fs.symlinkSync(outside, oldest);
    } catch {
      linked = false;
    }
    const fresh = path.join(ttsDir, `${hex40(99)}.wav`);
    fs.writeFileSync(fresh, Buffer.alloc(10, 1));
    const out = await privacy.boundTtsCacheAsync({ maxFiles: 1, keep: [fresh], added: [fresh] });
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
    if (linked) expect(fs.lstatSync(oldest).isSymbolicLink()).toBe(true);
    expect(out.kept).toBe(1);
  });

  it("the reply paths of neural-voice read the line without a synchronous read", () => {
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../electron/neural-voice.cjs"),
      "utf8",
    );
    const body = (name: string) => {
      const start = source.indexOf(`async function ${name}(`);
      return source.slice(start, source.indexOf("\n}\n", start));
    };
    for (const name of ["speakLocal", "speakCloud", "speakSystem"]) {
      expect(body(name)).not.toMatch(
        /readFileSync|existsSync|statSync|rmSync|renameSync|mkdirSync/,
      );
    }
    expect(source).toContain("boundTtsCacheAsync(");
  });
});

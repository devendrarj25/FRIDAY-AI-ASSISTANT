/**
 * One folder per voice model: the folder the setup, the Install Manager and the Doctor use (electron/voice-weights.cjs
 * `modelRegistry`, built from electron/voice-pins.cjs) is the folder the kernel opens (kernel/*.py). A model that sits in
 * one folder while the kernel looks in another reads "installed" in the Doctor and "missing" in the voice. Source reads
 * only: no disk, no network, no hardware, no clock. Paths are joined with `path`, so the test is the same on Windows.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const weights = require_(path.join(root, "electron/voice-weights.cjs")) as {
  modelRegistry: () => Array<{
    catalogId: string;
    dir: string[];
    file?: string;
    repo: string | null;
  }>;
  EAR_MODELS: Array<{ catalogId: string }>;
  EXTRA_MODELS: Array<{ catalogId: string }>;
  DERIVED_EARS: Array<{ catalogId: string }>;
};
const pins = require_(path.join(root, "electron/voice-pins.cjs")) as {
  PLAN_PINS: Record<string, unknown>;
};

const kernelDir = path.join(root, "kernel");
const kernelSources = new Map(
  readdirSync(kernelDir)
    .filter((name) => name.endsWith(".py"))
    .map((name) => [name, readFileSync(path.join(kernelDir, name), "utf8")] as const),
);
const quoted = (id: string) => new RegExp(`["']${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`);
const kernelNames = (id: string) =>
  [...kernelSources].filter(([, text]) => quoted(id).test(text)).map(([name]) => name);

describe("setup folder equals the folder the kernel opens", () => {
  const folderRows = weights.modelRegistry().filter((row) => row.dir[0] === "models");

  it("every model folder is models/<catalog id> (a single-file helper: a folder the kernel names), one segment", () => {
    expect(folderRows.length).toBeGreaterThan(15);
    for (const row of folderRows) {
      expect(row.dir.length, `${row.catalogId} sits in ${row.dir.join("/")}`).toBe(2);
      // A single-file helper (Silero, Smart Turn, the wake embedding) may sit in a shared folder; the kernel names it.
      if (row.file)
        expect(kernelNames(row.dir[1]!).length, `${row.catalogId} folder`).toBeGreaterThan(0);
      else expect(row.dir[1], row.catalogId).toBe(row.catalogId);
    }
  });

  const OWNERS: Record<string, string> = {
    "hindi-ear": "hindi_ear.py",
    "hindi-punct": "hindi_punct.py",
    "hindi-light-tts": "tts_hindi_light.py",
    "friday-live-voice": "tts_pocket.py",
    "hinglish-ear": "whisper_ears.py",
    "hindi-fallback-ear": "whisper_ears.py",
    "hinglish-ear-trelis": "whisper_ears.py",
    "hinglish-ear-pro": "stt.py",
    "shruti-ear": "shruti_files.py",
    "parakeet-ear": "stt.py",
    "moonshine-ear": "stt.py",
    "moonshine-ear-vocab": "stt.py",
    "denoise-dpdfnet": "denoise_onnx.py",
    "denoise-gtcrn": "denoise_onnx.py",
    "speaker-wespeaker": "voice_runtime.py",
    "stream-ear-nemotron": "stream_ear.py",
    "supertonic-3": "voice_runtime.py",
    "silero-vad": "voice_runtime.py",
    "smart-turn": "voice_runtime.py",
  };

  it("the kernel file that opens each model names the very folder the registry lists", () => {
    const byId = new Map(folderRows.map((row) => [row.catalogId, row]));
    for (const [id, owner] of Object.entries(OWNERS)) {
      const row = byId.get(id);
      expect(row, `${id} is in the registry`).toBeTruthy();
      expect(row!.dir.join("/"), id).toBe(`models/${id}`);
      expect(kernelNames(id), `${id} is opened by ${owner}`).toContain(owner);
    }
  });

  it("the Lekhani data pin lives in models/lekhani-hi, the folder kernel/lekhani_translit.py opens", () => {
    expect(pins.PLAN_PINS).toHaveProperty("lekhani-hi");
    expect(kernelSources.get("lekhani_translit.py")).toMatch(/MODEL_DIR\s*=\s*"lekhani-hi"/);
  });

  it("every MODEL_DIR a kernel module opens is a registry model, so none is a folder only the kernel knows", () => {
    const known = new Set([
      ...weights.modelRegistry().map((row) => row.catalogId),
      ...Object.keys(pins.PLAN_PINS),
    ]);
    const stray: string[] = [];
    for (const [name, text] of kernelSources) {
      for (const match of text.matchAll(/^MODEL_DIR\s*=\s*"([a-z0-9-]+)"/gm)) {
        if (!known.has(match[1]!)) stray.push(`${name}:${match[1]}`);
      }
    }
    expect(stray).toEqual([]);
  });

  it("the ear tables name each model once, so a folder has one owner row", () => {
    const ids = [...weights.EAR_MODELS, ...weights.EXTRA_MODELS, ...weights.DERIVED_EARS].map(
      (row) => row.catalogId,
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});

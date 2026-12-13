/**
 * The setup load probe opens the speech size the plan chose (the Auto size setup fetched), not a hard-coded small or
 * base. On the owner's PC the plan chose large-v3-turbo, only that folder was on disk, and the probe said "speech model is
 * not cached" for small. The pick is a pure helper (no Python): a throwaway FRIDAY folder stands in for the cache.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const install = require_(path.join(repo, "electron/voice-install.cjs")) as {
  setupProbeModel: (input: {
    planned: string;
    root: string;
    weights: unknown;
    exists?: (file: string) => boolean;
  }) => { size: string; dir: string; catalogId: string };
};
const weights = require_(path.join(repo, "electron/voice-weights.cjs"));
const setup = readFileSync(path.join(repo, "scripts/setup-python.cjs"), "utf8");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A FRIDAY folder with the files `weightsReady` wants for each size (whatever the pin says a folder holds). */
function folderWith(...sizes: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), "friday-probe-size-"));
  made.push(root);
  for (const size of sizes) {
    const dir = path.join(root, "cache", "stt", size);
    mkdirSync(dir, { recursive: true });
    for (const file of [
      "model.bin",
      "config.json",
      "tokenizer.json",
      "vocabulary.json",
      "vocabulary.txt",
    ])
      writeFileSync(path.join(dir, file), "x");
  }
  return root;
}
const pick = (planned: string, root: string) =>
  install.setupProbeModel({
    planned,
    root,
    weights,
    exists: (f) => require_("node:fs").existsSync(f),
  });

describe("setupProbeModel", () => {
  it("opens the planned size when its folder is on disk and nothing else is", () => {
    const root = folderWith("large-v3-turbo");
    const got = pick("large-v3-turbo", root);
    expect(got.size).toBe("large-v3-turbo");
    expect(got.dir).toBe(path.join(root, "cache", "stt", "large-v3-turbo"));
    expect(got.catalogId).toBe("faster-whisper-large-v3-turbo");
  });

  it("falls back to the nearest installed size when the planned one is not there", () => {
    const root = folderWith("small");
    const got = pick("large-v3-turbo", root);
    expect(got.size).toBe("small");
    expect(got.dir).toBe(path.join(root, "cache", "stt", "small"));
    expect(got.catalogId).toBe(weights.STT_CATALOG.small);
  });

  it("with nothing on disk keeps the planned size and no folder, so the 'not cached' notice stays", () => {
    const got = pick("large-v3-turbo", folderWith());
    expect(got).toEqual({
      size: "large-v3-turbo",
      dir: "",
      catalogId: "faster-whisper-large-v3-turbo",
    });
  });

  it("a planned size the catalog does not know falls back to small", () => {
    const got = pick("", folderWith());
    expect(got.size).toBe("small");
    expect(got.catalogId).toBe("faster-whisper-small");
  });
});

describe("the setup load probe uses it", () => {
  const body = setup.slice(
    setup.indexOf("function fetchModelsAndProbe()"),
    setup.indexOf("function voiceSmokeTest("),
  );

  it("no longer searches a fixed [small, base] list; it asks the plan and passes the same trio as the voice check", () => {
    expect(body).not.toContain('["small", "base"]');
    expect(body).toContain("budgetForProbe(");
    expect(body).toContain("setupProbeModel(");
    expect(body).toContain('"--load-probe", "--model"');
    expect(body).toContain("FRIDAY_STT_MODEL: probeModel.size");
    expect(body).toContain("const sttDir = probeModel.dir;");
    expect(body).toContain("FRIDAY_STT_MODEL_PATH: sttDir");
  });

  it("the notice keeps its id and follows the probed size to its Install Manager row", () => {
    expect(body).toContain('id: "voice:whisper-model"');
    expect(body).toContain("installManagerId: `voice:${probeModel.catalogId}`");
    expect(body).not.toContain('installManagerId: "voice:faster-whisper-small"');
    expect(body).toContain('log("speech model is not cached")');
  });

  it("builds no path by hand with a backslash", () => {
    expect(body).not.toMatch(/cache\\\\stt|\\\\stt\\\\/);
  });
});

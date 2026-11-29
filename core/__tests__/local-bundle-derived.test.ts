/**
 * A local build of a derived ear (the converted copy of a source checkpoint) is held to the DERIVED pin (the converted
 * files of the FRIDAY release plan), never to the source repository's pin: a matching build installs, a build whose file
 * differs from the plan is thrown away with a notice. Offline: temp folders and a fake pin, nothing else is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const weights = req("../../electron/voice-weights.cjs");
const local = req("../../electron/local-sources.cjs");
const bundleLib = req("../../electron/build-bundle.cjs");
const download = req("../../electron/model-download.cjs");

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const ID = "hinglish-ear-pro";
const SOURCE: Record<string, string> = {
  "model.bin": "source-checkpoint-bytes",
  "config.json": "{}",
  "tokenizer.json": "{t}",
  "vocabulary.json": "[v]",
  "preprocessor_config.json": "{p}",
};
const CONVERTED: Record<string, string> = { ...SOURCE, "model.bin": "converted-int8" };
const REPO = (weights.DERIVED_EARS as { repo: string }[])[0]!.repo;
const sourcePin = {
  revision: "d".repeat(40),
  files: Object.fromEntries(
    Object.entries(SOURCE).map(([n, t]) => [n, { sha256: sha(t), bytes: t.length }]),
  ),
};
const manifest = {
  pack: "friday-models",
  repository: "o/r",
  tag: "friday-models-2026.1.1",
  revision: "2026.1.1",
  partBytes: 1900000000,
  assets: Object.entries(CONVERTED).map(([name, text]) => ({
    fridayId: "friday-ear-hinglish-pro",
    path: name,
    file: `friday-ear-hinglish-pro--${name}`,
    sha256: sha(text),
    bytes: text.length,
    parts: 1,
    from:
      name === "model.bin"
        ? { pin: REPO, file: name, recipe: "ct2-int8", derivedSha256: sha(text) }
        : { pin: REPO, file: name, recipe: "copy" },
  })),
};

let tmp = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-local-derived-"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function run(builtFiles: Record<string, string>, onDisk: Record<string, string> = builtFiles) {
  const installRoot = path.join(tmp, "friday");
  const built = path.join(tmp, "built");
  const modelDir = path.join(built, "models", ID);
  fs.mkdirSync(modelDir, { recursive: true });
  for (const [name, text] of Object.entries(onDisk))
    fs.writeFileSync(path.join(modelDir, name), text);
  bundleLib.write(
    path.join(built, bundleLib.FILE_NAME),
    bundleLib.build({
      product: "FRIDAY",
      channel: "stable",
      version: "1.2.5.8",
      commit: null,
      caller: "cmd",
      app: [{ name: "FRIDAY-Setup-1.2.5.8.exe", kind: "installer", bytes: 3, sha256: sha("exe") }],
      inExe: { builtins: { sha256: sha("b") }, wheelhouse: null },
      packs: [],
      models: [
        {
          fridayId: ID,
          dir: `models/${ID}`,
          files: Object.entries(builtFiles).map(([name, text]) => ({
            path: name,
            bytes: text.length,
            sha256: sha(text),
          })),
        },
      ],
    }),
  );
  const models = path.join(installRoot, "models");
  fs.mkdirSync(models, { recursive: true });
  const deps = {
    pinForRepo: (name: string) => (name === REPO ? sourcePin : null),
    hub: { engineMode: () => "own", isBroken: () => false },
    env: {},
    fridayModels: manifest,
    localBundles: local.discoverLocalBundles(installRoot, {
      env: {},
      readRegistry: () => null,
      portableDir: "",
      readBuildRoots: () => [{ root: built, kind: "staging" }],
    }),
  };
  const events: string[] = [];
  return download
    .downloadModel(
      { modelId: ID, dir: models, sources: [] },
      (e: { status?: string }) => {
        if (e?.status) events.push(e.status);
      },
      undefined,
      deps,
    )
    .then((result: { ok: boolean; via?: string }) => ({
      result,
      events,
      folder: path.join(models, ID),
    }));
}

describe("a local build of a derived ear is checked against the derived pin", () => {
  it("accepts a build that holds exactly the converted files", async () => {
    const { result, folder } = await run(CONVERTED);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.via).toBe("local-bundle");
    expect(fs.readFileSync(path.join(folder, "model.bin"), "utf8")).toBe("converted-int8");
  });

  it("throws away a build whose file differs from the plan and says so", async () => {
    // The build lists the planned hash but holds other bytes of the same size.
    const { result, folder } = await run(CONVERTED, {
      ...CONVERTED,
      "model.bin": "converted-int9",
    });
    expect(result.via).not.toBe("local-bundle");
    expect(JSON.stringify(result)).toContain("checksum mismatch");
    expect(fs.existsSync(path.join(folder, "model.bin"))).toBe(false);
  });
});

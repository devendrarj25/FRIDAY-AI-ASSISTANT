/**
 * The three acquired optional ears, pinned: FRIDAY Ear English (int8 ONNX, English), FRIDAY Ear Swift (Hindi, Hinglish
 * and Indian English) and FRIDAY Ear Quick (tiny int8 ONNX, English, with its vocabulary as a second pin). Each is a
 * candidate that is downloaded on demand only, never bundled, never a default. Offline: no download, no network, no clock.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { createRequire } from "node:module";
import { modelById } from "../../src/lib/friday/model-catalog";
import { VOICE_MODEL_IDS } from "../../src/lib/friday/models-engine";

// The model CHOICE is in electron/voice-pins.cjs; the commit, SHA-256 and exact size of every file are the resolver's
// record. This record (one answer per file, a digest made from the file's name and size, the size hint as exact size) stands in
// for it in a temp data root, so the tests below read pins the way the app does once it has resolved them.
const COMMIT = "5eed".padEnd(40, "f");
const recordPins = createRequire(import.meta.url)("../../electron/voice-pins.cjs") as {
  PINS: Record<string, { files: Record<string, { sizeHint: number }> }>;
  pinSpec: (id: string) => Array<{ id: string }>;
  refreshResolved: () => void;
};
function writePinRecord(dataRoot: string) {
  const entries: Record<string, unknown> = {};
  // The FRIDAY Voice Weights manifest lists each acquired file with its digest: where the pack copies a pin, the
  // resolver record carries that same digest, so the manifest and the pins are checked against one another.
  const packed = new Map<string, string>();
  const packManifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../config/friday-models.json"), "utf8"),
  ) as { assets: Array<{ from: { pin: string; file: string }; sha256: string }> };
  for (const asset of packManifest.assets)
    packed.set(`${asset.from.pin}:${asset.from.file}`, asset.sha256);
  for (const [repo, pin] of Object.entries(recordPins.PINS)) {
    for (const spec of recordPins.pinSpec(repo)) {
      const name = spec.id.split(":").slice(2).join(":");
      entries[spec.id] = {
        resolvedAt: "2026-12-04T00:00:00.000Z",
        runId: "fixture",
        etag: null,
        lastModified: null,
        result: {
          id: spec.id,
          ok: true,
          version: COMMIT,
          tag: COMMIT,
          url: `https://huggingface.co/${repo}/resolve/${COMMIT}/${name}`,
          sha256:
            packed.get(`${repo}:${name}`) ??
            crypto
              .createHash("sha256")
              .update(`${name}:${pin.files[name]!.sizeHint}`)
              .digest("hex"),
          digestSource: "official",
          size: pin.files[name]!.sizeHint,
          source: "hf-file",
        },
      };
    }
  }
  fs.mkdirSync(path.join(dataRoot, "cache"), { recursive: true });
  fs.writeFileSync(
    path.join(dataRoot, "cache", "resolved.json"),
    JSON.stringify({ schema: 1, entries }),
  );
}
const savedPinRoot = process.env["FRIDAY_ROOT"];
const pinRecordRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pin-record-"));
beforeAll(() => {
  process.env["FRIDAY_ROOT"] = pinRecordRoot;
  writePinRecord(pinRecordRoot);
  recordPins.refreshResolved();
});
afterAll(() => {
  if (savedPinRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedPinRoot;
  recordPins.refreshResolved();
  fs.rmSync(pinRecordRoot, { recursive: true, force: true });
});

type Pin = {
  revision: string;
  license: string;
  licenseRecord: { id: string; url: string; redistribution: string; checkedAt: string };
  files: Record<string, { sizeHint: number; sha256: string; bytes: number }>;
};
type Asset = {
  fridayId: string;
  fridayName: string;
  path: string;
  file: string;
  sha256: string;
  bytes: number;
  parts: number;
  from: { pin: string; file: string; recipe: string };
};
type Manifest = {
  assets: Asset[];
  packs: Array<{ id: string; models?: string[] }>;
};
const req = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const pins = req("../../electron/voice-pins.cjs") as {
  PINS: Record<string, Pin>;
  pinForRepo: (repo: string) => Pin | null;
  pinnedBytes: (pin: Pin) => number;
  manifestFor: (repo: string) => { diskBytes: number; revision: string; basis: string } | null;
  bundleAllowed: (pin: unknown) => boolean;
};
const weights = req("../../electron/voice-weights.cjs") as {
  EXTRA_MODELS: Array<{
    catalogId: string;
    repo: string;
    rowId: string;
    label: string;
    kind: string;
  }>;
  ENGLISH_EAR_REPO: string;
  SWIFT_EAR_REPO: string;
  QUICK_EAR_REPO: string;
  QUICK_VOCAB_REPO: string;
  modelRegistry: () => Array<{
    catalogId: string;
    repo: string | null;
    dir: string[];
    label: string;
  }>;
  fridayReleasePlan: (
    repo: string,
    deps: Record<string, unknown>,
  ) => { tag: string; files: Array<{ name: string; sha256: string; bytes: number }> } | null;
  voiceModelsOnDisk: (
    root: string,
    exists: (file: string) => boolean,
  ) => Array<{ catalogId: string }>;
};
const builder = req("../../scripts/build-friday-models.cjs") as {
  manifestProblems: (manifest: unknown, pins: unknown) => string[];
  refusedModels: (manifest: unknown, pins: unknown, gate: unknown) => unknown[];
};
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "config/friday-models.json"), "utf8"),
) as Manifest;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

/** Every chosen file with the size read from the Hugging Face API on 2026-11-27 (now the size hint). */
const EXPECTED: Record<
  string,
  {
    license: string;
    redistribution: string;
    catalogId: string;
    fridayId: string;
    name: string;
    files: Record<string, { bytes: number }>;
  }
> = {
  "istupakov/parakeet-tdt-0.6b-v2-onnx": {
    license: "CC-BY-4.0",
    redistribution: "attribution",
    catalogId: "parakeet-ear",
    fridayId: "friday-ear-english",
    name: "FRIDAY Ear English",
    files: {
      "config.json": {
        bytes: 97,
      },
      "decoder_joint-model.int8.onnx": {
        bytes: 8998286,
      },
      "encoder-model.int8.onnx": {
        bytes: 652184014,
      },
      "vocab.txt": {
        bytes: 9384,
      },
    },
  },
  "udgamlabs/Shruti-ONNX": {
    license: "Apache-2.0",
    redistribution: "permissive",
    catalogId: "shruti-ear",
    fridayId: "friday-ear-swift",
    name: "FRIDAY Ear Swift",
    files: {
      LICENSE: {
        bytes: 11358,
      },
      NOTICE: {
        bytes: 1031,
      },
      "hi/onnx-int8/decoder.onnx": {
        bytes: 32293075,
      },
      "hi/onnx-int8/encoder.onnx": {
        bytes: 19633861,
      },
      "hi/onnx-int8/frontend.onnx": {
        bytes: 911143,
      },
      "hi/onnx-int8/shruti.json": {
        bytes: 94153,
      },
      "hi/onnx/decoder.onnx": {
        bytes: 20480122,
      },
      "hi/onnx/encoder.onnx": {
        bytes: 10604825,
      },
      "hi/onnx/frontend.onnx": {
        bytes: 911143,
      },
      "hi/onnx/shruti.json": {
        bytes: 94153,
      },
    },
  },
  "moonshine-ai/moonshine": {
    license: "MIT",
    redistribution: "permissive",
    catalogId: "moonshine-ear",
    fridayId: "friday-ear-quick",
    name: "FRIDAY Ear Quick",
    files: {
      "onnx/merged/tiny/quantized/decoder_model_merged.onnx": {
        bytes: 20243286,
      },
      "onnx/merged/tiny/quantized/encoder_model.onnx": {
        bytes: 7937661,
      },
    },
  },
  "moonshine-ai/moonshine-tiny": {
    license: "MIT",
    redistribution: "permissive",
    catalogId: "moonshine-ear-vocab",
    fridayId: "friday-ear-quick-vocab",
    name: "FRIDAY Ear Quick Vocabulary",
    files: {
      "tokenizer.json": {
        bytes: 1985530,
      },
    },
  },
};

const REPOS = Object.keys(EXPECTED);

describe("the acquired ears are chosen by repository and files, read at the resolver record's revision, SHA-256 and bytes", () => {
  it.each(REPOS)("%s parses and matches its read-back digests", (repo) => {
    const want = EXPECTED[repo]!;
    const pin = pins.pinForRepo(repo)!;
    expect(pin, repo).toBeTruthy();
    expect(pin.revision).toMatch(HEX40);
    expect(pin.revision).toBe(COMMIT); // the commit is the resolver record's
    expect(pin.license).toBe(want.license);
    expect(
      Object.fromEntries(Object.entries(pin.files).map(([name, row]) => [name, row.sizeHint])),
    ).toEqual(
      Object.fromEntries(Object.entries(want.files).map(([name, row]) => [name, row.bytes])),
    );
    for (const [name, row] of Object.entries(pin.files)) {
      expect(row.sha256, name).toMatch(HEX64); // the resolver record's digest
      expect(Number.isInteger(row.bytes) && row.bytes > 0, name).toBe(true);
      expect(row.bytes, name).toBe(row.sizeHint);
    }
  });

  it("holds Moonshine only under its current organisation names", () => {
    expect(weights.QUICK_EAR_REPO).toBe("moonshine-ai/moonshine");
    expect(weights.QUICK_VOCAB_REPO).toBe("moonshine-ai/moonshine-tiny");
    expect(
      Object.keys(pins.PINS)
        .filter((repo) => /moonshine/i.test(repo))
        .sort(),
    ).toEqual(["moonshine-ai/moonshine", "moonshine-ai/moonshine-tiny"]);
    for (const file of [
      "electron/voice-pins.cjs",
      "electron/voice-weights.cjs",
      "src/lib/friday/model-catalog.ts",
      "config/friday-models.json",
    ]) {
      expect(fs.readFileSync(path.join(root, file), "utf8"), file).not.toMatch(/UsefulSensors/i);
    }
  });

  it("pins the three Swift subfolder sets whole, with the Hindi folders only", () => {
    const names = Object.keys(pins.pinForRepo(weights.SWIFT_EAR_REPO)!.files);
    for (const set of ["hi/onnx", "hi/onnx-int8"]) {
      for (const file of ["frontend.onnx", "encoder.onnx", "decoder.onnx", "shruti.json"])
        expect(names, `${set}/${file}`).toContain(`${set}/${file}`);
    }
    expect(names.filter((n) => n.includes("/") && !/^hi\/onnx(-int8)?\//.test(n))).toEqual([]);
  });

  it("has the manifest facts the hardware budget reads, from the pinned bytes", () => {
    for (const repo of REPOS) {
      const facts = pins.manifestFor(repo)!;
      expect(facts, repo).not.toBeNull();
      expect(facts.diskBytes).toBe(pins.pinnedBytes(pins.pinForRepo(repo)!));
      expect(facts.revision).toBe(COMMIT);
    }
    expect(pins.manifestFor(weights.ENGLISH_EAR_REPO)!.basis).toBe("measured");
  });
});

describe("the licence gate allows each pin to be redistributed", () => {
  it.each(REPOS)("%s carries a licence record that bundleAllowed accepts", (repo) => {
    const pin = pins.pinForRepo(repo)!;
    expect(pin.licenseRecord.id).toBe(EXPECTED[repo]!.license);
    expect(pin.licenseRecord.redistribution).toBe(EXPECTED[repo]!.redistribution);
    expect(pin.licenseRecord.url.startsWith("https://")).toBe(true);
    expect(pins.bundleAllowed(pin), repo).toBe(true);
  });

  it("is refused by the gate when the record is dropped", () => {
    const pin = pins.pinForRepo(weights.ENGLISH_EAR_REPO)!;
    expect(pins.bundleAllowed({ ...pin, licenseRecord: undefined })).toBe(false);
    expect(
      pins.bundleAllowed({ ...pin, licenseRecord: { ...pin.licenseRecord, id: "CC-BY-SA-4.0" } }),
    ).toBe(false);
  });
});

describe("each ear is a FRIDAY row, with no other developer's name in what the owner sees", () => {
  const rows = REPOS.map((repo) => [repo, EXPECTED[repo]!] as const);

  it.each(rows)("%s is registered with its FRIDAY label and a catalogue row", (repo, want) => {
    const extra = weights.EXTRA_MODELS.find((row) => row.repo === repo)!;
    expect(extra, repo).toBeTruthy();
    expect(extra.catalogId).toBe(want.catalogId);
    expect(extra.rowId).toBe(`${want.catalogId}-pin`);
    expect(extra.label).toBe(want.name);
    expect(extra.kind).toBe("stt");
    const row = modelById.get(want.catalogId)!;
    expect(row, want.catalogId).toBeTruthy();
    expect(row.name).toBe(want.name);
    expect(row.category).toBe("Speech to Text");
    expect(row.url).toBe(`https://huggingface.co/${repo}`);
    expect(row.license).toBe(want.license);
    expect(row.installed ?? null).toBeNull();
    expect(VOICE_MODEL_IDS).toContain(want.catalogId);
    const entry = weights.modelRegistry().find((item) => item.catalogId === want.catalogId)!;
    expect(entry.repo).toBe(repo);
    expect(entry.dir).toEqual(["models", want.catalogId]);
  });

  it("uses the three FRIDAY names", () => {
    const names = weights.EXTRA_MODELS.map((row) => row.label);
    for (const name of ["FRIDAY Ear English", "FRIDAY Ear Swift", "FRIDAY Ear Quick"])
      expect(names).toContain(name);
    const credit =
      /nvidia|parakeet|nemo|shruti|udgam|cactus|whistle|moonshine|useful|istupakov|apache|creative commons/i;
    for (const repo of REPOS) {
      const want = EXPECTED[repo]!;
      expect(want.name).not.toMatch(credit);
      expect(modelById.get(want.catalogId)!.name).not.toMatch(credit);
    }
  });

  it("is installed only when every pinned file is on disk", () => {
    for (const repo of REPOS) {
      const want = EXPECTED[repo]!;
      const names = Object.keys(want.files);
      const have = (missing: string) => (file: string) =>
        names.some(
          (name) =>
            name !== missing &&
            file.endsWith(`${want.catalogId}${path.sep}${name.split("/").join(path.sep)}`),
        );
      const ids = (missing: string) =>
        weights.voiceModelsOnDisk("/friday", have(missing)).map((row) => row.catalogId);
      expect(ids("")).toContain(want.catalogId);
      for (const name of names) expect(ids(name)).not.toContain(want.catalogId);
    }
  });
});

describe("the ears are in the FRIDAY Voice Weights pack, as unchanged copies of their pins", () => {
  const voice = () => manifest.packs.find((pack) => pack.id === "voice-weights")!;

  it("names the four models in the voice pack and in no other", () => {
    for (const repo of REPOS) expect(voice().models).toContain(EXPECTED[repo]!.fridayId);
    for (const pack of manifest.packs.filter((p) => p.id !== "voice-weights"))
      for (const repo of REPOS) expect(pack.models || []).not.toContain(EXPECTED[repo]!.fridayId);
  });

  it("lists every pinned file once, with the pin's own SHA-256 and size and FRIDAY names", () => {
    for (const repo of REPOS) {
      const want = EXPECTED[repo]!;
      const assets = manifest.assets.filter((a) => a.fridayId === want.fridayId);
      expect(assets.map((a) => a.from.file).sort()).toEqual(Object.keys(want.files).sort());
      for (const a of assets) {
        expect(a.from.pin).toBe(repo);
        expect(a.from.recipe).toBe("copy");
        expect(a.fridayName).toBe(want.name);
        expect(a.file.startsWith(`${want.fridayId}--`)).toBe(true);
        expect(a.sha256).toBe(pins.pinForRepo(repo)!.files[a.from.file]!.sha256);
        expect(a.bytes).toBe(want.files[a.from.file]!.bytes);
      }
    }
  });

  it("passes the builder's own checks and the bundle gate", () => {
    expect(builder.manifestProblems(manifest, pins.PINS)).toEqual([]);
    expect(builder.refusedModels(manifest, pins.PINS, pins.bundleAllowed)).toEqual([]);
  });

  it("gives each pin a release plan from the voice tag, so the release is tried before the upstream page", () => {
    for (const repo of REPOS) {
      const plan = weights.fridayReleasePlan(repo, { fridayModels: manifest, env: {} })!;
      expect(plan, repo).toBeTruthy();
      expect(plan.tag).toMatch(/^friday-voice-weights-/);
      expect(plan.files.map((f) => f.name).sort()).toEqual(
        Object.keys(EXPECTED[repo]!.files).sort(),
      );
    }
  });
});

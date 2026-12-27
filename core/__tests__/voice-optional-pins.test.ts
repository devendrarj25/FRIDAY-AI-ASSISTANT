/**
 * The optional pins added with the voice engine registry (the DPDFNet and GTCRN denoisers, the WeSpeaker speaker model,
 * the Hindi Vaani ear): exact pins, Models rows with credit, the fit the Install Manager shows from facts, and the Doctor
 * self-test rows. Offline: a fake runner stands in for the kernel, the disk is a temp folder, nothing is downloaded.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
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
          sha256: crypto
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
  files: Record<string, { sha256: string; bytes: number }>;
};
type Row = {
  id: string;
  ok: boolean;
  optional?: boolean;
  installId?: string;
  detail: string;
  label?: string;
  blocked?: boolean;
  required?: boolean;
};
const req = createRequire(import.meta.url);
const pins = req("../../electron/voice-pins.cjs") as {
  pinForRepo: (repo: string) => Pin | null;
  pinnedBytes: (pin: Pin) => number;
  SELF_TESTS: Record<
    string,
    {
      kind: string;
      wrapper: string | null;
      file?: string;
      needs?: string[];
      companion?: { file: string; sourceRepo: string; reason: string };
    }
  >;
};
const weights = req("../../electron/voice-weights.cjs") as {
  DENOISE_REPO: string;
  GTCRN_REPO: string;
  SPEAKER_REPO: string;
  HINDI_VAANI_REPO: string;
  HINGLISH_TRELIS_REPO: string;
  STREAM_EAR_REPO: string;
  EAR_MODELS: { catalogId: string; repo: string }[];
  EXTRA_MODELS: { catalogId: string; repo: string; rowId: string }[];
  pinSelfTests: (
    root: string,
    deps: {
      exists?: (file: string) => boolean;
      runSelfTest?: (input: { catalogId: string; dir: string; spec: unknown }) => Promise<unknown>;
    },
  ) => Promise<Row[]>;
};
const catalog = req("../../electron/installer-catalog.cjs") as {
  voiceRows: (
    root: string,
    deps: Record<string, unknown>,
  ) => { id: string; byRevision?: boolean; [key: string]: unknown }[];
};
const fit = req("../../electron/engine-fit.cjs") as {
  classify: (row: unknown, facts: unknown) => { state: string; reasons: { text: string }[] };
};

const HEX64 = /^[0-9a-f]{64}$/;
const made: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-optpins-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) fs.rmSync(made.pop()!, { recursive: true, force: true });
});

const PINNED = [
  { id: "denoise-dpdfnet", repo: weights.DENOISE_REPO },
  { id: "denoise-gtcrn", repo: weights.GTCRN_REPO },
  { id: "speaker-wespeaker", repo: weights.SPEAKER_REPO },
  { id: "hindi-vaani-ear", repo: weights.HINDI_VAANI_REPO },
  { id: "stream-ear-nemotron", repo: weights.STREAM_EAR_REPO },
  { id: "hinglish-ear-trelis", repo: weights.HINGLISH_TRELIS_REPO },
];

describe("the pins read from the Hugging Face API on 2026-11-23", () => {
  it("pin the one graph each needs, by revision, SHA-256 and bytes", () => {
    const dpdf = pins.pinForRepo("Ceva-IP/DPDFNet")!;
    expect(dpdf.license).toBe("Apache-2.0");
    expect(dpdf.revision).toBe(COMMIT);
    expect(Object.keys(dpdf.files)).toEqual(["onnx/dpdfnet2.onnx"]);
    expect(dpdf.files["onnx/dpdfnet2.onnx"]).toMatchObject({
      sizeHint: 10178747,
      bytes: 10178747,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const gtcrn = pins.pinForRepo("TigreGotico/audiosronnx-gtcrn")!;
    expect(gtcrn.license).toBe("MIT");
    expect(gtcrn.revision).toBe(COMMIT);
    expect(Object.keys(gtcrn.files)).toEqual(["gtcrn_simple.onnx"]);
    expect(gtcrn.files["gtcrn_simple.onnx"]).toMatchObject({
      sizeHint: 535638,
      bytes: 535638,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const speaker = pins.pinForRepo("Wespeaker/wespeaker-ecapa-tdnn512-LM")!;
    expect(speaker.license).toBe("CC-BY-4.0");
    expect(speaker.revision).toBe(COMMIT);
    // One file, the full-precision network of its own publisher: the int8 network before it was 30 times slower.
    expect(Object.keys(speaker.files)).toEqual(["voxceleb_ECAPA512_LM.onnx"]);
    expect(speaker.files["voxceleb_ECAPA512_LM.onnx"]).toMatchObject({
      sizeHint: 24861931,
      bytes: 24861931,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const vaani = pins.pinForRepo("bjollans/whisper-large-v3-vaani-hindi-ct2")!;
    expect(vaani.license).toBe("Apache-2.0");
    expect(vaani.revision).toBe(COMMIT);
    expect(vaani.files["model.bin"]).toMatchObject({
      sizeHint: 3087284237,
      bytes: 3087284237,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    for (const pin of [dpdf, gtcrn, speaker, vaani]) {
      expect(pin.revision).toMatch(/^[0-9a-f]{40}$/);
      for (const row of Object.values(pin.files)) expect(row.sha256).toMatch(HEX64);
    }
  });

  it("have a self-test, and none of them claims a live wrapper", () => {
    for (const { repo } of PINNED) {
      const spec = pins.SELF_TESTS[repo]!;
      expect(["onnx-signature", "ct2-folder"]).toContain(spec.kind);
      expect(spec.wrapper).toBeNull();
    }
    expect(pins.SELF_TESTS["Ceva-IP/DPDFNet"]!.file).toBe("onnx/dpdfnet2.onnx");
    expect(pins.SELF_TESTS["TigreGotico/audiosronnx-gtcrn"]!.file).toBe("gtcrn_simple.onnx");
  });
});

describe("the Models rows and the Install Manager rows", () => {
  it("list each with its licence, name and size, uninstalled by default, as audio", () => {
    for (const { id, repo } of PINNED) {
      const row = modelById.get(id)!;
      expect(row.url).toBe(`https://huggingface.co/${repo}`);
      expect(row.license).toBe(pins.pinForRepo(repo)!.license);
      expect(row.installed ?? null).toBeNull();
      expect(VOICE_MODEL_IDS).toContain(id);
    }
    expect(modelById.get("speaker-wespeaker")!.name).toBe("FRIDAY Speaker");
    expect(modelById.get("speaker-wespeaker")!.license).toBe("CC-BY-4.0");
    expect(modelById.get("hindi-vaani-ear")!.name).toMatch(/candidate/);
    expect(modelById.get("hinglish-ear-trelis")!.name).toMatch(/candidate/);
    expect(modelById.get("hinglish-ear-trelis")!.license).toBe("Apache-2.0");
  });

  it("show in the Install Manager as optional voice models, with the fit read from facts", () => {
    const root = temp();
    const rows = catalog.voiceRows(root, {});
    for (const { id } of PINNED) {
      const row = rows.find((entry) => entry.id === `voice:${id}`)!;
      expect(row, id).toMatchObject({ kind: "voice-model", optional: true, installed: false });
      expect(row.byRevision).toBe(true);
    }
    const cpuOnly = {
      ramGb: 8,
      ramFreeGb: 5,
      gpus: [],
      sources: ["os-memory"],
      os: { is64Bit: true },
      cpu: { avx2: true },
      modelDrive: { freeGb: 100 },
      cuda: {},
      network: { online: true, metered: false },
      power: { onAc: true },
      vulkan: false,
    };
    const of = (id: string) =>
      fit.classify(
        rows.find((entry) => entry.id === `voice:${id}`),
        cpuOnly,
      );
    expect(of("denoise-dpdfnet").state).toBe("supported");
    expect(of("denoise-gtcrn").state).toBe("supported");
    expect(of("speaker-wespeaker").state).toBe("supported");
    expect(of("hindi-vaani-ear").state).not.toBe("supported"); // 3 GB of weights, a GPU model, no GPU here
    expect(of("hinglish-ear-trelis").state).not.toBe("supported"); // large-v3 on a CPU: slower than speech, no GPU here
  });
});

describe("the Vaani ear and its missing tokenizer", () => {
  const spec = () => pins.SELF_TESTS["bjollans/whisper-large-v3-vaani-hindi-ct2"]!;

  it("does not ask the pinned files for a tokenizer they cannot hold, and names where it comes from", () => {
    const vaani = pins.pinForRepo("bjollans/whisper-large-v3-vaani-hindi-ct2")!;
    expect(Object.keys(vaani.files)).not.toContain("tokenizer.json");
    expect(spec().needs).toEqual(
      Object.keys(vaani.files)
        .filter((name) => name !== "preprocessor_config.json")
        .sort(),
    );
    expect(spec().needs).not.toContain("tokenizer.json");
    const companion = spec().companion!;
    expect(companion.file).toBe("tokenizer.json");
    const source = pins.pinForRepo(companion.sourceRepo)!;
    expect(source.files[companion.file]).toBeTruthy(); // the large-v3 tokenizer is already pinned
    expect(source.files["vocabulary.json"]!.sha256).toBe(vaani.files["vocabulary.json"]!.sha256); // the same vocabulary
  });

  const stage = (root: string) => {
    for (const name of Object.keys(pins.pinForRepo(weights.HINDI_VAANI_REPO)!.files)) {
      const file = path.join(root, "models", "hindi-vaani-ear", name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
    }
  };

  it("shows a blocked row with its reason, no repair button and no red, until the tokenizer is there", async () => {
    const root = temp();
    stage(root);
    const rows = await weights.pinSelfTests(root, {
      exists: (file) => fs.existsSync(file),
      runSelfTest: async ({ catalogId }) =>
        catalogId === "hindi-vaani-ear"
          ? {
              ok: true,
              blocked: true,
              reason: "blocked-needs-tokenizer.json",
              detail: "needs the large-v3 tokenizer.json",
            }
          : { ok: true, detail: "fine" },
    });
    const row = rows.find((entry) => entry.id === "selftest-hindi-vaani-ear")!;
    expect(row).toMatchObject({ ok: true, blocked: true, required: false, installId: "" });
    expect(row.label).toMatch(/blocked/);
    expect(row.detail).toMatch(/^blocked: needs the large-v3 tokenizer\.json/);
    expect(row.detail).toMatch(/no repair/);
  });
});

describe("the Hinglish mixed-script ear (Trelis, int8 CTranslate2), read from the Hugging Face API on 2026-11-26", () => {
  const REPO = "nikh360pro/capsbro-hinglish-ct2";
  const pin = () => pins.pinForRepo(REPO)!;
  const spec = () => pins.SELF_TESTS[REPO]!;

  it("pins the int8 folder and the licence text by revision, SHA-256 and bytes, and never the float16 copy", () => {
    expect(weights.HINGLISH_TRELIS_REPO).toBe(REPO);
    expect(pin().license).toBe("Apache-2.0");
    expect(pin().revision).toBe(COMMIT);
    expect(Object.keys(pin().files).sort()).toEqual([
      "LICENSE",
      "int8/config.json",
      "int8/model.bin",
      "int8/preprocessor_config.json",
      "int8/tokenizer.json",
      "int8/vocabulary.json",
    ]);
    expect(pin().files["int8/model.bin"]).toMatchObject({
      sizeHint: 1556723863,
      bytes: 1556723863,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(pin().files["int8/vocabulary.json"]).toMatchObject({
      sizeHint: 1120001,
      bytes: 1120001,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(pin().files["LICENSE"]!.bytes).toBe(11358);
    expect(Object.keys(pin().files)).not.toContain("model.bin"); // the 3 GB float16 copy
    for (const name of Object.keys(pin().files)) {
      expect(name).not.toMatch(/\.\.|^\/|\\/); // no traversal out of the model folder
      expect(pin().files[name]!.sha256, name).toMatch(HEX64);
    }
    expect(pins.pinnedBytes(pin())).toBe(1560338830);
  });

  it("is a candidate on demand: a self-test over the int8 folder, no wrapper, no default, not in the setup plan", () => {
    expect(spec().kind).toBe("ct2-folder");
    expect(spec().wrapper).toBeNull();
    expect(spec().companion).toBeUndefined(); // its own tokenizer.json is whole
    for (const name of spec().needs!) expect(Object.keys(pin().files), name).toContain(name);
    expect(spec().needs).toEqual(
      expect.arrayContaining(["int8/model.bin", "int8/tokenizer.json", "int8/vocabulary.json"]),
    );
    const plan = fs.readFileSync(path.join(__dirname, "../../electron/setup-plan.cjs"), "utf8");
    expect(plan).not.toMatch(/hinglish-ear-trelis/);
    const prefetch = fs.readFileSync(
      path.join(__dirname, "../../scripts/prefetch-models.cjs"),
      "utf8",
    );
    expect(prefetch).not.toMatch(/hinglish-ear-trelis|capsbro/);
  });

  it("is an extra model row of its own and leaves the Roman-letter Hinglish ear as it was", () => {
    const row = weights.EXTRA_MODELS.find((entry) => entry.catalogId === "hinglish-ear-trelis")!;
    expect(row.repo).toBe(REPO);
    expect(row.rowId).toBe("hinglish-ear-trelis-pin");
    expect(weights.EAR_MODELS.map((ear) => ear.catalogId)).toContain("hinglish-ear");
    expect(pins.pinForRepo("MSpider3/whisper-hindi2hinglish-swift-ct2")!.revision).toBe(COMMIT);
  });

  it("needs every pinned file, nested ones included, before the folder counts as installed", async () => {
    const root = temp();
    const rows = await weights.pinSelfTests(root, {
      exists: (file) => fs.existsSync(file),
    });
    expect(rows.find((entry) => entry.id === "optional-hinglish-ear-trelis")).toMatchObject({
      ok: true,
      optional: true,
      installId: "hinglish-ear-trelis",
    });
    const dir = path.join(root, "models", "hinglish-ear-trelis");
    for (const name of Object.keys(pin().files).filter((file) => file !== "int8/model.bin")) {
      fs.mkdirSync(path.dirname(path.join(dir, ...name.split("/"))), { recursive: true });
      fs.writeFileSync(path.join(dir, ...name.split("/")), "x");
    }
    const partial = await weights.pinSelfTests(root, { exists: (file) => fs.existsSync(file) });
    expect(partial.map((entry) => entry.id)).toContain("optional-hinglish-ear-trelis");
    fs.writeFileSync(path.join(dir, "int8", "model.bin"), "x");
    const whole = await weights.pinSelfTests(root, { exists: (file) => fs.existsSync(file) });
    expect(whole.map((entry) => entry.id)).toContain("selftest-hinglish-ear-trelis");
    expect(whole.map((entry) => entry.id)).not.toContain("optional-hinglish-ear-trelis");
  });
});

describe("the Doctor self-test rows", () => {
  it("offer the install button for an engine that is not installed, and never require it", async () => {
    const rows = await weights.pinSelfTests(temp(), { exists: () => false });
    expect(rows.map((row) => row.id)).toEqual([
      "optional-friday-live-voice",
      "optional-denoise-dpdfnet",
      "optional-denoise-gtcrn",
      "optional-speaker-wespeaker",
      "optional-hindi-vaani-ear",
      "optional-stream-ear-nemotron",
      "optional-hinglish-ear-trelis",
      "optional-hinglish-ear-pro",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ ok: true, optional: true, required: false });
      // FRIDAY Ear Hinglish Pro installs from its community conversion only, so it has no pinned-repository button.
      expect(row.installId).toBe(
        row.id === "optional-hinglish-ear-pro" ? "" : row.id.replace("optional-", ""),
      );
    }
  });

  const stage = (root: string) => {
    for (const { id, repo } of PINNED) {
      for (const name of Object.keys(pins.pinForRepo(repo)!.files)) {
        const file = path.join(root, "models", id, ...name.split("/"));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "x");
      }
    }
  };

  it("run the engine's own self-test with the pinned spec and say a pass is not use", async () => {
    const root = temp();
    stage(root);
    const seen: { catalogId: string; dir: string; spec: Record<string, unknown> }[] = [];
    const rows = await weights.pinSelfTests(root, {
      exists: (file) => fs.existsSync(file),
      runSelfTest: async (input) => {
        seen.push(input as never);
        return { ok: true, reason: "", detail: "opens and ran one pass" };
      },
    });
    expect(rows.map((row) => row.id)).toEqual([
      "optional-friday-live-voice", // not staged here; its own words are checked below
      "selftest-denoise-dpdfnet",
      "selftest-denoise-gtcrn",
      "selftest-speaker-wespeaker",
      "selftest-hindi-vaani-ear",
      "selftest-stream-ear-nemotron",
      "selftest-hinglish-ear-trelis",
      "optional-hinglish-ear-pro",
    ]);
    for (const row of rows.filter((entry) => entry.id.startsWith("selftest-"))) {
      expect(row).toMatchObject({ ok: true, required: false, installId: "" });
      expect(row.detail).toMatch(/no live wrapper runs it yet/);
    }
    expect(seen.map((entry) => entry.dir)).toEqual(
      PINNED.map(({ id }) => path.join(root, "models", id)),
    );
    expect(seen[0]!.spec).toBe(pins.SELF_TESTS["Ceva-IP/DPDFNet"]);
  });

  it("the live voice says a word: a pass is the voice in use, a failure offers its repair", async () => {
    const root = temp();
    const repo = "btxev3/pocket-tts-onnx";
    for (const name of Object.keys(pins.pinForRepo(repo)!.files)) {
      const file = path.join(root, "models", "friday-live-voice", ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
    }
    const run = async (ok: boolean) =>
      (
        await weights.pinSelfTests(root, {
          exists: (file) => fs.existsSync(file),
          runSelfTest: async ({ spec }) => {
            expect(spec).toMatchObject({ kind: "speaks", folder: "indic-thanushttk" });
            return {
              ok,
              reason: ok ? "" : "cannot-speak",
              detail: ok ? "said one word" : "broken",
            };
          },
        })
      )[0]!;
    expect(await run(true)).toMatchObject({
      id: "selftest-friday-live-voice",
      ok: true,
      detail: "said one word",
    });
    expect(await run(false)).toMatchObject({ ok: false, installId: "friday-live-voice" });
  });

  it("go red with the reason and a repair button when the engine does not open, or the runner breaks", async () => {
    const root = temp();
    stage(root);
    const rows = await weights.pinSelfTests(root, {
      exists: (file) => fs.existsSync(file),
      runSelfTest: async ({ catalogId }) => {
        if (catalogId === "speaker-wespeaker") throw new Error("python is gone");
        return { ok: false, reason: "inputs-differ", detail: "graph inputs are ['x']" };
      },
    });
    // The derived ear is not staged here (its files are the community conversion's, see voice-engine-registry.test.ts).
    for (const row of rows.filter((entry) => entry.id.startsWith("selftest-"))) {
      expect(row.ok, row.id).toBe(false);
      expect(row.required, row.id).toBe(false);
      expect(row.installId, row.id).toBe(row.id.replace("selftest-", ""));
    }
    expect(rows[1]!.detail).toBe("inputs-differ: graph inputs are ['x']");
    expect(rows[2]!.detail).toBe("inputs-differ: graph inputs are ['x']");
    expect(rows.find((row) => row.id === "selftest-speaker-wespeaker")!.detail).toMatch(
      /run-failed: python is gone/,
    );
    const noRunner = await weights.pinSelfTests(root, { exists: (file) => fs.existsSync(file) });
    expect(
      noRunner
        .filter((row) => row.id.startsWith("selftest-"))
        .every((row) => !row.ok && /no-runner/.test(row.detail)),
    ).toBe(true);
  });

  it("is wired into the voice check, which passes the pinned spec to the kernel self-test", () => {
    const source = fs.readFileSync(path.join(__dirname, "../../electron/voice-verify.cjs"), "utf8");
    expect(source).toMatch(/pinSelfTests\(/);
    expect(source).toMatch(/voice_pin_selftest\.py/);
    expect(source).toMatch(/"--spec", JSON\.stringify\(spec\)/);
    expect(fs.existsSync(path.join(__dirname, "../../kernel/voice_pin_selftest.py"))).toBe(true);
  });
});

describe("the registry and the TTS ladder", () => {
  it("the ladder reads the registry and keeps today's order", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "../../src/lib/friday/voice-engine/tts-provider.ts"),
      "utf8",
    );
    expect(source).toMatch(/const LADDER_ORDER = ttsLadderOrder\(\);/);
    expect(source).not.toMatch(/const LADDER_ORDER = \[/);
  });

  it("pinnedBytes of each pin is its disk number", () => {
    for (const { repo } of PINNED)
      expect(pins.pinnedBytes(pins.pinForRepo(repo)!)).toBeGreaterThan(0);
  });
});

describe("a local build is tried before the official source", () => {
  type Source = { kind: string; repo?: string; label?: string };
  const chain = req("../../electron/voice-weights.cjs") as {
    withLocalBundle: (sources: Source[], deps: Record<string, unknown>) => Source[];
  };

  /** A fake disk that has every pinned file of a repository at the pinned size (no multi-hundred-MB temp files). */
  const diskOf = (id: string, pin: Pin) => ({
    statSync: (file: string) => {
      const name = Object.keys(pin.files).find((n) =>
        file.endsWith(path.join("models", id, ...n.split("/"))),
      );
      if (!name) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return { isFile: () => true, size: pin.files[name]!.bytes };
    },
    realpathSync: Object.assign((p: string) => p, { native: (p: string) => p }),
  });
  const bundleFor = (id: string, pin: Pin, tweak = (sha: string) => sha) => ({
    origin: "build-root",
    dir: path.resolve("/built"),
    bundle: {
      packs: [],
      models: [
        {
          fridayId: id,
          dir: `models/${id}`,
          files: Object.entries(pin.files).map(([name, row]) => ({
            path: name,
            bytes: row.bytes,
            sha256: tweak(row.sha256),
          })),
        },
      ],
    },
  });

  it("puts local-bundle first for every optional pinned repository when the build holds the pinned files", () => {
    for (const { id, repo } of PINNED) {
      const pin = pins.pinForRepo(repo)!;
      const sources: Source[] = [{ kind: "hf-repo", repo, label: "Hugging Face" }];
      const out = chain.withLocalBundle(sources, {
        modelId: id,
        localBundles: [bundleFor(id, pin)],
        localFs: diskOf(id, pin),
        env: {},
      });
      expect(
        out.map((s) => s.kind),
        id,
      ).toEqual(["local-bundle", ...out.slice(1).map((s) => s.kind)]);
      expect(out[0]!.label).toBe("local build");
      expect(out[out.length - 1]).toBe(sources[0]);
    }
  });

  it("leaves the chain as it was when the bundle's hash differs from the pin, or the model is not named", () => {
    for (const { id, repo } of PINNED) {
      const pin = pins.pinForRepo(repo)!;
      const sources: Source[] = [{ kind: "hf-repo", repo, label: "Hugging Face" }];
      const wrong = chain.withLocalBundle(sources, {
        modelId: id,
        localBundles: [bundleFor(id, pin, () => "0".repeat(64))],
        localFs: diskOf(id, pin),
        env: {},
      });
      expect(
        wrong.some((s) => s.kind === "local-bundle"),
        id,
      ).toBe(false);
      const unnamed = chain.withLocalBundle(sources, {
        localBundles: [bundleFor(id, pin)],
        localFs: diskOf(id, pin),
        env: {},
      });
      expect(
        unnamed.some((s) => s.kind === "local-bundle"),
        id,
      ).toBe(false);
    }
  });
});

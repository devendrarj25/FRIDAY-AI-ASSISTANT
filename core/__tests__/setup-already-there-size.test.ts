/**
 * "Already there" is size-aware: a file of the pinned size is kept, a cut-off or wrong-size file is fetched again
 * through the normal download road, and a pin with no usable size keeps the old existence rule. Nothing is hashed
 * here (the hash audit stays in Verify and in the model download). Weights are sparse files of the pinned length,
 * so no real model and no network is needed.
 */
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(root, "scripts/prefetch-models.cjs"));
const weights = req(path.join(root, "electron/voice-weights.cjs"));
const pins = req(path.join(root, "electron/voice-pins.cjs"));

type Pin = {
  revision: string;
  canonicalRevision?: string;
  files: Record<string, { bytes: number; sha256: string }>;
};
type Job = { id: string; kind: string; ready: string; job: { modelId?: string } };

const quiet = {
  CI: "",
  GITHUB_ACTIONS: "",
  FRIDAY_SETUP_UPDATE: "0",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_MODEL_FRESHNESS: "0",
};

const made: string[] = [];
function temp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-already-size-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

/** A sparse file of exactly `bytes`: the size is real, nothing is written to disk. */
function sparse(file: string, bytes: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "");
  truncateSync(file, bytes);
}

function placePin(dir: string, pin: Pin, cut: Record<string, number> = {}): void {
  for (const [name, row] of Object.entries(pin.files)) {
    sparse(path.join(dir, ...name.split("/")), cut[name] ?? row.bytes);
  }
}

function rowOf(dir: string, id: string, env: Record<string, string> = {}): Job {
  const plan = prefetch.prefetchPlan(dir, { ...quiet, ...env }, "linux") as Job[];
  const row = plan.find((job) => job.id === id);
  if (!row) throw new Error(`no plan row ${id}`);
  return row;
}

describe("a speech size is here only when its files have the pinned size", () => {
  const pin = pins.pinForRepo(weights.STT_REPOS.base) as Pin;

  it("right size: kept, wrong size: fetched again, one byte short counts", () => {
    const dir = temp();
    const row = rowOf(dir, "stt-base");
    expect(prefetch.alreadyThere(row)).toBe(false);
    placePin(row.ready, pin);
    expect(prefetch.alreadyThere(row)).toBe(true);
    truncateSync(path.join(row.ready, "model.bin"), pin.files["model.bin"]!.bytes - 1);
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("a cut-off tokenizer.json is caught too, not only model.bin", () => {
    const dir = temp();
    const row = rowOf(dir, "stt-base");
    placePin(row.ready, pin, { "tokenizer.json": 10 });
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("a folder certified at the pinned revision (fresh .friday-pin.json) stays trusted", () => {
    const dir = temp();
    const row = rowOf(dir, "stt-base");
    placePin(row.ready, pin, { "model.bin": 5 });
    expect(prefetch.alreadyThere(row)).toBe(false);
    expect(pins.writeMarker(row.ready, weights.STT_REPOS.base, pin)).toBe(true);
    expect(prefetch.alreadyThere(row)).toBe(true);
    // A marker of another revision is not a certificate for this pin.
    writeFileSync(
      path.join(row.ready, ".friday-pin.json"),
      JSON.stringify({ repo: weights.STT_REPOS.base, revision: "0".repeat(40), files: {} }),
    );
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("an unknown pinned size (0 or missing) keeps the existence rule", () => {
    const dir = temp();
    const folder = path.join(dir, "stt");
    sparse(path.join(folder, "config.json"), 7);
    sparse(path.join(folder, "model.bin"), 3);
    const sizeOf = (file: string) => statSync(file).size;
    const unknown = (bytes: unknown) =>
      ({
        revision: "abc",
        files: {
          "config.json": { bytes, sha256: "" },
          "model.bin": { bytes, sha256: "" },
        },
      }) as unknown as Pin;
    for (const bytes of [0, undefined, null, "12", -1]) {
      expect(
        weights.weightsReady(
          folder,
          (f: string) => statSync(f, { throwIfNoEntry: false }) !== undefined,
          { pin: unknown(bytes), sizeOf },
        ),
      ).toBe(true);
    }
    // Without a size reader the old two-argument call is unchanged.
    expect(weights.weightsReady(folder, () => true)).toBe(true);
    expect(weights.weightsReady(folder, () => false)).toBe(false);
  });

  it("the hash is never read: a same-size file with other bytes is still 'here' for the size rule", () => {
    const dir = temp();
    const row = rowOf(dir, "stt-base");
    placePin(row.ready, pin);
    writeFileSync(
      path.join(row.ready, "config.json"),
      Buffer.alloc(pin.files["config.json"]!.bytes, 1),
    );
    expect(prefetch.alreadyThere(row)).toBe(true);
  });
});

describe("a pinned voice model folder and the neural voice follow the pin too", () => {
  it("the neural voice without the marker: right sizes here, one cut-off file there", () => {
    const dir = temp();
    const row = rowOf(dir, "supertonic-3", { FRIDAY_PREFETCH_TTS: "1" });
    const pin = pins.pinForRepo(weights.TTS_REPO) as Pin;
    const folder = path.join(dir, "models", "supertonic-3");
    placePin(folder, pin);
    expect(prefetch.alreadyThere(row)).toBe(true);
    const some = Object.keys(pin.files)[0] as string;
    truncateSync(path.join(folder, ...some.split("/")), 1);
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("the completion marker does not vouch for a cut-off pinned file", () => {
    const dir = temp();
    const row = rowOf(dir, "supertonic-3", { FRIDAY_PREFETCH_TTS: "1" });
    const pin = pins.pinForRepo(weights.TTS_REPO) as Pin;
    const folder = path.join(dir, "models", "supertonic-3");
    placePin(folder, pin);
    writeFileSync(path.join(folder, ".friday-complete"), "");
    expect(prefetch.alreadyThere(row)).toBe(true);
    const some = Object.keys(pin.files)[0] as string;
    truncateSync(path.join(folder, ...some.split("/")), 1);
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("voiceModelsOnDisk lists a pinned ear only with the pinned sizes when a size reader is given", () => {
    const dir = temp();
    const ear = (
      weights.modelRegistry() as Array<{ catalogId: string; repo?: string; dir: string[] }>
    ).find((row) => row.repo && row.dir[0] === "models" && pins.pinForRepo(row.repo));
    if (!ear) throw new Error("no pinned registry model");
    const pin = pins.pinForRepo(ear.repo) as Pin;
    const folder = path.join(dir, ...ear.dir);
    placePin(folder, pin);
    const exists = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;
    const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? -1;
    const has = (list: Array<{ catalogId: string }>) =>
      list.some((row) => row.catalogId === ear.catalogId);
    expect(has(weights.voiceModelsOnDisk(dir, exists, { sizeOf }))).toBe(true);
    const some = Object.keys(pin.files)[0] as string;
    truncateSync(path.join(folder, ...some.split("/")), 1);
    expect(has(weights.voiceModelsOnDisk(dir, exists, { sizeOf }))).toBe(false);
    // Without a size reader the answer is the old existence answer.
    expect(has(weights.voiceModelsOnDisk(dir, exists))).toBe(true);
  });
});

describe("a pinned single file (helper) is size-checked before it is hashed", () => {
  it("right bytes: here; cut-off: not here", () => {
    const dir = temp();
    const body = Buffer.from("pinned helper bytes");
    const file = path.join(dir, "helper.onnx");
    writeFileSync(file, body);
    const row = {
      id: "helper",
      kind: "pinned",
      ready: file,
      job: {
        sources: [
          {
            kind: "url",
            url: "x",
            sha256: createHash("sha256").update(body).digest("hex"),
            bytes: body.length,
          },
        ],
      },
    };
    expect(prefetch.alreadyThere(row)).toBe(true);
    writeFileSync(file, body.subarray(0, 5));
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("a pinned source without a known size keeps the digest-only rule", () => {
    const dir = temp();
    const body = Buffer.from("no size listed");
    const file = path.join(dir, "helper.onnx");
    writeFileSync(file, body);
    const row = {
      id: "helper",
      kind: "pinned",
      ready: file,
      job: {
        sources: [
          { kind: "url", url: "x", sha256: createHash("sha256").update(body).digest("hex") },
        ],
      },
    };
    expect(prefetch.alreadyThere(row)).toBe(true);
  });
});

describe("a run fetches a cut-off file again and leaves a good one alone", () => {
  it("first run downloads the truncated speech size through the normal road, second run downloads nothing", async () => {
    const dir = temp();
    const pin = pins.pinForRepo(weights.STT_REPOS.base) as Pin;
    const row = rowOf(dir, "stt-base");
    placePin(row.ready, pin, { "model.bin": 100 });
    const asked: string[] = [];
    const run = () =>
      prefetch.prefetch(dir, {
        platform: "linux",
        env: { ...quiet, FRIDAY_PREFETCH_STT_LITE: "0" },
        log: () => {},
        download: async (job: { modelId: string; dir: string }) => {
          asked.push(job.modelId);
          if (job.modelId === "base") placePin(path.join(job.dir, "base"), pin);
          return { ok: true, source: "stand-in" };
        },
      });
    const first = await run();
    expect(asked).toContain("base");
    expect(first.find((r: { id: string }) => r.id === "stt-base")).toMatchObject({
      ok: true,
      downloaded: true,
    });
    expect(statSync(path.join(row.ready, "model.bin")).size).toBe(pin.files["model.bin"]!.bytes);
    asked.length = 0;
    const second = await run();
    expect(asked).not.toContain("base");
    expect(second.find((r: { id: string }) => r.id === "stt-base")).toMatchObject({
      ok: true,
      downloaded: false,
    });
  });

  it("a failed refetch of a cut-off file is a notice row, not a throw", async () => {
    const dir = temp();
    const pin = pins.pinForRepo(weights.STT_REPOS.base) as Pin;
    const row = rowOf(dir, "stt-base");
    placePin(row.ready, pin, { "model.bin": 100 });
    const rows = await prefetch.prefetch(dir, {
      platform: "linux",
      env: { ...quiet, FRIDAY_PREFETCH_STT_LITE: "0" },
      log: () => {},
      download: async () => ({ ok: false, error: "offline", source: "stand-in", attempts: [] }),
    });
    expect(rows.find((r: { id: string }) => r.id === "stt-base")).toMatchObject({ ok: false });
  });
});

describe("source pins", () => {
  it("the size check lives next to the pin and reads sizes only", () => {
    const src = readFileSync(path.join(root, "electron/voice-weights.cjs"), "utf8");
    expect(src).toMatch(/function pinFitsSizes/);
  });
});

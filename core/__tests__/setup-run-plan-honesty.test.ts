/**
 * Four honesty gaps of the setup run: a weak processor is named as the reason `small` is skipped (not RAM), `--voice
 * --dry-run` plans from the same measured facts as the real run and totals every file it lists, a missing Ollama installer
 * is an engines notice (not a voice-models one), and the bare `npm run setup:training` finds the FRIDAY folder before it
 * resolves the pinned Python. Every PC touch is injected.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const stack = require_(path.join(root, "scripts/voice-stack.cjs"));
const training = require_(path.join(root, "scripts/setup-training.cjs"));

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const probe = (over: Record<string, unknown> = {}) => ({
  totalRamGb: 16,
  freeRamGb: 8,
  cpuThreads: 8,
  gpu: { name: "", vramGb: 0 },
  ...over,
});
const blockedSmall = (p: Record<string, unknown>) =>
  weights
    .voiceInstallPlan("/friday", p, { exists: () => false })
    .blocked.find((b: { id: string }) => b.id === "small");

describe("the reason `small` is skipped", () => {
  it("names the weak processor when the RAM fits", () => {
    const reason = blockedSmall(probe({ cpuClass: "low" })).reason as string;
    expect(reason).toContain("low-end processor");
    expect(reason).not.toMatch(/needs about/);
  });
  it("never blames RAM on a PC at the 8 GB floor (a smaller PC stops at setup, so no RAM below it is planned)", () => {
    expect(blockedSmall(probe({ totalRamGb: 16, cpuClass: "high" }))).toBeUndefined();
    expect(blockedSmall(probe({ totalRamGb: 16, cpuClass: "mid" }))).toBeUndefined();
  });
});

describe("--voice --dry-run", () => {
  it("plans from the measured facts and totals the streaming ear and optional files it lists", async () => {
    const lines: string[] = [];
    const facts = { totalRamGb: 16, cpuThreads: 8, cpuClass: "low", gpu: null };
    const plan = await prefetch.voiceDryRun(root, (l: string) => lines.push(l), {
      facts,
      exists: () => false,
      env: {},
    });
    expect(plan.budget.sttSize).toBe("base");
    const last = lines[lines.length - 1];
    const total = plan.downloadBytes + plan.streamEarBytes + plan.optionalBytes;
    expect(total).toBeGreaterThanOrEqual(plan.downloadBytes);
    expect(last).toContain("would be fetched");
    expect(last).toContain("streaming ear");
    expect(last).toContain("extra ears");
    expect(last).not.toContain("optional");
  });
});

describe("a missing Ollama installer", () => {
  it("is an engines notice with the engines repair, settled by the same id", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-vs-"));
    try {
      const rows = stack.inventory({ root: dir, record: null });
      const disk = rows.filter(
        (r: { layer: string; name: string }) => r.layer === "disk" && r.name === "ollama-setup",
      );
      if (!disk.length || disk[0].state !== "WARN") return; // Ollama present on this machine
      const note = stack.noticeEntries(disk)[0];
      expect(note.id).toBe("runtime:ollama-setup");
      expect(note.repair).toContain("--phase engines");
      expect(stack.noticeClearIds([{ ...disk[0], state: "PASS" }])).toContain(note.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("a voice file stays a voice-models notice", () => {
    const [note] = stack.noticeEntries([
      { layer: "disk", name: "silero-vad", state: "WARN", detail: "missing" },
    ]);
    expect(note.id).toBe("voice:silero-vad");
    expect(note.repair).toContain("--phase voice-models");
  });
});

describe("the bare setup:training command", () => {
  it("resolves the default FRIDAY folder, and the wrapper uses it before the Python spec", () => {
    expect(training.defaultRoot({ defaultRoot: () => "C:\\FRIDAY" })).toBe("C:\\FRIDAY");
    expect(
      training.defaultRoot({
        defaultRoot: () => {
          throw new Error("none");
        },
      }),
    ).toBe("");
    const src = readFileSync(path.join(root, "scripts/setup-training.cjs"), "utf8");
    expect(src).toContain("parseArgs(argv).root || defaultRoot()");
    expect(src.indexOf("parseArgs(argv).root || defaultRoot()")).toBeLessThan(
      src.indexOf("deps.specs = await resolveMissingPythons("),
    );
  });
});

describe("the final check verifies the fast chat model too", () => {
  it("adds a Chat model in Ollama row for the plan's fast model beside the best one", () => {
    const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    // the check reads both lists of the pure row builder: the models to judge, and the rows the table names anyway
    expect(src).toContain(
      "const { pulls: models, listed: fastRows } = probes.chatModelRows(planData, chat, holds);",
    );
    expect(src).toContain("for (const row of fastRows) add(row);");
    const probesSrc = readFileSync(path.join(root, "scripts/doctor-probes.cjs"), "utf8");
    expect(probesSrc).toContain("const fastTag = planData.fastModel && planData.fastModel.tag;");
    expect(probesSrc).toContain("{ id: fastTag, fast: true }");
    // and what the builder answers: the fast model first when the plan pulls, a named row when it pulls nothing
    const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
    const plan = { fastModel: { tag: "fast:1b" } };
    const pulled = probes.chatModelRows(plan, { id: "best:8b", action: "pull" }, () => false);
    expect(pulled.pulls).toEqual([
      { id: "fast:1b", fast: true },
      { id: "best:8b", fast: false },
    ]);
    const kept = probes.chatModelRows(plan, { id: "best:8b", action: "keep" }, () => false);
    expect(kept.listed.map((row: { name: string }) => row.name)).toEqual([
      "Chat model in Ollama: fast:1b",
    ]);
  });
});

describe("E2b: models Ollama holds on disk count as held when its server does not answer", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  let counter = 0;
  const hex = (n: number) => n.toString(16).padStart(64, "0");
  /** A models folder as Ollama writes it: manifests/registry.ollama.ai/<ns>/<name>/<tag> and blobs/sha256-<hex>. */
  const modelsDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ollama-models-"));
    dirs.push(dir);
    return dir;
  };
  const addModel = (
    dir: string,
    name: string,
    tag: string,
    opts: { ns?: string; blobs?: boolean; sizes?: number[] } = {},
  ) => {
    const sizes = opts.sizes ?? [11, 22];
    const layers = sizes.map((size) => ({
      mediaType: "application/vnd.ollama.image.model",
      digest: `sha256:${hex(++counter)}`,
      size,
    }));
    const folder = path.join(dir, "manifests", "registry.ollama.ai", opts.ns ?? "library", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, tag),
      JSON.stringify({ schemaVersion: 2, config: layers[0], layers }),
    );
    if (opts.blobs !== false) {
      mkdirSync(path.join(dir, "blobs"), { recursive: true });
      // sparse files: the size is the one the manifest lists, no gigabytes are written
      for (const l of layers) {
        const fd = openSync(path.join(dir, "blobs", l.digest.replace(":", "-")), "w");
        ftruncateSync(fd, l.size);
        closeSync(fd);
      }
    }
    return layers;
  };

  it("lists a model whose manifest and blobs are all on disk, with the summed size", () => {
    const dir = modelsDir();
    addModel(dir, "qwen3.5", "9b", { sizes: [100, 20] });
    addModel(dir, "tiny", "latest", { ns: "someone", sizes: [7] });
    const rows = prefetch.ollamaHeldFromManifests({ OLLAMA_MODELS: dir });
    expect(rows.map((r: { name: string }) => r.name).sort()).toEqual([
      "qwen3.5:9b",
      "someone/tiny:latest",
    ]);
    expect(rows.find((r: { name: string }) => r.name === "qwen3.5:9b").size).toBe(120);
  });

  it("reads <home>/.ollama/models when OLLAMA_MODELS is not set", () => {
    const home = modelsDir();
    addModel(path.join(home, ".ollama", "models"), "qwen3.5", "9b");
    const rows = prefetch.ollamaHeldFromManifests({}, { homeDir: home });
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["qwen3.5:9b"]);
  });

  it("does not count a manifest whose blob is missing or has another size", () => {
    const dir = modelsDir();
    addModel(dir, "nolayers", "1b", { blobs: false });
    const [first] = addModel(dir, "wrongsize", "1b", { sizes: [50, 60] });
    writeFileSync(path.join(dir, "blobs", first!.digest.replace(":", "-")), Buffer.alloc(3, 1));
    addModel(dir, "whole", "1b");
    const rows = prefetch.ollamaHeldFromManifests({ OLLAMA_MODELS: dir });
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["whole:1b"]);
  });

  it("is off (null) when the folder is unreadable, and never throws on a broken manifest", () => {
    expect(
      prefetch.ollamaHeldFromManifests({ OLLAMA_MODELS: path.join(modelsDir(), "missing") }),
    ).toBeNull();
    const dir = modelsDir();
    addModel(dir, "good", "1b");
    const folder = path.join(dir, "manifests", "registry.ollama.ai", "library", "bad");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "1b"), "{not json");
    expect(
      prefetch.ollamaHeldFromManifests({ OLLAMA_MODELS: dir }).map((r: { name: string }) => r.name),
    ).toEqual(["good:1b"]);
  });

  describe("the plan of a PC whose Ollama server is not running", () => {
    const owner = {
      vramGb: 12,
      vramFreeGb: 11,
      ramGb: 32,
      ramFreeGb: 24,
      diskFreeGb: 500,
      gpuVendor: "nvidia",
      gpus: [
        {
          vendor: "nvidia",
          name: "card",
          vramGb: 12,
          computeCap: 8.6,
          driver: "551.23",
          integrated: false,
        },
      ],
      cudaReady: true,
      driverVersion: "551.23",
      cpuClass: "mid",
      cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
      vulkan: true,
      cuda: { driverCuda: 12, cublas12: null, cudnn9: null, runtimeFilesFound: null },
      network: { online: true, metered: false },
      power: { batteryPresent: false, onAc: true },
      health: { level: "ok", reasons: [] },
    };
    const planFor = async (modelsFolder: string) => {
      const temp = mkdtempSync(path.join(tmpdir(), "friday-e2b-root-"));
      dirs.push(temp);
      return prefetch.thisPcPlan(temp, {
        env: { FRIDAY_PREFETCH_TOOLKIT: "0", OLLAMA_MODELS: modelsFolder },
        facts: owner,
        fetchImpl: async () => {
          throw new Error("no server");
        },
        toolkitBytes: 0,
        ollamaUpdateBytes: 0,
        runtimes: {},
      });
    };
    const chatBytes = (p: any) =>
      p.plan.download.byStage.find((s: { stage: string }) => s.stage === "chat")?.bytes ?? 0;
    const tagsOf = (p: any) =>
      [
        ...new Set([p.plan.chat.tag, p.plan.chat.fastModel?.tag, p.plan.chat.bestModel?.tag]),
      ].filter(Boolean) as string[];

    it("counts the chat models held on disk as present, and a manifest without blobs as still to pull", async () => {
      const empty = modelsDir();
      const bare = await planFor(empty);
      expect(chatBytes(bare)).toBeGreaterThan(0);
      const tags = tagsOf(bare);
      expect(tags.length).toBeGreaterThan(0);

      const held = modelsDir();
      const half = modelsDir();
      for (const tag of tags) {
        const [name, version] = tag.split(":") as [string, string];
        const sizes = [3e9, 2e9]; // a real model's weights: the plan sizes the held model from its blobs
        addModel(held, name, version ?? "latest", { sizes });
        addModel(half, name, version ?? "latest", { sizes, blobs: false });
      }
      const hp = await planFor(held);
      expect(chatBytes(hp)).toBe(0);
      expect(chatBytes(await planFor(half))).toBe(chatBytes(bare));
    });
  });
});

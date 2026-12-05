/**
 * `npm run setup`: the optional FRIDAY Core + recall + bge-m3 job (scripts/prefetch-models.cjs `coreJobs`, `runCoreJobs`,
 * `prefetchCore`, `--core`). The Core variant comes from `pickVariant` with this PC's RAM and free RAM; the weights go
 * through the same size + SHA-256 rules as the voice jobs; a failure is a notice and never a stop; a second run
 * downloads nothing. No network and no weights here: the transfer functions are stand-ins.
 */
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(repo, "scripts/prefetch-models.cjs"));
const core = require_(path.join(repo, "electron/friday-core.cjs"));
const setupNotices = require_(path.join(repo, "scripts/setup-notices.cjs"));

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-core-job-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** A tiny manifest in the shape of config/friday-core.json, with real hashes of small payloads. */
const BODY = {
  e4b: Buffer.from("fake core e4b weights"),
  recall: Buffer.from("fake recall weights"),
};
function manifest() {
  const file = (kind: string, disk: string, repoName: string, name: string, body: Buffer) => ({
    kind,
    disk,
    upstream: { repo: repoName, revision: "a".repeat(40), file: name },
    bytes: body.length,
    sha256: sha(body),
  });
  return {
    schemaVersion: 1,
    diskDir: "models/friday-core",
    memory: { windowsGb: 3.5, appReserveGb: 3.5 },
    mirrors: [
      {
        id: "friday-models",
        kind: "release",
        repository: "own/repo",
        tagPrefix: "friday-models-",
        partBytes: 1900000000,
      },
      { id: "upstream", kind: "upstream" },
      { id: "modelscope", kind: "modelscope", repos: ["org/core", "org/recall"] },
    ],
    variants: [
      {
        id: "e4b",
        fridayId: "friday-core",
        fridayName: "FRIDAY Core",
        role: "default",
        kvGbAt8k: 0.8,
        overheadGb: 0.5,
        licence: { id: "Apache-2.0" },
        files: [file("model", "friday-core-e4b.gguf", "org/core", "core-e4b.gguf", BODY.e4b)],
      },
      {
        id: "recall",
        fridayId: "friday-recall",
        fridayName: "FRIDAY Recall embedder",
        role: "embedder",
        kvGbAt8k: 0,
        overheadGb: 0.1,
        licence: { id: "MIT" },
        files: [file("model", "friday-core-recall.gguf", "org/recall", "recall.gguf", BODY.recall)],
      },
    ],
    fallbackTiers: [
      { tier: "cpu-ram-8", tag: "qwen3.5:2b", minRamGb: 8, minFreeGb: 5 },
      { tier: "cpu-ram-under-8", tag: "qwen3.5:0.8b", minRamGb: 0, minFreeGb: 0 },
    ],
  };
}
/** The FRIDAY Models release pack: holds the e4b file (so a release road exists), not the recall file. */
function pack() {
  return {
    revision: "r1",
    partBytes: 1900000000,
    packs: [],
    assets: [
      { file: "friday-core-e4b.gguf", sha256: sha(BODY.e4b), bytes: BODY.e4b.length, parts: 1 },
    ],
  };
}

const FACTS_16 = { ramGb: 16, ramFreeGb: 12, diskFreeGb: 200 };

type Net = {
  calls: string[];
  heads: string[];
  downloadUrl: (url: string, dest: string, opts?: Record<string, unknown>) => Promise<number>;
  headInfo: (url: string) => Promise<{ ok: boolean; error?: string; size?: number }>;
  fetchReleaseFile: () => Promise<number>;
};
/** A fake transfer layer: `serve(url)` returns the bytes, or a status/Error that fails the road. */
function fakeNet(serve: (url: string) => Buffer | number | Error): Net {
  const net: Net = {
    calls: [],
    heads: [],
    async headInfo(url) {
      net.heads.push(url);
      const got = serve(url);
      return Buffer.isBuffer(got)
        ? { ok: true, size: got.length }
        : { ok: false, error: typeof got === "number" ? `HTTP ${got}` : got.message };
    },
    async downloadUrl(url, dest) {
      net.calls.push(url);
      const got = serve(url);
      if (typeof got === "number") throw new Error(`HTTP ${got}`);
      if (got instanceof Error) throw got;
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, got);
      return got.length;
    },
    async fetchReleaseFile() {
      throw new Error("a split release file is not used by these tests");
    },
  };
  return net;
}
const bodyFor = (url: string) =>
  url.includes("recall") ? BODY.recall : url.includes("e4b") ? BODY.e4b : Buffer.from("?");
const hostOf = (url: string) => new URL(url).hostname;

function fakeOllama(held: string[], pullOk = true) {
  const state = { pulled: [] as string[] };
  return {
    state,
    up: async () => new Set(held),
    pull: async (tag: string) => {
      state.pulled.push(tag);
      return pullOk ? { ok: true } : { ok: false, error: "registry unreachable" };
    },
  };
}

describe("coreJobs: the Core variant follows this PC (real manifest, plan only)", () => {
  const plan = (facts: Record<string, number | null>, opts = {}) =>
    prefetch.coreJobs(facts, { root: "/friday", ...opts });
  const ids = (set: { jobs: { id: string }[] }) => set.jobs.map((job) => job.id);

  it("4 GB and 8 GB PCs keep the small chat tier: no Core brain job, recall and bge-m3 stay", () => {
    for (const facts of [
      { ramGb: 4, ramFreeGb: 2, diskFreeGb: 300 },
      { ramGb: 8, ramFreeGb: 5, diskFreeGb: 300 },
    ]) {
      const set = plan(facts);
      expect(ids(set)).toEqual(["friday-core-recall", "bge-m3"]);
      const skipped = set.skipped.find((row: { id: string }) => row.id === "friday-core");
      expect(skipped.reason).toMatch(/small chat tier/);
    }
  });

  it("a 16 GB PC picks FRIDAY Core (e4b) by installed RAM, whatever is free, and a 12 GB PC the lite model", () => {
    const roomy = plan({ ramGb: 16, ramFreeGb: 12, diskFreeGb: 300 });
    expect(ids(roomy)).toEqual(["friday-core", "friday-core-recall", "bge-m3"]);
    expect(roomy.jobs[0]).toMatchObject({ variant: "e4b", optional: true });
    expect(roomy.jobs[0].assets.map((a: { disk: string }) => a.disk)).toEqual([
      "friday-core-e4b.gguf",
      "friday-core-e4b-mmproj.gguf",
    ]);
    expect(roomy.jobs[0].assets[0].dest).toBe(
      path.join("/friday", "models", "friday-core", "friday-core-e4b.gguf"),
    );
    // Installed RAM decides (the owner's rule): the same 16 GB PC with 10 GB busy plans the same brain.
    for (const ramFreeGb of [6, 3.1]) {
      const busy = plan({ ramGb: 16, ramFreeGb, diskFreeGb: 300 });
      expect(ids(busy)).toEqual(["friday-core", "friday-core-recall", "bge-m3"]);
      expect(busy.jobs[0]).toMatchObject({ variant: "e4b" });
    }
    expect(ids(plan({ ramGb: 15.8, ramFreeGb: 3.1, diskFreeGb: 300 }))[0]).toBe("friday-core");
    const lite = plan({ ramGb: 12, ramFreeGb: 8, diskFreeGb: 300 });
    expect(lite.jobs[0]).toMatchObject({ id: "friday-core", variant: "e2b" });
  });

  it("a 32 GB PC picks FRIDAY Core (e4b) and plans the recall embedder from the same manifest", () => {
    const set = plan({ ramGb: 32, ramFreeGb: 24, diskFreeGb: 300 });
    expect(set.jobs[0]).toMatchObject({ id: "friday-core", variant: "e4b" });
    const recall = set.jobs.find((job: { id: string }) => job.id === "friday-core-recall");
    expect(recall.assets[0]).toMatchObject({ disk: "friday-core-recall.gguf", bytes: 634553760 });
    expect(recall.assets[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    // Every job is optional (a failure is a notice) and names the one repair command.
    for (const job of set.jobs) {
      expect(job.optional).toBe(true);
      expect(job.repair).toBe("node scripts/prefetch-models.cjs --core");
    }
    expect(set.jobs.find((job: { id: string }) => job.id === "bge-m3")).toMatchObject({
      kind: "ollama",
      tag: "bge-m3",
    });
  });

  it("an unknown memory size plans nothing for the brain and says why", () => {
    const set = plan({ ramGb: null, ramFreeGb: null, diskFreeGb: 300 });
    expect(ids(set)).not.toContain("friday-core");
    expect(set.skipped.find((row: { id: string }) => row.id === "friday-core").reason).toMatch(
      /memory is unknown/,
    );
  });

  it("FRIDAY_PREFETCH_CORE=0 switches the whole job off", () => {
    const set = plan(FACTS_16, { env: { FRIDAY_PREFETCH_CORE: "0" } });
    expect(set.jobs).toEqual([]);
    expect(set.enabled).toBe(false);
  });
});

describe("coreJobs: the disk gate", () => {
  const GIB = 1024 ** 3;
  it("runs only when the free space after the required items is 1.3x the files plus 10 GB", () => {
    const fits = prefetch.coreJobs(
      { ramGb: 16, ramFreeGb: 12, diskFreeGb: 60 },
      { root: "/friday", requiredBytes: 10 * GIB },
    );
    expect(fits.gate.ok).toBe(true);
    expect(fits.jobs.length).toBeGreaterThan(0);

    // 24 GB free minus 10 GB of required items leaves 14 GB; the Core files need 1.3 x about 6.4 GB + 10 GB.
    const tight = prefetch.coreJobs(
      { ramGb: 16, ramFreeGb: 12, diskFreeGb: 24 },
      { root: "/friday", requiredBytes: 10 * GIB },
    );
    expect(tight.gate.ok).toBe(false);
    expect(tight.jobs).toEqual([]);
    expect(tight.lines.join("\n")).toMatch(/not enough free disk/);
  });

  it("does not count a file that is already on disk against the gate", () => {
    const facts = { ramGb: 16, ramFreeGb: 12, diskFreeGb: 300 };
    const empty = prefetch.coreJobs(facts, { root: tmp(), manifest: manifest(), pack: pack() });
    const root = tmp();
    mkdirSync(path.join(root, "models", "friday-core"), { recursive: true });
    for (const [disk, body] of [
      ["friday-core-e4b.gguf", BODY.e4b],
      ["friday-core-recall.gguf", BODY.recall],
    ] as const)
      writeFileSync(path.join(root, "models", "friday-core", disk), body);
    const there = prefetch.coreJobs(facts, { root, manifest: manifest(), pack: pack() });
    expect(empty.jobs[0].bytes).toBe(BODY.e4b.length);
    expect(there.jobs[0].bytes).toBe(0);
    expect(there.jobs[0].assets[0].present).toBe(true);
  });

  it("an unknown free disk size never blocks the job", () => {
    const set = prefetch.coreJobs(
      { ramGb: 16, ramFreeGb: 12, diskFreeGb: null },
      { root: "/friday" },
    );
    expect(set.gate.ok).toBe(true);
  });
});

describe("runCoreJobs: roads, hashes, idempotence, notices", () => {
  const run = async (root: string, net: Net, ollama = fakeOllama([]), facts = FACTS_16) => {
    const set = prefetch.coreJobs(facts, { root, manifest: manifest(), pack: pack() });
    const lines: string[] = [];
    const rows = await prefetch.runCoreJobs(root, set, {
      net,
      ollama,
      log: (line: string) => lines.push(line),
    });
    return { set, rows, lines };
  };
  const e4bPath = (root: string) =>
    path.join(root, "models", "friday-core", "friday-core-e4b.gguf");

  it("fetches Core, recall and bge-m3, each checked against its pinned size and SHA-256", async () => {
    const root = tmp();
    const net = fakeNet((url) =>
      hostOf(url) === "github.com" ? 404 : hostOf(url) === "huggingface.co" ? bodyFor(url) : 404,
    );
    const ollama = fakeOllama([]);
    const { rows } = await run(root, net, ollama);
    expect(rows.map((r: { id: string; ok: boolean }) => [r.id, r.ok])).toEqual([
      ["friday-core", true],
      ["friday-core-recall", true],
      ["bge-m3", true],
    ]);
    expect(readFileSync(e4bPath(root))).toEqual(BODY.e4b);
    expect(
      readFileSync(path.join(root, "models", "friday-core", "friday-core-recall.gguf")),
    ).toEqual(BODY.recall);
    expect(ollama.state.pulled).toEqual(["bge-m3"]);
    // No part file or stage is left behind.
    expect(readdirSync(path.join(root, "models", "friday-core")).sort()).toEqual([
      "friday-core-e4b.gguf",
      "friday-core-recall.gguf",
    ]);
  });

  it("a release 404 falls to the upstream pin, then to ModelScope", async () => {
    const root = tmp();
    const net = fakeNet((url) => {
      const host = hostOf(url);
      if (host === "github.com") return 404;
      if (host === "huggingface.co") return new Error("HTTP 503");
      return bodyFor(url); // modelscope.cn
    });
    const { rows, set } = await run(root, net);
    const brain = rows.find((r: { id: string }) => r.id === "friday-core");
    expect(brain.ok).toBe(true);
    expect(net.heads.map(hostOf)).toContain("github.com");
    // The release road ended at its one HEAD (no file request), the upstream road was tried, ModelScope won.
    expect(net.calls.filter((u) => hostOf(u) === "github.com")).toEqual([]);
    const hosts = net.calls.map(hostOf);
    expect(hosts.indexOf("huggingface.co")).toBeLessThan(hosts.indexOf("modelscope.cn"));
    expect(brain.source).toMatch(/modelscope/i);
    expect(set.jobs[0].assets[0].sources.map((s: { id: string }) => s.id)).toEqual([
      "friday-models",
      "upstream",
      "modelscope",
    ]);
    expect(readFileSync(e4bPath(root))).toEqual(BODY.e4b);
  });

  it("refuses bytes whose SHA-256 differs from the pin, removes them and tries the next road", async () => {
    const root = tmp();
    const net = fakeNet((url) => {
      const host = hostOf(url);
      if (host === "github.com") return 404;
      if (host === "huggingface.co") return Buffer.from("fake core e4b weighTS"); // same size, wrong bytes
      return bodyFor(url);
    });
    const { rows } = await run(root, net);
    const brain = rows.find((r: { id: string }) => r.id === "friday-core");
    expect(brain.ok).toBe(true);
    expect(readFileSync(e4bPath(root))).toEqual(BODY.e4b);

    // Every road wrong: nothing is kept, the row fails with a reason, and the folder holds no unverified file.
    const root2 = tmp();
    const wrong = fakeNet((url) =>
      hostOf(url) === "github.com" ? 404 : Buffer.from("wrong bytes"),
    );
    const second = await run(root2, wrong);
    const failed = second.rows.find((r: { id: string }) => r.id === "friday-core");
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/sha256|size/i);
    expect(existsSync(e4bPath(root2))).toBe(false);
  });

  it("a second run fetches nothing: files of the right size are kept and bge-m3 is recognised", async () => {
    const root = tmp();
    const first = fakeNet((url) => (hostOf(url) === "github.com" ? 404 : bodyFor(url)));
    await run(root, first);
    expect(first.calls.length).toBeGreaterThan(0);

    const again = fakeNet(() => new Error("must not be asked"));
    const ollama = fakeOllama(["bge-m3:latest"]);
    const { rows } = await run(root, again, ollama);
    expect(again.calls).toEqual([]);
    expect(again.heads).toEqual([]);
    expect(ollama.state.pulled).toEqual([]);
    expect(rows.every((r: { ok: boolean; downloaded: boolean }) => r.ok && !r.downloaded)).toBe(
      true,
    );
  });

  it("a file of the wrong size on disk is fetched again", async () => {
    const root = tmp();
    mkdirSync(path.join(root, "models", "friday-core"), { recursive: true });
    writeFileSync(e4bPath(root), "short");
    const net = fakeNet((url) => (hostOf(url) === "github.com" ? 404 : bodyFor(url)));
    const { rows } = await run(root, net);
    expect(rows.find((r: { id: string }) => r.id === "friday-core").downloaded).toBe(true);
    expect(readFileSync(e4bPath(root))).toEqual(BODY.e4b);
  });

  it("matches the Ollama model by its exact name, not by a longer name that starts with it", async () => {
    const root = tmp();
    const net = fakeNet((url) => (hostOf(url) === "github.com" ? 404 : bodyFor(url)));
    const ollama = fakeOllama(["bge-m3-large:latest", "qwen3.5:4b"]);
    await run(root, net, ollama);
    expect(ollama.state.pulled).toEqual(["bge-m3"]);
  });

  it("a failure is a notice: no throw, optional rows, one notice per item, the repair command named", async () => {
    const root = tmp();
    const net = fakeNet(() => new Error("offline: getaddrinfo ENOTFOUND"));
    const ollama = {
      up: async () => null, // Ollama is not running
      pull: async () => ({ ok: false, error: "not called" }),
    };
    const { rows, lines } = await run(root, net, ollama as never);
    expect(rows.length).toBe(3);
    for (const row of rows) {
      expect(row).toMatchObject({ ok: false, optional: true });
      expect(typeof row.error).toBe("string");
    }
    expect(rows.find((r: { id: string }) => r.id === "bge-m3").error).toMatch(/Ollama/);
    expect(lines.some((line) => /NOTE/.test(line))).toBe(true);
    expect(lines.some((line) => /FAIL/.test(line))).toBe(false);
    // The closing failure report ignores optional rows, so strict mode is not tripped by this job.
    expect(prefetch.failureReport(rows)).toEqual([]);

    const recorded = prefetch.recordRowNotices(rows, { root, print: false });
    expect(recorded.map((n: { id: string }) => n.id).sort()).toEqual([
      "model:bge-m3",
      "model:friday-core",
      "model:friday-core-recall",
    ]);
    const notices = setupNotices.readNotices(root);
    expect(notices.find((n: { id: string }) => n.id === "model:friday-core").repair).toBe(
      "node scripts/prefetch-models.cjs --core",
    );
    // A later good run clears them.
    const good = fakeNet((url) => (hostOf(url) === "github.com" ? 404 : bodyFor(url)));
    const next = await run(root, good, fakeOllama([]));
    prefetch.recordRowNotices(next.rows, { root, print: false });
    expect(setupNotices.readNotices(root)).toEqual([]);
  });
});

describe("prefetchCore and the plan print", () => {
  it("prefetchCore runs the job end to end from injected facts and returns the rows", async () => {
    const root = tmp();
    const net = fakeNet((url) => (hostOf(url) === "github.com" ? 404 : bodyFor(url)));
    const lines: string[] = [];
    const rows = await prefetch.prefetchCore(root, {
      env: { FRIDAY_PREFETCH_CORE: "1" },
      facts: FACTS_16,
      manifest: manifest(),
      pack: pack(),
      net,
      ollama: fakeOllama([]),
      log: (line: string) => lines.push(line),
    });
    expect(rows.map((r: { id: string }) => r.id)).toEqual([
      "friday-core",
      "friday-core-recall",
      "bge-m3",
    ]);
    expect(lines.join("\n")).toMatch(/FRIDAY Core/);
  });

  it("--core --dry-run prints the plan and fetches nothing", async () => {
    const root = tmp();
    const net = fakeNet(() => new Error("must not be asked"));
    const lines: string[] = [];
    const rows = await prefetch.prefetchCore(root, {
      facts: FACTS_16,
      manifest: manifest(),
      pack: pack(),
      net,
      dryRun: true,
      log: (line: string) => lines.push(line),
    });
    expect(rows).toEqual([]);
    expect(net.calls).toEqual([]);
    expect(lines.join("\n")).toMatch(/dry run/);
  });

  it("the app-only Core job lists itself, and the setup plan print does not", () => {
    const plan = {
      pc: { ramGb: 16, ramFreeGb: 12, diskFreeGb: 200 },
      downloadBytes: 0,
    };
    const setupPrint = prefetch.planLines(plan, { root: "/friday" }).join("\n");
    expect(setupPrint).not.toMatch(/FRIDAY Core|bge-m3/);
    const asJob = (pc: { ramGb: number; ramFreeGb: number; diskFreeGb: number }) =>
      prefetch.coreJobs(pc, { root: "/friday", env: {}, requiredBytes: 0 }).lines;
    const lines = asJob(plan.pc);
    expect(lines.join("\n")).toMatch(/optional/);
    expect(lines.join("\n")).toMatch(/FRIDAY Core/);
    expect(lines.join("\n")).toMatch(/bge-m3/);
    // A PC with no room says so instead of listing a job that would not run.
    const small = asJob({ ramGb: 16, ramFreeGb: 12, diskFreeGb: 14 });
    expect(small.join("\n")).toMatch(/not enough free disk/);
  });

  it("asks Ollama for the embedder the kernel uses", () => {
    const embedder = readFileSync(path.join(repo, "kernel/embedder.py"), "utf8");
    expect(/^DEFAULT_MODEL = "([^"]+)"/m.exec(embedder)?.[1]).toBe(prefetch.EMBED_MODEL);
    const config = readFileSync(path.join(repo, "config/kernel.yaml"), "utf8");
    expect(/embed_model:\s*(\S+)/.exec(config)?.[1]).toBe(prefetch.EMBED_MODEL);
  });

  it("Core stays off: setup only places the weights, brainCoreEnabled is not touched", () => {
    const prefs = readFileSync(path.join(repo, "src/lib/friday/preferences.ts"), "utf8");
    expect(prefs).toMatch(/brainCoreEnabled:\s*false/);
    const source = readFileSync(path.join(repo, "scripts/prefetch-models.cjs"), "utf8");
    expect(source).not.toMatch(/brainCoreEnabled\s*[:=]/);
    // pickVariant is the one chooser (no second RAM table in this script).
    expect(source).toMatch(/pickVariant/);
    expect(typeof core.pickVariant).toBe("function");
  });
});

describe("coreJobs and runCoreJobs: one rule each", () => {
  it("a Core file names the friday-core package and a held bge-m3 adds no bytes to the disk gate", () => {
    const facts = { ramGb: 16, ramFreeGb: 12, diskFreeGb: 300 };
    const open = prefetch.coreJobs(facts, { root: tmp(), manifest: manifest(), pack: pack() });
    const held = prefetch.coreJobs(facts, {
      root: tmp(),
      manifest: manifest(),
      pack: pack(),
      ollamaHeld: new Set(["bge-m3:latest"]),
    });
    const embed = (set: { jobs: { id: string; bytes: number }[] }) =>
      set.jobs.find((job) => job.id === "bge-m3");
    expect(embed(open)?.bytes).toBeGreaterThan(0);
    expect(embed(held)?.bytes).toBe(0);
    expect(held.gate.needGb).toBeLessThan(open.gate.needGb);
    expect(open.jobs.find((job: { kind: string }) => job.kind === "core")).toMatchObject({
      installManagerId: "friday-core",
    });
  });

  it("the release look goes through headRelease when the transfer layer has it", async () => {
    const root = tmp();
    const seen: string[] = [];
    const net = fakeNet((url) => (hostOf(url) === "huggingface.co" ? bodyFor(url) : 404));
    const looked: { url: string; dir: unknown }[] = [];
    const withRelease = Object.assign(net, {
      headRelease: async (url: string, _signal: unknown, dir: unknown) => {
        looked.push({ url, dir });
        return { ok: false, error: "HTTP 404" };
      },
    });
    const set = prefetch.coreJobs(
      { ramGb: 16, ramFreeGb: 12, diskFreeGb: 300 },
      { root, manifest: manifest(), pack: pack() },
    );
    await prefetch.runCoreJobs(root, set, {
      net: withRelease,
      ollama: fakeOllama(["bge-m3"]),
      log: (line: string) => seen.push(line),
    });
    expect(looked.length).toBeGreaterThan(0);
    expect(looked[0]?.dir).toBe(path.join(root, "runtime"));
    expect(withRelease.heads).toEqual([]);
  });
});

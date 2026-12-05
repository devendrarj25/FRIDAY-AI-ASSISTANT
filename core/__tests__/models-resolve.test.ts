/**
 * The chat models and the model download run keep the CHOICE in config (tier, tag, quant, repository, file) and read the
 * commit, the exact size and the SHA-256 at run time. No network: the resolver, Ollama and the downloader are fakes, the
 * data root is a temp folder.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { fakeCommit, fakeSha, seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const table = require_(path.join(root, "scripts/console-table.cjs"));
const core = require_(path.join(root, "electron/friday-core.cjs"));
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
const tiersText = readFileSync(path.join(root, "config/chat-tiers.json"), "utf8");
const coreText = readFileSync(path.join(root, "config/friday-core.json"), "utf8");
const tiers = JSON.parse(tiersText);
const manifest = JSON.parse(coreText);

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-models-resolve-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const HEX64 = /[0-9a-f]{64}/;
const HEX40 = /\b[0-9a-f]{40}\b/;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the config keeps the choice and no hash, commit or exact size", () => {
  it("has no 64-hex and no 40-hex literal in chat-tiers.json and friday-core.json", () => {
    for (const text of [tiersText, coreText]) {
      expect(text).not.toMatch(HEX64);
      expect(text).not.toMatch(HEX40);
    }
  });

  it("names every chat model by repository and file, and by Ollama tag, with a planning size hint only", () => {
    let seen = 0;
    for (const tier of tiers.tiers)
      for (const pin of [tier.fastPin, tier.bestPin, tier.upgrade]) {
        if (!pin) continue;
        seen += 1;
        expect(pin.ollamaTag, tier.id).toMatch(/\S/);
        expect(pin.gguf.repo, tier.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
        expect(pin.gguf.file, tier.id).toMatch(/\.gguf$/);
        expect(pin.gguf.sizeHint, tier.id).toBeGreaterThan(0);
        for (const key of ["commit", "sha256", "bytes"]) {
          expect(pin.gguf, `${tier.id} gguf ${key}`).not.toHaveProperty(key);
          if (pin.mmproj) expect(pin.mmproj, `${tier.id} mmproj ${key}`).not.toHaveProperty(key);
        }
        if (pin.mmproj) expect(pin.mmproj.file).toMatch(/\.gguf$/);
      }
    expect(seen).toBeGreaterThan(20);
  });

  it("names every FRIDAY Core file by repository, file and disk name, with no revision, digest or exact size", () => {
    // a Brain variant (key `brain`) builds its files at read time from config/brain and the own pack row
    for (const variant of manifest.variants.filter((v: { brain?: unknown }) => !v.brain))
      for (const file of variant.files) {
        expect(file.upstream.repo, variant.id).toMatch(/\//);
        expect(file.upstream.file, variant.id).toMatch(/\S/);
        expect(file.disk, variant.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
        expect(file.sizeHint, variant.id).toBeGreaterThan(0);
        expect(file).not.toHaveProperty("sha256");
        expect(file).not.toHaveProperty("bytes");
        expect(file.upstream).not.toHaveProperty("revision");
      }
    for (const asset of manifest.runtime.assets) {
      expect(asset.sizeHint).toBeGreaterThan(0);
      expect(asset).not.toHaveProperty("sha256");
    }
  });

  it("names every FRIDAY Brain variant by upstream repository and file, with no revision, digest or exact size", () => {
    const brains = manifest.variants.filter((v: { brain?: unknown }) => v.brain);
    expect(brains.length).toBeGreaterThanOrEqual(3);
    for (const variant of brains) {
      expect(variant.upstream.repo, variant.id).toMatch(/\//);
      expect(variant.upstream.file, variant.id).toMatch(/\.gguf$/);
      expect(variant.upstream).not.toHaveProperty("revision");
      expect(variant).not.toHaveProperty("sha256");
      expect(variant).not.toHaveProperty("bytes");
      expect(variant).not.toHaveProperty("files");
      expect(variant.brain.derived ?? variant.brain.disk, variant.id).toMatch(/\S/);
    }
  });
});

describe("the loaders show the resolver's answer, and null while a file is not resolved", () => {
  it("shows null commit, digest and size before anything is resolved and the planning hint instead", () => {
    const empty = temp();
    const saved = process.env["FRIDAY_ROOT"];
    process.env["FRIDAY_ROOT"] = empty;
    core.refreshResolved();
    try {
      const file = core.read().variants[0].files[0];
      expect(file.sha256).toBeNull();
      expect(file.bytes).toBeNull();
      expect(file.upstream.revision).toBeNull();
      expect(core.sizeOf(file)).toBe(file.sizeHint);
      const planned = core.planAssets(empty, core.read().variants[0].id);
      expect(planned.assets[0].resolved).toBe(false);
      expect(planned.assets[0].sources.some((s: { id: string }) => s.id === "upstream")).toBe(
        false,
      );
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
      core.refreshResolved();
    }
  });

  it("shows the stored commit, digest and size of a resolved file, and plans the upstream road at that commit", () => {
    const fixture = seedResolved();
    try {
      const variant = core.read().variants[0];
      const file = variant.files[0];
      const id = `hf:${file.upstream.repo}:${file.upstream.file}`;
      expect(file.sha256).toBe(fakeSha(id));
      expect(file.upstream.revision).toBe(fakeCommit(file.upstream.repo));
      expect(file.bytes).toBe(file.sizeHint);
      const planned = core.planAssets(fixture.root, variant.id, { pack: null });
      const upstream = planned.assets[0].sources.find((s: { id: string }) => s.id === "upstream");
      expect(upstream.urls[0]).toContain(`/resolve/${fakeCommit(file.upstream.repo)}/`);
    } finally {
      fixture.restore();
    }
  });

  it("shows the resolved GGUF digest and size on the chat tier table and plans with the hint before that", () => {
    const fixture = seedResolved();
    try {
      const real = setupPlan.loadTiers({});
      const pin = real.tiers[0].bestPin;
      expect(pin.gguf.sha256).toBe(fakeSha(`hf:${pin.gguf.repo}:${pin.gguf.file}`));
      expect(pin.gguf.commit).toBe(fakeCommit(pin.gguf.repo));
      expect(pin.gguf.bytes).toBe(pin.gguf.sizeHint);
    } finally {
      fixture.restore();
    }
  });
});

describe("an Ollama model is pulled only when the registry's digest differs from the local one", () => {
  const LOCAL = sha("local manifest");
  const run = async (registry: { ok: boolean; version?: string }) => {
    const pulls: string[] = [];
    const tags = [
      { name: "qwen3.5:2b-q4_K_M", model: "qwen3.5:2b-q4_K_M", size: 1, digest: LOCAL },
    ];
    const rows = await prefetch.ensureOllama(temp(), null, {
      log: () => {},
      deps: {
        fetch: async (url: string) => ({
          ok: true,
          json: async () => (String(url).includes("/api/tags") ? { models: tags } : {}),
        }),
        registry: async () => registry,
        pull: async (tag: string) => (pulls.push(tag), { ok: true, bytes: 1 }),
        skipAnswerCheck: true,
        skipSpeedCheck: true,
        chat: {
          action: "pull",
          tag: "qwen3.5:2b-q4_K_M",
          fastModel: { tag: "qwen3.5:2b-q4_K_M", sizeGb: 1 },
          bestModel: { tag: "qwen3.5:2b-q4_K_M", sizeGb: 1 },
        },
      },
    });
    return { pulls, rows };
  };

  it("the same digest: 0 pulls and the model is kept", async () => {
    const got = await run({ ok: true, version: LOCAL });
    expect(got.pulls).toEqual([]);
    expect(got.rows.find((r: { id: string }) => r.id === "qwen3.5:2b-q4_K_M")).toMatchObject({
      ok: true,
      downloaded: false,
    });
  });

  it("a different digest: exactly 1 pull of that tag", async () => {
    const got = await run({ ok: true, version: sha("a newer manifest") });
    expect(got.pulls).toEqual(["qwen3.5:2b-q4_K_M"]);
  });

  it("a registry that cannot be reached: 0 pulls, the copy on this PC is kept", async () => {
    const got = await run({ ok: false });
    expect(got.pulls).toEqual([]);
  });

  it("registryState says same, changed or unknown and never throws", async () => {
    const tag = "qwen3:4b";
    expect(
      (
        await prefetch.registryState(tag, LOCAL, {
          registry: async () => ({ ok: true, version: LOCAL }),
        })
      ).state,
    ).toBe("same");
    expect(
      (
        await prefetch.registryState(tag, LOCAL, {
          registry: async () => ({ ok: true, version: sha("x") }),
        })
      ).state,
    ).toBe("changed");
    expect(
      (
        await prefetch.registryState(tag, LOCAL, {
          registry: async () => {
            throw new Error("down");
          },
        })
      ).state,
    ).toBe("unknown");
    expect((await prefetch.registryState("hf.co/a/b:Q4", LOCAL, {})).state).toBe("unknown");
  });
});

describe("a chat GGUF is fetched at the commit the source names and reused when it is current", () => {
  const model = (dir: string) => ({
    tag: "qwen3.5:2b-q4_K_M",
    pin: { gguf: { repo: "unsloth/Qwen3.5-2B-GGUF", file: "m.gguf", sizeHint: 3 } },
    dir,
  });
  const body = "gguf bytes";
  const record = (over: Record<string, unknown> = {}) => ({
    ok: true,
    version: "c".repeat(40),
    sha256: sha(body),
    size: body.length,
    url: "https://huggingface.co/x",
    ...over,
  });
  const go = async (resolveFile: (r: string, f: string) => unknown, present: boolean) => {
    const dir = temp();
    const target = path.join(dir, "models", "chat", "qwen3.5_2b-q4_K_M");
    if (present) {
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, "m.gguf"), body);
    }
    const fetched: unknown[] = [];
    const lines: string[] = [];
    const out = await prefetch.fetchChatGguf(model(dir), {
      root: dir,
      log: (l: string) => lines.push(l),
      deps: {
        resolveFile,
        recordInstall: () => true,
        fetchFile: async (job: { sources: { url: string }[] }) => (
          fetched.push(job),
          { ok: true, bytes: body.length }
        ),
        register: async () => ({ ok: true }),
      },
    });
    return { out, fetched, lines };
  };

  it("reuses a file whose on-disk SHA-256 equals the resolved digest: 0 downloads", async () => {
    const got = await go(async () => record(), true);
    expect(got.out.ok).toBe(true);
    expect(got.fetched).toHaveLength(0);
  });

  it("downloads from the resolved commit with the resolved digest and size when the file is absent", async () => {
    const got = await go(async () => record(), false);
    expect(got.fetched).toHaveLength(1);
    const job = got.fetched[0] as { sha256: string; bytes: number; sources: { url: string }[] };
    expect(job.sha256).toBe(sha(body));
    expect(job.bytes).toBe(body.length);
    expect(job.sources[0]!.url).toContain(`/resolve/${"c".repeat(40)}/m.gguf`);
  });

  it("a newest commit that lacks the file keeps the copy that is here and says so", async () => {
    const got = await go(
      async () => ({ ok: false, reason: "the repository has no file m.gguf" }),
      true,
    );
    expect(got.out.ok).toBe(true);
    expect(got.fetched).toHaveLength(0);
    expect(got.lines.join("\n")).toMatch(/KEPT .*lacks m\.gguf/);
  });

  it("a newest commit that lacks the file and no copy here is a plain failure", async () => {
    const got = await go(
      async () => ({ ok: false, reason: "the repository has no file m.gguf" }),
      false,
    );
    expect(got.out.ok).toBe(false);
    expect(got.out.error).toMatch(/lacks m\.gguf/);
  });
});

describe("the plan table and the engines phase", () => {
  const plan = {
    pc: {
      ramGb: 15.8,
      diskFreeGb: 120,
      gpu: { name: "NVIDIA GeForce RTX 2060", vramGb: 6, computeCap: "7.5", driver: "610.88" },
      avx2: true,
      vulkan: true,
    },
    chat: {
      action: "pull",
      tag: "qwen3.5:4b",
      tier: "gpu-6",
      tierReason:
        "gpu-6 (graphics card with 6 GB of video memory): chosen by the TOTAL video memory",
      fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7, device: "gpu" },
      bestModel: { tag: "qwen3.5:4b", sizeGb: 3.4, device: "gpu" },
    },
    download: { totalBytes: 9_700_000_000 },
  };

  it.each([60, 80, 100])("no plan table line passes the width at %i columns", (width) => {
    const lines = [...prefetch.planTable(plan, { width })];
    expect(lines.length).toBeGreaterThan(4);
    for (const line of lines) expect(table.displayWidth(line), line).toBeLessThanOrEqual(width - 1);
  });

  it("names the tier and the card in plain words, not as raw ids", () => {
    const text = prefetch.planTable(plan, { width: 100 }).join("\n");
    expect(text).toContain("a 6 GB card tier");
    expect(text).toContain("compute 7.5, driver 610");
    expect(text).not.toMatch(/gpu-6|cc7\.5|drv610/);
  });

  it("the plan total and the closing total are the same text for the same bytes", () => {
    const row = prefetch.planItems(plan).find((r: { item: string }) => r.item === "Download now");
    expect(row.choice).toBe(table.formatBytes(plan.download.totalBytes));
    expect(row.choice).toBe("9.7 GB");
  });

  it("prints the [FRIDAY] prefix and no lower-case tag", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(source).toContain("[FRIDAY] ");
    expect(source).not.toContain("[friday]");
  });

  it("plans the llama.cpp job from the resolved record, never from a literal tag", () => {
    const record = {
      ok: true,
      tag: "b99999",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b99999/llama-b99999-bin-win-cpu-x64.zip",
      sha256: sha("zip"),
      size: 25_000_000,
      assetName: "llama-b99999-bin-win-cpu-x64.zip",
    };
    const jobs = prefetch.prefetchPlan(
      temp(),
      { FRIDAY_AUTO_INSTALL: "1", FRIDAY_PREFETCH_LLAMACPP: "1" },
      "win32",
      { pins: { llamacpp: record } },
    );
    const llama = jobs.find((j: { id: string }) => j.id === "llamacpp-runtime");
    expect(llama.job.sources[0]).toMatchObject({
      url: record.url,
      sha256: record.sha256,
      bytes: 25_000_000,
    });
    expect(llama.tag).toBe("b99999");
    const none = prefetch.prefetchPlan(
      temp(),
      { FRIDAY_AUTO_INSTALL: "1", FRIDAY_PREFETCH_LLAMACPP: "1" },
      "win32",
      { llamaPin: null },
    );
    expect(none.some((j: { id: string }) => j.id === "llamacpp-runtime")).toBe(false);
  });

  it("asks the resolver for llama.cpp at the start of a run (through resolveRunner, by id)", async () => {
    const asked: string[] = [];
    const dir = temp();
    await prefetch.prefetch(dir, {
      env: {
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_PREFETCH_LLAMACPP: "1",
        FRIDAY_PREFETCH_OLLAMA: "0",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_PREFETCH_VOICE_BUDGET: "0",
      },
      platform: "win32",
      phases: new Set(["engines"]),
      log: () => {},
      download: async () => ({ ok: true, bytes: 1 }),
      resolveRunner: async (id: string) => (asked.push(id), { ok: false, reason: "offline" }),
      facts: { ramGb: 16 },
      probe: async () => ({}),
    });
    expect(asked).toContain("llamacpp");
  });
});

/**
 * llama.cpp is the main runner: setup brings the chat models of the plan as files for it (models/chat/<tag>, or Ollama's
 * store read in place), proves each with one answer, and lets Ollama share the same bytes. A fake downloader, a fake proof
 * and a fake Ollama only: no network, no model, no date.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const chatFiles = req(path.join(repo, "electron/chat-files.cjs"));
const proof = req(path.join(repo, "scripts/llama-proof.cjs"));
const probes = req(path.join(repo, "scripts/doctor-probes.cjs"));
const runners = req(path.join(repo, "scripts/runners-status.cjs"));

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-chat-files-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const TAG = "qwen3.5:4b";
const pinOf = (tag: string) => {
  const pin = chatFiles.pinOf(tag);
  return { ollamaTag: tag, quant: "Q4", ...pin, sources: [{ kind: "ollama-registry", ref: tag }] };
};
const planOf = (tag = TAG, extra = {}) => ({
  action: "pull",
  tag,
  fastModel: { tag, sizeGb: 0.001, numCtx: 4096 },
  bestModel: { tag, sizeGb: 0.001, numCtx: 4096 },
  fastPin: pinOf(tag),
  bestPin: pinOf(tag),
  ...extra,
});

type Row = Record<string, unknown> & { id: string; ok: boolean };

/** One run of the model step with everything outside faked. `published` is what the publisher's repository holds. */
function bench(root: string, over: Record<string, unknown> = {}) {
  const lines: string[] = [];
  const fetched: string[] = [];
  const proofs: { model: string; mmproj: string; ctx: number }[] = [];
  const hashed: string[] = [];
  const published = (name: string) => `bytes of ${name}`;
  const deps = {
    stage: "models",
    chat: planOf(),
    files: { server: "/fake/llama-server" },
    noOllama: true,
    env: { OLLAMA_MODELS: path.join(root, "store") },
    line: { tier: "ok", answerTimeoutMs: 1000 },
    folderFreeGb: () => 100,
    // No Ollama is asked in these runs unless a test hands one in.
    fetch: async () => {
      throw new Error("no server here");
    },
    resolveFile: async (repoName: string, file: string) => ({
      ok: true,
      version: "c".repeat(40),
      sha256: sha(published(file)),
      size: published(file).length,
      url: `https://huggingface.co/${repoName}/resolve/x/${file}`,
    }),
    fetchFile: async (o: { destDir: string; fileName: string }) => {
      fetched.push(o.fileName);
      mkdirSync(o.destDir, { recursive: true });
      writeFileSync(path.join(o.destDir, o.fileName), published(o.fileName));
      return { ok: true, bytes: published(o.fileName).length };
    },
    hashFile: (file: string) => {
      hashed.push(path.basename(file));
      return sha(readFileSync(file, "utf8"));
    },
    recordInstall: () => {},
    recordGgufFacts: async () => null,
    writeSpeed: () => true,
    prove: async (o: { model: string; mmproj: string; ctx: number }) => {
      proofs.push(o);
      return { ok: true, tokPerS: 40 };
    },
    ...over,
  };
  const run = async (): Promise<Row[]> =>
    prefetch.ensureOllama(root, null, { log: (l: string) => lines.push(l), deps });
  return { run, lines, fetched, proofs, hashed, deps, text: () => lines.join("\n") };
}

/** An Ollama that answers `/api/tags` with `names`; every other call is recorded. */
function ollama(names: string[]) {
  const calls: string[] = [];
  const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  const fetchImpl = async (url: string) => {
    calls.push(new URL(url).pathname);
    if (url.endsWith("/api/tags"))
      return answer({ models: names.map((name) => ({ name, size: 1, digest: "" })) });
    if (url.endsWith("/api/ps")) return answer({ models: [] });
    return answer({ response: "ready", eval_count: 48, eval_duration: 1e9 });
  };
  return { fetchImpl, calls };
}

/** A whole model in an Ollama store: manifest, config, model and projector blobs. */
function inStore(store: string, name: string, variant: string) {
  const blob = (text: string, mediaType: string) => {
    const digest = sha(text);
    mkdirSync(path.join(store, "blobs"), { recursive: true });
    writeFileSync(path.join(store, "blobs", `sha256-${digest}`), text);
    return { mediaType, digest: `sha256:${digest}`, size: text.length };
  };
  const dir = path.join(store, "manifests", "registry.ollama.ai", "library", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, variant),
    JSON.stringify({
      config: blob("{}", "application/vnd.docker.container.image.v1+json"),
      layers: [
        blob("the weights", "application/vnd.ollama.image.model"),
        blob("the eyes", "application/vnd.ollama.image.projector"),
      ],
    }),
  );
}

describe("the chat models of the plan are files of the main runner", () => {
  it("fetches the official GGUF and its vision part, records them, and proves them on llama.cpp without Ollama", async () => {
    const root = temp();
    const b = bench(root, { chat: planOf(TAG, { speedGate: { minTokPerS: 15 } }) });
    const rows = await b.run();
    const pin = chatFiles.pinOf(TAG);
    expect(b.fetched).toEqual([pin.gguf.file, pin.mmproj.file]);
    const found = chatFiles.find(TAG, { root, env: b.deps.env });
    expect(found).toMatchObject({ source: "friday", tag: TAG });
    expect(found.model).toBe(path.join(root, "models", "chat", "qwen3.5--4b", pin.gguf.file));
    expect(b.proofs).toEqual([
      expect.objectContaining({ model: found.model, mmproj: found.mmproj, ctx: 4096 }),
    ]);
    expect(rows.find((row) => row.id === TAG)).toMatchObject({ ok: true, downloaded: true });
    expect(rows.every((row) => row.ok)).toBe(true);
    expect(b.text()).toMatch(/fetched: .* SHA-256 checked/);
    expect(b.text()).toContain("answered a test prompt on llama.cpp");
    expect(b.text()).toContain("40.0 tokens/s");
  });

  it("a second run asks for the newest file and downloads and hashes nothing", async () => {
    const root = temp();
    await bench(root).run();
    const again = bench(root);
    const rows = await again.run();
    expect(again.fetched).toEqual([]);
    expect(again.hashed).toEqual([]);
    expect(rows.find((row) => row.id === TAG)).toMatchObject({ ok: true, downloaded: false });
    expect(again.text()).toMatch(/is on disk, the newest published file; not downloaded again/);
  });

  it("a newer official file replaces the old one, and an unreachable source keeps the copy", async () => {
    const root = temp();
    await bench(root).run();
    const offline = bench(root, { resolveFile: async () => ({ ok: false, reason: "offline" }) });
    expect((await offline.run()).find((row) => row.id === TAG)).toMatchObject({ ok: true });
    expect(offline.fetched).toEqual([]);
    const file = chatFiles.pinOf(TAG).gguf.file;
    const moved = bench(root, {
      resolveFile: async (_repo: string, name: string) => ({
        ok: true,
        version: "d".repeat(40),
        sha256: sha(name === file ? "newer" : `bytes of ${name}`),
        size: name === file ? 5 : `bytes of ${name}`.length,
        url: "https://huggingface.co/x",
      }),
      fetchFile: async (o: { destDir: string; fileName: string }) => {
        writeFileSync(path.join(o.destDir, o.fileName), "newer");
        return { ok: true, bytes: 5 };
      },
    });
    const rows = await moved.run();
    expect(moved.text()).toContain("had a newer official file");
    expect(rows.find((row) => row.id === TAG)).toMatchObject({ downloaded: true });
    expect(readFileSync(chatFiles.find(TAG, { root, env: {} }).model, "utf8")).toBe("newer");
  });

  it("a model Ollama's store holds is used in place while Ollama does not answer: nothing is downloaded", async () => {
    const root = temp();
    inStore(path.join(root, "store"), "qwen3.5", "4b");
    const b = bench(root);
    const rows = await b.run();
    expect(b.fetched).toEqual([]);
    expect(rows.find((row) => row.id === TAG)).toMatchObject({
      ok: true,
      downloaded: false,
      via: "ollama-store",
    });
    expect(b.proofs[0]!.model).toContain(path.join("store", "blobs"));
    expect(existsSync(path.join(root, "models", "chat"))).toBe(false);
  });

  it("an Ollama that answers shares the new file once, and says why when it cannot", async () => {
    for (const [answer, line] of [
      [{ ok: true, linked: true, reason: "" }, /is shared with Ollama, the second runner/],
      [
        { ok: false, linked: false, reason: "Ollama keeps its models on another drive" },
        /runs on llama\.cpp only: Ollama keeps its models on another drive/,
      ],
    ] as const) {
      const root = temp();
      const server = ollama([]);
      const asked: string[] = [];
      const b = bench(root, {
        noOllama: false,
        fetch: server.fetchImpl,
        chatFiles: {
          ...chatFiles,
          linkIntoOllama: async (_root: string, tag: string) => {
            asked.push(tag);
            return answer;
          },
        },
      });
      const rows = await b.run();
      expect(asked).toEqual([TAG]);
      expect(b.text()).toMatch(line);
      expect(server.calls).not.toContain("/api/pull");
      expect(rows.every((row) => row.ok)).toBe(true);
    }
  });

  it("the Ollama registry is the second road when the file cannot be fetched, and only when Ollama answers", async () => {
    const broken = { fetchFile: async () => ({ ok: false, error: "the host refused it" }) };
    const pulls: string[] = [];
    const pull = async (tag: string) => {
      pulls.push(tag);
      return { ok: true };
    };
    const withOllama = bench(temp(), {
      ...broken,
      pull,
      noOllama: false,
      fetch: ollama([]).fetchImpl,
    });
    const rows = await withOllama.run();
    expect(pulls).toEqual([TAG]);
    expect(rows.find((row) => row.id === TAG)).toMatchObject({ ok: true });
    pulls.length = 0;
    const alone = bench(temp(), { ...broken, pull });
    const failed = await alone.run();
    expect(pulls).toEqual([]);
    expect(failed.find((row) => row.id === TAG)).toMatchObject({ ok: false });
  });

  it("the drive of the FRIDAY folder must hold the file; Ollama's drive does not gate it", async () => {
    const chat = planOf(TAG, {
      fastModel: { tag: TAG, sizeGb: 5 },
      bestModel: { tag: TAG, sizeGb: 5 },
    });
    const full = bench(temp(), { chat, folderFreeGb: () => 2, ollamaFreeGb: () => 500 });
    const rows = await full.run();
    expect(full.fetched).toEqual([]);
    expect(rows.find((row) => row.id === TAG)?.["error"]).toMatch(/drive of the FRIDAY folder/);
    const room = bench(temp(), { chat, folderFreeGb: () => 50, ollamaFreeGb: () => 0.1 });
    expect((await room.run()).find((row) => row.id === TAG)).toMatchObject({ ok: true });
  });

  it("a model llama.cpp cannot run is asked of Ollama; without Ollama it is a note for the Doctor", async () => {
    const prove = async () => ({ ok: false, error: "unknown model architecture" });
    const server = ollama([TAG]);
    const second = bench(temp(), {
      prove,
      noOllama: false,
      fetch: server.fetchImpl,
      registry: async () => ({ ok: false }),
      chatFiles: {
        ...chatFiles,
        find: () => ({ tag: TAG, source: "ollama", model: "/blob", mmproj: null, bytes: 1 }),
        list: () => [],
      },
    });
    const rows = await second.run();
    expect(second.text()).toMatch(
      /did not answer on llama\.cpp \(unknown model architecture\); asking Ollama/,
    );
    expect(second.text()).toContain("loaded and answered a test prompt");
    expect(rows.some((row) => row.id === "ollama-answers")).toBe(false);
    const alone = bench(temp(), { prove });
    const noted = (await alone.run()).find((row) => row.id === "ollama-answers");
    expect(noted).toMatchObject({ ok: false, optional: true, kind: "check" });
  });

  it("a best model under its speed floor steps down with the speed llama.cpp showed, without an Ollama", async () => {
    const chat = planOf(TAG, { speedGate: { minTokPerS: 15 } });
    const measured: Record<string, number>[] = [];
    const b = bench(temp(), {
      chat,
      prove: async () => ({ ok: true, tokPerS: 4 }),
      rechat: (_held: unknown, seen?: Record<string, number>) => {
        if (!seen) return null;
        measured.push(seen);
        return planOf("qwen3.5:2b", { speedGate: { minTokPerS: 1 } });
      },
    });
    const rows = await b.run();
    expect(measured[0]).toEqual({ [TAG]: 4 });
    expect(b.text()).toContain("moves one step down to qwen3.5:2b");
    expect(rows.filter((row) => row.ok).map((row) => row.id)).toEqual(
      expect.arrayContaining([TAG, "qwen3.5:2b"]),
    );
  });

  it("a second, larger file waits for the end of the run on a slow line, with the command that finishes it", async () => {
    const chat = planOf("qwen3.5:2b", {
      bestModel: { tag: TAG, sizeGb: 3, numCtx: 4096 },
      bestPin: pinOf(TAG),
    });
    const deferred: { tag: string }[] = [];
    const b = bench(temp(), {
      chat,
      deferred,
      line: { tier: "slow", deferOptional: 4e8, answerTimeoutMs: 1000 },
    });
    const rows = await b.run();
    expect(deferred.map((one) => one.tag)).toEqual([TAG]);
    expect(rows.find((row) => row.id === TAG)).toMatchObject({
      deferred: true,
      repair: prefetch.CHAT_FILES_REPAIR,
    });
  });
});

describe("which road and which size a chat model has", () => {
  const pin = pinOf(TAG);
  it("the official file comes first for the main runner; without it the older order stands", () => {
    const kinds = (list: { kind: string }[]) => list.map((source) => source.kind);
    const full = {
      ...pin,
      sources: [
        { kind: "ollama-registry", ref: TAG },
        { kind: "ollama-hf", ref: "hf.co/x" },
        { kind: "gguf", ref: "x" },
      ],
    };
    expect(kinds(prefetch.chatSourceOrder(full))).toEqual(["ollama-registry", "ollama-hf", "gguf"]);
    expect(kinds(prefetch.chatSourceOrder(full, null, { filesFirst: true }))).toEqual([
      "gguf",
      "ollama-registry",
      "ollama-hf",
    ]);
    expect(
      kinds(prefetch.chatSourceOrder(full, null, { filesFirst: true, filesOnly: true })),
    ).toEqual(["gguf"]);
  });

  it("every tag of the table has an official file and a vision part, so a fetched model is a whole one", () => {
    const table = JSON.parse(readFileSync(path.join(repo, "config/chat-tiers.json"), "utf8"));
    const tags = new Set<string>();
    JSON.stringify(table.tiers, (_key, value) => {
      if (value?.ollamaTag) tags.add(value.ollamaTag);
      return value;
    });
    expect(tags.size).toBeGreaterThan(5);
    for (const tag of tags) {
      const found = chatFiles.pinOf(tag);
      expect(found?.gguf?.file, tag).toMatch(/\.gguf$/);
      expect(found?.mmproj?.file, tag).toMatch(/\.gguf$/);
      expect(prefetch.pinnedFileBytes([tag])[tag], tag).toBe(
        found.gguf.sizeHint + found.mmproj.sizeHint,
      );
    }
  });

  it("the plan counts a file of models/chat as an installed chat model, once per tag", () => {
    expect(
      prefetch.heldModels([{ name: "qwen3.5:2b", size: 1, digest: "x" }], () => [
        { tag: "qwen3.5:2b", bytes: 5 },
        { tag: TAG, bytes: 7 },
      ]),
    ).toEqual([
      { name: "qwen3.5:2b", size: 1, digest: "x" },
      { name: TAG, size: 7, digest: "" },
    ]);
    expect(prefetch.heldModels(null, null)).toBeNull();
    expect(
      prefetch.heldModels(null, () => {
        throw new Error("no folder");
      }),
    ).toBeNull();
  });

  it("is off on another system, or when the chat models or llama.cpp are switched off", () => {
    expect(prefetch.chatFilesPlanned({}, "win32")).toBe(true);
    expect(prefetch.chatFilesPlanned({}, "linux")).toBe(false);
    for (const key of ["FRIDAY_PREFETCH_CHAT", "FRIDAY_PREFETCH_LLAMACPP", "FRIDAY_AUTO_INSTALL"])
      expect(prefetch.chatFilesPlanned({ [key]: "0" }, "win32"), key).toBe(false);
  });

  it("the fixed fallback file is not fetched beside the plan's own files", () => {
    const env = { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_OLLAMA: "0", CI: "", GITHUB_ACTIONS: "" };
    const has = (have: object) =>
      prefetch
        .prefetchPlan("C:/f", env, "win32", have)
        .some((job: { id: string }) => job.id === "qwen3-4b");
    expect(has({})).toBe(true);
    expect(has({ chatFiles: true })).toBe(false);
  });
});

describe("the whole model step of setup on a Windows PC", () => {
  const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
  const zip = (name: string) => ({
    name,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/b2/${name}`,
    bytes: name.length,
    sha256: sha(name),
  });
  const pin = {
    kind: "pinned",
    version: "2",
    tag: "b2",
    assets: [zip("llama-b2-bin-win-cpu-x64.zip"), zip("llama-b2-bin-win-vulkan-x64.zip")],
  };
  const facts = {
    gpus: [{ vendor: "amd", name: "card", vramGb: 8, integrated: false, vulkan: true }],
    gpuVendor: "amd",
    vulkan: true,
    cudaReady: false,
    cpu: { avx2: true },
    cuda: { driverCuda: null },
  };
  async function step(
    root: string,
    phases: string[],
    { env = {}, line = { tier: "ok" }, llamaPlan = {} as object, answers = false } = {},
  ) {
    const lines: string[] = [];
    const files: string[] = [];
    const zips: string[] = [];
    const rows: Row[] = await prefetch.prefetch(root, {
      env: {
        FRIDAY_PREFETCH: "1",
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_OFFLINE: "",
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_RUN_ID: "run",
        OLLAMA_MODELS: path.join(root, "store"),
        ...env,
      },
      platform: "win32",
      log: (text: string) => lines.push(text),
      phases,
      board: null,
      policyRoot: root,
      huggingFaceTools: () => "1.0.0",
      latest: async () => null,
      llamaPin: null,
      llama: {
        pin,
        health: async () => ({ ok: true }),
        extract: async (_zip: string, dest: string) => {
          mkdirSync(dest, { recursive: true });
          writeFileSync(path.join(dest, server), "x");
          return { ok: true };
        },
      },
      thisPc: {
        plan: {
          llama: { action: "present", install: { backend: "vulkan" }, bytes: 1e9, ...llamaPlan },
          chat: planOf(),
        },
        voicePlan: null,
        facts,
      },
      download: async (job: { dir: string; modelId: string; sources: { url: string }[] }) => {
        const name = path.basename(job.sources[0]!.url);
        zips.push(name);
        const target = path.join(job.dir, job.modelId, name);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, name);
        return { ok: true, path: target, bytes: name.length };
      },
      fetchFile: async (o: { destDir: string; fileName: string }) => {
        files.push(o.fileName);
        mkdirSync(o.destDir, { recursive: true });
        writeFileSync(path.join(o.destDir, o.fileName), o.fileName);
        return { ok: true, bytes: o.fileName.length };
      },
      ollama: {
        find: () => null,
        fetch: answers
          ? ollama([]).fetchImpl
          : async () => {
              throw new Error("no server here");
            },
        line: { deferOptional: 4e8, answerTimeoutMs: 1000, ...line },
        resolveFile: async (_repo: string, file: string) => ({
          ok: true,
          version: "c".repeat(40),
          sha256: sha(file),
          size: file.length,
          url: "https://huggingface.co/x",
        }),
        recordInstall: () => {},
        recordGgufFacts: async () => null,
        prove: async () => ({ ok: true, tokPerS: 30 }),
      },
    });
    return { rows, files, zips, text: lines.join("\n") };
  }
  const installBuild = (root: string, backend = "cpu") => {
    const llama = req(path.join(repo, "electron/llama-runtime.cjs"));
    const folder = path.join(llama.engineDir(root), `b1-${backend}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, server), "x");
    writeFileSync(
      path.join(folder, ".friday-engine.json"),
      JSON.stringify({ id: "llama.cpp", tag: "b1", version: "1", backend, installedAt: 1 }),
    );
    return llama;
  };

  it("with llama.cpp here and no Ollama at all the chat models still come", async () => {
    const root = temp();
    installBuild(root);
    const out = await step(root, ["ollama-models", "local-models"]);
    expect(out.files).toEqual([chatFiles.pinOf(TAG).gguf.file, chatFiles.pinOf(TAG).mmproj.file]);
    expect(out.rows.find((row) => row.id === TAG)).toMatchObject({ ok: true });
    // the fixed fallback file is not fetched beside the plan's own model
    expect(out.zips).toEqual([]);
  });

  it("without llama.cpp the older road stands: no file is fetched for it, and Ollama is needed", async () => {
    const out = await step(temp(), ["ollama-models"]);
    expect(out.files).toEqual([]);
  });

  it("on a slow line the GPU build is handed to the last step, which installs it and keeps the CPU build", async () => {
    const root = temp();
    const llama = installBuild(root);
    const slow = { tier: "slow" };
    const first = await step(root, ["engines"], {
      line: slow,
      env: { FRIDAY_DEFERRED_PULLS: "last-step" },
    });
    expect(first.text).toMatch(/the vulkan build \(.*\) waits for the end of the run/);
    expect(first.zips.join()).not.toContain("vulkan");
    expect(llama.installedBuild(root).backend).toBe("cpu");
    expect(prefetch.readDeferredPulls(root, "run")).toEqual([
      { tag: "llama.cpp:vulkan", role: "engine", engine: "vulkan" },
    ]);
    const last = await step(root, ["deferred-pulls"], {
      line: slow,
      env: { FRIDAY_DEFERRED_PULLS: "last-step" },
    });
    expect(last.zips).toContain("llama-b2-bin-win-vulkan-x64.zip");
    expect(llama.installedBuild(root).backend).toBe("vulkan");
    expect(last.rows.find((row) => row.id === "llamacpp-gpu")).toMatchObject({ ok: true });
    expect(prefetch.readDeferredPulls(root, "run")).toEqual([]);
  });

  it("on an ordinary line the GPU build is installed in its own step", async () => {
    const root = temp();
    const llama = installBuild(root);
    const out = await step(root, ["engines"]);
    expect(out.text).not.toContain("waits for the end of the run");
    expect(llama.installedBuild(root).backend).toBe("vulkan");
  });
});

describe("the GPU build of llama.cpp on a slow line", () => {
  it("shares the hand-over record of the chat models, so neither step erases the other's row", () => {
    const root = temp();
    prefetch.writeDeferredPulls(root, "run", [
      { tag: "llama.cpp:cuda", role: "engine", engine: "cuda" },
    ]);
    const kept = prefetch
      .readDeferredPulls(root, "run")
      .filter((one: { engine?: string }) => one.engine);
    prefetch.writeDeferredPulls(root, "run", [...kept, { tag: TAG, role: "best" }]);
    expect(prefetch.readDeferredPulls(root, "run")).toEqual([
      { tag: "llama.cpp:cuda", role: "engine", engine: "cuda" },
      { tag: TAG, role: "best" },
    ]);
  });
});

describe("the proof of the main runner", () => {
  /** A stand-in for llama-server: it answers like one and writes down how it was started. */
  const fakeServer = (dir: string, mode = "ok") => {
    const file = path.join(dir, "server.cjs");
    writeFileSync(
      file,
      `const fs = require("node:fs"); const args = process.argv.slice(2);
       fs.writeFileSync(${JSON.stringify(path.join(dir, "start.json"))}, JSON.stringify({ args, key: process.env.LLAMA_API_KEY, preset: args[0] === "--models-preset" ? fs.readFileSync(args[1], "utf8") : "" }));
       if (${JSON.stringify(mode)} === "broken") { console.error("0.01 E error loading model: unknown model architecture: 'x'"); process.exit(1); }
       const port = Number(args[args.indexOf("--port") + 1]);
       require("node:http").createServer((q, s) => {
         if (q.url === "/health") return s.end("{}");
         if (q.headers.authorization !== "Bearer " + process.env.LLAMA_API_KEY) { s.statusCode = 401; return s.end(); }
         s.end(JSON.stringify({ choices: [{ message: { content: "ready" } }], timings: { predicted_per_second: 12.5 } }));
       }).listen(port, "127.0.0.1");`,
    );
    return file;
  };
  const start = (file: string) => (_server: string, args: string[], options: object) =>
    req("node:child_process").spawn(process.execPath, [file, ...args], options);

  it("asks one short answer, reads the speed, keeps its key off the command line and stops the server", async () => {
    const dir = temp();
    const started: { exitCode: number | null; signalCode: string | null }[] = [];
    const file = fakeServer(dir);
    const out = await proof.proveModel({
      server: process.execPath,
      model: "/m/a.gguf",
      mmproj: "/m/b.gguf",
      ctx: 8192,
      router: true,
      spawn: (...args: Parameters<ReturnType<typeof start>>) => {
        started.push(start(file)(...args));
        return started[0];
      },
    });
    expect(out).toMatchObject({ ok: true, tokPerS: 12.5 });
    const seen = JSON.parse(readFileSync(path.join(dir, "start.json"), "utf8"));
    expect(seen.key).toMatch(/^fk-/);
    expect(seen.args.join(" ")).not.toContain(seen.key);
    expect(seen.preset).not.toContain(seen.key);
    expect(seen.args).toEqual(expect.arrayContaining(["--models-max", "1", "--host", "127.0.0.1"]));
    expect(seen.preset).toContain("mmproj = /m/b.gguf");
    expect(existsSync(seen.args[1])).toBe(false);
    expect(started).toHaveLength(1);
    expect(started[0]!.exitCode !== null || started[0]!.signalCode !== null).toBe(true);
  }, 30_000);

  it("a model that does not load gives the server's own reason", async () => {
    const file = fakeServer(temp(), "broken");
    const out = await proof.proveModel({
      server: process.execPath,
      model: "/m/a.gguf",
      spawn: start(file),
    });
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toContain("unknown model architecture");
  }, 30_000);

  it("names no model with a colon, and knows a build that cannot hold several models", () => {
    const text = proof.presetText({ name: chatFiles.nameOf(TAG), model: "m", ctx: 1 });
    expect(text).toMatch(/^\[qwen3\.5--4b\]$/m);
    expect(text).toMatch(/^cache-ram = 0$/m);
    expect(proof.helpRoutes("--models-preset PATH\n--models-max N\n--models-autoload")).toBe(true);
    expect(proof.helpRoutes("--model FNAME")).toBe(false);
    expect(proof.canServeSeveral("x", { run: () => ({ error: new Error("gone") }) })).toBeNull();
  });

  it("the smallest chat model is the one proved, never an embedding model", async () => {
    const asked: string[] = [];
    const out = await proof.proveRunner("/root", {
      findServer: () => "/bin/llama-server",
      canServeSeveral: () => true,
      list: () => [
        { tag: "bge-m3", model: "/e", bytes: 1 },
        { tag: TAG, model: "/big", bytes: 9 },
        { tag: "qwen3.5:2b", model: "/small", bytes: 5 },
      ],
      prove: async (o: { model: string; router: boolean }) => {
        asked.push(`${o.model} ${o.router}`);
        return { ok: true, tokPerS: 20 };
      },
    });
    expect(asked).toEqual(["/small true"]);
    expect(out).toMatchObject({ state: "ok", tag: "qwen3.5:2b" });
    expect((await proof.proveRunner("/root", { findServer: () => null })).state).toBe("no-runner");
  });
});

describe("what the Doctor says about the two runners", () => {
  it("all four combinations: Ollama counts only where the main runner does not work", () => {
    const weight = probes.secondRunnerWeight;
    expect(weight({ toolsRequired: true, mainRunner: true })).toEqual({
      required: false,
      warn: true,
    });
    expect(weight({ toolsRequired: false, mainRunner: true }).required).toBe(false);
    expect(weight({ toolsRequired: true, mainRunner: false })).toEqual({ required: true });
    expect(weight({ toolsRequired: false, mainRunner: false })).toEqual({ required: false });
    const src = readFileSync(path.join(repo, "scripts/check-environment.cjs"), "utf8");
    expect(src).toContain("probes.secondRunnerWeight({ toolsRequired, mainRunner })");
  });

  it("names build, backend and whether several models fit, and calls an old build out", () => {
    expect(probes.llamaFound({ version: "13636", backend: "cuda" }, true)).toEqual({
      ok: true,
      found: "on disk: b13636, cuda build; can serve several models",
    });
    expect(probes.llamaFound({ version: "b900", backend: "cpu" }, false).ok).toBe(false);
    expect(probes.llamaFound({ version: "1" }, null).ok).toBe(true);
  });

  it("a chat model row keeps the id repairs and notices were stored under", () => {
    for (const name of [`Chat model: ${TAG}`, `Chat model in Ollama: ${TAG}`]) {
      expect(probes.rowIdOf({ name })).toBe(`model:ollama:${TAG}`);
      expect(probes.repairPhaseOf({ name })).toBe("ollama-models");
    }
    const rows = probes.chatModelRows(
      { fastModel: { tag: "a:1b" } },
      { id: "b:2b", action: "keep" },
      () => true,
      () => "in the FRIDAY folder",
    );
    expect(rows.listed[0].found).toBe("in the FRIDAY folder (the fast model for quick replies)");
  });

  it("the thorough check is one recommended row that the runner step repairs", () => {
    expect(probes.llamaProofRow({ state: "no-runner" })).toBeNull();
    expect(probes.llamaProofRow({ state: "no-model" })).toMatchObject({ ok: true });
    expect(probes.llamaProofRow({ state: "ok", tag: TAG, tokPerS: 20 }).found).toBe(
      `${TAG} answered at 20.0 tokens/s`,
    );
    const bad = probes.llamaProofRow({ state: "failed", tag: TAG, error: "out of memory" });
    expect(bad).toMatchObject({ ok: false, required: false, warn: true });
    expect(probes.rowIdOf(bad)).toBe("llama-answers");
    expect(probes.repairPhaseOf(bad)).toBe("engines");
    expect(probes.llamaProofRow(null)).toMatchObject({ ok: false });
    const categories = req(path.join(repo, "scripts/setup-categories.cjs"));
    expect(categories.categoryOf({ id: "llama-answers" })).toBe(6);
    expect(categories.requirementOf({ id: "llama-answers" })).toBe("later");
  });
});

describe("updating the main runner", () => {
  it("a newer build that lost the several-models mode is rolled back like one that does not start", async () => {
    const steps = (several: boolean | null) =>
      runners.defaultSteps({
        root: temp(),
        platform: "win32",
        detect: () => ({ installed: true, path: "/new/llama-server", tag: "b2" }),
        check: async () => ({ ok: true }),
        serveSeveral: () => several,
      });
    expect(await steps(true).health("llamacpp")).toEqual({ ok: true });
    expect(await steps(null).health("llamacpp")).toEqual({ ok: true });
    expect(await steps(false).health("llamacpp")).toMatchObject({ ok: false });
  });

  it("the Install Manager's update keeps the build in use when the new one lost that mode", async () => {
    const { mainRunnerHealth } = req(path.join(repo, "electron/toolchain.cjs"));
    const llama = req(path.join(repo, "electron/llama-runtime.cjs"));
    const ask = (help: string, here: boolean, id = "llama.cpp") =>
      mainRunnerHealth("/root", { id }, "/new/llama-server", ["--version"], {
        healthCheck: async () => ({ ok: true }),
        installedBuild: () => (here ? { trusted: true } : null),
        serverHelp: async () => help,
        routerCapable: llama.routerCapable,
      });
    expect(await ask("--models-preset PATH --models-max N", true)).toEqual({ ok: true });
    expect(await ask("--model FNAME", true)).toMatchObject({ ok: false });
    // a first install, a silent help and another engine are judged by the start check alone
    expect(await ask("--model FNAME", false)).toEqual({ ok: true });
    expect(await ask("", true)).toEqual({ ok: true });
    expect(await ask("--model FNAME", true, "ffmpeg")).toEqual({ ok: true });
  });

  it("the ONNX runner is an optional package of the Install Manager that brings no second ONNX Runtime", () => {
    const { TOOLS } = req(path.join(repo, "electron/toolchain.cjs"));
    const row = TOOLS.find((tool: { id: string }) => tool.id === "ONNX runner");
    expect(row).toMatchObject({ pip: "onnxruntime-genai", latest: { kind: "pypi" } });
    expect(row.requirements.recommended).toBe(false);
    const ids = TOOLS.map((tool: { id: string }) => tool.id);
    expect(ids.indexOf("llama.cpp")).toBeLessThan(ids.indexOf("Ollama"));
  });

  it("llama.cpp is the first runner of the list and the one marked main", () => {
    const config = JSON.parse(readFileSync(path.join(repo, "config/local-runners.json"), "utf8"));
    expect(config.runners[0]).toMatchObject({ id: "llamacpp", role: "main" });
    expect(config.runners[1].id).toBe("ollama");
    expect(config.runners.filter((row: { role?: string }) => row.role === "main")).toHaveLength(1);
  });
});

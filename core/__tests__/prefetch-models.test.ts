/**
 * Build-time prefetch: speech, turn-taking and a small chat model land in the
 * FRIDAY folder during setup through the app's own verified downloader.
 * No network here: the downloader is a stand-in.
 */
import { afterEach, describe, expect, it, vi, afterAll } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { BOOTSTRAP_MODEL_ID } from "../../src/lib/friday/first-run";
import { modelByTag, modelById, registryTag } from "../../src/lib/friday/model-catalog";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));

/** config.json and model.bin of a speech size at exactly the pinned lengths (sparse): "already there" compares sizes. */
function pinnedModelFiles(dir: string, size: string): void {
  const weights = require_(path.join(root, "electron/voice-weights.cjs"));
  const pins = require_(path.join(root, "electron/voice-pins.cjs"));
  const pin = pins.pinForRepo(weights.STT_REPOS[size]) as {
    files: Record<string, { bytes: number }>;
  };
  for (const name of ["config.json", "model.bin"]) {
    writeFileSync(path.join(dir, name), "");
    truncateSync(path.join(dir, name), pin.files[name]!.bytes);
  }
}

// What the resolver stores for the newest Ollama release: config keeps no tag, address or digest of it.
const OLLAMA_RECORD = {
  ok: true,
  tag: "v0.9.0",
  url: "https://github.com/ollama/ollama/releases/download/v0.9.0/OllamaSetup.exe",
  sha256: "b".repeat(64),
  size: 1_000_000,
  assetName: "OllamaSetup.exe",
};
const withOllamaPin = (extra: Record<string, unknown> = {}) => ({
  pins: { ollama: OLLAMA_RECORD },
  ...extra,
});

const quiet = {
  CI: "",
  GITHUB_ACTIONS: "",
  FRIDAY_SETUP_UPDATE: "0",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  // The older plan (Ollama alone serves chat) is what most of these tests describe; llama.cpp has its own tests below.
  FRIDAY_PREFETCH_LLAMACPP: "0",
};

describe("build-time model prefetch", () => {
  it("plans the pinned voice files first, then every speech size but turbo, her voice and the one Qwen model", () => {
    const jobs = prefetch.prefetchPlan("/friday", quiet, "linux");
    expect(jobs.map((row: { id: string }) => row.id)).toEqual([
      "smart-turn",
      "silero-vad",
      "wake-embed", // the wake word's embedding model, optional
      "stt-base",
      "stt-small",
      "stt-tiny", // the lite fallback for a weak or busy PC
      "supertonic-3",
      "qwen3-4b",
      "stt-medium", // the larger sizes are the biggest pieces, so they go last
      "stt-large-v3", // the most accurate size, optional
    ]);
    // No memory threshold lives in setup: the voice plan (voice-weights budgetFor) says whether this PC carries a size.
    expect(jobs[8]).toMatchObject({ id: "stt-medium" });
    expect(jobs[8].minRamGb).toBeUndefined();
    expect(jobs[9]).toMatchObject({ id: "stt-large-v3", optional: true });
    expect(jobs[9].minRamGb).toBeUndefined();
    // Both pinned helpers carry every source of their pin and the line that names a failed fetch; both are optional.
    expect(jobs[0]).toMatchObject({ id: "smart-turn", optional: true });
    expect(jobs[1]).toMatchObject({ id: "silero-vad", optional: true });
    expect(jobs[2]).toMatchObject({
      id: "wake-embed",
      optional: true,
      ready: path.join("/friday", "models", "wake", "wake-embed.onnx"),
    });
    expect(jobs[2].job).toMatchObject({ modelId: "wake", dir: path.join("/friday", "models") });
    // The helper carries no digest of its own: the resolver settles it (resolveId) before a byte moves.
    expect(jobs[2].job.sources[0]).toMatchObject({
      fileName: "wake-embed.onnx",
      resolveId: "wake-embed",
      bytes: 1326578,
    });
    expect(jobs[2].job.sources[0].sha256).toBeUndefined();
    expect(jobs[1].job.sources.length).toBeGreaterThanOrEqual(2);
    expect(
      jobs[1].job.sources.every((s: { resolveId?: string; sha256From?: string }) =>
        Boolean(s.resolveId || s.sha256From),
      ),
    ).toBe(true);
    expect(typeof jobs[1].failureLine).toBe("function");
    // large-v3-turbo is fetched from inside FRIDAY; only FRIDAY_PREFETCH_STT_BIG=1 adds it to setup.
    const withTurbo = prefetch.prefetchPlan(
      "/friday",
      { ...quiet, FRIDAY_PREFETCH_STT_BIG: "1" },
      "linux",
    );
    const turbo = withTurbo[withTurbo.length - 1];
    expect(turbo).toMatchObject({ id: "stt-large-v3-turbo", explicit: true });
    expect(turbo.minRamGb).toBeUndefined();
    expect(turbo.job.sources[0]).toMatchObject({
      kind: "hf-repo",
      repo: "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    });
    const small = jobs[4];
    expect(small.job.dir).toBe(path.join("/friday", "cache", "stt"));
    expect(small.job.sources[0]).toMatchObject({
      kind: "hf-repo",
      repo: "Systran/faster-whisper-small",
    });
    const vad = jobs[1];
    // no digest in the plan: the resolver settles the helper's commit and SHA-256 before the download
    expect(vad.job.sources[0].resolveId).toBe("silero-vad");
    expect(vad.job.sources[0].sha256).toBeUndefined();
    expect(vad.ready).toBe(path.join("/friday", "models", "silero-vad", "silero_vad.onnx"));
    expect(jobs[6].job.sources[0]).toMatchObject({
      kind: "hf-repo",
      repo: "Supertone/supertonic-3",
    });
    expect(jobs[6].job.dir).toBe(path.join("/friday", "models"));
    expect(jobs[7].job.sources[0].repo).toBe("Qwen/Qwen3-4B-GGUF");
  });

  it("honours the opt-outs and stays off on hosted CI unless asked", () => {
    expect(prefetch.prefetchPlan("/friday", { ...quiet, FRIDAY_PREFETCH: "0" })).toEqual([]);
    expect(
      prefetch
        .prefetchPlan("/friday", { ...quiet, FRIDAY_PREFETCH_CHAT: "0" }, "linux")
        .some((row: { kind: string }) => row.kind === "chat"),
    ).toBe(false);
    expect(prefetch.prefetchPlan("/friday", { GITHUB_ACTIONS: "true" })).toEqual([]);
    expect(
      prefetch.prefetchPlan("/friday", { CI: "1", FRIDAY_PREFETCH: "1" }, "linux").length,
    ).toBe(10);
    // the big size can be left out on its own, and by the switch that leaves out every larger size
    const ids = (env: Record<string, string>) =>
      prefetch
        .prefetchPlan("/friday", { ...quiet, ...env }, "linux")
        .map((row: { id: string }) => row.id);
    expect(ids({})).not.toContain("stt-large-v3-turbo"); // turbo is fetched from inside FRIDAY
    expect(ids({})).toContain("stt-medium");
    expect(ids({})).toContain("stt-large-v3");
    expect(ids({ FRIDAY_PREFETCH_STT_BIG: "1" })).toContain("stt-large-v3-turbo");
    expect(ids({ FRIDAY_PREFETCH_STT_LARGE: "0" })).not.toContain("stt-medium");
    expect(ids({ FRIDAY_PREFETCH_STT_LARGE: "0" })).not.toContain("stt-large-v3");
    expect(ids({ FRIDAY_PREFETCH_STT_MAX: "0" })).not.toContain("stt-large-v3");
    expect(ids({ FRIDAY_PREFETCH_STT_MAX: "0" })).toContain("stt-medium");
    expect(
      prefetch
        .prefetchPlan("/friday", { ...quiet, FRIDAY_PREFETCH_TTS: "0" }, "linux")
        .some((row: { kind: string }) => row.kind === "tts"),
    ).toBe(false);
    expect(prefetch.prefetchPlan("", quiet)).toEqual([]);
  });

  it("skips what is on disk and never throws when a source fails", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
    try {
      const base = path.join(dir, "cache", "stt", "base");
      mkdirSync(base, { recursive: true });
      pinnedModelFiles(base, "base");
      const asked: string[] = [];
      const lines: string[] = [];
      const rows = await prefetch.prefetch(dir, {
        platform: "linux",
        env: quiet,
        log: (line: string) => lines.push(line),
        download: async (job: { modelId: string }) => {
          asked.push(job.modelId);
          if (job.modelId === "small") throw new Error("offline");
          return {
            ok: job.modelId !== "smart-turn",
            error: "HTTP 503",
            source: "stand-in",
            attempts: [{ source: "Hugging Face (pinned commit)", error: "HTTP 503" }],
          };
        },
      });
      expect(asked).not.toContain("base");
      expect(rows.find((row: { id: string }) => row.id === "stt-base")).toMatchObject({
        ok: true,
        downloaded: false,
      });
      expect(rows.find((row: { id: string }) => row.id === "stt-small")?.ok).toBe(false);
      expect(rows.find((row: { id: string }) => row.id === "smart-turn")?.error).toBe("HTTP 503");
      expect(lines.join("\n")).toContain("stt-small was not downloaded (offline)");
      // An optional helper (it has a built-in fallback) is a NOTE with every source it tried, never a FAIL.
      const note = lines.find((line) => line.includes("smart-turn did not download")) || "";
      expect(note).toContain("NOTE");
      expect(note).toContain("Hugging Face (pinned commit): HTTP 503");
      expect(note).toContain("optional");
      expect(lines.join("\n")).not.toContain("FAIL     smart-turn");
      expect(rows.find((row: { id: string }) => row.id === "smart-turn")).toMatchObject({
        ok: false,
        optional: true,
      });
      // The step then fails with a report that names each required model and the way forward.
      const report = prefetch.failureReport(rows).join("\n");
      expect(report).toContain("ACTION REQUIRED");
      expect(report).toContain("stt-small: offline");
      expect(report).not.toContain("smart-turn");
      expect(report).toContain("npm run setup:python");
      expect(prefetch.failureReport([{ id: "x", ok: true }])).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is wired into setup and verifies weights against the publisher's digest", () => {
    const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
    expect(setup).toContain('path.join(__dirname, "prefetch-models.cjs")');
    // A model that does not arrive stops the setup instead of waiting for the first use.
    expect(setup).toContain("fetched.status !== 0");
    expect(setup).toContain("FRIDAY_STT_MODEL_PATH: sttDir");
    const downloader = readFileSync(path.join(root, "electron/model-download.cjs"), "utf8");
    expect(downloader).toContain("/api/models/${repo}?blobs=true");
    expect(downloader).toContain('const wantSha = String(newest?.sha256 || listed.sha256 || "")');
    expect(downloader).toContain("sha256: wantSha,");
    const deps = readFileSync(path.join(root, "scripts/verify-deps.cjs"), "utf8");
    expect(deps).toContain("resolveVenvPython()");
  });
});

describe("Ollama install and lite models on Windows", () => {
  it("plans the pinned installer only on Windows and honours the opt-out", () => {
    const win = prefetch.prefetchPlan("C:/friday", quiet, "win32", withOllamaPin());
    const setup = win.find((row: { id: string }) => row.id === "ollama-setup");
    expect(setup.job.sources[0].sha256).toBe(OLLAMA_RECORD.sha256);
    expect(setup.job.sources[0].bytes).toBe(OLLAMA_RECORD.size);
    // no release resolved (offline, nothing stored): no installer job and no invented address
    expect(
      prefetch
        .prefetchPlan("C:/friday", quiet, "win32", { pins: { ollama: { ok: false } } })
        .some((r: { id: string }) => r.id === "ollama-setup"),
    ).toBe(false);
    expect(setup.job.sources[0].url).toContain("github.com/ollama/ollama/releases/download");
    expect(
      prefetch
        .prefetchPlan("/friday", quiet, "linux")
        .some((r: { id: string }) => r.id === "ollama-setup"),
    ).toBe(false);
    expect(
      prefetch
        .prefetchPlan(
          "C:/friday",
          { ...quiet, FRIDAY_PREFETCH_OLLAMA: "0" },
          "win32",
          withOllamaPin(),
        )
        .some((r: { id: string }) => r.id === "ollama-setup"),
    ).toBe(false);
  });

  const row = {
    id: "ollama-setup",
    kind: "installer",
    ready: "C:/friday/runtime/installers/ollama/OllamaSetup.exe",
  };

  it("installs once, starts the daemon, and pulls the one light chat model", async () => {
    let up = false;
    const installs: string[] = [];
    const pulled: string[] = [];
    const fetchStub = async () => ({
      ok: up,
      json: async () => ({ models: [] }),
    });
    const lines: string[] = [];
    const rows = await prefetch.ensureOllama("C:/friday", row, {
      log: (line: string) => lines.push(line),
      deps: {
        fetch: fetchStub,
        exists: (file: string) => file.endsWith("OllamaSetup.exe"),
        signed: async () => ({ ok: true }),
        runInstaller: async (file: string) => {
          installs.push(file);
          return { ok: true };
        },
        startOllama: () => {
          up = true;
        },
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
        waitMs: 1,
        skipAnswerCheck: true,
        totalGb: 32,
        ollamaExe: "C:/nowhere/ollama.exe",
      },
    });
    expect(installs).toEqual([row.ready]);
    expect(pulled).toEqual(["qwen3:4b"]);
    expect(rows.every((r: { ok: boolean }) => r.ok)).toBe(true);
  });

  it("does not run an installer whose signature is not valid, and never throws", async () => {
    const installs: string[] = [];
    const rows = await prefetch.ensureOllama("C:/friday", row, {
      log: () => {},
      deps: {
        fetch: async () => ({ ok: false }),
        exists: (file: string) => file.endsWith("OllamaSetup.exe"),
        ollamaExe: "C:/nowhere/ollama.exe",
        signed: async () => ({ ok: false, reason: "NotSigned" }),
        runInstaller: async (file: string) => {
          installs.push(file);
          return { ok: true };
        },
      },
    });
    expect(installs).toEqual([]);
    expect(rows[0]).toMatchObject({ id: "ollama", ok: false, error: "signature" });
  });

  it("skips a pull for a model already present", async () => {
    const pulled: string[] = [];
    const rows = await prefetch.ensureOllama("C:/friday", row, {
      log: () => {},
      deps: {
        ramGb: 4,
        fetch: async () => ({
          ok: true,
          json: async () => ({ models: [{ name: "qwen3:4b" }] }),
        }),
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
      },
    });
    expect(pulled).toEqual([]);
    expect(rows.find((r: { id: string }) => r.id === "qwen3:4b")).toMatchObject({
      downloaded: false,
    });
  });

  it("reports a failed pull without failing the build", async () => {
    const lines: string[] = [];
    const rows = await prefetch.ensureOllama("C:/friday", row, {
      log: (line: string) => lines.push(line),
      deps: {
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        pull: async () => ({ ok: false, error: "network" }),
      },
    });
    expect(rows.find((r: { id: string }) => r.id === "qwen3:4b")).toMatchObject({ ok: false });
    expect(lines.join("\n")).toContain("run npm run doctor to pull it later");
  });

  it("parses the streamed pull and reports percent", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      '{"status":"pulling","total":100,"completed":40}\n{"status":"pulling","total":100,"completed":100}\n',
      '{"status":"success"}\n',
    ];
    const events: number[] = [];
    const result = await prefetch.ollamaPull("qwen3:4b", {
      fetchImpl: async () => ({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
            controller.close();
          },
        }),
      }),
      onEvent: (event: { progress: number }) => events.push(event.progress),
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([40, 100]);
  });
});

describe("the Qwen pull shows live size, speed and time left like the other downloads", () => {
  it("adds the layers together and works out speed and ETA from the bytes that arrived", () => {
    let t = 0;
    const meter = prefetch.pullMeter(() => t);
    const mb = 1024 ** 2;
    const first = meter({ digest: "sha256:weights", total: 400 * mb, completed: 0 });
    expect(first).toMatchObject({ progress: 0, bytesDone: 0, bytesTotal: 400 * mb });
    expect(first.speedMbps).toBeUndefined();
    meter({ digest: "sha256:tiny", total: 1 * mb, completed: 1 * mb });
    t = 1000;
    const mid = meter({ digest: "sha256:weights", total: 400 * mb, completed: 100 * mb });
    expect(mid.bytesTotal).toBe(401 * mb);
    expect(mid.bytesDone).toBe(101 * mb);
    expect(mid.progress).toBeCloseTo((101 / 401) * 100, 5);
    expect(mid.speedMbps).toBeGreaterThan(90);
    expect(mid.etaSeconds).toBeGreaterThan(0);
    t = 2000;
    const late = meter({ digest: "sha256:weights", total: 400 * mb, completed: 400 * mb });
    expect(late.progress).toBe(100);
    expect(late.etaSeconds).toBeUndefined();
  });

  it("ollamaPull hands the bar the sizes, not only a percent", async () => {
    const encoder = new TextEncoder();
    const events: { bytesDone?: number; bytesTotal?: number }[] = [];
    await prefetch.ollamaPull("qwen3:4b", {
      fetchImpl: async () => ({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                '{"status":"pulling a","digest":"a","total":2000,"completed":500}\n{"status":"success"}\n',
              ),
            );
            controller.close();
          },
        }),
      }),
      onEvent: (event: { bytesDone?: number; bytesTotal?: number }) => events.push(event),
    });
    expect(events[0]).toMatchObject({ bytesDone: 500, bytesTotal: 2000 });
  });
});

describe("an Ollama that is already on this PC", () => {
  const win = "win32";

  it("plans no installer when Ollama is already installed", () => {
    const jobs = prefetch.prefetchPlan("C:/friday", quiet, win, withOllamaPin({ ollama: true }));
    expect(jobs.some((r: { id: string }) => r.id === "ollama-setup")).toBe(false);
    expect(
      prefetch
        .prefetchPlan("C:/friday", quiet, win, withOllamaPin({ ollama: false }))
        .some((r: { id: string }) => r.id === "ollama-setup"),
    ).toBe(true);
  });

  it("finds Ollama on PATH or in its standard folders and reads the client version", () => {
    const home = "C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
    const found = prefetch.findOllama({
      env: { PATH: "", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
      exists: (file: string) => file === home,
      version: () => "0.40.4",
    });
    expect(found).toEqual({ exe: home, version: "0.40.4" });
    expect(
      prefetch.findOllama({ env: { PATH: "" }, exists: () => false, version: () => "1" }),
    ).toBeNull();
  });

  it("downloads no installer, reuses the installed Ollama, and still pulls the missing models", async () => {
    const fetched: string[] = [];
    const pulled: string[] = [];
    const lines: string[] = [];
    const rows = await prefetch.prefetch("C:/friday", {
      env: {
        ...quiet,
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
      },
      platform: win,
      log: (line: string) => lines.push(line),
      download: async (job: { modelId: string; dir: string }) => {
        fetched.push(job.modelId);
        return { ok: true };
      },
      latest: async () => ({ tag: "v9.9.9", url: "x", sha256: "", source: "pinned" }),
      ollama: {
        find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        signed: async () => {
          throw new Error("an installed Ollama must not be re-verified or reinstalled");
        },
        runInstaller: async () => {
          throw new Error("must not reinstall");
        },
        ramGb: 32,
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
      },
    });
    expect(fetched).not.toContain("ollama");
    expect(pulled).toEqual(["qwen3:4b"]);
    expect(rows.find((r: { id: string }) => r.id === "ollama")).toMatchObject({ ok: true });
    const log = lines.join("\n");
    expect(log).toContain("ollama 0.40.4 already installed");
    expect(log).toContain("nothing to download");
    expect(log).toContain("v9.9.9 is available");
  });

  it("says one truthful Ollama line after the newest-release check: current, or updating", async () => {
    const run = async (newest: string, due: boolean) => {
      const lines: string[] = [];
      await prefetch.prefetch("C:/friday", {
        env: {
          ...quiet,
          FRIDAY_AUTO_INSTALL: "1",
          FRIDAY_PREFETCH_CHAT: "0",
          FRIDAY_PREFETCH_TTS: "0",
          FRIDAY_PREFETCH_LLAMACPP: "0",
          ...(due ? { FRIDAY_SETUP_UPDATE: "1", FRIDAY_OLLAMA_UPDATE_NEWEST: "1" } : {}),
        },
        platform: win,
        log: (line: string) => lines.push(line),
        download: async () => ({ ok: false, error: "offline test" }),
        latest: async () => ({ tag: newest, url: "x", sha256: "", source: "pinned" }),
        ollama: {
          find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
          fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
          ramGb: 32,
          pull: async () => ({ ok: true }),
        },
      });
      return lines.filter((line) => /ollama 0\.40\.4/.test(line));
    };
    const same = await run("v0.40.4", false);
    expect(same).toHaveLength(1);
    expect(same[0]).toContain("already installed");
    expect(same[0]).toContain("newest official release");
    const newer = await run("v9.9.9", true);
    expect(newer).toHaveLength(1);
    expect(newer[0]).toContain("newest official release is 9.9.9, updating");
    expect(newer.join("\n")).not.toContain("nothing to download");
  });

  it("downloads the newest official release, with its own digest, only when Ollama is missing", async () => {
    const jobs: { modelId: string; sources: { url: string; sha256: string }[] }[] = [];
    await prefetch.prefetch("C:/friday", {
      env: {
        ...quiet,
        FRIDAY_AUTO_INSTALL: "0",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
      },
      platform: win,
      log: () => {},
      // ONE resolution per run: the resolver's answer is the newest release, and `latest` is never asked a second time.
      resolveRunner: async (id: string) =>
        id === "ollama"
          ? {
              ...OLLAMA_RECORD,
              tag: "v9.9.9",
              url: "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
              sha256: "a".repeat(64),
              size: 5,
            }
          : { ok: false },
      download: async (job: (typeof jobs)[number]) => {
        jobs.push(job);
        return { ok: true };
      },
      latest: async () => {
        throw new Error("the release was resolved twice in one run");
      },
      ollama: {
        find: () => null,
        fetch: async () => ({ ok: false }),
      },
    });
    const setup = jobs.find((job) => job.modelId === "ollama");
    expect(setup?.sources[0]).toMatchObject({ sha256: "a".repeat(64) });
    expect(setup?.sources[0]?.url).toContain("/v9.9.9/");
    // The resolved release is the pin itself, so there is no older release and no moving site url behind it (that url
    // is only used with a digest that belongs to it, setup-download-sources.test.ts): one source, the release address.
    expect(setup?.sources).toHaveLength(1);
    expect(setup?.sources[0]?.url).toBe(
      "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
    );
  });
});

describe("one local chat model, and nothing downloaded twice", () => {
  const library = require_(path.join(root, "electron/local-library.cjs"));
  const win = "win32";

  it("keeps one light model first and the bigger tiers optional, gated by memory", () => {
    const models = library.ollamaModels();
    const tags = models.map((m: { tag: string }) => m.tag);
    expect(tags).toEqual(["qwen3:4b"]);
    expect(prefetch.OLLAMA_MODELS.map((m: { tag: string }) => m.tag)).toEqual(tags);
    expect(models[0]).toMatchObject({ minRamGb: 0, optional: false });
    for (const bigger of models.slice(1)) {
      expect(bigger.optional).toBe(true);
      expect(bigger.minRamGb).toBe(7);
    }
  });

  it("routes by size: a small model is a fast-role model, a large one is a brain", () => {
    const models_ = require_(path.join(root, "electron/models.cjs"));
    for (const name of ["qwen3:4b", "qwen2.5:0.5b", "llama3.2:1b", "phi3:3.8b", "gemma3:4b"]) {
      expect(models_.inferRole(name)).toBe("fast");
    }
    for (const name of ["llama3.1:8b", "qwen3:14b", "qwen2.5:72b", "gpt-5"]) {
      expect(models_.inferRole(name)).toBe("brain");
    }
    expect(models_.inferRole("qwen2.5-coder:1.5b")).toBe("coder");
  }, 30_000);

  it("does not pull a model Ollama already holds", async () => {
    const pulled: string[] = [];
    const lines: string[] = [];
    await prefetch.ensureOllama("C:/friday", null, {
      log: (l: string) => lines.push(l),
      deps: {
        totalGb: 64,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            models: ["qwen3:4b"].map((name) => ({
              name,
            })),
          }),
        }),
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
      },
    });
    expect(pulled).toEqual([]);
    // The registry was not asked here (no digest to compare), so the line says exactly that and never "verified".
    expect(lines.join("\n")).toContain(
      "already in Ollama; the registry was not compared, not pulled again",
    );
    expect(lines.join("\n")).not.toContain("verified, not pulled again");
  });

  it("plans the separate Qwen GGUF only where Ollama will not provide the same model", () => {
    const has = (env: Record<string, string>, platform: string) =>
      prefetch
        .prefetchPlan("C:/friday", { ...quiet, ...env }, platform)
        .some((r: { kind: string }) => r.kind === "chat");
    expect(has({}, win)).toBe(false);
    expect(has({ FRIDAY_AUTO_INSTALL: "0" }, win)).toBe(true);
    expect(has({ FRIDAY_PREFETCH_OLLAMA: "0" }, win)).toBe(true);
    expect(has({}, "linux")).toBe(true);
  });

  it("fetches the GGUF as a fallback only when Ollama could not provide the small model", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
    try {
      const fetched: string[] = [];
      const baseOptions = {
        env: { ...quiet, FRIDAY_AUTO_INSTALL: "1", FRIDAY_PREFETCH: "1" },
        platform: win,
        log: () => {},
        download: async (job: { modelId: string }) => {
          fetched.push(job.modelId);
          return { ok: true };
        },
        latest: async () => null,
      };
      const ollama = (pullOk: boolean) => ({
        find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        totalGb: 64,
        pull: async () => (pullOk ? { ok: true } : { ok: false, error: "network" }),
      });
      await prefetch.prefetch(dir, { ...baseOptions, ollama: ollama(true) });
      expect(fetched).not.toContain("qwen3-4b");
      await prefetch.prefetch(dir, { ...baseOptions, ollama: ollama(false) });
      expect(fetched).toContain("qwen3-4b");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("the small chat model when Ollama's registry cannot be reached", () => {
    // The owner's PC: the pull timed out on Ollama's storage host, the GGUF copy still arrived in full,
    // and the old step reported the model as not finished (exit 1), which also stopped the Python packages.
    const gguf = (dir: string) => path.join(dir, "models", "qwen3-4b");
    const setup = (dir: string, opts: { pull: unknown; register: unknown; onDisk?: boolean }) => {
      const fetched: string[] = [];
      const registered: { name: string; file: string }[] = [];
      const lines: string[] = [];
      if (opts.onDisk) {
        mkdirSync(gguf(dir), { recursive: true });
        writeFileSync(path.join(gguf(dir), "qwen3-4b-q4_k_m.gguf"), "g");
      }
      const options = {
        env: {
          ...quiet,
          FRIDAY_AUTO_INSTALL: "1",
          FRIDAY_PREFETCH: "1",
          FRIDAY_MODEL_FRESHNESS: "0",
        },
        platform: win,
        log: (line: string) => lines.push(line),
        download: async (job: { modelId: string }) => {
          fetched.push(job.modelId);
          if (job.modelId === "qwen3-4b") {
            mkdirSync(gguf(dir), { recursive: true });
            writeFileSync(path.join(gguf(dir), "qwen3-4b-q4_k_m.gguf"), "g");
          }
          return { ok: true };
        },
        latest: async () => null,
        totalGb: 4,
        ollama: {
          find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
          fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
          pull: opts.pull,
          register: async (name: string, file: string) => {
            registered.push({ name, file });
            return (opts.register as (n: string) => unknown)(name);
          },
        },
      };
      return { options, fetched, registered, lines };
    };

    it("takes the GGUF copy, registers it under the tag, and reports no failure", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        const t = setup(dir, {
          pull: async () => ({ ok: false, error: "max retries exceeded: connectex" }),
          register: async () => ({ ok: true }),
        });
        const rows = await prefetch.prefetch(dir, t.options);
        expect(t.fetched).toContain("qwen3-4b");
        expect(t.registered.map((r) => r.name)).toEqual(["qwen3:4b"]);
        expect(rows.find((r: { id: string }) => r.id === "qwen3:4b")).toMatchObject({
          ok: true,
          via: "gguf",
        });
        expect(prefetch.failureReport(rows)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("registers a GGUF that is already on disk without asking the registry or downloading", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        const t = setup(dir, {
          pull: async () => {
            throw new Error("the registry must not be asked when the file is here");
          },
          register: async () => ({ ok: true }),
          onDisk: true,
        });
        const rows = await prefetch.prefetch(dir, t.options);
        expect(t.fetched).not.toContain("qwen3-4b");
        expect(t.registered).toHaveLength(1);
        expect(t.lines.join("\n")).toContain("registering the GGUF already on disk");
        expect(prefetch.failureReport(rows)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("keeps going, not failing, when Ollama will not register the file it holds", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        const t = setup(dir, {
          pull: async () => ({ ok: false, error: "no route" }),
          register: async () => ({ ok: false, error: "HTTP 500" }),
          onDisk: true,
        });
        const rows = await prefetch.prefetch(dir, t.options);
        expect(rows.find((r: { id: string }) => r.id === "qwen3:4b")).toMatchObject({
          ok: true,
          via: "gguf-file",
        });
        expect(t.lines.join("\n")).toContain("Ollama did not register it (HTTP 500)");
        expect(prefetch.failureReport(rows)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("still fails when the model is in neither place", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        const t = setup(dir, {
          pull: async () => ({ ok: false, error: "no route" }),
          register: async () => ({ ok: true }),
        });
        t.options.download = async (job: { modelId: string }) =>
          job.modelId === "qwen3-4b" ? { ok: false, error: "HTTP 503" } : { ok: true };
        const rows = await prefetch.prefetch(dir, t.options);
        const report = prefetch.failureReport(rows).join("\n");
        expect(report).toContain("qwen3-4b: HTTP 503");
        expect(report).toContain("qwen3:4b: no route");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("keeping Ollama on the newest official release", () => {
    const newest = {
      tag: "v9.9.9",
      url: "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
      sha256: "a".repeat(64),
      bytes: 1_600_000_000,
      source: "live",
    };
    const run = async (
      overrides: Record<string, unknown> = {},
      env: Record<string, string> = {},
    ) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      const policyRoot = mkdtempSync(path.join(tmpdir(), "friday-policy-"));
      const lines: string[] = [];
      const jobs: { sources: { url: string; sha256: string }[] }[] = [];
      const ran: string[][] = [];
      try {
        const rows = await prefetch.prefetch(dir, {
          env: {
            CI: "",
            GITHUB_ACTIONS: "",
            FRIDAY_AUTO_INSTALL: "1",
            FRIDAY_PREFETCH_CHAT: "0",
            FRIDAY_PREFETCH_TTS: "0",
            FRIDAY_PREFETCH_LLAMACPP: "0",
            FRIDAY_SETUP_UPDATE: "1",
            FRIDAY_OLLAMA_UPDATE_NEWEST: "1",
            ...env,
          },
          platform: win,
          policyRoot,
          log: (line: string) => lines.push(line),
          download: async (job: (typeof jobs)[number]) => {
            jobs.push(job);
            return { ok: true };
          },
          latest: async () => newest,
          totalGb: 4,
          ollama: {
            find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
            fetch: async () => ({
              ok: true,
              json: async () => ({ models: [{ name: "qwen3:4b" }] }),
            }),
            signed: async () => ({ ok: true }),
            runInstaller: async (_file: string, args: string[]) => {
              ran.push(args);
              return { ok: true };
            },
            startOllama: () => {},
            waitMs: 1,
            skipAnswerCheck: true,
            ...overrides,
          },
        });
        return { rows, lines: lines.join("\n"), jobs, ran };
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(policyRoot, { recursive: true, force: true });
      }
    };

    it("downloads the newest installer by its own digest and installs it over the old one", async () => {
      const r = await run();
      const installer = r.jobs.find((job) => job.sources[0]?.url === newest.url);
      expect(installer?.sources[0]?.sha256).toBe(newest.sha256);
      expect(r.ran).toEqual([["/CLOSEAPPLICATIONS"]]);
      expect(r.lines).toContain("updating Ollama 0.40.4 -> 9.9.9 (");
      expect(r.lines).not.toContain("-> v9.9.9");
      expect(r.lines).toContain("ollama updated to 9.9.9");
    });

    it("keeps the installed Ollama when the installer will not run, and does not fail", async () => {
      const r = await run({ runInstaller: async () => ({ ok: false, error: "exit code 5" }) });
      expect(r.lines).toContain("ollama update did not finish (exit code 5)");
      expect(r.rows.filter((row: { ok: boolean }) => !row.ok)).toEqual([]);
    });

    describe("the update step itself", () => {
      const bytes = Buffer.from("installer-bytes");
      const digest = createHash("sha256").update(bytes).digest("hex");
      const release = { ...newest, sha256: digest, bytes: bytes.length };
      const drive = async (
        deps: Record<string, unknown>,
        opts: { cached?: boolean; board?: boolean } = {},
      ) => {
        const root = mkdtempSync(path.join(tmpdir(), "friday-ollama-update-"));
        const lines: string[] = [];
        const events: string[] = [];
        const finished: { id: string; ok: boolean; note?: string }[] = [];
        const file = path.join(root, "runtime", "installers", "ollama", "OllamaSetup.exe");
        if (opts.cached) {
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, bytes);
        }
        const board = opts.board
          ? {
              rows: new Map([["ollama-update", {}]]),
              update: () => {},
              finish: (id: string, o: { ok: boolean; note?: string }) =>
                finished.push({ id, ok: o.ok, ...(o.note !== undefined ? { note: o.note } : {}) }),
            }
          : undefined;
        let downloads = 0;
        try {
          const result = await prefetch.updateOllama({
            root,
            newest: release,
            current: "0.40.19",
            log: (line: string) => lines.push(line),
            fetchModel: async () => {
              downloads += 1;
              mkdirSync(path.dirname(file), { recursive: true });
              writeFileSync(file, bytes);
              return { ok: true, bytes: bytes.length };
            },
            deps: {
              fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
              waitMs: 1,
              waitTries: 1,
              ...(board ? { board } : {}),
              ...deps,
              stopOllama: async () => {
                events.push("stop");
                return { wasRunning: true };
              },
              startOllama: () => {
                events.push("start");
              },
            },
          });
          return { result, lines: lines.join("\n"), events, downloads, finished, file };
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      };

      it("closes Ollama before the installer and starts it again after", async () => {
        const order: string[] = [];
        const r = await drive({
          runInstaller: async () => {
            order.push("install");
            return { ok: true };
          },
        });
        expect(r.result.ok).toBe(true);
        expect(r.events).toEqual(["stop", "start"]);
        expect(order).toEqual(["install"]);
      });

      it("explains exit code 5, keeps the installer, restarts Ollama and settles the row as failed once", async () => {
        const r = await drive(
          { runInstaller: async () => ({ ok: false, error: "exit code 5" }) },
          { board: true },
        );
        expect(r.result.ok).toBe(false);
        expect(r.lines).toContain("did not finish (exit code 5)");
        expect(r.lines).toContain("files are in use");
        expect(r.lines).toContain("administrator window");
        expect(r.lines).toContain("nothing is downloaded again");
        expect(r.events).toEqual(["stop", "start"]);
        expect(r.finished).toEqual([{ id: "ollama-update", ok: false, note: "exit code 5" }]);
      });

      it("reuses a hash-verified installer that is already in the cache", async () => {
        const r = await drive({ runInstaller: async () => ({ ok: true }) }, { cached: true });
        expect(r.downloads).toBe(0);
        expect(r.result.ok).toBe(true);
      });

      it("downloads when the cache holds different bytes", async () => {
        const r = await drive({ runInstaller: async () => ({ ok: true }) });
        expect(r.downloads).toBe(1);
      });
    });

    describe("stopOllama", () => {
      const make = (alive: Set<string>, calls: string[][]) => {
        const run = (cmd: string, args: string[]) => {
          calls.push([cmd, ...args]);
          if (cmd === "tasklist") {
            const image = (args[1] ?? "").replace("IMAGENAME eq ", "");
            return { stdout: alive.has(image) ? `${image}  123 Console` : "INFO: none" };
          }
          return { stdout: "" };
        };
        return run;
      };

      it("does nothing off Windows", async () => {
        const calls: string[][] = [];
        const out = await prefetch.stopOllama({
          platform: "linux",
          run: make(new Set(["ollama.exe"]), calls),
        });
        expect(out).toEqual({ wasRunning: false });
        expect(calls).toEqual([]);
      });

      it("closes politely first and forces only Ollama images that stay", async () => {
        const calls: string[][] = [];
        const alive = new Set(["ollama app.exe", "ollama.exe"]);
        const run = make(alive, calls);
        const out = await prefetch.stopOllama({
          platform: "win32",
          run: (cmd: string, args: string[]) => {
            const res = run(cmd, args);
            if (cmd === "taskkill" && !args.includes("/F")) alive.delete("ollama app.exe");
            return res;
          },
          sleep: async () => {},
          graceMs: 1000,
          fetchImpl: async () => {
            throw new Error("down");
          },
        });
        expect(out.wasRunning).toBe(true);
        const kills = calls.filter((c) => c[0] === "taskkill").map((c) => c.slice(1).join(" "));
        expect(kills).toContain("/IM ollama app.exe");
        expect(kills).toContain("/IM ollama.exe");
        expect(kills).toContain("/F /T /IM ollama.exe");
        expect(kills).not.toContain("/F /T /IM ollama app.exe");
        expect(kills.every((k) => /ollama( app)?\.exe$/.test(k))).toBe(true);
      });

      it("reports not running when no Ollama process or server answers", async () => {
        const calls: string[][] = [];
        const out = await prefetch.stopOllama({
          platform: "win32",
          run: make(new Set(), calls),
          sleep: async () => {},
          fetchImpl: async () => {
            throw new Error("down");
          },
        });
        expect(out.wasRunning).toBe(false);
        expect(calls.some((c) => c[0] === "taskkill")).toBe(false);
      });
    });

    it("refuses an installer whose signature is not valid", async () => {
      const r = await run({ signed: async () => ({ ok: false, reason: "not signed" }) });
      expect(r.ran).toEqual([]);
      expect(r.lines).toContain("ollama update not used (signature: not signed)");
    });

    it("does not update with no published digest, and says why", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        const lines: string[] = [];
        await prefetch.prefetch(dir, {
          env: {
            CI: "",
            GITHUB_ACTIONS: "",
            FRIDAY_AUTO_INSTALL: "1",
            FRIDAY_PREFETCH_CHAT: "0",
            FRIDAY_PREFETCH_TTS: "0",
            FRIDAY_PREFETCH_LLAMACPP: "0",
            FRIDAY_SETUP_UPDATE: "1",
            FRIDAY_OLLAMA_UPDATE_NEWEST: "1",
          },
          platform: win,
          policyRoot: dir,
          log: (line: string) => lines.push(line),
          download: async () => ({ ok: true }),
          latest: async () => ({ ...newest, sha256: "" }),
          totalGb: 4,
          ollama: {
            find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
            fetch: async () => ({
              ok: true,
              json: async () => ({ models: [{ name: "qwen3:4b" }] }),
            }),
            runInstaller: async () => {
              throw new Error("must not run without a digest");
            },
          },
        });
        expect(lines.join("\n")).toContain("its official digest could not be read");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("leaves Ollama alone when updates are switched off", async () => {
      const r = await run(
        {
          runInstaller: async () => {
            throw new Error("updates are off");
          },
        },
        { FRIDAY_SETUP_UPDATE: "0" },
      );
      expect(r.ran).toEqual([]);
      expect(r.lines).toContain("updates are switched off here");
    });
  });

  it("gives up an Ollama pull that makes no progress instead of retrying for minutes", async () => {
    const started = Date.now();
    const result = await prefetch.ollamaPull("qwen3:4b", {
      idleMs: 40,
      fetchImpl: (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no progress for/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("a second run downloads nothing that is already on disk and verified", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
    try {
      for (const size of ["tiny", "base", "small"]) {
        const stt = path.join(dir, "cache", "stt", size);
        mkdirSync(stt, { recursive: true });
        pinnedModelFiles(stt, size);
      }
      const voice = path.join(dir, "models", "supertonic-3");
      mkdirSync(voice, { recursive: true });
      writeFileSync(path.join(voice, ".friday-complete"), "done");
      const chat = path.join(dir, "models", "qwen3-4b");
      mkdirSync(chat, { recursive: true });
      writeFileSync(path.join(chat, "qwen3-4b-q4_k_m.gguf"), "x");
      const fetched: string[] = [];
      const lines: string[] = [];
      const rows = await prefetch.prefetch(dir, {
        env: quiet,
        platform: "linux",
        totalGb: 4,
        log: (l: string) => lines.push(l),
        download: async (job: { modelId: string }) => {
          fetched.push(job.modelId);
          return { ok: true };
        },
      });
      // Only the pinned voice files (their digests do not match this stand-in) are fetched; the wake embedding
      // model is the third, in its own folder.
      expect(fetched.sort()).toEqual(["silero-vad", "smart-turn", "wake"]);
      // tiny, base, small, the voice and the chat model are on disk; medium and large-v3 are skipped for memory.
      expect(rows.filter((r: { downloaded?: boolean }) => r.downloaded === false)).toHaveLength(7);
      expect(lines.join("\n")).toContain("found on disk; not downloaded again");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the offline voice", () => {
  it("writes its completion marker only after the whole voice downloaded", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
    try {
      const marker = path.join(dir, "models", "supertonic-3", ".friday-complete");
      const run = (ok: boolean) =>
        prefetch.prefetch(dir, {
          env: { ...quiet, FRIDAY_PREFETCH_CHAT: "0" },
          platform: "linux",
          log: () => {},
          download: async (job: { modelId: string }) =>
            job.modelId === "supertonic-3" && !ok ? { ok: false, error: "network" } : { ok: true },
        });
      await run(false);
      expect(existsSync(marker)).toBe(false);
      await run(true);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a planned pinned voice model (the streaming ear) is one hf-repo job sized by its pin for the board", () => {
    const weights = require_(path.join(root, "electron/voice-weights.cjs"));
    const job = prefetch.voiceModelJob("/friday", weights.STREAM_EAR_ID);
    expect(job).toMatchObject({ id: weights.STREAM_EAR_ID, kind: "voice-model" });
    expect(job.approxBytes).toBe(weights.manifestOf(weights.STREAM_EAR_ID).diskBytes);
    expect(job.job.sources).toEqual([
      expect.objectContaining({ kind: "hf-repo", repo: weights.STREAM_EAR_REPO }),
    ]);
    const src = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(src).toMatch(/approxBytes: APPROX_BYTES\[row\.id\] \|\| row\.approxBytes \|\| 0/);
    expect(src).toMatch(/for \(const item of planRows\(have\.plan\)\)/);
  });
});

describe("speech sizes", () => {
  it("keeps two light sizes for live talk and a larger one for long or hard speech, RAM permitting", async () => {
    const run = async (totalGb: number, env: Record<string, string> = {}) => {
      const fetched: string[] = [];
      const lines: string[] = [];
      const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
      try {
        await prefetch.prefetch(dir, {
          env: {
            ...quiet,
            FRIDAY_PREFETCH_CHAT: "0",
            FRIDAY_PREFETCH_TTS: "0",
            FRIDAY_PREFETCH_LLAMACPP: "0",
            ...env,
          },
          platform: "linux",
          totalGb,
          log: (l: string) => lines.push(l),
          download: async (job: { modelId: string }) => {
            fetched.push(job.modelId);
            return { ok: true };
          },
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return { fetched, log: lines.join("\n") };
    };
    // The sizes come from the voice plan alone: without a verified GPU, medium and larger are never auto-loaded,
    // whatever the memory. The floor is 8 GB: no size is held back below it by a retired sub-floor rule.
    const roomy = await run(16);
    expect(roomy.fetched).toEqual(expect.arrayContaining(["base", "small"]));
    expect(roomy.fetched).not.toContain("medium");
    expect(roomy.fetched).not.toContain("large-v3-turbo"); // fetched from inside FRIDAY
    // what this PC does not get is a plan decision (data): the run prints no line about it
    expect(roomy.log).not.toMatch(/stt-medium|skipped|not loaded automatically/);
    expect(roomy.log).not.toContain("GB RAM, this PC has");
    const tight = await run(4);
    expect(tight.fetched).toEqual(expect.arrayContaining(["base", "small"]));
    expect(tight.fetched).toEqual(roomy.fetched);
    expect(tight.fetched).not.toContain("medium");
    expect(tight.log).not.toMatch(/stt-medium|skipped|not loaded automatically/);
    const off = await run(16, { FRIDAY_PREFETCH_STT_LARGE: "0" });
    expect(off.fetched).not.toContain("medium");
  });
});

describe("the app and the build agree on the one local chat model", () => {
  it("first run asks for the same Ollama tag that setup pulls, so nothing is downloaded twice", () => {
    const spec = modelById.get(BOOTSTRAP_MODEL_ID);
    expect(spec).toBeTruthy();
    expect(registryTag(spec!)).toBe(prefetch.OLLAMA_MODELS[0].tag);
    expect(modelByTag(prefetch.OLLAMA_MODELS[0].tag)?.id).toBe(BOOTSTRAP_MODEL_ID);
  });
});

describe("prefetch resilience and the English streaming speech", () => {
  it("tells a network blip from a wrong file", () => {
    for (const text of [
      "offline",
      "getaddrinfo ENOTFOUND huggingface.co",
      "dial tcp: lookup registry.ollama.ai: no such host",
      "no byte for 60s",
      "HTTP 503",
    ]) {
      expect(prefetch.looksTransient(text), text).toBe(true);
    }
    for (const text of ["SHA-256 mismatch", "signature", "installer missing", ""]) {
      expect(prefetch.looksTransient(text), text).toBe(false);
    }
  });

  it("runs the step again after a short outage and stops when only wrong files are left", async () => {
    const waits: number[] = [];
    let call = 0;
    const dir = mkdtempSync(path.join(tmpdir(), "friday-retry-"));
    try {
      const download = async () => {
        call += 1;
        return call < 3 ? { ok: false, error: "offline" } : { ok: true, bytes: 1 };
      };
      const options = {
        platform: "linux",
        env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "0", FRIDAY_MODEL_FRESHNESS: "0" },
        log: () => {},
        download,
      };
      // Every job fails on the first call, so round one is all failures and the line is retried.
      const rows = await prefetch.prefetchWithRetries(dir, options, {
        wait: async (ms: number) => void waits.push(ms),
        rounds: 3,
      });
      expect(waits.length).toBeGreaterThanOrEqual(1);
      // The first retry is quick (2 s plus a short jitter), the later ones back off.
      expect(waits[0]).toBeGreaterThanOrEqual(2000);
      expect(waits[0]).toBeLessThan(2500);
      expect(prefetch.retryWaitMs(2, () => 0)).toBe(15_000);
      expect(prefetch.retryWaitMs(3, () => 0)).toBe(45_000);
      expect(prefetch.retryWaitMs(9, () => 0)).toBe(90_000);
      expect(rows.length).toBeGreaterThan(0);

      waits.length = 0;
      const wrong = await prefetch.prefetchWithRetries(
        dir,
        { ...options, download: async () => ({ ok: false, error: "SHA-256 mismatch" }) },
        { wait: async (ms: number) => void waits.push(ms), rounds: 3 },
      );
      expect(waits).toEqual([]);
      expect(wrong.some((row: { ok: boolean }) => !row.ok)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a retry round fetches only the rows that failed and keeps the ones that arrived", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-retry-only-"));
    try {
      const calls = new Map<string, number>();
      const download = async (job: { modelId: string }) => {
        const n = (calls.get(job.modelId) ?? 0) + 1;
        calls.set(job.modelId, n);
        // The first row to be asked drops out once; every other row arrives at once.
        return job.modelId === [...calls.keys()][0] && n === 1
          ? { ok: false, error: "offline" }
          : { ok: true, bytes: 1 };
      };
      const rows = await prefetch.prefetchWithRetries(
        dir,
        {
          platform: "linux",
          env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "0", FRIDAY_MODEL_FRESHNESS: "0" },
          log: () => {},
          download,
        },
        { wait: async () => {}, rounds: 2 },
      );
      const first = [...calls.keys()][0] as string;
      expect(calls.get(first)).toBe(2);
      for (const [id, n] of calls) if (id !== first) expect(n, id).toBe(1);
      expect(rows.every((row: { ok: boolean }) => row.ok)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an optional answer-check row is never retried or counted as a network stop; a row a retry cannot re-plan is final", async () => {
    const waits: number[] = [];
    const logs: string[] = [];
    const asked: (Set<string> | undefined)[] = [];
    const run = async (_root: string, o: { onlyIds?: Set<string> }) => {
      asked.push(o.onlyIds);
      if (o.onlyIds) return []; // nothing in the retry round can plan "gone" again
      return [
        { id: "ollama-answers", ok: false, error: "timed out after 90 s", optional: true },
        { id: "gone", ok: false, error: "offline" },
        { id: "fine", ok: true },
      ];
    };
    const rows = await prefetch.prefetchWithRetries(
      "x",
      { log: (l: string) => logs.push(l), env: {} },
      { wait: async (ms: number) => void waits.push(ms), rounds: 3, run },
    );
    // one retry round, for "gone" only; the optional row is not named, and "gone" is final afterwards
    expect(asked).toHaveLength(2);
    expect([...asked[1]!]).toEqual(["gone"]);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(2000);
    expect(waits[0]).toBeLessThan(2500);
    expect(logs.join("\n")).not.toContain("ollama-answers");
    expect(rows.map((r: { id: string }) => r.id)).toEqual(["ollama-answers", "gone", "fine"]);

    const only = await prefetch.prefetchWithRetries(
      "x",
      { log: () => {}, env: {} },
      {
        wait: async () => void waits.push(1),
        rounds: 3,
        run: async () => [{ id: "ollama-answers", ok: false, error: "timed out", optional: true }],
      },
    );
    expect(only).toHaveLength(1);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(2000);
    expect(waits[0]).toBeLessThan(2500);
  });

  it("a retry round runs only the jobs of its rows: no engine lines, no phase it owns nothing in", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-retry-quiet-"));
    try {
      const logs: string[] = [];
      let first = "";
      const download = async (job: { modelId: string }) => {
        first = first || job.modelId;
        return job.modelId === first ? { ok: false, error: "offline" } : { ok: true, bytes: 1 };
      };
      const hf = vi.fn(() => "1.0");
      const rows = await prefetch.prefetch(dir, {
        platform: "linux",
        env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "0", FRIDAY_MODEL_FRESHNESS: "0" },
        log: (l: string) => logs.push(l),
        download,
        huggingFaceTools: hf,
      });
      const failed = rows.find((r: { ok: boolean }) => !r.ok) as { id: string } | undefined;
      expect(failed).toBeTruthy();
      expect(hf).toHaveBeenCalledTimes(1);
      logs.length = 0;
      const again = await prefetch.prefetch(dir, {
        platform: "linux",
        env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "0", FRIDAY_MODEL_FRESHNESS: "0" },
        log: (l: string) => logs.push(l),
        download: async () => ({ ok: true, bytes: 1 }),
        huggingFaceTools: hf,
        quietPlan: true,
        onlyIds: new Set([failed!.id]),
      });
      expect(hf).toHaveBeenCalledTimes(1);
      expect(again.map((r: { id: string }) => r.id)).toEqual([failed!.id]);
      expect(logs.join("\n")).not.toMatch(/huggingface_hub|llama\.cpp|ollama/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits through exitCode so Windows never aborts on closing sockets", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const tail = source.slice(source.indexOf("if (require.main === module)"));
    expect(tail).toContain("process.exitCode = code");
    expect(tail).toMatch(/setTimeout\(\(\) => process\.exit\(code\), 5000\)/);
    expect(tail).toContain("force.unref()");
    expect(tail).not.toMatch(/^\s*process\.exit\((?!code)/m);
  });

  it("shows a progress row for the English streaming weights: a line per ten percent and a closing line", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-moon-"));
    try {
      const lines: string[] = [];
      const target = path.join(dir, "models", "moonshine-en");
      const { DownloadBoard } = require_(path.join(root, "scripts/download-board.cjs"));
      const board = new DownloadBoard({ tty: false, log: (line: string) => void lines.push(line) });
      board.start([{ id: "moonshine-en", approxBytes: 78_075_147 }]);
      const download = async (
        job: { sources: Array<{ url: string; bytes: number }> },
        onEvent: (event: Record<string, unknown>) => void,
      ) => {
        const source = job.sources[0]!;
        onEvent({
          progress: 50,
          bytesDone: source.bytes / 2,
          bytesTotal: source.bytes,
          speedMbps: 5,
        });
        mkdirSync(target, { recursive: true });
        writeFileSync(
          path.join(target, path.basename(new URL(source.url).pathname)),
          Buffer.alloc(source.bytes),
        );
        onEvent({ progress: 100, bytesDone: source.bytes, bytesTotal: source.bytes, speedMbps: 5 });
        return { ok: true, bytes: source.bytes };
      };
      const row = await prefetch.fetchMoonshine(dir, { log: () => {}, download, board });
      expect(row).toMatchObject({ ok: true, downloaded: true });
      const text = lines.join("\n");
      expect(text).toMatch(
        /moonshine-en\s+\[[^\]]*\]\s+\d+%\s+\d+(\.\d+)? MB\/\d+(\.\d+)? MB\s+5\.0 MB\/s/,
      );
      // The file's last row is its DONE row with a full bar: a running row never reads 100% (no bar twice at 100%).
      expect(text).toMatch(/moonshine-en\s+\[#+\] DONE/);
      expect(text).not.toMatch(/moonshine-en\s+\[[^\]]*\] 100%/);
      expect(text).toMatch(/ALL\s+\[[^\]]*\] 100%\s+1\/1 ready/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fetches the English streaming weights once, file by file through the pinned downloader, and is quiet when they are there", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-moon-"));
    try {
      const lines: string[] = [];
      const log = (line: string) => void lines.push(line);
      const target = path.join(dir, "models", "moonshine-en");
      const weights = require_(path.join(root, "electron/voice-weights.cjs"));
      const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
      const calls: Array<{ modelId: string; sources: Array<Record<string, unknown>> }> = [];
      const download = async (job: {
        modelId: string;
        sources: Array<{ url: string; sha256: string; bytes: number }>;
      }) => {
        calls.push(job);
        const source = job.sources[0]!;
        const name = path.basename(new URL(source.url).pathname);
        mkdirSync(target, { recursive: true });
        writeFileSync(path.join(target, name), Buffer.alloc(source.bytes));
        return { ok: true, bytes: source.bytes };
      };
      const first = await prefetch.fetchMoonshine(dir, { log, download });
      expect(first).toMatchObject({ id: "moonshine-en", ok: true, downloaded: true });
      // one job per pinned file, each with its url, SHA-256 and size, no Python anywhere
      expect(calls).toHaveLength(set.files.length);
      expect(calls.every((job) => job.modelId === "moonshine-en")).toBe(true);
      expect(calls.every((job) => /^[0-9a-f]{64}$/.test(String(job.sources[0]!["sha256"])))).toBe(
        true,
      );
      expect(weights.fileSetReady(dir, "moonshine-en")).toBe(true);
      expect(prefetch.moonshineReady(target)).toBe(true);

      const again = await prefetch.fetchMoonshine(dir, { log, download });
      expect(again).toMatchObject({ ok: true, downloaded: false });
      expect(calls).toHaveLength(set.files.length);
      // The check is by size only, so the line says "present (size checked)", never "verified".
      expect(lines.join("\n")).toContain(
        "moonshine-en present (size checked); not downloaded again",
      );
      expect(lines.join("\n")).not.toContain("moonshine-en verified");

      // A failed file is an optional NOTE that names the fallback, never a stop.
      rmSync(target, { recursive: true, force: true });
      const failed = await prefetch.fetchMoonshine(dir, {
        log,
        download: async () => ({ ok: false, error: "ConnectionError: offline" }),
      });
      expect(failed).toMatchObject({ ok: false, optional: true });
      expect(failed.error).toContain("offline");
      expect(lines.join("\n")).toMatch(/NOTE\s+moonshine-en did not download[^\n]*faster-whisper/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("orders the sources of a download by the Doctor's reach map: a host that is down goes last, none is dropped", () => {
    const sources = [
      { kind: "hf-repo", repo: "a/b" },
      { kind: "url-set", host: "modelscope.cn" },
    ];
    expect(prefetch.orderByReach(sources, null)).toBe(sources);
    const ordered = prefetch.orderByReach(sources, { "huggingface.co": { state: "down" } });
    expect(ordered.map((s: { kind: string }) => s.kind)).toEqual(["url-set", "hf-repo"]);
    const dir = mkdtempSync(path.join(tmpdir(), "friday-reach-"));
    try {
      const file = path.join(dir, "reach.json");
      writeFileSync(file, JSON.stringify({ "huggingface.co": { state: "down" } }));
      expect(prefetch.readReach({ FRIDAY_REACH_CACHE: file })).toMatchObject({
        "huggingface.co": { state: "down" },
      });
      expect(prefetch.readReach({})).toBeNull();
      expect(prefetch.readReach({ FRIDAY_REACH_CACHE: path.join(dir, "none.json") })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the kernel and the fetch agree on where the English weights live", () => {
    const stt = readFileSync(path.join(root, "kernel/stt.py"), "utf8");
    expect(stt).toContain('folder = paths.place("models", "moonshine-en")');
    expect(stt).toContain("ModelArch.TINY_STREAMING");
  });
});

describe("download speed", () => {
  it("the Hugging Face client gets more time to move its first byte on a big model", () => {
    const hub = require_(path.join(root, "electron/hf-hub-download.cjs"));
    expect(hub.startWindowMs(0)).toBe(25_000);
    expect(hub.startWindowMs(141 * 1024 ** 2)).toBe(27_000);
    expect(hub.startWindowMs(1457 * 1024 ** 2)).toBe(25_000 + 14 * 2000);
    expect(hub.startWindowMs(50 * 1024 ** 3)).toBe(120_000);
  });

  it("the 1.6 GB Ollama update runs in the engines phase, right after the install and before any model is pulled", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const run = source.slice(source.indexOf("async function prefetch("));
    const engines = run.indexOf("async engines()");
    const models = run.indexOf('async "ollama-models"()');
    expect(engines).toBeGreaterThan(0);
    expect(models).toBeGreaterThan(engines);
    const update = run.indexOf("await updateOllama({", engines);
    // the update is decided before the engines board opens (its row is on it), then runs after the install
    expect(run.indexOf("await planOllamaUpdate()")).toBeGreaterThan(engines);
    expect(update).toBeGreaterThan(run.indexOf('deps: ollamaDeps({ stage: "engine" })'));
    expect(update).toBeLessThan(models);
    // the pulls come after it, and nothing calls the old last-step update any more
    expect(run.search(/deps: ollamaDeps\(\{\s*stage: "models"/)).toBeGreaterThan(update);
    expect(run).not.toContain("updateOllamaLast");
  });

  it("English streaming speech downloads beside the big files of its phase, not after them", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const run = source.slice(source.indexOf("async function prefetch("));
    expect(run.indexOf("const moonshineRun")).toBeGreaterThan(0);
    expect(run.indexOf("const moonshineRun")).toBeLessThan(run.indexOf("mapPool(list"));
    expect(run).toContain("rowsOfRun.push(await moonshineRun)");
  });
});

describe("the live download board", () => {
  const board = require_(path.join(root, "scripts/download-board.cjs"));
  const clockAt = (() => {
    let t = 0;
    const fn = () => t;
    fn.set = (v: number) => (t = v);
    return fn;
  })();

  it("draws a row with a bar, sizes, speed, time left and connections", () => {
    const line = board.renderRow({
      id: "stt-small",
      state: "running",
      percent: 50,
      bytesDone: 232 * 1024 ** 2,
      bytesTotal: 464 * 1024 ** 2,
      speed: 15.4,
      eta: 15,
      connections: 8,
    });
    expect(line).toContain("[############------------]");
    expect(line).toContain(" 50%");
    expect(line).toContain("243.3 MB/486.5 MB"); // decimal units, one decimal (console-table formatBytes)
    expect(line).toContain("15.4 MB/s");
    expect(line).toContain("15s left");
    expect(line).toContain("8 conn");
    expect(board.renderRow({ id: "x", state: "queued" })).toContain("waiting");
    expect(board.renderRow({ id: "x", state: "done", note: "ready", seconds: 75 })).toContain(
      "in 1m15s",
    );
    expect(board.renderRow({ id: "x", state: "failed", note: "offline" })).toContain("FAILED");
  });

  it("adds up the whole step: done count, bytes, line speed and time left", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = new board.DownloadBoard({
      tty: false,
      now: clockAt,
      log: (l: string) => lines.push(l),
    });
    ui.start([
      { id: "a", approxBytes: 100 * 1024 ** 2 },
      { id: "b", approxBytes: 300 * 1024 ** 2 },
    ]);
    expect(lines[0]).toContain("download plan (2): a 104.9 MB, b 314.6 MB");
    clockAt.set(10_000);
    ui.update("a", {
      progress: 100,
      bytesDone: 100 * 1024 ** 2,
      bytesTotal: 100 * 1024 ** 2,
      speedMbps: 10,
    });
    ui.finish("a", { ok: true, bytes: 100 * 1024 ** 2, note: "10.0 MB/s average" });
    ui.update("b", {
      progress: 25,
      bytesDone: 75 * 1024 ** 2,
      bytesTotal: 300 * 1024 ** 2,
      speedMbps: 20,
    });
    const total = ui.total();
    expect(total).toMatchObject({ done: 1, count: 2, speed: 20 });
    expect(total.bytesDone).toBe(175 * 1024 ** 2);
    expect(total.bytesTotal).toBe(400 * 1024 ** 2);
    expect(board.renderOverall(total)).toContain("1/2 ready");
    expect(board.renderOverall(total)).toContain("12s left");
    // Non-terminal output: a line per quarter of a file, never one per event.
    const before = lines.length;
    ui.update("b", { progress: 26, bytesDone: 78 * 1024 ** 2, bytesTotal: 300 * 1024 ** 2 });
    expect(lines.length).toBe(before);
    ui.update("b", { progress: 31, bytesDone: 93 * 1024 ** 2, bytesTotal: 300 * 1024 ** 2 });
    expect(lines.length).toBe(before);
    ui.update("b", { progress: 51, bytesDone: 153 * 1024 ** 2, bytesTotal: 300 * 1024 ** 2 });
    expect(lines.length).toBe(before + 1);
  });

  it("redraws in place in a terminal, keeps other messages above the board, and stops cleanly", () => {
    let out = "";
    const stream = { isTTY: true, write: (text: string) => void (out += text) };
    clockAt.set(0);
    const ui = new board.DownloadBoard({
      stream,
      tty: true,
      now: clockAt,
      intervalMs: 1_000_000,
      color: false,
    });
    ui.start([{ id: "a", approxBytes: 10 * 1024 ** 2 }]);
    const first = out.split("\n").length;
    ui.say("[FRIDAY] update   a: 1 file(s) changed upstream, fetching them");
    expect(out).toContain("\x1b[2A\x1b[J"); // cursor up over the board (1 row + the overall line) and clear
    expect(out).toContain("[FRIDAY] update   a");
    ui.update("a", {
      progress: 40,
      bytesDone: 4 * 1024 ** 2,
      bytesTotal: 10 * 1024 ** 2,
      speedMbps: 5,
    });
    ui.finish("a", { ok: true, note: "ready" });
    ui.stop();
    // the board is a table: its rows carry no tag, the last redraw holds the finished row
    const tail = out.slice(out.lastIndexOf("\x1b[2A\x1b[J"));
    expect(tail).toContain("100%");
    ui.say("after stop");
    expect(out.endsWith("after stop\n")).toBe(true);
    expect(first).toBeGreaterThan(1);
  });

  it("cuts every line to the terminal width, so a wrapped line cannot leave a stale row behind", () => {
    let out = "";
    const stream = {
      isTTY: true,
      columns: 50,
      rows: 40,
      write: (text: string) => void (out += text),
    };
    clockAt.set(0);
    const ui = new board.DownloadBoard({ stream, tty: true, now: clockAt, intervalMs: 0 });
    ui.start([
      { id: "smart-turn", approxBytes: 9 * 1024 ** 2 },
      { id: "stt-small", approxBytes: 464 * 1024 ** 2 },
    ]);
    ui.update("stt-small", {
      progress: 40,
      bytesDone: 180 * 1024 ** 2,
      bytesTotal: 464 * 1024 ** 2,
      speedMbps: 12.5,
      etaSeconds: 40,
      connections: 8,
    });
    ui.draw(true);
    const plain = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    for (const line of plain.split("\n")) expect(line.length).toBeLessThanOrEqual(49);
    ui.stop();
  });

  it("redraws in place without wiping the screen each frame, so it does not flicker", () => {
    let out = "";
    const stream = { isTTY: true, columns: 120, rows: 40, write: (t: string) => void (out += t) };
    clockAt.set(0);
    const ui = new board.DownloadBoard({ stream, tty: true, now: clockAt, intervalMs: 0 });
    ui.start([{ id: "a", approxBytes: 10 * 1024 ** 2 }]);
    out = "";
    for (let i = 1; i <= 5; i += 1) {
      ui.update("a", { progress: i * 10, bytesDone: i * 1024 ** 2, bytesTotal: 10 * 1024 ** 2 });
      ui.draw(true);
    }
    // Five frames: each moves up over the 2 rows it drew (a row and the overall line) and never clears below.
    expect(out.match(/\x1b\[2A/g)?.length).toBe(5);
    expect(out).not.toContain("\x1b[J");
    ui.stop();
  });

  it("draws only the running rows when the board is taller than the terminal", () => {
    let out = "";
    const stream = { isTTY: true, columns: 120, rows: 8, write: (t: string) => void (out += t) };
    clockAt.set(0);
    const ui = new board.DownloadBoard({ stream, tty: true, now: clockAt, intervalMs: 0 });
    ui.start(
      Array.from({ length: 12 }, (_, i) => ({ id: `file-${i}`, approxBytes: 5 * 1024 ** 2 })),
    );
    ui.update("file-3", { progress: 10, bytesDone: 1024 ** 2, bytesTotal: 5 * 1024 ** 2 });
    out = "";
    ui.draw(true);
    const plain = out
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
      .trim()
      .split("\n");
    expect(plain.length).toBeLessThanOrEqual(5);
    expect(plain.some((line) => line.includes("file-3"))).toBe(true);
    expect(plain.some((line) => line.includes("ALL"))).toBe(true);
    ui.stop();
  });

  it("paints the board in colour in a terminal, never past the width, and NO_COLOR turns it off", () => {
    const frame = (env: Record<string, string>) => {
      let out = "";
      const stream = {
        isTTY: true,
        columns: 100,
        rows: 40,
        write: (t: string) => void (out += t),
      };
      clockAt.set(0);
      const ui = new board.DownloadBoard({ stream, tty: true, now: clockAt, intervalMs: 0, env });
      ui.start([
        { id: "smart-turn", approxBytes: 9 * 1024 ** 2 },
        { id: "stt-small", approxBytes: 464 * 1024 ** 2 },
        { id: "supertonic-3", approxBytes: 383 * 1024 ** 2 },
      ]);
      ui.update("stt-small", {
        progress: 40,
        bytesDone: 180 * 1024 ** 2,
        bytesTotal: 464 * 1024 ** 2,
        speedMbps: 12.5,
        etaSeconds: 40,
        connections: 8,
      });
      ui.finish("smart-turn", { ok: true, note: "ready", bytes: 9 * 1024 ** 2 });
      ui.draw(true);
      ui.stop();
      return out;
    };
    const coloured = frame({});
    expect(coloured).toContain("\x1b[32m"); // a finished row is green
    expect(coloured).toContain("\x1b[32m"); // a running bar is green
    expect(coloured).toContain("\x1b[35m"); // the speed
    const plain = coloured.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    for (const line of plain.split("\n")) expect(line.length).toBeLessThanOrEqual(99);
    const mono = frame({ NO_COLOR: "1" });
    expect(mono).not.toMatch(/\x1b\[(1|2|3[0-9])m/);
    expect(board.colourWanted({ isTTY: false }, {})).toBe(false);
    expect(board.colourWanted({ isTTY: true }, {})).toBe(true);
    expect(board.colourWanted({ isTTY: true }, { TERM: "dumb" })).toBe(false);
    expect(board.colourWanted({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
  });

  it("a real run builds the board, feeds it, and a test run with its own downloader stays plain", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-board-"));
    try {
      const lines: string[] = [];
      const ui = new board.DownloadBoard({ tty: false, log: (l: string) => lines.push(l) });
      const rows = await prefetch.prefetch(dir, {
        platform: "linux",
        env: { ...quiet, FRIDAY_PREFETCH_STT_LARGE: "0", FRIDAY_MODEL_FRESHNESS: "0" },
        log: (l: string) => lines.push(l),
        board: ui,
        download: async (_job: unknown, onEvent: (e: unknown) => void) => {
          onEvent({ progress: 50, bytesDone: 5, bytesTotal: 10, speedMbps: 1 });
          return { ok: true, bytes: 10, source: "stand-in" };
        },
      });
      expect(rows.every((row: { ok: boolean }) => row.ok)).toBe(true);
      expect(lines.some((l) => l.includes("download plan ("))).toBe(true);
      expect(lines.some((l) => l.includes("ALL") && l.includes("ready"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("voice model tiers in setup: lite, large and the bigger chat models", () => {
  const plan = (env: Record<string, string> = {}) =>
    prefetch
      .prefetchPlan("/friday", { FRIDAY_PREFETCH: "1", ...env }, "win32", {})
      .map((job: { id: string }) => job.id);

  it("plans the lite tiny size for every PC and the 3 GB large-v3 only with enough memory", () => {
    const jobs = prefetch.prefetchPlan("/friday", { FRIDAY_PREFETCH: "1" }, "win32", {});
    expect(jobs.map((j: { id: string }) => j.id)).toEqual(
      expect.arrayContaining(["stt-tiny", "stt-medium", "stt-large-v3"]),
    );
    expect(plan()).not.toContain("stt-large-v3-turbo");
    expect(plan({ FRIDAY_PREFETCH_STT_BIG: "1" })).toContain("stt-large-v3-turbo");
    const tiny = jobs.find((j: { id: string }) => j.id === "stt-tiny");
    expect(tiny.minRamGb).toBeUndefined();
    const max = jobs.find((j: { id: string }) => j.id === "stt-large-v3");
    expect(max).toMatchObject({ optional: true });
    expect(max.minRamGb).toBeUndefined();
  });

  it("lets the owner leave the lite and max sizes out", () => {
    expect(plan({ FRIDAY_PREFETCH_STT_LITE: "0" })).not.toContain("stt-tiny");
    expect(plan({ FRIDAY_PREFETCH_STT_MAX: "0" })).not.toContain("stt-large-v3");
    expect(plan({ FRIDAY_PREFETCH_STT_LARGE: "0" })).not.toContain("stt-large-v3");
  });

  it("skips an optional model below its memory and never fails on it (the config now holds one required Qwen)", async () => {
    const run = async (ramGb: number, ok: boolean) => {
      const pulled: string[] = [];
      const rows = await prefetch.ensureOllama("/friday", null, {
        log: () => {},
        deps: {
          models: [{ tag: "qwen3:4b" }, { tag: "big:8b", minRamGb: 7, optional: true }],
          fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
          ramGb,
          pull: async (tag: string) => {
            pulled.push(tag);
            return tag === "big:8b" && !ok ? { ok: false, error: "no route" } : { ok: true };
          },
        },
      });
      return { pulled, rows };
    };
    const small = await run(6, true);
    expect(small.pulled).toEqual(["qwen3:4b"]);
    expect(small.rows.find((r: { id: string }) => r.id === "big:8b")).toMatchObject({
      ok: true,
      skipped: true,
    });
    const sixteen = await run(15.8, true);
    expect(sixteen.pulled).toEqual(["qwen3:4b", "big:8b"]);
    const failing = await run(16, false);
    expect(failing.rows.find((r: { id: string }) => r.id === "big:8b")).toMatchObject({
      ok: false,
      optional: true,
    });
    expect(prefetch.failureReport(failing.rows)).toEqual([]);
    expect(prefetch.failureReport([{ id: "qwen3:4b", ok: false, error: "x" }])).not.toEqual([]);
  });

  it("leaves the smart chat model out when FRIDAY_PREFETCH_CHAT_SMART is 0", async () => {
    const pulled: string[] = [];
    await prefetch.ensureOllama("/friday", null, {
      log: () => {},
      deps: {
        models: [{ tag: "qwen3:4b" }, { tag: "big:8b", minRamGb: 7, optional: true }],
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        ramGb: 64,
        skipOptional: "0",
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
      },
    });
    expect(pulled).toEqual(["qwen3:4b"]);
  });

  it("only pulls tags the model catalog knows, so the router and Models page can use them", () => {
    for (const model of prefetch.OLLAMA_MODELS) {
      expect(modelByTag(model.tag), model.tag).toBeTruthy();
    }
  });
});

describe("the light model must also answer, not only be pulled", () => {
  const run = async (answers: unknown) => {
    const lines: string[] = [];
    const rows = await prefetch.ensureOllama("/friday", null, {
      log: (line: string) => lines.push(line),
      deps: {
        fetch: async () => ({
          ok: true,
          json: async () => ({ models: [{ name: "qwen3:4b" }] }),
        }),
        ramGb: 4,
        answers,
      },
    });
    return { rows, lines: lines.join("\n") };
  };

  it("says it answered, and adds no row", async () => {
    const asked: string[] = [];
    const r = await run(async (tag: string) => {
      asked.push(tag);
      return { ok: true };
    });
    expect(asked).toEqual(["qwen3:4b"]);
    expect(r.lines).toContain("loaded and answered a test prompt");
    expect(r.rows.some((row: { id: string }) => row.id === "ollama-answers")).toBe(false);
  });

  it("reports a model that does not answer as a note that never fails setup", async () => {
    const r = await run(async () => ({ ok: false, error: "timed out", timedOut: true }));
    // The first request is what loads the model: a timeout is asked once more, and the note says how long it waited.
    expect(r.lines).toContain("was still loading after 240 s; asking once more");
    expect(r.lines).toContain("loading it took longer than 240 s on this PC (asked twice)");
    expect(r.lines).not.toContain("within 90 s");
    const row = r.rows.find((x: { id: string }) => x.id === "ollama-answers");
    expect(row).toMatchObject({ ok: false, optional: true, kind: "check" });
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("names the real reason of a failed test prompt, and says timeout only for a timeout", async () => {
    const r = await run(async () => ({ ok: false, error: "HTTP 500" }));
    expect(r.lines).toContain("the test prompt failed: HTTP 500");
    expect(r.lines).not.toContain("within 90 s");
    const t = await prefetch.ollamaAnswers("m", async () => {
      throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    });
    expect(t.timedOut).toBe(true);
    const n = await prefetch.ollamaAnswers("m", async () => {
      throw new Error("ECONNRESET");
    });
    expect(n.timedOut).toBe(false);
  });

  it("turns thinking off for the check, and counts a model that only thought as answering", async () => {
    let sent: Record<string, unknown> = {};
    const asked = async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ response: "", thinking: "The user wants one word." }),
      };
    };
    const thought = await prefetch.ollamaAnswers("qwen3:4b", asked);
    expect(thought.ok).toBe(true);
    expect(sent).toMatchObject({ model: "qwen3:4b", think: false, stream: false });
    expect((sent["options"] as { num_predict: number }).num_predict).toBeGreaterThanOrEqual(32);
    const empty = await prefetch.ollamaAnswers("qwen3:4b", async () => ({
      ok: true,
      json: async () => ({ response: "   " }),
    }));
    expect(empty).toMatchObject({ ok: false, error: "empty answer" });
  });

  it("reads a real answer from the daemon and rejects a body without one", async () => {
    const good = await prefetch.ollamaAnswers("qwen3:4b", async () => ({
      ok: true,
      json: async () => ({ response: "ready" }),
    }));
    expect(good.ok).toBe(true);
    const none = await prefetch.ollamaAnswers("qwen3:4b", async () => ({
      ok: true,
      json: async () => ({ models: [] }),
    }));
    expect(none.ok).toBe(false);
    const down = await prefetch.ollamaAnswers("qwen3:4b", async () => {
      throw new Error("connection refused");
    });
    expect(down).toMatchObject({ ok: false, error: "connection refused" });
  });
});

describe("a voice item the plan leaves out is skipped-by-plan, never a failure", () => {
  it("tags the jobs the plan skipped; a plan-skipped model with no job of its own becomes a skipped-by-plan row", () => {
    const weights = require_(path.join(root, "electron/voice-weights.cjs"));
    const plan = {
      items: [
        { id: weights.STT_CATALOG.small, state: "skipped", reason: "needs about 3 GB" },
        { id: weights.STT_CATALOG.base, state: "ok" },
      ],
      streamEar: { id: weights.STREAM_EAR_ID, state: "skipped", reason: "no GPU for the ear" },
    };
    const jobs = prefetch.prefetchPlan(
      "/friday",
      { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_STT_LARGE: "1" },
      "win32",
      { plan },
    );
    const byId = (id: string) => jobs.find((j: { id: string }) => j.id === id);
    expect(byId("stt-small")).toMatchObject({
      skipReason: "needs about 3 GB",
      skippedByPlan: true,
    });
    expect(byId("stt-base")?.skippedByPlan).toBeUndefined();
    expect(byId(weights.STREAM_EAR_ID)).toBeUndefined();
    // the ear has no job: it is named as a row of its own, the small size is already named by its job
    expect(prefetch.planSkippedRows(plan, jobs)).toEqual([
      {
        id: weights.STREAM_EAR_ID,
        ok: true,
        downloaded: false,
        skipped: true,
        state: "skipped-by-plan",
        reason: "no GPU for the ear",
      },
    ]);
  });

  it("a run names each such row with state skipped-by-plan and its own reason, and the record holds no failure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-prefetch-"));
    try {
      const rows = await prefetch.prefetch(dir, {
        env: {
          ...quiet,
          FRIDAY_PREFETCH_CHAT: "0",
          FRIDAY_PREFETCH_TTS: "0",
          FRIDAY_PREFETCH_LLAMACPP: "0",
        },
        platform: "linux",
        totalGb: 16,
        log: () => undefined,
        download: async () => ({ ok: true }),
      });
      const small = rows.find((r: { id: string }) => r.id === "stt-small");
      expect(small).toMatchObject({ ok: true });
      expect(small.state).not.toBe("skipped-by-plan");
      const planned = rows.filter((r: { state?: string }) => r.state === "skipped-by-plan");
      for (const row of planned) {
        expect(row).toMatchObject({ ok: true, skipped: true });
        expect(String(row.reason || "").length).toBeGreaterThan(0);
      }
      expect(prefetch.failureReport(rows)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the announced download plan names only what will really be fetched", () => {
  it("spare speech sizes the plan left out and moonshine already on disk are neither named nor counted", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-plan-honest-"));
    try {
      const weights = require_(path.join(root, "electron/voice-weights.cjs"));
      const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
      for (const file of set.files) {
        const at = path.join(dir, ...set.dir, file.file);
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, "");
        truncateSync(at, file.bytes); // a sparse file of the pinned size: no disk is used
      }
      expect(weights.fileSetReady(dir, "moonshine-en")).toBe(true);
      const lines: string[] = [];
      const log = (line: string) => void lines.push(line);
      const voicePlan = weights.voiceInstallPlan(
        dir,
        {
          totalRamGb: 16,
          freeRamGb: 8,
          cpuThreads: 8,
          gpu: { name: "GT 1030", vramGb: 2, source: "test", cudaRuntimeReady: true },
        },
        { exists: () => false },
      );
      const { DownloadBoard } = require_(path.join(root, "scripts/download-board.cjs"));
      const ui = new DownloadBoard({ tty: false, log });
      await prefetch.prefetch(dir, {
        env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "1", FRIDAY_PREFETCH_VOICE_BUDGET: "1" },
        platform: "linux",
        totalGb: 16,
        policyRoot: dir,
        log,
        phases: new Set(["voice-models"]),
        quietPlan: false,
        core: false,
        board: ui,
        download: async () => ({ ok: true, source: "test", bytes: 1000 }),
        thisPc: {
          plan: { pc: {}, llama: { action: "skip" }, chat: { action: "none" }, packages: {} },
          voicePlan,
          facts: {},
        },
      });
      const planLine = lines.find((line) => line.includes("download plan (")) ?? "";
      expect(planLine).not.toMatch(/moonshine-en/);
      // a size the plan left out is a row that finishes as skipped; it is not announced as a download
      expect(planLine).not.toMatch(/stt-(tiny|base|medium|large-v3)\b/);
      expect(ui.total().bytesTotal).toBeLessThan(500 * 1024 ** 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a renamed speech repository still downloads", () => {
  it("lists the renamed turbo repository as a second source and no other size gets one", () => {
    const jobs = prefetch.prefetchPlan(
      "/friday",
      {
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_STT_LARGE: "1",
        FRIDAY_PREFETCH_STT_MAX: "1",
        FRIDAY_PREFETCH_STT_BIG: "1",
      },
      "win32",
      {},
    );
    const turbo = jobs.find((j: { id: string }) => j.id === "stt-large-v3-turbo");
    expect(turbo.job.sources.map((s: { repo: string }) => s.repo)).toEqual([
      "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
      "dropbox-dash/faster-whisper-large-v3-turbo",
    ]);
    for (const id of ["stt-tiny", "stt-base", "stt-small", "stt-medium", "stt-large-v3"]) {
      // one Hugging Face repository (no renamed second one); the verified ModelScope copy may follow it as a url-set
      const sources = jobs.find((j: { id: string }) => j.id === id).job.sources;
      expect(sources.filter((s: { kind: string }) => s.kind === "hf-repo")).toHaveLength(1);
      expect(sources[0].kind).toBe("hf-repo");
      expect(sources.slice(1).every((s: { kind: string }) => s.kind === "url-set")).toBe(true);
    }
  });
});

describe("the opt-outs given to prefetch reach the Ollama step", () => {
  it("leaves the smart model out when the env passed to prefetch says so", async () => {
    const pulled: string[] = [];
    await prefetch.prefetch("C:/friday", {
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_PREFETCH_CHAT_SMART: "0",
      },
      platform: "win32",
      log: () => {},
      download: async () => ({ ok: true }),
      latest: async () => null,
      totalGb: 32,
      ollama: {
        find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.15" }),
        models: [{ tag: "qwen3:4b" }, { tag: "big:8b", minRamGb: 7, optional: true }],
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        skipAnswerCheck: true,
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
      },
    });
    expect(pulled).toEqual(["qwen3:4b"]);
  });
});

describe("the board total is the same on every run", () => {
  it("counts what a piece already here takes on disk, not the catalogue estimate", async () => {
    // The owner's setup said `8/8 ready 5.35 GB` after downloading and Doctor said `5.50 GB` for the same files.
    const { bytesOnDisk } = require_(path.join(root, "scripts/prefetch-models.cjs")) as {
      bytesOnDisk: (target: string) => number;
    };
    const fs = await import("node:fs");
    const os = await import("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ondisk-"));
    fs.mkdirSync(path.join(dir, "voice", "onnx"), { recursive: true });
    fs.writeFileSync(path.join(dir, "voice", "onnx", "model.onnx"), Buffer.alloc(3000));
    fs.writeFileSync(path.join(dir, "voice", ".friday-complete"), "ok");
    fs.writeFileSync(path.join(dir, "vad.onnx"), Buffer.alloc(1234));
    expect(bytesOnDisk(path.join(dir, "vad.onnx"))).toBe(1234);
    // A completion marker stands for the folder that holds it.
    expect(bytesOnDisk(path.join(dir, "voice", ".friday-complete"))).toBe(3002);
    expect(bytesOnDisk(path.join(dir, "missing"))).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("passes those bytes to the board when a piece is already on disk", () => {
    const src = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(src).toMatch(
      /present: true,\s+note: `\$\{how\}, not downloaded again`,\s+bytes: rowBytesOnDisk\(row\)/,
    );
    // The one measure: a plan pin's pinned files, a pinned folder's pinned files (no markers), else the file or folder.
    expect(src).toMatch(
      /if \(row\?\.kind === "plan-pin"\) return planPinBytesOnDisk\(row\) \|\| bytesOnDisk\(row\.ready\);/,
    );
    expect(src).toMatch(
      /if \(row\?\.kind === "voice-model"\) return voiceModelBytesOnDisk\(row\) \|\| bytesOnDisk\(row\.ready\);/,
    );
  });
});

describe("a hardware probe that failed is not reported as 'no GPU found'", () => {
  it("prints the graphics line as unknown and still plans without any GPU-only download", async () => {
    const made = await prefetch.thisPcPlan(path.join(tmpdir(), "friday-probe-failed"), {
      env: {},
      facts: { probeFailed: true, ramGb: 16, ramFreeGb: 8, diskFreeGb: 100 },
      installedModels: [],
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    expect(made.plan.probeFailed).toBe(true);
    const text = prefetch.planLines(made.plan).join("\n");
    expect(text).toContain("graphics: unknown (the hardware probe failed)");
    expect(text).not.toContain("no GPU found");
    expect(text).not.toMatch(/llama\.cpp: install (cuda|vulkan)/);
  });

  it("a probe that worked and found no card still says so", async () => {
    const made = await prefetch.thisPcPlan(path.join(tmpdir(), "friday-probe-ok"), {
      env: {},
      facts: { ramGb: 16, ramFreeGb: 8, diskFreeGb: 100 },
      installedModels: [],
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    expect(made.plan.probeFailed).toBeUndefined();
    expect(prefetch.planLines(made.plan).join("\n")).toContain("graphics: no GPU found");
  });
});

describe("the Core disk gate and the one plan total", () => {
  const GIB = 1024 ** 3;
  const planWith = (diskFreeGb: number) => ({
    pc: { ramGb: 16, ramFreeGb: 8, diskFreeGb },
    downloadBytes: 50 * GIB,
    download: {
      totalBytes: 50 * GIB,
      byStage: [
        { stage: "chat", bytes: 5 * GIB },
        { stage: "core", bytes: 40 * GIB },
        { stage: "recall", bytes: 5 * GIB },
      ],
    },
  });

  // The app-only Core job (`prefetchCore`) is what the gate decides about; setup prints no Core line any more.
  const coreLinesOf = (plan: ReturnType<typeof planWith>, dir: string) =>
    prefetch
      .coreJobs(
        {
          ramGb: plan.pc.ramGb,
          ramFreeGb: plan.pc.ramFreeGb,
          diskFreeGb: plan.pc.diskFreeGb,
        },
        { root: dir, env: {}, requiredBytes: prefetch.requiredBytesOf(plan) },
      )
      .lines.join("\n");

  it("counts the required items only: Core and recall inside the total are not charged twice", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-gate-"));
    try {
      expect(prefetch.requiredBytesOf(planWith(100))).toBe(5 * GIB);
      // 100 GB free after 5 GB of required items leaves room for Core; charged the whole 50 GB it would not
      const roomy = coreLinesOf(planWith(100), dir);
      expect(roomy).not.toMatch(/not enough free disk space/);
      const tight = coreLinesOf(planWith(12), dir);
      expect(tight).toMatch(/not enough free disk space for FRIDAY Core \(6\.6 GB left after/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the plan table and the closing steps read the plan's one total", () => {
    const text = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(text).toMatch(
      /"Download now",\s*gbOf\(planTotalBytes\(p, \{ phases: opts\.phases \}\)\)/,
    );
    expect(text).toMatch(/env\.FRIDAY_PLAN_BYTES = String\(planTotalBytes\(plan\)\)/);
    expect(text).not.toMatch(/requiredBytes: requiredBytesOf\(plan\)/); // no setup caller feeds the Core gate
  });
});

/**
 * The bytes of the run tally (scripts/verified-stamp.cjs `tally`, read by the closing "Downloaded this run" line): every
 * row that downloaded something carries `bytes`, a kept or skipped row carries none, and the sum stays inside the plan.
 */
describe("the run tally counts the bytes that arrived", () => {
  const stamp = require_(path.join(root, "scripts/verified-stamp.cjs"));
  const plan = require_(path.join(root, "electron/setup-plan.cjs"));
  const dirs: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-tally-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** The owner's PC: 15.8 GB RAM, a 6 GB NVIDIA card, driver 610.88, online. */
  const owner = () => ({
    vramGb: 6,
    vramFreeGb: 5.2,
    ramGb: 15.8,
    ramFreeGb: 5.8,
    diskFreeGb: 200,
    gpuVendor: "nvidia",
    gpuName: "Test NVIDIA card",
    gpus: [
      {
        vendor: "nvidia",
        name: "Test NVIDIA card",
        vramGb: 6,
        vramCapped: false,
        driver: "610.88",
        integrated: false,
        computeCap: 7.5,
      },
    ],
    cudaReady: true,
    driverVersion: "610.88",
    cpuClass: "mid",
    cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
    vulkan: false,
    cuda: { driverCuda: "13.5", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    network: { online: true, metered: false },
    power: { batteryPresent: false, onAc: true },
    health: { level: "ok", reasons: [] },
  });
  const planOf = (held: string[]) =>
    plan.buildSetupPlan(owner(), {
      root: "/fake/FRIDAY",
      exists: () => false,
      statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
      installedModels: held,
      llamaPin: {
        kind: "pinned",
        version: "12230",
        tag: "b12230",
        assets: [
          {
            name: "llama-b12230-bin-win-cpu-x64.zip",
            url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
            bytes: 24898046,
            sha256: "a".repeat(64),
          },
        ],
      },
    });

  type Row = { id: string; ok: boolean; downloaded?: boolean; bytes?: number };
  const arrived = (rows: Row[]) =>
    rows.reduce((sum, row) => sum + (row.ok && row.downloaded ? Number(row.bytes) || 0 : 0), 0);

  it("an owner-PC run: chat pulls, voice jobs and Core add up to the rows, inside the plan stages", async () => {
    const dir = temp();
    const HELD = "qwen3.5:0.8b"; // already in Ollama: it stays the model that speaks and counts nothing
    const p = planOf([HELD]);
    expect(p.chat.fastModel.tag).toBe(HELD);
    expect(p.chat.bestModel.tag).not.toBe(HELD);
    // `sizeGb` is decimal GB, the unit the plan's chat stage is counted in
    const size: Record<string, number> = {
      [p.chat.bestModel.tag]: Math.round(p.chat.bestModel.sizeGb * 1e9),
    };
    const stage = (name: string) =>
      (p.download.byStage as { stage: string; bytes: number }[]).find((s) => s.stage === name)
        ?.bytes ?? -1;

    const rows: Row[] = await prefetch.prefetch(dir, {
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_GPU_FINGERPRINT: "test-gpu",
      },
      platform: "win32",
      totalGb: 15.8,
      policyRoot: dir,
      log: () => {},
      stamps: { now: Date.UTC(2026, 10, 29) },
      latest: async () => null,
      probe: {
        totalRamGb: 15.8,
        freeRamGb: 5.8,
        cpuThreads: 8,
        gpu: { name: "x", vramGb: 6, source: "test", cudaRuntimeReady: true },
      },
      facts: owner(),
      installedModels: [{ name: HELD, size: 1 }],
      core: false,
      // a real downloader reports the verified bytes of the job: the pinned size, or 40 MB for a file set
      download: async (job: { sources: { bytes?: number }[] }) => ({
        ok: true,
        source: "test",
        bytes: job.sources[0]?.bytes || 40 * 1024 ** 2,
      }),
      ollama: {
        find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
        fetch: async () => ({ ok: true, json: async () => ({ models: [{ name: HELD }] }) }),
        // Ollama reports the layers of the pull; the downloader keeps the total
        pull: async (tag: string, o: { onEvent: (e: unknown) => void }) => {
          o.onEvent({ bytesTotal: size[tag] ?? 0 });
          return { ok: true };
        },
        signed: async () => ({ ok: true }),
        runInstaller: async () => ({ ok: true }),
        startOllama: () => {},
        waitMs: 1,
        answers: async () => ({ ok: true }),
      },
    });

    // the pull carries what Ollama reported, the held model carries nothing
    const chat = rows.filter((row) => row.id in size);
    expect(chat).toHaveLength(1);
    for (const row of chat) expect(row.bytes).toBe(size[row.id]);
    expect(rows.find((row) => row.id === HELD)?.bytes ?? 0).toBe(0);
    // every row that downloaded a voice file reports its bytes
    const voice = rows.filter(
      (row) => row.ok && row.downloaded && !(row.id in size) && row.id !== HELD,
    );
    expect(voice.length).toBeGreaterThan(3);
    for (const row of voice) expect(row.bytes, row.id).toBeGreaterThan(0);

    // Core: a file fetched, a file already there and bge-m3 through Ollama
    const body = "core-weights";
    const keep = path.join(dir, "models", "friday-core", "kept.gguf");
    mkdirSync(path.dirname(keep), { recursive: true });
    writeFileSync(keep, body);
    const asset = (name: string, dest: string) => ({
      dest,
      disk: name,
      bytes: Buffer.byteLength(body),
      sha256: createHash("sha256").update(body).digest("hex"),
      sources: [{ id: "upstream", kind: "upstream", urls: ["https://example.invalid/" + name] }],
    });
    const core: Row[] = await prefetch.runCoreJobs(
      dir,
      {
        partBytes: 1_900_000_000,
        jobs: [
          {
            id: "friday-core-main",
            kind: "core",
            assets: [asset("main.gguf", path.join(dir, "models", "friday-core", "main.gguf"))],
          },
          { id: "friday-core-kept", kind: "core", assets: [asset("kept.gguf", keep)] },
          { id: "bge-m3", kind: "ollama", tag: "bge-m3", assets: [] },
        ],
      },
      {
        log: () => {},
        net: {
          headInfo: async () => ({ ok: true }),
          downloadUrl: async (_url: string, dest: string) => writeFileSync(dest, body),
        },
        ollama: {
          up: async () => [],
          pull: async () => ({ ok: true, bytes: 1_200_000_000 }),
        },
      },
    );
    expect(core.map((row) => [row.id, row.downloaded, row.bytes ?? 0])).toEqual([
      ["friday-core-main", true, Buffer.byteLength(body)],
      ["friday-core-kept", false, 0],
      ["bge-m3", true, 1_200_000_000],
    ]);

    // the tally of every phase is the sum of its rows, and the whole is the sum of the downloaded rows
    const tally = stamp.readTally({ root: dir }) as Record<string, { counts: { bytes: number } }>;
    const ran = Object.values(tally).reduce((sum, entry) => sum + entry.counts.bytes, 0);
    expect(ran).toBe(arrived(rows));
    expect(ran).toBeGreaterThan(0);
    expect(tally["ollama-models"]?.counts.bytes).toBe(arrived(chat));
    // inside the plan: the chat pulls are exactly its chat stage minus the held voice twin (not planned here), the voice
    // files stay under its voice stage, and the whole run stays under the one total
    expect(arrived(chat)).toBe(stage("chat"));
    expect(arrived(voice)).toBeLessThanOrEqual(stage("voice"));
    expect(ran).toBeLessThanOrEqual(p.download.totalBytes);
    // Core rows add their own bytes on top of that and settle the same way
    const settled = prefetch.phaseStamps(dir, {
      stamps: { now: Date.UTC(2026, 10, 29) },
      presence: async () => ({ ok: true, count: 1 }),
    });
    settled.settle("local-models", core);
    expect(stamp.readTally({ root: dir })["local-models"].counts).toMatchObject({
      installed: 2,
      kept: 1,
      bytes: arrived(core),
    });
  });

  it("an Ollama update that downloaded its installer is a row with those bytes", async () => {
    const dir = temp();
    const newest = {
      tag: "v9.9.9",
      url: "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
      sha256: "a".repeat(64),
      bytes: 1_600_000_000,
    };
    const rows: Row[] = await prefetch.prefetch(dir, {
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        FRIDAY_AUTO_INSTALL: "1",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "1",
        FRIDAY_OLLAMA_UPDATE_NEWEST: "1",
      },
      platform: "win32",
      totalGb: 16,
      policyRoot: dir,
      log: () => {},
      phases: ["engines"],
      latest: async () => newest,
      core: false,
      download: async () => ({ ok: true, source: "test", bytes: 1_600_000_123 }),
      ollama: {
        find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        signed: async () => ({ ok: true }),
        runInstaller: async () => ({ ok: true }),
        startOllama: () => {},
        waitMs: 1,
        waitTries: 1,
      },
    });
    expect(rows.find((row) => row.id === "ollama-update")).toMatchObject({
      ok: true,
      downloaded: true,
      bytes: 1_600_000_123,
    });
  });

  it("the llama.cpp zips the installer fetches itself are counted, a zip already there is not", async () => {
    const python = process.env["FRIDAY_PYTHON"] || "python3";
    const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
    const tag = "b1";
    const zipName = `llama-${tag}-bin-win-cpu-x64.zip`;
    const made = temp();
    const file = path.join(made, "z.zip");
    execFileSync(python, [
      "-I",
      "-c",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(sys.argv[2],'cpu')\nz.close()",
      file,
      server,
    ]);
    const body = readFileSync(file);
    const pin = {
      kind: "pinned",
      version: "1",
      tag,
      assets: [
        {
          name: zipName,
          url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${zipName}`,
          bytes: body.length,
          sha256: createHash("sha256").update(body).digest("hex"),
        },
      ],
    };
    const run = async (dir: string) => {
      let fetched = 0;
      const out = await prefetch.installLlamaEngine(dir, {
        facts: undefined,
        fetchModel: async (job: { dir: string; modelId: string }) => {
          fetched += 1;
          const target = path.join(job.dir, job.modelId, zipName);
          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, body);
          return { ok: true, path: target, bytes: body.length };
        },
        log: () => {},
        env: { FRIDAY_PYTHON: python },
        board: false,
        llama: { pin, health: async () => ({ ok: true }) },
      });
      return { out, fetched };
    };
    const dir = temp();
    const first = await run(dir);
    expect(first.out).toMatchObject({ ok: true });
    expect(first.fetched).toBe(1);
    expect(first.out.bytes).toBe(body.length);
    // the zip is on disk now: nothing is fetched and nothing is counted
    const again = await run(dir);
    expect(again.fetched).toBe(0);
    expect(again.out.bytes).toBe(0);
  });

  it("the plan record keeps the download total and its stages for the closing steps", async () => {
    const dir = temp();
    const p = planOf([]);
    const record = prefetch.writePlanRecord(dir, p, { now: "2026-01-02T03:04:05.000Z" });
    const onDisk = JSON.parse(readFileSync(path.join(dir, "runtime", "setup-plan.json"), "utf8"));
    expect(p.download.totalBytes).toBeGreaterThan(0);
    expect(onDisk.download.totalBytes).toBe(p.download.totalBytes);
    // every stage with its bytes, and a stage two steps share (voice) with its bytes per step
    expect(onDisk.download.byStage).toEqual(
      p.download.byStage.map(
        (s: { stage: string; bytes: number; phases?: Record<string, number> }) => ({
          stage: s.stage,
          bytes: s.bytes,
          ...(s.phases ? { phases: s.phases } : {}),
        }),
      ),
    );
    const voiceStage = onDisk.download.byStage.find((s: { stage: string }) => s.stage === "voice");
    if (voiceStage?.bytes > 0)
      expect(
        Number(voiceStage.phases["voice-packs"]) + Number(voiceStage.phases["voice-models"]),
      ).toBe(voiceStage.bytes);
    expect(record.download.totalBytes).toBe(p.download.totalBytes);
    // a quiet-plan run keeps the record, and renews one written without the total
    const quiet = (extra: Record<string, unknown> = {}) =>
      prefetch.prefetch(dir, {
        env: { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_MOONSHINE: "0", FRIDAY_QUIET_PLAN: "1" },
        platform: "linux",
        totalGb: 16,
        policyRoot: dir,
        log: () => {},
        quietPlan: true,
        phases: new Set(["weights"]),
        download: async () => ({ ok: true }),
        thisPc: { plan: p, voicePlan: null, facts: {} },
        ...extra,
      });
    await quiet();
    const read = () =>
      JSON.parse(readFileSync(path.join(dir, "runtime", "setup-plan.json"), "utf8"));
    expect(read().download.totalBytes).toBe(p.download.totalBytes);
    const { download: _gone, ...old } = read();
    writeFileSync(path.join(dir, "runtime", "setup-plan.json"), JSON.stringify(old));
    await quiet();
    expect(read().download.totalBytes).toBe(p.download.totalBytes);
  });

  it("the Core Ollama pull reports the layer total Ollama sent", async () => {
    const layer = (digest: string, total: number, completed: number) =>
      JSON.stringify({ status: `pulling ${digest}`, digest, total, completed }) + "\n";
    const body = [
      layer("a", 1000, 400),
      layer("a", 1000, 1000),
      layer("b", 200, 200),
      JSON.stringify({ status: "success" }) + "\n",
    ].join("");
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      body: new Response(body).body,
    }));
    const out = await prefetch.coreOllama().pull("bge-m3");
    expect(out).toMatchObject({ ok: true, bytes: 1200 });
  });
});

describe("the Core Ollama start is shared by overlapping callers", () => {
  it("two concurrent up() calls spawn the server once and share one wait", async () => {
    let spawned = 0;
    let waits = 0;
    const engine = prefetch.coreOllama({
      fetchImpl: async () => {
        throw new Error("down");
      },
      find: () => ({ exe: "C:\\Ollama\\ollama.exe" }),
      start: () => {
        spawned += 1;
      },
      wait: async () => {
        waits += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return new Set(["bge-m3"]);
      },
    });
    const [a, b] = await Promise.all([engine.up(), engine.up()]);
    expect(spawned).toBe(1);
    expect(waits).toBe(1);
    expect(a).toBe(b);
    // The share ends with the start: a later call that finds it down starts it again.
    await engine.up();
    expect(spawned).toBe(2);
  });

  it("an installed server that already answers is never started", async () => {
    let spawned = 0;
    const engine = prefetch.coreOllama({
      fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "a" }] }) }),
      find: () => ({ exe: "x" }),
      start: () => {
        spawned += 1;
      },
    });
    expect([...(await engine.up())]).toEqual(["a"]);
    expect(spawned).toBe(0);
  });
});

describe("startOllama opens no console window", () => {
  type Call = { cmd: string; args: string[]; opts: Record<string, unknown> };
  const run = (exe: string, platform: string, exists: boolean) => {
    const calls: Call[] = [];
    prefetch.startOllama(exe, {
      platform,
      exists: () => exists,
      env: { FRIDAY_ROOT: path.join(tmpdir(), "friday-no-root"), PATH: "x" },
      spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
        calls.push({ cmd, args, opts });
        return { on: () => undefined, unref: () => undefined };
      },
    });
    return calls;
  };

  it("Windows starts an installed server through a hidden cmd.exe start /B", () => {
    const [call] = run("C:\\Users\\a\\AppData\\Local\\Programs\\Ollama\\ollama.exe", "win32", true);
    expect(call?.cmd).toMatch(/cmd(\.exe)?$/i);
    expect(call?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(call?.args.join(" ")).toMatch(/start "" \/B .*ollama\.exe" serve/);
    expect(call?.opts).toMatchObject({ windowsHide: true, detached: false, stdio: "ignore" });
    expect(call?.opts["env"]).toBeTruthy();
  });

  it("a path the hidden form cannot carry (or a bare name) keeps the detached start", () => {
    const bare = run("ollama", "win32", false);
    expect(bare[0]?.cmd).toBe("ollama");
    expect(bare[0]?.args).toEqual(["serve"]);
    expect(bare[0]?.opts).toMatchObject({ detached: true, windowsHide: true });
    const risky = run("C:\\a&b\\ollama.exe", "win32", true);
    expect(risky[0]?.cmd).toBe("C:\\a&b\\ollama.exe");
    expect(risky[0]?.opts).toMatchObject({ detached: true, windowsHide: true });
  });

  it("other systems keep the detached start", () => {
    const [call] = run("/usr/bin/ollama", "linux", true);
    expect(call).toMatchObject({ cmd: "/usr/bin/ollama", args: ["serve"] });
    expect(call?.opts).toMatchObject({ detached: true, windowsHide: true });
  });
});

describe("detectOllama reads the real version of an installed Ollama", () => {
  const down = async () => ({ ok: false, json: async () => ({}) });
  it("asks the program itself when the library knows no version yet", async () => {
    const got = await prefetch.detectOllama({
      fetchImpl: down,
      find: () => ({ exe: "C:\\Ollama\\ollama.exe", version: null }),
      readVersion: async (exe: string) => (exe.endsWith("ollama.exe") ? "0.40.16" : null),
    });
    expect(got).toMatchObject({ installed: true, running: false, version: "0.40.16" });
  });

  it("falls back to /api/version of the running server when the program says nothing", async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return url.endsWith("/api/version")
        ? { ok: true, json: async () => ({ version: "0.40.17" }) }
        : { ok: true, json: async () => ({ models: [] }) };
    };
    const got = await prefetch.detectOllama({
      fetchImpl,
      find: () => ({ exe: "C:\\Ollama\\ollama.exe", version: null }),
      readVersion: async () => null,
    });
    expect(got.version).toBe("0.40.17");
    expect(urls.some((url) => url.endsWith("/api/version"))).toBe(true);
  });

  it("keeps a version the finder already has and reads nothing more", async () => {
    let asked = 0;
    const got = await prefetch.detectOllama({
      fetchImpl: down,
      find: () => ({ exe: "x", version: "0.9.0" }),
      readVersion: async () => (asked++, "0.1.0"),
    });
    expect(got.version).toBe("0.9.0");
    expect(asked).toBe(0);
  });
});

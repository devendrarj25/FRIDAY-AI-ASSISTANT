/**
 * Setup downloads: more than one road to the same bytes, the plan (not a list) deciding the extras, and a copy that is
 * already on disk and verified is used before anything is fetched. No network: the downloader, the release lookup and
 * Python are stand-ins.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { fakeCommit, fakeSha, seedResolved } from "./helpers/resolved-fixture";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(root, "scripts/prefetch-models.cjs"));
const weights = req(path.join(root, "electron/voice-weights.cjs"));
const pins = req(path.join(root, "electron/voice-pins.cjs"));
const safety = req(path.join(root, "electron/download-safety.cjs"));
const download = req(path.join(root, "electron/model-download.cjs"));
const hosts = JSON.parse(readFileSync(path.join(root, "config/download-hosts.json"), "utf8")) as {
  optInHosts: string[];
};
const runners = JSON.parse(readFileSync(path.join(root, "config/local-runners.json"), "utf8")) as {
  runners: Array<{ id: string; release?: Record<string, unknown> }>;
};

type Source = { kind: string; url?: string; repo?: string; sha256?: string; bytes?: number };
type Job = {
  id: string;
  kind: string;
  ready: string;
  optional?: boolean;
  skipReason?: string;
  job: { sources: Source[] };
};

const quiet = {
  CI: "",
  GITHUB_ACTIONS: "",
  FRIDAY_SETUP_UPDATE: "0",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_LLAMACPP: "0",
  FRIDAY_PREFETCH: "1",
};
const plan = (env: Record<string, string> = {}, have: Record<string, unknown> = {}) =>
  prefetch.prefetchPlan("C:/friday", { ...quiet, ...env }, "win32", have) as Job[];
const find = (jobs: Job[], id: string) => jobs.find((row) => row.id === id) as Job;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A sparse file of exactly `bytes`: "already there" compares sizes, so the size is real and nothing is written to disk. */
function sparse(target: string, bytes: number): void {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, "");
  truncateSync(target, bytes);
}

// The pins keep the choice and a size hint; the commit, digest and exact size of every file are the resolver's record.
let seeded: ReturnType<typeof seedResolved>;
beforeAll(() => {
  seeded = seedResolved();
});
afterAll(() => seeded.restore());

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop() as string, { recursive: true, force: true });
  delete process.env["FRIDAY_HF_MIRROR"];
});
const facts = {
  vramGb: null,
  vramFreeGb: null,
  ramGb: 16,
  ramFreeGb: 10,
  diskFreeGb: 200,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
};

const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-sources-"));
  temps.push(dir);
  return dir;
};

describe("a pinned helper gets the opt-in mirror as a last source, only when the owner allows it", () => {
  it("adds nothing without FRIDAY_HF_MIRROR=1", () => {
    const jobs = plan();
    // Hugging Face first, then the ModelScope road with the same SHA-256.
    expect(find(jobs, "smart-turn").job.sources).toHaveLength(2);
    expect(find(jobs, "silero-vad").job.sources).toHaveLength(2);
  });

  // A helper's Hugging Face road is the newest-commit url plus the resolver id: the commit and the digest are known only
  // once the resolver has answered (settleHelperSources at download time), so the mirror road is built from that record.
  const COMMIT = "c".repeat(40);
  const settledHf = (repo: string, file: string) => ({
    kind: "url",
    url: `https://huggingface.co/${repo}/resolve/${COMMIT}/${file}`,
    sha256: fakeSha(`hf:${repo}:${file}`),
    bytes: 8679182,
    label: "Hugging Face (resolved commit)",
  });

  /** A stand-in for the official source: the model tree answers with `lfs.oid`, `hosts` serve the bytes at the commit. */
  const SILERO = { repo: "istupakov/silero-vad-onnx", file: "silero_vad.onnx" };
  const ONNX = Buffer.from("silero-onnx-bytes-0123456789");
  const net = (
    opts: { hf?: Buffer | null; mirror?: Buffer | null; lfs?: boolean },
    seen: string[],
  ) =>
    (async (url: string) => {
      seen.push(url);
      const reply = (status: number, text: string, bytes?: Buffer) => ({
        ok: status >= 200 && status < 300,
        status,
        url,
        headers: { get: () => null },
        text: async () => text,
        arrayBuffer: async () => {
          const b = bytes ?? Buffer.from(text);
          return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        },
      });
      if (url === `https://huggingface.co/api/models/${SILERO.repo}?blobs=true`)
        return reply(
          200,
          JSON.stringify({
            sha: COMMIT,
            siblings: [
              {
                rfilename: SILERO.file,
                size: ONNX.length,
                ...(opts.lfs === false
                  ? {}
                  : { lfs: { sha256: sha(ONNX.toString()), size: ONNX.length } }),
              },
            ],
          }),
        );
      const road = new RegExp(
        `^https://(huggingface\\.co|hf-mirror\\.com)/${SILERO.repo}/resolve/${COMMIT}/${SILERO.file}$`,
      ).exec(url);
      const body = road ? (road[1] === "hf-mirror.com" ? opts.mirror : opts.hf) : null;
      return body ? reply(200, "", body) : reply(503, "");
    }) as unknown as typeof fetch;
  const helperJob = () =>
    weights.pinnedJobs().find((row: { id: string }) => row.id === "silero-vad") as {
      sources: Array<Source & { resolveId?: string }>;
    };

  it("the plan of a helper names the newest-commit url and its resolver id: the plan itself holds no immutable url to mirror", () => {
    const off = plan();
    const on = plan({ FRIDAY_HF_MIRROR: "1" });
    for (const id of ["smart-turn", "silero-vad"]) {
      const sources = find(on, id).job.sources as Array<Source & { resolveId?: string }>;
      expect(sources).toEqual(find(off, id).job.sources);
      expect(sources[0]?.url).toMatch(/\/resolve\/main\//);
      expect(sources[0]?.resolveId).toBe(id);
      expect(sources.some((source) => /hf-mirror\.com/.test(String(source.url)))).toBe(false);
    }
  });

  it("once the resolver has answered, FRIDAY_HF_MIRROR=1 adds a last mirror road at the resolved commit with the official digest and size", async () => {
    const root = temp();
    const seen: string[] = [];
    const fetchImpl = net({}, seen);
    const off = await weights.settleHelperSources(helperJob().sources, { root, fetchImpl });
    expect(off.sources.some((source: Source) => /hf-mirror\.com/.test(String(source.url)))).toBe(
      false,
    );
    const on = await weights.settleHelperSources(helperJob().sources, {
      root,
      fetchImpl,
      mirror: true,
    });
    const mirror = on.sources[on.sources.length - 1] as Source & { resolveId?: string };
    expect(mirror.url).toBe(
      `https://hf-mirror.com/${SILERO.repo}/resolve/${COMMIT}/${SILERO.file}`,
    );
    expect(mirror.sha256).toBeUndefined();
    expect(mirror.resolveId).toBe("silero-vad");
    expect(
      (mirror as { record?: { url?: string; sha256?: string; size?: number } }).record,
    ).toMatchObject({
      url: mirror.url,
      sha256: sha(ONNX.toString()),
      size: ONNX.length,
    });
    // The official sources keep their order and are untouched by the mirror.
    expect(on.sources.slice(0, off.sources.length)).toEqual(off.sources);
    // The switch in the process environment is read too, and "0" or nothing adds no road.
    process.env["FRIDAY_HF_MIRROR"] = "1";
    const viaEnv = await weights.settleHelperSources(helperJob().sources, { root, fetchImpl });
    expect(viaEnv.sources).toHaveLength(on.sources.length);
    process.env["FRIDAY_HF_MIRROR"] = "0";
    const zero = await weights.settleHelperSources(helperJob().sources, { root, fetchImpl });
    expect(zero.sources).toHaveLength(off.sources.length);
  });

  it("no mirror road without an official digest to hold its bytes to", async () => {
    const root = temp();
    const got = await weights.settleHelperSources(helperJob().sources, {
      root,
      fetchImpl: net({ lfs: false }, []),
      mirror: true,
    });
    expect(got.sources.some((source: Source) => /hf-mirror\.com/.test(String(source.url)))).toBe(
      false,
    );
  });

  it("when Hugging Face does not serve the file, the mirror's bytes are checked against the official digest and land only when equal", async () => {
    process.env["FRIDAY_HF_MIRROR"] = "1";
    const good = temp();
    const seen: string[] = [];
    const ok = await download.downloadModel(
      {
        modelId: "silero-vad",
        dir: path.join(good, "models"),
        sources: helperJob().sources,
        persist: false,
      },
      () => {},
      undefined,
      { pinFetch: net({ mirror: ONNX }, seen), pinRoot: good, localBundles: [] },
    );
    expect(ok["ok"]).toBe(true);
    expect(readFileSync(path.join(good, "models", "silero-vad", SILERO.file)).equals(ONNX)).toBe(
      true,
    );
    expect(seen).toContain(`https://hf-mirror.com/${SILERO.repo}/resolve/${COMMIT}/${SILERO.file}`);
    expect(seen.some((url) => url.includes("/resolve/main/"))).toBe(false);

    const bad = temp();
    const tampered = Buffer.from("tampered-onnx-bytes-0123456");
    const refused = await download.downloadModel(
      {
        modelId: "silero-vad",
        dir: path.join(bad, "models"),
        sources: helperJob().sources,
        persist: false,
      },
      () => {},
      undefined,
      { pinFetch: net({ mirror: tampered }, []), pinRoot: bad, localBundles: [] },
    );
    expect(refused["ok"]).toBe(false);
    expect(existsSync(path.join(bad, "models", "silero-vad", SILERO.file))).toBe(false);
  });

  it("a helper whose host did not answer is retried once through the mirror, at the resolved commit, with the official digest and size", async () => {
    const root = temp();
    const calls: Array<{ urls: string[]; sha256: string[]; bytes: number[]; family: string }> = [];
    const row = { id: "silero-vad", job: { modelId: "silero-vad", sources: helperJob().sources } };
    const first = { ok: false, error: "getaddrinfo ENOTFOUND huggingface.co" };
    const settleOnly = weights.settleHelperSources;
    weights.settleHelperSources = (sources: Source[], opts: Record<string, unknown>) =>
      settleOnly(sources, { ...opts, root, fetchImpl: net({}, []) });
    try {
      const out = await prefetch.retryViaMirror(row, first, {
        env: {},
        say: () => {},
        fetchModel: async (job: { sources: Source[] }) => {
          calls.push({
            urls: job.sources.map((source) => String(source.url)),
            sha256: job.sources.map((source) => String(source.sha256)),
            bytes: job.sources.map((source) => Number(source.bytes)),
            family: safety.familyFor("hf-mirror.com"),
          });
          return { ok: true };
        },
      });
      expect(out).toMatchObject({ ok: true });
    } finally {
      weights.settleHelperSources = settleOnly;
    }
    expect(calls).toEqual([
      {
        urls: [`https://hf-mirror.com/${SILERO.repo}/resolve/${COMMIT}/${SILERO.file}`],
        sha256: [sha(ONNX.toString())],
        bytes: [ONNX.length],
        family: "opt-in",
      },
    ]);
    // The resolver cannot answer: nothing is mirrored on trust, the first result stands.
    weights.settleHelperSources = async (sources: Source[]) => ({ sources, records: {} });
    try {
      const never = async () => {
        throw new Error("must not be called");
      };
      expect(await prefetch.retryViaMirror(row, first, { env: {}, fetchModel: never })).toBe(first);
    } finally {
      weights.settleHelperSources = settleOnly;
    }
  });

  it("with FRIDAY_HF_MIRROR=1 a Hugging Face url at a resolved commit gets the same file on the mirror, same revision, same SHA-256", () => {
    const first = settledHf("pipecat-ai/smart-turn-v3", "smart-turn-v3.2-cpu.onnx");
    const github = {
      kind: "url",
      url: "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/embedding_model.onnx",
      sha256: "a".repeat(64),
      bytes: 5,
    };
    const after = weights.withOptInMirrors([first, github], { FRIDAY_HF_MIRROR: "1" }) as Source[];
    // The official sources keep their order; the mirror comes after them.
    expect(after.slice(0, 2)).toEqual([first, github]);
    const mirrors = after.slice(2);
    // A GitHub release url has no mirror host: exactly one extra source.
    expect(mirrors).toHaveLength(1);
    const mirror = mirrors[0] as Source;
    expect(mirror.url).toBe((first.url as string).replace("huggingface.co", "hf-mirror.com"));
    expect(mirror.url).toMatch(new RegExp(`/resolve/${COMMIT}/`));
    expect(mirror.sha256).toBe(first.sha256);
    expect(mirror.bytes).toBe(first.bytes);
    // Without the switch nothing is added.
    expect(weights.withOptInMirrors([first, github], {})).toEqual([first, github]);
  });

  it("the mirror host is the opt-in host of config/download-hosts.json, and every planned url passes the allowlist", () => {
    expect(hosts.optInHosts).toContain(weights.HF_MIRROR_HOST);
    process.env["FRIDAY_HF_MIRROR"] = "1";
    const mirrored = weights.withOptInMirrors(
      [settledHf("pipecat-ai/smart-turn-v3", "smart-turn-v3.2-cpu.onnx")],
      { FRIDAY_HF_MIRROR: "1" },
    ) as Source[];
    const urls = [
      ...plan({ FRIDAY_HF_MIRROR: "1" }).flatMap((row) =>
        row.job.sources.map((source) => source.url).filter(Boolean),
      ),
      ...mirrored.map((source) => source.url),
    ] as string[];
    expect(urls.some((url) => url.includes("hf-mirror.com"))).toBe(true);
    for (const url of urls) expect(() => safety.assertAllowedUrl(url), url).not.toThrow();
    // Without the setting the downloader refuses that host, so it is never planned.
    delete process.env["FRIDAY_HF_MIRROR"];
    expect(() => safety.assertAllowedUrl("https://hf-mirror.com/a/b/resolve/c/d")).toThrow();
  });

  it("withOptInMirrors leaves a non-Hugging-Face url, a branch url and an off switch alone", () => {
    const source = { kind: "url", url: "https://example.org/a.onnx", sha256: "a".repeat(64) };
    const branch = {
      kind: "url",
      url: "https://huggingface.co/x/y/resolve/main/a.onnx",
      sha256: "a".repeat(64),
    };
    const on = { FRIDAY_HF_MIRROR: "1" };
    expect(weights.withOptInMirrors([source, branch], on)).toEqual([source, branch]);
    expect(weights.withOptInMirrors([source], {})).toEqual([source]);
    expect(weights.withOptInMirrors([source], { FRIDAY_HF_MIRROR: "0" })).toEqual([source]);
  });
});

describe("the neural voice has a second official repository with the same bytes", () => {
  const MAIN = "Supertone/supertonic-3";
  const ARCHIVE = "supertone-oss-archive/supertonic-3";

  it("plans both repositories, the publisher's own first", () => {
    const tts = find(plan(), "supertonic-3");
    expect(tts.job.sources.map((source) => source.repo)).toEqual([MAIN, ARCHIVE]);
    expect(tts.job.sources.every((source) => source.kind === "hf-repo")).toBe(true);
  });

  it("the archive repository carries the very same file table at its own immutable revision", () => {
    const main = pins.pinForRepo(MAIN);
    const archive = pins.pinForRepo(ARCHIVE);
    // Its own commit comes from the resolver's record of the archive repository, not from the publisher's.
    expect(archive.revision).toBe(fakeCommit(ARCHIVE));
    expect(archive.revision).not.toBe(main.revision);
    expect(archive.files).toEqual(main.files);
    expect(Object.keys(archive.files).length).toBeGreaterThanOrEqual(17);
    // It is a second source of one model, not a second model: no new pinned repository, no new registry row.
    expect(pins.pinnedRepos()).not.toContain(ARCHIVE);
    expect(pins.manifestFor(ARCHIVE)?.repo ?? MAIN).toBe(MAIN);
  });

  it("a folder fetched from the archive is certified as the one model, so the pinned revision never swaps it out", () => {
    const dir = temp();
    const archive = pins.pinForRepo(ARCHIVE);
    pins.writeMarker(dir, ARCHIVE, archive);
    const marker = pins.readMarker(dir);
    expect(marker.repo).toBe(MAIN);
    expect(marker.revision).toBe(pins.pinForRepo(MAIN).revision);
    // The next run reads the publisher's pin, or the archive pin again: neither moves the folder aside.
    for (const repo of [MAIN, ARCHIVE]) {
      const swap = pins.beginRevisionSwap(dir, repo, pins.pinForRepo(repo));
      expect(swap.swapped, repo).toBe(false);
    }
  });
});

describe("Ollama's installer: the moving site url is used only with a digest that belongs to it", () => {
  // The runner table names no release any more: the installer is the resolver's stored answer for Ollama (the newest
  // official release with its own digest), handed to the plan as `have.pins.ollama`.
  const pin = {
    ok: true,
    tag: "v0.9.0",
    url: "https://github.com/ollama/ollama/releases/download/v0.9.0/OllamaSetup.exe",
    sha256: "a".repeat(64),
    size: 1_000_000,
    assetName: "OllamaSetup.exe",
  };
  const live = {
    tag: "v99.0.0",
    url: "https://github.com/ollama/ollama/releases/download/v99.0.0/OllamaSetup.exe",
    sha256: "b".repeat(64),
    bytes: 123,
    source: "live",
  };
  const planWithPin = () => find(plan({}, { pins: { ollama: pin } }), "ollama-setup");

  it("the runner table holds no release url, digest or size for Ollama: they come from the resolver", () => {
    const row = runners.runners.find((entry) => entry.id === "ollama")?.release as
      Record<string, unknown> | undefined;
    expect([row?.["url"], row?.["sha256"], row?.["bytes"]]).toEqual([null, null, null]);
  });

  it("plans the resolved release alone, because the site url is a moving file the record cannot vouch for", () => {
    const setup = planWithPin();
    expect(setup.job.sources.map((source) => source.url)).toEqual([pin.url]);
    expect(setup.job.sources[0]?.sha256).toBe(pin.sha256);
    expect(setup.job.sources[0]?.bytes).toBe(pin.size);
    // No resolved release (offline, nothing stored): no installer job and no invented address.
    expect(
      plan({}, { pins: { ollama: { ok: false } } }).some((row) => row.id === "ollama-setup"),
    ).toBe(false);
  });

  it("a newer official release goes first with its own digest, the site second, and the resolved one stays as the last resort", async () => {
    const setup = planWithPin();
    await prefetch.useLatestInstaller(setup, async () => live);
    const list = setup.job.sources;
    expect(list.map((source) => source.url)).toEqual([
      live.url,
      "https://ollama.com/download/OllamaSetup.exe",
      pin.url,
    ]);
    expect(list.map((source) => source.sha256)).toEqual([live.sha256, live.sha256, pin.sha256]);
    expect(list.map((source) => source.bytes)).toEqual([live.bytes, live.bytes, pin.size]);
  });

  it("an offline lookup, the same release or one without a digest keeps the resolved release alone", async () => {
    for (const answer of [
      { ...live, source: "pinned", url: pin.url, sha256: pin.sha256 },
      { ...live, sha256: "" },
      null,
    ]) {
      const setup = planWithPin();
      await prefetch.useLatestInstaller(setup, async () => answer);
      expect(setup.job.sources.map((source) => source.url)).toEqual([pin.url]);
    }
  });

  it("a verified copy of the pinned installer is reused even when a newer release changed the first digest", async () => {
    const dir = temp();
    const file = path.join(dir, "OllamaSetup.exe");
    writeFileSync(file, "pinned installer bytes");
    const row = {
      ready: file,
      kind: "installer",
      job: {
        sources: [
          { kind: "url", url: "x", sha256: sha("the newer one") },
          { kind: "url", url: "y", sha256: sha("the newer one") },
          { kind: "url", url: "z", sha256: sha("pinned installer bytes") },
        ],
      },
    };
    expect(prefetch.alreadyThere(row)).toBe(true);
    writeFileSync(file, "a half written or tampered file");
    expect(prefetch.alreadyThere(row)).toBe(false);
  });
});

describe("the neural voice already on disk is not fetched again", () => {
  it("counts as here when every pinned file is there even without the completion marker", () => {
    const dir = temp();
    const row = prefetch
      .prefetchPlan(dir, { ...quiet, FRIDAY_PREFETCH_TTS: "1" }, "linux")
      .find((job: Job) => job.id === "supertonic-3") as Job;
    expect(prefetch.alreadyThere(row)).toBe(false);
    const files = pins.pinForRepo("Supertone/supertonic-3").files as Record<
      string,
      { bytes: number }
    >;
    expect(Object.keys(files).length).toBeGreaterThan(0);
    for (const [name, file] of Object.entries(files)) {
      sparse(path.join(dir, "models", "supertonic-3", ...name.split("/")), file.bytes);
    }
    expect(prefetch.alreadyThere(row)).toBe(true);
    // One byte short of its pin is a cut download, not a copy: it is fetched again.
    const [first] = Object.entries(files);
    truncateSync(
      path.join(dir, "models", "supertonic-3", ...first![0].split("/")),
      first![1].bytes - 1,
    );
    expect(prefetch.alreadyThere(row)).toBe(false);
  });
});

const probe = (ramGb: number, freeGb: number, gpu = false) => ({
  totalRamGb: ramGb,
  freeRamGb: freeGb,
  cpuThreads: 8,
  gpu: gpu
    ? { name: "card", vramGb: 12, vramFreeGb: 11, cudaRuntimeReady: true, source: "test" }
    : { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
});

describe("a pinned folder on disk is judged by its pin, not by a branch that may have moved", () => {
  it("asks the repository listing only about folders that have no pin", async () => {
    const dir = temp();
    const basePin = pins.pinForRepo(weights.STT_REPOS["base"]) as {
      files: Record<string, { bytes: number }>;
    };
    for (const file of ["config.json", "model.bin"]) {
      sparse(path.join(dir, "cache", "stt", "base", file), basePin.files[file]!.bytes);
    }
    const asked: string[] = [];
    const lines: string[] = [];
    const fetched: string[] = [];
    await prefetch.prefetch(dir, {
      env: {
        ...quiet,
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
      },
      platform: "linux",
      log: (line: string) => lines.push(line),
      board: null,
      download: async (job: { modelId: string }) => {
        fetched.push(job.modelId);
        return { ok: true, bytes: 1 };
      },
      freshnessFetch: async (url: string) => {
        asked.push(url);
        return { ok: true, json: async () => [{ type: "file", path: "model.bin", size: 999 }] };
      },
    });
    expect(asked).toEqual([]);
    expect(fetched).not.toContain("base");
    expect(lines.join("\n")).toContain("stt-base size checked; not downloaded again");
  });
});

describe("the plan decides the extra speech sizes and English streaming speech", () => {
  const voicePlan = (p: ReturnType<typeof probe>, bavail = 500 * 1024 ** 2) =>
    weights.voiceInstallPlan("C:/friday", p, {
      exists: () => false,
      statfs: () => ({ bavail, bsize: 1024 }),
    });

  it("a mid PC keeps the lite size, and the sizes the plan did not choose are skipped with the plan's reason", () => {
    const voice = voicePlan(probe(16, 10));
    expect(voice.budget.sttSize).toBe("small");
    // The tiny English ear is not an extra here: parakeet is this PC's English final (one ear per job).
    expect(voice.extras.map((extra: { id: string }) => extra.id)).toEqual(["stt-tiny"]);
    const lowEnd = voicePlan({ ...probe(8, 4), cpuThreads: 4, cpuClass: "low" } as ReturnType<
      typeof probe
    >);
    expect(lowEnd.extras.map((extra: { id: string }) => extra.id)).toContain("moonshine-en");
    const jobs = plan({}, { plan: voice });
    expect(find(jobs, "stt-small").skipReason).toBeUndefined();
    // the lite spare is the plan's, but setup fetches only the Auto size unless the owner opts in
    expect(find(jobs, "stt-tiny")).toMatchObject({ optional: true, skippedByPlan: true });
    expect(find(jobs, "stt-tiny").skipReason).toMatch(/Auto picks on this PC is small/);
    const spares = plan({ FRIDAY_PREFETCH_STT_FALLBACKS: "1" }, { plan: voice });
    expect(find(spares, "stt-tiny").skipReason).toBeUndefined();
    expect(find(jobs, "stt-base").skipReason).toMatch(/not in this PC's voice plan/);
    expect(find(jobs, "stt-base").skipReason).toMatch(/small/);
  });

  it("a GPU PC keeps small as its CPU companion; base and medium are not fetched", () => {
    const voice = voicePlan(probe(32, 24, true));
    expect(voice.budget.sttSize).toBe("large-v3-turbo");
    // The live large-v3-turbo on the card is the English final: no tiny English ear beside it.
    expect(voice.extras.map((extra: { id: string }) => extra.id)).toEqual([
      "stt-tiny",
      "stt-small",
    ]);
    const jobs = plan({}, { plan: voice });
    expect(find(jobs, "stt-large-v3-turbo")?.skipReason).toBeUndefined();
    expect(find(jobs, "stt-small")).toMatchObject({ optional: true, skippedByPlan: true });
    expect(find(jobs, "stt-small").skipReason).toMatch(/Auto picks on this PC is large-v3-turbo/);
    const spares = plan({ FRIDAY_PREFETCH_STT_FALLBACKS: "1" }, { plan: voice });
    expect(find(spares, "stt-small").skipReason).toBeUndefined();
    for (const id of ["stt-base", "stt-medium"]) {
      expect(find(jobs, id).skipReason, id).toMatch(/not in this PC's voice plan/);
    }
  });

  it("an owner who asks for a size by name still gets it (FRIDAY_PREFETCH_STT_BIG=1 is explicit)", () => {
    const voice = voicePlan(probe(16, 10));
    const jobs = plan({ FRIDAY_PREFETCH_STT_BIG: "1" }, { plan: voice });
    expect(find(jobs, "stt-large-v3-turbo").skipReason).toBeUndefined();
  });

  it("a disk too full for the extras skips them with the disk reason, and the essentials stay", () => {
    const voice = voicePlan(probe(16, 10), 1);
    expect(voice.extras.map((extra: { state: string }) => extra.state)).toEqual(["skipped"]);
    const lowEnd = voicePlan(
      { ...probe(8, 4), cpuThreads: 4, cpuClass: "low" } as ReturnType<typeof probe>,
      1,
    );
    expect(lowEnd.extras.length).toBeGreaterThan(0);
    expect(lowEnd.extras.every((extra: { state: string }) => extra.state === "skipped")).toBe(true);
    const jobs = plan({}, { plan: voice });
    expect(find(jobs, "stt-tiny").skipReason).toBeTruthy();
    expect(find(jobs, "stt-small").skipReason).toBeUndefined();
  });

  it("setup fetches exactly the size Auto picks, for a low-RAM CPU PC, a 6 GB GPU and a 12 GB GPU", () => {
    const gpu = (vram: number) => {
      const p = probe(16, 12, true);
      p.gpu.vramGb = vram;
      p.gpu.vramFreeGb = vram - 1;
      return p;
    };
    const fixtures = [
      { name: "low RAM CPU", p: probe(4, 2) },
      { name: "6 GB GPU", p: gpu(6) },
      { name: "12 GB GPU", p: gpu(12) },
    ];
    for (const { name, p } of fixtures) {
      const voice = voicePlan(p);
      const auto = prefetch.autoSttSize(voice);
      expect(auto, name).toBe(weights.budgetForProbe(p).sttSize);
      const fetched = plan({}, { plan: voice })
        .filter((job) => job.kind === "stt" && !job.skipReason)
        .map((job) => job.id);
      expect(fetched, name).toEqual([`stt-${auto}`]);
    }
  });

  it("without a plan nothing is decided here: the lists stay as they were", () => {
    const jobs = plan();
    for (const id of ["stt-base", "stt-small", "stt-tiny"])
      expect(find(jobs, id).skipReason, id).toBeUndefined();
  });

  it("English streaming speech is fetched only when the plan keeps it, and a PC without it prints no line about it", async () => {
    const lines: string[] = [];
    let ran = 0;
    const run = async (keep: boolean) => {
      lines.length = 0;
      ran = 0;
      const dir = temp();
      const made = await prefetch.thisPcPlan(dir, {
        env: quiet,
        facts,
        installedModels: [],
        // Nothing is measured on the machine that runs the test: no toolchain scan, no Ollama call, no venv read.
        toolkitBytes: 0,
        ollamaUpdateBytes: 0,
        runtimes: {},
        probe: probe(16, 10),
        spawnSync: () => ({ status: 1, stdout: "", stderr: "" }),
      });
      const voice = keep ? made.voicePlan : { ...made.voicePlan, extras: [] };
      const rows = await prefetch.prefetch(dir, {
        env: { ...quiet, FRIDAY_PREFETCH_MOONSHINE: "1", FRIDAY_PREFETCH_CHAT: "0" },
        platform: "linux",
        log: (line: string) => lines.push(line),
        download: async () => ({ ok: true, bytes: 1 }),
        board: null,
        thisPc: { ...made, voicePlan: voice },
        moonshine: async () => {
          ran += 1;
          return { status: 1, stdout: "" };
        },
      });
      return rows as Array<{ id: string; ok: boolean; skipped?: boolean }>;
    };
    const skipped = await run(false);
    expect(ran).toBe(0);
    expect(skipped.find((row) => row.id === "moonshine-en")).toMatchObject({
      ok: true,
      skipped: true,
    });
    // R10: what this PC's plan leaves out is a plan decision, never a printed line
    expect(lines.join("\n")).not.toMatch(/moonshine-en.*(skipped|not in this PC)/);
    // The plan keeps it: the fetch is attempted as before (here the fake runner has no Python, so it says so).
    await run(true);
    expect(lines.join("\n")).not.toMatch(/moonshine-en skipped: not in this PC's voice plan/);
  });
});

describe("the plan row for ONNX Runtime says present or install from what the venv really holds", () => {
  const spawn =
    (out: string, status = 0) =>
    () => ({ status, stdout: out, stderr: "" });
  const env = { FRIDAY_PYTHON: process.execPath };

  it("reads the installed package name and version with one short Python call", () => {
    const calls: string[][] = [];
    const run = (exe: string, args: string[]) => {
      calls.push([exe, ...args]);
      return { status: 0, stdout: "onnxruntime 1.22.0\n", stderr: "" };
    };
    expect(prefetch.onnxruntimeInstalled(env, { spawnSync: run })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toBe("-I");
    expect(
      prefetch.onnxruntimeInstalled(env, { spawnSync: spawn("onnxruntime-directml 1.1\n") }),
    ).toBe(true);
    expect(prefetch.onnxruntimeInstalled(env, { spawnSync: spawn("onnxruntime-gpu 1.1\n") })).toBe(
      true,
    );
  });

  it("is false for no package, a failed call, no Python and a look-alike name", () => {
    expect(prefetch.onnxruntimeInstalled(env, { spawnSync: spawn("", 1) })).toBe(false);
    expect(prefetch.onnxruntimeInstalled(env, { spawnSync: spawn("none\n") })).toBe(false);
    expect(
      prefetch.onnxruntimeInstalled(env, { spawnSync: spawn("onnxruntime-extensions 0.1\n") }),
    ).toBe(false);
    expect(
      prefetch.onnxruntimeInstalled(env, {
        spawnSync: () => {
          throw new Error("spawn ENOENT");
        },
      }),
    ).toBe(false);
    expect(
      prefetch.onnxruntimeInstalled({ FRIDAY_PYTHON: "" }, { spawnSync: spawn("onnxruntime 1\n") }),
    ).toBe(false);
  });

  it("thisPcPlan hands it to the plan: present when installed, install when not", async () => {
    const ask = async (out: string) =>
      (
        await prefetch.thisPcPlan(temp(), {
          env,
          facts,
          installedModels: [],
          toolkitBytes: 0,
          ollamaUpdateBytes: 0,
          runtimes: {},
          spawnSync: spawn(out),
          probe: {
            totalRamGb: 16,
            freeRamGb: 10,
            cpuThreads: 8,
            gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
          },
        })
      ).plan.packages.ort.action;
    expect(await ask("onnxruntime 1.22.0\n")).toBe("present");
    expect(await ask("none\n")).toBe("install");
  });
});

describe("the speaker model has one name on both sides", () => {
  it("the kernel looks for the file the pin downloads", () => {
    const kernel = readFileSync(path.join(root, "kernel/voice_runtime.py"), "utf8");
    const pin = Object.keys(pins.pinForRepo("Wespeaker/wespeaker-ecapa-tdnn512-LM").files);
    expect(pin).toEqual(["voxceleb_ECAPA512_LM.onnx"]);
    expect(kernel).toContain(`SPEAKER_PINNED = ("speaker-wespeaker", "${pin[0]}")`);
    const scene = readFileSync(path.join(root, "kernel/ear_scene.py"), "utf8");
    expect(scene).toContain(`SPEAKER_PINNED = ("speaker-wespeaker", "${pin[0]}")`);
    expect(kernel).toContain('SPEAKER_FILE = "wespeaker-ecapa.onnx"');
    expect(
      weights
        .modelRegistry()
        .find((row: { catalogId: string }) => row.catalogId === "speaker-wespeaker")?.dir,
    ).toEqual(["models", "speaker-wespeaker"]);
  });
});

describe("every printed MB/s is decimal (1 MB = 1,000,000 bytes), like the console tables and the download board", () => {
  it("the progress payload and the Ollama pull meter report decimal MB/s", () => {
    expect(prefetch.paintEvent({ total: 100e6, done: 10e6, speedBps: 5e6 }).speedMbps).toBe(5);
    let t = 0;
    const meter = prefetch.pullMeter(() => t);
    meter({ digest: "sha256:w", total: 400e6, completed: 0 });
    t = 1000;
    expect(meter({ digest: "sha256:w", total: 400e6, completed: 100e6 }).speedMbps).toBe(100);
  });

  it("no speed or average in the downloaders divides by a binary megabyte", () => {
    for (const file of [
      "scripts/prefetch-models.cjs",
      "electron/differential-download.cjs",
      "scripts/download-board.cjs",
      "electron/hf-hub-download.cjs",
    ]) {
      const lines = readFileSync(path.join(root, file), "utf8").split("\n");
      const bad = lines.filter(
        (line) =>
          /(speed|MB\/s|Mbps|average)/.test(line) &&
          /(1024 \*\* 2|1048576|1024 \* 1024)/.test(line),
      );
      expect(bad, file).toEqual([]);
    }
  });
});

describe("the Silero secondary road reads its release tag when the download runs", () => {
  const helper = () =>
    weights.pinnedJobs().find((row: { id: string }) => row.id === "silero-vad") as {
      sources: Array<Source & { tagFrom?: string }>;
    };
  const record = {
    ok: true,
    digestSource: "official",
    sha256: "d".repeat(64),
    size: 2327524,
    url: `https://huggingface.co/istupakov/silero-vad-onnx/resolve/${"c".repeat(40)}/silero_vad.onnx`,
  };
  const resolver = { resolve: async () => record };

  it("fills {tag} with the newest tag and keeps the official digest", async () => {
    const settled = await weights.settleHelperSources(helper().sources, {
      resolver,
      latestTag: async () => "v6.3.0",
    });
    const second = settled.sources[1] as Source & { sha256?: string };
    expect(second.url).toBe(
      "https://raw.githubusercontent.com/snakers4/silero-vad/v6.3.0/src/silero_vad/data/silero_vad.onnx",
    );
    expect(second.sha256).toBe("d".repeat(64));
  });

  it("leaves the road out when the tag cannot be read or is not a version tag", async () => {
    for (const latestTag of [
      async () => null,
      async () => "master",
      async () => Promise.reject(new Error("offline")),
    ]) {
      const settled = await weights.settleHelperSources(helper().sources, { resolver, latestTag });
      expect(settled.sources).toHaveLength(1);
    }
  });
});

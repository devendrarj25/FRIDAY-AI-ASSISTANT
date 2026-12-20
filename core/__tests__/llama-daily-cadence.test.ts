/**
 * llama.cpp publishes about ten builds a day. Setup, Doctor and the build share one once-a-day check of the newest release
 * (scripts/update-policy.cjs topic "llamacpp"), Doctor's runner step is the one Doctor step that updates a working build,
 * a pending update is a plan row with its bytes (never an "ok" line), the installer installs exactly the release the
 * decision named, and the untagged cudart zip is dropped once the new marker records every file it unpacked with its
 * SHA-256: the next update copies those files from the build in use that was made from a zip of the same name (a zip
 * still kept is reused only by its own SHA-256, and a stale one never blocks that reuse). The newest llama.cpp is used, checked once a day; the owner may
 * hold a working build for a number of days (FRIDAY_LLAMACPP_UPDATE_DAYS, off by default), and the plan printed at the
 * start counts a pending update. Temp folders, fake builds, injected
 * resolvers and downloaders only: no network, no real llama.cpp, nothing that depends on today's date.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const engines = req(path.join(repo, "electron/engine-install.cjs"));
const llama = req(path.join(repo, "electron/llama-runtime.cjs"));
const setupPlan = req(path.join(repo, "electron/setup-plan.cjs"));
const policyApi = req(path.join(repo, "scripts/update-policy.cjs"));
const runners = req(path.join(repo, "scripts/runners-status.cjs"));
const doctor = req(path.join(repo, "scripts/doctor.cjs"));
const runBytes = req(path.join(repo, "electron/run-bytes.cjs"));

const python = process.env["FRIDAY_PYTHON"] || "python3";
const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const HOUR = 3_600_000;

const dirs: string[] = [];
const temp = (name = "friday-llama-daily-") => {
  const dir = mkdtempSync(path.join(tmpdir(), name));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function withBuild(version: string, backend = "cpu", extra: Record<string, unknown> = {}) {
  const dir = temp();
  const folder = path.join(llama.engineDir(dir), `b${version}-${backend}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, server), "x");
  writeFileSync(
    path.join(folder, ".friday-engine.json"),
    JSON.stringify({
      id: "llama.cpp",
      tag: `b${version}`,
      version,
      backend,
      installedAt: 1,
      ...extra,
    }),
  );
  return dir;
}

/** The day stamp of topic `topic` written `agoMs` before the real clock (update-policy reads Date.now()). */
function stamp(policyRoot: string, topic: string, agoMs: number) {
  const file = policyApi.stampFile(policyRoot);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ [topic]: new Date(Date.now() - agoMs).toISOString() }));
}
const readStamp = (policyRoot: string) =>
  JSON.parse(readFileSync(policyApi.stampFile(policyRoot), "utf8"));

const env = (extra: Record<string, string> = {}) => ({
  FRIDAY_PREFETCH: "1",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_CHAT: "0",
  FRIDAY_PREFETCH_OLLAMA: "0",
  FRIDAY_PREFETCH_LLAMACPP: "",
  FRIDAY_AUTO_INSTALL: "1",
  FRIDAY_MODEL_FRESHNESS: "0",
  FRIDAY_SETUP_UPDATE: "",
  FRIDAY_OFFLINE: "",
  FRIDAY_RUNNER_UPDATE: "",
  FRIDAY_FORCE: "",
  FRIDAY_DOCTOR_FULL: "",
  CI: "",
  GITHUB_ACTIONS: "",
  ...extra,
});

const cpuRelease = (version: string) => ({
  ok: true,
  version,
  tag: `b${version}`,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/b${version}/llama-b${version}-bin-win-cpu-x64.zip`,
  sha256: "a".repeat(64),
  size: 25_000_000,
  assetName: `llama-b${version}-bin-win-cpu-x64.zip`,
});
const cpuPin = (version: string, bytes = 1_000_000) => ({
  kind: "pinned",
  version,
  tag: `b${version}`,
  assets: [
    {
      name: cpuRelease(version).assetName,
      url: cpuRelease(version).url,
      bytes,
      sha256: "a".repeat(64),
    },
  ],
});

async function enginesPhase(root: string, policyRoot: string, extra: Record<string, string> = {}) {
  const lines: string[] = [];
  const asked: string[] = [];
  const downloads: string[] = [];
  const e = env(extra);
  const rows = await prefetch.prefetch(root, {
    env: e,
    platform: "win32",
    log: (line: string) => lines.push(line),
    phases: ["engines"],
    board: null,
    quietPlan: true,
    policyRoot,
    huggingFaceTools: () => "1.0.0",
    llama: { pin: cpuPin("13000"), health: async () => ({ ok: true }) },
    thisPc: {
      plan: {
        llama: { action: "present", install: { backend: "cpu" } },
        download: { totalBytes: 0, byStage: [{ stage: "llama", bytes: 0 }] },
      },
      voicePlan: null,
      facts: null,
    },
    resolveRunner: async (id: string) => {
      asked.push(id);
      return id === "llamacpp" ? cpuRelease("13000") : { ok: false };
    },
    download: async (job: { modelId: string }) => {
      downloads.push(job.modelId);
      return { ok: false, error: "offline in this test" };
    },
  });
  return { rows, text: lines.join("\n"), asked, downloads, env: e };
}

describe("one once-a-day llama.cpp check for setup, Doctor and the build", () => {
  it("a check made 45 min ago keeps the working build: no release read, no download, one INFO line with the age", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 45 * 60_000);
    const r = await enginesPhase(root, policyRoot);
    expect(r.asked).not.toContain("llamacpp");
    expect(r.downloads).toEqual([]);
    expect(r.text).toMatch(
      /\[FRIDAY\] INFO {5}llama\.cpp b12000 kept; the newest release was checked 45 min ago, once a day \(FRIDAY_SETUP_UPDATE=1 checks now\)/,
    );
    expect(r.text).not.toMatch(/is older than the newest/);
  });

  it("a check older than a day reads the release, records the day stamp and the newest seen, and updates", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 49 * HOUR);
    const before = Date.parse(readStamp(policyRoot).llamacpp);
    const r = await enginesPhase(root, policyRoot);
    expect(r.asked).toContain("llamacpp");
    expect(Date.parse(readStamp(policyRoot).llamacpp)).toBeGreaterThan(before);
    expect(policyApi.readNewest("llamacpp", { root: policyRoot })).toEqual({
      "llama.cpp": "b13000",
    });
    expect(r.downloads.length).toBeGreaterThan(0);
  });

  it("FRIDAY_SETUP_UPDATE=1 checks now, whatever the stamp says", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 60_000);
    const r = await enginesPhase(root, policyRoot, { FRIDAY_SETUP_UPDATE: "1" });
    expect(r.asked).toContain("llamacpp");
  });

  it("a build that does not start is a repair: the release is read even inside the day", () => {
    const root = withBuild("12000", "cpu", { healthy: false });
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 60_000);
    expect(prefetch.llamaCheckWaits(root, env(), { env: env(), root: policyRoot })).toBe("");
  });

  it("Doctor's models step leaves a working build to Doctor's runner step (FRIDAY_RUNNER_UPDATE=doctor-step)", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    const r = await enginesPhase(root, policyRoot, { FRIDAY_RUNNER_UPDATE: "doctor-step" });
    expect(r.asked).not.toContain("llamacpp");
    expect(r.downloads).toEqual([]);
    expect(r.text).toContain(
      "llama.cpp b12000 is here and starts; Doctor's runner step compares it with the newest release",
    );
    expect(existsSync(policyApi.stampFile(policyRoot))).toBe(false);
  });

  it("Doctor's models step runs prefetch-models with that switch, on the mirror retry too", () => {
    const seen: Record<string, string>[] = [];
    doctor.models({
      run: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
        seen.push(options.env);
        return { status: 0 };
      },
      env: { FRIDAY_PYTHON: "" },
      readOpen: () => false,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.["FRIDAY_RUNNER_UPDATE"]).toBe("doctor-step");
  });

  it("a release Doctor's runner step rolled back on this PC is not downloaded again by setup", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    mkdirSync(path.join(root, "runtime"), { recursive: true });
    writeFileSync(
      path.join(root, "runtime", runners.FAILED_FILE),
      JSON.stringify({
        llamacpp: {
          id: "llamacpp",
          tag: "b13000",
          backend: "cpu",
          at: "2030-02-28T10:00:00Z",
          reason: "health check failed",
        },
      }),
    );
    const r = await enginesPhase(root, policyRoot);
    expect(r.asked).toContain("llamacpp");
    expect(r.downloads).toEqual([]);
    expect(r.text).toContain(
      "llama.cpp b12000 stays: b13000 did not update here on 2030-02-28 (health check failed); it waits for a newer release (FRIDAY_FORCE=1 tries it again)",
    );
    // the day's check ran: the next run within the day does not ask again
    expect(policyApi.due("llamacpp", { env: env(), root: policyRoot })).toBe(false);
  });

  it("on battery the update waits, and the check is not spent: the next run asks again", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    mkdirSync(path.join(root, "runtime"), { recursive: true });
    writeFileSync(
      path.join(root, "runtime", "setup-plan.json"),
      JSON.stringify({ pc: { power: { batteryPresent: true, onAc: false } } }),
    );
    const r = await enginesPhase(root, policyRoot);
    expect(r.downloads).toEqual([]);
    expect(r.text).toContain(
      "llama.cpp b12000 stays: b13000 is out, the update waits (the PC is on battery)",
    );
    expect(policyApi.due("llamacpp", { env: env(), root: policyRoot })).toBe(true);
  });
});

describe("a pending update is a plan row with its bytes, never an ok line", () => {
  it("the update is counted in this call's plan and named with INFO and b-tags before it downloads", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    const r = await enginesPhase(root, policyRoot);
    expect((r.env as Record<string, string | undefined>)["FRIDAY_PLAN_BYTES"]).toBe("1000000");
    expect(r.text).toMatch(
      /\[FRIDAY\] INFO {5}llama\.cpp b12000 is older than the newest official release b13000; 1 MB to download; updating the cpu build/,
    );
    expect(r.text).not.toMatch(/\[FRIDAY\] ok +engines/);
    expect(r.text).not.toMatch(/llama\.cpp 12000 /);
  });

  it("withLlamaUpdate adds the bytes to the llama stage and the totals, and the plan row says update", () => {
    const plan = {
      llama: { action: "present", install: { backend: "cuda" }, reason: "x" },
      download: {
        totalBytes: 5_000,
        byStage: [
          { stage: "llama", bytes: 0 },
          { stage: "chat", bytes: 5_000 },
        ],
      },
      downloadBytes: 5_000,
    };
    const next = setupPlan.withLlamaUpdate(plan, {
      from: "13524",
      to: "b13525",
      backend: "cuda",
      bytes: 239_000_000,
      keptBytes: 426_000_000,
    });
    expect(next.llama.action).toBe("present");
    expect(next.download.totalBytes).toBe(239_005_000);
    expect(next.download.byStage[0]).toEqual({ stage: "llama", bytes: 239_000_000 });
    expect(next.downloadBytes).toBe(239_005_000);
    expect(plan.download.totalBytes).toBe(5_000);
    const row = prefetch.planItems(next).find((r: { item: string }) => r.item === "llama.cpp");
    expect(row).toEqual({
      item: "llama.cpp",
      choice: "update cuda",
      why: "b13524 is older than the newest official release b13525; 239 MB to download, cudart reused (426 MB already here)",
    });
    expect(setupPlan.describePlan({ ...next, pc: {} }).join("\n")).toContain(
      "llama.cpp: update cuda (b13524 is older than the newest official release b13525",
    );
  });

  it("the closing line compares with this call's plan and names an unplanned llama.cpp download", async () => {
    const root = temp();
    const runId = "run-cadence-1";
    const e = { FRIDAY_RUN_ID: runId, FRIDAY_SETUP_STRICT: "" };
    runBytes.addForRun("model-download", 665_000_000, root, e);
    const lines: string[] = [];
    await prefetch.finishRun(
      root,
      [
        {
          id: "llamacpp-runtime-engine",
          ok: true,
          downloaded: true,
          bytes: 426_000_000,
          unplanned: "llama.cpp repair",
        },
      ],
      {
        env: e,
        log: (l: string) => lines.push(l),
        plan: {
          download: { totalBytes: 239_000_000, byStage: [{ stage: "llama", bytes: 239_000_000 }] },
        },
      },
    );
    expect(lines.join("\n")).toContain(
      "downloaded 665.0 MB over the network (plan 239.0 MB; not in the plan: llama.cpp repair 426.0 MB)",
    );
  });
});

/* ----------------------------------------------------------------------------- the installer side */

function zipOf(entries: Record<string, string>): Buffer {
  const dir = temp("friday-llama-zip-");
  const file = path.join(dir, "z.zip");
  execFileSync(python, [
    "-I",
    "-c",
    "import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n,b in json.loads(sys.argv[2]).items(): z.writestr(n,b)\nz.close()",
    file,
    JSON.stringify(entries),
  ]);
  return readFileSync(file);
}
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** A CUDA 13.5 release of `tag`: its build zip, and the untagged cudart zip (`cudart` body shared across tags). */
function cudaRelease(tag: string, cudart: Buffer, bodies: Map<string, Buffer>) {
  const base = `https://github.com/ggml-org/llama.cpp/releases/download/${tag}`;
  const files: [string, Buffer][] = [
    [`llama-${tag}-bin-win-cpu-x64.zip`, zipOf({ [server]: `cpu-${tag}` })],
    [
      `llama-${tag}-bin-win-cuda-13.5-x64.zip`,
      zipOf({ [server]: `cuda-${tag}`, "ggml-cuda.dll": "x" }),
    ],
    ["cudart-llama-bin-win-cuda-13.5-x64.zip", cudart],
  ];
  const assets = files.map(([name, body]) => {
    bodies.set(`${tag}/${name}`, body);
    return { name, url: `${base}/${name}`, bytes: body.length, sha256: sha(body) };
  });
  return { kind: "pinned", version: tag.replace(/^b/, ""), tag, assets };
}

const nvidia = {
  gpus: [{ vendor: "nvidia", name: "card", vramGb: 6, computeCap: 7.5, integrated: false }],
  gpuVendor: "nvidia",
  vramFreeGb: 1,
  cudaReady: true,
  vulkan: false,
  cpu: { avx2: true },
  cuda: { driverCuda: "13.0" },
};

async function installCuda(
  dir: string,
  pin: Record<string, unknown>,
  bodies: Map<string, Buffer>,
  tag?: string,
  health: (bin: string) => Promise<{ ok: boolean; reason?: string }> = async () => ({ ok: true }),
) {
  const asked: string[] = [];
  const lines: string[] = [];
  const out = await prefetch.installLlamaEngine(dir, {
    facts: nvidia,
    backend: "cuda",
    ...(tag ? { tag } : {}),
    fetchModel: async (job: { modelId: string; dir: string; sources: { url: string }[] }) => {
      const url = new URL(job.sources[0]!.url);
      const name = path.basename(url.pathname);
      const release = url.pathname.split("/").at(-2);
      asked.push(name);
      const target = path.join(job.dir, job.modelId, name);
      mkdirSync(path.dirname(target), { recursive: true });
      const body = bodies.get(`${release}/${name}`) ?? Buffer.from("missing");
      writeFileSync(target, body);
      return { ok: true, path: target, bytes: body.length };
    },
    log: (line: string) => lines.push(line),
    env: { FRIDAY_PYTHON: python },
    board: false,
    llama: { pin, health },
  });
  return { out, asked, text: lines.join("\n") };
}

describe("the cudart zip is dropped once its files are recorded, and the next update reuses the build folder", () => {
  it("an update with the same cudart downloads only the build zip, and counts only its bytes", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf({ "cudart64_13.dll": "same" });
    const first = await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    expect(first.out).toMatchObject({ ok: true, backend: "cuda" });
    expect(first.asked.sort()).toEqual(
      ["cudart-llama-bin-win-cuda-13.5-x64.zip", "llama-b1-bin-win-cuda-13.5-x64.zip"].sort(),
    );
    // the cudart zip is gone, and the marker records every file it unpacked with the SHA-256 of the file on disk
    const installers = path.join(dir, "runtime", "installers", "llama.cpp");
    const zipsLeft = () =>
      existsSync(installers) ? readdirSync(installers).filter((n) => n.endsWith(".zip")) : [];
    expect(zipsLeft()).toEqual([]);
    const folder = path.join(llama.engineDir(dir), "b1-cuda-13.5");
    const marker = JSON.parse(readFileSync(path.join(folder, ".friday-engine.json"), "utf8"));
    expect(marker.runtime).toHaveLength(1);
    expect(marker.runtime[0]).toMatchObject({
      name: "cudart-llama-bin-win-cuda-13.5-x64.zip",
      sha256: sha(cudart),
    });
    expect(marker.runtime[0].files).toEqual([
      {
        name: "cudart64_13.dll",
        sha256: sha(readFileSync(path.join(folder, "cudart64_13.dll"))),
        bytes: 4,
      },
    ]);
    expect(engines.runtimeRecorded(marker.runtime, "cudart-llama-bin-win-cuda-13.5-x64.zip")).toBe(
      true,
    );
    const pin2 = cudaRelease("b2", cudart, bodies);
    // before the update: the plan counts the cudart as 0, from the build in use
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    const build = pin2.assets.find((a) => a.name.includes("b2-bin-win-cuda"))!;
    expect(sized).toMatchObject({ tag: "b2", bytes: build.bytes, keptBytes: cudart.length });
    expect(sized.zips.find((z: { name: string }) => z.name.startsWith("cudart"))).toMatchObject({
      kept: true,
      from: "b1-cuda-13.5",
    });
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, backend: "cuda", tag: "b2" });
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    expect(second.out.bytes).toBe(build.bytes);
    expect(zipsLeft()).toEqual([]);
  });

  it("a stale kept zip and a changed build folder: the cudart zip with another SHA-256 is downloaded again", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const one = zipOf({ "cudart64_13.dll": "one" });
    await installCuda(dir, cudaRelease("b1", one, bodies), bodies);
    // an older install kept its zip, and the recorded DLL changed on disk: neither path fits
    const installers = path.join(dir, "runtime", "installers", "llama.cpp");
    mkdirSync(installers, { recursive: true });
    writeFileSync(path.join(installers, "cudart-llama-bin-win-cuda-13.5-x64.zip"), one);
    writeFileSync(path.join(llama.engineDir(dir), "b1-cuda-13.5", "cudart64_13.dll"), "tampered");
    const second = await installCuda(
      dir,
      cudaRelease("b2", zipOf({ "cudart64_13.dll": "two" }), bodies),
      bodies,
    );
    expect(second.out).toMatchObject({ ok: true, tag: "b2" });
    expect(second.asked.sort()).toEqual(
      ["cudart-llama-bin-win-cuda-13.5-x64.zip", "llama-b2-bin-win-cuda-13.5-x64.zip"].sort(),
    );
    expect(readdirSync(installers).filter((n) => n.endsWith(".zip"))).toEqual([]);
  });

  it("a runtime record with a file that has no SHA-256 does not count: that zip is not dropped", () => {
    const name = "cudart-llama-bin-win-cuda-13.5-x64.zip";
    expect(engines.runtimeRecorded([], name)).toBe(false);
    expect(engines.runtimeRecorded([{ name, files: [] }], name)).toBe(false);
    expect(
      engines.runtimeRecorded([{ name, files: [{ name: "cudart64_13.dll", sha256: "x" }] }], name),
    ).toBe(false);
    expect(
      engines.runtimeRecorded(
        [{ name, files: [{ name: "../cudart64_13.dll", sha256: "a".repeat(64) }] }],
        name,
      ),
    ).toBe(false);
    expect(
      engines.runtimeRecorded(
        [
          {
            name: "cudart-llama-bin-win-cuda-12.4-x64.zip",
            files: [{ name: "a.dll", sha256: "a".repeat(64) }],
          },
        ],
        name,
      ),
    ).toBe(false);
    expect(
      engines.runtimeRecorded([{ name, files: [{ name: "a.dll", sha256: "A".repeat(64) }] }], name),
    ).toBe(true);
  });

  it("a kept cudart zip that no installed build names any more is removed", () => {
    const dir = temp();
    const spec = engines.ENGINES["llama.cpp"];
    const installers = path.join(dir, "runtime", "installers", "llama.cpp");
    mkdirSync(installers, { recursive: true });
    writeFileSync(path.join(installers, "cudart-llama-bin-win-cuda-12.4-x64.zip"), "old");
    writeFileSync(path.join(installers, "cudart-llama-bin-win-cuda-13.5-x64.zip"), "new");
    const folder = path.join(llama.engineDir(dir), "b2-cuda-13.5");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, server), "x");
    writeFileSync(
      path.join(folder, ".friday-engine.json"),
      JSON.stringify({
        id: "llama.cpp",
        tag: "b2",
        version: "2",
        backend: "cuda",
        files: [
          { name: "llama-b2-bin-win-cuda-13.5-x64.zip", sha256: "a".repeat(64) },
          { name: "cudart-llama-bin-win-cuda-13.5-x64.zip", sha256: "b".repeat(64) },
        ],
      }),
    );
    expect(engines.pruneRuntimeZips(dir, spec)).toEqual(["cudart-llama-bin-win-cuda-12.4-x64.zip"]);
    expect(readdirSync(installers)).toEqual(["cudart-llama-bin-win-cuda-13.5-x64.zip"]);
  });
});

describe("the installer installs exactly the release the decision named", () => {
  const full = (bodies: Map<string, Buffer>) => {
    const cudart = zipOf({ "cudart64_13.dll": "c" });
    const b3 = cudaRelease("b3", cudart, bodies);
    const b2 = cudaRelease("b2", cudart, bodies);
    const b1 = cudaRelease("b1", cudart, bodies);
    return {
      ...b3,
      older: [b2, b1].map((p) => ({ version: p.version, tag: p.tag, assets: p.assets })),
    };
  };

  it("pinForTag walks a newer list back to the named tag, and gives null for a tag the list does not hold", () => {
    const pin = full(new Map());
    expect(engines.pinForTag(pin, "b3")).toBe(pin);
    const b2 = engines.pinForTag(pin, "2");
    expect(b2.tag).toBe("b2");
    expect(b2.older.map((o: { tag: string }) => o.tag)).toEqual(["b1"]);
    expect(engines.pinForTag(pin, "b9")).toBeNull();
  });

  it("a list read a minute later that starts with a newer build still installs the decided one, read once", async () => {
    const root = withBuild("1");
    const bodies = new Map<string, Buffer>();
    const list = full(bodies);
    let reads = 0;
    const decision = await prefetch.decideLlamaUpdate(root, {
      pins: { llamacpp: { ok: true, version: "2", tag: "b2" } },
      env: env({ FRIDAY_SETUP_UPDATE: "1" }),
      facts: nvidia,
      llama: {
        resolveLatest: async () => {
          reads += 1;
          return { ok: true, ...list };
        },
      },
    });
    expect(reads).toBe(1);
    expect(decision).toMatchObject({ state: "update", from: "b1", to: "b2" });
    expect(decision.pin.tag).toBe("b2");
    const put = await installCuda(temp(), decision.pin, bodies, decision.to);
    expect(put.out).toMatchObject({ ok: true, tag: "b2" });
    expect(put.asked.every((n) => !n.includes("b3"))).toBe(true);
    expect(reads).toBe(1);
  });
});

describe("Doctor's runner step follows the same day", () => {
  const config = { runners: [{ id: "llamacpp", name: "llama.cpp", source: { sources: [] } }] };
  const deps = (policyRoot: string, calls: string[], extra: Record<string, unknown> = {}) => ({
    root: temp(),
    env: {},
    cadence: { root: policyRoot },
    installed: { llamacpp: "b12000" },
    resolve: async (id: string) => {
      calls.push(id);
      return { ok: true, tag: "b13000", version: "13000", action: "update" };
    },
    apply: async () => void calls.push("apply"),
    health: async () => ({ ok: true }),
    restore: async () => {},
    ...extra,
  });

  it("checked today: KEPT with the age, no network and no update", async () => {
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 2 * HOUR);
    const calls: string[] = [];
    const rows = await runners.runUpdate(config, deps(policyRoot, calls));
    expect(calls).toEqual([]);
    expect(rows[0]).toMatchObject({ id: "llamacpp", state: "KEPT" });
    expect(rows[0].reason).toBe(
      "b12000 stays: checked 2 h ago; the next check is after 24 h (FRIDAY_FORCE=1 checks now)",
    );
    expect(rows[0]).not.toHaveProperty("attention");
  });

  it("a check older than a day asks the source, marks the day and updates", async () => {
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", 30 * HOUR);
    const calls: string[] = [];
    const rows = await runners.runUpdate(config, deps(policyRoot, calls));
    expect(calls).toContain("llamacpp");
    expect(calls).toContain("apply");
    expect(rows[0].state).toBe("UPDATED");
    expect(policyApi.due("llamacpp", { env: {}, root: policyRoot })).toBe(false);
  });

  it("FRIDAY_FORCE=1 asks now, and the report of the build reads the stored answer within the day", async () => {
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", HOUR);
    const calls: string[] = [];
    await runners.runUpdate(config, { ...deps(policyRoot, calls), env: { FRIDAY_FORCE: "1" } });
    expect(calls).toContain("llamacpp");
    const quiet: string[] = [];
    const report = await runners.report(config, deps(policyRoot, quiet));
    expect(quiet).toEqual([]);
    expect(report[0]).toMatchObject({ cached: true, installed: "b12000" });
    // the forced check renewed the day stamp
    expect(runners.oneLine(report)).toMatch(/llama\.cpp b12000 installed \(checked 1 min ago\)/);
  });

  it("a report alone leaves a runner that is behind due, so the next update run acts on it", async () => {
    const policyRoot = temp();
    const calls: string[] = [];
    const rows = await runners.report(config, deps(policyRoot, calls));
    expect(calls).toEqual(["llamacpp"]);
    expect(rows[0]).toMatchObject({ state: "behind", latest: "b13000" });
    expect(policyApi.due("llamacpp", { env: {}, root: policyRoot })).toBe(true);
    const updated = await runners.runUpdate(config, deps(policyRoot, calls));
    expect(calls).toContain("apply");
    expect(updated[0].state).toBe("UPDATED");
    expect(policyApi.due("llamacpp", { env: {}, root: policyRoot })).toBe(false);
  });

  it("a report of a runner that is current is the day's check", async () => {
    const policyRoot = temp();
    const calls: string[] = [];
    const rows = await runners.report(config, {
      ...deps(policyRoot, calls),
      installed: { llamacpp: "b13000" },
    });
    expect(rows[0]).toMatchObject({ state: "current" });
    expect(policyApi.due("llamacpp", { env: {}, root: policyRoot })).toBe(false);
  });

  it("the one topic: llama.cpp and Ollama share setup's topics, any other runner its own", () => {
    expect(runners.topicOf("llamacpp")).toBe("llamacpp");
    expect(runners.topicOf("ollama")).toBe("ollama");
    expect(runners.topicOf("jan")).toBe("runner:jan");
  });

  it("without the cadence (a caller that did not ask for it) every call asks the source, as before", async () => {
    const policyRoot = temp();
    stamp(policyRoot, "llamacpp", HOUR);
    const calls: string[] = [];
    const { cadence: _c, ...rest } = deps(policyRoot, calls);
    await runners.report(config, rest);
    expect(calls).toEqual(["llamacpp"]);
  });
});

/* ------------------------------------------------- the daily check by default, the owner's opt-in hold */

const DAY = 24 * HOUR;
/** The owner's opt-in hold of a working build, in days. */
const HOLD = { FRIDAY_LLAMACPP_UPDATE_DAYS: "7" };

describe("the newest llama.cpp, checked once a day; FRIDAY_LLAMACPP_UPDATE_DAYS is the owner's opt-in hold", () => {
  it("by default a build installed an hour ago is compared at the day's check and updated: no hold", async () => {
    const root = withBuild("12000", "cpu", { installedAt: Date.now() - HOUR });
    const policyRoot = temp();
    const r = await enginesPhase(root, policyRoot);
    expect(r.asked).toContain("llamacpp");
    expect(r.downloads.length).toBeGreaterThan(0);
    expect(r.text).toMatch(
      /llama\.cpp b12000 is older than the newest official release b13000; 1 MB to download; updating the cpu build$/m,
    );
    expect(r.text).not.toMatch(/kept: installed|FRIDAY_LLAMACPP_UPDATE_DAYS/);
    expect(runners.llamaUpdateHold(root, { env: env() })).toBeNull();
  });

  it("with a hold set, a build installed a day ago is kept with the reason: no release read, no download", async () => {
    const root = withBuild("12000", "cpu", { installedAt: Date.now() - DAY });
    const policyRoot = temp();
    const r = await enginesPhase(root, policyRoot, HOLD);
    expect(r.asked).not.toContain("llamacpp");
    expect(r.downloads).toEqual([]);
    expect(r.text).toMatch(
      /\[FRIDAY\] INFO {5}llama\.cpp b12000 kept: installed 24 h ago and starts; FRIDAY_LLAMACPP_UPDATE_DAYS=7 keeps a working build 7 days, the next check is in 6 days \(FRIDAY_SETUP_UPDATE=1 or FRIDAY_FORCE=1 checks now\)/,
    );
    expect(r.text).not.toMatch(/is older than the newest/);
    // the day stamp is not spent by a build that was not compared
    expect(existsSync(policyApi.stampFile(policyRoot))).toBe(false);
  });

  it("with a hold set, a build older than it is compared and updated, and the update line says why", async () => {
    const root = withBuild("12000", "cpu", { installedAt: Date.now() - 8 * DAY });
    const policyRoot = temp();
    const r = await enginesPhase(root, policyRoot, HOLD);
    expect(r.asked).toContain("llamacpp");
    expect(r.downloads.length).toBeGreaterThan(0);
    expect(r.text).toMatch(
      /llama\.cpp b12000 is older than the newest official release b13000; 1 MB to download; updating the cpu build \(installed 8 days ago; FRIDAY_LLAMACPP_UPDATE_DAYS=7 keeps a working build 7 days\)/,
    );
  });

  it("FRIDAY_SETUP_UPDATE=1 and FRIDAY_FORCE=1 compare a young build now; FRIDAY_LLAMACPP_UPDATE_DAYS sets the days", async () => {
    for (const extra of [
      { ...HOLD, FRIDAY_SETUP_UPDATE: "1" },
      { ...HOLD, FRIDAY_FORCE: "1" },
      {},
      { FRIDAY_LLAMACPP_UPDATE_DAYS: "0" },
      { FRIDAY_LLAMACPP_UPDATE_DAYS: "0.5" },
    ]) {
      const root = withBuild("12000", "cpu", { installedAt: Date.now() - DAY });
      const r = await enginesPhase(root, temp(), extra);
      expect(r.asked, JSON.stringify(extra)).toContain("llamacpp");
    }
    const root = withBuild("12000", "cpu", { installedAt: Date.now() - 8 * DAY });
    const r = await enginesPhase(root, temp(), { FRIDAY_LLAMACPP_UPDATE_DAYS: "14" });
    expect(r.asked).not.toContain("llamacpp");
    expect(r.text).toContain("FRIDAY_LLAMACPP_UPDATE_DAYS=14 keeps a working build 14 days");
  });

  it("a forced update names the switch as the reason", () => {
    expect(prefetch.llamaUpdateWhy({ installedAt: 1 }, env({ FRIDAY_FORCE: "1" }))).toBe(
      " (FRIDAY_SETUP_UPDATE=1 or FRIDAY_FORCE=1 asked for the newest now)",
    );
    expect(prefetch.llamaUpdateWhy({}, env())).toBe("");
  });

  it("a young build that does not start, and a missing one, are repaired at once", () => {
    const broken = withBuild("12000", "cpu", { installedAt: Date.now() - HOUR, healthy: false });
    const held = env(HOLD);
    expect(prefetch.llamaCheckWaits(broken, held, { env: held, root: temp() })).toBe("");
    expect(runners.llamaUpdateHold(broken, { env: held })).toBeNull();
    expect(runners.llamaUpdateHold(temp(), { env: held })).toBeNull();
  });

  it("the days: none by default (the daily check alone), a number of days when the owner sets one", () => {
    expect(runners.LLAMA_UPDATE_DAYS).toBe(0);
    expect(runners.llamaUpdateDays({})).toBe(0);
    expect(runners.llamaUpdateDays({ FRIDAY_LLAMACPP_UPDATE_DAYS: "3" })).toBe(3);
    expect(runners.llamaUpdateDays({ FRIDAY_LLAMACPP_UPDATE_DAYS: "0" })).toBe(0);
    expect(runners.llamaUpdateDays({ FRIDAY_LLAMACPP_UPDATE_DAYS: "soon" })).toBe(0);
    expect(runners.llamaUpdateDays({ FRIDAY_LLAMACPP_UPDATE_DAYS: "-2" })).toBe(0);
    const now = 1_000 * DAY;
    const build = { trusted: true, installedAt: now - 2 * DAY };
    // the default holds nothing, however young the build
    expect(runners.llamaUpdateHold("x", { env: env(), now, build })).toBeNull();
    expect(
      runners.llamaUpdateHold("x", { env: env(), now: now - 2 * DAY + HOUR, build }),
    ).toBeNull();
    expect(prefetch.llamaUpdateWhy({ installedAt: now - HOUR }, env(), now)).toBe("");
    expect(runners.llamaUpdateHold("x", { env: env(HOLD), now, build })).toMatchObject({
      days: 7,
      ageMs: 2 * DAY,
      waitMs: 5 * DAY,
    });
    expect(runners.llamaUpdateHold("x", { env: env(HOLD), now: now + 5 * DAY, build })).toBeNull();
    // a clock set before the install never holds the build back
    expect(runners.llamaUpdateHold("x", { env: env(HOLD), now: now - 3 * DAY, build })).toBeNull();
    // switched-off updates keep their own rule
    expect(runners.llamaUpdateHold("x", { env: env({ ...HOLD, CI: "1" }), now, build })).toBeNull();
  });

  it("with a hold set, Doctor's runner step keeps a young build: KEPT with the reason, no network, no update", async () => {
    const config = { runners: [{ id: "llamacpp", name: "llama.cpp", source: { sources: [] } }] };
    const calls: string[] = [];
    const root = withBuild("12000", "cuda", { installedAt: Date.now() - 2 * DAY });
    const base = {
      root,
      env: { ...HOLD },
      cadence: { root: temp() },
      installed: { llamacpp: "b12000" },
      resolve: async (id: string) => {
        calls.push(id);
        return { ok: true, tag: "b13000", version: "13000", action: "update" };
      },
      apply: async () => void calls.push("apply"),
      health: async () => ({ ok: true }),
      restore: async () => {},
    };
    const rows = await runners.runUpdate(config, base);
    expect(calls).toEqual([]);
    expect(rows[0]).toMatchObject({ id: "llamacpp", state: "KEPT" });
    expect(rows[0].reason).toMatch(
      /^b12000 stays: installed 2 days ago and starts; FRIDAY_LLAMACPP_UPDATE_DAYS=7 keeps a working build 7 days, the next check is in 5 days/,
    );
    expect(rows[0]).not.toHaveProperty("attention");
    const forced = await runners.runUpdate(config, {
      ...base,
      env: { ...HOLD, FRIDAY_FORCE: "1" },
    });
    expect(calls).toContain("apply");
    expect(forced[0].state).toBe("UPDATED");
    // without a hold, the day's check compares the same young build and updates it
    calls.length = 0;
    const daily = await runners.runUpdate(config, { ...base, env: {}, cadence: { root: temp() } });
    expect(calls).toContain("llamacpp");
    expect(calls).toContain("apply");
    expect(daily[0].state).toBe("UPDATED");
  });
});

describe("the plan printed at the start counts a pending llama.cpp update", () => {
  const startPlan = () => ({
    llama: { action: "present", install: { backend: "cpu" } },
    download: { totalBytes: 5_000, byStage: [{ stage: "chat", bytes: 5_000 }] },
    downloadBytes: 5_000,
  });

  it("an update that is due is a plan row with its bytes; nothing is stamped", async () => {
    const root = withBuild("12000");
    const policyRoot = temp();
    const asked: string[] = [];
    const plan = await prefetch.withPendingLlamaUpdate(root, startPlan(), {
      env: env(),
      platform: "win32",
      policyRoot,
      resolveRunner: async (id: string) => {
        asked.push(id);
        return cpuRelease("13000");
      },
      llama: { pin: cpuPin("13000") },
    });
    expect(asked).toEqual(["llamacpp"]);
    expect(plan.llama.update).toMatchObject({ from: "b12000", to: "b13000", bytes: 1_000_000 });
    expect(plan.download.totalBytes).toBe(1_005_000);
    expect(plan.downloadBytes).toBe(1_005_000);
    expect(existsSync(policyApi.stampFile(policyRoot))).toBe(false);
  });

  it("a build the owner's hold keeps, or a build that is current, leaves the plan as it was", async () => {
    const young = withBuild("12000", "cpu", { installedAt: Date.now() - DAY });
    const asked: string[] = [];
    const resolveRunner = async (id: string) => {
      asked.push(id);
      return cpuRelease("13000");
    };
    const kept = await prefetch.withPendingLlamaUpdate(young, startPlan(), {
      env: env(HOLD),
      platform: "win32",
      policyRoot: temp(),
      resolveRunner,
      llama: { pin: cpuPin("13000") },
    });
    expect(asked).toEqual([]);
    expect(kept.download.totalBytes).toBe(5_000);
    expect(kept.llama.update).toBeUndefined();
    const current = await prefetch.withPendingLlamaUpdate(withBuild("13000"), startPlan(), {
      env: env(),
      platform: "win32",
      policyRoot: temp(),
      resolveRunner,
      llama: { pin: cpuPin("13000") },
    });
    expect(current.download.totalBytes).toBe(5_000);
  });

  it("updates switched off (offline, FRIDAY_SETUP_UPDATE=0) never read the release for the plan", async () => {
    for (const extra of [{ FRIDAY_OFFLINE: "1" }, { FRIDAY_SETUP_UPDATE: "0" }]) {
      const asked: string[] = [];
      const plan = await prefetch.withPendingLlamaUpdate(withBuild("12000"), startPlan(), {
        env: env(extra),
        platform: "win32",
        policyRoot: temp(),
        resolveRunner: async (id: string) => {
          asked.push(id);
          return cpuRelease("13000");
        },
        llama: { pin: cpuPin("13000") },
      });
      expect(asked).toEqual([]);
      expect(plan.llama.update).toBeUndefined();
      expect(plan.download.totalBytes).toBe(5_000);
    }
  });
});

describe("the cudart files of the build in use are reused by the cudart asset name when the zip is gone", () => {
  const installers = (dir: string) => path.join(dir, "runtime", "installers", "llama.cpp");
  const CUDART = "cudart-llama-bin-win-cuda-13.5-x64.zip";
  const dropCudartZip = (dir: string) =>
    rmSync(path.join(installers(dir), CUDART), { force: true });
  const folderOf = (dir: string, tag: string) =>
    path.join(llama.engineDir(dir), `${tag}-cuda-13.5`);
  const markerOf = (dir: string, tag: string) =>
    JSON.parse(readFileSync(path.join(folderOf(dir, tag), ".friday-engine.json"), "utf8"));
  const dlls = {
    "cudart64_13.dll": "rt",
    "cublas64_13.dll": "blas",
    "cublasLt64_13.dll": "blaslt",
  };
  /** The same DLLs in a zip rebuilt for another release: another SHA-256 (as 7-Zip's stored times give), same name. */
  const rebuilt = () => zipOf({ ...dlls, "readme.txt": "rebuilt for the next release" });
  const cudartOf = (sized: { zips: { name: string; kept: boolean; from?: string }[] }) =>
    sized.zips.find((z) => z.name === CUDART)!;

  it("same cudart name and SHA-256: the files are copied from the build in use, only the build zip downloads", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    const first = markerOf(dir, "b1");
    expect(first.runtime).toHaveLength(1);
    expect(first.runtime[0].files.map((f: { name: string }) => f.name).sort()).toEqual(
      Object.keys(dlls).sort(),
    );
    dropCudartZip(dir);
    const pin2 = cudaRelease("b2", cudart, bodies);
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    const build = pin2.assets.find((a) => a.name.includes("b2-bin-win-cuda"))!;
    expect(sized).toMatchObject({ bytes: build.bytes, keptBytes: cudart.length });
    expect(cudartOf(sized)).toMatchObject({ kept: true, from: "b1-cuda-13.5" });
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, tag: "b2", bytes: build.bytes });
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    for (const [name, body] of Object.entries(dlls))
      expect(readFileSync(path.join(folderOf(dir, "b2"), name), "utf8")).toBe(body);
    // the new build records the same runtime files, so the next update reuses them again
    expect(markerOf(dir, "b2").runtime).toEqual(first.runtime);
  });

  it("a cudart zip rebuilt with another SHA-256 but the same name: the intact DLLs are copied, nothing downloaded for cudart", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    await installCuda(dir, cudaRelease("b1", zipOf(dlls), bodies), bodies);
    const first = markerOf(dir, "b1");
    dropCudartZip(dir);
    const newer = rebuilt();
    const pin2 = cudaRelease("b2", newer, bodies);
    expect(sha(newer)).not.toBe(first.runtime[0].sha256);
    // the plan counts the cudart as 0 bytes, and names the build it comes from
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    const build = pin2.assets.find((a) => a.name.includes("b2-bin-win-cuda"))!;
    expect(sized).toMatchObject({ bytes: build.bytes, keptBytes: newer.length });
    expect(cudartOf(sized)).toMatchObject({ kept: true, from: "b1-cuda-13.5" });
    const seen: string[] = [];
    const second = await installCuda(dir, pin2, bodies, undefined, async (bin: string) => {
      seen.push(...readdirSync(path.dirname(bin)));
      return { ok: true };
    });
    expect(second.out).toMatchObject({ ok: true, tag: "b2", bytes: build.bytes });
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    // the health check ran on the new build with the copied DLLs beside the server
    expect(seen).toEqual(expect.arrayContaining(Object.keys(dlls)));
    for (const [name, body] of Object.entries(dlls))
      expect(readFileSync(path.join(folderOf(dir, "b2"), name), "utf8")).toBe(body);
    expect(second.text).toMatch(
      /reused cudart-llama-bin-win-cuda-13\.5-x64\.zip: 3 files copied from b1-cuda-13\.5/,
    );
    // the new marker names the new zip and keeps the file record, so the next release reuses them again
    const next = markerOf(dir, "b2");
    expect(next.runtime[0]).toMatchObject({ name: CUDART, sha256: sha(newer) });
    expect(next.runtime[0].files).toEqual(first.runtime[0].files);
  });

  it("a recorded file that changed on disk is not trusted: the zip is downloaded, and the plan counts it", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    dropCudartZip(dir);
    writeFileSync(path.join(folderOf(dir, "b1"), "cublas64_13.dll"), "changed");
    const second = await installCuda(dir, cudaRelease("b2", cudart, bodies), bodies);
    expect(second.out).toMatchObject({ ok: true, tag: "b2" });
    expect(second.asked.sort()).toEqual([CUDART, "llama-b2-bin-win-cuda-13.5-x64.zip"].sort());
  });

  it("a DLL changed with its size kept is caught by its SHA-256: plan and install both download the rebuilt zip", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    await installCuda(dir, cudaRelease("b1", zipOf(dlls), bodies), bodies);
    dropCudartZip(dir);
    writeFileSync(path.join(folderOf(dir, "b1"), "cublas64_13.dll"), "BLAS");
    const newer = rebuilt();
    const pin2 = cudaRelease("b2", newer, bodies);
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    expect(cudartOf(sized).kept).toBe(false);
    expect(sized.keptBytes).toBe(0);
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, tag: "b2" });
    expect(second.asked).toContain(CUDART);
  });

  it("another CUDA version (another cudart asset name) downloads the zip", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    await installCuda(dir, cudaRelease("b1", zipOf(dlls), bodies), bodies);
    dropCudartZip(dir);
    // the build in use came from the CUDA 12.4 cudart zip: same DLL files, another asset name
    const file = path.join(folderOf(dir, "b1"), ".friday-engine.json");
    const marker = markerOf(dir, "b1");
    const old = "cudart-llama-bin-win-cuda-12.4-x64.zip";
    marker.runtime[0].name = old;
    marker.files = marker.files.map((f: { name: string }) =>
      f.name === CUDART ? { ...f, name: old } : f,
    );
    writeFileSync(file, JSON.stringify(marker));
    const pin2 = cudaRelease("b2", rebuilt(), bodies);
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    expect(cudartOf(sized).kept).toBe(false);
    expect(
      engines.runtimeFromFolder(dir, engines.ENGINES["llama.cpp"], { name: CUDART }),
    ).toBeNull();
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, tag: "b2" });
    expect(second.asked).toContain(CUDART);
  });

  it("a new build that does not start with the copied DLLs downloads the cudart zip and installs again", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    await installCuda(dir, cudaRelease("b1", zipOf(dlls), bodies), bodies);
    dropCudartZip(dir);
    const newer = rebuilt();
    const pin2 = cudaRelease("b2", newer, bodies);
    let checks = 0;
    const second = await installCuda(dir, pin2, bodies, undefined, async () =>
      ++checks === 1 ? { ok: false, reason: "cudart64_13.dll could not be loaded" } : { ok: true },
    );
    expect(checks).toBe(2);
    expect(second.out).toMatchObject({ ok: true, tag: "b2", backend: "cuda" });
    expect(second.asked).toContain(CUDART);
    expect(second.text).toMatch(
      /with the cudart files copied from b1-cuda-13\.5 failed \(cudart64_13\.dll could not be loaded\); downloading cudart-llama-bin-win-cuda-13\.5-x64\.zip and trying again/,
    );
    // the retry is not a step-down: the CUDA build is the one installed, from the downloaded zip
    expect(second.text).not.toMatch(/stepped down|trying the next step/);
    expect(markerOf(dir, "b2").runtime[0]).toMatchObject({ name: CUDART, sha256: sha(newer) });
  });

  it("a build installed before the runtime files were recorded is matched by the three cudart DLLs", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    dropCudartZip(dir);
    const file = path.join(folderOf(dir, "b1"), ".friday-engine.json");
    const { runtime: _gone, ...legacy } = markerOf(dir, "b1");
    writeFileSync(file, JSON.stringify(legacy));
    // the release after it rebuilt the zip (another SHA-256): the name decides, the start check proves the set
    const second = await installCuda(dir, cudaRelease("b2", rebuilt(), bodies), bodies);
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    expect(markerOf(dir, "b2").runtime[0].files).toHaveLength(3);
  });

  it("a legacy folder missing a DLL downloads the zip", async () => {
    const legacyDir = temp();
    const legacyBodies = new Map<string, Buffer>();
    const cudart = zipOf(dlls);
    await installCuda(legacyDir, cudaRelease("b1", cudart, legacyBodies), legacyBodies);
    dropCudartZip(legacyDir);
    const marker = path.join(folderOf(legacyDir, "b1"), ".friday-engine.json");
    const { runtime: _gone, ...legacy } = JSON.parse(readFileSync(marker, "utf8"));
    writeFileSync(marker, JSON.stringify(legacy));
    rmSync(path.join(folderOf(legacyDir, "b1"), "cublasLt64_13.dll"));
    const again = await installCuda(
      legacyDir,
      cudaRelease("b2", cudart, legacyBodies),
      legacyBodies,
    );
    expect(again.asked).toContain(CUDART);
  });

  it("a stale cudart zip kept by an older install does not block the folder reuse, and is dropped after the update", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const old = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", old, bodies), bodies);
    expect(existsSync(path.join(installers(dir), CUDART))).toBe(false);
    // what an install before this change left behind: the b1 cudart zip, stale for the b2 release
    mkdirSync(installers(dir), { recursive: true });
    writeFileSync(path.join(installers(dir), CUDART), old);
    const newer = rebuilt();
    const pin2 = cudaRelease("b2", newer, bodies);
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    const build = pin2.assets.find((a) => a.name.includes("b2-bin-win-cuda"))!;
    expect(cudartOf(sized)).toMatchObject({ kept: true, from: "b1-cuda-13.5" });
    expect(sized).toMatchObject({ bytes: build.bytes, keptBytes: newer.length });
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, tag: "b2", bytes: build.bytes });
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    expect(existsSync(path.join(installers(dir), CUDART))).toBe(false);
    expect(markerOf(dir, "b2").runtime[0]).toMatchObject({ name: CUDART, sha256: sha(newer) });
  });

  it("a stale kept zip and copied DLLs that do not start: the new cudart zip replaces the stale one, then is dropped", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const old = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", old, bodies), bodies);
    mkdirSync(installers(dir), { recursive: true });
    writeFileSync(path.join(installers(dir), CUDART), old);
    const newer = rebuilt();
    let checks = 0;
    const second = await installCuda(
      dir,
      cudaRelease("b2", newer, bodies),
      bodies,
      undefined,
      async () =>
        ++checks === 1
          ? { ok: false, reason: "cublas64_13.dll could not be loaded" }
          : { ok: true },
    );
    expect(checks).toBe(2);
    expect(second.out).toMatchObject({ ok: true, tag: "b2", backend: "cuda" });
    expect(second.asked).toContain(CUDART);
    expect(markerOf(dir, "b2").runtime[0]).toMatchObject({ name: CUDART, sha256: sha(newer) });
    expect(existsSync(path.join(installers(dir), CUDART))).toBe(false);
  });

  it("a kept cudart zip of the very SHA-256 is reused when the build folder cannot serve: nothing downloaded, then dropped", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf(dlls);
    await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    rmSync(path.join(folderOf(dir, "b1"), "cublasLt64_13.dll"));
    mkdirSync(installers(dir), { recursive: true });
    writeFileSync(path.join(installers(dir), CUDART), cudart);
    const pin2 = cudaRelease("b2", cudart, bodies);
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    expect(cudartOf(sized).kept).toBe(true);
    expect(cudartOf(sized).from).toBeUndefined();
    const second = await installCuda(dir, pin2, bodies);
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    expect(markerOf(dir, "b2").runtime[0].files).toHaveLength(3);
    expect(existsSync(path.join(installers(dir), CUDART))).toBe(false);
  });
});

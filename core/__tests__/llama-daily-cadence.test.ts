/**
 * llama.cpp publishes about ten builds a day. Setup, Doctor and the build share one once-a-day check of the newest release
 * (scripts/update-policy.cjs topic "llamacpp"), Doctor's runner step is the one Doctor step that updates a working build,
 * a pending update is a plan row with its bytes (never an "ok" line), the installer installs exactly the release the
 * decision named, and the untagged cudart zip is kept and reused by name and SHA-256. Temp folders, fake builds, injected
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
) {
  const asked: string[] = [];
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
    log: () => {},
    env: { FRIDAY_PYTHON: python },
    board: false,
    llama: { pin, health: async () => ({ ok: true }) },
  });
  return { out, asked };
}

describe("the cudart zip is kept and reused by its name and SHA-256", () => {
  it("an update with the same cudart downloads only the build zip, and counts only its bytes", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    const cudart = zipOf({ "cudart64_13.dll": "same" });
    const first = await installCuda(dir, cudaRelease("b1", cudart, bodies), bodies);
    expect(first.out).toMatchObject({ ok: true, backend: "cuda" });
    expect(first.asked.sort()).toEqual(
      ["cudart-llama-bin-win-cuda-13.5-x64.zip", "llama-b1-bin-win-cuda-13.5-x64.zip"].sort(),
    );
    const pin2 = cudaRelease("b2", cudart, bodies);
    // before the update: the plan of what it downloads counts the kept cudart as 0
    const sized = await engines.llamaDownloadPlan(dir, pin2, { facts: nvidia, backend: "cuda" });
    const build = pin2.assets.find((a) => a.name.includes("b2-bin-win-cuda"))!;
    expect(sized).toMatchObject({ tag: "b2", bytes: build.bytes, keptBytes: cudart.length });
    const second = await installCuda(dir, pin2, bodies);
    expect(second.out).toMatchObject({ ok: true, backend: "cuda", tag: "b2" });
    expect(second.asked).toEqual(["llama-b2-bin-win-cuda-13.5-x64.zip"]);
    expect(second.out.bytes).toBe(build.bytes);
    expect(
      readdirSync(path.join(dir, "runtime", "installers", "llama.cpp")).filter((n) =>
        n.endsWith(".zip"),
      ),
    ).toEqual(["cudart-llama-bin-win-cuda-13.5-x64.zip"]);
  });

  it("a cudart zip with another SHA-256 is downloaded again", async () => {
    const dir = temp();
    const bodies = new Map<string, Buffer>();
    await installCuda(dir, cudaRelease("b1", zipOf({ "cudart64_13.dll": "one" }), bodies), bodies);
    const second = await installCuda(
      dir,
      cudaRelease("b2", zipOf({ "cudart64_13.dll": "two" }), bodies),
      bodies,
    );
    expect(second.out).toMatchObject({ ok: true, tag: "b2" });
    expect(second.asked.sort()).toEqual(
      ["cudart-llama-bin-win-cuda-13.5-x64.zip", "llama-b2-bin-win-cuda-13.5-x64.zip"].sort(),
    );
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

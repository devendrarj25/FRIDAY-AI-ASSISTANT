/**
 * `node scripts/setup-training.cjs`: the plan table, the guards (disk, NVIDIA card and driver), the lock hash check
 * before any install, failures that are notices unless --strict, and the uv commands, with every PC touch injected
 * (no uv, no GPU, no network, temp folders only).
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");

type Env = {
  name: string;
  python: string;
  lock: string;
  lockSha256: string;
  sizeBytes: number;
  indexUrl?: string[];
  extraIndexUrls?: string[];
  requires?: {
    gpu?: string;
    minComputeCap?: number;
    minDriver?: string;
    minRamGb?: number;
    minFreeDiskGb?: number;
    minVramMb?: number;
  };
  packages: unknown[];
};
type Result = {
  code: number;
  rows: { env: string; status: string; reason: string }[];
  results: { env: string; status: string; reason?: string }[];
  decisions: { id: string; role: string; reason: string }[];
  chosen: { role: string; pick: string; where: string; sizeBytes: number; note: string }[];
};
type Deps = Record<string, unknown>;
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  parseArgs: (argv: string[]) => {
    root: string;
    envs: string[];
    planOnly: boolean;
    strict: boolean;
    now: boolean;
    unknown: string[];
  };
  driverAtLeast: (driver: string, floor?: string) => boolean;
  guardEnv: (
    env: Env,
    facts: Record<string, unknown>,
    opts?: Record<string, unknown>,
  ) => { ok: boolean; reason?: string };
  trainingMode: (env: Record<string, string>) => string;
  lockSha256: (file: string, read?: (f: string, e: string) => string) => string;
  renderPlan: (rows: unknown[]) => string[];
  findUv: (deps: Deps) => string;
  uvChildEnv: (env?: Record<string, string>) => Record<string, string>;
  uvRunEnv: (root: string, env?: Record<string, string>) => Record<string, string>;
  uvCommands: (
    uv: string,
    env: Env,
    dir: string,
    lock: string,
    platform: string,
  ) => { label: string; args: string[] }[];
  main: (argv: string[], deps: Deps) => Result;
};

// One GB of disk is 1e9 bytes: the unit every floor and every printed size uses.
const GB = 1e9;
const text = "lock-body==1.0 \\\n    --hash=sha256:" + "a".repeat(64) + "\n";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

let tmp = "";
let repoRoot = "";
let manifestFile = "";
let friday = "";
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "friday-training-"));
  repoRoot = path.join(tmp, "repo");
  friday = path.join(tmp, "friday");
  mkdirSync(path.join(repoRoot, "config", "training-envs"), { recursive: true });
  mkdirSync(friday, { recursive: true });
  const mk = (n: string, extra: Partial<Env> = {}): Env => {
    const lock = `config/training-envs/${n}.lock.txt`;
    writeFileSync(path.join(repoRoot, lock), text);
    return {
      name: n,
      python: "3.14",
      lock,
      lockSha256: sha(text),
      sizeBytes: 2 * GB,
      indexUrl: [],
      extraIndexUrls: ["https://example.invalid/cpu"],
      packages: [{}, {}],
      ...extra,
    };
  };
  const envs = [
    mk("friday-train-brain", {
      requires: { gpu: "nvidia", minComputeCap: 7.5, minDriver: "527.41" },
      indexUrl: ["https://example.invalid/cu126"],
    }),
    // The CPU-torch envs need no card: 16 GB of memory and 25 GB of free disk (R10, as the shipped manifest).
    mk("friday-train-voice", { requires: { minRamGb: 16, minFreeDiskGb: 25 } }),
    mk("friday-train-memory", { requires: { minRamGb: 16, minFreeDiskGb: 25 } }),
  ];
  manifestFile = path.join(tmp, "training-envs.json");
  const liteKit = mk("friday-train-lite", { sizeBytes: GB / 10 });
  writeFileSync(manifestFile, JSON.stringify({ version: 1, envs, liteKit }));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

type Run = {
  result: Result;
  logs: string[];
  table: string[];
  calls: { label: string; args: string[] }[];
  tallies: { name: string; counts: Record<string, number>; rows: unknown }[];
};
function run(
  argv: string[],
  over: Deps = {},
  execStatus: (label: string) => number = () => 0,
): Run {
  const logs: string[] = [];
  const table: string[] = [];
  const calls: { label: string; args: string[] }[] = [];
  const tallies: Run["tallies"] = [];
  const result = kit.main([...argv, "--root", friday], {
    manifestFile,
    repoRoot,
    platform: "win32",
    env: {},
    uv: "C:\\tools\\uv.exe",
    freeBytes: 500 * GB,
    ramGb: 32,
    gpus: [
      {
        vendor: "nvidia",
        name: "RTX 2060",
        driver: "581.15",
        computeCap: "7.5",
        vramTotalMb: 6144,
      },
    ],
    now: () => 1_700_000_000_000,
    log: (m: string) => logs.push(m),
    out: (m: string) => table.push(m),
    exec: (label: string, args: string[]) => {
      calls.push({ label, args });
      return { status: execStatus(label) };
    },
    mkdir: (d: string, o: { recursive: boolean }) => mkdirSync(d, o),
    tally: (name: string, counts: Record<string, number>, o: { skippedRows: unknown }) => {
      tallies.push({ name, counts, rows: o.skippedRows });
      return true;
    },
    ...over,
  });
  return { result, logs, table, calls, tallies };
}

describe("arguments and pure helpers", () => {
  it("parses --root, --envs, --plan-only and --strict", () => {
    const a = kit.parseArgs([
      "--root",
      "D:\\F",
      "--envs",
      "Brain,voice",
      "--plan-only",
      "--strict",
      "--x",
    ]);
    expect(a).toEqual({
      root: "D:\\F",
      envs: ["brain", "voice"],
      planOnly: true,
      strict: true,
      now: false,
      unknown: ["--x"],
    });
    expect(kit.parseArgs(["--now"]).now).toBe(true);
    expect(kit.parseArgs(["--root=C:\\F"]).root).toBe("C:\\F");
  });

  it("compares driver versions part by part", () => {
    expect(kit.driverAtLeast("581.15")).toBe(true);
    expect(kit.driverAtLeast("527.41")).toBe(true);
    expect(kit.driverAtLeast("527.40")).toBe(false);
    expect(kit.driverAtLeast("472.12")).toBe(false);
    expect(kit.driverAtLeast("")).toBe(false);
    expect(kit.driverAtLeast("n/a")).toBe(false);
  });

  it("hashes a lock with LF line endings so a CRLF checkout matches", () => {
    const file = path.join(tmp, "x.lock");
    writeFileSync(file, "a==1\r\nb==2\r\n");
    expect(kit.lockSha256(file)).toBe(sha("a==1\nb==2\n"));
  });

  it("finds uv from FRIDAY_UV first, then the PATH", () => {
    const exists = (f: string) => ["/x/uv", "/bin/uv"].includes(f.replace(/\\/g, "/"));
    expect(
      kit.findUv({ env: { FRIDAY_UV: "/x/uv", PATH: "/bin" }, exists, platform: "linux" }),
    ).toBe("/x/uv");
    expect(kit.findUv({ env: { PATH: "/usr:/bin" }, exists, platform: "linux" })).toBe(
      path.join("/bin", "uv"),
    );
    expect(kit.findUv({ env: { PATH: "/usr" }, exists, platform: "linux" })).toBe("");
  });

  it("builds a venv on the lock minor of the manifest (uv never downloads one) and a hash-required, binary-only, no-deps install with the manifest indexes", () => {
    const env = JSON.parse(readFileSync(manifestFile, "utf8")).envs[0] as Env;
    const dir = "D:\\F\\training\\envs\\friday-train-brain";
    const steps = kit.uvCommands("uv", env, dir, "C:\\r\\lock.txt", "win32");
    const venv = steps[0] as { args: string[] };
    const install = steps[1] as { args: string[] };
    expect(venv.args).toEqual([
      "uv",
      "venv",
      "--quiet",
      "--relocatable",
      "--no-config",
      "--python",
      "3.14",
      "--no-python-downloads",
      "--allow-existing",
      dir,
    ]);
    // uv's own output stays out of the setup console (the FRIDAY row of the env is the progress; G37)
    expect(install.args).toContain("--quiet");
    expect(install.args).toEqual(
      expect.arrayContaining([
        "--require-hashes",
        "--no-deps",
        "--index-strategy",
        "unsafe-best-match",
        "--no-config",
      ]),
    );
    // no source distribution (and no PEP 517 build script) can run: binary wheels only
    const at = install.args.indexOf("--only-binary");
    expect(install.args.slice(at, at + 2)).toEqual(["--only-binary", ":all:"]);
    // uv exits 2 when --no-build comes with --only-binary (the 2026-12-05 owner log): --only-binary :all: alone forbids a source build
    expect(install.args).not.toContain("--no-build");
    expect(install.args).toContain(path.join(dir, "Scripts", "python.exe"));
    expect(install.args.join(" ")).toContain("--index-url https://example.invalid/cu126");
    expect(install.args.join(" ")).toContain("--extra-index-url https://example.invalid/cpu");
    expect(install.args.slice(-2)).toEqual(["-r", "C:\\r\\lock.txt"]);
  });
});

describe("the uv child environment", () => {
  it("drops every index and Python-mirror redirect (any case) and keeps the rest", () => {
    const clean = kit.uvChildEnv({
      PATH: "C:\\bin",
      UV_INDEX: "https://evil.invalid/simple",
      UV_INDEX_URL: "https://evil.invalid/simple",
      UV_INDEX_PRIVATE_TOKEN: "x",
      UV_DEFAULT_INDEX: "https://evil.invalid/simple",
      UV_EXTRA_INDEX_URL: "https://evil.invalid/simple",
      uv_python_install_mirror: "https://evil.invalid/py",
      UV_CACHE_DIR: "D:\\cache",
    });
    expect(clean).toEqual({ PATH: "C:\\bin", UV_CACHE_DIR: "D:\\cache" });
  });

  it("is what the default runner hands to uv", () => {
    const source = readFileSync(path.join(repo, "scripts/setup-training.cjs"), "utf8");
    expect(source).toContain("env: env || uvChildEnv()");
  });

  it("keeps uv's cache on the FRIDAY drive so it can hardlink, unless the owner set one (G36)", () => {
    const own = kit.uvRunEnv("D:\\FRIDAY", { PATH: "C:\\bin" });
    expect(own["UV_CACHE_DIR"]).toBe(path.join("D:\\FRIDAY", "cache", "uv"));
    expect(own["UV_NO_PROGRESS"]).toBe("1");
    const wins = kit.uvRunEnv("D:\\FRIDAY", { Uv_Cache_Dir: "E:\\mine", UV_INDEX_URL: "x" });
    expect(wins["UV_CACHE_DIR"]).toBeUndefined();
    expect(wins["Uv_Cache_Dir"]).toBe("E:\\mine");
    expect(wins["UV_INDEX_URL"]).toBeUndefined();
  });
});

describe("guards", () => {
  const brain = () => JSON.parse(readFileSync(manifestFile, "utf8")).envs[0] as Env;
  const gpu = (over = {}) => ({
    vendor: "nvidia",
    name: "RTX",
    driver: "581.15",
    computeCap: "7.5",
    vramTotalMb: 6144,
    ...over,
  });

  it("the brain env needs an NVIDIA card with capability 7.5 and driver 527.41", () => {
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu()] }).ok).toBe(true);
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [] }).reason).toMatch(
      /^no GPU available$/,
    );
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ computeCap: "6.1" })] }).reason,
    ).toMatch(/compute capability 7.5/);
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ driver: "516.94" })] }).reason,
    ).toMatch(/driver 527.41/);
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ computeCap: null })] }).ok,
    ).toBe(false);
  });

  it("free disk is 60 GB for the brain env and 25 GB for the CPU envs (the env size plus 20 GB when forced); an unreadable disk does not block", () => {
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    const good = [gpu()];
    expect(kit.guardEnv(brain(), { freeBytes: 60 * GB, gpus: good }).ok).toBe(true);
    const low = kit.guardEnv(brain(), { freeBytes: 59 * GB, gpus: good });
    expect(low.ok).toBe(false);
    expect(low.reason).toBe("not enough disk space: needs 60 GB, 59 GB free");
    expect(kit.guardEnv(voice, { freeBytes: 25 * GB, ramGb: 16 }).ok).toBe(true);
    expect(kit.guardEnv(voice, { freeBytes: 24 * GB, ramGb: 16 }).reason).toBe(
      "not enough disk space: needs 25 GB, 24 GB free",
    );
    expect(kit.guardEnv(voice, { freeBytes: null, gpus: good }).ok).toBe(true);
    const forced = { mode: "force" };
    expect(kit.guardEnv(voice, { freeBytes: 22 * GB + 1 }, forced).ok).toBe(true);
    expect(kit.guardEnv(voice, { freeBytes: 21 * GB }, forced).reason).toBe(
      "not enough disk space: needs 22 GB, 21 GB free",
    );
  });

  it("the brain env is on only with an NVIDIA card of 6 GB, capability 7.5 and driver 527.41; the CPU envs need memory and disk, not a card", () => {
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    const free = 500 * GB;
    expect(kit.guardEnv(brain(), { freeBytes: free, gpus: [] }).reason).toBe("no GPU available");
    // The CPU-torch envs run on a PC with no card, an AMD card or a weak NVIDIA card.
    for (const gpus of [
      [],
      [gpu({ vendor: "amd" })],
      [gpu({ vramTotalMb: 2048, computeCap: "6.1" })],
    ])
      expect(kit.guardEnv(voice, { freeBytes: free, ramGb: 16, gpus }).ok).toBe(true);
    const small = kit.guardEnv(brain(), { freeBytes: free, gpus: [gpu({ vramTotalMb: 4096 })] });
    expect(small.ok).toBe(false);
    expect(small.reason).toMatch(/needs an NVIDIA card with 5\.9 GB video memory/);
    expect(kit.guardEnv(brain(), { freeBytes: free, gpus: [gpu({ computeCap: "7.0" })] }).ok).toBe(
      false,
    );
    expect(kit.guardEnv(brain(), { freeBytes: free, gpus: [gpu({ driver: "520.00" })] }).ok).toBe(
      false,
    );
    // Memory: 16 GB for a CPU env; a figure that was not measured never leaves one out.
    expect(kit.guardEnv(voice, { freeBytes: free, ramGb: 8 }).reason).toBe(
      "needs 16 GB memory (this PC has 8 GB)",
    );
    // A "16 GB" PC reports 15.4 to 15.9 GB: 93% of the nominal memory counts as the whole.
    expect(kit.guardEnv(voice, { freeBytes: free, ramGb: 15.4 }).ok).toBe(true);
    expect(kit.guardEnv(voice, { freeBytes: free, ramGb: 14.5 }).ok).toBe(false);
    expect(kit.guardEnv(voice, { freeBytes: free }).ok).toBe(true);
    // Forced, the memory floor is waived too.
    expect(kit.guardEnv(voice, { freeBytes: free, ramGb: 8 }, { mode: "force" }).ok).toBe(true);
    // The CUDA 12.6 brain build has no Blackwell kernels: skipped by default, tried when forced.
    const cu126 = { ...brain(), torch: "2.14.1+cu126" };
    const blackwell = [gpu({ computeCap: "12.0", vramTotalMb: 16384 })];
    expect(kit.guardEnv(cu126, { freeBytes: free, gpus: blackwell }).reason).toMatch(/CUDA 12\.8/);
    expect(kit.guardEnv(cu126, { freeBytes: free, gpus: blackwell }, { mode: "force" }).ok).toBe(
      true,
    );
  });

  it("the LLaMA-Factory trainer needs 12 GB of video memory and 80 GB of free disk (its own `requires`)", () => {
    const trainer = {
      name: "friday-train-llamafactory",
      kit: "trainer",
      sizeBytes: 9 * GB,
      requires: { gpu: "nvidia", minVramMb: 12000, minFreeDiskGb: 80 },
    } as unknown as Env;
    const big = [gpu({ vramTotalMb: 12288 })];
    expect(kit.guardEnv(trainer, { freeBytes: 80 * GB, gpus: big }).ok).toBe(true);
    expect(kit.guardEnv(trainer, { freeBytes: 79 * GB, gpus: big }).reason).toBe(
      "not enough disk space: needs 80 GB, 79 GB free",
    );
    expect(kit.guardEnv(trainer, { freeBytes: 500 * GB, gpus: [gpu()] }).reason).toMatch(
      /needs an NVIDIA card with 11\.7 GB video memory/,
    );
    expect(kit.guardEnv(trainer, { freeBytes: 500 * GB, gpus: [] }).reason).toBe(
      "no GPU available",
    );
  });

  it("=0 turns the Full kit off, =1 forces it, anything else is the hardware decision", () => {
    expect(kit.trainingMode({ FRIDAY_SETUP_TRAINING: "0" })).toBe("off");
    expect(kit.trainingMode({ FRIDAY_SETUP_TRAINING: "1" })).toBe("force");
    expect(kit.trainingMode({})).toBe("auto");
    expect(kit.trainingMode({ FRIDAY_SETUP_TRAINING: "yes" })).toBe("auto");
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    const ok = { freeBytes: 500 * GB, gpus: [gpu()] };
    expect(kit.guardEnv(voice, ok, { mode: "off" }).reason).toBe(
      "turned off (FRIDAY_SETUP_TRAINING=0)",
    );
    // Forced: the 6 GB floor is waived, the brain env still needs an NVIDIA card with capability 7.5.
    const weak = { freeBytes: 500 * GB, gpus: [gpu({ vramTotalMb: 4096 })] };
    expect(kit.guardEnv(brain(), weak, { mode: "force" }).ok).toBe(true);
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [] }, { mode: "force" }).reason).toBe(
      "no GPU available",
    );
    expect(kit.guardEnv(voice, { freeBytes: 500 * GB, gpus: [] }, { mode: "force" }).ok).toBe(true);
  });

  it("the Lite kit needs no GPU, and only its own size plus 2 GB of disk", () => {
    const lite = {
      ...(JSON.parse(readFileSync(manifestFile, "utf8")).liteKit as Env),
      kit: "lite",
    };
    expect(kit.guardEnv(lite, { freeBytes: 3 * GB, gpus: [] }, { mode: "off" }).ok).toBe(true);
    expect(kit.guardEnv(lite, { freeBytes: 1 * GB, gpus: [] }).reason).toBe(
      "not enough disk space: needs 2.1 GB, 1 GB free",
    );
  });
});

describe("--plan-only", () => {
  it("prints env, python, size and status for every env and installs nothing", () => {
    const r = run(["--plan-only"], { gpus: [] });
    expect(r.calls).toEqual([]);
    expect(r.tallies).toEqual([]);
    expect(r.table[0]).toMatch(/^env\s+python\s+size\s+status$/);
    expect(r.table.join("\n")).toMatch(/friday-train-lite\s+3\.14\s+~100\.0 MB\s+will install/);
    // CPU-only: the brain env is not part of this PC's plan (no row, no SKIP line, no word of skipping); the CPU envs
    // and the Lite kit are. The reason is a quiet decision.
    expect(r.table.join("\n")).not.toMatch(/friday-train-brain|skipped/);
    expect(r.table.join("\n")).toMatch(/friday-train-voice\s+3\.14\s+~2\.0 GB\s+will install/);
    expect(r.result.rows.find((x) => x.env === "friday-train-brain")?.reason).toBe(
      "no GPU available",
    );
    expect(r.logs.join("\n")).not.toMatch(/SKIP|skipped/i);
    expect(r.result.decisions).toEqual([
      { id: "friday-train-brain", role: "training-kit", reason: "no GPU available" },
    ]);
    expect(r.result.chosen.map((x) => x.pick)).toEqual([
      "friday-train-voice",
      "friday-train-memory",
      "friday-train-lite",
    ]);
    expect(r.result.chosen[0]).toMatchObject({ role: "training-kit", sizeBytes: 2 * GB });
    expect(r.result.rows.map((x) => [x.env, x.status])).toEqual([
      ["friday-train-brain", "skipped"],
      ["friday-train-voice", "install"],
      ["friday-train-memory", "install"],
      ["friday-train-lite", "install"],
    ]);
    expect(r.result.code).toBe(0);
    expect(existsSync(path.join(friday, "training"))).toBe(false);
  });

  it("--envs picks by short or full name", () => {
    const r = run(["--plan-only", "--envs", "voice,friday-train-memory,nope"]);
    expect(r.result.rows.map((x) => x.env)).toEqual(["friday-train-voice", "friday-train-memory"]);
    expect(r.logs.join("\n")).toMatch(/unknown training environment "nope"/);
  });
});

describe("install", () => {
  it("creates the venv, installs from the lock, writes friday-env.json and tallies", () => {
    const r = run(["--envs", "voice"]);
    expect(r.calls.map((c) => c.label)).toEqual([
      "friday-train-voice venv",
      "friday-train-voice packages",
    ]);
    expect(r.calls[1]?.args).toContain(
      path.join(repoRoot, "config", "training-envs", "friday-train-voice.lock.txt"),
    );
    const record = JSON.parse(
      readFileSync(
        path.join(friday, "training", "envs", "friday-train-voice", "friday-env.json"),
        "utf8",
      ),
    );
    expect(record).toMatchObject({ name: "friday-train-voice", lockSha256: sha(text) });
    expect(new Date(record.installedAt).toISOString()).toBe(record.installedAt);
    expect(r.logs.some((l) => /^ok friday-train-voice: installed in \d+s/.test(l))).toBe(true);
    expect(r.tallies).toHaveLength(1);
    expect(r.tallies[0]?.name).toBe("training-envs");
    expect(r.tallies[0]?.counts).toMatchObject({ installed: 1, kept: 0, skipped: 0 });
    expect(r.result.code).toBe(0);
  });

  it("keeps an environment whose record matches the lock hash and whose Python exists", () => {
    const dir = path.join(friday, "training", "envs", "friday-train-voice");
    mkdirSync(path.join(dir, "Scripts"), { recursive: true });
    writeFileSync(path.join(dir, "Scripts", "python.exe"), "");
    writeFileSync(path.join(dir, "friday-env.json"), JSON.stringify({ lockSha256: sha(text) }));
    const r = run(["--envs", "voice"]);
    expect(r.calls).toEqual([]);
    expect(r.logs.join("\n")).not.toMatch(/already installed/);
    expect(r.tallies[0]?.counts).toMatchObject({ installed: 0, kept: 1 });
  });

  it("a lock that does not match the manifest aborts that env before any command runs", () => {
    writeFileSync(
      path.join(repoRoot, "config", "training-envs", "friday-train-voice.lock.txt"),
      `${text}tampered==9\n`,
    );
    const r = run(["--envs", "voice,memory"]);
    expect(r.calls.map((c) => c.label)).toEqual([
      "friday-train-memory venv",
      "friday-train-memory packages",
    ]);
    expect(r.logs.join("\n")).toMatch(
      /NOTE friday-train-voice: lock file .*does not match.*nothing was installed/,
    );
    expect(r.tallies[0]?.counts).toMatchObject({ installed: 1, skipped: 1 });
    expect(r.result.code).toBe(0);
    expect(run(["--envs", "voice", "--strict"]).result.code).toBe(1);
  });

  it("a failed uv step is a notice and exit 0 unless --strict; no env record is written", () => {
    const failing = (label: string) => (label.endsWith("packages") ? 2 : 0);
    const r = run(["--envs", "voice"], {}, failing);
    expect(r.logs.join("\n")).toMatch(
      /NOTE friday-train-voice: friday-train-voice packages failed \(exit 2\)/,
    );
    expect(r.result.code).toBe(0);
    expect(
      existsSync(path.join(friday, "training", "envs", "friday-train-voice", "friday-env.json")),
    ).toBe(false);
    expect(r.tallies[0]?.rows).toEqual([
      expect.objectContaining({ item: "Training kit friday-train-voice" }),
    ]);
    expect(run(["--envs", "voice", "--strict"], {}, failing).result.code).toBe(1);
    expect(
      run(["--envs", "voice"], { env: { FRIDAY_SETUP_STRICT: "1" } }, failing).result.code,
    ).toBe(1);
  });

  it("a missing uv is a notice that names the way to get it", () => {
    const r = run(["--envs", "voice"], { uv: "" });
    expect(r.calls).toEqual([]);
    expect(r.logs.join("\n")).toMatch(
      /NOTE friday-train-voice: uv was not found.*winget install astral-sh\.uv/,
    );
    expect(r.result.code).toBe(0);
  });

  it("a guard skip is SKIP, never a failure, even with --strict", () => {
    const r = run(["--strict"], { gpus: [], freeBytes: 500 * GB });
    // Not part of this PC's plan: no SKIP line, nothing installed for it, a decision on record, exit 0.
    expect(r.logs.join("\n")).not.toMatch(/SKIP|skipped/i);
    expect(r.result.decisions).toContainEqual({
      id: "friday-train-brain",
      role: "training-kit",
      reason: "no GPU available",
    });
    expect(r.calls.map((c) => c.label).some((l) => l.includes("brain"))).toBe(false);
    expect(r.result.code).toBe(0);
    const low = run(["--envs", "voice"], { freeBytes: 5 * GB });
    expect(low.logs.join("\n")).not.toMatch(/SKIP|skipped/i);
    expect(low.result.decisions).toEqual([
      {
        id: "friday-train-voice",
        role: "training-kit",
        reason: "not enough disk space: needs 22 GB, 5 GB free",
      },
    ]);
    expect(low.calls).toEqual([]);
  });

  it("an unreadable manifest or a missing --root is a notice and exit 0", () => {
    const logs: string[] = [];
    const bad = kit.main(["--root", friday], {
      manifestFile: path.join(tmp, "none.json"),
      log: (m: string) => logs.push(m),
    });
    expect(bad.code).toBe(0);
    expect(logs.join("\n")).toMatch(
      /NOTE training environments: config\/training-envs.json cannot be read/,
    );
    const noRoot = kit.main([], {
      manifestFile,
      defaultRoot: () => "",
      log: (m: string) => logs.push(m),
      out: () => {},
    });
    expect(noRoot.code).toBe(0);
    expect(logs.join("\n")).toMatch(/--root <FRIDAY folder> is required/);
  });
});

describe("the FRIDAY folder when none is named", () => {
  it("`npm run setup:training` and Doctor name no --root: the folder the other scripts use is taken", () => {
    const logs: string[] = [];
    const r = kit.main(["--plan-only"], {
      manifestFile,
      defaultRoot: () => friday,
      freeBytes: 60 * GB,
      gpus: [],
      log: (m: string) => logs.push(m),
      out: () => {},
    });
    expect(logs.join("\n")).not.toMatch(/--root <FRIDAY folder> is required/);
    expect(r.rows.length).toBeGreaterThan(0);
  });
});

describe("kit defaults (D-5)", () => {
  const statuses = (r: Run) =>
    r.result.rows.map((x) => `${x.env.replace("friday-train-", "")}:${x.status}`);

  it("a 6 GB NVIDIA PC with 60 GB free builds the Full and the Lite kit without any switch", () => {
    const r = run([], { freeBytes: 60 * GB });
    expect(statuses(r)).toEqual([
      "brain:install",
      "voice:install",
      "memory:install",
      "lite:install",
    ]);
    expect(r.calls.map((c) => c.label)).toContain("friday-train-lite packages");
  });

  it("59 GB free: the brain env is out (60 GB), the CPU envs stay (25 GB), the Lite kit installs", () => {
    const r = run([], { freeBytes: 59 * GB });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:install",
      "memory:install",
      "lite:install",
    ]);
    expect(r.result.rows[0]?.reason).toBe("not enough disk space: needs 60 GB, 59 GB free");
  });

  it("24 GB free: only the Lite kit is left, and nothing says it was skipped", () => {
    const r = run([], { freeBytes: 24 * GB });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:skipped",
      "memory:skipped",
      "lite:install",
    ]);
    expect(r.result.rows[1]?.reason).toBe("not enough disk space: needs 25 GB, 24 GB free");
    expect(r.logs.join("\n")).not.toMatch(/SKIP|skipped/i);
    expect(r.tallies[0]?.rows).toEqual([]);
    expect(r.tallies[0]?.counts["skipped"]).toBe(0);
  });

  it("8 GB of memory: the CPU envs are out with the memory reason, the Lite kit installs", () => {
    const r = run([], { ramGb: 8 });
    expect(statuses(r)).toEqual([
      "brain:install",
      "voice:skipped",
      "memory:skipped",
      "lite:install",
    ]);
    expect(r.result.rows[1]?.reason).toBe("needs 16 GB memory (this PC has 8 GB)");
  });

  it("a CPU-only 32 GB PC builds the CPU envs and the Lite kit, with no card, and prints nothing about the brain env", () => {
    const r = run([], { gpus: [] });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:install",
      "memory:install",
      "lite:install",
    ]);
    expect(r.logs.join("\n")).not.toMatch(/SKIP|skipped|brain/i);
    expect(r.tallies[0]?.rows).toEqual([]);
    expect(r.calls.some((c) => c.label.includes("brain"))).toBe(false);
    expect(r.calls.some((c) => c.label.includes("voice"))).toBe(true);
    expect(r.logs.at(-1)).toBe("training environments: 3 installed, 0 kept");
    expect(r.result.code).toBe(0);
  });

  it("FRIDAY_SETUP_TRAINING=0 turns the Full kit off, even on a PC that qualifies", () => {
    const r = run([], { env: { FRIDAY_SETUP_TRAINING: "0" } });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:skipped",
      "memory:skipped",
      "lite:install",
    ]);
    expect(r.result.rows[0]?.reason).toBe("turned off (FRIDAY_SETUP_TRAINING=0)");
  });

  it("FRIDAY_SETUP_TRAINING=1 forces the CPU envs on a PC without a card or memory; the brain env still needs one", () => {
    const r = run([], {
      gpus: [],
      ramGb: 8,
      freeBytes: 30 * GB,
      env: { FRIDAY_SETUP_TRAINING: "1" },
    });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:install",
      "memory:install",
      "lite:install",
    ]);
    expect(r.result.rows[0]?.reason).toBe("no GPU available");
  });

  it("naming an env with --envs asks for it, so a CPU-only PC still builds it", () => {
    const r = run(["--envs", "voice"], { gpus: [], freeBytes: 30 * GB });
    expect(statuses(r)).toEqual(["voice:install"]);
  });
});

describe("the real manifest", () => {
  it("plans every environment, LLaMA-Factory included, from the shipped manifest without touching the PC", () => {
    const logs: string[] = [];
    const table: string[] = [];
    const r = kit.main(["--root", friday, "--plan-only"], {
      repoRoot: repo,
      freeBytes: 500 * GB,
      ramGb: 32,
      gpus: [],
      log: (m: string) => logs.push(m),
      out: (m: string) => table.push(m),
    });
    expect(r.rows.map((x) => x.env)).toEqual([
      "friday-train-brain",
      "friday-train-voice",
      "friday-train-memory",
      "friday-train-llamafactory",
      "friday-train-lite",
    ]);
    // No card, 32 GB, lots of disk: the brain env and LLaMA-Factory are not part of this PC's plan (decisions only), the
    // CPU envs (16 GB of memory, 25 GB of disk) and the Lite kit are.
    expect(r.rows.map((x) => x.status)).toEqual([
      "skipped",
      "install",
      "install",
      "skipped",
      "install",
    ]);
    expect(r.rows[0]?.reason).toBe("no GPU available");
    expect(r.rows[3]?.reason).toBe("only with friday-train-brain (no GPU available)");
    expect(kit.renderPlan(r.rows)).toHaveLength(5);
    expect(table.join("\n")).not.toMatch(/skipped|llamafactory|friday-train-brain/);
    expect(logs.join("\n")).not.toMatch(/SKIP|skipped/i);
    expect(r.decisions.map((d) => d.id)).toEqual([
      "friday-train-brain",
      "friday-train-llamafactory",
    ]);
    // The shipped floors: the CPU envs 16 GB and 25 GB, LLaMA-Factory 12 GB of video memory and 80 GB of disk.
    const shipped = JSON.parse(readFileSync(path.join(repo, "config/training-envs.json"), "utf8"));
    for (const name of ["friday-train-voice", "friday-train-memory"])
      expect(shipped.envs.find((e: { name: string }) => e.name === name).requires).toEqual({
        minRamGb: 16,
        minFreeDiskGb: 25,
      });
    const lf = shipped.trainers.backends.find((b: { id: string }) => b.id === "llamafactory");
    expect(lf.install.requires).toEqual({ gpu: "nvidia", minVramMb: 12000, minFreeDiskGb: 80 });
  });
});

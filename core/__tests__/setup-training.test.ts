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
  requires?: { gpu: string; minComputeCap: number; minDriver: string };
  packages: unknown[];
};
type Result = {
  code: number;
  rows: { env: string; status: string; reason: string }[];
  results: { env: string; status: string; reason?: string }[];
};
type Deps = Record<string, unknown>;
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  parseArgs: (argv: string[]) => {
    root: string;
    envs: string[];
    planOnly: boolean;
    strict: boolean;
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

const GB = 1024 ** 3;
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
      requires: { gpu: "nvidia", minComputeCap: 7.5, minDriver: "525.60" },
      indexUrl: ["https://example.invalid/cu126"],
    }),
    mk("friday-train-voice"),
    mk("friday-train-memory"),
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
      unknown: ["--x"],
    });
    expect(kit.parseArgs(["--root=C:\\F"]).root).toBe("C:\\F");
  });

  it("compares driver versions part by part", () => {
    expect(kit.driverAtLeast("581.15")).toBe(true);
    expect(kit.driverAtLeast("525.60")).toBe(true);
    expect(kit.driverAtLeast("525.59")).toBe(false);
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

  it("the brain env needs an NVIDIA card with capability 7.5 and driver 525.60", () => {
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu()] }).ok).toBe(true);
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [] }).reason).toMatch(
      /^no GPU available$/,
    );
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ computeCap: "6.1" })] }).reason,
    ).toMatch(/compute capability 7.5/);
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ driver: "516.94" })] }).reason,
    ).toMatch(/driver 525.60/);
    expect(
      kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu({ computeCap: null })] }).ok,
    ).toBe(false);
  });

  it("free disk must be 60 GB by default (the env size plus 20 GB when forced); an unreadable disk does not block", () => {
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    const good = [gpu()];
    expect(kit.guardEnv(voice, { freeBytes: 60 * GB, gpus: good }).ok).toBe(true);
    const low = kit.guardEnv(voice, { freeBytes: 59 * GB, gpus: good });
    expect(low.ok).toBe(false);
    expect(low.reason).toBe("not enough disk space: needs 60 GB, 59 GB free");
    expect(kit.guardEnv(voice, { freeBytes: null, gpus: good }).ok).toBe(true);
    const forced = { mode: "force" };
    expect(kit.guardEnv(voice, { freeBytes: 22 * GB + 1 }, forced).ok).toBe(true);
    expect(kit.guardEnv(voice, { freeBytes: 21 * GB }, forced).reason).toBe(
      "not enough disk space: needs 22 GB, 21 GB free",
    );
  });

  it("the Full kit is on by default only with an NVIDIA card of 6 GB, capability 7.5 and driver 525.60", () => {
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    const free = 500 * GB;
    // CPU-only: every Full env says exactly "no GPU available", the CPU torch ones included.
    for (const e of [brain(), voice]) {
      expect(kit.guardEnv(e, { freeBytes: free, gpus: [] }).reason).toBe("no GPU available");
    }
    // Not NVIDIA (AMD/Intel cards are not read here) is the same as no card.
    expect(kit.guardEnv(voice, { freeBytes: free, gpus: [gpu({ vendor: "amd" })] }).reason).toBe(
      "no GPU available",
    );
    expect(kit.guardEnv(voice, { freeBytes: free, gpus: [gpu()] }).ok).toBe(true);
    const small = kit.guardEnv(brain(), { freeBytes: free, gpus: [gpu({ vramTotalMb: 4096 })] });
    expect(small.ok).toBe(false);
    expect(small.reason).toMatch(/needs an NVIDIA card with 5\.9 GB video memory/);
    expect(kit.guardEnv(voice, { freeBytes: free, gpus: [gpu({ vramTotalMb: null })] }).ok).toBe(
      false,
    );
    expect(kit.guardEnv(voice, { freeBytes: free, gpus: [gpu({ computeCap: "7.0" })] }).ok).toBe(
      false,
    );
    expect(kit.guardEnv(voice, { freeBytes: free, gpus: [gpu({ driver: "520.00" })] }).ok).toBe(
      false,
    );
    // The CUDA 12.6 brain build has no Blackwell kernels: skipped by default, tried when forced.
    const cu126 = { ...brain(), torch: "2.14.1+cu126" };
    const blackwell = [gpu({ computeCap: "12.0", vramTotalMb: 16384 })];
    expect(kit.guardEnv(cu126, { freeBytes: free, gpus: blackwell }).reason).toMatch(/CUDA 12\.8/);
    expect(kit.guardEnv(cu126, { freeBytes: free, gpus: blackwell }, { mode: "force" }).ok).toBe(
      true,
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
    expect(r.table.join("\n")).toMatch(/friday-train-lite\s+3\.14\s+~107\.4 MB\s+will install/);
    expect(r.table.join("\n")).toMatch(/friday-train-brain\s+3\.14\s+~2\.1 GB\s+skipped by plan/);
    expect(r.result.rows.find((x) => x.env === "friday-train-brain")?.reason).toBe(
      "no GPU available",
    );
    expect(r.logs.join("\n")).toMatch(/SKIP friday-train-brain: no GPU available$/m);
    // CPU-only: the whole Full kit skips, the Lite kit stays on.
    expect(r.result.rows.map((x) => [x.env, x.status])).toEqual([
      ["friday-train-brain", "skipped"],
      ["friday-train-voice", "skipped"],
      ["friday-train-memory", "skipped"],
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
    expect(r.logs.join("\n")).toMatch(/ok friday-train-voice: already installed/);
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
    expect(r.logs.join("\n")).toMatch(/SKIP friday-train-brain: no GPU available/);
    expect(r.calls.map((c) => c.label).some((l) => l.includes("brain"))).toBe(false);
    expect(r.result.code).toBe(0);
    const low = run(["--envs", "voice"], { freeBytes: 5 * GB });
    expect(low.logs.join("\n")).toMatch(
      /SKIP friday-train-voice: not enough disk space: needs 22 GB, 5 GB free/,
    );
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

  it("59 GB free: every Full env says not enough disk space, the Lite kit still installs", () => {
    const r = run([], { freeBytes: 59 * GB });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:skipped",
      "memory:skipped",
      "lite:install",
    ]);
    expect(r.result.rows[0]?.reason).toBe("not enough disk space: needs 60 GB, 59 GB free");
  });

  it("a CPU-only PC skips the Full kit with `no GPU available` and keeps the Lite kit", () => {
    const r = run([], { gpus: [] });
    expect(statuses(r)).toEqual([
      "brain:skipped",
      "voice:skipped",
      "memory:skipped",
      "lite:install",
    ]);
    expect(r.logs.filter((l) => /^SKIP .*: no GPU available$/.test(l))).toHaveLength(3);
    // the closing table names each skipped env by the kit: `Training kit friday-train-brain  skipped: no GPU available`
    expect(r.tallies[0]?.rows).toEqual([
      { item: "Training kit friday-train-brain", reason: "no GPU available" },
      { item: "Training kit friday-train-voice", reason: "no GPU available" },
      { item: "Training kit friday-train-memory", reason: "no GPU available" },
    ]);
    expect(r.calls.some((c) => c.label.includes("brain") || c.label.includes("voice"))).toBe(false);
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

  it("FRIDAY_SETUP_TRAINING=1 forces the CPU envs on a PC without a card; the brain env still needs one", () => {
    const r = run([], { gpus: [], freeBytes: 30 * GB, env: { FRIDAY_SETUP_TRAINING: "1" } });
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
    // No card: the Full kit is skipped with the exact words, LLaMA-Factory waits for the brain env, the Lite kit installs.
    expect(r.rows.map((x) => x.status)).toEqual([
      "skipped",
      "skipped",
      "skipped",
      "skipped",
      "install",
    ]);
    expect(r.rows.slice(0, 3).every((x) => x.reason === "no GPU available")).toBe(true);
    expect(r.rows[3]?.reason).toBe("only with friday-train-brain (no GPU available)");
    expect(kit.renderPlan(r.rows)).toHaveLength(7);
  });
});

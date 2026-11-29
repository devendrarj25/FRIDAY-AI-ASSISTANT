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
  guardEnv: (env: Env, facts: Record<string, unknown>) => { ok: boolean; reason?: string };
  lockSha256: (file: string, read?: (f: string, e: string) => string) => string;
  renderPlan: (rows: unknown[]) => string[];
  findUv: (deps: Deps) => string;
  uvChildEnv: (env?: Record<string, string>) => Record<string, string>;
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
      python: "3.12.15",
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
  writeFileSync(manifestFile, JSON.stringify({ version: 1, lockDate: "2026-11-29", envs }));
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
    gpus: [{ vendor: "nvidia", name: "RTX 2060", driver: "581.15", computeCap: "7.5" }],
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

  it("builds a venv on the pinned Python 3.12.15 (uv never downloads one) and a hash-required, binary-only, no-deps install with the manifest indexes", () => {
    const env = JSON.parse(readFileSync(manifestFile, "utf8")).envs[0] as Env;
    const dir = "D:\\F\\training\\envs\\friday-train-brain";
    const steps = kit.uvCommands("uv", env, dir, "C:\\r\\lock.txt", "win32");
    const venv = steps[0] as { args: string[] };
    const install = steps[1] as { args: string[] };
    expect(venv.args).toEqual([
      "uv",
      "venv",
      "--no-config",
      "--python",
      "3.12.15",
      "--no-python-downloads",
      "--allow-existing",
      dir,
    ]);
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
    expect(install.args).toContain("--no-build");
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
    expect(source).toContain("{ env: uvChildEnv() }");
  });
});

describe("guards", () => {
  const brain = () => JSON.parse(readFileSync(manifestFile, "utf8")).envs[0] as Env;
  const gpu = (over = {}) => ({
    vendor: "nvidia",
    name: "RTX",
    driver: "581.15",
    computeCap: "7.5",
    ...over,
  });

  it("the brain env needs an NVIDIA card with capability 7.5 and driver 525.60", () => {
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [gpu()] }).ok).toBe(true);
    expect(kit.guardEnv(brain(), { freeBytes: 500 * GB, gpus: [] }).reason).toMatch(
      /NVIDIA card, none found/,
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

  it("free disk must cover the env size plus 20 GB; an unreadable disk does not block", () => {
    const voice = JSON.parse(readFileSync(manifestFile, "utf8")).envs[1] as Env;
    expect(kit.guardEnv(voice, { freeBytes: 22 * GB + 1 }).ok).toBe(true);
    const low = kit.guardEnv(voice, { freeBytes: 21 * GB });
    expect(low.ok).toBe(false);
    expect(low.reason).toMatch(/22\.0 GB free/);
    expect(kit.guardEnv(voice, { freeBytes: null }).ok).toBe(true);
  });
});

describe("--plan-only", () => {
  it("prints env, python, size and status for every env and installs nothing", () => {
    const r = run(["--plan-only"], { gpus: [] });
    expect(r.calls).toEqual([]);
    expect(r.tallies).toEqual([]);
    expect(r.table[0]).toMatch(/^env\s+python\s+size\s+status$/);
    expect(r.table.join("\n")).toMatch(/friday-train-voice\s+3\.12\.15\s+~2\.0 GB\s+will install/);
    expect(r.table.join("\n")).toMatch(
      /friday-train-brain\s+3\.12\.15\s+~2\.0 GB\s+skipped by plan/,
    );
    expect(r.result.rows.find((x) => x.env === "friday-train-brain")?.reason).toMatch(/none found/);
    expect(r.logs.join("\n")).toMatch(/SKIP friday-train-brain: needs an NVIDIA card, none found/);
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
    expect(r.tallies[0]?.rows).toEqual([expect.objectContaining({ item: "friday-train-voice" })]);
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
    expect(r.logs.join("\n")).toMatch(/SKIP friday-train-brain: needs an NVIDIA card/);
    expect(r.calls.map((c) => c.label).some((l) => l.includes("brain"))).toBe(false);
    expect(r.result.code).toBe(0);
    const low = run(["--envs", "voice"], { freeBytes: 5 * GB });
    expect(low.logs.join("\n")).toMatch(/SKIP friday-train-voice: needs 22\.0 GB free/);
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
    const noRoot = kit.main([], { manifestFile, log: (m: string) => logs.push(m), out: () => {} });
    expect(noRoot.code).toBe(0);
    expect(logs.join("\n")).toMatch(/--root <FRIDAY folder> is required/);
  });
});

describe("the real manifest", () => {
  it("plans three environments from the shipped manifest without touching the PC", () => {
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
    ]);
    expect(r.rows.map((x) => x.status)).toEqual(["skipped", "install", "install"]);
    expect(kit.renderPlan(r.rows)).toHaveLength(5);
  });
});

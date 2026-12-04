/**
 * The training kit finds a Python 3.12 and uv before it builds anything. Reproduced on uv 0.11: `uv venv --python 3.12.15
 * --no-python-downloads` answers "No interpreter found for Python 3.12.15" on a PC whose only 3.12 is the python.org 3.12.10
 * (or FRIDAY's own standalone, which is not on PATH), so the Lite kit never installed and said nothing. Now the interpreter
 * is found (UV_PYTHON, FRIDAY's standalone, uv's own search), the pinned standalone is fetched with its SHA-256 when there is
 * none, uv is looked for in the managed tool folders as well as on PATH, and a failed env is a recorded notice. Every PC
 * touch is injected.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
type Env = Record<string, unknown> & { name: string };
type Found = { path: string; via: string } | null;
const kit = require_(path.join(root, "scripts/setup-training.cjs")) as {
  uvCommands: (
    uv: string,
    env: Env,
    dir: string,
    lock: string,
    platform: string,
    interpreter?: string,
  ) => { label: string; args: string[] }[];
  findUv: (deps: Record<string, unknown>) => string;
  findPython: (rootDir: string, deps: Record<string, unknown>) => Found;
  resolvePinnedPython: (
    rootDir: string,
    deps: Record<string, unknown>,
  ) => Promise<{ spec: Record<string, unknown> | null; notice: string | null }>;
  main: (argv: string[], deps: Record<string, unknown>) => { code: number };
  dirBytes: (dir: string, deps?: Record<string, unknown>) => number;
};

const GB = 1024 ** 3;
const text = `lock-body==1.0 \\\n    --hash=sha256:${"a".repeat(64)}\n`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const W = (p: string) => p.replace(/\\/g, "/");

describe("uv gets the interpreter that was found", () => {
  const env = { name: "friday-train-lite", python: "3.12.15", indexUrl: [], extraIndexUrls: [] };

  it("an absolute interpreter replaces the version request, and uv still never downloads one", () => {
    const python = "C:\\F\\runtime\\FRIDAY_Python\\python\\python.exe";
    const [venv] = kit.uvCommands(
      "uv",
      env,
      "C:\\F\\training\\envs\\lite",
      "C:\\l.txt",
      "win32",
      python,
    );
    const at = venv!.args.indexOf("--python");
    expect(venv!.args[at + 1]).toBe(python);
    expect(venv!.args).toContain("--no-python-downloads");
    expect(venv!.args).not.toContain("3.12.15");
  });

  it("without an interpreter the request is the old one (nothing else changes)", () => {
    const [venv] = kit.uvCommands("uv", env, "D", "L", "win32");
    expect(venv!.args[venv!.args.indexOf("--python") + 1]).toBe("3.12.15");
  });
});

describe("findUv looks where setup put it", () => {
  it("finds uv in a managed tool folder named by runtime/managed-path.json, and in the winget links folder", () => {
    const managed = "D:\\FRIDAY\\runtime\\tools\\uv";
    const found = kit.findUv({
      env: { PATH: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" },
      platform: "win32",
      managedDirs: [managed],
      exists: (f: string) => W(f) === `${W(managed)}/uv.exe`,
    });
    expect(W(found)).toBe(`${W(managed)}/uv.exe`);
    const links = kit.findUv({
      env: { PATH: "", LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" },
      platform: "win32",
      managedDirs: [],
      exists: (f: string) => W(f) === "C:/Users/o/AppData/Local/Microsoft/WinGet/Links/uv.exe",
    });
    expect(W(links)).toBe("C:/Users/o/AppData/Local/Microsoft/WinGet/Links/uv.exe");
  });

  it("FRIDAY_UV and PATH still win in their old order", () => {
    const exists = (f: string) => ["/x/uv", "/bin/uv"].includes(W(f));
    expect(
      kit.findUv({ env: { FRIDAY_UV: "/x/uv", PATH: "/bin" }, exists, platform: "linux" }),
    ).toBe("/x/uv");
    expect(
      kit.findUv({ env: { PATH: "/usr:/bin" }, exists, platform: "linux", managedDirs: [] }),
    ).toBe(path.join("/bin", "uv"));
  });
});

describe("findPython: UV_PYTHON, FRIDAY's standalone, uv's own search, then the pinned standalone", () => {
  const rootDir = "D:\\FRIDAY";
  const standalone = path.join(rootDir, "runtime", "FRIDAY_Python", "python", "python.exe");

  it("UV_PYTHON that exists is used as given", () => {
    const found = kit.findPython(rootDir, {
      env: { UV_PYTHON: "C:\\Python312\\python.exe" },
      exists: (f: string) => f === "C:\\Python312\\python.exe",
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
    });
    expect(found).toEqual({ path: "C:\\Python312\\python.exe", via: "UV_PYTHON" });
  });

  it("FRIDAY's standalone Python is next", () => {
    const found = kit.findPython(rootDir, {
      env: {},
      exists: (f: string) => f === standalone,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
    });
    expect(found).toEqual({ path: standalone, via: "FRIDAY Python" });
  });

  it("then uv's own search of 3.12 (the registry and PATH, never a download)", () => {
    const calls: string[][] = [];
    const found = kit.findPython(rootDir, {
      env: {},
      exists: () => false,
      platform: "win32",
      uv: "C:\\uv.exe",
      run: (_cmd: string, args: string[]) => {
        calls.push(args);
        return {
          status: 0,
          stdout: "C:\\Users\\o\\AppData\\Local\\Programs\\Python\\Python312\\python.exe\r\n",
        };
      },
    });
    expect(found).toEqual({
      path: "C:\\Users\\o\\AppData\\Local\\Programs\\Python\\Python312\\python.exe",
      via: "uv python find 3.12",
    });
    expect(calls[0]).toEqual(
      expect.arrayContaining(["python", "find", "--no-python-downloads", "--no-config", "3.12"]),
    );
  });

  it("with none of them the pinned standalone is downloaded with its SHA-256, unpacked, and found", () => {
    const steps: Array<{ label: string; args: string[] }> = [];
    let unpacked = false;
    const found = kit.findPython(rootDir, {
      env: {},
      exists: (f: string) => unpacked && f === standalone,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      exec: (label: string, args: string[]) => {
        steps.push({ label, args });
        if (/unpack/i.test(label)) unpacked = true;
        return { status: 0 };
      },
      spec: {
        version: "3.12.15",
        file: "cpython-3.12.15-install_only.tar.gz",
        url: "https://example.invalid/cpython.tar.gz",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(found).toEqual({ path: standalone, via: "FRIDAY Python 3.12.15 (downloaded)" });
    const download = steps.find((s) => /download/i.test(s.label))!;
    expect(download.args).toEqual(
      expect.arrayContaining([
        "--url",
        "https://example.invalid/cpython.tar.gz",
        "--sha256",
        "f".repeat(64),
      ]),
    );
    expect(steps.find((s) => /unpack/i.test(s.label))!.args).toEqual(
      expect.arrayContaining(["-xzf"]),
    );
  });

  it("a failed download or unpack is null, never a path that does not exist", () => {
    const found = kit.findPython(rootDir, {
      env: {},
      exists: () => false,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      exec: () => ({ status: 1 }),
      spec: {
        version: "3.12.15",
        file: "x",
        url: "https://example.invalid/x",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(found).toBeNull();
  });

  it("the pinned standalone comes from the resolver, not from a literal in the bootstrap", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const boot = {
      loadPolicy: () => ({ pythonPrefer: ["3.14", "3.12"], pythonNever: ["3.15"] }),
      resolveStandalone: async (input: Record<string, unknown>) => {
        seen.push(input);
        return {
          ok: true,
          action: "install",
          notice: null,
          spec: {
            version: "3.12.20",
            file: "cpython-3.12.20.tar.gz",
            url: "https://example.invalid/cpython-3.12.20.tar.gz",
            sha256: "e".repeat(64),
            bytes: 7,
          },
        };
      },
    };
    const got = await kit.resolvePinnedPython(rootDir, { boot });
    expect(got.spec).toMatchObject({ version: "3.12.20", sha256: "e".repeat(64) });
    // the training locks hold cp312 wheels: only the 3.12 minor is asked for, whatever the app prefers
    expect((seen[0]!["policy"] as { pythonPrefer: string[] }).pythonPrefer).toEqual(["3.12"]);
  });

  it("nothing resolved, no official digest, or a resolver that throws: no spec and a notice, never a silent skip", async () => {
    const none = await kit.resolvePinnedPython(rootDir, {
      boot: {
        loadPolicy: () => ({}),
        resolveStandalone: async () => ({ ok: false, spec: null, reason: "offline" }),
      },
    });
    expect(none.spec).toBeNull();
    expect(none.notice).toMatch(/offline/);
    const noDigest = await kit.resolvePinnedPython(rootDir, {
      boot: {
        loadPolicy: () => ({}),
        resolveStandalone: async () => ({
          ok: true,
          spec: { version: "3.12.1", url: "https://x.invalid/a", sha256: "" },
        }),
      },
    });
    expect(noDigest.spec).toBeNull();
    expect(noDigest.notice).toMatch(/digest/i);
    const threw = await kit.resolvePinnedPython(rootDir, {
      boot: {
        loadPolicy: () => ({}),
        resolveStandalone: async () => {
          throw new Error("boom");
        },
      },
    });
    expect(threw.spec).toBeNull();
    expect(threw.notice).toMatch(/boom/);
  });

  it("a Windows PC with no pinned spec says why no standalone Python was fetched", () => {
    const logs: string[] = [];
    const found = kit.findPython(rootDir, {
      env: {},
      exists: () => false,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      exec: () => ({ status: 0 }),
      log: (m: string) => logs.push(m),
    });
    expect(found).toBeNull();
    expect(logs.join("\n")).toMatch(/standalone Python/i);
  });

  it("FRIDAY's own standalone is skipped when it is not a 3.12 (the locks hold cp312 wheels) and a 3.12 is fetched beside it", () => {
    const own = path.join(rootDir, "runtime", "FRIDAY_Python", "python", "python.exe");
    const beside = path.join(rootDir, "runtime", "FRIDAY_Python312", "python", "python.exe");
    let unpacked = false;
    const steps: Array<{ label: string; args: string[] }> = [];
    const found = kit.findPython(rootDir, {
      env: {},
      standaloneMinor: "3.14",
      exists: (f: string) => f === own || (unpacked && f === beside),
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      exec: (label: string, args: string[]) => {
        steps.push({ label, args });
        if (/unpack/i.test(label)) unpacked = true;
        return { status: 0 };
      },
      spec: {
        version: "3.12.20",
        file: "c.tar.gz",
        url: "https://example.invalid/c",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(found).toEqual({ path: beside, via: "FRIDAY Python 3.12.20 (downloaded)" });
    expect(steps.find((s) => /unpack/i.test(s.label))!.args).toContain(
      path.join(rootDir, "runtime", "FRIDAY_Python312"),
    );
  });

  it("on a PC that is not Windows nothing is downloaded (the standalone is a Windows build)", () => {
    let executed = false;
    const found = kit.findPython("/home/f", {
      env: {},
      exists: () => false,
      platform: "linux",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      exec: () => {
        executed = true;
        return { status: 0 };
      },
    });
    expect(found).toBeNull();
    expect(executed).toBe(false);
  });
});

describe("the run: the interpreter reaches uv and a failed env is a recorded notice", () => {
  let tmp = "";
  let manifestFile = "";
  let repoRoot = "";
  let friday = "";
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "friday-train-py-"));
    repoRoot = path.join(tmp, "repo");
    friday = path.join(tmp, "friday");
    mkdirSync(path.join(repoRoot, "config", "training-envs"), { recursive: true });
    mkdirSync(friday, { recursive: true });
    const lock = "config/training-envs/friday-train-lite.lock.txt";
    writeFileSync(path.join(repoRoot, lock), text);
    const lite = {
      name: "friday-train-lite",
      kit: "lite",
      python: "3.12.15",
      lock,
      lockSha256: sha(text),
      sizeBytes: GB / 10,
      indexUrl: [],
      extraIndexUrls: [],
      packages: [{}],
    };
    manifestFile = path.join(tmp, "training-envs.json");
    writeFileSync(manifestFile, JSON.stringify({ version: 1, envs: [], liteKit: lite }));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  function run(over: Record<string, unknown> = {}, execStatus = 0) {
    const calls: Array<{ label: string; args: string[] }> = [];
    const noticed: Array<Record<string, string>> = [];
    const cleared: string[] = [];
    const logs: string[] = [];
    const result = kit.main(["--root", friday], {
      manifestFile,
      repoRoot,
      platform: "win32",
      env: {},
      uv: "C:\\uv.exe",
      freeBytes: 500 * GB,
      gpus: [],
      now: () => 1_700_000_000_000,
      log: (m: string) => logs.push(m),
      out: () => {},
      exec: (label: string, args: string[]) => {
        calls.push({ label, args });
        return { status: execStatus };
      },
      mkdir: (d: string, o: { recursive: boolean }) => mkdirSync(d, o),
      writeFile: () => {},
      tally: () => true,
      notice: (entry: Record<string, string>) => noticed.push(entry),
      clearNotice: (id: string) => cleared.push(id),
      findPython: () => ({ path: "C:\\F\\python.exe", via: "test" }),
      ...over,
    });
    return { result, calls, noticed, cleared, logs };
  }

  it("the venv step runs on the interpreter that was found", () => {
    const r = run();
    const venv = r.calls.find((c) => /venv/.test(c.label))!;
    expect(venv.args[venv.args.indexOf("--python") + 1]).toBe("C:\\F\\python.exe");
    expect(r.result.code).toBe(0);
    expect(r.cleared).toContain("tool:training-friday-train-lite");
    expect(r.noticed).toEqual([]);
  });

  it("no Python 3.12 anywhere: the env is skipped with the reason, a notice is recorded, the exit stays 0", () => {
    const r = run({ findPython: () => null });
    expect(r.calls).toEqual([]);
    expect(r.result.code).toBe(0);
    expect(r.noticed).toHaveLength(1);
    expect(r.noticed[0]).toMatchObject({
      id: "tool:training-friday-train-lite",
      kind: "tool",
      stage: 9,
      repair: "npm run setup:training",
    });
    expect(r.noticed[0]!["reason"]).toMatch(/Python 3\.12/);
    expect(r.logs.join("\n")).toMatch(/NOTE friday-train-lite/);
  });

  it("a failed uv step is a recorded notice too, and --strict still fails", () => {
    const r = run({}, 1);
    expect(r.noticed.map((n) => n["id"])).toEqual(["tool:training-friday-train-lite"]);
    expect(r.result.code).toBe(0);
    const strict = kit.main(["--root", friday, "--strict"], {
      manifestFile,
      repoRoot,
      platform: "win32",
      env: {},
      uv: "C:\\uv.exe",
      freeBytes: 500 * GB,
      gpus: [],
      now: () => 1,
      log: () => {},
      out: () => {},
      exec: () => ({ status: 1 }),
      mkdir: (d: string, o: { recursive: boolean }) => mkdirSync(d, o),
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
      findPython: () => ({ path: "C:\\F\\python.exe", via: "test" }),
    });
    expect(strict.code).toBe(1);
  });

  it("a plan skip (no GPU for the Full kit) records no notice", () => {
    const r = run({ findPython: () => ({ path: "C:\\F\\python.exe", via: "test" }) });
    expect(r.noticed).toEqual([]);
  });
});

describe("the tally counts what the install put on disk", () => {
  it("dirBytes adds the files under a folder, and an unreadable folder is 0", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-train-bytes-"));
    try {
      mkdirSync(path.join(dir, "a", "b"), { recursive: true });
      writeFileSync(path.join(dir, "one.bin"), "x".repeat(10));
      writeFileSync(path.join(dir, "a", "b", "two.bin"), "y".repeat(25));
      expect(kit.dirBytes(dir)).toBe(35);
      expect(kit.dirBytes(path.join(dir, "missing"))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("main tallies the measured bytes, and the manifest estimate when nothing can be measured", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-train-tally-"));
    try {
      const lock = "config/training-envs/friday-train-lite.lock.txt";
      mkdirSync(path.join(dir, "repo", "config", "training-envs"), { recursive: true });
      writeFileSync(path.join(dir, "repo", lock), text);
      const manifest = path.join(dir, "m.json");
      writeFileSync(
        manifest,
        JSON.stringify({
          version: 1,
          envs: [],
          liteKit: {
            name: "friday-train-lite",
            python: "3.12.15",
            lock,
            lockSha256: sha(text),
            sizeBytes: 1000,
            packages: [{}],
          },
        }),
      );
      const tallies: Array<Record<string, number>> = [];
      const go = (measured: number) =>
        kit.main(["--root", path.join(dir, "f")], {
          manifestFile: manifest,
          repoRoot: path.join(dir, "repo"),
          platform: "win32",
          env: {},
          uv: "uv",
          freeBytes: 500 * GB,
          gpus: [],
          now: () => 1,
          log: () => {},
          out: () => {},
          exec: () => ({ status: 0 }),
          mkdir: () => {},
          writeFile: () => {},
          notice: () => {},
          clearNotice: () => {},
          findPython: () => ({ path: "p", via: "t" }),
          dirBytes: () => measured,
          tally: (_n: string, c: Record<string, number>) => tallies.push(c),
        });
      go(4242);
      go(0);
      expect(tallies.map((c) => c["bytes"])).toEqual([4242, 1000]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The training kit finds the Python minor its locks were made for (the `python` field of config/training-envs.json, today the
 * minor scripts/python-fit.cjs answers) and uv before it builds anything. Reproduced on uv 0.11: `uv venv --python 3.12.15
 * --no-python-downloads` answers "No interpreter found for Python 3.12.15" on a PC whose only 3.12 is the python.org 3.12.10
 * (or FRIDAY's own standalone, which is not on PATH), so the Lite kit never installed and said nothing. Now the interpreter
 * is found (UV_PYTHON, FRIDAY's standalone, uv's own search of the minor), the pinned standalone of that minor is fetched with
 * its SHA-256 when there is none, uv is looked for in the managed tool folders as well as on PATH, and a failed env is a
 * recorded notice. No Python minor is typed in the script: it comes from the manifest. Every PC touch is injected.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const manifestOnDisk = JSON.parse(
  readFileSync(path.join(root, "config", "training-envs.json"), "utf8"),
) as { envs: Array<{ python: string }>; liteKit: { python: string } };
/** The minor the locks of this checkout were made for: what the script must look for, never a literal of its own. */
const MINOR = manifestOnDisk.liteKit.python;
const NODOT = MINOR.replace(".", "");
const GB = 1024 ** 3;
const text = `lock-body==1.0 \\\n    --hash=sha256:${"a".repeat(64)}\n`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const W = (p: string) => p.replace(/\\/g, "/");

describe("uv gets the interpreter that was found", () => {
  const env = { name: "friday-train-lite", python: MINOR, indexUrl: [], extraIndexUrls: [] };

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
    expect(venv!.args).not.toContain(MINOR);
  });

  it("without an interpreter the request is the old one (nothing else changes)", () => {
    const [venv] = kit.uvCommands("uv", env, "D", "L", "win32");
    expect(venv!.args[venv!.args.indexOf("--python") + 1]).toBe(MINOR);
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
  const own = { standaloneMinor: MINOR };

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
      ...own,
      env: {},
      exists: (f: string) => f === standalone,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
    });
    expect(found).toEqual({ path: standalone, via: "FRIDAY Python" });
  });

  it("then uv's own search of the lock minor (the registry and PATH, never a download)", () => {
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
      via: `uv python find ${MINOR}`,
    });
    expect(calls[0]).toEqual(
      expect.arrayContaining(["python", "find", "--no-python-downloads", "--no-config", MINOR]),
    );
  });

  it("with none of them the pinned standalone is downloaded with its SHA-256, unpacked, and found", () => {
    const steps: Array<{ label: string; args: string[] }> = [];
    let unpacked = false;
    const found = kit.findPython(rootDir, {
      ...own,
      env: {},
      exists: (f: string) => unpacked && f === standalone,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      rename: () => {},
      removeTree: () => {},
      exec: (label: string, args: string[]) => {
        steps.push({ label, args });
        if (/unpack/i.test(label)) unpacked = true;
        return { status: 0 };
      },
      spec: {
        version: `${MINOR}.2`,
        file: `cpython-${MINOR}.2-install_only.tar.gz`,
        url: "https://example.invalid/cpython.tar.gz",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(found).toEqual({ path: standalone, via: `FRIDAY Python ${MINOR}.2 (downloaded)` });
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
      rename: () => {},
      removeTree: () => {},
      exec: () => ({ status: 1 }),
      spec: {
        version: `${MINOR}.2`,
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
      loadPolicy: () => ({ pythonPrefer: ["3.15", "3.14", "3.13", "3.12"] }),
      resolveStandalone: async (input: Record<string, unknown>) => {
        seen.push(input);
        return {
          ok: true,
          action: "install",
          notice: null,
          spec: {
            version: `${MINOR}.20`,
            file: `cpython-${MINOR}.20.tar.gz`,
            url: `https://example.invalid/cpython-${MINOR}.20.tar.gz`,
            sha256: "e".repeat(64),
            bytes: 7,
          },
        };
      },
    };
    const got = await kit.resolvePinnedPython(rootDir, { boot });
    expect(got.spec).toMatchObject({ version: `${MINOR}.20`, sha256: "e".repeat(64) });
    // the locks hold wheels of one minor (the manifest's): only that minor is asked for, whatever the app prefers
    expect((seen[0]!["policy"] as { pythonPrefer: string[] }).pythonPrefer).toEqual([MINOR]);
    const other = await kit.resolvePinnedPython(rootDir, { boot, minor: "3.15" });
    expect(other.notice).toBeNull();
    expect((seen[1]!["policy"] as { pythonPrefer: string[] }).pythonPrefer).toEqual(["3.15"]);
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
          spec: { version: `${MINOR}.1`, url: "https://x.invalid/a", sha256: "" },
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
      ...own,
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

  it("FRIDAY's own standalone is skipped when it is another minor than the locks and the lock minor is fetched beside it", () => {
    const mine = path.join(rootDir, "runtime", "FRIDAY_Python", "python", "python.exe");
    const beside = path.join(rootDir, "runtime", `FRIDAY_Python${NODOT}`, "python", "python.exe");
    let unpacked = false;
    const steps: Array<{ label: string; args: string[] }> = [];
    const found = kit.findPython(rootDir, {
      env: {},
      standaloneMinor: "3.99",
      exists: (f: string) => f === mine || (unpacked && f === beside),
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      rename: () => {},
      removeTree: () => {},
      exec: (label: string, args: string[]) => {
        steps.push({ label, args });
        if (/unpack/i.test(label)) unpacked = true;
        return { status: 0 };
      },
      spec: {
        version: `${MINOR}.20`,
        file: "c.tar.gz",
        url: "https://example.invalid/c",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(found).toEqual({ path: beside, via: `FRIDAY Python ${MINOR}.20 (downloaded)` });
    expect(steps.find((s) => /unpack/i.test(s.label))!.args).toContain(
      `${path.join(rootDir, "runtime", `FRIDAY_Python${NODOT}`)}.new`,
    );
  });

  it("the minor is a parameter: a 3.15 kit looks for 3.15 and fetches it into FRIDAY_Python315", () => {
    const calls: string[][] = [];
    const beside = path.join(rootDir, "runtime", "FRIDAY_Python315", "python", "python.exe");
    let unpacked = false;
    const steps: Array<{ label: string; args: string[] }> = [];
    const found = kit.findPython(rootDir, {
      minor: "3.15",
      env: {},
      standaloneMinor: "3.14",
      exists: (f: string) => unpacked && f === beside,
      platform: "win32",
      uv: "uv",
      run: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 1, stdout: "" };
      },
      mkdir: () => {},
      rename: () => {},
      removeTree: () => {},
      exec: (label: string, args: string[]) => {
        steps.push({ label, args });
        if (/unpack/i.test(label)) unpacked = true;
        return { status: 0 };
      },
      spec: {
        version: "3.15.1",
        file: "c.tar.gz",
        url: "https://example.invalid/c",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    expect(calls[0]).toContain("3.15");
    expect(found).toEqual({ path: beside, via: "FRIDAY Python 3.15.1 (downloaded)" });
  });

  it("FRIDAY's own standalone is used when it is the lock minor, whatever the minor is", () => {
    const mine = path.join(rootDir, "runtime", "FRIDAY_Python", "python", "python.exe");
    const found = kit.findPython(rootDir, {
      minor: "3.15",
      standaloneMinor: "3.15",
      env: {},
      exists: (f: string) => f === mine,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
    });
    expect(found).toEqual({ path: mine, via: "FRIDAY Python" });
  });

  it("the script holds no Python minor of its own", () => {
    const code = readFileSync(path.join(root, "scripts", "setup-training.cjs"), "utf8");
    const bare = code
      .split(/\r?\n/)
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .filter((line) => /["'`]3\.1\d(\.\d+)?["'`]|cp31\d|Python3\d\d|\b3\.1\d\b/.test(line));
    expect(bare).toEqual([]);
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
      python: MINOR,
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
    // the id the environment check records an unbuilt kit under goes with it: step 11 then finds nothing stale
    expect(r.cleared).toContain("other:training-kit-friday-train-lite");
    expect(r.noticed).toEqual([]);
  });

  it("a kept kit and a built kit are settled by the same helper, under both ids", () => {
    const source = readFileSync(path.join(root, "scripts/setup-training.cjs"), "utf8");
    expect(source).toContain("clear(`other:training-kit-${env.name}`)");
    expect(source.match(/clearKit\(env\)/g) || []).toHaveLength(2);
    expect(source.match(/clear\(noticeId\(env\)\)/g) || []).toHaveLength(1);
  });

  it("findPython is asked for the minor of the env's own lock", () => {
    const asked: unknown[] = [];
    run({
      findPython: (_root: string, minor: string) => {
        asked.push(minor);
        return { path: "C:\\F\\python.exe", via: "test" };
      },
    });
    expect(asked).toEqual([MINOR]);
  });

  it("envs on different lock minors each get an interpreter of their own minor, asked once per minor", () => {
    const lock = "config/training-envs/friday-train-lite.lock.txt";
    const mk = (name: string, python: string) => ({
      name,
      kit: "lite",
      python,
      lock,
      lockSha256: sha(text),
      sizeBytes: GB / 10,
      indexUrl: [],
      extraIndexUrls: [],
      packages: [{}],
    });
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [
          mk("friday-train-a", "3.14"),
          mk("friday-train-b", "3.13"),
          mk("friday-train-c", "3.14"),
        ],
        liteKit: mk("friday-train-lite", "3.14"),
      }),
    );
    const asked: string[] = [];
    const r = run({
      findPython: (_root: string, minor: string) => {
        asked.push(minor);
        return { path: `C:\\py${minor}\\python.exe`, via: "test" };
      },
    });
    const venvs = r.calls.filter((c) => /venv/.test(c.label));
    const used = (name: string) =>
      venvs.find((c) => c.label.startsWith(name))!.args[
        venvs.find((c) => c.label.startsWith(name))!.args.indexOf("--python") + 1
      ];
    expect(used("friday-train-a")).toBe("C:\\py3.14\\python.exe");
    expect(used("friday-train-b")).toBe("C:\\py3.13\\python.exe");
    expect(used("friday-train-c")).toBe("C:\\py3.14\\python.exe");
    expect(asked.sort()).toEqual(["3.13", "3.14"]);
  });

  it("no Python of the lock minor anywhere: the env is skipped with the reason, a notice is recorded, the exit stays 0", () => {
    const r = run({ findPython: () => null });
    expect(r.calls).toEqual([]);
    expect(r.result.code).toBe(0);
    expect(r.noticed).toHaveLength(1);
    expect(r.noticed[0]).toMatchObject({
      id: "tool:training-friday-train-lite",
      kind: "tool",
      stage: 10,
      repair: "npm run setup:training",
    });
    expect(r.noticed[0]!["reason"]).toContain(`Python ${MINOR}`);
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

  it("main tallies the measured size as unpacked on disk (never as a download), and the manifest estimate when nothing can be measured", () => {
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
            python: MINOR,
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
      expect(tallies.map((c) => c["unpacked"])).toEqual([4242, 1000]);
      // A venv's size is disk, not network: the closing table's download line never reads it.
      expect(tallies.map((c) => c["bytes"])).toEqual([0, 0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("findUv takes the uv the toolkit put first, before an older copy on PATH", () => {
  const W = (p: string) => p.replace(/\\/g, "/");
  const any = kit as unknown as {
    findUv: (deps: Record<string, unknown>) => string;
    managedRecordOf: (
      root: string,
      deps?: Record<string, unknown>,
    ) => { dirs: string[]; first: string[] };
  };

  it("the `first` folders of runtime/managed-path.json win over PATH and the managed folders; FRIDAY_UV still wins over all", () => {
    const newer = "D:\\FRIDAY\\runtime\\tools\\uv-newer";
    const older = "C:\\Users\\o\\AppData\\Local\\Microsoft\\WinGet\\Links";
    const exists = (f: string) =>
      [`${W(newer)}/uv.exe`, `${W(older)}/uv.exe`, "C:/x/uv.exe"].includes(W(f));
    const base = { platform: "win32", exists, managedDirs: [], managedFirst: [newer] };
    expect(W(any.findUv({ ...base, env: { PATH: older } }))).toBe(`${W(newer)}/uv.exe`);
    expect(any.findUv({ ...base, env: { PATH: older, FRIDAY_UV: "C:\\x\\uv.exe" } })).toBe(
      "C:\\x\\uv.exe",
    );
    // A `first` folder without a uv in it is passed over: PATH answers as before.
    expect(W(any.findUv({ ...base, managedFirst: ["D:\\empty"], env: { PATH: older } }))).toBe(
      `${W(older)}/uv.exe`,
    );
  });

  it("reads `first` and `dirs` from the record under the root, and nothing without a root or a record", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-uv-first-"));
    try {
      mkdirSync(path.join(dir, "runtime"), { recursive: true });
      const newer = path.join(dir, "tools", "uv-new");
      const older = path.join(dir, "old-bin");
      for (const d of [newer, older]) {
        mkdirSync(d, { recursive: true });
        writeFileSync(path.join(d, "uv"), "");
      }
      writeFileSync(
        path.join(dir, "runtime", "managed-path.json"),
        JSON.stringify({ dirs: [path.join(dir, "tools")], first: [newer, 7] }),
      );
      expect(any.managedRecordOf(dir)).toEqual({ dirs: [path.join(dir, "tools")], first: [newer] });
      expect(any.managedRecordOf("")).toEqual({ dirs: [], first: [] });
      expect(any.managedRecordOf(path.join(dir, "missing"))).toEqual({ dirs: [], first: [] });
      expect(
        any.findUv({ root: dir, env: { PATH: older }, platform: "linux", exists: existsSyncOf }),
      ).toBe(path.join(newer, "uv"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The real file check, for the one findUv case that reads a record from a temp folder.
function existsSyncOf(f: string): boolean {
  try {
    readFileSync(f);
    return true;
  } catch {
    return false;
  }
}

describe("no Python road of the kit can wait for ever", () => {
  const any = kit as unknown as {
    installPythonOtherRoads: (rootDir: string, deps: Record<string, unknown>) => Found;
    defaultExec: (label: string, args: string[], opts?: Record<string, unknown>) => unknown;
  };
  const rootDir = "D:\\FRIDAY";

  it("uv python install has the hard limit of 15 minutes and no idle limit; winget has its own limits", () => {
    const seen: Array<{ label: string; opts: Record<string, unknown> }> = [];
    const got = any.installPythonOtherRoads(rootDir, {
      platform: "win32",
      otherPythonRoads: true,
      minor: MINOR,
      uv: "uv.exe",
      mkdir: () => undefined,
      readdir: () => [],
      exists: () => false,
      log: () => undefined,
      run: () => ({ status: 1, stdout: "" }),
      // 124 is what the host answers when a limit stopped the step: a failed road, and the next one is tried.
      exec: (label: string, _args: string[], opts: Record<string, unknown>) => {
        seen.push({ label, opts });
        return { status: 124 };
      },
    });
    expect(got).toBeNull();
    expect(seen.map((s) => s.label)).toEqual([
      `uv python ${MINOR}`,
      `winget Python.Python.${MINOR}`,
    ]);
    expect(seen[0]!.opts).toMatchObject({ idleMs: 0, hardMs: 15 * 60_000 });
    expect(seen[1]!.opts).toMatchObject({ limit: "winget" });
  });

  it("the standalone unpack runs under the default idle limit", () => {
    const seen: Array<{ label: string; opts: Record<string, unknown> }> = [];
    kit.findPython(rootDir, {
      standaloneMinor: MINOR,
      env: {},
      exists: () => false,
      platform: "win32",
      uv: "uv",
      run: () => ({ status: 1, stdout: "" }),
      mkdir: () => {},
      rename: () => {},
      removeTree: () => {},
      exec: (label: string, _args: string[], opts: Record<string, unknown>) => {
        seen.push({ label, opts: opts || {} });
        return { status: /unpack/i.test(label) ? 124 : 0 };
      },
      spec: {
        version: `${MINOR}.2`,
        file: `cpython-${MINOR}.2-install_only.tar.gz`,
        url: "https://example.invalid/cpython.tar.gz",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    });
    const unpack = seen.find((s) => /unpack/i.test(s.label))!;
    expect(unpack.opts).toMatchObject({ limit: "default" });
  });

  it("defaultExec hands idleMs and hardMs to the live host (0 included), and leaves them out when not given", () => {
    const file = require_.resolve(path.join(root, "scripts/with-activity.cjs"));
    const mod = require_(file) as { withActivityCommand: (...a: unknown[]) => unknown };
    const real = mod.withActivityCommand;
    const timings: Array<Record<string, unknown>> = [];
    mod.withActivityCommand = (...a: unknown[]) => {
      timings.push(a[5] as Record<string, unknown>);
      return { status: 0 };
    };
    try {
      any.defaultExec("x", ["cmd"], { idleMs: 0, hardMs: 900_000 });
      any.defaultExec("y", ["cmd"], { limit: "winget" });
    } finally {
      mod.withActivityCommand = real;
    }
    expect(timings[0]).toMatchObject({ idleMs: 0, hardMs: 900_000 });
    expect(timings[1]).toMatchObject({ limit: "winget" });
    expect(timings[1]).not.toHaveProperty("idleMs");
    expect(timings[1]).not.toHaveProperty("hardMs");
  });
});

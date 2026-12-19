/**
 * FRIDAY · npm run update:root brings package-lock.json to the newest stable versions inside package.json before npm ci
 * on a folder WITHOUT .git (and on a git checkout only with FRIDAY_UPDATE_LATEST=1), keeps the committed copy in the
 * snapshot, falls back to the committed lock when the newest does not install, and never starts npm ci while a process
 * from the folder holds node_modules. Fakes only: temp folders, a local zip, a stub for the lock refresh and for npm.
 * No network, no Windows.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-latest-pkgs-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

type Entry = { name: string; data?: string };
function makeZip(entries: Entry[], comment = "") {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22 + comment.length);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  end.write(comment, 22, "latin1");
  return Buffer.concat([...locals, centralBuf, end]);
}

const TOP = "FRIDAY-AI-ASSISTANT-main/";
const SHA1 = "a".repeat(40);
/** The committed lock inside the archive; the stub "refresh" rewrites it to NEWER_LOCK. */
const ARCHIVE_LOCK = '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"}}}\n';
const NEWER_LOCK = '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.1.0"}}}\n';
const PACKAGE_JSON = '{"name":"friday","version":"1.0.0","dependencies":{"foo":"^1.0.0"}}\n';
const zipOf = () =>
  makeZip(
    Object.entries({
      "package.json": PACKAGE_JSON,
      "package-lock.json": ARCHIVE_LOCK,
      "config/friday-version.json":
        '{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":7}\n',
      "src/app.txt": "app\n",
      "electron/main.cjs": "// main\n",
      "scripts/update-root.cjs": "// engine\n",
      // The archive route refuses a zip under 1 KiB.
      "docs/pad.txt": "x".repeat(2048),
    }).map(([name, data]) => ({ name: TOP + name, data })),
    SHA1,
  );

let n = 0;
const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
const dead = "http://127.0.0.1:1";

const ENV_KEYS = [
  "CI",
  "GITHUB_ACTIONS",
  "FRIDAY_OFFLINE",
  "FRIDAY_UPDATE_LATEST",
  "FRIDAY_SETUP_UPDATE",
  "FRIDAY_WORKSPACE_ROOT",
];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  const home = path.join(sandbox, `home${(n += 1)}`);
  fs.mkdirSync(home, { recursive: true });
  process.env["FRIDAY_WORKSPACE_ROOT"] = home;
});
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key] as string;
  }
});

const newRoot = () => {
  const root = path.join(sandbox, `r${(n += 1)}`, "FRIDAY");
  fs.mkdirSync(root, { recursive: true });
  return root;
};
const zipFile = () => {
  const file = path.join(sandbox, `z${(n += 1)}`, "FRIDAY-AI-ASSISTANT-main.zip");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zipOf());
  return file;
};

type Refresh = (root: string, opts: { env: Record<string, string>; log: unknown }) => unknown;
type Row = { state: string; what: string; detail: string };
type Result = {
  code: number;
  snapshot: string;
  rows: Row[];
  calls: string[][];
  text: string;
};
function run(
  root: string,
  options: Record<string, unknown> = {},
  deps: Record<string, unknown> = {},
): Promise<Result> {
  const lines: string[] = [];
  const calls: string[][] = [];
  return upd
    .updateRoot(
      { root, zip: zipFile(), ...options },
      {
        out: (t: string) => lines.push(t),
        isRunning: () => false,
        runNpm: (args: string[]) => (calls.push(args), 0),
        width: () => 100,
        hosts: { web: dead, codeload: dead, api: dead },
        canAsk: () => false,
        ...deps,
      },
    )
    .then((r: Record<string, unknown>) => ({ ...r, calls, text: lines.join("\n") }));
}
const npmRows = (rows: Row[]) => rows.filter((r) => r.what === "npm packages");
const noRefresh = (): Refresh => () => ({ action: "reuse", behind: [] });
const updateStub = (
  seen: { roots: string[]; envs: Record<string, string>[] } = { roots: [], envs: [] },
): Refresh => {
  return (root, opts) => {
    seen.roots.push(root);
    seen.envs.push(opts.env);
    fs.writeFileSync(path.join(root, "package-lock.json"), NEWER_LOCK);
    return { action: "update", behind: [{ name: "foo", from: "1.0.0", to: "1.1.0" }] };
  };
};

describe("update:root brings the lock to the newest stable versions (folder without .git)", () => {
  it("action update: the lock holds the new version, npm ci runs on it, the committed copy is in the snapshot", async () => {
    const root = newRoot();
    const seen = { roots: [] as string[], envs: [] as Record<string, string>[] };
    const r = await run(root, {}, { refreshLock: updateStub(seen) });
    expect(r.code, r.text).toBe(0);
    expect(seen.roots).toEqual([root]);
    expect(seen.envs[0]?.["FRIDAY_RUN_BY"]).toBe("update");
    expect(r.calls).toEqual([["ci"]]);
    expect(read(root, "package-lock.json")).toBe(NEWER_LOCK);
    expect(fs.readFileSync(path.join(r.snapshot, "package-lock.committed.json"), "utf8")).toBe(
      ARCHIVE_LOCK,
    );
    const rows = npmRows(r.rows);
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("DONE");
    expect(rows[0]?.detail).toContain("newest stable inside package.json: foo 1.0.0 -> 1.1.0");
    expect(rows[0]?.detail).toContain("installed (npm ci)");
  });

  it("your data is byte for byte the same after an update that refreshed the lock", async () => {
    const root = newRoot();
    const mine: Record<string, string> = {
      "conversations/chat-1.json": '{"mine":1}',
      "memory/permanent/m.json": '{"m":1}',
      "database/friday.db": "SQLITE-BYTES",
      "config/friday-settings.json": '{"mine":true}',
    };
    for (const [rel, text] of Object.entries(mine)) {
      const file = path.join(root, ...rel.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const r = await run(root, {}, { refreshLock: updateStub() });
    expect(r.code, r.text).toBe(0);
    for (const [rel, text] of Object.entries(mine)) expect(read(root, rel), rel).toBe(text);
  });

  it("more than one package behind: the row names the first and counts the rest", async () => {
    const root = newRoot();
    const stub: Refresh = (dir) => {
      fs.writeFileSync(path.join(dir, "package-lock.json"), NEWER_LOCK);
      return {
        action: "update",
        behind: [
          { name: "foo", from: "1.0.0", to: "1.1.0" },
          { name: "bar", from: "2.0.0", to: "2.1.0" },
          { name: "baz", from: "3.0.0", to: "3.1.0" },
        ],
      };
    };
    const r = await run(root, {}, { refreshLock: stub });
    expect(npmRows(r.rows)[0]?.detail).toContain("foo 1.0.0 -> 1.1.0 (+2 more)");
  });

  it("unchecked (registry unreadable): the lock stays the archive's, one NOTICE, npm ci from the committed lock", async () => {
    const root = newRoot();
    const stub: Refresh = (dir) => {
      fs.writeFileSync(path.join(dir, "package-lock.json"), "half written");
      return { action: "unchecked", behind: [] };
    };
    const r = await run(root, {}, { refreshLock: stub });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    expect(r.calls).toEqual([["ci"]]);
    const rows = npmRows(r.rows);
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("NOTICE");
    expect(rows[0]?.detail).toMatch(/registry/i);
    expect(rows[0]?.detail).toMatch(/committed/i);
  });

  it("failed (the lock update failed): the lock is put back and npm ci runs from the committed one", async () => {
    const root = newRoot();
    const stub: Refresh = (dir) => {
      fs.writeFileSync(path.join(dir, "package-lock.json"), "broken");
      return { action: "failed", behind: [] };
    };
    const r = await run(root, {}, { refreshLock: stub });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    expect(r.calls).toEqual([["ci"]]);
    expect(npmRows(r.rows)[0]?.state).toBe("NOTICE");
  });

  it("a refresh that throws counts as unchecked: the committed lock is installed", async () => {
    const root = newRoot();
    const r = await run(
      root,
      {},
      {
        refreshLock: () => {
          throw new Error("boom");
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    expect(r.calls).toEqual([["ci"]]);
    expect(npmRows(r.rows)[0]?.state).toBe("NOTICE");
  });

  it("reuse: nothing is behind, the committed lock is installed as it is", async () => {
    const root = newRoot();
    const r = await run(root, {}, { refreshLock: noRefresh() });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    expect(r.calls).toEqual([["ci"]]);
    expect(npmRows(r.rows)[0]?.state).toBe("DONE");
    expect(r.snapshot && fs.existsSync(path.join(r.snapshot, "package-lock.committed.json"))).toBe(
      false,
    );
  });

  it("FRIDAY_UPDATE_LATEST=0 never calls the refresh", async () => {
    process.env["FRIDAY_UPDATE_LATEST"] = "0";
    const root = newRoot();
    let called = 0;
    const r = await run(root, {}, { refreshLock: () => (called++, { action: "update" }) });
    expect(r.code, r.text).toBe(0);
    expect(called).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
  });

  it.each([
    ["CI", "true"],
    ["GITHUB_ACTIONS", "true"],
    ["FRIDAY_OFFLINE", "1"],
    ["FRIDAY_SETUP_UPDATE", "0"],
  ])("%s=%s: the refresh is skipped", async (key, value) => {
    process.env[key] = value;
    const root = newRoot();
    let called = 0;
    const r = await run(root, {}, { refreshLock: () => (called++, { action: "update" }) });
    expect(r.code, r.text).toBe(0);
    expect(called).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
  });

  it("skipDependencies never calls the refresh", async () => {
    const root = newRoot();
    let called = 0;
    const r = await run(
      root,
      { skipDependencies: true },
      { refreshLock: () => (called++, { action: "update" }) },
    );
    expect(r.code, r.text).toBe(0);
    expect(called).toBe(0);
  });

  it("--check calls nothing and writes nothing", async () => {
    const root = newRoot();
    fs.writeFileSync(path.join(root, "keep.txt"), "mine\n");
    let called = 0;
    const r = await run(
      root,
      { check: true },
      { refreshLock: () => (called++, { action: "update" }) },
    );
    expect(r.code, r.text).toBe(0);
    expect(called).toBe(0);
    expect(r.calls).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(["keep.txt"]);
  });

  it("npm ci fails on the refreshed lock: the committed lock is put back, npm ci runs once more, exit 0", async () => {
    const root = newRoot();
    const calls: string[][] = [];
    const lockAtCall: string[] = [];
    const r = await run(
      root,
      {},
      {
        refreshLock: updateStub(),
        runNpm: (args: string[]) => {
          calls.push(args);
          lockAtCall.push(read(root, "package-lock.json"));
          return calls.length === 1 ? 1 : 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(calls).toEqual([["ci"], ["ci"]]);
    expect(lockAtCall).toEqual([NEWER_LOCK, ARCHIVE_LOCK]);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    const rows = npmRows(r.rows);
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("NOTICE");
    expect(rows[0]?.detail).toContain("newest did not install, committed lock installed instead");
    expect(JSON.parse(read(root, "system/update-record.json")).pendingSetup || []).not.toContain(
      "npm ci",
    );
  });

  it("npm ci fails on both locks: reported as today (NOTICE, setup pending)", async () => {
    const root = newRoot();
    const r = await run(root, {}, { refreshLock: updateStub(), runNpm: () => 1 });
    expect(r.code).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
    const rows = npmRows(r.rows);
    expect(rows[0]?.state).toBe("NOTICE");
    expect(rows[0]?.detail).toMatch(/sources updated, packages not installed/);
    expect(JSON.parse(read(root, "system/update-record.json")).pendingSetup).toContain("npm ci");
  });

  it("a process of this folder holds node_modules (win32): npm ci is skipped with a notice that names it", async () => {
    const root = newRoot();
    const asked: string[] = [];
    const r = await run(
      root,
      {},
      {
        platform: "win32",
        refreshLock: noRefresh(),
        processesUnder: (dir: string) => {
          asked.push(dir);
          return [{ pid: 4242, name: "electron.exe" }];
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([]);
    expect(asked).toContain(path.join(root, "node_modules"));
    expect(asked).toContain(root);
    const rows = npmRows(r.rows);
    expect(rows[0]?.state).toBe("NOTICE");
    expect(rows[0]?.detail).toBe(
      "electron.exe (pid 4242) from this folder holds node_modules; close it, then run npm ci",
    );
    expect(r.rows.find((row) => row.what === "next")?.detail).toBe(
      "close the program named above, then npm ci (the packages did not install), then npm run build:win",
    );
    expect(JSON.parse(read(root, "system/update-record.json")).pendingSetup).toContain("npm ci");
  });

  // The owner's layout: FRIDAY installed in <root>\App (its main, renderer, GPU and utility processes) and the kernel's
  // Python in <root>\runtime\.venv. They run from the folder but never open node_modules.
  const appAndKernel = (root: string) => (dir: string) =>
    dir === root
      ? [
          { pid: 10, name: "FRIDAY.exe" },
          { pid: 11, name: "FRIDAY.exe" },
          { pid: 12, name: "python.exe" },
        ]
      : [];

  it("the installed FRIDAY in App and the kernel's Python (win32) do not stop npm ci", async () => {
    const root = newRoot();
    const asked: string[] = [];
    const r = await run(
      root,
      {},
      {
        platform: "win32",
        refreshLock: noRefresh(),
        processesUnder: (dir: string) => (asked.push(dir), appAndKernel(root)(dir)),
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(asked).toContain(path.join(root, "node_modules"));
    expect(r.calls).toEqual([["ci"]]);
    const rows = npmRows(r.rows);
    expect(rows[0]?.state).toBe("DONE");
    expect(rows[0]?.detail).not.toMatch(/holds node_modules|FRIDAY\.exe|python\.exe/);
    expect(JSON.parse(read(root, "system/update-record.json")).pendingSetup || []).not.toContain(
      "npm ci",
    );
  });

  it("with --build, the installed FRIDAY running from App does not stop npm ci or the build", async () => {
    const root = newRoot();
    const r = await run(
      root,
      { build: true },
      { platform: "win32", refreshLock: noRefresh(), processesUnder: appAndKernel(root) },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([["ci"], ["run", "build:win"]]);
    expect(r.text).not.toMatch(/build was not started/);
  });

  it("a Node.js run from the folder (runtime node.exe) still stops npm ci, with the update's own advice", async () => {
    const root = newRoot();
    const r = await run(
      root,
      { build: true },
      {
        platform: "win32",
        refreshLock: noRefresh(),
        processesUnder: (dir: string) =>
          dir === root
            ? [
                { pid: 10, name: "FRIDAY.exe" },
                { pid: 77, name: "node.exe" },
              ]
            : [],
      },
    );
    expect(r.code, r.text).toBe(upd.EXIT.SETUP_PENDING);
    expect(r.calls).toEqual([]);
    const rows = npmRows(r.rows);
    expect(rows[0]?.state).toBe("NOTICE");
    expect(rows[0]?.detail).toBe(
      "node.exe (pid 77) from this folder holds node_modules; close it, then run npm run update:root:build again (or npm ci)",
    );
    expect(r.text.replace(/\s+/g, " ")).toMatch(
      /The build was not started because npm ci could not run: a program from this folder holds node_modules/,
    );
  });

  it("a program inside node_modules is counted whatever its name, and two holders are both counted", async () => {
    const root = newRoot();
    const r = await run(
      root,
      {},
      {
        platform: "win32",
        refreshLock: noRefresh(),
        processesUnder: (dir: string) =>
          dir === path.join(root, "node_modules")
            ? [{ pid: 5, name: "esbuild.exe" }]
            : [
                { pid: 5, name: "esbuild.exe" },
                { pid: 6, name: "node.exe" },
                { pid: 10, name: "FRIDAY.exe" },
              ],
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([]);
    expect(npmRows(r.rows)[0]?.detail).toBe(
      "esbuild.exe (pid 5) and 1 more from this folder hold node_modules; close them, then run npm ci",
    );
  });

  it("another platform never reads the process list", async () => {
    const root = newRoot();
    let asked = 0;
    const r = await run(
      root,
      {},
      {
        platform: "linux",
        refreshLock: noRefresh(),
        processesUnder: () => (asked++, [{ pid: 1, name: "node.exe" }]),
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(asked).toBe(0);
    expect(r.calls).toEqual([["ci"]]);
  });

  it("a process list that finds nothing lets npm ci run", async () => {
    const root = newRoot();
    const r = await run(
      root,
      {},
      { platform: "win32", refreshLock: noRefresh(), processesUnder: () => [] },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([["ci"]]);
  });
});

describe("update:root on a git checkout keeps the committed lock unless FRIDAY_UPDATE_LATEST=1", () => {
  function git(cwd: string, ...args: string[]) {
    const r = spawnSync(
      "git",
      [
        "-c",
        "user.name=owner",
        "-c",
        "user.email=owner@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }
  const put = (root: string, rel: string, text: string) => {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  function world() {
    const base = path.join(sandbox, `g${(n += 1)}`);
    const origin = path.join(base, "origin.git");
    fs.mkdirSync(base, { recursive: true });
    git(base, "init", "--bare", "-b", "main", origin);
    const seed = path.join(base, "seed");
    git(base, "clone", "-c", "core.autocrlf=false", origin, seed);
    git(seed, "checkout", "-b", "main");
    put(seed, "package.json", PACKAGE_JSON);
    put(seed, "package-lock.json", ARCHIVE_LOCK);
    put(seed, "src/app.txt", "one\n");
    put(
      seed,
      "config/friday-version.json",
      '{"major":1,"minor":2,"patch":5,"revision":8,"fourPart":true}\n',
    );
    put(
      seed,
      ".gitignore",
      "node_modules\nbackup/**\n/system/update-record.json*\n/system/update.lock*\n",
    );
    git(seed, "add", "-A");
    git(seed, "commit", "-m", "chore: seed");
    git(seed, "push", "origin", "main");
    const root = path.join(base, "FRIDAY");
    git(base, "clone", "-c", "core.autocrlf=false", origin, root);
    put(seed, "package.json", PACKAGE_JSON.replace('"1.0.0"', '"1.0.1"'));
    git(seed, "add", "-A");
    git(seed, "commit", "-m", "chore: deps");
    git(seed, "push", "origin", "main");
    return { root, origin };
  }
  const runGit = (
    root: string,
    origin: string,
    deps: Record<string, unknown>,
    options: Record<string, unknown> = {},
  ) => {
    const lines: string[] = [];
    return upd
      .updateRoot(
        { root, remote: origin, ...options },
        {
          out: (t: string) => lines.push(t),
          isRunning: () => false,
          runNpm: () => 0,
          width: () => 100,
          sleep: async () => {},
          ...deps,
        },
      )
      .then((r: Record<string, unknown>) => ({ ...r, text: lines.join("\n") })) as Promise<{
      code: number;
      snapshot: string;
      text: string;
    }>;
  };

  it("without the variable the refresh is not called and the lock equals the commit", async () => {
    const { root, origin } = world();
    let called = 0;
    const r = await runGit(root, origin, { refreshLock: () => (called++, { action: "update" }) });
    expect(r.code, r.text).toBe(0);
    expect(called).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
  });

  it("--check says it would update only when FRIDAY_UPDATE_LATEST=1, and calls and writes nothing", async () => {
    const { root, origin } = world();
    let called = 0;
    const stub = { refreshLock: () => (called++, { action: "update" }) };
    const quiet = await runGit(root, origin, { ...stub }, { check: true });
    expect(quiet.code, quiet.text).toBe(0);
    expect(quiet.text).not.toMatch(/newest stable versions/);
    process.env["FRIDAY_UPDATE_LATEST"] = "1";
    const loud = await runGit(root, origin, { ...stub }, { check: true });
    expect(loud.code, loud.text).toBe(0);
    expect(loud.text).toMatch(/would update/);
    expect(called).toBe(0);
    expect(read(root, "package-lock.json")).toBe(ARCHIVE_LOCK);
  });

  it("with FRIDAY_UPDATE_LATEST=1 the refresh is called and its lock is installed", async () => {
    process.env["FRIDAY_UPDATE_LATEST"] = "1";
    const { root, origin } = world();
    const seen = { roots: [] as string[], envs: [] as Record<string, string>[] };
    const r = await runGit(root, origin, { refreshLock: updateStub(seen) });
    expect(r.code, r.text).toBe(0);
    expect(seen.roots).toEqual([root]);
    expect(read(root, "package-lock.json")).toBe(NEWER_LOCK);
    expect(fs.readFileSync(path.join(r.snapshot, "package-lock.committed.json"), "utf8")).toBe(
      ARCHIVE_LOCK,
    );
  });
});

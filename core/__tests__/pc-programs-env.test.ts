/**
 * The app and the kernel see every program installed on this PC: the registry PATH and the allow-listed variables
 * (CUDA_PATH, TESSDATA_PREFIX, JAVA_HOME ...) are read at kernel start, after installs and when Windows announces a
 * changed environment (WM_SETTINGCHANGE); programs registered under App Paths and machine-scope or moved winget roots
 * are found; no drive letter is assumed; and runtime\managed-path.json carries all of it to a kernel that is already
 * running. Fixtures only (injected readers, fake timers, temp folders): nothing reads the real PC, and every Windows
 * behaviour here stays unverified until it runs on Windows.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const winPath = require_(path.join(root, "electron/windows-path.cjs"));
const managedPath = require_(path.join(root, "electron/managed-path.cjs"));
const registryRead = require_(path.join(root, "electron/registry-read.cjs"));
const probeExec = require_(path.join(root, "electron/probe-exec.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");

const tmp = () => mkdtempSync(path.join(tmpdir(), "friday-pcenv-"));
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const record = (dir: string) =>
  JSON.parse(readFileSync(path.join(dir, "runtime", "managed-path.json"), "utf8"));

afterEach(() => {
  vi.useRealTimers();
  registryRead.clearRegistryCache();
});

describe("the registry read carries PATH and the allow-listed variables", () => {
  it("decodes JSON with PATH and variables, keeps the plain PATH payload working, and drops secrets", () => {
    const payload = b64(
      JSON.stringify({
        Path: "C:\\Windows;C:\\Users\\o\\AppData\\Local\\Pandoc",
        vars: {
          CUDA_PATH: "C:\\CUDA\\v13.5",
          CUDA_PATH_V13_5: "C:\\CUDA\\v13.5",
          OPENAI_API_KEY: "sk-x",
          GITHUB_TOKEN: "x",
          RANDOM_THING: "x",
        },
      }),
    );
    const got = winPath.decodeEnvOutput(payload);
    expect(got.path).toBe("C:\\Windows;C:\\Users\\o\\AppData\\Local\\Pandoc");
    expect(got.vars).toEqual({ CUDA_PATH: "C:\\CUDA\\v13.5", CUDA_PATH_V13_5: "C:\\CUDA\\v13.5" });
    expect(winPath.decodeEnvOutput(b64("C:\\Windows;C:\\New"))).toEqual({
      path: "C:\\Windows;C:\\New",
      vars: null,
    });
    expect(winPath.decodeEnvOutput("not base64 !")).toEqual({ path: "", vars: null });
    expect(winPath.isRefreshedName("cuda_path_v12_8")).toBe(true);
    expect(winPath.isRefreshedName("OLLAMA_API_KEY")).toBe(false);
    // One PowerShell call, and every allow-listed name is in it.
    for (const name of winPath.ENV_NAMES) expect(winPath.READ_ENV).toContain(`'${name}'`);
    expect(winPath.READ_ENV_ARGS.at(-1)).toBe(winPath.READ_ENV);
  });

  it("sets fresh values, and removes a dropped variable only while it still holds the registry's old value", () => {
    const env: Record<string, string> = {
      Path: "C:\\Windows",
      TESSDATA_PREFIX: "C:\\old\\tessdata",
      JAVA_HOME: "D:\\mine",
    };
    const out = winPath.applyFreshVars(
      env,
      { CUDA_PATH: "C:\\CUDA\\v13.5" },
      { TESSDATA_PREFIX: "C:\\old\\tessdata", JAVA_HOME: "C:\\jdk-old" },
    );
    expect(env["CUDA_PATH"]).toBe("C:\\CUDA\\v13.5");
    expect(env).not.toHaveProperty("TESSDATA_PREFIX");
    // A value this process (or the shell) set itself is never touched.
    expect(env["JAVA_HOME"]).toBe("D:\\mine");
    expect(out).toEqual({ changed: true, unset: ["TESSDATA_PREFIX"] });
    expect(winPath.applyFreshVars(env, null)).toEqual({ changed: false, unset: [] });
    // A Windows-style key in another case is updated in place, never duplicated.
    const cased: Record<string, string> = { Cuda_Path: "C:\\old" };
    winPath.applyFreshVars(cased, { CUDA_PATH: "C:\\new" });
    expect(cased).toEqual({ Cuda_Path: "C:\\new" });
  });

  it("lists the registry PATH folders once, absolute only, never an unexpanded %VAR%", () => {
    expect(
      winPath.registryDirs('C:\\A;"C:\\B\\";c:\\a;relative;%USERPROFILE%\\bin;\\\\srv\\share;;'),
    ).toEqual(["C:\\A", "C:\\B", "\\\\srv\\share"]);
  });
});

describe("runtime\\managed-path.json carries the PC's environment to a running kernel", () => {
  it("records registry folders, variables, unset names and App Paths programs, and keeps them on a plain call", () => {
    const dir = tmp();
    try {
      const env: Record<string, string> = { PATH: "C:\\Windows" };
      const exists = (p: string) => !/Gone/i.test(p);
      const got = winPath.refreshProcessPath({
        root: dir,
        tools: [],
        env,
        platform: "win32",
        fresh: "C:\\Windows;C:\\Pandoc;C:\\Gone",
        vars: { CUDA_PATH: "C:\\CUDA\\v13.5" },
        programs: { "soffice.exe": "C:\\LO\\program\\soffice.exe", "gone.exe": "C:\\Gone\\g.exe" },
        io: { exists },
      });
      expect(got.changed).toBe(true);
      expect(env["PATH"]).toContain("C:\\Pandoc");
      expect(env["CUDA_PATH"]).toBe("C:\\CUDA\\v13.5");
      const saved = record(dir);
      expect(saved.registry).toEqual(["C:\\Windows", "C:\\Pandoc"]);
      expect(saved.vars).toEqual({ CUDA_PATH: "C:\\CUDA\\v13.5" });
      expect(saved.programs).toEqual({ "soffice.exe": "C:\\LO\\program\\soffice.exe" });
      // A later call without a fresh read (the Install Manager's managed-only apply) keeps what was recorded.
      managedPath.applyManagedPath(dir, [], env, { exists, platform: "win32" });
      expect(record(dir).registry).toEqual(["C:\\Windows", "C:\\Pandoc"]);
      expect(record(dir).vars).toEqual({ CUDA_PATH: "C:\\CUDA\\v13.5" });
      // The next read where Windows dropped the variable records it as unset and removes the inherited copy.
      winPath.refreshProcessPath({
        root: dir,
        tools: [],
        env,
        platform: "win32",
        fresh: "C:\\Windows",
        vars: {},
        io: { exists },
      });
      expect(env).not.toHaveProperty("CUDA_PATH");
      expect(record(dir).unset).toEqual(["CUDA_PATH"]);
      expect(record(dir).vars).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not rewrite the record when nothing changed", () => {
    const dir = tmp();
    try {
      const env: Record<string, string> = { PATH: "/usr/bin" };
      managedPath.applyManagedPath(dir, [], env, { platform: "linux" });
      const file = path.join(dir, "runtime", "managed-path.json");
      writeFileSync(file, JSON.stringify({ ...record(dir), at: 1 }));
      managedPath.applyManagedPath(dir, [], env, { platform: "linux" });
      expect(record(dir).at).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the toolchain refresh reads the environment and App Paths together", () => {
  it("applies PATH, variables and programs from one read, with an injected App Paths index", async () => {
    const dir = tmp();
    try {
      const env: Record<string, string> = { Path: "C:\\Windows" };
      const exec = vi.fn(async (_cmd: string, args: string[]) => {
        expect(args).toEqual(winPath.READ_ENV_ARGS);
        return b64(
          JSON.stringify({ Path: "C:\\Windows;C:\\New\\bin", vars: { JAVA_HOME: "C:\\jdk" } }),
        );
      });
      const changed = await toolchain.refreshProcessPath(dir, {
        exec,
        env,
        platformIsWin: true,
        tools: [],
        appPaths: async () => new Map([["vlc.exe", path.join(dir, "vlc.exe")]]),
      });
      expect(changed).toBe(true);
      expect(env["Path"]).toBe("C:\\Windows;C:\\New\\bin");
      expect(env["JAVA_HOME"]).toBe("C:\\jdk");
      expect(exec).toHaveBeenCalledTimes(1);
      // The program file does not exist, so it is not recorded.
      expect(record(dir).programs).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the kernel start waits a bounded time, then applies the managed folders itself", async () => {
    const dir = tmp();
    try {
      let release: (v: string) => void = () => {};
      const slow = () => new Promise<string>((resolve) => (release = resolve));
      const env: Record<string, string> = { PATH: "C:\\Windows" };
      const outcome = await toolchain.refreshProcessPathWithin(dir, 20, {
        exec: slow,
        env,
        platformIsWin: true,
        force: true,
        tools: [],
        appPaths: async () => new Map(),
      });
      expect(outcome).toBe("late");
      // The managed folders were applied (the record exists) although the registry read is still running.
      expect(record(dir).dirs).toBeDefined();
      release(b64("C:\\Windows"));
      const fast = await toolchain.refreshProcessPathWithin(dir, 2000, {
        exec: async () => b64("C:\\Windows"),
        env,
        platformIsWin: true,
        force: true,
        tools: [],
        appPaths: async () => new Map(),
      });
      expect(fast).toBe("done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("App Paths", () => {
  const fixture = [
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\soffice.exe",
    "    (Default)    REG_SZ    C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe",
    '    (Standard)    REG_SZ    "D:\\Apps\\VLC\\vlc.exe" --started-from-file',
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\7zFM.exe",
    "    (Default)    REG_EXPAND_SZ    %ProgramFiles%\\7-Zip\\7zFM.exe",
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\bare.exe",
    "    (Default)    REG_SZ    bare.exe",
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\unset.exe",
    "    (Default)    REG_EXPAND_SZ    %NOPE%\\unset.exe",
    "",
  ].join("\r\n");

  it("parses default values (any language label), unquotes, expands, and skips what is not a full path", () => {
    const map = registryRead.parseAppPaths(fixture, { ProgramFiles: "E:\\PF" });
    expect(Object.fromEntries(map)).toEqual({
      "soffice.exe": "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
      "vlc.exe": "D:\\Apps\\VLC\\vlc.exe",
      "7zfm.exe": "E:\\PF\\7-Zip\\7zFM.exe",
    });
    // HKCU is read first and wins over a machine entry of the same program.
    const into = new Map([["vlc.exe", "C:\\User\\vlc.exe"]]);
    registryRead.parseAppPaths(fixture, {}, into);
    expect(into.get("vlc.exe")).toBe("C:\\User\\vlc.exe");
  });

  it("reads HKCU and both machine views once, caches, and is empty off Windows", async () => {
    const exec = vi.fn(
      (_cmd: string, args: string[], _o: unknown, cb: (e: null, out: string) => void) =>
        cb(null, String(args[1]).startsWith("HKCU") ? fixture : ""),
    );
    expect((await registryRead.readAppPathsAsync({ platform: "linux", exec })).size).toBe(0);
    const map = await registryRead.readAppPathsAsync({
      platform: "win32",
      exec,
      env: {},
      force: true,
    });
    expect(map.get("soffice.exe")).toMatch(/soffice\.exe$/);
    expect(exec).toHaveBeenCalledTimes(registryRead.APP_PATHS_QUERIES.length);
    await registryRead.readAppPathsAsync({ platform: "win32", exec });
    expect(exec).toHaveBeenCalledTimes(registryRead.APP_PATHS_QUERIES.length);
    expect(registryRead.peekAppPaths({ platform: "linux" }).size).toBe(0);
  });

  it("the locator falls back to App Paths when the catalogue folders and winget miss", () => {
    const target = "D:\\Apps\\LibreOffice\\program\\soffice.exe";
    const found = toolchain.locateInstalledProgram(
      { id: "libreoffice", cmd: "soffice", probeNames: ["soffice.exe"], fallbackBins: [] },
      {
        env: { LOCALAPPDATA: "C:\\L" },
        exists: (p: string) => p === target,
        readdir: () => [],
        readWingetSettings: () => null,
        appPaths: new Map([["soffice.exe", target]]),
      },
    );
    expect(found).toBe(target);
  });
});

describe("winget roots: user and machine scope, or the owner's own", () => {
  it("lists the user and machine package roots and links from the PC's variables", () => {
    const roots = managedPath.wingetRoots({
      env: { LOCALAPPDATA: "C:\\L", ProgramFiles: "E:\\PF", "ProgramFiles(x86)": "E:\\PF86" },
      readJson: () => null,
    });
    expect(roots.packages).toEqual([
      path.join("C:\\L", "Microsoft", "WinGet", "Packages"),
      path.join("E:\\PF", "WinGet", "Packages"),
      path.join("E:\\PF86", "WinGet", "Packages"),
    ]);
    expect(roots.links[0]).toBe(path.join("C:\\L", "Microsoft", "WinGet", "Links"));
    expect(roots.links).toContain(path.join("E:\\PF", "WinGet", "Links"));
  });

  it("takes the roots set in winget's settings.json (JSON with comments), and ignores a broken file", () => {
    const text = `{
      // moved by the owner
      "installBehavior": { /* portable */ "portablePackageUserRoot": "D:/Pkgs", "portablePackageMachineRoot": "%ProgramFiles%\\\\Pkgs" }
    }`;
    const parsed = JSON.parse(managedPath.stripJsonComments(text));
    const roots = managedPath.wingetRoots({
      env: { LOCALAPPDATA: "C:\\L", ProgramFiles: "E:\\PF" },
      readJson: () => parsed,
    });
    expect(roots.packages[0]).toBe("D:\\Pkgs");
    expect(roots.packages).toContain("E:\\PF\\Pkgs");
    expect(managedPath.readWingetSettings({ LOCALAPPDATA: "C:\\L" }, () => "{ broken")).toBeNull();
    expect(managedPath.readWingetSettings({ LOCALAPPDATA: "C:\\L" }, () => text)).toMatchObject({
      installBehavior: { portablePackageUserRoot: "D:/Pkgs" },
    });
  });

  it("finds a machine-scope package's program", () => {
    const machine = path.join("E:\\PF", "WinGet", "Packages");
    const pkg = "Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe";
    const listing: Record<string, string[]> = {
      [machine]: [pkg],
      [path.join(machine, pkg)]: ["ffmpeg-8.0-full_build"],
    };
    const readdir = (d: string) => {
      if (!listing[d]) throw new Error("ENOENT");
      return listing[d];
    };
    const exe = path.join(machine, pkg, "ffmpeg-8.0-full_build", "bin", "ffmpeg.exe");
    const found = toolchain.locateInstalledProgram(
      { id: "ffmpeg", cmd: "ffmpeg", probeNames: ["ffmpeg.exe"], winget: "Gyan.FFmpeg" },
      {
        env: { LOCALAPPDATA: "C:\\L", ProgramFiles: "E:\\PF" },
        exists: (p: string) => p === exe,
        readdir,
        readWingetSettings: () => null,
        appPaths: new Map(),
      },
    );
    expect(found).toBe(exe);
  });
});

describe("GPU tools are found on any drive", () => {
  it("nvcc and nvidia-smi follow ProgramFiles, newest CUDA first", () => {
    const env = { ProgramFiles: "E:\\PF", SystemRoot: "E:\\Windows", PATH: "" };
    const want = "E:\\PF\\NVIDIA GPU Computing Toolkit\\CUDA\\v13.5\\bin\\nvcc.exe";
    const files = new Set([
      want,
      "E:\\PF\\NVIDIA GPU Computing Toolkit\\CUDA\\v12.8\\bin\\nvcc.exe",
    ]);
    expect(
      probeExec.nvccPath({
        platform: "win32",
        env,
        exists: (p: string) => files.has(p),
        readdir: () => ["v12.8", "v13.5"],
      }),
    ).toBe(want);
    const smi = "E:\\PF\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe";
    expect(
      probeExec.nvidiaSmiPath({ platform: "win32", env, exists: (p: string) => p === smi }),
    ).toBe(smi);
    expect(probeExec.nvccPath({ platform: "linux" })).toBe("nvcc");
    const source = readFileSync(path.join(root, "electron/probe-exec.cjs"), "utf8");
    expect(source).not.toMatch(/"C:\\\\Program Files/);
  });
});

describe("a tool setup recorded is found where setup put it", () => {
  it("reads the setup ledger record (through the inventory reader) and searches the recorded folder", () => {
    const dir = tmp();
    try {
      const bin = path.join(dir, "Pandoc");
      mkdirSync(bin, { recursive: true });
      const exe = path.join(bin, process.platform === "win32" ? "pandoc.exe" : "pandoc");
      writeFileSync(exe, "x");
      const tool = { id: "pandoc", cmd: "pandoc", probeNames: [path.basename(exe)] };
      const gone = path.join(dir, "gone");
      expect(
        toolchain.setupRecordedProgram(tool, dir, {
          records: { "tool:pandoc": { status: "ok", path: bin } },
        }),
      ).toBe(exe);
      expect(
        toolchain.setupRecordedProgram(tool, dir, {
          records: { "tool:pandoc": { status: "failed", path: bin } },
        }),
      ).toBeNull();
      expect(
        toolchain.setupRecordedProgram(tool, dir, {
          records: { "tool:pandoc": { status: "ok", path: gone } },
        }),
      ).toBeNull();
      // The shape electron/install-inventory.cjs setupRecords() really answers: { found, stale, records: Map }.
      const real = (stale: boolean) => ({
        found: true,
        stale,
        records: new Map([["tool:pandoc", { id: "tool:pandoc", status: "ok", path: bin }]]),
      });
      expect(toolchain.setupRecordedProgram(tool, dir, { records: real(false) })).toBe(exe);
      // Another PC's ledger (stale) is never trusted.
      expect(toolchain.setupRecordedProgram(tool, dir, { records: real(true) })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Windows' environment change is followed, without polling", () => {
  it("folds a burst of WM_SETTINGCHANGE into one refresh, and hooks nothing off Windows", () => {
    vi.useFakeTimers();
    let hooked: (() => void) | null = null;
    const win = {
      hookWindowMessage: vi.fn((msg: number, cb: () => void) => {
        expect(msg).toBe(winPath.WM_SETTINGCHANGE);
        hooked = cb;
      }),
      unhookWindowMessage: vi.fn(),
      isDestroyed: () => false,
      once: vi.fn(),
    };
    const onChange = vi.fn(async () => true);
    const unhook = winPath.watchEnvironmentChanges(win, onChange, {
      platform: "win32",
      delayMs: 2000,
    });
    for (let i = 0; i < 5; i += 1) {
      hooked!();
      vi.advanceTimersByTime(20);
    }
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(onChange).toHaveBeenCalledTimes(1);
    unhook();
    expect(win.unhookWindowMessage).toHaveBeenCalledWith(winPath.WM_SETTINGCHANGE);
    const other = { ...win, hookWindowMessage: vi.fn() };
    winPath.watchEnvironmentChanges(other, onChange, { platform: "linux" });
    expect(other.hookWindowMessage).not.toHaveBeenCalled();
  });

  it("the main window hooks it, and only a real change re-reads the catalogue", () => {
    const at = main.indexOf('require("./windows-path.cjs").watchEnvironmentChanges(win,');
    expect(at).toBeGreaterThan(main.indexOf("function createWindow()"));
    const body = main.slice(at, at + 400);
    expect(body).toContain("await toolchain.refreshProcessPath(root, { force: true })");
    expect(body).toMatch(
      /if \(await toolchain\.refreshProcessPath[^)]*\)\)\s*await resyncToolCatalogue\("environment"\)/,
    );
  });
});

describe("the winget scan memo never hides a fresh install", () => {
  it("every PC read (after an install, before a scan) drops the memo before it reads", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const start = source.indexOf("const refreshProcessPath = async");
    const body = source.slice(start, source.indexOf("const refreshProcessPathWithin", start));
    expect(body.indexOf("forgetWingetScan();")).toBeGreaterThan(0);
    expect(body.indexOf("forgetWingetScan();")).toBeLessThan(body.indexOf("READ_ENV_ARGS"));
  });
});

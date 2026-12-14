/**
 * One place for hidden child processes: every FRIDAY child gets windowsHide, and a background service on Windows is
 * started through a hidden console so its own children (GPU discovery) never open visible windows.
 */
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const hidden = require_(path.join(root, "electron/hidden-process.cjs")) as {
  hide: (options?: Record<string, unknown>, mode?: { gui?: boolean }) => Record<string, unknown>;
  spawn: (...a: unknown[]) => unknown;
  spawnSync: (...a: unknown[]) => unknown;
  execFile: (...a: unknown[]) => unknown;
  execFileSync: (...a: unknown[]) => unknown;
  servicePlan: (
    cmd: string,
    args?: string[],
    opts?: Record<string, unknown>,
  ) => { command: string; args: string[]; options: Record<string, unknown> } | null;
  spawnService: (
    cmd: string,
    args?: string[],
    opts?: Record<string, unknown>,
  ) => Promise<{ ok: boolean; error?: string; pid?: number; hidden?: boolean }>;
};
const { cmdLineAfterSlashS } = require_(path.join(root, "scripts/win-spawn.cjs")) as {
  cmdLineAfterSlashS: (operand: string) => string;
};

const OLLAMA = "C:\\Users\\dev\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
const LOG = "D:\\FRIDAY\\runtime\\logs\\ollama-serve.log";
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("hide", () => {
  it("forces windowsHide true unless the child is a GUI", () => {
    expect(hidden.hide({ cwd: "x" })).toEqual({ cwd: "x", windowsHide: true });
    expect(hidden.hide(undefined)).toEqual({ windowsHide: true });
    expect(hidden.hide({ windowsHide: false })).toEqual({ windowsHide: true });
    expect(hidden.hide({ cwd: "x" }, { gui: true })).toEqual({ cwd: "x", windowsHide: false });
  });
  it("never mutates the caller's options", () => {
    const options = Object.freeze({ cwd: "x" });
    expect(() => hidden.hide(options)).not.toThrow();
  });
});

describe("wrappers over node:child_process", () => {
  it("run a real child and pass windowsHide through", () => {
    const out = hidden.spawnSync(process.execPath, ["-e", "process.stdout.write('ok')"], {
      encoding: "utf8",
    }) as { stdout: string; status: number };
    expect(out.status).toBe(0);
    expect(out.stdout).toBe("ok");
    expect(
      hidden.execFileSync(process.execPath, ["-e", "process.stdout.write('hi')"], {
        encoding: "utf8",
      }),
    ).toBe("hi");
  });
  it("accept a callback form for execFile and options-less calls", async () => {
    const out = await new Promise<string>((resolve, reject) => {
      hidden.execFile(
        process.execPath,
        ["-e", "process.stdout.write('cb')"],
        { encoding: "utf8" },
        (err: Error | null, stdout: string) => (err ? reject(err) : resolve(stdout)),
      );
    });
    expect(out).toBe("cb");
    const child = hidden.spawn(process.execPath, ["-e", "0"]) as EventEmitter;
    await new Promise((resolve) => child.once("exit", resolve));
  });
});

describe("servicePlan on Windows", () => {
  const plan = () =>
    hidden.servicePlan(OLLAMA, ["serve"], {
      platform: "win32",
      comspec: "C:\\Windows\\System32\\cmd.exe",
      logFile: LOG,
      cwd: "C:\\Temp",
      env: { A: "1" },
    });

  it("is a hidden, non-detached cmd.exe start /B /BELOWNORMAL with the log inside the command line", () => {
    const p = plan()!;
    expect(p.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(p.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(cmdLineAfterSlashS(p.args[3]!)).toBe(
      `start "" /B /BELOWNORMAL "${OLLAMA}" serve >>"${LOG}" 2>&1`,
    );
    expect(p.options).toMatchObject({
      detached: false,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: "C:\\Temp",
      env: { A: "1" },
    });
    expect("logFile" in p.options).toBe(false);
  });
  it("leaves the redirect out without a log and omits the priority flag for normal", () => {
    const p = hidden.servicePlan(OLLAMA, ["serve"], { platform: "win32", priority: "normal" })!;
    expect(cmdLineAfterSlashS(p.args[3]!)).toBe(`start "" /B "${OLLAMA}" serve`);
  });
  it("defaults the shell to cmd.exe", () => {
    expect(hidden.servicePlan(OLLAMA, ["serve"], { platform: "win32" })!.command).toMatch(
      /cmd\.exe$/i,
    );
  });
  it("refuses a path or argument cmd.exe could read as a command (caller keeps the detached start)", () => {
    const w = { platform: "win32" } as const;
    expect(hidden.servicePlan("C:\\a%b\\ollama.exe", ["serve"], w)).toBeNull();
    expect(hidden.servicePlan("C:\\a&b\\ollama.exe", ["serve"], w)).toBeNull();
    expect(hidden.servicePlan('C:\\a"b\\ollama.exe', ["serve"], w)).toBeNull();
    expect(hidden.servicePlan("C:\\a^b\\ollama.exe", ["serve"], w)).toBeNull();
    expect(hidden.servicePlan("\\\\host\\share\\ollama.exe", ["serve"], w)).toBeNull();
    expect(hidden.servicePlan("ollama", ["serve"], w)).toBeNull();
    expect(hidden.servicePlan(OLLAMA, ["serve & calc"], w)).toBeNull();
    expect(hidden.servicePlan(OLLAMA, ["serve", "|x"], w)).toBeNull();
    expect(hidden.servicePlan(OLLAMA, ["serve"], { ...w, logFile: "D:\\a&b.log" })).toBeNull();
    expect(hidden.servicePlan(OLLAMA, ["serve"], { ...w, priority: "x & y" })).toBeNull();
  });
  it("accepts flag=value and path arguments", () => {
    const p = hidden.servicePlan(OLLAMA, ["serve", "--port=11434", "D:\\m\\x"], {
      platform: "win32",
    })!;
    expect(cmdLineAfterSlashS(p.args[3]!)).toContain('"serve --port=11434 D:\\m\\x"'.slice(1, -1));
  });
});

describe("servicePlan elsewhere", () => {
  it("is the unchanged detached plan", () => {
    const p = hidden.servicePlan("/usr/bin/ollama", ["serve"], { platform: "linux", cwd: "/tmp" })!;
    expect(p).toEqual({
      command: "/usr/bin/ollama",
      args: ["serve"],
      options: { cwd: "/tmp", detached: true, stdio: "ignore", windowsHide: true },
    });
  });
});

type Fake = EventEmitter & { unref: () => void; pid?: number };
function fakeSpawn(behave: (child: Fake) => void) {
  const calls: unknown[][] = [];
  const children: Fake[] = [];
  const fn = (...a: unknown[]) => {
    calls.push(a);
    const child = new EventEmitter() as Fake;
    child.unref = vi.fn();
    child.pid = 77;
    children.push(child);
    setImmediate(() => behave(child));
    return child;
  };
  return { fn, calls, children };
}

describe("spawnService", () => {
  const win = { platform: "win32", comspec: "cmd.exe", logFile: LOG } as const;

  it("on Windows resolves ok when the hidden cmd exits 0, and unrefs it", async () => {
    const s = fakeSpawn((c) => c.emit("exit", 0, null));
    const r = await hidden.spawnService(OLLAMA, ["serve"], { ...win, spawnImpl: s.fn });
    expect(r).toMatchObject({ ok: true, hidden: true });
    expect(s.calls[0]![0]).toBe("cmd.exe");
    expect((s.calls[0]![2] as Record<string, unknown>)["windowsHide"]).toBe(true);
    expect(s.children[0]!.unref).toHaveBeenCalled();
  });
  it("on Windows a non-zero exit is an honest error", async () => {
    const s = fakeSpawn((c) => c.emit("exit", 1, null));
    const r = await hidden.spawnService(OLLAMA, ["serve"], { ...win, spawnImpl: s.fn });
    expect(r.ok).toBe(false);
    expect(r.error).toBe(`could not start ${OLLAMA}`);
  });
  it("on Windows no exit within the wait is an honest error", async () => {
    const s = fakeSpawn(() => {});
    const r = await hidden.spawnService(OLLAMA, ["serve"], { ...win, spawnImpl: s.fn, waitMs: 20 });
    expect(r.ok).toBe(false);
    expect(r.error).toBe(`could not start ${OLLAMA}`);
    expect(s.children[0]!.unref).toHaveBeenCalled();
  });
  it("a spawn error is an honest error", async () => {
    const s = fakeSpawn((c) => c.emit("error", new Error("EPERM")));
    const r = await hidden.spawnService(OLLAMA, ["serve"], { ...win, spawnImpl: s.fn });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toContain("could not start");
  });
  it("falls back to the detached start when the plan is refused", async () => {
    const s = fakeSpawn((c) => c.emit("spawn"));
    const r = await hidden.spawnService("C:\\a&b\\ollama.exe", ["serve"], {
      platform: "win32",
      spawnImpl: s.fn,
    });
    expect(r).toMatchObject({ ok: true, pid: 77 });
    expect((s.calls[0]![2] as Record<string, unknown>)["detached"]).toBe(true);
  });
  it("on other systems resolves on spawn with the pid", async () => {
    const s = fakeSpawn((c) => c.emit("spawn"));
    const r = await hidden.spawnService("/usr/bin/ollama", ["serve"], {
      platform: "linux",
      spawnImpl: s.fn,
    });
    expect(r).toMatchObject({ ok: true, pid: 77 });
    expect(s.children[0]!.unref).toHaveBeenCalled();
  });
});

describe("the three Electron service starts use it (source pin)", () => {
  it("models.cjs, main.cjs and toolchain.cjs no longer start 'serve' with a bare detached spawn", () => {
    expect(read("electron/models.cjs")).toContain("hidden-process.cjs");
    expect(read("electron/toolchain.cjs")).toContain("hidden-process.cjs");
    const main = read("electron/main.cjs");
    const start = main.indexOf("spawnDetached: async (cmd, args, env)");
    expect(start).toBeGreaterThan(0);
    expect(main.slice(start, start + 600)).toContain("hidden-process.cjs");
    expect(main.slice(start, start + 600)).not.toContain("detached: true");
  });
  it("the models.cjs engine start skips the pid-based priority step for the hidden form", () => {
    const src = read("electron/models.cjs");
    const at = src.indexOf("async function startEngineNow");
    const body = src.slice(at, at + 6500);
    expect(body).toContain("spawnService");
    expect(body).toMatch(/if \(!started\.hidden\)/);
    expect(body).not.toMatch(/spawn\(cmd, args, \{\s*detached: true/);
  });
});

describe("an overrun hidden Ollama start can still be stopped", () => {
  it("models.cjs marks a hidden start with its server images and killStartingEngine ends them by name", () => {
    const src = read("electron/models.cjs");
    expect(src).toContain(
      'if (started.hidden) child.hiddenImages = ["ollama.exe", "ollama_llama_server.exe"];',
    );
    const at = src.indexOf("function killStartingEngine");
    const body = src.slice(at, at + 700);
    expect(body).toContain("child.hiddenImages");
    expect(body).toContain("killImage(name)");
    expect(src.slice(at, at + 700)).not.toContain("ollama app.exe");
  });
});

describe("killStartingEngine never signals the stale pid of a hidden start", () => {
  // The function is cut out of models.cjs and run with stubs: the hidden child is the cmd.exe that already exited.
  const run = (child: Record<string, unknown> | undefined) => {
    const src = read("electron/models.cjs");
    const at = src.indexOf("function killStartingEngine");
    const body = src.slice(at, src.indexOf("\nasync function startEngineNow", at));
    const killed: unknown[] = [];
    const images: string[] = [];
    const starting = new Map<string, unknown>(child ? [["ollama", child]] : []);
    const factory = new Function(
      "startingEngines",
      "killChild",
      "require",
      `${body}\nreturn killStartingEngine;`,
    );
    const kill = factory(
      starting,
      (c: unknown) => killed.push(c),
      () => ({
        killImage: (name: string) => images.push(name),
      }),
    );
    kill("ollama");
    return { killed, images, left: starting.size };
  };

  it("a hidden start is stopped by image only: the dead cmd.exe pid is never taskkilled", () => {
    const got = run({ pid: 4242, hiddenImages: ["ollama.exe", "ollama_llama_server.exe"] });
    expect(got.killed).toEqual([]);
    expect(got.images).toEqual(["ollama.exe", "ollama_llama_server.exe"]);
    expect(got.left).toBe(0);
  });

  it("a visible start still ends its own child, and nothing is killed by name", () => {
    const child = { pid: 7 };
    const got = run(child);
    expect(got.killed).toEqual([child]);
    expect(got.images).toEqual([]);
  });
});

describe("prefetch-toolkit refreshes PATH only when run as a script", () => {
  it("calls refreshWindowsPath inside the require.main branch, never at import", () => {
    const src = read("scripts/prefetch-toolkit.cjs");
    const main = src.indexOf("require.main === module");
    expect(main).toBeGreaterThan(0);
    expect(src.slice(main)).toContain('require("./win-path.cjs").refreshWindowsPath()');
    expect(src.slice(0, main)).not.toContain("refreshWindowsPath()");
  });
});

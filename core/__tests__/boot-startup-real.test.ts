/**
 * The start-up is real work that begins behind the preload window: the bootstrap shows the splash, waits for its first
 * paint and then loads main.cjs; the folder, the interpreter probe, the kernel, the warm-ups and the migrations run while
 * the splash and the boot screen are up, and the splash closes only once the window is visible and its first frame has
 * arrived. These tests pin that chain and the pieces that make it honest and quick: the kernel wait follows the tier
 * budget, a late kernel repairs a blocked report, a start that changes nothing writes nothing, one interpreter probe is
 * shared, and the compile cache is written once. Fake files, fake child process; nothing needs a PC or a date.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const main = read("electron/main.cjs");

/** The source of one top-level function of main.cjs, found by its name and balanced braces. */
function functionSource(name: string): string {
  const start = main.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start, `${name} is declared in main.cjs`).toBeGreaterThanOrEqual(0);
  const open = main.indexOf("{", main.indexOf(")", start));
  let depth = 0;
  for (let i = open; i < main.length; i += 1) {
    if (main[i] === "{") depth += 1;
    else if (main[i] === "}") {
      depth -= 1;
      if (depth === 0) return main.slice(start, i + 1);
    }
  }
  throw new Error(`${name} is not closed`);
}

describe("the real start runs behind the preload window", () => {
  it("the bootstrap shows the splash, waits for its paint, and only then loads main.cjs", () => {
    const source = read("electron/bootstrap.cjs");
    const shown = source.indexOf("const splash = early.create(");
    const waited = source.indexOf("await splash.whenPainted(");
    const loaded = source.lastIndexOf("loadMain(splash);");
    expect(shown).toBeGreaterThan(0);
    expect(waited).toBeGreaterThan(shown);
    expect(loaded).toBeGreaterThan(waited);
  });

  it("then the folder, the window, the interpreter probe, the folder work and the kernel follow in that order", () => {
    const ready = main.slice(main.indexOf("const root = await resolveWorkspaceRoot();"));
    const order = [
      "const root = await resolveWorkspaceRoot();",
      "createWindow();",
      'void resolvePython(app.isPackaged ? null : path.join(__dirname, "..")).catch(() => null);',
      "await prepareRootAfterWindow(root);",
      "await startKernel(root);",
      'bootBegin("Starting services"',
    ].map((needle) => ready.indexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the splash closes only when the window is visible and its first frame has arrived", () => {
    expect(main).toContain("if (win.isVisible() && interfaceMounted) earlySplash.close();");
    expect(main).toContain('ipcMain.on("ui:first-frame"');
  });

  it("the preload bar and line follow the same events as the boot screen (progress and status, never a stage list)", () => {
    const emit = functionSource("bootEmit");
    expect(emit).toContain("earlySplash.progress(percent, progress.detail || progress.label);");
    expect(emit).not.toContain("earlySplash.stage");
    expect(functionSource("bootDetail")).toContain("earlySplash.status(detail)");
  });
});

describe("the kernel wait and the report that follows it", () => {
  it("'Verifying kernel' waits as long as the kernel follower does, instead of reporting a blocker after 15 s", () => {
    expect(main).toContain(
      "kernelAlive: () => waitForKernel(kernelWait.startBudgetMs(scheduler.tier())),",
    );
    expect(main).not.toContain("kernelAlive: () => waitForKernel(15000)");
  });

  it("a kernel that answers late runs the startup flow once more, only when the report said it was not responding", () => {
    const at = main.indexOf(
      "void runStartup();",
      main.indexOf("kernelReadyEffects = kernelInstanceId;"),
    );
    expect(at).toBeGreaterThan(0);
    const block = main.slice(at - 200, at + 20);
    expect(block).toContain("if (!startupJob && lastStartup && lastStartup.kernelAlive === false)");
    // It is inside the once-per-kernel-instance block, so a normal start never runs the flow twice.
    const instance = main.indexOf("if (kernelReadyEffects !== kernelInstanceId) {");
    expect(instance).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(instance);
  });
});

describe("a start that changes nothing writes nothing", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });
  const folder = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pointer-"));
    dirs.push(dir);
    return dir;
  };

  /** settingsAlreadyName of main.cjs over a fake pointer file and the real files of a temp folder. */
  function rig() {
    const user = folder();
    const own = folder();
    fs.mkdirSync(path.join(own, "config"), { recursive: true });
    const pointer = path.join(user, "friday-settings.json");
    const copy = path.join(own, "config", "friday-settings.json");
    const settingsCache = {
      read: (file: string) => {
        try {
          return { ok: true, value: JSON.parse(fs.readFileSync(file, "utf8")) };
        } catch (error) {
          return {
            ok: false,
            reason: (error as NodeJS.ErrnoException).code ? "absent" : "invalid",
          };
        }
      },
    };
    const sameFolder = require_("../../electron/friday-paths.cjs").sameFolder as (
      a: unknown,
      b: unknown,
    ) => boolean;
    const make = new Function(
      "settingsCache",
      "paths",
      "bootstrapSettingsFile",
      "workspaceSettingsFile",
      `return (${functionSource("settingsAlreadyName")});`,
    );
    const settingsAlreadyName = make(
      settingsCache,
      { sameFolder },
      () => pointer,
      (r: string) => (r ? path.join(r, "config", "friday-settings.json") : null),
    ) as (root: string) => boolean;
    return { own, pointer, copy, settingsAlreadyName };
  }

  it("skips the write only when both files read as valid JSON and both name the folder", () => {
    const { own, pointer, copy, settingsAlreadyName } = rig();
    expect(settingsAlreadyName(own)).toBe(false);
    fs.writeFileSync(pointer, JSON.stringify({ workspaceRoot: own }));
    expect(settingsAlreadyName(own)).toBe(false);
    fs.writeFileSync(copy, JSON.stringify({ workspaceRoot: own, theme: "dark" }));
    expect(settingsAlreadyName(own)).toBe(true);
    // The same folder spelled with another case or a trailing slash is the same folder.
    expect(settingsAlreadyName(own + path.sep)).toBe(true);
  });

  it("writes (and so repairs) whenever either file is missing, damaged or names another folder", () => {
    const { own, pointer, copy, settingsAlreadyName } = rig();
    fs.writeFileSync(pointer, JSON.stringify({ workspaceRoot: own }));
    fs.writeFileSync(copy, JSON.stringify({ workspaceRoot: path.join(own, "elsewhere") }));
    expect(settingsAlreadyName(own)).toBe(false);
    fs.writeFileSync(copy, JSON.stringify({ workspaceRoot: own }));
    fs.writeFileSync(pointer, JSON.stringify({ workspaceRoot: path.join(own, "old") }));
    expect(settingsAlreadyName(own)).toBe(false);
    fs.writeFileSync(pointer, "{ not json");
    expect(settingsAlreadyName(own)).toBe(false);
    fs.writeFileSync(pointer, JSON.stringify({}));
    expect(settingsAlreadyName(own)).toBe(false);
    expect(settingsAlreadyName("")).toBe(false);
  });

  it("is used only for the program's own folder; the other branches and the registry repair are unchanged", () => {
    const resolver = functionSource("resolveWorkspaceRoot");
    expect(resolver).toContain(
      "if (!settingsAlreadyName(own)) writeSettings({ ...readSettings(), workspaceRoot: own });",
    );
    expect(resolver).toContain("void repairWorkspacePointer(own, recorded, settled);");
    expect(resolver).toContain("writeSettings({ ...readSettings(), workspaceRoot: fromEnv });");
    expect(resolver).toContain(
      "writeSettings({ ...readSettings(), workspaceRoot: fromRegistry });",
    );
    expect(resolver.match(/settingsAlreadyName\(/g)).toHaveLength(1);
  });
});

describe("one interpreter probe, started beside the window", () => {
  it("callers that ask for the same interpreter at the same time share one probe; a different key or a forced call probes again", async () => {
    const childProcess = require_("node:child_process") as { execFile: unknown };
    const real = childProcess.execFile;
    const calls: string[] = [];
    childProcess.execFile = (
      exe: string,
      _args: string[],
      _opts: unknown,
      done: (error: null, out: string) => void,
    ) => {
      calls.push(exe);
      // The whole answer of a 64-bit Windows Python with every package: on Windows another platform is refused.
      setTimeout(() => done(null, `${process.execPath}\n3.13.1\nwin-amd64\n\n`), 20);
      return { pid: 0 };
    };
    const file = require_.resolve("../../electron/python.cjs");
    const before = require_.cache[file];
    delete require_.cache[file];
    try {
      const python = require_("../../electron/python.cjs") as {
        resolvePython: (projectRoot?: string | null, force?: boolean) => Promise<unknown>;
        invalidatePython: () => void;
      };
      // One resolution on its own: how many probes it costs on this machine.
      await python.resolvePython(null);
      const single = calls.length;
      python.invalidatePython();
      calls.length = 0;
      const [a, b, c] = await Promise.all([
        python.resolvePython(null),
        python.resolvePython(null),
        python.resolvePython(null),
      ]);
      expect(calls.length).toBe(single);
      expect(a).toBe(b);
      expect(b).toBe(c);
      // The answer is cached afterwards: no probe at all.
      calls.length = 0;
      await python.resolvePython(null);
      expect(calls.length).toBe(0);
      // A forced call (the runtime was repaired) probes again.
      await python.resolvePython(null, true);
      expect(calls.length).toBe(single);
    } finally {
      childProcess.execFile = real;
      if (before) require_.cache[file] = before;
      else delete require_.cache[file];
    }
  });

  it("main starts the probe after the window exists, never in the boot self-test or the readiness run, and the kernel start joins it", () => {
    const at = main.indexOf(
      'void resolvePython(app.isPackaged ? null : path.join(__dirname, "..")).catch(() => null);',
    );
    expect(at).toBeGreaterThan(main.indexOf('scheduler.milestone("window-created");'));
    expect(main.slice(at - 120, at)).toContain(
      'if (!process.env.FRIDAY_BOOT_SELFTEST && process.env.FRIDAY_READINESS !== "1") {',
    );
    // The kernel start asks for the same interpreter with the same key, so it joins the probe in flight.
    expect(main).toContain(
      'const resolvedPython = await resolvePython(app.isPackaged ? null : path.join(__dirname, ".."));',
    );
    expect(read("electron/python.cjs")).toContain("inflight.clear();");
  });
});

describe("the compile cache is written once, in an idle task", () => {
  it("flushes through node:module when it can, never in the boot self-test, and a failure is only logged", () => {
    const at = main.indexOf('id: "compile-cache-flush"');
    expect(at).toBeGreaterThan(0);
    const task = main.slice(at, at + 900);
    expect(task).toContain('phase: "idle"');
    expect(task).toContain('require("node:module").flushCompileCache');
    expect(task).toContain("FRIDAY_BOOT_SELFTEST");
    expect(task).toContain("catch (error)");
  });
});

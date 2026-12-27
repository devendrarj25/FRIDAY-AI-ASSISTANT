/**
 * FRIDAY · boot wiring of the install and update safety pieces
 *
 * Data migrations, the built-ins sync and the post-update model check were finished but never called.
 * These tests pin where electron/main.cjs calls them and run the real boot functions against fakes.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
const appPaths = require(path.join(root, "electron/friday-paths.cjs")) as {
  programPointerRoot: (value: string) => { root: string } | null;
};
const table = require(path.join(root, "electron/ipc-budget-table.cjs")) as {
  CHANNEL_CLASS: Record<string, string>;
};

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

function build<T>(name: string, scope: Record<string, unknown>): T {
  const names = Object.keys(scope);
  const make = new Function(...names, `return (${functionSource(name)});`);
  return make(...names.map((key) => scope[key])) as T;
}

describe("boot order in app.whenReady", () => {
  const ready = main.slice(main.indexOf("const config = ensureCanonicalConfig(root);"));

  it("runs the data steps after the canonical config and before the kernel starts", () => {
    const config = ready.indexOf("ensureRootFiles(root, { version: productVersion() });");
    const steps = ready.indexOf("runDataBootSteps(root);");
    const kernel = ready.indexOf("await startKernel(root);");
    expect(config).toBeGreaterThanOrEqual(0);
    expect(steps).toBeGreaterThan(config);
    expect(kernel).toBeGreaterThan(steps);
    expect(main.match(/runDataBootSteps\(root\)/g)).toHaveLength(1);
  });

  it("runs the migrations first, then the built-ins sync with the app folder and the workspace", async () => {
    const calls: string[] = [];
    const runDataBootSteps = build<(root: string, state: { last: unknown }) => Promise<void>>(
      "runDataBootSteps",
      {
        dataMigrations: {
          run: (r: string, v: string) => {
            calls.push(`migrate:${r}:${v}`);
            return { applied: ["0001-x"] };
          },
        },
        builtinsSync: {
          runAsync: async (args: { appRoot: string; workspaceRoot: string }) => {
            calls.push(`sync:${args.appRoot}:${args.workspaceRoot}`);
            return { ok: true, skipped: null };
          },
        },
        productVersion: () => "9.9.9.9",
        packagedCapabilityRoot: () => "/app/resources",
        log: () => undefined,
      },
    );
    const state = { last: null as unknown };
    await runDataBootSteps("/root", state);
    expect(calls).toEqual(["migrate:/root:9.9.9.9", "sync:/app/resources:/root"]);
    expect(state.last).toEqual({ ok: true, skipped: null });
  });

  it("a throwing migration step does not stop the sync, and a throwing sync does not throw", async () => {
    const log = vi.fn();
    const sync = vi.fn(async () => {
      throw new Error("sync broke");
    });
    const runDataBootSteps = build<(root: string, state: { last: unknown }) => Promise<void>>(
      "runDataBootSteps",
      {
        dataMigrations: {
          run: () => {
            throw new Error("migration broke");
          },
        },
        builtinsSync: { runAsync: sync },
        productVersion: () => "1.0.0.0",
        packagedCapabilityRoot: () => "/app",
        log,
      },
    );
    await expect(runDataBootSteps("/root", { last: null })).resolves.toBeUndefined();
    expect(sync).toHaveBeenCalledTimes(1);
    const lines = log.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.includes("migration broke"))).toBe(true);
    expect(lines.some((line) => line.includes("sync broke"))).toBe(true);
    // Each step's own time is logged, so a slow start names the step.
    expect(
      lines.some((line) => /data steps: migrations \d+ ms, built-ins sync \d+ ms/.test(line)),
    ).toBe(true);
  });

  it("runs against the root it is given, so a folder switch reaches the new root", async () => {
    const calls: string[] = [];
    const runDataBootSteps = build<(root: string, state: { last: unknown }) => Promise<void>>(
      "runDataBootSteps",
      {
        dataMigrations: {
          run: (r: string) => {
            calls.push(`migrate:${r}`);
            return { applied: [] };
          },
        },
        builtinsSync: {
          runAsync: async (args: { workspaceRoot: string }) => {
            calls.push(`sync:${args.workspaceRoot}`);
            return { ok: true, skipped: null };
          },
        },
        productVersion: () => "1.0.0.0",
        packagedCapabilityRoot: () => "/app",
        log: vi.fn(),
      },
    );
    const state = { last: null as unknown };
    await runDataBootSteps("/old", state);
    await runDataBootSteps("/new", state);
    expect(calls).toEqual(["migrate:/old", "sync:/old", "migrate:/new", "sync:/new"]);
  });

  it("keeps the kill switches in the modules, not in main", () => {
    expect(fs.readFileSync(path.join(root, "electron/data-migrations.cjs"), "utf8")).toContain(
      "FRIDAY_DATA_MIGRATIONS",
    );
    expect(fs.readFileSync(path.join(root, "electron/builtins-sync.cjs"), "utf8")).toContain(
      "FRIDAY_BUILTINS_SYNC",
    );
  });
});

describe("post-update model check", () => {
  const scope = (check: () => Promise<unknown>) => ({
    getWorkspaceRoot: () => "/root",
    productVersion: () => "1.2.5.8",
    installInventory: { postUpdateCheck: check },
    log: vi.fn(),
  });

  it("is a startup task and also asked after the inventory is recorded", () => {
    expect(main).toMatch(/id: "post-update-model-check",\s*phase: "idle"/);
    const record = functionSource("recordInventory");
    expect(record.indexOf("installInventory.writeInventoryAsync(")).toBeGreaterThanOrEqual(0);
    expect(record.indexOf("runPostUpdateModelCheck()")).toBeGreaterThan(
      record.indexOf("installInventory.writeInventoryAsync("),
    );
  });

  it("calls postUpdateCheck with the folder and the app version and remembers the result", async () => {
    const check = vi.fn(async () => ({ ran: true, result: { ok: true }, persisted: true }));
    const state = { last: null as unknown, settled: false, running: false };
    const run = build<(s: typeof state) => Promise<unknown>>(
      "runPostUpdateModelCheck",
      scope(check),
    );
    await run(state);
    expect(check).toHaveBeenCalledWith("/root", { version: "1.2.5.8" });
    expect(state).toMatchObject({ last: { ok: true }, settled: true, running: false });
    await run(state);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("asks again when nothing could be recorded yet, and survives a throwing check", async () => {
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ran: true, result: { ok: true }, persisted: false })
      .mockRejectedValueOnce(new Error("read failed"));
    const state = { last: null as unknown, settled: false, running: false };
    const run = build<(s: typeof state) => Promise<unknown>>(
      "runPostUpdateModelCheck",
      scope(check),
    );
    await run(state);
    expect(state.settled).toBe(false);
    await expect(run(state)).resolves.toBeNull();
    expect(state.running).toBe(false);
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe("doctor rows", () => {
  const doctor = main.slice(main.indexOf('ipcMain.handle("doctor:run"'));
  const handler = doctor.slice(0, doctor.indexOf('ipcMain.handle("doctor:csp-report"'));

  it("appends the model check row and the built-ins row to the checks", () => {
    expect(handler).toContain("modelCheckDoctorRow()");
    expect(handler).toContain("builtinsSync.doctorRow(builtinsBoot.last)");
    expect(handler.indexOf("checks.push(modelRow)")).toBeLessThan(handler.indexOf("return {"));
  });

  it("gives each row the group and status the Doctor page reads", () => {
    const modelCheckDoctorRow = build<() => Record<string, unknown> | null>("modelCheckDoctorRow", {
      installInventory: {
        readInventory: () => ({ modelCheck: { ok: false, checked: 3, bad: ["voice-a"] } }),
        modelCheckRow: (result: { ok: boolean }) => ({ id: "models-after-update", ok: result.ok }),
      },
      getWorkspaceRoot: () => "/root",
      modelCheckState: { last: null },
    });
    expect(modelCheckDoctorRow()).toMatchObject({
      id: "models-after-update",
      group: "Storage",
      status: "Warning",
      fixable: false,
    });
  });

  it("shows no model row when nothing was ever checked", () => {
    const modelCheckDoctorRow = build<() => unknown>("modelCheckDoctorRow", {
      installInventory: { readInventory: () => null, modelCheckRow: () => ({}) },
      getWorkspaceRoot: () => "/root",
      modelCheckState: { last: null },
    });
    expect(modelCheckDoctorRow()).toBeNull();
  });
});

describe("capabilities:reset-builtin", () => {
  it("is handled in main by capabilities.resetBuiltin with the roots and a string id", () => {
    expect(main).toContain(
      'ipcMain.handle("capabilities:reset-builtin", (_e, id) => {\n  const result = capabilityIndex.resetBuiltin(capabilityRoots(), String(id || ""));\n  if (result.ok) send("capabilities:changed", { reset: result.id });\n  return result;\n});',
    );
    expect(main.match(/"capabilities:reset-builtin"/g)).toHaveLength(1);
  });

  it("is exposed as resetBuiltinCapability and budgeted quick", () => {
    expect(preload).toContain(
      'resetBuiltinCapability: (id) => ipcRenderer.invoke("capabilities:reset-builtin", id),',
    );
    expect(table.CHANNEL_CLASS["capabilities:reset-builtin"]).toBe("quick");
  });
});

describe("local builds are read by the running app", () => {
  it("main.cjs finds local builds, adopts them and hands them to the inventory", () => {
    expect(main).toMatch(/localSources\.discoverLocalBundles\(/);
    expect(main).toMatch(/stagedAssets\.adopt\(/);
    expect(functionSource("recordInventory")).toContain("localSources: () => discoverLocalBuilds(");
  });
});

describe("the hand-over from the boot window to the real window", () => {
  const create = main.slice(main.indexOf("function createWindow()"));
  const reveal = create.slice(
    create.indexOf("const reveal = () => {"),
    create.indexOf("revealMainWindow = reveal;"),
  );

  it("the page's first-frame report is exposed, handled once for the main window's page, and runs the reveal", () => {
    expect(preload).toContain('uiFirstFrame: () => ipcRenderer.send("ui:first-frame"),');
    const handler = main.slice(
      main.indexOf('ipcMain.on("ui:first-frame"'),
      main.indexOf('ipcMain.handle("window:state"'),
    );
    expect(handler).toContain("event.sender !== target.webContents || interfaceMounted");
    expect(handler.indexOf("interfaceMounted = true;")).toBeLessThan(
      handler.indexOf("revealMainWindow()"),
    );
    expect(main.match(/ipcMain\.on\("ui:first-frame"/g)).toHaveLength(1);
    // A new document in the main frame has not drawn its first frame yet.
    expect(create).toMatch(/committed = false;\s*interfaceMounted = false;/);
  });

  it("shows the window on its first paint or its first frame and closes the boot window only when both are true", () => {
    // The only way past the visible check is the show itself; the boot window then leaves on "visible and mounted".
    expect(reveal).toContain("if (win.isVisible() && interfaceMounted) earlySplash.close();");
    const show = reveal.lastIndexOf("win.show();");
    const leave = reveal.indexOf("if (win.isVisible() && interfaceMounted) earlySplash.close();");
    expect(show).toBeGreaterThan(-1);
    expect(leave).toBeGreaterThan(show);
    // Every other close is for a window that is not coming (a failure page, a start hidden to the tray).
    const closes = [...reveal.matchAll(/earlySplash\.close\(\)/g)].map((m) => m.index ?? 0);
    expect(closes).toHaveLength(4);
    expect(closes.filter((at) => at > show)).toEqual([
      leave + "if (win.isVisible() && interfaceMounted) ".length,
    ]);
    expect(create).toContain('win.once("ready-to-show", () => {');
    expect(create).toContain("if (forceVisible || !earlySplash.shown) reveal();");
  });

  it("keeps the boot window with a note, never an empty window, when the page has not loaded after 20 s", () => {
    expect(create).toContain("const REVEAL_FAILSAFE_MS = 20_000;");
    expect(create).not.toContain("setTimeout(reveal, 6000)");
    const failsafe = create.slice(
      create.indexOf(
        "setTimeout(() => {\n    if (!win || win.isDestroyed() || win.isVisible()) return;",
      ),
      create.indexOf("}, REVEAL_FAILSAFE_MS);"),
    );
    expect(failsafe).toContain("if (!earlySplash.shown || pageLoaded) {");
    expect(failsafe).toContain('earlySplash.note("Still opening the FRIDAY window", "slow");');
    // A page that loaded but never got a paint signal is still shown (after a short wait), so a driver without
    // ready-to-show does not wait for the fail-safe.
    expect(create).toContain("setTimeout(revealLoadedPage, LOADED_PAGE_GRACE_MS);");
  });

  it("opens the real window in the boot window's colour", () => {
    expect(create).toContain('backgroundColor: require("./splash-assets.cjs").SPLASH_BACKGROUND,');
    expect(create).not.toContain('backgroundColor: "#141821"');
    const assets = require(path.join(root, "electron/splash-assets.cjs")) as {
      SPLASH_BACKGROUND: string;
    };
    expect(assets.SPLASH_BACKGROUND).toBe("#030b1a");
    expect(fs.readFileSync(path.join(root, "src/renderer/index.html"), "utf8")).toContain(
      `background: ${assets.SPLASH_BACKGROUND};`,
    );
  });
});

describe("what the boot window is told", () => {
  it("every boot event moves the preload bar and line only, and the stand-in splash has no stage list", () => {
    const calls: string[] = [];
    const bootEmit = build<(step: { label: string }, progress: Record<string, unknown>) => void>(
      "bootEmit",
      {
        bootSteps: [],
        send: () => undefined,
        SPLASH_BLOCKER_STEPS: new Set<string>(),
        earlySplash: {
          shown: true,
          progress: () => calls.push("progress"),
          fail: () => undefined,
          note: () => undefined,
        },
      },
    );
    bootEmit(
      { label: "Detecting installation" },
      { stage: "install", weightDone: 2, weightTotal: 10 },
    );
    expect(calls).toEqual(["progress"]);
    const stand = main.slice(
      main.indexOf("const earlySplash = (() => {"),
      main.indexOf("headlessFatalMode() && dialog"),
    );
    expect(stand).not.toContain("stage()");
    expect(stand).toContain("status() {},");
    expect(stand).toContain("progress() {},");
    expect(
      main.slice(main.indexOf("function bootEmit"), main.indexOf("function bootBegin")),
    ).not.toMatch(/earlySplash\.stage/);
  });

  it("reports the program stage once the code has loaded, and the folder stages before the kernel starts", () => {
    const ready = main.slice(main.indexOf("app\n  .whenReady()"));
    expect(ready.indexOf('boot("Loading program", "ok");')).toBeGreaterThan(
      ready.indexOf("if (!fridayInstanceLockHeld) return;"),
    );
    expect(ready.indexOf('boot("Loading program", "ok");')).toBeLessThan(
      ready.indexOf('boot("Detecting installation"'),
    );
    const prepare = functionSource("prepareRootAfterWindow");
    expect(prepare).toContain(
      "startupFlow.reportWorkspace(boot, startupFlow.describeWorkspace(root));",
    );
    expect(prepare.indexOf("startupFlow.reportWorkspace(")).toBeGreaterThan(
      prepare.indexOf("runDataBootSteps(root);"),
    );
  });

  it("tells the startup flow not to report the two folder stages again, once and only for the same folder", () => {
    // The marker is module state: read it through a small closure of the same source.
    const make = new Function(
      `let earlyWorkspaceReport; ${functionSource("takeEarlyWorkspaceReport")}; return { set: (v) => { earlyWorkspaceReport = v; }, take: takeEarlyWorkspaceReport };`,
    );
    const state = make() as {
      set: (v: string | null | undefined) => void;
      take: (root: string | null) => boolean;
    };
    state.set("/root");
    expect(state.take("/root")).toBe(true);
    expect(state.take("/root")).toBe(false);
    state.set("/root");
    expect(state.take("/other")).toBe(false);
    state.set(null);
    expect(state.take(null)).toBe(true);
    expect(main).toContain("workspaceReported: takeEarlyWorkspaceReport(getWorkspaceRoot()),");
  });
});

describe("the freeze guard while FRIDAY starts", () => {
  it("is armed by the first frame and the ready flag, and a start-up reload shows no dialog", () => {
    const create = main.slice(main.indexOf("function createWindow()"));
    expect(create).toContain(
      "const startUpFacts = { mounted: () => interfaceMounted, ready: () => !stillStarting() };",
    );
    expect(create.match(/\.\.\.startUpFacts,/g)).toHaveLength(2);
    const watched = create.slice(
      create.indexOf("windowWatch.watchWindow(win, {"),
      create.indexOf("windowWatch.start({"),
    );
    expect(watched).toContain("const starting = plan.modal === false;");
    expect(watched.indexOf("dialog.showMessageBox")).toBeGreaterThan(
      watched.indexOf("if (starting)"),
    );
    expect(watched).toContain("life.reloadRenderer();");
    // After ready the heartbeat's reload is unchanged.
    expect(create).toContain("heartbeat recovery ${plan.action}");
  });
});

describe("the folder is published before the registry is read", () => {
  /** resolveWorkspaceRoot and its pointer repair, run on fakes; `registry` is what Setup's pointer answers. */
  function harness(options: {
    own: string;
    registry: () => Promise<string | null>;
    recorded?: string;
    follow?: (root: string) => string;
  }) {
    const logs: string[] = [];
    const writes: Array<{ settings: string | undefined } | { registry: string }> = [];
    let published: string | null | undefined;
    let settings: { workspaceRoot?: string } = options.recorded
      ? { workspaceRoot: options.recorded }
      : {};
    const scope = {
      fs,
      path,
      process: { env: {} },
      PORTABLE_RUN: false,
      THROWAWAY_ROOT: /^$/,
      log: (line: string) => logs.push(line),
      paths: {
        setRoot: (value: string | null) => {
          published = value;
        },
        ownRoot: () => options.own,
        // The real reader: a pointer to the program's own files names the folder that holds App.
        programPointerRoot: appPaths.programPointerRoot,
        sameFolder: (a: string, b: string | null) =>
          Boolean(a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()),
      },
      rootMove: { follow: options.follow ?? ((root: string) => root) },
      readRegistryWorkspace: options.registry,
      readSettings: () => settings,
      writeSettings: (next: { workspaceRoot?: string }) => {
        settings = next;
        writes.push({ settings: next.workspaceRoot });
      },
      writeRegistryWorkspace: (root: string) => writes.push({ registry: root }),
      staleWorkspaceRoot: null,
      // the files on disk are covered in boot-startup-real.test.ts
      settingsAlreadyName: () => false,
    };
    const repairWorkspacePointer = build<(...args: unknown[]) => Promise<void>>(
      "repairWorkspacePointer",
      scope,
    );
    const resolve = build<() => Promise<string | null>>("resolveWorkspaceRoot", {
      ...scope,
      repairWorkspacePointer,
    });
    return { resolve, logs, writes, published: () => published };
  }

  const own = fs.mkdtempSync(path.join(os.tmpdir(), "friday-own-"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "friday-other-"));
  afterAll(() => {
    fs.rmSync(own, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  });

  it("installed again beside a kept folder, the settings in it stay; a folder without any gets what is known", () => {
    const run = (files: Record<string, Record<string, unknown>>, next: Record<string, unknown>) => {
      let written: unknown;
      const write = build<(value: unknown) => void>("writeSettings", {
        paths: appPaths,
        readJsonFile: (file: string) => files[file] ?? {},
        bootstrapSettingsFile: () => "pointer",
        seededSettingsFile: (root: string) => `${root}/settings`,
        settingsStore: { writeSync: (value: unknown) => (written = value) },
      });
      write(next);
      return written;
    };
    const his = { companionEnabled: true, windowState: { x: 1 } };
    // A new Windows account or a new install: nothing names the folder yet.
    expect(run({ "/his/settings": his }, { workspaceRoot: "/his" })).toEqual({
      ...his,
      workspaceRoot: "/his",
    });
    expect(run({}, { workspaceRoot: "/new", theme: "x" })).toEqual({
      workspaceRoot: "/new",
      theme: "x",
    });
    // The folder in use: what is saved is what counts.
    expect(
      run(
        { pointer: { workspaceRoot: "/his" }, "/his/settings": his },
        { workspaceRoot: "/his", companionEnabled: false },
      ),
    ).toEqual({ workspaceRoot: "/his", companionEnabled: false });
  });

  it("goes on in the folder he chose in Settings, and asks when that one cannot be reached", async () => {
    const chosen = harness({ own, registry: async () => other, follow: () => other });
    await expect(chosen.resolve()).resolves.toBe(path.resolve(other));
    expect(chosen.writes).toEqual([{ settings: path.resolve(other) }]);
    const gone = harness({
      own,
      registry: async () => own,
      follow: () => path.join(other, "not connected"),
    });
    await expect(gone.resolve()).resolves.toBeNull();
    expect(gone.published()).toBeNull();
    expect(gone.writes).toEqual([]);
  });

  it("answers with the program's own folder while the registry has not answered at all", async () => {
    const h = harness({ own, registry: () => new Promise(() => undefined) });
    await expect(h.resolve()).resolves.toBe(path.resolve(own));
    expect(h.published()).toBe(path.resolve(own));
    expect(h.writes).toEqual([{ settings: path.resolve(own) }]);
  });

  it("repairs a pointer that names another folder afterwards, leaves that folder alone and says so", async () => {
    const h = harness({ own, registry: async () => other, recorded: other });
    await h.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.writes).toEqual([{ settings: path.resolve(own) }, { registry: path.resolve(own) }]);
    expect(h.logs.join("\n")).toContain(
      `the recorded folder ${path.resolve(other)} is left as it is (its data is not moved or deleted)`,
    );
    expect(fs.existsSync(other)).toBe(true);
  });

  it("writes a missing pointer without a log line, and leaves a correct one untouched", async () => {
    const missing = harness({ own, registry: async () => null });
    await missing.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(missing.writes).toEqual([
      { settings: path.resolve(own) },
      { registry: path.resolve(own) },
    ]);
    expect(missing.logs).toEqual([]);

    const correct = harness({ own, registry: async () => own, recorded: own });
    await correct.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(correct.writes).toEqual([{ settings: path.resolve(own) }]);
    expect(correct.logs).toEqual([]);
  });

  it("outside its own folder, a start still waits for Setup's pointer before the window", async () => {
    const h = harness({ own: "", registry: async () => other });
    await expect(h.resolve()).resolves.toBe(path.resolve(other));
    expect(h.writes).toEqual([{ settings: path.resolve(other) }]);
  });

  /** <home>/App with FRIDAY.exe and resources/app.asar: the program folder an installed FRIDAY runs from. */
  const installedIn = (home: string) => {
    const resources = path.join(home, "App", "resources");
    fs.mkdirSync(path.join(resources, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(home, "App", "FRIDAY.exe"), "");
    fs.writeFileSync(path.join(resources, "app.asar"), "");
    return resources;
  };

  it("a pointer that names the program's resources means the folder that holds App, and is rewritten to it", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "friday-home-"));
    const other2 = fs.mkdtempSync(path.join(os.tmpdir(), "friday-other-"));
    try {
      const resources = installedIn(home);
      // The registry named <root>\App\resources (what an older build recorded).
      const fromRegistry = harness({ own: "", registry: async () => resources, recorded: other2 });
      await expect(fromRegistry.resolve()).resolves.toBe(path.resolve(home));
      expect(fromRegistry.writes).toEqual([
        { registry: path.resolve(home) },
        { settings: path.resolve(home) },
      ]);
      expect(fromRegistry.logs.join("\n")).toContain("(nothing was moved)");
      // Only the settings pointer is there, and it names a folder inside the program's resources.
      const fromSettings = harness({
        own: "",
        registry: async () => null,
        recorded: path.join(resources, "scripts"),
      });
      await expect(fromSettings.resolve()).resolves.toBe(path.resolve(home));
      expect(fromSettings.writes).toEqual([{ settings: path.resolve(home) }]);
      // Nothing was moved or deleted.
      expect(fs.existsSync(path.join(resources, "app.asar"))).toBe(true);
      expect(fs.existsSync(other2)).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(other2, { recursive: true, force: true });
    }
  });

  it("a pointer to a portable run's program files names no folder, and a data folder inside App is used as it is", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-portable-"));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "friday-home-"));
    try {
      const portable = path.join(temp, "resources");
      fs.mkdirSync(portable);
      fs.writeFileSync(path.join(portable, "app.asar"), "");
      const h = harness({ own: "", registry: async () => portable });
      await expect(h.resolve()).resolves.toBeNull();
      expect(h.writes).toEqual([]);
      expect(h.logs.join("\n")).toContain("names program files");
      installedIn(home);
      const legacy = path.join(home, "App", "data-root");
      fs.mkdirSync(path.join(legacy, "memory"), { recursive: true });
      const kept = harness({ own: "", registry: async () => legacy });
      await expect(kept.resolve()).resolves.toBe(path.resolve(legacy));
      expect(kept.writes).toEqual([{ settings: path.resolve(legacy) }]);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

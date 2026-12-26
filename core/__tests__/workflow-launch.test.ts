/**
 * `FRIDAY.exe --run-workflow <id>` (the Task Scheduler toolkit's "run a FRIDAY workflow"): the argument at the first
 * start and from a second start, the installed workflow it names, and the same gate as a scheduled workflow.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  attachWorkflowLaunch,
  runLaunchedWorkflow,
  type WorkflowLaunchHost,
} from "../../src/lib/friday/self/workflow-launch";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";

const require_ = createRequire(import.meta.url);
const launch = require_("../../electron/workflow-launch.cjs");
const EXE = "C:\\FRIDAY\\App\\FRIDAY.exe";

describe("the argument", () => {
  it("is read at a first start and in the order a second start hands it over", () => {
    expect(launch.parseRunWorkflow([EXE, "--run-workflow", "morning-brief"])).toEqual([
      "morning-brief",
    ]);
    expect(launch.parseRunWorkflow([EXE, "--run-workflow=workflows/saved/a"])).toEqual([
      "workflows/saved/a",
    ]);
    // Chromium puts its own options and every option of ours first, the plain words last.
    expect(
      launch.parseRunWorkflow([
        EXE,
        "--run-workflow",
        "--allow-file-access-from-files",
        "morning-brief",
      ]),
    ).toEqual(["morning-brief"]);
    expect(launch.parseRunWorkflow([EXE, "morning-brief"])).toEqual([]);
    expect(launch.parseRunWorkflow([EXE])).toEqual([]);
    expect(launch.parseRunWorkflow(undefined)).toEqual([]);
  });

  it("takes only a workflow id: no path, no option, no command", () => {
    for (const bad of [
      "..",
      "../x",
      "..\\x",
      "C:\\x.exe",
      "a b",
      "a;b",
      "-x",
      "skills/core/a",
      "workflows/../a",
      "workflows/a",
      "x".repeat(81),
      "",
    ])
      expect(launch.parseRunWorkflow([EXE, "--run-workflow", bad]), bad).toEqual([]);
  });

  it("is what the Task Scheduler toolkit writes", () => {
    const script = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../tools/system/task-scheduler/ps/sched.ps1"),
      "utf8",
    );
    expect(script).toContain(`${launch.FLAG} `);
  });

  it("is handed over once, and a restart keeps only what nobody took", () => {
    const queue = launch.createLaunchQueue([EXE, "--run-workflow", "a"]);
    expect(queue.argv()).toEqual(["--run-workflow=a"]);
    expect(queue.add([EXE, "--run-workflow", "a"])).toBe(0);
    expect(queue.add([EXE, "--run-workflow", "b"])).toBe(1);
    expect(queue.take()).toEqual(["a", "b"]);
    expect(queue.take()).toEqual([]);
    expect(queue.argv()).toEqual([]);
    expect(
      launch.stripRunWorkflow(["--x", "--run-workflow", "a", "--run-workflow=b", "--y"]),
    ).toEqual(["--x", "--y"]);
  });

  it("names exactly one installed workflow that is on", () => {
    const row = (id: string, enabled = true) => ({ id, tree: "workflows", name: id, enabled });
    const items = [
      row("workflows/saved/brief"),
      row("workflows/daily/twice"),
      row("workflows/saved/twice"),
      row("workflows/saved/off", false),
      { id: "tools/custom/tool", tree: "tools", enabled: true },
    ];
    expect(launch.findWorkflow(items, "brief")).toMatchObject({
      ok: true,
      id: "workflows/saved/brief",
    });
    expect(launch.findWorkflow(items, "workflows/daily/twice").ok).toBe(true);
    for (const id of ["twice", "off", "tool", "none", "../x"]) {
      const found = launch.findWorkflow(items, id);
      expect(found.ok, id).toBe(false);
      expect(found.error).toBeTruthy();
    }
  });

  it("is wired in main: both starts, one take by FRIDAY's own window, and a restart that does not repeat it", () => {
    const main = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../electron/main.cjs"),
      "utf8",
    );
    const slice = (from: string, to: string) =>
      main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
    expect(main).toContain("createLaunchQueue(process.argv)");
    const second = slice('app.on("second-instance"', "\n});");
    expect(second.indexOf("launchedWorkflows.add(argv)")).toBeLessThan(
      second.indexOf("relaunchAfterExit"),
    );
    expect(second).toContain('send("workflows:launch"');
    const take = slice('ipcMain.handle("workflows:launch-take"', "\n});");
    expect(take).toContain("if (!fromMainWindow(e))");
    expect(take).toContain("ownerAutonomyState().halted === true");
    expect(slice("function restartArgv()", "\n}")).toContain(
      "stripRunWorkflow(process.argv.slice(1))",
    );
  });
});

function pack(extra: Partial<WorkflowPackManifest> = {}): WorkflowPackManifest {
  return {
    id: "workflows/saved/brief",
    name: "Morning brief",
    enabled: true,
    risk: "safe",
    schedule: "on demand",
    steps: [{ id: "s1", label: "Read", kind: "tool", ref: "x", risk: "safe" }],
    ...extra,
  } as unknown as WorkflowPackManifest;
}
function hostOf(item: WorkflowPackManifest | null, gate = {}) {
  const host = {
    list: vi.fn(async () => (item ? [item] : [])),
    run: vi.fn(async () => ({ ok: true, id: "", name: "", steps: [{}], summary: "1 step done" })),
    submit: vi.fn(async (_action: { apply: () => Promise<{ ok: boolean }> }) => undefined),
    has: () => false,
    gate: vi.fn(() => ({ halted: false, level: "balanced", ...gate })),
    notice: vi.fn(),
    now: () => 7,
  };
  return { host, typed: host as unknown as WorkflowLaunchHost };
}
const ask = { ok: true, id: "workflows/saved/brief", name: "Morning brief" };

describe("a launched workflow", () => {
  it("runs a read-only one and says so, also when it fails", async () => {
    const { host, typed } = hostOf(pack());
    expect(await runLaunchedWorkflow(ask, typed)).toBe("ran");
    expect(host.run).toHaveBeenCalledWith(ask.id, {
      dryRun: true,
      trigger: { kind: "windows-task", label: "a Windows task", at: 7 },
    });
    expect(host.notice).toHaveBeenLastCalledWith("Morning brief finished", "1 step done", "info");
    expect(host.submit).not.toHaveBeenCalled();
    host.run.mockResolvedValueOnce({ ok: false, steps: [], error: "no internet" } as never);
    expect(await runLaunchedWorkflow(ask, typed)).toBe("failed");
    expect(host.notice).toHaveBeenLastCalledWith("Morning brief failed", "no internet", "warn");
  });

  it("files one that writes, or any under Ask every time, and Stop everything still holds the late yes", async () => {
    for (const { item, gate } of [
      { item: pack({ risk: "write" }), gate: {} },
      { item: pack(), gate: { level: "strict" } },
    ]) {
      const { host, typed } = hostOf(item, gate);
      expect(await runLaunchedWorkflow(ask, typed)).toBe("filed");
      expect(host.run).not.toHaveBeenCalled();
      const [action] = host.submit.mock.calls[0]!;
      host.gate.mockReturnValueOnce({ halted: true, level: "full" });
      expect((await action.apply()).ok).toBe(false);
      expect(host.run).not.toHaveBeenCalled();
      expect((await action.apply()).ok).toBe(true);
      expect(host.run).toHaveBeenCalledWith(ask.id, expect.objectContaining({ dryRun: false }));
    }
  });

  it("does nothing but tell the owner when it is halted, refused by main, off or gone", async () => {
    for (const { request, item, gate } of [
      { request: ask, item: pack(), gate: { halted: true } },
      { request: { ok: false, id: "x", error: "not installed" }, item: pack(), gate: {} },
      { request: ask, item: pack({ enabled: false }), gate: {} },
      { request: ask, item: null, gate: {} },
    ]) {
      const { host, typed } = hostOf(item, gate);
      expect(await runLaunchedWorkflow(request, typed)).toBe("held");
      expect(host.run).not.toHaveBeenCalled();
      expect(host.submit).not.toHaveBeenCalled();
      expect(host.notice).toHaveBeenCalledTimes(1);
    }
  });

  it("is taken at the first paint and again when a second start brings one", async () => {
    const { host, typed } = hostOf(pack());
    const queue = [[ask], [], [ask]];
    let bring: (payload: unknown) => void = () => undefined;
    const off = vi.fn();
    const stop = attachWorkflowLaunch(
      {
        takeLaunchWorkflows: async () => ({ ok: true, workflows: queue.shift() ?? [] }),
        onLaunchWorkflow: (cb) => {
          bring = cb;
          return off;
        },
      },
      async () => typed,
    );
    await vi.waitFor(() => expect(host.run).toHaveBeenCalledTimes(1));
    bring({});
    bring({});
    await vi.waitFor(() => expect(host.run).toHaveBeenCalledTimes(2));
    stop();
    expect(off).toHaveBeenCalled();
    expect(() => attachWorkflowLaunch(undefined)()).not.toThrow();
  });
});

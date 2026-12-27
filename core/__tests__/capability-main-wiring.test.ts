/**
 * The capability manager is wired into the desktop's main process (electron/main.cjs): the pieces are tested one by one
 * (capability-host, route-executor, model-residency, model-prewarm, mcp-sessions, plugins-managed) and these pins hold the
 * seams between them, so a later edit cannot quietly cut a join. Reads the source; starts nothing.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const preload = readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
const require_ = createRequire(import.meta.url);
const budget = require_("../../electron/ipc-budget-table.cjs") as {
  CHANNEL_CLASS?: Record<string, string>;
  classify?: (channel: string) => string;
};

const between = (from: string, to: string) => {
  const start = main.indexOf(from);
  expect(start, `${from} is in main.cjs`).toBeGreaterThan(-1);
  const end = main.indexOf(to, start + from.length);
  return main.slice(start, end === -1 ? undefined : end);
};

describe("Stop everything and quit reach the capability manager", () => {
  it("the governor is built with the residency options and the halt and resume hooks", () => {
    const block = between("const governor = (() => {", "const loadLeases");
    expect(block).toContain("...residency.governorOptions()");
    expect(block).toContain("onHalt: [(reason) => governorHalt.hook?.(reason)]");
    expect(block).toContain("onResume: [() => governorHalt.resume?.()]");
    expect(block).toContain("modelResidency.createEvictor");
    expect(block).toContain("unloadIdleByClass: modelResidency.createClassUnload");
    expect(block).toContain("idleSweep: modelResidency.createIdleSweep");
  });

  it("the halt hook builds the wiring when needed, so workers and MCP children are stopped even if nothing started them", () => {
    const hook = between("governorHalt.hook = (reason) => {", "governorHalt.resume = ");
    expect(hook).toContain('return capabilityWiringNow().stopAll(reason || "stop-everything")');
    // The servers of the local models end with it.
    expect(hook).toContain("mainRunner.halt()");
    expect(hook).toContain("onnxRunner().stop()");
    expect(between("governorHalt.resume = () => {", "// Every download loop")).toContain(
      "return capabilityWiringNow().resume()",
    );
  });

  it("quit stops the capabilities after the plugins heard on-app-quit", () => {
    const step = between("lifeSteps.plugins = () => {", "lifeSteps.browser");
    expect(step).toContain('"on-app-quit"');
    expect(step).toContain('.stopAll("quit")');
    // The stop runs once the quit hook has settled (or failed), never beside it.
    expect(step).toContain(".then(stopCapabilities, stopCapabilities)");
  });
});

describe("the capability host rides the governor tick and boot starts nothing", () => {
  it("the governor window sweeps the host (no timer of its own)", () => {
    const window = between("function governorWindow(window)", "function cappedJob");
    expect(window).toContain("capabilityWiring?.sweep()");
  });

  it("the plugins boot task registers manifests only, within the tier's cap", () => {
    expect(main).toContain("capabilityWiringNow().ensureHost()");
    expect(main).toContain("plugins.bootOptions(scheduler.policy())");
  });

  it("the kernel gets the whole module list, the owner's own too, at its start and after a change", () => {
    expect(main).toContain("void syncKernelModules();");
    expect(main).toContain('kernelRequest("module.sync", { enabled: names, modules: rows }, 8000)');
    expect(main).toContain("if (kernelReady) void syncKernelModules();");
  });

  it("the quiet-time model warm is an idle task decided by the tier's table", () => {
    const task = between('id: "warm-chat-model"', 'id: "github-checks"');
    expect(task).toContain("bootWarmDecision");
    expect(task).toContain("warmFastChatModel()");
  });

  it("the extension families load their runner lazily", () => {
    const set = between("const LAZY_MODULES", "function loadNamed");
    for (const name of ["skills", "tools", "modules", "agents"]) {
      expect(set).toContain(`"${name}"`);
    }
  });
});

describe("local models: one spec per load, pins by session, prewarm through the prefetch lane", () => {
  it("the chat lease carries the planned spec built by the residency policy", () => {
    const lease = between("async function leaseLocalModel", "async function streamOnce(");
    expect(lease).toContain("residency.specForChat(");
    expect(lease).toContain("rows: plannedSpecRows()");
    expect(lease).not.toContain("pinned: false");
    expect(lease).toContain("coldLoadStats.record(tag");
    expect(lease).toContain("modelPrewarm?.noteUse(ollamaTag)");
  });

  it("the voice session decides what is pinned", () => {
    const handler = between('ipcMain.on("voice:state"', 'ipcMain.handle("voice:tray-state"');
    expect(handler).toContain("residency.setVoiceMode(state?.mode)");
    expect(handler).toContain("residency.setMuted(");
  });

  it("the prewarm loads through the governor's prefetch rate and never while halted", () => {
    const block = between(
      "modelPrewarm = require",
      "/** True when the governor sees this Ollama tag",
    );
    expect(block).toMatch(/loadLeases\s*\.runLoad\("prefetch"/);
    expect(block).toContain("governor.allowsPrefetch()");
    expect(block).toContain("governor.status().halted");
  });

  it("a model switch asks for a prewarm and the keep-loaded choice is the owner's, never a default", () => {
    expect(main).toContain('prewarmModelFor("model-switch", next)');
    expect(main).toContain("residency.setOwnerPins(");
    for (const channel of ["models:keep-loaded", "models:set-keep-loaded", "models:prewarm"]) {
      expect(main).toContain(`"${channel}"`);
      expect(preload).toContain(`"${channel}"`);
      const cls = budget.CHANNEL_CLASS?.[channel] ?? budget.classify?.(channel);
      expect(cls).toBe("quick");
    }
  });
});

describe("chat runs the planned route", () => {
  it("only the executor shapes leave the one-after-another walk, which stays the default", () => {
    expect(main).toContain(
      'const EXECUTOR_SHAPES = new Set(["cascade-up", "cascade-down", "hedge", "race", "ensemble"])',
    );
    const start = between("async function startChat(request)", "async function runParallelChat");
    expect(start).toContain("planChatRoute(");
    expect(start).toContain("EXECUTOR_SHAPES.has(plan.shape) && plan.legs.length >= 2");
    expect(start).toContain("walkCandidates ? 2 : 0");
  });

  it("every leg is one streamOnce, so the privacy and billing gates, the lease and the watchdog apply to each", () => {
    const run = between("async function runPlannedChat", "/** Nothing could answer");
    expect(run).toContain("modelRouter.executeRoute({");
    expect(run).toContain("await streamOnce({");
    expect(run).toContain("requestId: legId");
    expect(run).toContain("cancelLeg: (legId) => stopChat(legId)");
    expect(run).toContain("noteChatLegFailure(");
    expect(run).toContain("noteChatLegSuccess(");
  });

  it("the plan is built with the privacy classification of the exact text and the billing state", () => {
    const plan = between("function planChatRoute", "async function runPlannedChat");
    expect(plan).toContain("privacyFirewall.egressContent(prompt, ownerText)");
    expect(plan).toContain('"sensitive"');
    expect(plan).toContain("netStatus.isOffline()");
    expect(plan).toContain("firewallAllowsPaid: unlocked.allowed === true");
    expect(plan).toContain("budgetAllows: modelBudget().allows");
  });

  it("both paths finish with the route record in chat:done, and Stop reaches every leg", () => {
    expect(main).toContain(
      'send("chat:done", { requestId, modelId: model.id, answeredBy, route })',
    );
    expect(main).toContain("route: result.route,");
    const stop = between("function stopChat(requestId)", "// -----");
    expect(stop).toContain("chatAborts.abort(requestId)");
    expect(stop).toContain("legOf(requestId, id)");
    const abort = readFileSync(new URL("../../electron/chat-abort.cjs", import.meta.url), "utf8");
    expect(abort).toContain("`${rootId}-h`");
    expect(abort).toContain("`${rootId}-multi-`");
  });

  it("a leg streams to the executor's sink instead of the window", () => {
    const raw = between("async function streamOnceRaw", "async function startChat");
    expect(raw).toContain("sink.delta(text,");
    expect(raw).toContain("sink.tool(name)");
  });

  it("governor:status carries the capability, residency, prewarm and route summary", () => {
    const status = between("function governorStatusNow()", 'ipcMain.handle("governor:status"');
    for (const key of ["capabilities:", "residency:", "prewarm:", "route:"]) {
      expect(status).toContain(key);
    }
  });
});

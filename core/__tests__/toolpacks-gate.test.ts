/**
 * Catalog toolkit calls go through the one gate in electron/main.cjs. A kernel-backed action is authorized for its own
 * kernel tool and exact kernel arguments and runs through kernel `tool.exec` with that signed token (the old direct
 * Python bridge, electron/kernel-tool-run.cjs, is gone); any other action passes `gateToolCall` before tools.cjs runs
 * it. Running a turned-off tool (the Tools page's Test) is honoured only from FRIDAY's own window. Bulk switches write
 * once, broadcast once and sync the kernel once, and the kernel's tool switches are derived from the toolkit actions.
 * The real functions are cut out of main.cjs and run here with their collaborators replaced.
 */
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = resolve(__dirname, "../..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8").replace(/\r\n/g, "\n");
const main = read("electron/main.cjs");

/** One top-level function of main.cjs, found by its first line and closed by brace counting. */
function extract(signature: string): string {
  const start = main.indexOf(signature);
  expect(start, `${signature} is in main.cjs`).toBeGreaterThan(-1);
  const open = main.indexOf("{", main.indexOf(")", start));
  let depth = 0;
  for (let at = open; at < main.length; at += 1) {
    if (main[at] === "{") depth += 1;
    else if (main[at] === "}") {
      depth -= 1;
      if (depth === 0) return main.slice(start, at + 1);
    }
  }
  throw new Error(`${signature} is not closed`);
}

/** One `ipcMain.handle(...)` registration, to its closing `});`. */
function handler(channel: string): string {
  const start = main.indexOf(`ipcMain.handle("${channel}"`);
  expect(start, channel).toBeGreaterThan(-1);
  return main.slice(start, main.indexOf("\n});", start) + 4);
}

type Deps = Record<string, unknown>;
function build<T>(source: string, name: string, deps: Deps): T {
  // Beside what a test gives: no plugin listens or stands on guard, and somebody is watching the call.
  const world: Record<string, unknown> = {
    plugins: { emitEvent: () => undefined, guardTool: async () => ({ ok: true }) },
    unwatchedCall: { getStore: () => undefined },
    ...deps,
  };
  const names = Object.keys(world);
  const factory = new Function(...names, `${source}\nreturn ${name};`);
  return factory(...names.map((key) => world[key])) as T;
}

const RISK_RANK = { safe: 0, write: 1, exec: 2 };
const strongerRisk = build<(a: unknown, b?: unknown) => string>(
  extract("function strongerRisk(a, b) {"),
  "strongerRisk",
  { RISK_RANK },
);
/* The real resolver (tools.cjs `resolveAction`) over the real catalogue, with a fresh workspace per test. */
const fridayToolsReal = require_("../../electron/tools.cjs") as {
  resolveAction: (
    roots: unknown,
    id: string,
    input?: Record<string, unknown>,
  ) => Record<string, unknown>;
  kernelToolStates: (roots: unknown) => Record<string, boolean | null>;
};
const capabilitiesReal = require_("../../electron/capabilities.cjs") as {
  setEnabledMany: (
    roots: unknown,
    changes: Array<{ id: string; enabled: boolean; explicit?: boolean }>,
  ) => { ok: boolean; applied: unknown[]; refused: unknown[] };
  setKernelRisk: (entries: Record<string, string>) => number;
  kernelRiskVersion: () => number;
};
/** The kernel's own tier table (kernel/tools.py RISK), as kernel `tool.list` reports it at ready. */
function kernelRiskTable(): Record<string, string> {
  const source = readFileSync(join(root, "kernel", "tools.py"), "utf8");
  const block = source.slice(
    source.indexOf("RISK = {"),
    source.indexOf("\n}", source.indexOf("RISK = {")),
  );
  return Object.fromEntries(
    [...block.matchAll(/"([\w.]+)":\s*"(safe|write|exec)"/g)].map((m) => [m[1], m[2]]),
  );
}
const LAUNCH_ID = "tools/applications/apps-windows#launch";
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
function workspace(on: string[] = [], off: string[] = []) {
  const roots = { appRoot: root, workspaceRoot: mkdtempSync(join(tmpdir(), "friday-gate-")) };
  made.push(roots.workspaceRoot);
  if (on.length || off.length) {
    const done = capabilitiesReal.setEnabledMany(roots, [
      ...on.map((id) => ({ id, enabled: true, explicit: true })),
      ...off.map((id) => ({ id, enabled: false })),
    ]);
    expect(done.refused).toEqual([]);
  }
  return roots;
}
function resolverFor(roots: unknown) {
  return build<
    (roots: unknown, id: string, input?: Record<string, unknown>) => Record<string, unknown> | null
  >(extract("function resolveCatalogAction(roots, toolId, input = {}) {"), "resolveCatalogAction", {
    fridayTools: fridayToolsReal,
    strongerRisk,
  }).bind(null, roots);
}

function harness(options: {
  gate?: { allowed: boolean; reason?: string; asked?: boolean; halted?: boolean; risk?: string };
  authorize?: { allowed: boolean; reason?: string; authorization?: string | null; risk?: string };
  kernelName?: string;
  kernelArgs?: Record<string, unknown>;
  on?: string[];
}) {
  const roots = workspace(options.on ?? []);
  const gated: unknown[][] = [];
  const authorized: unknown[][] = [];
  const kernelCalls: unknown[][] = [];
  const invoked: unknown[][] = [];
  const journal: Array<Record<string, unknown>> = [];
  const fridayTools = {
    resolveAction: fridayToolsReal.resolveAction,
    invoke: async (
      _roots: unknown,
      id: string,
      input: Record<string, unknown>,
      ctx: {
        allowDisabled: boolean;
        kernel: (name: string, args: unknown) => Promise<unknown>;
        onRun: (entry: Record<string, unknown>) => void;
      },
    ) => {
      invoked.push([id, input, ctx.allowDisabled]);
      let result: Record<string, unknown> = { ok: true, value: "ran" };
      if (options.kernelName) {
        const value = await ctx.kernel(options.kernelName, options.kernelArgs ?? input);
        result =
          value && typeof value === "object"
            ? (value as Record<string, unknown>)
            : { ok: true, value };
      }
      // As tools.cjs does: the run's end is reported to the caller's journal.
      ctx.onRun({ id, action: String(id).split("#")[1] ?? null, ok: Boolean(result["ok"]) });
      return result;
    },
  };
  const resolveCatalogAction = build<unknown>(
    extract("function resolveCatalogAction(roots, toolId, input = {}) {"),
    "resolveCatalogAction",
    { fridayTools, strongerRisk },
  );
  const deps: Deps = {
    capabilityRoots: () => roots,
    fridayTools,
    resolveCatalogAction,
    fillApprovalPrompt: build<unknown>(
      extract("function fillApprovalPrompt(prompt, args) {"),
      "fillApprovalPrompt",
      {},
    ),
    recordCatalogRun: (entry: Record<string, unknown>) => journal.push(entry),
    maskSecretParams: build<unknown>(
      extract("function maskSecretParams(args, names) {"),
      "maskSecretParams",
      {},
    ),
    // The services a shipped toolkit gets and the online state (their own tests: tools-runtime-wiring, tools-health).
    toolkitServices: async () => ({}),
    isPcOnline: () => true,
    gateToolCall: async (...args: unknown[]) => {
      gated.push(args);
      return options.gate ?? { allowed: true, asked: false, risk: String(args[1]) };
    },
    authorizeToolCall: async (...args: unknown[]) => {
      authorized.push(args);
      return options.authorize ?? { allowed: true, risk: "exec", authorization: "v1.token.sig" };
    },
    kernelRequest: async (...args: unknown[]) => {
      kernelCalls.push(args);
      return { ok: true, value: "kernel ran" };
    },
  };
  const invoke = build<
    (
      id: string,
      input: unknown,
      options?: { allowDisabled?: boolean },
    ) => Promise<Record<string, unknown>>
  >(
    extract(
      "async function invokeCatalogTool(id, input, { allowDisabled = false, via = null, depth = 0 } = {}) {",
    ),
    "invokeCatalogTool",
    deps,
  );
  return { invoke, gated, authorized, kernelCalls, invoked, journal };
}

describe("resolving a catalog call", () => {
  it("finds a toolkit action by id, by T#a, and by a legacy id with its preset and rule names", () => {
    const resolve_ = resolverFor(workspace());
    expect(resolve_("tools/text/text-toolkit", { action: "slug", text: "Hi there" })).toMatchObject(
      {
        toolkitId: "tools/text/text-toolkit",
        action: "slug",
        risk: "safe",
        kernelTool: null,
        enabled: true,
      },
    );
    expect(resolve_("tools/text/text-toolkit#encode", { text: "x", codec: "hex" })).toMatchObject({
      action: "encode",
      args: { text: "x", codec: "hex" },
    });
    const legacy = resolve_("tools/text/base64-encode", { text: "hi" });
    expect(legacy).toMatchObject({
      toolkitId: "tools/text/text-toolkit",
      action: "encode",
      args: { codec: "base64", text: "hi" },
      via: "tools/text/base64-encode",
    });
    expect((legacy?.["policyKeys"] as string[]).slice(0, 3)).toEqual([
      "tools/text/text-toolkit#encode",
      "tools/text/text-toolkit",
      "tools/text/base64-encode",
    ]);
    // A short legacy id still resolves, so old flows and saved rules keep working.
    expect(resolve_("app-launch", { app: "notepad" })).toMatchObject({
      toolkitId: "tools/applications/apps-windows",
      action: "launch",
      kernelTool: "app.launch",
      risk: "exec",
      enabled: false,
    });
  });

  it("a legacy id whose action is picked by its input resolves to the action that really runs", () => {
    const resolve_ = resolverFor(workspace());
    // html-entities picks encode or decode from `mode`; the preset adds the codec.
    expect(resolve_("tools/text/html-entities", { mode: "encode", text: "<a>" })).toMatchObject({
      action: "encode",
      args: { codec: "html", text: "<a>" },
    });
    // credential-vault's old `action` values map onto the new actions; `get` is the sensitive, off one.
    expect(resolve_("tools/system/credential-vault", { action: "list" })).toMatchObject({
      toolkitId: "tools/system/secrets-vault",
      action: "list_ids",
      risk: "safe",
    });
    expect(resolve_("tools/system/credential-vault", { action: "get", id: "x" })).toMatchObject({
      action: "get_value",
      risk: "exec",
      sensitive: true,
      enabled: false,
    });
    expect(resolve_("tools/system/clipboard-history", { action: "clear" })).toMatchObject({
      toolkitId: "tools/automation/clipboard-manager",
      action: "history_clear",
      risk: "write",
    });
  });

  it("asks which action when a toolkit has several, refuses an unknown one, and treats a kernel action's tier as at least exec until the kernel says", () => {
    const resolve_ = resolverFor(workspace());
    expect(resolve_("tools/text/text-toolkit")?.["error"]).toMatch(/actions/);
    expect(resolve_("tools/text/text-toolkit#nope")).toBeNull();
    expect(resolve_("tools/nothing/here")).toBeNull();
    expect(resolve_("tools/devices/devices-hub", { action: "android_list" })).toMatchObject({
      declaredRisk: "safe",
      kernelTool: "android.list",
    });
    const strongerOnly = build<(a: unknown, b?: unknown) => string>(
      extract("function strongerRisk(a, b) {"),
      "strongerRisk",
      { RISK_RANK },
    );
    expect(strongerOnly("unheard-of")).toBe("exec");
    expect(strongerOnly("safe", "write")).toBe("write");
    expect(strongerOnly("exec", "safe")).toBe("exec");
  });
});

describe("toolpacks:invoke runs every catalog action through the one gate", () => {
  const LAUNCH = "tools/applications/apps-windows#launch";

  it("a kernel-backed action is authorized for its kernel tool and exact args, then runs through tool.exec with the token", async () => {
    const h = harness({
      kernelName: "app.launch",
      kernelArgs: { app: "notepad" },
      on: [LAUNCH],
    });
    const result = await h.invoke("tools/applications/app-launch", { app: "notepad" });
    expect(h.gated).toEqual([]);
    // tools.cjs is handed the very action the gate weighs, pinned as T#a.
    expect(h.invoked).toEqual([[LAUNCH, { app: "notepad" }, false]]);
    expect(h.authorized).toHaveLength(1);
    expect(h.authorized[0]?.[0]).toBe("app.launch");
    expect(h.authorized[0]?.[1]).toEqual({ app: "notepad" });
    expect(h.authorized[0]?.[2]).toMatchObject({ minRisk: "exec" });
    // The question is the action's own approval prompt, filled from the caller's arguments.
    expect(String((h.authorized[0]?.[2] as { prompt: string }).prompt)).toContain("“notepad”");
    expect((h.authorized[0]?.[2] as { policyKeys: string[] }).policyKeys).toEqual(
      expect.arrayContaining([
        LAUNCH,
        "tools/applications/apps-windows",
        "tools/applications/app-launch",
      ]),
    );
    expect(h.kernelCalls).toEqual([
      [
        "tool.exec",
        { name: "app.launch", args: { app: "notepad" }, authorization: "v1.token.sig" },
        120_000,
      ],
    ]);
    expect(result).toMatchObject({
      ok: true,
      action: "launch",
      toolkit: "tools/applications/apps-windows",
    });
    expect(h.journal).toHaveLength(1);
    expect(h.journal[0]).toMatchObject({
      decision: "allow",
      ok: true,
      via: "tools/applications/app-launch",
    });
  });

  it("a kernel-backed action hands the gate its declared tier, and the gate adds the kernel tool's own", async () => {
    const h = harness({ kernelName: "android.list", kernelArgs: {} });
    await h.invoke("tools/devices/devices-hub", { action: "android_list" });
    expect(h.authorized).toHaveLength(1);
    expect(h.authorized[0]?.[0]).toBe("android.list");
    expect(h.authorized[0]?.[2]).toMatchObject({ minRisk: "safe" });
  });

  it("a refused authorization never reaches the kernel", async () => {
    const h = harness({
      kernelName: "app.launch",
      kernelArgs: { app: "x" },
      on: [LAUNCH],
      authorize: { allowed: false, reason: "Stop everything is on", risk: "exec" },
    });
    const result = await h.invoke("tools/applications/apps-windows", {
      action: "launch",
      app: "x",
    });
    expect(h.kernelCalls).toEqual([]);
    expect(result).toMatchObject({ ok: false, denied: true });
    expect(h.journal.at(-1)).toMatchObject({ decision: "deny", ok: false });
  });

  it("a toolkit can reach only its action's own kernel tool", async () => {
    const h = harness({ kernelName: "shell.cmd", on: [LAUNCH] });
    const result = await h.invoke("tools/applications/apps-windows", {
      action: "launch",
      app: "x",
    });
    expect(h.authorized).toEqual([]);
    expect(h.kernelCalls).toEqual([]);
    expect(result).toMatchObject({ ok: false, denied: true });
    // An action with no kernel tool cannot borrow one either.
    const plain = harness({ kernelName: "fs.write" });
    expect(await plain.invoke("tools/automation/file-organizer", { folder: "x" })).toMatchObject({
      ok: false,
    });
    expect(plain.kernelCalls).toEqual([]);
    expect(plain.authorized).toEqual([]);
  });

  it("any other action passes gateToolCall as T#a with the resolved args first, and a refusal runs nothing", async () => {
    const h = harness({});
    await h.invoke("tools/automation/file-organizer", { folder: "Downloads" });
    expect(h.gated[0]?.slice(0, 2)).toEqual(["tools/filesystem/files#organize", "write"]);
    expect(h.invoked[0]?.[0]).toBe("tools/filesystem/files#organize");
    // The gate sees the arguments that run, and so the preset of an input-picked legacy id.
    const picked = harness({});
    await picked.invoke("tools/text/html-entities", { mode: "encode", text: "<a>" });
    expect(picked.gated[0]?.slice(0, 3)).toEqual([
      "tools/text/text-toolkit#encode",
      "safe",
      { codec: "html", text: "<a>" },
    ]);
    expect(picked.invoked[0]?.slice(0, 2)).toEqual([
      "tools/text/text-toolkit#encode",
      { codec: "html", text: "<a>" },
    ]);
    const no = harness({
      gate: { allowed: false, reason: "Stop everything is on", halted: true, risk: "write" },
    });
    const refused = await no.invoke("tools/filesystem/files", { action: "organize", folder: "x" });
    expect(no.invoked).toEqual([]);
    expect(refused).toMatchObject({ ok: false, denied: true, halted: true });
    expect(no.journal.at(-1)).toMatchObject({ decision: "deny", action: "organize" });
  });

  it("masks a secret parameter in the question, while the action itself gets the real value", async () => {
    const h = harness({});
    await h.invoke("tools/documents/pdf-studio#protect", {
      path: "report.pdf",
      password: "probe-pass-123",
    });
    expect(h.gated[0]?.slice(0, 3)).toEqual([
      "tools/documents/pdf-studio#protect",
      "write",
      { path: "report.pdf", password: "••••••" },
    ]);
    expect(JSON.stringify(h.gated[0])).not.toContain("probe-pass-123");
    expect(h.invoked[0]?.[1]).toMatchObject({ password: "probe-pass-123" });
    expect(JSON.stringify(h.journal)).not.toContain("probe-pass-123");
  });

  it("a turned-off action is refused without a question unless the Test asks for it, which still passes the gate", async () => {
    const h = harness({ kernelName: "app.close", kernelArgs: { title: "Notepad" } });
    const off = await h.invoke("tools/applications/apps-windows", { action: "close" });
    expect(off).toMatchObject({ ok: false, disabled: true });
    expect(h.invoked).toEqual([]);
    expect(h.authorized).toEqual([]);
    // The sensitive vault read is off too, whatever legacy id asks for it.
    const vault = await h.invoke("tools/system/credential-vault", { action: "get", id: "x" });
    expect(vault).toMatchObject({ ok: false, disabled: true, sensitive: true });
    expect(h.gated).toEqual([]);
    await h.invoke("tools/applications/apps-windows", { action: "close" }, { allowDisabled: true });
    expect(h.invoked[0]?.[2]).toBe(true);
    expect(h.authorized.map((call) => call[0])).toEqual(["app.close"]);
  });

  it("allowDisabled is honoured only from FRIDAY's own window", () => {
    const win = { webContents: { id: 1 } };
    const fromMainWindow = build<(event: unknown) => boolean>(
      extract("function fromMainWindow(event) {"),
      "fromMainWindow",
      { liveWin: () => win },
    );
    expect(fromMainWindow({ sender: win.webContents })).toBe(true);
    expect(fromMainWindow({ sender: { id: 2 } })).toBe(false);
    expect(fromMainWindow(undefined)).toBe(false);
    const gone = build<(event: unknown) => boolean>(
      extract("function fromMainWindow(event) {"),
      "fromMainWindow",
      { liveWin: () => null },
    );
    expect(gone({ sender: undefined })).toBe(false);
    const body = handler("toolpacks:invoke");
    expect(body).toContain("Boolean(options && options.allowDisabled) && fromMainWindow(e)");
    expect(body).toContain("invokeCatalogTool(");
  });

  it("the old direct Python bridge is gone, so no catalog call can skip the kernel's argument policy and token", () => {
    expect(existsSync(resolve(root, "electron/kernel-tool-run.cjs"))).toBe(false);
    expect(main).not.toContain("kernel-tool-run");
  });
});

describe("bulk switches and the kernel's tool switches", () => {
  function bulk(options: { trusted: boolean; applied: unknown[]; allows?: boolean }) {
    const sent: unknown[][] = [];
    const written: unknown[][] = [];
    const toggled: unknown[][] = [];
    const asked: string[] = [];
    let syncs = 0;
    const handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    const source = main.slice(
      main.indexOf("const BULK_ENABLE_LIMIT"),
      // The channel and the one function that writes, which the packs use too.
      main.indexOf("\n}\n", main.indexOf("async function switchMany(")) + 2,
    );
    build(source + "\nconst __done = true;", "__done", {
      ipcMain: {
        handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) =>
          (handlers[name] = fn),
      },
      fromMainWindow: () => options.trusted,
      confirmPluginGrant: async (id: string) => {
        asked.push(id);
        return options.allows === false
          ? { ok: false, declined: true, error: "It stays off." }
          : { ok: true };
      },
      capabilityRoots: () => ({ workspaceRoot: "/ws" }),
      capabilityIndex: {
        currentId: (_roots: unknown, id: string) =>
          id.startsWith("plugins/installed/old-") ? "plugins/installed/clips" : id,
        setEnabledMany: (...args: unknown[]) => {
          written.push(args);
          return { ok: true, applied: options.applied, refused: [] };
        },
      },
      applyCapabilityToggle: async (...args: unknown[]) => toggled.push(args),
      send: (...args: unknown[]) => sent.push(args),
      scheduleKernelToolSync: () => {
        syncs += 1;
      },
    });
    return {
      run: handlers["capabilities:set-enabled-many"]!,
      sent,
      written,
      toggled,
      asked,
      syncs: () => syncs,
    };
  }

  it("writes once, broadcasts once and syncs the kernel once, however many switches change", async () => {
    const changes = [
      { id: "tools/text/text-toolkit", enabled: true },
      { id: "tools/filesystem/files#write", enabled: false },
      { id: "modules/office/report", enabled: true },
      { id: 42, enabled: true },
    ];
    const b = bulk({
      trusted: true,
      applied: ["tools/text/text-toolkit", "tools/filesystem/files#write", "modules/office/report"],
    });
    await b.run({}, changes);
    expect(b.written).toHaveLength(1);
    expect((b.written[0]?.[1] as unknown[]).length).toBe(3);
    expect(b.sent).toEqual([["capabilities:changed", { bulk: 3 }]]);
    expect(b.syncs()).toBe(1);
    expect(b.toggled).toEqual([["modules/office/report", true]]);
  });

  it("the switch of one plugin asks what the plugin wants first; many at once, or turning off, do not", async () => {
    const one = [{ id: "plugins/installed/clips", enabled: true }];
    const no = bulk({ trusted: true, applied: ["plugins/installed/clips"], allows: false });
    expect(await no.run({}, one)).toMatchObject({ ok: false, applied: [], error: "It stays off." });
    expect(no.asked).toEqual(["plugins/installed/clips"]);
    expect(no.written).toEqual([]);
    const yes = bulk({ trusted: true, applied: ["plugins/installed/clips"] });
    expect(await yes.run({}, one)).toMatchObject({ ok: true });
    expect(yes.written).toHaveLength(1);
    // Said with the old ids of one plugin, it is that plugin's own question.
    const old = bulk({ trusted: true, applied: ["plugins/installed/clips"], allows: false });
    const parts = ["old-a", "old-b"].map((slug) => ({
      id: `plugins/installed/${slug}`,
      enabled: true,
    }));
    expect(await old.run({}, parts)).toMatchObject({ ok: false, error: "It stays off." });
    expect(old.asked).toEqual(["plugins/installed/clips"]);
    const many = bulk({ trusted: true, applied: [], allows: false });
    await many.run({}, [...one, { id: "plugins/installed/tidy", enabled: true }]);
    await many.run({}, [{ id: "plugins/installed/clips", enabled: false }]);
    await many.run({}, [{ id: "plugins/installed/clips", reset: true }]);
    expect(many.asked).toEqual([]);
    expect(many.written).toHaveLength(3);
  });

  it("passes explicit only from FRIDAY's own window, refuses a non-list, and is silent when nothing changed", async () => {
    const outside = bulk({ trusted: false, applied: [] });
    await outside.run({}, [{ id: "tools/developer/shell#cmd", enabled: true, explicit: true }]);
    expect(outside.written[0]?.[1]).toEqual([{ id: "tools/developer/shell#cmd", enabled: true }]);
    expect(outside.sent).toEqual([]);
    expect(outside.syncs()).toBe(0);
    const inside = bulk({ trusted: true, applied: [] });
    await inside.run({}, [{ id: "tools/developer/shell#cmd", enabled: true, explicit: true }]);
    expect(inside.written[0]?.[1]).toEqual([
      { id: "tools/developer/shell#cmd", enabled: true, explicit: true },
    ]);
    expect(await inside.run({}, "tools/x")).toMatchObject({ ok: false });
    expect(
      await inside.run({}, new Array(2001).fill({ id: "tools/x", enabled: true })),
    ).toMatchObject({
      ok: false,
    });
  });

  it("a single switch broadcasts too and syncs the kernel", () => {
    const body = handler("capabilities:set-enabled");
    expect(body).toContain('send("capabilities:changed"');
    expect(body).toContain("scheduleKernelToolSync()");
  });

  it("derives the kernel switches from the real catalogue: an owner off wins, an on action turns its names on, a default off stays the kernel's", () => {
    // Before the kernel reports its tiers nothing is pushed on: the kernel keeps its own defaults.
    const early = fridayToolsReal.kernelToolStates(workspace());
    expect(Object.values(early).filter((value) => value !== null)).toEqual([]);
    expect(capabilitiesReal.setKernelRisk(kernelRiskTable())).toBeGreaterThan(50);
    const fresh = fridayToolsReal.kernelToolStates(workspace());
    // A fresh install changes nothing in the kernel: nothing is pushed off.
    expect(Object.values(fresh).filter((value) => value === false)).toEqual([]);
    expect(fresh["app.launch"]).toBeNull();
    expect(fresh["sqlite.query"]).toBe(true);
    // A write action that mirrors an exec kernel tool never switches that tool on: it keeps the kernel default.
    expect(fresh["clipboard.read"]).toBeNull();
    expect(fresh["clipboard.write"]).toBeNull();
    // No exec kernel tool is switched on by a fresh install.
    const table = kernelRiskTable();
    expect(
      Object.keys(fresh).filter((name) => fresh[name] === true && table[name] === "exec"),
    ).toEqual([]);
    const owned = fridayToolsReal.kernelToolStates(
      workspace(
        [LAUNCH_ID],
        ["tools/data/data-toolkit#sqlite_query", "tools/automation/clipboard-manager#read"],
      ),
    );
    expect(owned["app.launch"]).toBe(true);
    expect(owned["sqlite.query"]).toBe(false);
    expect(owned["clipboard.read"]).toBe(false);
    capabilitiesReal.setKernelRisk({});
    // The main process pushes exactly that derivation (one implementation, in tools.cjs).
    expect(extract("async function syncKernelToolState() {")).toContain(
      "fridayTools.kernelToolStates(capabilityRoots())",
    );
  });

  it("pushes the derived switches to the kernel at ready and after changes, debounced", () => {
    expect(extract("async function syncKernelToolState() {")).toContain(
      'kernelRequest("tool.sync_state", { states }, 8000)',
    );
    expect(extract("function scheduleKernelToolSync() {")).toContain("500");
    const ready = main.slice(main.indexOf("if (kernelReadyEffects !== kernelInstanceId) {"));
    expect(ready.slice(0, ready.indexOf("return true;"))).toContain(
      "void refreshKernelToolRisk().finally(() => syncKernelToolState());",
    );
    // The kernel's tiers reach the index, so every toolkit action's effective tier counts its kernel tool.
    expect(extract("async function refreshKernelToolRisk() {")).toContain(
      "capabilityIndex.setKernelRisk?.(listed?.tools || [])",
    );
    // When the tiers change, every page and the brain are told to re-read them.
    expect(extract("async function refreshKernelToolRisk() {")).toContain(
      'send("capabilities:changed", { kernelRisk: true })',
    );
    const before = capabilitiesReal.kernelRiskVersion();
    capabilitiesReal.setKernelRisk({ "fs.list": "safe" });
    expect(capabilitiesReal.kernelRiskVersion()).toBe(before + 1);
    capabilitiesReal.setKernelRisk({ "fs.list": "safe" });
    expect(capabilitiesReal.kernelRiskVersion()).toBe(before + 1);
    capabilitiesReal.setKernelRisk({});
  });

  it("tells the Tools page whether the kernel has named its tiers yet (kernelTiersKnown)", () => {
    // A fresh index, as on the first seconds after start: the kernel has not reported a tier.
    const file = require_.resolve("../../electron/capabilities.cjs");
    const cached = require_.cache[file];
    delete require_.cache[file];
    try {
      const fresh = require_(file) as {
        list: (roots: unknown) => { items: Array<Record<string, unknown>> };
        setKernelRisk: (entries: Record<string, string>) => number;
      };
      const tools = (roots: unknown) =>
        fresh.list(roots).items.filter((item) => item["tree"] === "tools");
      const before = tools(workspace());
      expect(before.length).toBeGreaterThan(0);
      expect(before.every((item) => item["kernelTiersKnown"] === false)).toBe(true);
      expect(fresh.setKernelRisk(kernelRiskTable())).toBeGreaterThan(50);
      const after = tools(workspace());
      expect(after.every((item) => item["kernelTiersKnown"] === true)).toBe(true);
    } finally {
      if (cached) require_.cache[file] = cached;
      else delete require_.cache[file];
    }
  });

  it("every new channel is in the preload, the main process and the budget table", () => {
    const preload = read("electron/preload.cjs");
    const budget = read("electron/ipc-budget-table.cjs");
    for (const [channel, bridge] of [
      ["capabilities:set-enabled-many", "setCapabilitiesEnabled"],
      ["toolpacks:runs", "toolRuns"],
    ] as const) {
      expect(preload).toContain(`"${channel}"`);
      expect(preload).toContain(`${bridge}:`);
      expect(main).toContain(`ipcMain.handle("${channel}"`);
      expect(budget).toContain(`"${channel}": "quick"`);
    }
    // The kernel sync is the main process's own call: the renderer can never push the owner's switches.
    const methods = require_("../../electron/kernel-methods.cjs") as {
      isAllowedKernelMethod: (m: string) => boolean;
    };
    expect(methods.isAllowedKernelMethod("tool.sync_state")).toBe(false);
  });
});

describe("the approval question names what the action will do", () => {
  const fill = build<(prompt: unknown, args: unknown) => string>(
    extract("function fillApprovalPrompt(prompt, args) {"),
    "fillApprovalPrompt",
    {},
  );

  it("fills the action's own placeholders from the arguments as one short plain line", () => {
    expect(fill("Start “{app}”? Allow this launch?", { app: "notepad" })).toBe(
      "Start “notepad”? Allow this launch?",
    );
    expect(fill("Delete {path}?", { path: "a\nb\u0007c" })).toBe("Delete a b c?");
    expect(fill("Delete {path}?", {})).toBe("Delete …?");
    expect(fill("Delete {path}?", { path: { nested: true } })).toBe("Delete …?");
    expect(fill("Open {url}", { url: "x".repeat(500) }).length).toBeLessThanOrEqual(126);
    expect(fill("", { app: "x" })).toBe("");
    expect(fill(null, {})).toBe("");
  });

  it("is used by both paths of toolpacks:invoke and shown in the question", () => {
    const body = extract(
      "async function invokeCatalogTool(id, input, { allowDisabled = false, via = null, depth = 0 } = {}) {",
    );
    // Both paths fill the question from the same arguments, with a secret parameter masked first.
    expect(body.match(/fillApprovalPrompt\(call\.approvalPrompt, asked\)/g)).toHaveLength(2);
    expect(body).toContain("const asked = maskSecretParams(call.args, call.secretParams);");
    expect(extract("function resolveCatalogAction(roots, toolId, input = {}) {")).toContain(
      "found.approvalPrompt",
    );
    expect(extract('async function askOwnerForTool(name, risk, args, prompt = "") {')).toContain(
      "`Allow FRIDAY to run “${name}”?`",
    );
    expect(extract("async function authorizeToolCall(name, args, options = {}) {")).toContain(
      "prompt: options.prompt",
    );
  });
});

describe("a marketplace entry for a shipped toolkit", () => {
  it("is not sandbox-checked again: nothing was written, so install returns before the check", () => {
    const body = handler("capabilities:install");
    const early = body.indexOf("if (result.builtin) return result;");
    expect(early).toBeGreaterThan(-1);
    expect(early).toBeLessThan(body.indexOf("verifyInstalledCapabilities([result.id])"));
  });

  it("set-enabled-many passes a reset through (the safe direction) and keeps explicit for the main window only", () => {
    const body = handler("capabilities:set-enabled-many");
    expect(body).toContain("const reset = change.reset === true || change.enabled === null;");
    expect(body).toContain(
      "if (!reset && trusted && change.explicit === true) entry.explicit = true;",
    );
  });
});

describe("the owner's PC-control switch asks for the listed actions only (G3)", () => {
  const overlay = (prefs: Record<string, boolean>) =>
    build<(name: string, risk: string, decision: string) => string>(
      extract("function applyOwnerPermissionOverlay(name, risk, decision) {"),
      "applyOwnerPermissionOverlay",
      {
        ownerPrefToggle: (key: string, fallback: boolean) => prefs[key] ?? fallback,
        toolModelBridge: require_("../../electron/tool-model-bridge.cjs"),
      },
    );

  it("asks for input, window, process and service actions, and no longer for a read whose id says window", () => {
    const apply = overlay({});
    for (const name of [
      "tools/applications/apps-windows#launch",
      "tools/automation/desktop-control#type",
      "tools/system/task-manager#kill",
      "tools/browser/browser-pilot#interact",
    ])
      expect(apply(name, "exec", "allow"), name).toBe("ask");
    for (const name of [
      "tools/applications/apps-windows#which",
      "tools/browser/browser-pilot#screenshot",
      "tools/applications/apps-windows",
      "tools/applications/window-layout#monitors",
    ])
      expect(apply(name, "safe", "allow"), name).toBe("allow");
    // The old rule still covers what is not a toolkit, and the switch off means no extra question.
    expect(apply("pc.mouse_click", "exec", "allow")).toBe("ask");
    expect(
      overlay({ pcControlApproval: false })("tools/system/task-manager#kill", "exec", "allow"),
    ).toBe("allow");
    // A deny stays a deny.
    expect(apply("tools/system/task-manager#kill", "exec", "deny")).toBe("deny");
  });
});

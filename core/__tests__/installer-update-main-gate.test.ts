/**
 * The main process, not the page, decides whether a tool installs or updates: it reads the owner's stored autonomy
 * dial, uses the one data root, and runs every update through planUpdate first. Handler source is cut out of main.cjs
 * and run against fakes.
 */
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const catalog = require_(path.join(root, "electron/installer-catalog.cjs"));
const toolGate = require_(path.join(root, "electron/tool-gate.cjs"));

const gateBlock = main.slice(
  main.indexOf("// ---- install and update gate"),
  main.indexOf("// Tools the owner adds by data"),
);
const runBlock = main.slice(
  main.indexOf('ipcMain.handle("tools:run"'),
  main.indexOf("// ---- Import & in-app build"),
);

type Row = Record<string, unknown>;
function harness(opts: {
  rows: Row[];
  stored?: unknown;
  throwRead?: boolean;
  alias?: Record<string, string>;
}) {
  const handlers: Record<string, (e: unknown, a: unknown) => Promise<Record<string, unknown>>> = {};
  const order: string[] = [];
  const runJob = vi.fn(async () => {
    order.push("runJob");
    return { ok: true };
  });
  // The catalogue re-read after an update (defined above the gate block in main.cjs).
  const resyncToolCatalogue = vi.fn(async (_reason: string) => {
    order.push("resync");
  });
  const readStored = () => {
    if (opts.throwRead) throw new Error("disk");
    return opts.stored ?? null;
  };
  const fakes = {
    ipcMain: { handle: (name: string, fn: never) => void (handlers[name] = fn) },
    autonomyReader: toolGate.createAutonomyReader(readStored),
    getInstallerCatalog: () => ({
      snapshot: () => ({ rows: opts.rows }),
      planUpdate: catalog.planUpdate,
      planRollback: catalog.planRollback,
    }),
    // toolchain.toolById resolves a catalogue name ("Transformers") to its real tool, as CATALOG_ALIAS does.
    toolchain: {
      toolById: (id: string) => opts.rows.find((r) => r["id"] === (opts.alias?.[id] ?? id)) ?? null,
      runJob,
    },
    paths: { root: () => "C:/FRIDAY" },
    getWorkspaceRoot: () => "C:/other",
    log: () => undefined,
    send: () => undefined,
    resyncToolCatalogue,
  };
  const names = Object.keys(fakes);
  new Function(...names, `${gateBlock}\n${runBlock}`)(...names.map((n) => (fakes as never)[n]));
  return { handlers, runJob, resyncToolCatalogue, order };
}
const upd = { id: "git", updateStatus: "update", fit: { state: "ok" } };
const call = (h: ReturnType<typeof harness>, ch: string, arg: unknown) => h.handlers[ch]!({}, arg);

describe("installer update and tools:run main gate (source pins)", () => {
  it("the renderer's autonomy and root are not read", () => {
    expect(gateBlock + runBlock).not.toMatch(/request\?\.autonomy|job\?\.root|job\?\.autonomy/);
  });
  it("both handlers plan the update before runJob", () => {
    expect(gateBlock.indexOf("planUpdate")).toBeGreaterThan(-1);
    expect(runBlock).toMatch(/gatedToolJob/);
  });
  it("the data root comes from the paths module", () => {
    expect(gateBlock + runBlock).toMatch(/paths\.root\(\)/);
  });
});

describe("installer:update", () => {
  it("ignores a renderer 'full' and asks for consent under the stored Balanced dial", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "balanced" } });
    const out = await call(h, "installer:update", { id: "git", autonomy: "full" });
    expect(out).toMatchObject({ ok: false, allowed: false, needsConsent: true });
    expect(h.runJob).not.toHaveBeenCalled();
  });
  it("runs under the stored Full dial and uses the paths root", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full" } });
    const out = await call(h, "installer:update", { id: "git", autonomy: "ask" });
    expect(out).toMatchObject({ allowed: true, via: "full-autonomy" });
    expect(h.runJob).toHaveBeenCalledWith(
      { id: "git", action: "update", root: "C:/FRIDAY" },
      expect.any(Function),
    );
  });
  it("a halted store reads as Ask", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full", halted: true } });
    expect(await call(h, "installer:update", { id: "git" })).toMatchObject({ needsConsent: true });
  });
  it("an unreadable store reads as Ask", async () => {
    const h = harness({ rows: [upd], throwRead: true });
    expect(await call(h, "installer:update", { id: "git" })).toMatchObject({ needsConsent: true });
  });
  it("owner consent lets it run", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "balanced" } });
    const out = await call(h, "installer:update", { id: "git", consent: { granted: true } });
    expect(out).toMatchObject({ allowed: true, via: "consent" });
  });
  it("a notify-only row is refused even under Full with consent", async () => {
    const row = { id: "electron", notifyOnly: true, updateStatus: "update" };
    const h = harness({ rows: [row], stored: { approvalLevel: "full" } });
    const out = await call(h, "installer:update", { id: "electron", consent: { granted: true } });
    expect(out).toMatchObject({ ok: false, allowed: false, notifyOnly: true });
    expect(h.runJob).not.toHaveBeenCalled();
  });
});

describe("tools:run", () => {
  it("an update goes through planUpdate and a renderer root is ignored", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full" } });
    await call(h, "tools:run", { id: "git", action: "update", root: "C:/evil" });
    expect(h.runJob).toHaveBeenCalledWith(
      { id: "git", action: "update", root: "C:/FRIDAY" },
      expect.any(Function),
    );
  });
  it("an update under Balanced without consent returns needsConsent and never runs", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "balanced" } });
    const out = await call(h, "tools:run", { id: "git", action: "update", root: "C:/evil" });
    expect(out).toMatchObject({ ok: false, needsConsent: true });
    expect(h.runJob).not.toHaveBeenCalled();
  });
  it("a notify-only update is refused under Full", async () => {
    const row = { id: "node", notifyOnly: true, updateStatus: "update" };
    const h = harness({ rows: [row], stored: { approvalLevel: "full" } });
    const out = await call(h, "tools:run", { id: "node", action: "update" });
    expect(out).toMatchObject({ ok: false, notifyOnly: true });
    expect(h.runJob).not.toHaveBeenCalled();
  });
  it("a fresh install of a non-machine tool stays as it was", async () => {
    const h = harness({ rows: [{ id: "git", installed: false, home: "user" }], stored: {} });
    await call(h, "tools:run", { id: "git", action: "install" });
    expect(h.runJob).toHaveBeenCalledTimes(1);
  });
  it("a fresh machine-wide install needs consent unless Full", async () => {
    const row = { id: "git", installed: false, home: "machine" };
    const ask = harness({ rows: [row], stored: { approvalLevel: "balanced" } });
    expect(await call(ask, "tools:run", { id: "git", action: "install" })).toMatchObject({
      needsConsent: true,
    });
    expect(ask.runJob).not.toHaveBeenCalled();
    const ok = harness({ rows: [row], stored: { approvalLevel: "balanced" } });
    await call(ok, "tools:run", { id: "git", action: "install", consent: { granted: true } });
    expect(ok.runJob).toHaveBeenCalledTimes(1);
  });
});

describe("the owner's consent from the page (F1)", () => {
  const machine = { id: "git", installed: false, home: "machine" };
  it("a confirmed click's consent (true or { granted: true }) runs a machine install under Balanced", async () => {
    for (const consent of [true, { granted: true }]) {
      const h = harness({ rows: [machine], stored: { approvalLevel: "balanced" } });
      await call(h, "tools:run", { id: "git", action: "install", consent });
      expect(h.runJob).toHaveBeenCalledWith(
        { id: "git", action: "install", root: "C:/FRIDAY" },
        expect.any(Function),
      );
    }
  });
  it("anything else is no consent: Balanced still asks and nothing runs", async () => {
    for (const consent of [{ granted: "yes" }, "true", 1, { granted: false }, null]) {
      const h = harness({ rows: [machine], stored: { approvalLevel: "balanced" } });
      const out = await call(h, "tools:run", { id: "git", action: "install", consent });
      expect(out).toMatchObject({ ok: false, allowed: false, needsConsent: true });
      expect(h.runJob).not.toHaveBeenCalled();
    }
  });
  it("an update under Balanced with consent runs; Ask every time with consent runs too", async () => {
    for (const approvalLevel of ["balanced", "ask"]) {
      const h = harness({ rows: [upd], stored: { approvalLevel } });
      await call(h, "tools:run", { id: "git", action: "update", consent: { granted: true } });
      expect(h.runJob).toHaveBeenCalledTimes(1);
    }
  });
  it("a refusal names its reason as the error text, never a generic failure", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "balanced" } });
    const out = await call(h, "tools:run", { id: "git", action: "update" });
    expect(out["reason"]).toBe("Balanced asks before updating a tool");
    expect(out["error"]).toBe(out["reason"]);
    const m = harness({ rows: [machine], stored: { approvalLevel: "ask" } });
    const install = await call(m, "tools:run", { id: "git", action: "install" });
    expect(install["error"]).toBe("this install changes the whole PC: it needs your OK");
    const n = harness({
      rows: [{ id: "node", notifyOnly: true, updateStatus: "update" }],
      stored: { approvalLevel: "full" },
    });
    const notify = await call(n, "installer:update", { id: "node", consent: { granted: true } });
    expect(String(notify["error"])).toMatch(/bundled/);
  });
  it("Stop everything still reads as Ask: consent is the only way through", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full", halted: true } });
    expect(await call(h, "tools:run", { id: "git", action: "update" })).toMatchObject({
      needsConsent: true,
    });
    expect(h.runJob).not.toHaveBeenCalled();
  });
});

describe("catalogue names resolve to their real row (F2)", () => {
  const alias = { Transformers: "transformers", "Redis (server)": "Redis (Memurai)" };
  it("an update of an alias under Full reaches runJob with the page's id", async () => {
    const h = harness({
      rows: [{ id: "transformers", updateStatus: "update", installed: true }],
      stored: { approvalLevel: "full" },
      alias,
    });
    const out = await call(h, "tools:run", { id: "Transformers", action: "update" });
    expect(out).not.toMatchObject({ reason: "unknown row" });
    expect(h.runJob).toHaveBeenCalledWith(
      { id: "Transformers", action: "update", root: "C:/FRIDAY" },
      expect.any(Function),
    );
  });
  it("installer:update of an alias finds the real row too", async () => {
    const h = harness({
      rows: [{ id: "transformers", updateStatus: "update", installed: true }],
      stored: { approvalLevel: "balanced" },
      alias,
    });
    const out = await call(h, "installer:update", {
      id: "Transformers",
      consent: { granted: true },
    });
    expect(out).toMatchObject({ allowed: true, via: "consent" });
    expect(h.runJob).toHaveBeenCalledTimes(1);
  });
  it("a machine install through an alias asks for consent like its real row", async () => {
    const h = harness({
      rows: [{ id: "Redis (Memurai)", installed: false, home: "machine" }],
      stored: { approvalLevel: "balanced" },
      alias,
    });
    expect(await call(h, "tools:run", { id: "Redis (server)", action: "install" })).toMatchObject({
      needsConsent: true,
      home: "machine",
    });
    expect(h.runJob).not.toHaveBeenCalled();
  });
  it("an id that is no tool and no row is still refused as an unknown row", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full" }, alias });
    const out = await call(h, "tools:run", { id: "nothing", action: "update" });
    expect(out).toMatchObject({ ok: false, reason: "unknown row" });
    expect(h.runJob).not.toHaveBeenCalled();
  });
});

describe("the installer, not an old cache, decides whether an update is newer (F3)", () => {
  for (const updateStatus of ["current", "unknown", "error"]) {
    it(`a row the cache calls '${updateStatus}' updates under Full; the installer reuses a current copy`, async () => {
      const h = harness({
        rows: [{ id: "git", updateStatus, installed: true }],
        stored: { approvalLevel: "full" },
      });
      await call(h, "tools:run", { id: "git", action: "update" });
      expect(h.runJob).toHaveBeenCalledTimes(1);
    });
    it(`a row the cache calls '${updateStatus}' still needs consent under Balanced`, async () => {
      const h = harness({
        rows: [{ id: "git", updateStatus, installed: true }],
        stored: { approvalLevel: "balanced" },
      });
      expect(await call(h, "tools:run", { id: "git", action: "update" })).toMatchObject({
        needsConsent: true,
      });
      expect(h.runJob).not.toHaveBeenCalled();
    });
  }
  it("an unsupported PC is still refused under Full with consent", async () => {
    const h = harness({
      rows: [{ id: "git", updateStatus: "current", fit: { state: "unsupported" } }],
      stored: { approvalLevel: "full" },
    });
    const out = await call(h, "tools:run", {
      id: "git",
      action: "update",
      consent: { granted: true },
    });
    expect(out).toMatchObject({ ok: false, reason: "this PC cannot run the update" });
    expect(h.runJob).not.toHaveBeenCalled();
  });
});

describe("one newest truth and the bridge (source pins)", () => {
  it("the catalogue reads the scan's newest answers and Scan All refreshes its chains", () => {
    const block = main.slice(
      main.indexOf("let installerCatalogMemo"),
      main.indexOf('ipcMain.handle("installer:catalog"'),
    );
    expect(block).toMatch(
      /toolLatest: \(\) =>\s*\(?latestSeen \? \{ at: latestSeenAt, versions: latestSeen \}/,
    );
    const latest = main.slice(
      main.indexOf('ipcMain.handle("tools:latest"'),
      main.indexOf("// ---- Install Manager catalogue"),
    );
    expect(latest).toMatch(/latestSeenAt = Date\.now\(\)/);
    expect(latest).toMatch(
      /if \(force\)[\s\S]*getInstallerCatalog\(\)\.requestRefresh\("manual"\)/,
    );
    expect(latest).not.toMatch(/setInterval|runJob/);
  });
  it("the preload hands the page's whole job (consent included) to tools:run", () => {
    const preload = readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
    expect(preload).toMatch(/runToolJob: \(job\) => ipcRenderer\.invoke\("tools:run", job\)/);
    expect(runBlock).toMatch(/consent: job\?\.consent/);
  });
});

describe("rollback passes the same consent gate as an update", () => {
  const row = { id: "git", installed: true, updateStatus: "current" };
  it("Balanced and Ask every time without the owner's OK: needsConsent, nothing runs", async () => {
    for (const approvalLevel of ["balanced", "ask"]) {
      const h = harness({ rows: [row], stored: { approvalLevel } });
      const out = await call(h, "tools:run", { id: "git", action: "rollback" });
      expect(out).toMatchObject({ ok: false, allowed: false, needsConsent: true });
      expect(String(out["error"])).toMatch(/rolling back|rollback/i);
      expect(h.runJob).not.toHaveBeenCalled();
    }
  });
  it("a single unconfirmed click sends no consent: a word or a false flag is not an OK", async () => {
    for (const consent of [{ granted: "yes" }, "true", 1, { granted: false }, null]) {
      const h = harness({ rows: [row], stored: { approvalLevel: "balanced" } });
      expect(await call(h, "tools:run", { id: "git", action: "rollback", consent })).toMatchObject({
        needsConsent: true,
      });
      expect(h.runJob).not.toHaveBeenCalled();
    }
  });
  it("the owner's confirmed OK runs it under Balanced, with the paths root", async () => {
    const h = harness({ rows: [row], stored: { approvalLevel: "balanced" } });
    await call(h, "tools:run", { id: "git", action: "rollback", consent: { granted: true } });
    expect(h.runJob).toHaveBeenCalledWith(
      { id: "git", action: "rollback", root: "C:/FRIDAY" },
      expect.any(Function),
    );
  });
  it("Full autonomy runs it without a prompt; Stop everything reads as Ask", async () => {
    const full = harness({ rows: [row], stored: { approvalLevel: "full" } });
    await call(full, "tools:run", { id: "git", action: "rollback" });
    expect(full.runJob).toHaveBeenCalledTimes(1);
    const halted = harness({ rows: [row], stored: { approvalLevel: "full", halted: true } });
    expect(await call(halted, "tools:run", { id: "git", action: "rollback" })).toMatchObject({
      needsConsent: true,
    });
    expect(halted.runJob).not.toHaveBeenCalled();
  });
  it("a bundled runtime, an unknown row and a missing copy are refused under Full with consent", async () => {
    const cases: [Row[], string, RegExp][] = [
      [[{ id: "node", notifyOnly: true, installed: true }], "node", /bundled/],
      [[row], "nothing", /unknown row/],
      [[{ id: "git", installed: false }], "git", /not installed/],
    ];
    for (const [rows, id, reason] of cases) {
      const h = harness({ rows, stored: { approvalLevel: "full" } });
      const out = await call(h, "tools:run", {
        id,
        action: "rollback",
        consent: { granted: true },
      });
      expect(out).toMatchObject({ ok: false, allowed: false });
      expect(String(out["error"])).toMatch(reason);
      expect(h.runJob).not.toHaveBeenCalled();
    }
  });
  it("a machine-home rollback says Windows asks its own permission", async () => {
    const h = harness({
      rows: [{ ...row, home: "machine" }],
      stored: { approvalLevel: "balanced" },
    });
    expect(await call(h, "tools:run", { id: "git", action: "rollback" })).toMatchObject({
      needsConsent: true,
      home: "machine",
    });
  });
});

describe("installer:update re-reads the catalogue before it answers", () => {
  it("the scan and newest answers are read again after the job, then the answer returns", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full" } });
    const out = await call(h, "installer:update", { id: "git" });
    expect(out).toMatchObject({ ok: true, allowed: true });
    expect(h.resyncToolCatalogue).toHaveBeenCalledWith("update");
    expect(h.order).toEqual(["runJob", "resync"]);
  });
  it("a refused update reads nothing again", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "balanced" } });
    await call(h, "installer:update", { id: "git" });
    expect(h.resyncToolCatalogue).not.toHaveBeenCalled();
  });
  it("a failed re-read never turns a finished update into an error", async () => {
    const h = harness({ rows: [upd], stored: { approvalLevel: "full" } });
    h.resyncToolCatalogue.mockRejectedValueOnce(new Error("scan failed"));
    expect(await call(h, "installer:update", { id: "git" })).toMatchObject({ ok: true });
  });
});

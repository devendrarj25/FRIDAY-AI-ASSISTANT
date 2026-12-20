/**
 * What setup installed outside the app reaches the install index once at start (electron/boot-warm.cjs
 * adoptInventory): a missing or older-than-setup index gets exactly one background scan, a fresh one none, and
 * nothing runs after Stop everything or while background work is held.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const warmApi = require_("../../electron/boot-warm.cjs") as {
  createBootWarm: (deps: Record<string, unknown>) => {
    adoptInventory: () => Promise<{ ran: boolean; reason: string }>;
  };
};

function rig(over: {
  index?: { scannedAt?: string | null } | null;
  setupAt?: number | null;
  adoptedAt?: number;
  allowed?: boolean;
  halted?: boolean;
}) {
  const marks: number[] = [];
  const inventory = {
    read: vi.fn(() => (over.index === undefined ? null : over.index)),
    setupAt: vi.fn(() => over.setupAt ?? null),
    adoptedAt: vi.fn(() => over.adoptedAt ?? 0),
    markAdopted: vi.fn((at: number) => marks.push(at)),
    allowed: vi.fn(() => over.allowed ?? true),
    detect: vi.fn(async () => undefined),
    announce: vi.fn(),
  };
  const warm = warmApi.createBootWarm({
    policy: () => ({ warmAt: "spawn", warmBudgetMs: { voice: 0, model: 0 } }),
    begin: () => undefined,
    report: () => undefined,
    speech: {
      mode: () => "auto",
      installed: () => false,
      warm: async () => ({}),
      peek: async () => ({}),
    },
    model: { hasIntent: () => false, warm: async () => ({ status: "skipped" }) },
    inventory,
    halted: () => over.halted ?? false,
    now: () => 5_000_000,
  });
  return { warm, inventory, marks };
}

const at = (ms: number) => new Date(ms).toISOString();

describe("boot adopt of what setup installed", () => {
  it("a missing index gets exactly one scan, then the pages are told", async () => {
    const { warm, inventory, marks } = rig({ index: null });
    expect(await warm.adoptInventory()).toEqual({ ran: true, reason: "missing" });
    expect(inventory.detect).toHaveBeenCalledTimes(1);
    expect(inventory.announce).toHaveBeenCalledTimes(1);
    expect(marks).toEqual([5_000_000]);
  });

  it("an index older than setup's ledger is scanned once; a fresh one is not", async () => {
    const stale = rig({ index: { scannedAt: at(1_000) }, setupAt: 2_000 });
    expect((await stale.warm.adoptInventory()).ran).toBe(true);
    expect(stale.inventory.detect).toHaveBeenCalledTimes(1);

    const fresh = rig({ index: { scannedAt: at(3_000) }, setupAt: 2_000 });
    expect(await fresh.warm.adoptInventory()).toEqual({ ran: false, reason: "fresh" });
    expect(fresh.inventory.detect).not.toHaveBeenCalled();
    expect(fresh.inventory.announce).not.toHaveBeenCalled();
  });

  it("an unchanged index (same content, old scannedAt) is not scanned again after one adopt for that setup", async () => {
    const { warm, inventory } = rig({
      index: { scannedAt: at(1_000) },
      setupAt: 2_000,
      adoptedAt: 4_000,
    });
    expect((await warm.adoptInventory()).reason).toBe("fresh");
    expect(inventory.detect).not.toHaveBeenCalled();
  });

  it("an index never scanned counts as stale", async () => {
    const { warm, inventory } = rig({ index: { scannedAt: null }, setupAt: null });
    expect((await warm.adoptInventory()).ran).toBe(true);
    expect(inventory.detect).toHaveBeenCalledTimes(1);
  });

  it("Stop everything and held background work run nothing", async () => {
    const halted = rig({ index: null, halted: true });
    expect(await halted.warm.adoptInventory()).toEqual({ ran: false, reason: "halted" });
    expect(halted.inventory.detect).not.toHaveBeenCalled();
    const busy = rig({ index: null, allowed: false });
    expect(await busy.warm.adoptInventory()).toEqual({ ran: false, reason: "busy" });
    expect(busy.inventory.detect).not.toHaveBeenCalled();
  });

  it("main registers the adopt as a deferred task outside the boot self-test, with a non-forced scan", () => {
    const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    const start = main.indexOf("function startAfterKernel(");
    const body = main.slice(start, main.indexOf("function startPressureMonitor"));
    const guard = body.indexOf("if (!process.env.FRIDAY_BOOT_SELFTEST) {");
    expect(guard).toBeGreaterThan(-1);
    expect(body.indexOf('id: "inventory-adopt"')).toBeGreaterThan(guard);
    expect(body).toContain("void bootWarmNow().adoptInventory();");
    const factory = main.slice(
      main.indexOf("function bootWarmNow()"),
      main.indexOf("async function localChatTag()"),
    );
    expect(factory).toContain("toolchain.detectTools({ force: false })");
    expect(factory).toContain("setup-ledger.json");
    expect(factory).toContain("governor.allowsPrefetch()");
  });
});

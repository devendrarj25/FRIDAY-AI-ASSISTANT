/**
 * The renderer's self-maintenance bridge never rejects: a channel the main process answers late (its time budget
 * runs out while FRIDAY starts) or fails is a missing answer, so no unhandled rejection reaches the toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isIndexReady,
  selfHealth,
  selfIndex,
  selfScan,
  selfState,
  selfVerify,
  type IndexSummary,
} from "../../src/lib/friday/self/maintenance-bridge";

const expired = (channel: string) => new Error(`ipc budget expired: quick (${channel})`);

const summary = (patch: Partial<IndexSummary> = {}): IndexSummary => ({
  at: 1,
  root: "C:/FRIDAY",
  totals: { files: 12, edges: 30, broken: 0 },
  areas: {},
  entryPoints: [],
  broken: [],
  externals: 0,
  ...patch,
});

const install = (friday: Record<string, unknown>) =>
  vi.stubGlobal("window", { friday } as unknown as Window);

describe("self bridge answers", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    warn.mockRestore();
  });

  it("resolves to null when a channel rejects or runs out of its budget", async () => {
    install({
      selfIndex: () => Promise.reject(expired("self:index")),
      selfScan: () => Promise.reject(expired("self:scan")),
      selfState: () => Promise.reject(expired("self:state")),
      selfHealth: () => Promise.reject(expired("self:health")),
    });
    await expect(selfIndex(false)).resolves.toBeNull();
    await expect(selfScan()).resolves.toBeNull();
    await expect(selfState()).resolves.toBeNull();
    await expect(selfHealth()).resolves.toBeNull();
  });

  it("answers a failed verify run with no checks, never as a pass", async () => {
    install({ selfVerify: () => Promise.reject(expired("self:verify")) });
    const result = await selfVerify([]);
    expect(result.ok).toBe(false);
    expect(result.checks).toEqual([]);
  });

  it("survives a bridge call that throws before it returns a promise", async () => {
    install({
      selfIndex: () => {
        throw new Error("bridge closed");
      },
    });
    await expect(selfIndex(true)).resolves.toBeNull();
  });

  it("logs a channel once, however often it fails", async () => {
    vi.resetModules();
    const fresh = await import("../../src/lib/friday/self/maintenance-bridge");
    install({ selfHealth: () => Promise.reject(new Error("first")) });
    await fresh.selfHealth();
    await fresh.selfHealth();
    await fresh.selfHealth();
    expect(
      warn.mock.calls.filter(([line]: unknown[]) => String(line).includes("self:health")),
    ).toHaveLength(1);
  });

  it("passes real answers through and forwards the rebuild flag", async () => {
    const index = vi.fn(async (rebuild?: boolean) => summary({ at: rebuild ? 2 : 1 }));
    install({ selfIndex: index, selfScan: async () => ({ changes: 3, assessment: null }) });
    expect((await selfIndex(true))?.at).toBe(2);
    expect(index).toHaveBeenCalledWith(true);
    expect((await selfScan())?.changes).toBe(3);
  });

  it("stays null in the browser preview, where there is no bridge", async () => {
    install({});
    await expect(selfIndex()).resolves.toBeNull();
    await expect(selfState()).resolves.toBeNull();
    expect((await selfVerify()).ok).toBe(false);
  });
});

describe("a summary that is still building", () => {
  it("is not ready, and a built or older summary is", () => {
    expect(isIndexReady(null)).toBe(false);
    expect(
      isIndexReady(summary({ building: true, totals: { files: 0, edges: 0, broken: 0 } })),
    ).toBe(false);
    expect(isIndexReady(summary())).toBe(true);
    expect(isIndexReady(summary({ building: false }))).toBe(true);
  });
});

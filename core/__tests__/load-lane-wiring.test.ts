/**
 * Core's start and the Ollama server's start take their turn in the governor's one sequential model-load lane, stop
 * everything reaches the governor, and only the pinned speech size skips the queue.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const models = req("../../electron/models.cjs");

type Lane = (
  run: () => Promise<unknown>,
  o: { waitMs?: number; deadlineMs?: number; onTimeout?: () => void },
) => Promise<{ ran: boolean; value?: unknown; reason?: string }>;

describe("model-load lane: Core start", () => {
  it("runs Core's start inside the lane with a wait and a deadline hook", async () => {
    const seen: Array<Parameters<Lane>[1]> = [];
    models.setLoadLane(async (run: () => Promise<unknown>, o: Parameters<Lane>[1]) => {
      seen.push(o);
      return { ran: true, value: { ok: false, error: "through the lane" } };
    });
    try {
      const out = await models.startCore({});
      expect(out).toEqual({ ok: false, error: "through the lane" });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.waitMs).toBeGreaterThan(0);
      expect(typeof seen[0]?.onTimeout).toBe("function");
    } finally {
      models.setLoadLane(null);
    }
  });

  it("does not start Core when stop everything is on, and when stopped while it waited", async () => {
    const run = vi.fn();
    models.setLoadLane(async () => ({ ran: false, reason: "halted" }));
    try {
      const halted = await models.startCore({ spawn: run });
      expect(halted).toMatchObject({ ok: false, running: false });
      expect(run).not.toHaveBeenCalled();
    } finally {
      models.setLoadLane(null);
    }
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    models.setLoadLane(async (work: () => Promise<unknown>) => {
      await gate;
      return { ran: true, value: await work() };
    });
    try {
      const pending = models.startCore({ spawn: run });
      await models.stopCore();
      release();
      expect(await pending).toMatchObject({ ok: false, error: /stopped while loading/ });
      expect(run).not.toHaveBeenCalled();
    } finally {
      models.setLoadLane(null);
    }
  });

  it("falls back to a plain start when the lane gave up waiting", async () => {
    models.setLoadLane(async () => ({ ran: false, reason: "waited" }));
    try {
      // Nothing is installed in the test: the plain start answers with its own error, never a hang.
      const out = await models.startCore({ root: path.join(root, "nonexistent-test-root") });
      expect(out.ok).toBe(false);
      expect(out.error).not.toMatch(/everything is stopped/);
    } finally {
      models.setLoadLane(null);
    }
  });
});

describe("model-load lane: main and speech wiring", () => {
  const main = read("electron/main.cjs");
  const stt = read("electron/stt.cjs");

  it("main wires the lane to the load leases and refuses starts while halted", () => {
    expect(main).toMatch(/modelsApi\.setLoadLane\?\.\(/);
    expect(main).toMatch(/loadLeases\.runLoad\("chat", run, options\)/);
    expect(main).toMatch(/reason: "halted"/);
    expect(main).toMatch(/governor\.haltAll\("stop-everything"\)/);
  });

  it("only the pinned speech size skips the queue", () => {
    expect(stt).toMatch(/async function guardedLoad\(run, model = DEFAULT_MODEL\)/);
    expect(stt).toMatch(/pinned\s*\?\s*await loadLeases\.runLoad\("voice", run\)/);
    expect(stt).toMatch(/runLoad\("chat", run, \{ waitMs: 30_000 \}\)/);
  });

  it("Ollama's start goes through the lane only when a lane is set", () => {
    const src = read("electron/models.cjs");
    expect(src).toMatch(/if \(id !== "ollama" \|\| !loadLane\) return startEngineNow/);
  });
});

/**
 * The trained brain is used at inference: adapter flags, hot scale changes, base-mismatch and traversal refusal,
 * the cap, and the fallbacks. No real llama-server: spawn, fetch and probe are injected.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const rt = require("../../electron/llama-runtime.cjs");
const { createLlmEngineIpc } = require("../../electron/llm-engine-ipc.cjs");

const BASE = "a".repeat(64);
const OTHER = "b".repeat(64);
let root: string;
let dir: string;

const adapter = (id: string, bytes = "GGUF") => {
  mkdirSync(path.join(dir, id), { recursive: true });
  writeFileSync(path.join(dir, id, "adapter.gguf"), bytes);
};
const active = (id: string | null, scale = 1) =>
  writeFileSync(
    path.join(dir, "active.json"),
    JSON.stringify({ id, scale, previous: null, baseSha256: BASE }),
  );
const stack = (adapters: unknown[]) =>
  writeFileSync(path.join(dir, "stack.json"), JSON.stringify({ v: 1, adapters }));
const finetune = (evalBase = BASE) => ({
  resolveActive: (sha: string, d: string) => {
    const state = JSON.parse(require("node:fs").readFileSync(path.join(d, "active.json"), "utf8"));
    return sha === state.baseSha256
      ? { id: state.id, scale: state.scale }
      : { id: state.id, scale: 0, reason: "adapter retrain needed" };
  },
  readEval: () => ({ baseSha256: evalBase }),
});
const resolve = (extra = {}) =>
  rt.resolveAdapters(root, { baseSha256: BASE, finetune: finetune(), ...extra });

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-lora-"));
  dir = path.join(root, "models", "adapters");
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("adapter flags", () => {
  const base = { model: "m.gguf", port: 40123 };
  it("hot mode loads every file at scale 0, one --lora per file", () => {
    const args = rt.coreArgs({
      ...base,
      adapters: [
        { file: "/a/x.gguf", scale: 1 },
        { file: "/a/y.gguf", scale: 0.5 },
      ],
    });
    expect(args.slice(-5)).toEqual([
      "--lora-init-without-apply",
      "--lora",
      "/a/x.gguf",
      "--lora",
      "/a/y.gguf",
    ]);
  });
  it("scaled mode is the fallback form", () => {
    expect(rt.loraArgs([{ file: "/a/x.gguf", scale: 1 }], "scaled")).toEqual([
      "--lora-scaled",
      "/a/x.gguf:1",
    ]);
  });
  it("adds nothing without adapters and keeps the loopback key rules", () => {
    const args = rt.coreArgs(base);
    expect(args.join(" ")).not.toMatch(/lora/);
    expect(args).toContain("127.0.0.1");
    expect(args.join(" ")).not.toMatch(/fk-|api-key/);
  });
  it("refuses a path with a comma", () => {
    expect(() => rt.loraArgs([{ file: "/a/x,y.gguf", scale: 1 }])).toThrow();
  });
});

describe("resolveAdapters", () => {
  it("returns nothing when no record exists", () => {
    expect(resolve()).toEqual({ adapters: [], skipped: [], reason: null });
  });
  it("loads the active adapter from <root>/models/adapters/<id>/adapter.gguf", () => {
    adapter("run1");
    active("run1");
    const r = resolve();
    expect(r.adapters).toEqual([
      { id: "run1", scale: 1, skill: "general", file: path.join(dir, "run1", "adapter.gguf") },
    ]);
  });
  it("refuses an adapter trained on another base and says why", () => {
    adapter("run1");
    active("run1");
    const r = rt.resolveAdapters(root, { baseSha256: OTHER, finetune: finetune() });
    expect(r.adapters).toEqual([]);
    expect(r.reason).toBe("adapter retrain needed");
  });
  it("refuses a stacked adapter whose eval names another base", () => {
    adapter("s1");
    stack([{ id: "s1", scale: 1, skill: "code" }]);
    const r = resolve({ finetune: finetune(OTHER) });
    expect(r.adapters).toEqual([]);
    expect(r.skipped[0]).toEqual({ id: "s1", reason: "adapter retrain needed" });
  });
  it("refuses traversal ids and a missing file", () => {
    adapter("ok");
    stack([
      { id: "../evil", scale: 1 },
      { id: "a/b", scale: 1 },
      { id: "nofile", scale: 1 },
    ]);
    const r = resolve();
    expect(r.adapters).toEqual([]);
    expect(r.skipped.map((s: { reason: string }) => s.reason)).toEqual([
      "adapter id is not valid",
      "adapter id is not valid",
      "adapter.gguf is missing",
    ]);
  });
  it("orders the stack, caps it at four and guards the total scale", () => {
    for (const id of ["a", "b", "c", "d", "e"]) adapter(id);
    stack(["a", "b", "c", "d", "e"].map((id, i) => ({ id, scale: 0.4, skill: id, order: 5 - i })));
    const r = resolve();
    expect(r.adapters.map((a: { id: string }) => a.id)).toEqual(["e", "d", "c", "b"]);
    expect(r.skipped).toEqual([{ id: "a", reason: "adapter cap (4) reached" }]);
    const guard = resolve({ maxTotalScale: 0.9 });
    expect(guard.adapters).toHaveLength(2);
    expect(guard.skipped[0].reason).toMatch(/total adapter scale/);
  });
  it("rejects scale 0, negative and above the maximum", () => {
    adapter("z");
    stack([
      { id: "z", scale: 0 },
      { id: "z", scale: -1 },
    ]);
    expect(resolve().adapters).toEqual([]);
    stack([{ id: "z", scale: 9 }]);
    expect(resolve().skipped[0].reason).toBe("adapter scale is not valid");
  });
});

describe("start with adapters", () => {
  const fakeChild = () => Object.assign(new EventEmitter(), { pid: 1 });
  const setup = (files: { id: string; scale: number; file: string }[]) => {
    const calls: { args: string[] }[] = [];
    const launch = (set = files) => ({
      ok: true,
      bin: "srv",
      port: 40555,
      key: "fk-test",
      env: {},
      args: ["hot", ...set.map((s) => s.id)],
      adapterSet: { adapters: set, skipped: [], reason: null },
      altArgs: { scaled: ["scaled"], none: ["none"] },
    });
    const deps = (over: Record<string, unknown> = {}) => ({
      spawn: (_b: string, args: string[]) => {
        calls.push({ args });
        return fakeChild();
      },
      track: () => undefined,
      stop: () => undefined,
      probe: async () => ({ ok: true }),
      sleep: async () => undefined,
      ...over,
    });
    return { calls, launch, deps };
  };
  const files = [{ id: "run1", scale: 1, file: "/r/run1/adapter.gguf" }];
  type Req = {
    url: string;
    init: { method: string; headers: Record<string, string>; body?: string };
  };

  it("applies the scales with GET then POST /lora-adapters on loopback with the launch key", async () => {
    const { launch, deps } = setup(files);
    const reqs: Req[] = [];
    const fetch = async (url: string, init: Req["init"]) => {
      reqs.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 0, path: "/r/run1/adapter.gguf", scale: 0 }],
      };
    };
    const r = await rt.startEngine(root, { ...deps({ fetch }), launch: launch() });
    expect(r.ok).toBe(true);
    expect(r.adapterMode).toBe("hot");
    expect(reqs.map((q) => q.init.method)).toEqual(["GET", "POST"]);
    expect(reqs[1]?.url).toBe("http://127.0.0.1:40555/lora-adapters");
    expect(reqs[1]?.init.headers["authorization"]).toBe("Bearer fk-test");
    expect(JSON.parse(reqs[1]?.init.body as string)).toEqual([{ id: 0, scale: 1 }]);
    expect(rt.loraStatus().loaded).toEqual([{ id: "run1", scale: 1, skill: "" }]);
    expect(JSON.stringify(rt.loraStatus())).not.toMatch(/fk-test|40555/);
  });

  it("changes the scale without a restart (rollback to scale 0)", async () => {
    const { calls, launch, deps } = setup(files);
    const bodies: unknown[] = [];
    const fetch = async (_u: string, init: Req["init"]) => {
      if (init.body) bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 0, path: "/r/run1/adapter.gguf", scale: 1 }],
      };
    };
    await rt.startEngine(root, { ...deps({ fetch }), launch: launch() });
    const spawned = calls.length;
    const off = await rt.refreshAdapters(root, { fetch, baseSha256: BASE, finetune: finetune() });
    expect(off.ok).toBe(true);
    expect(rt.loraStatus().loaded).toEqual([]);
    expect(bodies.at(-1)).toEqual([{ id: 0, scale: 0 }]);
    expect(calls.length).toBe(spawned);
  });

  it("falls back to --lora-scaled when the build has no /lora-adapters", async () => {
    const { calls, launch, deps } = setup(files);
    const fetch = async () => ({ ok: false, status: 404, json: async () => null });
    const r = await rt.startEngine(root, { ...deps({ fetch }), launch: launch() });
    expect(r.ok).toBe(true);
    expect(r.adapterMode).toBe("scaled");
    expect(calls.map((c) => c.args[0])).toEqual(["hot", "scaled"]);
    expect(rt.loraStatus().notices[0]).toMatch(/no \/lora-adapters/);
  });

  it("a failed adapter load starts the base brain without adapters", async () => {
    const { calls, launch, deps } = setup(files);
    let n = 0;
    const probe = async () => ({ ok: calls.length > 1 });
    const spawn = (_b: string, args: string[]) => {
      calls.push({ args });
      const child = fakeChild();
      if (n++ === 0) queueMicrotask(() => child.emit("exit", 1));
      return child;
    };
    const r = await rt.startEngine(root, { ...deps({ probe, spawn }), launch: launch() });
    expect(r.ok).toBe(true);
    expect(r.adapterMode).toBe("none");
    expect(calls.map((c) => c.args[0])).toEqual(["hot", "none"]);
    expect(rt.loraStatus().loaded).toEqual([]);
    expect(rt.loraStatus().notices[0]).toMatch(/started without them/);
  });

  it("a throwing fetch also ends with the base brain running", async () => {
    const { calls, launch, deps } = setup(files);
    const fetch = async () => {
      throw new Error("boom");
    };
    const r = await rt.startEngine(root, { ...deps({ fetch }), launch: launch() });
    expect(r.ok).toBe(true);
    expect(r.adapterMode).toBe("none");
    expect(calls.map((c) => c.args[0])).toEqual(["hot", "none"]);
  });

  it("reports the loaded adapters in the engine state and hides them while Core is off", async () => {
    const { launch, deps } = setup(files);
    const fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => [{ id: 0, path: files[0]?.file, scale: 0 }],
    });
    await rt.startEngine(root, { ...deps({ fetch }), launch: launch() });
    const make = (live: boolean) =>
      createLlmEngineIpc({
        runtime: {
          engineState: () => ({ doctor: [] }),
          corePlan: () => ({ ok: false }),
          loraStatus: rt.loraStatus,
        },
        finetune: { resolveActive: () => ({ id: "run1", scale: 1 }) },
        core: {},
        root: () => root,
        coreLoaded: () => live,
      }).state({});
    expect(make(true).adapter.loaded).toEqual([{ id: "run1", scale: 1, skill: "" }]);
    expect(make(true).adapter.mode).toBe("hot");
    expect(make(false).adapter.loaded).toEqual([]);
  });
});

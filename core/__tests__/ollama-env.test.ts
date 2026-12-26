/**
 * The plan's OLLAMA_* settings reach only the Ollama server FRIDAY starts: child env only, the owner's own variables
 * win, unsafe values are dropped, nothing is written to the system environment, a running Ollama is not restarted.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const { ollamaServeEnv, safeEnv } = require_(path.join(repo, "electron/ollama-env.cjs")) as {
  ollamaServeEnv: (o: Record<string, unknown>) => Record<string, string>;
  safeEnv: (r: unknown) => Record<string, string>;
};
const prefetch = require_(path.join(repo, "scripts/prefetch-models.cjs")) as {
  startOllama: (exe: string, o: Record<string, unknown>) => void;
};
const setupPlan = require_(path.join(repo, "electron/setup-plan.cjs"));

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ollama-env-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const recordPlan = (name: string, ollamaEnv: unknown) => {
  mkdirSync(path.join(dir, "runtime"), { recursive: true });
  writeFileSync(path.join(dir, "runtime", name), JSON.stringify({ ollamaEnv }));
};

describe("ollamaServeEnv", () => {
  it("adds the recorded variables to a copy of the base env and leaves the base alone", () => {
    const base = { PATH: "/bin" };
    const out = ollamaServeEnv({
      env: base,
      recorded: { OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_KV_CACHE_TYPE: "f16" },
    });
    expect(out).toMatchObject({ PATH: "/bin", OLLAMA_MAX_LOADED_MODELS: "1" });
    expect(base).toEqual({ PATH: "/bin" });
  });

  it("never replaces a variable the owner already set", () => {
    const out = ollamaServeEnv({
      env: { OLLAMA_MAX_LOADED_MODELS: "3", OLLAMA_FLASH_ATTENTION: "0" },
      recorded: { OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_FLASH_ATTENTION: "1" },
    });
    expect(out["OLLAMA_MAX_LOADED_MODELS"]).toBe("3");
    expect(out["OLLAMA_FLASH_ATTENTION"]).toBe("0");
  });

  it("keeps only safe values: no q4_0, q8_0 only with flash attention, whole-number model count", () => {
    expect(safeEnv({ OLLAMA_KV_CACHE_TYPE: "q4_0", OLLAMA_FLASH_ATTENTION: "1" })).toEqual({
      OLLAMA_FLASH_ATTENTION: "1",
    });
    expect(safeEnv({ OLLAMA_KV_CACHE_TYPE: "q8_0" })).toEqual({});
    expect(safeEnv({ OLLAMA_KV_CACHE_TYPE: "q8_0", OLLAMA_FLASH_ATTENTION: "1" })).toEqual({
      OLLAMA_FLASH_ATTENTION: "1",
      OLLAMA_KV_CACHE_TYPE: "q8_0",
    });
    expect(
      safeEnv({ OLLAMA_FLASH_ATTENTION: "automatic", OLLAMA_MAX_LOADED_MODELS: "abc" }),
    ).toEqual({});
    expect(safeEnv({ OLLAMA_NUM_PARALLEL: "9", PATH: "x" })).toEqual({});
  });

  it("always serves one request at a time, unless the owner set it", () => {
    expect(ollamaServeEnv({ env: {}, recorded: {} })["OLLAMA_NUM_PARALLEL"]).toBe("1");
    expect(
      ollamaServeEnv({ env: { OLLAMA_NUM_PARALLEL: "4" }, recorded: {} })["OLLAMA_NUM_PARALLEL"],
    ).toBe("4");
  });

  it("reports that the plan env is not applied to an Ollama FRIDAY did not start", () => {
    const { planEnvStatus } = require_(path.join(repo, "electron/ollama-env.cjs"));
    expect(planEnvStatus({ running: true, ours: false })).toMatchObject({
      applied: false,
      restart: false,
    });
    expect(planEnvStatus({ running: true, ours: true })).toEqual({ applied: true });
    expect(planEnvStatus({ running: false })).toEqual({ applied: null });
  });

  it("reads the plan record of this PC, chat-ctx first then setup-plan", () => {
    recordPlan("setup-plan.json", { OLLAMA_MAX_LOADED_MODELS: "2" });
    expect(ollamaServeEnv({ root: dir, env: {} })["OLLAMA_MAX_LOADED_MODELS"]).toBe("2");
    recordPlan("chat-ctx.json", { OLLAMA_MAX_LOADED_MODELS: "1" });
    expect(ollamaServeEnv({ root: dir, env: {} })["OLLAMA_MAX_LOADED_MODELS"]).toBe("1");
    // The owner's own store is his; with none set, the store has one place (electron/tool-places.cjs has its own tests).
    const env = { A: "b", OLLAMA_MODELS: "E:\\mine" };
    expect(ollamaServeEnv({ root: path.join(dir, "none"), env })).toEqual({
      ...env,
      OLLAMA_NUM_PARALLEL: "1",
    });
  });

  it("the small-GPU plan carries OLLAMA_MAX_LOADED_MODELS=1 into the serve env", () => {
    const cfg = {
      ollamaSettings: { smallGpuGb: 8, env: { OLLAMA_MAX_LOADED_MODELS_SMALL_GPU: "1" } },
    };
    const small = setupPlan.ollamaSettingsFor({ device: "gpu", memory: { usableGb: 5 } }, cfg);
    expect(ollamaServeEnv({ env: {}, recorded: small.env })["OLLAMA_MAX_LOADED_MODELS"]).toBe("1");
    const big = setupPlan.ollamaSettingsFor({ device: "gpu", memory: { usableGb: 24 } }, cfg);
    expect(
      ollamaServeEnv({ env: {}, recorded: big.env })["OLLAMA_MAX_LOADED_MODELS"],
    ).toBeUndefined();
  });
});

describe("startOllama (injected spawn)", () => {
  it("passes the plan env to the child only and never touches the real environment", () => {
    recordPlan("chat-ctx.json", { OLLAMA_MAX_LOADED_MODELS: "1" });
    const calls: { cmd: string; args: string[]; opts: { env: Record<string, string> } }[] = [];
    const before = process.env["OLLAMA_MAX_LOADED_MODELS"];
    prefetch.startOllama("ollama", {
      env: { FRIDAY_ROOT: dir, PATH: "/bin" },
      spawn: (cmd: string, args: string[], opts: { env: Record<string, string> }) => {
        calls.push({ cmd, args, opts });
        return { on: () => undefined, unref: () => undefined };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["serve"]);
    expect(calls[0]?.opts.env["OLLAMA_MAX_LOADED_MODELS"]).toBe("1");
    expect(process.env["OLLAMA_MAX_LOADED_MODELS"]).toBe(before);
  });
});

describe("a running Ollama", () => {
  it("is not restarted: startEngine answers already running and spawns nothing", async () => {
    const models = require_(path.join(repo, "electron/models.cjs")) as {
      startEngine: (id: string) => Promise<{ ok: boolean; running?: boolean; detail?: string }>;
    };
    const cp = require_("node:child_process");
    const realSpawn = cp.spawn;
    let spawned = 0;
    cp.spawn = (...a: unknown[]) => {
      spawned += 1;
      return realSpawn(...a);
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ models: [] }), { status: 200 })) as typeof fetch;
    try {
      const result = await models.startEngine("ollama");
      expect(result.ok).toBe(true);
      expect(result.detail).toMatch(/already running/);
      expect((result as { planEnvApplied?: boolean }).planEnvApplied).toBe(false);
      expect(spawned).toBe(0);
    } finally {
      cp.spawn = realSpawn;
      globalThis.fetch = realFetch;
    }
  });
});

/**
 * FRIDAY Core gives memory back when idle without a process restart (`--sleep-idle-seconds`, only where the build lists
 * the flag), a sleeping server is not counted as resident, and a runner with no per-model unload says so instead of
 * claiming the memory is free. Fake help texts, fake /props bodies, fake adapters; no process, no network.
 */
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const runtime = require_("../../electron/llama-runtime.cjs");
const { createRunnerAdapters, propsSleeping } = require_("../../electron/runner-adapters.cjs");
const rm = require_("../../electron/runner-manager.cjs");

const HELP_WITH =
  "usage: llama-server [options]\n  --sleep-idle-seconds N   sleep after N idle seconds\n  --port PORT";
const HELP_WITHOUT = "usage: llama-server [options]\n  --port PORT\n  --fit-target MiB";

afterEach(() => runtime.setSleepIdleSource(null));

describe("idle sleep flag", () => {
  it("is read from the build's own help text, never assumed", async () => {
    expect(runtime.helpListsSleep(HELP_WITH)).toBe(true);
    expect(runtime.helpListsSleep(HELP_WITHOUT)).toBe(false);
    expect(await runtime.sleepIdleFlag("/x/llama-server", { helpText: HELP_WITH })).toBe(true);
    expect(await runtime.sleepIdleFlag("/x/llama-server", { helpText: HELP_WITHOUT })).toBe(false);
    expect(await runtime.sleepIdleFlag("/x/llama-server", { probeHelp: false })).toBe(false);
    expect(await runtime.sleepIdleFlag("relative/llama-server")).toBe(false);
  });

  it("coreArgs carries the flag only with idle seconds", () => {
    const base = { model: "/m/model.gguf", port: 18123, key: "k", ctx: 4096 };
    expect(runtime.coreArgs({ ...base, sleepIdleSeconds: 600 }).join(" ")).toContain(
      "--sleep-idle-seconds 600",
    );
    expect(runtime.coreArgs(base)).not.toContain("--sleep-idle-seconds");
  });

  it("the idle seconds follow main's residency source, and a never-idle model gets no sleep", () => {
    runtime.setSleepIdleSource(() => 900);
    expect(runtime.sleepIdleSecondsOf({})).toBe(900);
    runtime.setSleepIdleSource(() => 0);
    expect(runtime.sleepIdleSecondsOf({})).toBe(0);
    runtime.setSleepIdleSource(() => Infinity);
    expect(runtime.sleepIdleSecondsOf({})).toBe(0);
    expect(runtime.sleepIdleSecondsOf({ sleepIdleSeconds: 30 })).toBe(30);
  });
});

describe("a sleeping server holds no model", () => {
  it("reads the sleep state whatever the field is called", () => {
    expect(propsSleeping({ is_sleeping: true })).toBe(true);
    expect(propsSleeping({ sleeping: true })).toBe(true);
    expect(propsSleeping({ state: "sleeping" })).toBe(true);
    expect(propsSleeping({ is_sleeping: false, state: "ready" })).toBe(false);
    expect(propsSleeping(null)).toBe(false);
  });

  it("Core's adapter reports its model only while awake", async () => {
    let body: unknown = { is_sleeping: false };
    const adapters = createRunnerAdapters({
      models: {
        ENGINE_CONTROL: {},
        coreEndpoint: () => ({ baseUrl: "http://127.0.0.1:18123/v1", apiKey: "k" }),
      },
      readProps: vi.fn(async () => body),
    });
    expect(await adapters["friday-core"].loaded()).toEqual([{ id: "friday-core", sizeMb: null }]);
    body = { is_sleeping: true };
    expect(await adapters["friday-core"].loaded()).toEqual([]);
  });

  it("Core that is not running holds nothing", async () => {
    const adapters = createRunnerAdapters({
      models: { ENGINE_CONTROL: {}, coreEndpoint: () => null },
      readProps: vi.fn(),
    });
    expect(await adapters["friday-core"].loaded()).toEqual([]);
  });
});

describe("a runner without a per-model unload", () => {
  it("answers unsupported instead of ok, so the governor does not count the memory as free", async () => {
    const manager = rm.createRunnerManager({
      adapters: { lmstudio: { probe: async () => true, start: async () => ({ ok: true }) } },
      facts: () => ({ ramGb: 16, vramGb: 6 }),
    });
    const r = await manager.unloadModel("lmstudio", "some-model");
    expect(r).toMatchObject({ ok: false, unsupported: true });
  });
});

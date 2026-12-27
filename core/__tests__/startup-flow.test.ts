/**
 * FRIDAY · startup flow contract.
 *
 * Verifies the real orchestration rules: auto-start config, the
 * start → verify → retry → repair ladder, and that readiness can only be
 * granted when the required subsystems actually answered.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const require_ = createRequire(import.meta.url);
const startup = require_(path.join(process.cwd(), "electron/startup.cjs"));

const engines = [
  { id: "ollama", name: "Ollama", running: false, canStart: true, canStop: false, hint: null },
  {
    id: "llamacpp",
    name: "llama.cpp",
    running: false,
    canStart: false,
    canStop: false,
    hint: "start it yourself",
  },
  { id: "lmstudio", name: "LM Studio", running: true, canStart: true, canStop: true, hint: null },
];

describe("service auto-start configuration", () => {
  it("defaults to Ollama, LM Studio, and LocalAI when the workspace has no services.json", () => {
    expect(startup.AUTOSTART_DEFAULT).toEqual(["ollama", "lmstudio", "localai"]);
    expect(startup.readServiceConfig(null)).toEqual({
      autoStart: ["ollama", "lmstudio", "localai"],
      source: "default",
    });
  });

  it("respects an explicit empty list (owner disabled auto-start)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-"));
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.writeFileSync(path.join(dir, "config", "services.json"), JSON.stringify({ autoStart: [] }));
    expect(startup.readServiceConfig(dir).autoStart).toEqual([]);
    expect(startup.readServiceConfig(dir).source).toBe("config/services.json");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps an explicit owner list even when other engines could start", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-"));
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "config", "services.json"),
      JSON.stringify({ autoStart: ["ollama"] }),
    );
    expect(startup.readServiceConfig(dir).autoStart).toEqual(["ollama"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("ensureService", () => {
  it("reports a running engine without touching it", async () => {
    const result = await startup.ensureService("lmstudio", {
      engines,
      startEngine: async () => {
        throw new Error("must not start an engine that already answers");
      },
    });
    expect(result.state).toBe("running");
    expect(result.attempts).toBe(0);
  });

  it("never claims success for an engine it cannot start", async () => {
    const result = await startup.ensureService("llamacpp", {
      engines,
      startEngine: async () => ({ ok: true }),
    });
    expect(result.state).toBe("unavailable");
    expect(result.detail).toContain("start it yourself");
  });

  it("retries once and reports the repair when the second attempt verifies", async () => {
    let calls = 0;
    const result = await startup.ensureService("ollama", {
      engines,
      startEngine: async () => {
        calls += 1;
        return calls === 1
          ? { ok: false, error: "endpoint never answered" }
          : { ok: true, detail: "verified" };
      },
    });
    expect(calls).toBe(2);
    expect(result.state).toBe("repaired");
  });

  it("gives up honestly after the retry budget", async () => {
    const result = await startup.ensureService("ollama", {
      engines,
      startEngine: async () => ({ ok: false, error: "binary missing" }),
    });
    expect(result.state).toBe("unavailable");
    expect(result.detail).toBe("binary missing");
  });
});

describe("readiness", () => {
  const base = {
    workspaceRoot: "/friday",
    workspaceExists: true,
    kernelAlive: true,
    modelsAvailable: true,
    capabilityCount: 4,
    services: [],
  };

  it("is ready only when workspace and kernel are both verified", () => {
    expect(startup.evaluateReadiness(base).state).toBe("ready");
    expect(startup.evaluateReadiness({ ...base, kernelAlive: false }).ready).toBe(false);
    expect(startup.evaluateReadiness({ ...base, workspaceRoot: null }).ready).toBe(false);
    expect(startup.evaluateReadiness({ ...base, workspaceExists: false }).ready).toBe(false);
  });

  it("degrades — never blocks — when a local engine or model is missing", () => {
    const result = startup.evaluateReadiness({
      ...base,
      modelsAvailable: false,
      services: [{ id: "ollama", name: "Ollama", state: "unavailable", detail: "not installed" }],
    });
    expect(result.ready).toBe(true);
    expect(result.state).toBe("degraded");
    expect(result.warnings.length).toBe(2);
  });
});

describe("runStartupFlow", () => {
  it("runs the documented sequence and never throws on a failing probe", async () => {
    const steps: string[] = [];
    const report = await startup.runStartupFlow({
      workspaceRoot: null,
      boot: (label: string) => steps.push(label),
      listCapabilities: async () => {
        throw new Error("scan exploded");
      },
      engineStatus: async () => engines,
      startEngine: async () => ({ ok: false, error: "no binary" }),
      kernelAlive: async () => false,
      routableModels: async () => 0,
    });
    // The essential part first (FRIDAY ready), then the background part.
    // "Detecting workspace" is an essential stage, so it is reported by the essential part, first.
    expect(steps).toEqual([
      "Detecting workspace",
      "Loading persistent state",
      "Verifying kernel",
      "FRIDAY ready",
      "Scanning capabilities",
      "Starting local services",
      "Restoring models",
      "Background start-up",
    ]);
    expect(report.ready).toBe(false);
    expect(report.blockers).toContain("no FRIDAY folder selected");
    expect(report.blockers).toContain("kernel is not responding");
  });

  it("with no services.json, starts only the main runner at boot and leaves the other engines to their first turn", async () => {
    const started: string[] = [];
    const report = await startup.runStartupFlow({
      totalGb: 16,
      workspaceRoot: null,
      boot: () => {},
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [
        { id: "ollama", name: "Ollama", running: false, canStart: true, hint: null },
        { id: "llamacpp", name: "llama.cpp", running: false, canStart: true, hint: null },
        { id: "lmstudio", name: "LM Studio", running: false, canStart: true, hint: null },
        { id: "jan", name: "Jan", running: false, canStart: false, hint: "manual" },
      ],
      startEngine: async (id: string) => {
        started.push(id);
        return { ok: true, detail: "verified" };
      },
      kernelAlive: async () => true,
      routableModels: async () => 1,
    });
    // Installed engines are never the same as running engines: llama.cpp starts as one server that holds no model, and
    // Ollama and LM Studio start on the first turn that needs them; the report names them.
    expect(started).toEqual(["llamacpp"]);
    expect(report.lazyEngines).toEqual(["ollama", "lmstudio"]);
  });

  it("starts the engines the owner listed together, so a slow one does not hold the others", async () => {
    const order: string[] = [];
    let releaseSlow: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (releaseSlow = resolve));
    const listed = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-parallel-"));
    fs.mkdirSync(path.join(listed, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(listed, "config", "services.json"),
      JSON.stringify({ autoStart: ["ollama", "llamacpp"] }),
    );
    const run = startup.runStartupFlow({
      totalGb: 16,
      workspaceRoot: listed,
      boot: () => {},
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [
        { id: "ollama", name: "Ollama", running: false, canStart: true, hint: null },
        { id: "llamacpp", name: "llama.cpp", running: false, canStart: true, hint: null },
      ],
      startEngine: async (id: string) => {
        order.push(`start ${id}`);
        if (id === "ollama") await slow; // Ollama is slow; llama.cpp must not wait for it
        order.push(`done ${id}`);
        return { ok: true, detail: "verified" };
      },
      kernelAlive: async () => true,
      routableModels: async () => 1,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["start ollama", "start llamacpp", "done llamacpp"]);
    releaseSlow();
    const report = await run;
    expect(order.at(-1)).toBe("done ollama");
    expect(report.services.map((s: { id: string }) => s.id)).toEqual(["ollama", "llamacpp"]); // order kept
  });

  it("never starts two servers by itself on a small PC: Ollama waits until llama.cpp cannot serve a model", async () => {
    const started: string[] = [];
    await startup.runStartupFlow({
      totalGb: 6,
      workspaceRoot: null,
      boot: () => {},
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [
        { id: "ollama", name: "Ollama", running: false, canStart: true, hint: null },
        { id: "llamacpp", name: "llama.cpp", running: false, canStart: true, hint: null },
      ],
      startEngine: async (id: string) => {
        started.push(id);
        return { ok: true, detail: "verified" };
      },
      kernelAlive: async () => true,
      routableModels: async () => 1,
    });
    expect(started).toEqual(["llamacpp"]);
  });

  it("honours an explicit services.json list and does not start extra canStart engines", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-"));
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "config", "services.json"),
      JSON.stringify({ autoStart: ["ollama"] }),
    );
    const started: string[] = [];
    await startup.runStartupFlow({
      workspaceRoot: dir,
      boot: () => {},
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [
        { id: "ollama", name: "Ollama", running: false, canStart: true, hint: null },
        { id: "localai", name: "LocalAI", running: false, canStart: true, hint: null },
      ],
      startEngine: async (id: string) => {
        started.push(id);
        return { ok: true, detail: "verified" };
      },
      kernelAlive: async () => true,
      routableModels: async () => 1,
    });
    expect(started).toEqual(["ollama"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("runStartupFlow: ready comes before the background work", () => {
  const engines2 = [{ id: "ollama", name: "Ollama", running: false, canStart: true, hint: null }];

  it("reports FRIDAY ready and the essential state before the plugins gate opens, then finishes in the background", async () => {
    const order: string[] = [];
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const essential: Array<{ phase: string; ready: boolean; state: string; warnings: string[] }> =
      [];
    const run = startup.runStartupFlow({
      workspaceRoot: null,
      totalGb: 16,
      boot: (label: string) => order.push(label),
      backgroundGate: gate,
      onEssential: (report: { phase: string; ready: boolean; state: string; warnings: string[] }) =>
        essential.push(report),
      listCapabilities: async () => ({ items: [{ enabled: true }], counts: { skills: {} } }),
      engineStatus: async () => engines2,
      startEngine: async () => ({ ok: true, detail: "verified" }),
      kernelAlive: async () => true,
      routableModels: async () => 2,
    });
    await new Promise((r) => setTimeout(r, 20));
    // Held at the gate: ready was reported, nothing of the background part ran yet.
    expect(order).toEqual([
      "Detecting workspace",
      "Loading persistent state",
      "Verifying kernel",
      "FRIDAY ready",
    ]);
    expect(essential).toHaveLength(1);
    expect(essential[0]).toMatchObject({ phase: "essential", background: true });
    // The notes about what is not known yet are not warnings of the early report.
    expect(essential[0]!.warnings).toEqual([]);
    open();
    const report = await run;
    expect(order.slice(4)).toEqual([
      "Scanning capabilities",
      "Starting local services",
      "Restoring models",
      "Background start-up",
    ]);
    expect(report).toMatchObject({ phase: "complete", background: false, modelsAvailable: 2 });
  });

  it("still reports ready (blocked) when the kernel is down, and still finishes the rest", async () => {
    const essential: Array<{ ready: boolean; blockers: string[] }> = [];
    const report = await startup.runStartupFlow({
      workspaceRoot: null,
      boot: () => {},
      onEssential: (r: { ready: boolean; blockers: string[] }) => essential.push(r),
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [],
      startEngine: async () => ({ ok: false }),
      kernelAlive: async () => false,
      routableModels: async () => 0,
    });
    expect(essential[0]!.ready).toBe(false);
    expect(essential[0]!.blockers).toContain("kernel is not responding");
    expect(report.phase).toBe("complete");
  });

  it("a gate that rejects never holds the background part", async () => {
    const report = await startup.runStartupFlow({
      workspaceRoot: null,
      boot: () => {},
      backgroundGate: Promise.reject(new Error("plugin failed")),
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [],
      startEngine: async () => ({ ok: false }),
      kernelAlive: async () => true,
      routableModels: async () => 0,
    });
    expect(report.phase).toBe("complete");
  });
});

describe("the two folder stages", () => {
  const folder = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-folder-"));
    for (const name of ["config", "memory", "database"]) fs.mkdirSync(path.join(dir, name));
    return dir;
  };
  const flow = (extra: Record<string, unknown>) => {
    const steps: Array<[string, string | undefined]> = [];
    const done = startup.runStartupFlow({
      boot: (label: string, status?: string) => steps.push([label, status]),
      listCapabilities: async () => ({ items: [], counts: {} }),
      engineStatus: async () => [],
      startEngine: async () => ({ ok: false }),
      kernelAlive: async () => true,
      routableModels: async () => 0,
      ...extra,
    });
    return { steps, done };
  };

  it("reads them from the disk alone: the folder, then config, memory and database", () => {
    const dir = folder();
    try {
      const whole = startup.describeWorkspace(dir);
      expect(whole.workspace).toEqual({ status: "ok", detail: dir });
      expect(whole.state).toEqual({ status: "ok", detail: "settings, memory, database" });
      expect(whole.persisted).toEqual({ settings: true, memory: true, database: true });
      fs.rmSync(path.join(dir, "memory"), { recursive: true });
      expect(startup.describeWorkspace(dir).state).toEqual({
        status: "warn",
        detail: "settings, database",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(startup.describeWorkspace(null)).toMatchObject({
      exists: false,
      workspace: { status: "missing", detail: "No workspace configured" },
      state: { status: "missing", detail: "nothing to restore yet" },
    });
  });

  it("reports them in the order of the plan, and the flow does so itself unless the host already did", async () => {
    const dir = folder();
    try {
      const own: Array<[string, string]> = [];
      startup.reportWorkspace(
        (label: string, status: string) => own.push([label, status]),
        startup.describeWorkspace(dir),
      );
      expect(own).toEqual([
        ["Detecting workspace", "ok"],
        ["Loading persistent state", "ok"],
      ]);
      const asked = flow({ workspaceRoot: dir });
      await asked.done;
      expect(asked.steps.slice(0, 3).map(([label]) => label)).toEqual([
        "Detecting workspace",
        "Loading persistent state",
        "Verifying kernel",
      ]);
      const told = flow({ workspaceRoot: dir, workspaceReported: true });
      const report = await told.done;
      const labels = told.steps.map(([label]) => label);
      expect(labels).not.toContain("Detecting workspace");
      expect(labels).not.toContain("Loading persistent state");
      expect(labels).toContain("FRIDAY ready");
      // What the report says does not depend on who told the boot screen.
      expect(report.persisted).toEqual({ settings: true, memory: true, database: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

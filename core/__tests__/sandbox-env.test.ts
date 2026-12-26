/**
 * What a sandboxed run inherits (electron/sandbox.cjs): only where things are and the locale,
 * never a key, token or password the main process holds. A workspace tool gets the network
 * only for the exact "network" permission (electron/tools.cjs).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { trustItem } from "./helpers/capability-trust";
import { removeReleased } from "./helpers/released";

const require = createRequire(import.meta.url);
const sandbox = require("../../electron/sandbox.cjs") as {
  sandboxEnv: (source: Record<string, string | undefined>) => Record<string, string>;
  runIsolated: (options: Record<string, unknown>) => Promise<{
    ok: boolean;
    output: string;
    dir?: string;
    timedOut?: boolean;
    result?: { ok: boolean; value: unknown };
  }>;
};
const tools = require("../../electron/tools.cjs") as {
  invoke: (
    roots: { appRoot?: string | null; workspaceRoot: string },
    id: string,
    input?: unknown,
    ctx?: { allowDisabled?: boolean },
  ) => Promise<{ ok: boolean; value?: unknown; error?: string }>;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sandbox-env-"));
  temps.push(dir);
  return dir;
};
const engines = require("../../electron/sandbox-engines.cjs") as Record<string, unknown>;
const realEngines = { ...engines };
const realRun = sandbox.runIsolated;
afterEach(async () => {
  sandbox.runIsolated = realRun;
  Object.assign(engines, realEngines);
  delete process.env["FRIDAY_TEST_API_KEY"];
  for (const dir of temps.splice(0)) await removeReleased(dir);
});

describe("the sandbox environment is scrubbed", () => {
  it("keeps locations and the locale, drops secrets, and clears NODE_OPTIONS", () => {
    const scrubbed = sandbox.sandboxEnv({
      Path: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      HOME: "/home/owner",
      LANG: "en_IN.UTF-8",
      OPENAI_API_KEY: "sk-live",
      GITHUB_TOKEN: "ghp_x",
      AWS_SECRET_ACCESS_KEY: "aws",
      DB_PASSWORD: "pw",
      NODE_OPTIONS: "--require /evil.js",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(scrubbed).toEqual({
      Path: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      HOME: "/home/owner",
      LANG: "en_IN.UTF-8",
      NODE_OPTIONS: "",
    });
  });

  it("a real sandboxed child cannot read a secret from the parent's environment", async () => {
    process.env["FRIDAY_TEST_API_KEY"] = "sk-must-not-leak";
    const root = temp();
    const run = await sandbox.runIsolated({
      root,
      language: "node",
      timeoutMs: 30000,
      code: `import { writeFileSync } from "node:fs";
writeFileSync("result.json", JSON.stringify({ ok: true, value: {
  key: process.env["FRIDAY_TEST_API_KEY"] ?? null,
  sandbox: process.env.FRIDAY_SANDBOX ?? null,
  hasPath: Boolean(process.env.PATH || process.env.Path),
} }));
`,
    });
    expect(run.ok).toBe(true);
    expect(run.result?.value).toEqual({ key: null, sandbox: "1", hasPath: true });
  }, 60000);
});

describe("a run that is ended by its time limit", () => {
  it("answers only when its process is gone, so its folder can be removed on Windows too", async () => {
    Object.assign(engines, { ensureSelected: async () => ({ id: "process", isolated: false }) });
    const root = temp();
    // Whether its process was still there when the run's folder was removed.
    const alive: boolean[] = [];
    const remove = fs.rmSync;
    const spy = vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
      const pid = Number(fs.readFileSync(path.join(String(target), "pid.txt"), "utf8"));
      try {
        alive.push(process.kill(pid, 0));
      } catch {
        alive.push(false);
      }
      remove(target, options);
    });
    const run = await sandbox
      .runIsolated({
        root,
        language: "node",
        timeoutMs: 1500,
        code: `import { writeFileSync } from "node:fs";
writeFileSync("pid.txt", String(process.pid));
setInterval(() => undefined, 1000);
`,
      })
      .finally(() => spy.mockRestore());
    expect(run).toMatchObject({ ok: false, timedOut: true });
    expect(alive).toEqual([false]);
    expect(fs.existsSync(run.dir!)).toBe(false);
  }, 60000);
});

describe("the sandbox markers reach an engine that does not inherit the environment", () => {
  it("hands FRIDAY_SANDBOX and its kin to the engine wrap, never a secret", async () => {
    process.env["FRIDAY_TEST_API_KEY"] = "sk-must-not-leak";
    const root = temp();
    let seen: Record<string, unknown> | null = null;
    Object.assign(engines, {
      ensureSelected: async () => ({ id: "docker", isolated: true, detail: "test docker" }),
      engineForCommand: (id: string) => id,
      isOsIsolated: () => true,
      // Refuse the wrap so the run falls back to the guarded process on this machine.
      wrap: (_id: string, options: Record<string, unknown>) => {
        seen = (options["env"] as Record<string, unknown>) ?? null;
        return { ok: false, error: "test: no container here" };
      },
    });
    const run = await sandbox.runIsolated({ root, language: "node", code: "console.log(1);\n" });
    expect(run.ok).toBe(true);
    expect(seen).not.toBeNull();
    const handed = seen as unknown as Record<string, string>;
    expect(handed["FRIDAY_SANDBOX"]).toBe("1");
    expect(handed["FRIDAY_SANDBOX_ENGINE"]).toBe("docker");
    expect(handed["FRIDAY_SANDBOX_ISOLATED"]).toBe("1");
    expect(typeof handed["FRIDAY_SANDBOX_DIR"]).toBe("string");
    expect(Object.values(handed)).not.toContain("sk-must-not-leak");
    expect(Object.keys(handed)).not.toContain("FRIDAY_TEST_API_KEY");
  }, 60000);
});

describe("a workspace tool reaches the network only with the exact permission", () => {
  function writeTool(workspaceRoot: string, slug: string, permissions: string[]) {
    const dir = path.join(workspaceRoot, "tools", "custom", slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "tool.json"),
      JSON.stringify({
        name: slug,
        entry: "index.cjs",
        risk: "safe",
        permissions,
        enabled: true,
      }),
    );
    fs.writeFileSync(
      path.join(dir, "index.cjs"),
      "module.exports = { run: async () => ({ ok: true }) };\n",
    );
  }

  it.each([
    [["network"], true],
    [["web.access"], false],
    [["internet"], false],
    [["network-admin"], false],
    [[], false],
  ])("permissions %j -> allowNetwork %s", async (permissions, expected) => {
    const workspaceRoot = temp();
    writeTool(workspaceRoot, "probe", permissions);
    trustItem(workspaceRoot, "tools/custom/probe");
    let seen: unknown = "not called";
    sandbox.runIsolated = async (options: Record<string, unknown>) => {
      seen = options["allowNetwork"];
      return { ok: true, output: "", result: { ok: true, value: { ok: true } } };
    };
    const ran = await tools.invoke(
      { workspaceRoot },
      "tools/custom/probe",
      {},
      // It passed its check and is switched off; the permission is what this checks.
      { allowDisabled: true },
    );
    expect(ran.ok).toBe(true);
    expect(seen).toBe(expected);
  });
});

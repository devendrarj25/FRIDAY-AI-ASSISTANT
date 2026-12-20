/**
 * What a sandboxed run inherits (electron/sandbox.cjs): only where things are and the locale,
 * never a key, token or password the main process holds. A workspace tool gets the network
 * only for the exact "network" permission (electron/tools.cjs).
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sandbox = require("../../electron/sandbox.cjs") as {
  sandboxEnv: (source: Record<string, string | undefined>) => Record<string, string>;
  runIsolated: (options: Record<string, unknown>) => Promise<{
    ok: boolean;
    output: string;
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
const realRun = sandbox.runIsolated;
afterEach(() => {
  sandbox.runIsolated = realRun;
  delete process.env["FRIDAY_TEST_API_KEY"];
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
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
    let seen: unknown = "not called";
    sandbox.runIsolated = async (options: Record<string, unknown>) => {
      seen = options["allowNetwork"];
      return { ok: true, output: "", result: { ok: true, value: { ok: true } } };
    };
    const ran = await tools.invoke({ workspaceRoot }, "tools/custom/probe", {});
    expect(ran.ok).toBe(true);
    expect(seen).toBe(expected);
  });
});

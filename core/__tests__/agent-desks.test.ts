/**
 * A role desk with toolkits of its own answers exactly what a tool can answer, and the order to the desk is never part of
 * the sum. The real manifests, the real toolkits and the real router; nothing on the PC is changed.
 */
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentItem } from "../../src/lib/friday/agent-runtime";
import { appDoors } from "../../src/lib/friday/self/agent-host";
import { resetAgentRuns } from "../../src/lib/friday/self/agent-run-store";
import { hasManagedPython } from "./helpers/environment";
import { runAgentAsTool, setAgentDoors } from "../../src/lib/friday/self/agent-task";

const require = createRequire(import.meta.url);
const roots = { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null };
const agents = require("../../electron/agents.cjs") as {
  list: (roots: object) => { agents: AgentItem[] };
};
const tools = require("../../electron/tools.cjs") as {
  list: (roots: object) => object;
  invoke: (roots: object, id: string, input: object, ctx: object) => Promise<object>;
};

let sent: { id: string; input: Record<string, unknown> }[] = [];
beforeEach(() => {
  resetAgentRuns();
  sent = [];
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    friday: {
      isDesktop: true,
      listAgents: async () => ({ ok: true, agents: agents.list(roots).agents }),
      listToolPacks: async () => tools.list(roots),
      invokeToolPack: async (id: string, input: Record<string, unknown>) => {
        sent.push({ id, input });
        return tools.invoke(roots, id, input, {});
      },
    },
  });
  setAgentDoors(appDoors);
});
afterEach(() => {
  setAgentDoors(null);
  vi.unstubAllGlobals();
});

describe("desks with toolkits", () => {
  it.each([
    ["math-desk", "use the math desk agent: 15% of 2400", /\b360\b/],
    ["math-desk", "math desk se 20% of 500 nikalo", /\b100\b/],
    [
      "time-planner",
      "use the time planner agent: working days between 2026-01-01 and 2026-01-31",
      // The working-day maths runs in FRIDAY's Python; without it the desk says so and gives no number.
      hasManagedPython("holidays") ? /\b2[01]\b/ : null,
    ],
  ])("%s: %s", async (desk, said, answer) => {
    const run = await runAgentAsTool(`agents/system/${desk}`, said, {
      trigger: "chat",
      named: true,
    });
    expect(run.steps[0]!.use).toMatch(/^tools\//);
    expect(JSON.stringify(sent)).not.toMatch(/desk|planner agent/i);
    if (!answer) {
      expect(run.status).toBe("failed");
      expect(run.error).toMatch(/Python is not set up yet\. Run Setup or repair it in Doctor/);
      expect(run.report).not.toMatch(/\b2[01]\b/);
      return;
    }
    expect(run.error ?? "").toBe("");
    expect(run.status).toBe("done");
    expect(run.report).toMatch(answer);
  });
});

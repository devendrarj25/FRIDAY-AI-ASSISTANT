import { describe, expect, it } from "vitest";
import {
  candidateWorkflows,
  chooseWorkflows,
  lastWorkflowScoredCount,
  resetWorkflowIndex,
  scoreWorkflow,
  setWorkflowRouteHost,
  wantsParallelWorkflows,
} from "../../src/lib/friday/brain/workflow-router";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";

const pack = (
  id: string,
  name: string,
  description: string,
  extra: Partial<WorkflowPackManifest> = {},
): WorkflowPackManifest => ({
  id,
  name,
  description,
  category: "office",
  schedule: "on demand",
  steps: [
    { id: "s1", label: "Inspect", kind: "note", ref: "inspect", risk: "safe" },
    { id: "s2", label: "Record", kind: "note", ref: "record", risk: "safe" },
    { id: "s3", label: "Wrap", kind: "note", ref: "wrap", risk: "safe" },
  ],
  risk: "safe",
  enabled: true,
  ...extra,
});

describe("workflow router", () => {
  it("indexes by token and does not score the whole catalog on a miss", () => {
    resetWorkflowIndex();
    const catalog = [
      pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS and disk snapshot"),
      pack("workflows/saved/workspace-cleanup", "Workspace cleanup chain", "Empty folders"),
    ];
    const hits = candidateWorkflows("please run morning-briefing", catalog);
    expect(hits.map((item) => item.id)).toContain("workflows/saved/morning-briefing");
    expect(candidateWorkflows("please chat about the weather", catalog)).toEqual([]);
    expect(lastWorkflowScoredCount()).toBe(0);
  });

  it("picks the named workflows, also one that changes something, and never one that is off", () => {
    resetWorkflowIndex();
    const catalog = [
      pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS digest"),
      pack("workflows/saved/workspace-cleanup", "Workspace cleanup chain", "Empty folders", {
        risk: "write",
      }),
      pack("workflows/saved/self-health", "Self-health inspect chain", "Uptime snapshot", {
        enabled: false,
      }),
    ];
    expect(scoreWorkflow("run morning-briefing", catalog[0]!)).toBe(1);
    const chosen = chooseWorkflows(
      "run morning-briefing then workspace-cleanup then self-health",
      catalog,
    );
    expect(chosen.map((item) => item.id)).toEqual([
      "workflows/saved/morning-briefing",
      "workflows/saved/workspace-cleanup",
    ]);
  });

  it("a line that only shares a word, or only speaks about one, runs nothing", () => {
    const catalog = [
      pack("workflows/saved/duplicate-pdf-sweep", "Duplicate PDF sweep", "Finds duplicate PDFs"),
      pack("workflows/saved/private-key-path-alert", "Private key path alert", "Key files"),
      pack("workflows/saved/node-modules-size-check", "Node modules size check", "Folder size"),
      pack("workflows/saved/process-health-chain", "Process health chain", "Busy programs"),
      pack("workflows/saved/weekly-review", "Weekly review", "The week"),
    ];
    for (const line of [
      "find duplicate photos",
      "my private life",
      "check my calendar for this week",
      "how is my health",
      "my weekly review went well",
      "what is a weekly review",
    ]) {
      resetWorkflowIndex();
      expect(
        chooseWorkflows(line, catalog).map((item) => item.name),
        line,
      ).toEqual([]);
    }
    for (const line of ["weekly review", "run my weekly review please", "weekly review chalao"])
      expect(chooseWorkflows(line, catalog)[0]?.name, line).toBe("Weekly review");
  });

  it("runs on its own words in three scripts, its trigger words and the ids it had before", () => {
    resetWorkflowIndex();
    const catalog = [
      pack("workflows/saved/bill-guard", "Bill guard", "Due bills", {
        phrases: ["check my bills", "mere bill dekho", "मेरे बिल देखो"],
        triggers: [{ kind: "phrase", say: ["raat ka wrap up"] }],
        aliases: ["workflows/saved/emi-due-pass"],
      }),
    ];
    for (const line of [
      "check my bills",
      "mere bill dekho",
      "मेरे बिल देखो",
      "raat ka wrap up chalao",
      "run emi-due-pass",
    ])
      expect(chooseWorkflows(line, catalog)[0]?.id, line).toBe("workflows/saved/bill-guard");
    expect(chooseWorkflows("mere bill bahut zyada hain", catalog)).toEqual([]);
  });

  it("runs two named safe packs one after one in prompt order", () => {
    resetWorkflowIndex();
    const catalog = [
      pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS digest"),
      pack("workflows/saved/workspace-cleanup", "Workspace cleanup chain", "Empty folders"),
    ];
    const chosen = chooseWorkflows("run morning-briefing then workspace-cleanup", catalog);
    expect(chosen.map((item) => item.id)).toEqual([
      "workflows/saved/morning-briefing",
      "workflows/saved/workspace-cleanup",
    ]);
    const reversed = chooseWorkflows("run workspace-cleanup then morning-briefing", catalog);
    expect(reversed.map((item) => item.id)).toEqual([
      "workflows/saved/workspace-cleanup",
      "workflows/saved/morning-briefing",
    ]);
  });

  it("runs named packs at once when the prompt asks for parallel", () => {
    resetWorkflowIndex();
    const catalog = [
      pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS digest"),
      pack("workflows/saved/self-health", "Self-health inspect chain", "Uptime snapshot"),
    ];
    expect(wantsParallelWorkflows("run morning-briefing and self-health at once")).toBe(true);
    const chosen = chooseWorkflows("run morning-briefing and self-health at once", catalog);
    expect(chosen.map((item) => item.id).sort()).toEqual([
      "workflows/saved/morning-briefing",
      "workflows/saved/self-health",
    ]);
  });

  it("does not score the whole 116-pack catalog on a miss", () => {
    resetWorkflowIndex();
    const catalog = Array.from({ length: 116 }, (_, i) =>
      pack(`workflows/saved/noise-${i}`, `Noise pack ${i}`, `Garden watering interval ${i}`),
    );
    catalog[0] = pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS digest");
    expect(chooseWorkflows("please chat about the weather", catalog)).toEqual([]);
    expect(lastWorkflowScoredCount()).toBe(0);
    const picked = chooseWorkflows("run morning-briefing", catalog);
    expect(picked[0]?.id).toBe("workflows/saved/morning-briefing");
    expect(lastWorkflowScoredCount()).toBeLessThan(20);
  });
});

describe("a request that names no workflow", () => {
  it("runs the reading one whose own words fit, and none that only shares a word or changes something", async () => {
    const { routeWorkflows } = await import("../../src/lib/friday/brain/workflow-router");
    const ran: string[] = [];
    const catalog = [
      pack("workflows/saved/duplicate-pdf-sweep", "Duplicate PDF sweep", "Finds duplicate PDFs"),
      pack("workflows/saved/private-key-path-alert", "Private key path alert", "Key files"),
      pack("workflows/saved/power-bill", "Power bill", "What the power bill was", {
        phrases: ["how much was my power bill", "bijli ka bill kitna aaya"],
        keywords: ["electricity", "bijli"],
      }),
      pack("workflows/saved/pay-bill", "Pay bill", "Pays the bill", {
        risk: "write",
        phrases: ["pay my electricity bill"],
      }),
    ];
    setWorkflowRouteHost({
      list: async () => catalog,
      run: async (id) => {
        ran.push(id.split("/").pop()!);
        return {
          ok: true,
          runId: "",
          id,
          name: id,
          state: "done",
          steps: [],
          summary: "",
          changes: [],
          ms: 0,
        };
      },
    });
    for (const line of ["my private life", "good morning", "what is a pdf", "tell me a story"])
      await routeWorkflows(line);
    expect(ran).toEqual([]);
    await routeWorkflows("how much was the power bill this month");
    expect(ran).toEqual(["power-bill"]);
    setWorkflowRouteHost(null);
  });
});

describe("what the turn is told about a run", () => {
  it("each step with what it really did, a private answer marked, a missing input as one question", async () => {
    const { routeWorkflows } = await import("../../src/lib/friday/brain/workflow-router");
    const { runWorkflow } = await import("../../src/lib/friday/brain/workflow-engine");
    const step = (id: string, over = {}) => ({
      id,
      label: `Step ${id}`,
      kind: "skill" as const,
      ref: id,
      risk: "safe" as const,
      ...over,
    });
    const catalog = [
      pack("workflows/saved/three-ways", "Three ways", "x", {
        steps: [step("a"), step("n", { kind: "note" }), step("b", { onError: "continue" })],
      }),
      pack("workflows/saved/needs-topic", "Needs topic", "x", {
        steps: [step("a")],
        inputs: [{ name: "topic", label: "Topic", type: "text", required: true }],
      }),
    ];
    setWorkflowRouteHost({
      list: async () => catalog,
      run: (id, prompt) =>
        runWorkflow(id, {
          prompt,
          trigger: { kind: "chat" },
          host: {
            list: async () => catalog,
            invokeSkill: async (ref) =>
              ref === "a" ? { ok: true, value: "found 3" } : { ok: false, error: "no internet" },
          },
        }),
    });
    resetWorkflowIndex();
    const [run] = await routeWorkflows("run three-ways");
    expect(run).toMatchObject({ ok: true, untrusted: true });
    expect(run!.value).toMatchObject({
      steps: [
        { step: "Step a", state: "done", result: "found 3" },
        { step: "Step b", state: "failed" },
      ],
    });
    const [asked] = await routeWorkflows("run needs-topic");
    expect(asked).toMatchObject({ ok: false, asks: "For Needs topic, what is the topic?" });
    setWorkflowRouteHost(null);
  });
});

describe("workflow router run order", () => {
  it("passes previous output into the next sequential pack and fans out in parallel", async () => {
    const { routeWorkflows } = await import("../../src/lib/friday/brain/workflow-router");
    const catalog = [
      pack("workflows/saved/morning-briefing", "Morning briefing chain", "ICS digest"),
      pack("workflows/saved/workspace-cleanup", "Workspace cleanup chain", "Empty folders"),
    ];
    const prompts: string[] = [];
    setWorkflowRouteHost({
      list: async () => catalog,
      run: async (id, prompt) => {
        prompts.push(`${id}::${prompt.includes("Previous workflow output") ? "prev" : "first"}`);
        return {
          ok: true,
          runId: "",
          id,
          name: id,
          state: "done",
          steps: [
            {
              id: "s1",
              key: "s1",
              label: "Read",
              kind: "tool",
              ref: "n",
              state: "done",
              ok: true,
              detail: id,
            },
          ],
          summary: id,
          changes: [],
          ms: 0,
        };
      },
    });
    resetWorkflowIndex();
    const sequential = await routeWorkflows("run morning-briefing then workspace-cleanup");
    expect(sequential.map((run) => run.id)).toEqual([
      "workflows/saved/morning-briefing",
      "workflows/saved/workspace-cleanup",
    ]);
    expect(prompts[0]).toMatch(/first$/);
    expect(prompts[1]).toMatch(/prev$/);

    prompts.length = 0;
    resetWorkflowIndex();
    const parallel = await routeWorkflows("run morning-briefing and workspace-cleanup at once");
    expect(parallel).toHaveLength(2);
    expect(prompts.every((line) => line.endsWith("first"))).toBe(true);
    setWorkflowRouteHost(null);
  });
});

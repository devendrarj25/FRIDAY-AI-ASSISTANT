/**
 * Visual Builder: React Flow canvas over existing workflow.json steps.
 * Saves still go through saveWorkflowPack → installPack(); write/exec stay gated.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

vi.mock("@xyflow/react/dist/style.css", () => ({}));

import {
  asWorkflowStep,
  catalogToStep,
  orderStepsFromGraph,
  packToDraft,
  sequentialEdges,
  stepsToFlow,
} from "../../src/lib/friday/workflow-visual-model";
import {
  runWorkflowPack,
  saveWorkflowPack,
  type WorkflowSaveHost,
  type WorkflowPackWrite,
  type WorkflowStep,
} from "../../src/lib/friday/brain/workflow-forge";
import type { GovAction, GovItem } from "../../src/lib/friday/self/governance";

const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  installPack: (
    roots: { workspaceRoot: string },
    pack: unknown,
    hint?: string,
  ) => { ok: boolean; id?: string; path?: string; error?: string };
};

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

const morning = JSON.parse(read("workflows/saved/morning-briefing/workflow.json")) as {
  id: string;
  name: string;
  description: string;
  category: string;
  schedule: string;
  risk: string;
  steps: Array<{ id: string; label: string; kind: string; ref: string; risk: string }>;
};

async function autoApprove(action: GovAction): Promise<GovItem> {
  const result = await action.apply();
  return {
    id: "gov-test-workflow-visual",
    kind: action.kind,
    title: action.title,
    rationale: action.rationale,
    risk: action.risk,
    evidence: action.evidence ?? [],
    stage: result.ok ? "completed" : "failed",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
    ...(result.ok ? {} : { error: result.detail }),
  };
}

describe("Workflow Visual Builder wiring", () => {
  const sections = read("src/lib/friday/workflows-sections.ts");
  const builder = read("src/components/friday/workflows/BuilderPanel.tsx");
  const visual =
    read("src/components/friday/WorkflowVisualBuilder.tsx") +
    read("src/lib/friday/workflow-visual-model.ts");

  it("is a section of the Workflows page, not a sidebar item, and its older address leads there", () => {
    expect(sections).toContain('key: "builder"');
    expect(builder).toContain("<WorkflowVisualBuilder");
    expect(read("src/lib/friday/navigation.ts")).not.toContain("/workflow-visual");
    const old = read("src/routes/workflow-visual.tsx");
    expect(old).toContain("redirect(");
    expect(old).toContain('section: "builder"');
  });

  it("uses @xyflow/react, draws every kind of step, and shares one draft and one save with the form", () => {
    expect(visual).toContain('from "@xyflow/react"');
    expect(visual).toContain("STEP_KINDS.map((kind) => [kind, StepNode])");
    expect(visual).toContain("capabilityRegistry");
    expect(visual).toContain("StatusPill");
    expect(visual).not.toContain("core/workflow");
    // The dead consent switch is gone, and the canvas neither saves nor runs by itself.
    expect(visual).not.toMatch(/watchConsent|I consent/);
    expect(visual).not.toMatch(/saveWorkflowPack\(|runWorkflowPack\(/);
    expect(builder).toContain("saveWorkflowPack(");
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    // Bundled by Vite into the renderer, so a build-time (dev) dependency; declared in either set.
    const declared: Record<string, string> = { ...pkg.devDependencies, ...pkg.dependencies };
    expect(declared["@xyflow/react"]).toBeTruthy();
    expect(declared["reactflow"]).toBeUndefined();
  });

  it("keeps write/exec behind the existing approval / dry-run gate", () => {
    const runs = read("src/components/friday/workflows/use-workflow-runs.ts");
    // Only the Run button is real; a draft that is not saved can only be previewed.
    expect(runs).toContain('dryRun: mode !== "real"');
    expect(read("src/components/friday/workflows/RunPanel.tsx")).toContain("{draft ? null : (");
    expect(builder).toContain("allowGateItem(asking.id)");
    expect(builder).not.toContain("governance.approve(");
  });
});

describe("steps[] graph mapping", () => {
  const steps: WorkflowStep[] = morning.steps.map(asWorkflowStep);

  it("turns a real installed pack's steps into kind-typed nodes and sequential edges", () => {
    const { nodes, edges } = stepsToFlow(steps);
    expect(nodes.map((node) => node.id)).toEqual(steps.map((step) => step.id));
    expect(nodes.map((node) => node.type)).toEqual(steps.map((step) => step.kind));
    expect(new Set(nodes.map((node) => node.data.kind))).toEqual(
      new Set(["tool", "plugin", "connector", "brain", "notify"]),
    );
    expect(edges).toHaveLength(steps.length - 1);
    expect(edges[0]).toMatchObject({ source: steps[0]!.id, target: steps[1]!.id });
    expect(sequentialEdges(steps).map((edge) => `${edge.source}->${edge.target}`)).toEqual(
      edges.map((edge) => `${edge.source}->${edge.target}`),
    );
  });

  it("reorders by connection then leftover y-position, without inventing a new schema", () => {
    const reordered = orderStepsFromGraph(
      steps,
      steps.map((step, index) => ({ id: step.id, position: { x: 0, y: index * 10 } })),
      [
        { source: steps[0]!.id, target: steps[2]!.id },
        { source: steps[2]!.id, target: steps[1]!.id },
      ],
    );
    expect(reordered.map((step) => step.id).slice(0, 3)).toEqual(
      [0, 2, 1].map((at) => steps[at]!.id),
    );
    expect(reordered.map((step) => ({ kind: step.kind, ref: step.ref, risk: step.risk }))).toEqual(
      expect.arrayContaining(
        steps.map((step) => ({ kind: step.kind, ref: step.ref, risk: step.risk })),
      ),
    );
  });

  it("adds a catalog pick as a real WorkflowStep, including write risk from the catalog", () => {
    const added = catalogToStep(
      { kind: "tool", id: "tools/core/fs-write", name: "Write a local file", risk: "write" },
      steps.length,
    );
    expect(added).toEqual({
      id: `s${steps.length + 1}`,
      label: "Write a local file",
      kind: "tool",
      ref: "tools/core/fs-write",
      risk: "write",
    });
  });
});

describe("Visual Builder write-back", () => {
  it("saves an added step through installPack so runWorkflowPack can execute the manifest", async () => {
    const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-visual-"));
    const pack = packToDraft({
      id: "visual-morning-canvas",
      name: "Visual morning canvas",
      category: morning.category,
      schedule: morning.schedule,
      summary: morning.description,
      risk: morning.risk,
      origin: "workspace",
      steps: morning.steps,
    });
    const extra = catalogToStep(
      { kind: "note", id: "note", name: "Keep the digest local", risk: "safe" },
      pack.steps.length,
    );
    const { nodes } = stepsToFlow([...pack.steps, extra]);
    expect(nodes).toHaveLength(morning.steps.length + 1);
    expect(nodes.at(-1)?.type).toBe("note");
    pack.steps = [...pack.steps, extra];

    const host: Partial<WorkflowSaveHost> = {
      installPack: async (next: WorkflowPackWrite) =>
        capabilities.installPack({ workspaceRoot: ownerRoot }, next, "workflows"),
      sandboxVerify: async () => ({ ok: true }),
      submit: autoApprove,
    };
    const saved = await saveWorkflowPack(pack, { host });
    expect(saved.stage).toBe("done");
    const file = path.join(
      ownerRoot,
      "workflows",
      "saved",
      "visual-morning-canvas",
      "workflow.json",
    );
    expect(fs.existsSync(file)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as {
      enabled: boolean;
      steps: WorkflowStep[];
    };
    expect(manifest.enabled).toBe(false);
    expect(manifest.steps).toHaveLength(morning.steps.length + 1);
    expect(manifest.steps.at(-1)?.kind).toBe("note");
    expect(manifest.steps.at(-1)?.label).toBe("Keep the digest local");

    const ran = await runWorkflowPack("workflows/saved/visual-morning-canvas", {
      allowDisabled: true,
      dryRun: true,
      host: {
        list: async () => [
          {
            id: "workflows/saved/visual-morning-canvas",
            name: pack.name,
            description: pack.description,
            category: pack.category,
            schedule: pack.schedule,
            steps: manifest.steps,
            risk: "safe",
            enabled: false,
          },
        ],
        invokeSkill: async () => ({ ok: true, value: "skill-ok" }),
        runAgent: async () => ({ ok: true, value: "ran" }),
        listConnectors: async () => [
          { id: "google-calendar", name: "Google Calendar", connected: true },
        ],
        connectorTools: () => [
          {
            tool: "connector.google-calendar.list",
            connectorId: "google-calendar",
            connectorName: "Google Calendar",
            connected: true,
            action: { id: "list", label: "List events", risk: "safe" as const, inputs: [] },
          },
        ],
        invokeConnector: async () => ({ ok: true, value: "calendar-ok" }),
      },
    });
    expect(ran.steps).toHaveLength(manifest.steps.length);
    expect(ran.steps.every((step) => step.ok)).toBe(true);
    fs.rmSync(ownerRoot, { recursive: true, force: true });
  });
});

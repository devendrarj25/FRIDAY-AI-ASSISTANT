/**
 * FRIDAY knows every skill, plugin, agent, workflow and module she has, on or off: what waits for a program, what is
 * held back and why, which one failed last, what the owner added, read from the live list and its run log. The reason of
 * a failure is never in these lines: it can hold what a private run read.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  itemConditionOf,
  kindPictureOf,
  type ListedCondition,
} from "../../src/lib/friday/brain/capability-registry";
import { headKind, kindsNamed, treeOf } from "../../src/lib/friday/brain/capability-words";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";

const row = (name: string, over: Partial<ListedCondition> = {}): ListedCondition => ({
  id: `agents/core/${name}`,
  name,
  enabled: true,
  origin: "app",
  risk: "safe",
  ...over,
});
const ITEMS = [
  row("Desk", { lastRun: { at: 1000, ok: true } }),
  row("Cleaner", { enabled: false, risk: "write" }),
  row("Scanner", { needs: [{ label: "Tesseract" }], lastRun: { at: 5000, ok: false } }),
  row("Mine", { origin: "workspace", enabled: false, changedOnDisk: true }),
  row("Half", { origin: "workspace", enabled: false, draft: true }),
  row("Sender", { risk: "write" }),
];

describe("one kind at a glance", () => {
  it("counts what is on, and names what is off, waits, is held back, failed or was added", () => {
    expect(kindPictureOf(ITEMS)).toEqual({
      total: 6,
      on: 3,
      asks: 1,
      off: ["Cleaner", "Mine", "Half"],
      setup: [{ name: "Scanner", needs: ["Tesseract"] }],
      blocked: [
        { name: "Mine", why: "its files changed since it was tested" },
        { name: "Half", why: "it has no code yet" },
      ],
      added: ["Mine", "Half"],
      failed: ["Scanner"],
      lastRun: { name: "Scanner", at: 5000 },
    });
    expect(itemConditionOf(row("x"))).toEqual({});
  });
});

describe("the self-model", () => {
  afterEach(() => vi.resetModules());

  it("says it for every kind, and leaves the words of a failure out", async () => {
    vi.doMock("../../src/lib/friday/capability-trees", async (original) => ({
      ...(await original<typeof import("../../src/lib/friday/capability-trees")>()),
      listCapabilities: async () => ({
        scannedAt: 1,
        items: [
          ...ITEMS.map((item) => ({ ...item, tree: "agents", lastError: "C:/secret/plan.txt" })),
          { ...row("Swot"), id: "skills/custom/swot", tree: "skills" },
        ],
      }),
    }));
    const { selfModel } = await import("../../src/lib/friday/brain/self-model");
    const model = await selfModel("which agents and skills do you have");
    const text = JSON.stringify(model.sections.find((section) => section.id === "kinds"));
    expect(text).toContain("6 agents: 3 on (1 ask first), 3 off");
    expect(text).toContain("need setup: Scanner (Tesseract)");
    expect(text).toContain("last run failed: Scanner");
    expect(text).toContain("1 skills: 1 on, 0 off");
    expect(text).toContain("plugins: none installed");
    expect(text).not.toContain("secret");
  });
});

describe("which kind is meant", () => {
  it("reads the kind from an id and from the words around it", () => {
    expect(treeOf("skills/custom/swot")).toBe("skills");
    expect(treeOf("weather")).toBe("tools");
    expect(kindsNamed("स्किल और एजेंट")).toEqual(["skills", "agents"]);
    // The second of two is what is meant: a skill that has "tools" in its name.
    expect(headKind("turn off the math tools skill")).toBe("skills");
    expect(parseCapabilityCommand("turn off the math tools skill")).toEqual({
      tree: "skills",
      command: { kind: "disable", target: "math tools" },
    });
    expect(parseCapabilityCommand("create a tool that lists my skills")?.tree).toBe("tools");
    expect(parseCapabilityCommand("create a workflow that uses the weather tool")).toEqual({
      tree: "workflows",
      command: { kind: "create", goal: "uses the weather tool" },
    });
  });
});

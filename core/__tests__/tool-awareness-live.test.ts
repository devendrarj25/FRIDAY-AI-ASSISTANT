/**
 * FRIDAY's picture of her own tools is live: the registry and the self-model know what is off, held back or waiting
 * for a program, repeated failures become one proposal that applies nothing, and a tool a spoken turn did not wait
 * for is named and delivered afterwards. Fakes only: no desktop, no clock of the machine in the rules.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const never = () => new Promise<never>(() => undefined);
const routed = { work: never() as Promise<unknown[]>, name: "Weather" };
vi.mock("../../src/lib/friday/brain/tool-router", async (original) => ({
  ...(await original<typeof import("../../src/lib/friday/brain/tool-router")>()),
  routeTools: vi.fn(() => routed.work),
  scoredActions: vi.fn(() =>
    routed.name ? [{ tool: { name: routed.name }, action: { name: "air_quality" } }] : [],
  ),
}));

const { coreBrain, VOICE_ROUTER_DEADLINE_MS } =
  await import("../../src/lib/friday/brain/core-brain");
const { routeTools } = await import("../../src/lib/friday/brain/tool-router");
const { vectorIndex } = await import("../../src/lib/friday/brain/vector-index");
const { capabilityRegistry, toolPictureOf } =
  await import("../../src/lib/friday/brain/capability-registry");
const { selfModel, formatSelfModel, sectionsFor } =
  await import("../../src/lib/friday/brain/self-model");
const { installedResource } = await import("../../src/lib/friday/runtime");
const { autonomousCore } = await import("../../src/lib/friday/self/autonomous-core");
const { repeatedToolFailures } = await import("../../src/lib/friday/brain/tool-manager");
const { autonomy } = await import("../../src/lib/friday/self/autonomy");
const { governance } = await import("../../src/lib/friday/self/governance");
const { considerDesktopTask } = await import("../../src/lib/friday/self/task-runners");
const { desktopAsk } = await import("../../src/lib/friday/self/computer-use");
const { brain } = await import("../../src/lib/friday/brain-engine");
type Tool = import("../../src/lib/friday/brain/tool-forge").ToolPackManifest;
type Item = import("../../src/lib/friday/capability-trees").CapabilityItem;
type Reliability = Record<
  string,
  import("../../src/lib/friday/capability-trees").ToolReliabilityStat
>;

const act = (name: string, extra = {}) => ({
  name,
  summary: name,
  risk: "safe",
  effectiveRisk: "safe",
  default: "on",
  sensitive: false,
  enabled: true,
  keywords: [],
  ...extra,
});
const tool = (id: string, name: string, actions: unknown[], extra = {}): Tool =>
  ({
    id,
    name,
    description: name,
    category: id.split("/")[1],
    permissions: [],
    risk: "safe",
    inputs: [],
    enabled: true,
    origin: "app",
    actions,
    ...extra,
  }) as unknown as Tool;
const WEATHER = "tools/knowledge/weather";
const PDF = "tools/documents/pdf-studio";
const CSV = "tools/custom/csv-cleaner";
const tools = () => [
  tool(WEATHER, "Weather", [act("current", { enabled: false })]),
  tool(PDF, "PDF Studio", [act("ocr"), act("compress", { risk: "write", effectiveRisk: "write" })]),
  tool(CSV, "CSV Cleaner", [act("run")], { origin: "workspace" }),
];

beforeEach(() => {
  autonomy.reset();
  governance.resetForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  autonomousCore.setToolReviewHost(null);
});

describe("the registry and the self-model", () => {
  it("know what is off, what waits for a program, what is held back and what was added", async () => {
    capabilityRegistry.noteToolCatalog(tools(), {
      [PDF]: { needs: ["qpdf"] },
      [CSV]: { blocked: "it failed its sandbox test", updatedAt: 5 },
    });
    expect(capabilityRegistry.toolPicture()).toEqual({
      toolkits: 3,
      actions: 4,
      on: 3,
      asks: 1,
      off: ["Weather"],
      setup: [{ name: "PDF Studio", needs: ["qpdf"] }],
      blocked: [{ name: "CSV Cleaner", why: "it failed its sandbox test" }],
      added: ["CSV Cleaner"],
      newest: ["CSV Cleaner"],
    });
    expect(sectionsFor("what is wrong with your tools")).toContain("tools");
    const text = formatSelfModel(await selfModel("tell me about your toolkits"));
    expect(text).toContain("3 toolkits with 4 actions: 3 on (1 of them ask first), 1 off");
    expect(text).toContain("switched off: Weather");
    expect(text).toContain("need setup: PDF Studio (qpdf)");
    expect(text).toContain("held back: CSV Cleaner (it failed its sandbox test)");
    expect(text).toContain("added by you: CSV Cleaner");
    const catalogLine = capabilityRegistry
      .getSnapshot()
      .resources.find((row) => row.ref === "tool-catalog");
    // A count only: the prompt line never carries which tool or why.
    expect(catalogLine?.detail).toMatch(/; 2 need a look\./);
  });

  it("follow a switch, a repair and a removal, and keep the condition over a plain listing", () => {
    const seen: number[] = [];
    capabilityRegistry.noteToolCatalog(tools(), { [PDF]: { needs: ["qpdf"] } });
    const off = capabilityRegistry.subscribe(() => seen.push(1));
    // The tool router lists the catalogue every turn, without a condition: nothing changed, nothing is lost.
    capabilityRegistry.noteToolCatalog(tools());
    expect(seen).toHaveLength(0);
    expect(capabilityRegistry.toolPicture()?.setup).toHaveLength(1);
    const on = tools();
    (on[0]!.actions![0] as { enabled: boolean }).enabled = true;
    capabilityRegistry.noteToolCatalog(on, {});
    expect(capabilityRegistry.toolPicture()).toMatchObject({ off: [], setup: [] });
    expect(seen.length).toBeGreaterThan(0);
    off();
    expect(toolPictureOf([]).toolkits).toBe(0);
  });

  it("list a switched-off toolkit as unavailable with its reason, never as ready", () => {
    const item = (extra: Partial<Item>): Item =>
      ({
        id: WEATHER,
        tree: "tools",
        segment: "knowledge",
        name: "Weather",
        category: "knowledge",
        role: "",
        skills: [],
        workflows: [],
        description: "Weather now",
        risk: "safe",
        enabled: true,
        ...extra,
      }) as Item;
    capabilityRegistry.noteToolCatalog(tools(), { [PDF]: { needs: ["qpdf"] } });
    expect(installedResource(item({}))).toMatchObject({ available: true, health: "ready" });
    expect(installedResource(item({ stateSummary: "off" }))).toMatchObject({
      available: false,
      health: "unknown",
      detail: "switched off; Weather now",
    });
    expect(installedResource(item({ id: PDF }))).toMatchObject({
      available: true,
      health: "degraded",
      detail: "needs qpdf; Weather now",
    });
    // One of any kind that is off, unfinished or changed is known, and never taken for one that can be used.
    expect(installedResource(item({ tree: "skills", enabled: false }))).toMatchObject({
      available: false,
      detail: "switched off; Weather now",
    });
    expect(installedResource(item({ tree: "agents", changedOnDisk: true } as never))).toMatchObject(
      {
        available: false,
        health: "degraded",
      },
    );
    expect(installedResource(item({ tree: "models" }))).toBeNull();
  });
});

describe("a tool that keeps failing", () => {
  const NOW = new Date(2026, 5, 10, 12, 0, 0).getTime();
  const failing = (over = {}): Reliability => ({
    [`${CSV}#run`]: {
      state: "cooling",
      failures: 3,
      lastError: "api_key=abc no header row",
      lastFailAt: NOW - 1000,
      ...over,
    },
  });
  const hostFor = (reliability: Reliability, now = NOW) => ({
    now: () => now,
    tools: async () => tools(),
    reliability: async () => reliability,
    health: async () => null,
  });
  const filed = () => governance.list().filter((item) => item.id.startsWith("gov:tool-failing:"));

  it("is proposed once, with the error and the step that fits, and nothing is applied", async () => {
    const submit = vi.spyOn(governance, "submit");
    autonomousCore.setToolReviewHost(hostFor(failing()));
    expect(await autonomousCore.reviewTools()).toBe(1);
    expect(await autonomousCore.reviewTools()).toBe(0);
    expect(filed()).toHaveLength(1);
    expect(filed()[0]).toMatchObject({
      stage: "discovered",
      kind: "repair",
      title: "CSV Cleaner › run keeps failing",
    });
    expect(filed()[0]!.rationale).toMatch(/fix the CSV Cleaner tool/);
    expect(filed()[0]!.evidence[0]).toContain("no header row");
    expect(filed()[0]!.evidence[0]).not.toContain("abc");
    expect(submit).not.toHaveBeenCalled();
  });

  it("is not proposed again while the owner's no is fresh, and is a week later", async () => {
    autonomousCore.setToolReviewHost(hostFor(failing()));
    await autonomousCore.reviewTools();
    governance.reject(filed()[0]!.id);
    const settled = filed()[0]!.updatedAt;
    const day = 86_400_000;
    const at = (when: number) =>
      autonomousCore.setToolReviewHost(hostFor(failing({ lastFailAt: when - 1000 }), when));
    at(settled + day);
    expect(await autonomousCore.reviewTools()).toBe(0);
    at(settled + 8 * day);
    expect(await autonomousCore.reviewTools()).toBe(1);
  });

  it("is quiet for a few, old or recovered failures, and while Stop everything is on", async () => {
    for (const over of [{ failures: 2 }, { state: "ready" }, { lastFailAt: NOW - 2 * 86_400_000 }])
      expect(repeatedToolFailures(tools(), failing(over), null, NOW), JSON.stringify(over)).toEqual(
        [],
      );
    autonomy.update({ halted: true });
    autonomousCore.setToolReviewHost(hostFor(failing()));
    expect(await autonomousCore.reviewTools()).toBe(0);
    expect(filed()).toEqual([]);
  });

  it("asks for the missing program, and keeps a private action's error out", () => {
    const list = tools();
    Object.assign(list[1]!.actions![0]!, { private: true });
    const found = repeatedToolFailures(
      list,
      { [`${PDF}#ocr`]: { state: "trial", failures: 5, lastError: "my diary", lastFailAt: NOW } },
      {
        [PDF]: {
          ok: false,
          missing: [{ bin: "qpdf", catalogId: "qpdf", name: "qpdf" }],
          python: [],
          platformOk: true,
          network: false,
        },
      },
      NOW,
    );
    expect(found[0]!.detail).toMatch(/say "install qpdf"/);
    expect(JSON.stringify(found)).not.toContain("diary");
  });
});

describe("a tool a spoken turn did not wait for", () => {
  const spoken = async () => {
    vi.spyOn(vectorIndex, "queryHits").mockResolvedValue([]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let done = false;
    const turn = coreBrain
      .cognize("kal mausam kaisa rahega", { mode: "auto", surface: "voice" })
      .finally(() => (done = true));
    for (let i = 0; !done && i < 4000; i += 1) {
      await new Promise<void>((next) => setImmediate(next));
      await vi.advanceTimersByTimeAsync(10);
    }
    return turn;
  };

  it("is named, noted for the answer, and handed over to be delivered", async () => {
    routed.work = never();
    routed.name = "Weather";
    const cognition = await spoken();
    expect(cognition.lateTools?.name).toBe("Weather › air quality");
    expect(cognition.notes.join("\n")).toMatch(
      /still running — say in a few words that you are still checking/,
    );
    expect(cognition.system).toMatch(/still running/);
    expect(VOICE_ROUTER_DEADLINE_MS).toBe(1500);
  }, 30_000);

  it("says nothing when no tool was picked for the request", async () => {
    routed.work = never();
    routed.name = "";
    const cognition = await spoken();
    expect(cognition.lateTools).toBeUndefined();
    expect(cognition.notes.join("\n")).not.toMatch(/still running/);
  }, 30_000);

  const inner = brain as unknown as {
    state: {
      messages: { role: string; text: string; runId?: string }[];
      activeRunId: string | null;
    };
    deliverLateTools: (run: { id: string; state: string }, late: unknown) => Promise<void>;
  };
  const deliver = async (runs: unknown[], state = "done") => {
    inner.state.activeRunId = null;
    inner.state.messages = [{ role: "user", text: "ask", runId: "r1" }];
    await inner.deliverLateTools(
      { id: "r1", state },
      { name: "Weather", work: Promise.resolve(runs) },
    );
    return inner.state.messages.slice(1).map((m) => m.text);
  };
  it("follows with its result, a plain failure, or nothing for a stopped turn", async () => {
    const ok = {
      id: "t",
      name: "Weather › current",
      ok: true,
      detail: "ran",
      value: { text: "31 degrees." },
    };
    expect(await deliver([ok])).toEqual(["Weather › current: 31 degrees."]);
    expect(await deliver([{ ...ok, ok: false, detail: "no such city", value: null }])).toEqual([
      "Weather › current did not work: no such city",
    ]);
    expect(await deliver([ok], "failed")).toEqual([]);
    expect(await deliver([{ ...ok, private: true, value: "my diary" }])).toEqual([
      "Weather › current is done. Its output is private: run it from the Tools page to see it.",
    ]);
    autonomy.update({ halted: true });
    expect(await deliver([ok])).toEqual([]);
  });
});

describe("a tool command that was already carried out", () => {
  it("is not run a second time by the Core Brain, and its output stays marked untrusted", async () => {
    vi.mocked(routeTools).mockClear();
    vi.spyOn(vectorIndex, "queryHits").mockResolvedValue([]);
    const cognition = await coreBrain.cognize("run the weather tool current", {
      surface: "chat",
      managedTool: {
        handled: true,
        kind: "run",
        ok: true,
        text: "Done.\n<<<TOOL_DATA 31 degrees TOOL_DATA>>>",
        shown: "Done.\n31 degrees",
        spoken: "Done.",
        toolOutput: true,
      },
    });
    expect(routeTools).not.toHaveBeenCalled();
    expect(cognition.system).toContain("31 degrees");
    expect(cognition.untrustedKinds).toContain("tool");
    expect(cognition.managedTool).toEqual({
      text: "Done.\n31 degrees",
      spoken: "Done.",
      direct: false,
    });
  }, 30_000);
});

describe("switching one of her own tools on is not starting a program", () => {
  it("in Hinglish and Hindi; Windows' Snipping Tool still starts", () => {
    for (const line of [
      "weather tool chalu karo",
      "clipboard tool ko chalu kar do",
      "मौसम टूल चालू करो",
    ]) {
      expect(desktopAsk(line), line).toBe(false);
      expect(considerDesktopTask(line), line).toBeNull();
    }
    for (const line of ["snipping tool chalu karo", "chrome chalu karo", "नोटपैड चलाओ"])
      expect(desktopAsk(line), line).toBe(true);
  });
});

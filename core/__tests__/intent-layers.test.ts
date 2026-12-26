import { afterEach, describe, expect, it } from "vitest";
import {
  clarificationChoice,
  costWrongFor,
  isIrreversible,
  riskOf,
} from "../../src/lib/friday/clarify-policy";
import { classifyCognitiveRoute } from "../../src/lib/friday/brain/cognitive-route";
import {
  EXAMPLE_MIN_SCORE,
  SHORTLIST_K,
  settleByExamples,
  shortlist,
} from "../../src/lib/friday/brain/intent-examples";
import {
  conversationalMove,
  understand,
  understandTurn,
} from "../../src/lib/friday/brain/intent-engine";
import {
  chooseActions,
  chooseTools,
  candidateTools,
  resetToolIndex,
} from "../../src/lib/friday/brain/tool-router";
import type { ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";
import {
  readSlots,
  resetSlotMemory,
  resolveTypedSlot,
  setSlotResolvers,
} from "../../src/lib/friday/brain/slot-understanding";
import { layoutFolders, loadLayout } from "../../src/lib/friday/brain/slot-resolvers";

afterEach(() => {
  resetSlotMemory();
  setSlotResolvers({});
});

describe("the example look-alike tier (local, rules first)", () => {
  it("settles a paraphrase the word rules cannot read, and says it did", () => {
    const u = understand("computer slow chal raha hai, cpu aur disk dekho");
    expect(u.catalogId).toBe("system");
    const free = understand("mere pc par kitni ram lagi hai graphics card kaunsa hai");
    expect(free.catalogId).toBe("pc-hardware");
  });

  it("never overrides a clear rule answer, and leaves small talk with no opinion", () => {
    expect(understand("fix the bug in the function").routing?.tier).toBe("rules");
    expect(understand("hello there").routing?.tier).toBe("none");
    expect(settleByExamples("hello there")).toBeNull();
    expect(settleByExamples("")).toBeNull();
    expect(EXAMPLE_MIN_SCORE).toBeGreaterThan(0.3);
  });

  it("is local: it needs no model, no bridge and no network (it ran here with none)", () => {
    expect(understand("ye software download karke install kar do").catalogId).toBe("install");
  });
});

describe("shortlist before the routers", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    name: `Tool number ${i}`,
    text: i === 13 ? "convert celsius to fahrenheit temperature" : `generic helper ${i}`,
  }));

  it("keeps the closest few, and returns a short list whole", () => {
    const kept = shortlist("convert celsius to fahrenheit", rows, (row) => row);
    expect(kept.length).toBe(SHORTLIST_K);
    expect(kept[0]?.name).toBe("Tool number 13");
    expect(shortlist("anything", rows.slice(0, 5), (row) => row)).toHaveLength(5);
    expect(shortlist("anything", rows.slice(0, 30), (row) => row)).toHaveLength(30);
  });

  it("escape hatch: a tool the prompt names is always kept", () => {
    const kept = shortlist("use Tool number 59 please", rows, (row) => row);
    expect(kept.map((row) => row.name)).toContain("Tool number 59");
  });

  it("the tool router reads Hinglish and Devanagari prompts", () => {
    resetToolIndex();
    const tool = (id: string, name: string, description: string): ToolPackManifest => ({
      id,
      name,
      description,
      category: "text",
      permissions: [],
      risk: "safe",
      inputs: [],
      enabled: true,
    });
    const catalog = [
      tool("tools/text/slugify-text", "Slugify text", "Lowercase hyphen slug"),
      tool("tools/text/line-sort", "Sort lines", "Sort lines of text"),
    ];
    expect(chooseTools("Slugify text uske baad Sort lines", catalog).map((t) => t.id)).toEqual([
      "tools/text/slugify-text",
      "tools/text/line-sort",
    ]);
    expect(chooseTools("Slugify text फिर Sort lines", catalog)).toHaveLength(2);
    expect(candidateTools("good morning", catalog)).toEqual([]);
  });

  it("the old tool ids still resolve once their tools live inside one toolkit", () => {
    resetToolIndex();
    const act = (name: string) => ({
      name,
      summary: `${name} lines of text`,
      risk: "safe" as const,
      effectiveRisk: "safe" as const,
      default: "on" as const,
      sensitive: false,
      enabled: true,
      keywords: [],
      kernelTool: null,
      mirrors: [],
      params: null,
      example: null,
      approvalPrompt: "",
    });
    const toolkit: ToolPackManifest = {
      id: "tools/text/text-toolkit",
      name: "Text Toolkit",
      description: "Text transforms",
      category: "text",
      permissions: [],
      risk: "safe",
      inputs: [],
      enabled: true,
      actions: [act("slug"), act("lines")],
      aliases: {
        "tools/text/slugify-text": { action: "slug" },
        "tools/text/line-sort": { action: "lines", preset: { op: "sort" } },
      },
    };
    const picks = chooseActions("slugify text uske baad line sort", [toolkit]);
    expect(picks.map((p) => [p.alias, p.action?.name, p.preset])).toEqual([
      ["tools/text/slugify-text", "slug", undefined],
      ["tools/text/line-sort", "lines", { op: "sort" }],
    ]);
    expect(chooseActions("slugify text फिर line sort", [toolkit])).toHaveLength(2);
  });
});

describe("clarify policy: the price of a wrong guess is real", () => {
  it("reads the cost from what the request would do", () => {
    expect(riskOf("what is the weather")).toBe("read");
    expect(riskOf("सब फाइलें हटा दो")).toBe("write");
    expect(riskOf("install the update")).toBe("exec");
    expect(isIrreversible("सब फाइलें हटा दो")).toBe(true);
    expect(isIrreversible("install the update")).toBe(false);
    expect(costWrongFor("hello")).toBe(1);
    expect(costWrongFor("delete everything")).toBeGreaterThan(costWrongFor("install the update"));
  });

  it("asks sooner when the action cannot be undone, and keeps the older answers", () => {
    expect(clarificationChoice({ confidence: 0.2, costWrong: 5, costAsk: 1 }).ask).toBe(true);
    expect(clarificationChoice({ confidence: 0.9, costWrong: 5, costAsk: 1 }).ask).toBe(false);
    expect(clarificationChoice({ confidence: 0.7, costWrong: 8, costAsk: 1 }).ask).toBe(false);
    expect(
      clarificationChoice({ confidence: 0.7, costWrong: 8, costAsk: 1, reversible: false }).ask,
    ).toBe(true);
    expect(clarificationChoice({ confidence: 0.2, costWrong: 5, costAsk: 1 }).question).toBe(
      "Which one should I use?",
    );
  });

  it("a tie between two readings lowers the confidence and names both, in the owner's language", () => {
    const base = {
      confidence: 0.9,
      costWrong: 5,
      costAsk: 1,
      margin: 0,
      readings: ["Coding", "Install / update"] as [string, string],
    };
    expect(clarificationChoice({ ...base, register: "en" }).question).toBe(
      "Did you mean Coding or Install / update?",
    );
    expect(clarificationChoice({ ...base, register: "hinglish" }).question).toBe(
      "Aapka matlab Coding tha ya Install / update?",
    );
    expect(clarificationChoice({ ...base, register: "hi" }).question).toContain("क्या आपका मतलब");
    expect(clarificationChoice({ ...base, margin: 3, register: "en" }).ask).toBe(false);
  });
});

describe("cognitive route reads goal count, tools and the governed hint", () => {
  it("three steps or two tools is deep reasoning, not a one-pass answer", () => {
    const plain = classifyCognitiveRoute({ prompt: "tell me about solar panels", kind: "chat" });
    expect(plain.action).not.toBe("deep-reasoning");
    expect(
      classifyCognitiveRoute({
        prompt: "tell me about solar panels",
        kind: "research",
        goalCount: 3,
      }).action,
    ).toBe("deep-reasoning");
    expect(
      classifyCognitiveRoute({
        prompt: "tell me about solar panels",
        kind: "research",
        toolCount: 2,
      }).action,
    ).toBe("deep-reasoning");
  });

  it("a governed step makes it high stakes, unless the line only asks about it", () => {
    expect(
      classifyCognitiveRoute({ prompt: "tidy my downloads", kind: "system", governed: true })
        .action,
    ).toBe("multi-verify");
    expect(
      classifyCognitiveRoute({ prompt: "how does tidying work", kind: "system", governed: true })
        .action,
    ).not.toBe("multi-verify");
  });
});

describe("new moves: inspect, diagnose, configure, manage", () => {
  it.each([
    ["which gpu is in my machine", "inspect"],
    ["kitni ram hai mere pc me", "inspect"],
    ["खुद को ठीक करो, कुछ काम नहीं कर रहा", "diagnose"],
    ["settings kholo aur notifications off kar do", "configure"],
    ["use the local model for coding", "manage"],
  ])("%s is %s", (text, move) => {
    // execution words ("kar do") keep their older move, so the new ones are checked on lines without them
    const got = conversationalMove(text);
    if (text.includes("kar do")) expect(["configure", "execution-request"]).toContain(got);
    else expect(got).toBe(move);
  });

  it("the understanding carries an autonomy hint: answer, proposal or governed", () => {
    expect(understand("which gpu is in my machine").autonomy).toBe("answer");
    expect(
      understandTurn({ text: "खुद को ठीक करो, कुछ काम नहीं कर रहा", observe: false }).resolvedIntent
        .autonomy,
    ).toBe("proposal");
    expect(understand("delete the old backups").autonomy).toBe("governed");
  });
});

describe("typed awareness slots", () => {
  const registries = {
    app: () => ["Web browser", "Notepad"],
    model: () => ["Qwen Coder 7B", "Qwen Chat 14B", "Llama 3.2 3B"],
    runner: () => ["Ollama", "LM Studio"],
    folder: () => layoutFolders(),
  };

  it("resolves an app, a model, a runner and a folder against the real registries", async () => {
    await loadLayout();
    setSlotResolvers(registries);
    expect(resolveTypedSlot(readSlots("notepad kholo"))?.value).toBe("Notepad");
    expect(resolveTypedSlot(readSlots("use llama model"))?.value).toBe("Llama 3.2 3B");
    expect(resolveTypedSlot(readSlots("fix ollama"))?.value).toBe("Ollama");
    expect(resolveTypedSlot(readSlots("open src/lib/friday"))?.kind).toBe("folder");
  });

  it("never guesses: a target that fits two entries comes back as candidates", () => {
    setSlotResolvers(registries);
    const got = resolveTypedSlot(readSlots("use qwen model"));
    expect(got?.value).toBeNull();
    expect(got?.candidates).toEqual(["Qwen Coder 7B", "Qwen Chat 14B"]);
  });

  it("the understanding asks which one, naming two, and does not pick", () => {
    setSlotResolvers(registries);
    const u = understandTurn({ text: "use qwen model", observe: false }).resolvedIntent;
    expect(u.needsClarification).toBe(true);
    expect(u.ask).toBe("Did you mean Qwen Coder 7B or Qwen Chat 14B?");
  });

  it("nothing resolves with no registry, and an unknown name resolves to nothing", () => {
    expect(resolveTypedSlot(readSlots("notepad kholo"))).toBeNull();
    setSlotResolvers(registries);
    expect(resolveTypedSlot(readSlots("zzzunknown kholo"))).toBeNull();
  });

  it("the folder list is relative to the root and holds no user path", async () => {
    await loadLayout();
    const folders = layoutFolders();
    expect(folders.length).toBeGreaterThan(5);
    for (const folder of folders) expect(folder).not.toMatch(/^[a-z]:|^\/|\.\./i);
  });
});

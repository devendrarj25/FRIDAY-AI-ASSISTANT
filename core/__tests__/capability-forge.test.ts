/**
 * One forge writes skills, plugins, agents, workflows and modules: the draft is tried in a throwaway place and never at
 * a real id, a taken name never replaces anything, one yes installs it, a refusal changes nothing, an edit keeps the old
 * version and puts it back when the new one fails, and Stop everything ends it. The coder, the check and the writer are
 * fakes with the app's own shapes; the walkthrough runs the real ones.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  forgeCapability,
  forgeTool,
  toolForgeStore,
  type ToolForgeRun,
} from "../../src/lib/friday/brain/tool-forge";
import {
  forgetForgeAnswers,
  type ForgePack,
  type PackForgeHost,
} from "../../src/lib/friday/brain/tool-forge-packs";
import { autonomy } from "../../src/lib/friday/self/autonomy";

const block = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;
const ANSWERS = {
  skills: [
    block(
      "json",
      '{"name":"Acre to gunta","summary":"Acres in gunta","phrases":["{acre} acre in gunta"],"params":{"type":"object","properties":{"acre":{"type":"number"}},"required":["acre"]},"examples":[{"input":{"acre":2}}]}',
    ),
    block(
      "js",
      'const os = require("node:os");\nasync function run(input) { return { ok: true, gunta: input.acre * 40, os: os.EOL }; }\nmodule.exports = { run };',
    ),
  ].join("\n"),
  plugins: [
    block(
      "json",
      '{"name":"Turn summary","summary":"Notes each turn","hooks":["on-turn-complete"],"permissions":["notify"]}',
    ),
    block(
      "js",
      'module.exports = { register() {}, "on-turn-complete": async () => ({ ok: true }) };',
    ),
  ].join("\n"),
  agents: block(
    "json",
    '{"name":"Bill finder","role":"Finds bills","goal":"Every bill is listed","tools":["tools/filesystem/files#list"],"phrases":["find my bills"]}',
  ),
  workflows: block(
    "json",
    '{"name":"Downloads report","summary":"Lists downloads","schedule":"daily 9am","steps":[{"label":"List the folder","kind":"tool","ref":"tools/filesystem/files","action":"list","args":{"path":"downloads"}},{"label":"Tell me","kind":"notify","text":"{{steps.s1}}"}]}',
  ),
  modules: [
    block(
      "json",
      '{"schema":2,"name":"word-count","title":"Word count","summary":"Counts words","actions":{"count":{"title":"Count","summary":"Count","risk":"safe","params":{"type":"object","properties":{}},"example":{}}}}',
    ),
    block(
      "js",
      "module.exports = { count: async () => ({ ok: true }), self_test: async () => ({ ok: true }) };",
    ),
  ].join("\n"),
} as const;
type Kind = keyof typeof ANSWERS;
const KINDS = Object.keys(ANSWERS) as Kind[];

let packs: Map<string, ForgePack>;
let kept: Map<string, ForgePack[]>;
let checked: ForgePack[];
let asked: { title: string; rationale: string }[];
let decision: "yes" | "no";

function world(tree: Kind, over: Partial<PackForgeHost> = {}): PackForgeHost {
  return {
    complete: async () => ({ ok: true, text: ANSWERS[tree] }),
    check: async (pack) => {
      checked.push(structuredClone(pack));
      return { ok: true, ms: 3 };
    },
    async write(pack, options) {
      const id = `${tree}/${String(pack["segment"])}/${pack.id}`;
      if (packs.has(id) && !options?.replace)
        return { ok: false, exists: true, id, suggestedId: `${id}-2`, error: "taken" };
      if (packs.has(id)) kept.set(id, [packs.get(id)!, ...(kept.get(id) ?? [])]);
      packs.set(id, structuredClone(pack));
      return { ok: true, id, version: pack.version };
    },
    verifyInstalled: async () => ({ ok: true }),
    list: async () =>
      [...packs].map(([id, pack]) => ({
        id,
        name: pack.name,
        enabled: pack["risk"] === "safe" && tree !== "workflows",
      })),
    catalog: async () => ["tools/filesystem/files#list (path): List a folder"],
    async read(id) {
      const pack = packs.get(id);
      if (!pack) return { ok: false, error: "gone" };
      const { code, files, ...manifest } = pack as ForgePack & { code?: string; files?: never[] };
      return {
        ok: true,
        id,
        name: pack.name,
        version: pack.version,
        origin: "workspace",
        editable: true,
        manifest,
        code: code ?? "",
        language: "js",
        files: files ?? [],
      };
    },
    runs: async () => [],
    versions: async (id) => ({
      ok: true,
      versions: (kept.get(id) ?? []).map((pack, at) => ({
        stamp: String(at),
        version: pack.version,
        at,
        reason: "",
        actions: 1,
      })),
    }),
    async restore(id, stamp) {
      packs.set(id, kept.get(id)![Number(stamp)]!);
      return { ok: true, id };
    },
    async submit(action) {
      asked.push({ title: action.title, rationale: action.rationale });
      if (decision === "no") return { stage: "rejected" } as never;
      const out = await action.apply();
      return { stage: out.ok ? "completed" : "failed", error: out.detail } as never;
    },
    ...over,
  };
}
const make = (tree: Kind, over: Partial<PackForgeHost> = {}): Promise<ToolForgeRun> =>
  forgeCapability(tree, `a ${tree} for the owner`, { host: world(tree, over) });

beforeEach(() => {
  packs = new Map();
  kept = new Map();
  checked = [];
  asked = [];
  decision = "yes";
  forgetForgeAnswers();
  autonomy.update({ halted: false });
});

describe("writing one", () => {
  it.each(KINDS)(
    "%s: written, tried away from any real id, asked once, installed switched off",
    async (tree) => {
      const run = await make(tree);
      expect(run.stage, run.error).toBe("done");
      expect(run.tree).toBe(tree);
      expect(run.toolId).toMatch(new RegExp(`^${tree}/`));
      expect(checked).toHaveLength(1);
      expect(asked).toHaveLength(1);
      expect(asked[0]!.title).toMatch(/^New /);
      const pack = packs.get(run.toolId!)!;
      expect(pack.enabled).toBe(false);
      expect(pack["provenance"]).toBe("forge");
      expect(run.summary).toContain("is installed");
      expect(toolForgeStore.get()!.id).toBe(run.id);
    },
  );

  it.each(KINDS)(
    "%s: a refusal changes nothing, and the owner's own of that name stays",
    async (tree) => {
      const first = await make(tree);
      const mine = structuredClone(packs.get(first.toolId!)!);
      decision = "no";
      forgetForgeAnswers();
      const second = await make(tree);
      expect(second.stage).toBe("failed");
      expect(second.error).toContain("did not approve");
      expect([...packs.values()]).toEqual([mine]);
      // Said yes to, the new one stands beside the old one under its own id and name.
      decision = "yes";
      forgetForgeAnswers();
      const third = await make(tree);
      expect(third.toolId).not.toBe(first.toolId);
      expect(packs.get(first.toolId!)).toEqual(mine);
      expect(packs.get(third.toolId!)!.name).not.toBe(mine.name);
    },
  );

  it("shows the owner what he says yes to, in plain words", async () => {
    await make("workflows");
    expect(asked[0]!.rationale).toContain("1. List the folder");
    expect(asked[0]!.rationale).toContain("daily 9am");
    await make("plugins");
    expect(asked[1]!.rationale).toContain("It runs on: on-turn-complete.");
    expect(asked[1]!.rationale).toContain("It may use: notify.");
    await make("agents");
    expect(asked[2]!.rationale).toContain("tools/filesystem/files#list");
  });

  it("writes a skill as the module a skill is, whatever the coder used", async () => {
    const run = await make("skills");
    const code = String(packs.get(run.toolId!)!["code"]);
    expect(code).toMatch(/^import os from "node:os";/);
    expect(code).toContain("export async function run");
    expect(code).not.toContain("module.exports");
  });

  it("writes a module in Python when that is what came, with its own entry", async () => {
    const run = await make("modules", {
      complete: async () => ({
        ok: true,
        text: `${ANSWERS.modules.split("\n```js")[0]}\n${block("python", 'def count(tools):\n    return {"ok": True}')}`,
      }),
    });
    expect(run.stage, run.error).toBe("done");
    expect(packs.get(run.toolId!)!["entry"]).toBe("main.py");
    expect(packs.get(run.toolId!)!["code"]).toContain("def count");
  });

  it("tries again with the reason, and gives up honestly", async () => {
    const prompts: string[] = [];
    let tries = 0;
    const run = await make("modules", {
      complete: async (messages) => {
        prompts.push(messages[0]!.content);
        return { ok: true, text: ANSWERS.modules };
      },
      check: async () => {
        tries += 1;
        return { ok: false, checks: [{ name: "count", ok: false, detail: "it raised an error" }] };
      },
    });
    expect(run.stage).toBe("failed");
    expect(run.error).toContain("it raised an error");
    expect(tries).toBe(3);
    expect(prompts[1]).toContain("it raised an error");
    expect(prompts[1]).toContain("TOOL_DATA");
    expect(packs.size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("a draft that could do nothing is not passed on", async () => {
    const idle = await make("workflows", {
      complete: async () => ({
        ok: true,
        text: '```json\n{"name":"X","steps":[{"kind":"note","label":"think"}]}\n```',
      }),
    });
    expect(idle.error).toContain("would do nothing");
    const missing = await make("agents", {
      complete: async () => ({ ok: true, text: '{"ok":false,"missing":["a fax tool"]}' }),
    });
    expect(missing.error).toContain("a fax tool");
    expect(missing.attempts).toBe(1);
  });

  it("the tier read from the draft counts, and one that changes something stays off", async () => {
    const run = await make("skills", {
      check: async () => ({ ok: true, derivedRisk: "write" }),
    });
    expect(run.risk).toBe("write");
    expect(packs.get(run.toolId!)!["risk"]).toBe("write");
    expect(run.summary).toContain('say "turn on the Acre to gunta skill"');
  });

  it("Stop everything ends it, also between the question and the yes", async () => {
    const run = await make("agents", {
      submit: async (action) => {
        autonomy.update({ halted: true });
        const out = await action.apply();
        return { stage: "failed", error: out.detail } as never;
      },
    });
    expect(run.stage).toBe("failed");
    expect(run.error).toContain("Stop everything");
    expect(packs.size).toBe(0);
    autonomy.update({ halted: false });
  });

  it("says plainly that it needs the desktop app", async () => {
    const run = await forgeCapability("agents", "find my bills");
    expect(run.stage).toBe("failed");
    expect(run.error).toMatch(/desktop app/i);
  });
});

describe("changing one", () => {
  it("replaces it with a higher version, keeps the facts the coder left out, and keeps the old one", async () => {
    const made = await make("skills");
    packs.get(made.toolId!)!["settings"] = { unit: { type: "string" } };
    forgetForgeAnswers();
    const run = await forgeTool(
      { goal: "", change: "also handle hectares", repairOf: { id: made.toolId! } },
      {
        host: world("skills", {
          complete: async () => ({
            ok: true,
            text: `${block("json", '{"summary":"Acres and hectares"}')}\n${block("js", "export async function run(input) { return { ok: true, value: input.hectare }; }")}`,
          }),
        }),
      },
    );
    expect(run.stage, run.error).toBe("done");
    expect(run.tree).toBe("skills");
    const now = packs.get(made.toolId!)!;
    expect(now.version).toBe("1.0.1");
    expect(now.name).toBe("Acre to gunta");
    expect(now["settings"]).toEqual({ unit: { type: "string" } });
    expect(now["phrases"]).toEqual(["{acre} acre in gunta"]);
    expect(kept.get(made.toolId!)![0]!.version).toBe("1.0.0");
    expect(asked.at(-1)!.rationale).toContain("The old version is kept");
    expect(run.replaced).toMatchObject({ from: "1.0.0", to: "1.0.1" });
  });

  it("puts the old version back when the new one fails on this PC", async () => {
    const made = await make("modules");
    const old = structuredClone(packs.get(made.toolId!)!);
    forgetForgeAnswers();
    const run = await forgeTool(
      { goal: "count lines too", repairOf: { id: made.toolId! } },
      {
        host: world("modules", {
          verifyInstalled: async () => ({ ok: false, error: "no Python here" }),
        }),
      },
    );
    expect(run.stage).toBe("failed");
    expect(run.error).toContain("version 1.0.0 is back");
    expect(packs.get(made.toolId!)).toEqual(old);
  });

  it("a yes is for the version that was shown", async () => {
    const made = await make("agents");
    forgetForgeAnswers();
    const run = await forgeTool(
      { goal: "also read letters", repairOf: { id: made.toolId! } },
      {
        host: world("agents", {
          submit: async (action) => {
            packs.get(made.toolId!)!.version = "3.0.0";
            const out = await action.apply();
            return { stage: "failed", error: out.detail } as never;
          },
        }),
      },
    );
    expect(run.error).toContain("changed while this waited");
    expect(packs.get(made.toolId!)!.version).toBe("3.0.0");
  });
});

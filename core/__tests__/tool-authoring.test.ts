/**
 * The pure rules behind the Tools page: links into it, search, templates that really run, an installed tool read into
 * the form and back, what changed between two versions, and which runtime has an update.
 */
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TOOL_TEMPLATES,
  diffLines,
  draftFromPack,
  draftFromTemplate,
  isUntouched,
  nextFreeName,
  packDiff,
  rollBackLines,
} from "../../src/components/friday/tools/tool-authoring";
import { argField, withArg } from "../../src/components/friday/tools/tool-args";
import {
  attentionItems,
  buildCustomPack,
  matchesQuery,
  matchingActions,
  permissionLines,
  planOwnTurnOn,
  runtimeOutdated,
  slugOf,
  toolkitView,
  type ToolkitView,
} from "../../src/components/friday/tools/tool-model";
import { importReport } from "../../src/components/friday/tools/use-tool-import";
import { waitingForTools } from "../../src/components/friday/tools/use-tool-approvals";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";
import { TOOL_SECTIONS, parseToolsSearch, toolLink } from "../../src/lib/friday/tool-sections";
import type { GovItem } from "../../src/lib/friday/self/governance";

const require_ = createRequire(import.meta.url);

const kit = (over: Record<string, unknown> = {}, actions: Record<string, unknown>[] = []) =>
  toolkitView({
    id: "tools/custom/net",
    tree: "tools",
    segment: "custom",
    category: "custom",
    origin: "workspace",
    name: "Net Kit",
    summary: "Looks things up.",
    enabled: false,
    risk: "safe",
    aliases: {},
    permissions: [],
    actions: actions.map((a) => ({
      summary: "",
      risk: "safe",
      default: "off",
      enabled: false,
      keywords: [],
      ...a,
    })),
    ...over,
  } as unknown as CapabilityItem);

describe("links into the Tools page", () => {
  it("has four sections and reads only what it knows", () => {
    expect(TOOL_SECTIONS.map((s) => s.label)).toEqual([
      "Tools",
      "Add & create",
      "Activity",
      "Runtimes",
    ]);
    expect(
      parseToolsSearch({ section: "bogus", status: "nope", tool: "../etc", action: "x" }),
    ).toEqual({ section: undefined, tool: undefined, action: undefined, status: undefined });
    // A status opens the list; an action needs its tool, and may sit in the id.
    expect(parseToolsSearch({ status: "setup" })).toMatchObject({
      section: "tools",
      status: "setup",
    });
    expect(parseToolsSearch({ tool: "tools/text/kit#encode" })).toMatchObject({
      tool: "tools/text/kit",
      action: "encode",
    });
    expect(toolLink("tools/text/kit", "encode").search).toEqual(
      toolLink("tools/text/kit#encode").search,
    );
  });
});

describe("search and problems", () => {
  const t = kit({}, [
    { name: "dns_lookup", summary: "Resolve a name" },
    { name: "trace", summary: "Follow the route", keywords: ["dns path"] },
    { name: "ping" },
  ]);

  it("names the actions a search hit, reads spaces in an action name, and knows the @ words", () => {
    expect(matchingActions(t, "dns").map((a) => a.name)).toEqual(["dns_lookup", "trace"]);
    expect(matchingActions(t, "dns lookup").map((a) => a.name)).toEqual(["dns_lookup"]);
    expect(matchingActions(t, "  ")).toEqual([]);
    expect(matchesQuery(t, "@mine dns")).toBe(true);
    expect(matchesQuery(t, "@builtin")).toBe(false);
    expect(matchesQuery(t, "@off")).toBe(true);
    expect(matchesQuery(t, "@failed")).toBe(false);
    expect(matchesQuery(t, "@constructor")).toBe(false);
  });

  it("finds a toolkit in English, Hinglish and Devanagari, with the words in any order", () => {
    const pdf = kit({ name: "PDF Studio", keywords: ["pdf"] }, [
      { name: "merge", summary: "Join files into one", phrases: ["pdf jodo", "पीडीएफ जोड़ो"] },
      { name: "split", summary: "Cut a file into parts" },
    ] as never);
    const sound = kit({ name: "Windows Settings" }, [
      {
        name: "set_volume",
        summary: "Set the volume",
        phrases: ["volume kam karo", "आवाज़ कम करो"],
      },
      { name: "wifi_status", summary: "Say which network this PC is on", phrases: ["wifi check"] },
    ] as never);
    const found = (t: typeof pdf, query: string) => [
      matchesQuery(t, query),
      matchingActions(t, query).map((a) => a.name),
    ];
    for (const query of ["merge pdf", "pdf merge", "PDF jodo", "pdf जोड़ो", "जोड़"])
      expect(found(pdf, query), query).toEqual([true, ["merge"]]);
    for (const query of ["आवाज़", "awaz", "awaaz kam karo", "आवाज़ कम"])
      expect(found(sound, query), query).toEqual([true, ["set_volume"]]);
    for (const query of ["wi-fi", "वाईफाई", "setvolume", "WindowsSettings"])
      expect(matchesQuery(sound, query), query).toBe(true);
    for (const query of ["merge", "pdf volume", "मौसम", "💡", "@me xyz"])
      expect(matchesQuery(sound, query), query).toBe(false);
    // A toolkit whose text changed is not answered from its old index.
    expect(matchesQuery(kit({ name: "Renamed" }), "Windows Settings")).toBe(false);
  });

  it("shows a tool's own words without marks that turn them around, and Hindi as it is written", () => {
    const t = kit(
      {
        name: "Safe \u202Egpj.exe",
        summary: "\u2066क्\u200Dष\u2069",
        approvalPrompt: "Read \u200Fonly?",
      },
      [{ name: "go", summary: "\u202Dgo" }],
    );
    expect([t.name, t.summary, t.approvalPrompt, t.actions[0]!.summary]).toEqual([
      "Safe gpj.exe",
      "क्\u200Dष",
      "Read only?",
      "go",
    ]);
  });

  it("gives a name in any script its own steady id, and a Latin one the id it always had", () => {
    expect(slugOf("Shout Text")).toBe("shout-text");
    expect(slugOf("Café Bill’s – 2")).toBe("cafe-bill-s-2");
    expect(slugOf("  !! ")).toBe("");
    const hindi = slugOf("चिल्लाओ");
    expect(hindi).toMatch(/^tool-[a-z0-9]+$/);
    expect(slugOf(" चिल्लाओ ")).toBe(hindi);
    expect(slugOf("चिल्लाना")).not.toBe(hindi);
    expect(slugOf("चिल्लाओ 2")).toMatch(/^2-[a-z0-9]+$/);
    const built = buildCustomPack({ ...draftFromTemplate("text", "js"), name: "चिल्लाओ" });
    expect(built).toMatchObject({ ok: true, id: `tools/custom/${hindi}` });
    expect(nextFreeName("चिल्लाओ", new Set([`tools/custom/${hindi}`]))).toBe("चिल्लाओ 2");
  });

  it("turns on only safe, plain actions of a tool that passed and has not changed since", () => {
    const passed = { verification: { ok: true } };
    const mixed = [
      { name: "read" },
      { name: "secret", sensitive: true },
      { name: "save", risk: "write", effectiveRisk: "write" },
    ];
    expect(planOwnTurnOn(kit({}, mixed))).toBeNull();
    expect(planOwnTurnOn(kit({ ...passed, changedOnDisk: true }, mixed))).toBeNull();
    expect(planOwnTurnOn(kit({ ...passed, origin: "app" }, mixed))).toBeNull();
    const plan = planOwnTurnOn(kit(passed, mixed))!;
    expect(plan.changes).toEqual([{ id: "tools/custom/net#read", enabled: true, explicit: true }]);
    expect(plan.skipped.map((g) => g.action)).toEqual(["secret", "save"]);
  });

  it("says each problem once, a changed file before anything else, and nothing for the wrong platform", () => {
    const changed = kit({ id: "tools/custom/c", changedOnDisk: true, verification: { ok: false } });
    const draft = kit({ id: "tools/custom/d", draft: true });
    const waiting = { bin: "rg", catalogId: "ripgrep", name: "ripgrep" };
    const h = (over = {}) => ({
      ok: false,
      missing: [waiting],
      python: [],
      platformOk: true,
      network: false,
      ...over,
    });
    const items = attentionItems(
      [changed, draft, t],
      {
        [t.id]: h(),
        [draft.id]: h(),
        [changed.id]: h({ platformOk: false }),
      },
      {},
    );
    expect(items.map((i) => i.id)).toEqual([
      "changed:tools/custom/c",
      "draft:tools/custom/d",
      "missing:ripgrep",
    ]);
    expect(items[2]!.text).toBe("2 toolkits need ripgrep");
  });

  it("says in plain words what a tool may do", () => {
    const lines = permissionLines({
      permissions: ["network"],
      actions: [
        { name: "read", risk: "safe" },
        { name: "save", risk: "write" },
        { name: "run", risk: "exec", sensitive: true },
      ],
    });
    expect(lines).toEqual([
      "Reads and answers without asking: read.",
      "Changes files or settings, and asks first: save.",
      "Runs programs or opens connections, and asks first: run.",
      "Can use the network.",
      "Private output, shown only to you: run.",
    ]);
  });
});

describe("writing a tool", () => {
  it("builds every template in both languages, and each JavaScript one answers its own examples", async () => {
    const dir = mkdtempSync(join(tmpdir(), "friday-templates-"));
    try {
      for (const template of TOOL_TEMPLATES) {
        for (const language of ["js", "python"] as const) {
          const draft = draftFromTemplate(template.id, language, { name: "My Tool", summary: "" });
          const built = buildCustomPack(draft);
          expect(built, `${template.id} ${language}`).toMatchObject({ ok: true });
          if (!built.ok) continue;
          expect(built.pack["entry"]).toBe(language === "python" ? "main.py" : "index.cjs");
          if (language === "python") expect(built.pack["risk"]).toBe("exec");
        }
        // The web template needs a network this test does not have.
        if (template.network) continue;
        const file = join(dir, `${template.id}.cjs`);
        writeFileSync(file, template.js);
        const { run } = require_(file) as {
          run: (input: Record<string, unknown>) => Promise<{ ok: boolean; value?: unknown }>;
        };
        for (const a of template.actions) {
          const answer = await run({ ...JSON.parse(a.example), action: a.name });
          expect(answer.ok, `${template.id} ${a.name}`).toBe(true);
          expect(answer.value).toBeTruthy();
        }
        expect((await run({ action: "nope" })).ok).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rates the templates by their code the way main does", () => {
    const { deriveRisk } = require_("../../electron/tool-pack.cjs") as {
      deriveRisk: (code: string, permissions: string[]) => string;
    };
    for (const template of TOOL_TEMPLATES.filter((t) => !t.network))
      expect(deriveRisk(template.js, []), template.id).toBe("safe");
  });

  it("knows a template that was not touched, and keeps a typed name when another one is picked", () => {
    const draft = draftFromTemplate("text", "js", { name: "Titles", summary: "x" });
    expect(isUntouched(draft, "text")).toBe(true);
    expect(isUntouched({ ...draft, code: "x" }, "text")).toBe(false);
    expect(draftFromTemplate("multi", "js", draft).name).toBe("Titles");
  });

  it("reads an installed tool into the form and back without losing or changing a thing", () => {
    const manifest = {
      name: "Shout",
      version: "2.1.0",
      summary: "Upper-cases",
      category: "text",
      permissions: ["files.read"],
      keywords: ["loud"],
      settings: { tone: { type: "text", label: "Tone" } },
      verification: { status: "verified", sha256: "x" },
      source: { type: "git", url: "https://github.com/o/r" },
      actions: {
        shout: {
          summary: "Upper-cases a text",
          risk: "safe",
          default: "off",
          sensitive: true,
          secretParams: ["key"],
          params: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
            additionalProperties: false,
          },
          example: { text: "a" },
        },
      },
    };
    const code = "module.exports.run = async () => ({ ok: true });";
    const draft = draftFromPack({ name: "Shout", manifest, code });
    draft.actions[0]!.name = "yell";
    draft.name = "Yeller";
    const built = buildCustomPack(draft, { id: "tools/text/shout", manifest });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    // A new name never moves the tool to a new id, and a renamed action keeps what the form does not show.
    expect(built.id).toBe("tools/text/shout");
    expect(built.pack).toMatchObject({
      name: "Yeller",
      slug: "shout",
      version: "2.1.0",
      permissions: ["files.read"],
      keywords: ["loud"],
      settings: manifest.settings,
      enabled: false,
      actions: { yell: { sensitive: true, secretParams: ["key"], default: "off" } },
    });
    for (const key of ["verification", "source"]) expect(built.pack).not.toHaveProperty(key);
  });

  it("finds a free name for a copy", () => {
    const taken = new Set(["tools/custom/shout", "tools/custom/shout-2"]);
    expect(nextFreeName("Shout", taken)).toBe("Shout 3");
    expect(nextFreeName("Quiet", taken)).toBe("Quiet");
  });
});

describe("what changed", () => {
  const before = {
    permissions: [],
    actions: { read: { risk: "safe" }, old: { risk: "safe" }, save: { risk: "exec" } },
  };
  const after = {
    permissions: ["network"],
    actions: { read: { risk: "write" }, fresh: { risk: "safe" }, save: { risk: "write" } },
  };

  it("names new and removed actions, raised tiers and new permissions, and never a lowered tier", () => {
    expect(packDiff(before, after)).toEqual({
      addedActions: ["fresh"],
      removedActions: ["old"],
      raisedTiers: [{ action: "read", from: "safe", to: "write" }],
      newPermissions: ["network"],
    });
    const lines = diffLines(packDiff(before, after)).join(" ");
    for (const part of ["network", "read: safe becomes write", "fresh", "Removed actions: old"])
      expect(lines).toContain(part);
    expect(diffLines(packDiff(after, after))).toEqual([]);
    expect(diffLines(undefined)).toEqual([]);
  });

  it("agrees with the comparison main makes", () => {
    const { diffPacks } = require_("../../electron/tool-pack.cjs") as {
      diffPacks: (a: unknown, b: unknown) => Record<string, unknown>;
    };
    const shape = (m: typeof before | typeof after) => ({ schema: 2, name: "x", ...m });
    const main = diffPacks(shape(before), shape(after));
    expect(diffLines(main)).toEqual(diffLines(packDiff(before, after)));
  });

  it("says what a roll back brings back and takes away", () => {
    const t = { actions: [{ name: "a" }, { name: "b" }] } as unknown as ToolkitView;
    expect(rollBackLines(t, { actions: ["a", "c"] })).toEqual(["Comes back: c.", "Goes away: b."]);
    expect(rollBackLines(t, { actions: 3 })).toEqual([]);
  });
});

describe("small rules", () => {
  it("offers Update only when the Install Manager says so and the newest release is known", () => {
    expect(runtimeOutdated("Update available", "2.0")).toBe(true);
    expect(runtimeOutdated("Update available", "—")).toBe(false);
    expect(runtimeOutdated("Up to date", "2.0")).toBe(false);
  });

  it("picks a field per parameter and takes an emptied one out of the JSON", () => {
    expect(argField({ type: "integer" })).toBe("number");
    expect(argField({ type: "boolean" })).toBe("checkbox");
    expect(argField({ type: "string", enum: ["a"] })).toBe("select");
    expect(argField({ type: ["array", "null"] })).toBe("json");
    expect(argField(undefined)).toBe("text");
    expect(JSON.parse(withArg({ a: 1, b: 2 }, "a", ""))).toEqual({ b: 2 });
    expect(JSON.parse(withArg({ a: 1 }, "b", false))).toEqual({ a: 1, b: false });
  });

  it("gives every imported tool a line: tested, failed, without code, or never tested", () => {
    const report = importReport({
      ok: true,
      installed: ["a", "b", "c"],
      drafts: ["c"],
      verification: [{ ok: true, id: "a" }],
    });
    expect(report.tools.map((t) => [t.id, t.ok, t.draft])).toEqual([
      ["a", true, false],
      ["b", false, false],
      ["c", false, true],
    ]);
  });

  it("shows only approvals about tools that still wait", () => {
    const item = (stage: string, evidence: string[], kind = "install") =>
      ({ id: evidence[0], stage, kind, evidence }) as unknown as GovItem;
    const waiting = waitingForTools([
      item("waiting-approval", ["capability:tools/custom/a"]),
      item("waiting-approval", ["forge:tool-forge-1", "tool:x"]),
      item("completed", ["capability:tools/custom/b"]),
      item("waiting-approval", ["capability:skills/a"]),
      item("waiting-approval", ["tool:x"], "model"),
    ]);
    expect(waiting).toHaveLength(2);
  });
});

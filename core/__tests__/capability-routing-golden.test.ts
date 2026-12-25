/**
 * The table of the other five kinds (core/fixtures/capability-routing/): what the owner says about his skills, plugins,
 * agents, workflows and modules in English, Hinglish and Hindi, the command or the item it must become, and everyday
 * talk that must neither manage nor pick anything. The list of items is small and fixed, so the table outlives a change
 * of what ships.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";
import { resolveTool, type ManagedTool } from "../../src/lib/friday/brain/tool-manager";
import { listToolPacks } from "../../src/lib/friday/brain/tool-forge";
import { managedItem } from "../../src/lib/friday/brain/capability-hosts";
import {
  chooseCapability,
  namedItem,
  type ChoosableItem,
} from "../../src/lib/friday/brain/capability-choice";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";

// The catalogues of the electron side are loose JSON here.
type Any = any;
type Row = {
  say: string;
  lang: "en" | "hinglish" | "hi";
  do?: string;
  item?: string;
  pick?: string;
};
type Table = {
  items: { id: string; name: string; phrases: string[]; keywords: string[] }[];
  requests: Row[];
  talk: string[];
};
const KINDS = ["skills", "plugins", "agents", "workflows", "modules"] as const;
const tables = Object.fromEntries(
  KINDS.map((tree) => [
    tree,
    JSON.parse(
      readFileSync(path.join(__dirname, `../fixtures/capability-routing/${tree}.json`), "utf8"),
    ) as Table,
  ]),
) as Record<(typeof KINDS)[number], Table>;
/** Everything FRIDAY has at once: an item is found among all kinds, not only its own. */
const ITEMS = KINDS.flatMap((tree) =>
  tables[tree].items.map((item): ChoosableItem => ({
    tree,
    description: item.name,
    summary: item.name,
    category: "daily",
    enabled: true,
    risk: "safe",
    ...item,
  })),
);
const managed = (tree: string): ManagedTool[] =>
  ITEMS.filter((item) => item.tree === tree).map((item) =>
    managedItem(item as unknown as CapabilityItem),
  );
const tail = (id: string | undefined) => id?.split("/").pop();

describe("beside the shipped catalogue", () => {
  it("another kind never takes a line a toolkit answers, and talk picks none of them", async () => {
    const load = createRequire(import.meta.url);
    const roots = { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null };
    const listed = (load("../../electron/tools.cjs") as Any).list(roots);
    const items = (load("../../electron/capabilities.cjs") as Any).list(roots).items;
    const g = globalThis as { window?: unknown };
    const before = g.window;
    g.window = { friday: { listToolPacks: async () => listed } };
    const folder = path.join(__dirname, "../fixtures/tool-routing");
    const rows = [
      path.join(__dirname, "../fixtures/tool-routing-golden.json"),
      ...readdirSync(folder).map((name) => path.join(folder, name)),
    ].flatMap((file) => {
      const table = JSON.parse(readFileSync(file, "utf8")) as Any;
      return [...table.requests.map((row: Any) => row.say as string), ...(table.talk ?? [])];
    });
    try {
      const tools = await listToolPacks();
      const wrong = rows
        // Every seventh line, over all tables: the whole of them is the tool table's own test.
        .filter((_line, at) => at % 7 === 0)
        .flatMap((line: string) => {
          const best = chooseCapability(line, items, tools)[0];
          return best && !best.named && best.score >= 0.75 && best.tree !== "tools"
            ? [`${line} → ${best.id}`]
            : [];
        });
      expect(wrong).toEqual([]);
    } finally {
      if (before === undefined) delete g.window;
      else g.window = before;
    }
  }, 120_000);
});

describe.each(KINDS)("%s", (tree) => {
  const { requests, talk } = tables[tree];

  it("has at least 60 requests in three scripts and 30 lines of talk", () => {
    expect(requests.length).toBeGreaterThanOrEqual(60);
    expect(talk.length).toBeGreaterThanOrEqual(30);
    expect(new Set(requests.map((row) => row.lang))).toEqual(new Set(["en", "hinglish", "hi"]));
  });

  it("reads every command about them, and finds the item that is named", () => {
    const wrong: string[] = [];
    for (const row of requests.filter((line) => line.do)) {
      const found = parseCapabilityCommand(row.say);
      const command = found?.command as { kind: string; target?: string } | undefined;
      let got = `${found?.tree} ${command?.kind}`;
      let want = `${tree} ${row.do}`;
      if (row.item) {
        const match = resolveTool(command?.target ?? "", managed(tree), true);
        got += ` ${"tool" in match ? tail(match.tool.id) : JSON.stringify(match).slice(0, 60)}`;
        want += ` ${row.item}`;
      }
      if (got !== want) wrong.push(`${row.say} → ${got} (${want})`);
    }
    expect(wrong).toEqual([]);
  });

  it("picks the item that does what is asked, among all kinds", () => {
    const wrong: string[] = [];
    for (const row of requests.filter((line) => line.pick)) {
      const best = chooseCapability(row.say, ITEMS)[0];
      const named = parseCapabilityCommand(row.say)?.command as { target?: string } | undefined;
      const match = named?.target ? resolveTool(named.target, managed(tree), true) : null;
      const got = match && "tool" in match ? match.tool.id : best?.id;
      if (tail(got) !== row.pick || !got?.startsWith(`${tree}/`))
        wrong.push(`${row.say} → ${got} ${best?.score ?? ""}`);
    }
    expect(wrong).toEqual([]);
  });

  it("leaves everyday talk alone", () => {
    const wrong: string[] = [];
    for (const line of talk) {
      const found = parseCapabilityCommand(line);
      const command = found?.command as { kind: string; target?: string; filter?: string };
      // A line that names something that is not hers is handed on by the manager; what must not happen is an answer.
      const mine =
        found &&
        (command.target
          ? "tool" in resolveTool(command.target, managed(found.tree), true)
          : command.kind === "list" && command.filter
            ? managed(found.tree).some((tool) =>
                `${tool.name} ${tool.keywords.join(" ")}`.toLowerCase().includes(command.filter!),
              )
            : true);
      if (mine) wrong.push(`${line} → ${JSON.stringify(found)}`);
      const pick = chooseCapability(line, ITEMS)[0];
      if (pick) wrong.push(`${line} → picks ${pick.id} ${pick.score}`);
      if (namedItem(line, ITEMS)) wrong.push(`${line} → names ${namedItem(line, ITEMS)!.id}`);
    }
    expect(wrong).toEqual([]);
  });
});

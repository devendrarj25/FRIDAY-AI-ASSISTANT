/**
 * An order to switch off, stop or remove one of her parts never runs anything: for every kind, every shipped item, and
 * every way it is named (its id, its old id, its folder name, its name), in English, Hinglish and Hindi.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CAPABILITY_TREES,
  notToRun,
  offOrder,
  refuses,
  treeOf,
  type CapabilityKindTree,
} from "../../src/lib/friday/brain/capability-words";
import { chooseCapability } from "../../src/lib/friday/brain/capability-choice";
import { managedItem } from "../../src/lib/friday/brain/capability-hosts";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";
import { listToolPacks } from "../../src/lib/friday/brain/tool-forge";
import { toolkitTakes } from "../../src/lib/friday/brain/tool-turn";
import {
  managedFrom,
  orderedOff,
  resolveTool,
  type ManagedTool,
  type ToolManagerHost,
} from "../../src/lib/friday/brain/tool-manager";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";

// The catalogues of the electron side are loose JSON here.
type Any = any;
const load = createRequire(import.meta.url);
const g = globalThis as { window?: unknown };
const before = g.window;
let items: CapabilityItem[] = [];
let tools: Awaited<ReturnType<typeof listToolPacks>> = [];
const managed = new Map<CapabilityKindTree, ManagedTool[]>();

beforeAll(async () => {
  const roots = { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null };
  const listed = (load("../../electron/tools.cjs") as Any).list(roots);
  items = (load("../../electron/capabilities.cjs") as Any)
    .list(roots)
    .items.map((item: Any) => ({ ...item, enabled: true }));
  g.window = { friday: { listToolPacks: async () => listed } };
  tools = await listToolPacks();
  for (const tree of CAPABILITY_TREES)
    managed.set(
      tree,
      tree === "tools"
        ? tools.map(managedFrom).map((tool) => ({
            ...tool,
            actions: tool.actions.map((action) => ({ ...action, enabled: true })),
          }))
        : items.filter((item) => item.tree === tree).map(managedItem),
    );
});
afterAll(() => {
  g.window = before;
});

const oldIds = (item: CapabilityItem): string[] =>
  (Array.isArray(item.aliases) ? item.aliases : Object.keys(item.aliases ?? {})).filter(
    (id) => typeof id === "string" && id.startsWith(`${item.tree}/`),
  );
const WORDINGS = [
  ["disable", (x: string) => `turn off ${x}`],
  ["disable", (x: string) => `Please switch ${x} off`],
  ["disable", (x: string) => `disable ${x}`],
  ["stop", (x: string) => `stop ${x}`],
  ["stop", (x: string) => `cancel ${x} now`],
  ["remove", (x: string) => `remove ${x}`],
  ["remove", (x: string) => `delete ${x}`],
  ["disable", (x: string) => `${x} band karo`],
  ["disable", (x: string) => `${x} ko off kar do`],
  ["stop", (x: string) => `${x} rok do`],
  ["remove", (x: string) => `${x} hata do`],
  ["disable", (x: string) => `${x} बंद करो`],
  ["disable", (x: string) => `${x} को बंद कर दो`],
  ["remove", (x: string) => `${x} हटाओ`],
] as const;

/** A host that notes every switch and fails the test when anything is started. */
function watched(tree: CapabilityKindTree, seen: string[]): ToolManagerHost {
  const never = (what: string) => () => {
    throw new Error(`${what} was started`);
  };
  return {
    tree,
    list: async () => managed.get(tree)!,
    halted: () => false,
    setEnabled: async (changes: { id: string; enabled: boolean }[]) => {
      seen.push(...changes.map((row) => `${row.enabled ? "on" : "off"} ${row.id}`));
      return { ok: true, applied: changes.map((row) => row.id) };
    },
    gate: async (title: string) => {
      seen.push(title);
      return { state: "waiting", detail: "" };
    },
    stop: async (tool: ManagedTool | null) => {
      seen.push(`stop ${tool?.id}`);
      return 1;
    },
    runItem: never("an item"),
    run: never("a tool"),
    create: never("the forge"),
  } as unknown as ToolManagerHost;
}

describe("an order to switch off, stop or remove", () => {
  it(
    "is a switch, a stop or a removal for every item by its id, old and new",
    { timeout: 60_000 },
    () => {
      let old = 0;
      for (const item of items)
        for (const id of [item.id, ...oldIds(item)]) {
          if (id !== item.id) old += 1;
          for (const [does, say] of WORDINGS) {
            const line = say(id);
            const found = parseCapabilityCommand(line);
            expect(found?.tree, line).toBe(item.tree);
            // A toolkit is switched off by "hatao": what ships stays in the list.
            expect(
              item.tree === "tools" && does === "remove"
                ? /^(?:remove|disable)$/.test(found!.command.kind)
                : found!.command.kind === does,
              line,
            ).toBe(true);
            const target = "target" in found!.command ? found!.command.target : "";
            const match = resolveTool(target ?? "", managed.get(treeOf(item.id))!, true);
            expect("tool" in match && match.tool.id, line).toBe(item.id);
          }
        }
      // What moved to core/ keeps the id it had in 1.3.5.7.
      expect(old).toBeGreaterThan(80);
    },
  );

  it("starts none of them, however it is named", { timeout: 60_000 }, () => {
    for (const item of items) {
      const names = [item.id, ...oldIds(item), item.id.split("/").pop()!, item.name];
      for (const name of names)
        for (const [, say] of WORDINGS)
          if (item.tree !== "tools" || name.includes(" "))
            expect(notToRun(say(name))(item), say(name)).toBe(true);
    }
  });

  it("is chosen by no router, in any kind", { timeout: 120_000 }, () => {
    for (const item of items)
      for (const name of [item.id, ...oldIds(item).slice(0, 1), item.name])
        for (const say of [WORDINGS[0][1]]) {
          const best = chooseCapability(say(name), items as never, tools).find(
            (hit) => hit.id === item.id,
          );
          if (best)
            expect(best.action, `${say(name)} -> ${best.id}`).toMatch(/^(?:stop|cancel|close|off)/);
        }
  });

  it("nor is what he says not to start", { timeout: 120_000 }, () => {
    const no = [
      (x: string) => `${x} mat chalao`,
      (x: string) => `don't run ${x}`,
      (x: string) => `${x} मत चलाओ`,
      (x: string) => `${x} band mat karo`,
      (x: string) => `stop running ${x}`,
    ];
    for (const item of items) {
      for (const say of no) expect(notToRun(say(item.name))(item), say(item.name)).toBe(true);
      const line = no[0]!(item.name);
      expect(
        chooseCapability(line, items as never, tools).map((hit) => hit.id),
        line,
      ).not.toContain(item.id);
      for (const say of no) {
        const said = say(`${item.name} ${item.tree.slice(0, -1)}`);
        expect(parseCapabilityCommand(said)?.command.kind, said).not.toBe("run");
      }
    }
    // Only what is named so: the other part of the line is an order.
    const line = "Ye mat chalao, Focus block chalao";
    expect(notToRun(line)({ id: "workflows/core/focus-block", name: "Focus block" })).toBe(false);
    expect(refuses("run the weather tool, don't use Focus block", "weather")).toBe(false);
  });

  it("and a question about her own update or folder is no order to a toolkit", async () => {
    for (const line of ["update me kya badla", "mera folder saaf karo", "अपडेट में क्या बदला"])
      expect(await toolkitTakes(line, true), line).toBe(false);
  });

  it("switches exactly the one that is named, and runs nothing", { timeout: 60_000 }, async () => {
    for (const item of items) {
      const slug = item.id.split("/").pop()!;
      for (const name of [item.id, slug, item.name]) {
        const seen: string[] = [];
        const out = await orderedOff(
          `turn off ${name}`,
          {},
          async () => ({ items }),
          (tree) => watched(tree, seen),
        );
        const same = items.filter(
          (one) => one.id.split("/").pop() === slug || one.name === item.name,
        );
        if (out?.ok) expect(seen, name).toContain(`off ${item.id}`);
        // An everyday word of one word, or a name two parts have: asked, or left to the talk, with nothing changed.
        else {
          expect(seen, name).toEqual([]);
          expect(same.length > 1 || (item.tree === "tools" && !/\s|\//.test(name)), name).toBe(
            true,
          );
        }
      }
    }
  });

  it("asks which one when two parts have the name", async () => {
    const seen: string[] = [];
    const [a, b] = [
      items.find((item) => item.tree === "skills")!,
      items.find((item) => item.tree === "agents")!,
    ];
    const out = await orderedOff(
      "stop same thing",
      {},
      async () => ({
        items: [
          { ...a, name: "Same thing" },
          { ...b, name: "Same thing" },
        ],
      }),
      (tree) => watched(tree, seen),
    );
    expect(out).toMatchObject({ ok: false });
    expect(out!.chips!.map((chip) => chip.prompt)).toEqual([`stop ${a.id}`, `stop ${b.id}`]);
    expect(seen).toEqual([]);
  });

  it("leaves other lines alone", async () => {
    for (const line of [
      "why is workflows/core/weekly-meal-plan off",
      "don't turn off Focus block",
      "Focus block band mat karo",
      "how do I turn off Focus block",
      "run workflows/core/focus-block",
      "remove the red eyes from the photo and save it\nthen turn off Focus block",
    ])
      expect(offOrder(line), line).toBeNull();
    for (const line of [
      "turn off the wifi",
      "remove duplicates from list.csv",
      "stop the radio",
      "delete notes.txt",
      "chrome band karo",
      "cancel my 5 pm reminder",
      "remove old rows in sales.csv",
      "delete workflows/core/x.txt",
      "delete files",
    ])
      expect(
        await orderedOff(
          line,
          {},
          async () => ({ items }),
          () => watched("tools", []),
        ),
        line,
      ).toBeNull();
    expect(parseCapabilityCommand("delete workflows/core/x.txt")).toBeNull();
    // A question by id is a question.
    expect(parseCapabilityCommand("what does workflows/core/focus-block do")).toMatchObject({
      tree: "workflows",
      command: { kind: "describe", target: "workflows/core/focus-block" },
    });
    expect(parseCapabilityCommand("run workflows/core/focus-block")).toMatchObject({
      command: { kind: "run", target: "workflows/core/focus-block" },
    });
  });
});

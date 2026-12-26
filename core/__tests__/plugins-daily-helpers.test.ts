/**
 * What every built-in daily helper must be: a complete folder that passes the host's own check, asks for no more than it
 * needs, is on by itself only when it shows nothing private, answers in words whatever it is given, gives its data out
 * and clears it, runs in the closed process of the host, and is found by the sentences the owner says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chooseCapability } from "../../src/lib/friday/brain/capability-choice";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";
import { routablePacks } from "../../src/lib/friday/brain/tool-router";
import { pluginBench } from "./helpers/plugin-bench";

type Any = any;
const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const plugins = require_(path.join(ROOT, "electron/plugins.cjs")) as Any;
const capabilities = require_(path.join(ROOT, "electron/capabilities.cjs")) as Any;
const engines = require_(path.join(ROOT, "electron/sandbox-engines.cjs")) as Any;
const permissions = require_(path.join(ROOT, "electron/plugin-permissions.cjs")) as Any;

/** The helpers of this file and whether each is on in a new FRIDAY. */
const HELPERS: Record<string, boolean> = {
  "friday-insight": true,
  "day-brief": true,
  "battery-heat-guard": true,
  "bill-radar": true,
  "break-coach": true,
  "folder-watch": true,
  "focus-guard": false,
  "clipboard-brain": false,
  "smart-paste": false,
  "meeting-mate": false,
  "download-sorter": false,
  "expense-catcher": false,
  "reading-queue": false,
  "habit-coach": false,
  "screen-time-ledger": false,
};
const SLUGS = Object.keys(HELPERS);
const dirOf = (slug: string) => path.join(ROOT, "plugins", "installed", slug);
const manifestOf = (slug: string) =>
  JSON.parse(fs.readFileSync(path.join(dirOf(slug), "plugin.json"), "utf8")) as Any;
const HINDI = /[\u0900-\u097f]/;

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-helpers-"));
  plugins.resetRuntime();
  // A container engine on the machine that runs the tests is another subject.
  vi.spyOn(engines, "ensureSelected").mockResolvedValue({ id: "process", isolated: false });
});
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.each(SLUGS)("%s", (slug) => {
  const manifest = manifestOf(slug);
  const doors = [...manifest.tools, ...manifest.commands] as Any[];

  it("says what it is, asks for what it uses, and offers typed tools with sentences in three scripts", () => {
    expect(manifest).toMatchObject({
      id: slug,
      api: 2,
      entry: "index.cjs",
      enabled: HELPERS[slug],
    });
    expect(manifest.summary.length).toBeLessThanOrEqual(140);
    const code = fs.readFileSync(path.join(dirOf(slug), "index.cjs"), "utf8");
    // No permission without a use, and no use without its permission.
    const used: Record<string, boolean> = {
      notify: /friday\.notify\(/.test(code),
      tools: /ask\(ctx, /.test(code),
      desk: /friday\.desk\./.test(code),
      "fs.read": /ctx\.workspace\.|oldJson|wasOff/.test(code),
    };
    for (const [name, uses] of Object.entries(used))
      expect(manifest.permissions.includes(name), `${name} ${uses}`).toBe(uses);
    for (const hook of manifest.hooks.map((one: Any) => one.hook ?? one))
      expect(code, hook).toContain(`"${hook}"`);
    for (const id of manifest.uses ?? []) expect(code, id).toContain(id);
    // On by itself only when it shows nothing of the owner's to anybody.
    if (manifest.enabled) expect(permissions.wantsYes(manifest.permissions)).toBe(false);
    for (const door of doors) {
      expect(door.name).toMatch(/^[a-z][a-z0-9_]+$/);
      expect(door.params).toMatchObject({ type: "object", additionalProperties: false });
      for (const field of Object.values(door.params.properties) as Any[])
        expect(field.description?.length, door.name).toBeGreaterThan(5);
      if (door.risk === "write") expect(door.approvalPrompt, door.name).toBeTruthy();
    }
    for (const tool of manifest.tools as Any[]) {
      expect(tool.phrases?.length, tool.name).toBeGreaterThanOrEqual(3);
      expect(
        tool.phrases.some((one: string) => HINDI.test(one)),
        tool.name,
      ).toBe(true);
    }
    expect(doors.map((door) => door.name)).toEqual(
      expect.arrayContaining(["export_data", "clear_data"]),
    );
  });

  it("passes the check of the host with the real catalogue", async () => {
    const catalog = capabilities.list({ appRoot: ROOT, workspaceRoot: root }).items;
    const id = `plugins/installed/${slug}`;
    const done = await plugins.checkPack({ dir: dirOf(slug) }, { root, id, catalog });
    expect(done.checks.filter((one: Any) => !one.ok)).toEqual([]);
    expect(done.checks.length).toBeGreaterThanOrEqual(doors.length + manifest.hooks.length);
  }, 60_000);

  it("answers in words without any tool, refuses wrong input, gives its data out and clears it", async () => {
    const bench = pluginBench(slug, new Date("2026-03-04T10:00:00"));
    try {
      expect(bench.doors.sort()).toEqual(doors.map((door) => door.name).sort());
      for (const door of doors.filter((one) => one.name !== "clear_data")) {
        const answer = await bench.call(door.name, door.example ?? {});
        expect(typeof answer.ok, door.name).toBe("boolean");
        const words = answer.ok ? answer.answer : answer.error;
        expect(typeof words, `${door.name}: ${JSON.stringify(answer)}`).toBe("string");
        expect(words, door.name).toMatch(/[\p{L}\p{N}]/u);
        expect(words, door.name).not.toMatch(/undefined|NaN|\[object|null/);
        for (const [key, field] of Object.entries(door.params.properties) as [string, Any][]) {
          const wrong = field.type === "string" ? { a: 1 } : "some words";
          const refused = await bench.call(door.name, { ...door.example, [key]: wrong });
          expect(refused, `${door.name} ${key}`).toMatchObject({ ok: false, invalid: true });
        }
        expect(await bench.call(door.name, { nonsense: 1 })).toMatchObject({ invalid: true });
      }
      const saved = await bench.call("export_data");
      const file = JSON.parse(fs.readFileSync(path.join(bench.root, saved.file), "utf8"));
      expect(file.plugin).toBe(manifest.name);
      expect(file.data).toBeTypeOf("object");
      expect((await bench.call("clear_data")).ok).toBe(true);
      expect(bench.card()).toBeNull();
      const state = JSON.parse(
        fs.readFileSync(path.join(bench.root, "plugins", "data", slug, "state.json"), "utf8"),
      );
      const lists = Object.values(state).filter((value) => Array.isArray(value));
      expect(lists.every((value) => (value as Any[]).length === 0)).toBe(true);
      // A file that was damaged from outside is a fresh start, not a crash.
      fs.writeFileSync(path.join(bench.root, "plugins", "data", slug, "state.json"), '{"days":');
      for (const hook of manifest.hooks.map((one: Any) => one.hook ?? one))
        expect(await bench.emit(hook, {}), hook).toMatchObject({ ok: true });
    } finally {
      bench.end();
    }
  });

  it("works in the closed process of the host, with the tools under the gate", async () => {
    const calls: Any[] = [];
    const services = {
      log: () => {},
      emit: () => {},
      on: () => () => {},
      kernel: async () => ({}),
      workspaceRoot: () => root,
      isHalted: () => false,
      senseOn: () => true,
      recordRun: () => {},
      broker: {
        notify: () => true,
        desk: async () => ({ ok: true, tasks: [] }),
        kernel: async () => ({}),
        runTool: async (id: string, _args: Any, how: Any) => {
          calls.push({ id, ...how });
          return { ok: false, offline: true, error: "No answer." };
        },
      },
    };
    const roots = { appRoot: ROOT, workspaceRoot: root };
    const id = `plugins/installed/${slug}`;
    expect(plugins.setEnabled(roots, id, true).ok).toBe(true);
    expect(plugins.setGrant(roots, id, true).ok).toBe(true);
    for (const hook of manifest.hooks.map((one: Any) => one.hook ?? one)) {
      const sample = manifest.samples?.[hook] ?? { at: Date.now(), name: "a.pdf", path: "a.pdf" };
      const done = await plugins.dispatch(roots, hook, sample, { pluginId: id, services });
      expect(done.fired, hook).toMatchObject([{ ok: true, id }]);
    }
    const tool = manifest.tools[0];
    const run = await plugins.invokeTool(roots, `${id}#${tool.name}`, tool.example, services);
    expect(typeof run.ok).toBe("boolean");
    expect(run.error ?? "", tool.name).not.toMatch(/is not a function|undefined|Cannot read/);
    expect(calls.every((call) => (manifest.uses ?? []).includes(call.id))).toBe(true);
    // The app folder is never written to.
    expect(fs.readdirSync(dirOf(slug)).sort()).toEqual(["index.cjs", "kit.cjs", "plugin.json"]);
  }, 60_000);
});

describe("together", () => {
  it("carry the same helper file, byte for byte", () => {
    const copies = new Set(
      SLUGS.map((slug) => fs.readFileSync(path.join(dirOf(slug), "kit.cjs"), "utf8")),
    );
    expect(copies.size).toBe(1);
  });

  it("read the owner's days in three scripts, forward and back", () => {
    const { readDay, readClock } = require_(path.join(dirOf("bill-radar"), "kit.cjs")) as Any;
    const now = new Date(2026, 11, 25, 12).getTime(); // a Friday
    const rows: [string, string, string][] = [
      ["today", "2026-12-25", "2026-12-25"],
      ["kal", "2026-12-26", "2026-12-24"],
      ["परसों", "2026-12-27", "2026-12-23"],
      ["5 jan", "2027-01-05", "2026-01-05"],
      ["Jan 5, 2027", "2027-01-05", "2027-01-05"],
      ["5/1/27", "2027-01-05", "2027-01-05"],
      ["2 tarikh", "2027-01-02", "2026-12-02"],
      ["31st", "2026-12-31", "2026-10-31"],
      ["monday", "2026-12-28", "2026-12-21"],
      ["सोमवार", "2026-12-28", "2026-12-21"],
      ["29 feb", "", ""],
      ["31/2/2027", "", ""],
      ["blue", "", ""],
    ];
    for (const [said, next, last] of rows) {
      expect(readDay(said, now), said).toBe(next);
      expect(readDay(said, now, { past: true }), `${said} past`).toBe(last);
    }
    expect(["8", "7:30 pm", "12 am", "23:59", "25:00", "x"].map(readClock)).toEqual([
      "08:00",
      "19:30",
      "00:00",
      "23:59",
      "",
      "",
    ]);
  });

  it("are found by their own sentences beside every other tool, and leave talk alone", async () => {
    const roots = { appRoot: ROOT, workspaceRoot: null };
    const tools = (require_(path.join(ROOT, "electron/tools.cjs")) as Any).list(roots);
    const items = capabilities
      .list(roots)
      .items.map((item: Any) =>
        SLUGS.includes(item.id.split("/").pop()) ? { ...item, enabled: true } : item,
      );
    const offered = plugins.toolCatalog(roots).map((pack: Any) =>
      SLUGS.includes(pack.id.split("/").pop())
        ? {
            ...pack,
            enabled: true,
            actions: pack.actions.map((one: Any) => ({ ...one, enabled: true })),
          }
        : pack,
    );
    vi.stubGlobal("window", {
      friday: { listToolPacks: async () => tools, pluginTools: async () => offered },
    });
    const words: Record<string, string> = {
      minutes: "20",
      goal: "the thesis",
      name: "electricity",
      due: "5 Jan",
      to: "English",
      query: "solar",
      id: "3",
      text: "Rs 450 debited",
      about: "Sharma",
      words: "invoice",
      into: "Bills",
      path: "bills/dec.pdf",
      link: "https://example.com/a",
      amount: "500",
    };
    try {
      const packs = await routablePacks();
      const wrong: string[] = [];
      for (const slug of SLUGS)
        for (const tool of manifestOf(slug).tools as Any[])
          for (const phrase of tool.phrases as string[]) {
            const line = phrase.replace(/\{(\w+)\}/g, (_, key) => words[key] ?? key);
            const command = parseCapabilityCommand(line);
            const best = chooseCapability(line, items, packs)[0];
            const got = command ? `command ${command.command.kind}` : `${best?.id}#${best?.action}`;
            if (got !== `plugins/installed/${slug}#${tool.name}` || (best?.score ?? 0) < 0.75)
              wrong.push(`${line} → ${got} ${best?.score} (${slug}#${tool.name})`);
          }
      expect(wrong).toEqual([]);
      const talk = [
        "I had a long meeting and now I need coffee",
        "my battery of tests failed again lol",
        "kal bahut kaam tha yaar",
        "he paid the price for that",
        "reading is fun",
        "आज मौसम अच्छा है",
        "I am focused on my career",
        "what is a habit loop in psychology",
        "tell me a story about a clipboard",
        "break the news gently",
      ];
      expect(
        talk.flatMap((line) => {
          const best = chooseCapability(line, items, packs)[0];
          return best && best.score >= 0.75 && SLUGS.includes(best.id.split("/").pop()!)
            ? [`${line} → ${best.id}#${best.action}`]
            : [];
        }),
      ).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 180_000);
});

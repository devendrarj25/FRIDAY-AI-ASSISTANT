/**
 * The routing table of the shipped toolkits: what the owner says in English, Hinglish and Hindi, the action FRIDAY
 * must pick for it and the arguments she must read, and everyday talk that must pick nothing. The table is
 * core/fixtures/tool-routing-golden.json with every file of core/fixtures/tool-routing/; the catalogue is the real one, read the way the desktop reads it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listToolPacks, type ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";
import {
  argsFor,
  chooseActions,
  proposeAction,
  rankActions,
  resetToolIndex,
  type ActionEntry,
} from "../../src/lib/friday/brain/tool-router";

type Row = {
  say: string;
  lang: "en" | "hinglish" | "hi";
  pick: string | string[];
  args?: Record<string, unknown>;
  missing?: boolean;
};
type Table = { requests: Row[]; talk: string[] };
const FIXTURES = path.join(__dirname, "../fixtures");
const FOLDER = path.join(FIXTURES, "tool-routing");
const files = [
  path.join(FIXTURES, "tool-routing-golden.json"),
  ...(existsSync(FOLDER)
    ? readdirSync(FOLDER)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => path.join(FOLDER, name))
    : []),
];
const tables = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as Table);
const golden: Table = {
  requests: tables.flatMap((table) => table.requests),
  talk: tables.flatMap((table) => table.talk ?? []),
};

const idOf = (entry: ActionEntry | undefined | null) =>
  entry ? `${entry.tool.id}#${entry.action?.name}` : "";
const picksOf = (row: Row) => (Array.isArray(row.pick) ? row.pick : [row.pick]);

let packs: ToolPackManifest[] = [];
const g = globalThis as unknown as { window?: unknown };
const before = g.window;

beforeAll(async () => {
  const runtime = createRequire(import.meta.url)("../../electron/tools.cjs") as {
    list: (roots: { appRoot: string; workspaceRoot: null }) => { tools: unknown[] };
  };
  const listed = runtime.list({ appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null });
  g.window = { friday: { listToolPacks: async () => listed } };
  packs = await listToolPacks();
  resetToolIndex();
}, 60_000);

afterAll(() => {
  if (before === undefined) delete g.window;
  else g.window = before;
});

describe("the routing table", () => {
  it("covers every shipped toolkit in English, Hinglish and Hindi", () => {
    const spoken = new Map<string, Set<string>>();
    const count = new Map<string, number>();
    for (const row of golden.requests) {
      const id = picksOf(row)[0]!.split("#")[0]!;
      spoken.set(id, (spoken.get(id) ?? new Set()).add(row.lang));
      count.set(id, (count.get(id) ?? 0) + 1);
    }
    const named = packs.filter((pack) => count.has(pack.id));
    // Every toolkit FRIDAY ships is in a table, so a new one cannot come in unheard.
    expect(packs.filter((pack) => !count.has(pack.id)).map((pack) => pack.id)).toEqual([]);
    expect(named.length).toBeGreaterThanOrEqual(75);
    for (const pack of named) {
      expect(count.get(pack.id), pack.id).toBeGreaterThanOrEqual(3);
      expect([...spoken.get(pack.id)!].sort(), pack.id).toEqual(["en", "hi", "hinglish"]);
    }
    expect(golden.talk.length).toBeGreaterThanOrEqual(60);
    expect(new Set(golden.requests.map((row) => row.say)).size).toBe(golden.requests.length);
  });

  it("picks the action the owner means, with its arguments", { timeout: 60_000 }, () => {
    const wrong: string[] = [];
    for (const row of golden.requests) {
      const wanted = picksOf(row);
      const [top] = rankActions(row.say, packs);
      const fail = (why: string) => wrong.push(`${row.say} → ${why} (want ${wanted.join(" or ")})`);
      if (!top?.action || !wanted.includes(idOf(top))) {
        fail(idOf(top) || "nothing");
        continue;
      }
      const safe = top.action.risk === "safe" && top.action.effectiveRisk === "safe";
      const [run] = chooseActions(row.say, packs);
      const order = proposeAction(row.say, packs);
      if (top.action.sensitive) {
        // A sensitive action is known, and never started or replaced by a look-alike.
        if (run || order) fail(`started ${idOf(run ?? order?.entry)}`);
        continue;
      }
      if (safe && (idOf(run) !== idOf(top) || order)) fail(`safe pick ${idOf(run)}`);
      if (!safe && (idOf(order?.entry) !== idOf(top) || run)) fail(`order ${idOf(order?.entry)}`);
      const check = argsFor(top, row.say);
      const gaps = safe ? [...check.missing, ...check.errors] : (order?.missing ?? []);
      if (Boolean(row.missing) !== gaps.length > 0) fail(`missing ${gaps.join(", ") || "nothing"}`);
      for (const [name, value] of Object.entries(row.args ?? {})) {
        const got = check.args[name];
        const ok =
          value === "@moment"
            ? typeof got === "string" && Date.parse(got) > Date.now()
            : JSON.stringify(got) === JSON.stringify(value);
        if (!ok) fail(`${name} = ${JSON.stringify(got)}, not ${JSON.stringify(value)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("leaves everyday talk alone: no safe action runs and nothing is ordered", () => {
    const wrong = golden.talk.flatMap((line) => {
      const got = idOf(chooseActions(line, packs)[0]) || idOf(proposeAction(line, packs)?.entry);
      return got ? [`${line} → ${got}`] : [];
    });
    expect(wrong).toEqual([]);
  });
});

describe("the example phrases of the shipped toolkits", () => {
  const hindi =
    /(?:^|\s)(?:ka|ki|ke|ko|mein|se|par|kya|hai|hain|karo|kar do|dikhao|batao|banao|badlo|lagao|hatao|kholo|likho|chalao|samjhao|rakha|yaad|kab|kaun|wale|mausam|jao|lao|nikalo|padho|dhundo|dhoondo|chipkao|bharo|text do|bana do|rok do)(?=\s|$)|[\u0900-\u097F]/;

  it("are at least two for every action, one in English and one in Hinglish or Hindi, with real slots", () => {
    const wrong: string[] = [];
    let actions = 0;
    for (const pack of packs) {
      for (const action of pack.actions ?? []) {
        actions += 1;
        const id = `${pack.id}#${action.name}`;
        const phrases = (action as { phrases?: string[] }).phrases ?? [];
        if (phrases.length < 2) wrong.push(`${id} has ${phrases.length} phrase(s)`);
        if (!phrases.some((phrase) => hindi.test(phrase))) wrong.push(`${id} has none in Hinglish`);
        if (phrases.every((phrase) => hindi.test(phrase))) wrong.push(`${id} has none in English`);
        const params = Object.keys(action.params?.properties ?? {});
        for (const phrase of phrases)
          for (const [, slot] of phrase.matchAll(/\{(\w+)\}/g))
            if (!params.includes(slot!)) wrong.push(`${id}: "${phrase}" names no param ${slot}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(actions).toBeGreaterThanOrEqual(477);
  });

  it("every action that opens an address needs the network, so an offline PC gets a plain answer", () => {
    const wants = {
      "tools/browser/web": [
        "search",
        "research",
        "extract_text",
        "extract_links",
        "preview",
        "download",
      ],
      "tools/browser/browser-pilot": ["open", "live_open", "screenshot", "interact"],
      "tools/network/network-doctor": ["tls", "http_head"],
    };
    for (const [id, names] of Object.entries(wants)) {
      const actions = packs.find((pack) => pack.id === id)!.actions!;
      for (const name of names)
        expect(
          (actions.find((action) => action.name === name) as { network?: boolean }).network,
          `${id}#${name}`,
        ).toBe(true);
    }
    const offline = packs
      .find((pack) => pack.id === "tools/network/network-doctor")!
      .actions!.find((action) => action.name === "diagnostics") as { network?: boolean };
    expect(offline.network ?? false).toBe(false);
  });
});

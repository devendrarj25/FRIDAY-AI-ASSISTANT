/**
 * What an agent says and takes back without a model: its report names what was found, a folder ends before the age that
 * follows it, an old name says what the work is, and a folder that was sorted goes back with one undo.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { summaryOf } from "../../src/lib/friday/self/agent-run";
import { undoRun } from "../../src/lib/friday/self/agent-task";
import { readRequest } from "../../src/lib/friday/self/agent-words";
import { packsForTree } from "../../src/lib/friday/marketplace";
import { createRequire } from "node:module";
import { chooseCapability, type ChoosableItem } from "../../src/lib/friday/brain/capability-choice";
import { listToolPacks } from "../../src/lib/friday/brain/tool-forge";
import { openAgentBench, type AgentBench } from "./helpers/agent-bench";

const ROOT = path.resolve(__dirname, "../..");
const capabilities = createRequire(import.meta.url)("../../electron/capabilities.cjs") as {
  list: (roots: object) => { items: (ChoosableItem & { phrases: string[] })[] };
};

let bench: AgentBench;
beforeEach(() => void (bench = openAgentBench(new Date(2027, 0, 15, 10, 2).getTime())));
afterEach(() => bench.close());

describe("the report", () => {
  it.each([
    [{ ok: true, skill: "GST", answer: { ok: true, answer: "Total 11,800" } }, "Total 11,800"],
    [
      {
        count: 7,
        files: ["a", "b", "c", "d", "e", "f", "g"].map((name) => ({ name: `${name}.pdf` })),
      },
      "count: 7, files: a.pdf, b.pdf, c.pdf, d.pdf, e.pdf and 2 more",
    ],
    [{ ok: true, table: [{ key: "Pune", value: 150 }] }, "table: Pune 150"],
    [
      { count: 1, files: [{ name: "x.pdf" }], note: "Two folders were not read." },
      /x\.pdf.*Two folders/,
    ],
    [
      { kind: "instructions", name: "RTI writer", instructions: "Name the office." },
      /^RTI writer: Name/,
    ],
    [{ ok: true, count: 0, items: [], now: 1 }, "count: 0, items: 0"],
  ])("%j", (value, line) => {
    if (typeof line === "string") expect(summaryOf(value)).toBe(line);
    else expect(summaryOf(value)).toMatch(line);
  });
});

describe("the words", () => {
  it.each([
    ["tenders in D:\\Work older than 30 days", { folder: "D:\\Work", olderThanDays: 30 }],
    ["files in D:\\Work bigger than 200 mb", { folder: "D:\\Work", minMb: 200 }],
    ["analyse D:\\Work 2026\\sales.csv", { folder: "D:\\Work 2026\\sales.csv" }],
  ])("%s", (said, input) => expect(readRequest(said, ["X"]).input).toEqual(input));

  it("an old id or name is the request when nothing else was said", async () => {
    const byId = await bench.run("agents/system/log-doctor", "");
    expect(byId).toMatchObject({ agentId: "agents/system/pc-mechanic", goal: "log doctor" });
    const named = await bench.run("pc-mechanic", "run the disk space watcher agent");
    expect(named.goal).toBe("disk space watcher");
    const own = await bench.run("chief-of-staff", "run the chief of staff agent");
    expect(own.goal).toBe("");
  });
});

it("a folder that was sorted goes back with one undo, and only once", async () => {
  for (const name of ["a.pdf", "photo.jpg", "song.mp3"]) bench.file(`In/${name}`, name);
  const folder = path.join(bench.root, "In");
  const run = await bench.run("file-librarian", `organise ${folder}`, "act");
  expect(run.undo).toMatchObject({ count: 3 });
  expect(fs.existsSync(path.join(folder, "a.pdf"))).toBe(false);
  expect(await bench.undo(run.undo!.id)).toMatchObject({ ok: true, restored: 3 });
  for (const name of ["a.pdf", "photo.jpg", "song.mp3"])
    expect(fs.readFileSync(path.join(folder, name), "utf8")).toBe(name);
  expect(await bench.undo(run.undo!.id)).toMatchObject({ ok: false });
  expect(await undoRun("none")).toMatchObject({ ok: false });
});

it("cleaned names and changed code go back too, but never over what was written since", async () => {
  bench.file("Scans/Bill%20June%20(1).pdf", "bill");
  const scans = path.join(bench.root, "Scans");
  const names = await bench.run("file-librarian", `clean names in ${scans}`, "act");
  expect(names.undo).toMatchObject({ count: 1 });
  expect(fs.readdirSync(scans)).not.toContain("Bill%20June%20(1).pdf");
  expect(await bench.undo(names.undo!.id)).toMatchObject({ ok: true, restored: 1 });
  expect(fs.readdirSync(scans)).toEqual(["Bill%20June%20(1).pdf"]);

  const first = bench.file("shop/a.js", "total = a - b;\r\n");
  const second = bench.file("shop/b.js", "rest = a - b;\n");
  const change = async () =>
    (
      await bench.tool("tools/filesystem/code-search#replace", {
        pattern: "a - b",
        replacement: "a + b",
        path: path.join(bench.root, "shop"),
      })
    )["value"] as { undo: { id: string; count: number } };
  const once = await change();
  expect(once.undo.count).toBe(2);
  expect(fs.readFileSync(first, "utf8")).toBe("total = a + b;\r\n");
  expect(await bench.undo(once.undo.id)).toMatchObject({ ok: true, restored: 2 });
  expect(fs.readFileSync(first, "utf8")).toBe("total = a - b;\r\n");
  const twice = await change();
  fs.appendFileSync(second, "// mine\n");
  const back = await bench.undo(twice.undo.id);
  expect(back).toMatchObject({ ok: false, restored: 1 });
  expect(fs.readFileSync(first, "utf8")).toBe("total = a - b;\r\n");
  expect(fs.readFileSync(second, "utf8")).toBe("rest = a + b;\n// mine\n");
});

it("every phrase of every agent finds that agent beside all that ships", async () => {
  const items = capabilities.list({ appRoot: ROOT, workspaceRoot: null }).items;
  const tools = await listToolPacks();
  const said: Record<string, string> = {
    chore: "my invoice reminders",
    file: "D:\\Work\\a.csv",
    folder: "Papers",
    job: "rename one photo",
    matter: "passport renewal",
    topic: "fly ash bricks",
    bug: "the total is wrong",
    work: "a 100 sqft wall",
    role: "site engineer",
    place: "Udaipur",
    from: "Jaipur",
    to: "Udaipur",
  };
  // The file agents ship off: they are found as soon as the owner switches them on.
  const wrong = items
    .filter((item) => item.tree === "agents" && !item.id.endsWith("/checker"))
    .flatMap((item) => {
      const beside = item.enabled
        ? items
        : items.map((row) => (row === item ? { ...row, enabled: true } : row));
      return item.phrases.flatMap((phrase) => {
        const line = phrase.replace(/\{(\w+)\}/g, (_all, slot: string) => said[slot] ?? slot);
        const best = chooseCapability(line, beside, tools)[0];
        return best?.id === item.id ? [] : [`${item.id}: ${line} → ${best?.id}`];
      });
    });
  expect(wrong).toEqual([]);
}, 120_000);

it("a market entry that a shipped agent does already opens that agent", () => {
  const packs = packsForTree("agents");
  expect(packs.find((pack) => pack.slug === "research-agent")).toMatchObject({
    builtin: "agents/system/researcher",
  });
  expect(packs.filter((pack) => pack.builtin)).toHaveLength(9);
});

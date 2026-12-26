/**
 * The desk toolkits: Tasks & Day Planner, Snippets & Quick Links, Money Desk, Contacts & Messages and Study Cards. They
 * run on the real desk service (the To-do panel's tasks and the owner's books) with a fixed clock and a throwaway
 * workspace; the clipboard, the shell and the model are fakes. Names, numbers and statements are invented.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createDeskServices } from "../../src/lib/friday/desk-services";
import { hisab } from "../../src/lib/friday/hisab-kitab";
import { personalDesk } from "../../src/lib/friday/personal-desk";
import { schemaProblems, validateArgs } from "./helpers/toolkit-catalog";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
type Json = Record<string, any>;
type Tool = { actions: string[]; run: (input: Json, ctx?: Json) => Promise<Json> };
const IDS = [
  "productivity/task-planner",
  "productivity/snippets",
  "productivity/money-desk",
  "productivity/contacts",
  "knowledge/study-cards",
];
const tool = (id: string) => require_(path.join(ROOT, "tools", id, "index.cjs")) as Tool;
const manifest = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "tools", id, "tool.json"), "utf8")) as Json;
const lib = (rel: string) => require_(path.join(ROOT, "tools", rel)) as Json;
const xlsx = require_("../../electron/xlsx-book.cjs") as Json;
const tools = require_("../../electron/tools.cjs") as Json;
const model = require_("../../electron/tool-model-bridge.cjs") as Json;

/** Friday 15 January 2027, 10:02 local time. */
let clock = new Date(2027, 0, 15, 10, 2).getTime();
const NOW = clock;
const DAY = 86_400_000;
const services = createDeskServices({ now: () => clock });
const service = (name: string) => {
  const out: Json = {};
  for (const op of services.ops[name]!) {
    const [group, method] = op.includes(".") ? op.split(".") : ["", op];
    const at = group ? (out[group] ??= {}) : out;
    at[method!] = (...args: unknown[]) => services.handle(name, op, args);
  }
  return out;
};

let root = "";
const temps: string[] = [];
let board = "";
let opened: string[] = [];
let chat: (args: Json) => Json = () => ({ ok: false, error: "No model is ready." });
let asked: Json[] = [];
let level = "public";
const deps = () => ({
  now: () => clock,
  tasks: service("tasks"),
  ledger: service("ledger"),
  random: () => 0.42,
  uuid: () => "id-1",
  clipboard: { readText: () => board, writeText: (text: string) => void (board = text) },
  shell: {
    openExternal: async (url: string) => void opened.push(url),
    openPath: async (file: string) => (opened.push(file), ""),
  },
  openExternal: async (url: string) => void opened.push(url),
  kernelMethod: async (name: string, args: Json) => {
    asked.push({ name, ...args });
    if (name === "privacy.classify") return { level };
    if (name === "chat.complete") return chat(args);
    return { results: [] };
  },
});
const call = (id: string, action: string, input: Json = {}, extra: Json = {}) =>
  tool(id).run({ action, ...input, root }, { deps: { ...deps(), ...extra } });
const file = (name: string, body: string | Buffer) => {
  const at = path.join(root, name);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, body);
  return name;
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-desk-")));
  temps.push(root);
  clock = NOW;
  board = "";
  opened = [];
  asked = [];
  level = "public";
  chat = () => ({ ok: false, error: "No model is ready." });
  personalDesk.reset();
  hisab.reset();
});
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

describe("what the to-do list gained", () => {
  const PLAN = "productivity/task-planner";
  const task = (title: string) =>
    personalDesk.getSnapshot().tasks.find((one) => one.title === title)!;

  it("a line keeps its repeat, project and person, and finishing opens the next one", async () => {
    const made = await call(PLAN, "add_task", {
      text: "har somvar subah 8 baje report bhejna +Office @Ravi",
    });
    expect(made).toMatchObject({ ok: true });
    expect(made["answer"]).toMatch(/every Monday/);
    expect(task("report bhejna")).toMatchObject({
      project: "Office",
      waitingOn: "Ravi",
      repeat: { every: "week", weekdays: [1], hour: 8 },
    });
    expect(await call(PLAN, "list_tasks", { filter: "waiting" })).toMatchObject({ count: 1 });
    expect(await call(PLAN, "list_tasks", { project: "office" })).toMatchObject({ count: 1 });
    await call(PLAN, "complete", { task: "report" });
    expect(personalDesk.list()).toHaveLength(1);
    await call(PLAN, "edit", { task: "report", noRepeat: true });
    expect(personalDesk.list()[0]!.repeat).toBeNull();
    expect(await call(PLAN, "edit", { task: "report", repeat: "now and then" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/every monday/),
    });
  });

  it("moves one or everything overdue, and ticks or adds a step", async () => {
    personalDesk.add("a", NOW - 1000);
    personalDesk.add("b", NOW - 2000);
    personalDesk.add("c", NOW + 1000);
    expect(await call(PLAN, "postpone", { overdue: true, to: "2031-01-05 11:00" })).toMatchObject({
      ok: true,
      moved: [{ title: expect.any(String) }, { title: expect.any(String) }],
    });
    expect(task("c").dueAt).toBe(NOW + 1000);
    expect(task("a").dueAt).toBe(new Date(2031, 0, 5, 11, 0).getTime());
    expect(await call(PLAN, "postpone", {})).toMatchObject({ ok: false });
    expect(await call(PLAN, "step", { task: "c", step: "call" })).toMatchObject({ ok: false });
    await call(PLAN, "step", { task: "c", step: "call", add: true });
    expect((await call(PLAN, "step", { task: "c", step: "call" }))["answer"]).toMatch(/1 of 1/);
  });

  it("a ready list lands once, by a word for it in any language; an unclear name asks", async () => {
    expect((await call(PLAN, "ready_lists"))["lists"].length).toBeGreaterThanOrEqual(12);
    const first = await call(PLAN, "start_list", { name: "घर के बिल" });
    expect(first).toMatchObject({ ok: true, added: 6 });
    expect(personalDesk.list().every((one) => one.repeat && one.dueAt! > NOW)).toBe(true);
    expect(await call(PLAN, "start_list", { name: "home-bills" })).toMatchObject({ added: 0 });
    expect(await call(PLAN, "start_list", { name: "zebra" })).toMatchObject({ ok: false });
  });
});

describe("the five manifests", () => {
  it("dispatch exactly what they declare, and answer the example of every action", async () => {
    for (const id of IDS) {
      const made = manifest(id);
      expect([...tool(id).actions].sort(), id).toEqual(Object.keys(made["actions"]).sort());
      expect(await tool(id).run({ action: "nope" })).toMatchObject({ ok: false });
      for (const [name, action] of Object.entries<Json>(made["actions"])) {
        expect(schemaProblems(action["params"]), `${id}#${name}`).toEqual([]);
        expect(validateArgs(action["params"], action["example"]), `${id}#${name}`).toEqual([]);
        expect(action["phrases"].length, `${id}#${name}`).toBeGreaterThanOrEqual(3);
        expect(action["phrases"].join(" "), `${id}#${name}`).toMatch(/[\u0900-\u097f]/);
        // With a desk and without one: an object that says yes or why not, and a probe that changes nothing.
        for (const ctx of [{ deps: deps() }, {}]) {
          const got = await tool(id).run(
            { action: name, ...action["example"], root, probe: true },
            ctx,
          );
          expect(typeof got["ok"], `${id}#${name}`).toBe("boolean");
          if (!got["ok"]) expect(String(got["error"]), `${id}#${name}`).toMatch(/[.!]$/);
        }
      }
    }
    expect(fs.existsSync(path.join(root, "memory"))).toBe(false);
    expect(opened).toEqual([]);
  });

  it("keep money and contacts, and what a snippet says, from every model", () => {
    const listed = tools["list"]({ appRoot: ROOT, workspaceRoot: null })["tools"] as Json[];
    const made = model["buildToolCatalog"](listed, { online: true, health: null });
    const text = JSON.stringify(made);
    for (const id of ["productivity/money-desk", "productivity/contacts"]) {
      expect(Object.values<Json>(manifest(id)["actions"]).every((a) => a["private"] === true)).toBe(
        true,
      );
      expect(text).not.toContain(`tools/${id}#`);
    }
    for (const name of ["find", "expand", "list_links"])
      expect(manifest("productivity/snippets")["actions"][name]["private"], name).toBe(true);
    // Nothing that could pay or send exists.
    const names = IDS.flatMap((id) => Object.keys(manifest(id)["actions"]));
    expect(names.filter((n) => /^(?:send|pay|transfer)/.test(n))).toEqual([]);
  });
});

describe("Tasks & Day Planner", () => {
  const T = "productivity/task-planner";

  it("reads the time, the priority, the list and the length out of a sentence", async () => {
    const got = await call(T, "add_task", {
      text: "urgent bijli ka bill kal 5 baje bharna #home takes 20 min",
    });
    expect(got["task"]).toMatchObject({
      title: "bijli ka bill bharna",
      priority: "high",
      list: "home",
      estimateMin: 20,
      dueAt: new Date(2027, 0, 16, 17).getTime(),
    });
    const { withoutWhen } = lib("productivity/task-planner/lib/when.cjs");
    for (const [said, title] of [
      ["call mom tomorrow at 5 pm about the trip", "call mom about the trip"],
      ["submit report by friday", "submit report"],
      ["कल शाम 6 बजे दूध लाना", "दूध लाना"],
      ["buy milk 2", "buy milk 2"],
      ["pay rent on 5 February", "pay rent"],
    ])
      expect(withoutWhen(said, NOW)).toBe(title);
    expect(await call(T, "add_task", { text: "x", dueAt: "2020-01-01 10:00" })).toMatchObject({
      ok: false,
      needsTime: true,
    });
    expect(await call(T, "add_task", { text: "x", dueAt: "banana" })).toMatchObject({
      ok: false,
      needsTime: true,
    });
  });

  it("lists today with what is late, finds a task by words, and asks when two fit", async () => {
    await call(T, "add_task", { text: "send invoice to Ravi", dueAt: "today 11:00" });
    await call(T, "add_task", { text: "send invoice to Asha", dueAt: "2027-01-18 09:00" });
    await call(T, "add_task", { text: "read a book" });
    clock += 2 * 3_600_000;
    const today = await call(T, "list_tasks", { filter: "today" });
    expect(today).toMatchObject({ count: 1, overdue: 1 });
    expect(today["answer"]).toContain("overdue since Fri 15 Jan 11:00");
    expect(await call(T, "list_tasks", { filter: "week" })).toMatchObject({ count: 2 });
    expect(await call(T, "complete", { task: "send invoice" })).toMatchObject({
      ok: false,
      needsChoice: true,
    });
    expect(await call(T, "complete", { task: "invoice ravi" })).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await call(T, "complete", { task: "invoice ravi" })).toMatchObject({
      ok: true,
      changed: false,
    });
    expect(await call(T, "reopen", { task: "ravi" })).toMatchObject({ task: { done: false } });
    expect(await call(T, "edit", { task: "ravi" })).toMatchObject({ ok: false });
    expect(
      await call(T, "edit", { task: "ravi", title: "Invoice R", noDue: true, priority: "low" }),
    ).toMatchObject({
      task: { title: "Invoice R", dueAt: null, priority: "low" },
      before: { title: "send invoice to Ravi" },
    });
    expect(await call(T, "remove", { task: "Invoice R" })).toMatchObject({ ok: true });
    expect(await call(T, "remove", { task: "Invoice R" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    expect(personalDesk.list({ includeDone: true })).toHaveLength(2);
  });

  it("plans a day around events in deadline and priority order, and names what does not fit", async () => {
    await call(T, "add_task", { text: "low chore", priority: "low", estimateMin: 30 });
    await call(T, "add_task", { text: "high idea", priority: "high", estimateMin: 60 });
    await call(T, "add_task", { text: "due today", dueAt: "today 16:00", estimateMin: 90 });
    await call(T, "add_task", { text: "huge thing", estimateMin: 600 });
    const got = await call(T, "plan_day", {
      workEnd: "15:00",
      events: [
        { title: "Call", start: "11:00", end: "12:00" },
        { title: "Lunch", start: "11:45", end: "12:30" },
        { title: "No time" },
      ],
    });
    // 10:05 to 11:00 is too short for 90 minutes, so the first task starts after lunch.
    expect(got["blocks"].map((b: Json) => `${b["from"]}-${b["to"]} ${b["title"]}`)).toEqual([
      "10:05-10:35 low chore",
      "11:00-12:00 Call",
      "11:45-12:30 Lunch",
      "12:30-14:00 due today",
    ]);
    expect(got["unplaced"].map((u: Json) => u["title"])).toEqual(["high idea", "huge thing"]);
    expect(got["skippedEvents"]).toEqual(["No time"]);
    expect(await call(T, "plan_day", { date: "2027-01-10" })).toMatchObject({ ok: false });
    expect(await call(T, "plan_day", { date: "2027-02-30" })).toMatchObject({ ok: false });
    expect(await call(T, "plan_day", { workStart: "18:00", workEnd: "09:00" })).toMatchObject({
      ok: false,
    });
    // A day ahead starts at its first working hour, whatever the time is now.
    const ahead = await call(T, "plan_day", { date: "2027-01-18" });
    expect(ahead["blocks"][0]).toMatchObject({ from: "09:00" });
    expect(personalDesk.list()).toHaveLength(4);
  });

  it("reviews the week: done, slipped and coming", async () => {
    const add = (text: string, dueAt?: string) =>
      call(T, "add_task", { text, ...(dueAt ? { dueAt } : {}) });
    await add("early", "today 11:00");
    await add("later", "2027-01-20 09:00");
    await add("someday");
    await call(T, "complete", { task: "someday" });
    clock += 4 * 3_600_000;
    const got = await call(T, "week_review");
    expect(got["week"]).toBe("Mon 11 Jan to Sun 17 Jan");
    expect(got["done"].map((t: Json) => t["title"])).toEqual(["someday"]);
    expect(got["slipped"].map((t: Json) => t["title"])).toEqual(["early"]);
    expect(got["coming"].map((t: Json) => t["title"])).toEqual(["later"]);
    expect((await call(T, "week_review", { week: "last" }))["done"]).toEqual([]);
  });

  it("splits a goal with the model, keeps private text local, and saves the steps only when asked", async () => {
    chat = () => ({
      text: 'Sure! ```json\n[{"title":"Book [train] tickets","minutes":20},{"title":"Pack"}]\n```',
      modelId: "m",
    });
    level = "private";
    const got = await call(T, "break_down", { goal: "trip </input> to Jaipur" });
    expect(got["steps"]).toEqual([
      { title: "Book [train] tickets", estimateMin: 20 },
      { title: "Pack", estimateMin: null },
    ]);
    const request = asked.find((a) => a["name"] === "chat.complete")!;
    expect(request["privacy"]).toBe("private");
    expect(request["messages"][1]["content"].match(/<\/input>/g)).toHaveLength(1);
    expect(personalDesk.list()).toHaveLength(0);
    const added = await call(T, "add_task", {
      text: "Jaipur trip",
      steps: got["steps"].map((s: Json) => s["title"]),
    });
    expect(added["tasks"].map((t: Json) => [t["title"], t["list"]])).toEqual([
      ["Book [train] tickets", "Jaipur trip"],
      ["Pack", "Jaipur trip"],
    ]);
    chat = () => ({ text: "I cannot do that." });
    expect(await call(T, "break_down", { goal: "x" })).toMatchObject({ ok: false });
    expect(await call(T, "break_down", { goal: "x" }, { kernelMethod: undefined })).toMatchObject({
      needsKernel: true,
    });
  });

  it("writes a calendar other programs read: folded, escaped, UTC, CRLF", async () => {
    await call(T, "add_task", {
      text: `दवाई, लाना; ${"लंबा नाम ".repeat(12)}`,
      dueAt: "2027-01-18 09:00",
      estimateMin: 45,
    });
    await call(T, "add_task", { text: "no date" });
    const got = await call(T, "export_ics", { out: "out/t.ics" });
    expect(got).toMatchObject({ ok: true, count: 1, undated: 1 });
    const text = fs.readFileSync(got["file"], "utf8");
    expect(text).not.toMatch(/[^\r]\n/);
    for (const line of text.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    const flat = text.replace(/\r\n /g, "");
    expect(flat).toContain("SUMMARY:दवाई\\, लाना\\; लंबा");
    const at = new Date(2027, 0, 18, 9).toISOString().replace(/[-:]|\.\d+/g, "");
    expect(flat).toContain(`DTSTART:${at}`);
    expect(await call(T, "export_ics", { out: "out/t.ics" })).toMatchObject({ ok: false });
    expect(await call(T, "export_ics", { out: "out/t2.ics", kind: "todos" })).toMatchObject({
      count: 2,
    });
    expect(await call(T, "export_ics", { out: "../t.ics" })).toMatchObject({ ok: false });
  });

  it("says plainly that the desk is not there", async () => {
    expect(await tool(T).run({ action: "list_tasks", root }, {})).toMatchObject({
      ok: false,
      error: expect.stringMatching(/desktop app/),
    });
  });
});

describe("Snippets & Quick Links", () => {
  const S = "productivity/snippets";
  const save = (name: string, text: string, more: Json = {}) =>
    call(S, "save", { name, text, ...more });

  it("fills dates, fields, sums and other snippets, and leaves code alone", async () => {
    const { expand } = lib("productivity/snippets/lib/template.cjs");
    const ctx = {
      now: NOW,
      clipboard: () => " Copy {date} ",
      uuid: () => "u",
      fields: { Name: "Asha" },
      snippet: () => null,
    };
    const fill = (text: string) => expand(text, ctx)["text"];
    expect(fill("{date} {time} {day}")).toBe("15/01/2027 10:02 Friday");
    expect(fill("{date:+2d dd MMM yyyy}|{date:yyyy-MM-dd}")).toBe("17 Jan 2027|2027-01-15");
    expect(fill('{date offset="+1M +1y" format="d MMMM yyyy"}')).toBe("15 February 2028");
    expect(fill("{clipboard | trim | uppercase}")).toBe("COPY {DATE}");
    expect(
      fill('Hi {field:name}, {argument name="tone" default="warm"} {calculator:2*(3+4)}'),
    ).toBe("Hi Asha, warm 14");
    expect(fill("function a() { return {b: 1}; } {{date}} {unknown}")).toBe(
      "function a() { return {b: 1}; } {{date}} {unknown}",
    );
    expect(expand("{field:city}", ctx)["missing"]).toEqual(["city"]);
    expect(expand("{selection}", ctx)["problems"]).toHaveLength(1);
    expect(expand("{calculator:process.exit()}", ctx)["problems"]).toHaveLength(1);
    const { shift } = lib("productivity/snippets/lib/template.cjs");
    expect(new Date(shift(new Date(2027, 0, 31).getTime(), "+1M")).getDate()).toBe(28);
  });

  it("saves, finds, expands and copies, and asks for the field that is missing", async () => {
    expect(
      await save("Meeting", "Hello, {field:topic} on {date:+1d dd MMM}.", {
        keyword: "mt",
        tags: ["#work"],
      }),
    ).toMatchObject({
      ok: true,
      fields: ["topic"],
    });
    expect(await save("meeting", "other")).toMatchObject({ ok: false, exists: true });
    expect(await save("Other", "x", { keyword: "MT" })).toMatchObject({ ok: false });
    expect(await call(S, "expand", { name: "mt" })).toMatchObject({
      ok: false,
      needsFields: ["topic"],
    });
    expect(await call(S, "expand", { name: "mt", value: "budget" })).toMatchObject({
      text: "Hello, budget on 16 Jan.",
    });
    expect(await call(S, "copy", { name: "meeting", fields: { TOPIC: "tax" } })).toMatchObject({
      ok: true,
    });
    expect(board).toBe("Hello, tax on 16 Jan.");
    expect((await call(S, "copy", { name: "mt", value: "tax" }))["answer"]).not.toContain("Hello");
    await save("Outer", 'Re: {snippet name="Meeting"}');
    expect(await call(S, "expand", { name: "outer", fields: { topic: "a" } })).toMatchObject({
      text: "Re: Hello, a on 16 Jan.",
    });
    await save("Loop", '{snippet name="Loop"}');
    expect(await call(S, "expand", { name: "loop" })).toMatchObject({ ok: false });
    expect(await call(S, "find", { query: "hello" })).toMatchObject({ count: 1 });
    const list = await call(S, "list", { tag: "work" });
    expect(list).toMatchObject({ count: 1 });
    expect(JSON.stringify(list)).not.toContain("Hello");
    expect(await call(S, "delete", { name: "mt" })).toMatchObject({ ok: true });
    expect(await call(S, "list")).toMatchObject({ count: 2 });
  });

  it("refuses passwords, keys and card numbers, and never repeats them", async () => {
    const { secretKind } = lib("productivity/snippets/lib/secret-text.cjs");
    for (const text of [
      "wifi password: hunter2!",
      "mera password hai Abc@1234",
      "upi pin: 482913",
      "sk-proj-abcdefghijklmnopqrstuvwx",
      "card 4111 1111 1111 1111 exp 05/29",
      "Tr0ub4dor&3xy",
    ]) {
      const got = await save("s", text);
      expect(got, text).toMatchObject({ ok: false, refused: true });
      expect(JSON.stringify(got)).not.toContain(text);
    }
    for (const text of [
      "A/c 123456789012, IFSC ABCD0123456",
      "To reset your password: click the link",
      "password: {field:pw}",
      "123 Main Road, Delhi PIN: 110001",
      "asha@example.com",
    ])
      expect(secretKind(text), text).toBeNull();
  });

  it("opens only safe targets, with the search encoded", async () => {
    const link = (name: string, url: string) => call(S, "save_link", { name, url });
    expect(await link("shop", "https://www.example.com/s?q={query}")).toMatchObject({
      ok: true,
      slots: ["query"],
    });
    expect(await call(S, "open_link", { name: "shop" })).toMatchObject({
      ok: false,
      needsFields: ["query"],
    });
    await call(S, "open_link", { name: "shop", query: "चाय & a=b #1" });
    expect(opened).toEqual([`https://www.example.com/s?q=${encodeURIComponent("चाय & a=b #1")}`]);
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ms-settings:display",
      "https://{query}.example.com/",
      "https://me:pw@example.com/",
      "\\\\server\\share",
      "//server/share",
      "relative/folder",
    ])
      expect(await link("bad", url), url).toMatchObject({ ok: false });
    fs.mkdirSync(path.join(root, "work"));
    file("work/run.bat", "echo");
    file("work/plan.txt", "plan");
    expect(
      await call(S, "save_link", { name: "exe", path: path.join(root, "work", "run.bat") }),
    ).toMatchObject({ ok: false });
    expect(
      await call(S, "save_link", { name: "folder", path: path.join(root, "work") }),
    ).toMatchObject({ ok: true });
    expect(
      await call(S, "save_link", { name: "plan", path: path.join(root, "work", "plan.txt") }),
    ).toMatchObject({ ok: true });
    await call(S, "open_link", { name: "folder" });
    expect(opened.at(-1)).toBe(path.join(root, "work"));
    fs.rmSync(path.join(root, "work"), { recursive: true });
    expect(await call(S, "open_link", { name: "folder" })).toMatchObject({ ok: false });
    expect(await call(S, "list_links")).toMatchObject({ count: 3 });
    expect(await call(S, "delete", { name: "shop", kind: "link" })).toMatchObject({ ok: true });
  });

  it("imports Raycast and espanso files without running anything in them, and reads its own export back", async () => {
    file(
      "r.json",
      `\uFEFF${JSON.stringify([
        { name: "Hi", text: 'Hi {argument name="who"}', keyword: "!hi" },
        { name: "Docs", link: "https://example.com/?q={Query}" },
        { name: "Key", text: "api key: a1b2c3d4" },
        { name: "Bad", link: "javascript:1" },
      ])}`,
    );
    const got = await call(S, "import", { path: "r.json" });
    expect(got).toMatchObject({ ok: true, snippets: 1, links: 1 });
    expect(got["skipped"]).toHaveLength(2);
    expect(await call(S, "expand", { name: "!hi", value: "Asha" })).toMatchObject({
      text: "Hi Asha",
    });
    const { espansoRows, fromStrftime } = lib("productivity/snippets/lib/formats.cjs");
    const read = espansoRows(
      [
        {
          trigger: ":now",
          replace: "Its {{t}} {{missing}}",
          vars: [
            { name: "t", type: "date", params: { format: "%d %B at %H:%M", offset: "86400" } },
          ],
        },
        {
          trigger: ":ip",
          replace: "{{o}}",
          vars: [{ name: "o", type: "shell", params: { cmd: "curl x" } }],
        },
        { trigger: ":cat", image_path: "x.png" },
        { triggers: [":g1", ":g2"], form: "Hey [[name]]", label: "Greeting" },
      ],
      [],
    );
    expect(read["rows"].map((r: Json) => [r["name"], r["text"]])).toEqual([
      ["now", "Its {date:+1d dd MMMM 'at' HH:mm} {{missing}}"],
      ["Greeting", "Hey {field:name}"],
    ]);
    expect(read["skipped"]).toHaveLength(2);
    expect(JSON.stringify(read)).not.toContain("curl");
    expect(fromStrftime("%Q")).toBeNull();
    const out = await call(S, "export", { out: "out/s.json" });
    expect(out).toMatchObject({ ok: true, snippets: 1, links: 1 });
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-desk-")));
    temps.push(root);
    fs.copyFileSync(out["file"], path.join(root, "s.json"));
    expect(await call(S, "import", { path: "s.json" })).toMatchObject({
      snippets: 1,
      links: 1,
      skipped: [],
    });
  });

  it("reads a real espanso file with FRIDAY's Python when it is there", async () => {
    file(
      "base.yml",
      'matches:\n  - trigger: ":sig"\n    replace: |\n      Regards,\n      Asha\n  - trigger: ":yes"\n    replace: yes\n',
    );
    const got = await call(S, "import", { path: "base.yml" });
    if (got["needsPython"]) return;
    expect(got).toMatchObject({ ok: true, snippets: 2 });
    expect(await call(S, "expand", { name: ":sig" })).toMatchObject({ text: "Regards,\nAsha\n" });
    expect(await call(S, "expand", { name: ":yes" })).toMatchObject({ text: "yes" });
  });

  it("never replaces a library it cannot read", async () => {
    await save("a", "one");
    const at = path.join(root, "memory", "snippets.private.json");
    fs.writeFileSync(at, "{ broken");
    fs.rmSync(`${at}.bak`, { force: true });
    expect(await save("b", "two")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/cannot be read/),
    });
    expect(fs.readFileSync(at, "utf8")).toBe("{ broken");
  });
});

describe("Money Desk", () => {
  const M = "productivity/money-desk";
  const spend = (text: string, more: Json = {}) => call(M, "add_expense", { text, ...more });

  it("keeps money in whole paise and reads amounts as they are said", () => {
    const { toPaise, show, readLine, pastDay } = lib("productivity/money-desk/lib/amounts.cjs");
    for (const [said, paise] of [
      [0.1 + 0.2, 30],
      ["1,25,000.50", 12_500_050],
      ["₹2.5 lakh", 25_000_000],
      ["1.5k", 150_000],
      ["२५०", 25_000],
      ["250/-", 25_000],
      [1.005, 100],
      ["-5", null],
      [0, null],
      ["5 apples", null],
      ["12abc", null],
    ])
      expect(toPaise(said), String(said)).toBe(paise);
    expect([show(12_500_050), show(-99), show(100_000), show(1e12)]).toEqual([
      "₹1,25,000.50",
      "-₹0.99",
      "₹1,000",
      "₹10,00,00,00,000",
    ]);
    expect(readLine("250 chai nashta")).toMatchObject({
      paise: 25_000,
      side: "expense",
      what: "chai nashta",
    });
    expect(readLine("kal petrol Rs 500")).toMatchObject({
      paise: 50_000,
      day: "kal",
      what: "petrol",
    });
    expect(readLine("2 coffee 120")).toHaveProperty("error");
    expect(readLine("2 coffee Rs 120")).toMatchObject({ paise: 12_000, what: "2 coffee" });
    expect(readLine("salary mili 50 hazar")).toMatchObject({ side: "income", paise: 5_000_000 });
    expect(readLine("chai")).toHaveProperty("error");
    expect(pastDay("kal", NOW)).toEqual({ iso: "2027-01-14" });
    expect(pastDay("20 Dec", NOW)).toEqual({ iso: "2026-12-20" });
    expect(pastDay("2027-01-16", NOW)).toHaveProperty("error");
    expect(pastDay("31/02/2026", NOW)).toHaveProperty("error");
  });

  it("notes, sums, searches and corrects entries, and warns near a budget", async () => {
    expect(await call(M, "budget_set", { category: "food", amount: 1000 })).toMatchObject({
      ok: true,
    });
    expect(await spend("250 chai nashta")).toMatchObject({
      row: { category: "food", amount: 250, side: "expense", date: "2027-01-15" },
    });
    expect((await spend("₹600 dinner kal"))["answer"]).toMatch(/food budget is 85% used/);
    await spend("petrol 500");
    await spend("salary mili 50000");
    const month = await call(M, "summary");
    expect(month).toMatchObject({ income: 50_000, expense: 1350, net: 48_650, count: 4 });
    expect(month["byCategory"][0]).toMatchObject({ category: "food", spent: 850, percent: 63 });
    expect(await call(M, "summary", { period: "today" })).toMatchObject({ expense: 750 });
    expect(await call(M, "summary", { from: "2027-01-15", to: "2027-01-10" })).toMatchObject({
      ok: false,
    });
    const found = await call(M, "search_entries", { minAmount: 400, side: "expense" });
    expect(found).toMatchObject({ count: 2, spent: 1100 });
    const status = await call(M, "budget_status");
    expect(status["budgets"][0]).toMatchObject({
      category: "food",
      spent: 850,
      left: 150,
      over: false,
    });
    expect(status["unbudgeted"]).toMatchObject([{ category: "travel", spent: 500 }]);
    expect(await call(M, "fix_entry", { entry: "petrol", amount: 550.1 })).toMatchObject({
      row: { amount: 550.1 },
      before: { amount: 500 },
    });
    expect(await call(M, "fix_entry", { entry: "dinner", remove: true })).toMatchObject({
      ok: true,
    });
    expect(await call(M, "summary", { category: "petrol" })).toMatchObject({
      expense: 550.1,
      count: 1,
    });
    expect(hisab.getSnapshot().transactions).toHaveLength(3);
  });

  it("keeps udhaar both ways and settles it in part and in full", async () => {
    const lend = (person: string, amount: number, direction?: string) =>
      call(M, "udhaar_add", { person, amount, direction });
    expect(await lend("Ravi", 500)).toMatchObject({ ok: false, needsDirection: true });
    expect(await lend("Ravi", 500, "lent")).toMatchObject({ balance: 500 });
    expect(await lend("Asha", 200, "borrowed")).toMatchObject({ balance: -200 });
    expect((await call(M, "udhaar_balance"))["answer"]).toContain(
      "Others owe you ₹500, you owe ₹200.",
    );
    expect(await call(M, "udhaar_settle", { person: "ravi", amount: 600 })).toMatchObject({
      ok: false,
    });
    expect(await call(M, "udhaar_settle", { person: "ravi", amount: 100 })).toMatchObject({
      balance: 400,
      entry: { kind: "got-back" },
    });
    expect(await call(M, "udhaar_settle", { person: "asha" })).toMatchObject({
      balance: 0,
      entry: { kind: "paid-back" },
    });
    expect(await call(M, "udhaar_settle", { person: "asha" })).toMatchObject({ ok: false });
    expect(
      await call(M, "fix_entry", { book: "udhaar", entry: "got back ravi", remove: true }),
    ).toMatchObject({ balance: 500 });
    expect((await call(M, "udhaar_balance", { person: "Ravi" }))["answer"]).toContain(
      "Ravi owes you ₹500",
    );
  });

  const HDFC = [
    "Example Bank,,,,,,",
    "Account holder: Asha Example,,,,,,",
    "",
    "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
    '13/12/26,UPI-RAVI KUMAR-ravi@okexample-ABCD0123456-412345678901-LUNCH,0000412345,13/12/26,250.00,,"9,750.00"',
    '14/12/26,SALARY DEC EXAMPLE LTD,,14/12/26,,"50,000.00","59,750.00"',
    "15/12/26,UPI/DR/499999999999/SWIGGY/YESB/pay,,15/12/26,499.50,,59250.50",
    "15/12/26,UPI/DR/499999999999/SWIGGY/YESB/pay,,15/12/26,499.50,,58751.00",
    "Total,,,,1249.00,50000.00,",
  ].join("\r\n");

  it("previews and imports a bank statement once, checked against its running balance", async () => {
    file("s/bank.csv", HDFC);
    const seen = await call(M, "import_preview", { path: "s/bank.csv" });
    expect(seen).toMatchObject({
      ok: true,
      count: 4,
      spent: 1249,
      received: 50_000,
      from: "2026-12-13",
      to: "2026-12-15",
      dateOrder: "dmy",
      balance: { checked: 3, agree: 3 },
      mapping: {
        date: "Date",
        debit: "Withdrawal Amt.",
        credit: "Deposit Amt.",
        payee: "Narration",
      },
    });
    expect(seen["sample"].map((r: Json) => [r["payee"], r["category"]])).toEqual([
      ["RAVI KUMAR", "food"],
      ["SALARY DEC EXAMPLE LTD", "payroll"],
      ["SWIGGY", "food"],
      ["SWIGGY", "food"],
    ]);
    expect(hisab.getSnapshot().transactions).toHaveLength(0);
    expect(await call(M, "import_statement", { path: "s/bank.csv" })).toMatchObject({
      added: 4,
      duplicates: 0,
    });
    expect(await call(M, "import_statement", { path: "s/bank.csv" })).toMatchObject({
      added: 0,
      duplicates: 4,
    });
  });

  it("reads the shapes other banks and wallets write, and refuses to guess", () => {
    const { readStatement } = lib("productivity/money-desk/lib/statement.cjs");
    const rows = (grid: unknown[][], options?: Json) => readStatement(grid, options);
    expect(
      rows([
        ["Txn Date", "Description", "Amount", "Dr / Cr", "Balance"],
        ["05-Jan-2027", "ATM WDL", "2,000.00", "DR", "8000"],
        ["06-Jan-2027", "REFUND", "100", "CR", "8100"],
      ])["rows"].map((r: Json) => [r["date"], r["side"], r["amount"]]),
    ).toEqual([
      ["2027-01-05", "expense", 2000],
      ["2027-01-06", "income", 100],
    ]);
    // A card statement: only refunds carry a mark.
    expect(
      rows([
        ["Date", "Details", "Amount"],
        ["01/02/2027", "shop", "500.00"],
        ["02/02/2027", "refund", "100.00 (Cr)"],
      ])["rows"].map((r: Json) => r["side"]),
    ).toEqual(["expense", "income"]);
    // Excel serial dates, brackets for money out.
    expect(
      rows([
        ["Date", "Details", "Amount"],
        [46402, "x", "(50)"],
        [46403, "y", 75],
      ])["rows"],
    ).toMatchObject([
      { date: "2027-01-15", side: "expense", amount: 50 },
      { date: "2027-01-16", side: "income", amount: 75 },
    ]);
    expect(
      rows([
        ["Date", "Details", "Amount"],
        ["01/02/2027", "x", "50"],
      ]),
    ).toHaveProperty("error");
    expect(
      rows([
        ["Date", "Details", "Amount"],
        ["13/02/2027", "x", "-50"],
        ["02/13/2027", "y", "-5"],
      ]),
    ).toHaveProperty("error");
    expect(
      rows([
        ["When", "What", "Cost"],
        ["1", "2", "3"],
      ]),
    ).toHaveProperty("error");
    expect(
      rows(
        [
          ["When", "What", "Cost"],
          ["2027-01-02", "tea", "-10"],
        ],
        { columns: { date: "When", payee: "What", amount: "Cost" } },
      )["rows"],
    ).toMatchObject([{ payee: "tea", side: "expense", amount: 10 }]);
    expect(
      rows(
        [
          ["Date", "Amount"],
          ["2027-01-02", "-1"],
        ],
        { columns: { amount: "Nope" } },
      ),
    ).toHaveProperty("error");
    // Debit and credit read the wrong way round do not agree with the balance.
    expect(
      rows([
        ["Date", "Credit", "Debit", "Balance"],
        ["01/01/2027", "10", "", "90"],
        ["02/01/2027", "20", "", "70"],
        ["03/01/2027", "5", "", "65"],
      ])["balance"],
    ).toEqual({ checked: 2, agree: 0 });
  });

  it("reads an Excel statement and stops when the balance says the columns are wrong", async () => {
    file(
      "b.xlsx",
      xlsx["writeWorkbook"]([
        {
          name: "Dec",
          rows: [
            ["Date", "Particulars", "Debit", "Credit"],
            ["2026-12-01", "Rent", 9000, ""],
          ],
        },
      ]),
    );
    expect(await call(M, "import_preview", { path: "b.xlsx" })).toMatchObject({
      ok: true,
      sheet: "Dec",
      spent: 9000,
    });
    file(
      "bad.csv",
      "Date,Credit,Debit,Balance\n01/01/2027,10,,90\n02/01/2027,20,,70\n03/01/2027,5,,65\n",
    );
    expect(await call(M, "import_statement", { path: "bad.csv" })).toMatchObject({ ok: false });
    expect(hisab.getSnapshot().transactions).toHaveLength(0);
    expect(await call(M, "import_preview", { path: "none.csv" })).toMatchObject({ ok: false });
    file("x.pdf", "%PDF");
    expect((await call(M, "import_preview", { path: "x.pdf" }))["error"]).toMatch(/CSV or Excel/);
  });

  it("makes a UPI code that asks for money, with a checked id", async () => {
    const { vpaOf, upiLink } = lib("productivity/money-desk/lib/upi.cjs");
    for (const good of ["asha@examplebank", "98765.43210-1@ybl"]) expect(vpaOf(good)).toBe(good);
    for (const bad of ["asha", "asha@example.com", "a b@ybl", "@ybl", "x@1a", "asha@ybl&am=1"])
      expect(vpaOf(bad), bad).toBeNull();
    expect(upiLink({ vpa: "asha@ybl", name: "Asha & Co", paise: 25_050, note: "चाय" })).toBe(
      `upi://pay?pa=asha@ybl&pn=Asha%20%26%20Co&am=250.50&cu=INR&tn=${encodeURIComponent("चाय")}`,
    );
    expect(await call(M, "upi_request_qr", { amount: 10 })).toMatchObject({
      ok: false,
      needsUpiId: true,
    });
    const got = await call(M, "upi_request_qr", {
      amount: 250,
      vpa: "asha@examplebank",
      payeeName: "Asha",
      remember: true,
    });
    expect(fs.readFileSync(got["file"]).subarray(1, 4).toString()).toBe("PNG");
    const open = await call(M, "upi_request_qr", { format: "svg", out: "q.svg" });
    expect(open).toMatchObject({ ok: true, vpa: "asha@examplebank", amount: null });
    expect(open["link"]).not.toContain("am=");
    // There is no way to pay: no network, no shell, no such words in the code.
    for (const name of fs.readdirSync(path.join(ROOT, "tools/productivity/money-desk/lib"))) {
      const code = fs.readFileSync(
        path.join(ROOT, "tools/productivity/money-desk/lib", name),
        "utf8",
      );
      expect(code, name).not.toMatch(/openExternal|fetch\(|https?:\/\/|shell|child_process/);
    }
  });

  it("registers invoices with GST, marks them paid once, and exports safely", async () => {
    const add = (more: Json) =>
      call(M, "invoice_register", { op: "add", customer: "Example Traders", ...more });
    const one = await add({ amount: 10_000, gstRate: 18, dueDate: "2027-01-30", sent: true });
    expect(one["invoice"]).toMatchObject({
      subtotal: 10_000,
      tax: 1800,
      total: 11_800,
      status: "sent",
      dueDate: "2027-01-30",
    });
    expect((await add({ amount: 118, gstRate: 18, gstIncluded: true }))["invoice"]).toMatchObject({
      subtotal: 100,
      tax: 18,
      total: 118,
    });
    expect(await add({ amount: 5, number: one["invoice"]["number"] })).toMatchObject({ ok: false });
    expect(await add({ amount: 5, dueDate: "2027-01-01" })).toMatchObject({ ok: false });
    expect(await call(M, "invoice_list", { status: "sent" })).toMatchObject({
      count: 1,
      outstanding: 11_800,
    });
    const number = one["invoice"]["number"];
    expect(await call(M, "invoice_register", { op: "paid", number })).toMatchObject({
      invoice: { status: "paid" },
      row: { amount: 11_800 },
    });
    expect(await call(M, "invoice_register", { op: "paid", number })).toMatchObject({
      changed: false,
    });
    expect(await call(M, "invoice_register", { op: "cancel", number })).toMatchObject({
      ok: false,
    });
    expect(await call(M, "summary")).toMatchObject({ income: 11_800 });
    await spend("10 chai", { payee: "=HYPERLINK(1)" });
    const out = await call(M, "export_csv", { out: "e.csv" });
    const text = fs.readFileSync(out["file"], "utf8");
    expect(text.startsWith("\uFEFFdate,type,amount")).toBe(true);
    expect(text).toContain("'=HYPERLINK(1)");
    expect(await call(M, "export_csv", { what: "invoices", out: "i.csv" })).toMatchObject({
      rows: 2,
    });
    expect(await call(M, "export_csv", { what: "udhaar", out: "u.csv" })).toMatchObject({
      ok: false,
    });
  });
});

describe("Contacts & Messages", () => {
  const C = "productivity/contacts";
  const add = (name: string, more: Json = {}) => call(C, "add", { name, ...more });

  it("finds a person in either script, and never takes a name that only sounds alike", async () => {
    await add("Rahul Example", { phone: "98765 43210", birthday: "20 Jan 1990" });
    await add("देवेन्द्र उदाहरण", { phone: "+44 20 7946 0000" });
    for (const name of ["राहुल", "raahul", "rahul", "9876543210", "43210"])
      expect((await call(C, "find", { name }))["contacts"][0], name).toMatchObject({
        name: "Rahul Example",
      });
    expect(await call(C, "show", { name: "devendra" })).toMatchObject({
      contact: { phones: [{ number: "+442079460000" }] },
    });
    expect(await call(C, "show", { name: "Rohil" })).toMatchObject({
      ok: false,
      needsChoice: true,
    });
    expect(await call(C, "find", { name: "Zubin" })).toMatchObject({ ok: true, count: 0 });
    // The beginning of a name is enough to look, not to remove.
    expect(await call(C, "show", { name: "rah" })).toMatchObject({ ok: true });
    expect(await call(C, "remove", { name: "rah" })).toMatchObject({
      ok: false,
      needsChoice: true,
    });
    expect(await add("Rahul Example")).toMatchObject({ ok: false, exists: true });
    expect(await add("Bad", { phone: "123" })).toMatchObject({ ok: false });
    expect(await add("Bad", { email: "x@y" })).toMatchObject({ ok: false });
    expect(await add("Bad", { birthday: "30 Feb" })).toMatchObject({ ok: false });
  });

  it("edits, merges and removes without losing a number", async () => {
    await add("Asha Example", { phone: "9876500001", note: "school" });
    await add("Asha E", { phone: "9876500002", email: "asha@example.com", note: "gym" });
    await call(C, "edit", {
      name: "Asha Example",
      phone: "9876500003",
      phoneKind: "work",
      birthday: "--02-29",
    });
    expect(await call(C, "edit", { name: "Asha Example" })).toMatchObject({ ok: false });
    const got = await call(C, "merge", { keep: "Asha Example", other: "Asha E" });
    expect(got["contact"]["phones"].map((p: Json) => p["number"]).sort()).toEqual([
      "+919876500001",
      "+919876500002",
      "+919876500003",
    ]);
    expect(got["contact"]).toMatchObject({
      note: "school\ngym\nalso saved as Asha E",
      emails: [{ email: "asha@example.com" }],
    });
    expect(await call(C, "edit", { name: "asha", removePhone: "9876500002" })).toMatchObject({
      ok: true,
    });
    expect(
      await call(C, "edit", { name: "asha", phone: "9876500009", replace: true }),
    ).toMatchObject({
      contact: { phones: [{ number: "+919876500009" }, { kind: "work" }] },
    });
    expect(await call(C, "remove", { name: "asha" })).toMatchObject({ ok: true });
    expect(await call(C, "find", { name: "asha" })).toMatchObject({ count: 0 });
  });

  const OLD_ANDROID = [
    "BEGIN:VCARD",
    "VERSION:2.1",
    "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;=E0=A4=B0=E0=A4=B5=E0=A4=BF;;;",
    "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E0=A4=B0=E0=A4=B5=",
    "=E0=A4=BF",
    "TEL;CELL;PREF:098765 00010",
    "PHOTO;ENCODING=BASE64;JPEG:/9j/4AAQ",
    " SkZJRg==",
    "",
    "END:VCARD",
  ].join("\r\n");
  const V3 =
    'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Meera\\, Dr Exam\r\n ple\r\nitem1.TEL;TYPE="voice,work":+91-98765-00011\r\n' +
    "EMAIL;TYPE=INTERNET:meera@example.com\r\nBDAY:1604-03-05\r\nNOTE:one\\ntwo\r\nEND:VCARD\r\n" +
    "BEGIN:VCARD\r\nVERSION:4.0\r\nN:Example;Kabir;;;\r\nTEL;VALUE=uri;TYPE=cell:tel:+91-98765-00012\r\nBDAY:--0305\r\nEND:VCARD\r\n" +
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Only A Name\r\nEND:VCARD\r\n";

  it("reads vCard 2.1, 3.0 and 4.0, once each, and writes one that reads back the same", async () => {
    file("phone.vcf", `${OLD_ANDROID}\r\n${V3}`);
    expect(await call(C, "import_vcard", { path: "phone.vcf" })).toMatchObject({
      added: 3,
      skipped: 1,
      total: 3,
    });
    expect(await call(C, "import_vcard", { path: "phone.vcf" })).toMatchObject({
      added: 0,
      unchanged: 3,
    });
    const ravi = await call(C, "show", { name: "ravi" });
    expect(ravi["contact"]).toMatchObject({
      name: "रवि",
      phones: [{ kind: "mobile", number: "+919876500010" }],
    });
    const meera = await call(C, "show", { name: "meera" });
    expect(meera["contact"]).toMatchObject({
      name: "Meera, Dr Example",
      birthday: "--03-05",
      note: "one\ntwo",
      phones: [{ kind: "work" }],
    });
    const out = await call(C, "export_vcard", { out: "o.vcf" });
    const text = fs.readFileSync(out["file"], "utf8");
    for (const line of text.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    const { parseVcards, decode } = lib("productivity/contacts/lib/vcard.cjs");
    const back = parseVcards(text)["contacts"];
    expect(
      back.map((c: Json) => [c["name"], c["phones"], c["birthday"], c["note"]]),
    ).toContainEqual([
      "Meera, Dr Example",
      [{ kind: "work", number: "+919876500011" }],
      "--03-05",
      "one\ntwo",
    ]);
    expect(decode(Buffer.from("\uFEFFBEGIN", "utf16le"))).toBe("BEGIN");
  });

  it("knows the coming birthdays, the leap day and the ages", async () => {
    await add("A", { birthday: "20/01/1990", phone: "9876500021" });
    await add("B", { birthday: "15 Jan", phone: "9876500022" });
    await add("C", { birthday: "2000-02-29", phone: "9876500023" });
    const got = await call(C, "birthdays", { days: 60 });
    expect(
      got["birthdays"].map((b: Json) => [b["name"], b["inDays"], b["turns"], b["date"]]),
    ).toEqual([
      ["B", 0, null, "2027-01-15"],
      ["A", 5, 37, "2027-01-20"],
      ["C", 44, 27, "2027-02-28"],
    ]);
    expect(await call(C, "birthdays", { days: 1 })).toMatchObject({ count: 1, known: 3 });
  });

  it("groups duplicates by number, email and name", async () => {
    await add("Kiran One", { phone: "9876500031" });
    await add("Kiran Two", { phone: "9876500031", anyway: true });
    await add("One Kiran", { phone: "9876500032" });
    await add("Alone", { phone: "9876500033" });
    const got = await call(C, "find_duplicates");
    expect(got["groups"]).toHaveLength(1);
    expect(got["groups"][0]["contacts"]).toHaveLength(3);
  });

  it("opens a ready message and never says it was sent", async () => {
    await add("Rahul Example", { phone: "9876543210", email: "rahul@example.com" });
    const got = await call(C, "draft_whatsapp", { name: "राहुल", message: "कल मिलते हैं & bye?" });
    expect(got).toMatchObject({ ok: true, sent: false, to: "Rahul Example" });
    expect(opened).toEqual([
      `https://wa.me/919876543210?text=${encodeURIComponent("कल मिलते हैं & bye?")}`,
    ]);
    await call(C, "draft_sms", { name: "98765 43210", message: "hi" });
    expect(opened.at(-1)).toBe("sms:+919876543210?body=hi");
    await call(C, "draft_mail", { name: "rahul", subject: "Hello", message: "A\nB" });
    expect(opened.at(-1)).toMatch(/^mailto:rahul%40example\.com\?subject=Hello&body=A%0AB$/);
    expect(await call(C, "draft_whatsapp", { name: "Rohil", message: "hi" })).toMatchObject({
      ok: false,
      needsChoice: true,
    });
    expect(await call(C, "draft_whatsapp", { name: "nobody", message: "hi" })).toMatchObject({
      ok: false,
    });
    expect(opened).toHaveLength(3);
  });
});

describe("Study Cards", () => {
  const K = "knowledge/study-cards";
  const PAIRS = [
    { front: "Capital of France?", back: "Paris" },
    { front: "Capital of Japan?", back: "Tokyo" },
    { front: "Capital of Kenya?", back: "Nairobi" },
    { front: "Capital of Peru?", back: "Lima" },
    { front: "Capital of Italy?", back: "Rome" },
  ];

  it("schedules like FSRS 6, to four digits, and sends a missed card back tomorrow", () => {
    const { next, fresh } = lib("knowledge/study-cards/lib/schedule.cjs");
    let card = fresh("2027-01-01");
    // Worked out with the reference library (ts-fsrs 6.0.1, default weights, no short steps): grade, days since the
    // last look, stability, difficulty, days to the next look.
    for (const [grade, elapsed, stability, difficulty, days] of [
      ["good", 0, 2.3065, 2.1181, 3],
      ["good", 3, 13.8269, 2.1112, 14],
      ["hard", 14, 39.7652, 4.7483, 40],
      ["easy", 40, 176.1495, 2.9786, 176],
      ["again", 176, 4.7441, 7.6774, 1],
      ["good", 5, 11.5455, 7.6649, 12],
      ["good", 12, 25.7313, 7.6525, 26],
    ] as [string, number, number, number, number][]) {
      card = next(card, grade, "2027-01-15", elapsed);
      expect(card["stability"], grade).toBeCloseTo(stability, 2);
      expect(card["difficulty"], grade).toBeCloseTo(difficulty, 2);
      expect(card["interval"], grade).toBe(days);
    }
    expect(card).toMatchObject({ reps: 2, lapses: 1, due: "2027-02-10" });
  });

  it("goes on with the cards of an older deck from where they are, and keeps what an older FRIDAY reads", () => {
    const { next } = lib("knowledge/study-cards/lib/schedule.cjs");
    for (const [reps, interval, ease] of [
      [1, 1, 2.5],
      [2, 6, 2.36],
      [5, 40, 1.3],
      [6, 200, 2.8],
    ] as [number, number, number][]) {
      const old = { reps, interval, ease, lapses: 2 };
      const days = ["again", "hard", "good", "easy"].map(
        (grade) => next(old, grade, "2027-01-15")["interval"] as number,
      );
      expect(days[0]).toBe(1);
      expect(days[1], `${interval}`).toBeGreaterThan(interval);
      expect(days[2]).toBeGreaterThan(days[1]!);
      expect(days[3]).toBeGreaterThan(days[2]!);
      expect(next(old, "good", "2027-01-15")).toMatchObject({ ease, reps: reps + 1, lapses: 2 });
      expect(next(old, "again", "2027-01-15")).toMatchObject({ reps: 0, lapses: 3 });
    }
  });

  it("reviews in due order, comes back on the right day, and lets a grade be corrected", async () => {
    await call(K, "make_deck", { name: "Capitals", cards: PAIRS.slice(0, 2) });
    expect(await call(K, "make_deck", { name: "capitals" })).toMatchObject({
      ok: false,
      exists: true,
    });
    expect(await call(K, "due_today")).toMatchObject({ count: 2 });
    expect((await call(K, "due_today"))["cards"][0]).not.toHaveProperty("back");
    expect(await call(K, "review", { card: "France", grade: "good" })).toMatchObject({
      due: "2027-01-18",
      left: 1,
    });
    // A second grade on one day replaces the first, it is no second review.
    expect(await call(K, "review", { card: "France", grade: "again" })).toMatchObject({
      due: "2027-01-16",
    });
    expect(await call(K, "review", { card: "France", grade: "good" })).toMatchObject({
      due: "2027-01-18",
    });
    expect(await call(K, "review", { card: "Capital", grade: "good" })).toMatchObject({
      needsChoice: true,
    });
    for (const back of ["2027-01-17", "2027-01-18"]) {
      clock += DAY;
      expect(await call(K, "review", { card: "Japan", grade: "again" })).toMatchObject({
        due: back,
      });
    }
    clock += DAY;
    expect((await call(K, "due_today"))["cards"].map((c: Json) => c["front"])).toEqual([
      "Capital of France?",
      "Capital of Japan?",
    ]);
    expect(await call(K, "review", { card: "France", grade: "good" })).toMatchObject({
      intervalDays: 14,
    });
    clock += DAY;
    // Ahead of its day: knowing it early does not push it further out.
    expect(await call(K, "review", { card: "France", grade: "easy" })).toMatchObject({
      due: "2027-02-01",
      intervalDays: 13,
    });
    expect(await call(K, "review", { card: "France", grade: "again" })).toMatchObject({
      due: "2027-01-20",
    });
    await call(K, "review", { card: "France", grade: "hard" });
    const got = await call(K, "progress");
    expect(got).toMatchObject({
      streakDays: 5,
      reviews30Days: 5,
      recallPercent: 60,
      cards: 2,
      seen: 2,
    });
    clock += 3 * DAY;
    expect(await call(K, "progress")).toMatchObject({ streakDays: 0 });
  });

  it("makes quizzes whose key is right", async () => {
    await call(K, "make_deck", { name: "Capitals", cards: PAIRS });
    const got = await call(K, "quiz", { deck: "capitals", count: 4 });
    expect(got["questions"]).toHaveLength(4);
    for (const q of got["questions"]) {
      expect(new Set(q["options"]).size).toBe(4);
      const want = PAIRS.find((p) => p.front === q["question"])!.back;
      expect(q["options"]["ABCD".indexOf(q["answer"])]).toBe(want);
    }
    expect(await call(K, "quiz", { deck: "capitals", kind: "short", count: 2 })).toMatchObject({
      count: 2,
    });
    await call(K, "make_deck", { name: "One", cards: [PAIRS[0]] });
    expect(await call(K, "quiz", { deck: "One" })).toMatchObject({ ok: false });
  });

  it("drafts cards from notes, reading pairs itself and saving nothing", async () => {
    const pairs = await call(K, "make_from_text", {
      text: "- Osmosis: water moves\n- Diffusion = particles spread\n",
    });
    expect(pairs).toMatchObject({
      from: "pairs",
      saved: false,
      drafts: [{ front: "Osmosis", back: "water moves" }, { front: "Diffusion" }],
    });
    expect(asked).toEqual([]);
    expect(
      await call(K, "make_from_text", {
        text: "Q: What is H2O?\nA: Water\n\nQ: What is NaCl?\nA: Salt",
      }),
    ).toMatchObject({
      drafts: [{ front: "What is H2O?", back: "Water" }, { front: "What is NaCl?" }],
    });
    chat = () => ({
      text: '[{"question":"Who?","answer":"Me"},{"front":"","back":"x"},{"front":"who?","back":"dup"}]',
    });
    file(
      "notes.txt",
      "A long paragraph about one person that has no pairs in it at all, only a story to read.",
    );
    const got = await call(K, "make_from_text", { path: "notes.txt" });
    expect(got).toMatchObject({ from: "model", drafts: [{ front: "Who?", back: "Me" }] });
    expect(fs.existsSync(path.join(root, "memory"))).toBe(false);
    expect(await call(K, "add_card", { deck: "New", cards: got["drafts"] })).toMatchObject({
      added: 1,
      newDeck: true,
    });
    expect(await call(K, "make_from_text", { path: "x.exe" })).toMatchObject({ ok: false });
    expect(await call(K, "make_from_text", {})).toMatchObject({ ok: false });
  });

  it("imports CSV and an Anki export, exports, and deletes only what is named", async () => {
    file("anki.txt", '#separator:tab\n#html:false\nchat\tcat\nchien\t"a ""good"" dog"\n\t\n');
    expect(await call(K, "import_csv", { path: "anki.txt", deck: "French" })).toMatchObject({
      added: 2,
    });
    const out = await call(K, "export_csv", { deck: "French", out: "f.csv" });
    expect(out).toMatchObject({ count: 2 });
    expect(await call(K, "import_csv", { path: "f.csv", deck: "Copy" })).toMatchObject({
      added: 2,
    });
    expect(await call(K, "import_csv", { path: "f.csv", deck: "Copy" })).toMatchObject({
      added: 0,
      duplicates: 2,
    });
    expect((await call(K, "due_today", { deck: "Copy", answers: true }))["cards"][1]["back"]).toBe(
      'a "good" dog',
    );
    expect(await call(K, "delete_card", { card: "chat" })).toMatchObject({
      ok: false,
      needsChoice: true,
    });
    expect(await call(K, "delete_deck", { deck: "French" })).toMatchObject({ ok: false, cards: 2 });
    expect(await call(K, "delete_deck", { deck: "French", withCards: true })).toMatchObject({
      ok: true,
      cards: 2,
    });
    expect(await call(K, "delete_card", { card: "chat" })).toMatchObject({ ok: true });
    expect((await call(K, "decks"))["decks"]).toMatchObject([{ name: "Copy", cards: 1 }]);
  });
});

describe("the desk toolkits, as they are really used", () => {
  const money = "productivity/money-desk";
  const PLANNER = "productivity/task-planner";
  const amounts = lib("productivity/money-desk/lib/amounts.cjs");
  const { readStatement } = lib("productivity/money-desk/lib/statement.cjs");
  const csv = require_("../../electron/csv-table.cjs") as Json;
  const read = (text: string) => readStatement(csv["parse"](text).rows) as Json;
  const brief = (got: Json) =>
    got["rows"].map((r: Json) => [r["date"], r["side"], r["amount"], r["payee"]]);

  it("takes a task for today after nine in the morning, and still refuses a time that is gone", async () => {
    for (const [text, title] of [
      ["pay bill today", "pay bill"],
      ["aaj bijli ka bill bharna hai", "bijli ka bill bharna hai"],
      ["आज दूध लाना", "दूध लाना"],
      ["15 Jan ko passport", "passport"],
    ])
      expect(await call(PLANNER, "add_task", { text }), text).toMatchObject({
        ok: true,
        task: { title, dueAt: new Date(2027, 0, 15, 18).getTime() },
      });
    clock = new Date(2027, 0, 15, 22, 5).getTime();
    expect(await call(PLANNER, "add_task", { text: "aaj diary likhna" })).toMatchObject({
      task: { dueAt: new Date(2027, 0, 15, 23, 59).getTime() },
    });
    for (const text of ["call Rahul today at 9 am", "aaj subah walk", "aaj shaam 6 baje chai"])
      expect(await call(PLANNER, "add_task", { text }), text).toMatchObject({
        ok: false,
        needsTime: true,
      });
    clock = NOW;
    for (const [text, title] of [
      ["kal ka report banao", "report banao"],
      ["book flight for 26 January", "book flight"],
      ["urgent: call bank tomorrow", "call bank"],
    ])
      expect((await call(PLANNER, "add_task", { text }))["task"]["title"]).toBe(title);
  });

  it("reads an amount that touches its mark, and the day in the same line", () => {
    for (const [text, paise] of [
      ["2.5 lakh rupaye", 25000000],
      ["250 rupees only", 25000],
      ["500/- only", 50000],
      ["Rs.500", 50000],
      ["१.५ हज़ार", 150000],
    ])
      expect(amounts["toPaise"](text), String(text)).toBe(paise);
    for (const [text, want] of [
      ["Rs.500 petrol", { paise: 50000, what: "petrol" }],
      ["Rs500 auto", { paise: 50000, what: "auto" }],
      ["chai 20rs", { paise: 2000, what: "chai" }],
      ["5 Dec ko 500 ka petrol", { paise: 50000, day: "5 Dec", what: "petrol" }],
      ["500 rent on 15/12", { paise: 50000, day: "15/12", what: "rent" }],
      ["1/2 kg paneer 90 rs", { paise: 9000, day: "", what: "1/2 kg paneer" }],
      ["Paid 500 for A4 paper", { paise: 50000, what: "A4 paper" }],
    ] as const)
      expect(amounts["readLine"](text), text).toMatchObject(want);
    expect(amounts["readLine"]("3.5kg aloo")).toHaveProperty("error");
    expect(amounts["readLine"]("coffee 120, cake 200")).toHaveProperty("error");
    expect(amounts["pastDay"]("5 dec 25", NOW)).toEqual({ iso: "2025-12-05" });
  });

  it("does not count a failed payment, an unmarked card purchase or a debit balance wrongly", async () => {
    const wallet = read(
      "Date,Activity,Source/Destination,Wallet Txn ID,Comment,Debit,Credit,Transaction Breakup,Status\n" +
        "01/12/2025 10:00,Paid,Corner Shop,1,,250,,,SUCCESS\n01/12/2025 10:05,Paid,Corner Shop,2,,250,,,FAILED\n",
    );
    expect(brief(wallet)).toEqual([["2025-12-01", "expense", 250, "Corner Shop"]]);
    expect(wallet["skipped"]).toEqual([{ row: 3, reason: "the payment did not go through" }]);
    const card = read(
      'DATE,Description,AMT,Debit / Credit\n01/12/2025,BOOK SHOP,"1,234.50",\n02/12/2025,REFUND,500.00,Cr\n',
    );
    expect(brief(card)).toEqual([
      ["2025-12-01", "expense", 1234.5, "BOOK SHOP"],
      ["2025-12-02", "income", 500, "REFUND"],
    ]);
    const overdraft = read(
      "Sl. No.,Transaction Date,Description,Amount,Dr / Cr,Balance,Dr / Cr\n" +
        "1,01-12-2025,A,1000,DR,1000,DR\n2,02-12-2025,B,5000,CR,4000,CR\n3,03-12-2025,C,5000,DR,1000,DR\n",
    );
    expect(overdraft["balance"]).toEqual({ checked: 2, agree: 2 });
    expect(Object.keys(overdraft["mapping"]).sort()).toEqual([
      "amount",
      "balance",
      "date",
      "payee",
      "type",
    ]);
  });

  it("puts a narration with a comma back together, so a debit is never read as income", () => {
    const got = read(
      "Date,Narration,Value Dat,Debit Amount,Credit Amount,Chq/Ref Number,Closing Balance\n" +
        "01/12/25,SHARMA, SONS,01/12/25,250.00,0.00,1,9750.00\n02/12/25,TOTAL ENERGIES PUMP,02/12/25,500.00,0.00,2,9250.00\n" +
        "Total,,,750.00,0.00,,\n",
    );
    expect(brief(got)).toEqual([
      ["2025-12-01", "expense", 250, "SHARMA, SONS"],
      ["2025-12-02", "expense", 500, "TOTAL ENERGIES PUMP"],
    ]);
    expect(got["balance"]).toEqual({ checked: 1, agree: 1 });
  });

  it('reads cells written as ="…" from a file, dates with a short year mark, and a transfer\'s person', async () => {
    file(
      "statement.csv",
      "Account Statement\r\nTxn Date,Value Date,Description,Debit,Credit,Balance\r\n" +
        '="01-12-2025 10:11:12",="01 Dec 2025",TO TRANSFER-UPI/DR/533/MOHAN LAL/HDFC/x,="1,250.00","","5,000.00"\r\n' +
        '"01 Dec \'25",,BY TRANSFER,,50.00,"5,050.00"\r\n',
    );
    expect(await call(money, "import_preview", { path: "statement.csv" })).toMatchObject({
      ok: true,
      count: 2,
      spent: 1250,
      received: 50,
      sample: [{ payee: "MOHAN LAL", date: "2025-12-01" }, { date: "2025-12-01" }],
      balance: { checked: 1, agree: 1 },
    });
  });

  it("makes a UPI code when an emoji sits at the length limit", async () => {
    const got = await call(money, "upi_request_qr", {
      vpa: "shop@bank",
      payeeName: "Shop",
      amount: 10,
      note: `${"x".repeat(49)}😀 a&b=c`,
    });
    expect(got).toMatchObject({ ok: true });
    expect(new URL(got["link"]).searchParams.get("tn")).toBe("x".repeat(49));
  });

  it("writes a date the way people spell it, and stops snippets that multiply", async () => {
    const { expand } = lib("productivity/snippets/lib/template.cjs");
    const fill = (text: string) => expand(text, { now: NOW })["text"];
    expect(fill("{date:dd/mm/yyyy}")).toBe("15/01/2027");
    expect(fill("{date:DD-MM-YYYY}")).toBe("15-01-2027");
    expect(fill("{date:yyyy-mm-dd}")).toBe("2027-01-15");
    expect(fill("{datetime:dd/mm/yyyy HH:mm}")).toBe("15/01/2027 10:02");
    expect(fill("{time:HH:mm}")).toBe("10:02");
    const library: Json = {
      a: "{snippet:b}".repeat(1500),
      b: "{snippet:c}".repeat(1500),
      c: "x".repeat(20000),
    };
    const got = expand("{snippet:a}", { now: NOW, snippet: (name: string) => library[name] });
    expect(got["problems"]).toContain("it grows too large to fill");
    expect(got["text"]).toBe("");
  });

  it("finds people whose name is only signs, or whose number is said in Hindi digits", async () => {
    const C = "productivity/contacts";
    expect(await call(C, "add", { name: "❤️", phone: "9876500001" })).toMatchObject({ ok: true });
    expect(await call(C, "add", { name: "🌸", phone: "9876500002" })).toMatchObject({ ok: true });
    expect(await call(C, "add", { name: "Gyan Prakash", phone: "9876500003" })).toMatchObject({
      ok: true,
    });
    expect((await call(C, "show", { name: "🌸" }))["contact"]["phones"]).toMatchObject([
      { number: "+919876500002" },
    ]);
    expect((await call(C, "find", { name: "ज्ञान" }))["contacts"]).toMatchObject([
      { name: "Gyan Prakash" },
    ]);
    expect((await call(C, "find", { name: "९८७६५०००१" }))["count"]).toBe(0);
    expect((await call(C, "find", { name: "९८७६५००००१" }))["contacts"]).toMatchObject([
      { name: "❤️" },
    ]);
  });

  it("reads a hostile contact file and a wall of questions in a moment", () => {
    const { parseVcards } = lib("productivity/contacts/lib/vcard.cjs");
    const { pairsIn } = lib("knowledge/study-cards/lib/study-cards.cjs");
    const began = Date.now();
    const got = parseVcards(
      `BEGIN:VCARD\nFN:A\nTEL${";a".repeat(100000)};CELL:9876500001\n` +
        `NOTE;ENCODING=QUOTED-PRINTABLE:a=\n${`${"b".repeat(60)}=\n`.repeat(60000)}\nEND:VCARD`,
    );
    expect(got["contacts"]).toMatchObject([{ name: "A", phones: [{ kind: "mobile" }] }]);
    expect(pairsIn("Q: abc\n".repeat(60000))).toEqual([]);
    // Before, each of the three alone took minutes.
    expect(Date.now() - began).toBeLessThan(30_000);
    expect(pairsIn("Q1. What is\nthe capital?\n\nA: Delhi\nQ: open\nQ: 2+2?\nAns: 4")).toEqual([
      { front: "What is\nthe capital?", back: "Delhi" },
      { front: "2+2?", back: "4" },
    ]);
  });

  it("uses the separator the card file names, and never exports a formula", async () => {
    const K = "knowledge/study-cards";
    file("a.txt", "#separator:tab\r\n#html:false\r\nred, blue, green\tcolours\r\n=1+1\t-5\r\n");
    expect(await call(K, "import_csv", { path: "a.txt", deck: "Mix" })).toMatchObject({ added: 2 });
    expect(await call(K, "export_csv", { deck: "Mix", out: "m.csv" })).toMatchObject({ ok: true });
    const text = fs.readFileSync(path.join(root, "m.csv"), "utf8");
    expect(text).toContain("'=1+1,'-5");
    await call(K, "import_csv", { path: "m.csv", deck: "Back" });
    const back = await call(K, "due_today", { deck: "Back", answers: true });
    expect(back["cards"].map((c: Json) => [c["front"], c["back"]])).toEqual([
      ["red, blue, green", "colours"],
      ["=1+1", "-5"],
    ]);
  });
});

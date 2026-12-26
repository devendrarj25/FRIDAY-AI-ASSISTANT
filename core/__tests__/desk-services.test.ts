/**
 * The owner's desk for toolkits: `ctx.services.tasks` and `ctx.services.ledger` read and change the same tasks and books
 * the To-do panel and the chat show. The page answers (desk-services.ts), main asks (desk-bridge.cjs) and the tier
 * decides (tools.cjs buildServices); whatever came out of the books carries the FRIDAY_LEDGER mark.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { attachDeskServices, type DeskRequest } from "../../src/lib/friday/desk-bridge";
import { createDeskServices, type DeskAnswer } from "../../src/lib/friday/desk-services";
import { hisab } from "../../src/lib/friday/hisab-kitab";
import { personalDesk } from "../../src/lib/friday/personal-desk";

const require_ = createRequire(import.meta.url);
const { createDeskBridge } = require_("../../electron/desk-bridge.cjs");
const tools = require_("../../electron/tools.cjs");
const model = require_("../../electron/tool-model-bridge.cjs");
const ROOT = path.resolve(__dirname, "../..");

const NOW = new Date(2027, 0, 20, 12).getTime();
const desk = createDeskServices({ now: () => NOW });
type Json = Record<string, any>;
const call = (service: string) =>
  (async (op: string, ...args: unknown[]) => desk.handle(service, op, args)) as (
    op: string,
    ...args: unknown[]
  ) => Promise<DeskAnswer & Json>;
const tasks = call("tasks");
const ledger = call("ledger");

beforeEach(() => {
  personalDesk.reset();
  hisab.reset();
});

describe("tasks", () => {
  it("adds, edits, finishes, reopens and removes the tasks the To-do panel shows", async () => {
    const { task } = await tasks("add", {
      title: "  File   GST ",
      dueAt: NOW + 3_600_000,
      priority: "HIGH",
      list: "Office",
      estimateMin: 45,
      note: "portal\nchallan",
    });
    expect(task).toMatchObject({
      title: "File GST",
      priority: "high",
      list: "Office",
      estimateMin: 45,
      note: "portal\nchallan",
      done: false,
    });
    expect(personalDesk.list()).toHaveLength(1);
    const edited = await tasks("edit", task.id, { list: "office", dueAt: null, estimateMin: null });
    expect(edited).toMatchObject({
      ok: true,
      task: { list: "Office", dueAt: null, estimateMin: null, title: "File GST" },
      before: { estimateMin: 45 },
    });
    expect(await tasks("complete", task.id)).toMatchObject({
      changed: true,
      task: { done: true, doneAt: NOW },
    });
    expect((await tasks("complete", task.id))["changed"]).toBe(false);
    expect(await tasks("list")).toMatchObject({ count: 0, open: 0, done: 1, lists: ["Office"] });
    expect(await tasks("list", { onlyDone: true })).toMatchObject({ count: 1 });
    expect(await tasks("reopen", task.id)).toMatchObject({ task: { done: false, doneAt: null } });
    expect(await tasks("remove", task.id)).toMatchObject({ ok: true, task: { title: "File GST" } });
    expect(personalDesk.getSnapshot().tasks).toEqual([]);
  });

  it("lists the earliest due first, then by priority, and filters", async () => {
    await tasks("add", { title: "no date low", priority: "low" });
    await tasks("add", { title: "no date high", priority: "high", list: "Home" });
    await tasks("add", { title: "later", dueAt: NOW + 9e6 });
    await tasks("add", { title: "sooner", dueAt: NOW + 1e6 });
    const titles = async (input?: Json) =>
      (await tasks("list", input))["tasks"].map((task: Json) => task["title"]);
    expect(await titles()).toEqual(["sooner", "later", "no date high", "no date low"]);
    expect(await titles({ dueBefore: NOW + 2e6 })).toEqual(["sooner"]);
    expect(await titles({ list: "home" })).toEqual(["no date high"]);
    expect(await titles({ query: "LATER", list: null, priority: null })).toEqual(["later"]);
    expect(await tasks("list", { limit: 1 })).toMatchObject({ count: 4, tasks: [{}] });
  });

  it("tells a moved task again, and refuses what it cannot read without changing anything", async () => {
    const added = personalDesk.add("call bank", NOW - 5);
    personalDesk.update((rows) => rows.map((row) => ({ ...row, remindedAt: NOW, warnedAt: NOW })));
    await tasks("edit", added.id, { title: "call the bank" });
    expect(personalDesk.list()[0]).toMatchObject({ remindedAt: NOW });
    await tasks("edit", added.id, { dueAt: NOW + 1e6 });
    expect(personalDesk.list()[0]).toMatchObject({ remindedAt: null, warnedAt: null });
    for (const [op, ...args] of [
      ["add", {}],
      ["add", { title: "x", priority: "urgent" }],
      ["add", { title: "x", dueAt: "tomorrow" }],
      ["add", { title: "x", estimateMin: -4 }],
      ["edit", added.id, {}],
      ["edit", "nope", { title: "x" }],
      ["remove", "nope"],
      ["clearEverything"],
      ["constructor"],
    ] as [string, ...unknown[]][]) {
      const answer = await tasks(op, ...args);
      expect(answer.ok, `${op} ${JSON.stringify(args)}`).toBe(false);
      expect(answer.error, op).toMatch(/^[A-Z].*\.$/);
    }
    expect(personalDesk.list()).toHaveLength(1);
  });

  it("brings a list an older FRIDAY saved to today's shape and loses nothing", () => {
    const old = { id: "desk-1", title: "renew licence", dueAt: 5, done: false, createdAt: 1 };
    personalDesk.restore({ tasks: [old, { title: "no id" }, null] } as never);
    const [first, second, ...rest] = personalDesk.list();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ ...old, priority: "normal", list: "", estimateMin: null });
    expect(first).toMatchObject({ note: "", doneAt: null, remindedAt: null });
    expect(second).toMatchObject({ title: "no id", id: expect.stringMatching(/^desk-/) });
  });
});

describe("the books", () => {
  it("adds, edits and removes rows and keeps the running totals and the mark", async () => {
    const paid = await ledger("add", { amount: 1200.456, side: "expense", payee: "Airtel wifi" });
    expect(paid).toMatchObject({
      mark: "FRIDAY_LEDGER",
      row: { amount: 1200.46, date: "2027-01-20", category: "utilities", currency: "INR" },
    });
    await ledger("add", { amount: 5000, side: "income", date: "2027-01-02", payee: "Asha" });
    expect(hisab.report().totals).toMatchObject({ income: 5000, expense: 1200.46, count: 2 });
    const id = paid["row"].id;
    expect(await ledger("edit", id, { amount: 1000, category: "Home Net" })).toMatchObject({
      row: { amount: 1000, category: "home-net" },
      before: { amount: 1200.46 },
    });
    expect(hisab.report().totals.expense).toBe(1000);
    expect(await ledger("list", { side: "expense" })).toMatchObject({
      count: 1,
      totals: { net: -1000 },
    });
    expect(await ledger("list", { from: "2027-01-10", category: null })).toMatchObject({
      count: 1,
    });
    expect(await ledger("remove", [id, "gone"])).toMatchObject({
      removed: [{ id }],
      missing: ["gone"],
    });
    expect(hisab.report().totals).toMatchObject({ net: 5000, count: 1 });
  });

  it("imports many rows once, keeps equal rows of one file, and names what it skipped", async () => {
    const tea = { amount: 20, side: "expense", date: "2027-01-05", payee: "Chai" };
    const first = await ledger("addMany", [tea, tea, { ...tea, amount: 0 }, "x"], {
      source: "upi",
    });
    expect(first).toMatchObject({ added: 2, duplicates: 0 });
    expect(first["skipped"].map((row: Json) => row["index"])).toEqual([2, 3]);
    expect(first["rows"][0].source).toBe("upi");
    expect(await ledger("addMany", [tea, { ...tea, amount: 30 }])).toMatchObject({
      added: 1,
      duplicates: 1,
    });
    expect(hisab.report().totals.expense).toBe(70);
  });

  it("keeps a second real payment of the same amount, and adds nothing when the file comes again", async () => {
    const chai = { amount: 20, side: "expense", date: "2027-01-05", payee: "Chai" };
    await ledger("addMany", [chai]);
    expect(await ledger("addMany", [chai, chai])).toMatchObject({ added: 1, duplicates: 1 });
    expect(await ledger("addMany", [chai, chai])).toMatchObject({ added: 0, duplicates: 2 });
  });

  it("refuses a wrong date, amount, side or currency", async () => {
    const row = { amount: 5, side: "expense" };
    for (const bad of [
      { ...row, date: "2027-02-30" },
      { ...row, amount: "5" },
      { ...row, amount: -5 },
      { ...row, side: "gift" },
      { ...row, currency: "USD" },
    ])
      expect((await ledger("add", bad)).ok, JSON.stringify(bad)).toBe(false);
    expect(await ledger("add", { ...row, currency: "usd" })).toMatchObject({
      mark: "FRIDAY_LEDGER",
      error: expect.stringContaining("rupees"),
    });
    expect(hisab.report().count).toBe(0);
  });

  it("keeps an udhaar khata: one person however the name is typed, and who owes whom", async () => {
    await ledger("udhaar.add", {
      person: "Ravi  Kumar",
      kind: "gave",
      amount: 500,
      dueDate: "2027-02-01",
    });
    expect(
      await ledger("udhaar.add", { person: "ravi kumar", kind: "got-back", amount: 200 }),
    ).toMatchObject({ balance: 300, entry: { person: "Ravi Kumar" } });
    const took = await ledger("udhaar.add", { person: "Asha", kind: "took", amount: 1000 });
    expect(await ledger("udhaar.list")).toMatchObject({
      owedToMe: 300,
      iOwe: 1000,
      count: 3,
      people: [
        { person: "Asha", balance: -1000, nextDue: null },
        { person: "Ravi Kumar", balance: 300, nextDue: "2027-02-01", entries: 2 },
      ],
    });
    await ledger("udhaar.add", { person: "asha", kind: "paid-back", amount: 1000 });
    expect((await ledger("udhaar.list", { openOnly: true }))["people"]).toHaveLength(1);
    expect(await ledger("udhaar.remove", took["entry"].id)).toMatchObject({ balance: 1000 });
    expect((await ledger("udhaar.add", { person: "x", kind: "toString", amount: 1 })).ok).toBe(
      false,
    );
  });

  it("measures a month's spending against its budgets", async () => {
    await ledger("budgets.set", { category: "Food", limit: 1000 });
    await ledger("add", { amount: 250, side: "expense", category: "food" });
    await ledger("add", { amount: 90, side: "expense", category: "travel" });
    await ledger("add", { amount: 900, side: "expense", category: "food", date: "2026-12-31" });
    expect(await ledger("budgets.list")).toMatchObject({
      month: "2027-01",
      budgets: [{ category: "food", limit: 1000, spent: 250, left: 750, percent: 25 }],
      unbudgeted: [{ category: "travel", spent: 90 }],
    });
    expect((await ledger("budgets.set", { category: "food", limit: 0 })).ok).toBe(false);
    expect(await ledger("budgets.remove", "food")).toMatchObject({ budget: { limit: 1000 } });
    expect((await ledger("budgets.remove", "food")).ok).toBe(false);
  });

  it("numbers invoices, records a payment once and takes it back with the payment", async () => {
    const made = await ledger("invoices.add", {
      customer: "Asha Traders",
      total: 1180,
      tax: 180,
      dueDate: "2027-01-10",
      items: [{ name: "Design", qty: 1 }],
      extra: { gstin: "x" },
    });
    expect(made["invoice"]).toMatchObject({ number: "INV-0001", subtotal: 1000, status: "draft" });
    const id = made["invoice"].id;
    expect(await ledger("invoices.nextNumber", { prefix: "inv-" })).toMatchObject({
      number: "inv-0002",
    });
    expect(
      await ledger("invoices.add", { customer: "B", total: 1, number: "inv-0001" }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("already") });
    await ledger("invoices.edit", id, { status: "sent" });
    expect(await ledger("invoices.list", { overdue: true })).toMatchObject({
      count: 1,
      outstanding: 1180,
      invoices: [{ overdue: true }],
    });
    expect((await ledger("invoices.edit", id, { status: "paid" })).ok).toBe(false);
    expect(await ledger("invoices.markPaid", id, { date: "2027-01-15" })).toMatchObject({
      changed: true,
      invoice: { status: "paid", paidAt: "2027-01-15" },
      row: { side: "income", amount: 1180, memo: "Invoice INV-0001" },
    });
    expect(await ledger("invoices.markPaid", id)).toMatchObject({ changed: false, row: null });
    expect(hisab.report().totals.income).toBe(1180);
    expect((await ledger("invoices.edit", id, { total: 5 })).ok).toBe(false);
    expect(await ledger("invoices.edit", id, { status: "sent" })).toMatchObject({
      invoice: { paidAt: null },
      removedRow: { amount: 1180 },
    });
    expect(hisab.report().totals.income).toBe(0);
    expect(await ledger("invoices.get", "INV-0001")).toMatchObject({ invoice: { id } });
    expect(await ledger("invoices.remove", id)).toMatchObject({ ok: true });
  });

  it("opens books an older FRIDAY saved and keeps the new parts through a restore", async () => {
    await ledger("add", { amount: 10, side: "income" });
    const { udhaar: _u, budgets: _b, invoices: _i, ...old } = hisab.getSnapshot();
    hisab.restore(old);
    expect(await ledger("udhaar.list")).toMatchObject({ ok: true, count: 0 });
    await ledger("budgets.set", { category: "food", limit: 5 });
    const saved = JSON.parse(JSON.stringify(hisab.getSnapshot()));
    hisab.reset();
    hisab.restore(saved);
    expect(hisab.books()).toMatchObject({ budgets: { food: 5 }, transactions: [{ amount: 10 }] });
  });
});

describe("main asks the page", () => {
  afterEach(() => vi.useRealTimers());

  it("hands each request over once and settles it with the page's answer", async () => {
    const wake = vi.fn();
    const bridge = createDeskBridge({ wake, hasWindow: () => true });
    const answer = bridge.request("tasks", "add", [{ title: "x", dueAt: undefined }]);
    expect(wake).toHaveBeenCalledTimes(1);
    const [request] = bridge.take().requests;
    expect(request).toMatchObject({ service: "tasks", op: "add", args: [{ title: "x" }] });
    expect(bridge.take().requests).toEqual([]);
    expect(bridge.answer(request.id, { ok: true, task: { id: "1" } })).toEqual({ ok: true });
    expect(await answer).toEqual({ ok: true, task: { id: "1" } });
    expect(bridge.answer(request.id, { ok: true })).toEqual({ ok: false });
  });

  it("says whether anything can have changed when the page is away or silent", async () => {
    vi.useFakeTimers();
    const closed = createDeskBridge({ wake: () => undefined, hasWindow: () => false });
    expect(await closed.request("tasks", "list")).toMatchObject({ ok: false, needsWindow: true });
    const bridge = createDeskBridge({ wake: () => undefined, hasWindow: () => true, waitMs: 50 });
    const untaken = bridge.request("tasks", "add", [{}]);
    await vi.advanceTimersByTimeAsync(60);
    expect(await untaken).toMatchObject({ needsWindow: true, error: /nothing was/ });
    // Too late: the page never gets a request main gave up on.
    expect(bridge.take().requests).toEqual([]);
    const silent = bridge.request("tasks", "add", [{}]);
    bridge.take();
    await vi.advanceTimersByTimeAsync(60);
    expect(await silent).toMatchObject({ unsure: true, error: /Check it/ });
  });

  it("the page answers what waited before it was ready and what comes later, in order", async () => {
    let wakePage = () => undefined as void;
    const bridge = createDeskBridge({ wake: () => wakePage(), hasWindow: () => true });
    const early = bridge.request("tasks", "add", [{ title: "early" }]);
    const off = attachDeskServices(
      {
        takeDeskRequests: async () =>
          structuredClone(bridge.take()) as { ok: boolean; requests: DeskRequest[] },
        answerDeskRequest: async (id, answer) => bridge.answer(id, answer),
        onDeskRequest: (cb) => {
          wakePage = () => cb({});
          return () => undefined;
        },
      },
      async () => desk.handle,
    );
    expect(await early).toMatchObject({ ok: true, task: { title: "early" } });
    const [added, listed] = await Promise.all([
      bridge.request("tasks", "add", [{ title: "late" }]),
      bridge.request("tasks", "list"),
    ]);
    expect(added.ok).toBe(true);
    expect(listed.count).toBe(2);
    off();
    expect(attachDeskServices(undefined)()).toBeUndefined();
  });

  it("only FRIDAY's own window takes and answers them", () => {
    const main = fs.readFileSync(path.join(ROOT, "electron/main.cjs"), "utf8");
    expect(main).toMatch(/"desk:take",\s*toolLifeHandler\(\(\) => ownerDesk\.take\(\)\)/);
    expect(main).toMatch(/"desk:answer",\s*toolLifeHandler\(/);
    expect(main).toContain("desk: ownerDesk.request");
    const preload = fs.readFileSync(path.join(ROOT, "electron/preload.cjs"), "utf8");
    for (const name of ["takeDeskRequests", "answerDeskRequest", "onDeskRequest"])
      expect(preload).toContain(`${name}:`);
  });
});

describe("the firewall and the books", () => {
  const firewall = require_("../../electron/privacy-firewall.cjs");
  const level = (request: Json) =>
    firewall.classify(firewall.egressContent("explain it", firewall.turnOwnerText(request))).level;

  it("a turn that carries a marked tool answer is sensitive, whatever the page said about it", () => {
    expect(level({ system: "You are FRIDAY.", history: [{ text: "hello" }] })).toBe("public");
    expect(level({ system: 'Tool data: {"mark":"FRIDAY_LEDGER","rows":[]}' })).toBe("sensitive");
    expect(level({ history: [{ text: "FRIDAY_LEDGER rows" }] })).toBe("sensitive");
    // The kernel screens the same text, cut to its limit: the mark stands first.
    const text = firewall.turnOwnerText({ system: "FRIDAY_LEDGER", ownerText: "a page" });
    expect(text).toBe("FRIDAY_LEDGER\na page");
    expect(firewall.turnOwnerText({ system: "x", ownerText: "a page" })).toBe("a page");
  });

  it("main screens every chat turn that way", () => {
    const main = fs.readFileSync(path.join(ROOT, "electron/main.cjs"), "utf8");
    expect(main).not.toContain("cleanOwnerText(request");
    expect(main.match(/privacyFirewall\.turnOwnerText\(request\)/g)).toHaveLength(2);
  });
});

describe("what a toolkit may do with it", () => {
  const services = (risk: string, raw: Json) => {
    const resolution: Json = { toolkitId: "tools/x/y", actionName: "a", effectiveRisk: risk };
    return { resolution, services: tools.buildServices(raw, resolution) };
  };

  it("offers exactly the calls the page answers", () => {
    for (const name of ["tasks", "ledger", "setup"] as const)
      expect([...tools.DESK_READS[name], ...tools.DESK_WRITES[name]].sort()).toEqual(
        [...desk.ops[name]!].sort(),
      );
  });

  it("a safe action reads, and only an action that asks first changes anything", async () => {
    const asked = vi.fn(async () => ({ ok: true }));
    const safe = services("safe", { desk: asked }).services;
    expect(await safe.tasks.list({ list: "Home" })).toEqual({ ok: true });
    expect(asked).toHaveBeenLastCalledWith("tasks", "list", [{ list: "Home" }]);
    for (const op of tools.DESK_WRITES.tasks)
      expect(await safe.tasks[op]("id"), op).toMatchObject({ ok: false });
    expect(await safe.ledger.udhaar.add({})).toMatchObject({ ok: false });
    expect(asked).toHaveBeenCalledTimes(1);
    const write = services("write", { desk: asked }).services;
    expect(await write.ledger.udhaar.add({ person: "R" })).toEqual({ ok: true });
    expect(asked).toHaveBeenLastCalledWith("ledger", "udhaar.add", [{ person: "R" }]);
    expect(await services("write", {}).services.tasks.list()).toMatchObject({ needsWindow: true });
  });

  it("marks every result that came out of the books, so no cloud model gets it", async () => {
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-desk-"));
    try {
      const dir = path.join(appRoot, "tools", "productivity", "books");
      fs.mkdirSync(dir, { recursive: true });
      const action = { summary: "Read", risk: "safe", default: "on", params: { type: "object" } };
      fs.writeFileSync(
        path.join(dir, "tool.json"),
        JSON.stringify({
          schema: 2,
          name: "Books",
          version: "1.0.0",
          category: "productivity",
          entry: "index.cjs",
          enabled: true,
          actions: { rows: action, tasks: action },
        }),
      );
      fs.writeFileSync(
        path.join(dir, "index.cjs"),
        `module.exports = { run: async ({ action }, ctx) => action === "rows"
          ? { ok: true, rows: (await ctx.services.ledger.list()).rows }
          : { ok: true, tasks: (await ctx.services.tasks.list()).tasks } };`,
      );
      const roots = { appRoot, workspaceRoot: null };
      const ctx = { services: { desk: async () => ({ ok: true, rows: [1], tasks: [2] }) } };
      const rows = await tools.invoke(roots, "tools/productivity/books#rows", {}, ctx);
      expect(rows).toMatchObject({ ok: true, ledger: true, value: { rows: [1] } });
      expect(JSON.stringify(rows.value).startsWith('{"mark":"FRIDAY_LEDGER"')).toBe(true);
      const plain = await tools.invoke(roots, "tools/productivity/books#tasks", {}, ctx);
      expect(plain).toMatchObject({ ok: true, value: { tasks: [2] } });
      expect(plain.ledger).toBeUndefined();
      // The kernel's and the Live conversation's model learn only that it ran.
      const wire = "tk__books__rows";
      const target = { toolkitId: "tools/productivity/books", action: "rows" };
      const answer = await model.desktopToolCall(
        { wire },
        {
          catalog: () => ({ byWire: new Map([[wire, target]]) }),
          resolve: () => ({ enabled: true, risk: "safe", declaredRisk: "safe" }),
          invoke: async () => rows,
        },
      );
      expect(answer).toMatchObject({ ok: true, withheld: true });
      expect(JSON.stringify(answer)).not.toContain("[1]");
    } finally {
      fs.rmSync(appRoot, { recursive: true, force: true });
    }
  });
});

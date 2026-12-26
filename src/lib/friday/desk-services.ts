/**
 * FRIDAY · desk services
 *
 * What a shipped toolkit may do with the owner's tasks (personal-desk.ts) and books (hisab-kitab.ts): the same rows the
 * To-do panel and the chat show, so there is one list and one ledger. The main process asks (electron/desk-bridge.cjs),
 * after its own gate; every answer is plain data, every refusal a sentence the owner can read. The books carry the
 * FRIDAY_LEDGER mark in every answer, so the privacy firewall keeps them off a cloud model.
 */
import {
  hisab,
  nextBookId,
  type Books,
  type InvoiceRecord,
  type InvoiceStatus,
  type UdhaarEntry,
} from "./hisab-kitab";
import {
  LEDGER_MARK,
  categorise,
  isoDate,
  profitAndLoss,
  roundMoney,
  slugCategory,
  type MoneyTxn,
} from "./owner-work-logic";
import { personalDesk, settleTask, type DeskTask, type TaskPriority } from "./personal-desk";
import { parseRecurrence } from "./speech-parse";
import { repeatWords } from "./task-words";

export type DeskAnswer = { ok: boolean; error?: string; [key: string]: unknown };
type Input = Record<string, unknown>;

/** A refusal: its message is the sentence the owner reads. */
class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

const MAX_AMOUNT = 1e12;
const MAX_ROWS_PER_CALL = 5_000;

const isObject = (value: unknown): value is Input =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const object = (value: unknown): Input => (isObject(value) ? value : {});
/** The caller gave a value for it. A null only counts where it clears something (`said`). */
const has = (input: Input, key: string) => input[key] !== undefined && input[key] !== null;
const said = (input: Input, key: string) => input[key] !== undefined;
const words = (value: unknown, max: number) =>
  (typeof value === "string" || typeof value === "number" ? String(value) : "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
/** A note keeps its line breaks. */
const longText = (value: unknown, max: number) =>
  (typeof value === "string" ? value : "").trim().slice(0, max);
const lower = (value: unknown) => words(value, 200).toLowerCase();
const limitOf = (value: unknown, usual: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(Number(value)) || usual));

function moment(value: unknown, what: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return refuse(`${what} is not a moment I can read.`);
  return Math.round(value);
}

function money(value: unknown, what = "The amount", zero = false): number {
  const amount = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT)
    return refuse(`${what} must be a number above zero.`);
  const rounded = roundMoney(amount);
  if (!zero && rounded <= 0) return refuse(`${what} must be a number above zero.`);
  return rounded;
}

/** A real calendar date as YYYY-MM-DD. */
function calendarDate(value: unknown, what = "The date"): string {
  const text = words(value, 40);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
  if (!date || isoDate(date) !== text)
    return refuse(`${what} must be a real date like 2027-01-31.`);
  return text;
}

const dateOr = (value: unknown, fallback: string, what?: string) =>
  value === undefined || value === null || value === "" ? fallback : calendarDate(value, what);
const dateOrNull = (value: unknown, what: string) =>
  value === undefined || value === null || value === "" ? null : calendarDate(value, what);

const byId = <T extends { id: string }>(rows: T[], id: unknown, what: string): T =>
  rows.find((row) => row.id === words(id, 120)) ?? refuse(`There is no ${what} with that id.`);

// ------------------------------------------------------------------------------------------------------- tasks

const PRIORITIES: TaskPriority[] = ["high", "normal", "low"];

function priorityOf(value: unknown): TaskPriority {
  const wanted = lower(value) as TaskPriority;
  return PRIORITIES.includes(wanted) ? wanted : refuse("The priority is high, normal or low.");
}

function minutesOf(value: unknown): number | null {
  if (value === null || value === "") return null;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 90)
    return refuse("The estimate is a number of minutes above zero.");
  return Math.round(minutes);
}

type TaskFields = Pick<
  DeskTask,
  | "title"
  | "dueAt"
  | "priority"
  | "list"
  | "estimateMin"
  | "note"
  | "project"
  | "waitingOn"
  | "day"
  | "repeat"
  | "steps"
>;

/** The steps of a task from plain titles; one that is there already keeps its tick. */
function stepRows(value: unknown, before: DeskTask["steps"] = []): DeskTask["steps"] {
  if (!Array.isArray(value)) return refuse("The steps are a list of short lines.");
  return value
    .map((step) => words(isObject(step) ? step["title"] : step, 200))
    .filter(Boolean)
    .slice(0, 50)
    .map((title) => {
      const known = before.find((step) => step.title.toLowerCase() === title.toLowerCase());
      return known ?? { id: `step-${crypto.randomUUID()}`, title, done: false };
    });
}

/** "every monday 9 am" or null to stop repeating. */
function repeatOf(value: unknown): DeskTask["repeat"] {
  if (value === null || value === "") return null;
  const rule = parseRecurrence(words(value, 120));
  return (
    rule ?? refuse("Say the repeat like “every day”, “every monday” or “every month on the 5th”.")
  );
}

/** The fields of a task the caller gave, checked. `null` clears a time or an estimate. */
function taskFields(input: Input, tasks: DeskTask[], before?: DeskTask): Partial<TaskFields> {
  const out: Partial<TaskFields> = {};
  if (has(input, "title"))
    out.title = words(input["title"], 200) || refuse("Say what needs doing first.");
  if (said(input, "dueAt")) out.dueAt = moment(input["dueAt"], "The due time");
  if (has(input, "priority")) out.priority = priorityOf(input["priority"]);
  if (said(input, "estimateMin")) out.estimateMin = minutesOf(input["estimateMin"]);
  if (has(input, "note")) out.note = longText(input["note"], 2_000);
  if (has(input, "list")) {
    // "office" joins the list "Office" instead of making a second one.
    out.list = sameName(listNames(tasks), words(input["list"], 60));
  }
  if (has(input, "project"))
    out.project = sameName(projectNames(tasks), words(input["project"], 80));
  if (has(input, "waitingOn")) out.waitingOn = words(input["waitingOn"], 80);
  if (said(input, "day")) out.day = dateOrNull(input["day"], "The day");
  if (said(input, "repeat")) out.repeat = repeatOf(input["repeat"]);
  if (has(input, "steps")) out.steps = stepRows(input["steps"], before?.steps);
  return out;
}

const listNames = (tasks: DeskTask[]) =>
  [...new Set(tasks.map((task) => task.list).filter(Boolean))].sort((a, b) => a.localeCompare(b));

const projectNames = (tasks: DeskTask[]) => [
  ...new Set(tasks.map((task) => task.project).filter(Boolean)),
];

const sameName = (known: string[], name: string) =>
  known.find((one) => one.toLowerCase() === name.toLowerCase()) ?? name;

const plainTask = ({ remindedAt: _told, warnedAt: _warned, ...task }: DeskTask) => ({
  ...task,
  ...(task.repeat ? { repeats: repeatWords(task.repeat) } : {}),
});

const taskOrder = (a: DeskTask, b: DeskTask) =>
  Number(a.done) - Number(b.done) ||
  (a.done
    ? (b.doneAt ?? 0) - (a.doneAt ?? 0)
    : (a.dueAt ?? Infinity) === (b.dueAt ?? Infinity)
      ? PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority)
      : (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)) ||
  b.createdAt - a.createdAt;

type Desk = Pick<typeof personalDesk, "ready" | "getSnapshot" | "add" | "update"> &
  Partial<Pick<typeof personalDesk, "edit" | "settle" | "remove">>;
type Ledger = Pick<typeof hisab, "ready" | "books" | "update">;
type Op = (...args: unknown[]) => DeskAnswer | Promise<DeskAnswer>;

function taskOps(desk: Desk, now: () => number): Record<string, Op> {
  const all = () => desk.getSnapshot().tasks;
  const find = (id: unknown) => byId(all(), id, "task");
  const change = (id: unknown, patch: Partial<DeskTask>) => {
    if (desk.edit) return desk.edit(String(id), patch) ?? refuse("There is no task with that id.");
    const next = { ...find(id), ...patch };
    desk.update((tasks) => tasks.map((task) => (task.id === next.id ? next : task)));
    return next;
  };
  const finish = (id: unknown, done: boolean) => {
    const task = find(id);
    if (task.done === done) return { ok: true, task: plainTask(task), changed: false };
    if (desk.settle) desk.settle(task.id, done, now());
    else desk.update((tasks) => settleTask(tasks, task.id, done, now()));
    const settled = find(id);
    const next = done && settled.nextId ? all().find((row) => row.id === settled.nextId) : null;
    return {
      ok: true,
      task: plainTask(settled),
      changed: true,
      ...(next ? { next: plainTask(next) } : {}),
    };
  };
  return {
    list(raw) {
      const input = object(raw);
      const tasks = all();
      const query = lower(input["query"]);
      const list = has(input, "list") ? lower(input["list"]) : null;
      const priority = has(input, "priority") ? priorityOf(input["priority"]) : null;
      const project = lower(input["project"]);
      const before = moment(input["dueBefore"], "The due time");
      const after = moment(input["dueAfter"], "The due time");
      const found = tasks
        .filter(
          (task) =>
            (input["onlyDone"] === true
              ? task.done
              : input["includeDone"] === true || !task.done) &&
            (list === null || task.list.toLowerCase() === list) &&
            (!priority || task.priority === priority) &&
            (!project || task.project.toLowerCase() === project) &&
            (!query ||
              `${task.title}\n${task.note}\n${task.project}\n${task.waitingOn}\n${task.steps.map((step) => step.title).join("\n")}`
                .toLowerCase()
                .includes(query)) &&
            (before === null || (task.dueAt !== null && task.dueAt < before)) &&
            (after === null || (task.dueAt !== null && task.dueAt >= after)),
        )
        .sort(taskOrder);
      const done = tasks.filter((task) => task.done).length;
      return {
        ok: true,
        tasks: found.slice(0, limitOf(input["limit"], 200, 2_000)).map(plainTask),
        count: found.length,
        lists: listNames(tasks),
        projects: projectNames(tasks),
        open: tasks.length - done,
        done,
      };
    },
    get: (id) => ({ ok: true, task: plainTask(find(id)) }),
    add(raw) {
      const { title, dueAt, ...extra } = taskFields(object(raw), all());
      if (!title) return refuse("Say what needs doing first.");
      return { ok: true, task: plainTask(desk.add(title, dueAt ?? null, extra)) };
    },
    edit(id, raw) {
      const before = find(id);
      const patch = taskFields(object(raw), all(), before);
      if (!Object.keys(patch).length) return refuse("Say what to change.");
      // A new time is told again when it comes.
      const again =
        patch.dueAt !== undefined && patch.dueAt !== before.dueAt
          ? { remindedAt: null, warnedAt: null }
          : {};
      const task = change(id, { ...patch, ...again });
      return { ok: true, task: plainTask(task), before: plainTask(before) };
    },
    /** Tick, untick or add one step of a task. */
    step(id, raw) {
      const task = find(id);
      const input = object(raw);
      const title = words(input["title"], 200);
      if (!title) return refuse("Say which step.");
      const hit =
        task.steps.find((step) => step.title.toLowerCase() === title.toLowerCase()) ??
        task.steps.find((step) => step.title.toLowerCase().includes(title.toLowerCase()));
      if (!hit && input["add"] !== true)
        return refuse(`“${task.title}” has no step like “${title}”.`);
      const steps = hit
        ? task.steps.map((step) =>
            step.id === hit.id ? { ...step, done: input["done"] !== false } : step,
          )
        : [...task.steps, ...stepRows([title])];
      return { ok: true, task: plainTask(change(id, { steps })) };
    },
    complete: (id) => finish(id, true),
    reopen: (id) => finish(id, false),
    remove(id) {
      const gone = find(id);
      if (desk.remove) desk.remove(gone.id);
      else desk.update((tasks) => tasks.filter((task) => task.id !== gone.id));
      return { ok: true, task: plainTask(gone) };
    },
  };
}

// ------------------------------------------------------------------------------------------------------ ledger

const newestFirst = (a: { date: string }, b: { date: string }) => b.date.localeCompare(a.date);
const within = (date: string, from: string | null, to: string | null) =>
  (!from || date >= from) && (!to || date <= to);
const range = (input: Input) => ({
  from: dateOrNull(input["from"], "The start date"),
  to: dateOrNull(input["to"], "The end date"),
});

function rupees(value: unknown): void {
  if (value !== undefined && value !== null && lower(value) !== "" && lower(value) !== "inr")
    refuse("The books are kept in rupees. Convert the amount to INR first.");
}

function sideOf(value: unknown): MoneyTxn["side"] {
  const side = lower(value);
  return side === "income" || side === "expense"
    ? side
    : refuse("Say whether it is income or an expense.");
}

function newRow(raw: unknown, today: string, source: string): MoneyTxn {
  if (!isObject(raw)) return refuse("It is not a row.");
  rupees(raw["currency"]);
  const payee = words(raw["payee"], 200) || "(unnamed)";
  const memo = words(raw["memo"], 500);
  const category = words(raw["category"], 60);
  return {
    id: nextBookId(),
    date: dateOr(raw["date"], today),
    amount: money(raw["amount"]),
    currency: "INR",
    side: sideOf(raw["side"]),
    category: category ? slugCategory(category) : categorise(`${payee} ${memo}`),
    payee,
    memo,
    source: words(raw["source"], 120) || source,
  };
}

const rowKey = (row: MoneyTxn) =>
  [row.date, row.amount.toFixed(2), row.side, row.payee.toLowerCase(), row.memo.toLowerCase()].join(
    "\u0001",
  );

function ledgerOps(ledger: Ledger, now: () => number): Record<string, Op> {
  const today = () => isoDate(new Date(now()));
  const rows = () => ledger.books().transactions;
  return {
    list(raw) {
      const input = object(raw);
      const { from, to } = range(input);
      const side = has(input, "side") ? sideOf(input["side"]) : null;
      const category = words(input["category"], 60)
        ? slugCategory(words(input["category"], 60))
        : null;
      const payee = lower(input["payee"]);
      const query = lower(input["query"]);
      const source = lower(input["source"]);
      const found = rows().filter(
        (row) =>
          within(row.date, from, to) &&
          (!side || row.side === side) &&
          (!category || row.category === category) &&
          (!payee || row.payee.toLowerCase().includes(payee)) &&
          (!source || row.source.toLowerCase() === source) &&
          (!query || `${row.payee}\n${row.memo}\n${row.category}`.toLowerCase().includes(query)),
      );
      return {
        ok: true,
        rows: [...found].sort(newestFirst).slice(0, limitOf(input["limit"], 500, 20_000)),
        count: found.length,
        totals: profitAndLoss(found),
      };
    },
    add(raw) {
      const row = newRow(raw, today(), "tool");
      ledger.update({ transactions: [...rows(), row] });
      return { ok: true, row };
    },
    addMany(raw, options) {
      if (!Array.isArray(raw) || !raw.length) return refuse("There are no rows to add.");
      if (raw.length > MAX_ROWS_PER_CALL)
        return refuse(`At most ${MAX_ROWS_PER_CALL} rows at a time.`);
      const input = object(options);
      const source = words(input["source"], 120) || "tool";
      const before = rows();
      // Each row already in the books answers for one equal row of the file, not for all of them.
      const known = new Map<string, number>();
      if (input["skipDuplicates"] !== false)
        for (const row of before) known.set(rowKey(row), (known.get(rowKey(row)) ?? 0) + 1);
      const added: MoneyTxn[] = [];
      const skipped: { index: number; reason: string }[] = [];
      let duplicates = 0;
      raw.forEach((value, index) => {
        try {
          const row = newRow(value, today(), source);
          const left = known.get(rowKey(row)) ?? 0;
          if (left > 0) {
            known.set(rowKey(row), left - 1);
            duplicates += 1;
          } else added.push(row);
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          skipped.push({ index, reason: error.message });
        }
      });
      if (added.length) ledger.update({ transactions: [...before, ...added] });
      return { ok: true, added: added.length, rows: added, duplicates, skipped };
    },
    edit(id, raw) {
      const before = byId(rows(), id, "row");
      const patch = object(raw);
      const fields = ["date", "amount", "side", "category", "payee", "memo"].filter((key) =>
        has(patch, key),
      );
      if (!fields.length) return refuse("Say what to change.");
      rupees(patch["currency"]);
      const row: MoneyTxn = {
        ...before,
        ...(has(patch, "date") ? { date: calendarDate(patch["date"]) } : {}),
        ...(has(patch, "amount") ? { amount: money(patch["amount"]) } : {}),
        ...(has(patch, "side") ? { side: sideOf(patch["side"]) } : {}),
        ...(has(patch, "category") ? { category: slugCategory(words(patch["category"], 60)) } : {}),
        ...(has(patch, "payee") ? { payee: words(patch["payee"], 200) || "(unnamed)" } : {}),
        ...(has(patch, "memo") ? { memo: words(patch["memo"], 500) } : {}),
      };
      ledger.update({ transactions: rows().map((old) => (old.id === row.id ? row : old)) });
      return { ok: true, row, before };
    },
    remove(ids) {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map((id) => words(id, 120)));
      const removed = rows().filter((row) => wanted.has(row.id));
      if (!removed.length) return refuse("There is no row with that id.");
      ledger.update({ transactions: rows().filter((row) => !wanted.has(row.id)) });
      const gone = new Set(removed.map((row) => row.id));
      return { ok: true, removed, missing: [...wanted].filter((id) => !gone.has(id)) };
    },
    ...udhaarOps(ledger, now, today),
    ...budgetOps(ledger, today),
    ...invoiceOps(ledger, now, today),
  };
}

const personKey = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();
/** What one entry does to the balance: above zero they owe the owner, below zero he owes them. */
const SIGN: Record<UdhaarEntry["kind"], 1 | -1> = {
  gave: 1,
  "paid-back": 1,
  took: -1,
  "got-back": -1,
};

/** The first date promised on the side that is still open. */
const earliestDue = (list: UdhaarEntry[], kind: UdhaarEntry["kind"]) =>
  list
    .filter((entry) => entry.kind === kind && entry.dueDate)
    .map((entry) => entry.dueDate!)
    .sort()[0] ?? null;

function udhaarPeople(entries: UdhaarEntry[]) {
  const people = new Map<string, { person: string; balance: number; list: UdhaarEntry[] }>();
  for (const entry of entries) {
    const key = personKey(entry.person);
    const row = people.get(key) ?? { person: entry.person, balance: 0, list: [] };
    row.balance = roundMoney(row.balance + SIGN[entry.kind] * entry.amount);
    row.list.push(entry);
    people.set(key, row);
  }
  return [...people.values()].map(({ person, balance, list }) => ({
    person,
    balance,
    nextDue: balance === 0 ? null : earliestDue(list, balance > 0 ? "gave" : "took"),
    entries: list.length,
  }));
}

function udhaarOps(ledger: Ledger, now: () => number, today: () => string): Record<string, Op> {
  const all = () => ledger.books().udhaar;
  const balanceOf = (person: string) =>
    udhaarPeople(all()).find((row) => personKey(row.person) === personKey(person))?.balance ?? 0;
  return {
    "udhaar.list"(raw) {
      const input = object(raw);
      const person = personKey(words(input["person"], 120));
      let people = udhaarPeople(all()).filter(
        (row) => !person || personKey(row.person).includes(person),
      );
      if (input["openOnly"] === true) people = people.filter((row) => row.balance !== 0);
      const shown = new Set(people.map((row) => personKey(row.person)));
      const entries = all()
        .filter((entry) => shown.has(personKey(entry.person)))
        .sort((a, b) => newestFirst(a, b) || b.createdAt - a.createdAt);
      const sum = (side: 1 | -1) =>
        roundMoney(people.reduce((total, row) => total + Math.max(0, row.balance * side), 0));
      return {
        ok: true,
        entries: entries.slice(0, limitOf(input["limit"], 500, 20_000)),
        count: entries.length,
        people: people.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance)),
        owedToMe: sum(1),
        iOwe: sum(-1),
      };
    },
    "udhaar.add"(raw) {
      const input = object(raw);
      const name = words(input["person"], 120) || refuse("Say whose udhaar it is.");
      const kind = lower(input["kind"]) as UdhaarEntry["kind"];
      if (!Object.prototype.hasOwnProperty.call(SIGN, kind))
        return refuse("Say if you gave it, took it, got it back or paid it back.");
      const known = all().find((entry) => personKey(entry.person) === personKey(name));
      const entry: UdhaarEntry = {
        id: nextBookId(),
        person: known?.person ?? name,
        kind,
        amount: money(input["amount"]),
        date: dateOr(input["date"], today()),
        dueDate: dateOrNull(input["dueDate"], "The due date"),
        note: words(input["note"], 500),
        createdAt: now(),
      };
      ledger.update({ udhaar: [...all(), entry] });
      return { ok: true, entry, balance: balanceOf(entry.person) };
    },
    "udhaar.remove"(id) {
      const entry = byId(all(), id, "udhaar entry");
      ledger.update({ udhaar: all().filter((row) => row.id !== entry.id) });
      return { ok: true, entry, balance: balanceOf(entry.person) };
    },
  };
}

function budgetOps(ledger: Ledger, today: () => string): Record<string, Op> {
  const categoryOf = (value: unknown) => {
    const name = words(value, 60);
    return name ? slugCategory(name) : refuse("Say which category the budget is for.");
  };
  return {
    "budgets.list"(raw) {
      const month = words(object(raw)["month"], 10) || today().slice(0, 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return refuse("Give the month like 2027-01.");
      const { budgets, transactions } = ledger.books();
      const spent = new Map<string, number>();
      for (const row of transactions)
        if (row.side === "expense" && row.date.startsWith(`${month}-`))
          spent.set(row.category, roundMoney((spent.get(row.category) ?? 0) + row.amount));
      return {
        ok: true,
        month,
        budgets: Object.entries(budgets)
          .map(([category, limit]) => {
            const used = spent.get(category) ?? 0;
            return {
              category,
              limit,
              spent: used,
              left: roundMoney(limit - used),
              percent: Math.round((used / limit) * 100),
            };
          })
          .sort((a, b) => b.percent - a.percent),
        unbudgeted: [...spent]
          .filter(([category]) => !Object.prototype.hasOwnProperty.call(budgets, category))
          .map(([category, amount]) => ({ category, spent: amount }))
          .sort((a, b) => b.spent - a.spent),
      };
    },
    "budgets.set"(raw) {
      const input = object(raw);
      const category = categoryOf(input["category"]);
      const limit = money(input["limit"], "The budget");
      const { budgets } = ledger.books();
      const before = Object.prototype.hasOwnProperty.call(budgets, category)
        ? { category, limit: budgets[category]! }
        : null;
      ledger.update({ budgets: { ...budgets, [category]: limit } });
      return { ok: true, budget: { category, limit }, before };
    },
    "budgets.remove"(value) {
      const category = categoryOf(value);
      const { [category]: limit, ...rest } = ledger.books().budgets;
      if (limit === undefined) return refuse(`There is no budget for ${category}.`);
      ledger.update({ budgets: rest });
      return { ok: true, budget: { category, limit } };
    },
  };
}

const STATUSES: InvoiceStatus[] = ["draft", "sent", "paid", "cancelled"];
const MAX_ITEMS = 200;

/** Plain data small enough to keep with the books, as a copy. */
function plainData<T>(value: T, what: string): T {
  const text = JSON.stringify(value);
  if (text.length > 200_000) return refuse(`${what} is too large to keep in the books.`);
  return JSON.parse(text) as T;
}

type InvoiceFields = Omit<InvoiceRecord, "id" | "createdAt" | "paidAt" | "rowId">;

function invoiceFields(input: Input): Partial<InvoiceFields> {
  const out: Partial<InvoiceFields> = {};
  if (has(input, "customer"))
    out.customer = words(input["customer"], 200) || refuse("Say who the invoice is for.");
  if (has(input, "number"))
    out.number = words(input["number"], 60) || refuse("The invoice number is empty.");
  if (has(input, "date")) out.date = calendarDate(input["date"], "The invoice date");
  if (said(input, "dueDate")) out.dueDate = dateOrNull(input["dueDate"], "The due date");
  if (has(input, "currency")) {
    const code = words(input["currency"], 10).toUpperCase();
    out.currency = /^[A-Z]{3}$/.test(code) ? code : refuse("The currency is a code like INR.");
  }
  if (has(input, "total")) out.total = money(input["total"], "The total");
  if (has(input, "subtotal")) out.subtotal = money(input["subtotal"], "The subtotal", true);
  if (has(input, "tax")) out.tax = money(input["tax"], "The tax", true);
  if (has(input, "items")) {
    const items = input["items"];
    if (!Array.isArray(items) || items.length > MAX_ITEMS || !items.every(isObject))
      return refuse(`The items are a list of at most ${MAX_ITEMS} lines.`);
    out.items = plainData(items, "The item list");
  }
  if (has(input, "note")) out.note = longText(input["note"], 2_000);
  if (has(input, "file")) out.file = words(input["file"], 500);
  if (has(input, "extra")) out.extra = plainData(object(input["extra"]), "The extra data");
  if (has(input, "status")) {
    const status = lower(input["status"]) as InvoiceStatus;
    if (!STATUSES.includes(status)) return refuse("The status is draft, sent or cancelled.");
    if (status === "paid") return refuse("Mark the invoice paid, so its income is recorded once.");
    out.status = status;
  }
  return out;
}

function invoiceOps(ledger: Ledger, now: () => number, today: () => string): Record<string, Op> {
  const all = () => ledger.books().invoices;
  const plain = ({ rowId: _row, ...invoice }: InvoiceRecord) => ({ ...invoice });
  const put = (next: InvoiceRecord, more: Partial<Books> = {}) =>
    ledger.update({ ...more, invoices: all().map((row) => (row.id === next.id ? next : row)) });
  const taken = (number: string, but = "") => {
    if (all().some((row) => row.id !== but && row.number.toLowerCase() === number.toLowerCase()))
      refuse(`Invoice ${number} is already in the books.`);
  };
  const nextNumber = (raw?: unknown) => {
    const input = object(raw);
    const prefix = has(input, "prefix") ? words(input["prefix"], 40) : "INV-";
    const width = limitOf(input["width"], 4, 10);
    let highest = 0;
    for (const { number } of all()) {
      const tail = number.toLowerCase().startsWith(prefix.toLowerCase())
        ? number.slice(prefix.length)
        : "";
      if (/^\d{1,12}$/.test(tail)) highest = Math.max(highest, Number(tail));
    }
    return `${prefix}${String(highest + 1).padStart(width, "0")}`;
  };
  return {
    "invoices.list"(raw) {
      const input = object(raw);
      const { from, to } = range(input);
      const status = lower(input["status"]);
      if (status && !STATUSES.includes(status as InvoiceStatus))
        return refuse("The status is draft, sent, paid or cancelled.");
      const customer = lower(input["customer"]);
      const late = (row: InvoiceRecord) =>
        row.status === "sent" && row.dueDate !== null && row.dueDate < today();
      const found = all().filter(
        (row) =>
          within(row.date, from, to) &&
          (!status || row.status === status) &&
          (!customer || row.customer.toLowerCase().includes(customer)) &&
          (input["overdue"] !== true || late(row)),
      );
      const byCurrency: Record<string, number> = {};
      for (const row of found)
        if (row.status === "sent")
          byCurrency[row.currency] = roundMoney((byCurrency[row.currency] ?? 0) + row.total);
      return {
        ok: true,
        invoices: [...found]
          .sort((a, b) => newestFirst(a, b) || b.createdAt - a.createdAt)
          .slice(0, limitOf(input["limit"], 200, 5_000))
          .map((row) => ({ ...plain(row), overdue: late(row) })),
        count: found.length,
        outstanding: byCurrency["INR"] ?? 0,
        outstandingByCurrency: byCurrency,
      };
    },
    "invoices.get"(id) {
      const wanted = words(id, 120).toLowerCase();
      const found = all().find((row) => row.id === wanted || row.number.toLowerCase() === wanted);
      return found
        ? { ok: true, invoice: plain(found) }
        : refuse("There is no invoice with that number.");
    },
    "invoices.nextNumber": (raw) => ({ ok: true, number: nextNumber(raw) }),
    "invoices.add"(raw) {
      const fields = invoiceFields(object(raw));
      if (!fields.customer) return refuse("Say who the invoice is for.");
      if (!fields.total) return refuse("The total must be a number above zero.");
      const invoice: InvoiceRecord = {
        date: today(),
        dueDate: null,
        currency: "INR",
        items: [],
        subtotal: roundMoney(Math.max(0, fields.total - (fields.tax ?? 0))),
        tax: 0,
        status: "draft",
        note: "",
        file: "",
        extra: {},
        ...fields,
        customer: fields.customer,
        total: fields.total,
        number: fields.number ?? nextNumber(),
        id: nextBookId(),
        paidAt: null,
        createdAt: now(),
      };
      taken(invoice.number);
      ledger.update({ invoices: [...all(), invoice] });
      return { ok: true, invoice: plain(invoice) };
    },
    "invoices.edit"(id, raw) {
      const before = byId(all(), id, "invoice");
      const patch = invoiceFields(object(raw));
      if (!Object.keys(patch).length) return refuse("Say what to change.");
      if (patch.number) taken(patch.number, before.id);
      if (before.status === "paid" && !patch.status && (patch.total || patch.currency))
        return refuse("The invoice is paid. Set it back to sent before changing its total.");
      const next: InvoiceRecord = { ...before, ...patch };
      if (before.status !== "paid" || !patch.status) {
        put(next);
        return { ok: true, invoice: plain(next), before: plain(before) };
      }
      // No longer paid: the income its payment wrote goes with it.
      next.paidAt = null;
      delete next.rowId;
      const { transactions } = ledger.books();
      const removedRow = transactions.find((row) => row.id === before.rowId) ?? null;
      put(
        next,
        removedRow ? { transactions: transactions.filter((row) => row !== removedRow) } : {},
      );
      return { ok: true, invoice: plain(next), before: plain(before), removedRow };
    },
    "invoices.markPaid"(id, raw) {
      const invoice = byId(all(), id, "invoice");
      const input = object(raw);
      if (invoice.status === "paid")
        return { ok: true, invoice: plain(invoice), row: null, changed: false };
      if (invoice.status === "cancelled") return refuse("That invoice is cancelled.");
      const paidAt = dateOr(input["date"], today(), "The payment date");
      const record = input["recordIncome"] !== false && invoice.currency === "INR";
      const row = record
        ? newRow(
            {
              amount: invoice.total,
              side: "income",
              date: paidAt,
              payee: invoice.customer,
              category: "revenue",
              memo: `Invoice ${invoice.number}`,
              source: "invoice",
            },
            paidAt,
            "invoice",
          )
        : null;
      const next: InvoiceRecord = {
        ...invoice,
        status: "paid",
        paidAt,
        ...(row ? { rowId: row.id } : {}),
      };
      put(next, row ? { transactions: [...ledger.books().transactions, row] } : {});
      return { ok: true, invoice: plain(next), row, changed: true };
    },
    "invoices.remove"(id) {
      const gone = byId(all(), id, "invoice");
      ledger.update({ invoices: all().filter((row) => row.id !== gone.id) });
      return { ok: true, invoice: plain(gone) };
    },
  };
}

/**
 * The two services over the owner's stores. `handle` never throws; a call waits until the saved copy is read, so an
 * early one cannot write over it.
 */
export function createDeskServices({
  desk = personalDesk,
  ledger = hisab,
  now = Date.now,
}: { desk?: Desk; ledger?: Ledger; now?: () => number } = {}) {
  const services: Record<string, { ops: Record<string, Op>; ready: () => Promise<void> }> = {
    tasks: { ops: taskOps(desk, now), ready: () => desk.ready() },
    ledger: { ops: ledgerOps(ledger, now), ready: () => ledger.ready() },
    // Loaded with the first setup that has such a part: it reaches the models.
    setup: {
      ops: {
        apply: async (raw) => (await import("./work-setup-parts")).applySetupParts(object(raw)),
        restore: async (raw) => (await import("./work-setup-parts")).restoreSetupParts(object(raw)),
      },
      ready: async () => undefined,
    },
  };
  const own = <T>(map: Record<string, T>, key: string) =>
    Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  return {
    ops: Object.fromEntries(
      Object.entries(services).map(([name, { ops }]) => [name, Object.keys(ops)]),
    ),
    async handle(service: string, op: string, args: unknown[] = []): Promise<DeskAnswer> {
      const mark = service === "ledger" ? { mark: LEDGER_MARK } : {};
      const owner = own(services, service);
      const run = owner && own(owner.ops, op);
      if (!owner || !run) return { ok: false, error: "The desk has no such action." };
      try {
        await owner.ready();
        return { ...mark, ...(await run(...args)) };
      } catch (error) {
        const plain = error instanceof Refusal;
        return {
          ...mark,
          ok: false,
          error: plain ? error.message : `The desk could not do that: ${String(error)}`,
        };
      }
    },
  };
}

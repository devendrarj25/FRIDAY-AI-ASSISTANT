// FRIDAY · tools/productivity/money-desk · lib/money-desk
//
// The money actions over the owner's own books (`deps.ledger`: rows, udhaar, budgets, invoices; the same rows as
// Hisab-kitab in chat). Sums are made in whole paise. Only the owner's own UPI id is kept here, in
// memory/money-desk.private.json. FRIDAY can ask to be paid with a QR code; nothing in this toolkit can pay.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createNet, electronModule } = require("../../../knowledge/knowledge/lib/net.cjs");
const { createStore, pickOne } = require("../../snippets/lib/local-store.cjs");
const { encode } = require("../../../data/generators/lib/qr-encode.cjs");
const { qrSvg, qrPng } = require("../../../data/generators/lib/render.cjs");
const money = require("./amounts.cjs");
const { vpaOf, upiLink } = require("./upi.cjs");
const { readStatement } = require("./statement.cjs");

const GST_SKILL = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "skills",
  "core",
  "in-tax-invoice",
  "skill.mjs",
);
const MAX_FILE = 20 * 1024 * 1024;
const NO_BOOKS = {
  ok: false,
  error: "Your books are reached through the FRIDAY desktop app, and they are not ready here.",
};
const { show } = money;
const paiseOf = (rupees) => Math.round(Number(rupees) * 100);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
/** At most `max` characters, never half an emoji: half of one cannot be written into a link. */
const cut = (text, max) =>
  text
    .slice(0, max)
    .replace(/[\ud800-\udbff]$/, "")
    .toWellFormed();
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const books = deps.ledger;
  const net = () => createNet({ ...deps, toolkit: "money-desk" });
  const store = createStore({
    root: deps.root,
    file: "money-desk.private.json",
    what: "UPI id",
    empty: () => ({ version: 1, upi: null }),
  });
  /** An answer of the books, or its own words for why not. */
  const read = async (promise, otherwise) => {
    const got = await promise;
    return got && got.ok
      ? got
      : fail(String((got && got.error) || otherwise || "The books did not answer."), {
          ...(got && got.needsWindow ? { needsWindow: true } : {}),
        });
  };
  const line = (row) =>
    `${row.date} ${row.side === "income" ? "+" : "-"}${show(paiseOf(row.amount))} ${row.payee || row.memo || row.category} (${row.category})`;

  /** A day in the future or the past ("next Friday", "15 Jan", 2027-01-15) as an ISO day, for a due date. */
  function dueDay(words) {
    const text = String(words || "").trim();
    if (!text) return { iso: null };
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const iso = m ? money.dayIso(+m[1], +m[2], +m[3]) : null;
    if (m) return iso ? { iso } : { error: `${text} is not a real day.` };
    const when = electronModule("when-text.cjs").readWhen(text, now());
    return when.at == null
      ? { error: `“${text}” is not a day I can read. Give it like 2027-01-15 or next Friday.` }
      : { iso: money.isoOf(new Date(when.at)) };
  }

  /* ------------------------------------------------------------ UPI */

  async function upiRequest(input) {
    const saved = store.read().upi;
    const vpa = input.vpa ? vpaOf(input.vpa) : saved && saved.vpa;
    if (input.vpa && !vpa) return fail(`“${input.vpa}” is not a UPI id. It looks like name@bank.`);
    if (!vpa)
      return fail("Give your UPI id once (name@bank); say remember to keep it.", {
        needsUpiId: true,
      });
    const name = cut(
      String(input.payeeName || (saved && saved.vpa === vpa && saved.name) || "")
        .replace(/\s+/g, " ")
        .trim(),
      80,
    );
    if (!name) return fail("Give the name the payer should see.");
    const paise = input.amount == null ? null : money.toPaise(input.amount);
    if (input.amount != null && !paise) return fail("The amount must be more than zero.");
    const note = cut(
      String(input.note || "")
        .replace(/\s+/g, " ")
        .trim(),
      50,
    );
    const format = input.format === "svg" ? "svg" : "png";
    const d = new Date(now());
    const stamp = `${money.isoOf(d).replaceAll("-", "")}-${[d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("")}`;
    const target = String(input.out || `exports/upi-request-${stamp}.${format}`);
    if (path.extname(target).toLowerCase() !== `.${format}`)
      return fail(`The file must end in .${format}.`);
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    const link = upiLink({ vpa, name, paise, note });
    if (input.probe) return { ok: true, probe: true, would: "upi_request_qr", file, link };
    const code = encode(link, { ecc: "M" });
    const modules = Array.isArray(code) ? code : code.modules;
    bridge.write(file, format === "svg" ? qrSvg(modules) : qrPng(modules, { moduleSize: 10 }), {
      overwrite: Boolean(input.overwrite),
    });
    if (input.remember)
      store.update((state) => {
        state.upi = { vpa, name };
        return { ok: true };
      });
    return {
      ok: true,
      file,
      link,
      vpa,
      payeeName: name,
      amount: paise ? paise / 100 : null,
      remembered: Boolean(input.remember),
      answer:
        `Saved a UPI code ${paise ? `for ${show(paise)} ` : "(the payer types the amount) "}to ${name} (${vpa}): ${file}. ` +
        "It only asks to be paid. Check the money in your bank or UPI app; FRIDAY cannot see it." +
        (paise > 100000 * 100 ? " Many UPI apps stop a single payment above ₹1,00,000." : ""),
    };
  }

  /* ------------------------------------------------------------ entries */

  async function addExpense(input) {
    const got = money.readLine(input.text || "", {
      day: input.day,
      side: input.side,
    });
    if (got.error) return fail(got.error);
    const day = money.pastDay(got.day, now());
    if (day.error) return fail(day.error);
    const payee = String(input.payee || got.what || "")
      .trim()
      .slice(0, 120);
    const category =
      money.categoryNamed(input.category) ||
      money.categoryOf(`${payee} ${input.text || ""}`) ||
      undefined;
    if (!payee && !category) return fail("Say what it was for, for example “250 chai nashta”.");
    const row = {
      amount: got.paise / 100,
      side: got.side,
      date: day.iso,
      payee: payee || category,
      memo: String(input.note || "")
        .trim()
        .slice(0, 300),
      ...(category ? { category } : {}),
      source: "money-desk",
    };
    if (input.probe) return { ok: true, probe: true, would: "add_expense", row };
    const added = await read(books.add(row), "The entry was not saved.");
    if (!added.ok) return added;
    // Say it at once when this entry takes a category past its limit.
    let limit = "";
    if (
      added.row.side === "expense" &&
      added.row.date.slice(0, 7) === money.isoOf(new Date(now())).slice(0, 7)
    ) {
      const b = await read(books.budgets.list({}));
      const hit = b.ok && b.budgets.find((x) => x.category === added.row.category);
      if (hit && hit.percent >= 80)
        limit = ` The ${hit.category} budget is ${Math.round(hit.percent)}% used (${show(paiseOf(hit.spent))} of ${show(paiseOf(hit.limit))}).`;
    }
    return { ok: true, row: added.row, answer: `Noted: ${line(added.row)}.${limit}` };
  }

  /** From and to from a period name or two days: `{ from, to, label, before? }` or `{ error }`. */
  function range(input, fallback) {
    if (!input.from && !input.to)
      return input.period === "all"
        ? { label: "all time" }
        : money.periodOf(input.period || fallback, now());
    const out = { label: "those days" };
    for (const key of ["from", "to"]) {
      if (!input[key]) continue;
      const day = money.pastDay(input[key], now());
      if (day.error) return { error: day.error };
      out[key] = day.iso;
    }
    if (out.from && out.to && out.from > out.to)
      return { error: "The first day is after the last one." };
    out.label = `${out.from || "the start"} to ${out.to || "today"}`;
    return out;
  }

  async function summary(input) {
    const span = range(input, "month");
    if (span.error) return fail(span.error);
    const category = money.categoryNamed(input.category);
    const got = await read(books.list({ from: span.from, to: span.to, category, limit: 20000 }));
    if (!got.ok) return got;
    const by = new Map();
    const who = new Map();
    let income = 0;
    let expense = 0;
    for (const row of got.rows) {
      const p = paiseOf(row.amount);
      if (row.side === "income") income += p;
      else {
        expense += p;
        by.set(row.category, (by.get(row.category) || 0) + p);
        who.set(row.payee || "(unnamed)", (who.get(row.payee || "(unnamed)") || 0) + p);
      }
    }
    // Every match is in `totals`, also when there are more rows than one answer carries.
    if (got.count > got.rows.length) {
      income = paiseOf(got.totals.income);
      expense = paiseOf(got.totals.expense);
    }
    const top = (map, n) =>
      [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
    let earlier = null;
    if (span.before) {
      const old = await read(books.list({ ...span.before, category, side: "expense", limit: 1 }));
      if (old.ok && old.count) earlier = paiseOf(old.totals.expense);
    }
    const change = earlier ? Math.round(((expense - earlier) / earlier) * 100) : null;
    return {
      ok: true,
      period: span.label,
      from: span.from || null,
      to: span.to || null,
      count: got.count,
      income: income / 100,
      expense: expense / 100,
      net: (income - expense) / 100,
      byCategory: top(by, 50).map(([name, p]) => ({
        category: name,
        spent: p / 100,
        percent: expense ? Math.round((p / expense) * 100) : 0,
      })),
      topPayees: top(who, 5).map(([name, p]) => ({ payee: name, spent: p / 100 })),
      ...(earlier !== null ? { spentBefore: earlier / 100, changePercent: change } : {}),
      answer: got.count
        ? [
            `${span.label[0].toUpperCase()}${span.label.slice(1)}${category ? `, ${category}` : ""}: spent ${show(expense)}, received ${show(income)}, ${income >= expense ? "left" : "short by"} ${show(Math.abs(income - expense))} (${got.count === 1 ? "1 entry" : `${got.count} entries`}).`,
            ...(category
              ? []
              : top(by, 8).map(
                  ([name, p]) =>
                    `- ${name}: ${show(p)} (${expense ? Math.round((p / expense) * 100) : 0}%)`,
                )),
            ...(change === null
              ? []
              : [
                  change === 0
                    ? "The same as the period before."
                    : `${Math.abs(change)}% ${change > 0 ? "more" : "less"} spent than the same days before (${show(earlier)}).`,
                ]),
            got.count > got.rows.length
              ? `The categories cover the newest ${got.rows.length} entries.`
              : "From the entries in your books only.",
          ].join("\n")
        : `Nothing is in the books for ${span.label}${category ? ` under ${category}` : ""}.`,
    };
  }

  async function search(input) {
    const span = input.period || input.from || input.to ? range(input, "month") : {};
    if (span.error) return fail(span.error);
    const got = await read(
      books.list({
        from: span.from,
        to: span.to,
        query: String(input.query || "").trim() || undefined,
        category: money.categoryNamed(input.category),
        side: input.side,
        limit: 20000,
      }),
    );
    if (!got.ok) return got;
    const low = input.minAmount == null ? 0 : paiseOf(input.minAmount);
    const high = input.maxAmount == null ? Infinity : paiseOf(input.maxAmount);
    const rows = got.rows.filter((r) => paiseOf(r.amount) >= low && paiseOf(r.amount) <= high);
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 20));
    const total = (side) =>
      rows.filter((r) => r.side === side).reduce((sum, r) => sum + paiseOf(r.amount), 0);
    return {
      ok: true,
      count: rows.length,
      entries: rows.slice(0, limit),
      spent: total("expense") / 100,
      received: total("income") / 100,
      answer: rows.length
        ? [
            `${rows.length === 1 ? "1 entry" : `${rows.length} entries`}, spent ${show(total("expense"))}, received ${show(total("income"))}${rows.length > limit ? `; the newest ${limit}` : ""}:`,
            ...rows.slice(0, limit).map(line),
          ].join("\n")
        : "No entry matches that.",
    };
  }

  const KIND = { gave: "lent", took: "borrowed", "got-back": "got back", "paid-back": "paid back" };
  const khata = (e) =>
    `${e.date} ${KIND[e.kind]} ${show(paiseOf(e.amount))} ${e.person}${e.note ? `, ${e.note}` : ""}`;

  /** The udhaar book only grows, so a wrong line there is taken out and written again. */
  async function removeUdhaar(input) {
    if (!input.remove)
      return fail("An udhaar line cannot be rewritten: remove it, then note it again.");
    const got = await read(books.udhaar.list({ limit: 20000 }));
    if (!got.ok) return got;
    const hit = pickOne(got.entries, input.entry, { name: khata, what: "udhaar line" });
    if (hit.answer) return hit.answer;
    if (input.probe) return { ok: true, probe: true, would: "remove", entry: hit.row };
    const gone = await read(books.udhaar.remove(hit.row.id), "The line was not removed.");
    return gone.ok
      ? {
          ok: true,
          removed: hit.row,
          balance: gone.balance,
          answer: `Removed ${khata(hit.row)}. Now ${standing(hit.row.person, gone.balance)}.`,
        }
      : gone;
  }

  async function fixEntry(input) {
    if (input.book === "udhaar") return removeUdhaar(input);
    const all = await read(books.list({ limit: 20000 }));
    if (!all.ok) return all;
    const hit = pickOne(all.rows, input.entry, { name: line, what: "entry" });
    if (hit.answer) return hit.answer;
    if (input.remove) {
      if (input.probe) return { ok: true, probe: true, would: "remove", row: hit.row };
      const gone = await read(books.remove(hit.row.id), "The entry was not removed.");
      return gone.ok ? { ok: true, removed: hit.row, answer: `Removed ${line(hit.row)}.` } : gone;
    }
    const patch = {};
    if (input.amount != null) {
      const p = money.toPaise(input.amount);
      if (!p) return fail("The amount must be more than zero.");
      patch.amount = p / 100;
    }
    if (input.category) patch.category = money.categoryNamed(input.category);
    if (input.payee) patch.payee = String(input.payee).trim().slice(0, 120);
    if (input.side) patch.side = input.side;
    if (input.note != null) patch.memo = String(input.note).trim().slice(0, 300);
    if (input.day) {
      const day = money.pastDay(input.day, now());
      if (day.error) return fail(day.error);
      patch.date = day.iso;
    }
    if (!Object.keys(patch).length)
      return fail("Say what to correct: the amount, category, day, name or note; or say remove.");
    if (input.probe) return { ok: true, probe: true, would: "fix_entry", row: hit.row, patch };
    const got = await read(books.edit(hit.row.id, patch), "The entry was not changed.");
    return got.ok
      ? {
          ok: true,
          row: got.row,
          before: got.before || hit.row,
          answer: `Corrected: ${line(got.row)} (was ${line(hit.row)}).`,
        }
      : got;
  }

  /* ------------------------------------------------------------ udhaar */

  const standing = (person, balance) => {
    const p = paiseOf(balance);
    return p > 0
      ? `${person} owes you ${show(p)}`
      : p < 0
        ? `you owe ${person} ${show(-p)}`
        : `${person} and you are even`;
  };

  async function udhaarAdd(input) {
    const person = String(input.person || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (!person) return fail("Say who.");
    const p = money.toPaise(input.amount);
    if (!p) return fail("The amount must be more than zero.");
    if (!input.direction)
      return fail(`Say whether you lent it to ${person} or borrowed it from ${person}.`, {
        needsDirection: true,
      });
    const day = money.pastDay(input.day, now());
    if (day.error) return fail(day.error);
    const due = dueDay(input.dueDate);
    if (due.error) return fail(due.error);
    if (due.iso && due.iso < day.iso)
      return fail("The day to pay back is before the day it was lent.");
    const entry = {
      person,
      kind: input.direction === "borrowed" ? "took" : "gave",
      amount: p / 100,
      date: day.iso,
      dueDate: due.iso,
      note: String(input.note || "")
        .trim()
        .slice(0, 300),
    };
    if (input.probe) return { ok: true, probe: true, would: "udhaar_add", entry };
    const got = await read(books.udhaar.add(entry), "The entry was not saved.");
    if (!got.ok) return got;
    return {
      ok: true,
      entry: got.entry,
      balance: got.balance,
      answer: `Noted: you ${entry.kind === "gave" ? `lent ${got.entry.person}` : `borrowed from ${got.entry.person}`} ${show(p)}${due.iso ? `, due ${due.iso}` : ""}. Now ${standing(got.entry.person, got.balance)}.`,
    };
  }

  async function udhaarBalance(input) {
    const person = String(input.person || "").trim();
    const got = await read(
      books.udhaar.list({ ...(person ? { person } : { openOnly: true }), limit: 500 }),
    );
    if (!got.ok) return got;
    const today = money.isoOf(new Date(now()));
    const people = got.people || [];
    if (person)
      return {
        ok: true,
        people,
        entries: got.entries.slice(0, 50),
        answer: people.length
          ? [
              `${people.map((x) => standing(x.person, x.balance)).join("; ")}.`,
              ...got.entries.slice(0, 10).map(khata),
            ].join("\n")
          : `Nothing is noted with ${person}.`,
      };
    const open = people
      .filter((x) => paiseOf(x.balance))
      .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
    return {
      ok: true,
      people: open,
      owedToMe: got.owedToMe,
      iOwe: got.iOwe,
      answer: open.length
        ? [
            `Others owe you ${show(paiseOf(got.owedToMe))}, you owe ${show(paiseOf(got.iOwe))}.`,
            ...open.map(
              (x) =>
                `- ${standing(x.person, x.balance)}${x.nextDue ? ` (due ${x.nextDue}${x.nextDue < today ? ", late" : ""})` : ""}`,
            ),
          ].join("\n")
        : "Nobody owes anybody: no open udhaar.",
    };
  }

  async function udhaarSettle(input) {
    const got = await read(books.udhaar.list({ openOnly: true, limit: 500 }));
    if (!got.ok) return got;
    const open = got.people.filter((x) => paiseOf(x.balance)).map((x) => ({ ...x, id: x.person }));
    const hit = pickOne(open, input.person, { name: (x) => x.person, what: "open udhaar" });
    if (hit.answer) return hit.answer;
    const { person } = hit.row;
    const owed = paiseOf(hit.row.balance);
    const p = input.amount == null ? Math.abs(owed) : money.toPaise(input.amount);
    if (!p) return fail("The amount must be more than zero.");
    if (p > Math.abs(owed))
      return fail(
        `That is more than what is open: ${standing(person, hit.row.balance)}. Note the rest as new udhaar.`,
      );
    const day = money.pastDay(input.day, now());
    if (day.error) return fail(day.error);
    const entry = {
      person,
      kind: owed > 0 ? "got-back" : "paid-back",
      amount: p / 100,
      date: day.iso,
      note: String(input.note || "")
        .trim()
        .slice(0, 300),
    };
    if (input.probe) return { ok: true, probe: true, would: "udhaar_settle", entry };
    const done = await read(books.udhaar.add(entry), "It was not noted.");
    if (!done.ok) return done;
    return {
      ok: true,
      entry: done.entry,
      balance: done.balance,
      answer: `Noted: ${owed > 0 ? `${person} gave back` : `you paid back ${person}`} ${show(p)}. Now ${standing(person, done.balance)}. FRIDAY only writes it down; it moves no money.`,
    };
  }

  /* ------------------------------------------------------------ statements */

  function gridOf(input) {
    const file = net().resolve(input.path);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      return fail("That file does not exist.");
    if (fs.statSync(file).size > MAX_FILE) return fail("That file is over 20 MB.");
    const bytes = fs.readFileSync(file);
    const name = path.basename(file);
    if (/\.(?:csv|tsv|txt)$/i.test(file)) {
      const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
      const csv = electronModule("csv-table.cjs");
      // Some banks write every cell as ="01-12-2025" so that Excel keeps it as text.
      const source = (
        utf16 ? bytes.subarray(2).toString("utf16le") : bytes.toString("utf8")
      ).replace(/(^|[,;\t|\r\n])="/g, '$1"');
      // The bank's own lines above the table have few commas, so the separator is taken from the fullest line.
      const widest = source
        .split(/\r?\n/, 80)
        .reduce(
          (a, b) =>
            (b.match(/[,;\t|]/g) || []).length > (a.match(/[,;\t|]/g) || []).length ? b : a,
          "",
        );
      const parsed = csv.parse(source, { delimiter: csv.sniff(widest) });
      return { ok: true, name, grid: parsed.rows, truncated: parsed.truncated };
    }
    if (/\.(?:xlsx|xlsm)$/i.test(file)) {
      if (bytes.length > 4 && bytes.readUInt32BE(0) === 0xd0cf11e0)
        return fail(
          "That workbook is locked with a password. Open it in Excel, save it without one, and try again.",
        );
      const sheets = electronModule("xlsx-book.cjs").readWorkbook(bytes);
      const want = String(input.sheet || "")
        .trim()
        .toLowerCase();
      const sheet = want
        ? sheets.find((s) => s.name.toLowerCase() === want)
        : sheets.find((s) => !readStatement(s.rows, input).error) || sheets[0];
      if (!sheet)
        return fail(`No sheet “${input.sheet}”. Sheets: ${sheets.map((s) => s.name).join(", ")}.`);
      return { ok: true, name, sheet: sheet.name, grid: sheet.rows, truncated: sheet.truncated };
    }
    return fail(
      "A statement is read from .csv, .tsv or .xlsx. Save an .xls or a PDF statement as one of these first (most banks offer CSV or Excel).",
    );
  }

  function statement(input) {
    const at = gridOf(input);
    if (!at.ok) return at;
    const got = readStatement(at.grid, input);
    if (got.error) return fail(got.error, { ...(got.header ? { columns: got.header } : {}) });
    if (!got.rows.length) return fail("The header is there, but no row with a date and an amount.");
    const sum = (side) =>
      got.rows.filter((r) => r.side === side).reduce((s, r) => s + paiseOf(r.amount), 0);
    const days = got.rows.map((r) => r.date).sort();
    return {
      ok: true,
      name: at.name,
      ...(at.sheet ? { sheet: at.sheet } : {}),
      ...got,
      cut: at.truncated
        ? `Only the first ${at.grid.length.toLocaleString("en-IN")} rows of the file were read; the rows below them are not counted.`
        : "",
      spent: sum("expense"),
      received: sum("income"),
      from: days[0],
      to: days[days.length - 1],
    };
  }
  /** What the running balance says about the reading; a clear mismatch stops an import. */
  const balanceWords = (b) =>
    !b
      ? "There is no running balance to check it against."
      : b.agree === b.checked
        ? "The running balance agrees with every row."
        : `The running balance agrees with ${b.agree} of ${b.checked} steps${b.agree * 2 < b.checked ? ", so a column is probably read wrongly" : ""}.`;

  async function importPreview(input) {
    const got = statement(input);
    if (!got.ok) return got;
    return {
      ok: true,
      file: got.name,
      ...(got.sheet ? { sheet: got.sheet } : {}),
      mapping: got.mapping,
      dateOrder: got.dateOrder,
      count: got.rows.length,
      spent: got.spent / 100,
      received: got.received / 100,
      from: got.from,
      to: got.to,
      sample: got.rows.slice(0, 10),
      skipped: got.skipped.slice(0, 50),
      skippedCount: got.skipped.length,
      balance: got.balance,
      ...(got.cut ? { truncated: true, note: got.cut } : {}),
      answer: [
        `${got.name}: ${plural(got.rows.length, "row")} from ${got.from} to ${got.to}, spent ${show(got.spent)}, received ${show(got.received)}.`,
        `Columns: ${Object.entries(got.mapping)
          .map(([k, v]) => `${k} = “${v}”`)
          .join(", ")}; dates are read ${got.dateOrder === "dmy" ? "day first" : "month first"}.`,
        balanceWords(got.balance),
        ...(got.skipped.length ? [`${got.skipped.length} lines are no transactions.`] : []),
        ...(got.cut ? [got.cut] : []),
        ...got.rows
          .slice(0, 5)
          .map(
            (r) =>
              `${r.date} ${r.side === "income" ? "+" : "-"}${show(paiseOf(r.amount))} ${r.payee}`,
          ),
        "Nothing is imported yet.",
      ].join("\n"),
    };
  }

  async function importStatement(input) {
    const got = statement(input);
    if (!got.ok) return got;
    if (got.balance && got.balance.agree * 2 < got.balance.checked && !input.anyway)
      return fail(
        `${balanceWords(got.balance)} Nothing was imported. Look at import_preview and name the columns, or say import anyway.`,
        {
          mapping: got.mapping,
        },
      );
    if (input.probe)
      return { ok: true, probe: true, would: "import_statement", count: got.rows.length };
    // Two equal rows of one file are both real, so one day is never cut across two calls.
    const rows = [...got.rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const parts = [];
    for (let i = 0; i < rows.length;) {
      let end = Math.min(i + 5000, rows.length);
      if (end < rows.length) {
        let back = end;
        while (back > i && rows[back - 1].date === rows[end].date) back -= 1;
        if (back > i) end = back;
      }
      parts.push(rows.slice(i, end));
      i = end;
    }
    const total = { added: 0, duplicates: 0, refused: 0 };
    for (const part of parts) {
      const done = await read(
        books.addMany(part, {
          source: `statement:${got.name}`.slice(0, 120),
          skipDuplicates: true,
        }),
        "The rows were not saved.",
      );
      if (!done.ok)
        return total.added
          ? {
              ...done,
              ...total,
              error: `${total.added} rows were imported, then: ${done.error} Import the file again to add the rest; rows already there are skipped.`,
            }
          : done;
      total.added += done.added;
      total.duplicates += Array.isArray(done.duplicates)
        ? done.duplicates.length
        : Number(done.duplicates) || 0;
      total.refused += Array.isArray(done.skipped) ? done.skipped.length : 0;
    }
    return {
      ok: true,
      file: got.name,
      ...total,
      from: got.from,
      to: got.to,
      skippedLines: got.skipped.length,
      ...(got.cut ? { truncated: true, note: got.cut } : {}),
      answer: [
        `Imported ${plural(total.added, "row")} from ${got.name} (${got.from} to ${got.to}).`,
        ...(total.duplicates
          ? [`${total.duplicates} were already in the books and were skipped.`]
          : []),
        ...(total.refused ? [`${total.refused} could not be saved.`] : []),
        balanceWords(got.balance),
        ...(got.cut ? [got.cut] : []),
      ].join(" "),
    };
  }

  /* ------------------------------------------------------------ budgets */

  async function budgetStatus(input) {
    const month = input.month ? String(input.month).trim() : undefined;
    if (month && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month))
      return fail("Give the month as 2026-12.");
    const got = await read(books.budgets.list({ month }));
    if (!got.ok) return got;
    const today = new Date(now());
    const current = got.month === money.isoOf(today).slice(0, 7);
    const daysIn = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const rows = got.budgets.map((b) => ({
      ...b,
      over: paiseOf(b.spent) > paiseOf(b.limit),
      // What the month ends at when it goes on like this; the first days say too little.
      ...(current && today.getDate() >= 5
        ? { forecast: Math.round((paiseOf(b.spent) / today.getDate()) * daysIn) / 100 }
        : {}),
    }));
    rows.sort((a, b) => b.percent - a.percent);
    return {
      ok: true,
      month: got.month,
      budgets: rows,
      unbudgeted: got.unbudgeted,
      answer: rows.length
        ? [
            `Budgets for ${got.month}:`,
            ...rows.map(
              (b) =>
                `- ${b.category}: ${show(paiseOf(b.spent))} of ${show(paiseOf(b.limit))} (${Math.round(b.percent)}%)` +
                (b.over
                  ? `, over by ${show(paiseOf(b.spent) - paiseOf(b.limit))}`
                  : `, ${show(paiseOf(b.limit) - paiseOf(b.spent))} left`) +
                (!b.over && b.forecast > b.limit
                  ? `, heading for ${show(paiseOf(b.forecast))}`
                  : ""),
            ),
            ...(got.unbudgeted.length
              ? [
                  `No limit: ${got.unbudgeted
                    .slice(0, 6)
                    .map((u) => `${u.category} ${show(paiseOf(u.spent))}`)
                    .join(", ")}.`,
                ]
              : []),
          ].join("\n")
        : "No budget is set. Say “set a budget of 5000 for food”.",
    };
  }

  async function budgetSet(input) {
    const category = money.categoryNamed(input.category);
    if (!category) return fail("Say which category, for example food or travel.");
    if (input.remove) {
      if (input.probe) return { ok: true, probe: true, would: "budget_set", category };
      const gone = await read(books.budgets.remove(category), "The budget was not removed.");
      return gone.ok ? { ok: true, category, answer: `Removed the ${category} budget.` } : gone;
    }
    const p = input.amount == null ? null : money.toPaise(input.amount);
    if (!p) return fail("Say the monthly limit, more than zero.");
    if (input.probe)
      return { ok: true, probe: true, would: "budget_set", category, limit: p / 100 };
    const got = await read(
      books.budgets.set({ category, limit: p / 100 }),
      "The budget was not saved.",
    );
    return got.ok
      ? {
          ok: true,
          budget: got.budget,
          answer: `The ${category} budget is ${show(p)} a month${got.before ? ` (it was ${show(paiseOf(got.before.limit))})` : ""}.`,
        }
      : got;
  }

  /* ------------------------------------------------------------ invoices */

  const bill = (inv) =>
    `${inv.number} ${inv.customer} ${show(paiseOf(inv.total))}, ${inv.status}${inv.status === "paid" && inv.paidAt ? ` on ${inv.paidAt}` : inv.dueDate ? `, due ${inv.dueDate}` : ""}`;

  async function invoiceList(input) {
    const got = await read(
      books.invoices.list({
        status: input.status === "overdue" ? undefined : input.status,
        overdue: input.status === "overdue" || undefined,
        customer: String(input.customer || "").trim() || undefined,
        limit: Math.max(1, Math.min(500, Number(input.limit) || 50)),
      }),
    );
    if (!got.ok) return got;
    return {
      ok: true,
      count: got.count,
      invoices: got.invoices,
      outstanding: got.outstanding,
      answer: got.count
        ? [
            `${plural(got.count, "invoice")}, ${show(paiseOf(got.outstanding))} still to come:`,
            ...got.invoices.slice(0, 30).map((i) => `- ${bill(i)}`),
          ].join("\n")
        : "No invoice matches that.",
    };
  }

  async function invoiceRegister(input) {
    const op = String(input.op || "add");
    if (op !== "add") {
      const said = String(input.number || "").trim();
      if (!said) return fail("Say the invoice number.");
      const at = await read(books.invoices.get(said), `No invoice ${said}.`);
      if (!at.ok) return at;
      if (input.probe) return { ok: true, probe: true, would: op, invoice: at.invoice };
      if (op === "paid") {
        if (at.invoice.status === "paid")
          return {
            ok: true,
            invoice: at.invoice,
            changed: false,
            answer: `${at.invoice.number} was already paid.`,
          };
        const day = money.pastDay(input.day, now());
        if (day.error) return fail(day.error);
        const got = await read(
          books.invoices.markPaid(at.invoice.id, { date: day.iso }),
          "The invoice was not changed.",
        );
        return got.ok
          ? {
              ok: true,
              invoice: got.invoice,
              row: got.row,
              answer: `${got.invoice.number} from ${got.invoice.customer} is paid (${show(paiseOf(got.invoice.total))})${got.row ? ", and the income is in your books" : ""}.`,
            }
          : got;
      }
      if (at.invoice.status === "paid")
        return fail(`${at.invoice.number} is already paid, so it stays as it is.`);
      const status = op === "sent" ? "sent" : "cancelled";
      const got = await read(
        books.invoices.edit(at.invoice.id, { status }),
        "The invoice was not changed.",
      );
      return got.ok ? { ok: true, invoice: got.invoice, answer: `${bill(got.invoice)}.` } : got;
    }

    const customer = String(input.customer || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    if (!customer) return fail("Say who the invoice is for.");
    const p = input.amount == null ? null : money.toPaise(input.amount);
    if (!p) return fail("Say the amount, more than zero.");
    const day = money.pastDay(input.day, now());
    if (day.error) return fail(day.error);
    const due = dueDay(input.dueDate);
    if (due.error) return fail(due.error);
    if (due.iso && due.iso < day.iso) return fail("The due date is before the invoice date.");
    let sums = { subtotal: p / 100, tax: 0, total: p / 100 };
    let gst = null;
    if (input.gstRate != null) {
      // The GST split is the in-tax-invoice skill's, so there is one set of rounding rules.
      const skill = await import(pathToFileURL(GST_SKILL).href);
      const got = await skill.run({
        part: "in-gst-calc",
        amount: p / 100,
        rate: input.gstRate,
        mode: input.gstIncluded ? "inclusive" : "exclusive",
        interstate: Boolean(input.interstate),
      });
      if (!got || !got.ok)
        return fail(String((got && got.error) || "The GST could not be worked out."));
      sums = { subtotal: got.taxableValue, tax: got.gstAmount, total: got.totalAmount };
      gst = {
        rate: input.gstRate,
        ...(got.igst !== undefined ? { igst: got.igst } : { cgst: got.cgst, sgst: got.sgst }),
      };
    }
    const row = {
      customer,
      ...sums,
      ...(input.number ? { number: String(input.number).trim().slice(0, 40) } : {}),
      date: day.iso,
      dueDate: due.iso,
      status: input.sent ? "sent" : "draft",
      note: String(input.note || "")
        .trim()
        .slice(0, 500),
      ...(gst ? { extra: { gst } } : {}),
    };
    if (input.probe) return { ok: true, probe: true, would: "invoice_register", invoice: row };
    const got = await read(books.invoices.add(row), "The invoice was not saved.");
    if (!got.ok) return got;
    return {
      ok: true,
      invoice: got.invoice,
      answer: `Registered ${bill(got.invoice)}${gst ? ` (${show(paiseOf(sums.subtotal))} + GST ${show(paiseOf(sums.tax))})` : ""}. This is the register; the Documents toolkit makes the invoice file.`,
    };
  }

  /* ------------------------------------------------------------ export */

  /** A cell that a spreadsheet would run as a formula is written as text. */
  const guard = (v) => (typeof v === "string" && /^[=+@\t\r-]/.test(v) ? `'${v}` : v);

  async function exportCsv(input) {
    const what = String(input.what || "entries");
    const span = input.period || input.from || input.to ? range(input, "month") : {};
    if (span.error) return fail(span.error);
    const target = String(input.out || `exports/${what}-${money.isoOf(new Date(now()))}.csv`);
    if (!/\.csv$/i.test(target)) return fail("Save it as a .csv file.");
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    if (input.probe) return { ok: true, probe: true, would: "export_csv", file };
    let table;
    if (what === "udhaar") {
      const got = await read(books.udhaar.list({ limit: 20000 }));
      if (!got.ok) return got;
      table = [
        ["date", "person", "kind", "amount", "due", "note"],
        ...got.entries
          .filter((e) => (!span.from || e.date >= span.from) && (!span.to || e.date <= span.to))
          .map((e) => [
            e.date,
            e.person,
            e.kind,
            e.amount.toFixed(2),
            e.dueDate || "",
            e.note || "",
          ]),
      ];
    } else if (what === "invoices") {
      const got = await read(books.invoices.list({ from: span.from, to: span.to, limit: 20000 }));
      if (!got.ok) return got;
      table = [
        ["number", "date", "customer", "subtotal", "tax", "total", "status", "due", "paid on"],
        ...got.invoices.map((i) => [
          i.number,
          i.date,
          i.customer,
          Number(i.subtotal || 0).toFixed(2),
          Number(i.tax || 0).toFixed(2),
          Number(i.total).toFixed(2),
          i.status,
          i.dueDate || "",
          i.paidAt || "",
        ]),
      ];
    } else {
      const got = await read(books.list({ from: span.from, to: span.to, limit: 20000 }));
      if (!got.ok) return got;
      if (got.count > got.rows.length)
        return fail(
          `There are ${got.count} entries, more than one file takes (20000). Give a shorter period.`,
        );
      table = [
        ["date", "type", "amount", "category", "payee", "memo", "source"],
        ...got.rows.map((r) => [
          r.date,
          r.side,
          r.amount.toFixed(2),
          r.category,
          r.payee,
          r.memo,
          r.source,
        ]),
      ];
    }
    if (table.length === 1) return fail("There is nothing to export for that.");
    const text = electronModule("csv-table.cjs").stringify(table.map((r) => r.map(guard)));
    // The mark at the start makes Excel read Hindi names as they are.
    bridge.write(file, `\uFEFF${text}\r\n`, { overwrite: Boolean(input.overwrite) });
    return {
      ok: true,
      file,
      rows: table.length - 1,
      answer: `Saved ${plural(table.length - 1, "row")} to ${file}.`,
    };
  }

  const impl = {
    upi_request_qr: upiRequest,
    add_expense: addExpense,
    summary,
    search_entries: search,
    fix_entry: fixEntry,
    udhaar_add: udhaarAdd,
    udhaar_balance: udhaarBalance,
    udhaar_settle: udhaarSettle,
    import_preview: importPreview,
    import_statement: importStatement,
    budget_status: budgetStatus,
    budget_set: budgetSet,
    invoice_list: invoiceList,
    invoice_register: invoiceRegister,
    export_csv: exportCsv,
  };
  if (books) return impl;
  // The QR code and the preview need no books.
  return Object.fromEntries(
    Object.entries(impl).map(([name, fn]) => [
      name,
      name === "upi_request_qr" || name === "import_preview" ? fn : async () => ({ ...NO_BOOKS }),
    ]),
  );
}

module.exports = { create };

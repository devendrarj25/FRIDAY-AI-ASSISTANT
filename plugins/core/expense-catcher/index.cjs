"use strict";
/**
 * Expense Catcher: a copied bank message or a downloaded bill becomes a draft; the owner's yes puts it into his books.
 * It never opens a message store, never reads a one-time code and books nothing by itself.
 */
const kit = require("./kit.cjs");
const { DAY, ask, at, change, clip, count, dayOf, each, fail, niceDay, read, rupees } = kit;

const T = {
  add: "tools/productivity/money-desk#add_expense",
  search: "tools/productivity/money-desk#search_entries",
  extract: "tools/documents/documents#extract",
  ocr: "tools/media/image-studio#ocr",
};
const fresh = () => ({ drafts: [], done: [], next: 1 });

const AMOUNT =
  /(?:₹|\brs\.?|\binr\b)\s*([\d,]+(?:\.\d{1,2})?)|\b([\d,]+(?:\.\d{1,2})?)\s*(?:₹|rs\b|inr\b|rupees\b)/i;
/** "A/C X1234 debited by 250.0": State Bank names no currency. */
const BARE_AMOUNT =
  /\b(?:debited|credited)\s+(?:by|with|for)\s+()?([\d,]+(?:\.\d{1,2})?)(?![\d/-])/i;
const amountIn = (text) => {
  const hit = AMOUNT.exec(text) || BARE_AMOUNT.exec(text);
  const n = hit ? Number((hit[1] || hit[2]).replace(/,/g, "")) : NaN;
  return n > 0 && n < 1e9 ? n : 0;
};
const OUT =
  /\b(?:debited|debit(?:ed)?|spent|paid|purchase|withdrawn|withdrawal|sent|txn of|transaction of|deducted|charged)\b|डेबिट|कटे|काटे|निकाले|भुगतान/i;
const IN = /\b(?:credited|received|deposited|refund(?:ed)?|cashback)\b|क्रेडिट|जमा|प्राप्त/i;
const NOT_A_PAYMENT =
  /\b(?:otp|one[- ]time|verification code|do not share|pre-?approved|loan offer|apply now|win |won |lucky|offer valid|get upto|get up to|declined|failed|unsuccessful|could not be processed|will be debited|is due|due on|due date|payment request|has requested|requested money|autopay .*(?:scheduled|set)|e-?mandate .*(?:created|registered))\b/i;
/** The payee is what stands after "to", "at" or "from" up to the next part of such a message. */
const STOP =
  "(?=\\s+(?:on|via|ref(?:no)?|not you|upi|using|dated|avl|bal|from|to|at|by|for|is|has|if|not|info)\\b|[.;,(\\n]|\\s-|$)";
const PAYEE = {
  expense: [
    new RegExp(`\\b(?:to|towards)\\s+(?:vpa\\s+)?([^\\s].{1,60}?)${STOP}`, "i"),
    new RegExp(`\\bat\\s+([^\\s\\d].{1,60}?)${STOP}`, "i"),
    /\bvpa\s+([\w.-]+@\w+)/i,
    /;\s*([A-Za-z][\w .&'-]{2,40}?)\s+credited/i,
    /\binfo:?\s*([^\s.;]{3,60})/i,
  ],
  income: [
    new RegExp(`\\bfrom\\s+(?:vpa\\s+)?([^\\s].{1,60}?)${STOP}`, "i"),
    new RegExp(`\\bby\\s+(?:vpa\\s+)?([^\\s].{1,60}?)${STOP}`, "i"),
    /\bvpa\s+([\w.-]+@\w+)/i,
    /\binfo:?\s*([^\s.;]{3,60})/i,
  ],
};
const NO_PAYEE =
  /^(?:a\/?c|account|acct|your|the|you|bank|card|\[number|xx|\*|\d|(?:neft|imps|rtgs|upi|transfer|cash|cheque)\b)/i;

/** One bank or UPI message as a draft, or why it is none. */
function readMessage(raw, now) {
  const text = String(raw || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1500);
  if (!text) return { error: "There is no text." };
  if (NOT_A_PAYMENT.test(text))
    return { error: "This is no finished payment, so nothing was noted.", notAPayment: true };
  const amount = amountIn(text);
  if (!amount) return { error: "There is no amount in rupees in it.", notAPayment: true };
  const out = OUT.exec(text);
  const back = IN.exec(text);
  if (!out && !back)
    return { error: "It does not say that money was paid or received.", notAPayment: true };
  // "debited … ; Swiggy credited": the first word is about the owner's account.
  const refund = /\brefund|cashback|reversed/i.test(text);
  const side = refund || (back && (!out || back.index < out.index)) ? "income" : "expense";
  const payee = PAYEE[side]
    .map((rule) => clip(rule.exec(text)?.[1], 60).replace(/^(?:m\/s|mr|ms)\.?\s+/i, ""))
    .find((name) => name.length > 1 && !NO_PAYEE.test(name));
  // Only digits with signs between them are a day: "A/C *1234" is none.
  const near =
    /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[-/ .]?[A-Za-z]{3}[-/ .]?\d{2,4})\b/.exec(
      text.replace(AMOUNT, " "),
    );
  const read = near
    ? kit.readDay(
        near[1]
          .replace(/^(\d{1,2})([A-Za-z]{3})(\d{2,4})$/, "$1 $2 $3")
          .replace(/[-/ .]([A-Za-z]{3})[-/ .]/, " $1 "),
        now,
        { past: true },
      )
    : "";
  const today = dayOf(now);
  // A date in the future or long ago was another number.
  const day = read && read <= today && kit.daysBetween(read, today) <= 400 ? read : today;
  return {
    amount,
    side,
    payee: payee || "",
    day,
    method: /\bupi\b|@\w+/i.test(text)
      ? "UPI"
      : /\bcard\b/i.test(text)
        ? "card"
        : /\batm\b/i.test(text)
          ? "cash"
          : /neft|imps|rtgs/i.test(text)
            ? "transfer"
            : "",
  };
}

/** The total of a bill: the line that says it, else the largest amount. */
function readBill(raw, now) {
  const text = String(raw || "").slice(0, 60_000);
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const number = (row) => {
    const all = [...row.matchAll(/(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)/gi)]
      .map((hit) => Number(hit[1].replace(/,/g, "")))
      .filter((n) => n > 0 && n < 1e8);
    return all.at(-1) || 0;
  };
  const total = [
    "grand total|amount payable|total payable|net payable|amount due|total amount|bill amount",
    "total",
  ]
    .map((words) =>
      rows.findIndex(
        (row) => new RegExp(`\\b(?:${words})\\b`, "i").test(row) && !/sub ?total/i.test(row),
      ),
    )
    .filter((i) => i >= 0)
    .map(
      (i) =>
        number(rows[i].replace(/^.*?(?:total|payable|due|amount)/i, "")) ||
        number(rows[i + 1] || ""),
    )
    .find((n) => n > 0);
  const marked = [...text.matchAll(/(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d{1,2})?)/gi)].map((hit) =>
    Number(hit[1].replace(/,/g, "")),
  );
  const amount = total || Math.max(0, ...marked);
  if (!amount) return { error: "No total was found in this bill." };
  const date = rows
    .map(
      (row) =>
        /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[ -][A-Za-z]{3,9}[ -,]+\d{2,4})\b/.exec(
          row,
        )?.[1],
    )
    .find(Boolean);
  const day = date ? kit.readDay(date.replace(/-([A-Za-z]+)-/, " $1 "), now, { past: true }) : "";
  const payee = rows.find(
    (row) =>
      /[A-Za-z]{3}/.test(row) && !/invoice|receipt|bill|tax|original|page|date|gstin/i.test(row),
  );
  return {
    amount,
    side: "expense",
    payee: clip(payee, 60),
    day: day && day <= dayOf(now) ? day : dayOf(now),
    method: "",
  };
}

const same = (a, b) =>
  a.amount === b.amount &&
  a.side === b.side &&
  a.day === b.day &&
  a.payee.toLowerCase() === b.payee.toLowerCase();
/** Adds a draft once: the same payment copied twice is one. */
function keep(ctx, draft, source) {
  return change(ctx, fresh, (state) => {
    const known = [...state.drafts, ...state.done].find((one) => same(one, draft));
    if (known) return { ...known, known: true };
    const row = { id: state.next, ...draft, source, at: Date.now() };
    state.next += 1;
    state.drafts = [...state.drafts, row].slice(-100);
    return row;
  });
}
const describe = (one) =>
  `${one.id}. ${rupees(one.amount)} ${one.side === "income" ? "from" : "to"} ${one.payee || "someone"}, ${niceDay(one.day)}`;

async function showCard(ctx) {
  const { drafts } = read(ctx, fresh);
  await ctx.friday.card({
    level: "info",
    title: drafts.length ? `${count(drafts.length, "payment")} to note` : "Expenses",
    // Who was paid and how much stays on the Plugins page's own answers, not on a card.
    text: drafts.length
      ? "Look at them, then say yes. Nothing is in your books yet."
      : "Copy a bank message or download a bill, and a draft appears here.",
    actions: drafts.length
      ? [
          { label: "Show them", command: "expense_drafts" },
          { label: "Note all", command: "save_expenses" },
          { label: "Drop all", command: "drop_expense", args: { all: true } },
        ]
      : [],
  });
}

const BILL_FILE = /\b(?:invoice|bill|receipt|challan|recharge)\b/i;
async function readFileText(ctx, file) {
  if (/\.(?:pdf|docx|txt|csv|xlsx|html?)$/i.test(file))
    return ask(ctx, T.extract, { path: file }, 90_000);
  if (/\.(?:png|jpe?g|webp|bmp|tiff?)$/i.test(file)) return ask(ctx, T.ocr, { path: file }, 90_000);
  return fail("A bill is a PDF, a document or a picture.");
}

module.exports = {
  "on-clipboard": async (payload, ctx) => {
    let news = 0;
    for (const one of each(payload)) {
      const text = String(one.text || "");
      // Only what looks like the message of a bank; any other copied text is not touched.
      if (
        text.length < 20 ||
        text.length > 1000 ||
        !/\b(?:a\/?c|acct?|account|card|upi|vpa|bank|wallet)\b|खात[ाे]|बैंक|यूपीआई/i.test(text)
      )
        continue;
      const draft = readMessage(text, at(one));
      if (!draft.error && !keep(ctx, draft, "message").known) news += 1;
    }
    if (news) await showCard(ctx);
    if (news && ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: `new:${dayOf(at(payload))}:${read(ctx, fresh).next}`,
        title: `${count(news, "payment")} to note`,
        body: "I read it from the message you copied. Say “save my expenses” to put it into your books.",
      });
    return { ok: true, drafts: news };
  },
  "on-download": async (payload, ctx) => {
    let news = 0;
    for (const one of each(payload)) {
      if (
        !BILL_FILE.test(String(one.name || "").replace(/[_.-]+/g, " ")) ||
        Number(one.bytes) > 15_000_000
      )
        continue;
      const got = await readFileText(ctx, String(one.path || ""));
      if (!got.ok) continue;
      const draft = readBill(got.value.text, at(one));
      if (!draft.error && !keep(ctx, draft, clip(one.name, 100)).known) news += 1;
    }
    if (news) await showCard(ctx);
    return { ok: true, drafts: news };
  },
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    change(ctx, fresh, (state) => {
      state.drafts = state.drafts.filter((one) => now - one.at < 60 * DAY);
      state.done = state.done.filter((one) => now - one.at < 60 * DAY);
    });
    const { drafts } = read(ctx, fresh);
    await showCard(ctx);
    if (drafts.length && ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: `open:${dayOf(now)}`,
        title: `${count(drafts.length, "payment")} not noted yet`,
        body: "Say “show my expense drafts”, then save or drop them.",
      });
    return { ok: true, waiting: drafts.length };
  },

  register(ctx) {
    ctx.tools.register("read_payment", async ({ text }) => {
      const draft = readMessage(text, Date.now());
      if (draft.error) return { ok: true, noted: false, answer: draft.error };
      const row = keep(ctx, draft, "message");
      await showCard(ctx);
      return {
        ok: true,
        noted: true,
        draft: row,
        answer: row.known
          ? `I have that one already: ${describe(row)}.`
          : `Draft ${describe(row)}. Say “save expense ${row.id}” to note it.`,
      };
    });
    ctx.tools.register("read_bill", async ({ path: file }) => {
      const got = await readFileText(ctx, file);
      if (!got.ok) return got;
      const draft = readBill(got.value.text, Date.now());
      if (draft.error) return fail(draft.error, { notFound: true });
      const row = keep(ctx, draft, clip(String(file).split(/[\\/]/).pop(), 100));
      await showCard(ctx);
      return {
        ok: true,
        draft: row,
        answer: `Draft ${describe(row)}. Check the amount before you save it.`,
      };
    });
    ctx.tools.register("expense_drafts", () => {
      const { drafts } = read(ctx, fresh);
      const sum = drafts
        .filter((one) => one.side === "expense")
        .reduce((all, one) => all + one.amount, 0);
      return {
        ok: true,
        drafts,
        answer: drafts.length
          ? `${drafts.map(describe).join("\n")}\n${rupees(sum)} going out in all.`
          : "No draft waits.",
      };
    });
    ctx.tools.register("fix_expense", ({ id, amount, payee, day, side }) => {
      const now = Date.now();
      const when = day ? kit.readDay(day, now, { past: true }) : "";
      if (day && !when) return fail(`“${clip(day, 40)}” is no day I can read.`);
      const row = change(ctx, fresh, (state) => {
        const one = state.drafts.find((draft) => draft.id === id);
        if (one)
          Object.assign(one, {
            ...(amount ? { amount } : {}),
            ...(payee ? { payee: clip(payee, 60) } : {}),
            ...(when ? { day: when } : {}),
            ...(side ? { side } : {}),
          });
        return one;
      });
      return row
        ? { ok: true, draft: row, answer: `Now: ${describe(row)}.` }
        : fail("There is no draft with that number.", { notFound: true });
    });
    ctx.tools.register("save_expenses", async ({ id, category }) => {
      const rows = read(ctx, fresh).drafts.filter((one) => !id || one.id === id);
      if (!rows.length)
        return {
          ok: true,
          saved: 0,
          answer: id ? "There is no draft with that number." : "No draft waits.",
        };
      const saved = [];
      const doubles = [];
      for (const one of rows.slice(0, 20)) {
        const known = await ask(ctx, T.search, {
          from: one.day,
          to: one.day,
          minAmount: one.amount,
          maxAmount: one.amount,
          side: one.side,
          limit: 5,
        });
        const found = known.ok && (known.value.entries || known.value.rows || []).length > 0;
        if (found && !id) {
          doubles.push(one);
          continue;
        }
        const done = await ask(
          ctx,
          T.add,
          {
            text: `${one.amount} ${one.payee || "payment"}`,
            ...(one.payee ? { payee: one.payee } : {}),
            ...(category ? { category } : {}),
            day: one.day,
            side: one.side,
            note: one.method
              ? `${one.method}, from a ${one.source === "message" ? "bank message" : "bill"}`
              : "",
          },
          0,
        );
        if (!done.ok) {
          await showCard(ctx);
          return saved.length
            ? {
                ok: true,
                saved: saved.length,
                stopped: done.error,
                answer: `${count(saved.length, "entry", "entries")} saved, then it stopped: ${done.error}`,
              }
            : done;
        }
        saved.push(one);
        change(ctx, fresh, (state) => {
          state.drafts = state.drafts.filter((draft) => draft.id !== one.id);
          state.done = [...state.done, { ...one, at: Date.now() }].slice(-300);
        });
      }
      await showCard(ctx);
      return {
        ok: true,
        saved: saved.length,
        ...(doubles.length ? { alreadyThere: doubles } : {}),
        answer: `${count(saved.length, "entry", "entries")} in your books.${doubles.length ? ` Not saved, because the same amount is there on that day: ${doubles.map(describe).join("; ")}. Say “save expense ${doubles[0].id}” if it is another one.` : ""}`,
      };
    });
    ctx.tools.register("drop_expense", async ({ id, all = false }) => {
      if (!id && !all) return fail("Say which draft by its number, or all of them.");
      const gone = change(ctx, fresh, (state) => {
        const before = state.drafts.length;
        state.drafts = all ? [] : state.drafts.filter((one) => one.id !== id);
        return before - state.drafts.length;
      });
      await showCard(ctx);
      return {
        ok: true,
        dropped: gone,
        answer: gone ? `${count(gone, "draft")} dropped.` : "There is no draft with that number.",
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const now = new Date(2026, 11, 25, 12).getTime();
    const paid = readMessage(
      "Rs.450.00 debited from a/c XX12 on 24-12-26 to VPA swiggy@icici. UPI Ref 1",
      now,
    );
    const got = readMessage(
      "INR 25,000 credited to your a/c XX12 on 23-Dec-26 from ASHA TRADERS via NEFT",
      now,
    );
    const code = readMessage("482913 is your OTP for Rs 450 at Swiggy. Do not share it.", now);
    return paid.amount === 450 &&
      paid.side === "expense" &&
      paid.payee === "swiggy@icici" &&
      paid.day === "2026-12-24" &&
      got.side === "income" &&
      got.payee === "ASHA TRADERS" &&
      code.notAPayment
      ? { ok: true }
      : fail("Bank messages are not read right.");
  },
};

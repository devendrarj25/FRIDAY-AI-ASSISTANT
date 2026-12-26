"use strict";
// Invoice and GST Register: invoices are the ones of Money Desk's register; only purchase bills, which nothing else keeps,
// are records of this module. Every figure is worked out in paise, and nothing is filed or paid.

const MONEY = "tools/productivity/money-desk";
const VALIDATE = "tools/knowledge/india-codes#validate";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const fail = (error) => ({ ok: false, error });
const paise = (value) => Math.round((Number(value) || 0) * 100);
const back = (value) => value / 100;
const rupees = (value) =>
  `${value < 0 ? "-" : ""}₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Math.abs(value))}`;
const two = (value) => String(value).padStart(2, "0");
const dayOf = (at) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
const nowOf = (tools) => (tools.now ? tools.now() : new Date());

/** When the usual returns are due. The department sometimes gives more time; then the portal says so. */
const RETURN_DAYS = [
  {
    from: "2021-01-01",
    to: null,
    monthly: { gstr1: 11, gstr3b: 20 },
    quarterly: { gstr1: 13, gstr3b: 22 },
    source:
      "CBIC notification 83/2020-Central Tax (GSTR-1) and rule 61 of the CGST Rules (GSTR-3B)",
    checkedAt: "2026-12-26",
  },
];

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
const HINDI_MONTHS = "जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर".split(" ");
const said = (month) => `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/** The next days on which a return is due, from `today` on. */
function returnDates(today, filing) {
  const [y, m] = today.split("-").map(Number);
  const out = [];
  for (let step = 0; out.length < 4 && step < 14; step += 1) {
    const at = new Date(Date.UTC(y, m - 1 + step, 1));
    const month = `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}`;
    const rule = RETURN_DAYS.find(
      (one) => one.from <= `${month}-01` && (!one.to || one.to >= `${month}-01`),
    );
    if (!rule || (filing === "quarterly" && ![0, 3, 6, 9].includes(at.getUTCMonth()))) continue;
    const before = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1));
    const last = `${before.getUTCFullYear()}-${two(before.getUTCMonth() + 1)}`;
    const first = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 3, 1));
    const about =
      filing === "quarterly" ? `${MONTHS[first.getUTCMonth()]} to ${said(last)}` : said(last);
    for (const [name, form] of [
      ["gstr1", "GSTR-1"],
      ["gstr3b", "GSTR-3B and its tax"],
    ]) {
      const day = `${month}-${two(rule[filing][name])}`;
      if (day < today) continue;
      const days = Math.round((Date.parse(day) - Date.parse(today)) / 86400000);
      out.push({
        day,
        what: `${form} for ${about}${filing === "quarterly" && name === "gstr3b" ? " (the 24th in the northern and eastern states)" : ""}`,
        when: days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`,
      });
    }
  }
  return out.slice(0, 4);
}

/**
 * The month that is meant, as 2026-12: written so, by its name with or without the year (the last one of that name), or
 * "last month". Left empty it is last month as long as its GSTR-3B is still to come, and this month after that.
 */
function monthOf(text, now) {
  const ago = (steps) => dayOf(new Date(now.getFullYear(), now.getMonth() - steps, 1)).slice(0, 7);
  const line = String(text || "")
    .trim()
    .toLowerCase();
  if (!line) return ago(now.getDate() <= RETURN_DAYS.at(-1).monthly.gstr3b ? 1 : 0);
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(line)) return line;
  if (/^(?:last|previous|pichh?l[ae]|पिछल[ाे]) /.test(line)) return ago(1);
  if (/^(?:this|is|इस) /.test(line)) return ago(0);
  const [, name, year] = /^(\p{L}[\p{L}\p{M}]{2,})[\s,]*(\d{4})?$/u.exec(line) || [];
  const at = [MONTHS, HINDI_MONTHS]
    .map((list) => list.findIndex((one) => name && one.toLowerCase().startsWith(name)))
    .find((index) => index >= 0);
  if (at === undefined) return "";
  return `${year || now.getFullYear() - (at > now.getMonth() ? 1 : 0)}-${two(at + 1)}`;
}

function overview(tools, { month, filing = "monthly", given }) {
  const now = nowOf(tools);
  const wanted = monthOf(month, now);
  if (!wanted) return fail("Write the month like 2026-12 or November 2026.");
  if (!given) return asks(ask("list", `${MONEY}#invoice_list`, { limit: 500 }));
  const today = dayOf(now);
  const all = given.list.invoices || [];
  const issued = all.filter((one) => ["sent", "overdue", "paid"].includes(one.status));
  const state = (one) => (one.overdue ? "late" : one.status);
  const sales = issued.filter((one) => String(one.date).startsWith(wanted));
  const heads = { CGST: [0, 0], SGST: [0, 0], IGST: [0, 0] };
  const rates = new Map();
  for (const one of sales) {
    const gst = one.extra?.gst || {};
    if (gst.igst) heads.IGST[0] += paise(gst.igst);
    else {
      heads.CGST[0] += paise(gst.cgst);
      heads.SGST[0] += paise(gst.sgst);
    }
    const rate = Number(gst.rate) || 0;
    const row = rates.get(rate) || { rate, value: 0, tax: 0, count: 0 };
    row.value += paise(one.subtotal);
    row.tax += paise(one.tax);
    row.count += 1;
    rates.set(rate, row);
  }
  const bought = tools.data.list("purchases").filter((one) => String(one.day).startsWith(wanted));
  const canClaim = (one) => one.claim !== false && Boolean(one.gstin);
  for (const one of bought.filter(canClaim)) {
    const tax = paise(one.tax);
    if (one.igst) heads.IGST[1] += tax;
    else {
      heads.CGST[1] += Math.floor(tax / 2);
      heads.SGST[1] += tax - Math.floor(tax / 2);
    }
  }
  const total = (index) => Object.values(heads).reduce((sum, row) => sum + row[index], 0);
  const open = issued.filter((one) => one.status !== "paid");
  const late = open.filter((one) => one.overdue);
  const [outTax, inTax] = [total(0), total(1)];
  const dates = returnDates(today, filing);
  const drafts = all.filter(
    (one) => one.status === "draft" && String(one.date).startsWith(wanted),
  ).length;
  const answer = [
    sales.length || bought.length
      ? `${said(wanted)}: ${rupees(back(outTax))} GST on sales, ${rupees(back(inTax))} input tax, so ${outTax >= inTax ? `about ${rupees(back(outTax - inTax))} to pay` : `${rupees(back(inTax - outTax))} carried forward`}.`
      : `No invoice and no purchase bill in ${said(wanted)}.`,
    late.length
      ? `Late: ${late
          .slice(0, 3)
          .map((one) => `${one.number} ${one.customer} ${rupees(one.total)}`)
          .join(", ")}.`
      : "",
    drafts ? `${drafts} ${drafts === 1 ? "draft is" : "drafts are"} not counted until sent.` : "",
    dates[0]
      ? `Next: ${dates[0].what}, ${dates[0].day}. These are the usual days (${RETURN_DAYS[0].source}, checked ${RETURN_DAYS[0].checkedAt}); the portal has the last word.`
      : "",
  ];
  return {
    ok: true,
    answer: answer.filter(Boolean).join(" "),
    month: wanted,
    sales: back(sales.reduce((sum, one) => sum + paise(one.subtotal), 0)),
    outTax: back(outTax),
    inTax: back(inTax),
    toPay: back(Math.max(0, outTax - inTax)),
    unpaid: back(open.reduce((sum, one) => sum + paise(one.total), 0)),
    lateCount: late.length,
    heads: Object.entries(heads)
      .filter(([, row]) => row[0] || row[1])
      .map(([name, row]) => ({
        name,
        out: back(row[0]),
        in: back(row[1]),
        left: back(row[0] - row[1]),
      })),
    rates: [...rates.values()]
      .sort((a, b) => a.rate - b.rate)
      .map((one) => ({ ...one, value: back(one.value), tax: back(one.tax) })),
    invoices: sales.map((one) => ({ ...one, state: state(one) })),
    open: open
      .map((one) => ({ ...one, state: state(one) }))
      .sort((a, b) => String(a.dueDate || "9").localeCompare(String(b.dueDate || "9"))),
    purchases: bought.map((one) => ({
      ...one,
      note: canClaim(one) ? "taken" : one.gstin ? "not to be taken" : "no GSTIN",
    })),
    dates,
  };
}

function invoice(_tools, { given, ...args }) {
  if (!given) return asks(ask("done", `${MONEY}#invoice_register`, { op: "add", ...args }));
  const made = given.done.invoice;
  return {
    ok: true,
    answer: `${given.done.answer}${endedRate(args.gstRate, made?.date)}`,
    invoice: made,
  };
}
/** 12% and 28% ended on 22 September 2025 (56th GST Council); tobacco goods kept 28% until 1 February 2026. */
const endedRate = (rate, day) =>
  (rate === 12 && day >= "2025-09-22") || (rate === 28 && day >= "2026-02-01")
    ? ` GST of ${rate}% ended on 22 September 2025: check the rate of this item before you send the bill.`
    : "";

function mark(_tools, { number, op, given }) {
  if (!given) return asks(ask("done", `${MONEY}#invoice_register`, { op, number }));
  return { ok: true, answer: given.done.answer };
}

function purchase(
  tools,
  { supplier, amount, gstRate, number = "", day, gstin = "", interstate, claim = true, given },
) {
  const code = gstin.replace(/\s/g, "").toUpperCase();
  if (code && !given) return asks(ask("check", VALIDATE, { value: code, kind: "gstin" }));
  if (code && !given.check.valid)
    return fail(
      `That GSTIN is not written correctly, so the bill was not saved. ${given.check.answer || ""}`.trim(),
    );
  const mine = tools.data.list("business")[0]?.gstin;
  const igst = interstate ?? Boolean(code && mine && mine.slice(0, 2) !== code.slice(0, 2));
  const double = tools.data
    .list("purchases")
    .find(
      (one) =>
        number && one.number === number && one.supplier.toLowerCase() === supplier.toLowerCase(),
    );
  if (double)
    return fail(
      `Bill ${number} of ${supplier} is there already, from ${double.day}. Remove it first if it was wrong.`,
    );
  const tax = back(Math.round((paise(amount) * gstRate) / 100));
  const bill = {
    supplier,
    amount,
    rate: gstRate,
    tax,
    day: day || dayOf(nowOf(tools)),
    igst,
    claim,
    ...(number ? { number } : {}),
    ...(code ? { gstin: code } : {}),
  };
  tools.data.add("purchases", bill);
  const kind = igst
    ? `IGST ${rupees(tax)}`
    : `CGST ${rupees(back(Math.floor(paise(tax) / 2)))} and SGST ${rupees(back(Math.ceil(paise(tax) / 2)))}`;
  return {
    ok: true,
    answer: `Noted: ${supplier}, ${rupees(amount)} before GST, ${kind}. ${!code ? "Without the supplier's GSTIN no input tax can be taken." : claim ? "It counts as input tax once it shows in your GSTR-2B." : "No input tax is taken."} It is not in your expenses.`,
    purchase: bill,
  };
}

function gstin(_tools, { value, given }) {
  if (!given) return asks(ask("check", VALIDATE, { value, kind: "gstin" }));
  return {
    ok: true,
    answer: given.check.answer,
    valid: given.check.valid === true,
    state: given.check.state || "",
  };
}

/** `Notebook, 2, 60` on each line; the price may hold Indian commas (1,20,000). */
function linesOf(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts =
        /^(.+?)\s*[,;|\t]\s*(\d+(?:\.\d+)?)\s*[,;|\t]\s*₹?\s*(\d[\d,]*(?:\.\d+)?)$/.exec(line);
      if (!parts)
        throw new Error(
          `I cannot read the line “${line.slice(0, 80)}”. Write name, quantity, price.`,
        );
      const [qty, price] = [Number(parts[2]), Number(parts[3].replace(/,/g, ""))];
      return { name: parts[1], qty, price, amount: back(Math.round(qty * paise(price))) };
    });
}

function documentOf(tools, { number, items = "", given }) {
  const found = (given.list.invoices || []).find(
    (one) => one.number.toLowerCase() === number.trim().toLowerCase(),
  );
  if (!found) return fail(`There is no invoice ${number} in the register.`);
  const gst = found.extra?.gst || {};
  const lines = items.trim()
    ? linesOf(items)
    : [
        {
          name: found.note || "Goods and services",
          qty: 1,
          price: found.subtotal,
          amount: found.subtotal,
        },
      ];
  const sum = lines.reduce((total, one) => total + paise(one.amount), 0);
  if (sum !== paise(found.subtotal))
    return fail(
      `The lines come to ${rupees(back(sum))}, but ${found.number} says ${rupees(found.subtotal)} before GST. Correct one of them.`,
    );
  const me = tools.data.list("business")[0];
  return { ok: true, found, gst, lines, me };
}

function documentLook(tools, args) {
  if (!args.given) return asks(ask("list", `${MONEY}#invoice_list`, { limit: 500 }));
  const made = documentOf(tools, args);
  if (!made.ok) return made;
  const { found, me, lines } = made;
  return {
    ok: true,
    answer: `${found.number} for ${found.customer}: ${rupees(found.subtotal)} and GST ${rupees(found.tax)}, ${rupees(found.total)} in all.${me ? ` From ${me.name}${me.gstin ? `, GSTIN ${me.gstin}` : ""}.` : " Fill in “My business” first, so your name stands on it."}`,
    items: lines,
  };
}

function document(tools, args) {
  if (!args.given) return asks(ask("list", `${MONEY}#invoice_list`, { limit: 500 }));
  if (args.given.file)
    return {
      ok: true,
      answer: `The invoice is saved as ${args.given.file.path || args.given.file.out || args.given.file.file || "a Word file in exports"}.`,
    };
  const made = documentOf(tools, args);
  if (!made.ok) return made;
  const { found, gst, lines, me } = made;
  if (!me) return fail("Fill in “My business” first, so your name stands on the invoice.");
  const split = gst.rate
    ? gst.igst
      ? `IGST ${gst.rate}%: ${rupees(gst.igst)}`
      : `CGST ${gst.rate / 2}%: ${rupees(gst.cgst)}, SGST ${gst.rate / 2}%: ${rupees(gst.sgst)}`
    : "";
  return asks(
    ask("file", "tools/documents/documents#work", {
      op: "invoice",
      out: `exports/${found.number.replace(/[^\w-]+/g, "-")}.docx`,
      overwrite: args.replace === true,
      data: {
        number: found.number,
        date: found.date,
        from: [me.name, me.address, me.gstin ? `GSTIN ${me.gstin}` : ""].filter(Boolean).join(", "),
        to: found.customer,
        currency: "INR",
        tax_percent: gst.rate || 0,
        items: lines.map(({ name, qty, price }) => ({ name, qty, price })),
        notes: [split, found.dueDate ? `Please pay by ${found.dueDate}.` : "", found.note || ""]
          .filter(Boolean)
          .join(" "),
      },
    }),
  );
}

function me(tools, { name, gstin: code = "", address = "", given }) {
  const clean = code.replace(/\s/g, "").toUpperCase();
  if (clean && !given) return asks(ask("check", VALIDATE, { value: clean, kind: "gstin" }));
  if (clean && !given.check.valid)
    return fail("That GSTIN is not written correctly, so nothing was saved.");
  tools.data.put("business", { id: "me", name, gstin: clean, address });
  return {
    ok: true,
    answer: `Your invoices now say ${name}${clean ? `, GSTIN ${clean} (${given.check.state})` : ""}.`,
  };
}

function selfTest() {
  const rows = {
    purchases: [
      {
        day: "2026-12-05",
        supplier: "A",
        gstin: "27AAPFU0939F1ZV",
        amount: 1000,
        rate: 5,
        tax: 50.01,
        igst: false,
        claim: true,
      },
    ],
    business: [],
  };
  const tools = {
    now: () => new Date(2027, 0, 12),
    data: { list: (name) => rows[name], add: () => {} },
  };
  const list = {
    invoices: [
      {
        number: "1",
        customer: "B",
        date: "2026-12-10",
        subtotal: 1000,
        tax: 180,
        total: 1180,
        status: "sent",
        overdue: true,
        dueDate: "2027-01-01",
        extra: { gst: { rate: 18, cgst: 90, sgst: 90 } },
      },
    ],
  };
  const seen = overview(tools, { given: { list } });
  if (
    seen.month !== "2026-12" ||
    seen.outTax !== 180 ||
    seen.inTax !== 50.01 ||
    seen.toPay !== 129.99 ||
    seen.lateCount !== 1
  )
    throw new Error(`the month is wrong: ${JSON.stringify(seen)}`);
  if (seen.dates[0].day !== "2027-01-20")
    throw new Error(`the next date is wrong: ${seen.dates[0].day}`);
  if (linesOf("Steel rod, 12 mm, 2, 1,20,000")[0].amount !== 240000)
    throw new Error("a line was read wrong");
  return { ok: true };
}

module.exports = {
  overview,
  invoice,
  mark,
  purchase,
  gstin,
  document_look: documentLook,
  document,
  me,
  selfTest,
};

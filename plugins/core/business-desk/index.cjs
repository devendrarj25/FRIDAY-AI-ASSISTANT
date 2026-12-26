// FRIDAY · Business Desk
//
// For a business run alone: who has not paid and what to write to them, and the usual GST, TDS and advance tax dates.
// The figures come from FRIDAY's own books (Money Desk) and stay on this PC. It writes the words of a reminder; it
// sends nothing, it opens the chat with the text ready when the owner presses the button and he presses Send.

const EMPTY = { followed: {}, filed: {} };
const DAY = 86_400_000;
const BOOKS = "tools/productivity/money-desk";

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

const two = (n) => String(n).padStart(2, "0");
const dayOf = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** Midday of a day written 2027-03-12 or 12/3/2027, or null when there is no such day. */
function readDay(text) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(text || "").trim());
  const indian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(text || "").trim());
  const [y, m, d] = iso
    ? iso.slice(1).map(Number)
    : indian
      ? [+indian[3], +indian[2], +indian[1]]
      : [];
  const at = y ? new Date(y, m - 1, d, 12) : null;
  return at && at.getMonth() === m - 1 && at.getDate() === d ? at.getTime() : null;
}
const daysUntil = (at, now) => Math.round((at - readDay(dayOf(now))) / DAY);
const inWords = (days) =>
  days === 0
    ? "today"
    : days === 1
      ? "tomorrow"
      : days < 0
        ? `${-days} day(s) ago`
        : `in ${days} days`;
const showDay = (at) =>
  new Date(at).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** The daily look comes at the time of the setting; it is set again only when that changed. */
async function keepTime(ctx) {
  const at = String(ctx.settings.remindAt || "").trim();
  const { items = [] } = await ctx.friday.schedule.list();
  if (
    /^([01]?\d|2[0-3]):[0-5]\d$/.test(at) &&
    items.find((one) => one.id === "daily")?.at !== at.padStart(5, "0")
  )
    await ctx.friday.schedule.set({ id: "daily", at });
}

/** Tells about the same thing at most once in `days`; one that was held back (a call, quiet hours) is tried again. */
async function tellAgain(ctx, at, key, days, note) {
  const { told = {} } = await load(ctx);
  if (at - (told[key] || 0) < days * DAY - 3_600_000) return false;
  const { shown } = await ctx.friday.notify({ ...note, key });
  if (shown)
    await change(ctx, (state) => {
      const all = Object.entries({ ...state.told, [key]: at }).sort((a, b) => b[1] - a[1]);
      state.told = Object.fromEntries(all.slice(0, 60));
    });
  return shown === true;
}

const rupees = (amount) =>
  `₹${Number(amount || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const keyOf = (name) =>
  String(name || "")
    .trim()
    .toLowerCase();

/* who owes money */

async function owed(ctx, now) {
  const [bills, khata] = await Promise.all([
    ctx.friday.tool(`${BOOKS}#invoice_list`, { status: "overdue", limit: 200 }),
    ctx.friday.tool(`${BOOKS}#udhaar_balance`, {}),
  ]);
  if (!bills.ok && !khata.ok)
    return {
      ok: false,
      offline: bills.offline || bills.dryRun,
      error: bills.error || "The books did not answer.",
    };
  const today = dayOf(now);
  const people = new Map();
  const add = (name, row) => {
    const one = people.get(keyOf(name)) || {
      name: String(name).slice(0, 100),
      amount: 0,
      late: 0,
      bills: [],
    };
    one.amount += row.amount;
    one.late = Math.max(one.late, row.late);
    if (row.bill) one.bills.push(row.bill);
    people.set(keyOf(name), one);
  };
  for (const row of bills.ok ? bills.value.invoices || [] : [])
    if (row.dueDate && row.dueDate < today)
      add(row.customer, {
        amount: Number(row.total) || 0,
        late: -daysUntil(readDay(row.dueDate), now),
        bill: String(row.number || "").slice(0, 40),
      });
  for (const row of khata.ok ? khata.value.people || [] : [])
    if (row.balance > 0 && row.nextDue && row.nextDue < today)
      add(row.person, { amount: row.balance, late: -daysUntil(readDay(row.nextDue), now) });
  const { followed } = await load(ctx);
  const gap = ctx.settings.followEveryDays ?? 5;
  const rows = [...people.values()]
    .map((row) => {
      const last = followed[keyOf(row.name)] || { n: 0, at: 0 };
      return {
        ...row,
        asked: last.n,
        askedAt: last.at,
        turn: !last.at || now - last.at >= gap * DAY - 3_600_000,
      };
    })
    .sort((a, b) => b.late - a.late || b.amount - a.amount);
  return { ok: true, rows, total: rows.reduce((sum, row) => sum + row.amount, 0) };
}

/** The words of a reminder: friendly first, plain the second time, firm from the third. */
function draft(row, { language = "Hinglish", business = "" }) {
  const step = Math.min(2, row.asked || 0);
  const amount = rupees(row.amount);
  const bill = row.bills.length ? row.bills.slice(0, 3).join(", ") : "";
  const by = business ? `\n${business}` : "";
  const words = {
    English: [
      `Hello ${row.name}, a small reminder: ${amount}${bill ? ` for invoice ${bill}` : ""} was due ${row.late} day(s) ago. Could you please send it today? If it is already paid, please share the transaction number.`,
      `Hello ${row.name}, ${amount}${bill ? ` for invoice ${bill}` : ""} is still open, now ${row.late} days late. Please tell me the exact day you will pay.`,
      `${row.name}, ${amount}${bill ? ` for invoice ${bill}` : ""} is ${row.late} days late and my earlier reminders were not answered. Please pay within three days, or let us talk today. Until then I have to pause new work.`,
    ],
    Hinglish: [
      `Namaste ${row.name} ji, ek chhota sa reminder: ${bill ? `invoice ${bill} ke ` : ""}${amount} ${row.late} din se pending hain. Kya aap aaj bhej denge? Agar bhej diye hain to transaction number bata dijiye.`,
      `Namaste ${row.name} ji, ${bill ? `invoice ${bill} ke ` : ""}${amount} abhi tak nahi aaye, ${row.late} din ho gaye. Kis din tak payment ho jayega, pakka bata dijiye.`,
      `${row.name} ji, ${bill ? `invoice ${bill} ke ` : ""}${amount} ko ${row.late} din ho gaye aur pehle ke message ka jawab nahi aaya. Teen din mein payment kar dijiye ya aaj baat kar lijiye. Tab tak naya kaam rokna padega.`,
    ],
    Hindi: [
      `नमस्ते ${row.name} जी, एक छोटा सा स्मरण: ${bill ? `इनवॉइस ${bill} के ` : ""}${amount} ${row.late} दिन से बाकी हैं। क्या आप आज भेज देंगे? यदि भेज दिए हैं तो लेन-देन संख्या बता दीजिए।`,
      `नमस्ते ${row.name} जी, ${bill ? `इनवॉइस ${bill} के ` : ""}${amount} अभी तक नहीं आए, ${row.late} दिन हो गए। भुगतान किस दिन होगा, कृपया पक्का बता दीजिए।`,
      `${row.name} जी, ${bill ? `इनवॉइस ${bill} के ` : ""}${amount} को ${row.late} दिन हो गए और पहले के संदेश का उत्तर नहीं आया। कृपया तीन दिन में भुगतान कर दीजिए या आज बात कर लीजिए। तब तक नया काम रोकना पड़ेगा।`,
    ],
  };
  return `${(words[language] || words.Hinglish)[step]}${by}`;
}

/* the tax calendar */

const Q = { 4: "Jan–Mar", 7: "Apr–Jun", 10: "Jul–Sep", 1: "Oct–Dec" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The usual dates that fall in one month (1 to 12). The government moves some of them now and then. */
function datesOf(year, month, settings) {
  const out = [];
  const before = MONTHS[(month + 10) % 12];
  const add = (id, day, what) =>
    out.push({
      id: `${id}:${year}-${two(month)}`,
      at: new Date(year, month - 1, day, 12).getTime(),
      what,
    });
  if (settings.gst === "Monthly") {
    add("gstr1", 11, `GSTR-1 for ${before}`);
    add("gstr3b", 20, `GSTR-3B and the tax for ${before}`);
  } else if (settings.gst === "Quarterly (QRMP)") {
    if (Q[month]) {
      add("gstr1q", 13, `GSTR-1 for ${Q[month]}`);
      add("gstr3bq", 22, `GSTR-3B for ${Q[month]} (the 22nd or the 24th, by your state)`);
    } else add("pmt06", 25, `PMT-06 tax payment for ${before}`);
  } else if (settings.gst === "Composition" && Q[month]) add("cmp08", 18, `CMP-08 for ${Q[month]}`);
  // The return of the whole year that ended on 31 March.
  const ended = `FY ${year - 1}-${two(year % 100)}`;
  if (settings.gst === "Composition" && month === 6) add("gstr4", 30, `GSTR-4 for ${ended}`);
  if (/^(?:Monthly|Quarterly)/.test(settings.gst) && month === 12)
    add("gstr9", 31, `GSTR-9 for ${ended} (needed above ₹2 crore of turnover)`);
  if (settings.tds === true) {
    if (month === 4) add("tds", 30, "TDS payment for March");
    else add("tds", 7, `TDS payment for ${before}`);
    const statement = {
      7: [31, "Apr–Jun"],
      10: [31, "Jul–Sep"],
      1: [31, "Oct–Dec"],
      5: [31, "Jan–Mar"],
    }[month];
    if (statement) add("tdsq", statement[0], `TDS statement for ${statement[1]}`);
  }
  const part = { 6: "15%", 9: "45%", 12: "75%", 3: "100%" }[month];
  if (settings.advanceTax === "Four parts" && part)
    add("advance", 15, `advance tax, ${part} of the year's tax in all`);
  if (settings.advanceTax === "Once in March (presumptive)" && month === 3)
    add("advance", 15, "advance tax, the whole of it");
  return out;
}
function taxDates(now, settings, days) {
  const d = new Date(now);
  const rows = [];
  for (let i = 0; i <= Math.ceil(days / 28) + 1; i += 1) {
    const month = new Date(d.getFullYear(), d.getMonth() + i, 1);
    rows.push(...datesOf(month.getFullYear(), month.getMonth() + 1, settings));
  }
  return rows
    .map((row) => ({ ...row, days: daysUntil(row.at, now) }))
    .filter((row) => row.days >= -5 && row.days <= days)
    .sort((a, b) => a.at - b.at);
}
const EXTENDED =
  "These are the usual dates; the government sometimes extends one, so look at the portal before you pay a late fee.";

async function desk(ctx, now, { tell = false } = {}) {
  const [money, state] = await Promise.all([owed(ctx, now), load(ctx)]);
  const near = taxDates(now, ctx.settings, 10).filter((row) => !state.filed[row.id]);
  const rows = money.ok ? money.rows : [];
  const turn = rows.filter((row) => row.turn);
  const soon = near.filter((row) => row.days <= (ctx.settings.remindDays ?? 3));
  if (!rows.length && !near.length) await ctx.friday.card(null);
  else
    await ctx.friday.card({
      level: soon.length || turn.length ? "warn" : "info",
      title: soon.length
        ? `${soon[0].what} ${inWords(soon[0].days)}`
        : rows.length
          ? `${rows.length} customer(s) owe you ${rupees(money.total)}`
          : `Next: ${near[0].what}`,
      text: [
        near.length
          ? `${near
              .slice(0, 3)
              .map((row) => `${row.what}: ${inWords(row.days)}`)
              .join(". ")}.`
          : "",
        rows.length
          ? `${rows
              .slice(0, 3)
              .map((row) => `${row.name} owes ${rupees(row.amount)}, ${row.late} days late`)
              .join(". ")}.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      metrics: { late: rows.length, owed: rupees(money.total) },
      actions: [
        ...(turn[0]
          ? [
              {
                label: "Write the reminder",
                command: "write_reminder",
                args: { customer: turn[0].name },
              },
            ]
          : []),
        ...(soon[0]
          ? [{ label: "That is filed", command: "mark_filed", args: { what: soon[0].id } }]
          : []),
      ],
    });
  if (tell) {
    // Names and amounts stay on the card: a notice may stand on a screen that others see.
    if (soon.length)
      await ctx.friday.notify({
        level: "warn",
        title: "A tax date is near",
        body: `${soon[0].what} ${inWords(soon[0].days)}.`,
        key: `${soon[0].id}:${soon[0].days}`,
      });
    else if (turn.length)
      await tellAgain(ctx, now, "late", 3, {
        level: "info",
        title: "Payments are late",
        body: `It is time to remind ${turn.length} customer(s). The words are ready.`,
      });
  }
  return { money, near, turn: turn.length };
}

const pickRow = (rows, name) => {
  const wanted = keyOf(name);
  return wanted
    ? rows.find((row) => keyOf(row.name) === wanted) ||
        rows.find((row) => keyOf(row.name).includes(wanted))
    : rows.find((row) => row.turn) || rows[0];
};

module.exports = {
  register(ctx) {
    ctx.tools.register("payments_late", async () => {
      const money = await owed(ctx, Date.now());
      if (!money.ok) return money;
      return {
        ok: true,
        count: money.rows.length,
        total: money.total,
        customers: money.rows.slice(0, 50),
        answer: money.rows.length
          ? `${rupees(money.total)} is late from ${money.rows.length} customer(s):\n${money.rows
              .slice(0, 15)
              .map(
                (row) =>
                  `- ${row.name}: ${rupees(row.amount)}, ${row.late} days late${row.asked ? `, reminded ${row.asked} time(s)` : ""}`,
              )
              .join("\n")}`
          : "Nobody is late. Every invoice and every udhaar with a date is paid or not due yet.",
      };
    });
    ctx.tools.register("write_reminder", async ({ customer, language }) => {
      const money = await owed(ctx, Date.now());
      if (!money.ok) return money;
      const row = pickRow(money.rows, customer);
      if (!row)
        return {
          ok: true,
          found: false,
          answer: customer
            ? `${String(customer).slice(0, 80)} has nothing late in your books.`
            : "Nobody is late, so there is no reminder to write.",
        };
      const message = draft(row, {
        language: language || ctx.settings.language,
        business: String(ctx.settings.businessName || "").slice(0, 80),
      });
      await ctx.friday.card({
        level: "info",
        title: `Reminder for ${row.name}`,
        text: message,
        actions: [
          {
            label: "Open it in WhatsApp",
            command: "open_whatsapp",
            args: { customer: row.name, message },
          },
          { label: "I have reminded them", command: "mark_reminded", args: { customer: row.name } },
        ],
      });
      return { ok: true, found: true, customer: row.name, message, answer: message };
    });
    const markReminded = (customer) =>
      change(ctx, (state) => {
        const key = keyOf(customer);
        state.followed[key] = { n: (state.followed[key]?.n || 0) + 1, at: Date.now() };
        state.followed = Object.fromEntries(
          Object.entries(state.followed)
            .sort((a, b) => b[1].at - a[1].at)
            .slice(0, 200),
        );
        return { ok: true, times: state.followed[key].n };
      });
    ctx.ipc.register("mark_reminded", async ({ customer }) => {
      const done = await markReminded(customer);
      return done.ok
        ? {
            ...done,
            answer: `Noted: ${customer} was reminded ${done.times} time(s). I come back to it in ${ctx.settings.followEveryDays ?? 5} days.`,
          }
        : done;
    });
    ctx.ipc.register("open_whatsapp", async ({ customer, message }) => {
      const done = await ctx.friday.tool("tools/productivity/contacts#draft_whatsapp", {
        name: customer,
        message,
      });
      if (!done.ok) return done;
      return {
        ok: true,
        answer:
          "The chat is open with the text in it. Read it and press Send yourself, then tell me that they were reminded.",
      };
    });
    ctx.tools.register("tax_dates", async ({ days = 45 }) => {
      const state = await load(ctx);
      const rows = taxDates(Date.now(), ctx.settings, days).map((row) => ({
        ...row,
        day: dayOf(row.at),
        filed: Boolean(state.filed[row.id]),
      }));
      const none =
        ctx.settings.gst === "Not registered" &&
        ctx.settings.tds !== true &&
        ctx.settings.advanceTax === "Not mine";
      return {
        ok: true,
        dates: rows,
        answer: none
          ? "Every tax date is switched off. Say in the settings of this plugin how you file GST, whether you deduct TDS and how you pay advance tax."
          : rows.length
            ? `${rows.map((row) => `- ${showDay(row.at)}: ${row.what}${row.filed ? " (done)" : `, ${inWords(row.days)}`}`).join("\n")}\n${EXTENDED}`
            : `Nothing is due in the next ${days} days. ${EXTENDED}`,
      };
    });
    ctx.tools.register("mark_filed", ({ what }) =>
      change(ctx, (state) => {
        const wanted = keyOf(what);
        const row = taxDates(Date.now(), ctx.settings, 45).find(
          (one) =>
            !state.filed[one.id] && (one.id === wanted || one.what.toLowerCase().includes(wanted)),
        );
        if (!row)
          return {
            ok: true,
            changed: false,
            answer: `I have no open tax date called “${String(what).slice(0, 60)}”.`,
          };
        state.filed = Object.fromEntries(
          Object.entries({ ...state.filed, [row.id]: Date.now() }).slice(-100),
        );
        return {
          ok: true,
          changed: true,
          answer: `Done: ${row.what}. Keep the receipt with your papers.`,
        };
      }),
    );
    ownData(ctx);
  },
  "on-app-start": async (_payload, ctx) => {
    await keepTime(ctx);
    return { ok: true };
  },
  "on-schedule": async (payload, ctx) => {
    const seen = await desk(ctx, payload.at || Date.now(), { tell: ctx.settings.notice !== false });
    return {
      ok: true,
      late: seen.money.ok ? seen.money.rows.length : null,
      tax: seen.near.length,
      turn: seen.turn,
    };
  },
  selfTest() {
    const monthly = datesOf(2027, 1, { gst: "Monthly", tds: true, advanceTax: "Four parts" }).map(
      (row) => row.id.split(":")[0],
    );
    const text = draft(
      { name: "Asha", amount: 1250, late: 9, bills: ["7"], asked: 0 },
      { language: "English" },
    );
    return monthly.join() === "gstr1,gstr3b,tds,tdsq" && text.includes("₹1,250")
      ? { ok: true }
      : { ok: false, error: "The tax dates or the reminder came out wrong." };
  },
};

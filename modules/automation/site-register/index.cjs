"use strict";
// Site Register: the owner's construction sites. All of it is kept in this module's own records on this PC. Money is worked
// out in paise. A bill here is the contractor's running account sheet; an invoice belongs in the invoice register.

const DAY = 86400000;
const fail = (error) => ({ ok: false, error });
const paise = (value) => Math.round((Number(value) || 0) * 100);
const back = (value) => value / 100;
const rupees = (value) =>
  `${value < 0 ? "-" : ""}₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Math.abs(value))}`;
const number = (value) =>
  new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(value);
const round3 = (value) => Math.round(value * 1000) / 1000;
const many = (count, word) => `${number(count)} ${word}${count === 1 ? "" : "s"}`;
const dayOf = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const today = (tools) => dayOf(tools.now ? tools.now() : new Date());
const daysAgo = (day, now) => Math.round((Date.parse(now) - Date.parse(day)) / DAY);
const workers = (row) => (row.mason || 0) + (row.helper || 0) + (row.other || 0);
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** The site a name means, also by a part of it. A wrong name says which sites there are. */
function siteOf(tools, name) {
  const sites = tools.data.list("sites");
  const exact = sites.find((one) => same(one.site, name));
  if (exact) return exact;
  const near = sites.filter((one) =>
    one.site.toLowerCase().includes(String(name).trim().toLowerCase()),
  );
  if (near.length === 1) return near[0];
  const names = sites.map((one) => one.site).join(", ");
  throw new Error(
    near.length > 1
      ? `“${name}” fits several sites: ${near.map((one) => one.site).join(", ")}. Which one?`
      : `There is no site “${name}”.${names ? ` There are: ${names}.` : " Add it first with “Add or change a site”."}`,
  );
}

function photosIn(tools, folder) {
  if (!folder) return null;
  try {
    let count = 0;
    for (const file of tools.walk(folder, { limit: 20000 }))
      if (/\.(?:jpe?g|png|heic|webp)$/i.test(file.name)) count += 1;
    return count;
  } catch {
    // The drive or phone folder may be away; then the count is simply not known.
    return null;
  }
}

function overview(tools, { site }) {
  const now = today(tools);
  const wanted = site ? [siteOf(tools, site)] : tools.data.list("sites");
  const mine = (name) =>
    tools.data.list(name).filter((row) => wanted.some((one) => one.site === row.site));
  const [days, quantities, bills] = [mine("days"), mine("quantities"), mine("bills")];
  const worth = (rows) =>
    rows.reduce((sum, row) => sum + Math.round(paise(row.rate) * row.quantity), 0);
  const sites = wanted.map((one) => {
    const reports = days
      .filter((row) => row.site === one.site)
      .sort((a, b) => a.day.localeCompare(b.day));
    const done = worth(quantities.filter((row) => row.site === one.site));
    return {
      site: one.site,
      last: reports.at(-1)?.day || "",
      labour: reports
        .filter((row) => daysAgo(row.day, now) >= 0 && daysAgo(row.day, now) < 7)
        .reduce((sum, row) => sum + workers(row), 0),
      done: back(done),
      billed: back(
        bills
          .filter((row) => row.site === one.site)
          .reduce((sum, row) => sum + paise(row.gross), 0),
      ),
      progress: one.value ? Math.round((done / paise(one.value)) * 1000) / 10 : null,
      photos: photosIn(tools, one.photos),
    };
  });
  const recent = days.filter((row) => daysAgo(row.day, now) >= 0 && daysAgo(row.day, now) < 14);
  const perDay = new Map();
  for (const row of recent) perDay.set(row.day, (perDay.get(row.day) || 0) + workers(row));
  const unbilled = back(worth(quantities.filter((row) => !row.bill)));
  const waiting = back(
    bills.filter((row) => !row.paidOn).reduce((sum, row) => sum + paise(row.net), 0),
  );
  const quiet = sites.filter((one) => !one.last || daysAgo(one.last, now) > 1);
  return {
    ok: true,
    answer: wanted.length
      ? [
          `${many(wanted.length, "site")}. Work for ${rupees(unbilled)} is not billed yet, bills for ${rupees(waiting)} are still to come.`,
          quiet.length
            ? `No report since yesterday from ${quiet.map((one) => one.site).join(", ")}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "No site yet. Add one, then write the first daily report.",
    siteCount: wanted.length,
    labour: sites.reduce((sum, one) => sum + one.labour, 0),
    unbilled,
    waiting,
    held: back(bills.reduce((sum, row) => sum + paise(row.retention), 0)),
    sites,
    problems: recent.filter((row) => row.problem).sort((a, b) => b.day.localeCompare(a.day)),
    labourDays: [...perDay].sort().map(([day, count]) => ({ day, workers: count })),
    drawings: mine("drawings").sort((a, b) => a.number.localeCompare(b.number)),
  };
}

function project(tools, { site, ...facts }) {
  const old = tools.data.list("sites").find((one) => same(one.site, site));
  const row = tools.data.put("sites", { ...(old || {}), ...facts, site: old?.site || site.trim() });
  return {
    ok: true,
    answer: `${old ? "Changed" : "Added"}: ${row.site}${row.client ? `, for ${row.client}` : ""}${row.value ? `, ${rupees(row.value)}` : ""}. A bill holds back ${row.retention ?? 0}% and ${row.tds ?? 0}% TDS.`,
  };
}

function day(tools, { site, day: on, ...facts }) {
  const { site: name } = siteOf(tools, site);
  const at = on || today(tools);
  if (at > today(tools))
    return fail("That day is still to come. Write the report when the work is done.");
  const id = `${name}|${at}`;
  const old = tools.data.get("days", id);
  // A second note of the same day is added to the first; numbers said again replace the old ones.
  const row = {
    ...(old || {}),
    ...facts,
    id,
    site: name,
    day: at,
    work: [old?.work, facts.work].filter(Boolean).join("\n"),
  };
  for (const key of ["material", "problem"])
    if (old?.[key] && facts[key]) row[key] = `${old[key]}; ${facts[key]}`;
  tools.data.put("days", row);
  return {
    ok: true,
    answer: `${old ? "Added to" : "Saved"} the report of ${name}, ${at}: ${many(workers(row), "worker")}${row.problem ? `, problem: ${row.problem}` : ""}. “Report to share” makes the text.`,
  };
}

function report(tools, { site, day: on }) {
  const one = siteOf(tools, site);
  const rows = tools.data
    .list("days")
    .filter((row) => row.site === one.site)
    .sort((a, b) => a.day.localeCompare(b.day));
  const row = on ? rows.find((entry) => entry.day === on) : rows.at(-1);
  if (!row)
    return fail(
      on
        ? `There is no report of ${one.site} for ${on}.`
        : `There is no report of ${one.site} yet.`,
    );
  const labour = [
    ["Masons", row.mason],
    ["Helpers", row.helper],
    ["Others", row.other],
  ].filter(([, count]) => count);
  const text = [
    `Daily site report: ${one.site}`,
    `Date: ${row.day}${one.client ? `\nClient: ${one.client}` : ""}${one.place ? `\nPlace: ${one.place}` : ""}${row.weather ? `\nWeather: ${row.weather}` : ""}`,
    "",
    "Work done",
    ...row.work
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => `- ${line.trim()}`),
    "",
    `Labour: ${labour.length ? `${labour.map(([name, count]) => `${name} ${count}`).join(", ")} (${workers(row)} in all)` : "not noted"}`,
    `Material received: ${row.material || "none noted"}`,
    `Problems: ${row.problem || "none"}`,
  ].join("\n");
  return { ok: true, answer: `The report of ${row.day} is ready to copy.`, text };
}

/** R2 is after R1, B after A, and a number after a letter: preliminary sheets carry letters, issued ones numbers. */
function rankOf(revision) {
  const text = revision
    .trim()
    .toUpperCase()
    .replace(/^REV(?:ISION)?\.?\s*/, "")
    .replace(/^R(?=\d)/, "");
  if (/^\d+$/.test(text)) return 1000 + Number(text);
  return /^[A-Z]$/.test(text) ? text.charCodeAt(0) - 64 : 0;
}

function drawing(tools, { site, number: name, revision, title, day: on }) {
  const { site: where } = siteOf(tools, site);
  const id = `${where}|${name.trim().toUpperCase()}`;
  const old = tools.data.get("drawings", id);
  if (old && rankOf(revision) <= rankOf(old.revision))
    return fail(
      `${old.number} ${revision} is not newer: revision ${old.revision} is valid since ${old.day}. Take ${revision} off the site.`,
    );
  tools.data.put("drawings", {
    id,
    site: where,
    number: name.trim(),
    revision: revision.trim(),
    title: title || old?.title || "",
    day: on || today(tools),
    before: old ? [old.before, `${old.revision} (${old.day})`].filter(Boolean).join(", ") : "",
  });
  return {
    ok: true,
    answer: old
      ? `${name} is now at ${revision}. Take revision ${old.revision} off the site.`
      : `${name} ${revision} is the first one here.`,
  };
}

function measure(
  tools,
  { site, item, quantity, length, width, height, number: count = 1, unit, rate, day: on },
) {
  const { site: where } = siteOf(tools, site);
  const sides = [length, width, height].filter((side) => side !== undefined);
  if (quantity === undefined && !sides.length)
    return fail("Say the quantity, or length, width and height.");
  const rows = tools.data
    .list("quantities")
    .filter((row) => row.site === where && same(row.item, item));
  const known = rows.find((row) => row.rate);
  if (unit && rows[0]?.unit && !same(unit, rows[0].unit))
    return fail(`${rows[0].item} is measured in ${rows[0].unit} here, not in ${unit}.`);
  const amount = round3(quantity ?? sides.reduce((all, side) => all * side, count));
  if (!amount) return fail("That comes to zero, so nothing was added.");
  const total = round3(rows.reduce((sum, row) => sum + row.quantity, amount));
  if (total < 0)
    return fail(
      `Only ${number(round3(total - amount))} are measured, so ${number(-amount)} cannot be taken back.`,
    );
  const price = rate ?? known?.rate;
  const row = {
    site: where,
    item: rows[0]?.item || item.trim(),
    quantity: amount,
    unit: rows[0]?.unit || unit || "",
    ...(price ? { rate: price } : {}),
    day: on || today(tools),
    how: quantity === undefined ? `${count} × ${sides.join(" × ")}` : "as said",
  };
  tools.data.add("quantities", row);
  return {
    ok: true,
    answer: `${row.item}: ${number(Math.abs(amount))} ${row.unit} ${amount < 0 ? "taken back" : "added"} (${row.how}), ${number(total)} ${row.unit} in all.${price ? "" : " It has no rate yet, so it cannot be billed."}`,
    total,
    unit: row.unit,
    amount: price ? back(Math.round(paise(price) * total)) : null,
  };
}

/** What is measured and not billed, with the deductions of this site. */
function nextBill(tools, { site, gstRate = 18, advance = 0 }) {
  const one = siteOf(tools, site);
  const open = tools.data.list("quantities").filter((row) => row.site === one.site && !row.bill);
  const unpriced = [...new Set(open.filter((row) => !row.rate).map((row) => row.item))];
  const items = new Map();
  for (const row of open.filter((entry) => entry.rate)) {
    const key = `${row.item}|${row.rate}`;
    const line = items.get(key) || { item: row.item, unit: row.unit, rate: row.rate, quantity: 0 };
    line.quantity = round3(line.quantity + row.quantity);
    items.set(key, line);
  }
  const lines = [...items.values()]
    .filter((line) => line.quantity)
    .map((line) => ({ ...line, amount: back(Math.round(paise(line.rate) * line.quantity)) }));
  if (!lines.length)
    return {
      wrong: fail(
        unpriced.length
          ? `${unpriced.join(", ")} ${unpriced.length === 1 ? "has" : "have"} no rate yet. Give the rate with “Measure work”.`
          : tools.data.list("quantities").some((row) => row.site === one.site)
            ? `Everything measured at ${one.site} is billed already.`
            : `Nothing is measured at ${one.site} yet. Add the work with “Measure work”.`,
      ),
    };
  const gross = lines.reduce((sum, line) => sum + paise(line.amount), 0);
  const gst = Math.round((gross * gstRate) / 100);
  const retention = Math.round((gross * (one.retention || 0)) / 100);
  const tds = Math.round((gross * (one.tds || 0)) / 100);
  const net = gross + gst - retention - tds - paise(advance);
  if (net < 0) return { wrong: fail(`The advance of ${rupees(advance)} is more than this bill.`) };
  const bills = tools.data.list("bills").filter((row) => row.site === one.site);
  return {
    one,
    open: open.filter((row) => row.rate),
    unpriced,
    lines,
    gross,
    gst,
    retention,
    tds,
    advance: paise(advance),
    net,
    number: Math.max(0, ...bills.map((row) => row.number)) + 1,
  };
}

function billAnswer(made, gstRate, start) {
  const { one, lines } = made;
  return {
    ok: true,
    answer: `${start} RA bill ${made.number} for ${one.site}: work ${rupees(back(made.gross))}, to be paid ${rupees(back(made.net))} after deductions.${made.unpriced.length ? ` Without a rate, so left out: ${made.unpriced.join(", ")}.` : ""}`,
    items: lines,
    lines: [
      { line: "Work done", amount: back(made.gross) },
      { line: `GST ${gstRate}%`, amount: back(made.gst) },
      { line: `Retention ${one.retention || 0}%`, amount: -back(made.retention) },
      { line: `TDS ${one.tds || 0}%, on the work without GST`, amount: -back(made.tds) },
      ...(made.advance ? [{ line: "Advance taken back", amount: -back(made.advance) }] : []),
      { line: "To be paid", amount: back(made.net) },
    ],
  };
}

function billLook(tools, args) {
  const made = nextBill(tools, args);
  return made.wrong || billAnswer(made, args.gstRate ?? 18, "This would be");
}

function bill(tools, args) {
  const made = nextBill(tools, args);
  if (made.wrong) return made.wrong;
  for (const row of made.open) tools.data.put("quantities", { id: row.id, bill: made.number });
  tools.data.put("bills", {
    id: `${made.one.site}|${made.number}`,
    number: made.number,
    site: made.one.site,
    day: today(tools),
    gross: back(made.gross),
    gst: back(made.gst),
    retention: back(made.retention),
    tds: back(made.tds),
    advance: back(made.advance),
    net: back(made.net),
  });
  return billAnswer(made, args.gstRate ?? 18, "Written:");
}

function received(tools, { site, bill: which, amount, day: on }) {
  const { site: where } = siteOf(tools, site);
  const row = tools.data.get("bills", `${where}|${which}`);
  if (!row) return fail(`${where} has no RA bill ${which}.`);
  if (row.paidOn) return fail(`RA bill ${which} was paid on ${row.paidOn} already.`);
  const came = amount ?? row.net;
  tools.data.put("bills", { id: row.id, received: came, paidOn: on || today(tools) });
  const short = paise(row.net) - paise(came);
  return {
    ok: true,
    answer: `RA bill ${which} of ${where}: ${rupees(came)} came.${short > 0 ? ` ${rupees(back(short))} less than billed: ask why.` : ""} It is not in your hisab; note it there if the money is yours.`,
  };
}

function selfTest() {
  const rows = { sites: [], days: [], drawings: [], quantities: [], bills: [] };
  const keys = { sites: "site" };
  const data = {
    list: (name) => rows[name].map((row) => ({ ...row })),
    get: (name, key) => rows[name].find((row) => row[keys[name] || "id"] === key) || null,
    put: (name, record) => {
      const key = keys[name] || "id";
      const old = rows[name].find((row) => row[key] === record[key]);
      if (old) return Object.assign(old, record);
      rows[name].push({ ...record });
      return record;
    },
    add: (name, record) => rows[name].push({ id: String(rows[name].length), ...record }),
  };
  const tools = { now: () => new Date(2026, 11, 5), data };
  project(tools, { site: "House", value: 100000, retention: 5, tds: 1 });
  measure(tools, {
    site: "house",
    item: "RCC",
    length: 1.5,
    width: 1.5,
    height: 0.4,
    number: 6,
    unit: "m3",
    rate: 6500,
  });
  const seen = bill(tools, { site: "House", gstRate: 18 });
  // 5.4 m3 at 6500 is 35,100; with 18% GST, less 5% and 1%, 39,312 are to be paid.
  if (seen.lines.at(-1).amount !== 39312)
    throw new Error(`the bill is wrong: ${JSON.stringify(seen.lines)}`);
  if (billLook(tools, { site: "House" }).ok) throw new Error("a quantity was billed twice");
  drawing(tools, { site: "House", number: "S-1", revision: "R1" });
  if (drawing(tools, { site: "House", number: "S-1", revision: "R0" }).ok)
    throw new Error("an old drawing was taken as the new one");
  return { ok: true };
}

module.exports = {
  overview,
  project,
  day,
  report,
  drawing,
  measure,
  bill_look: billLook,
  bill,
  received,
  selfTest,
};

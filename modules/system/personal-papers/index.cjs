"use strict";
// Personal Papers: where the owner's papers lie and when they end. A whole number is never kept, only its last four
// characters, so this list is of no use to anybody who reads it. All answers are private.

const DAY = 86400000;
const fail = (error) => ({ ok: false, error });
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dayOf = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const today = (tools) => dayOf(tools.now ? tools.now() : new Date());
const between = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const nameOf = (one) => (one.owner === "me" ? one.kind : `${one.kind}, ${one.owner}`);
/** How long before the last day it is wise to start. A passport early: many countries want six months left on it. */
const EARLY = {
  passport: 270,
  "driving licence": 45,
  "vehicle insurance": 15,
  "pollution certificate": 7,
  "health insurance": 30,
  "life insurance": 30,
  "rent agreement": 45,
  warranty: 14,
};
/** The usual papers; one of the names in a group is enough. The office that asks has the last word. */
const NEEDS = {
  "new passport": [
    ["Aadhaar card", "voter card", "driving licence"],
    ["birth certificate", "PAN card", "driving licence"],
  ],
  "bank account": [["PAN card"], ["Aadhaar card", "passport", "voter card", "driving licence"]],
  "home loan": [["PAN card"], ["Aadhaar card"], ["bank papers"], ["property papers"]],
  "driving licence renewal": [["driving licence"], ["Aadhaar card", "passport", "voter card"]],
  "car sale": [["vehicle RC"], ["vehicle insurance"], ["pollution certificate"], ["PAN card"]],
  "school admission": [["birth certificate"], ["Aadhaar card"]],
  "insurance claim": [
    ["health insurance", "vehicle insurance", "life insurance"],
    ["Aadhaar card", "PAN card"],
    ["bank papers"],
  ],
  "business tender": [["PAN card"], ["Aadhaar card"], ["bank papers"]],
};
const when = (days) =>
  days < 0
    ? `over for ${many(-days, "day")}`
    : days === 0
      ? "ends today"
      : days < 60
        ? `in ${many(days, "day")}`
        : `in ${Math.round(days / 30.44)} months`;

function overview(tools, { days = 90 }) {
  const now = today(tools);
  const papers = tools.data
    .list("papers")
    .map((one) => ({
      ...one,
      name: nameOf(one),
      left: one.ends ? between(now, one.ends) : null,
      when: one.ends ? when(between(now, one.ends)) : "does not end",
      end4: one.end4 ? `…${one.end4}` : "",
    }))
    .sort((a, b) => (a.left ?? 1e9) - (b.left ?? 1e9) || a.name.localeCompare(b.name));
  const over = papers.filter((one) => one.left !== null && one.left < 0);
  const soon = papers.filter(
    (one) => one.left !== null && one.left >= 0 && one.left <= Math.max(days, EARLY[one.kind] || 0),
  );
  const said = (rows) => rows.map((one) => `${one.name} (${one.when})`).join(", ");
  return {
    ok: true,
    answer: papers.length
      ? [
          over.length ? `Over: ${said(over)}.` : "",
          soon.length ? `Start now: ${said(soon)}.` : "",
          !over.length && !soon.length
            ? `Nothing ends soon. ${many(papers.length, "paper")} on the list.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "No paper on the list yet. Add your passport or licence first.",
    count: papers.length,
    over: over.length,
    soon: soon.length,
    noPlace: papers.filter((one) => !one.place && !one.scan).length,
    papers,
  };
}

function add(tools, { kind, owner = "", number = "", ends, place, scan, note }) {
  const whose = /^(?:me|mine|i|mera|main|मेरा|मैं)?$/iu.test(owner.trim()) ? "me" : owner.trim();
  const id = `${kind}|${whose}`.toLowerCase();
  const old = tools.data.get("papers", id);
  const plain = number.replace(/[\s-]/g, "");
  const row = {
    ...(old || {}),
    id,
    kind,
    owner: whose,
    ...(plain ? { end4: plain.slice(-4) } : {}),
    ...Object.fromEntries(Object.entries({ ends, place, scan, note }).filter(([, value]) => value)),
  };
  tools.data.put("papers", row);
  const left = row.ends ? between(today(tools), row.ends) : null;
  return {
    ok: true,
    answer: `${old ? "Changed" : "Added"}: ${nameOf(row)}${row.ends ? `, valid until ${row.ends} (${when(left)})` : ""}.${plain.length > 4 ? " Only the last four characters of its number are kept." : ""}${row.place || row.scan ? "" : " Note where it lies, so you find it."}`,
  };
}

function meant(tools, which) {
  const words = String(which)
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((word) => word && !["my", "mera", "meri", "मेरा", "मेरी"].includes(word));
  const rows = tools.data.list("papers");
  const hits = rows.filter((one) =>
    words.every((word) => `${one.kind} ${one.owner}`.toLowerCase().includes(word)),
  );
  const mine = hits.filter((one) => one.owner === "me");
  const list = hits.length > 1 && mine.length === 1 ? mine : hits;
  if (list.length === 1) return list[0];
  throw new Error(
    list.length
      ? `Several fit: ${list.map(nameOf).join("; ")}. Which one?`
      : `“${which}” is not on the list.${rows.length ? ` There are: ${rows.map(nameOf).join(", ")}.` : " Add it first."}`,
  );
}

function where(tools, { which }) {
  const one = meant(tools, which);
  const facts = [
    one.place ? `The original lies in: ${one.place}.` : "Nobody noted where the original lies.",
    one.scan ? `Scan: ${one.scan}.` : "",
    one.ends ? `Valid until ${one.ends} (${when(between(today(tools), one.ends))}).` : "",
    one.note ? `Note: ${one.note}.` : "",
  ];
  return { ok: true, answer: `${nameOf(one)}: ${facts.filter(Boolean).join(" ")}`, paper: one };
}

function remind(tools, { which, before, given }) {
  const one = meant(tools, which);
  if (!one.ends) return fail(`${nameOf(one)} has no last day. Add it first.`);
  const days = before ?? EARLY[one.kind] ?? 30;
  const at = new Date(Date.parse(`${one.ends}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);
  const now = today(tools);
  if (one.ends < now)
    return fail(
      `${nameOf(one)} is over since ${one.ends}. Renew it now; there is nothing left to remind you of.`,
    );
  // Already inside the time to act: tomorrow is soon enough to hear it, and today it was just said.
  const day = at > now ? at : dayOf(new Date(Date.parse(`${now}T12:00:00`) + DAY));
  if (!given)
    return {
      ok: true,
      calls: [
        {
          as: "done",
          tool: "tools/time/reminders#add",
          args: { text: `Renew: ${nameOf(one)}, valid until ${one.ends}`, dueAt: `${day}T09:00` },
        },
      ],
    };
  return {
    ok: true,
    answer: `I will remind you on ${day}, ${between(day, one.ends)} days before ${nameOf(one)} ends.`,
  };
}

function check(tools, { job }) {
  const now = today(tools);
  const mine = tools.data.list("papers").filter((one) => one.owner === "me");
  const needs = NEEDS[job].map((group) => {
    const have = mine.filter((one) => group.includes(one.kind));
    const valid = have.find((one) => !one.ends || one.ends >= now || job.startsWith(one.kind));
    const paper = group.join(" or ");
    if (valid)
      return {
        paper,
        state: `have it: ${valid.kind}`,
        place: valid.place || valid.scan || "place not noted",
      };
    return {
      paper,
      state: have.length ? `${have[0].kind} is over since ${have[0].ends}` : "not on your list",
      place: have[0]?.place || "",
    };
  });
  const missing = needs.filter((one) => !one.state.startsWith("have it"));
  return {
    ok: true,
    answer: `${missing.length ? `For a ${job} you still need: ${missing.map((one) => `${one.paper} (${one.state})`).join("; ")}.` : `You have the usual papers for a ${job}.`} Photos and forms come on top; the office has the last word.`,
    needs,
    missing: missing.length,
  };
}

function selfTest() {
  const rows = new Map();
  const tools = {
    now: () => new Date(2026, 11, 26),
    data: {
      list: () => [...rows.values()],
      get: (_name, id) => rows.get(id) || null,
      put: (_name, row) => rows.set(row.id, { ...rows.get(row.id), ...row }),
    },
  };
  add(tools, { kind: "passport", number: "Z 000 1234", ends: "2027-06-01" });
  add(tools, { kind: "PAN card", number: "AAAAA0000A" });
  add(tools, { kind: "passport", owner: "Asha", ends: "2026-12-01" });
  if (JSON.stringify([...rows.values()]).includes("0001234"))
    throw new Error("a whole number was kept");
  const seen = overview(tools, {});
  if (seen.over !== 1 || seen.soon !== 1)
    throw new Error(`the days are wrong: ${JSON.stringify(seen)}`);
  if (remind(tools, { which: "passport" }).calls[0].args.dueAt !== "2026-12-27T09:00")
    throw new Error("the reminder is on the wrong day");
  if (check(tools, { job: "bank account" }).missing !== 0)
    throw new Error("a paper on the list was called missing");
  return { ok: true };
}

module.exports = { overview, add, where, remind, check, selfTest };

"use strict";
// Job Board: the owner's applications, kept in this module's own records. It writes texts; sending them is his.

const DAY = 86400000;
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const fail = (error) => ({ ok: false, error });
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dayOf = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const today = (tools) => dayOf(tools.now ? tools.now() : new Date());
const between = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const STAGES = ["found", "applied", "test", "interview", "offer", "joined", "refused", "given up"];
const OVER = new Set(["joined", "refused", "given up"]);

/** The application a few words mean. Several that fit are named, none is guessed. */
function meant(tools, which) {
  const rows = tools.data.list("applications");
  const words = String(which).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = rows.filter((one) =>
    words.every((word) => `${one.company} ${one.role}`.toLowerCase().includes(word)),
  );
  const open = hits.filter((one) => !OVER.has(one.stage));
  const list = open.length ? open : hits;
  if (list.length === 1) return list[0];
  throw new Error(
    list.length
      ? `Several fit “${which}”: ${list.map((one) => `${one.company}, ${one.role}`).join("; ")}. Name the role too.`
      : `No application fits “${which}”.${
          rows.length
            ? ` There are: ${rows
                .slice(-8)
                .map((one) => one.company)
                .join(", ")}.`
            : " Add it first."
        }`,
  );
}

function overview(tools, { quietDays = 7 }) {
  const now = today(tools);
  const rows = tools.data.list("applications");
  const running = rows
    .filter((one) => !OVER.has(one.stage))
    .sort(
      (a, b) =>
        STAGES.indexOf(b.stage) - STAGES.indexOf(a.stage) ||
        String(a.since).localeCompare(String(b.since)),
    );
  const todo = [];
  const quiet = [];
  for (const one of running) {
    if (one.next) {
      const days = one.nextDay ? between(now, one.nextDay) : null;
      todo.push({
        company: one.company,
        role: one.role,
        step: one.next,
        day: one.nextDay || "",
        when:
          days === null
            ? ""
            : days < 0
              ? `${many(-days, "day")} late`
              : days === 0
                ? "today"
                : `in ${many(days, "day")}`,
        days: days ?? 999,
      });
    } else if (
      ["applied", "test", "interview"].includes(one.stage) &&
      between(one.since, now) >= quietDays
    ) {
      quiet.push(one);
      todo.push({
        company: one.company,
        role: one.role,
        step: "Ask for an answer",
        day: "",
        when: `quiet for ${many(between(one.since, now), "day")}`,
        days: 500,
      });
    }
  }
  todo.sort((a, b) => a.days - b.days);
  const sent = rows.filter((one) => one.stage !== "found");
  const answered = sent.filter((one) => !["applied", "given up"].includes(one.stage));
  return {
    ok: true,
    answer: rows.length
      ? [
          `${many(running.length, "application")} running.`,
          todo.length
            ? `Next: ${todo
                .slice(0, 3)
                .map((one) => `${one.company}: ${one.step}${one.when ? ` (${one.when})` : ""}`)
                .join("; ")}.`
            : "Nothing to do now.",
        ].join(" ")
      : "No application yet. Add the first one.",
    active: running.length,
    interviews: running.filter((one) => one.stage === "interview").length,
    offers: running.filter((one) => one.stage === "offer").length,
    quiet: quiet.length,
    answered: sent.length ? Math.round((answered.length / sent.length) * 100) : null,
    todo,
    running,
    stages: STAGES.map((stage) => ({
      stage,
      count: rows.filter((one) => one.stage === stage).length,
    })).filter((one) => one.count),
  };
}

function add(tools, { company, role, stage = "applied", day, ...more }) {
  const old = tools.data
    .list("applications")
    .find(
      (one) =>
        one.company.toLowerCase() === company.trim().toLowerCase() &&
        one.role.toLowerCase() === role.trim().toLowerCase() &&
        !OVER.has(one.stage),
    );
  if (old)
    return fail(
      `${old.company}, ${old.role} is on the board already, at “${old.stage}”. Use “Something happened”.`,
    );
  const since = day || today(tools);
  tools.data.add("applications", {
    company: company.trim(),
    role: role.trim(),
    stage,
    since,
    history: `${since} ${stage}`,
    ...more,
  });
  return { ok: true, answer: `Added: ${company}, ${role} (${stage}).` };
}

function move(tools, { which, stage, next, nextDay, note }) {
  const one = meant(tools, which);
  if (!stage && next === undefined && !nextDay && !note)
    return fail("Say what changed: the stage, the next step or a note.");
  const now = today(tools);
  const changed = stage && stage !== one.stage;
  const line = [now, changed ? stage : "", note || ""].filter(Boolean).join(" ");
  tools.data.put("applications", {
    id: one.id,
    ...(changed ? { stage, since: now } : {}),
    // A step that belonged to the old stage is over with it.
    next: next ?? (changed ? "" : one.next || ""),
    nextDay: nextDay ?? (changed || next !== undefined ? "" : one.nextDay || ""),
    history: [one.history, ...(changed || note ? [line] : [])].filter(Boolean).join("\n"),
  });
  return {
    ok: true,
    answer: `${one.company}, ${one.role}: ${changed ? `now at “${stage}”` : `still at “${one.stage}”`}${next ? `. Next: ${next}${nextDay ? ` by ${nextDay}` : ""}` : ""}.`,
  };
}

function followUp(tools, { which, language = "English", name = "" }) {
  const one = meant(tools, which);
  const person = one.contact || "";
  const interview = ["interview", "test"].includes(one.stage);
  const on = one.since;
  const text = {
    English: `Dear ${person || "Sir or Madam"},\n\n${interview ? `Thank you for the ${one.stage} for the position of ${one.role} on ${on}.` : `On ${on} I applied for the position of ${one.role} at ${one.company}.`} I am still very interested and would like to ask how the selection is going. If you need any more papers from me, I will send them the same day.\n\nKind regards${name ? `\n${name}` : ""}`,
    Hinglish: `Namaste ${person ? `${person} ji` : "ji"},\n\n${interview ? `${on} ko ${one.role} ke ${one.stage} ke liye dhanyavaad.` : `Maine ${on} ko ${one.company} me ${one.role} ke liye apply kiya tha.`} Main abhi bhi is kaam ke liye taiyar hoon. Kya aap bata sakte hain ki selection kahan tak pahuncha? Koi aur kaagaz chahiye ho to main usi din bhej dunga.\n\nDhanyavaad${name ? `\n${name}` : ""}`,
    Hindi: `नमस्ते ${person ? `${person} जी` : "जी"},\n\n${interview ? `${on} को ${one.role} के ${one.stage === "test" ? "टेस्ट" : "इंटरव्यू"} के लिए धन्यवाद।` : `मैंने ${on} को ${one.company} में ${one.role} के पद के लिए आवेदन किया था।`} इस काम में मेरी रुचि बनी हुई है। क्या आप बता सकते हैं कि चयन कहाँ तक पहुँचा है? कोई और कागज़ चाहिए हो तो मैं उसी दिन भेज दूँगा।\n\nधन्यवाद${name ? `\n${name}` : ""}`,
  }[language];
  return {
    ok: true,
    answer: `A follow-up for ${one.company}. Read it once, then send it yourself.`,
    text,
  };
}

const COMMON = new Set(
  "the and for with you your our are will have has this that from who can all any not but was were been being their they them into more must should would other such about over under than then also per via etc job role work working works candidate candidates team company experience years year good strong skills skill ability knowledge required requirements requirement responsibilities responsible looking join apply applicant position location salary time full part based well new need needs we us is in of to on as at be or by an it if do so no up out one two three plus day days month months hiring based ideal preferred minimum least both every each within using use used including include like".split(
    " ",
  ),
);
/** The words of an advert that carry meaning, with how often they stand there. Two words that stand together often count as one. */
function wordsOf(text) {
  const tokens =
    text
      .toLowerCase()
      .replace(/[’']s\b/g, "")
      .match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}+#.-]*[\p{L}\p{M}\p{N}+#]|[\p{L}]/gu) || [];
  const counts = new Map();
  for (const token of tokens)
    if (token.length > 2 && !COMMON.has(token)) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}
const stem = (word) => word.replace(/(?:ings?|ed|es|s)$/, "");

function fit(_tools, { cv, advert = "", link = "", given }) {
  if (!advert.trim() && !link) return fail("Paste the advert, or give its address.");
  if (!given)
    return asks(
      ask("cv", "tools/documents/documents#extract", { path: cv }),
      ...(advert.trim() ? [] : [ask("page", "tools/browser/web#extract_text", { url: link })]),
    );
  const mine = given.cv.text || given.cv.markdown || given.cv.content || "";
  if (mine.trim().length < 40)
    return fail(
      "No text could be read from the CV. If it is a scan, read it on the Document Desk first.",
    );
  const wanted = wordsOf(advert.trim() || given.page.text || "");
  if (wanted.size < 5)
    return fail("The advert has too few words to compare. Paste its whole text.");
  const have = new Set([...wordsOf(mine).keys()].map(stem));
  // Every word that is said twice, and the names of skills (letters with capitals, + or #), before the rest.
  const rows = [...wanted]
    .map(([word, times]) => ({ word, times }))
    .sort((a, b) => b.times - a.times || a.word.localeCompare(b.word))
    .slice(0, 60);
  const there = rows.filter((one) => have.has(stem(one.word)));
  const missing = rows.filter((one) => !have.has(stem(one.word)));
  const percent = Math.round((there.length / rows.length) * 100);
  return {
    ok: true,
    answer: `${percent}% of the advert's words are in your CV. Missing: ${
      missing
        .slice(0, 8)
        .map((one) => one.word)
        .join(", ") || "nothing important"
    }. Add only what is true.`,
    percent,
    have: there.length,
    lack: missing.length,
    missing: missing.slice(0, 40),
    there: there.slice(0, 40),
  };
}

function task(tools, { which, given }) {
  const one = meant(tools, which);
  const step = one.next || "Ask for an answer";
  if (!given)
    return asks(
      ask("done", "tools/productivity/task-planner#add_task", {
        text: `${step}: ${one.company}, ${one.role}`,
        ...(one.nextDay ? { dueAt: one.nextDay } : {}),
        list: "Jobs",
      }),
    );
  return { ok: true, answer: given.done.answer };
}

function selfTest() {
  const rows = [
    { id: "1", company: "A", role: "Engineer", stage: "applied", since: "2026-12-01", history: "" },
    {
      id: "2",
      company: "B",
      role: "Engineer",
      stage: "interview",
      since: "2026-12-08",
      next: "Prepare",
      nextDay: "2026-12-11",
    },
    { id: "3", company: "A", role: "Clerk", stage: "refused", since: "2026-12-01" },
  ];
  const tools = {
    now: () => new Date(2026, 11, 10),
    data: {
      list: () => rows,
      put: (_name, row) =>
        Object.assign(
          rows.find((one) => one.id === row.id),
          row,
        ),
      add: () => {},
    },
  };
  const seen = overview(tools, {});
  if (seen.active !== 2 || seen.quiet !== 1 || seen.answered !== 67 || seen.todo[0].company !== "B")
    throw new Error(`the board is wrong: ${JSON.stringify(seen)}`);
  move(tools, { which: "B", stage: "offer" });
  if (rows[1].next !== "" || rows[1].stage !== "offer")
    throw new Error("the old step stayed with the new stage");
  const compared = fit(tools, {
    cv: "x",
    advert: "AutoCAD, concrete, estimation, planning, billing, planning",
    given: {
      cv: { text: "I know AutoCAD and concrete work and I planned many buildings in Pune." },
    },
  });
  if (compared.have !== 3 || compared.missing[0].word !== "billing")
    throw new Error(`the comparison is wrong: ${JSON.stringify(compared)}`);
  return { ok: true };
}

module.exports = { overview, add, move, follow_up: followUp, fit, task, selfTest };

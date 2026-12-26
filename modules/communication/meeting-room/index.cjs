"use strict";
// Meeting Room: the page of the Meeting Mate, which keeps the meetings. This code only arranges what it says.

const MATE = "plugins/installed/meeting-mate";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Who has to do an action: “Ravi to send…”, “Ravi will send…”, “रवि को … भेजना है”, “I will…”. Nobody named stays open. */
function personOf(action) {
  const text = action.replace(/^\s*(?:action|todo|to do)\s*[:-]\s*/i, "");
  if (/^(?:i|we|main|mai|hum|मैं|हम)(?=\s)/iu.test(text)) return { who: "Me", what: text };
  const named =
    /^([\p{Lu}\p{Lo}][\p{L}\p{M}.]*(?:\s+[\p{Lu}][\p{L}.]*)?)\s+(?:to|will|should|must|has to|ko|को)\s+(.+)$/u.exec(
      text,
    );
  return named ? { who: named[1], what: upper(named[2]) } : { who: "Nobody named", what: text };
}
const rowOf = (action, meeting) => {
  const title = typeof action === "string" ? action : action.title;
  const { who, what } = personOf(title);
  return {
    who,
    action: what,
    due: (typeof action === "object" && action.due) || "",
    ...(meeting ? { meeting } : {}),
  };
};
const DECISION = /\b(?:decided|agreed|approved|final|tay hua|faisla)\b|तय|फैसला|फ़ैसला/iu;
const isOpen = (action) => !(typeof action === "object" && (action.done || action.doneAt));

const MAX_READ = 12;
function overview(_tools, { days = 30, given }) {
  if (!given) return asks(ask("list", `${MATE}#meetings`, { days }));
  const meetings = given.list.meetings || [];
  const withWork = meetings.filter((one) => one.openActions).slice(0, MAX_READ);
  if (withWork.length && !given.m0)
    return asks(
      ...withWork.map((one, i) => ask(`m${i}`, `${MATE}#meeting_notes`, { id: one.id }, true)),
    );
  const open = withWork.flatMap((one, i) =>
    (given[`m${i}`]?.ok ? given[`m${i}`].actions || [] : [])
      .filter(isOpen)
      .map((action) => rowOf(action, one.title)),
  );
  open.sort((a, b) => a.who.localeCompare(b.who));
  const people = new Set(open.map((one) => one.who));
  people.delete("Nobody named");
  return {
    ok: true,
    answer: meetings.length
      ? `${many(meetings.length, "meeting")} in the last ${days} days. ${
          open.length
            ? `Open: ${open
                .slice(0, 4)
                .map((one) => `${one.who}: ${one.action}`)
                .join("; ")}${open.length > 4 ? `, and ${open.length - 4} more` : ""}.`
            : "Nothing is open."
        }`
      : `No meeting in the last ${days} days. Write notes to start one.`,
    count: meetings.length,
    minutes: given.list.minutes || 0,
    openCount: open.length,
    peopleCount: people.size,
    open,
    meetings,
  };
}

const NO_PERSON = new Set(
  "it this that there they we you need needs want wants going used have has had try next rain weather price cost work".split(
    " ",
  ),
);
/** The Meeting Mate finds what is marked as an action; a sentence that gives a person something to do gets that mark here. */
function marked(text) {
  return text
    .split(/(?<=[.!?।])\s+|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const { who } = personOf(line);
      const person =
        who !== "Me" &&
        who !== "Nobody named" &&
        !DECISION.test(line) &&
        !NO_PERSON.has(who.toLowerCase());
      return person && !/^\s*(?:action|todo)\s*[:-]/i.test(line) ? `Action: ${line}` : line;
    })
    .join("\n");
}

function note(_tools, { given, text, ...args }) {
  if (!given) return asks(ask("done", `${MATE}#meeting_note`, { ...args, text: marked(text) }));
  return {
    ok: true,
    answer: given.done.answer,
    actions: (given.done.actions || []).map((one) => rowOf(one)),
  };
}

function minutes(_tools, { about, given }) {
  if (!given) return asks(ask("notes", `${MATE}#meeting_notes`, about ? { about } : {}));
  const { notes } = given;
  if (!notes.found)
    return {
      ok: false,
      error: notes.answer || "There is no meeting with notes yet. Write notes first.",
    };
  const actions = notes.actions || [];
  const said = new Set(actions.map((one) => one.title.toLowerCase().replace(/[.\s]+$/, "")));
  const lines = (notes.notes || "")
    .split(/(?<=[.!?।])\s+|\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !said.has(
          line
            .toLowerCase()
            .replace(/^action\s*:\s*/, "")
            .replace(/[.\s]+$/, ""),
        ),
    );
  const decided = lines.filter((line) => DECISION.test(line));
  const rest = lines.filter((line) => !DECISION.test(line));
  const part = (title, rows) =>
    rows.length ? [`${title}`, ...rows.map((row) => `- ${row}`), ""] : [];
  const text = [
    `Minutes: ${notes.title}`,
    "",
    ...part("Decided", decided),
    ...part("Discussed", rest),
    ...part(
      "To do",
      actions.map((one) => {
        const row = rowOf(one);
        return `${row.who}: ${row.action}${row.due ? ` (by ${row.due})` : ""}${isOpen(one) ? "" : ", done"}`;
      }),
    ),
  ]
    .join("\n")
    .trim();
  return {
    ok: true,
    answer: `The minutes of ${notes.title} are ready. Read them once before you share them.`,
    text,
    title: notes.title,
  };
}

function prepare(_tools, { about, given }) {
  if (!given) return asks(ask("last", `${MATE}#prepare_meeting`, about ? { about } : {}));
  const { last } = given;
  const open = (last.openActions || []).map((one) => rowOf(one));
  return {
    ok: true,
    answer:
      last.found === false
        ? last.answer || "Nothing was noted about that before."
        : `Last time: ${last.last}. ${open.length ? `${many(open.length, "action")} still open.` : "Nothing is open."}`,
    text: last.notes || "",
    open,
  };
}

function tasks(_tools, { about, given }) {
  if (!given) return asks(ask("notes", `${MATE}#meeting_notes`, about ? { about } : {}));
  if (!given.t0) {
    const open = (given.notes.actions || []).filter(isOpen).slice(0, 20);
    if (!open.length)
      return {
        ok: true,
        answer: given.notes.found
          ? "That meeting has no open action."
          : "There is no meeting with notes yet.",
      };
    return asks(
      ...open.map((one, i) =>
        ask(
          `t${i}`,
          "tools/productivity/task-planner#add_task",
          {
            text: one.title,
            note: `From the meeting ${given.notes.title}`,
            ...(one.due ? { dueAt: one.due } : {}),
          },
          i > 0,
        ),
      ),
    );
  }
  const rows = Object.entries(given)
    .filter(([key]) => /^t\d+$/.test(key))
    .map(([, one]) => one);
  const bad = rows.filter((one) => !one.ok);
  return {
    ok: true,
    answer: `${many(rows.length - bad.length, "task")} added from ${given.notes.title}.${bad.length ? ` ${bad.length} could not be added: ${bad[0].error}` : ""}`,
  };
}

const through = (tool) =>
  function pass(_tools, { given, ...args }) {
    if (!given) return asks(ask("done", tool, args));
    return { ok: true, answer: given.done.answer };
  };

function selfTest() {
  const people = [
    "Ravi to send the quote by Friday",
    "I will call the architect",
    "Send the drawing",
    "रवि को कोटेशन भेजना है",
  ].map((one) => personOf(one).who);
  if (people.join() !== "Ravi,Me,Nobody named,रवि")
    throw new Error(`the people were read wrong: ${people}`);
  if (
    marked("Decided to buy cement. Ravi to send the quote. It will rain.") !==
    "Decided to buy cement.\nAction: Ravi to send the quote.\nIt will rain."
  )
    throw new Error("an action was marked wrong");
  const made = minutes(null, {
    given: {
      notes: {
        ok: true,
        found: true,
        title: "Site",
        notes: "Decided to buy cement. Weather was bad. Ravi to send the quote.",
        actions: [{ title: "Ravi to send the quote", due: "friday" }],
      },
    },
  });
  if (
    !made.text.includes("Decided\n- Decided to buy cement.") ||
    made.text.split("quote").length !== 2
  )
    throw new Error(`the minutes are wrong: ${made.text}`);
  return { ok: true };
}

module.exports = {
  overview,
  note,
  minutes,
  prepare,
  tasks,
  done: through(`${MATE}#action_done`),
  recording: through(`${MATE}#write_down_recording`),
  selfTest,
};

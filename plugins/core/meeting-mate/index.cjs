"use strict";
/**
 * Meeting Mate: before a call the last notes about it, during the call silence, after it a place for what was agreed,
 * and from there tasks. It never records: notes come from the owner's words, his pasted text or a recording he names,
 * which is written down on this PC.
 */
const kit = require("./kit.cjs");
const { DAY, HOUR, MINUTE, ask, at, change, clip, clockOf, count, dayOf, each, fail, read, span } =
  kit;

const TRANSCRIBE = "tools/media/media-studio#transcribe";
const SUMMARY = "tools/productivity/language-studio#summarize";
const KEEP = 200;
const fresh = () => ({ now: null, meetings: [], next: 1, coming: [] });

/** Lines that ask somebody to do something, in the three languages he writes in. */
const ACTION = [
  /^\s*(?:[-*•]\s*)?\[[ x]?\]\s*(.+)$/i,
  /^\s*(?:[-*•]\s*)?(?:action|todo|to do|task|next step|follow[- ]?up)s?\s*[:\-–]\s*(.+)$/i,
  /^(.*\b(?:will|has to|needs? to|must|should|shall|to be)\b.+\b(?:send|share|call|make|check|finish|prepare|pay|book|fix|review|write|update|confirm|submit|deliver)\w*\b.*)$/i,
  /^((?:please |kindly )?(?:send|share|call|make|check|finish|prepare|pay|book|fix|review|write|update|confirm|submit|deliver)\b.{4,})$/i,
  /^(.*\b(?:karna|bhejna|dena|banana|dekhna|lena|batana|karwana|puchh?na|jaana|jana|likhna|lana|laana|mangwana|kharidna|milna|dikhana|nikalna|bulana)\s+(?:hai|hoga|padega).*)$/i,
  /^(.*(?:करना|भेजना|देना|बनाना|देखना|लेना|बताना|पूछना|जाना|लिखना|लाना|मंगवाना|मँगवाना|खरीदना|मिलना|दिखाना|निकालना|बुलाना|करवाना)\s*(?:है|होगा|पड़ेगा).*)$/u,
  // "Raj BOQ bhejega", "राज रेट बताएगा": who does it is said, so it is a task of his.
  /^(\S+.*\b(?:bhej|kar|kare|bana|banay|de|la|laay|bata|batay|likh|nikal|mangwa|mangway)(?:eg[ai]|enge)\b.*)$/i,
  /^(\S+.*(?:भेज|कर|बनाए|बता|बताए|लिख|लाए|निकाल|दे|मंगवाए)(?:ेगा|ेगी|ेंगे|गा|गी|ंगे)(?!\p{L}).*)$/u,
];
const DUE =
  /\b(today|tonight|tomorrow|aaj|kal|parso|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|\d{1,2}\s?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b|(आज|कल|परसों)/iu;
function actionsIn(text) {
  const out = [];
  for (const raw of String(text || "").split(/\n|(?<=[.!?।])\s+/)) {
    const row = raw.trim();
    if (row.length < 5 || row.length > 400 || /\?\s*$/.test(row)) continue;
    const hit = ACTION.map((rule) => rule.exec(row)).find(Boolean);
    if (!hit) continue;
    const title = clip(hit[1], 180).replace(/[.;,]+$/, "");
    if (title.length < 4 || out.some((one) => one.title.toLowerCase() === title.toLowerCase()))
      continue;
    const due = DUE.exec(title);
    out.push({ title, ...(due ? { due: due[0].toLowerCase() } : {}) });
  }
  return out.slice(0, 30);
}

const wordsOf = (text) =>
  String(text || "")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(
      (word) =>
        word.length > 2 &&
        !/^(?:call|meeting|meet|with|the|and|zoom|teams|sync|weekly|daily)$/.test(word),
    );
/** The meeting he means: a number, words of its title, or the last one. */
function choose(state, { id, about }) {
  if (id) return state.meetings.find((one) => one.id === id) || null;
  const words = wordsOf(about);
  if (!words.length) return about ? null : state.meetings.at(-1) || null;
  return (
    [...state.meetings].reverse().find((one) => {
      const own = new Set(wordsOf(`${one.title} ${one.app}`));
      return words.some((word) => own.has(word));
    }) || null
  );
}
const open = (meeting) => meeting.actions.filter((one) => !one.done);
const about = (meeting) =>
  `${meeting.title || meeting.app || "Meeting"} (${kit.niceDay(dayOf(meeting.start))}${meeting.end ? `, ${span(meeting.end - meeting.start)}` : ""})`;

function begin(state, when, { app = "", title = "" } = {}) {
  const meeting = {
    id: state.next,
    start: when,
    end: 0,
    app: clip(app, 60),
    title: clip(title, 120),
    notes: "",
    actions: [],
  };
  state.next += 1;
  state.meetings = [...state.meetings, meeting].slice(-KEEP);
  state.now = meeting.id;
  return meeting;
}
const running = (state) => state.meetings.find((one) => one.id === state.now) || null;

function addNotes(meeting, text) {
  meeting.notes = `${meeting.notes}${meeting.notes ? "\n" : ""}${String(text).trim()}`.slice(
    0,
    30_000,
  );
  for (const one of actionsIn(text))
    if (!meeting.actions.some((old) => old.title.toLowerCase() === one.title.toLowerCase()))
      meeting.actions.push(one);
  meeting.actions = meeting.actions.slice(0, 60);
}

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const live = running(state);
  if (live)
    return ctx.friday.card({
      level: "info",
      title: `In a call${live.title ? `: ${live.title}` : ""}`,
      text: `Since ${clockOf(live.start)}. Say “note: …” to keep something.`,
      actions: [{ label: "It is over", command: "end_meeting" }],
    });
  const last = state.meetings.at(-1);
  const waiting = state.meetings.reduce(
    (sum, one) => sum + open(one).filter((row) => !row.added).length,
    0,
  );
  return ctx.friday.card({
    level: "info",
    title: "Meetings",
    text: last
      ? `Last: ${about(last)}, ${last.notes ? count(last.actions.length, "action") : "no notes yet"}.${waiting ? ` ${count(waiting, "action")} not yet in your tasks.` : ""}`
      : "No meeting is noted yet.",
    actions: [
      ...(waiting ? [{ label: "Add them to my tasks", command: "add_actions" }] : []),
      ...(last ? [{ label: "Last notes", command: "meeting_notes" }] : []),
    ],
    metrics: { Meetings: state.meetings.filter((one) => now - one.start < 7 * DAY).length },
  });
}

/** What he should know before a call with this name: the last notes and what is still open. */
function prepare(state, title) {
  const words = new Set(wordsOf(title));
  const past = [...state.meetings]
    .reverse()
    .filter((one) => one.notes && wordsOf(one.title).some((word) => words.has(word)));
  if (!past.length) return null;
  const last = past[0];
  const left = past.flatMap(open).slice(0, 5);
  return {
    last: about(last),
    notes: clip(last.notes, 300),
    openActions: left.map((one) => one.title),
    text: `Last time (${kit.niceDay(dayOf(last.start))}): ${clip(last.notes, 160)}${
      left.length
        ? ` Open: ${left
            .slice(0, 3)
            .map((one) => one.title)
            .join("; ")}.`
        : ""
    }`,
  };
}

async function close(ctx, when, ms) {
  const done = change(ctx, fresh, (state) => {
    const meeting = running(state);
    if (!meeting) return null;
    meeting.end = Math.max(meeting.start, ms ? Math.min(when, meeting.start + ms) : when);
    state.now = null;
    // A call of a few seconds without a word in it is a wrong click, not a meeting.
    if (meeting.end - meeting.start < MINUTE && !meeting.notes)
      state.meetings = state.meetings.filter((one) => one !== meeting);
    return meeting;
  });
  await showCard(ctx, when);
  return done;
}

module.exports = {
  "on-meeting-start": async (payload, ctx) => {
    change(ctx, fresh, (state) => {
      if (!running(state))
        begin(state, at(payload), { app: payload.app, title: state.coming[0] || "" });
    });
    await showCard(ctx, at(payload));
    return { ok: true };
  },
  "on-meeting-end": async (payload, ctx) => {
    const done = await close(ctx, at(payload), Number(payload.ms) || 0);
    if (!done || done.end - done.start < 3 * MINUTE) return { ok: true, short: true };
    if (ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: `end:${done.id}`,
        title: `Call over after ${span(done.end - done.start)}`,
        body: done.actions.length
          ? `${count(done.actions.length, "action")} noted. The Meeting Mate card puts them into your tasks.`
          : "What was agreed? Say “meeting note: …” while it is fresh.",
      });
    return { ok: true };
  },
  "on-calendar": async (payload, ctx) => {
    const titles = (payload.titles || [])
      .map((one) => clip(one, 120))
      .filter(Boolean)
      .slice(0, 5);
    const seen = change(ctx, fresh, (state) => {
      const old = state.coming[0];
      state.coming = titles;
      return old === titles[0];
    });
    const ready = titles[0] && !seen ? prepare(read(ctx, fresh), titles[0]) : null;
    if (ready && ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: `before:${titles[0]}:${dayOf(at(payload))}`,
        title: `Next: ${titles[0]}`,
        body: ready.text,
      });
    return { ok: true, prepared: Boolean(ready) };
  },
  "on-app-start": async (payload, ctx) => {
    // FRIDAY closed in the middle of a call: it did not go on until now.
    change(ctx, fresh, (state) => {
      const meeting = running(state);
      if (meeting && at(payload) - meeting.start > 4 * HOUR) {
        meeting.end = meeting.start + HOUR;
        state.now = null;
      }
    });
    await showCard(ctx, at(payload));
    return { ok: true };
  },

  register(ctx) {
    ctx.tools.register("meeting_note", async ({ text, about: title, id }) => {
      const now = Date.now();
      const meeting = change(ctx, fresh, (state) => {
        const last = state.meetings.at(-1);
        const live = running(state);
        // Words after a call belong to it for two hours; a new name begins a new meeting.
        const known =
          id || (title && live?.title !== "")
            ? choose(state, { id, about: title })
            : live || (!title && last && now - (last.end || last.start) < 2 * HOUR ? last : null);
        const one = known || (id ? null : begin(state, now, { title }));
        if (!one) return null;
        if (!known) {
          one.end = now;
          state.now = live ? live.id : null;
        }
        if (title && !one.title) one.title = clip(title, 120);
        addNotes(one, text);
        return one;
      });
      if (!meeting) return fail("There is no meeting with that number.", { notFound: true });
      await showCard(ctx, now);
      return {
        ok: true,
        id: meeting.id,
        actions: meeting.actions.map((one) => one.title),
        answer: `Noted for ${about(meeting)}. ${count(meeting.actions.length, "action")} found.`,
      };
    });
    ctx.tools.register("end_meeting", async ({ title }) => {
      const done = await close(ctx, Date.now(), 0);
      if (done && title)
        change(ctx, fresh, (state) => {
          const one = state.meetings.find((row) => row.id === done.id);
          if (one) one.title = clip(title, 120);
        });
      return done
        ? {
            ok: true,
            id: done.id,
            answer: `Noted: ${about({ ...done, title: clip(title, 120) || done.title })}.`,
          }
        : { ok: true, answer: "No meeting is running." };
    });
    ctx.tools.register("meeting_notes", (args) => {
      const meeting = choose(read(ctx, fresh), args);
      if (!meeting) return { ok: true, found: false, answer: "No meeting fits that." };
      const rows = meeting.actions.map((one) => `${one.done ? "[x]" : "[ ]"} ${one.title}`);
      return {
        ok: true,
        found: true,
        id: meeting.id,
        title: meeting.title,
        notes: meeting.notes,
        actions: meeting.actions,
        answer: `${about(meeting)}\n${meeting.notes || "No notes."}${rows.length ? `\nActions:\n${rows.join("\n")}` : ""}`,
      };
    });
    ctx.tools.register("prepare_meeting", ({ about: title }) => {
      const state = read(ctx, fresh);
      const name = title || state.coming[0];
      if (!name)
        return {
          ok: true,
          found: false,
          answer: "Name the meeting, or switch the Calendar sense on so I see your next one.",
        };
      const ready = prepare(state, name);
      return ready
        ? { ok: true, found: true, title: name, ...ready, answer: ready.text }
        : { ok: true, found: false, answer: `There are no earlier notes about ${clip(name, 80)}.` };
    });
    ctx.tools.register("meetings", ({ days = 7 }) => {
      const since = Date.now() - days * DAY;
      const rows = read(ctx, fresh)
        .meetings.filter((one) => one.start >= since)
        .reverse();
      const ms = rows.reduce((sum, one) => sum + (one.end ? one.end - one.start : 0), 0);
      return {
        ok: true,
        meetings: rows.slice(0, 40).map((one) => ({
          id: one.id,
          title: one.title || one.app,
          day: dayOf(one.start),
          minutes: one.end ? Math.round((one.end - one.start) / MINUTE) : null,
          openActions: open(one).length,
        })),
        minutes: Math.round(ms / MINUTE),
        answer: rows.length
          ? `${count(rows.length, "meeting")}, ${span(ms)} in all.\n${rows
              .slice(0, 8)
              .map((one) => `${one.id}. ${about(one)}`)
              .join("\n")}`
          : `No meeting in the last ${count(days, "day")}.`,
      };
    });
    ctx.tools.register("add_actions", async ({ id, about: title }) => {
      const state = read(ctx, fresh);
      const from =
        id || title ? [choose(state, { id, about: title })].filter(Boolean) : state.meetings;
      const rows = from.flatMap((one) =>
        open(one)
          .filter((row) => !row.added)
          .map((row) => ({ meeting: one, row })),
      );
      if (!rows.length) return { ok: true, added: 0, answer: "There is no open action to add." };
      const added = [];
      for (const { meeting, row } of rows.slice(0, 20)) {
        const day = row.due ? kit.readDay(row.due, meeting.end || meeting.start) : "";
        const done = await ctx.friday.desk.add({
          title: row.title,
          ...(day ? { dueAt: kit.noon(day).getTime() } : {}),
          note: `From ${about(meeting)}`,
        });
        if (!done?.ok) {
          if (!added.length)
            return fail(
              done?.error || "The task was not added.",
              done?.needsOwner ? { needsOwner: true } : {},
            );
          break;
        }
        added.push([meeting.id, row.title]);
      }
      change(ctx, fresh, (now) => {
        for (const one of now.meetings)
          for (const row of one.actions)
            if (added.some(([mid, name]) => mid === one.id && name === row.title)) row.added = true;
      });
      await showCard(ctx, Date.now());
      return {
        ok: true,
        added: added.length,
        answer: `${count(added.length, "task")} added: ${added
          .slice(0, 5)
          .map(([, name]) => name)
          .join("; ")}.`,
      };
    });
    ctx.tools.register("action_done", ({ words }) => {
      const wanted = wordsOf(words);
      const hit = change(ctx, fresh, (state) => {
        for (const one of [...state.meetings].reverse())
          for (const row of open(one)) {
            const own = new Set(wordsOf(row.title));
            if (wanted.length && wanted.every((word) => own.has(word))) {
              row.done = true;
              return row.title;
            }
          }
        return null;
      });
      return hit
        ? { ok: true, answer: `Done: ${hit}.` }
        : { ok: true, found: false, answer: "No open action fits those words." };
    });
    ctx.tools.register("write_down_recording", async ({ path: file, title = "" }) => {
      const heard = await ask(ctx, TRANSCRIBE, { path: file }, 0);
      if (!heard.ok) return heard;
      const text = String(heard.value.text || heard.value.transcript || "").trim();
      if (!text) return fail("There were no words in that recording.");
      const short =
        text.length > 1500
          ? await ask(ctx, SUMMARY, { text: text.slice(0, 60_000), length: "medium" }, 120_000)
          : null;
      const now = Date.now();
      const meeting = change(ctx, fresh, (state) => {
        const one = begin(state, now, { title: title || String(file).split(/[\\/]/).pop() });
        one.end = now;
        state.now = null;
        addNotes(one, short?.ok ? `${short.value.text}\n\n${text}` : text);
        return one;
      });
      await showCard(ctx, now);
      return {
        ok: true,
        id: meeting.id,
        summary: short?.ok ? short.value.text : clip(text, 400),
        actions: meeting.actions.map((one) => one.title),
        ...(short && !short.ok ? { note: `No summary: ${short.error}` } : {}),
        answer: `${short?.ok ? short.value.text : clip(text, 400)}\n${count(meeting.actions.length, "action")} found.`,
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const found = actionsIn(
      "We talked about prices.\n- [ ] Send the quote tomorrow\nRavi ko invoice bhejna hai.\nWill it work?",
    );
    return found.length === 2 &&
      found[0].due === "tomorrow" &&
      found[0].title === "Send the quote tomorrow"
      ? { ok: true }
      : fail("Actions are not found in the notes.");
  },
};

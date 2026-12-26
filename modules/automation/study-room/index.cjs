"use strict";
// Study Room: one page over the study cards (Study Cards tool) and the exams (Study Companion plugin). It keeps nothing itself.

const CARDS = "tools/knowledge/study-cards";
const EXAMS = "plugins/installed/study-companion";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function overview(_tools, { given }) {
  if (!given)
    return asks(
      ask("today", `${EXAMS}#study_today`),
      ask("exams", `${EXAMS}#exams`, {}, true),
      ask("decks", `${CARDS}#decks`, {}, true),
      ask("progress", `${CARDS}#progress`, {}, true),
    );
  const { today, progress = {} } = given;
  const due = today.due || 0;
  // About half a minute for a card; the plugin plans with the same.
  const cardMinutes = due ? Math.max(1, Math.ceil(due / 2)) : 0;
  const plan = [
    ...(due
      ? [{ name: "Study cards", minutes: cardMinutes, note: many(due, "card") + " due" }]
      : []),
    ...(today.plan || []).map((one) => ({
      name: one.name,
      minutes: one.minutes,
      note: one.days === 0 ? "the exam is today" : `exam in ${many(one.days, "day")}`,
    })),
  ];
  const minutes = plan.reduce((sum, one) => sum + (one.minutes || 0), 0);
  const exams = (given.exams?.ok ? given.exams.exams || [] : []).map((one) => ({
    ...one,
    hours: Math.round(((one.studiedMinutes || 0) / 60) * 10) / 10,
  }));
  const done = today.doneToday || 0;
  return {
    ok: true,
    answer: plan.length
      ? `Today: ${plan.map((one) => `${one.name} ${one.minutes} min (${one.note})`).join(", ")}.${done ? ` ${done} min are done already.` : ""}`
      : "Nothing is planned for today. Add an exam, or make cards from your notes.",
    due,
    minutes,
    done,
    streak: Math.max(today.streak || 0, progress.streakDays || 0),
    known: progress.learned ?? null,
    recall: progress.recallPercent ?? null,
    plan,
    exams,
    coming: progress.coming || [],
    weak: progress.weak || [],
    decks: given.decks?.ok ? given.decks.decks || [] : [],
  };
}

/** `question = answer` on each line. A line without the mark is named, never dropped in silence. */
function pairsOf(text) {
  const cards = [];
  for (const line of text
    .split(/\r?\n/)
    .map((one) => one.trim())
    .filter(Boolean)) {
    const at = /\s*(?:=|\t|\s[-–:]\s)\s*/.exec(line);
    const front = at ? line.slice(0, at.index).trim() : "";
    const back = at ? line.slice(at.index + at[0].length).trim() : "";
    if (!front || !back)
      throw new Error(`This line is no card: “${line.slice(0, 80)}”. Write question = answer.`);
    cards.push({ front, back });
  }
  return cards;
}

function cards(_tools, { deck, lines, given }) {
  const list = pairsOf(lines);
  if (!list.length) return { ok: false, error: "Write at least one card: question = answer." };
  if (!given) return asks(ask("decks", `${CARDS}#decks`));
  if (!given.done) {
    const there = (given.decks.decks || []).some(
      (one) => one.name.toLowerCase() === deck.trim().toLowerCase(),
    );
    return asks(
      there
        ? ask("done", `${CARDS}#add_card`, { deck, cards: list })
        : ask("done", `${CARDS}#make_deck`, { name: deck, cards: list }),
    );
  }
  return { ok: true, answer: given.done.answer };
}

function cardsLook(_tools, { text = "", path = "", count = 10, given }) {
  if (!text.trim() && !path) return { ok: false, error: "Paste your notes or choose a file." };
  if (!given)
    return asks(
      ask("drafts", `${CARDS}#make_from_text`, { ...(text.trim() ? { text } : { path }), count }),
    );
  const drafts = given.drafts.cards || given.drafts.drafts || [];
  return {
    ok: true,
    answer: drafts.length
      ? `${many(drafts.length, "draft")}. Copy the good ones into “Save cards” as question = answer.`
      : given.drafts.answer || "No card could be made of this text.",
    drafts,
  };
}

function due(_tools, { given, ...args }) {
  if (!given) return asks(ask("due", `${CARDS}#due_today`, args));
  const list = given.due.cards || [];
  return {
    ok: true,
    answer: list.length
      ? `${many(list.length, "card")} due.${args.answers ? "" : " Think first, then tick “Show the answers”."}`
      : "Nothing is due. Well done.",
    cards: list.map((one) => ({ ...one, back: args.answers ? one.back : "" })),
  };
}

function quiz(_tools, { given, ...args }) {
  if (!given) return asks(ask("quiz", `${CARDS}#quiz`, args));
  const questions = given.quiz.questions || [];
  return {
    ok: true,
    answer: `${many(questions.length, "question")} from ${given.quiz.deck}. The answers are below.`,
    questions: questions.map((one) => ({
      n: one.n,
      question: one.question,
      choices: (one.choices || one.options || [])
        .map((choice, i) => `${"ABCDEFGH"[i]}: ${choice}`)
        .join("   "),
    })),
    answers: questions.map((one) => ({ n: one.n, answer: one.answer })),
  };
}

const through = (tool) =>
  function pass(_tools, { given, ...args }) {
    if (!given) return asks(ask("done", tool, args));
    return { ok: true, answer: given.done.answer };
  };

function selfTest() {
  const found = pairsOf("Unit of force? = Newton\nWater - H2O");
  if (found[0].back !== "Newton" || found[1].front !== "Water")
    throw new Error("the cards were read wrong");
  const seen = overview(null, {
    given: { today: { due: 5, plan: [{ name: "Physics", minutes: 60, days: 1 }], doneToday: 10 } },
  });
  if (seen.minutes !== 63 || seen.plan[1].note !== "exam in 1 day")
    throw new Error(`the plan is wrong: ${JSON.stringify(seen)}`);
  return { ok: true };
}

module.exports = {
  overview,
  exam: through(`${EXAMS}#add_exam`),
  exam_remove: through(`${EXAMS}#remove_exam`),
  cards_look: cardsLook,
  cards,
  due,
  grade: through(`${CARDS}#review`),
  quiz,
  focus: through("tools/time/timers#pomodoro"),
  log: through(`${EXAMS}#log_study`),
  selfTest,
};

// FRIDAY · tools/knowledge/study-cards · lib/study-cards
//
// Decks and cards in memory/study-cards.json, reviewed with the schedule in ./schedule.cjs. Cards from the owner's notes
// or a PDF come back as drafts: "term: meaning" and "Q: / A:" lines are read as they are, anything else is asked of
// FRIDAY's own brain, and nothing is saved until the owner adds them.
const fs = require("node:fs");
const path = require("node:path");
const { createNet, electronModule } = require("../../knowledge/lib/net.cjs");
const {
  createStore,
  newId,
  same,
  pickOne,
} = require("../../../productivity/snippets/lib/local-store.cjs");
const { askRows } = require("../../../productivity/task-planner/lib/model-rows.cjs");
const { GRADES, next, fresh, dayOf, addDays, daysBetween } = require("./schedule.cjs");

const EXTRACT_PY = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "productivity",
  "language-studio",
  "py",
  "extract.py",
);
const MAX_CARDS = 20000;
const MAX_SOURCE = 24000;
const MAX_LOG = 20000;
const PLAIN = new Set([".txt", ".md", ".markdown", ".csv", ".log"]);
const OFFICE = new Set([".pdf", ".docx", ".pptx", ".html", ".htm", ".epub"]);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const tidy = (value, max = 1000) =>
  String(value ?? "")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, max);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const QUESTION = /^\s*(?:Q|Question|प्रश्न)\s{0,9}\d{0,4}\s{0,9}[:.)-]\s*(\S.*)$/iu;
const ANSWER = /^\s*(?:A|Ans|Answer|उत्तर)\s{0,9}\d{0,4}\s{0,9}[:.)-]\s*(\S.*)$/iu;
const SEPARATORS = {
  tab: "\t",
  comma: ",",
  semicolon: ";",
  pipe: "|",
  space: " ",
  colon: ":",
};
/** A cell that a spreadsheet would run as a formula is written as text, and read back as it was. */
const guard = (v) => (typeof v === "string" && /^'*[=+@\t\r-]/.test(v) ? `'${v}` : v);
const unguard = (v) => (/^'+[=+@\t\r-]/.test(String(v ?? "")) ? String(v).slice(1) : v);

/** Cards a text already spells out: "Q: … A: …" pairs, "term: meaning", "term - meaning", "term = meaning". */
function pairsIn(text) {
  const out = [];
  // Line by line: a question may run over several lines, and its answer comes next or after a blank line.
  let question = null;
  let gap = false;
  for (const line of text.split(/\r?\n/)) {
    const asked = QUESTION.exec(line);
    const answered = question && ANSWER.exec(line);
    if (asked) question = [asked[1]];
    else if (answered) {
      out.push({ front: tidy(question.join("\n")), back: tidy(answered[1]) });
      question = null;
    } else if (question && line.trim()) {
      if (gap) question = null;
      else question.push(line);
    }
    gap = !line.trim();
  }
  if (out.length) return out;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
  for (const line of lines) {
    const m = /^([^:=–—\t]{2,60}?)\s*(?:\t|:\s|\s[=–—-]\s)\s*(\S.{1,400})$/u.exec(line);
    if (m && m[1].split(/\s+/).length <= 6 && !/^(?:https?|note|chapter|page)$/i.test(m[1]))
      out.push({ front: tidy(m[1]), back: tidy(m[2]) });
  }
  // A few colons in running prose are no glossary: most lines must be pairs.
  return out.length >= 2 && out.length * 10 >= lines.length * 6 ? out : [];
}

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const random = deps.random || Math.random;
  const store = createStore({
    root: deps.root,
    file: "study-cards.json",
    what: "study cards",
    empty: () => ({ version: 1, decks: [], cards: [], log: [] }),
  });
  const net = () => createNet({ ...deps, toolkit: "study-cards" });
  const deckNames = { name: (d) => d.name, what: "deck" };
  const today = () => dayOf(now());
  const save = (work, input, would) =>
    input.probe ? { ...work(store.read()), probe: true, would } : store.update(work);

  const cardsOf = (state, deck) =>
    deck ? state.cards.filter((c) => c.deckId === deck.id) : state.cards;
  /** Due cards, the longest overdue first; a card never seen comes after those that were learned. */
  const dueOf = (cards, day) =>
    cards
      .filter((c) => c.due <= day)
      .sort(
        (a, b) =>
          Number(a.reps === 0 && !a.lastDay) - Number(b.reps === 0 && !b.lastDay) ||
          (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) ||
          a.createdAt - b.createdAt,
      );
  /** The deck an action names: `{ deck }` (null for all decks) or `{ answer }`. */
  function deckFor(state, name) {
    if (!String(name || "").trim()) return { deck: null };
    const hit = pickOne(state.decks, name, deckNames);
    return hit.answer ? hit : { deck: hit.row };
  }

  async function decks() {
    const state = store.read();
    const day = today();
    const rows = state.decks
      .map((d) => {
        const cards = cardsOf(state, d);
        return {
          id: d.id,
          name: d.name,
          cards: cards.length,
          due: cards.filter((c) => c.due <= day).length,
          fresh: cards.filter((c) => !c.lastDay).length,
        };
      })
      .sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
    return {
      ok: true,
      count: rows.length,
      decks: rows,
      answer: rows.length
        ? rows.map((d) => `- ${d.name}: ${plural(d.cards, "card")}, ${d.due} due today`).join("\n")
        : "No deck yet. Say “make a deck called Biology”.",
    };
  }

  function putDeck(state, name) {
    const clean = tidy(name, 80).replace(/\s+/g, " ");
    const old = state.decks.find((d) => same(d.name) === same(clean));
    if (old) return old;
    const deck = { id: newId("deck"), name: clean, createdAt: now() };
    state.decks.push(deck);
    return deck;
  }

  /** Adds cards to a deck; one with the same front is left as it is, so its progress is never lost. */
  function putCards(state, deck, rows) {
    const have = new Set(cardsOf(state, deck).map((c) => same(c.front)));
    const count = { added: 0, duplicates: 0, incomplete: 0 };
    const added = [];
    for (const row of rows) {
      const front = tidy(row && row.front);
      const back = tidy(row && row.back, 2000);
      if (!front || !back) count.incomplete += 1;
      else if (have.has(same(front))) count.duplicates += 1;
      else if (state.cards.length >= MAX_CARDS)
        return fail(`There is room for ${MAX_CARDS} cards. Delete some first.`);
      else {
        have.add(same(front));
        const card = {
          id: newId("card"),
          deckId: deck.id,
          front,
          back,
          createdAt: now(),
          ...fresh(today()),
        };
        state.cards.push(card);
        added.push(card);
        count.added += 1;
      }
    }
    return { ok: true, ...count, cards: added };
  }
  const countWords = (c) =>
    `${plural(c.added, "card")} added${c.duplicates ? `, ${c.duplicates} already there` : ""}${c.incomplete ? `, ${c.incomplete} without a question or an answer` : ""}`;

  async function makeDeck(input) {
    const name = tidy(input.name, 80);
    if (!name) return fail("Give the deck a name.");
    return save(
      (state) => {
        const old = state.decks.find((d) => same(d.name) === same(name));
        const given = Array.isArray(input.cards) ? input.cards : [];
        if (old && !given.length)
          return fail(`The deck “${old.name}” is already there.`, { exists: true });
        const deck = putDeck(state, name);
        const got = putCards(state, deck, given);
        if (!got.ok) return got;
        return {
          ok: true,
          deck: { id: deck.id, name: deck.name },
          added: got.added,
          answer: `${old ? "Added to" : "Made"} the deck “${deck.name}”${given.length ? `: ${countWords(got)}` : ""}.`,
        };
      },
      input,
      "make_deck",
    );
  }

  async function addCard(input) {
    const many = (Array.isArray(input.cards) ? input.cards : []).slice(0, 500);
    const rows =
      input.front || input.back ? [{ front: input.front, back: input.back }, ...many] : many;
    if (!rows.length) return fail("Give the question and the answer of the card.");
    if (!tidy(input.deck)) return fail("Say which deck.");
    return save(
      (state) => {
        const hit = pickOne(state.decks, input.deck, deckNames);
        // Several decks that fit are asked about; a name that fits none is a new deck.
        if (hit.answer && !hit.answer.notFound) return hit.answer;
        const deck = hit.row || putDeck(state, input.deck);
        const got = putCards(state, deck, rows);
        if (!got.ok) return got;
        if (!got.added)
          return fail(
            got.duplicates
              ? `That card is already in “${deck.name}”.`
              : "A card needs a question and an answer.",
          );
        return {
          ok: true,
          deck: { id: deck.id, name: deck.name },
          newDeck: !hit.row,
          added: got.added,
          duplicates: got.duplicates,
          cards: got.cards.slice(0, 20).map(({ id, front, back }) => ({ id, front, back })),
          answer: `${hit.row ? "" : `Made the deck “${deck.name}”. `}${countWords(got)} to “${deck.name}”.`,
        };
      },
      input,
      "add_card",
    );
  }

  async function sourceOf(input) {
    if (String(input.text || "").trim()) return { ok: true, text: String(input.text) };
    if (!input.path) return fail("Give the notes as text, or a file.");
    const bridge = net();
    const file = bridge.resolve(input.path);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      return fail("That file does not exist.");
    const ext = path.extname(file).toLowerCase();
    if (PLAIN.has(ext)) {
      if (fs.statSync(file).size > 5 * 1024 * 1024)
        return fail("That text file is over 5 MB. Give a part of it.");
      return { ok: true, text: fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") };
    }
    if (!OFFICE.has(ext))
      return fail("Cards are made from text, Markdown, PDF, Word, PowerPoint, HTML or EPUB files.");
    const got = await bridge.runPython(
      EXTRACT_PY,
      { path: file, maxChars: 200000 },
      { timeoutMs: 120000 },
    );
    if (!got || !got.ok) return got || fail("The file could not be read.");
    return String(got.text || "").trim()
      ? { ok: true, text: String(got.text) }
      : fail(
          "That file has no text in it (a scan has only pictures). Read it with OCR in PDF Studio first.",
        );
  }

  async function makeFromText(input) {
    const src = await sourceOf(input);
    if (!src.ok) return src;
    const want = Math.max(1, Math.min(40, Number(input.count) || 10));
    let cards = pairsIn(src.text);
    let from = "pairs";
    let modelId = null;
    const cut = src.text.length > MAX_SOURCE;
    if (!cards.length) {
      if (src.text.trim().length < 40) return fail("That is too short to make cards from.");
      from = "model";
      const got = await askRows(
        deps.kernelMethod,
        `Make at most ${want} study cards from the text, in the language it is written in. Use only facts that are in it. ` +
          'Answer as [{"front":"short question","back":"short answer"}].',
        src.text.slice(0, MAX_SOURCE),
      );
      if (!got.ok) return got;
      modelId = got.modelId;
      cards = got.rows.map((r) => ({
        front: tidy(r && (r.front ?? r.question), 400),
        back: tidy(r && (r.back ?? r.answer), 1000),
      }));
    }
    const seen = new Set();
    cards = cards
      .filter((c) => c.front && c.back && !seen.has(same(c.front)) && seen.add(same(c.front)))
      .slice(0, from === "pairs" ? Math.max(want, input.count ? want : 200) : want);
    if (!cards.length)
      return fail("No usable card came out of that text. Try again, or give a clearer part of it.");
    return {
      ok: true,
      drafts: cards,
      count: cards.length,
      from,
      modelId,
      saved: false,
      ...(from === "model" && cut ? { onlyFirstChars: MAX_SOURCE } : {}),
      answer: [
        `${plural(cards.length, "draft card")} (nothing is saved yet)${from === "model" ? ", written by the model: check them against your notes" : ""}:`,
        ...cards.slice(0, 12).map((c, i) => `${i + 1}. ${c.front} → ${c.back}`),
        ...(cards.length > 12 ? [`and ${cards.length - 12} more`] : []),
        ...(from === "model" && cut
          ? ["Only the first part of the text was used; give the next part for more."]
          : []),
        "Say “add them to the deck …” to keep them.",
      ].join("\n"),
    };
  }

  async function dueToday(input) {
    const state = store.read();
    const hit = deckFor(state, input.deck);
    if (hit.answer) return hit.answer;
    const day = today();
    const cards = cardsOf(state, hit.deck);
    const due = dueOf(cards, day);
    const limit = Math.max(1, Math.min(100, Number(input.limit) || 20));
    const names = new Map(state.decks.map((d) => [d.id, d.name]));
    const later = cards
      .filter((c) => c.due > day)
      .map((c) => c.due)
      .sort();
    return {
      ok: true,
      count: due.length,
      cards: due.slice(0, limit).map((c) => ({
        id: c.id,
        deck: names.get(c.deckId) || "",
        front: c.front,
        ...(input.answers ? { back: c.back } : {}),
        overdueDays: daysBetween(c.due, day),
        seen: Boolean(c.lastDay),
      })),
      nextDue: due.length ? null : later[0] || null,
      answer: due.length
        ? [
            `${plural(due.length, "card")} due${hit.deck ? ` in “${hit.deck.name}”` : ""}${due.length > limit ? `, the first ${limit}` : ""}:`,
            ...due
              .slice(0, limit)
              .map((c, i) => `${i + 1}. ${c.front}${input.answers ? ` → ${c.back}` : ""}`),
            "Answer one, then grade it again, hard, good or easy.",
          ].join("\n")
        : cards.length
          ? `Nothing is due today.${later[0] ? ` The next card comes back on ${later[0]}.` : ""}`
          : "There are no cards yet.",
    };
  }

  const cardNames = { name: (c) => c.front, what: "card" };

  async function review(input) {
    const grade = String(input.grade || "");
    if (!(grade in GRADES)) return fail("Grade it again, hard, good or easy.");
    return save(
      (state) => {
        const hit = pickOne(state.cards, input.card, cardNames);
        if (hit.answer) return hit.answer;
        const card = hit.row;
        const day = today();
        // Grading a card again on the same day corrects the first grade instead of counting it twice.
        const again = card.lastDay === day && card.before;
        const base = again
          ? card.before
          : {
              ease: card.ease,
              interval: card.interval,
              reps: card.reps,
              lapses: card.lapses,
              due: card.due,
              ...(card.stability ? { stability: card.stability, difficulty: card.difficulty } : {}),
            };
        // The day it was due is the last counted look plus the interval, so this is the time it really had to be kept.
        const after = next(base, grade, day, base.interval + daysBetween(base.due, day));
        // A card known before its day keeps its place and its rhythm: an early look must not push it out faster.
        if (base.due > day && grade !== "again") Object.assign(after, base);
        Object.assign(card, after, { before: base, lastDay: day, lastGrade: grade });
        if (again) {
          const row = state.log.findLast((r) => r.card === card.id && r.day === day);
          if (row) row.grade = grade;
        } else state.log.push({ day, card: card.id, grade });
        if (state.log.length > MAX_LOG) state.log = state.log.slice(-MAX_LOG);
        const left = dueOf(
          state.cards.filter((c) => c.deckId === card.deckId),
          day,
        ).length;
        return {
          ok: true,
          id: card.id,
          front: card.front,
          back: card.back,
          grade,
          intervalDays: daysBetween(day, card.due),
          due: card.due,
          left,
          answer: `${grade === "again" ? "It comes back tomorrow" : `It comes back in ${plural(daysBetween(day, card.due), "day")} (${card.due})`}. The answer is: ${card.back}. ${left ? `${plural(left, "card")} left in this deck today.` : "That was the last one of this deck for today."}`,
        };
      },
      input,
      "review",
    );
  }

  function shuffled(list) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  async function quiz(input) {
    const state = store.read();
    const hit = pickOne(state.decks, input.deck, deckNames);
    if (hit.answer) return hit.answer;
    const cards = cardsOf(state, hit.row);
    if (!cards.length) return fail(`“${hit.row.name}” has no cards yet.`);
    const kind = input.kind === "short" ? "short" : "mcq";
    const backs = [...new Map(cards.map((c) => [same(c.back), c.back])).values()];
    if (kind === "mcq" && backs.length < 2)
      return fail(
        "Multiple choice needs cards with at least two different answers. Ask for a short-answer quiz.",
      );
    const count = Math.max(1, Math.min(50, Number(input.count) || 10));
    // The weakest cards come first into the pick, then the order is mixed.
    const chosen = shuffled(cards)
      .sort((a, b) => b.lapses - a.lapses || a.ease - b.ease)
      .slice(0, count);
    const questions = shuffled(chosen).map((c, i) => {
      if (kind === "short") return { n: i + 1, id: c.id, question: c.front, answer: c.back };
      const options = shuffled([
        c.back,
        ...shuffled(backs.filter((b) => same(b) !== same(c.back))).slice(0, 3),
      ]);
      return {
        n: i + 1,
        id: c.id,
        question: c.front,
        options,
        answer: "ABCD"[options.indexOf(c.back)],
      };
    });
    return {
      ok: true,
      deck: hit.row.name,
      kind,
      count: questions.length,
      questions,
      answer: [
        `Quiz from “${hit.row.name}”, ${plural(questions.length, "question")}:`,
        ...questions.map(
          (q) =>
            `${q.n}. ${q.question}${q.options ? `\n${q.options.map((o, i) => `   ${"ABCD"[i]}) ${o}`).join("\n")}` : ""}`,
        ),
        `Answers: ${questions.map((q) => `${q.n}. ${q.answer}`).join("; ")}`,
      ].join("\n"),
    };
  }

  async function progress(input) {
    const state = store.read();
    const hit = deckFor(state, input.deck);
    if (hit.answer) return hit.answer;
    const cards = cardsOf(state, hit.deck);
    if (!cards.length) return { ok: true, cards: 0, answer: "There are no cards yet." };
    const ids = new Set(cards.map((c) => c.id));
    const log = state.log.filter((r) => ids.has(r.card));
    const day = today();
    const days = new Set(log.map((r) => r.day));
    let streak = 0;
    // Today still counts as open: a streak ends only when a whole day went by.
    for (let d = days.has(day) ? day : addDays(day, -1); days.has(d); d = addDays(d, -1))
      streak += 1;
    const recent = log.filter((r) => r.day > addDays(day, -30));
    const known = recent.filter((r) => r.grade !== "again").length;
    const weak = cards
      .filter((c) => c.lastDay && (c.lapses > 0 || c.ease < 2.1 || c.lastGrade === "again"))
      .sort((a, b) => b.lapses - a.lapses || a.ease - b.ease)
      .slice(0, 10);
    const coming = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(day, i);
      return { day: d, cards: cards.filter((c) => (i ? c.due === d : c.due <= d)).length };
    });
    const learned = cards.filter((c) => c.interval >= 21).length;
    const recall = recent.length ? Math.round((known / recent.length) * 100) : null;
    return {
      ok: true,
      cards: cards.length,
      seen: cards.filter((c) => c.lastDay).length,
      learned,
      streakDays: streak,
      reviewedToday: log.filter((r) => r.day === day).length,
      reviews30Days: recent.length,
      recallPercent: recall,
      weak: weak.map((c) => ({ id: c.id, front: c.front, lapses: c.lapses, ease: c.ease })),
      coming,
      answer: [
        `${hit.deck ? `“${hit.deck.name}”: ` : ""}${plural(cards.length, "card")}, ${learned} known well (three weeks or more apart), ${cards.filter((c) => !c.lastDay).length} not seen yet.`,
        `Streak: ${plural(streak, "day")}${streak && !days.has(day) ? ", review today to keep it" : ""}.`,
        ...(recall === null
          ? []
          : [`In 30 days: ${plural(recent.length, "review")}, ${recall}% remembered.`]),
        ...(weak.length
          ? [
              `Weak: ${weak
                .slice(0, 5)
                .map((c) => c.front)
                .join("; ")}.`,
            ]
          : []),
        `Due: ${coming[0].cards} today, ${coming.slice(1).reduce((s, c) => s + c.cards, 0)} in the 6 days after.`,
      ].join("\n"),
    };
  }

  async function importCsv(input) {
    const file = net().resolve(input.path);
    if (!/\.(?:csv|tsv|txt)$/i.test(file))
      return fail(
        "Cards are imported from a .csv, .tsv or .txt file with a question and an answer column.",
      );
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      return fail("That file does not exist.");
    if (fs.statSync(file).size > 20 * 1024 * 1024) return fail("That file is over 20 MB.");
    const csv = electronModule("csv-table.cjs");
    // Anki writes "#separator:tab" and other notes to itself at the top.
    const source = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    // The file's own word for its separator wins over a guess: a question may hold commas.
    const said = /^(?:#[^\n]*\n)*#separator:([^\r\n]+)/i.exec(source)?.[1].trim().toLowerCase();
    const delimiter =
      SEPARATORS[said] ||
      (said && said.length === 1 ? said : null) ||
      (/\.tsv$/i.test(file) ? "\t" : null);
    const text = source.replace(
      /^(?:#(?:separator|html|tags|columns|deck|notetype|guid)\b[^\n]*\n)+/i,
      "",
    );
    const grid = csv.parse(text, { delimiter }).rows.filter((r) => r.some((c) => c.trim()));
    if (!grid.length || !grid.some((r) => r.length >= 2))
      return fail("That file needs two columns: the question and the answer.");
    const head = grid[0].map((c) => same(c));
    const at = (names) => head.findIndex((h) => names.includes(h));
    let front = at(["front", "question", "term", "word", "q", "प्रश्न"]);
    let back = at(["back", "answer", "definition", "meaning", "a", "उत्तर"]);
    const hasHead = front >= 0 && back >= 0;
    if (!hasHead) [front, back] = [0, 1];
    const rows = grid.slice(hasHead ? 1 : 0).map((r) => ({
      front: unguard(r[front]),
      back: unguard(r[back]),
    }));
    const name = tidy(input.deck, 80) || path.basename(file, path.extname(file)).slice(0, 80);
    return save(
      (state) => {
        const deck = putDeck(state, name);
        const got = putCards(state, deck, rows);
        if (!got.ok) return got;
        return {
          ok: true,
          deck: { id: deck.id, name: deck.name },
          added: got.added,
          duplicates: got.duplicates,
          incomplete: got.incomplete,
          answer: `“${deck.name}”: ${countWords(got)}.`,
        };
      },
      input,
      "import_csv",
    );
  }

  async function exportCsv(input) {
    const state = store.read();
    const hit = pickOne(state.decks, input.deck, deckNames);
    if (hit.answer) return hit.answer;
    const name =
      hit.row.name
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "deck";
    const target = String(input.out || `exports/${name}.csv`);
    if (!/\.csv$/i.test(target)) return fail("Save it as a .csv file.");
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    const cards = cardsOf(state, hit.row);
    if (input.probe)
      return { ok: true, probe: true, would: "export_csv", file, count: cards.length };
    if (!cards.length) return fail(`“${hit.row.name}” has no cards to export.`);
    const text = electronModule("csv-table.cjs").stringify([
      ["front", "back", "due", "interval_days"],
      ...cards.map((c) => [guard(c.front), guard(c.back), c.due, c.interval]),
    ]);
    bridge.write(file, `\uFEFF${text}\r\n`, { overwrite: Boolean(input.overwrite) });
    return {
      ok: true,
      file,
      count: cards.length,
      answer: `Saved ${plural(cards.length, "card")} to ${file}.`,
    };
  }

  async function deleteCard(input) {
    return save(
      (state) => {
        const hit = pickOne(state.cards, input.card, cardNames);
        if (hit.answer) return hit.answer;
        state.cards = state.cards.filter((c) => c !== hit.row);
        return {
          ok: true,
          id: hit.row.id,
          front: hit.row.front,
          back: hit.row.back,
          answer: `Deleted the card “${hit.row.front}”.`,
        };
      },
      input,
      "delete_card",
    );
  }

  async function deleteDeck(input) {
    return save(
      (state) => {
        const hit = pickOne(state.decks, input.deck, deckNames);
        if (hit.answer) return hit.answer;
        const gone = cardsOf(state, hit.row).length;
        if (gone && !input.withCards)
          return fail(
            `“${hit.row.name}” has ${plural(gone, "card")}. Say delete it with its cards, or export it first.`,
            { cards: gone },
          );
        state.cards = state.cards.filter((c) => c.deckId !== hit.row.id);
        state.decks = state.decks.filter((d) => d !== hit.row);
        return {
          ok: true,
          id: hit.row.id,
          cards: gone,
          answer: `Deleted the deck “${hit.row.name}”${gone ? ` and its ${plural(gone, "card")}` : ""}.`,
        };
      },
      input,
      "delete_deck",
    );
  }

  return {
    decks,
    make_deck: makeDeck,
    add_card: addCard,
    make_from_text: makeFromText,
    due_today: dueToday,
    review,
    quiz,
    progress,
    import_csv: importCsv,
    export_csv: exportCsv,
    delete_card: deleteCard,
    delete_deck: deleteDeck,
  };
}

module.exports = { create, pairsIn };

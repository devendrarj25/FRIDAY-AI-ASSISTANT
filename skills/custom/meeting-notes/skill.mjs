// FRIDAY · skill: meeting-notes
// Sorts rough notes or a transcript into decisions, tasks with person and day, open questions and the rest, in English,
// Hinglish and Hindi. Every line stays in the words that were said; nothing is added. Sandbox, offline.

const B = "(?<![\\p{L}\\p{M}\\p{N}])";
const E = "(?![\\p{L}\\p{M}\\p{N}])";
const word = (source, flags = "iu") => new RegExp(`${B}(?:${source})${E}`, flags);
const DECISION = word(
  "decided|decision|agreed|approved|rejected|finali[sz]ed|we (?:will|are going to) go with|confirmed|tay (?:hua|kiya|ho gaya)|faisla|final kar(?:te|o) hain|final hai|manzoor|decide (?:kiya|hua)|तय (?:हुआ|किया)|फ़ैसला|फैसला|मंज़ूर|मंजूर",
);
const TASK = word(
  "will|shall|to ?do|action|follow[- ]?up|needs? to|has to|have to|must|please|assigned|responsible|owner|karega|karegi|karenge|karna hai|bhejega|bhejegi|dekhega|dekhegi|dega|degi|banayega|banayegi|करेगा|करेगी|करेंगे|करना है|भेजेगा|भेजेगी|देखेगा|देखेगी|देगा|देगी|बनाएगा|बनाएगी",
);
const QUESTION = /\?\s*$|？|^\s*(?:q:|question:|open:|sawal|सवाल)/iu;
const NOT_DONE = word("not decided|no decision|undecided|pending decision|abhi tay nahi|तय नहीं");
const VERB =
  "will|shall|to|needs? to|has to|must|is going to|owns|takes|handles|ko|ne|karega|karegi|bhejega|bhejegi|dekhega|dekhegi|dega|degi|banayega|banayegi";
const NO_NAME = new Set(
  "We I You They He She It This That The There Then Everyone Everybody Somebody Someone Nobody Team Client Next Action Follow Todo Decision Agreed Approved Please Also And But So If When Monday Tuesday Wednesday Thursday Friday Saturday Sunday Aaj Kal Hum Sab Meeting Budget Project Report Work".split(
    " ",
  ),
);
const DAY =
  "mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार";
const WHEN = new RegExp(
  `${B}((?:by|before|on|until|till|due)\\s+)?(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\\s+\\d{4})?|(?:next\\s+|this\\s+|agle\\s+)?(?:${DAY})|today|tonight|tomorrow|day after tomorrow|next (?:week|month)|end of (?:the )?(?:day|week|month)|eod|eow|aaj|kal|parso|agle hafte|आज|कल|परसों|अगले हफ़्ते|अगले हफ्ते)${E}(?:\\s*(?:tak|तक))?`,
  "iu",
);

function ownerOf(line, speaker) {
  const tagged =
    /@([\p{L}][\p{L}\p{M}\d_]{1,24})/u.exec(line)?.[1] ??
    /\((?:owner|by)?:?\s*([\p{Lu}][\p{L}\p{M}]{1,24})\)/u.exec(line)?.[1] ??
    /(?:owner|assigned to|responsible)\s*(?:is|:)?\s*([\p{Lu}][\p{L}\p{M}]{1,24})/u.exec(line)?.[1];
  if (tagged) return tagged;
  for (const hit of line.matchAll(
    new RegExp(
      `${B}(\\p{Lu}[\\p{Ll}\\p{M}]{1,24}(?:\\s+\\p{Lu}[\\p{Ll}\\p{M}]{1,24})?)\\s+(?:${VERB})${E}`,
      "gu",
    ),
  ))
    if (!NO_NAME.has(hit[1].split(" ")[0])) return hit[1];
  // "Meena kal tak drawing bhejegi": the verb stands at the end.
  const first = /^\s*(\p{Lu}[\p{Ll}\p{M}]{1,24})\s+.*(?:eg[ai]|enge)\b/u.exec(line)?.[1];
  if (first && !NO_NAME.has(first)) return first;
  const hindi =
    /^\s*([\p{Script=Devanagari}]{2,20})\s+.*(?:करेगा|करेगी|भेजेगा|भेजेगी|देखेगा|देखेगी|देगा|देगी|बनाएगा|बनाएगी)/u.exec(
      line,
    )?.[1];
  if (hindi && !/^(?:हम|यह|वह|सब|कल|आज|मैं)$/.test(hindi)) return hindi;
  // "Ravi: I will send it": the one who speaks takes it.
  return speaker && /\b(?:I|I'll|main|mai|मैं)\b/u.test(line) ? speaker : null;
}

function sentences(source) {
  const out = [];
  for (const raw of source.split(/\r?\n/)) {
    let line = raw
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      .replace(/^\s*\[?\(?\d{1,2}:\d{2}(?::\d{2})?\)?\]?\s*/, "")
      .trim();
    let speaker = null;
    const said = /^([\p{L}][\p{L}\p{M} .]{1,28}):\s+(.+)$/u.exec(line);
    if (
      said &&
      !/^(?:decision|decided|action|actions|todo|q|question|open|note|notes|date|time|agenda|present|attendees|subject|title|owner)$/i.test(
        said[1],
      )
    )
      [speaker, line] = [said[1].trim(), said[2]];
    for (const part of line.split(/(?<=[.!?।])\s+(?=[\p{Lu}\p{Script=Devanagari}\d])/u))
      if (part.trim().length > 2) out.push({ text: part.trim(), speaker });
  }
  return out;
}

export async function run(input = {}) {
  const prompt = String(input.prompt ?? "");
  // "Make notes of this meeting:" is the wish, not part of the meeting.
  const pasted =
    prompt.includes(":") &&
    /note|minutes|meeting|summar|mom\b|मीटिंग|बैठक|नोट/i.test(prompt.slice(0, prompt.indexOf(":")))
      ? prompt.slice(prompt.indexOf(":") + 1)
      : prompt.includes("\n") ||
          // Notes said in one breath: two sentences or more, at least one with a task or a decision in it.
          (prompt.split(/[.!?।]+\s*/u).filter((part) => part.trim().split(/\s+/).length > 2)
            .length > 1 &&
            (TASK.test(prompt) || DECISION.test(prompt)))
        ? prompt
        : "";
  const lines = sentences(String(input.text ?? pasted));
  if (!lines.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: "I need the notes or the transcript of the meeting: paste them or drop the file.",
    };
  const decisions = [];
  const actions = [];
  const questions = [];
  const notes = [];
  for (const { text, speaker } of lines) {
    if (QUESTION.test(text) || NOT_DONE.test(text))
      questions.push({ question: text, ...(speaker ? { by: speaker } : {}) });
    else if (DECISION.test(text)) decisions.push(text);
    else if (
      TASK.test(text) ||
      /^\p{Lu}[\p{Ll}\p{M}]+(?:\s+and\s+\p{Lu}[\p{Ll}\p{M}]+)?\s+to\s+\p{Ll}/u.test(text)
    ) {
      const due = WHEN.exec(text);
      actions.push({
        item: text.replace(/^(?:action|todo)\s*(?:item)?\s*:?\s*/i, ""),
        owner: ownerOf(text, speaker),
        due: due ? due[2] : null,
      });
    } else notes.push(speaker ? `${speaker}: ${text}` : text);
  }
  const title = String(input.title || "Meeting notes");
  const without = actions.filter((one) => !one.owner || !one.due);
  const list = (rows, empty) => (rows.length ? rows.join("\n") : empty);
  const cell = (value) => String(value ?? "open").replace(/\|/g, "/");
  const markdown = [
    `# ${title}`,
    "",
    "## Decisions",
    list(
      decisions.map((one) => `- ${one}`),
      "None recorded.",
    ),
    "",
    "## Tasks",
    actions.length
      ? [
          "| Task | Who | By when | Status |",
          "| --- | --- | --- | --- |",
          ...actions.map(
            (one) => `| ${cell(one.item)} | ${cell(one.owner)} | ${cell(one.due)} | open |`,
          ),
        ].join("\n")
      : "None recorded.",
    "",
    "## Open questions",
    list(
      questions.map((one) => `- ${one.question}${one.by ? ` (${one.by})` : ""}`),
      "None recorded.",
    ),
    "",
    "## Notes",
    list(
      notes.slice(0, 60).map((one) => `- ${one}`),
      "None.",
    ),
    "",
  ].join("\n");
  return {
    ok: true,
    answer: `${decisions.length} ${decisions.length === 1 ? "decision" : "decisions"}, ${actions.length} ${actions.length === 1 ? "task" : "tasks"}, ${questions.length} open ${questions.length === 1 ? "question" : "questions"} from ${lines.length} lines.${without.length ? ` ${without.length} of the tasks ${without.length === 1 ? "has" : "have"} no person or no day: settle that first.` : ""}`,
    title,
    counts: {
      lines: lines.length,
      decisions: decisions.length,
      actions: actions.length,
      questions: questions.length,
      tasksWithoutOwnerOrDay: without.length,
    },
    decisions,
    actions,
    questions: questions.map((one) => one.question),
    notes: notes.slice(0, 60),
    markdown,
  };
}

export default run;

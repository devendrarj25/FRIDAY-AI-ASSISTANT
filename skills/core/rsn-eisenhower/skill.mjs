// FRIDAY · skill: rsn-eisenhower · sorts tasks by urgent and important, from tags or plain words, and says what it guessed.
const URGENT =
  /\b(?:urgent|today|tonight|now|asap|immediately|overdue|deadline|due|eod|tomorrow|turant|aaj|kal tak|abhi|expires?|last date|before \d|by \d)\b|आज|तुरंत|अभी|आखिरी तारीख|अंतिम तिथि/i;
const IMPORTANT =
  /\b(?:important|client|customer|tax|gst|itr|salary|rent|emi|loan|health|doctor|medicine|family|exam|legal|contract|court|bank|insurance|payment|invoice|security|backup|goal|zaroori|zaruri|release|interview)\b|ज़रूरी|जरूरी|डॉक्टर|परीक्षा|बैंक|परिवार/i;
const SMALL =
  /\b(?:scroll|browse|reels?|reels dekh\w*|netflix|game|gossip|sort old|someday|maybe|kabhi|wallpaper|unsubscribe)\b|कभी/i;
const BOXES = {
  do: "Do now",
  plan: "Give it a day",
  hand: "Hand over or do quickly",
  drop: "Drop, or much later",
};

export async function run(input = {}) {
  const said = String(input.prompt ?? "");
  const body = Array.isArray(input.tasks)
    ? input.tasks.map(String)
    : String(
        input.text ??
          /^[^\n]*?(?::\s|\n)\s*([\s\S]+)$/.exec(said)?.[1] ??
          (said.split(",").length > 2 ? said : ""),
      ).split(/\r?\n|;|,(?!\d)/);
  const lines = body
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((line) => /[\p{L}]{2}/u.test(line));
  if (!lines.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: "Which tasks? One a line, or with commas between them.",
    };
  const rows = lines.map((line) => {
    // Own tags win: (U), (I), (UI), "not urgent", "!".
    const tag = /[([]\s*(u\s*[,/+]?\s*i|i\s*[,/+]?\s*u|u|i|-)\s*[)\]]/i.exec(line);
    const task = line
      .replace(tag?.[0] ?? "\u0000", "")
      .replace(/\s{2,}/g, " ")
      .trim();
    const urgent = tag
      ? /u/i.test(tag[1])
      : !/not urgent|no hurry|jaldi nahi/i.test(line) && URGENT.test(line);
    const important = tag
      ? /i/i.test(tag[1])
      : !/not important|zaroori nahi/i.test(line) && IMPORTANT.test(line);
    const sure = Boolean(tag) || urgent || important || SMALL.test(line);
    const box =
      urgent && important ? "do" : important ? "plan" : urgent ? "hand" : sure ? "drop" : null;
    return { task, box, sure: Boolean(tag) };
  });
  const boxes = Object.fromEntries(
    Object.keys(BOXES).map((name) => [
      name,
      rows.filter((row) => row.box === name).map((row) => row.task),
    ]),
  );
  const open = rows.filter((row) => !row.box).map((row) => row.task);
  const guessed = rows.some((row) => row.box && !row.sure);
  return {
    ok: true,
    answer: `${Object.entries(BOXES)
      .filter(([name]) => boxes[name].length)
      .map(([name, title]) => `${title}: ${boxes[name].join(", ")}`)
      .join(
        ". ",
      )}${rows.length > open.length ? ". " : ""}${open.length ? `I cannot tell for ${open.join(", ")}: does it have a day, and what happens if it is not done? ` : ""}${guessed ? "Read from your words; put (U), (I) or (UI) behind a task to decide yourself." : ""}`.trim(),
    ...boxes,
    unsorted: open,
  };
}

export default run;

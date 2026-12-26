// FRIDAY · finds clauses in a contract, policy or agreement and quotes them with their page and line. It judges nothing
// that is not written there. The same file stands in each skill that reads papers; core/__tests__/skills-builtin.test.ts
// keeps the copies equal.

/** The paper as sentences with their place. Pages end with a form feed, or "Page 3" / "--- page 3 ---" on its own line. */
export function sentences(text) {
  const out = [];
  let page = 1;
  let marked = false;
  let line = 0;
  let buffer = "";
  let start = 1;
  const flush = () => {
    const whole = buffer.replace(/\s+/g, " ").trim();
    for (const part of whole.split(
      /(?<=[.;!?।])(?<!\b(?:[Rr]s|[Nn]os?|M[rs]|Mrs|[DSJ]r|[Ss]ec|[Cc]l|[Aa]rt|[Ll]td|[Pp]vt|viz)\.)\s+(?=[\p{Lu}\p{Lo}\d("])/u,
    ))
      if (part.trim().length > 3)
        out.push({ text: part.trim(), page: marked ? page : null, line: start });
    buffer = "";
  };
  for (const raw of String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\f/g, "\n\f\n")
    .split("\n")) {
    line += 1;
    if (raw === "\f") {
      flush();
      page += 1;
      marked = true;
      line -= 2;
      continue;
    }
    const mark =
      /^\s*(?:[-=–—[]*\s*)?page\s*(?:no\.?\s*)?(\d{1,4})(?:\s*(?:of|\/)\s*\d+)?\s*[-=–—\]:]*\s*$/i.exec(
        raw,
      );
    if (mark) {
      flush();
      page = Number(mark[1]);
      marked = true;
      continue;
    }
    // A blank line, or a line that starts a numbered clause, ends the one before.
    if (!raw.trim() || /^\s*(?:\(?\d{1,3}(?:\.\d+)*[.)]\s|[•*-]\s|\(?[a-z]\)\s)/i.test(raw))
      flush();
    if (!buffer) start = line;
    buffer += ` ${raw}`;
  }
  flush();
  return out;
}

const short = (text) => (text.length > 260 ? `${text.slice(0, 257).trimEnd()}...` : text);

/** The first sentences that speak of a point: `[{ quote, page, line }]`. */
export function quotes(list, pattern, max = 2) {
  return list
    .filter((one) => pattern.test(one.text))
    .slice(0, max)
    .map((one) => ({
      quote: short(one.text),
      ...(one.page === null ? { line: one.line } : { page: one.page }),
    }));
}

/** Each point of a checklist as found (with its quotes) or missing. */
export function check(list, points) {
  return points.map((point) => {
    const found = quotes(list, point.find);
    const red =
      point.red && found.length
        ? list.find((one) => point.find.test(one.text) && point.red.test(one.text))
        : null;
    return {
      point: point.name,
      state: !found.length ? (point.need ? "missing" : "not said") : red ? "red" : "look",
      ...(found.length ? { quotes: red ? quotes([red], /./) : found } : {}),
      say: red ? point.redSay : found.length ? point.say : point.missing,
    };
  });
}

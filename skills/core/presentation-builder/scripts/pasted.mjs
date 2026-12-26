// FRIDAY · the part of a request that is material: what stands under it, or after a colon.
// The same file stands in each skill that reads pasted text; core/__tests__/skills-methods.test.ts keeps the copies equal.

/** The pasted text of a request, or "" when it is only a request. */
export function pasted(prompt) {
  const text = String(prompt ?? "").replace(/\r\n?/g, "\n");
  const under = /^[^\n]*\n+([\s\S]*\S)/.exec(text)?.[1] || "";
  if (under) {
    // "score this answer: Federalism ..." with more lines under it: the first line holds material too.
    const first = /^[^\n]*?[:：][^\S\n]+(\S[^\n]{20,})/.exec(text)?.[1];
    return first ? `${first}\n${under}` : under;
  }
  const after = /^[^\n]*?[:：]\s+(\S.*)$/s.exec(text)?.[1] || "";
  return after.trim().split(/\s+/).length >= 3 ? after.trim() : "";
}

export const linesOf = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/** The pasted table of a request: the longest run of lines that share a delimiter. */
export function tableIn(prompt) {
  const lines = String(prompt ?? "").split(/\r?\n/);
  let best = [];
  for (const mark of ["\t", ",", ";", "|"]) {
    let run = [];
    for (const line of [...lines, ""]) {
      if (line.includes(mark)) run.push(line);
      else {
        if (run.length > best.length) best = run;
        run = [];
      }
    }
  }
  return best.length >= 2 ? best.join("\n") : "";
}

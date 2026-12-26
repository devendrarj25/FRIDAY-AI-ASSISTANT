// FRIDAY · skill: rsn-weighted-score · adds up options against what matters, and says what would turn the result.
const tidy = (value) => Math.round(value * 100) / 100;
const cell = (value) => String(value ?? "–").replace(/\|/g, "\\|");

/** "Pune: pay 8, growth 9, home 3" or the older "Pune, pay, 5, 8" (option, criterion, weight, score). */
function read(text) {
  const weights = {};
  const scores = new Map();
  const put = (option, criterion, score) => {
    if (!scores.has(option)) scores.set(option, {});
    scores.get(option)[criterion] = score;
  };
  for (const raw of text.split(/\r?\n|;/)) {
    const line = raw.replace(/^\s*[-*•]\s*/, "").trim();
    if (!line) continue;
    const old = line.split(",").map((part) => part.trim());
    if (
      old.length === 4 &&
      old[2] !== "" &&
      old[3] !== "" &&
      Number.isFinite(+old[2]) &&
      Number.isFinite(+old[3])
    ) {
      weights[old[1].toLowerCase()] = +old[2];
      put(old[0], old[1].toLowerCase(), +old[3]);
      continue;
    }
    const match = /^([^:]{1,60}):\s*(.+)$/.exec(line);
    if (!match) continue;
    const pairs = [
      ...match[2].matchAll(
        /([\p{L}\p{M}][\p{L}\p{M}\s/-]*?)\s*[:=]?\s*(\d+(?:\.\d+)?)(?:\s*\/\s*10)?\s*(?=,|$|\|)/gu,
      ),
    ];
    const target = /^(?:weights?|importance|what matters|zaroori|वज़न|महत्व)/iu.test(match[1])
      ? null
      : match[1].trim();
    for (const [, name, value] of pairs)
      if (target) put(target, name.trim().toLowerCase(), +value);
      else weights[name.trim().toLowerCase()] = +value;
  }
  return { weights, scores };
}
/** Lines that begin with + or -, or stand under "pros" and "cons". */
function prosAndCons(text) {
  let side = null;
  const out = { pros: [], cons: [], open: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const head =
      /^(pros?|for|fayde|फ़?ायदे|cons?|against|nuksan|नुक़?सान)(?!\s*(?:and|aur|or|&|और))\s*:?\s*(.*)$/iu.exec(
        line,
      );
    if (/^(?:pros?|for|fayde)\s*(?:and|aur|&)/i.test(line)) continue;
    if (head) {
      side = /^(?:pro|for|fay|फ)/i.test(head[1]) ? "pros" : "cons";
      if (head[2])
        out[side].push(
          ...head[2]
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        );
      continue;
    }
    const sign = /^([+\-–?])\s*(.+)$/.exec(line);
    if (sign) out[sign[1] === "+" ? "pros" : sign[1] === "?" ? "open" : "cons"].push(sign[2]);
    else if (side) out[side].push(line.replace(/^[•*]\s*/, ""));
  }
  return out;
}

export async function run(input = {}) {
  const text = String(input.text ?? input.prompt ?? "");
  const lists = prosAndCons(text);
  if (!input.scores && lists.pros.length && lists.cons.length) {
    const weight = (line) => Number(/\((\d+)\)\s*$/.exec(line)?.[1] ?? 1);
    const sum = (list) => list.reduce((all, line) => all + weight(line), 0);
    const [plus, minus] = [sum(lists.pros), sum(lists.cons)];
    const weighed = [...lists.pros, ...lists.cons].some((line) => /\(\d+\)\s*$/.test(line));
    const rows = Array.from(
      { length: Math.max(lists.pros.length, lists.cons.length) },
      (_, at) => `| ${cell(lists.pros[at] ?? "")} | ${cell(lists.cons[at] ?? "")} |`,
    );
    return {
      ok: true,
      answer: weighed
        ? `For ${plus}, against ${minus}: by your weights it leans ${plus === minus ? "to neither side" : plus > minus ? "to yes" : "to no"}.${lists.open.length ? ` Still open: ${lists.open.join("; ")}.` : ""}`
        : `${lists.pros.length} for, ${lists.cons.length} against. The number of lines decides nothing: put a weight from 1 to 5 in brackets behind each one and I add it up.${lists.open.length ? ` Still open: ${lists.open.join("; ")}.` : ""}`,
      ...lists,
      markdown: ["| For | Against |", "| --- | --- |", ...rows].join("\n"),
    };
  }
  const { weights, scores } = input.scores
    ? { weights: { ...(input.weights ?? {}) }, scores: new Map(Object.entries(input.scores)) }
    : read(text);
  if (scores.size < 2)
    return {
      ok: false,
      needsInput: ["text"],
      error:
        "I need at least two options with scores from 1 to 10, one option a line, like “Pune: pay 8, growth 9, home 3”, and what matters: “weights: pay 5, growth 4, home 3”.",
    };
  const criteria = [...new Set([...scores.values()].flatMap((row) => Object.keys(row)))];
  const holes = [...scores].flatMap(([option, row]) =>
    criteria.filter((name) => !Number.isFinite(row[name])).map((name) => `${name} of ${option}`),
  );
  if (holes.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: `A score is missing: ${holes.slice(0, 5).join(", ")}.`,
    };
  const outside = [...scores].flatMap(([option, row]) =>
    criteria
      .filter((name) => row[name] < 0 || row[name] > 10)
      .map((name) => `${name} of ${option} is ${row[name]}`),
  );
  if (outside.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: `Scores go from 1 to 10: ${outside.slice(0, 5).join(", ")}.`,
    };
  const guessed = criteria.filter((name) => !(weights[name] >= 0));
  for (const name of guessed) weights[name] = 1;
  const totalOf = (row, own = weights) =>
    criteria.reduce((sum, name) => sum + row[name] * own[name], 0);
  const best = criteria.reduce((sum, name) => sum + 10 * weights[name], 0);
  const ranked = [...scores]
    .map(([option, row]) => ({
      option,
      total: tidy(totalOf(row)),
      percent: best ? Math.round((totalOf(row) / best) * 100) : null,
      scores: row,
    }))
    .sort((a, b) => b.total - a.total);
  // How much would one weight have to change until the second option wins?
  const [first, second] = ranked;
  const turns = criteria.flatMap((name) => {
    const gain = second.scores[name] - first.scores[name];
    if (!gain) return [];
    const at = weights[name] + (first.total - second.total) / gain;
    return at >= 0 && Math.abs(at - weights[name]) <= Math.max(2, weights[name])
      ? [{ criterion: name, from: weights[name], to: tidy(at) }]
      : [];
  });
  const tie = first.total === second.total;
  return {
    ok: true,
    answer: `${
      tie
        ? `${first.option} and ${second.option} are level at ${first.total}`
        : `${first.option} is ahead with ${first.total}, then ${ranked
            .slice(1)
            .map((one) => `${one.option} ${one.total}`)
            .join(", ")}`
    }.${guessed.length === criteria.length ? " Everything counts the same, because no weights were given." : guessed.length ? ` No weight was given for ${guessed.join(", ")}: counted as 1.` : ""}${!tie && turns.length ? ` It turns if ${turns.map((one) => `${one.criterion} weighs ${one.to} and not ${one.from}`).join(", or ")}.` : !tie ? " No single weight changes who wins easily." : ""} The scores are yours; the sum is only as good as they are.`,
    ranked: ranked.map(({ option, total, percent }) => ({ option, total, percent })),
    weights: Object.fromEntries(criteria.map((name) => [name, weights[name]])),
    turns,
    markdown: [
      `| | Weight | ${ranked.map((one) => cell(one.option)).join(" | ")} |`,
      `| --- | --- | ${ranked.map(() => "---").join(" | ")} |`,
      ...criteria.map(
        (name) =>
          `| ${cell(name)} | ${weights[name]} | ${ranked.map((one) => one.scores[name]).join(" | ")} |`,
      ),
      `| **Total** | | ${ranked.map((one) => `**${one.total}**`).join(" | ")} |`,
    ].join("\n"),
  };
}

export default run;

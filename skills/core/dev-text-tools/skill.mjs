// FRIDAY · skill: dev-text-tools
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// Test regular expressions and compare two texts. Regular expression testing and text comparison.
// It holds 2 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** Text tools take the words as they are: nothing the owner pasted is changed. */
const heard = (text) => text;

const PARTS = [
  {
    id: "dev-regex-test",
    lead: /(?:test|check|match|run).*(?:regex|regular expression|pattern)|regex .*test/,
    gate: /regex|regular expression|pattern|match/,
    run: (() => {
      // FRIDAY · skill: dev-regex-test
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Actually runs a regular expression against sample text and lists every match, group and position.

      const FLAGS = /^[dgimsuvy]*$/;

      async function run(input = {}) {
        let pattern = input?.pattern ?? input?.regex;
        let flags = String(input?.flags ?? "");
        let sample = input?.sample ?? input?.input;
        const prompt = String(input?.prompt ?? "");
        if (pattern === undefined && prompt) {
          // "/\d+/g on 'abc 123'" or "regex \d+ test on abc 123"
          const slash = prompt.match(/\/((?:\\.|[^/\\\n])+)\/([dgimsuvy]*)/);
          if (slash) {
            pattern = slash[1];
            flags = flags || slash[2];
            sample =
              sample ??
              prompt
                .slice(slash.index + slash[0].length)
                .replace(/^\s*(?:on|against|in|for|with)\s+/i, "")
                .replace(/^["'`]|["'`]$/g, "");
          }
        }
        if (pattern === undefined || pattern === "")
          return {
            ok: false,
            error:
              "Give a pattern (and sample text), for example /(\\d+)-(\\d+)/g on 10-20 and 30-40.",
          };
        if (sample === undefined)
          return { ok: false, error: "Give the sample text to test the pattern against." };
        if (!FLAGS.test(flags))
          return { ok: false, error: `Unknown flag in "${flags}". Allowed: d g i m s u v y.` };
        sample = String(sample);
        if (sample.length > 200000)
          return { ok: false, error: "Sample text is too long (limit 200000 characters)." };
        let re;
        try {
          re = new RegExp(String(pattern), flags.includes("g") ? flags : `${flags}g`);
        } catch (error) {
          return { ok: false, error: `Invalid pattern: ${error.message}` };
        }
        const matches = [];
        const started = Date.now();
        let m;
        while ((m = re.exec(sample)) !== null) {
          matches.push({
            match: m[0],
            index: m.index,
            end: m.index + m[0].length,
            groups: m.slice(1),
            named: m.groups ? { ...m.groups } : undefined,
          });
          if (m[0] === "") re.lastIndex += 1;
          if (matches.length >= 500) break;
          if (Date.now() - started > 1500)
            return {
              ok: false,
              error: "The pattern took too long on this text (possible catastrophic backtracking).",
              matchesSoFar: matches.length,
            };
        }
        const global = flags.includes("g");
        const shown = global ? matches : matches.slice(0, 1);
        return {
          ok: true,
          pattern: String(pattern),
          flags: flags || "(none)",
          matched: shown.length > 0,
          count: shown.length,
          answer: shown.length
            ? `${shown.length} match(es): ${shown
                .slice(0, 5)
                .map((x) => JSON.stringify(x.match))
                .join(", ")}`
            : "No match.",
          matches: shown,
          note: global ? undefined : "No g flag: only the first match is shown, as in JavaScript.",
          engine:
            "JavaScript (ECMAScript) regular expressions; other languages differ in lookbehind, named groups and flags.",
        };
      }

      return run;
    })(),
  },
  {
    id: "dev-text-diff",
    lead: /\bdiff\b|difference between (?:these |the )?(?:two )?texts?|compare (?:these |the )?(?:two )?texts?/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: dev-text-diff
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Line-by-line comparison of two texts: what was added, removed or kept, as a unified-style diff.

      function lcs(a, b) {
        const n = a.length;
        const m = b.length;
        const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
        for (let i = n - 1; i >= 0; i -= 1) {
          for (let j = m - 1; j >= 0; j -= 1) {
            table[i][j] =
              a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
          }
        }
        return table;
      }

      async function run(input = {}) {
        let before = input?.before ?? input?.a ?? input?.old;
        let after = input?.after ?? input?.b ?? input?.new;
        if (before === undefined || after === undefined) {
          const parts = String(input?.text ?? input?.prompt ?? "").split(
            /^\s*(?:-{3,}|={3,}|\+{3,})\s*$/m,
          );
          if (parts.length === 2)
            [before, after] = parts.map((part) => part.replace(/^\r?\n|\r?\n$/g, ""));
        }
        if (before === undefined || after === undefined) {
          return {
            ok: false,
            error:
              "Give two texts as before and after, or one text with a line of --- between them.",
          };
        }
        const ignoreSpace = Boolean(input?.ignoreWhitespace);
        const norm = (s) => (ignoreSpace ? s.replace(/\s+/g, " ").trim() : s);
        const a = String(before).replace(/\r\n/g, "\n").split("\n");
        const b = String(after).replace(/\r\n/g, "\n").split("\n");
        if (a.length * b.length > 4_000_000)
          return {
            ok: false,
            error: "The texts are too long for a line diff here (over about 2000 lines each).",
          };
        const table = lcs(a.map(norm), b.map(norm));
        const ops = [];
        let i = 0;
        let j = 0;
        while (i < a.length && j < b.length) {
          if (norm(a[i]) === norm(b[j])) {
            ops.push([" ", b[j], i + 1, j + 1]);
            i += 1;
            j += 1;
          } else if (table[i + 1][j] >= table[i][j + 1]) {
            ops.push(["-", a[i], i + 1, null]);
            i += 1;
          } else {
            ops.push(["+", b[j], null, j + 1]);
            j += 1;
          }
        }
        while (i < a.length) ops.push(["-", a[i], (i += 1), null]);
        while (j < b.length) ops.push(["+", b[j], null, (j += 1)]);
        const added = ops.filter((o) => o[0] === "+").length;
        const removed = ops.filter((o) => o[0] === "-").length;
        const same = ops.length - added - removed;
        const context = Math.max(0, Number(input?.context ?? 2));
        const keep = new Set();
        ops.forEach((o, k) => {
          if (o[0] !== " ") for (let d = -context; d <= context; d += 1) keep.add(k + d);
        });
        const lines = [];
        let skipped = false;
        ops.forEach((o, k) => {
          if (!keep.has(k)) {
            skipped = true;
            return;
          }
          if (skipped && lines.length) lines.push("…");
          skipped = false;
          lines.push(`${o[0]} ${o[1]}`);
        });
        return {
          ok: true,
          identical: added === 0 && removed === 0,
          added,
          removed,
          unchanged: same,
          similarity: ops.length ? Math.round((same / Math.max(a.length, b.length)) * 100) : 100,
          answer:
            added === 0 && removed === 0
              ? "The two texts are identical."
              : `${added} line(s) added, ${removed} removed, ${same} unchanged.`,
          diff: lines.join("\n"),
          note: ignoreSpace ? "Whitespace differences were ignored." : undefined,
        };
      }

      return run;
    })(),
  },
  {
    id: "code-regex-explain",
    only: true,
    lead: /(?:explain|samjha\w*|meaning of|what does|kya karta|समझा\S*).*(?:regex|regular expression)|(?:regex|regular expression).*(?:explain|samjha\w*|mean|matlab|समझा\S*)/,
    async run(input) {
      const said = String(input.prompt ?? "");
      const pattern = String(
        input.pattern ??
          input.text ??
          /\/((?:\\.|[^/\n])+)\/[a-z]*/.exec(said)?.[1] ??
          /[`"“]([^`"”]+)[`"”]/.exec(said)?.[1] ??
          /:\s*(\S.*)$/.exec(said)?.[1] ??
          "",
      );
      if (!pattern)
        return {
          ok: false,
          needsInput: ["pattern"],
          error: "Which pattern? Put it between slashes, like /^\\d{6}$/.",
        };
      let tester;
      try {
        tester = new RegExp(pattern, String(input.flags ?? ""));
      } catch (error) {
        return { ok: false, error: `This is no valid pattern: ${String(error.message)}` };
      }
      const CLASS = {
        d: "a digit",
        D: "anything but a digit",
        w: "a letter, digit or _",
        W: "anything but a letter, digit or _",
        s: "a space or line end",
        S: "anything but a space",
        b: "the edge of a word",
        B: "no edge of a word",
        n: "a new line",
        t: "a tab",
        r: "a carriage return",
      };
      const times = (mark) => {
        const lazy = mark.length > 1 && mark.endsWith("?") ? ", as few as possible" : "";
        const core = lazy ? mark.slice(0, -1) : mark;
        const range = /^\{(\d+)(,)?(\d*)\}$/.exec(core);
        const words = range
          ? range[3]
            ? `${range[1]} to ${range[3]} times`
            : range[2]
              ? `${range[1]} times or more`
              : `exactly ${range[1]} time${range[1] === "1" ? "" : "s"}`
          : {
              "*": "any number of times, also none",
              "+": "once or more",
              "?": "once or not at all",
            }[core];
        return words + lazy;
      };
      const reader =
        /\\u\{?[0-9a-f]+\}?|\\k<\w+>|\\.|\[\^?\]?(?:\\.|[^\]])*\]|\(\?(?:[:=!]|<[=!]|<\w+>)|(?:[*+?]|\{\d+,?\d*\})\??|[\s\S]/giy;
      const steps = [];
      for (const [token] of pattern.matchAll(new RegExp(reader.source, "gi"))) {
        const last = steps.at(-1);
        if (/^(?:[*+?]|\{\d+,?\d*\})\??$/.test(token) && last) last.repeat = times(token);
        else if (/^\[/.test(token))
          steps.push({
            token,
            means: `${token[1] === "^" ? "any sign except" : "one of"} ${token.slice(token[1] === "^" ? 2 : 1, -1)}`,
          });
        else if (/^\\[1-9]$/.test(token))
          steps.push({ token, means: `the same text as group ${token[1]}` });
        else if (/^\\[a-z]$/i.test(token) && CLASS[token[1]])
          steps.push({ token, means: CLASS[token[1]] });
        else if (token === "^") steps.push({ token, means: "the start" });
        else if (token === "$") steps.push({ token, means: "the end" });
        else if (token === ".") steps.push({ token, means: "any sign but a new line" });
        else if (token === "|") steps.push({ token, means: "or" });
        else if (token === "(") steps.push({ token, means: "a group that is kept, begins" });
        else if (token === ")") steps.push({ token, means: "the group ends" });
        else if (token === "(?:") steps.push({ token, means: "a group begins" });
        else if (token === "(?=") steps.push({ token, means: "only if this follows" });
        else if (token === "(?!") steps.push({ token, means: "only if this does not follow" });
        else if (token === "(?<=") steps.push({ token, means: "only if this stands before" });
        else if (token === "(?<!")
          steps.push({ token, means: "only if this does not stand before" });
        else if (/^\(\?</.test(token))
          steps.push({ token, means: `the group “${token.slice(3, -1)}” begins` });
        else {
          const sign = token.replace(/^\\/, "");
          if (last?.literal && !last.repeat) {
            last.token += token;
            last.literal += sign;
            last.means = `the text “${last.literal}”`;
          } else steps.push({ token, literal: sign, means: `the text “${sign}”` });
        }
      }
      const sample = input.sample != null ? String(input.sample) : null;
      const found = sample === null ? null : (tester.exec(sample)?.[0] ?? null);
      const said_ = steps.map(({ means, repeat }) => `${means}${repeat ? ` (${repeat})` : ""}`);
      return {
        ok: true,
        answer: `/${pattern}/ reads: ${said_.join(", then ")}.${sample === null ? "" : found === null ? " It finds nothing in the sample." : ` In the sample it finds “${found}”.`}`,
        steps: steps.map(({ token, means, repeat }) => ({
          token,
          means,
          ...(repeat ? { repeat } : {}),
        })),
        ...(sample === null ? {} : { matched: found !== null, found }),
      };
    },
  },
];

/** How the same things are said in Hindi and Hinglish, in the words the tools below read. */
const SPOKEN = [
  [/रेजेक्स|रेगेक्स/gi, "regex"],
  [/टेस्ट/gi, "test"],
  [/टेक्स्ट/gi, "text"],
  [/डिफ|अंतर|फर्क/gi, "diff"],
  [/समझाओ/gi, "samjhao"],
];
/** Only the request itself: nothing that is pasted under it or behind a colon is changed. */
function inOneTongue(text) {
  const at = text.search(/\n|：|(?<!https?|\b[a-z]):(?!\d\d(?!\d))/i);
  const ask = (at < 0 ? text : text.slice(0, at)).normalize("NFC");
  const known = SPOKEN.reduce((line, [from, to]) => line.replace(from, to), ask);
  return at < 0 ? known : known + text.slice(at);
}

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "dev-text-diff": ["before"],
  "dev-regex-test": ["pattern"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** The tools that only make sense on something pasted, and what shows that a request carries it. */
const PASTED_ONLY = new Set(["dev-text-diff"]);
const HOLDS_DATA = /[\n"“”`{}<=@]|[:：]\s*\S|https?:|\d{4,}/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "Test regular expressions and compare two texts: that is what this skill does. Say it like: explain this regex.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(inOneTongue(said)) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  // "Count the words" above a pasted text is the request, no part of the text.
  const [ask, ...lines] = said.split(/\r?\n/);
  const asked =
    !wanted &&
    !/^\s*#|[=<>{}]|[:：]\s*\S/.test(ask) &&
    PARTS.some((p) => (p.lead ?? p.gate)?.test(prompt.split(/\r?\n/)[0]));
  const under = asked && input.text == null ? lines.join("\n").trim() : "";
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    // "Any secrets in this text" with no text would be told "none found": what was not given is asked for.
    if (!wanted && !structured && !input.text && PASTED_ONLY.has(p.id) && !HOLDS_DATA.test(said)) {
      if (p === named)
        return {
          ok: false,
          part: p.id,
          error: "Nothing was pasted to work on.",
          ...(ASKS_ABOUT.test(prompt) ? {} : { needsInput: NEEDS[p.id] ?? ["text"] }),
        };
      misses.push({ part: p.id, result: { error: "Paste the text to work on." } });
      continue;
    }
    let r;
    try {
      r = await p.run(under && PASTED_ONLY.has(p.id) ? { ...input, text: under } : input);
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;

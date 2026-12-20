// FRIDAY · tools/data/regex-lab · explain a pattern in plain English
//
// An own tokenizer for JavaScript regular expressions. It walks the pattern once (linear, no backtracking) and
// gives one step per token: anchors, classes, groups, look-arounds, back-references, alternation and quantifiers.

const ESCAPES = {
  d: "a digit (0-9)",
  D: "any character that is not a digit",
  w: "a word character (letter, digit or _)",
  W: "any character that is not a word character",
  s: "a whitespace character",
  S: "any character that is not whitespace",
  b: "a word boundary",
  B: "a position that is not a word boundary",
  n: "a new line",
  r: "a carriage return",
  t: "a tab",
  v: "a vertical tab",
  f: "a form feed",
  0: "the NUL character",
};

const GROUP_OPENERS = [
  ["(?<=", "look-behind: the text before here must match"],
  ["(?<!", "negative look-behind: the text before here must NOT match"],
  ["(?=", "look-ahead: the text after here must match"],
  ["(?!", "negative look-ahead: the text after here must NOT match"],
  ["(?:", "a group that does not capture"],
];

function quantifier(pattern, at) {
  const rest = pattern.slice(at);
  let m = /^(\*|\+|\?)(\?)?/.exec(rest);
  if (m) {
    const what = {
      "*": "zero or more times",
      "+": "one or more times",
      "?": "optionally (zero or one time)",
    }[m[1]];
    return { length: m[0].length, text: `${what}${m[2] ? ", as few as possible (lazy)" : ""}` };
  }
  m = /^\{(\d+)(,(\d*))?\}(\?)?/.exec(rest);
  if (m) {
    const lo = Number(m[1]);
    let text;
    if (!m[2]) text = `exactly ${lo} time${lo === 1 ? "" : "s"}`;
    else if (m[3] === "") text = `${lo} or more times`;
    else text = `between ${lo} and ${Number(m[3])} times`;
    return { length: m[0].length, text: `${text}${m[4] ? ", as few as possible (lazy)" : ""}` };
  }
  return null;
}

function escapeAt(pattern, at, inClass) {
  const next = pattern[at + 1];
  if (next === undefined) return { length: 1, text: "a trailing backslash (invalid)" };
  if (!inClass && /[1-9]/.test(next)) {
    const m = /^\d+/.exec(pattern.slice(at + 1));
    return { length: 1 + m[0].length, text: `the same text that group ${m[0]} matched` };
  }
  if (!inClass && next === "k") {
    const m = /^k<([^>]+)>/.exec(pattern.slice(at + 1));
    if (m)
      return { length: 1 + m[0].length, text: `the same text that the group "${m[1]}" matched` };
  }
  if (next === "p" || next === "P") {
    const m = /^[pP]\{([^}]+)\}/.exec(pattern.slice(at + 1));
    if (m)
      return {
        length: 1 + m[0].length,
        text: `${next === "P" ? "a character NOT in" : "a character in"} the Unicode set ${m[1]}`,
      };
  }
  if (next === "u") {
    const m = /^u(\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/.exec(pattern.slice(at + 1));
    if (m)
      return {
        length: 1 + m[0].length,
        text: `the character U+${m[1].replace(/[{}]/g, "").toUpperCase()}`,
      };
  }
  if (next === "x") {
    const m = /^x([0-9a-fA-F]{2})/.exec(pattern.slice(at + 1));
    if (m) return { length: 3 + 1, text: `the character 0x${m[1].toUpperCase()}` };
  }
  if (next === "c") {
    const m = /^c([A-Za-z])/.exec(pattern.slice(at + 1));
    if (m) return { length: 3, text: `the control character Ctrl+${m[1].toUpperCase()}` };
  }
  if (inClass && next === "b") return { length: 2, text: "a backspace" };
  if (Object.prototype.hasOwnProperty.call(ESCAPES, next))
    return { length: 2, text: ESCAPES[next] };
  return { length: 2, text: `the character "${next}" itself` };
}

function charClass(pattern, at) {
  let i = at + 1;
  const negated = pattern[i] === "^";
  if (negated) i += 1;
  const parts = [];
  let first = true;
  while (i < pattern.length && (pattern[i] !== "]" || first)) {
    first = false;
    let piece;
    let len;
    if (pattern[i] === "\\") {
      const esc = escapeAt(pattern, i, true);
      piece = esc.text;
      len = esc.length;
    } else {
      piece = `"${pattern[i]}"`;
      len = 1;
    }
    if (pattern[i + len] === "-" && pattern[i + len + 1] && pattern[i + len + 1] !== "]") {
      const end = pattern[i + len + 1] === "\\" ? escapeAt(pattern, i + len + 1, true) : null;
      const endText = end ? end.text : `"${pattern[i + len + 1]}"`;
      parts.push(`${piece} to ${endText}`);
      i += len + 1 + (end ? end.length : 1);
    } else {
      parts.push(piece);
      i += len;
    }
  }
  if (pattern[i] !== "]")
    return { length: pattern.length - at, text: "an unclosed character set (invalid)" };
  return {
    length: i - at + 1,
    text: `${negated ? "one character that is NOT any of" : "one character from"}: ${parts.join(", ") || "(nothing)"}`,
  };
}

/** Steps in order, each { depth, token, text }; quantifiers attach to the step they follow. */
function explain(pattern) {
  const source = String(pattern ?? "");
  const steps = [];
  let depth = 0;
  let groupNumber = 0;
  let i = 0;
  const push = (token, text) => steps.push({ depth, token, text });
  while (i < source.length) {
    const ch = source[i];
    let len = 1;
    if (ch === "\\") {
      const esc = escapeAt(source, i, false);
      len = esc.length;
      push(source.slice(i, i + len), `Match ${esc.text}`);
    } else if (ch === "[") {
      const cls = charClass(source, i);
      len = cls.length;
      push(source.slice(i, i + len), `Match ${cls.text}`);
    } else if (ch === "(") {
      const opener = GROUP_OPENERS.find(([prefix]) => source.startsWith(prefix, i));
      const named = /^\(\?<([A-Za-z_$][\w$]*)>/.exec(source.slice(i));
      if (named) {
        groupNumber += 1;
        len = named[0].length;
        push(named[0], `Start capture group ${groupNumber}, named "${named[1]}"`);
      } else if (opener) {
        len = opener[0].length;
        push(opener[0], `Start ${opener[1]}`);
      } else {
        groupNumber += 1;
        push("(", `Start capture group ${groupNumber}`);
      }
      depth += 1;
      i += len;
      continue;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      push(")", "End the group");
    } else if (ch === "|") {
      push("|", "OR: try the alternative that follows");
    } else if (ch === "^") {
      push("^", "Anchor at the start of the text (or line, with the m flag)");
    } else if (ch === "$") {
      push("$", "Anchor at the end of the text (or line, with the m flag)");
    } else if (ch === ".") {
      push(".", "Match any character except a new line (any at all, with the s flag)");
    } else {
      const q = quantifier(source, i);
      if (q && steps.length) {
        const last = steps[steps.length - 1];
        last.token += source.slice(i, i + q.length);
        last.text += `, ${q.text}`;
        i += q.length;
        continue;
      }
      push(ch, `Match the character "${ch}"`);
    }
    i += len;
    // A quantifier right after a token (or a closing group) belongs to it.
    const q = quantifier(source, i);
    if (q && steps.length) {
      const last = steps[steps.length - 1];
      last.token += source.slice(i, i + q.length);
      last.text += `, ${q.text}`;
      i += q.length;
    }
  }
  let valid = true;
  let error = null;
  try {
    new RegExp(source, "u");
  } catch (unicodeError) {
    try {
      new RegExp(source);
    } catch (plainError) {
      valid = false;
      error = String(plainError.message || plainError);
    }
    void unicodeError;
  }
  return { valid, error, groups: groupNumber, steps };
}

module.exports = { explain };

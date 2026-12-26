// FRIDAY · skill: code-review
// Reads pasted code or a diff and lists what a reviewer would stop at, with the line and the way out: secrets, injection,
// swallowed errors, slow patterns, types, SQL, long and tangled functions, mixed names, old comments. It reads text only,
// runs nothing and changes nothing. A focus ("only security", "sql review") narrows the list. Sandbox, offline.

const TODO_WORD = /\b(?:TODO|FIXME|HACK|XXX)\b/;
const JS = "js";
const PY = "py";
const SQL = "sql";
/** [id, topic, severity, languages, pattern, what is wrong, what to do] */
const RULES = [
  [
    "hardcoded-secret",
    "security",
    "high",
    null,
    /\b(?:api[_-]?key|secret|passw(?:or)?d|token|private[_-]?key)\w*["']?\s*[:=]\s*["'`][^"'`\s${}]{8,}["'`]/i,
    "a password or key stands in the code",
    "read it from the environment or a secret store, and change this one now: it counts as known",
  ],
  [
    "shell-injection",
    "security",
    "high",
    null,
    /(?:exec|execSync|spawn|spawnSync|system|popen|run|call)\s*\(\s*(?:f["']|`[^`]*\$\{|["'][^"']*["']\s*(?:\+|%))|shell\s*[:=]\s*[Tt]rue/,
    "a shell command is built from a value",
    "call the program with a list of arguments and no shell",
  ],
  [
    "eval",
    "security",
    "high",
    null,
    /(?<![\w.])eval\s*\(|new Function\s*\(/,
    "text is run as code",
    "parse the value (JSON) or use a table of allowed functions",
  ],
  [
    "html-injection",
    "security",
    "high",
    [JS],
    /\.(?:inner|outer)HTML\s*=(?!=)(?!\s*["'`][^$]*["'`]\s*;?\s*$)|dangerouslySetInnerHTML|document\.write\s*\(/,
    "a value goes into the page as HTML",
    "use textContent, or clean it with a sanitizer first",
  ],
  [
    "sql-injection",
    "security",
    "high",
    null,
    /(?:["'`]|f["'])\s*(?:select|insert|update|delete)\b[^;]*(?:\$\{|["']\s*(?:\+|%|\.format)|\{\w+\})/i,
    "a value is glued into SQL",
    "use placeholders (?, $1, :name) and pass the values apart",
  ],
  [
    "tls-off",
    "security",
    "high",
    null,
    /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|NODE_TLS_REJECT_UNAUTHORIZED/,
    "the certificate check is off",
    "leave it on; add the right certificate authority instead",
  ],
  [
    "weak-hash",
    "security",
    "medium",
    null,
    /createHash\(\s*["'](?:md5|sha1)["']|hashlib\.(?:md5|sha1)\s*\(/,
    "MD5 or SHA-1 is broken for security",
    "SHA-256 for files, a password hash (argon2, scrypt, bcrypt) for passwords",
  ],
  [
    "random-token",
    "security",
    "medium",
    [JS],
    /(?:token|secret|password|otp|session)\w*\s*=.*Math\.random\(/i,
    "Math.random can be guessed",
    "crypto.randomUUID() or crypto.getRandomValues()",
  ],
  [
    "unsafe-load",
    "security",
    "high",
    [PY],
    /pickle\.loads?\s*\(|yaml\.load\s*\((?!.*Safe)/,
    "loading this can run code from the file",
    "JSON, or yaml.safe_load",
  ],
  [
    "cors-any",
    "security",
    "medium",
    null,
    /Access-Control-Allow-Origin["']?\s*[,:]\s*["']\*/i,
    "any website may call this",
    "name the allowed origins",
  ],
  [
    "empty-catch",
    "errors",
    "medium",
    [JS],
    /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/,
    "an error disappears",
    "handle it, or log it and throw on; if it may be ignored, say why",
  ],
  [
    "bare-except",
    "errors",
    "medium",
    [PY],
    /^\s*except\s*(?:Exception)?\s*:\s*(?:pass)?\s*$/,
    "every error is caught, also Ctrl+C and typing mistakes",
    "name the exception you expect",
  ],
  [
    "throw-text",
    "errors",
    "low",
    [JS],
    /throw\s+["'`]/,
    "a string is thrown, so there is no stack",
    "throw new Error(...)",
  ],
  [
    "floating-promise",
    "errors",
    "medium",
    [JS],
    /^\s*(?!return|await|void|const|let|var)\w[\w.]*\([^)]*\)\.then\([^)]*\)\s*;?\s*$/,
    "a promise without catch: its error is lost",
    "await it in a try, or add .catch",
  ],
  [
    "await-in-loop",
    "speed",
    "low",
    [JS],
    /await-in-loop/,
    "awaits one after the other in a loop",
    "Promise.all when the order does not matter, with a limit for many",
  ],
  [
    "parse-in-loop",
    "speed",
    "low",
    null,
    /parse-in-loop/,
    "JSON is parsed again on every round",
    "parse once before the loop",
  ],
  [
    "query-in-loop",
    "speed",
    "medium",
    null,
    /query-in-loop/,
    "one database query per item (N+1)",
    "ask for all of them at once with IN or a join",
  ],
  [
    "sync-io",
    "speed",
    "low",
    [JS],
    /\b(?:readFileSync|writeFileSync|execSync)\s*\(/,
    "it blocks everything else while it runs",
    "fine in a script; in a server use the promise version",
  ],
  [
    "any-type",
    "types",
    "medium",
    [JS],
    /\bas any\b|:\s*any\b(?!\w)|<any>/,
    "`any` switches the type check off",
    "name the shape, or `unknown` with a check",
  ],
  [
    "ts-ignore",
    "types",
    "medium",
    [JS],
    /@ts-(?:ignore|nocheck)|eslint-disable(?!-next-line \S+ --)/,
    "a check is switched off",
    "fix the cause, or say why beside it",
  ],
  ["loose-equal", "types", "low", [JS], /[^=!<>]==[^=]|!=[^=]/, "== converts types", "=== and !=="],
  [
    "mutable-default",
    "types",
    "medium",
    [PY],
    /def\s+\w+\([^)]*=\s*(?:\[\]|\{\}|set\(\))/,
    "the default is shared between calls",
    "default None, and make a new one inside",
  ],
  [
    "select-star",
    "sql",
    "low",
    [SQL],
    /\bselect\s+\*/i,
    "SELECT * reads columns nobody needs and breaks when the table changes",
    "name the columns",
  ],
  [
    "no-where",
    "sql",
    "high",
    [SQL],
    /no-where/,
    "it changes every row",
    "add WHERE; try it as a SELECT first",
  ],
  [
    "leading-wildcard",
    "sql",
    "medium",
    [SQL],
    /like\s+["']%/i,
    "an index cannot help with a leading %",
    "full-text search, or search from the start of the word",
  ],
  [
    "function-on-column",
    "sql",
    "low",
    [SQL],
    /where\b[^;]*\b(?:year|month|date|lower|upper|substr(?:ing)?)\s*\(\s*\w/i,
    "a function around a column switches its index off",
    "compare the bare column with a range",
  ],
  [
    "order-rand",
    "sql",
    "medium",
    [SQL],
    /order\s+by\s+rand(?:om)?\s*\(/i,
    "the whole table is sorted for one row",
    "pick a random id first",
  ],
  [
    "debug-print",
    "tidy",
    "low",
    null,
    /console\.(?:log|debug)\s*\(|\bdebugger\b|^\s*print\s*\(/,
    "a debug line is left",
    "remove it, or use the logger",
  ],
  [
    "todo",
    "tidy",
    "low",
    null,
    TODO_WORD,
    "an open point is left",
    "do it, or make a ticket and name it here",
  ],
  [
    "commented-code",
    "tidy",
    "low",
    null,
    /^\s*(?:\/\/|#)\s*(?:(?:const|let|var|if|for|return|import|def|await)\b.*[;:({=]|\w+\([^)]*\);?\s*$)/,
    "code that is commented out",
    "delete it: git remembers",
  ],
];
const FOCUS = [
  [/security|secret|owasp|injection|safe\b/, ["security"]],
  [/\bsql\b|query/, ["sql", "security"]],
  [/error|exception|catch/, ["errors"]],
  [/perform|speed|slow|fast/, ["speed"]],
  [/\bany\b|types?\b|typing/, ["types"]],
  [/comment|todo|stale|tidy/, ["tidy"]],
];
const PART_TOPICS = {
  "code-any-narrow": ["types"],
  "code-owasp-static": ["security"],
  "code-perf-checklist": ["speed"],
  "code-sql-review": ["sql", "security"],
  "code-stale-comments": ["tidy"],
  "code-todo-triage": ["tidy"],
  "code-error-taxonomy": ["errors"],
};
const COST = { high: 20, medium: 8, low: 2 };

function languageOf(code, filename) {
  const ext = /\.(\w+)$/.exec(filename || "")?.[1]?.toLowerCase();
  if (ext)
    return (
      { py: PY, pyw: PY, sql: SQL }[ext] ?? (/^(?:[cm]?[jt]sx?|vue|svelte)$/.test(ext) ? JS : ext)
    );
  if (/^\s*(?:def |import \w+$|from \w[\w.]* import|class \w+.*:\s*$|elif )/m.test(code)) return PY;
  if (
    /^\s*(?:select|insert\s+into|update|delete\s+from|create\s+table|with\s+\w+\s+as)\b/im.test(
      code,
    ) &&
    !/[{};]\s*$|=>|\bfunction\b/m.test(code.replace(/;\s*$/gm, ""))
  )
    return SQL;
  return JS;
}

/** The code without what a diff adds around it; only the added lines are judged, with their line in the new file. */
function linesOf(code) {
  const raw = code.replace(/\r\n?/g, "\n").split("\n");
  if (!/^(?:diff --git|@@ )/m.test(code))
    return raw.map((text, at) => ({ text, line: at + 1, judged: true }));
  const out = [];
  let line = 0;
  let file = null;
  for (const text of raw) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) line = Number(hunk[1]) - 1;
    else if (/^\+\+\+ /.test(text)) file = text.slice(4).replace(/^b\//, "");
    else if (/^(?:diff |index |--- |-)/.test(text)) continue;
    else if (line >= 0 && /^[+ ]/.test(text))
      out.push({ text: text.slice(1), line: (line += 1), file, judged: text[0] === "+" });
  }
  return out;
}

/** Text without strings and comments, so that a brace or a word inside them does not count. */
const bare = (text) =>
  text
    .replace(/\/\*.*?\*\//g, "")
    .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
    .replace(/(^|\s)(?:\/\/|#).*$/, "$1");

/** Functions with their length, deepest nesting and number of ways through (cyclomatic complexity). */
function functionsOf(rows, lang) {
  const START =
    lang === PY
      ? /^(\s*)(?:async\s+)?def\s+(\w+)/
      : /(?:function\s*\*?\s+(\w+)\s*\(|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>|^\s*(?:(?:public|private|protected|static|async|export|get|set)\s+)*(\w+)\s*\([^)]*\)\s*(?::\s*[\w<>[\]| ]+)?\{\s*$)/;
  const out = [];
  rows.forEach((row, at) => {
    const text = bare(row.text);
    const hit = START.exec(text);
    const name = hit && (lang === PY ? hit[2] : (hit[1] ?? hit[2] ?? hit[3]));
    if (!name || /^(?:if|for|while|switch|catch|return|function)$/.test(name)) return;
    let end = at;
    if (lang === PY) {
      const indent = hit[1].length;
      for (let i = at + 1; i < rows.length; i += 1) {
        const line = rows[i].text;
        if (line.trim() && /^\s*/.exec(line)[0].length <= indent) break;
        if (line.trim()) end = i;
      }
    } else {
      let depth = 0;
      let opened = false;
      for (let i = at; i < rows.length; i += 1) {
        for (const sign of bare(rows[i].text)) {
          if (sign === "{") [depth, opened] = [depth + 1, true];
          else if (sign === "}") depth -= 1;
        }
        end = i;
        if (opened ? depth <= 0 : /;\s*$/.test(rows[i].text)) break;
      }
    }
    const body = rows.slice(at, end + 1).map((one) => bare(one.text));
    const ways =
      1 +
      body.reduce(
        (sum, line) =>
          sum +
          (
            line.match(
              /\b(?:if|elif|for|while|case|catch|except)\b|&&|\|\||\?\?|\?(?![.?:])(?=[^:]*:)|\band\b|\bor\b/g,
            ) || []
          ).filter((word) => !(lang !== PY && /^(?:and|or)$/.test(word))).length,
        0,
      );
    let depth = 0;
    let deepest = 0;
    if (lang === PY)
      deepest = Math.max(
        0,
        ...body
          .slice(1)
          .filter((line) => line.trim())
          .map((line) => Math.floor((/^\s*/.exec(line)[0].length - hit[1].length) / 4) - 1),
      );
    else
      for (const sign of body.join("\n"))
        if (sign === "{") deepest = Math.max(deepest, (depth += 1) - 1);
        else if (sign === "}") depth -= 1;
    out.push({ name, line: row.line, lines: end - at + 1, complexity: ways, nesting: deepest });
  });
  return out;
}

export async function run(input = {}) {
  const prompt = String(input.prompt ?? "");
  const fenced = /```(\w+)?\n([\s\S]*?)```/.exec(prompt);
  const pasted = prompt.includes("\n")
    ? prompt.slice(
        /^[^\n]*(?:review|check|dekho|audit|scan|look)[^\n]*:?\s*\n/i.exec(prompt)?.[0].length ?? 0,
      )
    : /[;{}()=]|\bselect\b/i.test(prompt.split(":").slice(1).join(":"))
      ? prompt.split(":").slice(1).join(":")
      : /\b(?:const|let|var|function|def|class|import|return|select|update|delete|insert)\b.*[;{}()=*]/i.test(
            prompt,
          )
        ? prompt
        : "";
  const code = String(input.code ?? input.sql ?? input.text ?? fenced?.[2] ?? pasted);
  if (code.trim().length < 3)
    return {
      ok: false,
      needsInput: ["code"],
      error: "I need the code: paste it, or give me the file or the diff.",
    };
  const lang = input.sql
    ? SQL
    : languageOf(
        code,
        input.filename ??
          (fenced?.[1]
            ? `x.${{ javascript: "js", typescript: "ts", python: "py", sql: "sql" }[fenced[1]] ?? fenced[1]}`
            : ""),
      );
  const rows = linesOf(code);
  const said = `${prompt.split("\n")[0]} ${input.focus ?? ""}`.toLowerCase();
  const topics =
    PART_TOPICS[input.part] ??
    (input.focus || /only|just|sirf|audit|review|check/.test(said)
      ? FOCUS.filter(([re]) => re.test(said)).flatMap(([, list]) => list)
      : []);
  const wanted = (topic) => !topics.length || topics.includes(topic);

  const findings = [];
  const add = (rule, row, text = row.text) => {
    const [id, topic, severity, , , wrong, better] = rule;
    if (wanted(topic))
      findings.push({
        rule: id,
        topic,
        severity,
        line: row.line,
        ...(row.file ? { file: row.file } : {}),
        text: text
          .trim()
          .slice(0, 160)
          .replace(
            /((?:key|secret|passw(?:or)?d|token)\w*["']?\s*[:=]\s*["'`]).{4,}?(["'`])/gi,
            "$1…$2",
          ),
        wrong,
        better,
      });
  };
  const rule = (id) => RULES.find((one) => one[0] === id);
  let loop = [];
  rows.forEach((row) => {
    const comment = /^\s*(?:\/\/|#|\*|\/\*|--)/.test(row.text);
    const indent = /^\s*/.exec(row.text)[0].length;
    if (row.text.trim()) loop = loop.filter((at) => indent > at);
    if (row.judged) {
      for (const one of RULES) {
        const [id, topic, , langs, pattern] = one;
        // A SQL rule also reads SQL that stands inside other code; a word in a comment is no code.
        if (
          langs &&
          !langs.includes(lang) &&
          !(
            topic === "sql" &&
            /\b(?:select|update|delete)\b.*\b(?:from|set|where)\b/i.test(row.text)
          )
        )
          continue;
        if (comment && !["todo", "commented-code", "ts-ignore"].includes(id)) continue;
        if (id === "todo" ? TODO_WORD.test(row.text) : pattern.test(row.text)) add(one, row);
      }
      if (loop.length && !comment) {
        if (lang === JS && /\bawait\b/.test(row.text) && !/for\s+await/.test(row.text))
          add(
            rule(
              /\.(?:query|find\w*|execute|get)\s*\(/.test(row.text) &&
                /select|\bdb\b|repo|prisma|model|query/i.test(row.text)
                ? "query-in-loop"
                : "await-in-loop",
            ),
            row,
          );
        if (/JSON\.parse\s*\(|json\.loads\s*\(/.test(row.text)) add(rule("parse-in-loop"), row);
        if (lang === PY && /\.(?:execute|query)\s*\(/.test(row.text))
          add(rule("query-in-loop"), row);
      }
    }
    if (!comment && /^\s*(?:for|while)\b/.test(row.text)) loop.push(indent);
  });
  // A catch block that is empty over two lines, and statements that touch every row.
  const joined = rows.map((row) => row.text).join("\n");
  for (const hit of joined.matchAll(/catch\s*(?:\([^)]*\))?\s*\{\s*\n\s*\}/g))
    add(rule("empty-catch"), rows[joined.slice(0, hit.index).split("\n").length - 1], "catch { }");
  if (lang === SQL || topics.includes("sql"))
    for (const hit of joined.matchAll(
      /(?:^|;)\s*((?:update\s+[\w."`]+\s+set|delete\s+from)\b[^;]*)/gi,
    ))
      if (!/\bwhere\b/i.test(hit[1]))
        add(
          rule("no-where"),
          rows[joined.slice(0, hit.index + hit[0].indexOf(hit[1])).split("\n").length - 1],
          hit[1],
        );

  const functions = lang === SQL ? [] : functionsOf(rows, lang);
  const large = functions
    .filter((one) => one.lines > 60 || one.complexity > 10 || one.nesting > 4)
    .sort((a, b) => b.complexity - a.complexity);
  const names = [
    ...new Set(rows.flatMap((row) => bare(row.text).match(/\b[A-Za-z_]\w{2,}\b/g) || [])),
  ];
  const snake = names.filter((name) => /^[a-z]+(?:_[a-z0-9]+)+$/.test(name));
  const camel = names.filter((name) => /^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(name));
  const odd = lang === PY ? camel : lang === JS ? snake : [];
  const env = [
    ...new Set(
      [
        ...joined.matchAll(
          /process\.env\.(\w+)|process\.env\[["'](\w+)|os\.environ(?:\.get\(|\[)["'](\w+)|os\.getenv\(["'](\w+)|import\.meta\.env\.(\w+)/g,
        ),
      ].map((hit) => hit.slice(1).find(Boolean)),
    ),
  ];
  const licence = /copyright|licen[cs]e|spdx/i.test(
    rows
      .slice(0, 15)
      .map((row) => row.text)
      .join("\n"),
  );
  const order = { high: 0, medium: 1, low: 2 };
  const unique = [
    ...new Map(findings.map((one) => [`${one.rule}:${one.file ?? ""}:${one.line}`, one])).values(),
  ].sort((a, b) => order[a.severity] - order[b.severity] || a.line - b.line);
  const count = (severity) => unique.filter((one) => one.severity === severity).length;
  const score = Math.max(
    0,
    100 - unique.reduce((sum, one) => sum + COST[one.severity], 0) - large.length * 5,
  );
  const top = unique[0];
  const part = input.part ?? "";
  const asked = {
    "code-env-audit": () =>
      env.length
        ? `${env.length} settings are read from the environment: ${env.join(", ")}.`
        : "No environment setting is read.",
    "code-license-header": () =>
      licence
        ? "The first 15 lines hold a copyright or licence line."
        : "No copyright or licence line in the first 15 lines.",
    "code-naming-pass": () =>
      odd.length
        ? `${odd.length} names do not follow the style of the language: ${odd.slice(0, 8).join(", ")}.`
        : "The names follow one style.",
    "code-complexity-hotspots": () =>
      functions.length
        ? `Most tangled: ${[...functions]
            .sort((a, b) => b.complexity - a.complexity)
            .slice(0, 3)
            .map((one) => `${one.name} (${one.complexity} ways, ${one.lines} lines)`)
            .join(", ")}.`
        : "No function found.",
    "code-refactor-plan": () =>
      large.length
        ? `Start with ${large[0].name} (line ${large[0].line}).`
        : "No function is large enough to need a plan.",
  }[part]?.();
  const plan = large
    .slice(0, 5)
    .map(
      (one) =>
        `${one.name} (line ${one.line}): ${one.nesting > 4 ? "return early to flatten it, then " : ""}${one.lines > 60 ? "pull out the parts that have a name of their own" : "split the decisions into small functions or a table"}; write a test of today's behaviour first.`,
    );
  return {
    ok: true,
    answer:
      asked ??
      `${unique.length ? `${unique.length} ${unique.length === 1 ? "finding" : "findings"} in ${rows.length} lines: ${count("high")} serious, ${count("medium")} medium, ${count("low")} small. First: line ${top.line}, ${top.wrong}; ${top.better}.` : `Nothing to stop at in ${rows.length} lines${topics.length ? ` (${topics.join(", ")})` : ""}.`}${large.length ? ` ${large.length} ${large.length === 1 ? "function is" : "functions are"} hard to follow, first ${large[0].name}.` : ""}`,
    ...(input.filename ? { filename: input.filename } : {}),
    language: lang,
    lines: rows.length,
    score,
    verdict: count("high")
      ? "stop: fix the serious ones first"
      : score >= 85
        ? "fine"
        : "needs work",
    findings: unique.slice(0, 60),
    ...(unique.length > 60 ? { moreFindings: unique.length - 60 } : {}),
    functions: { count: functions.length, hardToFollow: large.slice(0, 10) },
    ...(plan.length ? { plan } : {}),
    ...(env.length ? { environment: env } : {}),
    ...(odd.length ? { oddNames: odd.slice(0, 20) } : {}),
    licenceLine: licence,
    note: "Read from the text alone: it runs nothing and does not know your other files. A finding can be right where it stands.",
  };
}

export default run;

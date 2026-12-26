// FRIDAY · skill: code-change-kit
// Everything around a code change, from pasted text: commit message, changelog, next version, numbers of a diff, the list
// of dependencies, what .gitignore misses, a check of an API sketch, a pull request check and test cases. It reads text
// and changes nothing. Sandbox, offline.
import { need, skillOf } from "./lib/parts.mjs";

const after = (input, raw, name = "text") => {
  if (input[name] !== undefined) return String(input[name]).replace(/\r\n?/g, "\n");
  const text = raw.replace(/\r\n?/g, "\n");
  const fenced = /```\w*\n([\s\S]*?)```/.exec(text)?.[1];
  if (fenced) return fenced;
  const first = text.split("\n")[0];
  // "Changelog from these: add login; fix crash": what stands after the colon, or the lines below the sentence that asks.
  const colon = first.indexOf(":");
  if (colon > 0 && !/^(?:feat|fix|docs|chore|refactor|perf|test|diff)\b/i.test(first))
    return `${first.slice(colon + 1)}\n${text.split("\n").slice(1).join("\n")}`.trim();
  return text.includes("\n") ? text.split("\n").slice(1).join("\n") : "";
};
const bullets = (source) =>
  source
    .split(/\n|;/)
    .map((one) => one.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((one) => one.length > 2);
const isDiff = (text) => /^(?:diff --git |@@ -\d)/m.test(text);

/** Files of a unified diff with their added and removed lines. */
function diffOf(text) {
  const files = [];
  let now = null;
  for (const line of text.split("\n")) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head)
      files.push((now = { file: head[2], added: 0, removed: 0, status: "changed", plus: [] }));
    else if (/^\+\+\+ /.test(line)) {
      if (!now)
        files.push(
          (now = {
            file: line.slice(4).replace(/^b\//, ""),
            added: 0,
            removed: 0,
            status: "changed",
            plus: [],
          }),
        );
    } else if (!now) continue;
    else if (/^new file/.test(line)) now.status = "new";
    else if (/^deleted file/.test(line)) now.status = "deleted";
    else if (/^rename to /.test(line)) now.status = "renamed";
    else if (/^\+(?!\+\+)/.test(line)) {
      now.added += 1;
      now.plus.push(line.slice(1));
    } else if (/^-(?!--)/.test(line)) now.removed += 1;
  }
  return files;
}
const KIND = [
  ["Security", "fix", /secur|vulnerab|cve-|xss|injection|leak/i],
  ["Fixed", "fix", /^fix|\bfix(?:e[sd])?\b|\bbug\b|crash|wrong|broken|regress/i],
  ["Removed", "refactor", /\bremove[sd]?\b|\bdelete[sd]?\b|\bdrop(?:s|ped)?\b/i],
  ["Deprecated", "refactor", /deprecat/i],
  [
    "Added",
    "feat",
    /^feat|\badd(?:s|ed)?\b|\bnew\b|\bintroduc|\bsupport(?:s|ed)?\b|\bcreate[sd]?\b/i,
  ],
  ["Changed", "refactor", /./],
];
const kindOf = (line) => KIND.find(([, , re]) => re.test(line));
const BREAKING =
  /breaking|!:|incompatible|drop(?:s|ped)? (?:the )?support|\bremove[sd]? (?:the )?(?:api|endpoint|option|field|method|function)|rename[sd]? (?:the )?(?:api|endpoint|field)|must now|no longer (?:accepts|supports)/i;
const imperative = (line) =>
  line
    .replace(/^(?:feat|fix|docs|chore|refactor|perf|test|style|build|ci)(?:\([^)]*\))?!?:\s*/i, "")
    .replace(
      /^(add|fix|remove|update|change|improve|rename|move|create|support|drop|use|replace)(?:e?s|e?d)\b/i,
      (_all, verb) =>
        ({
          fixe: "fix",
          remov: "remove",
          updat: "update",
          chang: "change",
          improv: "improve",
          renam: "rename",
          mov: "move",
          creat: "create",
          us: "use",
          replac: "replace",
          dropp: "drop",
        })[verb.toLowerCase()] ?? verb,
    )
    .replace(/\.$/, "");
const topOf = (files) => {
  const tops = files
    .map(
      (one) =>
        one.file
          .split("/")
          .slice(0, -1)
          .filter((part) => !/^(?:src|lib|app|packages?)$/.test(part))[0],
    )
    .filter(Boolean);
  return tops.length === files.length && new Set(tops).size === 1 ? tops[0] : "";
};

const PARTS = [
  {
    id: "commit-message",
    was: ["code-commit-message"],
    gate: /commit message|commit msg|कमिट मैसेज/,
    run(input, text, raw) {
      const source = after(input, raw) || (isDiff(raw) ? raw : "");
      if (!source.trim())
        return need(
          "text",
          "I need the diff (git diff --staged) or a few points on what changed and why.",
        );
      let type = String(input.type ?? "");
      let subject = "";
      let body = [];
      let scope = "";
      let breaking = BREAKING.test(source);
      if (isDiff(source)) {
        const files = diffOf(source);
        const only = (re) => files.length > 0 && files.every((one) => re.test(one.file));
        type ||= only(/\.(?:md|txt|rst)$|(?:^|\/)docs\//i)
          ? "docs"
          : only(/test|spec/i)
            ? "test"
            : only(/package(?:-lock)?\.json$|lock$|requirements.*\.txt$|\.ya?ml$|\.github\//i)
              ? "chore"
              : files.some((one) => one.status === "new" && !/test|spec/i.test(one.file))
                ? "feat"
                : "";
        scope = topOf(files);
        const main = [...files].sort((a, b) => b.added + b.removed - a.added - a.removed)[0];
        const names = [
          ...new Set(
            files.flatMap((one) =>
              one.plus.flatMap(
                (line) =>
                  /(?:function|class|def|const)\s+([A-Za-z_]\w+)\s*(?:=\s*(?:async\s*)?\(|\(|:|\{)/.exec(
                    line,
                  )?.[1] ?? [],
              ),
            ),
          ),
        ].slice(0, 3);
        breaking = false;
        const verb =
          main?.status === "new"
            ? "add"
            : main?.status === "deleted"
              ? "remove"
              : main?.status === "renamed"
                ? "rename"
                : "update";
        subject = `${verb} ${names.length ? names.join(", ") : (main?.file.split("/").pop() ?? "files")}`;
        body = files
          .slice(0, 12)
          .map(
            (one) =>
              `- ${one.file}: ${one.status === "changed" ? `+${one.added} -${one.removed}` : one.status}`,
          );
        type ||= "refactor";
        const message = `${type}${scope ? `(${scope})` : ""}: ${subject}`.slice(0, 72);
        return {
          ok: true,
          answer: message,
          message: `${message}\n\n[Why: one sentence that the diff cannot show]\n\n${body.join("\n")}`,
          type,
          scope,
          needsWhy: true,
          note: "A diff shows what, not why. Say why in one line and change the type to fix if a fault was repaired.",
        };
      }
      const points = bullets(source);
      const [first, ...rest] = [...points].sort(
        (a, b) => Number(BREAKING.test(b)) - Number(BREAKING.test(a)),
      );
      type ||= kindOf(first)[1];
      if (/^docs?\b|readme|documentation/i.test(first)) type = String(input.type ?? "docs");
      const clean = imperative(first);
      subject = `${clean[0].toLowerCase()}${clean.slice(1)}`;
      const message = `${type}${breaking ? "!" : ""}: ${subject}`;
      const cut = message.length > 72 ? `${message.slice(0, 72).replace(/\s+\S*$/, "")}` : message;
      return {
        ok: true,
        answer: cut,
        message: [
          cut,
          ...(rest.length || cut !== message
            ? [
                "",
                ...(cut !== message ? [`- ${subject}`] : []),
                ...rest.map((one) => `- ${imperative(one)}`),
              ]
            : []),
          ...(breaking ? ["", "BREAKING CHANGE: [what the user must do now]"] : []),
        ].join("\n"),
        type,
        breaking,
        ...(points.length > 4
          ? { note: "Many points: more than one commit would be easier to review and to undo." }
          : {}),
      };
    },
  },
  {
    id: "changelog",
    was: ["code-changelog"],
    gate: /change ?log|release notes|चेंजलॉग/,
    run(input, text, raw) {
      const points = bullets(after(input, raw));
      if (!points.length)
        return need("text", "I need the changes, one per line (or git log --oneline).");
      const groups = new Map();
      for (const raw2 of points) {
        const line = raw2.replace(/^[0-9a-f]{7,40}\s+/, "");
        if (
          /^(?:chore|ci|test|style|build)(?:\([^)]*\))?:|^merge (?:branch|pull)|^wip\b/i.test(line)
        )
          continue;
        const [title] = kindOf(line);
        const clean = imperative(line);
        groups.set(title, [
          ...(groups.get(title) ?? []),
          `${BREAKING.test(line) ? "**Breaking:** " : ""}${clean[0].toUpperCase()}${clean.slice(1)}.`,
        ]);
      }
      if (!groups.size)
        return {
          ok: false,
          error:
            "These are only internal changes (tests, build, merges): nothing a user would read.",
        };
      const order = ["Security", "Added", "Changed", "Deprecated", "Removed", "Fixed"].filter(
        (title) => groups.has(title),
      );
      const version =
        input.version ?? /\bv?(\d+\.\d+\.\d+)\b/.exec(raw.split("\n")[0])?.[1] ?? "Unreleased";
      return {
        ok: true,
        answer: `${points.length} changes: ${order.map((title) => `${groups.get(title).length} ${title.toLowerCase()}`).join(", ")}.`,
        text: [
          `## [${version}]${version === "Unreleased" ? "" : " - [date]"}`,
          ...order.flatMap((title) => [
            "",
            `### ${title}`,
            "",
            ...groups.get(title).map((one) => `- ${one}`),
          ]),
        ].join("\n"),
        note: "Rewrite each line for the reader: what he can do now, not what you edited.",
      };
    },
  },
  {
    id: "version",
    was: ["code-semver-bump"],
    gate: /sem ?ver|version bump|next version|major.*minor|नया वर्शन|अगला वर्शन/,
    run(input, text, raw) {
      const from = /(\d+)\.(\d+)\.(\d+)(-[\w.]+)?/.exec(String(input.version ?? raw));
      if (!from)
        return need(
          "version",
          "I need the version now, for example: next version after 1.4.2: add export, fix crash.",
        );
      const points = bullets(after(input, raw).replace(/^\s*v?\d+\.\d+\.\d+\S*\s*$/m, ""));
      if (!points.length) return need("text", "I need the changes since that version.");
      const [a, b, c] = from.slice(1, 4).map(Number);
      const broke = points.find((one) => BREAKING.test(one));
      const added = points.find((one) => ["Added", "Deprecated"].includes(kindOf(one)[0]));
      const level = broke ? "major" : added ? "minor" : "patch";
      // Before 1.0.0 anything may change: a break raises the middle number.
      const next =
        level === "major"
          ? a === 0
            ? `0.${b + 1}.0`
            : `${a + 1}.0.0`
          : level === "minor"
            ? `${a}.${b + 1}.0`
            : from[4]
              ? `${a}.${b}.${c}`
              : `${a}.${b}.${c + 1}`;
      return {
        ok: true,
        answer: `${a}.${b}.${c}${from[4] ?? ""} to ${next} (${level}): ${broke ? `"${broke}" breaks what users have` : added ? `"${added}" is new and breaks nothing` : "only fixes"}.`,
        next,
        level,
        because: broke ?? added ?? points[0],
      };
    },
  },
  {
    id: "diff-stats",
    was: ["code-diff-stats"],
    gate: /diff (?:stats?|summary|numbers)|summari[sz]e (?:this|the) diff|डिफ/,
    run(input, text, raw) {
      const source = isDiff(raw) && input.text === undefined ? raw : after(input, raw);
      const files = diffOf(source).map(({ plus: _plus, ...one }) => one);
      if (!files.length) return need("text", "I need a unified diff (git diff).");
      const [plus, minus] = ["added", "removed"].map((key) =>
        files.reduce((sum, one) => sum + one[key], 0),
      );
      const tests = files.filter((one) => /test|spec/i.test(one.file)).length;
      const top = [...files].sort((x, y) => y.added + y.removed - x.added - x.removed).slice(0, 3);
      return {
        ok: true,
        answer: `${files.length} ${files.length === 1 ? "file" : "files"}, +${plus} -${minus}. Largest: ${top.map((one) => `${one.file} (+${one.added} -${one.removed})`).join(", ")}.${tests ? ` ${tests} test ${tests === 1 ? "file" : "files"}.` : " No test was touched."}${plus + minus > 400 ? " Above 400 lines a review misses much: split it." : ""}`,
        files,
        added: plus,
        removed: minus,
        testFiles: tests,
      };
    },
  },
  {
    id: "dependencies",
    was: ["code-dep-audit"],
    gate: /dependenc|package\.json|requirements\.txt|डिपेंडेंसी/,
    run(input, text, raw) {
      const source = after(input, raw) || raw.slice(Math.max(0, raw.indexOf("{")));
      let rows = [];
      try {
        const json = JSON.parse(source.slice(source.indexOf("{"), source.lastIndexOf("}") + 1));
        const groups =
          json.dependencies || json.devDependencies || json.peerDependencies
            ? Object.entries(json).filter(([key]) => /dependencies$/i.test(key))
            : [["dependencies", json]];
        rows = groups.flatMap(([kind, list]) =>
          Object.entries(list ?? {})
            .filter(([, version]) => typeof version === "string")
            .map(([name, version]) => ({ name, version, kind })),
        );
      } catch {
        rows = source.split("\n").flatMap((line) => {
          const hit =
            /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*((?:[=<>!~]=?|===)\s*[^;#\s]+(?:\s*,\s*[<>=!~]+\s*[^;#\s]+)*)?\s*(?:[;#].*)?$/.exec(
              line,
            );
          return hit
            ? [{ name: hit[1], version: hit[2]?.replace(/\s+/g, "") ?? "", kind: "requirements" }]
            : [];
        });
      }
      if (!rows.length) return need("text", "I need the text of package.json or requirements.txt.");
      const out = rows.map((one) => ({
        ...one,
        state:
          !one.version || /^(?:\*|latest|x)$/i.test(one.version)
            ? "any version"
            : /^(?:git|https?|github|file|link):|\//.test(one.version)
              ? "not from the registry"
              : /^(?:==)?\d/.test(one.version)
                ? "fixed"
                : "range",
      }));
      const risky = out.filter((one) =>
        ["any version", "not from the registry"].includes(one.state),
      );
      const twice = out
        .filter((one, at) => out.findIndex((other) => other.name === one.name) !== at)
        .map((one) => one.name);
      return {
        ok: true,
        answer: `${out.length} dependencies: ${[
          "fixed",
          "range",
          "any version",
          "not from the registry",
        ]
          .map((state) => [state, out.filter((one) => one.state === state).length])
          .filter(([, count]) => count)
          .map(([state, count]) => `${count} ${state}`)
          .join(", ")}.${
          risky.length
            ? ` Look at ${risky
                .slice(0, 5)
                .map((one) => `${one.name} (${one.state})`)
                .join(", ")}.`
            : ""
        }${twice.length ? ` Listed twice: ${twice.join(", ")}.` : ""}`,
        rows: out,
        note: "This reads the list only. Known holes: the Security advisories tool looks each one up.",
      };
    },
  },
  {
    id: "gitignore",
    was: ["code-gitignore-notes"],
    gate: /git ?ignore|गिटइग्नोर/,
    run(input, text, raw) {
      const parts = raw.split(/\n\s*(?:files?|tree|ls)\s*:\s*\n/i);
      const ignore = String(input.text ?? after({}, parts[0]))
        .split("\n")
        .map((one) => one.trim())
        .filter((one) => one && !one.startsWith("#"));
      const files = (
        Array.isArray(input.files)
          ? input.files
          : String(input.files ?? parts[1] ?? "").split(/\n|,/)
      )
        .map((one) => String(one).trim().replace(/\\/g, "/").replace(/^\.\//, ""))
        .filter(Boolean);
      const rule = (line) => {
        const back = line.startsWith("!");
        let glob = line.replace(/^!/, "").replace(/\/$/, "/**");
        const rooted = /\/(?!\*\*$)/.test(glob.replace(/^\*\*\//, "")) || glob.startsWith("/");
        glob = glob.replace(/^\//, "");
        const re = glob
          .replace(/[.+^${}()|\\]/g, "\\$&")
          .replace(/\*\*\//g, "\u0001")
          .replace(/\/\*\*/g, "\u0002")
          .replace(/\*/g, "[^/]*")
          .replace(/\?/g, "[^/]")
          .replace(/\u0001/g, "(?:.*/)?")
          .replace(/\u0002/g, "(?:/.*)");
        return { back, re: new RegExp(`${rooted ? "^" : "(?:^|/)"}${re}(?:/.*)?$`) };
      };
      const rules = ignore.map(rule);
      const ignored = (file) =>
        rules.reduce((state, one) => (one.re.test(file) ? !one.back : state), false);
      const NEVER = [
        [/(?:^|\/)\.env(?:\.(?!example|sample|template)\w+)?$/, "secrets"],
        [/\.(?:pem|key|p12|pfx|jks|keystore)$|id_rsa|credentials/i, "a private key"],
        [/(?:^|\/)(?:node_modules|\.venv|venv|__pycache__)\//, "installed packages"],
        [/(?:^|\/)(?:dist|build|out|coverage|\.next|\.cache)\//, "made by the build"],
        [/\.(?:log|sqlite3?|db|dump)$/i, "data or a log"],
        [/(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/, "a file of the system"],
        [/\.(?:exe|dll|zip|7z|mp4|iso)$/i, "a large binary"],
      ];
      if (!files.length) {
        const wanted = [
          ".env",
          "*.pem",
          "node_modules/",
          "__pycache__/",
          ".venv/",
          "dist/",
          "coverage/",
          "*.log",
          ".DS_Store",
          "Thumbs.db",
        ];
        const missing = wanted.filter(
          (one) => !ignored(one.replace(/^\*/, "x").replace(/\/$/, "/x")),
        );
        return {
          ok: true,
          answer: ignore.length
            ? `${missing.length ? `Not covered: ${missing.join(", ")}.` : "The usual things are covered."} Give me the file list (git ls-files) and I check the real ones.`
            : `A start: ${wanted.join(", ")}.`,
          missing,
        };
      }
      const open = files
        .filter((one) => !ignored(one))
        .flatMap((file) =>
          NEVER.filter(([re]) => re.test(file))
            .slice(0, 1)
            .map(([, why]) => ({ file, why })),
        );
      return {
        ok: true,
        answer: open.length
          ? `${open.length} of ${files.length} files should not go into git: ${open
              .slice(0, 6)
              .map((one) => `${one.file} (${one.why})`)
              .join(", ")}.`
          : `Nothing in the ${files.length} files looks as if it should be ignored.`,
        open,
        note: open.some((one) => /secret|key/.test(one.why))
          ? "A secret that was committed once is known: change it, ignoring the file is not enough. git rm --cached takes the file out of the next commit."
          : "Files that git knows already stay in it: git rm --cached <file>.",
      };
    },
  },
  {
    id: "api-contract",
    was: ["code-api-contract"],
    gate: /openapi|api contract|swagger|api (?:sketch|spec)|endpoint check|एपीआई कॉन्ट्रैक्ट/,
    run(input, text, raw) {
      const source = after(input, raw) || (raw.includes("\n") ? raw : "");
      const ways = [
        ...source.matchAll(
          /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[\w\-/{}:.]*)|^\s{2,4}(\/[\w\-/{}:.]*):\s*\n\s+(get|post|put|patch|delete):/gim,
        ),
      ].map((hit) => `${(hit[1] ?? hit[4]).toUpperCase()} ${hit[2] ?? hit[3]}`);
      if (!ways.length)
        return need("text", "I need the sketch with method and path, for example: POST /orders …");
      const has = (re) => re.test(source);
      const points = [
        [
          "login",
          has(/auth|bearer|api[- ]?key|token|security|public/i),
          "who may call it, and what 401 and 403 look like",
        ],
        [
          "error shape",
          has(/4\d\d|5\d\d|error/i),
          "one shape for every error: code, message, field",
        ],
        ["example", has(/example|e\.g\.|\{\s*"|```/i), "one real request with its answer"],
        [
          "types and required fields",
          has(/string|integer|number|boolean|required|uuid|date/i),
          "type, length and whether it may be missing",
        ],
        ["success code", has(/\b20[0-4]\b/), "200, 201 with Location, or 204"],
        [
          "pages for lists",
          !ways.some((one) => /^GET [^{:]*s$/.test(one)) || has(/limit|page|cursor|offset/i),
          "limit and cursor, with a ceiling",
        ],
        [
          "same call twice",
          !ways.some((one) => one.startsWith("POST")) || has(/idempot|409|duplicate/i),
          "an idempotency key, or what a second equal POST does",
        ],
        ["version", has(/\/v\d|version|accept:/i), "how old clients go on when it changes"],
        ["limits", has(/rate|429|throttl/i), "how many calls, and 429 with Retry-After"],
      ].map(([point, ok, say]) => ({ point, ok, ...(ok ? {} : { say }) }));
      const verbs = ways.filter((one) =>
        /\/(?:get|create|update|delete|add|remove)[A-Z_-]?\w*/i.test(one.split(" ")[1]),
      );
      const gone = points.filter((one) => !one.ok);
      return {
        ok: true,
        answer: `${ways.length} ${ways.length === 1 ? "endpoint" : "endpoints"}; ${gone.length ? `not said: ${gone.map((one) => one.point).join(", ")}` : "all points are said"}.${verbs.length ? ` A verb stands in ${verbs[0]}: the method says it already.` : ""}`,
        endpoints: ways,
        points,
        missing: gone.length,
      };
    },
  },
  {
    id: "pr-check",
    was: ["code-pr-checklist"],
    gate: /pull request|\bpr\b.*(?:check|review|description)|merge request|पुल रिक्वेस्ट/,
    run(input, text, raw) {
      const source = after(input, raw) || (raw.includes("\n") ? raw : "");
      const LIST = [
        ["what changed", /what|change|summary|add|fix|remove/i],
        ["why", /why|because|so that|issue|closes|fixes #|problem|ticket/i],
        ["how it was tested", /test(?:ed|s)?\b|verified|npm test|pytest|checked/i],
        ["pictures of a screen change", /screenshot|image|before.*after|no ui|no visual/i],
        ["breaking change or none", /breaking|migration|compatib/i],
        ["way back", /roll ?back|revert|feature flag|flag/i],
        ["risk and what to look at", /risk|careful|focus|please look|review/i],
        ["documents", /docs?|readme|changelog/i],
      ];
      if (!source.trim())
        return {
          ok: true,
          answer: `A good pull request says: ${LIST.map(([name]) => name).join(", ")}. Paste yours and I check it.`,
          points: LIST.map(([point]) => ({ point })),
        };
      const files = isDiff(source) ? diffOf(source) : [];
      const points = LIST.map(([point, re]) => ({
        point,
        ok: re.test(source.replace(/^[+-].*$/gm, "")),
      }));
      const gone = points.filter((one) => !one.ok).map((one) => one.point);
      const code = files.filter(
        (one) =>
          /\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|php|rb)$/.test(one.file) &&
          !/test|spec/i.test(one.file),
      );
      return {
        ok: true,
        answer: `${points.length - gone.length} of ${points.length} points are there. ${gone.length ? `Missing: ${gone.join(", ")}.` : "Nothing is missing."}${code.length && !files.some((one) => /test|spec/i.test(one.file)) ? " Code changed and no test did." : ""}`,
        points,
        missing: gone,
      };
    },
  },
  {
    id: "test-cases",
    was: ["code-test-cases"],
    gate: /test cases?|unit tests? for|टेस्ट केस/,
    run(input, text, raw) {
      const source = after(input, raw) || raw.replace(/^.*?test cases?\s*(?:for|ke liye)?\s*/i, "");
      const sign =
        /(?:function\s+|def\s+|(?:const|let)\s+)?([A-Za-z_]\w*)\s*(?:=\s*(?:async\s*)?)?\(([^)]*)\)/.exec(
          source,
        );
      if (!sign)
        return need(
          "text",
          "I need the function with its inputs, for example: test cases for priceWithTax(amount, ratePercent, coupon).",
        );
      const args = sign[2]
        .split(/,(?![^<{]*[>}])/)
        .map((one) => one.trim())
        .filter(Boolean)
        .map((one) => ({
          name: /^[.*{[]*\s*(\w+)/.exec(one)?.[1] ?? one,
          type: /:\s*([^=]+)/.exec(one)?.[1]?.trim().toLowerCase() ?? "",
          optional: /[?=]/.test(one),
        }))
        .filter((one) => !["self", "cls"].includes(one.name));
      const EDGE = [
        [
          /number|int|float|decimal/,
          /amount|price|count|qty|total|rate|percent|age|size|limit|index|page|num|id$|days|years/i,
          ["0", "-1", "a very large number", "0.1 + 0.2 (rounding)", "NaN or text"],
        ],
        [
          /string|str|text/,
          /name|text|title|email|url|path|code|key|slug|query|message|coupon/i,
          [
            '"" (empty)',
            "only spaces",
            "10,000 characters",
            "हिंदी, emoji and quotes",
            "the same in capitals",
          ],
        ],
        [
          /\[\]|array|list/,
          /items|list|rows|values|ids|array|files/i,
          [
            "[] (empty)",
            "one item",
            "the same item twice",
            "10,000 items",
            "one bad item among good ones",
          ],
        ],
        [
          /date/,
          /date|time|at$|day|start|end/i,
          [
            "29 February",
            "31 December to 1 January",
            "midnight, and another time zone",
            "end before start",
            "not a date",
          ],
        ],
        [/bool/, /^(?:is|has|allow|enable|force|dry)/i, ["true", "false", "left out"]],
        [
          /object|dict|record|\{/,
          /options|config|user|data|input|order/i,
          ["{} (empty)", "a missing key", "an unknown key", "null inside"],
        ],
      ];
      const rows = args.map((one) => ({
        input: one.name,
        try: [
          ...(EDGE.find(([type, name]) =>
            one.type ? type.test(one.type) : name.test(one.name),
          )?.[2] ?? ["the smallest value", "the largest value", "a wrong type"]),
          one.optional ? "left out" : "missing (undefined or null)",
        ],
      }));
      const body = source.slice(sign.index + sign[0].length);
      const throwsOn = [...body.matchAll(/(?:throw new \w+|raise \w+)\s*\(\s*(["'`])(.*?)\1/g)].map(
        (hit) => hit[2],
      );
      const branches = [
        ...body.matchAll(/\b(?:if|elif|while)\s*\(?\s*([^\n{:]{2,80}?)\)?\s*(?:\{|:|\n|return)/g),
      ]
        .map((hit) => hit[1].trim())
        .slice(0, 8);
      const cases = [
        `${sign[1]} with usual values gives the known result (work one out by hand)`,
        ...rows.flatMap((row) => row.try.map((value) => `${row.input} = ${value}`)),
        ...branches.map((one) => `both sides of: ${one}`),
        ...throwsOn.map((one) => `the error "${one}"`),
        ...(/await|async|fetch|http|request/i.test(source)
          ? ["the call takes too long", "the other side answers 500", "two calls at the same time"]
          : []),
        ...(/write|save|update|delete|push|insert/i.test(source)
          ? [
              "run twice: the second changes nothing more",
              "it fails half way: nothing half done stays",
            ]
          : []),
      ];
      return {
        ok: true,
        answer: `${cases.length} cases for ${sign[1]}: 1 usual, ${rows.reduce((sum, row) => sum + row.try.length, 0)} on the edges of ${rows.length} ${rows.length === 1 ? "input" : "inputs"}${branches.length ? `, ${branches.length} branches` : ""}${throwsOn.length ? `, ${throwsOn.length} errors` : ""}.`,
        function: sign[1],
        cases,
        byInput: rows,
      };
    },
  },
];

export const run = skillOf(
  PARTS,
  "Tell me what you need for the change: commit message, changelog, next version, diff stats, dependencies, gitignore, API contract, pull request check or test cases, and paste the text.",
);
export default run;

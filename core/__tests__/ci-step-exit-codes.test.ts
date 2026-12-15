/**
 * No bash step of a workflow or composite action may end on a pipeline that is expected to "find nothing".
 * GitHub starts `shell: bash` as `bash -e -o pipefail`, so `git config --get-regexp ... | cut`, `git tag | grep -E ...`
 * or `git ls-files | grep ...` exit 1 the moment the first command or grep matches nothing, and the step dies with no
 * message (the Test Build credential-removal step did exactly that on a checkout that persists no credential).
 * Allowed: the pipeline sits in an `if`/`while`/`until` condition, behind `!`, in a `&&`/`||` list that goes on, in a
 * `{ ...; } || ...` group, or the whole command ends with `|| true`. A command substitution that is not a bare
 * `var=$(...)` assignment cannot fail the step, so it is not looked at.
 *
 * The scanner is a small shell-aware reader (quotes, `$(...)`, comments, line continuations, heredocs, `set +e`),
 * pinned by its own fixtures first and then run over every `run:` block of the real files.
 */
import { describe, expect, it } from "vitest";
import { runSteps, runsInBash, runsWithPipefail } from "./helpers/workflow-shell";

/** Commands that exit 1 on an ordinary "nothing found" answer. */
const FALLIBLE = [
  /(^|[\s({!"`]|\$\()(?:grep|egrep|fgrep|rg)(\s|$)/,
  /(^|[\s({!"`]|\$\()git\s+(?:-\S+\s+)*config\b[^|]*\s--(?:get|get-all|get-regexp|get-urlmatch)\b/,
  /(^|[\s({!"`]|\$\()git\s+(?:-\S+\s+)*diff\b[^|]*\s--(?:quiet|exit-code)\b/,
  /(^|[\s({!"`]|\$\()git\s+ls-remote\b[^|]*\s--exit-code\b/,
  /(^|[\s({!"`]|\$\()git\s+show-ref\b/,
  /(^|[\s({!"`]|\$\()git\s+cat-file\s+-e\b/,
  /(^|[\s({!"`]|\$\()git\s+merge-base\s+--is-ancestor\b/,
  /^\s*[({!]*\s*(?:diff|cmp)\s/,
];
const fallible = (segment: string) => FALLIBLE.some((re) => re.test(segment));

type Hit = { unit: string };

/** Turns shell text into code: quoted text becomes `_`, comments and heredoc bodies go, `\<newline>` joins lines. */
function toCode(text: string): string {
  // `${{ expression }}` is replaced by the runner before bash starts; it is never shell syntax.
  const src = text.replace(/\$\{\{[\s\S]*?\}\}/g, (m) => "_".repeat(m.length));
  const out: string[] = [];
  const stack: Array<"dq" | "cs"> = [];
  const heredocs: string[] = [];
  let i = 0;
  let lineStart = true;
  while (i < src.length) {
    const c = src[i] as string;
    const top = stack[stack.length - 1];
    if (top === "dq") {
      if (c === "\\") {
        out.push("__");
        i += 2;
      } else if (c === "$" && src[i + 1] === "(") {
        stack.push("cs");
        out.push("$(");
        i += 2;
      } else if (c === '"') {
        stack.pop();
        out.push('"');
        i += 1;
      } else {
        out.push("_");
        i += 1;
      }
      continue;
    }
    if (c === "\n") {
      out.push("\n");
      i += 1;
      lineStart = true;
      while (heredocs.length) {
        const tag = heredocs.shift() as string;
        for (;;) {
          const end = src.indexOf("\n", i);
          const line = src.slice(i, end < 0 ? src.length : end);
          i = end < 0 ? src.length : end + 1;
          if (line.trim() === tag || i >= src.length) break;
        }
      }
      continue;
    }
    if (c === "\\" && src[i + 1] === "\n") {
      out.push(" ");
      i += 2;
      continue;
    }
    if (c === "\\") {
      out.push("__");
      i += 2;
      lineStart = false;
      continue;
    }
    if (c === "#" && (lineStart || /\s/.test(src[i - 1] ?? ""))) {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    lineStart = lineStart && /\s/.test(c);
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      out.push("'_'");
      i = end < 0 ? src.length : end + 1;
    } else if (c === '"') {
      stack.push("dq");
      out.push('"');
      i += 1;
    } else if (c === "$" && src[i + 1] === "(") {
      stack.push("cs");
      out.push("$(");
      i += 2;
    } else if (c === ")" && top === "cs") {
      stack.pop();
      out.push(")");
      i += 1;
    } else if (c === "<" && src[i + 1] === "<" && src[i + 2] !== "<") {
      const m = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(src.slice(i));
      if (m) heredocs.push(m[2] as string);
      out.push("<<");
      i += 2;
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join("");
}

/** The text of `code` without `$(...)`, `<(...)`, `>(...)` and backtick spans: their status never fails a step. */
function withoutSubstitutions(code: string): string {
  let out = "";
  for (let i = 0; i < code.length; i += 1) {
    if (/[$<>]/.test(code[i] as string) && code[i + 1] === "(") {
      let depth = 0;
      for (; i < code.length; i += 1) {
        if (code[i] === "(") depth += 1;
        if (code[i] === ")" && (depth -= 1) === 0) break;
      }
      out += "_";
    } else out += code[i];
  }
  return out;
}

/** Bare `var=$(...)`: the one command substitution whose status is the status of the command. */
const BARE_ASSIGNMENT = /^\s*(?:[A-Za-z_]\w*(?:\[[^\]]*\])?=)+"?\$\(/;

/**
 * The unguarded fallible pipelines of a bash script. `pipefail`: any pipeline segment may fail the pipeline; without
 * it only the last one decides. `set +e` / `set -e` and `set -o pipefail` / `set +o pipefail` are followed in order.
 */
export function pipefailTraps(script: string, pipefailAtStart = true): Hit[] {
  let pipefail = pipefailAtStart;
  let errexit = true;
  const code = toCode(script);
  const parts = code.split(/(\|\||&&|;|\n)/);
  type Unit = { text: string; sep: string };
  const units: Unit[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    units.push({ text: (parts[i] as string).trim(), sep: parts[i + 1] ?? "" });
  }
  const guardedGroup = new Set<number>();
  const open: number[] = [];
  units.forEach((u, idx) => {
    const opens = [...u.text.matchAll(/(^|\s|\{)\{(\s|$)/g)].length;
    for (let k = 0; k < opens; k += 1) open.push(idx);
    if (/^\}/.test(u.text)) {
      const from = open.pop();
      if (from !== undefined && (u.sep === "||" || u.sep === "&&")) {
        for (let k = from; k <= idx; k += 1) guardedGroup.add(k);
      }
    }
  });
  const hits: Hit[] = [];
  let inCondition = false;
  units.forEach((u, idx) => {
    const text = u.text;
    if (/^(then|do|else)\b/.test(text) || /^(fi|done)\b/.test(text)) inCondition = false;
    if (/^(if|elif|while|until)\b/.test(text)) inCondition = true;
    const set = /^set\s+(.*)$/.exec(text);
    if (set) {
      const words = (set[1] as string).split(/\s+/);
      words.forEach((w, k) => {
        if (/^[-+][A-Za-z]*e[A-Za-z]*$/.test(w)) errexit = w[0] === "-";
        if (/^[-+][A-Za-z]*o[A-Za-z]*$/.test(w) && /pipefail/.test(words[k + 1] ?? "")) {
          pipefail = w[0] === "-";
        }
      });
      return;
    }
    if (!errexit || inCondition || /^!\s/.test(text) || guardedGroup.has(idx)) return;
    // A unit followed by && or || (not the last of its list) cannot fail the step.
    if (u.sep === "&&" || u.sep === "||") return;
    const assignment = BARE_ASSIGNMENT.test(text);
    const body = assignment ? text.replace(BARE_ASSIGNMENT, "") : withoutSubstitutions(text);
    const segments = body.split(/(?<!\|)\|(?![|&])/);
    const piped = segments.length > 1;
    if (!piped && !assignment) return;
    const bad = pipefail
      ? segments.some(fallible)
      : fallible(segments[segments.length - 1] as string);
    if (bad) hits.push({ unit: text.replace(/\s+/g, " ").slice(0, 140) });
  });
  return hits;
}

describe("the pipefail trap scanner, pinned by fixtures", () => {
  const trap = (script: string, pipefail = true) => pipefailTraps(script, pipefail).length;

  it("flags the shapes that end a `bash -e -o pipefail` step on an empty answer", () => {
    const bad = [
      // The Test Build bug, as it was written.
      `git config --local --get-regexp '^http\\..*\\.extraheader$' | cut -d' ' -f1 | while read -r key; do\n  git config --local --unset-all "$key"\ndone`,
      `v=$(git tag --list 'v*' | grep -E '^v[0-9]+$' | sort -V | tail -n 1)`,
      `names=$(gh release view "$t" --json assets --jq '.assets[].name' | grep -v '\\.blockmap$')`,
      `git ls-files | grep -v '^docs/' | wc -l`,
      `echo "$names" | grep -q "setup.exe"`,
      `git diff --name-only HEAD~1 | grep '\\.md$' > changed.txt`,
      `count=$(grep -c TODO file.txt)`,
      `git ls-remote --exit-code origin main | cut -f1`,
      `git config --get user.name | tr a-z A-Z`,
      // a later `|| true` on another line does not rescue this one
      `git tag | grep x > t.txt\n(true) || true`,
      // inside the then-body of an if, the pipeline is a plain command again
      `if [ -n "$x" ]; then\n  git tag | grep x\nfi`,
      // in the last position of an && list the status is the step's status
      `[ -n "$x" ] && git tag | grep x`,
    ];
    for (const script of bad) expect(trap(script), script).toBeGreaterThan(0);
  });

  it("allows the guarded forms the workflows use", () => {
    const good = [
      // The fixed Test Build step.
      `# no header is the wanted state\n{ git config --local --get-regexp '^http\\..*\\.extraheader$' || true; } | cut -d' ' -f1 | while read -r key; do\n  git config --local --unset-all "$key"\ndone\necho removed`,
      `git tag --list 'v*' | grep -E '^v[0-9]+$' > tags.txt || true`,
      `x=$(echo "$changed" | grep -vE '\\.md$' || true)`,
      `{ git ls-files | grep x; } || true`,
      `if git show "origin/$b:f" 2>/dev/null | grep -E '^## v1' >/dev/null; then echo hit; fi`,
      `if [ -z "$a" ] \\\n  && git show "x:f" | grep -q y; then\n  echo hit\nfi`,
      `while git tag | grep -q x; do break; done`,
      `! git tag | grep -q x`,
      `grep -Eq '^[0-9a-f]{40}$' <<<"$ref" || { echo bad; exit 1; }`,
      `git tag | grep x && echo found`,
      `echo "$(git tag | grep x)"`,
      `for t in $(git tag | grep x); do echo "$t"; done`,
      `export v=$(git tag | grep x)`,
      `printf '%s\\n' a b | sort | uniq -c`,
      `grep -qxF "setup-\${{ steps.plan.outputs.version }}.exe" <<<"$names" || exit 1`,
      `echo \${{ matrix.os }} | grep -q x || true`,
      `# git tag | grep x\necho "git tag | grep x"`,
      `cat <<'EOF' > f\ngit tag | grep x\nEOF\necho ok`,
      `set +e\ngit tag | grep x\ncode=$?\nset -e\nexit "$code"`,
    ];
    for (const script of good) expect(trap(script), script).toBe(0);
  });

  it("without pipefail only the last command of a pipeline decides", () => {
    expect(trap("git config --get x | cut -d' ' -f1", false)).toBe(0);
    expect(trap("git tag | grep x", false)).toBe(1);
    expect(trap("git tag | grep x", true)).toBe(1);
    expect(trap("set -o pipefail\ngit config --get x | cut -d' ' -f1", false)).toBe(1);
    expect(trap("set +o pipefail\ngit config --get x | cut -d' ' -f1", true)).toBe(0);
  });
});

describe("no bash step of any workflow or composite action ends on an unguarded fallible pipeline", () => {
  const all = runSteps();
  const bashSteps = all.filter(runsInBash);

  it("covers the shell steps of every workflow file", () => {
    expect(new Set(all.map((s) => s.file)).size).toBeGreaterThanOrEqual(14);
    expect(bashSteps.length).toBeGreaterThan(100);
    expect(bashSteps.some((s) => s.file.endsWith("test-build.yml"))).toBe(true);
    expect(bashSteps.some((s) => s.file.endsWith("release.yml"))).toBe(true);
    expect(bashSteps.some((s) => s.file.endsWith("actions/checkout/action.yml"))).toBe(true);
  });

  it("finds none", () => {
    const found: string[] = [];
    for (const step of bashSteps) {
      for (const hit of pipefailTraps(step.run, runsWithPipefail(step))) {
        found.push(`${step.file} [${step.job}] "${step.name}": ${hit.unit}`);
      }
    }
    expect(
      found,
      `an unguarded pipeline would exit 1 on an empty answer:\n${found.join("\n")}`,
    ).toEqual([]);
  });
});

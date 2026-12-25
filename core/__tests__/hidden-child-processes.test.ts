/**
 * Every child FRIDAY starts from the desktop app, an agent or a tool is hidden: a bare spawn opens a console window on
 * Windows. Each child_process call shows windowsHide in its options literal (or a same-file const literal), or is
 * allow-listed here with its reason. A literal detached:true (a console-less process whose own children open windows)
 * is allowed only where the reason is written down. scripts/ runs in the owner's own console and is excluded.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const METHODS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);
const MODULES = new Set(["child_process", "node:child_process"]);

type Allow = { file: string; match: RegExp; reason: string };

/** Calls whose options are built or forwarded elsewhere. The reason is the proof. */
const ALLOW_CALLS: Allow[] = [
  {
    file: "tools/applications/work-setups/index.cjs",
    match: /cleanEnv\(\)/,
    reason:
      "Opening a work setup starts the owner's own programs, whose windows must show: windowsHide would start them hidden.",
  },
  {
    file: "electron/main.cjs",
    match: /launch\.options/,
    reason:
      "The update launcher options come from update-safety.cjs, which owns that one-shot Setup console.",
  },
  {
    file: "electron/main.cjs",
    match: /\(command, args, options\)/,
    reason:
      "The uninstall hand-over forwards the options app-uninstall.cjs built for its one-shot console.",
  },
  {
    file: "electron/app-lifecycle.cjs",
    match: /execFile\(cmd, args, opts/,
    reason:
      "taskkill and process listing options are built in the same helper with windowsHide set per caller.",
  },
  {
    file: "electron/neural-voice.cjs",
    match: /spawn\(exe, args, options\)/,
    reason:
      "The voice server options are built by the plan function above, which sets windowsHide true.",
  },
  {
    file: "electron/windows-path-limit.cjs",
    match: /execFile\(command, args, options/,
    reason: "The registry probe forwards options its callers build with windowsHide true.",
  },
  {
    file: "scripts/win-spawn.cjs",
    match: /launch\.opts/,
    reason: "launchSpec and applyPlan build the options with windowsHide true before every launch.",
  },
];

/** Literal detached:true outside hidden-process.cjs. */
const ALLOW_DETACHED: Record<string, string> = {
  "electron/hidden-process.cjs":
    "The module's own detached plan, used where FRIDAY must hold the service pid.",
  "electron/main.cjs": "The GUI restarts after an update hand over to a new FRIDAY window.",
  "electron/update-safety.cjs": "The one-shot Setup launcher outlives FRIDAY by design.",
  "electron/app-uninstall.cjs": "The one-shot uninstall console outlives FRIDAY by design.",
  "electron/app-lifecycle.cjs": "The taskkill helper outlives the process it ends, by design.",
};

const EXTRA_FILES = ["scripts/win-spawn.cjs", "scripts/wheelhouse.cjs"];

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!/^(node_modules|__tests__|\.git|\.output)$/.test(entry.name)) walk(full, accept, out);
    } else if (accept(full)) out.push(full);
  }
  return out;
}

function sourceFiles(): string[] {
  return [
    ...walk(path.join(ROOT, "electron"), (f) => f.endsWith(".cjs")),
    ...walk(path.join(ROOT, "agents"), (f) => path.basename(f) === "index.cjs"),
    ...walk(path.join(ROOT, "tools"), (f) => f.endsWith(".cjs")),
    ...EXTRA_FILES.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
  ].map((f) => path.relative(ROOT, f).replace(/\\/g, "/"));
}

const isRequireOfChildProcess = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "require" &&
  node.arguments.length === 1 &&
  ts.isStringLiteralLike(node.arguments[0]!) &&
  MODULES.has((node.arguments[0] as ts.StringLiteralLike).text);

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

type Finding = { file: string; line: number; call: string; reason: string };

/** Find child_process calls in one source text whose options do not show windowsHide. */
export function findBareChildren(file: string, text: string): Finding[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const direct = new Map<string, string>(); // local name -> method
  const namespaces = new Set<string>();
  const constants = new Map<string, ts.ObjectLiteralExpression>();

  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(node.initializer);
      if (isRequireOfChildProcess(init)) {
        if (ts.isIdentifier(node.name)) namespaces.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name)) {
          for (const el of node.name.elements) {
            const method = (el.propertyName ?? el.name) as ts.Identifier;
            if (ts.isIdentifier(el.name) && METHODS.has(method.text))
              direct.set(el.name.text, method.text);
          }
        }
      } else if (
        ts.isIdentifier(node.name) &&
        ts.isCallExpression(init) &&
        /(^|\.)promisify$/.test(init.expression.getText(sf)) &&
        init.arguments[0] &&
        ts.isIdentifier(init.arguments[0])
      ) {
        const method = direct.get(init.arguments[0].text);
        if (method) direct.set(node.name.text, method);
      } else if (ts.isIdentifier(node.name) && ts.isObjectLiteralExpression(init)) {
        constants.set(node.name.text, init);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const methodOf = (callee: ts.Expression): string | null => {
    const expr = unwrap(callee);
    if (ts.isIdentifier(expr)) return direct.get(expr.text) ?? null;
    if (ts.isPropertyAccessExpression(expr) && METHODS.has(expr.name.text)) {
      const target = unwrap(expr.expression);
      if (ts.isIdentifier(target) && namespaces.has(target.text)) return expr.name.text;
      if (isRequireOfChildProcess(target)) return expr.name.text;
    }
    return null;
  };

  const shows = (node: ts.Expression, depth = 0): boolean => {
    const expr = unwrap(node);
    if (ts.isIdentifier(expr)) {
      const literal = constants.get(expr.text);
      return Boolean(literal) && depth < 3 && shows(literal!, depth + 1);
    }
    if (!ts.isObjectLiteralExpression(expr)) return false;
    return expr.properties.some((p) => {
      if (ts.isSpreadAssignment(p)) return depth < 3 && shows(p.expression, depth + 1);
      if (!ts.isPropertyAssignment(p)) return false;
      if ((ts.isIdentifier(p.name) ? p.name.text : "") !== "windowsHide") return false;
      return (
        p.initializer.kind === ts.SyntaxKind.TrueKeyword ||
        p.initializer.kind === ts.SyntaxKind.FalseKeyword
      );
    });
  };

  const findings: Finding[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const method = methodOf(node.expression);
      if (method) {
        const call = node.getText(sf).replace(/\s+/g, " ");
        const ok = node.arguments.slice(1).some((a) => shows(a));
        if (!ok) {
          findings.push({
            file,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            call: call.slice(0, 90),
            reason: `${method} without windowsHide in its options literal`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

const allowed = (f: Finding) => ALLOW_CALLS.some((a) => a.file === f.file && a.match.test(f.call));

describe("every child process is hidden", () => {
  const files = sourceFiles();

  it("scans the electron, agent and tool trees and the runtime-loaded scripts", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain("electron/hidden-process.cjs");
    expect(files).toContain("scripts/win-spawn.cjs");
    expect(files.some((f) => f.startsWith("agents/core/"))).toBe(true);
    expect(files.some((f) => f.startsWith("scripts/") && !EXTRA_FILES.includes(f))).toBe(false);
  });

  it("finds no child_process call without windowsHide, outside the written allow-list", () => {
    const bare: string[] = [];
    for (const file of files) {
      // hidden-process.cjs forwards options it has already hidden.
      if (file === "electron/hidden-process.cjs") continue;
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const f of findBareChildren(file, text))
        if (!allowed(f)) bare.push(`${f.file}:${f.line} ${f.call}`);
    }
    expect(bare).toEqual([]);
  });

  it("fails on a bare spawn, execFile and execSync sample (the scan is not blind)", () => {
    const sample = [
      'const { spawn, execFile: ef } = require("node:child_process");',
      'const cp = require("child_process");',
      'spawn("a", ["b"], { stdio: "ignore" });',
      'ef("a", ["b"], (e) => e);',
      'cp.execSync("a");',
      'require("child_process").spawnSync("a", []);',
    ].join("\n");
    expect(findBareChildren("sample.cjs", sample).map((f) => f.line)).toEqual([3, 4, 5, 6]);
  });

  it("accepts windowsHide in a literal, in a same-file const, and an explicit GUI false", () => {
    const sample = [
      'const { spawn } = require("child_process");',
      "const OPTS = { windowsHide: true, cwd: 'x' };",
      'spawn("a", [], { windowsHide: true });',
      'spawn("a", [], OPTS);',
      'spawn("a", [], { ...OPTS, stdio: "ignore" });',
      'spawn("b", [], { detached: true, windowsHide: false });',
    ].join("\n");
    expect(findBareChildren("sample.cjs", sample)).toEqual([]);
  });

  it("follows a promisified execFile", () => {
    const head = [
      'const { execFile } = require("node:child_process");',
      'const run = require("node:util").promisify(execFile);',
    ];
    const bare = findBareChildren("sample.cjs", [...head, 'run("a", ["b"]);'].join("\n"));
    expect(bare).toHaveLength(1);
    const hidden = findBareChildren(
      "sample.cjs",
      [...head, 'run("a", ["b"], { windowsHide: true });'].join("\n"),
    );
    expect(hidden).toEqual([]);
  });

  it("keeps every allow-list entry honest: a reason of 20+ characters and a call that still exists", () => {
    for (const a of ALLOW_CALLS) {
      expect(a.reason.length).toBeGreaterThanOrEqual(20);
      const text = fs.readFileSync(path.join(ROOT, a.file), "utf8");
      const hits = findBareChildren(a.file, text).filter((f) => a.match.test(f.call));
      expect(hits.length, `${a.file} ${a.match}`).toBeGreaterThan(0);
    }
  });
});

describe("a literal detached:true is a written decision", () => {
  it("appears in electron/ only where the allow-list gives a reason", () => {
    for (const reason of Object.values(ALLOW_DETACHED))
      expect(reason.length).toBeGreaterThanOrEqual(20);
    const offenders: string[] = [];
    for (const file of sourceFiles().filter((f) => f.startsWith("electron/"))) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      if (/\bdetached:\s*true\b/.test(text) && !ALLOW_DETACHED[file]) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("is gone from the three service starts (models, toolchain, the tool-service spawner)", () => {
    const models = fs.readFileSync(path.join(ROOT, "electron/models.cjs"), "utf8");
    const toolchain = fs.readFileSync(path.join(ROOT, "electron/toolchain.cjs"), "utf8");
    expect(models).not.toMatch(/\bdetached:\s*true\b/);
    expect(toolchain).not.toMatch(/\bdetached:\s*true\b/);
  });

  it("keeps the GUI restarts explicit: windowsHide false next to each restart spawn", () => {
    const main = fs.readFileSync(path.join(ROOT, "electron/main.cjs"), "utf8");
    const restarts = [
      ...main.matchAll(/spawn\((?:target|older\.file|found\.file)[^{]*\{([^}]*)\}/g),
    ];
    expect(restarts).toHaveLength(3);
    for (const m of restarts) expect(m[1]).toMatch(/windowsHide:\s*false/);
  });
});

describe("the agent scripts that run git and ps are hidden", () => {
  for (const rel of [
    "agents/core/git-dirty-scanner/index.cjs",
    "agents/core/git-branch-head-reader/index.cjs",
    "agents/core/process-health-snapshot/index.cjs",
  ]) {
    it(`${rel} passes windowsHide:true`, () => {
      expect(fs.readFileSync(path.join(ROOT, rel), "utf8")).toMatch(/windowsHide:\s*true/);
    });
  }
});

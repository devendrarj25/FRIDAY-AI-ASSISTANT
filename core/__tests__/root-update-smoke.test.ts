/**
 * scripts/root-update-smoke.cjs against a throwaway repository in a temp folder: the happy update, the diverged
 * refusal (exit 3, safety ref kept) and the owner-file collision (exit 4). The checkout under test is never touched.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const smoke = require_(path.join(ROOT, "scripts", "root-update-smoke.cjs")) as {
  runSmoke: (options: Record<string, string | boolean>) => {
    ok: boolean;
    base: string;
    head: string;
    baseFrom?: string;
    work?: string;
    cases: { name: string; pass: boolean; problems: string[]; exit?: number; mergeExit?: number }[];
  };
  parseArgs: (argv: string[]) => Record<string, unknown>;
};

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-root-smoke-"));
afterAll(() => removeTemp(sandbox));

function git(cwd: string, ...args: string[]) {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=owner",
      "-c",
      "user.email=owner@users.noreply.github.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root: string, rel: string, text: string) {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A repository with a base commit and a head commit that adds, changes and keeps files. */
function throwaway(name: string) {
  const repo = path.join(sandbox, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  // The markers of a FRIDAY source archive, so the archive route accepts a zip of this repository.
  write(repo, "package.json", '{"name":"friday","version":"1.0.0"}\n');
  write(repo, "electron/main.cjs", "// marker\n");
  write(repo, "scripts/update-root.cjs", "// marker\n");
  write(repo, "src/app.txt", "one\n");
  write(repo, "src/keep.txt", "kept\n");
  write(repo, "conversations/active/.gitkeep", "");
  write(
    repo,
    "config/friday-version.json",
    '{"major":1,"minor":2,"patch":5,"revision":8,"fourPart":true}\n',
  );
  write(
    repo,
    ".gitignore",
    "/database/*.sqlite3\n/models/*.gguf\nnode_modules\nbackup/**\n/system/update-record.json*\n/system/update.lock*\n",
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "chore: base");
  const base = git(repo, "rev-parse", "HEAD");
  write(repo, "src/app.txt", "two\n");
  write(repo, "src/new.txt", "added by head\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "feat: head");
  const head = git(repo, "rev-parse", "HEAD");
  return { repo, base, head };
}

describe("root update smoke", () => {
  it("passes the update, diverged and collision cases against a throwaway repository and leaves the checkout alone", () => {
    const { repo, base, head } = throwaway("happy");
    const refsBefore = git(repo, "for-each-ref");
    const statusBefore = git(repo, "status", "--porcelain");
    const report = smoke.runSmoke({
      repo,
      base,
      head,
      work: path.join(sandbox, "work-happy"),
      engine: path.join(ROOT, "scripts", "update-root.cjs"),
    });
    expect(report.cases.map((item) => [item.name, item.pass, item.problems])).toEqual([
      ["update", true, []],
      ["diverged", true, []],
      ["collision", true, []],
      ["archive", true, []],
    ]);
    expect(report.cases[3]?.exit).toBe(0);
    expect(report.cases[0]?.exit).toBe(0);
    expect(report.cases[1]?.exit).toBe(3);
    expect(report.cases[1]?.mergeExit).toBe(3);
    expect(report.cases[2]?.exit).toBe(4);
    expect(report.ok).toBe(true);
    expect(git(repo, "for-each-ref")).toBe(refsBefore);
    expect(git(repo, "status", "--porcelain")).toBe(statusBefore);
    expect(fs.existsSync(path.join(repo, "backup"))).toBe(false);
  }, 240_000);

  it("needs no git identity of the host: a runner with no user.name and user.email still reaches the real merge", () => {
    const { repo, base, head } = throwaway("no-identity");
    const empty = fs.mkdtempSync(path.join(sandbox, "empty-home-"));
    const saved = { ...process.env };
    try {
      for (const key of [
        "GIT_AUTHOR_NAME",
        "GIT_AUTHOR_EMAIL",
        "GIT_COMMITTER_NAME",
        "GIT_COMMITTER_EMAIL",
        "EMAIL",
      ])
        delete process.env[key];
      Object.assign(process.env, {
        HOME: empty,
        USERPROFILE: empty,
        XDG_CONFIG_HOME: empty,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(empty, "no-such-gitconfig"),
      });
      const report = smoke.runSmoke({
        repo,
        base,
        head,
        work: path.join(sandbox, "work-no-identity"),
        engine: path.join(ROOT, "scripts", "update-root.cjs"),
      });
      const diverged = report.cases.find((item) => item.name === "diverged");
      expect(diverged?.problems).toEqual([]);
      expect(diverged?.pass).toBe(true);
      expect(diverged?.exit).toBe(3);
      expect(diverged?.mergeExit).toBe(3);
      expect(report.ok).toBe(true);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  }, 240_000);

  it("fails a case that breaks the contract: an engine that deletes the owner's data does not pass", () => {
    const { repo, base, head } = throwaway("broken");
    const engine = path.join(sandbox, "broken-engine.cjs");
    // Same exit codes as the real engine, but it removes the seeded database: the smoke must catch it.
    fs.writeFileSync(
      engine,
      [
        'const fs = require("node:fs"); const path = require("node:path");',
        "const root = process.argv[process.argv.indexOf('--root') + 1];",
        "const branch = process.argv[process.argv.indexOf('--branch') + 1];",
        "const { spawnSync } = require('node:child_process');",
        "for (const f of fs.readdirSync(path.join(root, 'database'))) fs.rmSync(path.join(root, 'database', f));",
        "spawnSync('git', ['merge', '--ff-only', 'origin/' + branch], { cwd: root });",
        "console.log(JSON.stringify({ type: 'result', code: 0, message: 'ok' }));",
      ].join("\n"),
    );
    const report = smoke.runSmoke({
      repo,
      base,
      head,
      work: path.join(sandbox, "work-broken"),
      engine,
    });
    const update = report.cases.find((item) => item.name === "update");
    expect(report.ok).toBe(false);
    expect(update?.pass).toBe(false);
    expect(update?.problems.join("\n")).toMatch(/database\/friday\.sqlite3 was deleted/);
  }, 240_000);

  it("refuses a bad argument list and a non-empty work folder, exit 2, without running anything", () => {
    const engine = path.join(ROOT, "scripts", "update-root.cjs");
    const cli = (args: string[]) =>
      spawnSync(
        process.execPath,
        [path.join(ROOT, "scripts", "root-update-smoke.cjs"), "--engine", engine, ...args],
        { encoding: "utf8" },
      );
    const { repo, base, head } = throwaway("args");
    expect(cli(["--bogus"]).status).toBe(2);
    expect(
      cli(["--repo", repo, "--base", "main", "--head", head, "--work", path.join(sandbox, "w")])
        .status,
    ).toBe(2);
    const full = path.join(sandbox, "full");
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, "x"), "x");
    const notEmpty = cli(["--repo", repo, "--base", base, "--head", head, "--work", full]);
    expect(notEmpty.status).toBe(2);
    expect(notEmpty.stderr).toContain("::error title=Root update smoke::");
    expect(notEmpty.stderr).toContain("not empty");
    // head must descend from base
    const reversed = cli([
      "--repo",
      repo,
      "--base",
      head,
      "--head",
      base,
      "--work",
      path.join(sandbox, "w2"),
    ]);
    expect(reversed.status).toBe(2);
    expect(reversed.stderr).toContain("ancestor");
  });

  it("base equal to head (a release or manual run) updates from head^, and a root commit says there is no parent", () => {
    const { repo, base, head } = throwaway("same");
    const engine = path.join(sandbox, "ok-engine.cjs");
    fs.writeFileSync(
      engine,
      "console.log(JSON.stringify({ type: 'result', code: 0, message: 'ok' }));\n",
    );
    const report = smoke.runSmoke({
      repo,
      base: head,
      head,
      work: path.join(sandbox, "w-same"),
      engine,
    });
    expect(report.base).toBe(base);
    expect(report.head).toBe(head);
    expect(report.baseFrom).toBe("head^");
    const cli = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "root-update-smoke.cjs"),
        "--engine",
        engine,
        "--repo",
        repo,
        "--base",
        base,
        "--head",
        base,
        "--work",
        path.join(sandbox, "w-root"),
      ],
      { encoding: "utf8" },
    );
    expect(cli.status).toBe(2);
    expect(cli.stderr).toContain("no parent");
  }, 120_000);

  it("--work-temp runs in a fresh temp folder and removes it, so two runs in a row both start", () => {
    const { repo, base, head } = throwaway("twice");
    const engine = path.join(sandbox, "quick-engine.cjs");
    fs.writeFileSync(
      engine,
      "console.log(JSON.stringify({ type: 'result', code: 0, message: 'ok' }));\n",
    );
    expect(smoke.parseArgs(["--work-temp"])).toMatchObject({ workTemp: true });
    const first = smoke.runSmoke({ repo, base, head, workTemp: true, engine });
    const second = smoke.runSmoke({ repo, base, head, workTemp: true, engine });
    expect(first.cases.length).toBeGreaterThanOrEqual(4);
    expect(second.cases.length).toBe(first.cases.length);
    expect(first.work).toBeTruthy();
    expect(first.work).not.toBe(second.work);
    expect(fs.existsSync(String(first.work))).toBe(false);
    expect(fs.existsSync(String(second.work))).toBe(false);
  }, 120_000);

  it("uses the engine's own --remote-name seam and never the official-repository bypass", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts", "root-update-smoke.cjs"), "utf8");
    expect(source).toContain('"--remote-name"');
    expect(source).not.toMatch(/"--remote"[,\s]/);
    expect(source).not.toContain("--force");
    expect(source).not.toMatch(/\bgit\(repo, \[\s*"(?:commit|reset|checkout|clean)/);
  });
});

/**
 * `npm run pr:status` is read-only: it parses what GitHub returned and never starts, reruns or
 * cancels anything. The parser and the verdict are pure and tested on a fixture log.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const status = require("../../scripts/pr-status.cjs") as {
  parseLog: (text: string) => { errors: string[]; failedTests: string[] };
  pickRun: (runs: unknown[], sha: string) => { id: number } | null;
  summarizeJobs: (jobs: unknown[]) => Array<{ name: string; state: string; failedSteps: string[] }>;
  verdict: (run: unknown, sha: string) => { ok: boolean; text: string };
  main: (
    argv: string[],
    io: { log: (line: string) => void; spawn: (cmd: string, args: string[]) => unknown },
  ) => number;
};

const ESC = String.fromCharCode(27);
const LOG = [
  "﻿2026-12-13T04:30:12.1082255Z some output",
  `2026-12-13T04:30:12.1082255Z ${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m core/__tests__/stop-child.test.ts${ESC}[2m > ${ESC}[22mstopChild > ends the whole tree`,
  "2026-12-13T04:30:12.1172454Z FAIL core/__tests__/stop-child.test.ts > stopChild > ends the whole tree",
  "2026-12-13T04:35:34.2593798Z ##[error]title strip: expected 1 call, got 2",
  "2026-12-13T04:35:34.3689887Z ##[error]Process completed with exit code 1.",
  "2026-12-13T04:35:34.3689887Z × sleeping  FAILED (exit 124) after 2s",
].join("\n");

describe("pr:status log parser", () => {
  it("keeps the failing test names and the error annotations, once each, without colour codes", () => {
    const parsed = status.parseLog(LOG);
    expect(parsed.failedTests).toEqual([
      "core/__tests__/stop-child.test.ts > stopChild > ends the whole tree",
    ]);
    expect(parsed.errors).toEqual(["title strip: expected 1 call, got 2"]);
  });
});

describe("pr:status verdict", () => {
  const runs = [
    { id: 3, head_sha: "bbb", status: "completed", conclusion: "failure" },
    { id: 2, head_sha: "aaa", status: "completed", conclusion: "success" },
  ];

  it("prefers the run on this HEAD and fails only a failed run on this HEAD", () => {
    expect(status.pickRun(runs, "aaa")?.id).toBe(2);
    expect(status.pickRun(runs, "zzz")?.id).toBe(3);
    expect(status.verdict(runs[1], "aaa")).toMatchObject({ ok: true });
    expect(status.verdict(runs[0], "bbb")).toMatchObject({ ok: false });
    const other = status.verdict(runs[0], "ccc");
    expect(other.text).toContain("NOT this HEAD");
    expect(status.verdict(null, "aaa").ok).toBe(true);
    expect(status.verdict({ head_sha: "a", status: "in_progress" }, "a").ok).toBe(true);
  });

  it("lists each job with its conclusion and failing step names", () => {
    const rows = status.summarizeJobs([
      { name: "static", id: 1, status: "completed", conclusion: "success", steps: [] },
      {
        name: "tests-windows (1)",
        id: 2,
        status: "completed",
        conclusion: "failure",
        steps: [
          { name: "Run tests", conclusion: "failure" },
          { name: "Fetch", conclusion: "success" },
        ],
      },
      { name: "kernel", id: 3, status: "in_progress", steps: [] },
    ]);
    expect(rows.map((row) => row.state)).toEqual(["success", "failure", "in_progress"]);
    expect(rows[1]!.failedSteps).toEqual(["Run tests"]);
  });
});

describe("pr:status is read-only", () => {
  it("only ever calls gh api with GET-style paths and never a write verb or workflow action", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/pr-status.cjs"), "utf8");
    expect(source).not.toMatch(/-X\s*(POST|PUT|PATCH|DELETE)/i);
    expect(source).not.toMatch(/\/(dispatches|rerun|cancel|rerun-failed-jobs|approve)\b/);
    expect(source).not.toMatch(/gh["'],\s*\[\s*["'](run|workflow|pr)["']/);
  });

  it("degrades to a notice with exit 0 when GitHub cannot be read", () => {
    const lines: string[] = [];
    const spawn = (cmd: string, args: string[]) => {
      if (cmd === "git" && args[0] === "remote") {
        return { status: 0, stdout: "https://github.com/o/r\n" };
      }
      if (cmd === "git") return { status: 0, stdout: "x\n" };
      return { status: 1, stderr: "error connecting to api.github.com" };
    };
    expect(status.main([], { log: (l) => lines.push(l), spawn })).toBe(0);
    expect(lines.join("\n")).toContain("NOTICE");
  });

  it("exits 1 for a failed run on this HEAD and reads each failed job log with --logs", () => {
    const lines: string[] = [];
    const calls: string[] = [];
    const spawn = (cmd: string, args: string[]) => {
      if (cmd === "git") {
        return { status: 0, stdout: args[0] === "remote" ? "git@github.com:o/r.git\n" : "abc\n" };
      }
      const url = args[1]!;
      calls.push(url);
      if (url.includes("/workflows/")) {
        return {
          status: 0,
          stdout: JSON.stringify({
            workflow_runs: [{ id: 9, head_sha: "abc", status: "completed", conclusion: "failure" }],
          }),
        };
      }
      if (url.endsWith("/logs")) return { status: 0, stdout: LOG };
      return {
        status: 0,
        stdout: JSON.stringify({
          jobs: [{ name: "static", id: 5, status: "completed", conclusion: "failure", steps: [] }],
        }),
      };
    };
    expect(status.main(["--logs"], { log: (l) => lines.push(l), spawn })).toBe(1);
    expect(calls.some((url) => url.endsWith("/jobs/5/logs"))).toBe(true);
    expect(lines.join("\n")).toContain("FAIL core/__tests__/stop-child.test.ts");
  });
});

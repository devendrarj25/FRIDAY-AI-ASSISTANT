/**
 * A failed suite must name the test, the first assertion, and a reproduction
 * command. The summary never prints a token or a signed upload URL.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const summary = require_(path.resolve(__dirname, "../../scripts/vitest-failure-summary.cjs")) as {
  redact: (value: string) => string;
  summarizeVitest: (report: unknown) => { fullName: string; line: string; reproduce: string }[];
  summarizePipeline: (report: unknown) => { name: string; detail: string }[];
  report: (
    argv: string[],
    env: NodeJS.ProcessEnv,
    io: { log: (line: string) => void; error: (line: string) => void },
  ) => {
    text: string;
    osDependent: { both: string[]; onlyFirst: string[]; onlySecond: string[] } | null;
  };
};

describe("hosted failure summary", () => {
  it("names the failed test, the assertion, and the reproduction command", () => {
    const failed = summary.summarizeVitest({
      testResults: [
        {
          name: "core/__tests__/release-resume.test.ts",
          assertionResults: [
            {
              status: "failed",
              title: "publishes a merged unpublished line",
              fullName: "FRIDAY Release resume publishes a merged unpublished line",
              failureMessages: [
                "AssertionError: expected 'prepare' to be 'publish'\n    at release-resume.test.ts:80",
              ],
            },
            { status: "passed", title: "passes", failureMessages: [] },
          ],
        },
      ],
    });
    expect(failed).toHaveLength(1);
    expect(failed[0]?.fullName).toContain("publishes a merged unpublished line");
    expect(failed[0]?.line).toContain("expected 'prepare' to be 'publish'");
    expect(failed[0]?.reproduce).toContain("core/__tests__/release-resume.test.ts");
    expect(failed[0]?.reproduce).toContain("publishes a merged unpublished line");
    const phases = summary.summarizePipeline({
      phases: [
        { name: "verify-artifacts", status: "failed", detail: "python-embed is missing" },
        { name: "package", status: "ok", detail: "packed" },
      ],
    });
    expect(phases.map((phase) => phase.name)).toEqual(["verify-artifacts"]);
    expect(phases[0]?.detail).toContain("python-embed is missing");
  });

  it("redacts secrets and does not print a signed URL", () => {
    expect(summary.redact("token ghp_abc1234567890 end")).toBe("token [redacted] end");
    expect(summary.redact("CERTIFICATE_PASSWORD=hunter2")).toContain("[redacted]");
    expect(summary.redact("ACTIONS_RUNTIME_TOKEN=runtime-token-sentinel")).toBe("[redacted]");
    expect(summary.redact("PUT https://results.example/upload?sig=abcdefghij")).not.toContain(
      "sig=abcdefghij",
    );
  });

  it("carries no artifact upload client: the job summary is the only report channel", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../scripts/vitest-failure-summary.cjs"),
      "utf8",
    );
    expect(source).not.toMatch(/uploadReports|zipStored|backendIds|twirp|fetch\(/i);
    expect(Object.keys(summary)).not.toContain("uploadReports");
  });

  it("writes a job summary from a temporary report", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-summary-"));
    const report = path.join(dir, "vitest.json");
    const step = path.join(dir, "summary.md");
    writeFileSync(
      report,
      JSON.stringify({
        testResults: [
          {
            name: "core/__tests__/sample.test.ts",
            assertionResults: [
              {
                status: "failed",
                title: "keeps the pack",
                fullName: "pack keeps the pack",
                failureMessages: [
                  "AssertionError: expected pack.bin\nGITHUB_TOKEN=ghp_shouldnotprint",
                ],
              },
            ],
          },
        ],
      }),
    );
    const lines: string[] = [];
    const printed = summary.report(
      [report, "--pipeline", path.join(dir, "missing.json")],
      {
        GITHUB_STEP_SUMMARY: step,
      },
      {
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      },
    );
    expect(printed.text).toContain("keeps the pack");
    expect(printed.text).not.toContain("ghp_");
    expect(readFileSync(step, "utf8")).toContain("keeps the pack");
    expect(lines.join("\n")).toContain("::error");
    removeTemp(dir);
  });
});

describe("failure summary shard outputs", () => {
  const fail = (file: string, ...titles: string[]) => ({
    name: file,
    assertionResults: titles.map((title) => ({
      status: "failed",
      title,
      fullName: `${file} ${title}`,
      failureMessages: [`AssertionError: expected ${title}`],
    })),
  });
  const write = (dir: string, name: string, results: unknown[]) => {
    const file = path.join(dir, name);
    writeFileSync(file, JSON.stringify({ testResults: results }));
    return file;
  };
  const run = (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    const lines: string[] = [];
    const out = summary.report(argv, env, {
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });
    return { out, lines };
  };

  it("writes the top N failing names under the key it is given, one key per shard", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-summary-out-"));
    const github = path.join(dir, "github-output");
    const one = write(dir, "one.json", [fail("a.test.ts", "first", "second", "third")]);
    const two = write(dir, "two.json", [fail("b.test.ts", "only")]);
    run([one, "--top", "2", "--github-output", "--key", "failures_1"], {
      GITHUB_OUTPUT: github,
    });
    run([two, "--top", "2", "--github-output", "--key", "failures_2"], {
      GITHUB_OUTPUT: github,
    });
    const text = readFileSync(github, "utf8");
    expect(text).toContain("failures_1=a.test.ts first | a.test.ts second\n");
    expect(text).not.toContain("third");
    expect(text).toContain("failures_2=b.test.ts only\n");
    removeTemp(dir);
  });

  it("writes an empty value when nothing failed and keeps the default output", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-summary-empty-"));
    const github = path.join(dir, "github-output");
    const clean = write(dir, "clean.json", [{ name: "c.test.ts", assertionResults: [] }]);
    const { out, lines } = run([clean, "--github-output", "--key", "failures_3"], {
      GITHUB_OUTPUT: github,
    });
    expect(readFileSync(github, "utf8")).toBe("failures_3=\n");
    expect(out.text).toContain("No failed Vitest assertion");
    const plain = run([clean]);
    expect(plain.out.text).toBe(out.text);
    expect(plain.lines.some((line) => line.startsWith("failures_"))).toBe(false);
    expect(lines.length).toBeGreaterThan(0);
    removeTemp(dir);
  });

  it("never lets a test name inject a second output line or print a secret", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-summary-inject-"));
    const github = path.join(dir, "github-output");
    const evil = write(dir, "evil.json", [fail("e.test.ts", "x\nother=pwned ghp_abcdefghijk1234")]);
    run([evil, "--github-output", "--key", "failures_4"], { GITHUB_OUTPUT: github });
    const text = readFileSync(github, "utf8");
    expect(text.trim().split("\n")).toHaveLength(1);
    expect(text).not.toContain("ghp_");
    removeTemp(dir);
  });

  it("says whether a failure depends on the operating system when two reports are passed", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-summary-os-"));
    const linux = write(dir, "linux.json", [
      fail("same.test.ts", "both"),
      fail("l.test.ts", "lin"),
    ]);
    const win = write(dir, "win.json", [fail("same.test.ts", "both"), fail("w.test.ts", "win")]);
    const { out } = run([linux, win]);
    expect(out.osDependent).toEqual({
      both: ["same.test.ts both"],
      onlyFirst: ["l.test.ts lin"],
      onlySecond: ["w.test.ts win"],
    });
    expect(out.text).toContain("OS-dependent");
    const single = run([linux]);
    expect(single.out.osDependent).toBeNull();
    removeTemp(dir);
  });
});

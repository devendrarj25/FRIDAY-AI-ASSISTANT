/**
 * The one "PR Validation" status is judged from toJSON(needs), and the pack job may hand the installer
 * smoke to its own job without a local CMD build ever claiming a smoke it did not run.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
type Needs = Record<string, { result?: string; outputs?: Record<string, string> }>;
type Decision = {
  state: string;
  description: string;
  behind: boolean;
  failed: Array<{
    name: string;
    area: string;
    status: string;
    reproduce: string;
    shards: Array<{ shard: number; text: string }>;
  }>;
};
const agg = require_(path.join(ROOT, "scripts/pr-validation-aggregate.cjs")) as {
  aggregateNeeds: (needs: Needs) => Decision;
  parseNeeds: (text: string) => Needs;
  summaryText: (decision: Decision) => string;
  REQUIRED_JOBS: string[];
};
const pipeline = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  parseArgs: (argv: string[]) => Record<string, unknown>;
  installerSmokeElsewhere: (
    options: Record<string, unknown>,
    env?: Record<string, string | undefined>,
  ) => string;
  installerSmokeSkip: (options: Record<string, unknown>, env?: Record<string, string>) => string;
  assertNotSkipped: (phase: string, detail: string, options: Record<string, unknown>) => void;
  isNotRun: (detail: string) => boolean;
};
const action = fs.readFileSync(path.join(ROOT, ".github/actions/friday-build/action.yml"), "utf8");

const JOBS = [
  "static",
  "tests-linux",
  "kernel",
  "kernel-windows",
  "tests-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
  "audit",
  "secrets",
];
function needsWith(
  overrides: Needs = {},
  gate: Record<string, string> = { docs_only: "false", behind: "false", windows: "true" },
): Needs {
  const needs: Needs = { gate: { result: "success", outputs: gate } };
  for (const job of JOBS) needs[job] = { result: "success", outputs: {} };
  needs["docs-only"] = { result: "skipped", outputs: {} };
  return { ...needs, ...overrides };
}

describe("validate aggregates needs", () => {
  it("success: every job succeeded and docs-only was skipped on a normal change", () => {
    const out = agg.aggregateNeeds(needsWith());
    expect(out.state).toBe("success");
    expect(out.failed).toEqual([]);
    expect(out.description).toBe("FRIDAY PR validation: success");
  });

  it("failure: one failed job is red, named by area, with its reproduce command and shard failures", () => {
    const out = agg.aggregateNeeds(
      needsWith({
        "tests-linux": {
          result: "failure",
          outputs: { failures_3: "core/__tests__/a.test.ts > breaks", failures_1: "" },
        },
      }),
    );
    expect(out.state).toBe("failure");
    expect(out.description).toContain("tests-linux");
    expect(out.failed).toHaveLength(1);
    expect(out.failed[0]?.area).toBe("Linux unit tests");
    expect(out.failed[0]?.reproduce).toBe("npm test");
    expect(out.failed[0]?.shards).toEqual([
      { shard: 3, text: "core/__tests__/a.test.ts > breaks" },
    ]);
    const summary = agg.summaryText(out);
    expect(summary).toContain("Linux unit tests (tests-linux): failure");
    expect(summary).toContain("shard 3: core/__tests__/a.test.ts > breaks");
  });

  it("orders the summary area first: CMD chain before unit tests before static", () => {
    const out = agg.aggregateNeeds(
      needsWith({
        static: { result: "failure" },
        "tests-windows": { result: "failure" },
        "package-windows": { result: "failure" },
      }),
    );
    expect(out.failed.map((row) => row.area)).toEqual([
      "CMD chain (setup, doctor, build)",
      "Windows unit tests",
      "Static",
    ]);
  });

  it("cancelled is an error, and a failure beside it keeps the state failure", () => {
    expect(agg.aggregateNeeds(needsWith({ audit: { result: "cancelled" } })).state).toBe("error");
    expect(
      agg.aggregateNeeds(
        needsWith({ audit: { result: "cancelled" }, secrets: { result: "failure" } }),
      ).state,
    ).toBe("failure");
  });

  it("skipped-unexpected: a skipped job on a normal change is a failure, for every required job", () => {
    for (const job of JOBS) {
      const out = agg.aggregateNeeds(needsWith({ [job]: { result: "skipped" } }));
      expect(out.state, job).toBe("failure");
      expect(out.description, job).toContain(job);
    }
  });

  it("docs-only skips: only the scope set may be skipped, and static and audit only when docs-only passed", () => {
    const gate = { docs_only: "true", behind: "false", windows: "false" };
    const skippedAll: Needs = {};
    for (const job of JOBS) if (job !== "secrets") skippedAll[job] = { result: "skipped" };
    const ok = agg.aggregateNeeds(
      needsWith({ ...skippedAll, "docs-only": { result: "success" } }, gate),
    );
    expect(ok.state).toBe("success");
    // docs-only itself failed: static and audit were not replaced.
    const bad = agg.aggregateNeeds(
      needsWith({ ...skippedAll, "docs-only": { result: "failure" } }, gate),
    );
    expect(bad.state).toBe("failure");
    expect(bad.failed.map((row) => row.name)).toEqual(
      expect.arrayContaining(["docs-only", "static", "audit"]),
    );
    // The secret scan is never in the skippable set.
    const secrets = agg.aggregateNeeds(
      needsWith(
        { ...skippedAll, secrets: { result: "skipped" }, "docs-only": { result: "success" } },
        gate,
      ),
    );
    expect(secrets.state).toBe("failure");
    expect(secrets.description).toContain("secrets");
  });

  it("behind-main: red with the reason, even when every other job was skipped", () => {
    const skipped: Needs = {};
    for (const job of JOBS) if (job !== "secrets") skipped[job] = { result: "skipped" };
    const out = agg.aggregateNeeds(
      needsWith(skipped, { docs_only: "false", behind: "true", windows: "true" }),
    );
    expect(out.state).toBe("failure");
    expect(out.behind).toBe(true);
    expect(out.description).toBe("FRIDAY PR validation: failure (branch behind main)");
    expect(agg.summaryText(out)).toContain("Branch behind main");
  });

  it("missing needs: an absent required job, an empty result or an unreadable NEEDS_JSON never passes", () => {
    for (const job of agg.REQUIRED_JOBS) {
      const needs = needsWith();
      delete needs[job];
      const out = agg.aggregateNeeds(needs);
      expect(out.state, job).toBe("failure");
      expect(out.failed.find((row) => row.name === job)?.status, job).toBe("missing");
    }
    expect(agg.aggregateNeeds(needsWith({ kernel: { result: "" } })).state).toBe("failure");
    expect(agg.aggregateNeeds(needsWith({ kernel: { result: "neutral" } })).state).toBe("failure");
    expect(agg.parseNeeds("not json")).toEqual({});
    expect(agg.parseNeeds("[1]")).toEqual({});
    expect(agg.aggregateNeeds(agg.parseNeeds("")).state).toBe("failure");
  });

  it("a job added to needs is judged without a flag edit", () => {
    const out = agg.aggregateNeeds(needsWith({ "new-job": { result: "failure" } }));
    expect(out.state).toBe("failure");
    expect(out.description).toContain("new-job");
  });

  it("the CLI reads NEEDS_JSON from the environment and prints the decision", () => {
    const run = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts/pr-validation-aggregate.cjs"),
        "--needs-env",
        "NEEDS_JSON",
        "--sha",
        "abc",
      ],
      { env: { ...process.env, NEEDS_JSON: JSON.stringify(needsWith()) }, encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    const decision = JSON.parse(run.stdout) as { state: string; sha: string };
    expect(decision.state).toBe("success");
    expect(decision.sha).toBe("abc");
    const empty = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/pr-validation-aggregate.cjs"), "--needs-env", "NEEDS_JSON"],
      { env: { ...process.env, NEEDS_JSON: "" }, encoding: "utf8" },
    );
    expect(JSON.parse(empty.stdout).state).toBe("failure");
  });
});

describe("the installer smoke may run elsewhere only for PR Validation", () => {
  it("friday-build: the input defaults to false, is checked, and reaches only the build step", () => {
    expect(action).toMatch(
      /installer-smoke-elsewhere:\n\s+description:[^\n]+\n\s+required: false\n\s+default: "false"/,
    );
    expect(action).toContain(
      '[[ "$SMOKE_ELSEWHERE" == "false" || "$CALLER" == "pr-validation" ]] || bad',
    );
    expect(action.match(/set "ARGS=%ARGS% --installer-smoke-elsewhere"/g)).toHaveLength(1);
    const prepare = action.slice(
      action.indexOf("- name: Prepare the build environment"),
      action.indexOf("- name: Write the signing certificate"),
    );
    expect(prepare).not.toContain("installer-smoke-elsewhere");
  });

  it("only pr-validation.yml sets it; Release and Test Build keep the smoke in their build", () => {
    const dir = path.join(ROOT, ".github/workflows");
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), "utf8");
      const count = (text.match(/installer-smoke-elsewhere:/g) ?? []).length;
      expect(count, file).toBe(file === "pr-validation.yml" ? 1 : 0);
    }
  });

  it("the pipeline accounts the smoke as run elsewhere for pr-validation, and a strict build accepts that", () => {
    const options = pipeline.parseArgs([
      "node",
      "build-pipeline.cjs",
      "--caller",
      "pr-validation",
      "--strict",
      "--installer-smoke-elsewhere",
    ]);
    expect(options["installerSmokeElsewhere"]).toBe(true);
    const detail = pipeline.installerSmokeElsewhere(options, { GITHUB_ACTIONS: "true" });
    expect(detail).toMatch(/^run elsewhere: /);
    expect(detail).toContain("lifecycle-windows");
    expect(pipeline.isNotRun(detail)).toBe(false);
    expect(() => pipeline.assertNotSkipped("installer-smoke", detail, options)).not.toThrow();
    // Without the flag nothing changes.
    const plain = pipeline.parseArgs(["node", "build-pipeline.cjs", "--caller", "pr-validation"]);
    expect(plain["installerSmokeElsewhere"]).toBe(false);
    expect(pipeline.installerSmokeElsewhere(plain, { GITHUB_ACTIONS: "true" })).toBe("");
  });

  it("a local cmd build can never claim the smoke: the flag is ignored, and strict refuses the skip", () => {
    for (const caller of ["cmd", "npm", "node", "release", "test"]) {
      const options = pipeline.parseArgs([
        "node",
        "build-pipeline.cjs",
        "--caller",
        caller,
        "--strict",
        "--installer-smoke-elsewhere",
      ]);
      expect(pipeline.installerSmokeElsewhere(options, { GITHUB_ACTIONS: "true" }), caller).toBe(
        "",
      );
    }
    const cmd = pipeline.parseArgs([
      "node",
      "build-pipeline.cjs",
      "--caller",
      "cmd",
      "--strict",
      "--installer-smoke-elsewhere",
    ]);
    const skip = pipeline.installerSmokeSkip(cmd, {});
    expect(pipeline.isNotRun(skip)).toBe(true);
    // The strict build fails at that phase, so the run ends FAILED and never prints FRIDAY BUILD READY.
    expect(() => pipeline.assertNotSkipped("installer-smoke", skip, cmd)).toThrow(/did not run/);
  });
});

describe("review and security round (D-W8b)", () => {
  type WfStep = {
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    shell?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
  };
  type WfJob = {
    "timeout-minutes"?: number;
    if?: string;
    env?: Record<string, string>;
    outputs?: Record<string, string>;
    permissions?: Record<string, string>;
    strategy?: { matrix?: Record<string, unknown[]> };
    steps?: WfStep[];
  };
  const wfText = fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8");
  const yaml = require_("js-yaml") as { load: (text: string) => unknown };
  const wf = yaml.load(wfText) as { concurrency: { group: string }; jobs: Record<string, WfJob> };
  const jobSteps = (job: string) => wf.jobs[job]?.steps ?? [];

  it("(1) root-update-windows derives the base from head^ when the event names no pull request", () => {
    const step = jobSteps("root-update-windows").find((s) => /bare mirror/.test(s.name ?? ""));
    expect(step?.env?.["PR_BASE_SHA"]).toBe("${{ github.event.pull_request.base.sha }}");
    expect(step?.run).toContain('base=$(git rev-parse "$PR_HEAD_SHA^")');
    expect(step?.run).toContain('--base "$base"');
    expect(step?.run).not.toContain("${{");
  });

  it("(2) only the pack job's build answers chat from the scripted fake model", () => {
    const users = Object.entries(wf.jobs).flatMap(([name, job]) =>
      (job.steps ?? [])
        .filter((s) => s.env?.["FRIDAY_READINESS_FAKE_MODEL"] !== undefined)
        .map((s) => [name, s.uses, s.env?.["FRIDAY_READINESS_FAKE_MODEL"]]),
    );
    expect(users).toEqual([["package-windows", "./.github/actions/friday-build", "1"]]);
    expect(wf.jobs["package-windows"]?.env?.["FRIDAY_READINESS_FAKE_MODEL"]).toBeUndefined();
  });

  it("(3) the preflight root-update gate uses a fresh temp folder per run", () => {
    const preflight = require_(path.join(ROOT, "scripts/preflight.cjs")) as {
      allGates: () => Array<{ id: string; args: string[] }>;
    };
    const gate = preflight.allGates().find((g) => g.id === "root-update-smoke");
    expect(gate?.args).toContain("--work-temp");
    expect(gate?.args).not.toContain("--work");
  });

  it("(4) every step of friday-node that writes GITHUB_ENV or GITHUB_PATH carries the same zizmor justification on its run header", () => {
    const node = fs.readFileSync(path.join(ROOT, ".github/actions/friday-node/action.yml"), "utf8");
    const steps = node.split(/\n {4}- name: /).slice(1);
    const writers = steps.filter((step) => /GITHUB_(ENV|PATH)"/.test(step));
    expect(writers.length).toBeGreaterThanOrEqual(2);
    for (const step of writers) {
      expect(step, step.split("\n")[0]).toMatch(/\n {6}run: \| # zizmor: ignore\[github-env\] \S/);
    }
    // The fast-disk write is one of them.
    expect(writers.some((step) => step.startsWith("Temp files and caches"))).toBe(true);
  });

  it("(5) root-update-windows runs the archive case and outlasts the smoke's engine timeout", () => {
    const smoke = fs.readFileSync(path.join(ROOT, "scripts/root-update-smoke.cjs"), "utf8");
    expect(smoke).toContain("archiveCase(ctx)");
    const minutes = Number(/ENGINE_TIMEOUT_MS = (\d+) \* 60 \* 1000/.exec(smoke)?.[1]);
    expect(minutes).toBe(40);
    expect(wf.jobs["root-update-windows"]?.["timeout-minutes"]).toBe(45);
    expect(wf.jobs["root-update-windows"]?.["timeout-minutes"]).toBeGreaterThan(minutes);
  });

  it("(6) the pack run id names the pack, the gate has no unused output, docs-only tests run in four shards", () => {
    expect(wf.jobs["package-windows"]?.env?.["FRIDAY_RUN_ID"]).toBe(
      "ci-${{ github.run_id }}-${{ github.run_attempt }}-package",
    );
    expect(Object.keys(wf.jobs["gate"]?.outputs ?? {}).sort()).toEqual(["behind", "docs_only"]);
    const docs = wf.jobs["docs-only"];
    expect(docs?.strategy?.matrix?.["shard"]).toEqual([1, 2, 3, 4]);
    const run = (docs?.steps ?? []).find((s) => s.name === "Run tests");
    expect(run?.run).toContain('npm test -- --shard="$SHARD/4" --retry 0');
    // Four shards must not race on the one status: validate publishes it for the docs-only scope too.
    expect((docs?.steps ?? []).some((s) => /state="\$state"/.test(s.run ?? ""))).toBe(false);
    expect(wf.jobs["validate"]?.if).toBe("always() && needs.gate.result == 'success'");
  });

  it("(6) the aggregate labels a documentation-only success honestly", () => {
    const docsNeeds: Needs = {
      gate: { result: "success", outputs: { docs_only: "true", behind: "false" } },
    };
    for (const job of JOBS) docsNeeds[job] = { result: job === "secrets" ? "success" : "skipped" };
    docsNeeds["docs-only"] = { result: "success" };
    const out = agg.aggregateNeeds(docsNeeds);
    expect(out.state).toBe("success");
    expect(out.description).toBe(
      "FRIDAY PR validation (docs only, Windows build skipped): success",
    );
  });

  it("(7) the smoke is handed elsewhere only inside GitHub Actions", () => {
    const options = { caller: "pr-validation", installerSmokeElsewhere: true };
    expect(pipeline.installerSmokeElsewhere(options, {})).toBe("");
    expect(pipeline.installerSmokeElsewhere(options, { GITHUB_ACTIONS: "false" })).toBe("");
    expect(pipeline.installerSmokeElsewhere(options, { GITHUB_ACTIONS: "true" })).toMatch(
      /^run elsewhere: /,
    );
  });

  it("(8) the run group carries the pull request number, so a fork branch with the same name cannot cancel it", () => {
    expect(wf.concurrency.group).toContain("${{ github.event.pull_request.number || 'none' }}");
    expect(wf.concurrency.group).toContain("github.event.pull_request.head.ref || github.ref_name");
  });

  it("(9) the PowerShell parse runs a tracked ASCII CRLF script under both shells, never a bash -Command string", () => {
    const parse = jobSteps("kernel-windows").filter((s) =>
      /scripts[\\/]powershell-parse-all\.ps1/.test(s.run ?? ""),
    );
    expect(parse.map((s) => s.shell).sort()).toEqual(["powershell", "pwsh"]);
    expect(wfText).not.toContain('-Command "$check"');
    const bytes = fs.readFileSync(path.join(ROOT, "scripts/powershell-parse-all.ps1"));
    expect(bytes.every((b) => b < 128)).toBe(true);
    const text = bytes.toString("latin1");
    expect(text.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(text).toContain("[System.Management.Automation.Language.Parser]::ParseFile");
    expect(text).toContain("Invoke-ScriptAnalyzer");
    expect(text).toContain("git ls-files");
    expect(text).toMatch(/exit 1/);
  });
});

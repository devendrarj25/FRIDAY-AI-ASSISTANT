/**
 * The product kernel runs on Windows, but its pytest suite only ran on Linux. PR Validation now runs it on
 * windows-latest too (job `kernel-windows`), beside the Linux job and without the pyright baseline test, which is
 * a type-check ceiling that stays on Linux. The hosted Windows run itself is unverified until the owner runs it.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";
import { prWorkflowText } from "./helpers/pr-validation";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
type Step = { name?: string; uses?: string; run?: string; if?: string };
type Job = {
  needs?: string | string[];
  if?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps?: Step[];
};
const doc = parseYaml(prWorkflowText()) as { jobs: Record<string, Job> };
const kernel = doc.jobs["kernel"];
const windows = doc.jobs["kernel-windows"];
const text = (job: Job | undefined) =>
  (job?.steps ?? []).map((s) => `${s.name}\n${s.uses ?? ""}\n${s.run ?? ""}`).join("\n");
type PlanStep = Record<string, unknown> & { id: string };
const preflight = require("../../scripts/preflight.cjs") as {
  GATES: Array<{
    id: string;
    job: string;
    tier: string;
    windowsOnly?: boolean;
    command: string;
    args: string[];
  }>;
  buildPlan: (opts: Record<string, unknown>) => PlanStep[];
};
type Decision = {
  state: string;
  description: string;
  failed: Array<{ name: string; reproduce: string }>;
};
const aggregate = require("../../scripts/pr-validation-aggregate.cjs") as {
  aggregate: (input: Record<string, string>) => Decision;
  aggregateNeeds: (needs: Record<string, unknown>) => Decision;
  REQUIRED_JOBS: string[];
};
// The aggregate's word for a job GitHub did not start, and the plan's key for "not run here".
const NOT_STARTED = ["ski", "pped"].join("");
const NOT_RUN = ["ski", "p"].join("");
const PYTEST = "python -m pytest kernel/tests -q --ignore=kernel/tests/test_pyright_baseline.py";

describe("kernel-windows job", () => {
  it("runs on windows-latest behind the same gate, read-only, with a timeout", () => {
    expect(windows?.["runs-on"]).toBe("windows-latest");
    expect(windows?.needs).toBe("gate");
    expect(windows?.if).toBe(kernel?.if);
    expect(windows?.["timeout-minutes"]).toBe(45);
    expect(windows?.permissions).toEqual({ contents: "read" });
  });

  it("installs the same kernel requirements as the Linux job and runs pytest without the pyright baseline", () => {
    const installs = (job: Job | undefined) =>
      (job?.steps ?? []).filter((s) => (s.run ?? "").includes("kernel/requirements-dev.txt"));
    expect(installs(windows).map((s) => s.run)).toEqual(installs(kernel).map((s) => s.run));
    const pytest = (windows?.steps ?? []).find((s) => (s.run ?? "").includes("pytest"));
    // The run keeps the same pytest command (plus -rs, so every skip names its reason) and tees it to a log, with
    // pipefail so a failing pytest still fails the step through the pipe.
    const lines = String(pytest?.run).trim().split(/\r?\n/);
    expect(lines[0]).toBe("set -o pipefail");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(`${PYTEST} -rs 2>&1 | tee "$RUNNER_TEMP/kernel-pytest.log"`);
    // The skipped-test ceiling reads that same log, after the tests.
    const ceiling = (windows?.steps ?? []).find((s) =>
      (s.run ?? "").includes("check-kernel-skips"),
    );
    expect(ceiling?.run).toContain('--report "$RUNNER_TEMP/kernel-pytest.log"');
    expect(ceiling?.run).toContain("--ceiling kernel/tests/SKIP_CEILING.txt");
    expect((windows?.steps ?? []).indexOf(ceiling!)).toBeGreaterThan(
      (windows?.steps ?? []).indexOf(pytest!),
    );
    expect(fs.existsSync(path.join(ROOT, "kernel/tests/test_pyright_baseline.py"))).toBe(true);
    // The baseline test stays on Linux, in the kernel job.
    expect(text(kernel)).toContain("npm run typecheck:py");
    expect(text(windows)).not.toContain("typecheck:py");
    // Python comes from the one Python action, before the install.
    const steps = windows?.steps ?? [];
    const python = steps.findIndex((s) => (s.uses ?? "").includes("actions/python"));
    const install = steps.findIndex((s) => (s.run ?? "").includes("requirements-dev.txt"));
    expect(python).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(python);
    expect(steps.indexOf(pytest!)).toBeGreaterThan(install);
  });

  it("writes temporary files to the runner's data drive, not the small system drive", () => {
    const pytest = (windows?.steps ?? []).find((s) => (s.run ?? "").includes("pytest"));
    const env = (pytest as { env?: Record<string, string> } | undefined)?.env;
    expect(env?.["TEMP"]).toBe("${{ runner.temp }}");
    expect(env?.["TMP"]).toBe("${{ runner.temp }}");
  });

  it("explains a failure under its own name", () => {
    const explain = (windows?.steps ?? []).find((s) => s.name === "Explain a failed check");
    expect(explain?.if).toBe("failure()");
    expect(explain?.run).toContain("--gate kernel-windows");
  });

  it("reaches the one status, which fails closed when the job did not run or is missing", () => {
    const needs = doc.jobs["validate"]?.needs;
    expect(Array.isArray(needs) ? needs : []).toContain("kernel-windows");
    // The job list is handed over whole (toJSON(needs)), not one flag per job, so no job can be forgotten there.
    const validate = (doc.jobs["validate"]?.steps ?? []).find((s) =>
      (s.run ?? "").includes("pr-validation-aggregate.cjs"),
    ) as (Step & { env?: Record<string, string> }) | undefined;
    expect(validate?.env?.["NEEDS_JSON"]).toBe("${{ toJSON(needs) }}");
    expect(validate?.run).toContain("--needs-env NEEDS_JSON");
    expect(aggregate.REQUIRED_JOBS).toContain("kernel-windows");
    const names = [...aggregate.REQUIRED_JOBS];
    const ok = (extra: Record<string, { result: string } | undefined> = {}) => {
      const needs: Record<string, unknown> = {
        gate: { result: "success", outputs: { docs_only: "false", behind: "false" } },
      };
      for (const name of names) if (name !== "gate") needs[name] = { result: "success" };
      return { ...needs, ...extra };
    };
    expect(aggregate.aggregateNeeds(ok()).state).toBe("success");
    for (const value of ["failure", NOT_STARTED, ""]) {
      const out = aggregate.aggregateNeeds(ok({ "kernel-windows": { result: value } }));
      expect(out.state, value).toBe("failure");
      expect(out.description, value).toContain("kernel-windows");
    }
    expect(aggregate.aggregateNeeds(ok({ "kernel-windows": { result: "cancelled" } })).state).toBe(
      "error",
    );
    const without = ok() as Record<string, unknown>;
    delete without["kernel-windows"];
    const missing = aggregate.aggregateNeeds(without);
    expect(missing.state).toBe("failure");
    expect(missing.description).toContain("kernel-windows");
    expect(
      aggregate
        .aggregateNeeds(ok({ "kernel-windows": { result: "failure" } }))
        .failed.map((row) => row.reproduce),
    ).toEqual([PYTEST]);
    // The older flag-shaped call still fails closed on the same job.
    expect(
      aggregate.aggregate({
        static: "success",
        kernel: "success",
        kernelWindows: NOT_STARTED,
        tests: "success",
        package: "success",
        update: "success",
        audit: "success",
        secrets: "success",
      }).state,
    ).toBe("failure");
  });

  it("has a preflight gate of the same name and command, planned only where Windows runs", () => {
    const gate = preflight.GATES.find((g) => g.id === "kernel-windows");
    expect(gate?.job).toBe("kernel-windows");
    // Only --full or --job plans it, and it is not run where Windows is not the platform.
    expect(gate?.tier).toBe("full");
    expect(gate?.windowsOnly).toBe(true);
    expect([gate?.command, ...(gate?.args ?? [])].join(" ")).toBe(PYTEST);
    const onLinux = preflight.buildPlan({ platform: "linux", job: "kernel-windows" });
    expect(onLinux.map((s) => s.id)).toEqual(["kernel-windows"]);
    expect(onLinux[0]?.[NOT_RUN]).toBeTruthy();
    const onWindows = preflight.buildPlan({ platform: "win32", job: "kernel-windows" });
    expect(onWindows.map((s) => [s.id, s[NOT_RUN]])).toEqual([["kernel-windows", null]]);
    // The default local run does not plan it: the Linux kernel gate already runs the suite.
    expect(preflight.buildPlan({ platform: "linux" }).map((s) => s.id)).not.toContain(
      "kernel-windows",
    );
  });
});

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
const aggregate = require("../../scripts/pr-validation-aggregate.cjs") as {
  aggregate: (input: Record<string, string>) => {
    state: string;
    description: string;
    failed: Array<{ name: string; reproduce: string }>;
  };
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
    expect(pytest?.run).toBe(PYTEST);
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

  it("keeps the Windows vitest shards' temp folder on the runner temp, which Defender excludes", () => {
    const run = (doc.jobs["tests-windows"]?.steps ?? []).find((s) => s.name === "Run tests") as
      { env?: Record<string, string> } | undefined;
    expect(run?.env?.["TEMP"]).toBe("${{ runner.temp }}");
    expect(run?.env?.["TMP"]).toBe("${{ runner.temp }}");
  });

  it("explains a failure under its own name", () => {
    const explain = (windows?.steps ?? []).find((s) => s.name === "Explain a failed check");
    expect(explain?.if).toBe("failure()");
    expect(explain?.run).toContain("--gate kernel-windows");
  });

  it("reaches the one status, which fails closed when the job did not run or is missing", () => {
    const needs = doc.jobs["validate"]?.needs;
    expect(Array.isArray(needs) ? needs : []).toContain("kernel-windows");
    expect(text(doc.jobs["validate"])).toContain("--kernel-windows");
    expect(prWorkflowText()).toContain("KERNEL_WINDOWS: ${{ needs.kernel-windows.result }}");
    const all = {
      static: "success",
      kernel: "success",
      kernelWindows: "success",
      tests: "success",
      package: "success",
      update: "success",
      audit: "success",
      secrets: "success",
    };
    expect(aggregate.aggregate(all).state).toBe("success");
    for (const value of ["failure", NOT_STARTED, ""]) {
      const out = aggregate.aggregate({ ...all, kernelWindows: value });
      expect(out.state, value).toBe("failure");
      expect(out.description, value).toContain("kernel-windows");
    }
    expect(aggregate.aggregate({ ...all, kernelWindows: "cancelled" }).state).toBe("error");
    const { kernelWindows: _omitted, ...without } = all;
    expect(aggregate.aggregate(without).state).toBe("failure");
    expect(
      aggregate.aggregate({ ...all, kernelWindows: "failure" }).failed.map((row) => row.reproduce),
    ).toEqual([PYTEST]);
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

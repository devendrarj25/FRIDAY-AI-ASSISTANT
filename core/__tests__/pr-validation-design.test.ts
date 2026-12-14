/**
 * What makes a green "PR Validation" worth merging on. The workflow is only
 * read here, never run. These are the properties that, if a later edit loses
 * one, would let a broken build, install or update reach main unnoticed.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { load as parseYaml } from "js-yaml";
import { BUILD_ACTION, phasesRunByPr, pipeline, prBuildSteps } from "./helpers/pr-validation";

const ROOT = path.resolve(import.meta.dirname, "../..");
const text = fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8");
type Job = {
  "runs-on"?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  needs?: string | string[];
  if?: string;
  "timeout-minutes"?: number;
  "continue-on-error"?: unknown;
  steps?: {
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
    "continue-on-error"?: unknown;
  }[];
};
const doc = parseYaml(text) as { permissions?: Record<string, string>; jobs: Record<string, Job> };
const jobs = doc.jobs;
const stepText = (job: string) =>
  (jobs[job]?.steps ?? [])
    .map((step) => `${step.name ?? ""}\n${step.uses ?? ""}\n${step.run ?? ""}`)
    .join("\n");
const action = fs.readFileSync(path.join(ROOT, ".github/actions/friday-build/action.yml"), "utf8");
const asList = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value : value ? [value] : [];

describe("every blocking job feeds the one required status", () => {
  const BLOCKING = [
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

  it("lists them all in validate.needs, so none can fail while the status stays green", () => {
    const needs = asList(jobs["validate"]?.needs);
    for (const job of BLOCKING) expect(needs, job).toContain(job);
    expect(needs).toContain("gate");
  });

  it("needs every job but itself, so a new job cannot be forgotten (no job sits outside the status)", () => {
    // validate is the status itself; gate and docs-only are judged like every other job.
    const needs = asList(jobs["validate"]?.needs);
    const expected = Object.keys(jobs).filter((name) => name !== "validate");
    expect([...needs].sort()).toEqual([...expected].sort());
    expect(jobs["codeql"]).toBeUndefined();
  });

  it("hands toJSON(needs) to the aggregate, which derives the job list from it", () => {
    const step = (jobs["validate"]?.steps ?? []).find((s) =>
      /pr-validation-aggregate\.cjs --needs-env NEEDS_JSON/.test(s.run ?? ""),
    );
    expect(step?.env?.["NEEDS_JSON"]).toBe("${{ toJSON(needs) }}");
    // No per-job flag is left to forget.
    for (const flag of ["--static", "--kernel", "--tests", "--package", "--update", "--secrets"]) {
      expect(step?.run, flag).not.toContain(`${flag} "$`);
    }
    expect(text).toContain('[ "$state" = "success" ]');
  });

  it("never lets a job pass by ignoring its own failure", () => {
    for (const [name, job] of Object.entries(jobs)) {
      expect(job["continue-on-error"], name).toBeUndefined();
      for (const step of job.steps ?? []) {
        // Only the failure-explainer and the optional previous-installer fetch may swallow errors.
        if (step["continue-on-error"] !== undefined) {
          expect(step.name, `${name}: ${step.name}`).toMatch(/Explain a failed check/);
        }
      }
    }
  });

  it("bounds every job in time, so a hang costs minutes, not hours", () => {
    const LIMITS: Record<string, number> = {
      gate: 5,
      static: 30,
      "tests-linux": 20,
      kernel: 30,
      "kernel-windows": 45,
      "tests-windows": 30,
      // setup, doctor and the whole build run in this one job; the installer smoke runs beside it (unverified: the first run sets the real time).
      "package-windows": 60,
      "lifecycle-windows": 45,
      "update-windows": 45,
      "root-update-windows": 45,
      audit: 15,
      secrets: 15,
      validate: 10,
      "docs-only": 30,
    };
    // Every job has a limit, and every job is listed here: a new job comes with its own bound.
    expect(Object.keys(LIMITS).sort()).toEqual(Object.keys(jobs).sort());
    for (const [name, job] of Object.entries(jobs)) {
      expect(job["timeout-minutes"], name).toBeGreaterThan(0);
    }
    for (const [name, limit] of Object.entries(LIMITS)) {
      expect(jobs[name]?.["timeout-minutes"], name).toBe(limit);
    }
  });
});

describe("the Windows jobs are the release build and the update from the last release", () => {
  it("covers every pipeline phase between the three build jobs, through the friday-build action", () => {
    expect(phasesRunByPr()).toEqual(pipeline.PHASES);
    // The pack hands the installer smoke to lifecycle-windows; that job runs the smoke script itself.
    expect(stepText("lifecycle-windows")).toContain("windows-installer-smoke.ps1");
    const pack = (jobs["package-windows"]?.steps ?? []).filter(
      (step) => step.uses === BUILD_ACTION,
    );
    expect(pack).toHaveLength(1);
    expect(pack[0]?.with).toEqual({
      gate: "package-windows",
      caller: "pr-validation",
      setup: "true",
      strict: "true",
      "installer-smoke-elsewhere": "true",
    });
    // The hosted run keeps the owner's own-PC extras off, and notices stay notices.
    expect(pack[0]?.env).toEqual({
      FRIDAY_PREFETCH: "0",
      FRIDAY_SETUP_UPDATE: "0",
      FRIDAY_READINESS_FAKE_MODEL: "1",
    });
    expect(JSON.stringify(jobs["package-windows"])).not.toMatch(
      /FRIDAY_SETUP_STRICT|FRIDAY_FORCE_NPM_CI/,
    );
    expect(jobs["lifecycle-windows"]?.env?.["FRIDAY_SMOKE_SCENARIO"]).toBe("lifecycle");
    expect(jobs["package-windows"]?.env?.["FRIDAY_SMOKE_SCENARIO"]).toBeUndefined();
    // The workflow itself never names the pipeline: the action runs the CMD wrapper.
    expect(stepText("package-windows")).not.toContain("build-pipeline.cjs");
    expect(action).toContain("call scripts\\build-windows.cmd");
  });

  it("runs the update from the last release on its own runner, beside the lifecycle", () => {
    const job = jobs["update-windows"];
    expect(job?.["runs-on"]).toBe("windows-latest");
    expect(asList(job?.needs)).toEqual(["gate"]);
    expect(job?.env?.["FRIDAY_SMOKE_SCENARIO"]).toBe("update");
    // Independent of package-windows: the two start together, so the wall time is the longer one.
    expect(asList(jobs["package-windows"]?.needs)).toEqual(["gate"]);
    const text = stepText("update-windows");
    expect(text).toContain("gh release download");
    expect(text).toContain("FRIDAY_PREVIOUS_INSTALLER");
    const build = (job?.steps ?? []).find((step) => step.uses === BUILD_ACTION);
    expect(build?.with).toEqual({
      gate: "update-windows",
      caller: "pr-validation",
      setup: "false",
      through: "package",
      targets: "nsis",
      strict: "true",
    });
    // The hand-run update smoke follows the build, on the installer it produced.
    const steps = job?.steps ?? [];
    const smoke = steps.findIndex((step) => /windows-installer-smoke\.ps1/.test(step.run ?? ""));
    expect(smoke).toBeGreaterThan(steps.indexOf(build!));
  });

  it("builds the installer with or without an earlier release, and says so when the update is skipped", () => {
    const steps = jobs["update-windows"]?.steps ?? [];
    const fetch = steps.findIndex((step) =>
      /previously published installer/i.test(step.name ?? ""),
    );
    const build = steps.findIndex((step) => /Build the installer/i.test(step.name ?? ""));
    expect(fetch).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(fetch);
    // Nothing after the fetch is conditional: the erase-all uninstall needs the installer when there is no release.
    for (const step of steps.slice(fetch + 1)) {
      if (/Explain a failed check/.test(step.name ?? "")) continue;
      expect(step.if, step.name).toBeUndefined();
    }
    expect(stepText("update-windows")).toContain("Update test: SKIPPED");
    expect(stepText("update-windows")).toContain("scenario=erase");
  });

  it("takes Defender out of the way of the install and the pack, and never fails on it", () => {
    // tests-windows has its own step; the two build jobs get it from the friday-build action.
    const own = (jobs["tests-windows"]?.steps ?? []).find((s) =>
      /Defender exclusions/.test(s.name ?? ""),
    );
    expect(own?.run).toContain("Add-MpPreference -ExclusionPath");
    expect(own?.run).toContain("catch");
    for (const job of ["package-windows", "lifecycle-windows", "update-windows"]) {
      expect(
        (jobs[job]?.steps ?? []).some((step) => step.uses === BUILD_ACTION),
        job,
      ).toBe(true);
    }
    expect(action).toContain("Add-MpPreference -ExclusionPath");
    expect(action).toContain("catch");
  });
});

describe("what runs for every kind of change", () => {
  it("checks generated files are committed before the Windows pack starts", () => {
    const step = stepText("static");
    expect(step).toContain("npm run docs:sync");
    expect(step).toContain("npm run build:desktop");
    expect(step).toContain("generated files are out of date");
  });

  it("scans documentation-only changes for secrets as well", () => {
    expect(stepText("docs-only")).toContain("gitleaks");
    expect(stepText("secrets")).toContain("gitleaks");
  });

  it("keeps drafts free: nothing but the secret scan runs for a draft", () => {
    expect(jobs["gate"]?.if).toContain("draft == false");
    expect(jobs["secrets"]?.needs).toBeUndefined();
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "gate" || name === "secrets") continue;
      expect(asList(job.needs), name).toContain("gate");
    }
  });
});

describe("jobs that run the pull request's own code hold the least privilege", () => {
  it("is read-only by default, and only static may write (the docs heal push)", () => {
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(jobs["static"]?.permissions).toEqual({ contents: "write", statuses: "write" });
    for (const job of [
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
    ]) {
      expect(jobs[job]?.permissions, job).toEqual({ contents: "read" });
    }
  });

  it("hands the token only to the step that downloads the earlier release, and to the read-only dependency review", () => {
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "validate" || name === "docs-only" || name === "gate" || name === "static")
        continue;
      expect(job.env?.["GH_TOKEN"], name).toBeUndefined();
      if (name === "update-windows" || name === "audit") continue;
      for (const step of job.steps ?? []) {
        expect(step.env?.["GH_TOKEN"], `${name}: ${step.name}`).toBeUndefined();
      }
    }
    const audit = (jobs["audit"]?.steps ?? []).filter((step) => step.env?.["GH_TOKEN"]);
    expect(audit.map((step) => step.name)).toEqual(["Dependency review"]);
    const job = jobs["update-windows"];
    expect(job?.env?.["GH_TOKEN"]).toBeUndefined();
    const withToken = (job?.steps ?? []).filter((step) => step.env?.["GH_TOKEN"]);
    expect(withToken.map((step) => step.name)).toEqual([
      "Fetch the previously published installer",
    ]);
  });

  it("downloads the earlier installer outside the workspace and says when the update test is skipped", () => {
    const step = stepText("update-windows");
    expect(step).toContain("RUNNER_TEMP");
    expect(step).not.toMatch(/mkdir -p previous\b/);
    expect(step).toContain("Update test: SKIPPED");
  });

  it("never splices a branch name into a shell line", () => {
    expect(text).not.toMatch(/run:[^\n]*\$\{\{\s*github\.(base_ref|head_ref)/);
    expect(text).not.toContain('"origin/${{');
  });
});

describe("the Windows pack can neither skip a phase nor hide where it failed", () => {
  it("runs every build call with strict, so a skipped smoke or self-check fails the job", () => {
    const calls = prBuildSteps();
    expect(calls.map((call) => call.job)).toEqual([
      "package-windows",
      "update-windows",
      "lifecycle-windows",
    ]);
    for (const call of calls) expect(call.inputs["strict"], call.job).toBe("true");
    // The action turns the input into the pipeline's --strict on both of its wrapper calls.
    expect(action.match(/set "ARGS=%ARGS% --strict"/g)).toHaveLength(2);
  });

  it("explains a failure from both pipeline reports", () => {
    // Both reports are written by the action; the prepare one stays outside release/, which the pack phase empties.
    expect(action).toContain('--report "%RUNNER_TEMP%\\prepare-report.json"');
    expect(action).not.toContain("release/prepare-report.json");
    expect(action).toContain("--report release/build-report.json");
    expect(action).toContain(
      '--pipeline "$RUNNER_TEMP/prepare-report.json" --pipeline release/build-report.json',
    );
    // The update job still explains the hand-run smoke, which runs after the action.
    const step = stepText("update-windows");
    expect(step).toContain("--pipeline release/build-report.json");
    expect(step).toContain("--gate update-windows");
  });
});

describe("a green status describes the merged result", () => {
  it("refuses a branch behind main in the gate, before any heavy job, on the pull request head sha", () => {
    const step = (jobs["gate"]?.steps ?? []).find((s) =>
      s.name?.startsWith("Branch contains the current main"),
    );
    expect(step?.run).toContain('gh api "repos/$REPO/compare/$BASE_REF...$PR_HEAD_SHA"');
    expect(step?.env?.["PR_HEAD_SHA"]).toBe("${{ github.event.pull_request.head.sha }}");
    expect(step?.run).toContain("behind=true");
    // The head that was merged while the run started is not behind.
    expect(step?.run).toContain('[ "$status" = "behind" ] && [ "${ahead_by:-0}" = "0" ]');
    const outputs = (jobs["gate"] as unknown as { outputs?: Record<string, string> }).outputs ?? {};
    expect(Object.keys(outputs).sort()).toEqual(["behind", "docs_only"]);
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "gate" || name === "secrets" || name === "validate") continue;
      expect(job.if, name).toContain("needs.gate.outputs.behind == 'false'");
    }
    // validate runs for every scope once the gate passed: a behind branch gets its red status with the reason.
    expect(jobs["validate"]?.if).toBe("always() && needs.gate.result == 'success'");
  });

  it("refuses a pull request branch that does not contain the current base, in both paths", () => {
    for (const job of ["static", "docs-only"]) {
      const steps = jobs[job]?.steps ?? [];
      const names = steps.map((step) => step.name ?? "");
      const check = steps.find((step) => step.name === "Branch contains the current main");
      expect(check?.run, job).toContain('git merge-base --is-ancestor "origin/$BASE_REF" HEAD');
      expect(check?.run, job).toContain("exit 1");
      // A head that was merged while the run started is on the base already: a notice, not a failure.
      expect(check?.run, job).toContain('git merge-base --is-ancestor HEAD "origin/$BASE_REF"');
      expect(check?.run, job).toContain("::notice title=Already on");
      expect(check?.run, job).not.toMatch(/Already on[^\n]*\n[^\n]*exit 1/);
      // Cheap, so it runs before the install and the heavy checks.
      const install = names.findIndex((name) => /^Install dependencies/.test(name));
      expect(names.indexOf("Branch contains the current main"), job).toBeLessThan(install);
    }
  });
});

describe("the workflows themselves are audited", () => {
  it("runs the newest zizmor, offline, as the workflow security audit that fails on medium and above", () => {
    const step = stepText("static");
    // The newest release on PyPI at run time (FRIDAY_STATE.md, Version policy), and the version it used is printed.
    // Into a throwaway venv under RUNNER_TEMP, called by its full path: nothing it installs reaches the job's Python.
    expect(step).toContain('tools="$RUNNER_TEMP/ci-tools/zizmor"');
    expect(step).toContain('python -m venv "$tools"');
    expect(step).toContain('"$tools/bin/python" -m pip install --quiet --upgrade zizmor');
    expect(step).toContain('ran=$("$tools/bin/zizmor" --version)');
    expect(step).toContain('echo "$ran"');
    expect(step).not.toMatch(/zizmor==/);
    expect(step).toContain(
      'if ! "$tools/bin/zizmor" --offline --no-progress --min-severity medium .github; then',
    );
    // A finding names the zizmor version that ran and sends the reader to the workflow, not to the diff.
    expect(step).toMatch(/::error title=Workflow security audit::\$ran reported a finding/);
    expect(step).toMatch(/Fix the workflow or action it names \(do not pin or silence zizmor\)/);
    expect(step).toMatch(/fi\n[\s\S]*exit 1|exit 1\n\s*fi/);
    expect(step).toContain("node scripts/run-actionlint.cjs");
    // The composite actions run inside every job, so they are audited too (the scan once stopped at
    // .github/workflows and missed five high findings there).
    expect(step).not.toContain("medium .github/workflows");
  });
});

describe("a slow network does not fail a branch, and a bad file does not enter it", () => {
  it("lets npm and pip retry before they give up", () => {
    const env = (doc as unknown as { env?: Record<string, string> }).env ?? {};
    expect(Number(env["NPM_CONFIG_FETCH_RETRIES"])).toBeGreaterThanOrEqual(4);
    expect(Number(env["PIP_RETRIES"])).toBeGreaterThanOrEqual(5);
  });

  it("retries the scanner image pull without weakening the scan", () => {
    for (const job of ["secrets", "docs-only"]) {
      const names = (jobs[job]?.steps ?? []).map((step) => step.name ?? "");
      const pull = names.indexOf("Pull the secret scanner image");
      const scan = names.indexOf("Scan for committed secrets");
      expect(pull, job).toBeGreaterThanOrEqual(0);
      expect(scan, job).toBeGreaterThan(pull);
      const run = (jobs[job]?.steps ?? [])[scan]?.run ?? "";
      expect(run, job).toContain("--exit-code 1");
      expect(run, job).toContain("@sha256:");
    }
  });

  it("installs the newest advisory tool the way it installs the workflow auditor", () => {
    expect(stepText("audit")).toContain('python -m venv "$tools"');
    expect(stepText("audit")).toContain(
      '"$tools/bin/python" -m pip install --quiet --upgrade pip-audit',
    );
    expect(stepText("audit")).not.toMatch(/pip-audit==/);
  });

  it("checks the pull request's title, body and added files, through env", () => {
    for (const job of ["static", "docs-only"]) {
      const steps = jobs[job]?.steps ?? [];
      const provenance = steps.find((step) => step.name === "Commit provenance");
      expect(provenance?.env?.["PR_TITLE"], job).toContain("github.event.pull_request.title");
      expect(provenance?.env?.["PR_BODY"], job).toContain("github.event.pull_request.body");
      expect(provenance?.run, job).not.toContain("${{");
      const added = steps.find((step) =>
        /No build output, caches or oversized files/.test(step.name ?? ""),
      );
      expect(added?.run, job).toContain("scripts/check-added-files.cjs");
      expect(added?.run, job).not.toContain("${{");
    }
  });
});

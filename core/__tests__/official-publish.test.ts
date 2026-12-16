/**
 * Official Publish - the one-click end-to-end official release.
 *
 * The orchestrator may never invent release behaviour: it only decides the next
 * safe step and starts the existing workflows. These tests lock both the
 * decision engine and that workflow contract.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const engine = require(path.resolve(process.cwd(), "scripts/orchestrator-engine.cjs")) as {
  orchestrationPlan: (input: any) => any;
  checksVerdict: (input: any) => any;
  verifyMergedMain: (input: any) => any;
  pinPreparedPullRequest: (input: any) => any;
};

const WORKFLOW = path.resolve(process.cwd(), ".github/workflows/release.yml");
const src = fs.readFileSync(WORKFLOW, "utf8");
const doc = parseYaml(src) as any;

describe("official publish · decision engine", () => {
  it("prepares the next number when update is asked and the version is released", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      releaseType: "patch",
      mainVersion: "1.3.4",
      prepared: [],
      released: ["1.3.4", "1.3.3"],
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.3.5");
  });

  it("does not invent the next number when auto runs on a published version", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      releaseType: "auto",
      mainVersion: "1.3.4",
      prepared: [],
      released: ["1.3.4", "1.3.3"],
    });
    expect(plan.step).toBe("error");
    expect(plan.version).toBe("1.3.4");
  });

  it("reuses the highest open release PR instead of preparing a duplicate", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.3.2",
      prepared: [
        { number: 11, version: "1.3.3", state: "open" },
        { number: 14, version: "1.3.4", state: "open" },
      ],
      released: ["1.3.2"],
    });
    expect(plan.step).toBe("merge");
    expect(plan.version).toBe("1.3.4");
    expect(plan.prNumber).toBe(14);
    expect(plan.superseded).toEqual([{ number: 11, version: "1.3.3" }]);
  });

  it("publishes directly when main already carries a merged, unreleased version", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.3.4",
      prepared: [{ number: 14, version: "1.3.4", state: "merged" }],
      released: ["1.3.3"],
    });
    expect(plan.step).toBe("publish");
    expect(plan.version).toBe("1.3.4");
  });

  it("prepares a confirm PR when main was bumped without a release/v* PR", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.6.6",
      prepared: [
        { number: 30, version: "1.6.5", state: "merged" },
        { number: 24, version: "1.6.4", state: "merged" },
      ],
      released: ["1.6.5", "1.6.4"],
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.6.6");
    expect(plan.prNumber).toBeNull();
  });

  it("merges an open confirm PR for the unpublished version on main", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.6.6",
      prepared: [{ number: 51, version: "1.6.6", state: "open" }],
      released: ["1.6.5"],
    });
    expect(plan.step).toBe("merge");
    expect(plan.version).toBe("1.6.6");
    expect(plan.prNumber).toBe(51);
  });

  it("accepts the four-part public FRIDAY version as main's declared version", () => {
    const plan = engine.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.0.0.0",
      prepared: [],
      released: ["1.8.0", "1.7.1"],
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.0.0.0");
  });

  it("rebuild republishes the declared version and never bumps or merges", () => {
    const plan = engine.orchestrationPlan({
      mode: "rebuild",
      mainVersion: "1.3.4",
      prepared: [{ number: 15, version: "1.3.5", state: "open" }],
      released: ["1.3.4"],
    });
    expect(plan.step).toBe("rebuild");
    expect(plan.version).toBe("1.3.4");
    expect(plan.publishMode).toBe("rebuild");
    expect(plan.prNumber).toBeNull();
  });

  it("retries the unpublished version when the release type stays the same", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      mainVersion: "1.0.1.2",
      prepared: [{ number: 9, version: "1.0.1.2", state: "merged" }],
      released: ["1.0.1.1"],
      releaseType: "patch",
      changelogBody: "## v1.0.1.2\n",
    });
    expect(plan.step).toBe("publish");
    expect(plan.version).toBe("1.0.1.2");
  });

  it("skips a failed publish when the next run asks for a different release type", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      mainVersion: "1.0.1.2",
      prepared: [{ number: 9, version: "1.0.1.2", state: "merged" }],
      released: ["1.0.1.1"],
      releaseType: "major",
      changelogBody: "## v1.0.1.2\n",
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.1.1.1");
  });

  it("does not treat a changelog heading as a successful publish", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      mainVersion: "1.0.0.2",
      prepared: [],
      released: [],
      releaseType: "minor",
      changelogBody: "## v1.0.0.2\n",
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.0.1.2");
    expect(plan.reason).not.toMatch(/already released|already published/i);
  });

  it("keeps the declared version when the increment is auto", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      mainVersion: "1.0.0.2",
      prepared: [],
      released: [],
      releaseType: "auto",
      changelogBody: "## v1.0.0.2\n",
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.0.0.2");
  });

  it("does not skip a declared version the changelog does not record", () => {
    const plan = engine.orchestrationPlan({
      mode: "update",
      mainVersion: "1.0.0.0",
      prepared: [],
      released: [],
      releaseType: "minor",
      changelogBody: "",
    });
    expect(plan.step).toBe("prepare");
    expect(plan.version).toBe("1.0.1.0");
  });

  it("fails closed on ambiguous, conflicting or invalid state", () => {
    expect(
      engine.orchestrationPlan({ mode: "auto", mainVersion: "", prepared: [], released: [] }).step,
    ).toBe("error");
    expect(
      engine.orchestrationPlan({
        mode: "auto",
        mainVersion: "1.3.2",
        prepared: [
          { number: 20, version: "1.3.3", state: "open" },
          { number: 21, version: "1.3.3", state: "open" },
        ],
        released: ["1.3.2"],
      }).step,
    ).toBe("error");
    expect(
      engine.orchestrationPlan({
        mode: "auto",
        mainVersion: "1.3.3",
        prepared: [{ number: 22, version: "1.3.3", state: "open" }],
        released: ["1.3.2"],
      }).step,
    ).toBe("merge");
  });
});

describe("official publish · check and merge verification", () => {
  const head = "abc123";

  it("only reports ready when every check passed on the exact head commit", () => {
    expect(
      engine.checksVerdict({
        headSha: head,
        checks: [
          { name: "PR Validation", status: "COMPLETED", conclusion: "SUCCESS", headSha: head },
        ],
      }).ready,
    ).toBe(true);
  });

  it("waits while a check is still running and fails when one failed", () => {
    const pending = engine.checksVerdict({
      headSha: head,
      checks: [{ name: "PR Validation", status: "IN_PROGRESS", headSha: head }],
    });
    expect(pending).toMatchObject({ ready: false, failed: false });
    const failed = engine.checksVerdict({
      headSha: head,
      checks: [
        { name: "PR Validation", status: "COMPLETED", conclusion: "FAILURE", headSha: head },
      ],
    });
    expect(failed).toMatchObject({ ready: false, failed: true });
  });

  it("never treats a missing required check as success", () => {
    expect(
      engine.checksVerdict({
        headSha: head,
        checks: [
          { name: "Test EXE Build", status: "COMPLETED", conclusion: "SUCCESS", headSha: head },
        ],
      }),
    ).toMatchObject({ ready: false, failed: false });
  });

  it("fails closed when pin-pr has no expected version and no open release PR", () => {
    expect(engine.pinPreparedPullRequest({ expectedVersion: "", open: [] })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/no open release Pull Request/),
    });
  });

  it("verifies the merged main state before anything is built", () => {
    expect(
      engine.verifyMergedMain({
        expectedVersion: "1.3.4",
        mainVersion: "1.3.4",
        prState: "merged",
        mergeCommitOnMain: true,
      }).ok,
    ).toBe(true);
    expect(
      engine.verifyMergedMain({
        expectedVersion: "1.3.4",
        mainVersion: "1.3.3",
        prState: "merged",
        mergeCommitOnMain: true,
      }).ok,
    ).toBe(false);
    expect(
      engine.verifyMergedMain({
        expectedVersion: "1.3.4",
        mainVersion: "1.3.4",
        prState: "open",
        mergeCommitOnMain: false,
      }).ok,
    ).toBe(false);
  });
});

describe("official publish · workflow contract", () => {
  const at = (needle: string) => src.indexOf(needle);

  it("refuses to publish with a blocker left, and counts a missing or other-run ledger as 0 only because doctor ran first", () => {
    const steps = doc.jobs.publish.steps as {
      name?: string;
      uses?: string;
      if?: string;
      run?: string;
      with?: any;
    }[];
    const build = steps.findIndex((step) => step.uses === "./.github/actions/friday-build");
    const guard = steps.findIndex((step) => step.name === "Refuse to publish with a blocker left");
    // The build (with setup and doctor) runs first, and the guard runs only after it succeeded (no `if:`).
    expect(build).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(build);
    expect(steps[build]!.with.setup).toBe("true");
    expect(steps[guard]!.if).toBeUndefined();
    const run = steps[guard]!.run ?? "";
    expect(run).toContain("ledger && ledger.runId === run ? fix.blockersLeft(ledger) : 0");
    expect(run).toContain('p.name === "installer-smoke" && p.status === "ok"');
    // That 0 is safe only because the action's doctor step fails the job first: plain `npm run doctor` (not
    // --once) exits 1 when a blocker is still broken, and the step throws on any non-zero exit.
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"));
    expect(pkg.scripts.doctor).toBe("node scripts/doctor.cjs");
    const doctor = fs.readFileSync(path.resolve(process.cwd(), "scripts/doctor.cjs"), "utf8");
    expect(doctor).toContain("plain exits 1 only when a blocker is still broken");
    expect(doctor).toContain("ok: failed.length === 0 && blockers === 0");
    const action = parseYaml(
      fs.readFileSync(
        path.resolve(process.cwd(), ".github/actions/friday-build/action.yml"),
        "utf8",
      ),
    ) as { runs: { steps: { name?: string; if?: string; run?: string }[] } };
    const names = action.runs.steps.map((step) => step.name ?? "");
    const check = action.runs.steps.find((step) => /npm run doctor/.test(step.name ?? ""))!;
    expect(check.if).toContain("inputs.setup == 'true'");
    expect(check.run).toContain('cmd /d /c "call npm run doctor 2>&1"');
    expect(check.run).toContain('if ($code -ne 0) { throw "npm run doctor failed');
    expect(names.indexOf(check.name!)).toBeLessThan(
      names.findIndex((name) => name.startsWith("Build, verify")),
    );
  });

  it("is a manual, main-only release and keeps orchestrator jobs read-only", () => {
    expect(doc.name).toBe("FRIDAY Release");
    expect(Object.keys(doc.on)).toEqual(["workflow_dispatch"]);
    expect(doc.on.pull_request).toBeUndefined();
    expect(doc.on.workflow_call).toBeUndefined();
    expect(src).not.toContain("official-publish-once");
    expect(src).toContain("FRIDAY Release is manual only (workflow_dispatch).");
    expect(doc.permissions.contents).toBe("read");
    expect(doc.permissions["pull-requests"]).toBe("read");
    expect(doc.permissions.actions).toBe("read");
    expect(src).toContain("FRIDAY Release runs from main only");
    expect(src).toContain("releaseOperatorGuide");
    expect(src).not.toMatch(/gh pr merge|gh workflow run/);
    expect(src).not.toContain("ci-workflow-run");
    expect(src).not.toContain("uses: ./.github/workflows/release.yml");
    expect(src).not.toMatch(/enable-?auto-?merge|automerge|auto_merge/i);
    const readOnly = [
      "plan",
      "pin",
      "evidence",
      "confirm-checks",
      "verify-main",
      "confirm",
      "summary",
    ];
    for (const name of readOnly) {
      expect(doc.jobs[name].permissions.contents, name).toBe("read");
      expect(doc.jobs[name].permissions["pull-requests"], name).toBe("read");
      expect(JSON.stringify(doc.jobs[name].permissions), name).not.toContain("write");
    }
    expect(doc.jobs.prepare.permissions.contents).toBe("write");
    expect(doc.jobs.publish.permissions.contents).toBe("write");
    // One publish path, draft first: the workflow never creates a public release itself.
    const lines = src.split("\n").filter((line) => !line.trim().startsWith("#"));
    // The rebuild's read-back (`--verify`) only checks a published release; it creates and publishes nothing.
    expect(
      lines.filter(
        (line) =>
          line.includes("bash scripts/ci-publish-release.sh") && !line.includes(" --verify "),
      ),
    ).toHaveLength(1);
    expect(
      lines.filter((line) => line.includes("bash scripts/ci-publish-release.sh --verify ")),
    ).toHaveLength(1);
    expect(lines.filter((line) => line.includes("gh release create"))).toHaveLength(0);
  });

  it("gives prepare the same mode and release type the plan job already uses", () => {
    expect(doc.jobs.plan.env.MODE).toBe("${{ inputs.mode }}");
    expect(doc.jobs.plan.env.RELEASE_TYPE).toBe("${{ inputs.release_type }}");
    expect(doc.jobs.prepare.env.MODE).toBe("${{ inputs.mode }}");
    expect(doc.jobs.prepare.env.RELEASE_TYPE).toBe("${{ inputs.release_type }}");
    // Publish has no job-level environment at all now (the token and the certificate are per step).
    expect(doc.jobs.publish.env?.MODE).toBeUndefined();
    expect(doc.jobs.publish.env?.RELEASE_TYPE).toBeUndefined();
    const analyse = src.slice(
      src.indexOf("Analyse changes and determine version"),
      src.indexOf("Refuse to reuse an existing version"),
    );
    expect(analyse).toContain("PLAN_STEP: ${{ needs.plan.outputs.step }}");
    expect(analyse).toContain("PLAN_VERSION: ${{ needs.plan.outputs.version }}");
    expect(analyse).toContain('if [ "$PLAN_STEP" = "prepare" ] && [ "$action" != "update" ]; then');
    expect(analyse).toContain(
      'if [ "$PLAN_STEP" = "prepare" ] && [ -n "$PLAN_VERSION" ] && [ "$version" != "$PLAN_VERSION" ]; then',
    );
    expect(analyse).toContain("Prepare stopped and did not open a pull request.");
    expect(analyse).toContain("but prepare decided v");
    expect(analyse).toContain("cat decision.json");
    expect(analyse).toContain('if [ "$decide_code" != "0" ]; then');
    const stop = analyse.indexOf("Prepare stopped and did not open a pull request.");
    const soft = analyse.indexOf("No version change is required.");
    expect(stop).toBeGreaterThan(-1);
    expect(soft).toBeGreaterThan(stop);
  });

  it("passes the release type into the orchestrator and does not decide a version itself", () => {
    const step = src.indexOf("Decide the next safe step");
    const prepare = src.indexOf("\n  prepare:\n");
    const slice = src.slice(step, prepare);
    expect(slice).toContain("orchestrator-engine.cjs plan");
    expect(slice).toContain('--type "$RELEASE_TYPE"');
    expect(slice).toContain("--tags tags.txt");
    expect(slice).toContain('[ "$step" != "error" ]');
    expect(slice).not.toContain("release-engine.cjs decide");
    const state = src.slice(
      src.indexOf("Read the real repository state"),
      src.indexOf("Decide the next safe step"),
    );
    expect(state).toContain("--limit 100");
    // Release pull requests come from the paginated REST list, so an old merged one never falls out of a page limit.
    expect(state).toContain(
      'gh api --paginate "repos/$GITHUB_REPOSITORY/pulls?state=all&base=main&per_page=100"',
    );
    expect(state).not.toContain("gh pr list");
    expect(state).toContain("select(.isDraft|not)");
    expect(state).toContain("select(.isPrerelease|not)");
  });

  it("calls validation and Safe Merge in this run and packs in ordinary jobs", () => {
    expect(src).not.toContain("uses: ./.github/workflows/release.yml");
    expect(src).toContain("uses: ./.github/workflows/pr-validation.yml");
    expect(src).toContain("uses: ./.github/workflows/safe-merge.yml");
    expect(src).toContain("confirm: MERGE");
    // A bare "true" is read as a bool by actionlint and refused for safe-merge's string input; the expression is a string.
    expect(src).toContain("delete_branch: ${{ 'true' }}");
    expect(src).not.toContain('delete_branch: "true"');
    // The publish job packs through the same composite action as PR Validation and Test Build.
    const builds = (doc.jobs.publish.steps as any[]).filter(
      (step) => step.uses === "./.github/actions/friday-build",
    );
    expect(builds).toHaveLength(1);
    // Setup, doctor and the build run on the publish runner, as in the CMD build.
    expect(builds[0].with).toMatchObject({
      channel: "production",
      caller: "release",
      setup: "true",
    });
    expect(src).not.toMatch(/^\s*[^#\s].*(build-pipeline\.cjs|build-windows\.cmd)/m);
    expect(src.match(/caller: friday-release/g)).toHaveLength(2);
    expect(doc.jobs.prepare.uses).toBeUndefined();
    expect(doc.jobs.publish.uses).toBeUndefined();
    expect(doc.jobs.prepare.secrets).toBeUndefined();
    expect(doc.jobs.publish.secrets).toBeUndefined();
    expect(doc.jobs.validate.secrets).toBeUndefined();
    expect(doc.jobs.merge.secrets).toBeUndefined();
    expect(doc.jobs.prepare.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
      actions: "read",
    });
    expect(doc.jobs.publish.permissions).toEqual({
      contents: "write",
      "pull-requests": "read",
      actions: "read",
      checks: "read",
      statuses: "read",
    });
    expect(doc.jobs.merge.permissions["pull-requests"]).toBe("write");
    expect(doc.jobs.validate.permissions.statuses).toBe("write");
    expect(doc.jobs.validate.permissions).toEqual({
      contents: "write",
      statuses: "write",
      "pull-requests": "read",
    });
    expect(src).toContain("needs.plan.outputs.step == 'publish'");
    expect(src).toContain("needs.plan.outputs.step == 'rebuild'");
    expect(src).toContain("needs.plan.result == 'success'");
    expect(src).not.toContain("steps.plan.outputs.version != ''");
  });

  it("runs prepare, validation, merge, main verification, publish and confirmation in order", () => {
    expect(at("orchestrator-engine.cjs plan")).toBeLessThan(at("scripts/release-engine.cjs apply"));
    expect(at("scripts/release-engine.cjs apply")).toBeLessThan(at("Wait for the required checks"));
    expect(at("Wait for the required checks")).toBeLessThan(
      at("uses: ./.github/workflows/safe-merge.yml"),
    );
    expect(at("uses: ./.github/workflows/safe-merge.yml")).toBeLessThan(
      at("orchestrator-engine.cjs verify-main"),
    );
    const build = "uses: ./.github/actions/friday-build";
    expect(at(build)).toBeGreaterThan(-1);
    expect(at("orchestrator-engine.cjs verify-main")).toBeLessThan(at(build));
    expect(at(build)).toBeLessThan(at("Confirm the published release and its assets"));
    expect(at("Confirm the published release and its assets")).toBeLessThan(at("Final summary"));
    expect(at("scripts/validation-freshness.cjs")).toBeLessThan(
      at("uses: ./.github/workflows/pr-validation.yml"),
    );
  });

  it("reads post-merge identity and SHA from origin/main, not the start-of-run checkout", () => {
    // An earlier run: verify-main compared expected 1.0.0.1 to
    // the job's original 1.0.0.0 tree after Safe Merge had already landed.
    const verify = src.indexOf("Verify the merged main state");
    const confirm = src.indexOf("Confirm the published release and its assets");
    expect(verify).toBeGreaterThan(-1);
    expect(confirm).toBeGreaterThan(verify);
    expect(src).toContain("identity --ref origin/main --field releaseVersion");
    expect(src).toContain("git rev-parse origin/main");
    expect(src).toContain('--main-sha "$main_sha"');
    expect(src).toContain("resuming: main already carries unpublished");
    expect(
      src.slice(
        src.indexOf("Read the real repository state"),
        src.indexOf("Decide the next safe step"),
      ),
    ).toContain("identity --ref origin/main");
    expect(src.slice(verify, confirm)).toContain("identity --ref origin/main");
    expect(src.slice(confirm)).toContain("identity --ref origin/main");
    expect(src.slice(verify, confirm)).not.toMatch(
      /identity --field releaseVersion[\s\S]*--main-sha "\$sha"/,
    );
  });

  it("waits out the Windows validation job before Safe Merge", () => {
    // The longest job of pr-validation.yml is what the wait must outlast. A
    // 30-minute poll (the old 90 * 20s loop) stops Official Publish while that
    // job is still running. The wait is its own job, so the Windows job, Safe Merge, and
    // publish no longer share one 360-minute clock.
    const wait = src.slice(
      src.indexOf("Wait for the required checks"),
      src.indexOf("Merge the pinned release Pull Request"),
    );
    const attempts = Number(wait.match(/seq 1 (\d+)/)?.[1]);
    const pauses = [...wait.matchAll(/sleep (\d+)\s*$/gm)].map((match) => Number(match[1]));
    const pause = Math.max(...pauses);
    expect(attempts).toBeGreaterThan(0);
    expect(pause).toBeGreaterThan(0);
    expect(attempts * pause).toBeGreaterThanOrEqual(90 * 60);
    expect(doc.jobs.evidence["timeout-minutes"]).toBeGreaterThanOrEqual((attempts * pause) / 60);
    const release = parseYaml(
      fs.readFileSync(path.resolve(process.cwd(), ".github/workflows/release.yml"), "utf8"),
    ) as any;
    const validation = parseYaml(
      fs.readFileSync(path.resolve(process.cwd(), ".github/workflows/pr-validation.yml"), "utf8"),
    ) as any;
    const merge = parseYaml(
      fs.readFileSync(path.resolve(process.cwd(), ".github/workflows/safe-merge.yml"), "utf8"),
    ) as any;
    expect(release.jobs.prepare["timeout-minutes"]).toBeGreaterThanOrEqual(60);
    expect(release.jobs.publish["timeout-minutes"]).toBeGreaterThanOrEqual(90);
    // The wait outlasts the longest job validation can run, with the whole wait to spare.
    const longest = Math.max(
      ...Object.values<any>(validation.jobs).map((job) => Number(job["timeout-minutes"] ?? 0)),
    );
    expect(longest).toBeGreaterThan(0);
    expect(longest * 60).toBeLessThanOrEqual(attempts * pause);
    expect(merge.jobs.merge["timeout-minutes"]).toBeGreaterThanOrEqual(20);
    expect(doc.jobs.prepare["timeout-minutes"]).toBeGreaterThanOrEqual(60);
    expect(doc.jobs.publish["timeout-minutes"]).toBeGreaterThanOrEqual(90);
    for (const name of ["validate", "merge"]) {
      expect(doc.jobs[name]["timeout-minutes"], name).toBeUndefined();
      expect(doc.jobs[name].uses, name).toMatch(/^\.\/\.github\/workflows\/.+\.yml$/);
    }
  });

  it("fails the run when a dispatched workflow fails or never finishes", () => {
    const helper = fs.readFileSync(
      path.resolve(process.cwd(), "scripts/ci-workflow-run.sh"),
      "utf8",
    );
    expect(helper).toContain("did not start.");
    expect(helper).toContain("did not finish in time.");
    expect(helper).toContain('[ "$conclusion" != "success" ]');
    expect(helper).toContain("databaseId | tostring");
    expect(helper).not.toContain("createdAt >= $since");
    // ASCII only: this is also read on Windows PowerShell/Git Bash toolchains.
    expect(/^[\x00-\x7F]*$/.test(helper)).toBe(true);
    expect(src.includes("\u0000")).toBe(false);
  });
});

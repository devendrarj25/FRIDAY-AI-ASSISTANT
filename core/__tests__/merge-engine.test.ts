/**
 * FRIDAY - safe merge & maintenance engine.
 *
 * These tests lock the two promises of scripts/merge-engine.cjs:
 *   1. nothing unsafe is ever declared mergeable into main,
 *   2. nothing current, protected or unmerged is ever proposed for deletion.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const engine = require_(path.resolve(process.cwd(), "scripts/merge-engine.cjs")) as {
  evaluatePullRequest: (
    pr: unknown,
    opts?: Record<string, unknown>,
  ) => {
    eligible: boolean;
    reasons: string[];
    release: boolean;
  };
  selectPullRequests: (
    prs: unknown[],
    opts: { scope?: string; numbers?: number[] },
  ) => { number: number }[];
  parseNumbers: (value: string) => number[];
  planCleanup: (
    input: Record<string, unknown>,
    policy?: Record<string, unknown>,
  ) => {
    branches: string[];
    testReleases: string[];
    officialReleases: string[];
    runs: number[];
    kept: { official: string[]; test: string[] };
    stale: { branch: string; lastCommit: string; reason: string }[];
    closedUnmerged: { branch: string; pullRequest: number }[];
  };
  isProtectedBranch: (b: string) => boolean;
  PROTECTED_BRANCHES: string[];
  PROTECTED_CASE_PATTERN: string;
};

const ok = (over: Record<string, unknown> = {}) => ({
  number: 12,
  baseRefName: "main",
  headRefName: "feature/chat-fix",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  headRefOid: "abc123",
  headRepositoryOwner: { login: "devendrarj25" },
  statusCheckRollup: [
    { name: "PR Validation", conclusion: "success", status: "completed", sha: "abc123" },
  ],
  ...over,
});

describe("safe merge - eligibility", () => {
  it("accepts an open, clean, fully validated pull request into main", () => {
    const d = engine.evaluatePullRequest(ok(), {
      requiredChecks: ["PR Validation"],
      repositoryOwner: "devendrarj25",
    });
    expect(d.reasons).toEqual([]);
    expect(d.eligible).toBe(true);
  });

  it("refuses drafts, conflicts, blocked states and non-main targets", () => {
    for (const bad of [
      { isDraft: true },
      { mergeable: "CONFLICTING" },
      { mergeable: "UNKNOWN" },
      { mergeStateStatus: "BLOCKED" },
      { mergeStateStatus: "BEHIND" },
      { baseRefName: "development" },
      { state: "CLOSED" },
    ]) {
      const d = engine.evaluatePullRequest(ok(bad), { repositoryOwner: "devendrarj25" });
      expect(d.eligible, JSON.stringify(bad)).toBe(false);
      expect(d.reasons.length).toBeGreaterThan(0);
    }
  });

  it("trusts change and modify prefixes and refuses a tool prefix", () => {
    const opts = { requiredChecks: ["PR Validation"], repositoryOwner: "devendrarj25" };
    expect(engine.evaluatePullRequest(ok({ headRefName: "change/docs-map" }), opts).eligible).toBe(
      true,
    );
    expect(
      engine.evaluatePullRequest(ok({ headRefName: "modify/voice-wake" }), opts).eligible,
    ).toBe(true);
    expect(
      engine.evaluatePullRequest(ok({ headRefName: "upgrade/models-free-tier" }), opts).eligible,
    ).toBe(true);
    expect(engine.evaluatePullRequest(ok({ headRefName: "cursor/task" }), opts).eligible).toBe(
      false,
    );
  });

  it("accepts Cloud Agent / AGENTS.md `dev/` work branches", () => {
    const d = engine.evaluatePullRequest(
      ok({ headRefName: "dev/windows-exe-actions-versioning-4dd5" }),
      {
        requiredChecks: ["PR Validation"],
        repositoryOwner: "devendrarj25",
      },
    );
    expect(d.reasons).toEqual([]);
    expect(d.eligible).toBe(true);
  });

  it("refuses untrusted, forked and protected head branches", () => {
    expect(engine.evaluatePullRequest(ok({ headRefName: "random-work" })).eligible).toBe(false);
    expect(engine.evaluatePullRequest(ok({ headRefName: "main" })).eligible).toBe(false);
    expect(engine.evaluatePullRequest(ok({ headRefName: "recovery/main-1" })).eligible).toBe(false);
    expect(
      engine.evaluatePullRequest(ok({ headRepositoryOwner: { login: "someone-else" } }), {
        repositoryOwner: "devendrarj25",
      }).eligible,
    ).toBe(false);
  });

  it("refuses failing, still-running, missing and stale-commit checks", () => {
    const running = engine.evaluatePullRequest(
      ok({ statusCheckRollup: [{ name: "PR Validation", status: "in_progress", sha: "abc123" }] }),
    );
    expect(running.eligible).toBe(false);
    expect(running.reasons.join(" ")).toContain("still running");

    const failed = engine.evaluatePullRequest(
      ok({ statusCheckRollup: [{ name: "PR Validation", conclusion: "failure", sha: "abc123" }] }),
    );
    expect(failed.eligible).toBe(false);

    const none = engine.evaluatePullRequest(ok({ statusCheckRollup: [] }));
    expect(none.eligible).toBe(false);

    const stale = engine.evaluatePullRequest(
      ok({ statusCheckRollup: [{ name: "PR Validation", conclusion: "success", sha: "old" }] }),
    );
    expect(stale.eligible).toBe(false);
    expect(stale.reasons.join(" ")).toContain("older commit");

    const missingRequired = engine.evaluatePullRequest(ok(), {
      requiredChecks: ["Windows Installer Smoke"],
    });
    expect(missingRequired.eligible).toBe(false);
  });

  it("refuses a pull request that moved while it was evaluated", () => {
    const d = engine.evaluatePullRequest(ok(), { latestSha: "def456" });
    expect(d.eligible).toBe(false);
    expect(d.reasons.join(" ")).toContain("moved");
  });

  it("recognises release pull requests for the release scope", () => {
    const release = ok({ headRefName: "release/v1.3.3" });
    expect(engine.evaluatePullRequest(release).release).toBe(true);
    const prs = [ok(), release, ok({ number: 13, headRefName: "fix/boot" })];
    expect(engine.selectPullRequests(prs, { scope: "release" })).toHaveLength(1);
    expect(engine.selectPullRequests(prs, { scope: "auto" })).toHaveLength(3);
    expect(engine.selectPullRequests(prs, { scope: "selected", numbers: [13] })).toHaveLength(1);
    // "selected" with nothing selected merges nothing at all.
    expect(engine.selectPullRequests(prs, { scope: "selected", numbers: [] })).toHaveLength(0);
    expect(engine.parseNumbers("#12, 14 ")).toEqual([12, 14]);
  });

  it("refuses an older release PR when a newer release PR is open", () => {
    const older = engine.evaluatePullRequest(ok({ headRefName: "release/v1.3.3" }), {
      requiredChecks: ["PR Validation"],
      repositoryOwner: "devendrarj25",
      latestReleaseBranch: "release/v1.3.4",
    });
    const latest = engine.evaluatePullRequest(ok({ headRefName: "release/v1.3.4" }), {
      requiredChecks: ["PR Validation"],
      repositoryOwner: "devendrarj25",
      latestReleaseBranch: "release/v1.3.4",
    });
    expect(older.eligible).toBe(false);
    expect(older.reasons.join(" ")).toContain("superseded by newer release/v1.3.4");
    expect(latest.eligible).toBe(true);
  });

  it("refuses an older four-part release PR when a newer four-part release PR is open", () => {
    const older = engine.evaluatePullRequest(ok({ headRefName: "release/v1.0.0.0" }), {
      requiredChecks: ["PR Validation"],
      repositoryOwner: "devendrarj25",
      latestReleaseBranch: "release/v1.0.0.1",
    });
    const latest = engine.evaluatePullRequest(ok({ headRefName: "release/v1.0.0.1" }), {
      requiredChecks: ["PR Validation"],
      repositoryOwner: "devendrarj25",
      latestReleaseBranch: "release/v1.0.0.1",
    });
    expect(older.eligible).toBe(false);
    expect(older.reasons.join(" ")).toContain("superseded by newer release/v1.0.0.1");
    expect(latest.eligible).toBe(true);
  });
});

describe("maintenance cleanup - never removes anything live", () => {
  const releases = [
    { tagName: "v1.3.5", isPrerelease: false, createdAt: "2026-05-05" },
    { tagName: "v1.3.4", isPrerelease: false, createdAt: "2026-04-04" },
    { tagName: "v1.3.3", isPrerelease: false, createdAt: "2026-03-03" },
    { tagName: "v1.3.2", isPrerelease: false, createdAt: "2026-02-02" },
    { tagName: "v1.3.6-test.2", isPrerelease: true, createdAt: "2026-05-06" },
    { tagName: "v1.3.6-test.1", isPrerelease: true, createdAt: "2026-05-01" },
  ];

  it("keeps the latest 3 official releases and the latest test prerelease", () => {
    const plan = engine.planCleanup({ releases }, { currentTag: "v1.3.5" });
    expect(plan.officialReleases).toEqual(["v1.3.2"]);
    expect(plan.testReleases).toEqual(["v1.3.6-test.1"]);
    expect(plan.kept.official).toEqual(["v1.3.5", "v1.3.4", "v1.3.3"]);
    expect(plan.kept.test).toEqual(["v1.3.6-test.2"]);
  });

  it("never lists a weight-pack release or an unknown tag as stale", () => {
    const mixed = [
      ...[5, 4, 3, 2, 1].map((n) => ({
        tagName: `v1.3.${n}`,
        isPrerelease: false,
        createdAt: `2026-0${n}-01`,
      })),
      ...[3, 2, 1].map((n) => ({
        tagName: `v1.3.6-test.${n}`,
        isPrerelease: true,
        createdAt: `2026-06-0${n}`,
      })),
      { tagName: "friday-voice-weights-x", isPrerelease: false, createdAt: "2020-01-01" },
      { tagName: "friday-brain-weights-x", isPrerelease: false, createdAt: "2020-01-02" },
      { tagName: "friday-models-x", isPrerelease: false, createdAt: "2020-01-03" },
      { tagName: "nightly", isPrerelease: true, createdAt: "2020-01-04" },
      { tagName: "weights-v2", isPrerelease: false, createdAt: "2020-01-05" },
      { tagName: "v1.3.7-rc.1", isPrerelease: true, createdAt: "2020-01-06" },
    ];
    const plan = engine.planCleanup({ releases: mixed }, { keepOfficial: 1, keepTest: 1 });
    expect(plan.officialReleases).toEqual(["v1.3.4", "v1.3.3", "v1.3.2", "v1.3.1"]);
    expect(plan.testReleases).toEqual(["v1.3.6-test.2", "v1.3.6-test.1"]);
    const stale = [...plan.officialReleases, ...plan.testReleases];
    for (const tag of [
      "friday-voice-weights-x",
      "friday-brain-weights-x",
      "friday-models-x",
      "nightly",
      "weights-v2",
      "v1.3.7-rc.1",
    ]) {
      expect(stale).not.toContain(tag);
    }
    expect(plan.kept.official).toEqual(["v1.3.5"]);
    expect(plan.kept.test).toEqual(["v1.3.6-test.3"]);
  });

  it("never deletes the current release even if the policy would", () => {
    const plan = engine.planCleanup({ releases }, { keepOfficial: 1, currentTag: "v1.3.2" });
    expect(plan.officialReleases).not.toContain("v1.3.2");
  });

  it("deletes only merged, unprotected branches", () => {
    const plan = engine.planCleanup({
      branches: [
        { name: "feature/done", merged: true },
        { name: "feature/live", merged: false },
        { name: "main", merged: true },
        { name: "development", merged: true },
        { name: "release", merged: true },
        { name: "recovery/main-1", merged: true },
      ],
    });
    expect(plan.branches).toEqual(["feature/done"]);
    for (const b of ["main", "development", "release", "recovery/main-1"])
      expect(engine.isProtectedBranch(b)).toBe(true);
  });

  describe("a branch whose work is already in main, however it was merged", () => {
    const merged = (name: string, sha: string, extra: Record<string, unknown> = {}) => ({
      headRefName: name,
      headRefOid: sha,
      isCrossRepository: false,
      ...extra,
    });

    it("deletes a squash- or rebase-merged branch whose tip is exactly its merged pull request's head", () => {
      const plan = engine.planCleanup({
        branches: [
          { name: "fix/squashed", merged: false, sha: "aaa" },
          { name: "fix/ancestor", merged: true, sha: "bbb" },
        ],
        mergedPullRequests: [merged("fix/squashed", "aaa")],
      });
      expect(plan.branches).toEqual(["fix/squashed", "fix/ancestor"]);
    });

    it("keeps a branch that has a commit its merged pull request did not carry", () => {
      const plan = engine.planCleanup({
        branches: [{ name: "fix/more-work", merged: false, sha: "ccc" }],
        mergedPullRequests: [merged("fix/more-work", "aaa")],
      });
      expect(plan.branches).toEqual([]);
    });

    it("keeps a branch with no merged pull request, with no known tip, or whose pull request came from a fork", () => {
      const plan = engine.planCleanup({
        branches: [
          { name: "fix/never-merged", merged: false, sha: "aaa" },
          { name: "fix/no-tip", merged: false },
          { name: "fix/from-fork", merged: false, sha: "ddd" },
        ],
        mergedPullRequests: [
          merged("fix/no-tip", "aaa"),
          merged("fix/from-fork", "ddd", { isCrossRepository: true }),
        ],
      });
      expect(plan.branches).toEqual([]);
    });

    it("never deletes a protected branch or one with an open pull request, merged or not", () => {
      const plan = engine.planCleanup({
        branches: [
          { name: "main", merged: false, sha: "aaa" },
          { name: "recovery/main-2", merged: false, sha: "bbb" },
          { name: "fix/reopened", merged: false, sha: "ccc" },
        ],
        mergedPullRequests: [
          merged("main", "aaa"),
          merged("recovery/main-2", "bbb"),
          merged("fix/reopened", "ccc"),
        ],
        openPullRequestBranches: ["fix/reopened"],
      });
      expect(plan.branches).toEqual([]);
    });
  });

  it("keeps the last runs per workflow and never touches a live run", () => {
    const runs = Array.from({ length: 20 }, (_, i) => ({
      databaseId: i + 1,
      workflowName: "PR Validation",
      status: "completed",
      createdAt: `2026-01-${String(20 - i).padStart(2, "0")}`,
    }));
    runs.push({
      databaseId: 99,
      workflowName: "PR Validation",
      status: "in_progress",
      createdAt: "2020-01-01",
    });
    const plan = engine.planCleanup({ runs }, { keepRuns: 15 });
    expect(plan.runs).toHaveLength(5);
    expect(plan.runs).not.toContain(99);
  });
});

describe("workflow wiring", () => {
  const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");

  it("safe merge validates through the shared engine and merges with a merge commit", () => {
    const src = read(".github/workflows/safe-merge.yml");
    expect(src).toContain("merge-engine.cjs evaluate");
    expect(src).toContain("--match-head-commit");
    expect(src).toContain("--latest-release-branch");
    expect(src).not.toMatch(/--squash|--rebase|--admin/);
    expect(src).not.toMatch(/git\s+push[^\n]*(--force|-f\b)/);
  });

  it("maintenance is a dry run unless it is explicitly applied", () => {
    const src = read(".github/workflows/maintenance.yml");
    expect(src).toContain("merge-engine.cjs cleanup");
    expect(src).toContain("if: env.APPLY == 'true'");
    expect(src).toContain("main|master|develop|development|release|recovery/*)");
    expect(src).not.toMatch(/git\s+push[^\n]*(--force|-f\b)/);
  });
});

describe("cleanup reports stale branches and closed pull requests, and never deletes them", () => {
  const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
  const NOW = Date.parse("2026-11-28T00:00:00Z");
  const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
  const live = (name: string, lastCommit?: string) => ({
    name,
    merged: false,
    sha: `sha-${name}`,
    ...(lastCommit ? { lastCommit } : {}),
  });

  it("lists a branch that is unprotected, has no open pull request, has commits main lacks and is older than 30 days", () => {
    const plan = engine.planCleanup(
      {
        branches: [
          live("fix/old-work", daysAgo(45)),
          live("fix/fresh-work", daysAgo(29)),
          live("fix/no-date"),
          live("fix/pinned", daysAgo(90)),
          live("main", daysAgo(90)),
          live("recovery/main-3", daysAgo(90)),
          { name: "fix/in-main", merged: true, sha: "m", lastCommit: daysAgo(90) },
        ],
        openPullRequestBranches: ["fix/pinned"],
      },
      { now: NOW },
    );
    expect(plan.stale.map((s) => s.branch)).toEqual(["fix/old-work"]);
    expect(plan.stale[0]?.lastCommit).toBe(daysAgo(45));
    expect(plan.stale[0]?.reason).toMatch(/45 days/);
    expect(plan.stale[0]?.reason).toMatch(/main lacks/);
    // Reported only: a stale branch is never in the delete list.
    expect(plan.branches).toEqual(["fix/in-main"]);
  });

  it("honours a stale window given by the caller", () => {
    const input = { branches: [live("fix/week-old", daysAgo(8))] };
    expect(engine.planCleanup(input, { now: NOW }).stale).toEqual([]);
    expect(engine.planCleanup(input, { now: NOW, staleDays: 7 }).stale).toHaveLength(1);
  });

  it("keeps the head branch of a pull request closed without merge and names it", () => {
    const plan = engine.planCleanup(
      {
        branches: [live("fix/abandoned", daysAgo(3)), live("fix/other", daysAgo(3))],
        closedPullRequests: [
          { headRefName: "fix/abandoned", number: 41, isCrossRepository: false, state: "CLOSED" },
          { headRefName: "fix/from-fork", number: 42, isCrossRepository: true, state: "CLOSED" },
        ],
      },
      { now: NOW },
    );
    expect(plan.branches).toEqual([]);
    expect(plan.closedUnmerged).toEqual([{ branch: "fix/abandoned", pullRequest: 41 }]);
  });

  it("`gh pr list --state closed` also lists merged pull requests: only a CLOSED one without a merge is reported", () => {
    const plan = engine.planCleanup(
      {
        branches: [
          live("fix/merged-pr", daysAgo(3)),
          live("fix/merged-at", daysAgo(3)),
          live("fix/no-state", daysAgo(3)),
          live("fix/abandoned", daysAgo(3)),
        ],
        closedPullRequests: [
          {
            headRefName: "fix/merged-pr",
            number: 51,
            isCrossRepository: false,
            state: "MERGED",
            mergedAt: "2026-11-01T00:00:00Z",
          },
          {
            headRefName: "fix/merged-at",
            number: 52,
            isCrossRepository: false,
            state: "CLOSED",
            mergedAt: "2026-11-01T00:00:00Z",
          },
          { headRefName: "fix/no-state", number: 53, isCrossRepository: false },
          {
            headRefName: "fix/abandoned",
            number: 54,
            isCrossRepository: false,
            state: "CLOSED",
            mergedAt: null,
          },
        ],
      },
      { now: NOW },
    );
    expect(plan.closedUnmerged).toEqual([{ branch: "fix/abandoned", pullRequest: 54 }]);
    expect(plan.stale).toEqual([]);
  });

  it("the cleanup command reads the closed pull requests, the stale window and the date of the branch tip from git", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stale-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@example.invalid",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@example.invalid",
            GIT_COMMITTER_DATE: "2026-09-01T00:00:00Z",
            GIT_AUTHOR_DATE: "2026-09-01T00:00:00Z",
          },
        }).trim();
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "old");
      const sha = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/fix/old-work", sha);
      fs.writeFileSync(
        path.join(dir, "branches.json"),
        JSON.stringify([{ name: "fix/old-work", merged: false, sha }]),
      );
      fs.writeFileSync(path.join(dir, "open-prs.json"), "[]");
      fs.writeFileSync(
        path.join(dir, "closed.json"),
        JSON.stringify([
          { headRefName: "fix/old-work", number: 7, isCrossRepository: false, state: "CLOSED" },
        ]),
      );
      const out = execFileSync(
        process.execPath,
        [
          path.resolve(process.cwd(), "scripts/merge-engine.cjs"),
          "cleanup",
          "--branches",
          "branches.json",
          "--open-prs",
          "open-prs.json",
          "--closed-prs",
          "closed.json",
          "--now",
          "2026-11-28T00:00:00Z",
        ],
        { cwd: dir, encoding: "utf8" },
      );
      const plan = JSON.parse(out) as ReturnType<typeof engine.planCleanup>;
      expect(plan.branches).toEqual([]);
      expect(plan.stale.map((s) => s.branch)).toEqual(["fix/old-work"]);
      expect(plan.stale[0]?.lastCommit).toBe("2026-09-01T00:00:00.000Z");
      expect(plan.closedUnmerged).toEqual([{ branch: "fix/old-work", pullRequest: 7 }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the engine is the single protected list: both shell copies carry exactly its names", () => {
    expect(engine.PROTECTED_CASE_PATTERN).toBe(
      [...engine.PROTECTED_BRANCHES, "recovery/*"].join("|"),
    );
    for (const name of [...engine.PROTECTED_BRANCHES, "recovery/anything"])
      expect(engine.isProtectedBranch(name)).toBe(true);
    for (const file of ["scripts/ci-sweep-branches.sh", ".github/workflows/maintenance.yml"]) {
      expect(read(file), file).toContain(`${engine.PROTECTED_CASE_PATTERN}) continue`);
    }
  });

  it("the sweep and Maintenance read the closed pull requests, print stale branches and still delete only plan.branches", () => {
    for (const file of ["scripts/ci-sweep-branches.sh", ".github/workflows/maintenance.yml"]) {
      const src = read(file);
      expect(src, file).toContain("gh pr list --state closed");
      // --state closed also returns merged pull requests, so the state and the merge time are read.
      expect(src, file).toMatch(/--state closed[^\n]*--json[^\n]*\bstate\b[^\n]*\bmergedAt\b/);
      expect(src, file).toContain("--closed-prs closed-prs.json");
      expect(src, file).toContain(".stale[]");
      expect(src, file).toContain(".closedUnmerged[]");
      expect(src, file).not.toMatch(/\.stale\[\][^\n]*ci-delete-branch/);
    }
  });
});

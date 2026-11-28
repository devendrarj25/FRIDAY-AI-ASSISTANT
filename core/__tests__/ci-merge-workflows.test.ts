/**
 * Pins for the four repository-control workflows after the merge-flow audit: Branch Cleanup, Safe Merge,
 * Repository Control and Main Safety Recovery. Each pin names one way a merge, a delete or a recovery could lose
 * work or be fooled, so a later edit that brings it back fails here.
 */
import fs from "node:fs";
import path from "node:path";
import { load as parseYaml } from "js-yaml";
import { describe, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "../../.github/workflows");
const read = (file: string) => fs.readFileSync(path.join(DIR, file), "utf8");
const load = (file: string) => parseYaml(read(file)) as any;
type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string> };
const steps = (file: string, job: string): Step[] => load(file).jobs[job].steps;
const step = (file: string, job: string, name: string): Step => {
  const found = steps(file, job).find((s) => s.name === name);
  if (!found) throw new Error(`${file}: no step named ${name}`);
  return found;
};

describe("a merged head is deleted only when it is exactly what was merged", () => {
  it("Branch Cleanup passes the merged head commit to the delete", () => {
    const one = step(
      "branch-cleanup.yml",
      "delete-merged-branch",
      "Delete the merged temporary branch",
    );
    expect(one.env?.["MERGED_SHA"]).toBe("${{ github.event.pull_request.head.sha }}");
    expect(one.run).toContain('bash scripts/ci-delete-branch.sh "$BRANCH" "$MERGED_SHA"');
  });

  it("Safe Merge passes the commit it validated and merged", () => {
    const src = read("safe-merge.yml");
    expect(src).toContain('bash scripts/ci-delete-branch.sh "$branch" "$head"');
  });

  it("Repository Control passes the commit whose checks it read", () => {
    const src = read("repository-control.yml");
    expect(src).toContain('bash scripts/ci-delete-branch.sh "$head" "$head_sha"');
  });
});

describe("Repository Control", () => {
  it("cleans up after a merge by default (a merge made with the workflow token starts no Branch Cleanup)", () => {
    const input =
      load("repository-control.yml").on.workflow_dispatch.inputs.delete_branch_after_merge;
    expect(input.default).toBe(true);
    expect(input.type).toBe("boolean");
  });

  it("deletes a named branch through the guarded script and matches refs/heads exactly", () => {
    const run = step("repository-control.yml", "control", "DELETE BRANCH").run ?? "";
    expect(run).toContain('bash scripts/ci-delete-branch.sh "$branch"');
    expect(run).not.toContain("gh api -X DELETE");
    expect(run).toContain('git ls-remote --exit-code --heads origin "refs/heads/$branch"');
    // The summary says what really happened: a kept branch is not reported as deleted.
    expect(run).toMatch(/Kept branch/);
    expect(run).toMatch(/Deleted branch/);
  });

  it("looks branches up by their full ref, never by a name that matches the tail of another", () => {
    const create = step("repository-control.yml", "control", "CREATE PR").run ?? "";
    expect(create).toContain('--heads origin "refs/heads/$src"');
    expect(create).toContain('--heads origin "refs/heads/$dst"');
  });

  it("tells the owner that a pull request opened by the workflow token has no validation yet", () => {
    for (const name of ["CREATE PR", "REVERT COMMIT", "RESTORE HISTORICAL COMMIT"]) {
      const run = step("repository-control.yml", "control", name).run ?? "";
      expect(run, name).toContain("PR Validation");
      expect(run, name).toMatch(/Actions tab/);
    }
  });
});

describe("Safe Merge keeps template values out of the shell", () => {
  it("no run block holds a step output, an input or the owner as inline text", () => {
    for (const one of steps("safe-merge.yml", "merge")) {
      expect(one.run ?? "", one.name).not.toMatch(
        /\$\{\{\s*(steps\.|inputs\.|github\.repository_owner)/,
      );
    }
    const merge = step("safe-merge.yml", "merge", "Merge the eligible pull requests");
    expect(merge.env?.["LATEST_RELEASE_BRANCH"]).toBe(
      "${{ steps.plan.outputs.latest_release_branch }}",
    );
    expect(merge.env?.["OWNER"]).toBe("${{ github.repository_owner }}");
    expect(merge.run).toContain('--owner "$OWNER"');
    expect(merge.run).toContain('--latest-release-branch "$LATEST_RELEASE_BRANCH"');
  });
});

describe("Main Safety Recovery", () => {
  const src = () => read("main-safety-recovery.yml");

  it("calls a push normal only when the merged pull request's merge commit IS the pushed commit and GitHub's web merge made it", () => {
    const text = src();
    expect(text).toContain(
      'select(.merged_at != null and .base.ref == "main" and .merge_commit_sha == $sha)',
    );
    expect(text).toContain("web-flow");
    expect(text).toContain('[ "$committer" = "web-flow" ]');
    // GitHub marks a pull request merged when its head commit is pushed to main directly; that is not a merge.
    expect(text).toContain("pull request head pushed straight to main");
    // The web-flow committer of a rebase merge is not verified on a hosted run.
    expect(text).toMatch(/unverified/i);
  });

  it("still creates the recovery branch when the pusher is not one of the allowed actors, then fails the run", () => {
    const all = steps("main-safety-recovery.yml", "preserve-unexpected-push");
    const guard = all[0] as Step & { "continue-on-error"?: boolean };
    expect(guard.name).toBe("Only the owner and the two GitHub bots may run this");
    expect(guard.id).toBe("actor");
    expect(guard["continue-on-error"]).toBe(true);
    expect(guard.run).toContain("exit 1");
    const last = all[all.length - 1] as Step;
    expect(last.if).toContain("steps.actor.outcome == 'failure'");
    expect(last.run).toContain("exit 1");
    // The recovery steps do not wait on the guard.
    for (const one of all.slice(1, -1)) expect(one.if ?? "", one.name).not.toContain("steps.actor");
  });

  it("keeps the main that a force push overwrote, not only the new one", () => {
    const text = src();
    expect(text).toContain("FORCED: ${{ github.event.forced }}");
    const before = step(
      "main-safety-recovery.yml",
      "preserve-unexpected-push",
      "Keep the main that a forced push overwrote",
    );
    expect(before.if).toContain("steps.source.outputs.forced == 'true'");
    expect(before.run).toContain("recovery/main-before-");
    expect(before.run).toContain("git/refs");
    expect(before.run).toContain("-X POST");
    expect(before.run).toContain('sha="$PREVIOUS_SHA"');
    expect(before.run).not.toMatch(/git\s+push/);
    // A forced push is never "a normal merge", whatever pull request GitHub links to the commit.
    expect(text).toMatch(/FORCED"? = "true"/);
  });

  it("keeps the actor out of the committed record, and puts the login in the run summary only", () => {
    const text = src();
    expect(text).toContain("automated agent (name withheld)");
    expect(text).not.toContain("- Actor: \\`$ACTOR\\`");
    expect(text).toContain("ACTOR: ${{ github.actor }}");
    // The committed report is the heredoc that writes "$report"; the summary block is a separate group.
    const report = text.slice(
      text.indexOf('cat > "$report" <<EOF'),
      text.indexOf("\n          EOF\n"),
    );
    expect(report).toContain("- Actor: \\`automated agent (name withheld)\\`");
    expect(report).not.toContain("$ACTOR");
    const summary = text.slice(text.indexOf('UNEXPECTED MAIN PUSH — MANUAL REVIEW REQUIRED"'));
    expect(summary).toContain('echo "Actor: \\`$ACTOR\\`"');
    expect(summary).toContain('>> "$GITHUB_STEP_SUMMARY"');
    expect(text).not.toMatch(/github\.event\.(pusher|head_commit\.(author|committer))\.email/);
  });

  it("still never changes main", () => {
    const text = src();
    expect(text).not.toMatch(/git\s+push[^\n]*(--force|-f\b)/);
    expect(text).not.toMatch(/git\s+(reset|revert)/);
    expect(text).not.toMatch(/gh\s+pr\s+(create|merge)/);
    expect(text).not.toMatch(/-X (PATCH|DELETE|PUT)/);
  });
});

describe("the PR Validation push step says what is true and switches git's executables off first", () => {
  const text = read("pr-validation.yml");
  const start = text.indexOf(
    "      - name: Push the documentation repair to the pull request branch (auto-heal)",
  );
  const step = text.slice(start, text.indexOf("\n      - name:", start + 10));
  const comment = text.slice(text.lastIndexOf("\n\n", start), start);

  it("overrides hooks and fsmonitor before the first git command", () => {
    const override = step.indexOf(
      "export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null",
    );
    expect(override).toBeGreaterThan(-1);
    expect(step).toContain("GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false");
    const firstGit = step.search(/\bgit (status|config|add|commit|rev-parse)\b|\bci-git\.sh\b/);
    expect(firstGit).toBeGreaterThan(-1);
    expect(override).toBeLessThan(firstGit);
  });

  it("the comment no longer claims the step runs nothing of the pull request", () => {
    expect(comment).not.toMatch(/nothing of the pull request/);
    expect(comment).toMatch(/same-repository pull requests only/);
    expect(comment).toMatch(/pull request's own copy of scripts\/ci-git\.sh/);
  });
});

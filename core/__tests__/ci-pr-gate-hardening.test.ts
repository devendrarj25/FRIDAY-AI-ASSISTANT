/**
 * Three gaps of PR Validation, each pinned from the workflow and from the script behind it:
 *   - the classifier trusted a file listing that GitHub cuts off at 3000 files;
 *   - the docs-only job never ran the layout contract (arrange-project.cjs);
 *   - the docs heal ran the pull request's own release engine in a step that held the write token.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";
import { prWorkflowText } from "./helpers/pr-validation";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const scope = require("../../scripts/pr-scope.cjs") as {
  MAX_LISTED_FILES: number;
  isDocsOnly: (files: string[], options?: { changedFiles?: unknown }) => boolean;
};
type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
};
const text = prWorkflowText();
const doc = parseYaml(text) as { jobs: Record<string, { steps?: Step[] }> };
const stepsOf = (job: string) => doc.jobs[job]?.steps ?? [];

const docs = (n: number) => Array.from({ length: n }, (_, i) => `docs/page-${i}.md`);

describe("pr-scope: a file listing that GitHub cut short is never documentation only", () => {
  it("the listing limit is the 3000 files of the pulls files endpoint", () => {
    expect(scope.MAX_LISTED_FILES).toBe(3000);
  });

  it("a pull request that changed more files than the listing can hold gets the full validation", () => {
    // 3000 documentation files listed, 3001 changed: the 3001st could be code.
    expect(scope.isDocsOnly(docs(3000), { changedFiles: 3000 })).toBe(true);
    expect(scope.isDocsOnly(docs(3000), { changedFiles: 3001 })).toBe(false);
    expect(scope.isDocsOnly(docs(3000), { changedFiles: 4500 })).toBe(false);
  });

  it("a listing shorter than the changed count, or an unreadable count, is full validation", () => {
    expect(scope.isDocsOnly(docs(5), { changedFiles: 6 })).toBe(false);
    expect(scope.isDocsOnly(docs(5), { changedFiles: 5 })).toBe(true);
    // A rename lists two paths for one file: the list is longer than the count, still complete.
    expect(scope.isDocsOnly(["docs/a.md", "docs/b.md"], { changedFiles: 1 })).toBe(true);
    for (const bad of ["", "abc", -1, 1.5, null, Number.NaN]) {
      expect(scope.isDocsOnly(docs(5), { changedFiles: bad }), String(bad)).toBe(false);
    }
  });

  it("without a count it behaves as before, and code in a short list is still code", () => {
    expect(scope.isDocsOnly(docs(5))).toBe(true);
    expect(scope.isDocsOnly(["docs/a.md", "src/a.ts"], { changedFiles: 2 })).toBe(false);
  });

  it("the command line takes --changed-files in both spellings", () => {
    const run = (args: string[], files: string[]) =>
      spawnSync(process.execPath, ["scripts/pr-scope.cjs", ...args], {
        cwd: ROOT,
        encoding: "utf8",
        input: `${files.join("\n")}\n`,
      }).stdout.trim();
    expect(run([], docs(3))).toBe("docs_only=true");
    expect(run(["--changed-files", "3"], docs(3))).toBe("docs_only=true");
    expect(run(["--changed-files=3"], docs(3))).toBe("docs_only=true");
    expect(run(["--changed-files", "3001"], docs(3))).toBe("docs_only=false");
    expect(run(["--changed-files=3001"], docs(3))).toBe("docs_only=false");
    expect(run(["--changed-files", ""], docs(3))).toBe("docs_only=false");
  });

  it("the gate reads the changed count and hands it to the classifier", () => {
    const gate = stepsOf("gate").find((step) => step.id === "scope");
    expect(gate?.run).toContain("\"repos/$REPO/pulls/$PR_NUMBER\" --jq '.changed_files'");
    expect(gate?.run).toContain('node scripts/pr-scope.cjs --changed-files "$total"');
    // No count, no verdict: the full validation runs.
    expect(gate?.run).toContain("running the full validation");
  });
});

describe("the docs-only job runs the layout contract", () => {
  it("runs arrange-project.cjs in the same step as the docs and version checks", () => {
    const step = stepsOf("docs-only").find(
      (s) => s.name === "Documentation, version and type checks",
    );
    for (const command of [
      "release-engine.cjs heal --check",
      "npm run docs:check",
      "npm run verify:version",
      "node scripts/arrange-project.cjs",
      "npm run typecheck",
    ]) {
      expect(step?.run, command).toContain(command);
    }
    expect(step?.run).not.toContain("arrange-project.cjs --fix");
  });
});

describe("the docs heal holds the write token only where it commits and pushes", () => {
  const repair = stepsOf("static").find((s) => s.id === "heal-tree");
  const push = stepsOf("static").find((s) => s.id === "heal");

  it("repairs the tree in a step with no token, no gh and no push", () => {
    expect(repair?.name).toBe("Verify version/documentation synchronization (auto-heal)");
    expect(JSON.stringify(repair?.env ?? {})).not.toContain("GH_TOKEN");
    expect(JSON.stringify(repair)).not.toContain("github.token");
    expect(repair?.run).toContain("node scripts/release-engine.cjs heal --version");
    expect(repair?.run).toContain("node scripts/arrange-project.cjs --fix");
    expect(repair?.run).toContain("node scripts/release-engine.cjs verify");
    for (const forbidden of ["gh api", "ci-git.sh", "git push", "git commit", "git add"]) {
      expect(repair?.run, forbidden).not.toContain(forbidden);
    }
    // The pinned-commit guard and the fork refusal stay in front of any push.
    expect(repair?.run).toContain("PINNED-COMMIT GUARD");
    expect(repair?.env?.["PINNED_SHA"]).toBe("${{ inputs.sha }}");
    expect(repair?.run).toContain('echo "push=true" >> "$GITHUB_OUTPUT"');
  });

  it("commits and pushes in a separate step, only when the repair asked for it", () => {
    expect(push?.name).toBe("Push the documentation repair to the pull request branch (auto-heal)");
    expect(push?.if).toBe("steps.heal-tree.outputs.push == 'true'");
    expect(push?.env?.["GH_TOKEN"]).toBe("${{ github.token }}");
    expect(push?.run).toContain('git commit -m "chore: sync docs to v$version"');
    expect(push?.run).toContain('bash scripts/ci-git.sh push origin "HEAD:refs/heads/$branch"');
    // Nothing of the pull request runs here but the push helper: no node, no npm, no hooks.
    const commands = (push?.run ?? "").split("\n").filter((line) => !line.trim().startsWith("#"));
    expect(commands.join("\n")).not.toMatch(/\bnode\b|\bnpm\b|\bnpx\b/);
    expect(push?.run).toContain("GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null");
    const names = stepsOf("static").map((s) => s.id);
    expect(names.indexOf("heal")).toBeGreaterThan(names.indexOf("heal-tree"));
  });

  it("only that one step in the job names the token for a command, and the job output still points at it", () => {
    const withToken = stepsOf("static").filter((s) => s.env?.["GH_TOKEN"]);
    expect(withToken.map((s) => s.name)).toEqual([
      'Publish "PR Validation" as running on the validated commit',
      "Push the documentation repair to the pull request branch (auto-heal)",
    ]);
    expect(text).toContain("healed: ${{ steps.heal.outputs.sha }}");
  });

  it("no longer says the token stays out of reach while the repair ran with it", () => {
    expect(text).toMatch(/the repair\s+#\s+runs in a step without it/);
  });
});

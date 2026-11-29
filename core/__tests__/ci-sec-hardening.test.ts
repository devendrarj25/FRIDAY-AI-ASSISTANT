/**
 * Security Scan, Health Weekly, Auto Recover, Maintenance Cleanup and the three composite actions they share:
 * the credential the checkout leaves behind, the token each step can read, the issue body limit, and the pins.
 * These read the workflow files; nothing here starts a workflow or touches the network.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const GH = path.join(ROOT, ".github");
const text = (rel: string) => fs.readFileSync(path.join(GH, rel), "utf8");
const doc = (rel: string) => parseYaml(text(rel)) as any;
const steps = (rel: string, job: string) => doc(rel).jobs[job].steps as any[];
const live = (src: string) =>
  src
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");

describe("the checkout action can leave no credential behind", () => {
  const action = doc("actions/checkout/action.yml");
  const run = action.runs.steps[0].run as string;

  it("offers persist-credentials, on by default so every other caller is unchanged", () => {
    expect(action.inputs["persist-credentials"].default).toBe("true");
    expect(action.runs.steps[0].env.INPUT_PERSIST).toBe("${{ inputs.persist-credentials }}");
    // The header is written into the repository config only on the persist branch.
    const persist = run.indexOf('if [ "$INPUT_PERSIST" = "true" ]; then');
    expect(persist).toBeGreaterThan(-1);
    expect(run.indexOf('git config --local "http.${SERVER}/.extraheader"')).toBeGreaterThan(
      persist,
    );
    expect(run.slice(0, persist)).not.toContain('git config --local "http.${SERVER}/.extraheader"');
  });

  const gitHere = hasCommand("git") && hasCommand("bash");
  function checkout(persist: "true" | "false"): string {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-checkout-"));
    const env = {
      PATH: process.env["PATH"] ?? "",
      HOME: base,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
    };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    const source = path.join(base, "origin.git");
    fs.mkdirSync(source);
    git(source, "init", "--bare", "-q", "-b", "main");
    const seed = path.join(base, "seed");
    fs.mkdirSync(seed);
    git(seed, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(seed, "file.txt"), "x");
    git(seed, "add", "file.txt");
    git(seed, "-c", "user.name=ci", "-c", "user.email=ci@example.com", "commit", "-q", "-m", "c");
    git(seed, "push", "-q", source, "main");
    const sha = git(seed, "rev-parse", "HEAD");
    const work = path.join(base, "work");
    fs.mkdirSync(work);
    execFileSync("bash", ["-c", run], {
      env: {
        ...env,
        GITHUB_WORKSPACE: work,
        GITHUB_SHA: sha,
        INPUT_REF: "",
        INPUT_DEPTH: "1",
        INPUT_TAGS: "false",
        INPUT_SPARSE: "",
        INPUT_CONE: "true",
        INPUT_SUBMODULES: "",
        INPUT_LFS: "false",
        INPUT_PERSIST: persist,
        TOKEN: "fixture-token-value",
        REPO: "origin",
        SERVER: `file://${base}`,
      },
      stdio: "pipe",
    });
    // The remote url is file://<base>/origin.git: the script adds the .git itself.
    return fs.readFileSync(path.join(work, ".git", "config"), "utf8");
  }

  it.runIf(gitHere)("persist-credentials true keeps the header, as every caller relies on", () => {
    const config = checkout("true");
    expect(config).toContain("extraheader");
    expect(config).toContain("AUTHORIZATION: basic");
  });

  it.runIf(gitHere)("persist-credentials false leaves no token in .git/config", () => {
    const config = checkout("false");
    expect(config).not.toContain("extraheader");
    expect(config).not.toContain("AUTHORIZATION");
    expect(config).not.toContain(
      Buffer.from("x-access-token:fixture-token-value").toString("base64"),
    );
  });
});

describe("Health Weekly: the issue token reaches only the step that files the issue", () => {
  const job = doc("workflows/health-weekly.yml").jobs.health;
  const all = steps("workflows/health-weekly.yml", "health");
  const ISSUE = "Open, update or close the single health issue";

  it("holds no job-wide GH_TOKEN, and checks out without persisting credentials", () => {
    expect(job.env?.GH_TOKEN).toBeUndefined();
    const checkout = all.find((s) => String(s.uses ?? "").includes("actions/checkout"));
    expect(checkout.with["persist-credentials"]).toBe("false");
    const holders = all.filter((s) => s.env?.GH_TOKEN !== undefined);
    expect(holders.map((s) => s.name)).toEqual([ISSUE]);
    expect(holders[0].env.GH_REPO).toBe("${{ github.repository }}");
  });

  it("passes the run facts through env, not into the script text", () => {
    const issue = all.find((s) => s.name === ISSUE);
    expect(issue.run).not.toContain("${{");
    expect(issue.env.RUN_URL).toBe(
      "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
    );
    expect(issue.env.HEALTH_OUTCOME).toBe("${{ steps.health.outcome }}");
  });

  it("caps the report so GitHub's 65536-character body limit cannot stop the issue", () => {
    const issue = all.find((s) => s.name === ISSUE);
    expect(issue.run).toContain("head -c 60000");
    expect(issue.run).toMatch(/truncated/);
    expect(issue.run).toContain("--body-file");
  });

  it.runIf(hasCommand("bash") && hasCommand("iconv") && hasCommand("head"))(
    "a 200 kB report is cut under the limit, whole characters only, with the truncation line",
    () => {
      const issue = all.find((s) => s.name === ISSUE);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-health-"));
      // The leading letter makes the 60000-byte cut fall in the middle of a two-byte character.
      fs.writeFileSync(path.join(dir, "health-report.md"), `a${"é".repeat(100_000)}`);
      const bin = path.join(dir, "bin");
      fs.mkdirSync(bin);
      // A stand-in gh: list finds nothing, create saves the body file it was given.
      fs.writeFileSync(
        path.join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          'if [ "$2" = "list" ]; then exit 0; fi',
          'while [ $# -gt 0 ]; do if [ "$1" = "--body-file" ]; then cp "$2" "$PWD/sent.md"; fi; shift; done',
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      execFileSync("bash", ["-c", issue.run], {
        cwd: dir,
        env: {
          PATH: `${bin}:${process.env["PATH"]}`,
          RUN_URL: "https://example.invalid/run/1",
          HEALTH_OUTCOME: "failure",
          GH_TOKEN: "x",
          GH_REPO: "o/r",
        },
        stdio: "pipe",
      });
      const sent = fs.readFileSync(path.join(dir, "sent.md"), "utf8");
      expect(sent.length).toBeLessThan(65_536);
      expect(sent).not.toContain("�");
      expect(sent).toMatch(/truncated/);
      expect(sent).toContain("https://example.invalid/run/1");
    },
  );
});

describe("Security Scan does what its header says", () => {
  const src = text("workflows/security.yml");
  const wf = doc("workflows/security.yml");

  it("has one CodeQL job that fetches nothing, holds no token scope and says once it is not running", () => {
    const job = wf.jobs.codeql;
    expect(job.strategy).toBeUndefined();
    expect(job.permissions).toEqual({ contents: "read" });
    const body = job.steps as any[];
    expect(body.filter((s) => String(s.uses ?? "").includes("checkout"))).toEqual([]);
    expect(body).toHaveLength(1);
    expect(body[0].run).toMatch(/CodeQL is not running/);
    expect(body[0].run).toContain("allow-listed");
    expect(src).not.toMatch(/security-events:\s*write/);
    expect(src).not.toMatch(/actions:\s*read/);
    // The header no longer reads as if code scanning happens here.
    expect(src.split("\n").slice(0, 20).join("\n")).toMatch(/does not run/);
  });

  it("starts no pull request and so keeps no pull request branch", () => {
    expect(wf.on.pull_request).toBeUndefined();
    const code = live(src);
    expect(code).not.toContain("github.event.pull_request");
    expect(code).not.toContain("pull-requests:");
    expect(wf.concurrency.group).toBe("friday-security-${{ github.ref_name }}");
    const scope = wf.jobs.scope;
    expect(scope.permissions).toBeUndefined();
    expect(scope.if).toBeUndefined();
    expect(scope.outputs.docs_only).toContain("steps.scope.outputs.docs_only");
    const scopeText = JSON.stringify(scope.steps);
    expect(scopeText).toContain("docs_only=false");
    expect(scopeText).not.toContain("checkout");
    expect(scopeText).not.toContain("gh api");
  });

  it("runs the secret scanner with no network and no template expression in a script", () => {
    const run = (wf.jobs.secrets.steps as any[]).find(
      (s) => s.name === "Scan for committed secrets",
    ).run as string;
    expect(run).toContain("--network none");
    for (const job of Object.values<any>(wf.jobs)) {
      for (const step of job.steps as any[]) {
        if (typeof step.run === "string") expect(step.run).not.toContain("${{");
      }
    }
  });
});

describe("Maintenance Cleanup reports every failure and sees every release and run", () => {
  const wf = doc("workflows/maintenance.yml");
  const src = text("workflows/maintenance.yml");
  const apply = (wf.jobs.cleanup.steps as any[]).find((s) => s.name === "Apply the plan");

  it("keeps its write scopes on the job, not on the whole workflow", () => {
    expect(wf.permissions).toEqual({});
    expect(wf.jobs.cleanup.permissions).toEqual({
      contents: "write",
      actions: "write",
      "pull-requests": "read",
    });
  });

  it("counts failed deletes, warns per failure and writes a summary line", () => {
    expect(apply.run).not.toMatch(/gh release delete[^\n]*&&\s*echo/);
    expect(apply.run).not.toContain(">/dev/null 2>&1");
    expect(apply.run).toContain("::warning::");
    expect(apply.run).toMatch(/failed=\$\(\(failed \+ 1\)\)/);
    expect(apply.run).toContain('"$GITHUB_STEP_SUMMARY"');
    expect(apply.run).toMatch(/could not be deleted|could not delete/);
  });

  it("reads up to 1000 releases and 1000 runs, not the newest 100 and 300", () => {
    expect(src).toContain("gh release list --limit 1000");
    expect(src).toContain("gh run list --limit 1000");
    expect(src).not.toContain("--limit 100 ");
    expect(src).not.toContain("--limit 300");
  });

  it.runIf(process.platform !== "win32" && hasCommand("bash") && hasCommand("jq"))(
    "a failing delete is counted, not hidden",
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-maint-"));
      const bin = path.join(dir, "bin");
      fs.mkdirSync(bin);
      fs.mkdirSync(path.join(dir, "scripts"));
      fs.writeFileSync(path.join(dir, "scripts", "ci-delete-branch.sh"), "exit 0\n");
      fs.writeFileSync(
        path.join(dir, "plan.json"),
        JSON.stringify({
          branches: [],
          testReleases: ["v-bad", "v-ok"],
          officialReleases: [],
          runs: [7, 8],
        }),
      );
      // gh fails for the release v-bad and for the run 7, succeeds for the rest.
      fs.writeFileSync(
        path.join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          'case "$*" in *v-bad*|"run delete 7") exit 1 ;; esac',
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const summary = path.join(dir, "summary.md");
      const out = execFileSync("bash", ["-c", apply.run], {
        cwd: dir,
        env: { PATH: `${bin}:${process.env["PATH"]}`, GITHUB_STEP_SUMMARY: summary },
        encoding: "utf8",
        stdio: "pipe",
      });
      expect(out).toContain("::warning::");
      expect(out).toContain("v-bad");
      expect(out).toContain("deleted release v-ok");
      expect(fs.readFileSync(summary, "utf8")).toMatch(/2 deletion\(s\) failed/);
    },
  );
});

describe("Auto Recover stays inside GitHub's re-run window", () => {
  it("looks back 30 days, the longest a run can be re-run", () => {
    const src = text("workflows/auto-recover.yml");
    expect(src).toContain("date -u -d '30 days ago'");
    expect(src).not.toContain("35 days");
  });
});

describe("the toolchain actions pin what they can and cap what floats", () => {
  const node = text("actions/friday-node/action.yml");
  const python = text("actions/python/action.yml");

  it("never pastes a shell value into node -e source and caps npm at the declared major", () => {
    expect(node).not.toContain("'$node_min'");
    expect(node).toContain("process.env.NODE_MIN");
    expect(node).not.toContain('"npm@>=');
    expect(node).toMatch(/npm@\^\$\{npm_min\}/);
    // Why the Node line floats, stated next to the download.
    expect(node).toMatch(/floats on purpose/);
  });

  it("pins uv to an exact version and pin-freshness watches it", () => {
    expect(python).toMatch(/pip install --quiet "uv==\d+\.\d+\.\d+"/);
    const freshness = require_(path.join(ROOT, "scripts/pin-freshness.cjs")) as {
      PINS: Array<{ name: string; files: string[]; pattern: RegExp; source: { pypi?: string } }>;
    };
    const uv = freshness.PINS.find((pin) => pin.name === "uv");
    expect(uv?.files).toEqual([".github/actions/python/action.yml"]);
    expect(uv?.source).toEqual({ pypi: "uv" });
    const found = [...python.matchAll(uv!.pattern)].map((m) => m[1]);
    expect(found).toHaveLength(1);
  });
});

/**
 * Security Scan, Health Weekly, Auto Recover, Maintenance Cleanup and the three composite actions they share:
 * the credential the checkout leaves behind, the token each step can read, the issue body limit, and the pins.
 * These read the workflow files; nothing here starts a workflow or touches the network.
 */
import { execFileSync, spawnSync } from "node:child_process";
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

describe("no checkout credential is left where nothing pushes", () => {
  // The jobs that never write to the repository with git keep no token in .git/config at all, so no later step (the
  // project's npm ci, setup and doctor downloading the newest tools, the build, the tests) can read one.
  const READ_ONLY: [string, string[]][] = [
    [
      "workflows/pr-validation.yml",
      [
        "gate",
        "kernel",
        "kernel-windows",
        "tests-linux",
        "tests-windows",
        "package-windows",
        "update-windows",
        "lifecycle-windows",
        "root-update-windows",
        "validate",
        "secrets",
        "audit",
      ],
    ],
    ["workflows/security.yml", ["secrets", "audit"]],
    ["workflows/test-build.yml", ["test-build"]],
    ["workflows/safe-merge.yml", ["merge"]],
    [
      "workflows/release.yml",
      ["plan", "pin", "evidence", "confirm-checks", "verify-main", "publish", "confirm"],
    ],
    ["workflows/health-weekly.yml", ["health"]],
  ];
  const checkoutOf = (rel: string, job: string) =>
    steps(rel, job).find((s) => String(s.uses ?? "").endsWith("/.github/actions/checkout"));

  it("passes persist-credentials false in every job that pushes nothing", () => {
    for (const [rel, jobs] of READ_ONLY) {
      for (const job of jobs) {
        const checkout = checkoutOf(rel, job);
        expect(checkout, `${rel} ${job}`).toBeDefined();
        expect(checkout.with?.["persist-credentials"], `${rel} ${job}`).toBe("false");
      }
    }
  });

  it("those jobs reach the remote only through scripts/ci-git.sh, with the token on that one step", () => {
    for (const [rel, jobs] of READ_ONLY) {
      for (const job of jobs) {
        const body = doc(rel).jobs[job];
        const all = steps(rel, job);
        const from = all.findIndex((s) =>
          String(s.uses ?? "").endsWith("/.github/actions/checkout"),
        );
        // Steps before the checkout have no .git/config to lean on; only the steps after it are checked.
        for (const step of all.slice(from + 1)) {
          const run = String(step.run ?? "");
          for (const line of run.split("\n")) {
            if (line.trim().startsWith("#")) continue;
            // A bare git fetch, ls-remote, pull or push would need the credential the checkout no longer keeps.
            expect(line, `${rel} ${job}: ${step.name}`).not.toMatch(
              /(^|[\s;&|(])git\s+(fetch|push|pull|ls-remote)\b/,
            );
          }
          if (run.includes("scripts/ci-git.sh")) {
            const token = step.env?.GH_TOKEN ?? body.env?.GH_TOKEN;
            expect(token, `${rel} ${job}: ${step.name}`).toBe("${{ github.token }}");
          }
        }
      }
    }
  });

  it("every PR Validation job is either listed read-only above or is one of the jobs that push", () => {
    // A new job added to the graph must be classified here, so a checkout that keeps the token cannot slip in unnoticed.
    const readOnly = new Set(READ_ONLY.find(([rel]) => rel === "workflows/pr-validation.yml")![1]);
    const pushers = new Set(["static", "docs-only"]);
    const jobs = Object.keys(doc("workflows/pr-validation.yml").jobs);
    for (const job of jobs) {
      expect(
        readOnly.has(job) || pushers.has(job),
        `pr-validation job ${job} is unclassified`,
      ).toBe(true);
    }
    for (const job of readOnly) expect(jobs, `listed job ${job} must exist`).toContain(job);
  });

  it("the jobs that push keep the default and still remove the credential before untrusted code where they run it", () => {
    for (const [rel, job] of [
      ["workflows/pr-validation.yml", "static"],
      ["workflows/pr-validation.yml", "docs-only"],
      ["workflows/release.yml", "prepare"],
    ] as const) {
      const all = steps(rel, job);
      expect(checkoutOf(rel, job).with?.["persist-credentials"], `${rel} ${job}`).toBeUndefined();
      expect(
        all.some((s) => /Remove the checkout credential/.test(String(s.name ?? ""))),
        `${rel} ${job}`,
      ).toBe(true);
    }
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
    // The npm floor is read from config/toolchain-versions.json (npmMinimum), never typed in the action, not even in
    // a comment that would go stale.
    expect(node).toContain("npmMinimum");
    expect(node).not.toMatch(/engines[^\n]*>=\s*\d/);
    expect(node).not.toMatch(/npm@\^?\d/);
  });

  it("installs the newest uv at run time and prints the version it used (no exact pin to fall behind)", () => {
    expect(python).toContain('"$RUNNER_TEMP/uvenv/bin/python" -m pip install --quiet --upgrade uv');
    expect(python).toContain('"$RUNNER_TEMP/uvenv/bin/uv" --version');
    expect(python).not.toMatch(/uv==/);
    // uv is reached only when the newest allowed series is missing, and only on Linux.
    expect(python.indexOf("--upgrade uv")).toBeGreaterThan(
      python.indexOf('[ "$found" != "$newest" ]'),
    );
  });
});

describe("the signing certificate and its password reach only the pack and sign phases", () => {
  const pipeline = require_("../../scripts/build-pipeline.cjs");
  const NAMES = [
    "CSC_LINK",
    "WIN_CSC_LINK",
    "CSC_KEY_PASSWORD",
    "WIN_CSC_KEY_PASSWORD",
    "FRIDAY_PFX",
    "FRIDAY_PFX_PASSWORD",
    "FRIDAY_PFX_DISPOSABLE",
  ];
  // Sets the signing names on this process for one test and puts the old values back afterwards.
  const withSecrets = async (pfx: string, body: () => Promise<void> | void) => {
    const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
    Object.assign(process.env, {
      CSC_LINK: pfx,
      WIN_CSC_LINK: pfx,
      CSC_KEY_PASSWORD: "pw-under-test",
      WIN_CSC_KEY_PASSWORD: "pw-under-test",
      FRIDAY_PFX: pfx,
      FRIDAY_PFX_PASSWORD: "pw-under-test",
    });
    try {
      await body();
    } finally {
      pipeline.releaseSigningEnv?.({ removeFile: false });
      for (const name of NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  };

  it("a child the build starts for verify-boot sees no certificate path or password", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sign-isolation-"));
    try {
      fs.mkdirSync(path.join(dir, "scripts"));
      const seen = path.join(dir, "seen.json");
      // A stand-in verify-boot: it records which signing names its environment holds.
      fs.writeFileSync(
        path.join(dir, "scripts", "verify-boot.cjs"),
        `require("fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(${JSON.stringify(NAMES)}.filter((n) => process.env[n] !== undefined)));`,
      );
      const pfx = path.join(dir, "friday-signing.pfx");
      fs.writeFileSync(pfx, "pfx");
      await withSecrets(pfx, async () => {
        const options = pipeline.parseArgs([
          "node",
          "build-pipeline.cjs",
          "--caller",
          "test",
          "--from",
          "verify-boot",
          "--through",
          "verify-boot",
          "--report",
          path.join(dir, "report.json"),
        ]);
        const report = await pipeline.runPipeline(options, dir);
        expect(report.ok, JSON.stringify(report.phases)).toBe(true);
        // The report still says signing was asked for: the build knows, its children do not.
        expect(report.sign).toBe("requested");
        expect(JSON.parse(fs.readFileSync(seen, "utf8"))).toEqual([]);
        // Nothing that needs them was selected, so they are gone from this process too.
        for (const name of NAMES) expect(process.env[name], name).toBeUndefined();
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the sign phase gets them; afterwards they are gone and a disposable certificate file is deleted", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sign-phase-"));
    try {
      fs.mkdirSync(path.join(dir, "release"));
      const pfx = path.join(dir, "friday-signing.pfx");
      fs.writeFileSync(pfx, "pfx");
      await withSecrets(pfx, async () => {
        process.env["FRIDAY_PFX_DISPOSABLE"] = "1";
        pipeline.holdSigningEnv(process.env);
        for (const name of NAMES) expect(process.env[name], name).toBeUndefined();
        // electron-builder (the pack phase) still receives the certificate.
        expect(pipeline.builderChildEnv({ sign: "auto" })["CSC_LINK"]).toBe(pfx);
        const calls: { args: string[]; env: Record<string, string> }[] = [];
        expect(
          pipeline.signHook({ sign: "auto" }, dir, {
            run: (_file: string, args: string[], extra: { env: Record<string, string> }) => {
              calls.push({ args, env: extra.env });
              return { status: 0 };
            },
          }),
        ).toBe("signed");
        expect(calls).toHaveLength(1);
        expect(calls[0]!.args).toContain(pfx);
        expect(calls[0]!.env["CSC_KEY_PASSWORD"]).toBe("pw-under-test");
        pipeline.releaseSigningEnv();
        expect(fs.existsSync(pfx)).toBe(false);
        expect(pipeline.builderChildEnv({ sign: "auto" })["CSC_LINK"]).toBeUndefined();
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a certificate the owner keeps (not marked disposable) is never deleted", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sign-keep-"));
    try {
      const pfx = path.join(dir, "owner.pfx");
      fs.writeFileSync(pfx, "pfx");
      await withSecrets(pfx, () => {
        pipeline.holdSigningEnv(process.env);
        pipeline.releaseSigningEnv();
        expect(fs.existsSync(pfx)).toBe(true);
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the friday-build action marks its certificate file disposable on the build step alone", () => {
    const action = doc("actions/friday-build/action.yml");
    const holders = (action.runs.steps as any[]).filter((s) =>
      Object.keys(s.env ?? {}).some((name) => NAMES.includes(name)),
    );
    expect(holders.map((s) => s.name)).toEqual(["Build, verify and exercise the installer"]);
    expect(holders[0].env.FRIDAY_PFX_DISPOSABLE).toBe(
      "${{ steps.signing.outputs.pfx && '1' || '' }}",
    );
  });
});

describe("the CI tools never install into the job's own Python", () => {
  // A hijacked release of zizmor, pip-audit or uv could drop a .pth or sitecustomize file into the interpreter it is
  // installed into, and that file runs on every later python call of the job. Each tool goes into a throwaway venv
  // under RUNNER_TEMP instead and is called by its full path (the newest release at run time, no pin, no age gate).
  const FILES = [
    "workflows/pr-validation.yml",
    "workflows/security.yml",
    "workflows/health-weekly.yml",
    "actions/python/action.yml",
  ];
  const TOOLS = ["zizmor", "pip-audit", "uv"];

  it("no workflow or action runs pip install for a CI tool with the job's python", () => {
    for (const rel of FILES) {
      const src = live(text(rel));
      for (const tool of TOOLS) {
        expect(src, `${rel} ${tool}`).not.toMatch(
          new RegExp(`(^|[\\s;&|(])python3? -m pip install[^\\n]*[\\s"]${tool}(\\s|$)`, "m"),
        );
        // A bare pip command (at the start of a command, not `python -m pip`) is the job's Python too.
        expect(src, `${rel} ${tool}`).not.toMatch(
          new RegExp(`(^|[;&|(])\\s*pip3? install[^\\n]*\\s${tool}(\\s|$)`, "m"),
        );
      }
    }
  });

  it("each tool gets its own venv, is called by its full path and prints the version that ran", () => {
    const pr = live(text("workflows/pr-validation.yml"));
    expect(pr).toContain('tools="$RUNNER_TEMP/ci-tools/zizmor"');
    expect(pr).toMatch(/"\$tools\/bin\/zizmor" --offline/);
    expect(pr).not.toMatch(/(^|\s)zizmor --offline/m);
    for (const rel of [
      "workflows/pr-validation.yml",
      "workflows/security.yml",
      "workflows/health-weekly.yml",
    ]) {
      const src = live(text(rel));
      expect(src, rel).toContain('tools="$RUNNER_TEMP/ci-tools/pip-audit"');
      expect(src, rel).toContain('"$tools/bin/python" -m pip_audit --version');
      // scripts/advisory-audit.cjs calls `python -m pip_audit`: a one-file shim that execs the venv's python by its
      // full path is put first on PATH for that command only, so python3 and every later step keep the job's Python.
      expect(src, rel).toContain('PATH="$RUNNER_TEMP/ci-tools/pip-audit-shim:$PATH" node scripts/');
      expect(src, rel).not.toMatch(/GITHUB_PATH[^\n]*ci-tools|ci-tools[^\n]*GITHUB_PATH/);
    }
    const python = live(text("actions/python/action.yml"));
    expect(python).toContain('python3 -m venv "$RUNNER_TEMP/uvenv"');
    expect(python).toContain('"$RUNNER_TEMP/uvenv/bin/uv" --version');
  });

  it.runIf(hasCommand("bash") && hasCommand("python3"))(
    "the pip-audit shim runs the venv's python, so pip_audit is found there and only there",
    () => {
      const step = steps("workflows/security.yml", "audit").find(
        (s) => s.name === "Dependency advisories",
      );
      const shim = (step.run as string)
        .split("\n")
        .filter((line: string) => /shim/.test(line) && !/node scripts\//.test(line))
        .join("\n");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ci-shim-"));
      try {
        // A stand-in venv python that says who it is.
        const tools = path.join(dir, "ci-tools", "pip-audit", "bin");
        fs.mkdirSync(tools, { recursive: true });
        fs.writeFileSync(path.join(tools, "python"), '#!/bin/sh\necho "venv python $*"\n', {
          mode: 0o755,
        });
        const out = execFileSync(
          "bash",
          [
            "-e",
            "-c",
            `tools="$RUNNER_TEMP/ci-tools/pip-audit"\n${shim}\n"$RUNNER_TEMP/ci-tools/pip-audit-shim/python" -m pip_audit`,
          ],
          { env: { PATH: process.env["PATH"], RUNNER_TEMP: dir }, encoding: "utf8" },
        );
        expect(out.trim()).toBe("venv python -m pip_audit");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("the release workflows keep step outputs and the repository name out of script text", () => {
  /** Every ${{ ... }} expression that sits inside a run: block of the file. */
  const inRun = (rel: string) => {
    const found: { job: string; step: string; expr: string }[] = [];
    for (const [job, def] of Object.entries<any>(doc(rel).jobs)) {
      for (const step of def.steps ?? []) {
        for (const expr of String(step.run ?? "").match(/\$\{\{[^}]*\}\}/g) ?? [])
          found.push({ job, step: step.name, expr });
      }
    }
    return found;
  };

  it("test-build.yml has no expression at all inside a run: block", () => {
    expect(inRun("workflows/test-build.yml")).toEqual([]);
  });

  it("release.yml pastes only the plan's own tag, version, sha and exists, the pending mode, and nothing else", () => {
    // These values are produced by scripts/release-engine.cjs (a validated four-part version, its tag, a commit id,
    // true or false) and are pinned in their steps by other tests; every other expression goes through env.
    const allowed = new Set([
      "${{ steps.plan.outputs.tag }}",
      "${{ steps.plan.outputs.version }}",
      "${{ steps.plan.outputs.sha }}",
      "${{ steps.plan.outputs.exists }}",
      "${{ steps.pending.outputs.mode }}",
    ]);
    const rest = inRun("workflows/release.yml").filter((e) => !allowed.has(e.expr));
    expect(rest).toEqual([]);
    for (const e of inRun("workflows/release.yml")) {
      expect(["prepare", "publish"], `${e.job}: ${e.step}`).toContain(e.job);
    }
  });

  it("no workflow or action asks for id-token: write (no OIDC, no third-party attestation action)", () => {
    for (const dir of ["workflows", "actions"]) {
      const base = path.join(GH, dir);
      const files = fs.readdirSync(base, { recursive: true, encoding: "utf8" });
      for (const file of files.filter((f) => /\.ya?ml$/.test(f))) {
        const body = fs.readFileSync(path.join(base, file), "utf8");
        expect(body, `${dir}/${file}`).not.toMatch(/id-token:\s*write/);
        expect(body, `${dir}/${file}`).not.toMatch(/uses:\s*actions\/attest/);
      }
    }
  });

  it("every job that runs steps has a timeout, and the delete_branch input is the string expression", () => {
    for (const file of fs
      .readdirSync(path.join(GH, "workflows"))
      .filter((f) => f.endsWith(".yml"))) {
      for (const [name, job] of Object.entries<any>(doc(`workflows/${file}`).jobs)) {
        // A job that calls a reusable workflow cannot carry timeout-minutes; the called jobs have their own.
        if (job.uses) continue;
        expect(job["timeout-minutes"], `${file} ${name}`).toBeGreaterThan(0);
      }
    }
    // actionlint reads a bare "true" as a bool and refuses it for safe-merge's string input; the expression stays a string.
    expect(text("workflows/release.yml")).toContain("delete_branch: ${{ 'true' }}");
    expect(text("workflows/release.yml")).not.toContain('delete_branch: "true"');
  });

  it("Test Build keeps an unpublished build as an owner-only draft and verifies the published one through the script", () => {
    const wf = doc("workflows/test-build.yml");
    const draft = wf.jobs["test-build"].steps.find((s: any) => s.id === "draft");
    expect(draft.if).toBe("${{ !inputs.publish }}");
    expect(draft.run).toContain("--keep-draft");
    expect(draft.run).toContain("--prerelease");
    expect(draft.run).not.toContain("--clobber");
    const publish = wf.jobs["test-build"].steps.find((s: any) =>
      String(s.name).startsWith("Publish the TEST prerelease"),
    );
    expect(publish.run).not.toContain("--keep-draft");
    expect(publish.run).toContain("scripts/verify-published-release.cjs --tag");
    expect(publish.run).not.toContain("gh release download");
    const last = wf.jobs["test-build"].steps.at(-1);
    expect(last.env.DRAFT_URL).toBe("${{ steps.draft.outputs.draft_url }}");
  });

  it("stage=verify skips plan and publish, so every job it can start has its own owner gate and main-only refusal", () => {
    const wf = doc("workflows/release.yml");
    const jobs = Object.entries<any>(wf.jobs);
    const reachable = jobs
      .filter(([, job]) => String(job.if ?? "").includes("inputs.stage == 'verify'"))
      .map(([name]) => name);
    expect(reachable).toEqual(["confirm", "cleanup"]);
    for (const name of reachable) {
      const [actor, main] = wf.jobs[name].steps;
      expect(actor.name, name).toBe("Only the owner and the two GitHub bots may run this");
      expect(actor.env, name).toEqual({
        OWNER: "${{ github.repository_owner }}",
        ACTOR: "${{ github.actor }}",
        TRIGGERING_ACTOR: "${{ github.triggering_actor }}",
      });
      expect(actor.run, name).toContain('"$OWNER"|"github-actions[bot]"|"dependabot[bot]") ;;');
      expect(actor.run, name).toContain("exit 1");
      expect(main.name, name).toBe("Refuse anything but a manual run on main");
      expect(main.run, name).toContain('[ "$REF_NAME" = "main" ]');
      expect(main.run, name).toContain('[ "$EVENT_NAME" = "workflow_dispatch" ]');
      // Both run before the delete token or the repository is touched.
      const firstUse = wf.jobs[name].steps.findIndex((s: any) => s.uses);
      if (firstUse !== -1) expect(firstUse, name).toBeGreaterThan(1);
    }
    // Every other job that can write is held back from stage=verify by its own condition.
    for (const [name, job] of jobs) {
      if (reachable.includes(name) || job.permissions?.contents !== "write") continue;
      expect(String(job.if), name).toMatch(/inputs\.stage == '(prepare|publish|all)'/);
      expect(String(job.if), name).not.toContain("'verify'");
    }
  });

  it("a Test Build draft carries its run id in its tag and Maintenance trims only that shape", () => {
    const wf = doc("workflows/test-build.yml");
    const draft = wf.jobs["test-build"].steps.find((s: any) => s.id === "draft");
    expect(draft.run).toContain('tag="$TEST_TAG-draft.$GITHUB_RUN_ID"');
    const trim = (doc("workflows/maintenance.yml").jobs.cleanup.steps as any[]).find(
      (s) => s.name === "Trim old owner-only Test Build drafts",
    );
    expect(trim.run).toContain("[0-9]+-draft");
    expect(trim.run).toContain("-test");
  });

  it("Maintenance Cleanup trims only draft test prereleases, newest 3 kept, never a published release", () => {
    const step = (doc("workflows/maintenance.yml").jobs.cleanup.steps as any[]).find(
      (s) => s.name === "Trim old owner-only Test Build drafts",
    );
    expect(step.if).toBe("env.APPLY == 'true'");
    expect(step.run).toContain(".draft and .prerelease and");
    expect(step.run).toContain("tail -n +4");
    expect(step.run).not.toContain("--cleanup-tag");
    expect(step.run).not.toContain("gh release delete");
  });
});

describe("the composite actions: masked auth, sparse modes, UTF-8 logs, bounded downloads", () => {
  const checkout = doc("actions/checkout/action.yml");
  const checkoutRun = checkout.runs.steps[0].run as string;
  const gitHere = hasCommand("git") && hasCommand("bash");

  it("checkout registers the derived basic-auth value as a mask right after it is built", () => {
    const built = checkoutRun.indexOf("auth=$(");
    const mask = checkoutRun.indexOf('echo "::add-mask::${auth}"');
    expect(built).toBeGreaterThan(-1);
    expect(mask).toBeGreaterThan(built);
    // No git command that could print the header runs between building the value and masking it.
    expect(live(checkoutRun.slice(built, mask))).not.toMatch(/\bgit\b/);
  });

  it("checkout documents that fetch-tags needs fetch-depth 0 and where each sparse mode applies", () => {
    expect(checkout.inputs["fetch-tags"].description).toContain("fetch-depth 0");
    expect(checkout.inputs["sparse-checkout"].description).toContain("directories");
    expect(checkout.inputs["sparse-checkout-cone-mode"].description).toContain("non-cone");
    // The header names the form the callers use.
    expect(text("actions/checkout/action.yml").split("\n").slice(0, 8).join("\n")).toContain(
      "$/.github/actions/checkout",
    );
  });

  function sparse(cone: "true" | "false", pattern: string): { files: string[]; stderr: string } {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sparse-"));
    const env = {
      PATH: process.env["PATH"] ?? "",
      HOME: base,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
    };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    const seed = path.join(base, "seed");
    fs.mkdirSync(path.join(seed, "docs"), { recursive: true });
    fs.mkdirSync(path.join(seed, "scripts"));
    fs.mkdirSync(path.join(seed, "other"));
    fs.writeFileSync(path.join(seed, "docs", "a.txt"), "a");
    fs.writeFileSync(path.join(seed, "scripts", "pr-scope.cjs"), "b");
    fs.writeFileSync(path.join(seed, "other", "c.txt"), "c");
    git(seed, "init", "-q", "-b", "main");
    git(seed, "add", ".");
    git(seed, "-c", "user.name=ci", "-c", "user.email=ci@example.com", "commit", "-q", "-m", "c");
    const bare = path.join(base, "origin.git");
    fs.mkdirSync(bare);
    git(bare, "init", "--bare", "-q", "-b", "main");
    git(seed, "push", "-q", bare, "main");
    const work = path.join(base, "work");
    fs.mkdirSync(work);
    const result = spawnSync("bash", ["-c", checkoutRun], {
      env: {
        ...env,
        GITHUB_WORKSPACE: work,
        GITHUB_SHA: git(seed, "rev-parse", "HEAD"),
        INPUT_REF: "",
        INPUT_DEPTH: "1",
        INPUT_TAGS: "false",
        INPUT_SPARSE: pattern,
        INPUT_CONE: cone,
        INPUT_SUBMODULES: "",
        INPUT_LFS: "false",
        INPUT_PERSIST: "false",
        TOKEN: "fixture-token-value",
        REPO: "origin",
        SERVER: `file://${base}`,
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    const files = git(work, "ls-files", "-z")
      .split("\0")
      .filter(Boolean)
      .filter((file) => fs.existsSync(path.join(work, file)))
      .sort();
    return { files, stderr: String(result.stderr) };
  }

  it.runIf(gitHere)(
    "non-cone mode checks out a single file and cone mode takes directories",
    () => {
      const single = sparse("false", "scripts/pr-scope.cjs");
      expect(single.files).toEqual(["scripts/pr-scope.cjs"]);
      const cone = sparse("true", "docs other");
      expect(cone.files).toEqual(["docs/a.txt", "other/c.txt"]);
      // Cone mode writes the cone format itself: no pattern warning, no silent fall back to non-cone.
      expect(cone.stderr).not.toContain("unrecognized pattern");
      expect(cone.stderr).not.toContain("disabling cone pattern matching");
    },
  );

  it("friday-build writes the setup and doctor logs as UTF-8 and the explainer reads either encoding", () => {
    const action = text("actions/friday-build/action.yml");
    const code = live(action);
    expect(code).not.toMatch(/Tee-Object\s+-FilePath/);
    for (const kind of ["setup", "doctor"]) {
      expect(code).toContain(`friday-${kind}.log"`);
      expect(code).toMatch(
        new RegExp(
          `call npm run ${kind} 2>&1" \\| ForEach-Object \\{ \\$_; \\[IO\\.File\\]::AppendAllText\\(\\$log,`,
        ),
      );
    }
    // A stale log from an earlier run is emptied first, so the append cannot extend it.
    expect(code.match(/\[IO\.File\]::WriteAllText\(\$log, "", \$utf8\)/g)).toHaveLength(2);
    expect(code).toContain("UTF8Encoding $false");
    expect(code).toContain('b.toString("utf16le")');
    expect(code).toContain('tail_log "$log" 80');
    expect(code).toContain('tail_log "$log" 40');
    expect(code).not.toMatch(/^\s*tail -n (80|40) "\$log"/m);
  });

  it("friday-build passes the Vitest report only when the file exists", () => {
    const code = live(text("actions/friday-build/action.yml"));
    expect(code).toContain(
      "if [ -f test-results/vitest.json ]; then vitest_args+=(test-results/vitest.json); fi",
    );
    expect(code).toContain(
      'node scripts/vitest-failure-summary.cjs "${vitest_args[@]}" --pipeline',
    );
    expect(code).not.toContain("vitest-failure-summary.cjs test-results/vitest.json");
  });

  it.runIf(hasCommand("node") && hasCommand("bash"))(
    "the explainer's tail_log decodes a UTF-16 log, a UTF-8 log, and a missing last newline",
    () => {
      const run = (doc("actions/friday-build/action.yml").runs.steps as any[]).find(
        (s) => s.name === "Explain a failed build",
      ).run as string;
      const start = run.indexOf("tail_log() {");
      const end = run.indexOf("\n}\n", start);
      expect(start).toBeGreaterThan(-1);
      const fn = run.slice(start, end + "\n}\n".length);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-taillog-"));
      const utf16 = path.join(dir, "u16.log");
      const utf8 = path.join(dir, "u8.log");
      const lines = Array.from({ length: 6 }, (_, i) => `line ${i + 1} installed; the`);
      fs.writeFileSync(
        utf16,
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from(lines.join("\r\n") + "\r\n", "utf16le"),
        ]),
      );
      fs.writeFileSync(utf8, lines.join("\n"));
      const tail = (file: string) =>
        execFileSync("bash", ["-c", `${fn}\ntail_log "$1" 2`, "bash", file], { encoding: "utf8" });
      expect(tail(utf16)).toBe("line 5 installed; the\nline 6 installed; the\n");
      expect(tail(utf16)).not.toContain("\0");
      expect(tail(utf8)).toBe("line 5 installed; the\nline 6 installed; the\n");
    },
  );

  it("friday-node bounds both downloads and takes the checksum and the archive from one patch folder", () => {
    const code = live(text("actions/friday-node/action.yml"));
    expect(code).toContain(
      "--retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 600",
    );
    expect(code).not.toMatch(/^\s*(sums=\$\()?curl /m);
    expect(code).toContain(
      'fetch "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/SHASUMS256.txt"',
    );
    expect(code).toContain('fetch "https://nodejs.org/dist/${ver}/SHASUMS256.txt"');
    expect(code).toContain('fetch -o "$RUNNER_TEMP/$file" "https://nodejs.org/dist/${ver}/$file"');
    // The archive is never requested from the moving folder.
    expect(code).not.toMatch(/latest-v\$\{NODE_MAJOR\}\.x\/\$file/);
  });

  it("python says once, on every OS, when the newest allowed series is not on the runner", () => {
    const code = live(text("actions/python/action.yml"));
    const notice = code.match(/::notice title=Python::/g) ?? [];
    expect(notice).toHaveLength(1);
    expect(code).toContain("is not on this runner; using ${found:-none}");
    const uvEnd = code.indexOf('echo "python $newest is not on this image');
    expect(code.indexOf("::notice title=Python::")).toBeGreaterThan(uvEnd);
  });
});

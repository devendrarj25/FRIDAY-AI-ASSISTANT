/**
 * The PR Validation job graph: Linux and Windows unit tests in four shards each, the installer
 * lifecycle and the root-folder update on their own runners, the kernel skip ceiling, the two
 * PowerShell parsers, and a peak concurrency that stays inside the Free plan. Read only, never run.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { load as parseYaml } from "js-yaml";

const ROOT = path.resolve(import.meta.dirname, "../..");
const text = fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8");
type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  shell?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
type Job = {
  "runs-on"?: string;
  needs?: string | string[];
  if?: string;
  "timeout-minutes"?: number;
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  strategy?: { "fail-fast"?: boolean; matrix?: Record<string, unknown[]> };
  steps?: Step[];
};
const jobs = (parseYaml(text) as { jobs: Record<string, Job> }).jobs;
const asList = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value : value ? [value] : [];
const steps = (job: string) => jobs[job]?.steps ?? [];
const runOf = (job: string) =>
  steps(job)
    .map((step) => step.run ?? "")
    .join("\n");
const node = fs.readFileSync(path.join(ROOT, ".github/actions/friday-node/action.yml"), "utf8");

const PWSH_GATED = [
  "setup-download-integrity",
  "setup-preflight",
  "setup-ps1-safety",
  "setup-stage-order",
  "setup-windows-fixes",
  "setup-windows-notices",
  "uninstall-source-root",
  "wheelhouse",
];

describe("unit tests run in four shards on Linux and on Windows", () => {
  for (const [job, limit, runner] of [
    ["tests-linux", 20, "ubuntu-latest"],
    ["tests-windows", 30, "windows-latest"],
  ] as const) {
    it(`${job}: matrix 1..4, the full suite, no retry, one failures key per shard`, () => {
      const body = jobs[job];
      expect(body?.["runs-on"]).toBe(runner);
      expect(body?.["timeout-minutes"]).toBe(limit);
      expect(asList(body?.needs)).toEqual(["gate"]);
      expect(body?.strategy?.["fail-fast"]).toBe(false);
      expect(body?.strategy?.matrix?.["shard"]).toEqual([1, 2, 3, 4]);
      const run = steps(job).find((step) => step.name === "Run tests");
      expect(run?.id).toBe("run");
      expect(run?.env?.["SHARD"]).toBe("${{ matrix.shard }}");
      expect(run?.run).toContain(
        'npm test -- --shard="$SHARD/4" --retry 0 --reporter=default --reporter=json --outputFile=test-results/vitest.json',
      );
      // The full suite: no file filter, no -t narrowing.
      expect(run?.run).not.toMatch(/npm test -- [^\n]*(core\/__tests__|-t )/);
      expect(run?.run).toContain('--top 5 --key "failures_$SHARD" --github-output');
      expect(run?.run).toContain('exit "$code"');
      expect(body?.outputs).toEqual({
        failures_1: "${{ steps.run.outputs.failures_1 }}",
        failures_2: "${{ steps.run.outputs.failures_2 }}",
        failures_3: "${{ steps.run.outputs.failures_3 }}",
        failures_4: "${{ steps.run.outputs.failures_4 }}",
      });
    });
  }

  it("tests-linux fails (never skips) without PowerShell 7, before the suite runs", () => {
    const names = steps("tests-linux").map((step) => step.name ?? "");
    const pwsh = names.findIndex((name) => /PowerShell 7 is present/.test(name));
    const run = names.indexOf("Run tests");
    expect(pwsh).toBeGreaterThan(-1);
    expect(pwsh).toBeLessThan(run);
    const step = steps("tests-linux")[pwsh];
    expect(step?.if).toBeUndefined();
    expect(step?.run).toContain("pwsh --version");
    expect(step?.run).toContain("exit 1");
    expect(step?.run).not.toMatch(/exit 0|::warning/);
  });

  it("tests-linux checks that the eight PowerShell test files really passed", () => {
    const guard = steps("tests-linux").find((step) =>
      /PowerShell tests really ran/.test(step.name ?? ""),
    );
    expect(guard?.if).toBeUndefined();
    for (const name of PWSH_GATED) expect(guard?.run, name).toContain(`"${name}"`);
    expect(guard?.run).toContain("test-results/vitest.json");
    expect(guard?.run).toContain("passed === 0");
    expect(guard?.run).toContain("process.exit(bad ? 1 : 0)");
    for (const name of PWSH_GATED) {
      expect(fs.existsSync(path.join(ROOT, "core/__tests__", `${name}.test.ts`)), name).toBe(true);
    }
  });

  it("uses no cache or artifact action and no third-party action", () => {
    expect(text).not.toMatch(/actions\/(cache|upload-artifact|download-artifact)/);
  });
});

describe("Windows temp files go to the data drive only where the default paths need no proof", () => {
  it("friday-node: fast-disk is opt-in (false by default) and Windows-only", () => {
    expect(node).toMatch(
      /fast-disk:\n\s+description:[^\n]+\n\s+required: false\n\s+default: "false"/,
    );
    expect(node).toContain("if: ${{ inputs.fast-disk == 'true' && runner.os == 'Windows' }}");
    for (const name of ["TEMP=", "TMP=", "npm_config_cache=", "PIP_CACHE_DIR=", "UV_CACHE_DIR="]) {
      expect(node, name).toContain(name);
    }
    expect(node).toContain('>> "$GITHUB_ENV"');
  });

  it("only tests-windows and kernel-windows set it; the CMD chain and installer jobs keep the real paths", () => {
    const fast = Object.entries(jobs)
      .filter(([, job]) => (job.steps ?? []).some((step) => step.with?.["fast-disk"] === "true"))
      .map(([name]) => name)
      .sort();
    expect(fast).toEqual(["kernel-windows", "tests-windows"]);
  });

  it("every job that sets up Node logs the runner image, and the gate logs it too", () => {
    expect(node).toContain("- name: Runner image");
    expect(node).toContain("ImageOS");
    expect(node).toContain("ImageVersion");
    // After the actor guard, which stays the first step.
    expect(steps("gate")[0]?.name).toBe("Only the owner and the two GitHub bots may run this");
    expect(steps("gate")[1]?.name).toBe("Runner image");
    expect(steps("gate")[1]?.run).toContain("ImageVersion");
    // The -latest labels stay.
    for (const [name, job] of Object.entries(jobs)) {
      expect(job["runs-on"], name).toMatch(/^(ubuntu|windows)-latest$/);
    }
  });
});

describe("the installer lifecycle and the root update run on their own runners", () => {
  it("lifecycle-windows builds the NSIS installer strictly and runs the lifecycle smoke on it", () => {
    const job = jobs["lifecycle-windows"];
    expect(job?.["runs-on"]).toBe("windows-latest");
    expect(job?.["timeout-minutes"]).toBe(45);
    expect(asList(job?.needs)).toEqual(["gate"]);
    expect(job?.env?.["FRIDAY_SMOKE_SCENARIO"]).toBe("lifecycle");
    const list = steps("lifecycle-windows");
    const build = list.findIndex((step) => step.uses === "./.github/actions/friday-build");
    expect(list[build]?.with).toEqual({
      gate: "lifecycle-windows",
      caller: "pr-validation",
      setup: "false",
      through: "package",
      targets: "nsis",
      strict: "true",
    });
    const smoke = list.findIndex((step) => /windows-installer-smoke\.ps1/.test(step.run ?? ""));
    expect(smoke).toBeGreaterThan(build);
    expect(list[smoke]?.run).toContain("$LASTEXITCODE -ne 0");
    expect(list[smoke]?.if).toBeUndefined();
  });

  it("only the pack job hands the smoke elsewhere", () => {
    const elsewhere = Object.entries(jobs).flatMap(([name, job]) =>
      (job.steps ?? [])
        .filter((step) => step.with?.["installer-smoke-elsewhere"] !== undefined)
        .map((step) => [name, step.with?.["installer-smoke-elsewhere"]]),
    );
    expect(elsewhere).toEqual([["package-windows", "true"]]);
  });

  it("root-update-windows runs the bare-mirror smoke with the pull request head and then the CMD check", () => {
    const job = jobs["root-update-windows"];
    expect(job?.["runs-on"]).toBe("windows-latest");
    expect(job?.["timeout-minutes"]).toBe(45);
    expect(asList(job?.needs)).toEqual(["gate"]);
    const run = runOf("root-update-windows");
    expect(run).toContain(
      'node scripts/root-update-smoke.cjs --repo . --base "$base" --head "$PR_HEAD_SHA" --work "$RUNNER_TEMP/root-update" --json',
    );
    expect(run).toContain("scripts\\update-root.cmd --check");
    const smoke = steps("root-update-windows").find((step) => /bare mirror/.test(step.name ?? ""));
    expect(smoke?.env?.["PR_HEAD_SHA"]).toContain("github.event.pull_request.head.sha");
    expect(smoke?.run).not.toContain("${{");
  });
});

describe("kernel jobs list their skips and hold them under the ceiling", () => {
  for (const job of ["kernel", "kernel-windows"]) {
    it(`${job}: pytest -rs, the voice stack required, the skip ceiling enforced`, () => {
      const list = steps(job);
      const tests = list.findIndex((step) => /^Kernel tests/.test(step.name ?? ""));
      expect(list[tests]?.run).toMatch(/ -rs\b/);
      expect(list[tests]?.run).toContain("set -o pipefail");
      expect(list[tests]?.run).toContain('tee "$RUNNER_TEMP/kernel-pytest.log"');
      expect(list[tests]?.env?.["FRIDAY_CI_REQUIRE_VOICE"]).toBe("1");
      const ceiling = list.findIndex((step) =>
        (step.run ?? "").includes(
          'node scripts/check-kernel-skips.cjs --report "$RUNNER_TEMP/kernel-pytest.log" --ceiling kernel/tests/SKIP_CEILING.txt',
        ),
      );
      expect(ceiling).toBeGreaterThan(tests);
      expect(list[ceiling]?.if).toBeUndefined();
    });
  }

  it("kernel-windows parses every PowerShell file under Windows PowerShell 5.1 and PowerShell 7", () => {
    const parse = steps("kernel-windows").filter((s) =>
      (s.run ?? "").includes("scripts\\powershell-parse-all.ps1"),
    );
    // Each shell runs the tracked script itself: no command line passes through Git Bash quoting.
    expect(parse.map((s) => s.shell)).toEqual(["powershell", "pwsh"]);
    expect(parse.map((s) => s.name)).toEqual([
      "PowerShell parse under Windows PowerShell 5.1",
      "PowerShell parse under PowerShell 7",
    ]);
    for (const step of parse) {
      expect(step.if, step.name).toBeUndefined();
      expect(step.run, step.name).toContain("$LASTEXITCODE -ne 0");
      expect(step.run, step.name).toContain("throw");
    }
    const script = fs.readFileSync(path.join(ROOT, "scripts/powershell-parse-all.ps1"), "utf8");
    expect(script).toContain("git ls-files '*.ps1' '*.psm1'");
    expect(script).toContain("[System.Management.Automation.Language.Parser]::ParseFile");
    expect(script).toContain("Invoke-ScriptAnalyzer -Path $f -Severity Error");
    // No file found is a failure, never an empty pass.
    expect(script).toContain("no PowerShell file was found to parse");
  });
});

describe("static runs what preflight runs, and the audit reviews added dependencies", () => {
  it("static runs the test-literal check and the Windows simulation after npm ci and before lint", () => {
    const names = steps("static").map((step) => step.name ?? "");
    const ci = names.findIndex((name) => /^Install dependencies/.test(name));
    const literals = names.findIndex((name) => /No bare Windows program name/.test(name));
    const winsim = names.findIndex((name) => /SIMULATION, not a Windows verification/.test(name));
    const lint = names.findIndex((name) => /^Lint/.test(name));
    expect(ci).toBeGreaterThan(-1);
    expect(literals).toBeGreaterThan(ci);
    expect(winsim).toBeGreaterThan(ci);
    expect(lint).toBeGreaterThan(Math.max(literals, winsim));
    expect(steps("static")[literals]?.run).toBe("node scripts/check-test-literals.cjs");
    expect(steps("static")[winsim]?.run).toContain("npm run test:winsim");
    expect(steps("static")[winsim]?.run).toContain("SIMULATION");
  });

  it("the dependency review fails on any error and holds only the read-only token", () => {
    expect((jobs["audit"] as unknown as { permissions?: unknown }).permissions).toEqual({
      contents: "read",
    });
    const review = steps("audit").find((step) => step.name === "Dependency review");
    expect(review?.run).toContain(
      'node scripts/advisory-audit.cjs --diff --repo "$REPO" --base "$BASE_SHA" --head "$PR_HEAD_SHA"',
    );
    expect(review?.run).toContain("exit 1");
    expect(review?.run).toContain("never a pass");
    expect(review?.env?.["PR_HEAD_SHA"]).toBe("${{ github.event.pull_request.head.sha }}");
  });

  it("keeps every uses: line to a local action or the owner's own", () => {
    const lines = text.split("\n").filter((line) => /^\s*-?\s*uses:/.test(line));
    expect(lines.length).toBeGreaterThan(10);
    for (const line of lines) {
      const value = line.replace(/^\s*-?\s*uses:\s*/, "");
      expect(value.startsWith("./") || /\/\.github\/actions\/checkout$/.test(value), line).toBe(
        true,
      );
    }
  });
});

describe("the graph fits the Free plan", () => {
  it("never runs more than 18 jobs at once (matrix expanded)", () => {
    const weight = (name: string) => {
      const matrix = jobs[name]?.strategy?.matrix ?? {};
      return Object.values(matrix).reduce((n, values) => n * (values as unknown[]).length, 1);
    };
    // A job and its ancestors never run at once; docs-only and the full set exclude each other.
    const ancestors = (name: string, seen = new Set<string>()): Set<string> => {
      for (const parent of asList(jobs[name]?.needs)) {
        if (!seen.has(parent)) {
          seen.add(parent);
          ancestors(parent, seen);
        }
      }
      return seen;
    };
    const exclusive = (a: string, b: string) => {
      const docs = (n: string) => String(jobs[n]?.if ?? "").includes("docs_only == 'true'");
      const full = (n: string) => String(jobs[n]?.if ?? "").includes("docs_only != 'true'");
      return (docs(a) && full(b)) || (docs(b) && full(a));
    };
    const names = Object.keys(jobs);
    let peak = 0;
    // Largest set of jobs that can overlap: brute force over the small graph.
    const search = (index: number, chosen: string[], total: number) => {
      peak = Math.max(peak, total);
      for (let i = index; i < names.length; i += 1) {
        const name = names[i]!;
        const clash = chosen.some(
          (other) =>
            ancestors(name).has(other) || ancestors(other).has(name) || exclusive(name, other),
        );
        if (!clash) search(i + 1, [...chosen, name], total + weight(name));
      }
    };
    search(0, [], 0);
    expect(peak).toBeGreaterThanOrEqual(16);
    expect(peak).toBeLessThanOrEqual(18);
  });
});

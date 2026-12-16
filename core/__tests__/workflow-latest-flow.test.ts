/**
 * The workflows follow the same flow and the same version rule as the CMD build on the owner's PC:
 *   - setup, ONE doctor and the build share one run id (FRIDAY_RUN_ID) in Test Build, Release and the PR Validation
 *     Windows jobs, so every tool is resolved from its official source once per run;
 *   - the build result (the verdict line, the phases, the open items, the SHA-256 of every file) lands in the job summary;
 *   - Release refuses to publish with a Doctor blocker left;
 *   - no Node, Python or CI tool version is typed in a workflow: the line comes from config/toolchain-versions.json at
 *     run time and every audit tool is the newest release, and nothing carries the resolver cache from one run to the next;
 *   - Health Weekly asks every version cap whether its blocker is gone.
 * Read from the files only: nothing here runs a workflow. Hosted Actions stay unverified until the owner runs them.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const yaml = require_("js-yaml") as { load: (text: string) => unknown };
const ROOT = path.resolve(__dirname, "../..");
const GH = path.join(ROOT, ".github");
const read = (rel: string) => fs.readFileSync(path.join(GH, rel), "utf8");

type Step = {
  name?: string;
  id?: string;
  uses?: string;
  if?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  "continue-on-error"?: boolean;
};
type Job = { env?: Record<string, string>; steps?: Step[] };
const jobs = (file: string) =>
  (yaml.load(read(`workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;
const stepIndex = (steps: Step[], fragment: string) =>
  steps.findIndex((step) => (step.name ?? "").includes(fragment));

describe("one run id for setup, doctor and the build", () => {
  const cases: [string, string][] = [
    ["test-build.yml", "test-build"],
    ["release.yml", "publish"],
    ["pr-validation.yml", "package-windows"],
    ["pr-validation.yml", "update-windows"],
  ];
  it.each(cases)("%s %s sets FRIDAY_RUN_ID from the run", (file, job) => {
    // Test Build runs npm test in the same job, and a valid run id there makes the per-run resolver records read as
    // already answered (12 tests fail): it sets the id on the build step, which reaches every step of the action.
    // The other three jobs run no npm test.
    const id =
      file === "test-build.yml"
        ? (jobs(file)[job]?.steps?.find((step) => step.uses === "./.github/actions/friday-build")
            ?.env?.["FRIDAY_RUN_ID"] ?? "")
        : (jobs(file)[job]?.env?.["FRIDAY_RUN_ID"] ?? "");
    if (file === "test-build.yml") expect(jobs(file)[job]?.env?.["FRIDAY_RUN_ID"]).toBeUndefined();
    expect(id).toMatch(/^ci-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
    // The id the runner fills in passes the run-state pattern, so setup joins it instead of starting its own.
    const sample = id
      .replace("${{ github.run_id }}", "12345678901")
      .replace("${{ github.run_attempt }}", "1");
    expect(sample).toMatch(/^[a-z]+-[A-Za-z0-9-]{4,80}$/);
  });

  it("Test Build and Release both run setup and doctor before the build, on their own runner", () => {
    for (const [file, job] of [
      ["test-build.yml", "test-build"],
      ["release.yml", "publish"],
    ] as const) {
      const build = (jobs(file)[job]?.steps ?? []).find(
        (step) => step.uses === "./.github/actions/friday-build",
      );
      expect(build?.with?.["setup"], file).toBe("true");
      // The model prefetch and the update check are the owner's own-PC extras on every hosted build.
      expect(build?.env?.["FRIDAY_PREFETCH"], file).toBe("0");
      expect(build?.env?.["FRIDAY_SETUP_UPDATE"], file).toBe("0");
    }
  });
});

describe("the build result in the job summary", () => {
  const action = yaml.load(read("actions/friday-build/action.yml")) as { runs: { steps: Step[] } };
  const steps = action.runs.steps;
  const at = stepIndex(steps, "Copy the build result into the job summary");
  const summary = steps[at] ?? {};

  it("runs after the build, always, and never fails the job", () => {
    expect(at).toBeGreaterThan(stepIndex(steps, "Build, verify"));
    expect(at).toBeLessThan(stepIndex(steps, "Explain a failed build"));
    expect(summary.if).toContain("always()");
    expect(summary.run).toContain('|| echo "the build summary could not be written"');
    expect(summary.run).not.toContain("${{");
  });

  it("reads both pipeline reports and the SHA-256 sums, and writes the verdict the CMD build prints", () => {
    const run = summary.run ?? "";
    expect(run).toContain("prepare-report.json");
    expect(run).toContain("release/build-report.json");
    expect(run).toContain("release/SHA256SUMS.txt");
    expect(run).toContain("FRIDAY BUILD READY - ready to install");
    expect(run).toContain("FRIDAY BUILD PARTIAL");
    expect(run).toContain("FRIDAY BUILD FAILED");
    expect(run).toContain("GITHUB_STEP_SUMMARY");
    // The verdict line is the one the pipeline prints.
    const pipeline = fs.readFileSync(path.join(ROOT, "scripts", "build-pipeline.cjs"), "utf8");
    expect(pipeline).toContain("FRIDAY BUILD READY - ready to install");
    expect(fs.readFileSync(path.join(ROOT, "scripts", "release-manifest.cjs"), "utf8")).toContain(
      "SHA256SUMS.txt",
    );
  });
});

describe("Release never publishes with a blocker left", () => {
  const steps = jobs("release.yml")["publish"]?.steps ?? [];
  const refuse = stepIndex(steps, "Refuse to publish with a blocker left");

  it("checks after the build and before anything is uploaded", () => {
    expect(refuse).toBeGreaterThan(stepIndex(steps, "Build with the shared pipeline"));
    expect(refuse).toBeLessThan(stepIndex(steps, "Create GitHub Release"));
    expect(steps[refuse]?.if).toBeUndefined();
    expect(steps[refuse]?.["continue-on-error"]).toBeUndefined();
  });

  it("requires a whole green build and no Doctor blocker of this run", () => {
    const run = steps[refuse]?.run ?? "";
    expect(run).toContain("release/build-report.json");
    expect(run).toContain("report.ok !== true");
    expect(run).toContain('p.name === "installer-smoke" && p.status === "ok"');
    expect(run).toContain('require("./scripts/doctor-fix.cjs")');
    expect(run).toContain("fix.blockersLeft(ledger)");
    expect(run).toContain("ledger.runId === run");
    expect(run).toContain("process.env.FRIDAY_RUN_ID");
    expect(run).toContain("process.exit(1)");
    expect(run).not.toContain("${{");
  });

  it("uses the Doctor ledger API that exists", () => {
    const fix = require_(path.join(ROOT, "scripts", "doctor-fix.cjs")) as {
      readLedger: unknown;
      blockersLeft: (ledger: unknown) => number;
    };
    expect(typeof fix.readLedger).toBe("function");
    expect(
      fix.blockersLeft({
        rows: [
          { state: "STILL BROKEN", blocker: true },
          { state: "STILL BROKEN", blocker: false },
          { state: "FIXED", blocker: true },
        ],
      }),
    ).toBe(1);
  });
});

describe("no version is typed in a workflow and nothing carries the resolver cache between runs", () => {
  const files = [
    ...fs.readdirSync(path.join(GH, "workflows")).map((f) => `workflows/${f}`),
    ...fs.readdirSync(path.join(GH, "actions")).map((d) => `actions/${d}/action.yml`),
  ].filter((rel) => rel.endsWith(".yml"));

  it.each(files)(
    "%s names no Node or Python version and installs no tool at an exact version",
    (rel) => {
      const src = read(rel)
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");
      expect(src).not.toMatch(/node-version:\s*['"]?\d/);
      expect(src).not.toMatch(/python-version:\s*['"]?\d/);
      expect(src).not.toMatch(/latest-v\d+\.x/);
      expect(src).not.toMatch(/python3\.1\d|py -3\.1\d/);
      expect(src).not.toMatch(/pip install[^\n]*==\d/);
      expect(src).not.toMatch(/"(uv|zizmor|pip-audit)==/);
      // Every run reads the newest release: no cache action and no copy of the resolver's answers.
      expect(src).not.toMatch(/uses:\s*actions\/cache/);
      expect(src).not.toContain("resolved.json");
    },
  );

  it("the Node and Python actions read the line from config/toolchain-versions.json", () => {
    expect(read("actions/friday-node/action.yml")).toContain("config/toolchain-versions.json");
    expect(read("actions/python/action.yml")).toContain("config/toolchain-versions.json");
    const versions = JSON.parse(
      fs.readFileSync(path.join(ROOT, "config", "toolchain-versions.json"), "utf8"),
    ) as { nodeLine: string; nodeMinimum: string };
    expect(versions.nodeMinimum.split(".")[0]).toBe(versions.nodeLine);
  });
});

describe("Health Weekly asks every version cap whether its blocker is gone", () => {
  const steps = jobs("health-weekly.yml")["health"]?.steps ?? [];
  const at = stepIndex(steps, "Caps and versions");
  const step = steps[at] ?? {};

  it("runs scripts/cap-watch.cjs when the branch has it and never turns the run red", () => {
    expect(at).toBeGreaterThan(stepIndex(steps, "Run the health check"));
    expect(at).toBeLessThan(stepIndex(steps, "Open, update or close the single health issue"));
    expect(step.if).toContain("always()");
    expect(step["continue-on-error"]).toBe(true);
    const run = step.run ?? "";
    expect(run).toContain("if [ -f scripts/cap-watch.cjs ]; then");
    expect(run).toContain("node scripts/cap-watch.cjs --json > caps.json || true");
    expect(run).toContain("## Caps and versions (weekly)");
    expect(run).toContain('cap.state === "lifted"');
    expect(run).toContain("::warning title=Cap lifted::");
    expect(run).not.toContain("${{");
  });

  it("the cap file it reads holds a lift condition for every cap", () => {
    const file = path.join(ROOT, "config", "version-caps.json");
    if (!fs.existsSync(file)) return;
    const caps = (
      JSON.parse(fs.readFileSync(file, "utf8")) as { caps: { id: string; lift: unknown }[] }
    ).caps;
    expect(caps.length).toBeGreaterThan(0);
    for (const cap of caps) expect(cap.lift, cap.id).toBeTruthy();
  });
});

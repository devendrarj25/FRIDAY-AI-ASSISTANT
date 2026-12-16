/**
 * The CI build recipe: .github/actions/friday-build is the ONE place CI runs the Windows build, and it runs
 * scripts\build-windows.cmd, the same wrapper `npm run build:win` runs on the owner's PC. These tests pin that
 * contract from the files, so PR Validation, FRIDAY Test Build and FRIDAY Release cannot drift from the CMD build.
 * Nothing here runs a workflow or the Windows build; hosted Actions and the pack stay unverified until the owner runs them.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const ACTION = path.join(ROOT, ".github", "actions", "friday-build", "action.yml");

type Step = {
  name?: string;
  uses?: string;
  if?: string;
  shell?: string;
  run?: string;
  env?: Record<string, string>;
};
type Action = {
  inputs: Record<string, { required?: boolean; default?: string }>;
  outputs?: unknown;
  runs: { using: string; steps: Step[] };
};

const yaml = require_("js-yaml") as { load: (text: string) => unknown };
const source = fs.readFileSync(ACTION, "utf8");
const action = yaml.load(source) as Action;
const steps = action.runs.steps;
const runs = steps.map((step) => step.run ?? "");
const stripped = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
const stepNamed = (fragment: string): Step => {
  const found = steps.find((step) => (step.name ?? "").includes(fragment));
  if (!found) throw new Error(`no step named like "${fragment}"`);
  return found;
};

describe("the friday-build composite action", () => {
  it("is a composite action with the inputs the three workflows need and no outputs", () => {
    expect(action.runs.using).toBe("composite");
    expect(source).not.toMatch(/using:\s*node\d+/);
    expect(Object.keys(action.inputs)).toEqual(
      expect.arrayContaining([
        "gate",
        "channel",
        "caller",
        "version",
        "targets",
        "through",
        "setup",
        "certificate",
        "certificate-password",
      ]),
    );
    expect(action.inputs["certificate"]?.required).toBe(false);
    expect(action.inputs["certificate-password"]?.required).toBe(false);
    // The earlier path inputs are gone: the action writes the file itself, after setup and doctor.
    expect(Object.keys(action.inputs)).not.toContain("pfx");
    expect(Object.keys(action.inputs)).not.toContain("pfx-password");
    expect(action.inputs["gate"]?.required).toBe(true);
    expect(action.inputs["caller"]?.required).toBe(true);
    expect(action.inputs["channel"]?.default).toBe("production");
    expect(action.inputs["setup"]?.default).toBe("false");
    expect(action.outputs).toBeUndefined();
  });

  it("calls no third-party action: only local ./ actions, if any", () => {
    for (const step of steps) {
      if (step.uses !== undefined) expect(step.uses, step.name).toMatch(/^\.\//);
    }
    expect(source).not.toMatch(/uses:\s*(?!\.\/)/);
  });

  it("passes every input to a script through the environment, never inside the script text", () => {
    for (const [index, run] of runs.entries()) {
      expect(run, `step ${index} (${steps[index]?.name})`).not.toContain("${{");
    }
    // The inputs that shape a command line arrive as env on the step that uses them.
    for (const fragment of ["Prepare the build environment", "Build, verify"]) {
      const env = stepNamed(fragment).env ?? {};
      for (const name of ["CHANNEL", "CALLER", "VERSION", "TARGETS"]) {
        expect(env[name], `${fragment} ${name}`).toContain("${{ inputs.");
      }
    }
    expect(stepNamed("Build, verify").env?.["THROUGH"]).toContain("inputs.through");
  });

  it("validates the inputs first, so a value can never become shell code", () => {
    expect(steps[0]?.name).toMatch(/Check the build inputs/);
    expect(steps[0]?.shell).toBe("bash");
    const check = runs[0] ?? "";
    expect(check).toContain('"$CALLER" == "pr-validation"');
    expect(check).toContain('"$CALLER" == "test"');
    expect(check).toContain('"$CALLER" == "release"');
    expect(check).toContain('"$CHANNEL" == "production"');
    expect(check).toContain('"$CHANNEL" == "test"');
  });

  it("builds only through scripts\\build-windows.cmd, never the pipeline or the packager directly", () => {
    const commands = runs.filter((run) => /build-windows\.cmd/.test(run));
    expect(commands).toHaveLength(2);
    for (const run of commands) expect(run).toMatch(/call scripts\\build-windows\.cmd /);
    const all = runs.join("\n");
    expect(all).not.toContain("build-pipeline");
    expect(all).not.toContain("electron-builder");
    expect(all).not.toContain("electron-pack");
    // The failure step only prints `npm run build:win` as the owner's command to reproduce it.
    const running = commands.join("\n");
    expect(running).not.toMatch(/npm run|npx |node scripts\/build/);
  });

  it("never passes the caller cmd or npm: those skip the readiness run and the installer smoke", () => {
    const all = runs.join("\n");
    expect(all).not.toMatch(/--caller\s+(cmd|npm)\b/i);
    expect(all).not.toMatch(/CALLER=(cmd|npm)\b/i);
    // The caller always comes from the validated input.
    expect(all.match(/--caller %CALLER%/g)).toHaveLength(2);
    // The pipeline's own rule that cmd and npm are local callers.
    const pipeline = fs.readFileSync(path.join(ROOT, "scripts", "build-pipeline.cjs"), "utf8");
    expect(pipeline).toContain('options.caller === "cmd" || options.caller === "npm"');
  });

  it("prepares through verify-versions and builds from stage-toolchain, in that order", () => {
    const prepare = runs.findIndex((run) => run.includes("--through verify-versions"));
    const build = runs.findIndex((run) => run.includes("--from stage-toolchain"));
    expect(prepare).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(prepare);
    expect(runs[prepare]).toContain("prepare-report.json");
    expect(runs[build]).toContain("release/build-report.json");
    // Heal and verify run in tree; the report of the prepare phase never lands in release/.
    expect(runs[prepare]).not.toContain("release/prepare-report.json");
  });

  it("runs setup and doctor only when asked, and requires SETUP PASS and DOCTOR PASS", () => {
    const setup = stepNamed("npm run setup");
    const doctor = stepNamed("npm run doctor");
    for (const step of [setup, doctor]) expect(step.if).toContain("inputs.setup == 'true'");
    expect(setup.run).toContain("call npm run setup");
    expect(setup.run).toContain("SETUP PASS");
    expect(doctor.run).toContain("call npm run doctor");
    expect(doctor.run).toContain("DOCTOR PASS");
    const order = steps.map((step) => step.name ?? "");
    const at = (fragment: string): number => order.findIndex((name) => name.includes(fragment));
    expect(at("Defender")).toBeLessThan(at("npm run setup"));
    expect(at("npm run setup")).toBeLessThan(at("npm run doctor"));
    expect(at("npm run doctor")).toBeLessThan(at("Prepare the build environment"));
    // The markers are what the real scripts print.
    expect(fs.readFileSync(path.join(ROOT, "scripts", "setup-windows.ps1"), "utf8")).toContain(
      "SETUP PASS",
    );
    expect(fs.readFileSync(path.join(ROOT, "scripts", "doctor.cjs"), "utf8")).toContain(
      "DOCTOR PASS",
    );
  });

  it("the cmd skips its own setup and doctor parts on hosted CI: the action ran both, in this order", () => {
    const cmd = fs.readFileSync(path.join(ROOT, "scripts", "build-windows.cmd"), "utf8");
    const guard = cmd.indexOf("if defined FRIDAY_ON_CI goto");
    expect(cmd).toMatch(/if defined CI set "FRIDAY_ON_CI=1"/);
    expect(cmd).toMatch(/if defined GITHUB_ACTIONS set "FRIDAY_ON_CI=1"/);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(cmd.indexOf("Part 1 of 3"));
    expect(guard).toBeLessThan(cmd.indexOf("Part 2 of 3"));
    // Part 3 is the only part CI reaches, with the arguments the action passes (%*).
    expect(cmd.indexOf(":friday_build_start")).toBeGreaterThan(cmd.indexOf(":friday_ci_skip"));
    expect(cmd.indexOf("Part 3 of 3")).toBeGreaterThan(cmd.indexOf(":friday_build_start"));
    expect(cmd).toContain("--channel production --caller cmd %*");
    // The action itself still runs the real setup, then doctor, then the cmd.
    const order = steps.map((step) => step.name ?? "");
    const at = (fragment: string): number => order.findIndex((name) => name.includes(fragment));
    expect(at("npm run setup")).toBeLessThan(at("npm run doctor"));
    expect(at("npm run doctor")).toBeLessThan(at("Prepare the build environment"));
  });

  it("keeps the Defender exclusions the hosted jobs already used", () => {
    const defender = stepNamed("Defender");
    expect(defender.shell).toBe("powershell");
    expect(defender.run).toContain(
      "Add-MpPreference -ExclusionPath $env:GITHUB_WORKSPACE, $env:RUNNER_TEMP -ErrorAction Stop",
    );
    expect(defender.run).toContain("::notice::Defender exclusions were not applied");
  });

  it("explains a failure: pipeline summary, setup refusal notes, logs in groups, and the gate summary", () => {
    const explain = stepNamed("Explain a failed build");
    expect(explain.if).toContain("failure()");
    const run = explain.run ?? "";
    expect(run).toContain("scripts/vitest-failure-summary.cjs");
    expect(run).toContain("--pipeline");
    expect(run).toContain("friday-setup-refusal.txt");
    expect(run).toContain("::group::");
    expect(run).toContain("::endgroup::");
    expect(run).toContain("GITHUB_STEP_SUMMARY");
    expect(run).toContain("scripts/ci-gate-summary.cjs");
    expect(run).toContain('--gate "$GATE"');
    expect(run).toContain('--reproduce "npm run build:win"');
    // Diagnostics never replace the failure that brought the step here.
    expect(explain.env?.["GATE"]).toContain("inputs.gate");
    expect(run).not.toMatch(/^\s*exit\s+0\s*$/m);
  });
});

describe("the premise: the pipeline keeps the last value of a flag, so CI flags win over the wrapper's", () => {
  const pipelineSource = fs.readFileSync(path.join(ROOT, "scripts", "build-pipeline.cjs"), "utf8");
  const wrapper = fs.readFileSync(path.join(ROOT, "scripts", "build-windows.cmd"), "utf8");
  const { parseArgs } = require_("../../scripts/build-pipeline.cjs") as {
    parseArgs: (argv: string[]) => { caller: string; channel: string; targets: string[] };
  };

  it("assigns each flag into one option in a single left-to-right pass", () => {
    expect(pipelineSource).toMatch(
      /else if \(arg === "--caller"\) options\.caller = String\(args\[\+\+i\] \|\| ""\);/,
    );
    expect(pipelineSource).toMatch(
      /else if \(arg === "--channel"\) options\.channel = String\(args\[\+\+i\] \|\| ""\);/,
    );
    expect(pipelineSource).toMatch(/for \(let i = 0; i < args\.length; i \+= 1\)/);
  });

  it("the wrapper starts with caller cmd and appends %*, so the arguments after it decide", () => {
    expect(wrapper).toMatch(/build-pipeline\.cjs" --channel production --caller cmd %\*/);
    const argv = ["node", "build-pipeline.cjs"];
    const wrapped = [...argv, "--channel", "production", "--caller", "cmd"];
    expect(parseArgs([...wrapped, "--channel", "test", "--caller", "test"])).toMatchObject({
      channel: "test",
      caller: "test",
    });
    expect(parseArgs([...wrapped, "--caller", "pr-validation"]).caller).toBe("pr-validation");
    // The comma form the action passes is one target list; a bare word would replace it.
    expect(parseArgs([...wrapped, "--targets", "nsis,portable"]).targets).toEqual([
      "nsis",
      "portable",
    ]);
  });

  it("the action's flags come after the wrapper's own, on the call line", () => {
    const calls = source.match(/call scripts\\build-windows\.cmd [^\n]+/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toContain("%ARGS%");
    for (const run of runs.filter((value) => value.includes("build-windows.cmd"))) {
      expect(run).toContain('set "ARGS=--channel %CHANNEL% --caller %CALLER%');
    }
  });
});

describe("the PR Validation callers of the action", () => {
  const pr = yaml.load(
    fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8"),
  ) as {
    jobs: Record<string, { steps?: { uses?: string; with?: Record<string, string> }[] }>;
  };
  const callers = Object.entries(pr.jobs).flatMap(([job, body]) =>
    (body.steps ?? [])
      .filter((step) => step.uses === "./.github/actions/friday-build")
      .map((step) => ({ job, inputs: step.with ?? {} })),
  );

  it("pass only inputs the action declares, always the pr-validation caller and a gate named like the job", () => {
    expect(callers.map((call) => call.job)).toEqual([
      "package-windows",
      "update-windows",
      "lifecycle-windows",
    ]);
    for (const { job, inputs } of callers) {
      for (const key of Object.keys(inputs))
        expect(Object.keys(action.inputs), `${job}.${key}`).toContain(key);
      expect(inputs["caller"], job).toBe("pr-validation");
      expect(inputs["gate"], job).toBe(job);
      // The two required inputs are always given; the channel stays the production default.
      expect(inputs["channel"], job).toBeUndefined();
    }
  });

  it("run setup and doctor once, in the lifecycle job only", () => {
    const setups = callers
      .filter((call) => call.inputs["setup"] === "true")
      .map((call) => call.job);
    expect(setups).toEqual(["package-windows"]);
  });
});

describe("the FRIDAY Test Build and FRIDAY Release callers of the action", () => {
  type CallerStep = Step & { id?: string; with?: Record<string, string> };
  const jobSteps = (file: string, job: string) =>
    (
      yaml.load(fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8")) as {
        jobs: Record<string, { steps?: CallerStep[] }>;
      }
    ).jobs[job]?.steps ?? [];
  const callersIn = (file: string) => {
    const doc = yaml.load(fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8")) as {
      jobs: Record<string, { steps?: CallerStep[] }>;
    };
    return Object.entries(doc.jobs).flatMap(([job, body]) =>
      (body.steps ?? [])
        .filter((step) => step.uses === "./.github/actions/friday-build")
        .map((step) => ({ job, step })),
    );
  };

  it("Test Build calls it once, on the test channel, after setup, with the test version and targets", () => {
    const callers = callersIn("test-build.yml");
    expect(callers.map((call) => call.job)).toEqual(["test-build"]);
    const inputs = callers[0]!.step.with ?? {};
    for (const key of Object.keys(inputs)) expect(Object.keys(action.inputs), key).toContain(key);
    expect(inputs).toEqual({
      gate: "test-build",
      channel: "test",
      caller: "test",
      setup: "true",
      version: "${{ steps.testversion.outputs.version }}",
      targets: "${{ steps.package.outputs.targets }}",
      ref: "${{ steps.target.outputs.ref }}",
      commit: "${{ env.commit }}",
      // Only a branch or tag of this repository is signed: the certificate is empty for anything else.
      certificate:
        "${{ steps.target.outputs.signable == 'true' && secrets.WINDOWS_SIGNING_CERTIFICATE_BASE64 || '' }}",
      "certificate-password":
        "${{ steps.target.outputs.signable == 'true' && secrets.WINDOWS_SIGNING_CERTIFICATE_PASSWORD || '' }}",
    });
  });

  it("Release calls it once, in the publish job, on the production channel, with setup and doctor first (no strict)", () => {
    const callers = callersIn("release.yml");
    expect(callers.map((call) => call.job)).toEqual(["publish"]);
    const inputs = callers[0]!.step.with ?? {};
    for (const key of Object.keys(inputs)) expect(Object.keys(action.inputs), key).toContain(key);
    // The release EXE is built the way the CMD build is: npm run setup and npm run doctor on THIS runner, then the
    // build, so it packs the newest stable release of every tool read today, not what an earlier runner had.
    expect(inputs).toEqual({
      gate: "publish",
      channel: "production",
      caller: "release",
      setup: "true",
      certificate: "${{ secrets.WINDOWS_SIGNING_CERTIFICATE_BASE64 }}",
      "certificate-password": "${{ secrets.WINDOWS_SIGNING_CERTIFICATE_PASSWORD }}",
    });
  });

  it("Test Build gives the run id to the build step only, never to the job or to the tests", () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8"),
    ) as { env?: unknown; jobs: Record<string, { env?: Record<string, string>; steps: Step[] }> };
    const job = doc.jobs["test-build"]!;
    // A job-level id would reach "Run tests" and fail the suite.
    expect(doc.env).toBeUndefined();
    expect(job.env).toBeUndefined();
    for (const step of job.steps) {
      if (step.uses === "./.github/actions/friday-build") continue;
      expect(JSON.stringify(step.env ?? {}), String(step.name)).not.toContain("FRIDAY_RUN_ID");
    }
    const tests = job.steps.find((step) => step.name === "Run tests");
    expect(tests?.run).toContain("npm test");
    expect(tests?.env).toBeUndefined();
  });

  it("keeps the signing certificate to the build: the action writes it after setup, doctor and prepare and removes it always()", () => {
    for (const [file, job] of [
      ["test-build.yml", "test-build"],
      ["release.yml", "publish"],
    ] as const) {
      const steps = jobSteps(file, job);
      const at = steps.findIndex((step) => step.uses === "./.github/actions/friday-build");
      const build = steps[at];
      // No step of the job writes, names or removes the certificate: the action does all three.
      const others = steps.filter((step) => step !== build);
      expect(JSON.stringify(others), file).not.toMatch(
        /CERTIFICATE_BASE64|CERTIFICATE_PASSWORD|\.pfx|steps\.signing/,
      );
      expect(Object.keys(build?.with ?? {}), file).toEqual(
        expect.arrayContaining(["certificate", "certificate-password"]),
      );
      // Test Build and Release keep the own-PC extras off like PR Validation; nothing else rides on the uses step.
      const extras = ["FRIDAY_PREFETCH", "FRIDAY_SETUP_UPDATE"];
      // Test Build also hands the run id to the action here, so setup, doctor and the build share one id while
      // "Run tests" never sees it (a valid id makes the per-run resolver records read as already answered and fails
      // the suite). Release sets it on its publish job, which runs no npm test.
      const runId = file === "test-build.yml" ? ["FRIDAY_RUN_ID"] : [];
      expect(Object.keys(build?.env ?? {}), file).toEqual([
        "EXPECTED_PUBLISHER",
        ...runId,
        ...extras,
      ]);
      for (const name of extras) expect(build?.env?.[name], `${file} ${name}`).toBe("0");
      if (runId.length)
        expect(build?.env?.["FRIDAY_RUN_ID"], file).toBe(
          "ci-${{ github.run_id }}-${{ github.run_attempt }}",
        );
      expect(build?.env?.["EXPECTED_PUBLISHER"], file).toBe(
        "${{ vars.WINDOWS_SIGNING_PUBLISHER }}",
      );
      // The uses step's env reaches EVERY step of the action, so the secrets go in as inputs only.
      expect(JSON.stringify(build?.env), file).not.toMatch(/CSC_KEY_PASSWORD|FRIDAY_PFX|secrets\./);
      expect(build?.env?.["GH_TOKEN"], file).toBeUndefined();
    }
    // Inside the action: setup, doctor and prepare run first, then the write, the build, and the removal.
    const order = steps.map((step) => step.name ?? "");
    const at = (fragment: string): number => order.findIndex((name) => name.includes(fragment));
    const write = stepNamed("Write the signing certificate");
    const remove = stepNamed("Remove the signing certificate");
    expect(at("npm run setup")).toBeLessThan(at("Write the signing certificate"));
    expect(at("npm run doctor")).toBeLessThan(at("Write the signing certificate"));
    expect(at("Prepare the build environment")).toBeLessThan(at("Write the signing certificate"));
    expect(at("Write the signing certificate") + 1).toBe(at("Build, verify"));
    expect(at("Build, verify") + 1).toBe(at("Remove the signing certificate"));
    expect((write as Step & { id?: string }).id).toBe("signing");
    expect(write.if).toBe("${{ inputs.certificate != '' }}");
    expect(write.env).toEqual({ CERTIFICATE_BASE64: "${{ inputs.certificate }}" });
    expect(write.run).toContain("friday-signing.pfx");
    expect(write.run).toContain("$env:GITHUB_OUTPUT");
    expect(write.run).not.toContain("GITHUB_ENV");
    expect(remove.if).toBe("${{ always() }}");
    expect(remove.run).toContain("friday-signing.pfx");
    expect(remove.run).toContain("Remove-Item -LiteralPath $pfx -Force");
    // The removal reads the fixed path, so a write that stopped before its output is removed too.
    expect(JSON.stringify(remove)).not.toMatch(/steps\.signing|inputs\./);
  });

  it("the action maps the certificate into the build step only: no other step sees the path or the password", () => {
    const build = stepNamed("Build, verify");
    const write = stepNamed("Write the signing certificate");
    expect(build.env?.["FRIDAY_PFX"]).toBe("${{ steps.signing.outputs.pfx }}");
    expect(build.env?.["CSC_KEY_PASSWORD"]).toBe(
      "${{ steps.signing.outputs.pfx && inputs.certificate-password || '' }}",
    );
    // The inline signer (scripts/no-sign.cjs) reads CSC_LINK: the installer is signed before electron-builder
    // measures it for latest.yml and the block map.
    expect(build.env?.["CSC_LINK"]).toBe("${{ steps.signing.outputs.pfx }}");
    for (const step of steps) {
      if (step === build || step === write) continue;
      const label = String(step.name);
      expect(JSON.stringify(step), label).not.toMatch(
        /inputs\.certificate|steps\.signing|CSC_KEY_PASSWORD|FRIDAY_PFX|CSC_LINK/,
      );
    }
    // The write step sees the certificate and never the password.
    expect(JSON.stringify(write)).not.toMatch(/certificate-password|CSC_KEY_PASSWORD/);
    // The values reach the command through the environment, never inside the script text.
    expect(build.run ?? "").not.toMatch(/\$\{\{|CSC_KEY_PASSWORD|FRIDAY_PFX|CSC_LINK/);
    expect(write.run ?? "").not.toContain("${{");
    // The steps that run the project's code before the build (setup, doctor, prepare) hold no secret at all.
    for (const fragment of ["Set up this machine", "Check this machine", "Prepare the build"]) {
      expect(JSON.stringify(stepNamed(fragment)), fragment).not.toMatch(
        /secrets|password|pfx|certificate/i,
      );
    }
    // And the whole action file never reads a secret context: the caller decides what to pass.
    expect(stripped(source)).not.toMatch(/secrets\./);
  });

  it("the summary says READY only when the installer smoke really ran and passed", () => {
    const summary = stepNamed("Copy the build result into the job summary");
    const run = summary.run ?? "";
    expect(run).toContain('p.name === "installer-smoke" && p.status === "ok"');
    // A skipped smoke (status "skipped") must not read READY: the old `!== "failed"` test is gone.
    expect(run).not.toContain('p.status !== "failed"');
  });

  it("Explain a failed build runs once: the job's own step only covers a failure before the action", () => {
    for (const [file, job, gate] of [
      ["test-build.yml", "test-build", "test-build"],
      ["release.yml", "publish", "publish"],
    ] as const) {
      const steps = jobSteps(file, job);
      const at = steps.findIndex((step) => step.uses === "./.github/actions/friday-build");
      expect(steps[at]?.id, file).toBe("build");
      const explain = steps.find((step) => step.name === "Explain a failed build");
      expect(explain?.if, file).toContain("failure()");
      // Skipped when the action's own failure step already wrote the gate summary.
      expect(explain?.if, file).toContain("steps.build.outcome != 'failure'");
      expect(explain?.run, file).toContain(`--gate ${gate} --status failure`);
      expect(explain?.run, file).toContain('--reproduce "npm run build:win"');
      expect(explain?.run, file).not.toContain("npm run preflight");
    }
    // The action's own failure step prints the same command.
    expect(stepNamed("Explain a failed build").run).toContain('--reproduce "npm run build:win"');
  });

  it("gives the Test Build job room for npm ci, setup and doctor before the build: 120 minutes", () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8"),
    ) as { jobs: Record<string, Record<string, unknown>> };
    expect(doc.jobs["test-build"]?.["timeout-minutes"]).toBe(120);
  });
});

describe("the input check, run for real", () => {
  // The first step is the only thing between a workflow input and a cmd command line, so it runs here under the
  // real shell with hostile values. A value that survives it would reach `set "ARGS=..."` in the cmd steps.
  const script = steps[0]?.run ?? "";
  const valid: Record<string, string> = {
    GATE: "package-windows",
    CHANNEL: "production",
    CALLER: "pr-validation",
    VERSION: "1.2.5.8",
    TARGETS: "nsis,portable",
    THROUGH: "package",
    SETUP: "true",
    STRICT: "false",
    SMOKE_ELSEWHERE: "false",
    SOURCE_REF: "refs/heads/upgrade/setup-doctor",
    SOURCE_COMMIT: "0123abcd",
  };
  const check = (override: Record<string, string>) =>
    spawnSync("bash", ["-c", script], {
      env: { PATH: process.env["PATH"] ?? "", ...valid, ...override },
      encoding: "utf8",
    });
  const hostile = [
    "1&calc",
    "a%PATH%",
    'x"y',
    "a^b",
    "nsis|x",
    "a b",
    "a\nb",
    "ok\n",
    "a;b",
    "a$(id)",
    "a`id`",
    "a>b",
    "a<b",
    "a!b",
    "a'b",
    "a#b",
  ];
  const free = ["VERSION", "TARGETS", "THROUGH", "SOURCE_REF", "SOURCE_COMMIT"];
  const named = ["GATE", "CHANNEL", "CALLER", "SETUP", "STRICT", "SMOKE_ELSEWHERE"];
  const bash = hasCommand("bash");

  it.skipIf(!bash)("accepts the values the workflows really pass", () => {
    expect(check({}).status).toBe(0);
    // Free inputs may be empty (the pipeline default); the named ones may not.
    expect(
      check({ VERSION: "", TARGETS: "", THROUGH: "", SOURCE_REF: "", SOURCE_COMMIT: "" }).status,
    ).toBe(0);
    expect(check({ CHANNEL: "test", CALLER: "test", SETUP: "false", STRICT: "true" }).status).toBe(
      0,
    );
    expect(check({ CALLER: "release", GATE: "publish" }).status).toBe(0);
    // Only PR Validation's pack hands the installer smoke to its own job.
    expect(check({ SMOKE_ELSEWHERE: "true" }).status).toBe(0);
    for (const caller of ["release", "test"]) {
      const out = check({ SMOKE_ELSEWHERE: "true", CALLER: caller });
      expect(out.status, caller).toBe(1);
      expect(out.stdout, caller).toContain(
        "installer-smoke-elsewhere is for caller pr-validation only",
      );
    }
    expect(
      check({ VERSION: "1.2.5.8-test.3+build.7", TARGETS: "dir", THROUGH: "verify-versions" })
        .status,
    ).toBe(0);
    // A pull request ref and a branch ref, with the characters git allows that cmd also keeps harmless.
    for (const ref of [
      "refs/pull/12/merge",
      "upgrade/a.b_c-d",
      "release/v1.2.5.8",
      "user@host+1/x",
    ])
      expect(check({ SOURCE_REF: ref }).status, ref).toBe(0);
  });

  it.skipIf(!bash)(
    "refuses every hostile value in every input, with exit 1 and a ::error:: line",
    () => {
      for (const name of [...free, ...named]) {
        for (const value of hostile) {
          const run = check({ [name]: value });
          expect(run.status, `${name}=${JSON.stringify(value)}`).toBe(1);
          expect(run.stdout, `${name}=${JSON.stringify(value)}`).toContain(
            "::error::friday-build:",
          );
        }
      }
    },
  );

  it.skipIf(!bash)(
    "refuses the ref characters cmd would act on, and a caller that skips the smoke",
    () => {
      for (const ref of ["a#b", "a%b", "a&b", "a^b", 'a"b', "a|b", "a b", "a(b)", "a,b", "a=b"])
        expect(check({ SOURCE_REF: ref }).status, ref).toBe(1);
      for (const caller of ["cmd", "npm", "", "Release"])
        expect(check({ CALLER: caller }).status, caller).toBe(1);
      expect(check({ GATE: "" }).status).toBe(1);
      expect(check({ CHANNEL: "" }).status).toBe(1);
      expect(check({ TARGETS: "nsis,", THROUGH: "Package" }).status).toBe(1);
    },
  );
});

describe("builder/cli.mjs test runs the repository's own type check", () => {
  it("calls npm run typecheck (TypeScript 7 native), never npx tsc, which resolves the TypeScript 6 compat bin", () => {
    const cli = fs.readFileSync(path.join(ROOT, "builder", "cli.mjs"), "utf8");
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const test = cli.slice(cli.indexOf("test() {"), cli.indexOf("exe() {"));
    expect(test).toContain('run("npm run lint");');
    expect(test).toContain('run("npm run typecheck");');
    expect(cli).not.toMatch(/npx tsc|tsc --noEmit/);
    expect(pkg.scripts["typecheck"]).toContain(
      "node node_modules/typescript-native/bin/tsc --noEmit",
    );
  });
});

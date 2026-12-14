/**
 * What PR Validation runs, read from the workflow itself.
 *
 * Its Windows jobs call the friday-build action (which runs scripts\build-windows.cmd,
 * the shared pipeline the CMD pack and FRIDAY Release also run) with a phase range. A test
 * that asks "does PR Validation run X?" must therefore look in the workflow text AND in the
 * commands of the phases those action calls actually cover.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../../..");

export const prWorkflowText = (): string =>
  fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8");

export const pipeline = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  PHASES: string[];
  PHASE_COMMANDS: Record<string, string[]>;
  parseArgs: (argv: string[]) => { targets: string[]; channel: string; caller: string };
};

/** The build action every Windows build of CI goes through (it runs scripts\\build-windows.cmd). */
export const BUILD_ACTION = "./.github/actions/friday-build";

type Step = { uses?: string; run?: string; with?: Record<string, string> };
type Doc = { jobs: Record<string, { env?: Record<string, string>; steps?: Step[] }> };

/** The friday-build steps of PR Validation, with their `with:` inputs, in job order. */
export function prBuildSteps(): { job: string; inputs: Record<string, string> }[] {
  const doc = parseYaml(prWorkflowText()) as Doc;
  return Object.entries(doc.jobs).flatMap(([job, body]) =>
    (body.steps ?? [])
      .filter((step) => step.uses === BUILD_ACTION)
      .map((step) => ({ job, inputs: step.with ?? {} })),
  );
}

/**
 * The phases covered by the friday-build steps of the workflow with `caller: pr-validation`.
 * The action prepares (through verify-versions) and then builds (from stage-toolchain) up to its
 * `through` input, so one step covers the whole range from the first phase to that one. A step with
 * `installer-smoke-elsewhere: "true"` does not cover the installer smoke itself: only a job that
 * builds the installer and then runs scripts/windows-installer-smoke.ps1 with the lifecycle scenario
 * covers it.
 */
export function phasesRunByPr(): string[] {
  const phases = pipeline.PHASES;
  const covered = new Set<string>();
  for (const { inputs } of prBuildSteps()) {
    if (inputs["caller"] !== "pr-validation") continue;
    const through = inputs["through"] || phases[phases.length - 1]!;
    for (let i = 0; i <= phases.indexOf(through); i += 1) {
      const phase = phases[i]!;
      if (phase === "installer-smoke" && inputs["installer-smoke-elsewhere"] === "true") continue;
      covered.add(phase);
    }
  }
  const doc = parseYaml(prWorkflowText()) as Doc;
  for (const job of Object.values(doc.jobs)) {
    const steps = job.steps ?? [];
    const build = steps.findIndex(
      (step) => step.uses === BUILD_ACTION && step.with?.["caller"] === "pr-validation",
    );
    const smoke = steps.findIndex((step) => /windows-installer-smoke\.ps1/.test(step.run ?? ""));
    if (build >= 0 && smoke > build && job.env?.["FRIDAY_SMOKE_SCENARIO"] === "lifecycle") {
      covered.add("installer-smoke");
    }
  }
  return phases.filter((phase) => covered.has(phase));
}

/** True when the workflow itself, or a pipeline phase it runs, executes this command. */
export function prRuns(needle: string): boolean {
  if (prWorkflowText().includes(needle)) return true;
  const covered = new Set(phasesRunByPr());
  return Object.entries(pipeline.PHASE_COMMANDS).some(
    ([phase, commands]) =>
      covered.has(phase) && commands.some((command) => command.includes(needle)),
  );
}

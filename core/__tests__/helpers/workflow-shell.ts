// Reads every `run:` step of the workflows and the composite actions, with the shell GitHub will really use.
// Shared by the tests that pin what a bash step does under `bash -e -o pipefail`. Read-only: no network, no workflow run.
import fs from "node:fs";
import path from "node:path";
import { load as parseYaml } from "js-yaml";

export const REPO = path.resolve(__dirname, "../../..");

export type RunStep = {
  file: string;
  job: string;
  name: string;
  /** The shell the step names, or inherits from `defaults.run.shell`; empty when GitHub picks the runner default. */
  shell: string;
  windowsRunner: boolean;
  run: string;
};

/** Every workflow and composite action file, as repository-relative posix paths. */
export function workflowFiles(root = REPO): string[] {
  const workflows = fs
    .readdirSync(path.join(root, ".github/workflows"))
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((f) => `.github/workflows/${f}`);
  const actions = fs
    .readdirSync(path.join(root, ".github/actions"))
    .sort()
    .map((d) => `.github/actions/${d}/action.yml`)
    .filter((f) => fs.existsSync(path.join(root, f)));
  return [...workflows, ...actions];
}

/** True when GitHub starts this step as `bash --noprofile --norc -e -o pipefail {0}`. */
export function runsWithPipefail(step: Pick<RunStep, "shell">): boolean {
  return step.shell === "bash" || /\bpipefail\b/.test(step.shell);
}

/** True for a step that a bash interpreter runs: `bash`, `bash -e {0}`, or the Linux default (`bash -e {0}`). */
export function runsInBash(step: Pick<RunStep, "shell" | "windowsRunner">): boolean {
  return /^bash\b/.test(step.shell) || (step.shell === "" && !step.windowsRunner);
}

export function runSteps(root = REPO): RunStep[] {
  const out: RunStep[] = [];
  for (const file of workflowFiles(root)) {
    const doc = parseYaml(fs.readFileSync(path.join(root, file), "utf8")) as any;
    const docShell = String(doc.defaults?.run?.shell ?? "");
    const collect = (job: string, steps: any[], jobShell: string, runsOn: unknown) => {
      for (const step of steps ?? []) {
        if (typeof step.run !== "string") continue;
        out.push({
          file,
          job,
          name: String(step.name ?? "(unnamed)"),
          shell: String(step.shell ?? (jobShell || docShell)),
          windowsRunner: /windows/i.test(JSON.stringify(runsOn ?? "")),
          run: step.run,
        });
      }
    };
    if (doc.jobs) {
      for (const [job, body] of Object.entries<any>(doc.jobs)) {
        collect(job, body.steps, String(body.defaults?.run?.shell ?? ""), body["runs-on"]);
      }
    } else {
      collect("(composite action)", doc.runs?.steps, "", "composite");
    }
  }
  return out;
}

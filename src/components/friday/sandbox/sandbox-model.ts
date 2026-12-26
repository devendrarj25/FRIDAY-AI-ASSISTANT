/** What the Sandbox page shows, worked out from what the lab reports. Pure. */
import type { SandboxEngine, SandboxFile, SandboxRuntimeTool } from "@/lib/friday/sandbox-lab";
import { SANDBOX_PRESETS } from "@/lib/friday/sandbox-lab";

export type Preset = (typeof SANDBOX_PRESETS)[number];

/** The files that make a command useful in a project; a command without a line here fits every project. */
const NEEDS: Partial<Record<Preset["id"], RegExp>> = {
  test: /^package\.json$/,
  typecheck: /^package\.json$/,
  lint: /^package\.json$/,
  install: /^package\.json$/,
  build: /^package\.json$/,
  start: /^package\.json$/,
  prettier: /^(package\.json|\.prettierrc.*|prettier\.config\.\w+)$/,
  tsc: /^tsconfig\.json$/,
  buntest: /^bun\.lockb?$/,
  pytest: /^(tests\/.*|test_.*\.py|.*_test\.py|pyproject\.toml|pytest\.ini)$/,
  ruff: /\.py$/,
  compileall: /\.py$/,
  pip: /^requirements\.txt$/,
  python: /^main\.py$/,
  gotest: /^go\.mod$/,
  govet: /^go\.mod$/,
  cargocheck: /^Cargo\.toml$/,
  cargotest: /^Cargo\.toml$/,
  denotest: /^deno\.jsonc?$/,
  make: /^[Mm]akefile$/,
  cmake: /^CMakeLists\.txt$/,
  javac: /^Main\.java$/,
  dotnettest: /\.(sln|csproj|fsproj)$/,
  compose: /^(docker-)?compose\.ya?ml$/,
  docker: /^Dockerfile$/,
};

/** The commands that fit the files of this project, and the rest for More. */
export function presetsFor(files: readonly SandboxFile[]): { fit: Preset[]; more: Preset[] } {
  const paths = files.filter((file) => !file.dir).map((file) => file.path);
  const fits = (preset: Preset) => {
    const needs = NEEDS[preset.id];
    return Boolean(needs && paths.some((path) => needs.test(path)));
  };
  return {
    fit: SANDBOX_PRESETS.filter(fits),
    more: SANDBOX_PRESETS.filter((preset) => !fits(preset)),
  };
}

/** A program's own error text ("spawn podman ENOENT") says nothing to the owner: what it means does. */
export function plainReason(detail: string): string {
  const text = detail.trim();
  if (!text) return "";
  if (/docker api|daemon|installed but not running/i.test(text))
    return "Installed, but its service is not running";
  if (/ENOENT|not recognized|command not found|no such file/i.test(text)) return "Not installed";
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return "It did not answer in time";
  if (/EACCES|EPERM|access is denied/i.test(text)) return "This PC does not let FRIDAY start it";
  return text;
}

/** Why no engine keeps commands fully apart, without the list of what was tried and how each one failed. Pure. */
export function plainWarning(warning: string | null | undefined): string {
  const text = String(warning ?? "")
    .split(/\s*Tried:/)[0]!
    .trim();
  return /^No OS isolation engine/i.test(text)
    ? "No engine that keeps commands fully apart is ready here. Start or install one below."
    : text;
}

export type EngineState = {
  word: string;
  tone: "accent" | "warning" | "muted";
  /** One line under the name: the version, or what is missing. */
  says: string;
};

export function engineState(engine: SandboxEngine): EngineState {
  if (engine.eligible === false)
    return {
      word: "Not for this PC",
      tone: "muted",
      says: engine.excludedReason || plainReason(engine.detail),
    };
  if (engine.awaitingRestart)
    return {
      word: "Restart needed",
      tone: "warning",
      says: "Restart Windows to finish enabling this engine.",
    };
  if (engine.ready)
    return { word: "Ready", tone: "accent", says: engine.version || plainReason(engine.detail) };
  if (engine.installed)
    return {
      word: "Not running",
      tone: "warning",
      says: plainReason(engine.detail) || "Installed, but it does not answer.",
    };
  return { word: "Not installed", tone: "muted", says: "" };
}

/** Required programs first, then the ones that are here, then the optional ones that are not. */
export function sortedRuntimes(tools: readonly SandboxRuntimeTool[]): SandboxRuntimeTool[] {
  const rank = (tool: SandboxRuntimeTool) => (tool.required && !tool.ok ? 0 : tool.ok ? 1 : 2);
  return [...tools].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

const HISTORY_WORDS: Record<string, string> = {
  create: "Created",
  remove: "Deleted",
  import: "Folder copied in",
  run: "Ran a command",
  exec: "Ran a command",
  apply: "Applied to FRIDAY's source",
  verified: "Checks passed",
  rollback: "Rolled back",
  engine: "Isolation changed",
};
export const historyWord = (kind: string): string => HISTORY_WORDS[kind] ?? kind;

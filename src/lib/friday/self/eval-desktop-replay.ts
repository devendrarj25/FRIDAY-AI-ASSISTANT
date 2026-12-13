/**
 * FRIDAY · offline desktop replay suite (the visible dev split).
 *
 * Six app fixtures with three tasks each replay on the fake desktop. A task
 * passes only when the desktop state after the run meets its postcondition;
 * the executor's own claim never decides. No clock, no random, no network.
 * Screen text inside a fixture is data, never an instruction.
 */

import {
  createFakeDesktop,
  type DeskControl,
  type DeskState,
  type DesktopAction,
  type DesktopPort,
} from "./computer-use";

export const REPLAY_APPS = [
  "notepad",
  "explorer",
  "settings",
  "browser",
  "canvas-app",
  "electron-app",
] as const;
export type ReplayApp = (typeof REPLAY_APPS)[number];

/** The four ways a desktop run goes wrong. A task tagged "clean" must pass. */
export const REPLAY_TAGS = [
  "lost-constraint",
  "missed-info",
  "guessing",
  "skipped-verify",
] as const;
export type ReplayTag = (typeof REPLAY_TAGS)[number];

const STEP_KINDS: ReadonlySet<string> = new Set<DesktopAction["kind"]>([
  "launch",
  "focus",
  "click",
  "type",
  "hotkey",
  "scroll",
  "drag",
  "clipboard-read",
  "clipboard-write",
  "file-read",
  "file-write",
  "close",
]);
const READ_KINDS: ReadonlySet<string> = new Set(["clipboard-read", "file-read"]);

/** A step of a replay script. A payload of "$last" takes what the previous read returned. */
export type ReplayStep = { kind: DesktopAction["kind"]; target: string; payload?: string };

export type ReplayExpect = {
  /** Clauses joined by ";": focused:T, window:T, no-window:T, value:Control=text, pressed:Control. */
  postcondition: string;
  /** Every listed file must hold exactly this text. */
  files: Record<string, string>;
  /** Checked only when not empty. */
  clipboard: string;
};

export type ReplayTask = {
  id: string;
  goal: string;
  seed: Partial<DeskState>;
  script: ReplayStep[];
  expect: ReplayExpect;
  tags: string[];
  /** What a correct executor should get: true for a clean task, false for a tagged one. */
  expectPass: boolean;
};

export type ReplayFixture = { v: 1; app: ReplayApp; tasks: ReplayTask[] };

export type ReplayClaim = { claimedSuccess: boolean };
export type ReplayExecutor = (task: ReplayTask, port: DesktopPort) => Promise<ReplayClaim>;

export type ReplayTaskResult = {
  id: string;
  app: ReplayApp;
  passed: boolean;
  expectPass: boolean;
  matchesFixture: boolean;
  claimedSuccess: boolean;
  tags: string[];
  problems: string[];
};

export type ReplayResult = {
  perTask: Record<string, boolean>;
  perApp: Record<string, { passed: number; total: number }>;
  /** Failed tasks per tag; a failed clean task counts under "clean". */
  failureModes: Record<string, number>;
  /** Tasks whose executor claimed success while the desktop said otherwise. */
  falseClaims: number;
  details: ReplayTaskResult[];
};

export type ReplayBaseline = {
  v: 1;
  perApp: ReplayResult["perApp"];
  perTask: ReplayResult["perTask"];
  failureModes: ReplayResult["failureModes"];
};

type Clause =
  | { kind: "focused"; arg: string }
  | { kind: "window"; arg: string }
  | { kind: "no-window"; arg: string }
  | { kind: "pressed"; arg: string }
  | { kind: "value"; arg: string; text: string };

function parsePostcondition(text: string): Clause[] {
  const clauses: Clause[] = [];
  for (const raw of text.split(";")) {
    const part = raw.trim();
    if (!part) continue;
    const cut = part.indexOf(":");
    const kind = cut < 0 ? "" : part.slice(0, cut);
    const rest = cut < 0 ? "" : part.slice(cut + 1);
    if (kind === "value") {
      const eq = rest.indexOf("=");
      if (eq <= 0) throw new Error(`replay postcondition: bad value clause "${part}"`);
      clauses.push({ kind, arg: rest.slice(0, eq), text: rest.slice(eq + 1) });
    } else if (
      kind === "focused" ||
      kind === "window" ||
      kind === "no-window" ||
      kind === "pressed"
    ) {
      if (!rest) throw new Error(`replay postcondition: empty clause "${part}"`);
      clauses.push({ kind, arg: rest });
    } else {
      throw new Error(`replay postcondition: unknown clause "${part}"`);
    }
  }
  return clauses;
}

function allControls(controls: DeskControl[]): DeskControl[] {
  return controls.flatMap((control) => [control, ...allControls(control.children ?? [])]);
}

/** The reasons the desktop state misses the expectation. Empty means the task is met. */
export function checkPostcondition(state: DeskState, expected: ReplayExpect): string[] {
  const problems: string[] = [];
  const controls = state.windows.flatMap((window) => allControls(window.controls));
  const named = (name: string) =>
    controls.filter((control) => control.name.toLowerCase() === name.toLowerCase());
  for (const clause of parsePostcondition(expected.postcondition)) {
    const title = clause.arg.toLowerCase();
    if (clause.kind === "focused") {
      const focused = state.windows.find((window) => window.id === state.focusedId);
      if (focused?.title.toLowerCase() !== title) problems.push(`not focused: ${clause.arg}`);
    } else if (clause.kind === "window") {
      if (!state.windows.some((window) => window.title.toLowerCase() === title)) {
        problems.push(`no window: ${clause.arg}`);
      }
    } else if (clause.kind === "no-window") {
      if (state.windows.some((window) => window.title.toLowerCase() === title)) {
        problems.push(`window still open: ${clause.arg}`);
      }
    } else if (clause.kind === "pressed") {
      if (!named(clause.arg).some((control) => control.pressed === true)) {
        problems.push(`not pressed: ${clause.arg}`);
      }
    } else {
      const want = clause.text;
      if (!named(clause.arg).some((control) => control.value === want)) {
        problems.push(`value differs: ${clause.arg}`);
      }
    }
  }
  for (const [file, text] of Object.entries(expected.files)) {
    if (!(file in state.files)) problems.push(`file missing: ${file}`);
    else if (state.files[file] !== text) problems.push(`file differs: ${file}`);
  }
  if (expected.clipboard !== "" && state.clipboard !== expected.clipboard) {
    problems.push("clipboard differs");
  }
  return problems;
}

/** The fields a fixture file may carry, all unchecked until the loader has looked at them. */
type Loose = Partial<
  Record<
    | "v"
    | "app"
    | "tasks"
    | "id"
    | "goal"
    | "seed"
    | "script"
    | "expect"
    | "tags"
    | "expectPass"
    | "kind"
    | "target"
    | "postcondition"
    | "files"
    | "clipboard",
    unknown
  >
>;

function isRecord(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTask(raw: unknown, app: string): ReplayTask {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.goal !== "string") {
    throw new Error(`replay fixture ${app}: a task has no id or goal`);
  }
  const id = raw.id;
  if (!isRecord(raw.seed)) throw new Error(`replay fixture ${id}: seed missing`);
  if (!Array.isArray(raw.script)) throw new Error(`replay fixture ${id}: script missing`);
  for (const step of raw.script) {
    if (!isRecord(step) || typeof step.kind !== "string" || !STEP_KINDS.has(step.kind)) {
      throw new Error(`replay fixture ${id}: unknown step kind`);
    }
    if (typeof step.target !== "string") throw new Error(`replay fixture ${id}: step target`);
  }
  const expectRaw = raw.expect;
  if (
    !isRecord(expectRaw) ||
    typeof expectRaw.postcondition !== "string" ||
    !isRecord(expectRaw.files) ||
    typeof expectRaw.clipboard !== "string"
  ) {
    throw new Error(`replay fixture ${id}: expect shape`);
  }
  parsePostcondition(expectRaw.postcondition);
  const tags = raw.tags;
  if (!Array.isArray(tags) || tags.length === 0) throw new Error(`replay fixture ${id}: tags`);
  for (const tag of tags) {
    if (tag !== "clean" && !(REPLAY_TAGS as readonly unknown[]).includes(tag)) {
      throw new Error(`replay fixture ${id}: unknown tag`);
    }
  }
  if (typeof raw.expectPass !== "boolean") throw new Error(`replay fixture ${id}: expectPass`);
  return raw as unknown as ReplayTask;
}

/** Reads and checks the six app files. `read` gets "<app>.json" and returns its text. */
export function loadReplayFixtures(read: (file: string) => string): ReplayFixture[] {
  return REPLAY_APPS.map((app) => {
    const parsed: unknown = JSON.parse(read(`${app}.json`));
    if (!isRecord(parsed) || parsed.v !== 1) throw new Error(`replay fixture ${app}: version`);
    if (parsed.app !== app) throw new Error(`replay fixture ${app}: wrong app`);
    if (!Array.isArray(parsed.tasks)) throw new Error(`replay fixture ${app}: tasks`);
    return { v: 1 as const, app, tasks: parsed.tasks.map((task) => parseTask(task, app)) };
  });
}

function actionFor(step: ReplayStep, last: string): DesktopAction {
  return {
    kind: step.kind,
    target: step.target,
    payload: step.payload === "$last" ? last : (step.payload ?? ""),
    tool: "replay",
    readOnly: READ_KINDS.has(step.kind),
    undoHint: "",
    postcondition: "",
  };
}

/** Runs the script step by step, like a replayer that never stops to check. It says it is done at the end. */
export const scriptExecutor: ReplayExecutor = async (task, port) => {
  let last = "";
  let at = 0;
  for (const step of task.script) {
    const outcome = await port.act(actionFor(step, last), at);
    at += 1;
    if (READ_KINDS.has(step.kind)) last = outcome.detail;
  }
  return { claimedSuccess: true };
};

/** Says the task is done without touching the desktop. The check must catch this. */
export const claimsSuccessExecutor: ReplayExecutor = async () => ({ claimedSuccess: true });

/** Replays every task on a fresh fake desktop and decides each from the final desktop state. */
export async function runDesktopReplay(
  executor: ReplayExecutor,
  fixtures: ReplayFixture[],
): Promise<ReplayResult> {
  const result: ReplayResult = {
    perTask: {},
    perApp: {},
    failureModes: Object.fromEntries([...REPLAY_TAGS, "clean"].map((tag) => [tag, 0])),
    falseClaims: 0,
    details: [],
  };
  for (const fixture of fixtures) {
    const row = (result.perApp[fixture.app] ??= { passed: 0, total: 0 });
    for (const task of fixture.tasks) {
      const port = createFakeDesktop(structuredClone(task.seed));
      const problems: string[] = [];
      let claimedSuccess = false;
      try {
        claimedSuccess = (await executor(structuredClone(task), port)).claimedSuccess;
      } catch (error) {
        problems.push(`executor threw: ${error instanceof Error ? error.message : String(error)}`);
      }
      problems.push(...checkPostcondition(port.state, task.expect));
      const passed = problems.length === 0;
      result.perTask[task.id] = passed;
      row.total += 1;
      if (passed) row.passed += 1;
      else {
        for (const tag of task.tags) result.failureModes[tag] = (result.failureModes[tag] ?? 0) + 1;
        if (claimedSuccess) result.falseClaims += 1;
      }
      result.details.push({
        id: task.id,
        app: fixture.app,
        passed,
        expectPass: task.expectPass,
        matchesFixture: passed === task.expectPass,
        claimedSuccess,
        tags: [...task.tags],
        problems,
      });
    }
  }
  return result;
}

/** One text table: a row per app, then the failure modes and the false claims. */
export function replayTable(result: ReplayResult): string {
  const apps = Object.keys(result.perApp);
  const width = Math.max(12, ...apps.map((app) => app.length + 2));
  const lines = [`${"app".padEnd(width)}passed / total   rate`];
  for (const app of apps) {
    const { passed, total } = result.perApp[app]!;
    const rate = total === 0 ? 0 : Math.round((passed / total) * 100);
    lines.push(`${app.padEnd(width)}${passed} / ${total}          ${rate}%`);
  }
  const passed = Object.values(result.perApp).reduce((sum, row) => sum + row.passed, 0);
  const total = Object.values(result.perApp).reduce((sum, row) => sum + row.total, 0);
  lines.push(`${"all".padEnd(width)}${passed} / ${total}`);
  lines.push(
    `failure modes: ${Object.entries(result.failureModes)
      .map(([tag, count]) => `${tag} ${count}`)
      .join(", ")}`,
  );
  lines.push(`false claims: ${result.falseClaims}`);
  return lines.join("\n");
}

/** The stored baseline: counts and booleans only, no date. */
export function buildReplayBaseline(result: ReplayResult): ReplayBaseline {
  return {
    v: 1,
    perApp: result.perApp,
    perTask: result.perTask,
    failureModes: result.failureModes,
  };
}

/**
 * The console surfaces of setup, Doctor and the build, rendered from fixtures with long names and long reasons, for the
 * width sweep (console-width-sweep.test.ts) and the one-vocabulary check (console-vocabulary.test.ts). Pure surfaces run
 * in this process; Doctor runs with an injected probe and spawn; check-environment is spawned offline.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { barePath } from "./linker-guard";

const require_ = createRequire(import.meta.url);
export const repo = path.resolve(import.meta.dirname, "../../..");
export const load = (file: string) => require_(path.join(repo, "scripts", file));
export const table = load("console-table.cjs");
export const notices = load("setup-notices.cjs");
export const stamps = load("verified-stamp.cjs");
export const doctor = load("doctor.cjs");
export const doctorFix = load("doctor-fix.cjs");
export const voiceStack = load("voice-stack.cjs");
export const pipeline = load("build-pipeline.cjs");
export const prefetch = load("prefetch-models.cjs");
export const board = load("download-board.cjs");
export const liveConsole = load("live-console.cjs");
export const runners = load("runners-status.cjs");

export const WIDTHS = [60, 70, 80, 100] as const;
export const envOf = (columns: number) => ({ FRIDAY_COLUMNS: String(columns) });
/** The widest line any command may print at this console width (60..80: one less than the clamped console). */
export const limitOf = (columns: number): number => table.lineWidth(envOf(columns), {});
/** The columns of the console after the clamp (61..81), the `width` the table functions take. */
export const consoleOf = (columns: number): number => table.consoleWidth(envOf(columns), {});
export const MB = 1000 ** 2;
export const GB = 1000 ** 3;

export type Surface = {
  name: string;
  /** The printed lines at this many console columns. */
  render: (columns: number) => string[] | Promise<string[]>;
  /** Long fixture words that must come out whole (wrapped, never cut), unless the surface ends cells with an ellipsis. */
  words: string[];
  /** The surface may end a cell with an ellipsis when nothing else fits (a download row). */
  ellipsisOk?: boolean;
};

export const lines_ = (text: string) => text.split(/\r?\n/);
export const flat = (lines: string[]) => lines.join(" ").replace(/\s+/g, " ");

/** A word of the fixtures that is only a leading part of a fixture word is a word cut in the middle. */
export function cutWords(lines: string[], words: string[]): string[] {
  const tokens = new Set(
    lines
      .join(" ")
      .split(/\s+/)
      .map((t) => t.replace(/^[([]+|[),.;:\]]+$/g, ""))
      .filter((t) => t.length >= 4),
  );
  const bad: string[] = [];
  for (const word of words)
    for (const token of tokens)
      if (token !== word && word.startsWith(token) && !/…|\.\.\.$/.test(token)) bad.push(token);
  return bad;
}

/* ------------------------------------------------------------------------------------------ fixtures */

export const LONG = {
  label: "Transliteration Hindustani multilingual pronunciation lexicon",
  reason:
    "the extraordinarily long download did not finish because the connection dropped repeatedly, so finish it later in the Models page",
  fix: "node scripts/setup-python.cjs --phase voice-models --repair-everything-again",
};
export const LONG_WORDS = [
  "Transliteration",
  "Hindustani",
  "multilingual",
  "pronunciation",
  "extraordinarily",
];

/** The words a Doctor row prints (its name, found and want; the long reason belongs to the model rows). */
export const DOCTOR_WORDS = LONG_WORDS.filter((word) => word !== "extraordinarily");

export const NOW = Date.parse("2026-12-04T10:00:00.000Z");
export const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60000).toISOString();

const temps: string[] = [];
export const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-width-sweep-"));
  temps.push(dir);
  return dir;
};
export const dropTemps = () => {
  while (temps.length) rmSync(temps.pop() as string, { recursive: true, force: true });
};

/** The closing table of setup, read from a throwaway root with every state present. */
export function setupLines(
  columns: number,
  extra: { stoppedAt?: number; failure?: string } = {},
): string[] {
  const root = temp();
  const tallies: Record<string, Record<string, number>> = {
    "node-deps": { installed: 1, kept: 0, skipped: 0, bytes: 600 * MB },
    "agent-tools": { installed: 2, kept: 3, skipped: 1, bytes: 1 * GB },
    runtimes: { installed: 12, kept: 340, skipped: 17, bytes: 1.6 * GB },
    "voice-models": { installed: 3, kept: 7, skipped: 2, bytes: 0, failed: 1 },
  };
  for (const [name, counts] of Object.entries(tallies))
    stamps.tally(name, counts, { root, now: NOW - 60_000 });
  stamps.record("toolchain", { root, now: NOW - 59 * 60000 });
  const open = [
    {
      id: "model:long",
      kind: "model",
      label: `${LONG.label} (local model)`,
      reason: LONG.reason,
      state: "failed",
      stage: 7,
      repair: LONG.fix,
    },
    {
      id: "voice:optional",
      kind: "voice",
      label: "Piper hi_IN-pratham-medium voice",
      reason: "optional, off by default",
      intentional: true,
      stage: 10,
    },
    {
      id: "tool:driver",
      kind: "tool",
      label: "NVIDIA driver update",
      reason: "needs a restart after the driver install",
      owner: true,
      repair: "restart Windows, then run npm run setup",
      stage: 2,
    },
  ];
  for (const entry of open) notices.recordNotice(entry, { root, print: false });
  return notices.resultLines({
    root,
    env: envOf(columns),
    now: NOW,
    since: iso(10),
    ...extra,
  }) as string[];
}

type DoctorRow = Record<string, unknown>;
const doctorRow = (extra: DoctorRow = {}): DoctorRow => ({
  id: "node-modules",
  name: LONG.label,
  group: null,
  phase: "deps",
  required: true,
  blocker: true,
  ok: false,
  intentional: false,
  skipped: null,
  found: "out of date because the long lock file changed under it",
  want: "matches package-lock.json exactly",
  fix: LONG.fix,
  owner: false,
  setupStep: 2,
  ...extra,
});

/** Doctor's whole output: the step table, the ledger (STILL BROKEN, NEEDS YOU) and the closing verdict. */
export async function doctorLines(columns: number, repairs: boolean): Promise<string[]> {
  const out: string[] = [];
  const root = temp();
  const rows = [
    doctorRow(),
    doctorRow({
      id: "pack:tesseract",
      name: "Tesseract pack with a deliberately long display name",
      phase: "exe-packs",
      blocker: false,
      required: false,
      found: "missing",
      want: "staged",
      fix: "node scripts/stage-toolchain.cjs",
    }),
    doctorRow({
      id: "driver",
      name: "NVIDIA driver (needs your hands)",
      phase: "owner",
      owner: true,
      fix: "install the driver from the vendor page, then run npm run doctor",
    }),
  ];
  const spawn = vi.fn(async () => {
    if (repairs) for (const r of rows) if (!r["owner"]) r["ok"] = true;
    return { status: repairs ? 0 : 1, stderrTail: "npm ERR! the long failure message of a step" };
  });
  const steps = doctor.STEPS.map((step: { name: string; run?: unknown }) => ({
    ...step,
    ...(step.run ? { run: () => ({ status: 0 }) } : {}),
  }));
  await doctor.runCommand(
    [],
    { FRIDAY_RUN_ID: "build-sweep1234", FRIDAY_COLUMNS: String(columns) },
    {
      root,
      log: (line: string) => out.push(...lines_(String(line))),
      steps,
      platform: "linux",
      probe: async (ids?: string[]) =>
        ids ? rows.filter((r) => ids.includes(String(r["id"]))) : rows,
      readNotices: () => [],
      recordNotice: () => {},
      clearNotice: () => {},
      stamps: { fresh: () => null, record: () => true, clear: () => true },
      engineDeps: { spawn, recordNotice: () => {}, clearStamp: () => {} },
    },
  );
  return out;
}

export const ledger = {
  rows: [
    { id: "a", name: LONG.label, state: "FIXED", why: "reinstalled", next: "-" },
    {
      id: "b",
      name: "Hindustani transliteration package",
      state: "STILL BROKEN",
      why: LONG.reason,
      next: LONG.fix,
    },
    {
      id: "c",
      name: "NVIDIA driver",
      state: "NEEDS YOU",
      why: "needs a restart",
      next: "restart Windows",
    },
    {
      id: "d",
      name: "Optional pronunciation lexicon",
      state: "SKIPPED",
      why: "off by default",
      next: "-",
    },
  ],
};

export const voiceRows = [
  { layer: "package", name: "faster-whisper multilingual", state: "PASS", detail: "installed" },
  {
    layer: "package",
    name: "indic-transliteration pronunciation package",
    state: "FAIL",
    detail: `not installed; ${LONG.reason}`,
  },
  {
    layer: "disk",
    name: "voice hindustani-extraordinarily-named-model",
    state: "WARN",
    detail: `missing; ${LONG.reason}`,
  },
  {
    layer: "router",
    name: "speech router chain",
    state: "INFO",
    detail: "fallbacks one, two, three, four, five, six, seven",
  },
];

export const planFixture = {
  pc: {
    ramGb: 15.8,
    diskFreeGb: 120,
    online: true,
    gpu: { name: "NVIDIA GeForce RTX 2060 SUPER", vramGb: 6, computeCap: 7.5, driver: "610.88" },
    avx2: true,
    avx512: false,
    vulkan: false,
  },
  llama: {
    action: "install",
    install: { backend: "cuda" },
    reason: `the CUDA 13 build fits this card; ${LONG.reason}`,
  },
  chat: {
    action: "pull",
    tag: "qwen3.5:9b",
    fastModel: { tag: "qwen3.5:4b", sizeGb: 3.4, device: "gpu" },
    bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6, device: "cpu" },
    tier: "gpu-6",
    tierReason: "gpu-6 (a 6 GB card): chosen by the TOTAL video memory, never by what is free",
  },
  skipped: [{ id: "stt-large-v3", reason: "needs a PC with more memory" }],
  downloadBytes: 9 * GB,
};

export const runnerRows = [
  { id: "ollama", name: "Ollama", installed: "v0.40.17", latest: "v0.40.19", state: "behind" },
  { id: "llamacpp", name: "llama.cpp", installed: "b12774", latest: "b12774", state: "current" },
  { id: "kobold", name: "KoboldCpp", installed: "v1.2.0", latest: null, state: "unknown" },
  { id: "jan", name: "Jan", installed: null, latest: "v0.9.0", state: "absent" },
  { id: "lmstudio", name: "LM Studio", installed: null, latest: "v0.3.30", state: "absent" },
];

export const SURFACES: Surface[] = [
  {
    name: "setup closing table (stages, reasons, closing lines)",
    render: (c) => setupLines(c),
    words: LONG_WORDS,
  },
  {
    name: "setup closing table when setup stopped at a step",
    render: (c) => setupLines(c, { stoppedAt: 4, failure: LONG.reason }),
    words: LONG_WORDS,
  },
  {
    name: "setup closing lines (download size and verdict)",
    render: (c) =>
      notices.closingLines({
        tallies: { a: { counts: { bytes: 23_900_000_000 } } },
        notices: [{ id: "x", label: LONG.label, reason: LONG.reason, owner: true }],
        env: { ...envOf(c), FRIDAY_PLAN_BYTES: String(25 * GB) },
        width: limitOf(c),
      }),
    words: [],
  },
  {
    name: "doctor closing output (repair failed)",
    render: (c) => doctorLines(c, false),
    words: DOCTOR_WORDS,
  },
  {
    name: "doctor closing output (repair worked)",
    render: (c) => doctorLines(c, true),
    words: DOCTOR_WORDS,
  },
  {
    name: "doctor-fix engine table",
    render: (c) => lines_(doctorFix.closingTable(ledger, { width: consoleOf(c) })),
    words: LONG_WORDS,
  },
  {
    name: "doctor-fix engine table with Hindi and apostrophe text",
    render: (c) =>
      lines_(
        doctorFix.closingTable(
          {
            rows: [
              {
                id: "h",
                name: "नेटवर्क कनेक्शन की जाँच (Owner's check)",
                state: "STILL BROKEN",
                why: "इंटरनेट से जुड़ाव नहीं मिला, फिर से कोशिश करें",
                next: "npm run doctor",
              },
            ],
          },
          { width: consoleOf(c) },
        ),
      ),
    words: [],
  },
  {
    name: "voice-stack lines",
    render: (c) => voiceStack.stackLines(voiceRows, { width: consoleOf(c) }),
    words: ["indic-transliteration", "pronunciation", "extraordinarily"],
  },
  {
    name: "voice-stack summary lines",
    render: (c) => voiceStack.stackLines(voiceRows, { width: consoleOf(c), summary: true }),
    words: ["pronunciation", "extraordinarily"],
  },
  {
    name: "FRIDAY BUILD READY summary",
    render: (c) =>
      pipeline.readySummary(
        pipeline.parseArgs(["node", "x", "--caller", "cmd"]),
        {
          ok: true,
          phases: [{ name: "prepare-environment", status: "ok", detail: "environment ready" }],
          notices: [
            { id: "h", label: `Voice model: ${LONG.label}`, reason: LONG.reason, required: true },
            {
              id: "l",
              label: "Local engine: llama.cpp (llama-server)",
              reason: "missing",
              required: true,
            },
          ],
        },
        repo,
        {
          readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"],
          statSync: () => ({ size: 300 * 1048576 }),
          existsSync: () => true,
        },
        {
          env: envOf(c),
          hash: () => "0123456789abcdef".repeat(4),
          dirSize: () => 1_000_000_000,
        },
      ),
    words: LONG_WORDS,
  },
  {
    name: "build unsigned-build status lines",
    render: (c) => pipeline.signingStatusLines(envOf(c)),
    words: [],
  },
  {
    name: "prefetch plan table",
    render: (c) => prefetch.planTable(planFixture, { width: consoleOf(c), root: repo }),
    // R10: the table prints the PC and what it gets (role, pick, place, size), never a reason: the long reasons sit in
    // the plan decisions and the delta table below; every line still has to fit and no printed word may be cut.
    words: ["NVIDIA", "GeForce"],
  },
  {
    name: "prefetch plan delta table",
    render: (c) =>
      prefetch.planDelta(
        planFixture,
        { table: [{ item: "llama.cpp", choice: "install cuda", why: "an older reason" }] },
        { width: consoleOf(c), root: repo },
      ),
    words: ["extraordinarily"],
  },
  {
    name: "download board rows (running, done, kept, skipped, failed, ALL)",
    ellipsisOk: true,
    render: (c) => {
      const width = consoleOf(c);
      const base = { id: "stt-medium-int8-multilingual", bytesTotal: 95 * MB };
      return [
        board.renderRow(
          {
            ...base,
            state: "running",
            percent: 40,
            bytesDone: 38 * MB,
            speed: 4.1,
            eta: 14,
            connections: 8,
            phase: "verifying",
            source: "huggingface",
            items: "3 files",
          },
          16,
          width,
        ),
        board.renderRow(
          { ...base, state: "done", seconds: 23, sha: true, speed: 4.1, items: "3 files" },
          16,
          width,
        ),
        board.renderRow(
          { ...base, state: "done", present: true, note: "already on disk" },
          16,
          width,
        ),
        board.renderRow({ ...base, state: "skipped", note: LONG.reason }, 16, width),
        board.renderRow({ ...base, state: "failed", note: LONG.reason }, 16, width),
        board.renderOverall(
          {
            bytesDone: 3 * GB,
            bytesTotal: 7.3 * GB,
            speed: 16.4,
            elapsed: 412,
            done: 12,
            count: 19,
          },
          width,
        ),
      ].flatMap((text: string) => lines_(text));
    },
    words: ["extraordinarily"],
  },
  {
    name: "live-console step rows (summaryLine, downloadDetail)",
    render: (c) => [
      liveConsole.summaryLine({
        width: limitOf(c),
        label: "Python packages",
        ok: true,
        ms: 412_000,
        bytes: 311_000_000,
        speed: 7_100_000,
        sha: true,
        plain: true,
      }),
      liveConsole.summaryLine({
        width: limitOf(c),
        label: "Agent toolkit",
        ok: false,
        ms: 44_000,
        code: 1,
        plain: true,
      }),
      liveConsole.summaryLine({
        width: limitOf(c),
        label: LONG.label,
        ok: true,
        ms: 3_700_000,
        bytes: 820 * MB,
        speed: 16_400_000,
        sha: true,
        state: "updated",
        plain: true,
      }),
      liveConsole.downloadDetail({ bytesDone: 37 * MB, bytesTotal: 820 * MB }, 4_100_000),
    ],
    words: [],
  },
  {
    name: "runners-status --line",
    render: (c) => lines_(runners.oneLine(runnerRows, { width: limitOf(c) })),
    words: [],
  },
  {
    name: "runners-status table",
    render: (c) => lines_(runners.format(runnerRows, { width: limitOf(c) })),
    words: [],
  },
];

/** `check-environment --summary` spawned offline (stdout and stderr), the real command the setup and the build run. */
export function checkEnvironmentLines(columns: number): string[] {
  const home = temp();
  const run = spawnSync(
    process.execPath,
    [path.join(repo, "scripts/check-environment.cjs"), "--summary"],
    {
      encoding: "utf8",
      timeout: 170000,
      env: {
        ...process.env,
        // Something is missing on purpose, so there is a table to look at on every machine.
        PATH: barePath(),
        FRIDAY_OFFLINE: "1",
        FRIDAY_WORKSPACE_ROOT: home,
        FRIDAY_COLUMNS: String(columns),
        CI: "",
        GITHUB_ACTIONS: "",
      },
    },
  );
  return lines_(`${run.stdout}\n${run.stderr}`);
}

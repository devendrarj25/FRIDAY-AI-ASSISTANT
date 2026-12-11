/**
 * The fix engine (scripts/doctor-fix.cjs) needs structured rows: `node scripts/check-environment.cjs --json` prints ONE JSON
 * document, every row with a stable id and a repair phase, and records nothing. `--summary` fits the console (80 columns),
 * and `--fix` is the engine's call, not a second repair list. check-environment.cjs has a top-level return and cannot be
 * required, so the rules live in doctor-probes.cjs and the script is read by spawning it and by its source.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { linkerGuardPath } from "./helpers/linker-guard";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const script = path.join(root, "scripts/check-environment.cjs");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const engine = require_(path.join(root, "scripts/doctor-fix.cjs"));
const table = require_(path.join(root, "scripts/console-table.cjs"));
const registry = require_(path.join(root, "scripts/env-registry.cjs"));
const source = readFileSync(script, "utf8");

type Row = Record<string, unknown>;
type EnvRow = {
  id: string;
  name: string;
  group: string | null;
  phase: string | null;
  required: boolean;
  blocker: boolean;
  ok: boolean;
  intentional: boolean;
  skipped: string | null;
  found: string | null;
  want: string | null;
  fix: string | null;
  owner: boolean;
  setupStep: number | null;
};
type Doc = {
  schema: number;
  at: string;
  platform: string;
  counts: { ok: number; blockers: number; notices: number; skipped: number };
  rows: EnvRow[];
};

const PHASE_LIST = [
  "deps",
  "toolchain",
  "electron",
  "runtimes",
  "gpu-libs",
  "engines",
  "service",
  "ollama-models",
  "local-models",
  "voice-runtimes",
  "voice-packs",
  "voice-models",
  "exe-packs",
  "toolkit",
  "runners",
  "init-runtime",
  "registry",
  "stamps",
  "training",
  "places",
  "cleanup",
  "gpu-driver",
  "owner",
];

let home = "";
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 170000,
    env: {
      ...process.env,
      PATH: `${linkerGuardPath()}${path.delimiter}${process.env["PATH"] ?? ""}`,
      FRIDAY_OFFLINE: "1",
      FRIDAY_WORKSPACE_ROOT: home,
      CI: "",
      GITHUB_ACTIONS: "",
      ...env,
    },
  });

let json: ReturnType<typeof run>;
let doc: Doc;

beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), "friday-env-json-"));
  json = run(["--json"]);
  try {
    doc = JSON.parse(json.stdout) as Doc;
  } catch {
    doc = {
      schema: 0,
      at: "",
      platform: "",
      counts: { ok: 0, blockers: 0, notices: 0, skipped: 0 },
      rows: [],
    };
  }
}, 180000);

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("check-environment --json", () => {
  it("prints exactly one JSON document and exits 0", () => {
    expect(json.status).toBe(0);
    const text = json.stdout.trim();
    expect(text.startsWith("{")).toBe(true);
    expect(text.endsWith("}")).toBe(true);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(doc.schema).toBe(1);
    expect(Number.isNaN(Date.parse(doc.at))).toBe(false);
    expect(typeof doc.platform).toBe("string");
    expect(doc.rows.length).toBeGreaterThan(10);
  });

  it("gives every row the fourteen fields with the right types", () => {
    const strings = ["id", "name"] as const;
    const nullableStrings = ["group", "phase", "skipped", "found", "want", "fix"] as const;
    const booleans = ["required", "blocker", "ok", "intentional", "owner"] as const;
    for (const row of doc.rows) {
      expect(Object.keys(row).sort()).toEqual(
        [...strings, ...nullableStrings, ...booleans, "setupStep"].sort(),
      );
      for (const key of strings) expect(typeof row[key]).toBe("string");
      for (const key of nullableStrings)
        expect(row[key] === null || typeof row[key] === "string").toBe(true);
      for (const key of booleans) expect(typeof row[key]).toBe("boolean");
      expect(
        row.setupStep === null ||
          (Number.isInteger(row.setupStep) && row.setupStep >= 1 && row.setupStep <= 11),
      ).toBe(true);
    }
  });

  it("names a phase from the engine's list (or null) on every row", () => {
    for (const row of doc.rows) {
      expect(row.phase === null || PHASE_LIST.includes(row.phase)).toBe(true);
    }
    // Node, npm and the PC rows are placed, not left to a bare "run the doctor".
    const node = doc.rows.find((row) => row.id === "node");
    expect(node?.phase).toBe("toolchain");
    expect(doc.rows.find((row) => row.id === "npm")?.phase).toBe("toolchain");
  });

  it("has unique, stable slug ids", () => {
    const ids = doc.rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9:._+-]*$/);
    for (const id of ["node", "npm", "electron-binary", "python-runtime"])
      expect(ids).toContain(id);
  });

  it("never sends the owner to a bare `npm run doctor`", () => {
    for (const row of doc.rows) {
      expect(
        String(row.fix || "")
          .trim()
          .toLowerCase(),
      ).not.toBe("npm run doctor");
      expect(String(row.fix || "")).not.toMatch(/^npm run doctor\b/i);
    }
    // a broken row always says what to do
    for (const row of doc.rows.filter((r) => !r.ok && !r.intentional && !r.skipped))
      expect(row.fix).toBeTruthy();
  });

  it("counts what the rows say", () => {
    const open = doc.rows.filter((r) => !r.ok && !r.intentional && !r.skipped);
    expect(doc.counts.blockers).toBe(open.filter((r) => r.blocker).length);
    expect(doc.counts.notices).toBe(open.filter((r) => !r.blocker).length);
    expect(doc.counts.skipped).toBe(
      doc.rows.filter((r) => r.intentional || (r.skipped && !r.ok) || (r.skipped && r.ok)).length,
    );
    expect(doc.counts.ok).toBe(doc.rows.filter((r) => r.ok && !r.skipped && !r.intentional).length);
  });

  it("records nothing: no notice, stamp or run file appears in the FRIDAY folder", () => {
    // The plan child it asks measures this PC once, and that durable measurement is the only thing it may leave.
    const left = readdirSync(home);
    expect(left.every((name) => name === "runtime")).toBe(true);
    if (left.length)
      expect(
        readdirSync(path.join(home, "runtime")).every((name) => name === "pc-measure.json"),
      ).toBe(true);
  });

  it("is read-only in the source: no recording call runs before the --json branch ends", () => {
    const at = source.indexOf("if (jsonMode) {");
    expect(at).toBeGreaterThan(0);
    const branch = source.slice(at, source.indexOf("return;", at) + 7);
    expect(branch).toContain("envDocumentOf()");
    expect(branch).not.toMatch(/recordRowNotices\(|recordNotice\(|\.record\(|tally\(/);
    // the recording call is defined and called only after the branch has returned
    expect(source.indexOf("recordRowNotices();")).toBeGreaterThan(at);
  });
});

describe("check-environment --summary fits the console", () => {
  for (const columns of ["60", "80", "100"]) {
    it(`prints no line wider than the line width at FRIDAY_COLUMNS=${columns}`, () => {
      const out = run(["--summary"], { FRIDAY_COLUMNS: columns });
      const limit = table.lineWidth({ FRIDAY_COLUMNS: columns }, {});
      const widest = out.stdout
        .split(/\r?\n/)
        .reduce((n: number, line: string) => Math.max(n, table.displayWidth(line)), 0);
      expect(out.stdout.length).toBeGreaterThan(50);
      expect(widest).toBeLessThanOrEqual(limit);
      // the open rows are tables by category (STATE | COMPONENT | FOUND | NEXT), titled `Step N  <title>`
      expect(out.stdout).toMatch(/^Step \d+ {2}\S/m);
      expect(out.stdout).toMatch(/STATE\s+COMPONENT\s+FOUND\s+NEXT/);
      // the command to run is never cut with an ellipsis
      expect(out.stdout).not.toMatch(/NEXT[^\n]*…/);
    }, 120000);
  }

  it("says each shared note once, not under every row", () => {
    const out = run(["--summary"], { FRIDAY_COLUMNS: "80" }).stdout;
    const skipped = out.split(/\r?\n/).filter((line: string) => /^skipped:/.test(line));
    const reasons = skipped.map((line: string) => line.replace(/\s+/g, " "));
    expect(new Set(reasons).size).toBe(reasons.length);
    // each category is printed once, in the order of the steps, and a row names its command in the NEXT column
    const titles = out.split(/\r?\n/).filter((line: string) => /^Step \d+ {2}/.test(line));
    expect(titles.length).toBeGreaterThan(0);
    expect(new Set(titles).size).toBe(titles.length);
    const numbers = titles.map((line: string) => Number(/^Step (\d+)/.exec(line)?.[1]));
    expect(numbers).toEqual([...numbers].sort((a: number, b: number) => a - b));
    expect(out.split(/\r?\n/).filter((line: string) => /^NEXT\b/.test(line))).toEqual([]);
  }, 120000);
});

describe("the phases and the row ids", () => {
  it("PHASES is the engine's list, and repairPhaseOf places the new rows", () => {
    expect([...probes.PHASES]).toEqual(PHASE_LIST);
    expect(probes.repairPhaseOf({ id: "ollama-running" })).toBe("service");
    expect(probes.repairPhaseOf({ id: "disk" })).toBe("owner");
    expect(probes.repairPhaseOf({ id: "port-kernel" })).toBe("owner");
    expect(probes.repairPhaseOf({ id: "winget" })).toBe("owner");
    expect(probes.repairPhaseOf({ id: "node" })).toBe("toolchain");
    expect(probes.repairPhaseOf({ id: "npm" })).toBe("toolchain");
    // the setup-python phases keep their meaning (REPAIR_PHASES is what `--phase` accepts)
    expect(probes.repairPhaseOf({ phase: "voice-packs" })).toBe("voice-packs");
    expect(probes.repairPhaseOf({ noticeId: "stt-small" })).toBe("voice-models");
    expect(probes.repairPhaseOf({ noticeId: "something-new" })).toBe("");
    for (const phase of probes.REPAIR_PHASES) expect(PHASE_LIST).toContain(phase);
  });

  it("a model repair still names only the setup-python phases", () => {
    const out = probes.modelRepair([{ name: "Ollama", id: "ollama-running", ok: false }], {
      supportsPhase: true,
    });
    expect(out.args).toEqual([]);
  });

  it("rowIdOf is a stable slug per row", () => {
    expect(probes.rowIdOf({ name: "Node.js" })).toBe("node");
    expect(probes.rowIdOf({ name: "Free disk space" })).toBe("disk");
    expect(probes.rowIdOf({ name: "winget (App Installer)" })).toBe("winget");
    expect(probes.rowIdOf({ name: "Ollama (local models)", noticeId: "ollama" })).toBe("ollama");
    expect(
      probes.rowIdOf({
        name: "Chat model in Ollama: qwen3.5:4b",
        group: "local-models",
        noticeId: "qwen3.5:4b",
      }),
    ).toBe("model:ollama:qwen3.5:4b");
    expect(probes.rowIdOf({ id: "port-kernel", name: "x" })).toBe("port-kernel");
  });
});

describe("the new rows the doctor could never fix", () => {
  it("ollama-running: installed but nothing answers on 127.0.0.1:11434", () => {
    expect(probes.ollamaServiceRow({ installed: false, answers: false })).toBeNull();
    const up = probes.ollamaServiceRow({ installed: true, answers: true });
    expect(up.ok).toBe(true);
    const down = probes.ollamaServiceRow({ installed: true, answers: false });
    expect(down).toMatchObject({ id: "ollama-running", ok: false, required: true });
    expect(down.found).toMatch(/not (running|answering)/i);
    expect(down.want).toContain("127.0.0.1:11434");
    expect(probes.envRow(down).phase).toBe("service");
    expect(probes.envRow(down).fix).toBe("ollama serve");
  });

  it("port-kernel: a held port needs the owner and names the program that holds it", () => {
    const free = probes.portRow({ port: 8765, held: false });
    expect(free.ok).toBe(true);
    const busy = probes.portRow({ port: 8765, held: true, holder: "python.exe (pid 4242)" });
    const out = probes.envRow(busy);
    expect(out).toMatchObject({ id: "port-kernel", ok: false, owner: true, phase: "owner" });
    expect(out.found).toContain("python.exe");
    expect(out.want).toContain("8765");
    expect(out.fix).toMatch(/close|stop/i);
    const unknown = probes.envRow(probes.portRow({ port: 8765, held: true }));
    expect(unknown.found).toMatch(/another program/i);
    // FRIDAY's own running kernel on its port is the expected state, never a warning.
    const own = probes.envRow(
      probes.portRow({ port: 8765, held: true, holder: "python (pid 7)", own: true }),
    );
    expect(own).toMatchObject({ id: "port-kernel", ok: true });
    expect(own.found).toMatch(/FRIDAY kernel running/);
    // The identity probe needs ok, a data folder and a model list: a bare 200 from another program is not FRIDAY.
    const ran: string[] = [];
    const fake = (_cmd: string, args: string[]) => (ran.push(String(args[1])), { status: 1 });
    expect(probes.fridayKernelAnswersSync(8765, { run: fake })).toBe(false);
    expect(ran[0]).toContain("data_dir");
    expect(ran[0]).toContain("/health");
  });

  it("disk: below the need is the owner's, with the exact action", () => {
    const out = probes.envRow({
      name: "Free disk space",
      noticeId: "low-disk",
      required: true,
      warn: true,
      group: "toolchain",
      ok: false,
      found: "3.0 GB free",
      want: "at least 20 GB free",
      fix: "Free space or move FRIDAY to a bigger drive, then npm run doctor",
    });
    expect(out).toMatchObject({ id: "disk", owner: true, phase: "owner", ok: false });
    expect(out.fix).toBeTruthy();
  });

  it("a row whose own fix is the bare doctor gets the exact command of its phase", () => {
    const base = { required: true, ok: false, fix: "npm run doctor", found: "x", want: "y" };
    expect(
      probes.envRow({ ...base, name: "Chat model in Ollama: qwen3.5:4b", group: "local-models" })
        .fix,
    ).toBe("node scripts/setup-python.cjs --phase ollama-models");
    expect(
      probes.envRow({ ...base, name: "tool", group: "agent-toolkit", noticeId: "Pandoc" }).fix,
    ).toBe("node scripts/prefetch-toolkit.cjs --no-update");
    expect(
      probes.envRow({
        ...base,
        name: "FRIDAY Core",
        group: "local-models",
        fix: "node scripts/prefetch-models.cjs --core",
      }).phase,
    ).not.toBe("core");
  });

  it("every placed broken row is one the engine's catalogue takes", () => {
    const rows = doc.rows.filter((r) => !r.ok && !r.intentional && !r.skipped);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(
        engine.CATALOGUE.some((entry: { matches: (r: Row) => boolean }) => entry.matches(row)),
      ).toBe(true);
    }
  });
});

describe("--fix is the engine's call", () => {
  it("fixThroughEngine calls runFixes once with the rows, then re-checks once without --fix", async () => {
    const calls: unknown[][] = [];
    const reruns: string[][] = [];
    const rows = [{ id: "ollama-running", ok: false }];
    const out = await probes.fixThroughEngine({
      engine: {
        runFixes: async (...args: unknown[]) => {
          calls.push(args);
          return { rows: [] };
        },
      },
      rows,
      ctx: { runId: "build-1234", mode: "full" },
      deps: { log: () => {} },
      args: ["--fix", "--summary"],
      rerun: (args: string[]) => {
        reruns.push(args);
        return 0;
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe(rows);
    expect(reruns).toEqual([["--summary"]]);
    expect(out).toBe(0);
  });

  it("an engine that throws still re-checks once, and says so", async () => {
    const reruns: string[][] = [];
    const out = await probes.fixThroughEngine({
      engine: {
        runFixes: async () => {
          throw new Error("boom");
        },
      },
      rows: [],
      ctx: {},
      deps: { log: () => {} },
      args: ["--fix"],
      rerun: (args: string[]) => {
        reruns.push(args);
        return 1;
      },
    });
    expect(reruns).toEqual([[]]);
    expect(out).toBe(1);
  });

  it("check-environment hands --fix to doctor-fix.cjs and keeps no repair list of its own", () => {
    expect(source).toContain('require("./doctor-fix.cjs")');
    expect(source).toMatch(/fixThroughEngine\(/);
    expect(source).not.toMatch(/const brokenToolchain\b/);
    // the one use left is the "continue later" line while pip's stop is open; it repairs nothing
    expect(source.match(/pythonRepairStep\(/g) || []).toHaveLength(1);
    expect(source).toMatch(/pythonRepairStep\([\s\S]{0,400}continueLaterLine\(\)/);
    expect(source).not.toContain("--fix: ${label}");
  });
});

describe("the environment registry repairs through one phase, not the whole setup-python", () => {
  const phaseOf = (id: string) => {
    const args: string[] = registry.REPAIRS[id][0][1];
    const at = args.indexOf("--phase");
    return at >= 0 ? args[at + 1] : null;
  };
  it("python and ollama name their phase", () => {
    for (const id of ["python", "python-venv", "python-deps"]) expect(phaseOf(id)).toBe("runtimes");
    expect(phaseOf("ollama")).toBe("engines");
    for (const phase of ["runtimes", "engines"]) expect(probes.REPAIR_PHASES).toContain(phase);
  });
});

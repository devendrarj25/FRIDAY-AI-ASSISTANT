/**
 * The three Doctor rows of the FRIDAY weights (FRIDAY Brain, FRIDAY Memory, FRIDAY Voice). Setup no longer downloads or
 * assembles them, so the record <ROOT>/models/friday-weights.json is not expected: without it each row is INFO "optional,
 * not downloaded by setup", never a notice, a warning or a repair. A record an earlier setup left is still read: PASS when
 * the files are there with their size (the SHA-256 only with --verify-weights, FRIDAY_DOCTOR_VERIFY=1), INFO with the
 * detail when one is missing or damaged. A real temp folder, no network, no real weights.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));

type Row = {
  name: string;
  ok: boolean;
  required: boolean;
  skipped?: boolean;
  info?: boolean;
  intentional?: boolean;
  want?: string;
  fix?: string;
  found: string;
  noticeId?: string;
  noticeKind?: string;
  group: string;
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-weights-"));
  dirs.push(dir);
  return dir;
};
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A record with one file per role; `body` is what is really written to the file of each. */
function write(dir: string, bodies: Record<string, string>, states: Record<string, string> = {}) {
  const roles: Record<string, unknown> = {};
  const names: Record<string, [string, string]> = {
    brain: ["FRIDAY Brain", "brain-weights"],
    memory: ["FRIDAY Memory", "recall-weights"],
    voice: ["FRIDAY Voice", "voice-weights"],
  };
  for (const [role, [fridayName, pack]] of Object.entries(names)) {
    const text = bodies[role] ?? "";
    mkdirSync(path.join(dir, "models", role), { recursive: true });
    if (text) writeFileSync(path.join(dir, "models", role, `${role}.bin`), text);
    roles[role] = {
      fridayName,
      pack,
      state: states[role] || "ready",
      items: [
        {
          fridayId: `friday-${role}`,
          fridayName,
          use: "fast",
          languages: ["en"],
          dir: `models/${role}`,
          files: [
            {
              file: `friday-${role}--${role}.bin`,
              path: `${role}.bin`,
              bytes: 5,
              sha256: sha("hello"),
              verified: "size",
              source: "release",
            },
          ],
        },
      ],
    };
  }
  writeFileSync(
    path.join(dir, "models", "friday-weights.json"),
    JSON.stringify({ schema: 1, tier: "cpu-16", roles }),
  );
}

const rows3 = (row: Row) => [row];

describe("the three weights rows", () => {
  it("no record: three INFO rows 'optional, not downloaded by setup', never a notice, a warning or a repair", () => {
    const rows: Row[] = probes.weightsRows({ root: folder() });
    expect(rows.map((r) => r.name)).toEqual([
      "FRIDAY Brain weights",
      "FRIDAY Memory weights",
      "FRIDAY Voice weights",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        ok: true,
        info: true,
        intentional: true,
        required: false,
        found: "not downloaded: optional",
        want: "optional, not downloaded by setup; FRIDAY > Install Manager / Models adds them",
      });
      expect(row.fix).not.toMatch(/npm run setup/);
    }
    const out = probes.classifyChecks(rows);
    expect([out.blockers, out.notices, out.warned]).toEqual([[], [], []]);
    expect(probes.environmentCounts(rows)).toMatchObject({ ready: 0, skipped: 3, open: 0 });
    expect(probes.environmentExitCode(rows, { strict: true, noticesFail: true })).toBe(0);
  });

  it("files with the pinned size are PASS (size always, no hash without the switch)", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "hello", voice: "hello" });
    for (const row of probes.weightsRows({ root: dir }) as Row[]) {
      expect(row).toMatchObject({ ok: true, required: false });
      expect(row.skipped).toBeUndefined();
      expect(row.found).toMatch(/size matches/);
      expect(row.found).not.toMatch(/sha256 match/);
    }
  });

  it("a wrong size is INFO (never a notice) that names the file and the Install Manager", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "hello!!", voice: "hello" });
    const [brain, memory, voice] = probes.weightsRows({ root: dir }) as Row[];
    expect(brain!.ok).toBe(true);
    expect(voice!.ok).toBe(true);
    expect(memory).toMatchObject({ ok: true, info: true, intentional: true, required: false });
    expect(memory!.found).toMatch(/wrong size/);
    expect(memory!.found).toMatch(/memory\.bin/);
    expect(memory!.found).toMatch(/Install Manager/);
    expect(probes.classifyChecks(rows3(memory!)).notices).toEqual([]);
  });

  it("the SHA-256 is read only with verify, and a different content is INFO with the detail", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "HELLO", voice: "hello" });
    const quick = probes.weightsRows({ root: dir }) as Row[];
    expect(quick.every((r) => r.ok && !r.info)).toBe(true);
    const full = probes.weightsRows({ root: dir, verify: true }) as Row[];
    expect(full.every((r) => r.ok)).toBe(true);
    expect(full.map((r) => Boolean(r.info))).toEqual([false, true, false]);
    expect(full[0]!.found).toMatch(/size and sha256 match/);
    expect(full[1]!.found).toMatch(/sha256 does not match/);
    expect(full[1]!.required).toBe(false);
  });

  it("a missing file or a missing role is INFO for every role, voice included, never a notice", () => {
    const dir = folder();
    write(
      dir,
      { brain: "", memory: "", voice: "" },
      { brain: "missing", memory: "missing", voice: "missing" },
    );
    for (const row of probes.weightsRows({ root: dir }) as Row[])
      expect(row).toMatchObject({ ok: true, info: true, required: false });
    const ready = folder();
    write(ready, { brain: "", memory: "hello", voice: "hello" });
    const rows = probes.weightsRows({ root: ready }) as Row[];
    expect(rows[0]).toMatchObject({ ok: true, info: true, required: false });
    expect(rows[0]!.found).toMatch(/missing/);
  });

  it("a partial role is INFO with the file named; a broken record reads as not downloaded", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "hello", voice: "" }, { voice: "partial" });
    const rows = probes.weightsRows({ root: dir }) as Row[];
    expect(rows[2]).toMatchObject({ ok: true, info: true, required: false });
    expect(rows[2]!.found).toMatch(/voice\.bin: missing/);
    writeFileSync(path.join(dir, "models", "friday-weights.json"), "{not json");
    for (const row of probes.weightsRows({ root: dir }) as Row[])
      expect(row).toMatchObject({ ok: true, info: true, found: "not downloaded: optional" });
  });

  it("every row carries the id the assembler records, so one pass clears what the other recorded", () => {
    const rows = probes.weightsRows({ root: folder() }) as Row[];
    expect(rows.map((r) => r.noticeId)).toEqual([
      "weights-brain",
      "weights-memory",
      "weights-voice",
    ]);
    for (const row of rows) {
      expect(row.noticeKind).toBe("model");
      expect(row.group).toBe("weights");
    }
  });
});

describe("the environment check shows them", () => {
  const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
  it("adds the rows from the probe, with the verify switch, and labels an informational row INFO", () => {
    expect(src).toContain("probes.weightsRows(");
    expect(src).toContain("--verify-weights");
    expect(src).toMatch(/c\.info\s*\?\s*"INFO"/);
  });
});

describe("the weights rows are placed for the fix engine", () => {
  it("each row is in the weights phase with a stable id and never asks for a repair of its own", () => {
    const rows = probes.weightsRows({ root: "/nonexistent-friday-root", verify: false }) as Row[];
    expect(rows).toHaveLength(3);
    const ids = new Set<string>();
    for (const row of rows) {
      const out = probes.envRow(row);
      expect(out.phase).toBe("weights");
      expect(out.id).toMatch(/^weights-/);
      ids.add(out.id);
      // INFO: left out, so the engine never treats it as broken
      expect(out.ok === true || out.skipped !== null || out.intentional === true).toBe(true);
    }
    expect(ids.size).toBe(3);
  });
});

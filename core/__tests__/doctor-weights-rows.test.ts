/**
 * The three Doctor rows of the assembled FRIDAY weights (FRIDAY Brain, FRIDAY Memory, FRIDAY Voice): they read the record
 * <ROOT>/models/friday-weights.json (written by scripts/assemble-weights.cjs) and are PASS, NOTICE or SKIPPED, never a
 * failure. The size of every file is always checked; the SHA-256 only with --verify-weights (FRIDAY_DOCTOR_VERIFY=1).
 * A real temp folder, no network, no real weights.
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

describe("the three weights rows", () => {
  it("no record yet: three SKIPPED rows that say 'not assembled yet', never a failure", () => {
    const rows: Row[] = probes.weightsRows({ root: folder() });
    expect(rows.map((r) => r.name)).toEqual([
      "FRIDAY Brain weights",
      "FRIDAY Memory weights",
      "FRIDAY Voice weights",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ ok: true, skipped: true, required: false });
      expect(row.found).toMatch(/not assembled yet/);
    }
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

  it("a wrong size is a NOTICE (required, not a blocker) that names the file and the repair", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "hello!!", voice: "hello" });
    const [brain, memory, voice] = probes.weightsRows({ root: dir }) as Row[];
    expect(brain!.ok).toBe(true);
    expect(voice!.ok).toBe(true);
    expect(memory).toMatchObject({ ok: false, required: true });
    expect(memory!.found).toMatch(/wrong size/);
    expect(memory!.found).toMatch(/memory\.bin/);
    expect((memory as unknown as { blocker?: boolean }).blocker).toBeUndefined();
    expect((memory as unknown as { fix: string }).fix).toBe("npm run setup");
  });

  it("the SHA-256 is read only with verify, and a different content is a NOTICE", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "HELLO", voice: "hello" });
    const quick = probes.weightsRows({ root: dir }) as Row[];
    expect(quick.every((r) => r.ok)).toBe(true);
    const full = probes.weightsRows({ root: dir, verify: true }) as Row[];
    expect(full.map((r) => r.ok)).toEqual([true, false, true]);
    expect(full[0]!.found).toMatch(/size and sha256 match/);
    expect(full[1]!.found).toMatch(/sha256 does not match/);
  });

  it("a missing file of a ready role is a NOTICE; a missing role is SKIPPED for brain and memory, NOTICE for voice", () => {
    const dir = folder();
    write(
      dir,
      { brain: "", memory: "", voice: "" },
      { brain: "missing", memory: "missing", voice: "missing" },
    );
    const [brain, memory, voice] = probes.weightsRows({ root: dir }) as Row[];
    expect(brain).toMatchObject({ ok: true, skipped: true });
    expect(memory).toMatchObject({ ok: true, skipped: true });
    expect(voice).toMatchObject({ ok: false, required: true });
    const ready = folder();
    write(ready, { brain: "", memory: "hello", voice: "hello" });
    const rows = probes.weightsRows({ root: ready }) as Row[];
    expect(rows[0]).toMatchObject({ ok: false, required: true });
    expect(rows[0]!.found).toMatch(/missing/);
  });

  it("a partial role is a NOTICE with the count; a broken record reads as not assembled", () => {
    const dir = folder();
    write(dir, { brain: "hello", memory: "hello", voice: "hello" }, { voice: "partial" });
    const rows = probes.weightsRows({ root: dir }) as Row[];
    expect(rows[2]).toMatchObject({ ok: false, required: true });
    expect(rows[2]!.found).toMatch(/partial/);
    writeFileSync(path.join(dir, "models", "friday-weights.json"), "{not json");
    for (const row of probes.weightsRows({ root: dir }) as Row[]) expect(row.skipped).toBe(true);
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
  it("adds the rows from the probe, with the verify switch, and labels a skipped row SKIPPED", () => {
    expect(src).toContain("probes.weightsRows(");
    expect(src).toContain("--verify-weights");
    expect(src).toMatch(/c\.skipped\s*\?\s*"SKIPPED"/);
  });
});

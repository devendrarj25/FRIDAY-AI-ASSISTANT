import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-setup-output-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the FRIDAY weight packs that are not published yet are one calm line", () => {
  const notes = [
    "source failed (FRIDAY release): not available in the FRIDAY release (HTTP 404)",
    "source failed (FRIDAY release, mirror): not available in the FRIDAY release (HTTP 404)",
  ];
  it("eleven 404 statuses say it once; every other status still goes through", () => {
    const said: string[] = [];
    const swallow = prefetch.unpublishedReleaseNote((line: string) => said.push(line));
    for (let i = 0; i < 11; i += 1) expect(swallow(notes[i % 2]!)).toBe(true);
    expect(said).toEqual([
      "[FRIDAY] INFO     FRIDAY weight packs are not published yet; using the pinned upstream sources (same SHA-256)",
    ]);
    expect(swallow("source failed (Hugging Face): HTTP 503")).toBe(false);
    expect(swallow("source failed (FRIDAY release): checksum mismatch")).toBe(false);
    expect(
      swallow("the Hugging Face client did not finish (x); using FRIDAY's own downloader"),
    ).toBe(false);
    expect(said).toHaveLength(1);
  });

  it("a run whose first source answers 404 prints the one line, not one per item", async () => {
    const dir = temp();
    const lines: string[] = [];
    await prefetch.prefetch(dir, {
      env: {
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        CI: "",
        GITHUB_ACTIONS: "",
      },
      platform: "linux",
      log: (line: string) => lines.push(line),
      board: null,
      totalGb: 16,
      download: async (_job: unknown, progress: (e: { status: string }) => void) => {
        progress({ status: notes[0]! });
        return { ok: true, bytes: 1 };
      },
    });
    const text = lines.join("\n");
    expect(text.match(/weight packs are not published yet/g)).toHaveLength(1);
    expect(text).not.toMatch(/HTTP 404/);
  });
});

describe("a row of the board is finished in one place, with what it needs to look right", () => {
  const seen: Record<string, unknown>[] = [];
  const board = { finish: (_id: string, outcome: Record<string, unknown>) => seen.push(outcome) };
  it("passes present, skipped, sha and seconds as data and keeps ok, note and bytes", () => {
    seen.length = 0;
    prefetch.finishRow(board, "a", { ok: true, present: true, bytes: 5, note: "on disk" });
    prefetch.finishRow(board, "b", { ok: true, skipped: true, note: "a long reason ".repeat(10) });
    prefetch.finishRow(board, "c", { ok: true, bytes: 9, seconds: 12, sha: true, note: "x" });
    expect(seen[0]).toEqual({ ok: true, present: true, bytes: 5, note: "on disk" });
    expect(seen[1]).toMatchObject({ ok: true, skipped: true });
    expect(String(seen[1]!["note"]).length).toBeGreaterThan(80); // the reason is never cut
    expect(seen[2]).toEqual({ ok: true, bytes: 9, seconds: 12, sha: true, note: "x" });
    expect(() => prefetch.finishRow(null, "z", { ok: true })).not.toThrow();
  });

  it("the pool finishes a downloaded row with its seconds and the digest check", async () => {
    const dir = temp();
    const finished: Record<string, Record<string, unknown>> = {};
    await prefetch.prefetch(dir, {
      env: {
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        CI: "",
        GITHUB_ACTIONS: "",
      },
      platform: "linux",
      log: () => undefined,
      totalGb: 16,
      download: async () => ({ ok: true, bytes: 4096 }),
      board: {
        start: () => undefined,
        update: () => undefined,
        say: () => undefined,
        stop: () => undefined,
        finish: (id: string, outcome: Record<string, unknown>) => {
          finished[id] = outcome;
        },
      },
    });
    const done = Object.values(finished).filter((o) => o["bytes"] === 4096);
    expect(done.length).toBeGreaterThan(0);
    for (const o of done) expect(Number(o["seconds"])).toBeGreaterThan(0);
    expect(done.some((o) => o["sha"] === true)).toBe(true);
  });
});

describe("the plan block is not printed again a moment after it was printed", () => {
  const plan = {
    pc: { cpuClass: "mid", avx2: true, ramGb: 16, arch: "x64", diskMedia: "ssd", gpus: [] },
  };
  it("the record of the same PC, minutes old, counts as just printed; an old or other one does not", () => {
    const dir = temp();
    mkdirSync(path.join(dir, "runtime"), { recursive: true });
    const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
    const write = (at: string, fingerprint = setupPlan.planFingerprint(plan)) =>
      writeFileSync(
        path.join(dir, "runtime", "setup-plan.json"),
        JSON.stringify({ schema: 1, at, fingerprint, pc: plan.pc }),
      );
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(prefetch.planJustPrinted(dir, plan, { now })).toBe(false); // no record yet
    write("2026-11-29T11:55:00Z");
    expect(prefetch.planJustPrinted(dir, plan, { now })).toBe(true);
    write("2026-11-29T11:00:00Z");
    expect(prefetch.planJustPrinted(dir, plan, { now })).toBe(false);
    write("2026-11-29T11:55:00Z", "another-pc");
    expect(prefetch.planJustPrinted(dir, plan, { now })).toBe(false);
  });

  it("FRIDAY_QUIET_PLAN=1 prints no block at all and still downloads", async () => {
    const dir = temp();
    const lines: string[] = [];
    await prefetch.prefetch(dir, {
      env: {
        FRIDAY_PREFETCH: "1",
        FRIDAY_QUIET_PLAN: "1",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_MODEL_FRESHNESS: "0",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        CI: "",
        GITHUB_ACTIONS: "",
      },
      platform: "linux",
      log: (line: string) => lines.push(line),
      board: null,
      totalGb: 16,
      probe: { totalRamGb: 16, freeRamGb: 8, cpuThreads: 8, gpu: { name: "", vramGb: 0 } },
      facts: {
        ramGb: 16,
        ramFreeGb: 8,
        gpus: [],
        cpu: { avx2: true },
        network: { online: true },
        cuda: {},
      },
      download: async () => ({ ok: true, bytes: 1 }),
    });
    expect(lines.join("\n")).not.toContain("this PC:");
    expect(lines.some((l) => /fetching |verified on disk|ok +smart-turn/.test(l))).toBe(true);
  });
});

describe("the Ollama steps say how big, how long and that it was verified", () => {
  it("a pull names its size, time and speed; an update names the installer size, time and digest", async () => {
    const lines: string[] = [];
    const mb = 1024 ** 2;
    await prefetch.ensureOllama("C:/friday", null, {
      log: (l: string) => lines.push(l),
      deps: {
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        ollamaExe: "C:/nowhere/ollama.exe",
        exists: () => true,
        startOllama: () => undefined,
        skipAnswerCheck: true,
        pull: async (_tag: string, o: { onEvent: (e: unknown) => void }) => {
          o.onEvent({ progress: 50, bytesDone: 100 * mb, bytesTotal: 200 * mb });
          o.onEvent({ progress: 100, bytesDone: 200 * mb, bytesTotal: 200 * mb });
          return { ok: true };
        },
      },
    });
    expect(lines.join("\n")).toMatch(
      /ok +\S+ pulled: 209\.7 MB in \d+s, [\d.]+ MB\/s average, every layer verified by Ollama/,
    );
  });
});

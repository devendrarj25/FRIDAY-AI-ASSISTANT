/**
 * `--result setup` is called by the setup script WITHOUT --root. The closing must still find this run's network counter
 * (<root>/runtime/run-bytes.json) at the workspace root, and the details block ("Download vs plan") must read the same bytes
 * as the closing line ("Downloaded this run"). The stages' disk growth (whole venvs, site-packages) is only the fallback when
 * this run has no counter record. Temp folders only; nothing reads this PC's FRIDAY root or the network.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const notices = require_("../../scripts/setup-notices.cjs");
const stamp = require_("../../scripts/verified-stamp.cjs");
const table = require_("../../scripts/console-table.cjs");
const runBytes = require_("../../electron/run-bytes.cjs");

const NOW = Date.parse("2026-03-04T10:00:00.000Z");
const SINCE = new Date(NOW - 30 * 60000).toISOString();
const DISK_GROWTH = 11_600_000_000;
const NETWORK = 250_000_000;
const PLAN = 1_200_000_000;

const dirs: string[] = [];
let saved: string | undefined;
beforeEach(() => {
  saved = process.env["FRIDAY_WORKSPACE_ROOT"];
});
afterEach(() => {
  if (saved === undefined) delete process.env["FRIDAY_WORKSPACE_ROOT"];
  else process.env["FRIDAY_WORKSPACE_ROOT"] = saved;
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

/** A FRIDAY root whose stages counted 11.6 GB of disk growth while the engines fetched 250 MB for run `run-1`. */
function seeded(counter: { runId: string; total: number } | null) {
  const root = mkdtempSync(path.join(tmpdir(), "friday-net-bytes-"));
  dirs.push(root);
  mkdirSync(path.join(root, "runtime"), { recursive: true });
  stamp.tally(
    "voice-training",
    { installed: 3, kept: 0, skipped: 0, bytes: DISK_GROWTH },
    { root, now: NOW - 5 * 60000, startedAt: SINCE },
  );
  if (counter) {
    writeFileSync(
      path.join(root, "runtime", "run-bytes.json"),
      JSON.stringify({ ...counter, engines: {}, samples: [] }),
    );
  }
  return root;
}

const lineOf = (lines: string[], start: string) => lines.find((l) => l.startsWith(start)) || "";

describe("the closing reads the run's network counter when setup passes no --root", () => {
  it("finds run-bytes.json at the workspace root and prints it, not the stages' disk growth", () => {
    const root = seeded({ runId: "run-1", total: NETWORK });
    process.env["FRIDAY_WORKSPACE_ROOT"] = root;
    const env = { FRIDAY_RUN_ID: "run-1", FRIDAY_PLAN_BYTES: String(PLAN), FRIDAY_COLUMNS: "100" };
    const lines = notices.resultLines({ since: SINCE, env, now: NOW }) as string[];
    expect(lineOf(lines, "Downloaded this run ")).toBe(
      `Downloaded this run ${table.formatBytes(NETWORK)} (plan ${table.formatBytes(PLAN)})`,
    );
    expect(lines.join("\n")).not.toContain(table.formatBytes(DISK_GROWTH));
  });

  it("reads the counter at FRIDAY_ROOT (where the engines wrote it) when the resolved root has none", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "friday-net-bytes-empty-"));
    dirs.push(empty);
    const engines = seeded({ runId: "run-1", total: NETWORK });
    const lines = notices.resultLines({
      root: empty,
      since: SINCE,
      env: { FRIDAY_RUN_ID: "run-1", FRIDAY_ROOT: engines, FRIDAY_COLUMNS: "100" },
      now: NOW,
    }) as string[];
    expect(lineOf(lines, "Downloaded this run ")).toBe(
      `Downloaded this run ${table.formatBytes(NETWORK)}`,
    );
  });

  it("the details block and the closing line read the same measured bytes", () => {
    const root = seeded({ runId: "run-1", total: NETWORK });
    process.env["FRIDAY_WORKSPACE_ROOT"] = root;
    const env = { FRIDAY_RUN_ID: "run-1", FRIDAY_PLAN_BYTES: String(PLAN), FRIDAY_COLUMNS: "100" };
    const lines = notices.resultLines({ since: SINCE, env, now: NOW, details: true }) as string[];
    // A long line wraps under itself; joined back to one sentence for the check.
    const text = lines.join("\n").replace(/\n {2}/g, " ");
    expect(lineOf(lines, "Downloaded this run ")).toContain(table.formatBytes(NETWORK));
    // With the counter, the plan is 950 MB more than this run fetched; the disk growth would have said "more than the plan".
    expect(text).toContain(
      `Download vs plan ${table.formatBytes(PLAN - NETWORK)} of the plan was already on this PC or waits for later`,
    );
    expect(text).not.toMatch(/more than the plan/);
  });

  it("falls back to the stages' counts only when this run has no counter record", () => {
    const root = seeded({ runId: "an-older-run", total: NETWORK });
    process.env["FRIDAY_WORKSPACE_ROOT"] = root;
    const lines = notices.resultLines({
      since: SINCE,
      env: { FRIDAY_RUN_ID: "run-1", FRIDAY_COLUMNS: "100" },
      now: NOW,
    }) as string[];
    expect(lineOf(lines, "Downloaded this run ")).toBe(
      `Downloaded this run ${table.formatBytes(DISK_GROWTH)}`,
    );
  });

  it("a run whose engines fetched files and whose uv install fetched wheels reports both in one number", () => {
    const root = seeded(null);
    process.env["FRIDAY_WORKSPACE_ROOT"] = root;
    const runId = "run-uv-1";
    const env = { FRIDAY_RUN_ID: runId, FRIDAY_PLAN_BYTES: String(PLAN), FRIDAY_COLUMNS: "100" };
    // the download engines (model-download, fetch-file) count what they fetch
    runBytes.add("fetch-file", NETWORK, { root, runId });
    // a uv install unpacks two new wheels into its cache; the venv it installs into is never measured
    const cache = path.join(root, "cache", "uv");
    mkdirSync(path.join(cache, "archive-v0"), { recursive: true });
    const watch = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root,
      env: { FRIDAY_RUN_ID: runId },
    });
    for (const [id, size] of [
      ["a1", 3_000_000],
      ["b2", 5_000_000],
    ] as const) {
      mkdirSync(path.join(cache, "archive-v0", id, "pkg"), { recursive: true });
      writeFileSync(path.join(cache, "archive-v0", id, "pkg", "lib.bin"), Buffer.alloc(size));
    }
    const venv = path.join(root, "runtime", ".venv", "lib", "site-packages");
    mkdirSync(venv, { recursive: true });
    writeFileSync(path.join(venv, "copy.bin"), Buffer.alloc(9_000_000));
    expect(watch.finish()).toBe(8_000_000);
    runBytes.flush();
    const lines = notices.resultLines({ since: SINCE, env, now: NOW }) as string[];
    expect(lineOf(lines, "Downloaded this run ")).toBe(
      `Downloaded this run ${table.formatBytes(NETWORK + 8_000_000)} (plan ${table.formatBytes(PLAN)})`,
    );
    expect(runBytes.read({ root, runId }).engines).toEqual({
      "fetch-file": NETWORK,
      uv: 8_000_000,
    });
  });

  it("closingLines prints a `downloaded` number it is given, and stays pure without a root", () => {
    const tallies = { a: { counts: { bytes: DISK_GROWTH } } };
    const given = notices.closingLines({ tallies, notices: [], env: {}, downloaded: NETWORK });
    expect(given[0]).toBe(`Downloaded this run ${table.formatBytes(NETWORK)}`);
    const none = notices.closingLines({ tallies, notices: [], env: { FRIDAY_RUN_ID: "run-1" } });
    expect(none[0]).toBe(`Downloaded this run ${table.formatBytes(DISK_GROWTH)}`);
  });
});

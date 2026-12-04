/**
 * The closing line of a live step (pip, npm, winget) says what it moved and how fast: `√ pip  DONE in 44s · 311.0 MB · 7.1
 * MB/s`, in colour on a real console and as the same words in a log (scripts/live-console.cjs, scripts/with-activity.cjs).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const ui = require_("../../scripts/live-console.cjs") as {
  summaryLine: (o: Record<string, unknown>) => string;
};
const activity = require_("../../scripts/with-activity.cjs") as {
  withActivityCommand: (
    label: string,
    watch: string[],
    cmd: string,
    args: string[],
    spawnOptions?: Record<string, unknown>,
    timing?: Record<string, unknown>,
  ) => { status: number | null };
};

const MB = 1000 ** 2;
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("summaryLine", () => {
  it("adds the average speed and the hash check when the step has them", () => {
    expect(
      strip(
        ui.summaryLine({ label: "pip", ok: true, ms: 44_000, bytes: 311 * MB, speed: 7.1 * MB }),
      ),
    ).toBe("√ pip  DONE in 44s · 311.0 MB · 7.1 MB/s");
    expect(
      strip(
        ui.summaryLine({
          label: "electron download",
          ok: true,
          ms: 22_000,
          bytes: 110 * MB,
          speed: 5 * MB,
          sha: true,
        }),
      ),
    ).toBe("√ electron download  DONE in 22s · 110.0 MB · 5.0 MB/s · sha256 ok");
  });

  it("keeps the old words when there is no speed, and shows no speed for a step that moved nothing", () => {
    expect(strip(ui.summaryLine({ label: "pip", ok: true, ms: 108_000, bytes: 507 * MB }))).toBe(
      "√ pip  DONE in 1m48s · 507.0 MB",
    );
    expect(strip(ui.summaryLine({ label: "npm ci", ok: true, ms: 5000, bytes: 0, speed: 0 }))).toBe(
      "√ npm ci  DONE in 5s",
    );
    expect(strip(ui.summaryLine({ label: "pip", ok: false, ms: 5000, bytes: 0, code: 1 }))).toBe(
      "× pip  FAILED (exit 1) after 5s",
    );
  });

  it("plain gives the same words without a single colour code", () => {
    const line = ui.summaryLine({
      label: "pip",
      ok: true,
      ms: 44_000,
      bytes: 311 * MB,
      speed: 7.1 * MB,
      plain: true,
    });
    expect(line).toBe("√ pip  DONE in 44s · 311.0 MB · 7.1 MB/s");
    expect(line).not.toContain("\x1b[");
    expect(ui.summaryLine({ label: "x", ok: true, ms: 9000, bytes: 1, speed: 1 })).toContain(
      "\x1b[",
    );
  });
});

describe("with-activity --summary", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("closes a step run without the live line with its size and speed, in plain words", () => {
    const watch = mkdtempSync(path.join(tmpdir(), "friday-summary-"));
    dirs.push(watch);
    const file = path.join(watch, "wheel.whl").replace(/\\/g, "/");
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      written.push(String(text));
      return true;
    }) as never);
    const result = activity.withActivityCommand(
      "pip",
      [watch],
      process.execPath,
      ["-e", `require("fs").writeFileSync(${JSON.stringify(file)}, Buffer.alloc(3 * 1024 * 1024))`],
      {},
      { summary: true, first: 60_000 },
    );
    expect(result.status).toBe(0);
    const line = written
      .join("")
      .split("\n")
      .find((text) => text.startsWith("√ pip"));
    expect(line).toMatch(/^√ pip {2}DONE in \d+s · 3\.1 MB( · \d+\.\d MB\/s)?$/);
    expect(line).not.toContain("\x1b[");
  });

  it("prints nothing extra without the option, and a failed step says so", () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      written.push(String(text));
      return true;
    }) as never);
    activity.withActivityCommand("quiet", [], process.execPath, ["-e", "0"], {}, { first: 60_000 });
    expect(written.join("")).not.toContain("DONE in");
    const failed = activity.withActivityCommand(
      "bad step",
      [],
      process.execPath,
      ["-e", "process.exit(3)"],
      {},
      { summary: true, first: 60_000 },
    );
    expect(failed.status).toBe(3);
    expect(written.join("")).toContain("× bad step  FAILED (exit 3) after");
  });
});

/**
 * scripts/ensure-electron.cjs closes the Electron zip and the installer tools with the one finished row of every
 * download (size, time, speed, `sha256 ok` only when it was really checked). Temp folders and a fake toolset only: no
 * network, no date, no Windows.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Row = Record<string, unknown>;
const ensure = require_("../../scripts/ensure-electron.cjs") as {
  archiveName: (version: string) => string;
  cachedArchive: (
    version: string,
    env?: Record<string, string>,
  ) => { file: string; bytes: number; finishedAt: number } | null;
  reportCachedArchive: (
    version: string,
    startedAt: number,
    deps: {
      env: Record<string, string>;
      pinned: string | null;
      unpacked?: number;
      print: (row: Row) => void;
    },
  ) => void;
  archiveBytesSince: (dir: string, since: number) => number;
  ensureInstallerTools: (o: Record<string, unknown>) => Promise<boolean>;
};
const board = require_("../../scripts/download-board.cjs") as {
  renderRow: (row: Row) => string;
};

const MB = 1000 ** 2;
const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-electron-report-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

/** A fake Electron cache: <cache>/<hash>/<archive name> holding `bytes`. */
function cacheWith(version: string, body: Buffer, at: number) {
  const cache = temp();
  const folder = path.join(cache, "a1b2c3");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, ensure.archiveName(version));
  writeFileSync(file, body);
  utimesSync(file, at / 1000, at / 1000);
  return { cache, file };
}

describe("the Electron zip's closing row", () => {
  const body = Buffer.alloc(3 * MB, 5);
  const sha = createHash("sha256").update(body).digest("hex");

  it("finds the zip Electron's own installer left in its cache", () => {
    const { cache, file } = cacheWith("43.0.0", body, 1_700_000_000_000);
    expect(ensure.cachedArchive("43.0.0", { ELECTRON_CACHE: cache })).toMatchObject({
      file,
      bytes: body.length,
    });
    expect(ensure.cachedArchive("43.0.1", { ELECTRON_CACHE: cache })).toBeNull();
  });

  it("a zip fetched by this run shows its size, time and speed, and sha256 ok only when it equals the pin", () => {
    const began = 1_700_000_000_000;
    const { cache } = cacheWith("43.0.0", body, began + 3000);
    const rows: Row[] = [];
    ensure.reportCachedArchive("43.0.0", began, {
      env: { ELECTRON_CACHE: cache },
      pinned: sha,
      print: (row) => void rows.push(row),
    });
    expect(board.renderRow(rows[0]!)).toContain("DONE  3.0 MB in 3s  1.0 MB/s  sha256 ok");
    ensure.reportCachedArchive("43.0.0", began, {
      env: { ELECTRON_CACHE: cache },
      pinned: "f".repeat(64),
      print: (row) => void rows.push(row),
    });
    ensure.reportCachedArchive("43.0.0", began, {
      env: { ELECTRON_CACHE: cache },
      pinned: null,
      print: (row) => void rows.push(row),
    });
    expect(board.renderRow(rows[1]!)).not.toContain("sha256");
    expect(board.renderRow(rows[2]!)).not.toContain("sha256");
  });

  it("a zip that was already in the cache before this run is ready on disk, with no speed and no time", () => {
    const began = 1_700_000_000_000;
    const { cache } = cacheWith("43.0.0", body, began - 86_400_000);
    const rows: Row[] = [];
    ensure.reportCachedArchive("43.0.0", began, {
      env: { ELECTRON_CACHE: cache },
      pinned: sha,
      print: (row) => void rows.push(row),
    });
    const line = board.renderRow(rows[0]!);
    expect(line).toContain("KEPT  3.0 MB  already on disk");
    expect(line).not.toMatch(/MB\/s| in \d/);
  });

  it("a cached zip that this run only unpacked says unpacked with the unpacked size and no speed", () => {
    const began = 1_700_000_000_000;
    const { cache } = cacheWith("43.0.0", body, began - 86_400_000);
    const rows: Row[] = [];
    ensure.reportCachedArchive("43.0.0", began, {
      env: { ELECTRON_CACHE: cache },
      pinned: sha,
      unpacked: 233_700_000,
      print: (row) => void rows.push(row),
    });
    const line = board.renderRow(rows[0]!);
    expect(line).toContain("unpacked to 233.7 MB");
    expect(line).not.toMatch(/MB\/s| in \d/);
  });
});

describe("the installer tools' closing row", () => {
  it("counts only the archives written since the fetch began", () => {
    const dir = temp();
    mkdirSync(path.join(dir, "nsis"), { recursive: true });
    writeFileSync(path.join(dir, "nsis", "new.7z"), Buffer.alloc(2 * MB));
    writeFileSync(path.join(dir, "nsis", "unpacked.exe"), Buffer.alloc(9 * MB));
    writeFileSync(path.join(dir, "old.zip"), Buffer.alloc(5 * MB));
    utimesSync(path.join(dir, "old.zip"), 1000, 1000);
    expect(ensure.archiveBytesSince(dir, Date.now() - 60_000)).toBe(2 * MB);
  });

  it("prints the row once the pinned archives were fetched, and claims no size or hash when no archive was kept", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      written.push(String(text));
      return true;
    }) as never);
    const run = async (writeArchive: boolean) => {
      const dir = temp();
      const nsis = path.join(dir, "nsis");
      const env: Record<string, string> = {
        ELECTRON_BUILDER_CACHE: path.join(dir, "cache"),
        NO_COLOR: "1",
      };
      const toolset = {
        getMakeNsisPath: async () => {
          mkdirSync(nsis, { recursive: true });
          writeFileSync(path.join(nsis, "makensis.cmd"), "");
          if (writeArchive)
            writeFileSync(path.join(dir, "cache", "nsis-3.0.4.7z"), Buffer.alloc(2 * MB));
          return { path: path.join(nsis, "makensis.cmd") };
        },
        getNsisPluginsPath: async () => {
          mkdirSync(path.join(dir, "plugins"), { recursive: true });
          return path.join(dir, "plugins");
        },
      };
      mkdirSync(path.join(dir, "cache"), { recursive: true });
      written.length = 0;
      const ok = await ensure.ensureInstallerTools({
        env,
        platform: "win32",
        loadToolset: () => toolset,
        waits: [],
      });
      expect(ok).toBe(true);
      return written.join("");
    };
    const fetched = await run(true);
    expect(fetched).toMatch(/nsis tools\s+\[#+\] DONE {2}2\.0 MB in (<1s|\d+s)\b.*sha256 ok/);
    const cached = await run(false);
    expect(cached).toContain("nsis tools");
    expect(cached).toContain("checked by electron-builder");
    expect(cached).not.toMatch(/sha256|MB/);
  });
});

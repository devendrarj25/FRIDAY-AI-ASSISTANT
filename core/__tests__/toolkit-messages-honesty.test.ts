/**
 * Step 3 messages that must not contradict each other, and the winget "nothing newer" road that must still reach the
 * row's own official download. No network, no installs: the toolchain is a stand-in (the Windows path is unverified).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const { prefetchToolkit } = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

type Tool = { id: string; installed: boolean; version: string };

async function run(opts: {
  id: string;
  before: string;
  after: string;
  newest: string;
  result: Record<string, unknown>;
  liveLine?: string;
  feedFailure?: string;
  extra?: Tool[];
  admin?: boolean;
}) {
  const lines: string[] = [];
  let detects = 0;
  await prefetchToolkit("C:\\friday", {
    env: { FRIDAY_PREFETCH: "1" },
    platform: "win32",
    log: (line: string) => lines.push(line),
    progressLine: () => "",
    feedFailure: () => opts.feedFailure || "",
    toolchain: {
      isElevated: async () => opts.admin === true,
      detectTools: async () => {
        detects += 1;
        // The first look plans the update; every later look is the one after the job.
        const version = detects === 1 ? opts.before : opts.after;
        return { tools: [{ id: opts.id, installed: true, version }, ...(opts.extra || [])] };
      },
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => opts.newest,
      runJob: async (_job: unknown, emit?: (event: Record<string, unknown>) => void) => {
        if (opts.liveLine && emit) emit({ id: opts.id, line: opts.liveLine });
        return opts.result;
      },
    },
  });
  return lines.join("\n");
}

describe("SQLite: the closing line agrees with what is installed", () => {
  it("does not say the newest version is not in winget when it is already installed", async () => {
    const text = await run({
      id: "SQLite",
      before: "3.53.5",
      after: "3.55.0",
      newest: "3.55.0",
      result: { ok: true, code: 2316632107, upToDate: true },
    });
    expect(text).not.toContain("not in winget yet");
    expect(text).not.toContain("3.53.5 is the newest version winget offers");
    expect(text).toMatch(/SQLite 3\.55\.0 is (the newest official version|used first)/);
  });

  it("keeps the winget sentence when the installed copy is still older", async () => {
    const text = await run({
      id: "SQLite",
      before: "3.53.5",
      after: "3.53.5",
      newest: "3.55.0",
      result: { ok: true, code: 2316632107, upToDate: true },
    });
    expect(text).toContain(
      "SQLite 3.53.5 is the newest version winget offers; 3.55.0 is not in winget yet",
    );
  });
});

describe("ExifTool: a resolved release with no installer says what happens next", () => {
  it("names the failure and the retry instead of 'no official release feed'", async () => {
    const text = await run({
      id: "ExifTool",
      before: "13.66",
      after: "13.66",
      newest: "13.68",
      feedFailure: "checksums.txt had no entry for the zip",
      result: { ok: true, code: 2316632107, upToDate: true },
    });
    expect(text).toContain("ExifTool 13.66 stays installed; 13.68 is the newest official release");
    expect(text).toContain("checksums.txt had no entry for the zip");
    expect(text).toContain("tries again on the next run");
    expect(text).not.toContain("no official release feed gave an installer");
  });
});

describe("UAC banner names the tools", () => {
  it("lists the tools that may prompt, not a bare count", async () => {
    const lines: string[] = [];
    await prefetchToolkit("C:\\friday", {
      env: { FRIDAY_PREFETCH: "1" },
      platform: "win32",
      log: (line: string) => lines.push(line),
      progressLine: () => "",
      toolchain: {
        isElevated: async () => false,
        detectTools: async () => ({ tools: [] }),
        wingetUpgrades: async () => ({}),
        toolById: (id: string) => ({ id }),
        latestFor: async () => "",
        runJob: async () => ({ ok: true }),
      },
    });
    const banner = lines.find((line) => line.includes("administrator prompt (UAC)")) || "";
    expect(banner).toMatch(/Git\b.* may each show a Windows administrator prompt/);
    expect(banner).not.toMatch(/\d+ of these tools/);
  });

  it("source: the banner joins row ids and never prints 'N of these tools'", () => {
    const source = read("scripts/prefetch-toolkit.cjs");
    expect(source).toContain('prompting.map((row) => row.id).join(", ")');
    expect(source).not.toContain("of these tools may show a Windows administrator prompt");
  });
});

describe("winget answers that must not end an update or hide the cause (source contract, Windows unverified)", () => {
  const source = read("electron/toolchain.cjs");

  it("routes 'nothing newer' to the row's own download when no vendor feed exists", () => {
    expect(source).toMatch(
      /\(last\.outsideWinget \|\| last\.upToDate\) &&\s+vendorSources\.rowSpec\(tool\.id\)\?\.download &&\s+!vendorFeeds\.hasFeed\(tool\.id\)/,
    );
  });

  it("looks for a tool winget calls installed once more before downloading, and says why it falls back", () => {
    expect(source).toContain("looking for it once more");
    expect(source).toMatch(
      /did not install it \(\$\{\s*last && WINGET_BENIGN_CODES\.has\(last\.code\)/,
    );
    expect(source).not.toContain("failed — falling back to the vendor installer at ${direct.url}");
  });
});

describe("one closing line per update, and its cause is the real one", () => {
  it("holds back the toolchain's live 'did not finish' line so the closing line says it once", async () => {
    const text = await run({
      id: "SQLite",
      before: "3.53.5",
      after: "3.53.5",
      newest: "3.55.0",
      liveLine:
        "the newer official installer did not finish (vendor installer (exit 1603)); the installed 3.53.5 stays and works",
      result: {
        ok: true,
        code: 2316632107,
        upToDate: true,
        vendorUpdateFailed: "vendor installer (exit 1603)",
      },
    });
    expect(text.match(/did not finish/g) || []).toHaveLength(1);
    expect(text).toContain("3.53.5 stays installed");
  });

  it("names the resolver's cause instead of 'no official release feed' when it answered with one", async () => {
    const text = await run({
      id: "yt-dlp",
      before: "2026.12.06",
      after: "2026.12.06",
      newest: "2026.12.12",
      result: {
        ok: true,
        code: 2316632107,
        upToDate: true,
        resolverReason: "GitHub answered 503 for the release list",
      },
    });
    expect(text).toContain("GitHub answered 503 for the release list");
    expect(text).not.toContain("no official release feed gave an installer");
  });

  it("keeps the old sentence only when the resolver gave nothing at all", async () => {
    const text = await run({
      id: "yt-dlp",
      before: "2026.12.06",
      after: "2026.12.06",
      newest: "2026.12.12",
      result: { ok: true, code: 2316632107, upToDate: true },
    });
    expect(text).toContain("is not in winget yet and no official release feed gave an installer");
  });
});

describe("prefetch-toolkit refreshes PATH in its script entry", () => {
  it("is in the source of the require.main branch", () => {
    const src = read("scripts/prefetch-toolkit.cjs");
    expect(src.slice(src.indexOf("require.main === module"))).toContain(
      'require("./win-path.cjs").refreshWindowsPath()',
    );
  });
});

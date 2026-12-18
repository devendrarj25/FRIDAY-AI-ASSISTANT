/**
 * The toolkit step reads like the rest of the console and does not fetch what nobody needs: the closing row says where
 * the file really came from, a tty row never invents a time left, a child under the live host writes records instead of
 * frames, a supported tool is not moved by a patch release on a 2.1 GB installer, and the copy that shadows an update is
 * found through winget's package folders and its Links folder. Fixtures only.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const board = require_(path.join(root, "scripts/download-board.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));
const MB = 1_000_000;

type Entry = Record<string, unknown>;

describe("updateDecision keeps a supported tool on a big installer", () => {
  const ollama: Entry = { id: "Ollama", approxBytes: 2_100_000_000, minVersion: "0.5.0" };

  it("a patch release of a supported Ollama-like copy with a 2.1 GB installer is kept, with its size in the notice", () => {
    const got = toolkit.updateDecision(ollama, "0.40.22", "0.40.24", { tier: "fast" });
    expect(got.action).toBe("keep");
    expect(got.reason).toBe("big-installer");
    expect(got.notice).toContain("2.1 GB");
    expect(got.notice).toContain("0.40.24");
  });

  it("a copy below minVersion, a security fix and a new major version are updated", () => {
    expect(toolkit.updateDecision(ollama, "0.4.1", "0.40.24", { tier: "ok" })).toMatchObject({
      action: "update",
      reason: "unsupported",
    });
    expect(
      toolkit.updateDecision({ ...ollama, securityFlag: true }, "0.40.22", "0.40.24", {
        tier: "ok",
      }),
    ).toMatchObject({ action: "update", reason: "security" });
    expect(toolkit.updateDecision(ollama, "0.40.22", "1.0.0", { tier: "ok" })).toMatchObject({
      action: "update",
      reason: "major",
    });
  });

  it("a small tool is updated on a fast or ordinary line and kept on a slow one", () => {
    const small: Entry = { id: "ripgrep", approxBytes: 15 * MB };
    expect(toolkit.updateDecision(small, "15.0.0", "15.1.0", { tier: "fast" }).action).toBe(
      "update",
    );
    expect(toolkit.updateDecision(small, "15.0.0", "15.1.0", {}).action).toBe("update");
    expect(toolkit.updateDecision(small, "15.0.0", "15.1.0", { tier: "slow" })).toMatchObject({
      action: "keep",
      reason: "slow-line",
    });
  });

  it("a crawling line does not carry a gigabyte for a new major, but still takes an unsupported fix", () => {
    expect(toolkit.updateDecision(ollama, "0.40.22", "1.0.0", { tier: "crawl" }).action).toBe(
      "keep",
    );
    expect(toolkit.updateDecision(ollama, "0.4.1", "0.40.24", { tier: "crawl" }).action).toBe(
      "update",
    );
  });

  it("the owner's switch moves it whatever it costs", () => {
    expect(
      toolkit.updateDecision(ollama, "0.40.22", "0.40.24", { tier: "crawl" }, { force: true }),
    ).toMatchObject({ action: "update", reason: "forced" });
  });

  it("an entry that says `always` is updated even when its installer is big", () => {
    expect(
      toolkit.updateDecision({ ...ollama, updatePolicy: "always" }, "0.40.22", "0.40.24", {
        tier: "ok",
      }).action,
    ).toBe("update");
  });

  it("every entry over 150 MB in the manifest names its policy", () => {
    const big = manifest.prefetch.filter((row: Entry) => Number(row["approxBytes"]) > 150 * MB);
    expect(big.length).toBeGreaterThan(0);
    for (const row of big) expect(row.updatePolicy, row.id).toBe("supported-ok");
  });

  it("the plan shows a kept tool as outdated-but-supported, not as a failure", () => {
    const entries = [
      {
        id: "Ollama",
        why: "local models",
        approxBytes: 2_100_000_000,
        minVersion: "0.5.0",
        probe: { cmd: ["ollama.exe"] },
      },
    ];
    const [row] = toolkit.toolkitPlan({
      entries,
      detected: { Ollama: { installed: true, version: "0.40.22" } },
      latest: { Ollama: "0.40.24" },
      line: { tier: "fast" },
      known: () => true,
    });
    expect(row.action).toBe("outdated");
    expect(row.supported).toBe(true);
    expect(String(row.note)).toContain("2.1 GB");
  });
});

describe("a console row never invents a time left", () => {
  it("7.9 KB of 11.3 MB at a speed that rounds to zero shows no `left` and no hour", () => {
    const lines: string[] = [];
    const written: string[] = [];
    let at = 0;
    const print = toolkit.eventPrinter((l: string) => lines.push(l), "gh", undefined, {
      tty: true,
      out: { isTTY: true, write: (t: string) => void written.push(t) },
      now: () => at,
      env: { FRIDAY_COLUMNS: "100", NO_COLOR: "1" },
    });
    print({
      phase: "Downloading",
      percent: 0,
      progress: 0,
      bytesDone: 7_900,
      bytesTotal: 11_300_000,
      speedMbps: 0.0001,
      etaSeconds: 4560,
      source: "winget",
    });
    at = 500;
    print({
      phase: "Downloading",
      percent: 1,
      progress: 1,
      bytesDone: 120_000,
      bytesTotal: 11_300_000,
      speedMbps: 0.0001,
      etaSeconds: 4560,
      source: "winget",
    });
    const text = written.join("");
    expect(text).not.toMatch(/left/);
    expect(text).not.toMatch(/1h16m/);
    expect(text).not.toMatch(/\bETA\b/);
  });
});

describe("the closing row names the road the job result names", () => {
  const events = [
    { line: "Found Git [Git.Git] Version 2.50.0" },
    {
      phase: "Downloading",
      percent: 50,
      bytesDone: 30 * MB,
      bytesTotal: 60 * MB,
      speedMbps: 5,
      source: "winget",
    },
    { line: "Successfully verified installer hash" },
    { line: "winget did not install it; falling back to the vendor installer" },
    { phase: "Verifying", line: "SHA-256 verified", verified: true },
  ];
  const run = () => {
    let at = 0;
    const print = toolkit.eventPrinter(() => undefined, "Git", undefined, {
      tty: false,
      out: { write: () => undefined },
      now: () => at,
      env: {},
    });
    for (const event of events) {
      at += 1000;
      print(event);
    }
    print.end();
    return print.summary();
  };

  it("a winget road that failed and a vendor installer that took over is an `official installer` row, never `winget`", () => {
    const row = toolkit.fetchedRow("Git", run(), { via: "url" });
    expect(row).toContain("official installer");
    expect(row).not.toMatch(/winget/);
  });

  it("the proof of a failed road is not worn by the road that took over", () => {
    const summary = run();
    expect(summary.wingetHash).toBe(false);
    expect(summary.vendorHash).toBe(true);
  });

  it("a job that winget did is a winget row with its hash", () => {
    const summary = {
      bytes: 60 * MB,
      seconds: 12,
      downloadSeconds: 10,
      hash: true,
      wingetHash: true,
      vendorHash: false,
      winget: true,
      version: "2.50.0",
    };
    const row = toolkit.fetchedRow("Git", summary, {});
    expect(row).toContain("winget  hash verified");
    expect(row).not.toContain("official installer");
  });

  it("an alternate manager that did it is named, not called winget", () => {
    const summary = { bytes: 5 * MB, seconds: 3, hash: false, winget: false, version: "" };
    expect(toolkit.fetchedFields("x", summary, { via: "scoop" }).note).toBe("scoop");
  });
});

describe("a child under the live host writes records, not frames", () => {
  it("sends FRIDAYPROG records at most once a second and one FRIDAYDONE with the closing fields", () => {
    const wrote: string[] = [];
    let at = 0;
    const out = { isTTY: false, write: (t: string) => void wrote.push(t) };
    const emitter = board.createProgressEmitter({ stream: out, now: () => at });
    const print = toolkit.eventPrinter(() => undefined, "cmake", undefined, {
      protocol: true,
      emitter,
      out,
      now: () => at,
      env: {},
    });
    for (let i = 1; i <= 40; i += 1) {
      at += 100;
      print({
        phase: "Downloading",
        percent: i,
        progress: i,
        bytesDone: i * MB,
        bytesTotal: 40 * MB,
        speedMbps: 10,
        source: "winget",
      });
    }
    print.finish("cmake  DONE", {
      ok: true,
      bytes: 40 * MB,
      seconds: 4,
      speed: 10,
      sha: true,
      note: "official installer",
    });
    const records = wrote.join("").split("\n").filter(Boolean);
    expect(records.every((r) => r.startsWith("FRIDAYPROG\t") || r.startsWith("FRIDAYDONE\t"))).toBe(
      true,
    );
    expect(records.filter((r) => r.startsWith("FRIDAYPROG\t")).length).toBeLessThanOrEqual(5);
    const done = records.filter((r) => r.startsWith("FRIDAYDONE\t"));
    expect(done).toHaveLength(1);
    expect(board.decodeProgress(done[0])).toMatchObject({ type: "done", id: "cmake" });
    // Nothing a person would see as a cursor frame.
    expect(wrote.join("")).not.toMatch(/\r|\x1b\[/);
  });
});

describe("the copy that shadows an update is found", () => {
  const local = path.join("/users", "me", "AppData", "Local");
  const pkgRoot = path.join(local, "Microsoft", "WinGet", "Packages");

  it("reads the package folder from the tool's own Install Manager id when the entry has no install block", () => {
    const entry = { id: "Pandoc", probe: { cmd: ["pandoc.exe"] } };
    const pkg = path.join(pkgRoot, "JohnMacFarlane.Pandoc_Microsoft.Winget.Source_8wekyb3d8bbwe");
    const readdir = (dir: string) => {
      if (dir === pkgRoot) return [path.basename(pkg), "Other.Tool_x"];
      throw new Error("ENOENT");
    };
    const env = { LOCALAPPDATA: local };
    expect(toolkit.wingetPackageDirs(entry, env, { readdir })).toEqual([]);
    expect(
      toolkit.wingetPackageDirs(entry, env, { readdir, tool: { winget: "JohnMacFarlane.Pandoc" } }),
    ).toEqual([pkg]);
  });

  it("the Links folder is a place a copy can answer from", () => {
    expect(toolkit.wingetLinksDir({ LOCALAPPDATA: local })).toBe(
      path.join(local, "Microsoft", "WinGet", "Links"),
    );
    expect(toolkit.wingetLinksDir({})).toBe("");
  });

  it("names where the PATH winner really lives when it is a link", () => {
    const adb = { probe: { cmd: ["adb.exe"] } };
    const link = path.join("/links", "adb.exe");
    const real = path.join("/pkg", "platform-tools", "adb.exe");
    const deps = {
      env: { PATH: path.join("/links") },
      exists: (exe: string) => exe === link,
      realpath: () => real,
    };
    const note = toolkit.shadowWhere(adb, deps);
    expect(note).toContain(`${link} -> ${real}`);
    const plain = toolkit.shadowWhere(adb, { ...deps, realpath: (f: string) => f });
    expect(plain).not.toContain("->");
  });
});

describe("the closing row of a resumed file is read over the bytes fetched now", () => {
  it("the speed of a file that kept 30 MB is the 10 MB that crossed the network over its seconds", () => {
    const b = new board.DownloadBoard({ tty: false, now: () => 0, log: () => undefined });
    b.start([{ id: "model", approxBytes: 40 * MB }]);
    b.finish("model", { ok: true, bytes: 40 * MB, seconds: 5, kept: 30 * MB, sha: true });
    const text = b.rowText(b.rows.get("model"));
    expect(text).toContain("2.0 MB/s");
    expect(text).toContain("10.0 MB new");
  });
});

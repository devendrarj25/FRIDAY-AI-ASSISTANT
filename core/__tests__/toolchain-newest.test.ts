/**
 * The toolchain's one version check (scripts/toolchain-newest.cjs): the newest stable of every setup item is read from its
 * official source at run time and compared with the installed version by number; reuse is silent, update and install are
 * decided, and the answer is recorded once in the setup ledger. Every source is an injected fixture (no network, no date).
 * The PowerShell and Electron halves are source pins and real file-system runs; the Windows path itself is unverified here.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const newest = require_("../../scripts/toolchain-newest.cjs");
const ledger = require_("../../scripts/setup-ledger.cjs");
const electron = require_("../../scripts/ensure-electron.cjs");
const root = path.resolve(__dirname, "..", "..");
const ps1 = fs.readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "utf8");
const fn = (name: string) => {
  const start = ps1.indexOf(`function ${name}`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const end = ps1.indexOf("\r\nfunction ", start + 10);
  return ps1.slice(start, end < 0 ? undefined : end);
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-newest-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("real version compare", () => {
  it("compares numbers, not text, and reads the .windows.N revision of Git for Windows", () => {
    expect(newest.compareVersions("2.10.0", "2.9.0")).toBe(1);
    expect(newest.compareVersions("26.14.0", "v26.14.0")).toBe(0);
    expect(newest.compareVersions("git version 2.56.1.windows.1", "2.56.1.windows.2")).toBe(-1);
    expect(newest.compareVersions("2.56.1.windows.2", "2.56.1.windows.2")).toBe(0);
    expect(newest.compareVersions("5.5.0.20241111", "5.5.0.20250101")).toBe(-1);
    expect(newest.compareVersions("14.44.35211", "14.44.35211.0")).toBe(0);
    // a pre-release is older than the release of the same numbers
    expect(newest.compareVersions("27.0.0-rc.1", "27.0.0")).toBe(-1);
    expect(newest.parseVersion("git version 2.56.1.windows.2")?.text).toBe("2.56.1.windows.2");
  });

  it("answers null for text without a version instead of a silent equal", () => {
    expect(newest.compareVersions("none", "1.2.3")).toBeNull();
    expect(newest.compareVersions("1.2.3", "")).toBeNull();
  });

  it("decides install, update or reuse, and a copy below its floor is updated whatever the newest says", () => {
    expect(newest.decide({ installed: "", newest: "1.0.0" }).action).toBe("install");
    expect(newest.decide({ installed: "1.0.0", newest: "1.0.1" }).action).toBe("update");
    expect(newest.decide({ installed: "1.0.1", newest: "1.0.1" }).action).toBe("reuse");
    expect(newest.decide({ installed: "1.0.2", newest: "1.0.1" }).action).toBe("reuse");
    const old = newest.decide({ installed: "1.0.0", newest: "", floor: "1.0.5" });
    expect(old).toMatchObject({ action: "update", floorBelow: true });
    // an installed version that is read but a newest that cannot be compared is said, and the copy stays
    const unreadable = newest.decide({ installed: "1.0.0", newest: "latest" });
    expect(unreadable.action).toBe("reuse");
    expect(unreadable.note).toContain("could not be compared");
  });
});

describe("the official sources, read from fixtures", () => {
  const json = (table: Record<string, unknown>) => async (url: string) => {
    if (!(url in table)) throw new Error(`unexpected url ${url}`);
    return table[url];
  };

  it("Node.js: the newest LTS of the line the app is built on, never a newer LTS line", async () => {
    const index = [
      { version: "v28.1.0", lts: "Pearl" },
      { version: "v27.2.0", lts: false },
      { version: "v26.15.1", lts: "Lithium" },
      { version: "v26.14.0", lts: "Lithium" },
    ];
    const found = await newest.resolveNewest(
      "node",
      { line: "26" },
      { json: json({ "https://nodejs.org/dist/index.json": index }) },
    );
    expect(found.version).toBe("26.15.1");
  });

  it("Git for Windows keeps its .windows.N revision; PowerShell, Tesseract and winget read the release tag", async () => {
    const git = await newest.resolveNewest(
      "git",
      {},
      {
        json: json({
          "https://api.github.com/repos/git-for-windows/git/releases/latest": {
            tag_name: "v2.56.1.windows.2",
          },
        }),
      },
    );
    expect(git.version).toBe("2.56.1.windows.2");
    const pwsh = await newest.resolveNewest(
      "powershell",
      {},
      {
        json: json({
          "https://api.github.com/repos/PowerShell/PowerShell/releases/latest": {
            tag_name: "v7.6.10",
          },
        }),
      },
    );
    expect(pwsh.version).toBe("7.6.10");
  });

  it("Tesseract: the asset-checked answer of its resolver row (5.5.3.20260724), not a source-only 5.5.5 tag", async () => {
    const list = [
      { tag_name: "5.5.5", draft: false, prerelease: false, assets: [] },
      {
        tag_name: "5.5.3",
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "tesseract-ocr-w64-setup-5.5.3.20260724.exe",
            state: "uploaded",
            size: 26573224,
            digest: "sha256:bee9e3434bd94fd65387d9be28cd467a41f61b1275383b55b0f59a1331270ae4",
            browser_download_url:
              "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/tesseract-ocr-w64-setup-5.5.3.20260724.exe",
          },
        ],
      },
    ];
    const found = await newest.resolveNewest(
      "tesseract",
      { root: dir },
      {
        json: json({
          "https://api.github.com/repos/tesseract-ocr/tesseract/releases?per_page=30": list,
        }),
      },
    );
    expect(found.version).toBe("5.5.3.20260724");
    expect(found.source).toContain("tesseract-ocr/tesseract");
    const refused = newest.resolveNewest(
      "tesseract",
      { root: dir },
      { resolve: async () => ({ ok: true, version: "5.5.5", sha256: null, integrity: null }) },
    );
    await expect(refused).rejects.toThrow(/no checked installer/);
  });

  it("Electron: the newest stable release of the declared major, never a pre-release or the next major", async () => {
    const doc = {
      versions: {
        "45.6.1": {},
        "45.7.0": {},
        "45.8.0-beta.1": {},
        "46.0.0-alpha.3": {},
        "46.0.0": {},
        "44.9.9": {},
      },
    };
    const found = await newest.resolveNewest(
      "electron",
      { range: "^45.6.1" },
      { json: json({ "https://registry.npmjs.org/electron": doc }) },
    );
    expect(found.version).toBe("45.7.0");
  });

  it("Python: the newest patch of the series python-fit chose; the Visual C++ runtime: the newest manifest folder", async () => {
    const index = {
      versions: [
        { company: "PythonCore", id: "3.14-64", "sort-version": "3.14.2" },
        { company: "PythonCore", id: "3.14-64", "sort-version": "3.14.10" },
        { company: "PythonCore", id: "3.14-32", "sort-version": "3.14.11" },
        { company: "PythonCore", id: "3.15-64", "sort-version": "3.15.0" },
        { company: "PythonCore", id: "3.12-64", "sort-version": "3.12.10" },
      ],
    };
    const py = await newest.resolveNewest(
      "python",
      { series: "3.14" },
      {
        json: json({ "https://www.python.org/ftp/python/index-windows.json": index }),
      },
    );
    // 3.14.10 is newer than 3.14.2 by number (a text compare would pick 3.14.2)
    expect(py.version).toBe("3.14.10");
    const vc = await newest.resolveNewest(
      "vcredist",
      {},
      {
        json: async () => [
          { type: "dir", name: "14.44.35211.0" },
          { type: "dir", name: "14.100.40000.0" },
          { type: "file", name: "readme" },
        ],
      },
    );
    expect(vc.version).toBe("14.100.40000.0");
    const ffmpeg = await newest.resolveNewest("ffmpeg", {}, { text: async () => "8.0.1\n" });
    expect(ffmpeg.version).toBe("8.0.1");
  });
});

describe("the run's one check, recorded in the ledger", () => {
  const opts = (extra = {}) => ({ root: dir, pc: "", ...extra });
  const source = (version: string) => {
    const calls = { n: 0 };
    return {
      calls,
      deps: {
        json: async () => {
          calls.n += 1;
          return { tag_name: `v${version}` };
        },
      },
    };
  };

  it("updates an older Git by its .windows.N revision, and records action, newest, checkedAt, runId and the path", async () => {
    const src = source("2.56.1.windows.2");
    const answer = await newest.check(
      "git",
      opts({
        installed: "git version 2.56.1.windows.1",
        path: path.join(dir, "git.exe"),
        runId: "setup-1",
        now: Date.parse("2026-12-06T10:00:00Z"),
      }),
      src.deps,
    );
    expect(answer).toMatchObject({ action: "update", newest: "2.56.1.windows.2", cached: false });
    const item = ledger.readLedger({ root: dir, pc: "" }).items["tool:Git"];
    expect(item).toMatchObject({
      action: "update",
      newest: "2.56.1.windows.2",
      runId: "setup-1",
      checkedAt: "2026-12-06T10:00:00.000Z",
    });
    expect(ledger.readInventory({ root: dir, pc: "" }).entries["tool:Git"].version).toBe(
      "2.56.1.windows.1",
    );
    // after the update the version that answers is recorded as verified
    newest.confirm("git", opts({ installed: "git version 2.56.1.windows.2" }));
    expect(ledger.readLedger({ root: dir, pc: "" }).items["tool:Git"].state).toBe("verified");
  });

  it("asks the vendor once per run: a second reader of the same run and a later run read the record", async () => {
    const src = source("7.6.10");
    const base = opts({ installed: "7.6.10", now: Date.parse("2026-12-06T10:00:00Z") });
    const first = await newest.check("powershell", { ...base, runId: "setup-1" }, src.deps);
    expect(first).toMatchObject({ action: "reuse", cached: false });
    const second = await newest.check("powershell", { ...base, runId: "setup-1" }, src.deps);
    expect(second).toMatchObject({ action: "reuse", cached: true });
    // a new run inside the cache window, same installed version: no second request
    const later = await newest.check(
      "powershell",
      { ...base, runId: "setup-2", now: Date.parse("2026-12-06T12:00:00Z") },
      src.deps,
    );
    expect(later.cached).toBe(true);
    expect(src.calls.n).toBe(1);
    // a forced run, a changed installed version, or an expired record asks again
    await newest.check("powershell", { ...base, runId: "setup-3", fresh: true }, src.deps);
    await newest.check("powershell", { ...base, runId: "setup-4", installed: "7.6.9" }, src.deps);
    await newest.check(
      "powershell",
      { ...base, runId: "setup-5", now: Date.parse("2026-12-07T10:00:00Z") },
      src.deps,
    );
    expect(src.calls.n).toBe(4);
  });

  it("says when the newest cannot be read (never silently kept) and uses the last recorded newest", async () => {
    const down = {
      json: async () => {
        throw new Error("HTTP 403");
      },
    };
    const none = await newest.check(
      "git",
      opts({ installed: "2.56.1.windows.1", runId: "r1" }),
      down,
    );
    expect(none.action).toBe("reuse");
    expect(none.note).toContain("could not be read (HTTP 403)");
    const src = source("2.57.0.windows.1");
    await newest.check("git", opts({ installed: "2.56.1.windows.1", runId: "r2" }), src.deps);
    const again = await newest.check(
      "git",
      opts({ installed: "2.56.1.windows.1", runId: "r3", fresh: true }),
      down,
    );
    expect(again).toMatchObject({ action: "update", newest: "2.57.0.windows.1", cached: true });
    expect(again.note).toContain("last recorded newest 2.57.0.windows.1");
  });

  it("a missing item is install; an unknown item is reported, not thrown", async () => {
    const src = source("5.5.0.20241111");
    const missing = await newest.check("tesseract", opts({ installed: "", runId: "r" }), src.deps);
    expect(missing.action).toBe("install");
    expect((await newest.check("nope", opts({ installed: "1.0.0" }))).note).toContain("unknown");
  });
});

describe("setup-windows.ps1 decides by the newest release, not by a floor", () => {
  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(/(^|[^\r])\n/.test(ps1)).toBe(false);
  });

  it("reads versions with the .windows.N revision and compares them by number everywhere", () => {
    expect(fn("Get-Version")).toContain("(?:\\.windows\\.\\d+|\\.\\d+)?");
    expect(fn("Test-SupportedVersion")).toContain("Compare-ToolVersion");
    expect(fn("Test-SupportedVersion")).not.toContain("[version]");
    expect(fn("Compare-ToolVersion")).toContain("return $null");
    expect(fn("ConvertTo-ComparableVersion")).toContain("windows");
    // no swallowed [version] casts are left in the update paths
    for (const name of ["Write-VendorLatest", "Write-RunningToolNote"]) {
      expect(fn(name), name).not.toMatch(/\[version\]/);
      expect(fn(name), name).toContain("cannot be compared with");
    }
  });

  it("Ensure-Tool asks the one version check and updates an installed copy that is older than the newest", () => {
    const tool = fn("Ensure-Tool");
    expect(tool).toContain("Get-ToolDecision $Item $found");
    expect(tool).toContain("$decision.action -ne 'update'");
    expect(tool).toContain("is older than the newest $($decision.newest) - updating");
    expect(tool).toContain("Confirm-ToolInstalled");
    // an update counts only when the version that answers is newer than the one it started from
    expect(tool).toContain("Compare-ToolVersion $verified $found");
    // the floor is only "cannot run": the supported branch still updates
    expect(tool.indexOf("Test-SupportedVersion $found $MinimumVersion")).toBeLessThan(
      tool.indexOf("is older than the newest"),
    );
    for (const item of ["'node'", "'npm'", "'python' $pythonTarget", "'git'", "'powershell'"]) {
      expect(ps1, item).toContain(item);
    }
    expect(ps1).toContain("'ffmpeg' @('-version')");
    expect(ps1).toContain("'tesseract' @('--version')");
  });

  it("FFmpeg and Tesseract are measured by their real version and path", () => {
    const required = ps1.slice(
      ps1.indexOf("  function Ensure-RequiredCommand("),
      ps1.indexOf("  Ensure-RequiredCommand 'FFmpeg'"),
    );
    expect(required).toContain(
      "Get-Version $(if ($where) { $where } else { $Command }) $VersionArguments",
    );
    expect(required).toContain("Get-ToolDecision $Item $found $where");
    expect(required).toContain("Compare-ToolVersion $after $found");
  });

  it("Python is measured against the newest allowed series, installing it beside an older one", () => {
    expect(ps1).toContain("$pythonTarget = if ($pythonSeries.Count -gt 0)");
    expect(ps1).toContain('"$($series[0]).$($series[1])" -eq $pythonTarget');
    expect(fn("Get-ToolPath")).toContain("sys.executable");
  });

  it("the Visual C++ runtime is compared with the newest build and no older build is pinned", () => {
    expect(ps1).toContain("Get-ToolDecision 'vcredist' $vcNow $vc $vcFloor");
    expect(ps1).toContain("$vcDecision.action -eq 'update'");
    expect(ps1).not.toContain("download.visualstudio.microsoft.com");
  });

  it("Node.js: winget and the MSI take the same version of the same line", () => {
    const winget = fn("Install-NodeWinget");
    expect(winget).toContain("Get-NodeTargetVersion");
    expect(winget).toContain("Install-WingetPackage 'OpenJS.NodeJS.LTS' $target");
    expect(winget).toContain("outside the Node.js $line line");
    expect(fn("Install-WingetPackage")).toContain("'--version', $Version");
    expect(ps1).toContain("Action = { Install-NodeWinget }");
    expect(fn("Get-NodeTargetVersion")).toContain('StartsWith("v$line.")');
    expect(fn("Install-NodeDirect")).toContain('StartsWith("v$line.")');
  });

  it("Node.js and npm read the decision of step 1 from the ledger and name only an older copy", () => {
    const latest = fn("Show-NodeAndNpmLatest");
    expect(latest).toContain("Get-ToolDecision $row.Item");
    expect(latest).toContain("$decision.action -eq 'update'");
    expect(latest).toContain("Write-ToolDecisionNote $decision");
    expect(fn("Get-ToolDecision")).toContain("'--line', \"$($Versions.nodeLine)\"");
  });

  it("downloads resume a part across attempts and runs, reuse a verified file, and delete the installer after install", () => {
    const receive = fn("Receive-FromSource");
    expect(receive).toContain('$part = "$Target.part"');
    expect(receive).toContain("'-C', '-', '--output', ('\"' + $part + '\"'), ('\"' + $Url + '\"')");
    // a part written by the parallel range pool is dropped before curl -C - could mistake it for a finished file
    expect(receive).toContain('"$Target.part.json"');
    expect(receive).toContain("Move-Item -LiteralPath $part -Destination $Target");
    // the part is not removed when curl fails (only an empty one is)
    expect(receive).toContain("Length -eq 0)) { Remove-Item -LiteralPath $part");
    const official = fn("Invoke-OfficialDownload");
    expect(official).toContain("Get-FileHash -LiteralPath $target -Algorithm SHA256");
    expect(official).toContain("is already downloaded and its SHA-256 matches");
    expect(official).toContain("AddDays(-14)");
    const install = fn("Install-Package");
    expect(install.lastIndexOf("Remove-Item -LiteralPath $File")).toBeGreaterThan(
      install.indexOf("if (-not $accepted)"),
    );
  });

  it("Git and PowerShell are named as checked after the one check, and step 3 reads the ledger too", () => {
    expect(fn("Ensure-Tool")).toContain("Set-ToolChecked $Label $false $true");
    const toolkit = fs.readFileSync(path.join(root, "scripts", "prefetch-toolkit.cjs"), "utf8");
    expect(toolkit).toContain('require("./setup-ledger.cjs").readLedger({ root }).items');
    expect(toolkit).toContain("runs.includes(item.runId)");
  });

  it("winget is read once per run and an older App Installer is named with its source", () => {
    const fresh = fn("Test-WingetFresh");
    expect(fresh).toContain("Get-ToolDecision 'winget'");
    expect(fresh).toContain("Add-FollowUp");
    // winget updates its own package (Microsoft.AppInstaller, id read from microsoft/winget-pkgs) and says what happened.
    expect(fresh).toContain("Update-IfNewer 'winget' @('Microsoft.AppInstaller') 'winget.exe'");
    expect(fresh).toContain("installed and verified (was $installed)");
    expect(fresh).toContain("updating it from here did not change it");
    expect(ps1.indexOf("  Test-WingetFresh\r\n")).toBeGreaterThan(
      ps1.indexOf("Write-Stage 2 'Toolchain'"),
    );
  });
});

describe("Electron: one check, and a binary that is never replaced by nothing", () => {
  it("swaps a staged folder in with a rollback when the new one fails its check", () => {
    const dest = path.join(dir, "dist");
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, "electron.exe"), "old");
    const staged = path.join(dir, "dist.new");
    fs.mkdirSync(staged);
    fs.writeFileSync(path.join(staged, "electron.exe"), "new");
    expect(() => electron.swapDirectory(staged, dest, () => false)).toThrow(/did not pass/);
    expect(fs.readFileSync(path.join(dest, "electron.exe"), "utf8")).toBe("old");
    expect(fs.existsSync(`${dest}.old`)).toBe(false);

    fs.mkdirSync(staged);
    fs.writeFileSync(path.join(staged, "electron.exe"), "new");
    electron.swapDirectory(staged, dest, () => true);
    expect(fs.readFileSync(path.join(dest, "electron.exe"), "utf8")).toBe("new");
    expect(fs.existsSync(`${dest}.old`)).toBe(false);
    expect(fs.existsSync(staged)).toBe(false);
  });

  it("a swap onto a missing destination works and a failed verify leaves none", () => {
    const dest = path.join(dir, "fresh");
    const staged = path.join(dir, "fresh.new");
    fs.mkdirSync(staged);
    fs.writeFileSync(path.join(staged, "a"), "x");
    expect(() =>
      electron.swapDirectory(staged, dest, () => {
        throw new Error("does not run");
      }),
    ).toThrow(/does not run/);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("downloadResolvedRelease no longer deletes the live folder before it extracts", () => {
    const source = fs.readFileSync(path.join(root, "scripts", "ensure-electron.cjs"), "utf8");
    const body = source.slice(source.indexOf("async function downloadResolvedRelease"));
    expect(body).toContain("`${destination}.new`");
    expect(body).toContain("swapDirectory(staged, destination");
    expect(body.indexOf("rmSync(destination")).toBe(-1);
    expect(body.indexOf("extract(archive, { dir: staged })")).toBeGreaterThan(0);
  });

  it("names a newer release of the declared major once, and stays silent when the binary is the newest", async () => {
    const lines: string[] = [];
    const saved = {
      ci: process.env["CI"],
      gh: process.env["GITHUB_ACTIONS"],
      up: process.env["FRIDAY_SETUP_UPDATE"],
    };
    delete process.env["CI"];
    delete process.env["GITHUB_ACTIONS"];
    delete process.env["FRIDAY_SETUP_UPDATE"];
    const log = console.log;
    console.log = (text: string) => lines.push(String(text));
    try {
      const older = await electron.checkNewest("45.6.1", {
        check: async () => ({ action: "update", installed: "45.6.1", newest: "45.7.0", note: "" }),
      });
      expect(older.action).toBe("update");
      const same = await electron.checkNewest("45.7.0", {
        check: async () => ({ action: "reuse", installed: "45.7.0", newest: "45.7.0", note: "" }),
      });
      expect(same.action).toBe("reuse");
    } finally {
      console.log = log;
      for (const [key, value] of [
        ["CI", saved.ci],
        ["GITHUB_ACTIONS", saved.gh],
        ["FRIDAY_SETUP_UPDATE", saved.up],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const named = lines.filter((line) => line.includes("newest"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("v45.7.0");
  });
});

describe("the newest is never a release candidate", () => {
  const API = "https://api.github.com/repos/git-for-windows/git/releases/latest";
  const ATOM = "https://github.com/git-for-windows/git/releases.atom";
  const entry = (tag: string) =>
    `<entry><id>tag:github.com,2008:Repository/1/${tag}</id><link rel="alternate" type="text/html" href="https://github.com/git-for-windows/git/releases/tag/${tag}"/></entry>`;
  const feed = (...tags: string[]) => `<feed>${tags.map(entry).join("")}</feed>`;
  const down = async () => {
    throw Object.assign(new Error("HTTP 503"), { status: 503 });
  };
  const opts = (extra = {}) => ({ root: dir, pc: "", ...extra });

  it("the atom feed lists an rc first: the answer is the stable tag below it", async () => {
    const text = async (url: string) => {
      if (url === ATOM) return feed("v2.98.0-rc1.windows.1", "v2.56.1.windows.2");
      throw new Error(`unexpected ${url}`);
    };
    const found = await newest.resolveNewest("git", {}, { json: down, text });
    expect(found.version).toBe("2.56.1.windows.2");
    for (const word of ["rc", "alpha", "beta", "preview", "nightly"])
      expect(found.version).not.toContain(word);
  });

  it("an installed 2.56.1.windows.2 is reused when the only feed entry is an rc, with a note and no update", async () => {
    const text = async () => feed("v2.98.0-rc1.windows.1");
    const answer = await newest.check(
      "git",
      opts({ installed: "git version 2.56.1.windows.2", runId: "r1" }),
      { json: down, text },
    );
    expect(answer.action).toBe("reuse");
    expect(answer.newest).not.toContain("rc");
    expect(answer.note).toContain("could not be read");
  });

  it("GitHub's own Latest tag replaces the feed answer when it can be read", async () => {
    const text = async () => feed("v2.99.0.windows.1", "v2.56.1.windows.2");
    const asked: string[] = [];
    const found = await newest.resolveNewest(
      "git",
      {},
      {
        json: down,
        text,
        latestTag: async (repo: string) => {
          asked.push(repo);
          return "v2.56.1.windows.2";
        },
      },
    );
    expect(asked).toEqual(["git-for-windows/git"]);
    expect(found.version).toBe("2.56.1.windows.2");
  });

  it("when the Latest read fails the feed's stable tag is kept, and a pre-release tag is never kept", async () => {
    const latestTag = async () => {
      throw new Error("github.com timed out");
    };
    const stable = await newest.resolveNewest(
      "git",
      {},
      { json: down, text: async () => feed("v2.56.1.windows.2"), latestTag },
    );
    expect(stable.version).toBe("2.56.1.windows.2");
    await expect(
      newest.resolveNewest(
        "git",
        {},
        { json: down, text: async () => feed("v2.98.0-rc1.windows.1"), latestTag },
      ),
    ).rejects.toThrow();
  });

  it("a ledger that already holds an rc newest is re-asked and heals", async () => {
    ledger.setItem(
      "tool:Git",
      {
        state: "planned",
        stage: "toolchain",
        kind: "tool",
        version: "2.56.1.windows.2",
        action: "update",
        newest: "2.98.0-rc1.windows.1",
        checkedAt: "2026-12-06T10:00:00.000Z",
        runId: "r1",
      },
      { root: dir, pc: "", now: Date.parse("2026-12-06T10:00:00Z") },
    );
    const answer = await newest.check(
      "git",
      opts({
        installed: "2.56.1.windows.2",
        runId: "r1",
        now: Date.parse("2026-12-06T11:00:00Z"),
      }),
      { json: async (url: string) => (url === API ? { tag_name: "v2.56.1.windows.2" } : down()) },
    );
    expect(answer).toMatchObject({ action: "reuse", newest: "2.56.1.windows.2", cached: false });
    expect(ledger.readLedger({ root: dir, pc: "" }).items["tool:Git"].newest).toBe(
      "2.56.1.windows.2",
    );
  });

  it("the last recorded newest is not used when it is a pre-release", async () => {
    ledger.setItem(
      "tool:Git",
      {
        state: "planned",
        stage: "toolchain",
        kind: "tool",
        version: "2.56.1.windows.2",
        action: "update",
        newest: "2.98.0-rc1.windows.1",
        checkedAt: "2026-12-06T10:00:00.000Z",
        runId: "r0",
      },
      { root: dir, pc: "", now: Date.parse("2026-12-06T10:00:00Z") },
    );
    const answer = await newest.check(
      "git",
      opts({ installed: "2.56.1.windows.2", runId: "r2", fresh: true }),
      { json: down },
    );
    expect(answer.action).toBe("reuse");
    expect(answer.newest).toBe("");
  });

  it("parseVersion flags the dot form of a pre-release, and keeps real build numbers stable", () => {
    for (const bad of [
      "2.98.0.rc2.windows.1",
      "2.98.0.rc1",
      "v2.98.0.beta.1",
      "2.98.0.alpha3",
      "7.2.0.preview.3",
      "2.98.0.nightly",
      "2.98.0.dev1",
      "2.98.0-dev",
      "2.98.0-snapshot",
      "2.98.0-rc1.windows.1",
    ])
      expect(newest.parseVersion(bad)?.pre, bad).toBe(true);
    for (const good of ["7.1.1-39", "5.5.3.20260724", "2.56.1.windows.2", "7.6.10", "14.44.35211"])
      expect(newest.parseVersion(good)?.pre, good).toBe(false);
    expect(
      newest.decide({ installed: "2.56.1.windows.2", newest: "2.98.0.rc2.windows.1" }),
    ).toMatchObject({
      action: "reuse",
    });
    expect(newest.compareVersions("2.98.0.rc1", "2.98.0")).toBe(-1);
  });

  it("a ledger newest in the dot form is healed too", async () => {
    ledger.setItem(
      "tool:Git",
      {
        state: "planned",
        stage: "toolchain",
        kind: "tool",
        version: "2.56.1.windows.2",
        action: "update",
        newest: "2.98.0.rc2.windows.1",
        checkedAt: "2026-12-06T10:00:00.000Z",
        runId: "r1",
      },
      { root: dir, pc: "", now: Date.parse("2026-12-06T10:00:00Z") },
    );
    const answer = await newest.check(
      "git",
      opts({ installed: "2.56.1.windows.2", runId: "r1", now: Date.parse("2026-12-06T11:00:00Z") }),
      { json: async (url: string) => (url === API ? { tag_name: "v2.56.1.windows.2" } : down()) },
    );
    expect(answer).toMatchObject({ action: "reuse", newest: "2.56.1.windows.2", cached: false });
  });

  it("decide never updates to a pre-release newest, and still orders an rc below its release", () => {
    const got = newest.decide({ installed: "2.56.1.windows.2", newest: "2.98.0-rc1.windows.1" });
    expect(got.action).toBe("reuse");
    expect(got.note).toMatch(/pre-release/);
    expect(
      newest.decide({ installed: "2.56.1.windows.2", newest: "2.57.0.windows.1" }).action,
    ).toBe("update");
    expect(newest.compareVersions("2.98.0-rc1.windows.1", "2.98.0")).toBe(-1);
  });
});

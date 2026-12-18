/**
 * The toolchain step of scripts/setup-windows.ps1: only what the build cannot run without stops the setup, every other
 * failure is a yellow NOTICE that is repeated in the closing block (FRIDAY_SETUP_STRICT=1 stops instead); official
 * downloads try the mirrors the manifest lists after the official source; direct downloads show the live row; the Visual
 * C++ runtime has a floor; Python is asked newest wheel-proven series first. Source pins plus a real PowerShell 7 run
 * of the functions where `pwsh` exists (a visible skip elsewhere). Linux evidence only: no Windows, no network.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const ps1 = read("scripts/setup-windows.ps1");
const versions = JSON.parse(read("config/toolchain-versions.json")) as Record<string, unknown>;
const manifest = JSON.parse(read("config/toolchain-manifest.json")) as {
  packs: Array<{ id: string }>;
};
type SourceRow = {
  download?: { urlTemplate?: string; mirrors?: string[] };
  sources?: Array<{ kind: string }>;
};

/** The text of one top-level function (it ends at a `}` in the first column). */
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ??
  ps1.match(new RegExp(`^function ${name}\\b[^\\r\\n]*\\r?$`, "m"))?.[0] ??
  "";

describe("what stops the setup and what is a notice", () => {
  it("keeps Node.js, npm, the dependency install and Electron as stops", () => {
    expect(ps1).toMatch(/Ensure-Tool 'Node\.js' 'node\.exe'/);
    expect(ps1).toMatch(/Ensure-Tool 'npm' 'npm\.cmd'/);
    expect(ps1).toContain("throw 'npm ci failed. See the output above for the failing package.'");
    expect(ps1).toContain(
      "throw 'Electron binary installation failed after every official method.'",
    );
    // Ensure-Tool throws unless the call says -Blocking $false, and Node.js, npm and Python never say it.
    expect(fn("Ensure-Tool")).toContain("[bool]$Blocking = $true");
    expect(fn("Ensure-Tool")).toMatch(/if \(\$Blocking\) \{ throw \$message \}/);
    const node = ps1.slice(
      ps1.indexOf("Ensure-Tool 'Node.js'"),
      ps1.indexOf("$script:NodeRuntimeInstalled = $script:ToolsInstalled"),
    );
    expect(node).not.toContain("$false");
    // Python is a stop too (no -Blocking $false); it carries its item key and the series the newest-release check measures.
    expect(ps1).toMatch(
      /Ensure-Tool 'Python'[^\r\n]*\$pythonMethods\.ToArray\(\) \$pythonIds \$true 'python' \$pythonTarget\r?\n/,
    );
  });

  it("turns Git, PowerShell, FFmpeg, Tesseract, the Visual C++ runtime, the toolkit and the packs into notices", () => {
    expect(ps1).toMatch(/\) @\('Git\.Git'\) \$false 'git'/);
    expect(ps1).toMatch(/\) @\('Microsoft\.PowerShell'\) \$false 'powershell'/);
    const required = fn("Ensure-RequiredCommand");
    expect(required).not.toMatch(/\bthrow\b/);
    expect(ps1).toContain("Stop-OrNotice $failed '' (Get-NoticeId $Label) $Label");
    expect(ps1).toContain('"$Label could not be installed by any official method.');
    expect(ps1).toContain("Write-Notice 'The Visual C++ Redistributable could not be installed");
    expect(ps1).toMatch(/Stop-OrNotice 'The agent toolkit is not complete/);
    expect(ps1).toMatch(/Stop-OrNotice 'The packs for the EXE could not be downloaded\./);
    // The old stops are gone from those three places.
    expect(ps1).not.toMatch(/throw 'The agent toolkit is not complete/);
    expect(ps1).not.toMatch(/throw 'The packs for the EXE could not be downloaded/);
  });

  it("restores the stop with FRIDAY_SETUP_STRICT=1 and still ends SETUP PASS with the notices listed after it", () => {
    expect(ps1).toContain("$script:SetupStrict = (\"$env:FRIDAY_SETUP_STRICT\".Trim() -eq '1')");
    expect(fn("Stop-OrNotice")).toContain("if ($script:SetupStrict) { throw");
    expect(ps1).toMatch(/if \(\$script:SetupStrict\) \{ throw 'The Visual C\+\+ Redistributable/);
    expect(ps1).toContain(
      "Write-Host '[FRIDAY] SETUP PASS - FRIDAY is ready to test, build and run.' -ForegroundColor Green",
    );
    expect(ps1).toMatch(/Start-RunningToolUpgrades\r?\n {2}Write-FollowUps/);
    // The toolchain-only run (build, Doctor) prints its notices too.
    expect(ps1).toMatch(
      /TOOLCHAIN PASS[^\r\n]*\r?\n {4}Write-FollowUps\r?\n {4}\$script:RunEnded = \$true\r?\n {4}return/,
    );
    expect(fn("Write-Notice")).toContain("-ForegroundColor Yellow");
    expect(fn("Write-Notice")).toContain("Add-FollowUp $line");
  });
});

describe("official downloads with mirrors", () => {
  const hosts = new Set([
    "registry.npmmirror.com",
    "mirrors.huaweicloud.com",
    "cdn.jsdelivr.net",
    "hf-mirror.com",
  ]);
  const pack = (id: string) => manifest.packs.find((entry) => entry.id === id);

  it("the resolver source rows list https mirrors on the verified hosts for Node.js and Python, and the manifest pins nothing", () => {
    const rows = JSON.parse(read("config/tool-sources/runtimes-databases.json")) as {
      rows?: Record<string, SourceRow>;
    } & Record<string, unknown>;
    const table = (rows.rows ?? rows) as Record<string, SourceRow>;
    const verified = new Set(
      (JSON.parse(read("config/download-hosts.json")) as { hosts: string[] }).hosts,
    );
    for (const id of ["node-win", "python-embed"]) {
      const entry = manifest.packs.find((p) => p.id === id) as
        { sourceRow: string; mirrors?: unknown; url?: unknown; sha256?: unknown } | undefined;
      expect(entry, id).toBeTruthy();
      // The manifest names the source row only: no address, mirror or digest is written down.
      expect(entry).not.toHaveProperty("mirrors");
      expect(entry).not.toHaveProperty("url");
      expect(entry).not.toHaveProperty("sha256");
      const download = table[entry!.sourceRow]?.download;
      const mirrors = download?.mirrors ?? [];
      expect(mirrors.length, id).toBeGreaterThan(0);
      const file = path.posix.basename(new URL(download!.urlTemplate!).pathname);
      for (const url of mirrors) {
        const parsed = new URL(url);
        expect(parsed.protocol, url).toBe("https:");
        expect(verified.has(parsed.hostname), url).toBe(true);
        // A mirror is the same file of the same version, never another one.
        expect(url, url).toContain("{version}");
        expect(path.posix.basename(parsed.pathname), url).toBe(file);
      }
    }
    // get-pip has no mirror: it is the newest pip wheel of PyPI and its PyPI digest, read at build time.
    const pip = table["FRIDAY pip bootstrap"];
    expect(pip?.download).toBeUndefined();
    expect(pip?.sources?.map((source) => source.kind)).toContain("pypi-json");
    expect(manifest.packs.find((p) => p.id === "get-pip")).not.toHaveProperty("mirrors");
  });

  it("gives Invoke-OfficialDownload a Mirrors list that the file checks still gate", () => {
    expect(ps1).toContain(
      "function Invoke-OfficialDownload([string]$Url, [string]$FileName, [string[]]$Mirrors = @(), [string]$Sha256 = '')",
    );
    expect(fn("Invoke-OfficialDownload")).toContain("second source $hostName for $FileName");
    // Every direct installer is still checked by its caller after the download, whichever source served it.
    expect(fn("Install-NodeDirect")).toMatch(/Get-MirrorUrls 'node-win'/);
    expect(fn("Install-NodeFloor")).toMatch(/Get-MirrorUrls 'node-win'/);
    expect(fn("Install-PythonDirect")).toMatch(/Get-MirrorUrls 'python-embed'/);
    expect(fn("Install-NodeDirect")).toContain("Assert-NodeChecksum $version $file");
    expect(fn("Install-PythonDirect")).toContain("'Python Software Foundation'");
    expect(ps1).not.toMatch(/SkipCertificateCheck|ServerCertificateValidationCallback/);
  });

  it("shows the live row for direct downloads through scripts/fetch-file.cjs, then curl.exe, then Invoke-WebRequest", () => {
    const transports = fn("Receive-FromSource");
    expect(transports.indexOf("Invoke-NodeDownload")).toBeGreaterThan(-1);
    // the parallel range pool comes before the single stream, which comes before Invoke-WebRequest
    expect(transports.indexOf("Invoke-CurlRangeDownload")).toBeLessThan(
      transports.indexOf("Start-Process -FilePath 'curl.exe'"),
    );
    expect(transports.indexOf("Start-Process -FilePath 'curl.exe'")).toBeLessThan(
      transports.indexOf("Invoke-WebRequest -Uri"),
    );
    expect(transports.indexOf("Invoke-NodeDownload")).toBeLessThan(
      transports.indexOf("Invoke-CurlRangeDownload"),
    );
    expect(fn("Invoke-NodeDownload")).toContain("fetch-file.cjs");
    expect(existsSync(path.join(root, "scripts", "fetch-file.cjs"))).toBe(true);
  });
});

describe("setup-windows.ps1 download and strict hardening (source pins)", () => {
  it("lets curl.exe speak https only, also across redirects", () => {
    // every curl call: the single stream, the range probe and each range piece
    const proto = "'--proto', '=https', '--proto-redir', '=https'";
    expect(fn("Receive-FromSource")).toContain(proto);
    const ranges = fn("Invoke-CurlRangeDownload");
    expect(ranges).toContain("--proto '=https' --proto-redir '=https'");
    expect(ranges).toContain(proto);
  });

  it("honours the same three strict switches as scripts/setup-notices.cjs", () => {
    const line = ps1.match(/^\$script:SetupStrict = .*$/m)?.[0] ?? "";
    for (const name of [
      "FRIDAY_SETUP_STRICT",
      "FRIDAY_PREFETCH_STRICT",
      "FRIDAY_PREFETCH_TOOLKIT_STRICT",
    ]) {
      expect(line).toContain(`$env:${name}`);
    }
  });

  it("checks the version of the Node.js list and reads that list from nodejs.org only", () => {
    const direct = fn("Install-NodeDirect");
    expect(direct).toContain("'^v\\d+\\.\\d+\\.\\d+$'");
    expect(direct).toContain("$Versions.nodeMinimum");
    expect(direct).not.toContain("-AtBase");
    expect(direct).toContain("Install-NodeFloor");
    expect(fn("Invoke-OfficialDownload")).toMatch(/\$FileName -match '\[\\\\\/:\]'/);
  });
});

describe("the Visual C++ runtime floor and the Python series", () => {
  it("reads a vcRedistMinimum floor and upgrades a runtime that is older", () => {
    expect(String(versions["vcRedistMinimum"])).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ps1).toContain("$Versions.vcRedistMinimum");
    expect(fn("Get-VcRuntimeVersion")).toContain("FileMajorPart");
    expect(ps1).toContain(
      "Update-IfNewer 'Visual C++ Redistributable' @('Microsoft.VCRedist.2015+.x64')",
    );
    expect(ps1).toContain("is $vcWhy - upgrading it");
    expect(ps1).toContain("below $vcFloor");
    expect(ps1).toContain("older than the newest $($vcDecision.newest)");
    expect(ps1).toContain("1638");
  });

  it("asks winget for the newest allowed Python series first: pythonPrefer up to the python-fit answer, never an alias", () => {
    const series = fn("Get-PythonSeries");
    expect(series).toContain("$Versions.pythonPrefer");
    expect(series).toContain("Get-PythonFitSeries");
    expect(series).toContain("$Versions.pythonFallback");
    expect(series).not.toContain("pythonNever");
    expect(fn("Get-PythonFitSeries")).toContain("python-fit.cjs");
    // a versions file without the two keys keeps the older order: the proven series, then 3.13 and 3.12
    expect(series).toContain("@(\"$($Versions.pythonWheelProven)\", '3.13', '3.12')");
    expect(ps1).toContain("foreach ($series in $pythonSeries) {");
    expect(ps1).toContain("$pythonSeries = @(Get-PythonSeries)");
    expect(ps1).toContain("Install-WingetPackage '$wingetId'");
    expect(String(versions["pythonWheelProven"])).toMatch(/^3\.\d+$/);
    expect(versions["pythonPrefer"]).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(versions["pythonFallback"]).toBe("3.14");
    expect(ps1.indexOf('$wingetId = "Python.Python.$series"')).toBeLessThan(
      ps1.indexOf("official python.org installer download"),
    );
  });

  it("offers a vendor release list when winget is missing, and sends Node.js to its download page", () => {
    expect(fn("Update-IfNewer")).toContain("Write-VendorLatest $Label $Command $VersionArguments");
    expect(fn("Get-VendorLatest")).toContain("Get-GitHubLatestRelease 'git-for-windows/git'");
    expect(fn("Get-VendorLatest")).toContain("Get-GitHubLatestRelease 'PowerShell/PowerShell'");
    // Node.js is never upgraded by winget (that is an uninstall and an install in two runs): its newest release is staged,
    // checked and installed as one Windows Installer upgrade, or named as scripts\\update-node.cmd
    expect(fn("Update-IfNewer")).toContain("'Node.js'");
    expect(ps1).toContain("scripts\\update-node.cmd");
    expect(ps1).not.toMatch(/winget upgrade --id \$wid/);
  });
});

/** PowerShell 7 where this machine has it (PATH, FRIDAY_PWSH, or a FRIDAY_PWSH_PREFIX/<version>/pwsh install). */
function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  const prefix = process.env["FRIDAY_PWSH_PREFIX"];
  if (prefix && existsSync(prefix)) {
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();

describe.skipIf(pwsh === null || process.platform === "win32")(
  "the notice and mirror functions, run for real in PowerShell 7",
  () => {
    const run = (script: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-notices-"));
      try {
        const file = path.join(dir, "run.ps1");
        const names = [
          "Get-LineWidth",
          "Format-Wrapped",
          "Write-Step",
          "Test-LiveConsole",
          "Format-Elapsed",
          "Write-DoneRow",
          "Write-DownloadRow",
          "Add-FollowUp",
          "Invoke-NoticeCli",
          "Record-Notice",
          "Write-Notice",
          "Stop-OrNotice",
          "Write-FollowUps",
          "Get-MirrorUrls",
          "Invoke-OfficialDownload",
          "Write-DownloadDone",
          "Format-Size",
          "Get-NodeIndex",
          "Install-NodeDirect",
          "ConvertTo-SignedExitCode",
          "Get-InstallerExitKind",
          "Set-RestartWanted",
          "Test-Administrator",
          "Write-ElevationNote",
          "Test-ElevationRequired",
          "Test-UacDeclined",
          "Get-UacToolName",
          "Set-UacDeclined",
          "Assert-UacNotDeclined",
          "Start-InstallerProcess",
          "Install-Package",
        ];
        const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
        writeFileSync(
          file,
          `$ErrorActionPreference = 'Stop'\n$Root = '${root}'\n$script:FollowUps = New-Object System.Collections.Generic.List[string]\n$script:SetupStrict = $false\n$Versions = [pscustomobject]@{ nodeMinimum = '22.19.0' }\nfunction Get-DownloadFolder { '${dir}' }\n${body}\n${script}\n`,
        );
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 60_000,
        });
        return `${out.stdout}${out.stderr}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("parses the whole script", () => {
      const probe =
        "$e = $null; $t = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('" +
        path.join(root, "scripts", "setup-windows.ps1") +
        "', [ref]$t, [ref]$e); $e.Count";
      const out = spawnSync(pwsh!, ["-NoProfile", "-Command", probe], { encoding: "utf8" });
      expect(out.stdout.trim()).toBe("0");
    }, 30_000);

    it("prints a yellow-line NOTICE and lists it once at the end, and stops only when strict", () => {
      const out = run(
        "Stop-OrNotice 'Git could not be installed.' 'Finish it later.'\n$script:SetupStrict = $true\ntry { Stop-OrNotice 'FFmpeg could not be installed.' 'Do X.' } catch { 'STRICT: ' + $_.Exception.Message }\nWrite-FollowUps",
      );
      expect(out).toContain("[FRIDAY] NOTICE - Git could not be installed. Finish it later.");
      expect(out).toContain("STRICT: FFmpeg could not be installed. Do X.");
      expect(out).toContain("[FRIDAY]   - Git could not be installed. Finish it later.");
      expect(out).not.toContain("NOTICE - FFmpeg");
    });

    it("builds the mirror URL of another file of the same release from the resolver's source row, on verified hosts only", () => {
      const out = run(
        "(Get-MirrorUrls 'node-win' 'node-v22.99.0-x64.msi' 'v22.99.0') -join '|'\n(Get-MirrorUrls 'node-win' 'index.json' -AtBase) -join '|'\n(Get-MirrorUrls 'python-embed' 'python-3.13.9-amd64.exe' '3.13.9') -join '|'\n'none=' + @(Get-MirrorUrls 'no-such-pack' 'x').Count",
      );
      // the order and the hosts are those of download.mirrors of the row "FRIDAY Node" in config/tool-sources
      expect(out).toContain(
        "https://mirrors.huaweicloud.com/nodejs/v22.99.0/node-v22.99.0-x64.msi|https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/v22.99.0/node-v22.99.0-x64.msi|https://registry.npmmirror.com/-/binary/node/v22.99.0/node-v22.99.0-x64.msi",
      );
      expect(out).toContain(
        "https://mirrors.huaweicloud.com/nodejs/index.json|https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/index.json|https://registry.npmmirror.com/-/binary/node/index.json",
      );
      expect(out).toContain(
        "https://mirrors.huaweicloud.com/python/3.13.9/python-3.13.9-amd64.exe|https://registry.npmmirror.com/-/binary/python/3.13.9/python-3.13.9-amd64.exe",
      );
      expect(out).toContain("none=0");
    });

    it("never reads a mirror from the manifest, and drops a mirror whose host is not in download-hosts.json", () => {
      const body = fn("Get-MirrorUrls");
      expect(body).not.toContain("$pack.mirrors");
      expect(body).toContain("$row.Value.download.mirrors");
      expect(body).toContain("sourceRow");
      expect(body).toContain("config\\tool-sources");
      expect(body).toContain("config\\download-hosts.json");
      const verified = (JSON.parse(read("config/download-hosts.json")) as { hosts: string[] })
        .hosts;
      const out = run("(Get-MirrorUrls 'node-win' 'a.msi' 'v1.0.0') -join '|'");
      const urls = out.split("\n").find((line) => line.startsWith("https://")) ?? "";
      expect(urls.split("|").length).toBeGreaterThan(0);
      for (const url of urls.split("|")) expect(verified).toContain(new URL(url).hostname);
    });

    it("tries the official URL first, names the second source, and throws when every source fails", () => {
      const out = run(
        [
          "$script:Asked = @()",
          "function Receive-FromSource([string]$Url, [string]$FileName, [string]$Target, $Errors) {",
          "  $script:Asked += $Url",
          "  if ($Url -like '*primary*') { $Errors.Add('curl.exe: HTTP 503') | Out-Null; return $null }",
          "  Set-Content -LiteralPath $Target -Value 'x'; return 'fake'",
          "}",
          "$r = Invoke-OfficialDownload 'https://primary.example/a.msi' 'a.msi' @('https://mirror.example/a.msi')",
          "'ASKED ' + ($script:Asked -join ' | ')",
          "function Receive-FromSource([string]$Url, [string]$FileName, [string]$Target, $Errors) { $Errors.Add('bad ' + $Url) | Out-Null; return $null }",
          "try { Invoke-OfficialDownload 'https://p.example/a' 'a' @('https://m.example/a') | Out-Null } catch { 'THREW ' + $_.Exception.Message }",
        ].join("\n"),
      );
      expect(out).toContain("ASKED https://primary.example/a.msi | https://mirror.example/a.msi");
      expect(out).toContain("second source mirror.example for a.msi (the first failed:");
      expect(out).toContain(
        "THREW official download failed for https://p.example/a - bad https://p.example/a; bad https://m.example/a",
      );
    });
    it("refuses a Node.js version list entry that is not vMAJOR.MINOR.PATCH or is below the minimum, before any download", () => {
      const harness = (version: string) =>
        [
          "$script:Downloads = @()",
          "function Invoke-OfficialDownload([string]$Url, [string]$FileName, [string[]]$Mirrors = @()) { $script:Downloads += $Url; throw 'DOWNLOAD ' + $Url }",
          "function Install-NodeFloor { 'FLOOR' }",
          `function Invoke-RestMethod { [pscustomobject]@{ version = '${version}'; lts = 'Jod' } }`,
          "try { Install-NodeDirect } catch { 'THREW ' + $_.Exception.Message }",
          "'DOWNLOADS=' + $script:Downloads.Count",
        ].join("\n");
      for (const bad of ["v1.0.0", "..\\x", "v22.19", "v22.19.0.1", "v99.0.0/../x"]) {
        const out = run(harness(bad));
        expect(out, bad).toContain("THREW the Node.js version list named an unusable release");
        expect(out, bad).toContain("DOWNLOADS=0");
      }
      // A good entry reaches the download (which the stub then refuses).
      expect(run(harness("v26.13.1"))).toContain("DOWNLOADS=1");
    });

    it("installs the pinned minimum when nodejs.org cannot be read, and never asks a mirror for the list", () => {
      const out = run(
        [
          "$script:Asked = @()",
          "function Invoke-OfficialDownload([string]$Url, [string]$FileName, [string[]]$Mirrors = @()) { $script:Asked += ($Url + ' mirrors=' + $Mirrors.Count); throw 'down' }",
          "function Install-NodeFloor { 'FLOOR' }",
          "function Invoke-RestMethod { throw 'offline' }",
          "Install-NodeDirect",
          "'ASKED ' + ($script:Asked -join ' | ')",
        ].join("\n"),
      );
      expect(out).toContain("FLOOR");
      expect(out).toContain("ASKED https://nodejs.org/dist/index.json mirrors=0");
    });

    it("refuses a download file name with a folder, a drive or .. before any transport runs", () => {
      const out = run(
        [
          "function Receive-FromSource([string]$Url, [string]$FileName, [string]$Target, $Errors) { 'TRANSPORT ' + $FileName; Set-Content -LiteralPath $Target -Value 'x'; return 'fake' }",
          "foreach ($name in @('..\\x', 'a/b.msi', 'a\\b.msi', 'C:evil.msi', 'a..b', '')) { try { Invoke-OfficialDownload 'https://x.example/a' $name | Out-Null; 'ALLOWED ' + $name } catch { 'REFUSED ' + $name } }",
          "(Invoke-OfficialDownload 'https://x.example/a' 'node-v26.13.1-x64.msi') -like '*node-v26.13.1-x64.msi'",
        ].join("\n"),
      );
      expect(out).not.toContain("ALLOWED");
      expect(out).not.toContain("TRANSPORT ..");
      expect(out.match(/REFUSED/g)).toHaveLength(6);
      expect(out).toContain("True");
    });

    it("takes exit 1638 (a newer copy is installed) from an MSI or the vc_redist bootstrapper, and fails any other installer on it", () => {
      const out = run(
        [
          // the signature check records the hash of the file it checked: Install-Package runs only those bytes
          "function Assert-InstallerSignature([string]$File, $Publishers, $Verified) { $script:CheckedInstallerHash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash }",
          "function Clear-PendingDownload { }",
          "function Test-Administrator { $true }",
          "function Wait-InstallerProcess { }",
          // the wait for another installation that holds Windows Installer is its own function (tested in node-upgrade.test.ts)
          "function Wait-WindowsInstallerIdle { }",
          "$script:Exit = 1638",
          "function Start-Process { [pscustomobject]@{ ExitCode = $script:Exit } }",
          "$work = Join-Path ([IO.Path]::GetTempPath()) ('friday-installer-' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $work | Out-Null",
          "function New-Installer([string]$Name) { $f = Join-Path $work $Name; Set-Content -LiteralPath $f -Value 'x'; $f }",
          "foreach ($f in @('a.msi', 'vc_redist.x64.exe', 'python-3.13.exe', 'setup.exe')) { try { Install-Package (New-Installer $f) @('/q') | Out-Null; 'OK ' + $f } catch { 'FAIL ' + $f + ' ' + $_.Exception.Message } }",
          "$script:Exit = 3010; try { Install-Package (New-Installer 'x.exe') @('/q') | Out-Null; 'OK3010' } catch { 'FAIL3010' }",
          "$script:Exit = 1641; try { Install-Package (New-Installer 'x.exe') @('/q') | Out-Null; 'OK1641' } catch { 'FAIL1641' }",
          "$script:Exit = 1603; try { Install-Package (New-Installer 'x.exe') @('/q') | Out-Null; 'OK1603' } catch { 'FAIL1603' }",
          "Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue",
        ].join("\n"),
      );
      expect(out).toContain("OK a.msi");
      expect(out).toContain("OK vc_redist.x64.exe");
      expect(out).toContain("FAIL python-3.13.exe");
      expect(out).toContain("FAIL setup.exe");
      expect(out).toContain("OK3010");
      expect(out).toContain("OK1641");
      expect(out).toContain("FAIL1603");
    });
  },
);

describe("every notice setup prints is also recorded for FRIDAY, and cleared when the item is found", () => {
  const cliPath = path.join(root, "scripts", "setup-notices.cjs");

  it("Write-Notice and Stop-OrNotice record through the setup-notices CLI when an id is passed", () => {
    expect(fn("Write-Notice")).toMatch(/\[string\]\$Id = ''/);
    expect(fn("Write-Notice")).toContain("Record-Notice $Id");
    expect(fn("Stop-OrNotice")).toMatch(/\[string\]\$Id = ''/);
    expect(fn("Stop-OrNotice")).toContain("Write-Notice $Text $Finish $Id $Label $Install");
    // The strict switch still throws before anything is recorded.
    expect(fn("Stop-OrNotice")).toMatch(
      /if \(\$script:SetupStrict\) \{ throw .*\}\r?\n\s*Write-Notice/,
    );
  });

  it("calls the CLI only when node.exe is on PATH, swallows every error and keeps $LASTEXITCODE", () => {
    const body = fn("Invoke-NoticeCli");
    expect(body).toContain("Get-Command node.exe");
    expect(body).toContain("setup-notices.cjs");
    expect(body).toContain("& node.exe $cli @CliArgs");
    expect(body).toMatch(/catch \{ \} finally \{ \$global:LASTEXITCODE = \$saved \}/);
    expect(body).not.toMatch(/\bthrow\b/);
    expect(fn("Record-Notice")).toContain("'record', '--id', $Id, '--kind', $kind");
    expect(fn("Clear-Notice")).toContain("'clear', '--id', $Id");
    expect(existsSync(cliPath)).toBe(true);
  });

  it("builds ids in the Doctor scheme <kind>:<id> (doctor-probes noticeIdOf)", () => {
    const idFn = fn("Get-NoticeId");
    for (const id of [
      "tool:FFmpeg",
      "tool:Tesseract OCR",
      "tool:git",
      "tool:powershell",
      "tool:visual-c-2015-2022-redistributable",
      "tool:tesseract-language-pack-hindi-hin",
      "tool:agent-toolkit",
      "pack:doctor-packs-that-ship-inside-the-exe",
      "runtime:low-disk",
    ]) {
      expect(idFn).toContain(`'${id}'`);
    }
  });

  it("passes an id at every notice site and clears it where the tool is found OK", () => {
    // Ensure-Tool and Ensure-RequiredCommand: the failure records, the detected and installed paths clear.
    expect(fn("Ensure-Tool")).toContain("Stop-OrNotice $message '' (Get-NoticeId $Label) $Label");
    // kept, updated in place, installed by a method (an update no method could finish raises its own notice)
    expect(fn("Ensure-Tool").match(/Clear-Notice \(Get-NoticeId \$Label\)/g)).toHaveLength(4);
    // the fourth site: every update method said the copy is already the newest, or the network did not answer (kept, no notice)
    expect(fn("Ensure-Tool")).toContain("is already the newest stable release - kept");
    expect(ps1).toContain("Stop-OrNotice $failed '' (Get-NoticeId $Label) $Label");
    expect(ps1).toContain("$failed = if ($mustImprove) {");
    expect(ps1).toContain(
      '"$Label could not be installed by any official method. Install it manually',
    );
    expect(ps1.match(/Clear-Notice \(Get-NoticeId \$Label\)/g)?.length).toBeGreaterThanOrEqual(6);
    expect(ps1).toContain(
      "(Get-NoticeId 'Visual C++ Redistributable') 'Visual C++ Redistributable'",
    );
    expect(ps1).toContain("Clear-Notice (Get-NoticeId 'Visual C++ Redistributable')");
    expect(ps1).toContain("Record-Notice (Get-NoticeId 'Tesseract Hindi data')");
    expect(ps1).toContain("Clear-Notice (Get-NoticeId 'Tesseract Hindi data')");
    expect(ps1).toContain("(Get-NoticeId 'low disk') 'Low disk space'");
    expect(ps1).toContain("Clear-Notice (Get-NoticeId 'low disk')");
    expect(ps1).toMatch(/\(Get-NoticeId 'agent toolkit'\) 'Agent toolkit' \} else \{ Clear-Notice/);
    expect(ps1).toMatch(
      /\(Get-NoticeId 'packs'\) 'Packs for the EXE' '' 9 \} else \{ Clear-Notice/,
    );
  });

  it("stays 7-bit ASCII with CRLF line ends", () => {
    const raw = readFileSync(path.join(root, "scripts", "setup-windows.ps1"));
    expect([...raw].every((b) => b < 128)).toBe(true);
    expect(raw.toString("latin1").replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

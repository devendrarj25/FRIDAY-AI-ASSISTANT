/**
 * Windows PowerShell 5.1 safety of every committed .ps1 under scripts/ (package.json runs `powershell`, the build runs
 * `powershell -ToolchainOnly`): PowerShell 7 only treats a mid-line `&` as a background job, but 5.1 rejects it
 * (AmpersandNotAllowed) and the WHOLE script fails to parse. So the guards here are pure text (they run everywhere) plus a
 * real PowerShell 7 parse where `pwsh` exists (a visible skip elsewhere). Windows PowerShell 5.1 itself cannot run on
 * Linux: the owner's run of `npm run setup` is the proof for 5.1.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const scriptsDir = path.join(root, "scripts");
const files = readdirSync(scriptsDir)
  .filter((n) => n.endsWith(".ps1"))
  .map((n) => path.join("scripts", n));

/** Source with comments, here-strings and quoted strings blanked out (same length, newlines kept). */
export function stripStringsAndComments(src: string): string {
  const blank = (s: string) => s.replace(/[^\r\n]/g, " ");
  return src
    .replace(/@"[\s\S]*?"@|@'[\s\S]*?'@/g, blank)
    .replace(/<#[\s\S]*?#>/g, blank)
    .replace(/'(?:[^'\r\n]|'')*'/g, blank)
    .replace(/"(?:[^"\r\n`]|`.|"")*"/g, blank)
    .replace(/#[^\r\n]*/g, blank);
}

/**
 * Lines that carry `&` as an operator after other tokens on the same statement. A call operator is only legal at the start
 * of a statement or after `|`, `;`, `(`, `{`, `=`, `,`, `$(`; `2>&1` and `&&` are different tokens and are not flagged here.
 */
export function midLineAmpersands(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const clean = stripStringsAndComments(src).split(/\r?\n/);
  const orig = src.split(/\r?\n/);
  clean.forEach((line, i) => {
    if (/[^\s|;({=,&>]\s*&(?![&\d>])(?=\s|[\w$"'.\\])/.test(line.replace(/\d?>&\d/g, "  "))) {
      out.push({ line: i + 1, text: (orig[i] ?? "").trim() });
    }
  });
  return out;
}

function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  for (const prefix of [process.env["FRIDAY_PWSH_PREFIX"], "/tmp/pwsh-prefix"]) {
    if (!prefix || !existsSync(prefix)) continue;
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();

describe("the guard itself", () => {
  it("flags a call operator after another command on the same line", () => {
    const bad = "Write-Step 'x'    & node.exe scripts\\stage-toolchain.cjs\r\n";
    expect(midLineAmpersands(bad).map((m) => m.line)).toEqual([1]);
  });
  it("accepts the legal forms", () => {
    const ok = [
      "& node.exe a.cjs",
      "  & node.exe a.cjs 2>&1 | Out-Host",
      "if ($x) { & node.exe a.cjs }",
      "$o = & node.exe a.cjs",
      "$o = (& node.exe a.cjs)",
      "foo | & node.exe a.cjs",
      "Write-Host 'a & b'",
      "# a & b",
      'Write-Host "a & b $(1)"',
      "$a = $(& node.exe a.cjs)",
      'cmd /c "a && b"',
    ].join("\r\n");
    expect(midLineAmpersands(ok)).toEqual([]);
  });
});

describe("every script under scripts/*.ps1 is safe for Windows PowerShell 5.1", () => {
  it("finds the scripts", () => {
    expect(files).toContain(path.join("scripts", "setup-windows.ps1"));
  });

  for (const file of files) {
    const src = readFileSync(path.join(root, file), "latin1");

    it(`${file}: no mid-line call operator (AmpersandNotAllowed in 5.1)`, () => {
      expect(midLineAmpersands(src), file).toEqual([]);
    });

    it(`${file}: no PowerShell 7 only syntax`, () => {
      const code = stripStringsAndComments(src);
      const bad: string[] = [];
      const rules: [string, RegExp][] = [
        ["null-conditional ?. / ?[]", /\?\.\w|\?\[/],
        ["null-coalescing ?? / ??=", /\?\?/],
        ["ternary ? :", /\)\s\?\s+\S[^\r\n]*\s:\s/],
        ["pipeline chain && / ||", /&&|\|\|/],
        ["-Parallel", /\s-Parallel\b/],
        ["$PSStyle", /\$PSStyle\b/],
      ];
      code.split(/\r?\n/).forEach((line, i) => {
        for (const [name, re] of rules) {
          if (re.test(line)) bad.push(`${file}:${i + 1} ${name}: ${line.trim()}`);
        }
      });
      expect(bad).toEqual([]);
    });

    it(`${file}: 7-bit ASCII with CRLF line ends`, () => {
      const buf = readFileSync(path.join(root, file));
      expect(buf.some((b) => b > 0x7f)).toBe(false);
      expect(/(^|[^\r])\n/.test(buf.toString("latin1"))).toBe(false);
    });
  }
});

describe.runIf(pwsh !== null && process.platform !== "win32")(
  "PowerShell 7 parses every script and finds no background job",
  () => {
    for (const file of files) {
      it(`${file}: 0 parse errors and no background pipeline`, () => {
        const probe = [
          "$e = $null; $t = $null",
          `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${path.join(root, file)}', [ref]$t, [ref]$e)`,
          "$bg = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.PipelineAst] -and $n.Background }, $true)).Count",
          "Write-Output ($e.Count.ToString() + ' ' + $bg.ToString())",
        ].join("; ");
        const out = spawnSync(pwsh!, ["-NoProfile", "-Command", probe], { encoding: "utf8" });
        expect(out.stdout.trim(), `${file} (parse errors, background pipelines)`).toBe("0 0");
      }, 30_000);
    }
  },
);

const setupText = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "latin1");
const fnOf = (name: string) =>
  setupText.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

describe("a refused download never draws a green success row", () => {
  it("clears the pending row before every delete-and-throw of a rejected file", () => {
    const lines = setupText.split(/\r?\n/);
    const sites: number[] = [];
    lines.forEach((line, i) => {
      if (
        /Remove-Item -LiteralPath \$(?:File|file)\b/.test(line) &&
        /^\s*throw\b/.test(lines[i + 1] ?? "")
      ) {
        sites.push(i + 1);
        const before = `${lines[i - 1] ?? ""}\n${line}`;
        expect(before, `line ${i + 1}`).toContain("Clear-PendingDownload");
      }
    });
    // pin mismatch, signature HashMismatch, no valid signature, Node.js list, published list, GitHub digest, Hindi data
    expect(sites.length).toBeGreaterThanOrEqual(7);
  });

  it("defines Clear-PendingDownload as the one place that drops the pending row", () => {
    expect(fnOf("Clear-PendingDownload")).toContain("$script:PendingDownload = $null");
  });

  const runPending = (name: string, call: string, files: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-pending-"));
    try {
      const data = path.join(dir, "asset.exe");
      writeFileSync(data, "the bytes");
      const script = path.join(dir, "run.ps1");
      writeFileSync(
        script,
        [
          "$ErrorActionPreference = 'Stop'",
          "function Write-Step([string]$Message) { Write-Host ('STEP ' + $Message) }",
          "function Write-DoneRow([string]$Text) { Write-Host ('ROW ' + $Text) }",
          "function Format-Size($b) { '1 B' }; function Format-Elapsed($s) { '1s' }",
          "function Get-InstallerPin([string]$FileName) { return $script:Pin }",
          "function Get-AssetSha256($Asset) { return $script:Digest }",
          ...files.map((f) => fnOf(f).replace(/\r/g, "")),
          "$script:Pin = ''; $script:Digest = ''",
          `${call}`,
        ].join("\n"),
      );
      const r = spawnSync(pwsh!, ["-NoProfile", "-File", script], { encoding: "utf8" });
      return `${r.stdout}${r.stderr}`.replace(data, "<file>");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const pendingSetup =
    "$script:PendingDownload = @{ Name = 'asset.exe'; Bytes = 9.0; Seconds = 1.0; Method = 'curl.exe'; Printed = $false; Checked = $false }";

  describe.runIf(pwsh !== null && process.platform !== "win32")(
    "run for real in PowerShell 7",
    () => {
      const common = ["Write-DownloadRow", "Clear-PendingDownload"];
      it("a GitHub digest mismatch leaves no row to draw", () => {
        const out = runPending(
          "digest",
          `${pendingSetup}; $script:Digest = ('a' * 64); try { Assert-AssetDigest @{ name = 'asset.exe' } $data } catch { Write-Host ('THROW ' + $_.Exception.Message) }; Write-DownloadRow`.replace(
            "$data",
            "(Join-Path (Split-Path -Parent $PSCommandPath) 'asset.exe')",
          ),
          [...common, "Assert-AssetDigest"],
        );
        expect(out).toContain("THROW SHA-256 mismatch");
        expect(out).not.toMatch(/^ROW /m);
      }, 30_000);
      it("a pinned SHA-256 mismatch leaves no row to draw", () => {
        const out = runPending(
          "pin",
          `${pendingSetup}; $script:Pin = ('b' * 64); try { Assert-InstallerSignature (Join-Path (Split-Path -Parent $PSCommandPath) 'asset.exe') } catch { Write-Host ('THROW ' + $_.Exception.Message) }; Write-DownloadRow`,
          [...common, "Assert-InstallerSignature"],
        );
        expect(out).toContain("THROW SHA-256 mismatch");
        expect(out).not.toMatch(/^ROW /m);
      }, 30_000);
      it("an unsigned, unpinned file is refused with no row, and a good pin still draws its row", () => {
        const file = "(Join-Path (Split-Path -Parent $PSCommandPath) 'asset.exe')";
        const refused = runPending(
          "unsigned",
          `${pendingSetup}; try { Assert-InstallerSignature ${file} } catch { Write-Host ('THROW ' + $_.Exception.Message) }; Write-DownloadRow`,
          [...common, "Assert-InstallerSignature"],
        );
        expect(refused).toContain("THROW");
        expect(refused).not.toMatch(/^ROW /m);
        const good = runPending(
          "good",
          `${pendingSetup}; $f = ${file}; $script:Pin = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant(); Assert-InstallerSignature $f; Write-DownloadRow`,
          [...common, "Assert-InstallerSignature"],
        );
        expect(good).toMatch(/^ROW asset.exe/m);
        expect(good).toContain("sha256 ok");
      }, 30_000);
    },
  );
});

describe("only a clean pass is stamped, and a failed stage leaves no fresh stamp", () => {
  it("verified-stamp.cjs clear drops one stamp and keeps the others", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stamp-"));
    try {
      const cli = path.join(root, "scripts", "verified-stamp.cjs");
      const run = (...args: string[]) =>
        spawnSync(process.execPath, [cli, ...args, "--root", dir], { encoding: "utf8" });
      expect(run("record", "toolchain").status).toBe(0);
      expect(run("record", "node-deps").status).toBe(0);
      expect(run("fresh", "toolchain", "60").status).toBe(0);
      expect(run("clear", "toolchain").status).toBe(0);
      expect(run("fresh", "toolchain", "60").status).toBe(1);
      expect(run("fresh", "node-deps", "60").status).toBe(0);
      expect(run("clear", "never-recorded").status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Save-StageStamp clears the stage's older stamp when a notice was raised, and records only a clean pass", () => {
    const body = fnOf("Save-StageStamp");
    const gate = body.match(/if \(\$script:NoticeCount -ne \$NoticesBefore\) \{([^}]*)\}/);
    expect(gate?.[1]).toContain("Clear-StageStamp $Name");
    expect(gate?.[1]).toContain("return");
    expect(fnOf("Clear-StageStamp")).toMatch(/verified-stamp\.cjs/);
    expect(fnOf("Clear-StageStamp")).toContain("$cli clear $Name");
  });

  it("the packs stage is skipped only when every pack file is whole", () => {
    expect(fnOf("Test-StageFresh")).toContain("--cache-complete");
    expect(setupText).toMatch(/Test-StageFresh 'exe-packs' @\('\.cache\\wheelhouse'\) -PacksWhole/);
    // A failed stage-toolchain.cjs clears its own stamp (stage-toolchain-cache.test.ts); a strict-mode stop is a throw, which
    // the catch block clears by stage number (the next test), so the notice line itself stays as it is.
    expect(setupText).toContain(
      "StampOfStage = @{ 1 = 'toolchain'; 2 = 'node-deps'; 8 = 'exe-packs' }",
    );
  });

  it("a throw clears the running stage's stamp, and the failure path prints the one list", () => {
    const tail = setupText.slice(setupText.lastIndexOf("} catch {"));
    expect(tail).toContain("$script:StampOfStage[[int]$script:CurrentStage]");
    expect(tail).toContain("if ($ToolchainOnly) { 'toolchain' }");
    expect(tail.indexOf("Clear-StageStamp $failStamp")).toBeLessThan(tail.indexOf("SETUP FAIL"));
    expect(tail.indexOf("Write-FailureResult")).toBeLessThan(tail.indexOf("SETUP FAIL"));
    expect(fnOf("Write-FailureResult")).toContain("--result setup");
    expect(fnOf("Write-FailureResult")).toContain("$ToolchainOnly");
    expect(fnOf("Write-Stage")).toMatch(/\$script:CurrentStage = \$Number/);
    expect(setupText).toMatch(
      /\$script:StampOfStage = @\{ 1 = 'toolchain'; 2 = 'node-deps'; 8 = 'exe-packs' \}/,
    );
  });

  describe.runIf(pwsh !== null && process.platform !== "win32")(
    "run for real in PowerShell 7 with a fake node.exe",
    () => {
      const runWithFakeNode = (body: string, completeExit: number) => {
        const dir = mkdtempSync(path.join(tmpdir(), "friday-fakenode-"));
        try {
          const bin = path.join(dir, "bin");
          mkdirSync(path.join(dir, "root", ".cache", "wheelhouse"), { recursive: true });
          mkdirSync(bin);
          writeFileSync(path.join(dir, "root", ".cache", "wheelhouse", "a.whl"), "x");
          writeFileSync(path.join(dir, "verified-stamp.cjs"), "");
          writeFileSync(path.join(dir, "setup-notices.cjs"), "");
          writeFileSync(path.join(dir, "stage-toolchain.cjs"), "");
          const fake = path.join(bin, "node.exe");
          writeFileSync(
            fake,
            `#!/bin/sh\ncase "$*" in *cache-complete*) exit ${completeExit};; esac\necho "NODE $*" | sed 's#${dir}/##g' >> '${dir}/calls.log'\nexit 0\n`,
            { mode: 0o755 },
          );
          const script = path.join(dir, "run.ps1");
          writeFileSync(
            script,
            [
              "$ErrorActionPreference = 'Stop'",
              "$ToolchainOnly = $false; $script:NoticeCount = 0; $Root = '" +
                path.join(dir, "root") +
                "'",
              "function Write-Step([string]$m) { Write-Host ('STEP ' + $m) }",
              ...[
                "Clear-StageStamp",
                "Save-StageStamp",
                "Test-StageFresh",
                "Write-FailureResult",
              ].map((f) => fnOf(f).replace(/\r/g, "")),
              body,
            ].join("\n"),
          );
          const r = spawnSync(pwsh!, ["-NoProfile", "-File", script], {
            encoding: "utf8",
            env: { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}` },
          });
          const log = path.join(dir, "calls.log");
          return `${r.stdout}${r.stderr}${existsSync(log) ? readFileSync(log, "utf8") : ""}`;
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };

      it("a notice clears the stamp and no record is written; a clean stage records it", () => {
        const raised = runWithFakeNode(
          "$script:NoticeCount = 2; Save-StageStamp 'toolchain' 1 3 4",
          0,
        );
        expect(raised).toContain("NODE verified-stamp.cjs clear toolchain");
        expect(raised).not.toContain("record");
        const clean = runWithFakeNode(
          "$script:NoticeCount = 1; Save-StageStamp 'toolchain' 1 3 4",
          0,
        );
        expect(clean).toContain(
          "NODE verified-stamp.cjs record toolchain --by setup --installed 3 --kept 4",
        );
        expect(clean).not.toContain("clear");
      }, 30_000);

      it("a fresh stamp with a missing or short pack is not fresh", () => {
        const call =
          "if (Test-StageFresh 'exe-packs' @('.cache\\wheelhouse') -PacksWhole) { 'FRESH' } else { 'NOT-FRESH' }";
        expect(runWithFakeNode(call, 0)).toMatch(/^FRESH/m);
        expect(runWithFakeNode(call, 0)).not.toContain("NOT-FRESH");
        expect(runWithFakeNode(call, 1)).toContain("NOT-FRESH");
      }, 30_000);

      it("the failure path prints the one result and the list", () => {
        const out = runWithFakeNode("Write-FailureResult", 0);
        expect(out).toContain("NODE setup-notices.cjs --result setup");
      }, 30_000);
    },
  );
});

/**
 * Every table and status surface a user sees in the CMD window fits the console: rendered at 60, 70, 80 and 100 columns
 * (FRIDAY_COLUMNS; scripts/console-table.cjs consoleWidth clamps it to 61..81, so no line is ever wider than 60..80
 * columns), no line is wider than the line width (columns are counted by what the eye sees: a code point is 1, a mark 0,
 * a wide character 2), and nothing is cut mid-word: a long name or reason wraps on its own words, and a surface that
 * ends a cell with an ellipsis says so. Fixtures use long names and long reasons so a table has to wrap.
 * Pure surfaces run in this process; Doctor runs with an injected probe and spawn; check-environment is spawned offline.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  SURFACES,
  WIDTHS,
  checkEnvironmentLines,
  consoleOf,
  cutWords,
  dropTemps,
  flat,
  limitOf,
  lines_,
  pipeline,
  repo,
  table,
} from "./helpers/console-surfaces";

afterAll(dropTemps);

describe("the console limits themselves", () => {
  it.each(WIDTHS)("at %i columns no printed line may pass the line width (60..80)", (columns) => {
    expect(limitOf(columns)).toBeLessThanOrEqual(columns);
    expect(limitOf(columns)).toBeGreaterThanOrEqual(60);
    expect(limitOf(columns)).toBeLessThanOrEqual(80);
    expect(consoleOf(columns)).toBe(limitOf(columns) + 1);
  });

  it("sweeps at least 18 surfaces at 4 widths", () => {
    // the listed surfaces, check-environment --summary and printPcPlan
    expect(SURFACES.length + 2).toBeGreaterThanOrEqual(19);
    expect(WIDTHS).toEqual([60, 70, 80, 100]);
  });
});

describe("the checker itself", () => {
  it("counts what the eye sees: a middle dot and a box glyph are one column, a Devanagari mark none", () => {
    expect(table.displayWidth("DONE in 4s · 3.0 MB")).toBe(19);
    expect(table.displayWidth("┌─┐")).toBe(3);
    expect(table.displayWidth("कि")).toBe(1);
  });

  it("flags a word cut in the middle and accepts a word that ends in an ellipsis", () => {
    expect(cutWords(["a Transliteratio b"], ["Transliteration"])).toEqual(["Transliteratio"]);
    expect(cutWords(["a Transliter… b", "Transliteration"], ["Transliteration"])).toEqual([]);
  });
});

for (const surface of SURFACES) {
  describe(`width sweep: ${surface.name}`, () => {
    it.each(WIDTHS)(
      "at %i columns every line fits and nothing is cut mid-word",
      async (columns) => {
        const lines = (await surface.render(columns)).flatMap(lines_);
        const limit = limitOf(columns);
        expect(lines.length, "the surface printed something").toBeGreaterThan(0);
        const wide = lines.filter((line) => table.displayWidth(line) > limit);
        expect(wide.join("\n"), `lines wider than ${limit} at ${columns} columns`).toBe("");
        expect(cutWords(lines, surface.words).join(" "), "words cut without an ellipsis").toBe("");
        if (!surface.ellipsisOk) {
          const text = flat(lines);
          for (const word of surface.words)
            expect(text, `${word} is printed whole at ${columns} columns`).toContain(word);
        }
      },
    );
  });
}

describe("width sweep: check-environment --summary (spawned, offline, stdout and stderr)", () => {
  it.each(WIDTHS)(
    "at %i columns every printed line fits",
    (columns) => {
      const lines = checkEnvironmentLines(columns);
      const limit = limitOf(columns);
      expect(lines.length).toBeGreaterThan(3);
      // A file path or a link longer than the line has no place to break, and a path cut in two cannot be copied: it stays whole
      // on a line of its own (nothing else on that line), and is the only thing allowed past the line width.
      const wide = lines.filter(
        (line) => table.displayWidth(line) > limit && !/^\s*\S*[\\/]\S*$/.test(line),
      );
      expect(wide.join("\n"), `lines wider than ${limit} at ${columns} columns`).toBe("");
    },
    180000,
  );
});

describe("the unwrapped one-line sentences of the build", () => {
  it.each(WIDTHS)("printPcPlan's first line fits at %i columns", (columns) => {
    const printed: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      printed.push(args.join(" "));
    });
    try {
      pipeline.printPcPlan(repo, { FRIDAY_COLUMNS: String(columns) }, () => ({ status: 0 }));
    } finally {
      log.mockRestore();
    }
    expect(printed.length).toBeGreaterThan(0);
    const limit = limitOf(columns);
    expect(
      printed
        .flatMap(lines_)
        .filter((line) => table.displayWidth(line) > limit)
        .join("\n"),
    ).toBe("");
  });
});

describe("fitLine: a printed sentence wraps under its own tag", () => {
  const sentence =
    "[FRIDAY] VERSION  packaged friday-version.json is 1.2.5.8-preview.4 and the release says something else entirely";
  it.each(WIDTHS)("at %i columns no line is wider than the limit and the tag hangs", (columns) => {
    const out = table.fitLine(sentence, { width: limitOf(columns) });
    const rows = lines_(out);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(table.displayWidth(row)).toBeLessThanOrEqual(limitOf(columns));
    expect(rows[0]).toMatch(/^\[FRIDAY\] VERSION {2}packaged/);
    for (const row of rows.slice(1)) expect(row).toMatch(/^ {18}\S/);
    expect(flat(rows).replace(/\s+/g, " ")).toBe(sentence.replace(/\s+/g, " "));
  });
  it("a line that fits is returned as it is, and a link is never cut", () => {
    expect(table.fitLine("[FRIDAY] ok       done", { width: 59 })).toBe("[FRIDAY] ok       done");
    const link = "https://github.com/electron-userland/electron-builder-binaries/releases";
    expect(table.fitLine(`[FRIDAY]          source: ${link}`, { width: 59 })).toContain(link);
  });
});

describe("the sentences of verify-build, release-engine, ensure-electron, doctor and check-environment wrap", () => {
  const source = (file: string) => readFileSync(path.join(repo, "scripts", file), "utf8");
  it.each(["verify-build.cjs", "release-engine.cjs", "ensure-electron.cjs"])(
    "%s prints through fitLine, never straight to the console",
    (file) => {
      const text = source(file);
      const direct = text.split(/\r?\n/).filter((line) => /console\.(log|error)\(/.test(line));
      // the two helper definitions, plus (release-engine) the plain path list and (verify-build) the list of files
      expect(
        direct.filter(
          (line) => !/fitLine\(|renderList\(|posixRel|^\s*console\.log\(\s*$/.test(line),
        ),
      ).toEqual([]);
      expect(text).toMatch(/\bfitLine\b/);
    },
  );
  it("Doctor's stop line and the check-environment floors line are wrapped by say", () => {
    expect(source("doctor.cjs")).toMatch(/consoleTable\.say\(`Doctor stopped:/);
    expect(source("check-environment.cjs")).toMatch(
      /consoleTable\.say\(\s*"Minimum versions are compatibility floors/,
    );
  });
});

describe("scripts/setup-windows.ps1 prints no unwrapped long line (PowerShell 7 here; Windows PowerShell 5.1 is unverified)", () => {
  const ps1 = readFileSync(path.join(repo, "scripts", "setup-windows.ps1")).toString("latin1");
  const prefix = process.env["FRIDAY_PWSH_PREFIX"] ?? "/tmp/pwsh-prefix";
  const pwsh = existsSync(prefix)
    ? readdirSync(prefix)
        .map((version) => path.join(prefix, version, "pwsh"))
        .find((exe) => existsSync(exe))
    : undefined;
  const fn = (name: string) =>
    ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";
  const statement = (needle: string) =>
    (ps1.split("\r\n").find((line) => line.includes(needle)) as string).trim();

  it("no Write-Host with a quoted sentence is wider than the line (a variable counts as 10 columns)", () => {
    const wide: string[] = [];
    for (const line of ps1.split("\r\n")) {
      const match = /Write-Host\s+(["'])(.*)\1/.exec(line);
      if (!match) continue;
      const shown = (match[2] as string)
        .replace(/\$\([^)]*\)|\$\w+(\.\w+)*|\{\d\}/g, "x".repeat(10))
        .replace(/`n/g, "");
      if (shown.length > 76) wide.push(line.trim().slice(0, 100));
    }
    expect(wide).toEqual([]);
  });

  it("the proxy line and the unreadable toolchain-versions line are wrapped, and the helpers are defined before them", () => {
    const proxy = statement("web proxy from the Windows settings");
    const failure = statement("SETUP FAIL - ");
    expect(proxy).toContain("Format-Wrapped '[FRIDAY] '");
    expect(failure).toContain("Format-Wrapped '[FRIDAY] SETUP FAIL - '");
    const helpers = Math.max(
      ps1.indexOf("function Get-LineWidth"),
      ps1.indexOf("function Format-Wrapped"),
    );
    expect(helpers).toBeGreaterThan(0);
    expect(helpers).toBeLessThan(ps1.indexOf("\r\nSet-ProxyEnvFromWindows\r\n"));
    expect(helpers).toBeLessThan(ps1.indexOf("SETUP FAIL - "));
    // 7-bit ASCII with CRLF line ends, as the chain requires
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });

  it.runIf(Boolean(pwsh) && process.platform !== "win32")(
    "both sentences, run in PowerShell 7, fit at 60, 70, 80 and 100 columns and lose no word",
    () => {
      const proxy = statement("web proxy from the Windows settings");
      const failure = statement("SETUP FAIL - ").replace(
        "$($_.Exception.Message)",
        "Unexpected character encountered while parsing value, line 3 position 14",
      );
      const script = [
        fn("Get-LineWidth"),
        fn("Format-Wrapped"),
        "$found = @{ Https = 'http://user:secret@proxy.example-corporate-network.invalid:8080' }",
        proxy,
        failure,
      ]
        .join("\n")
        .replace(/\r/g, "");
      const dir = mkdtempSync(path.join(tmpdir(), "friday-ps-sweep-"));
      try {
        const file = path.join(dir, "run.ps1");
        writeFileSync(file, script);
        for (const columns of WIDTHS) {
          const out = spawnSync(pwsh as string, ["-NoProfile", "-File", file], {
            encoding: "utf8",
            timeout: 60_000,
            env: { ...process.env, FRIDAY_COLUMNS: String(columns) },
          });
          const printed = lines_(out.stdout).filter((line) => line.trim());
          expect(printed.length, `${columns}: ${out.stderr}`).toBeGreaterThan(2);
          const limit = limitOf(columns);
          expect(
            printed.filter((line) => table.displayWidth(line) > limit).join("\n"),
            `lines wider than ${limit} at ${columns} columns`,
          ).toBe("");
          const text = flat(printed);
          expect(text).not.toContain("secret");
          for (const word of [
            "example-corporate-network.invalid:8080",
            "HTTPS_PROXY",
            "position",
            "14",
          ])
            expect(text).toContain(word);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

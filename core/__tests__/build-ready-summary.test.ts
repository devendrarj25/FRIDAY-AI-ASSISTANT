/**
 * The closing table of `npm run build:win` (scripts/build-pipeline.cjs readySummary): one shared wrap, a NOTICE label that
 * is never cut, open items listed once, planned skips as one SKIP line, and the hints under the table printed once and
 * aligned. Pure: the report and the file system are stand-ins.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const setupNotices = require_(path.join(root, "scripts/setup-notices.cjs"));

type Notice = {
  id: string;
  label: string;
  reason: string;
  optional?: boolean;
  intentional?: boolean;
};
const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
const phases = [{ name: "prepare-environment", status: "ok", detail: "environment ready" }];
const noFiles = { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false };
const withFiles = {
  readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"],
  statSync: () => ({ size: 300 * 1048576 }),
  existsSync: () => true,
};
const summary = (
  notices: Notice[],
  extra: { phases?: object[]; ok?: boolean } = {},
  fsImpl: object = noFiles,
): string[] =>
  pipeline.readySummary(
    whole,
    { ok: extra.ok ?? true, phases: extra.phases ?? phases, notices },
    root,
    fsImpl,
  );
const noticeBlock = (lines: string[]) => lines.filter((line) => /^NOTICE /.test(line));
const TEXT_COLUMN = 28;

describe("a NOTICE label is never cut", () => {
  it("keeps a short label and its reason on one row, in the column of the PASS rows", () => {
    const lines = summary([
      { id: "agent-toolkit", label: "Agent toolkit", reason: "ended with exit 1" },
    ]);
    const pass = lines.find((line) => line.startsWith("PASS ")) as string;
    const note = lines.find((line) => line.startsWith("NOTICE")) as string;
    expect(note).toBe(`NOTICE ${"Agent toolkit".padEnd(20)} ended with exit 1`);
    expect(note.indexOf("ended")).toBe(pass.indexOf("environment ready"));
  });

  it("puts a label longer than 20 characters on its own row and the reason under column 28", () => {
    const lines = summary([
      { id: "hinglish-ear", label: "Voice model: Hinglish ear", reason: "download did not finish" },
    ]);
    const at = lines.indexOf("NOTICE Voice model: Hinglish ear");
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(`${" ".repeat(TEXT_COLUMN)}download did not finish`);
  });

  it("prints the rows the owner's log showed cut (llama., vision f) whole", () => {
    const text = summary([
      { id: "llama", label: "Local engine: llama.cpp (llama-server)", reason: "missing" },
      { id: "friday-core-vision", label: "FRIDAY Core vision file", reason: "missing" },
      { id: "onnx", label: "Python package: onnx", reason: "not installed" },
    ]).join("\n");
    expect(text).toContain("NOTICE Local engine: llama.cpp (llama-server)\n");
    expect(text).toContain("Python package: onnx");
    expect(text).not.toMatch(/Local engine: llama\.\s*$/m);
    expect(text).not.toMatch(/vision f\s*$/m);
  });

  it("wraps a long reason at 52 columns under column 28 without cutting a word", () => {
    const reason =
      "the Hindi punctuation model did not finish downloading because the connection dropped twice, so finish it in the Models page when the network is back";
    const lines = summary([{ id: "p", label: "Voice model: Hindi punctuation", reason }]);
    const at = lines.indexOf("NOTICE Voice model: Hindi punctuation");
    const rows: string[] = [];
    for (
      let i = at + 1;
      i < lines.length && lines[i]!.startsWith(" ".repeat(TEXT_COLUMN));
      i += 1
    ) {
      rows.push(lines[i] as string);
    }
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows.filter((r) => !r.includes("can be finished later"))) {
      expect(row.slice(TEXT_COLUMN).length).toBeLessThanOrEqual(52);
    }
    const body = rows
      .filter((row) => !row.includes("can be finished later"))
      .map((row) => row.trim())
      .join(" ");
    expect(body).toBe(reason);
  });
});

describe("open items are listed once", () => {
  it("counts one item for the same id, and one for the same label and reason", () => {
    const lines = summary([
      { id: "model:a", label: "Chat model", reason: "download failed" },
      { id: "model:a", label: "Chat model (again)", reason: "download failed twice" },
      { id: "model:b", label: "Chat model", reason: "download failed" },
      { id: "voice:c", label: "Voice", reason: "offline" },
    ]);
    expect(noticeBlock(lines)).toHaveLength(2);
    expect(lines.join("\n")).toContain(
      "FRIDAY BUILD READY - the build passed; 2 item(s) can be finished later in FRIDAY > Install Manager / Models",
    );
    expect(lines.join("\n")).toContain(
      `${" ".repeat(TEXT_COLUMN)}2 item(s) can be finished later in FRIDAY > Install Manager / Models.`,
    );
  });

  it("folds planned and optional skips into ONE SKIP row, never a NOTICE", () => {
    const lines = summary([
      { id: "hinglish-ear", label: "Voice model: Hinglish ear", reason: "download did not finish" },
      { id: "friday-core-vision", label: "FRIDAY Core vision file", reason: "missing" },
      {
        id: "stt-turbo",
        label: "Speech: turbo",
        reason: "the plan chose another size",
        intentional: true,
      },
      { id: "tts-hindi", label: "Hindi voice", reason: "optional on this PC", optional: true },
    ]);
    expect(lines.filter((line) => line.startsWith("SKIP  "))).toEqual([
      "SKIP  3 optional item(s) left out on purpose (FRIDAY > Models)",
    ]);
    expect(noticeBlock(lines)).toEqual(["NOTICE Voice model: Hinglish ear"]);
    const text = lines.join("\n");
    expect(text).not.toContain("FRIDAY Core vision file");
    expect(text).not.toContain("Speech: turbo");
    expect(text).toContain("1 item(s) can be finished later");
  });

  it("with only skipped-on-purpose items the build is clean: no NOTICE and no 'can be finished' line", () => {
    const lines = summary([
      {
        id: "stt-turbo",
        label: "Speech: turbo",
        reason: "the plan chose another size",
        intentional: true,
      },
    ]);
    const text = lines.join("\n");
    expect(noticeBlock(lines)).toHaveLength(0);
    expect(text).not.toContain("can be finished later");
    expect(text).toContain("SKIP  1 optional item(s) left out on purpose (FRIDAY > Models)");
    expect(text).toContain("FRIDAY BUILD READY - every check that applies passed");
  });

  it("no notice at all keeps the old clean sentence and no SKIP line", () => {
    const text = summary([]).join("\n");
    expect(text).toContain("FRIDAY BUILD READY - every check passed and the build is ready to use");
    expect(text).not.toContain("optional item(s)");
  });

  it("a failed build still lists what is open and never says READY", () => {
    const lines = summary([{ id: "voice:c", label: "Voice", reason: "offline" }], {
      ok: false,
      phases: [{ name: "package", status: "failed", detail: "boom" }],
    });
    const text = lines.join("\n");
    expect(text).toContain("FRIDAY BUILD FAILED");
    expect(text).toContain("FAIL package");
    expect(text).toContain("NOTICE Voice");
    expect(text).not.toContain("READY");
  });
});

describe("the phase rows use the same wrap", () => {
  it("wraps a long detail whole under column 28 and keeps the PASS, SKIP and FAIL marks", () => {
    const detail =
      "a local build stops at a verified, bootable installer (npm run verify:install, or FRIDAY_BUILD_READINESS=1, runs the install-and-chat check)";
    const lines = summary([], {
      phases: [
        { name: "readiness", status: "skipped", detail: `skipped: ${detail}` },
        { name: "verify-boot", status: "ok", detail: "booted" },
      ],
    });
    const at = lines.findIndex((line) => line.startsWith("SKIP readiness"));
    expect(at).toBeGreaterThan(-1);
    const rows = [lines[at] as string];
    for (let i = at + 1; (lines[i] as string).startsWith(" ".repeat(TEXT_COLUMN)); i += 1) {
      rows.push(lines[i] as string);
    }
    expect(rows.map((row) => row.slice(TEXT_COLUMN).trim()).join(" ")).toBe(`skipped: ${detail}`);
    for (const row of rows) expect(row.slice(TEXT_COLUMN).length).toBeLessThanOrEqual(52);
    expect(lines).toContain(`PASS ${"verify-boot".padEnd(22)} booted`);
  });

  it("uses setup-notices wrap, not a second hand-made wrapper", () => {
    const source = readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    const body = source.slice(
      source.indexOf("const READY_TEXT_COLUMN"),
      source.indexOf("function placedRow("),
    );
    expect(body).toMatch(/setupNotices\s*\.wrap\(/);
    expect(body).not.toContain("lastIndexOf(");
    expect(body).not.toMatch(/\.slice\(0, 20\)/);
    expect(typeof setupNotices.wrap).toBe("function");
  });
});

describe("the hints under the table", () => {
  it("prints Install, Portable, Check and Repair once each, with the colon in one column", () => {
    const lines = pipeline.readySummary(
      whole,
      {
        ok: true,
        phases: [...phases, { name: "readiness", status: "skipped", detail: "skipped: local" }],
        notices: [],
      },
      root,
      withFiles,
    );
    const hints = lines.filter((line: string) =>
      /^ {2}(Install|Portable|Check|Repair) *:/.test(line),
    );
    expect(hints.map((line: string) => line.trim().split(/ *:/)[0])).toEqual([
      "Install",
      "Portable",
      "Check",
      "Repair",
    ]);
    const columns = new Set(hints.map((line: string) => line.indexOf(":")));
    expect(columns.size).toBe(1);
    for (const key of ["Install", "Portable", "Check", "Repair"]) {
      expect(lines.filter((line: string) => line.trim().startsWith(`${key}`)).length).toBe(1);
    }
    expect(lines.join("\n")).toContain("FRIDAY-Setup-1.2.5.8.exe (300 MB)");
  });

  it("a failed build prints one aligned hint line after the cause", () => {
    const lines = summary([], {
      ok: false,
      phases: [{ name: "package", status: "failed", detail: "boom" }],
    });
    expect(lines.filter((line) => line.includes("After fixing the cause"))).toHaveLength(1);
  });
});

describe("the rule and the table width", () => {
  it("opens and closes with the 78-column rule and keeps every table row inside the notice column shape", () => {
    const lines = summary([{ id: "x", label: "Agent toolkit", reason: "ended with exit 1" }]);
    expect(lines[0]).toBe("=".repeat(78));
    expect(lines[lines.length - 1]).toBe("=".repeat(78));
    for (const line of lines.filter((l) => /^(PASS|SKIP|FAIL|NOTICE)/.test(l))) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
    expect(setupNotices.WHERE).toBe("FRIDAY > Install Manager / Models");
  });
});

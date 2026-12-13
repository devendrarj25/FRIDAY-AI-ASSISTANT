/**
 * The closing table of `npm run build:win` (scripts/build-pipeline.cjs readySummary): three blocks (what was built,
 * checks and tests, notices left) drawn by the one console table, open items listed once, planned skips as one SKIP row,
 * a label that is never cut, and the hints under the table printed once and aligned. Pure: the report, the file system,
 * the hashing and the doctor ledger are stand-ins.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const setupNotices = require_(path.join(root, "scripts/setup-notices.cjs"));
const table = require_(path.join(root, "scripts/console-table.cjs"));

type Notice = {
  id: string;
  label: string;
  reason: string;
  optional?: boolean;
  intentional?: boolean;
  required?: boolean;
};
const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
const phases = [{ name: "prepare-environment", status: "ok", detail: "environment ready" }];
const noFiles = { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false };
const withFiles = {
  readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"],
  statSync: () => ({ size: 300 * 1048576 }),
  existsSync: () => true,
};
const deps = (columns = "80") => ({
  env: { FRIDAY_COLUMNS: columns },
  hash: () => "0123456789abcdef".repeat(4),
  dirSize: () => 1_000_000_000,
});
const summary = (
  notices: Notice[],
  extra: { phases?: object[]; ok?: boolean; columns?: string } = {},
  fsImpl: object = noFiles,
): string[] =>
  pipeline.readySummary(
    whole,
    {
      ok: extra.ok ?? true,
      phases: extra.phases ?? phases,
      // These tests pin the table of items the build still needs; an item FRIDAY installs later has its own tests below.
      notices: notices.map((notice) => ({ required: true, ...notice })),
    },
    root,
    fsImpl,
    deps(extra.columns),
  );
/** The lines of the NOTICES LEFT block: from its heading to the blank line after its table. */
const noticesBlock = (lines: string[]) => {
  const start = lines.findIndex((line) => line === "NOTICES LEFT");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line === "");
  return rest.slice(0, end === -1 ? undefined : end);
};
const flat = (lines: string[]) => lines.join(" ").replace(/\s+/g, " ");

describe("a label is never cut", () => {
  it("keeps a short label and its reason in the NOTICES LEFT table, with a NEXT command", () => {
    const block = noticesBlock(
      summary([{ id: "agent-toolkit", label: "Agent toolkit", reason: "ended with exit 1" }]),
    );
    expect(block[0]).toMatch(/^ITEM\s+WHY\s+NEXT$/);
    const row = block.find((line) => line.startsWith("Agent toolkit")) as string;
    expect(row).toMatch(/Agent toolkit\s+ended with exit 1\s+npm run doctor/);
  });

  it("wraps a label longer than the column across lines and keeps every word", () => {
    const label = "Voice model: Hinglish large ear (candidate)";
    const text = flat(
      noticesBlock(summary([{ id: "h", label, reason: "download did not finish" }])),
    );
    for (const word of label.split(" ")) expect(text).toContain(word);
    expect(text).toContain("download did not finish");
  });

  it("prints the rows the owner's log showed cut (llama., vision f) whole", () => {
    const text = flat(
      noticesBlock(
        summary([
          { id: "llama", label: "Local engine: llama.cpp (llama-server)", reason: "missing" },
          { id: "onnx", label: "Python package: onnx", reason: "not installed" },
        ]),
      ),
    );
    for (const word of ["Local", "engine:", "llama.cpp", "(llama-server)", "onnx", "installed"]) {
      expect(text).toContain(word);
    }
    expect(text).not.toMatch(/llama\.\s*$/m);
    expect(
      summary([
        { id: "friday-core-vision", label: "FRIDAY Core vision file", reason: "missing" },
      ]).join("\n"),
    ).not.toContain("FRIDAY Core vision file");
  });

  it("wraps a long reason inside the WHY column without cutting a word", () => {
    const reason =
      "the Hindi punctuation model did not finish downloading because the connection dropped twice, so finish it in the Models page when the network is back";
    const lines = summary([{ id: "p", label: "Voice model", reason }]);
    expect(flat(noticesBlock(lines))).toContain(reason.split(" ").slice(0, 3).join(" "));
    const words = flat(noticesBlock(lines));
    for (const word of reason.split(" ")) expect(words).toContain(word);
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
    const block = noticesBlock(lines);
    // heading row, rule, then two item rows
    expect(block.filter((line) => /^(Chat model|Voice)\s/.test(line))).toHaveLength(2);
    expect(flat(lines)).toContain("The build passed. 2 items left to finish later");
    expect(lines.filter((line) => /^NOTICE\s+Open items/.test(line))).toHaveLength(1);
    expect(flat(lines)).toContain("2 items left, listed below");
  });

  it("lists no SKIP row for planned and optional skips, and no NOTICE row for them either", () => {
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
    expect(lines.filter((line) => /^SKIP\s/.test(line))).toHaveLength(0);
    expect(lines.join("\n")).not.toContain("left out on purpose");
    expect(lines.filter((line) => /^NOTICE\s/.test(line))).toHaveLength(1);
    const text = lines.join("\n");
    expect(text).not.toContain("FRIDAY Core vision file");
    expect(text).not.toContain("Speech: turbo");
    expect(flat(lines)).toContain("1 item left to finish later");
    // The decisions about this PC (planned, optional, left out) are data: the whole summary says none of it.
    expect(text).not.toMatch(/skipp|optional|not run in this build|left out/i);
  });

  it("with only skipped-on-purpose items the build is clean: no NOTICE row and nothing left", () => {
    const lines = summary([
      {
        id: "stt-turbo",
        label: "Speech: turbo",
        reason: "the plan chose another size",
        intentional: true,
      },
    ]);
    const text = lines.join("\n");
    expect(lines.filter((line) => /^NOTICE\s/.test(line))).toHaveLength(0);
    expect(text).not.toContain("left to finish later");
    expect(text).not.toMatch(/^SKIP\s/m);
    expect(text).not.toContain("Optional items");
    expect(text).toContain("Every check passed.");
    expect(text).not.toMatch(/skipp|optional|not run in this build|left out/i);
    expect(noticesBlock(lines).join(" ")).toContain("none");
  });

  it("no notice at all says every check passed and nothing is left", () => {
    const text = summary([], {}, withFiles).join("\n");
    expect(text).toContain("FRIDAY BUILD READY - ready to install");
    expect(text).toContain("Every check passed.");
    expect(text).not.toContain("Optional items");
    expect(text).not.toMatch(/NOTICE\s+Open items/);
  });

  it("a build with no Setup or Portable file never says it is ready to install", () => {
    const text = summary([]).join("\n");
    expect(text).toContain("FRIDAY BUILD READY");
    expect(text).not.toContain("ready to install");
  });

  it("a failed build still lists what is open and never says READY", () => {
    const lines = summary([{ id: "voice:c", label: "Voice", reason: "offline" }], {
      ok: false,
      phases: [{ name: "package", status: "failed", detail: "boom" }],
    });
    const text = lines.join("\n");
    expect(text).toContain("FRIDAY BUILD FAILED");
    expect(text).toMatch(/FAIL\s+Installer and portable EXE\s+boom/);
    expect(text).toMatch(/^Voice\s+offline/m);
    expect(text).not.toContain("READY");
    expect(text).not.toContain("WHAT WAS BUILT");
  });
});

describe("items FRIDAY installs later are no notice of the build", () => {
  const laterItems: Notice[] = [
    {
      id: "hinglish-ear-pro",
      label: "Hinglish Pro ear",
      reason: "no pinned conversion",
      required: false,
    },
    { id: "wake-embed", label: "Wake word model", reason: "HTTP 403", required: false },
  ];
  it("have no NOTICE row and no row of NOTICES LEFT, and are listed once under LATER with their hint", () => {
    const lines = summary(laterItems);
    const text = lines.join("\n");
    expect(lines.filter((line) => /^NOTICE\s/.test(line))).toHaveLength(0);
    expect(noticesBlock(lines).join(" ")).toContain("none");
    const at = lines.findIndex((line) => line === "LATER, IN FRIDAY > Install Manager / Models");
    expect(at).toBeGreaterThan(lines.findIndex((line) => line === "NOTICES LEFT"));
    const block = lines.slice(at, lines.indexOf("", at)).join("\n");
    expect(block).toContain("- Hinglish Pro ear (hinglish-ear-pro)");
    expect(block).toContain("- Wake word model (wake-embed)");
    expect(block).not.toMatch(/HTTP 403|no pinned|FAILED|NOTICE|npm run/);
    expect(flat(lines)).toContain(
      "Every check passed. 2 items install later from FRIDAY > Install Manager / Models.",
    );
    expect(text).not.toMatch(/left to finish later|skipp|optional|offered/i);
  });

  it("with a required item open, only the required item is a notice and the later one stays apart", () => {
    const lines = summary([{ id: "x", label: "Agent toolkit", reason: "exit 1" }, ...laterItems]);
    expect(lines.filter((line) => /^NOTICE\s/.test(line))).toHaveLength(1);
    expect(flat(lines)).toContain("1 item left to finish later");
    expect(noticesBlock(lines).join(" ")).not.toContain("Wake word model");
    expect(lines.join("\n")).toContain("- Wake word model (wake-embed)");
  });
});

describe("the phase rows use the one table", () => {
  it("shows a human title, lists only the phases that ran, and counts a phase that never runs out of the total", () => {
    const detail =
      "a local build stops at a verified, bootable installer (npm run verify:install, or FRIDAY_BUILD_READINESS=1, runs the install-and-chat check)";
    const lines = summary([], {
      phases: [
        { name: "readiness", status: "skipped", detail: `skipped: ${detail}` },
        { name: "verify-boot", status: "ok", detail: "booted" },
      ],
    });
    const text = lines.join("\n");
    // The never-run phase is no row, says nothing of itself, and is counted in "N of M".
    expect(lines.filter((line) => /^SKIP\s/.test(line))).toHaveLength(0);
    expect(text).not.toContain("a local build stops at a verified");
    expect(flat(lines)).toMatch(/Phases passed 1 of 13 \(0 failed, 1 left to run on request\)/);
    expect(text).not.toMatch(/skipp|optional|not run in this build/i);
    expect(lines.some((line) => /^PASS\s+Boot of the packed app\s+booted$/.test(line))).toBe(true);
    expect(lines.join("\n")).not.toContain("verify-boot");
  });

  it("draws every block with the console table, not a hand-made wrapper", () => {
    const source = readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    const body = source.slice(
      source.indexOf("const STEP_TITLES"),
      source.indexOf("function placedRow("),
    );
    expect(body).toMatch(/consoleTable\.renderTable\(/);
    expect(body).not.toContain("lastIndexOf(");
    expect(body).not.toMatch(/\.slice\(0, 20\)/);
    expect(body).not.toContain("READY_TEXT_COLUMN");
    expect(body).toContain("formatBytes(");
    expect(body).not.toContain("/ 1048576");
    expect(typeof setupNotices.wrap).toBe("function");
  });
});

describe("what was built", () => {
  it("lists Setup, Portable, the unpacked folder and the placed folder with size and a 12-hex SHA-256", () => {
    const lines = summary(
      [],
      {
        phases: [
          ...phases,
          { name: "placed", status: "ok", detail: "C:\\FRIDAY\\installer\\installers\\1.2.5.8" },
        ],
      },
      withFiles,
    );
    const start = lines.findIndex((line) => line === "WHAT WAS BUILT");
    expect(lines[start + 1]).toMatch(/^FILE\s+SIZE\s+SHA-256$/);
    const rows = lines.slice(start + 3, lines.indexOf("", start));
    expect(rows[0]).toContain("FRIDAY-Setup-1.2.5.8.exe");
    expect(rows[0]).toContain(table.formatBytes(300 * 1048576));
    expect(rows[0]).toContain("0123456789ab");
    expect(rows[0]).not.toContain("0123456789abc");
    expect(rows[1]).toContain("FRIDAY-Portable-1.2.5.8.exe");
    expect(flat(rows)).toContain("win-unpacked");
    expect(flat(rows)).toContain("1.0 GB");
    expect(flat(rows)).toContain("1.2.5.8");
    // Decimal units everywhere: never the old "(300 MB)" MiB form.
    expect(lines.join("\n")).not.toMatch(/\(\d+ MB\)/);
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
      deps(),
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
      // A long path wraps the hint, and a continuation line may begin with the word "Install)"; only a label line counts.
      expect(lines.filter((line: string) => new RegExp(`^ {2}${key} *:`).test(line)).length).toBe(
        1,
      );
    }
    expect(lines.join("\n")).toContain("FRIDAY-Setup-1.2.5.8.exe");
  });

  it("a failed build prints one hint line after the cause", () => {
    const lines = summary([], {
      ok: false,
      phases: [{ name: "package", status: "failed", detail: "boom" }],
    });
    expect(flat(lines).match(/After fixing the cause/g)).toHaveLength(1);
  });
});

describe("the rule and the width", () => {
  it("opens and closes with the rule and keeps every line inside the console at 60, 80 and 100 columns", () => {
    for (const columns of ["60", "80", "100"]) {
      const limit = table.lineWidth({ FRIDAY_COLUMNS: columns }, { columns: Number(columns) });
      const lines = summary(
        [
          { id: "x", label: "Agent toolkit", reason: "ended with exit 1" },
          {
            id: "y",
            label: "Voice model: Hinglish large ear (candidate)",
            reason: "x ".repeat(80),
          },
        ],
        {
          columns,
          phases: [...phases, { name: "readiness", status: "skipped", detail: "s ".repeat(90) }],
        },
        withFiles,
      );
      const rule = "=".repeat(Math.min(78, limit));
      expect(lines[0]).toBe(rule);
      expect(lines[lines.length - 1]).toBe(rule);
      for (const line of lines) {
        expect(table.displayWidth(line), `${columns}: ${line}`).toBeLessThanOrEqual(limit);
      }
    }
    expect(setupNotices.WHERE).toBe("FRIDAY > Install Manager / Models");
  });
});

describe("the closing: colours, install guide, saved result, every failure has a next step", () => {
  const consoleLib = require_(path.join(root, "scripts/live-console.cjs"));
  const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
  const green = [...Array(1)].map(() => summary([], {}, withFiles))[0];

  it("colours the verdicts, headings, marks and guide names, and changes no word", () => {
    const ok = summary(
      [],
      { phases: [...phases, { name: "readiness", status: "skipped", detail: "s" }] },
      withFiles,
    );
    for (const line of ok) expect(strip(consoleLib.colorize(line))).toBe(line);
    const coloured = (text: string) => consoleLib.colorize(text) !== text;
    for (const word of ["READY TO INSTALL FRIDAY", "FRIDAY BUILD READY - ready to install"])
      expect(consoleLib.colorize(word)).toContain("\x1b[1;32m");
    for (const word of [
      "NOT READY FOR BUILD - a required item is open",
      "FRIDAY BUILD FAILED - see the first error above",
    ])
      expect(consoleLib.colorize(word)).toContain("\x1b[1;31m");
    expect(consoleLib.colorize("First error: Packaging: boom")).toContain("\x1b[1;31m");
    expect(consoleLib.colorize("FRIDAY BUILD PARTIAL - phases a .. b passed")).toContain(
      "\x1b[33m",
    );
    expect(consoleLib.colorize("NOTICE  Open items  2 left")).toContain("\x1b[33m");
    for (const heading of [
      "WHAT WAS BUILT",
      "CHECKS AND TESTS",
      "NOTICES LEFT",
      "INSTALL GUIDE",
      "LATER, IN FRIDAY > Install Manager / Models",
    ])
      expect(consoleLib.colorize(heading), heading).toContain("\x1b[1;36m");
    for (const name of [
      "Built",
      "Kept",
      "Install",
      "Portable",
      "Check",
      "Repair",
      "Update",
      "Later",
    ])
      expect(coloured(`  ${name.padEnd(8)}: x`), name).toBe(true);
    // no colour stream: the closing is byte-identical (colorize is only installed on a real console)
    expect(ok.join("\n")).not.toContain("\x1b");
  });

  it("prints a full install guide with the kept folder, update and the two checks left to run", () => {
    const lines = summary(
      [],
      {
        phases: [
          ...phases,
          { name: "readiness", status: "skipped", detail: "skipped: local" },
          { name: "installer-smoke", status: "skipped", detail: "skipped: local" },
          { name: "placed", status: "ok", detail: "C:\\FRIDAY\\installer\\installers\\1.2.5.8" },
        ],
      },
      withFiles,
    );
    const text = lines.join("\n");
    expect(lines).toContain("INSTALL GUIDE");
    for (const key of [
      "Built",
      "Kept",
      "Install",
      "Portable",
      "Check",
      "Repair",
      "Update",
      "Later",
    ])
      expect(
        lines.filter((line: string) => new RegExp(`^ {2}${key} *:`).test(line)),
        key,
      ).toHaveLength(1);
    expect(text).toContain("close FRIDAY if it runs");
    expect(text).toContain("npm run update:root:build");
    expect(text).toContain("Settings > Updates");
    expect(flat(lines)).toContain("FRIDAY_BUILD_READINESS=1 and FRIDAY_BUILD_INSTALLER_SMOKE=1");
    expect(text).toContain("C:\\FRIDAY\\installer\\installers\\1.2.5.8");
    expect(text).not.toMatch(/Press any key/i);
  });

  it("without a placed folder it says release\\ is cleared by the next build", () => {
    expect(flat(green ?? [])).toContain("release\\ is cleared by the next build");
  });

  it("never breaks a file name across lines at 60 to 80 columns", () => {
    for (const columns of ["60", "70", "80"]) {
      const lines = summary([], { columns }, withFiles);
      const text = lines.join("\n");
      expect(text, columns).toContain("FRIDAY-Setup-1.2.5.8.exe");
      expect(text, columns).toContain("FRIDAY-Portable-1.2.5.8.exe");
    }
  });

  it("a failed check lists up to three lines of its error, the rest is in the saved result", () => {
    const lines = summary([], {
      ok: false,
      phases: [
        { name: "verify-artifacts", status: "failed", detail: "one\ntwo\nthree\nfour\nfive" },
      ],
    });
    const text = flat(lines);
    expect(text).toContain("First error: Build checks: one");
    expect(text).toContain("also: two");
    expect(text).toContain("also: three");
    expect(text).toContain("and 2 more in BUILD-RESULT.txt");
    expect(text).toContain("Next: the build check named above failed");
  });

  it("every build phase has its own next step", () => {
    for (const name of pipeline.PHASES) expect(pipeline.FAILED_NEXT[name], name).toMatch(/\S{3,}/);
  });

  it("writes the plain result: release after a green build, the FRIDAY folder after every build, never fails", () => {
    const written: Record<string, string> = {};
    const fsImpl = {
      mkdirSync: () => undefined,
      writeFileSync: (file: string, body: string) => {
        written[file] = body;
      },
    };
    const report = { ok: true, phases: [] };
    const paths = pipeline.writeBuildResult(["\x1b[1;32mREADY\x1b[0m", "line"], report, "/r", {
      fs: fsImpl,
      home: "/h",
    });
    expect(paths.map((p: string) => p.replace(/\\/g, "/"))).toEqual([
      "/r/release/BUILD-RESULT.txt",
      "/h/runtime/last-build-result.txt",
    ]);
    expect(Object.values(written)[0]).toBe("READY\nline\n");
    const failed = pipeline.writeBuildResult(
      ["x"],
      { ok: false, phases: [{ name: "package", status: "failed", detail: "full\ntext" }] },
      "/r",
      { fs: fsImpl, home: "/h" },
    );
    expect(failed.map((p: string) => p.replace(/\\/g, "/"))).toEqual([
      "/h/runtime/last-build-result.txt",
    ]);
    expect(
      written["/h/runtime/last-build-result.txt".replace(/\//g, path.sep)] ??
        Object.values(written).pop(),
    ).toContain("full\ntext");
    const broken = {
      mkdirSync: () => {
        throw new Error("ro");
      },
      writeFileSync: () => undefined,
    };
    expect(pipeline.writeBuildResult(["x"], report, "/r", { fs: broken, home: "/h" })).toEqual([]);
  });

  it("an early crash still prints the red banner, the error, and the exit code", () => {
    const lines = pipeline.crashSummary(new Error("boom\nmore"));
    expect(lines[0]).toBe("FRIDAY BUILD FAILED - see the first error above");
    expect(lines[1]).toBe("First error: boom");
    expect(lines[2]).toContain("exit code 1");
  });
});

describe("NOTICES LEFT and LATER tell the truth about items that install later (owner log 2026-12-13)", () => {
  const runId = "build-20261213100000-1";
  const laterSummary = (notices: object[], rows: object[] = []) =>
    pipeline.readySummary(whole, { ok: true, phases, notices }, root, noFiles, {
      ...deps("80"),
      ledger: { runId, rows },
      runId,
    }) as string[];
  const speech = {
    id: "voice:whisper-model",
    label: "faster-whisper speech model",
    reason: "the model host sent the request on to another repository",
    state: "failed",
    installManagerId: "voice:faster-whisper-large-v3-turbo",
  };
  const speechRow = {
    id: "voice:whisper-model",
    name: "faster-whisper speech model",
    state: "STILL BROKEN",
    blocker: false,
    why: "w",
    next: "n",
  };

  it("with only later items NOTICES LEFT says none to finish now, and counts what installs later", () => {
    const text = laterSummary([speech])
      .join("\n")
      .replace(/[ \t]+/g, " ");
    expect(text).toMatch(
      /NOTICES LEFT\nnone to finish now: 1 item installs later \(listed below\)/,
    );
    expect(text).not.toContain("nothing is left to finish");
    expect(text).toContain("LATER, IN FRIDAY > Install Manager / Models");
  });

  it("with no item at all NOTICES LEFT keeps its old words", () => {
    const text = laterSummary([]).join("\n");
    expect(text).toMatch(/NOTICES LEFT\nnone: nothing is left to finish/);
  });

  it("a Doctor row and its notice name the later item by the Install Manager id, like setup does", () => {
    const text = laterSummary([speech], [speechRow]).join("\n");
    expect(text).toContain("- faster-whisper speech model (faster-whisper-large-v3-turbo)");
    expect(text).not.toContain("(whisper-model)");
  });

  it("a Doctor row with no notice but its own Install Manager id keeps that id", () => {
    const withId = { ...speechRow, installManagerId: "voice:hindi-ear" };
    const lines = laterSummary([], [withId]);
    const text = lines.join("\n");
    expect(text).toContain("- faster-whisper speech model (hindi-ear)");
  });

  it("a notice row (no Doctor row) carries its own Install Manager id", () => {
    const text = laterSummary([speech]).join("\n");
    expect(text).toContain("- faster-whisper speech model (faster-whisper-large-v3-turbo)");
  });
});

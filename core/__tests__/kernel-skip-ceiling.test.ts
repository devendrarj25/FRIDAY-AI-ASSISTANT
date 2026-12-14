/**
 * The kernel skip ceiling: `scripts/check-kernel-skips.cjs` totals the skips of a `pytest -rs` run per optional-wheel
 * group and fails when a total is above kernel/tests/SKIP_CEILING.txt. The count may shrink, never grow. Pure text in,
 * exit code out: no pytest, no network, no clock.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../..", import.meta.url));
const script = path.join(root, "scripts", "check-kernel-skips.cjs");
const guard = require_(script) as {
  GROUP_NAMES: string[];
  countSkips: (text: string) => { totals: Record<string, number>; lines: number };
  parseCeiling: (text: string) => Record<string, Record<string, number>>;
  compare: (
    totals: Record<string, number>,
    ceiling: Record<string, number>,
  ) => { over: { group: string; count: number; ceiling: number }[]; below: unknown[] };
  groupOf: (reason: string) => string;
};

const GROUPS = [
  "faster_whisper",
  "onnxruntime",
  "stt",
  "numpy",
  "httpx",
  "fastapi",
  "others",
] as const;

const REPORT = [
  "........ss.",
  "=========================== short test summary info ===========================",
  "SKIPPED [11] kernel/tests/test_aec.py:20: numpy or pyaec is not installed: the real filter cannot run",
  "SKIPPED [2] kernel/tests/test_a.py:5: could not import 'faster_whisper': No module named 'faster_whisper'",
  "SKIPPED [1] kernel/tests/test_b.py:9: the pinned silero_vad.onnx or onnxruntime is not available here",
  "SKIPPED [1] kernel/tests/test_c.py:3: could not import 'stt': No module named 'stt'",
  "SKIPPED [3] kernel/tests/test_d.py:1: tool registry needs the kernel runtime deps (httpx)",
  "SKIPPED [1] kernel/tests/test_e.py:7: could not import 'fastapi': No module named 'fastapi'",
  "SKIPPED [2] kernel/tests/test_f.py:8: set FRIDAY_TRELIS_DIR to the int8 folder to run the real model",
  "SKIPPED [1] kernel/tests/test_g.py:2: awaaz ka model nahi mila: Hindi आवाज़",
  "4800 passed, 22 skipped in 12.00s",
].join("\n");
const MEASURED = {
  faster_whisper: 2,
  onnxruntime: 1,
  stt: 1,
  numpy: 11,
  httpx: 3,
  fastapi: 1,
  others: 3,
};

let dir = "";
afterEach(() => {
  if (dir) removeTemp(dir);
  dir = "";
});

function files(report: string, ceiling: string) {
  dir = makeTemp("friday-skips-");
  const reportFile = path.join(dir, "pytest-rs.txt");
  const ceilingFile = path.join(dir, "SKIP_CEILING.txt");
  fs.writeFileSync(reportFile, report);
  fs.writeFileSync(ceilingFile, ceiling);
  return { reportFile, ceilingFile };
}

function run(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

const section = (os: string, counts: Record<string, number>) =>
  `[${os}]\n${Object.entries(counts)
    .map(([name, count]) => `${name}=${count}`)
    .join("\n")}\n`;

describe("kernel skip ceiling: counting", () => {
  it("totals the skips per optional-wheel group from the pytest -rs lines, counting [n]", () => {
    const { totals, lines } = guard.countSkips(REPORT);
    expect(totals).toEqual(MEASURED);
    expect(lines).toBe(8);
    expect(guard.GROUP_NAMES).toEqual([...GROUPS]);
  });

  it("reads Windows line ends, ignores non-skip lines and counts Hindi reasons as others", () => {
    const crlf = REPORT.replace(/\n/g, "\r\n");
    expect(guard.countSkips(crlf).totals).toEqual(MEASURED);
    expect(guard.countSkips("").totals).toEqual(
      Object.fromEntries(GROUPS.map((name) => [name, 0])),
    );
    expect(guard.groupOf("आवाज़ model nahi mila")).toBe("others");
    // A word that merely contains "stt" is not the stt module.
    expect(guard.groupOf("the attstt flag is off")).toBe("others");
  });

  it("the committed ceiling parses, has the linux section and names every group", () => {
    const text = fs.readFileSync(path.join(root, "kernel", "tests", "SKIP_CEILING.txt"), "utf8");
    const parsed = guard.parseCeiling(text);
    expect(Object.keys(parsed)).toContain("linux");
    expect(Object.keys(parsed["linux"]!).sort()).toEqual([...GROUPS].sort());
  });

  it("refuses a ceiling line it cannot read instead of ignoring it", () => {
    expect(() => guard.parseCeiling("[linux]\nnumpy = lots\n")).toThrow(/unreadable line/);
  });
});

describe("kernel skip ceiling: the command", () => {
  it("passes at the ceiling and when the count shrank, and says how to tighten it", () => {
    const { reportFile, ceilingFile } = files(REPORT, section("linux", MEASURED));
    const same = run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "linux"]);
    expect(same.status).toBe(0);
    expect(same.stdout).toContain("kernel skip ceiling ok on linux");

    fs.writeFileSync(ceilingFile, section("linux", { ...MEASURED, numpy: 40 }));
    const shrunk = run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "linux"]);
    expect(shrunk.status).toBe(0);
    expect(shrunk.stdout).toContain("tighten it with: node scripts/check-kernel-skips.cjs");
  });

  it("exits 1 naming the group, the numbers and the exact refresh command when a total grows", () => {
    const { reportFile, ceilingFile } = files(REPORT, section("linux", { ...MEASURED, numpy: 10 }));
    const out = run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "linux"]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("numpy: 11 skipped, ceiling 10");
    expect(out.stderr).toContain("FRIDAY_CI_REQUIRE_VOICE=1");
    expect(out.stderr).toContain(
      `refresh with: node scripts/check-kernel-skips.cjs --report <the pytest -rs output> --ceiling ${ceilingFile} --os linux --write`,
    );
    // Only the grown group is named.
    expect(out.stderr).not.toContain("onnxruntime:");
  });

  it("treats a platform with no section as unmeasured (pass) and a missing group as zero", () => {
    const { reportFile, ceilingFile } = files(REPORT, section("linux", MEASURED));
    const win = run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "win32"]);
    expect(win.status).toBe(0);
    expect(win.stdout).toContain("no [win32] section");
    const partial = files(REPORT, "[linux]\nnumpy=11\n");
    const out = run([
      "--report",
      partial.reportFile,
      "--ceiling",
      partial.ceilingFile,
      "--os",
      "linux",
    ]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("faster_whisper: 2 skipped, ceiling 0");
  });

  it("--json prints one parseable line with the totals and the over list", () => {
    const { reportFile, ceilingFile } = files(REPORT, section("linux", { ...MEASURED, stt: 0 }));
    const out = run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "linux", "--json"]);
    expect(out.status).toBe(1);
    const parsed = JSON.parse(out.stdout.trim());
    expect(parsed.totals).toEqual(MEASURED);
    expect(parsed.over).toEqual([{ group: "stt", count: 1, ceiling: 0 }]);
    expect(parsed.measured).toBe(true);
  });

  it("--write shrinks a section and keeps the others, and refuses to raise a count", () => {
    const wide = { ...MEASURED, numpy: 40, others: 9 };
    const text = `# header kept\n${section("linux", wide)}\n${section("win32", { ...MEASURED, numpy: 0 })}`;
    const { reportFile, ceilingFile } = files(REPORT, text);
    const done = run([
      "--report",
      reportFile,
      "--ceiling",
      ceilingFile,
      "--os",
      "linux",
      "--write",
    ]);
    expect(done.status).toBe(0);
    const after = fs.readFileSync(ceilingFile, "utf8");
    expect(after).toContain("# header kept");
    expect(guard.parseCeiling(after)["linux"]).toEqual(MEASURED);
    expect(guard.parseCeiling(after)["win32"]).toEqual({ ...MEASURED, numpy: 0 });

    fs.writeFileSync(ceilingFile, section("linux", { ...MEASURED, numpy: 5 }));
    const refused = run([
      "--report",
      reportFile,
      "--ceiling",
      ceilingFile,
      "--os",
      "linux",
      "--write",
    ]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("may shrink but never grow");
    expect(guard.parseCeiling(fs.readFileSync(ceilingFile, "utf8"))["linux"]!["numpy"]).toBe(5);
  });

  it("exits 2 for a missing report, a file that is not pytest output and a missing option", () => {
    const { reportFile, ceilingFile } = files("hello world\n", section("linux", MEASURED));
    expect(run(["--report", path.join(dir, "gone.txt"), "--ceiling", ceilingFile]).status).toBe(2);
    expect(run(["--report", reportFile, "--ceiling", ceilingFile, "--os", "linux"]).status).toBe(2);
    expect(run(["--ceiling", ceilingFile]).status).toBe(2);
  });
});

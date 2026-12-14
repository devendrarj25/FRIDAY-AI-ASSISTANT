/**
 * Local preflight mirrors PR Validation job by job: every gate names its job,
 * `--job <id>` runs exactly that job's gates, and the two scanners (zizmor and
 * the secret scan) take their pins from the workflow and show a not-run row,
 * never PASS, when the tool is missing.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { load as parseYaml } from "js-yaml";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

type Step = { id: string; job?: string; skip: string | null; tier?: string };
const preflight = require("../../scripts/preflight.cjs") as {
  GATES: Array<{ id: string; job?: string; tier: string; skipExit?: number }>;
  JOBS: string[];
  TOOL_MISSING_EXIT: number;
  buildPlan: (opts?: Record<string, unknown>) => Step[];
  parseArgs: (argv: string[]) => { job: string | null; plan: boolean };
  runStep: (step: Record<string, unknown>) => { status: string; detail: string };
  generatedCheck: (deps: {
    snapshot: () => string;
    step: (args: string[]) => { status: number | null; error?: Error };
    log: (line: string) => void;
  }) => number;
  GENERATED_FLAG: string;
};
const zizmor = require("../../scripts/run-zizmor.cjs") as {
  SKIP_EXIT: number;
  run: (opts: Record<string, unknown>) => number;
};
const gitleaks = require("../../scripts/run-gitleaks.cjs") as {
  SKIP_EXIT: number;
  readPin: (text: string) => { image: string; tag: string; digest: string };
  run: (opts: Record<string, unknown>) => number;
};

const EXPECTED_JOBS = [
  "static",
  "tests-linux",
  "kernel",
  "kernel-windows",
  "tests-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
  "secrets",
  "audit",
  "local",
];

type Spawn = (
  cmd: string,
  args: string[],
) => { status: number | null; stdout?: string; error?: Error };
const missing: Spawn = () => ({ status: null, error: new Error("ENOENT") });
const notRun = (steps: Step[]) => steps.filter(({ skip }) => Boolean(skip)).map(({ id }) => id);
const quiet = () => undefined;

describe("preflight job field", () => {
  it("lists the PR Validation jobs plus local, and every gate names one of them", () => {
    expect(preflight.JOBS).toEqual(EXPECTED_JOBS);
    for (const gate of preflight.GATES) {
      expect(EXPECTED_JOBS, gate.id).toContain(gate.job);
    }
    const ids = new Set(preflight.GATES.map((gate) => gate.id));
    for (const id of ["zizmor", "secrets", "advisory"]) expect(ids.has(id), id).toBe(true);
  });

  it("--job static plans exactly the static gates, including zizmor", () => {
    const plan = preflight.buildPlan({ platform: "linux", job: "static" });
    const ids = plan.map((step) => step.id);
    expect(plan.every((step) => step.job === "static")).toBe(true);
    for (const id of [
      "heal-check",
      "typecheck",
      "lint",
      "actionlint",
      "zizmor",
      "audit",
      "generated",
    ]) {
      expect(ids, id).toContain(id);
    }
    for (const id of ["kernel", "test", "secrets", "nsis"]) expect(ids).not.toContain(id);
  });

  it("every job id selects only its own gates and the Windows jobs are not run on Linux", () => {
    for (const job of EXPECTED_JOBS) {
      const plan = preflight.buildPlan({ platform: "linux", job, version: "1.0.0.2" });
      expect(plan.length, job).toBeGreaterThan(0);
      expect(
        plan.every((step) => step.job === job),
        job,
      ).toBe(true);
    }
    const pack = preflight.buildPlan({
      platform: "linux",
      job: "package-windows",
      version: "1.0.0.2",
    });
    expect(notRun(pack)).toEqual(expect.arrayContaining(["nsis", "verify-build"]));
    const lifecycle = preflight.buildPlan({
      platform: "linux",
      job: "lifecycle-windows",
      version: "1.0.0.2",
    });
    expect(lifecycle.map((step) => step.id)).toEqual(["smoke"]);
    expect(notRun(lifecycle)).toEqual(["smoke"]);
    const root = preflight.buildPlan({
      platform: "linux",
      job: "root-update-windows",
      version: "1.0.0.2",
    });
    expect(root.map((step) => step.id)).toEqual(["root-update-smoke"]);
    expect(notRun(root)).toEqual(["root-update-smoke"]);
    // The suite runs once per OS: on Linux the tests-linux row, on Windows the test-windows row.
    const linux = preflight.buildPlan({ platform: "linux", full: true, version: "1.0.0.2" });
    expect(notRun(linux)).toContain("test-windows");
    expect(notRun(linux)).not.toContain("test");
    const win = preflight.buildPlan({ platform: "win32", full: true, version: "1.0.0.2" });
    expect(notRun(win)).toContain("test");
    expect(notRun(win)).not.toContain("test-windows");
    const update = preflight.buildPlan({
      platform: "linux",
      job: "update-windows",
      version: "1.0.0.2",
    });
    expect(update.map((step) => step.id)).toEqual(["update-smoke"]);
    expect(notRun(update)).toEqual(["update-smoke"]);
  });

  it("parses --job <id> and --job=<id>", () => {
    expect(preflight.parseArgs(["--job", "kernel"]).job).toBe("kernel");
    expect(preflight.parseArgs(["--job=audit"]).job).toBe("audit");
    expect(preflight.parseArgs([]).job).toBeNull();
  });

  it("an unknown job exits 2 and prints the list; a known job plans without running", () => {
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ["scripts/preflight.cjs", ...args], {
        cwd: ROOT,
        encoding: "utf8",
      });
    const bad = cli("--job", "nope");
    expect(bad.status).toBe(2);
    const text = `${bad.stdout}${bad.stderr}`;
    for (const job of EXPECTED_JOBS) expect(text, job).toContain(job);
    expect(cli("--job").status).toBe(2);
    const good = cli("--job", "static", "--plan");
    expect(good.status).toBe(0);
    expect(good.stdout).toContain("workflow lint");
    expect(good.stdout).not.toContain("kernel tests");
  });
});

describe("zizmor and secret-scan gates", () => {
  const pr = read(".github/workflows/pr-validation.yml");

  it("holds no zizmor pin: the workflow installs the newest on every run and the script runs what is installed", () => {
    expect(pr).toContain("pip install --quiet --upgrade zizmor");
    expect(pr).not.toMatch(/zizmor==\d/);
    expect(read("scripts/run-zizmor.cjs")).not.toMatch(/zizmor==|readPin|pr-validation/);
    expect(Object.keys(zizmor).sort()).toEqual(["SKIP_EXIT", "run"]);
  });

  it("takes the gitleaks tag and digest from the workflow", () => {
    const pin = gitleaks.readPin(pr);
    expect(pin.tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(pin.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pin.image).toBe(`zricethezav/gitleaks:${pin.tag}@${pin.digest}`);
    expect(pr).toContain(pin.image);
    expect(() => gitleaks.readPin("no scanner here")).toThrow();
    const a = `zricethezav/gitleaks:v1.0.0@sha256:${"a".repeat(64)}`;
    const b = `zricethezav/gitleaks:v1.0.1@sha256:${"b".repeat(64)}`;
    expect(() => gitleaks.readPin(`${a}\n${b}`)).toThrow();
    expect(gitleaks.readPin(`${a}\n${a}`).tag).toBe("v1.0.0");
    expect(read("scripts/run-gitleaks.cjs")).not.toMatch(/sha256:[0-9a-f]{64}/);
  });

  it("a missing scanner exits with the shared tool-missing code, never a pass", () => {
    expect(zizmor.SKIP_EXIT).toBe(preflight.TOOL_MISSING_EXIT);
    expect(gitleaks.SKIP_EXIT).toBe(preflight.TOOL_MISSING_EXIT);
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    expect(zizmor.run({ spawn: missing, log })).toBe(zizmor.SKIP_EXIT);
    expect(gitleaks.run({ spawn: missing, text: pr, log })).toBe(gitleaks.SKIP_EXIT);
    expect(lines.join("\n")).toMatch(/zizmor/);
    expect(lines.join("\n")).toMatch(/gitleaks|scanner/i);
  });

  it("zizmor runs the workflow's own flags, prints the installed version and passes on the exit code", () => {
    const calls: string[][] = [];
    const lines: string[] = [];
    const ok: Spawn = (cmd, args) => {
      calls.push([cmd, ...args]);
      return args[0] === "--version" ? { status: 0, stdout: "zizmor 7.8.9\n" } : { status: 0 };
    };
    expect(zizmor.run({ spawn: ok, log: (line: string) => lines.push(line) })).toBe(0);
    expect(lines.join("\n")).toContain("zizmor 7.8.9");
    const scan = calls.find((call) => call.includes("--offline"));
    expect(scan?.join(" ")).toContain("--min-severity medium");
    expect(scan?.join(" ")).toContain(".github");
    // Any installed version runs: there is no pin to refuse it.
    const older: Spawn = (_cmd, args) =>
      args[0] === "--version" ? { status: 0, stdout: "zizmor 0.0.1\n" } : { status: 0 };
    expect(zizmor.run({ spawn: older, log: quiet })).toBe(0);
    const red: Spawn = (_cmd, args) =>
      args[0] === "--version" ? { status: 0, stdout: "zizmor 7.8.9\n" } : { status: 14 };
    expect(zizmor.run({ spawn: red, log: quiet })).toBe(14);
  });

  it("the secret scan runs the pinned image through docker and keeps the PR flags", () => {
    const pin = gitleaks.readPin(pr);
    const calls: string[][] = [];
    const docker: Spawn = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "gitleaks") return { status: null, error: new Error("ENOENT") };
      return { status: 0, stdout: "" };
    };
    expect(gitleaks.run({ spawn: docker, text: pr, log: quiet })).toBe(0);
    const scan = calls.find((call) => call.includes("detect"));
    expect(scan?.join(" ")).toContain(pin.image);
    expect(scan?.join(" ")).toContain("--redact");
    expect(scan?.join(" ")).toContain("--exit-code 1");
    const failing: Spawn = (cmd, args) => {
      if (cmd === "gitleaks") return { status: null, error: new Error("ENOENT") };
      return args.includes("detect") ? { status: 1 } : { status: 0, stdout: "" };
    };
    expect(gitleaks.run({ spawn: failing, text: pr, log: quiet })).toBe(1);
  });

  it("a local gitleaks is used only when its version equals the pin, not when it merely contains it", () => {
    const pin = gitleaks.readPin(pr);
    const bare = pin.tag.slice(1);
    const scans: string[][] = [];
    const local =
      (reported: string): Spawn =>
      (cmd, args) => {
        if (cmd === "gitleaks" && args[0] === "version")
          return { status: 0, stdout: `${reported}\n` };
        if (cmd === "docker") return { status: null, error: new Error("ENOENT") };
        scans.push([cmd, ...args]);
        return { status: 0 };
      };
    // 8.30.10 and 18.30.1 both contain the text of 8.30.1 but are other releases: never the scanner PR Validation runs.
    for (const other of [`${bare}0`, `${bare}.2`, `1${bare}`, `v${bare}0`]) {
      scans.length = 0;
      expect(gitleaks.run({ spawn: local(other), text: pr, log: quiet }), other).toBe(
        gitleaks.SKIP_EXIT,
      );
      expect(scans, other).toEqual([]);
    }
    for (const same of [bare, `v${bare}`, `gitleaks version ${bare}`]) {
      scans.length = 0;
      expect(gitleaks.run({ spawn: local(same), text: pr, log: quiet }), same).toBe(0);
      expect(scans[0]?.slice(0, 2), same).toEqual(["gitleaks", "detect"]);
    }
  });

  it("preflight turns the tool-missing exit into a skip row and keeps a real failure red", () => {
    const row = (code: number) =>
      preflight.runStep({
        id: "x",
        name: "x",
        command: process.execPath,
        args: ["-e", `process.exit(${code})`],
        skipExit: preflight.TOOL_MISSING_EXIT,
      });
    expect(row(preflight.TOOL_MISSING_EXIT).status).toBe("skip");
    expect(row(1).status).toBe("fail");
    expect(row(0).status).toBe("pass");
    const gates = preflight.GATES.filter((gate) => ["zizmor", "secrets"].includes(gate.id));
    expect(gates.map((gate) => gate.skipExit)).toEqual([
      preflight.TOOL_MISSING_EXIT,
      preflight.TOOL_MISSING_EXIT,
    ]);
  });
});

describe("the generated-files gate mirrors the static job", () => {
  const pr = read(".github/workflows/pr-validation.yml");
  const run = (changesAfter: boolean, failing = "") => {
    const calls: string[] = [];
    const logs: string[] = [];
    let taken = 0;
    const status = preflight.generatedCheck({
      snapshot: () => `snap-${changesAfter && taken++ > 0 ? "after" : "before"}`,
      step: (args) => {
        calls.push(args.join(" "));
        return { status: args.join(" ") === failing ? 3 : 0 };
      },
      log: (line) => logs.push(line),
    });
    return { status, calls, logs };
  };

  it("is a static-job gate that runs the same two commands as the workflow step", () => {
    const gate = preflight.GATES.find((g) => g.id === "generated") as
      { job: string; tier: string; args: string[] } | undefined;
    expect(gate?.job).toBe("static");
    // The renderer build is slow: --full and --job static run it, the quick local run does not.
    expect(gate?.tier).toBe("full");
    expect(gate?.args).toEqual(["scripts/preflight.cjs", preflight.GENERATED_FLAG]);
    const full = preflight.buildPlan({ platform: "linux", full: true }).map((step) => step.id);
    expect(full).toContain("generated");
    expect(preflight.buildPlan({ platform: "linux" }).map((step) => step.id)).not.toContain(
      "generated",
    );
    const at = pr.indexOf("- name: Generated files are committed");
    const step = pr.slice(at, pr.indexOf("- name: Explain a failed check", at));
    expect(step).toContain("npm run docs:sync");
    expect(step).toContain("npm run build:desktop");
    expect(step.indexOf("npm run docs:sync")).toBeLessThan(step.indexOf("npm run build:desktop"));
  });

  it("passes when regenerating changes nothing, running docs:sync before the renderer build", () => {
    const out = run(false);
    expect(out.status).toBe(0);
    expect(out.calls).toEqual(["run docs:sync", "run build:desktop"]);
  });

  it("fails when the regenerated files differ from what the work tree held", () => {
    const out = run(true);
    expect(out.status).toBe(1);
    expect(out.logs.join("\n")).toContain("generated files are out of date");
    expect(out.logs.join("\n")).toContain("npm run docs:sync");
  });

  it("stops at the first failing command and returns its exit code", () => {
    const out = run(false, "run docs:sync");
    expect(out.status).toBe(3);
    expect(out.calls).toEqual(["run docs:sync"]);
  });

  it("the snapshot ignores nothing the workflow counts: tracked diff and untracked names", () => {
    const text = read("scripts/preflight.cjs");
    expect(text).toContain('read(["diff"])');
    expect(text).toContain('["ls-files", "--others", "--exclude-standard"]');
    expect(pr).toContain("git diff; git ls-files --others --exclude-standard");
  });
});

describe("preflight job table and merge verdict", () => {
  const summarize = (
    preflight as unknown as {
      summarizeJobs: (
        rows: Array<{ id: string; job?: string; status: string }>,
        opts?: { hooksSet?: boolean },
      ) => string[];
    }
  ).summarizeJobs;

  it("groups the rows by PR Validation job, in workflow order, and says a green table is not a green PR", () => {
    const lines = summarize([
      { id: "typecheck", job: "static", status: "pass" },
      { id: "lint", job: "static", status: "pass" },
      { id: "kernel", job: "kernel", status: "pass" },
      { id: "nsis", job: "package-windows", status: "skip" },
    ]);
    const text = lines.join("\n");
    expect(text).toMatch(/static\s+2 pass/);
    expect(text).toMatch(/package-windows\s+1 skip\s+\(nothing ran here\)/);
    expect(text.indexOf("static")).toBeLessThan(text.indexOf("kernel "));
    expect(text).toContain("would block merge: no failing local gate");
    expect(text).toContain("unverified here (skipped): nsis");
    expect(text).toContain("A green table is not a green PR Validation");
  });

  it("names the failing gates, and hints at the pre-push hook only when it is not set", () => {
    const rows = [{ id: "typecheck", job: "static", status: "fail" }];
    expect(summarize(rows).join("\n")).toContain("would block merge: yes. Failing: typecheck");
    expect(summarize(rows, { hooksSet: false }).join("\n")).toContain("npm run setup:hooks");
    expect(summarize(rows, { hooksSet: true }).join("\n")).not.toContain("npm run setup:hooks");
  });

  it("every PR Validation job has a preflight job or is a named hosted-only job", () => {
    const hostedOnly = new Set(["gate", "validate", "docs-only"]);
    const doc = parseYaml(read(".github/workflows/pr-validation.yml")) as {
      jobs: Record<string, unknown>;
    };
    for (const job of Object.keys(doc.jobs)) {
      if (hostedOnly.has(job)) continue;
      expect(
        preflight.JOBS,
        `${job} has no preflight job and is not listed as hosted-only`,
      ).toContain(job);
    }
  });

  it("the new gates sit in the jobs they mirror, and main-contained treats exit 78 as a visible skip", () => {
    const byId = new Map(preflight.GATES.map((g) => [g.id, g]));
    expect(byId.get("main-contained")?.job).toBe("static");
    expect(byId.get("test-literals")?.job).toBe("static");
    expect(byId.get("test-winsim")?.job).toBe("static");
    expect(byId.get("test")?.job).toBe("tests-linux");
    expect(byId.get("test-windows")?.job).toBe("tests-windows");
    expect(byId.get("main-contained")?.skipExit).toBe(78);
    const row = byId.get("main-contained") as Record<string, unknown>;
    expect(row["skipDetail"]).toContain("NOTICE");
    const out = preflight.runStep({
      ...row,
      command: process.execPath,
      args: ["-e", "process.exit(78)"],
    });
    expect(out.status).toBe("skip");
    expect(out.detail).toContain("NOTICE");
  });
});

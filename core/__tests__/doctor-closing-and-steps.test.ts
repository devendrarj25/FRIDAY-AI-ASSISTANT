/**
 * Doctor's closing tables are grouped by the setup categories, every step that can be vouched for carries a stamp, a
 * failed pack step carries its real reason, and the comments say which path repairs what. Linux unit tests only.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(repo, "scripts/doctor.cjs"));
const engine = require_(path.join(repo, "scripts/doctor-fix.cjs"));
const read = (file: string) => readFileSync(path.join(repo, file), "utf8");

describe("the ledger table is grouped by category, in setup order", () => {
  const ledger = {
    rows: [
      { id: "pack:x", name: "Pack X", state: "NOTICE", stage: 9, why: "w", next: "n" },
      {
        id: "node-modules",
        name: "Node deps",
        state: "STILL BROKEN",
        stage: 1,
        blocker: true,
        why: "w",
        next: "npm ci",
      },
      {
        id: "python-venv",
        name: "Python venv",
        state: "FIXED",
        stage: 4,
        why: "repaired",
        next: "-",
      },
    ],
  };
  it("prints one header per category, step 1 before 4 before 9, each item once", () => {
    const text = engine.closingTable(ledger, { width: 80, byCategory: true }) as string;
    const at = (title: string) => text.indexOf(title);
    expect(at("Step 1  Node + Electron")).toBeGreaterThan(-1);
    expect(at("Step 4  Python packages and runtimes")).toBeGreaterThan(at("Step 1  Node"));
    expect(at("Step 9  Packs for the EXE")).toBeGreaterThan(at("Step 4  Python"));
    for (const name of ["Pack X", "Node deps", "Python venv"])
      expect(text.split(name).length - 1).toBe(1);
    expect(text).toContain("FIXED 1  STILL BROKEN 1  NOTICE 1  NEEDS YOU 0");
  });
  it("without byCategory the table is the flat one it was", () => {
    expect(engine.closingTable(ledger, { width: 80 })).not.toContain("Step 1  ");
  });
});

describe("the steps", () => {
  it("runtime folders, main-process dependencies and the registry carry a stamp, so a clean pass is vouched", () => {
    const stamped = (name: string) =>
      doctor.STEPS.find((s: { name: string }) => s.name === name)?.stamp;
    expect(stamped("runtime folders and database")).toBe("doctor-runtime");
    expect(stamped("main-process dependencies")).toBe("doctor-main-deps");
    expect(stamped("environment registry")).toBe("doctor-registry");
  });
  it("the runner step is named for what it is: information, no pinned runner, and the header says so", () => {
    const names = doctor.STEPS.map((s: { name: string }) => s.name);
    expect(names.at(-1)).toBe("local runners against the newest release");
    // the build only reports one line; a full run updates a runner that is behind (health check and rollback)
    expect(read("scripts/doctor.cjs")).toContain("prints one information");
    expect(read("scripts/doctor.cjs")).toContain("runners-status.cjs --update");
  });
  it("the pack step is Windows only and reports its real reason through the reason file", () => {
    const step = doctor.STEPS.find((s: { name: string }) => s.name.startsWith("packs that ship"));
    expect(step.windowsOnly).toBe(true);
    expect(read("scripts/doctor.cjs")).toContain("FRIDAY_STEP_REASON_FILE");
    expect(read("scripts/stage-toolchain.cjs")).toContain("FRIDAY_STEP_REASON_FILE");
  });
  it("the environment check header says which command repairs what", () => {
    const head = read("scripts/check-environment.cjs").slice(0, 3000);
    expect(head).toContain("`npm run doctor` reads `--json`");
    expect(head).not.toContain("npm run doctor` and the build\n * run it with --fix");
  });
  it("no voice-stack row sends the owner to the command that is already running", () => {
    expect(read("scripts/voice-stack.cjs")).not.toMatch(/MISSING[^\n]*run npm run doctor/);
    expect(read("scripts/voice-stack.cjs")).not.toContain("missing — run npm run doctor");
  });
});

describe("the runner update step has a hard time limit above its own inner limits", () => {
  it("node('runners-status.cjs') hands a hard limit to the live line above the sum of the inner limits of both runners", () => {
    const activity = require_(path.join(repo, "scripts/with-activity.cjs"));
    const original = activity.withActivityCommand;
    const seen: Array<{ label: string; args: string[]; limits: Record<string, number> }> = [];
    activity.withActivityCommand = (
      label: string,
      _pre: unknown,
      _cmd: string,
      args: string[],
      _opts: unknown,
      limits: Record<string, number>,
    ) => {
      seen.push({ label, args, limits });
      return { status: 0 };
    };
    try {
      expect(
        doctor.node("runners-status.cjs", ["--update"], "runner update", { reason: false })(),
      ).toEqual({
        status: 0,
      });
      // A script with no entry still runs with no limit (unchanged behaviour).
      doctor.node("no-such-step.cjs", [], "other", { reason: false })();
    } finally {
      activity.withActivityCommand = original;
    }
    expect(seen[0]!.args.some((a) => a.endsWith("runners-status.cjs"))).toBe(true);
    expect(seen[0]!.limits).toEqual({ hardMs: 120 * 60_000 });
    expect(seen[1]!.limits).toEqual({});
    // The backstop never cuts a restore: per runner the update deadline, the installer, the restore and the repair
    // deadline, read from runners-status.cjs, for every runner it updates by itself.
    const runners = read("scripts/runners-status.cjs");
    const minutes = (re: RegExp) => {
      const m = runners.match(re);
      expect(m, String(re)).not.toBeNull();
      return Number(m![1]) * 60_000;
    };
    const deadline = minutes(/const UPDATE_DEADLINE_MS = (\d+) \* 60_000/);
    const installerLimits = [...runners.matchAll(/timeout: (\d+) \* 60_000/g)].map(
      (m) => Number(m[1]) * 60_000,
    );
    expect(installerLimits.length).toBeGreaterThanOrEqual(2);
    const autoUpdated = (runners.match(/const AUTO_UPDATE = new Set\(\[([^\]]*)\]\)/) || [
      "",
      "",
    ])[1]!
      .split(",")
      .filter((s) => s.trim()).length;
    expect(autoUpdated).toBeGreaterThanOrEqual(1);
    const perRunner = deadline * 2 + Math.max(...installerLimits) * 2;
    expect(seen[0]!.limits["hardMs"]).toBeGreaterThan(perRunner * autoUpdated);
  });
});

describe("the repair ladder gives the runner update the same backstop as the Doctor step", () => {
  it("the 'runners' entry of doctor-fix is not shorter than the Doctor hard limit of runners-status.cjs", () => {
    const fix = require_(path.join(repo, "scripts/doctor-fix.cjs"));
    const entry = fix.CATALOGUE.find((e: { id: string }) => e.id === "runners");
    expect(entry).toBeTruthy();
    const limit = read("scripts/doctor.cjs").match(/"runners-status\.cjs": (\d+) \* 60_000/);
    expect(limit).not.toBeNull();
    expect(entry.timeoutMs).toBeGreaterThanOrEqual(Number(limit![1]) * 60_000);
  });
});

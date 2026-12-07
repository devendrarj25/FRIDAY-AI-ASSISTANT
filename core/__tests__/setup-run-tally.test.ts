import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const stamp = require("../../scripts/verified-stamp.cjs");
const notices = require("../../scripts/setup-notices.cjs");

const roots: string[] = [];
const tmp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tally-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe("run tally (D3)", () => {
  it("writes runtime/setup-run.json with counts, bytes and skipped rows", () => {
    const root = tmp();
    const ok = stamp.tally(
      "agent-tools",
      { installed: 3, kept: 4, skipped: 1, bytes: 2_500_000_000 },
      {
        root,
        skippedRows: [{ item: "Candidates", reason: "opt-in" }],
        now: Date.parse("2026-11-29T10:00:00Z"),
      },
    );
    expect(ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(root, "runtime", "setup-run.json"), "utf8"));
    expect(saved.stages["agent-tools"].counts).toEqual({
      installed: 3,
      kept: 4,
      skipped: 1,
      bytes: 2_500_000_000,
      open: 0,
    });
    expect(saved.stages["agent-tools"].skipped).toEqual([{ item: "Candidates", reason: "opt-in" }]);
    expect(typeof saved.startedAt).toBe("string");
  });

  it("keeps other stages and replaces the same stage; readTally honours since", () => {
    const root = tmp();
    stamp.tally("runtimes", { installed: 1 }, { root, now: Date.parse("2026-11-29T09:00:00Z") });
    stamp.tally("agent-tools", { kept: 2 }, { root, now: Date.parse("2026-11-29T10:00:00Z") });
    stamp.tally("agent-tools", { kept: 5 }, { root, now: Date.parse("2026-11-29T10:05:00Z") });
    const all = stamp.readTally({ root });
    expect(all["agent-tools"].counts.kept).toBe(5);
    expect(all.runtimes.counts.installed).toBe(1);
    expect(Object.keys(stamp.readTally({ root, since: "2026-11-29T09:30:00Z" }))).toEqual([
      "agent-tools",
    ]);
  });

  it("the CLI writes a tally and exits 0", () => {
    const root = tmp();
    const code = stamp.runCli([
      "--tally",
      "weights",
      "--installed",
      "2",
      "--kept",
      "1",
      "--skipped",
      "0",
      "--bytes",
      "99",
      "--root",
      root,
    ]);
    expect(code).toBe(0);
    expect(stamp.readTally({ root }).weights.counts).toEqual({
      installed: 2,
      kept: 1,
      skipped: 0,
      bytes: 99,
      open: 0,
    });
  });

  it("resultTable shows tally counts for a failed stage, zeros and no word for a stage with nothing, never a dash", () => {
    const lines = notices.resultTable({
      tallies: {
        "agent-tools": {
          at: "2026-11-29T10:00:00Z",
          counts: { installed: 2, kept: 3, skipped: 1, bytes: 0, open: 0 },
        },
      },
    });
    const agent = lines.find((l: string) => l.startsWith("Agent tools")) as string;
    expect(agent.split(/\s+/).slice(-4)).toEqual(["2", "3", "0", "0"]);
    // no tally and no stamp: zeros, no dash, no "not run" and no SKIPPED word (the record keeps the reason)
    const toolchain = lines.find((l: string) => l.startsWith("Toolchain")) as string;
    expect(toolchain.trim().split(/\s+/).slice(-4)).toEqual(["0", "0", "0", "0"]);
    expect(lines.join("\n")).not.toMatch(/not run|SKIPPED|no result/);
    expect(lines[0]).toMatch(/STAGE\s+DONE\s+KEPT\s+FAILED\s+NEEDS YOU/);
  });

  it("closingLines print the download total and READY or NOT READY", () => {
    const tallies = {
      a: { counts: { bytes: 3_000_000_000 } },
      b: { counts: { bytes: 1_200_000_000 } },
    };
    const ready = notices.closingLines({
      tallies,
      notices: [],
      env: { FRIDAY_PLAN_BYTES: "9000000000" },
    });
    expect(ready).toEqual([
      "Downloaded this run 4.2 GB (plan 9.0 GB)",
      "READY TO BUILD  npm run build:win",
    ]);
    const open = notices.closingLines({
      tallies,
      notices: [{ id: "x", label: "Driver", reason: "update", owner: true }],
      env: {},
    });
    expect(open[0]).toBe("Downloaded this run 4.2 GB");
    // the owner item has no stage: the final check owns it, a LATER item, so the verdict stays READY with one Later line
    expect(open[1]).toBe("Later: 1 item installs from FRIDAY > Install Manager / Models");
    expect(open[2]).toBe("READY TO BUILD  npm run build:win");
    // an owner item of a required stage (the toolchain) is NOT READY FOR BUILD with its fix
    const required = notices.closingLines({
      tallies,
      notices: [{ id: "tool:git", label: "Git", reason: "update", owner: true, stage: 2 }],
      env: {},
    });
    expect(required[1]).toBe("NOT READY FOR BUILD  1 required item open (listed above)");
    expect(required[2]).toMatch(/^Fix: Git: /);
  });

  it("a candidates tally belongs to step 7 (the chat models); its decision prints nothing and is never NEEDS YOU", () => {
    const lines = notices.resultTable({
      tallies: {
        candidates: {
          at: "2026-11-29T10:00:00Z",
          counts: { installed: 0, kept: 0, skipped: 1, bytes: 0 },
          skipped: [
            { item: "Candidates (about 13.7 GB; FRIDAY_SETUP_CANDIDATES=1)", reason: "opt-in" },
          ],
        },
      },
      notices: [],
      width: 200,
    });
    const stage7 = lines.find((l: string) => l.startsWith("Chat models (fast + best)")) as string;
    expect(stage7.trim().split(/\s+/).slice(-4)).toEqual(["0", "0", "0", "0"]);
    expect(lines.join("\n")).not.toMatch(/not run|Candidates|opt-in|SKIPPED/);
    expect(lines.some((l: string) => l.startsWith("NEEDS YOU"))).toBe(false);
  });

  it("closingLines sum tally bytes and fall back to the plan record file", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "runtime", "setup-plan.json"),
      JSON.stringify({ download: { totalBytes: 9_000_000_000 } }),
    );
    const tallies = {
      a: { counts: { bytes: 1_000_000_000 } },
      b: { counts: { bytes: 500_000_000 } },
    };
    expect(notices.closingLines({ tallies, env: {}, root })[0]).toBe(
      "Downloaded this run 1.5 GB (plan 9.0 GB)",
    );
    expect(
      notices.closingLines({ tallies, env: { FRIDAY_PLAN_BYTES: "2000000000" }, root })[0],
    ).toBe("Downloaded this run 1.5 GB (plan 2.0 GB)");
    expect(notices.closingLines({ tallies, env: {}, root: tmp() })[0]).toBe(
      "Downloaded this run 1.5 GB",
    );
  });

  it("readTally keeps counts.open", () => {
    const root = tmp();
    stamp.tally("environment", { installed: 1, open: 3 }, { root });
    expect(stamp.readTally({ root }).environment.counts.open).toBe(3);
  });

  it("the toolkit and python setup write tallies", () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "../../scripts", f), "utf8");
    expect(read("prefetch-toolkit.cjs")).toContain("stamps.tally(");
    expect(read("setup-python.cjs")).toContain("verifiedStamp.tally(");
  });
});

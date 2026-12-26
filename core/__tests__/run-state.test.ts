import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const SCRIPT = path.resolve(__dirname, "../../scripts/run-state.cjs");
const rs = require("../../scripts/run-state.cjs");

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "run-state-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
const file = () => path.join(root, "runtime", rs.FILE_NAME);

function cli(args: string[], env: Record<string, string> = {}) {
  const clean = { ...process.env } as Record<string, string | undefined>;
  delete clean["FRIDAY_RUN_ID"];
  delete clean["FRIDAY_RUN_BY"];
  return spawnSync(process.execPath, [SCRIPT, ...args, "--root", root], {
    env: { ...clean, ...env },
    encoding: "utf8",
  });
}

describe("run-state", () => {
  it("validates the run id from the environment", () => {
    expect(rs.currentRunId({ FRIDAY_RUN_ID: "build-abc123" })).toBe("build-abc123");
    expect(rs.currentRunId({ FRIDAY_RUN_ID: "Build-abc123" })).toBeNull();
    expect(rs.currentRunId({ FRIDAY_RUN_ID: "build-a" })).toBeNull();
    expect(rs.currentRunId({ FRIDAY_RUN_ID: "x; rm -rf" })).toBeNull();
    expect(rs.currentRunId({})).toBeNull();
  });

  it("builds a new run id from by, time and pid", () => {
    expect(rs.newRunId("setup", { now: NOW, pid: 42 })).toBe("setup-20260102030405-42");
  });

  it("begin creates the file with the env id and sets the env", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: "build-aaaa1111", FRIDAY_RUN_BY: "build" };
    const out = rs.begin({ by: "doctor", root, env, now: NOW });
    expect(out).toEqual({ runId: "build-aaaa1111", fresh: true });
    const state = rs.read({ root });
    expect(state.schema).toBe(1);
    expect(state.runId).toBe("build-aaaa1111");
    expect(state.by).toBe("build");
    expect(state.endedAt).toBeNull();
    expect(state.steps).toEqual({});
  });

  it("begin without an id makes one and exports it", () => {
    const env: Record<string, string> = {};
    const out = rs.begin({ by: "setup", root, env, now: NOW });
    expect(out.fresh).toBe(true);
    expect(out.runId).toMatch(/^setup-20260102030405-\d+$/);
    expect(env["FRIDAY_RUN_ID"]).toBe(out.runId);
    expect(env["FRIDAY_RUN_BY"]).toBe("setup");
  });

  it("begin joins a valid env id and never replaces it", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: "build-aaaa1111", FRIDAY_RUN_BY: "build" };
    expect(rs.begin({ by: "doctor", root, env, now: NOW }).runId).toBe("build-aaaa1111");
    expect(env["FRIDAY_RUN_ID"]).toBe("build-aaaa1111");
    expect(env["FRIDAY_RUN_BY"]).toBe("build");
  });

  it("an explicit runId wins for the file but leaves a valid env id alone", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: "build-aaaa1111" };
    const out = rs.begin({ by: "doctor", runId: "doctor-bbbb2222", root, env, now: NOW });
    expect(out.runId).toBe("doctor-bbbb2222");
    expect(rs.read({ root }).runId).toBe("doctor-bbbb2222");
    expect(env["FRIDAY_RUN_ID"]).toBe("build-aaaa1111");
  });

  it("a second begin with the same id keeps the steps", () => {
    const env = { FRIDAY_RUN_ID: "build-aaaa1111" };
    rs.begin({ by: "build", root, env, now: NOW });
    expect(
      rs.mark("setup", { state: "done", exit: 0 }, { root, runId: "build-aaaa1111", now: NOW }),
    ).toBe(true);
    const again = rs.begin({ by: "doctor", root, env, now: NOW + 5 });
    expect(again.fresh).toBe(false);
    expect(rs.read({ root }).steps.setup.state).toBe("done");
  });

  it("a different id replaces the file", () => {
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    rs.mark("setup", { state: "done" }, { root, runId: "build-aaaa1111", now: NOW });
    const out = rs.begin({ by: "doctor", root, runId: "doctor-bbbb2222", env: {}, now: NOW });
    expect(out.fresh).toBe(true);
    expect(rs.read({ root }).steps).toEqual({});
    expect(rs.read({ root }).runId).toBe("doctor-bbbb2222");
  });

  it("mark with another run id is refused", () => {
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    expect(rs.mark("setup", { state: "done" }, { root, runId: "build-cccc3333", now: NOW })).toBe(
      false,
    );
    expect(rs.read({ root }).steps.setup).toBeUndefined();
  });

  it("mark refuses an unknown step and a missing file", () => {
    expect(rs.mark("setup", { state: "done" }, { root, runId: "build-aaaa1111" })).toBe(false);
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    expect(rs.mark("bogus", { state: "done" }, { root, runId: "build-aaaa1111" })).toBe(false);
  });

  it("ran returns the record for the same id and null for another", () => {
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    rs.mark(
      "doctor",
      { state: "done", mode: "once", exit: 0 },
      { root, runId: "build-aaaa1111", now: NOW },
    );
    const rec = rs.ran("doctor", { root, runId: "build-aaaa1111" });
    expect(rec.mode).toBe("once");
    expect(rec.at).toBe(new Date(NOW).toISOString());
    expect(rs.ran("doctor", { root, runId: "build-cccc3333" })).toBeNull();
    expect(rs.ran("setup", { root, runId: "build-aaaa1111" })).toBeNull();
  });

  it("records the fix attempt with its remaining list", () => {
    rs.begin({ by: "doctor", root, runId: "doctor-aaaa1111", env: {}, now: NOW });
    rs.mark(
      "fix",
      { attempted: true, remaining: ["ollama-running"] },
      { root, runId: "doctor-aaaa1111", now: NOW },
    );
    const rec = rs.ran("fix", { root, runId: "doctor-aaaa1111" });
    expect(rec).toMatchObject({ attempted: true, remaining: ["ollama-running"] });
  });

  it("done sets endedAt only for the same run", () => {
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    expect(rs.done({ root, runId: "build-cccc3333", now: NOW })).toBe(false);
    expect(rs.done({ root, runId: "build-aaaa1111", now: NOW + 1000, exit: 0 })).toBe(true);
    expect(rs.read({ root }).endedAt).toBe(new Date(NOW + 1000).toISOString());
  });

  it("a damaged file reads null and begin recovers", () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), "{not json");
    expect(rs.read({ root })).toBeNull();
    expect(rs.begin({ by: "setup", root, runId: "setup-aaaa1111", env: {}, now: NOW }).fresh).toBe(
      true,
    );
    expect(rs.read({ root }).runId).toBe("setup-aaaa1111");
  });

  it("an invalid FRIDAY_RUN_ID is ignored", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: "../bad id" };
    const out = rs.begin({ by: "setup", root, env, now: NOW });
    expect(out.runId).toMatch(/^setup-/);
    expect(env["FRIDAY_RUN_ID"]).toBe(out.runId);
  });

  it("writes atomically and leaves no tmp file", () => {
    rs.begin({ by: "build", root, runId: "build-aaaa1111", env: {}, now: NOW });
    rs.mark("setup", { state: "done" }, { root, runId: "build-aaaa1111", now: NOW });
    expect(fs.readdirSync(path.dirname(file())).filter((n) => n.includes(".tmp"))).toEqual([]);
  });

  it("never throws on bad input", () => {
    expect(() => rs.read({ root: path.join(root, "nope", "\0x") })).not.toThrow();
    expect(rs.mark(undefined, undefined, { root })).toBe(false);
    expect(rs.ran(undefined, { root })).toBeNull();
  });

  it("CLI begin prints the id, mark and ran use the shared id", () => {
    const begin = cli(["begin", "--by", "build", "--run-id", "build-feed0001"]);
    expect(begin.status).toBe(0);
    expect(begin.stdout.trim()).toBe("build-feed0001");
    const env = { FRIDAY_RUN_ID: "build-feed0001" };
    expect(cli(["ran", "setup"], env).status).toBe(1);
    expect(cli(["mark", "setup", "--state", "done", "--exit", "0"], env).status).toBe(0);
    expect(cli(["ran", "setup"], env).status).toBe(0);
    expect(cli(["ran", "setup"], { FRIDAY_RUN_ID: "build-other999" }).status).toBe(1);
    expect(cli(["mark", "doctor", "--state", "done", "--mode", "once"], env).status).toBe(0);
    const shown = JSON.parse(cli(["show"], env).stdout);
    expect(shown.steps.doctor.mode).toBe("once");
    expect(shown.steps.setup.exit).toBe(0);
  });

  it("the first call of setup makes the whole FRIDAY folder, before there is any Python, and prints only the id", () => {
    const contract = require("../../electron/friday-contract.cjs");
    const move = require("../../electron/root-move.cjs");
    const home = path.join(root, "मेरा FRIDAY & App (1)");
    fs.mkdirSync(home);
    // He left this folder in Settings once: setup in it makes it the FRIDAY folder again.
    move.settle(home, root);
    const begin = spawnSync(
      process.execPath,
      [SCRIPT, "begin", "--by", "setup", "--run-id", "setup-feed0001", "--root", home],
      { encoding: "utf8", env: { ...process.env, PATH: "" } },
    );
    expect(begin.status).toBe(0);
    expect(begin.stdout.trim()).toBe("setup-feed0001");
    expect(begin.stderr).toBe("");
    for (const rel of contract.requiredFolders())
      expect(fs.existsSync(path.join(home, rel)), rel).toBe(true);
    expect(fs.existsSync(path.join(home, contract.FOLDERS_TEXT))).toBe(true);
    expect(move.follow(home)).toBe(home);
    // Doctor only joins a run: it makes nothing.
    cli(["begin", "--by", "doctor"]);
    expect(fs.existsSync(path.join(root, "library"))).toBe(false);
    // A folder that cannot be made stops nothing.
    fs.writeFileSync(path.join(root, "file"), "x");
    expect(rs.prepareFolder(path.join(root, "file", "below"))).toBe(true);
  });

  it("CLI exits 0 on junk and ran exits 1 without an id", () => {
    expect(cli(["bogus"]).status).toBe(0);
    expect(cli(["mark", "bogus", "--state", "done"]).status).toBe(0);
    expect(cli(["ran", "setup"]).status).toBe(1);
    expect(cli(["show"]).status).toBe(0);
  });
});

/**
 * FRIDAY - the shared update record, the update lock and the build id (electron/update-record.cjs), and how the three
 * ways of updating use them. Real files in throwaway folders under the OS temp folder, real git for the build info.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const rec = require_(path.join(base, "electron/update-record.cjs"));
const su = require_(path.join(base, "electron/source-update.cjs"));
const importer = require_(path.join(base, "electron/importer.cjs"));
const pipeline = require_(path.join(base, "scripts/build-pipeline.cjs"));
const updateGit = require_(path.join(base, "scripts/update-git.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-record-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));
let n = 0;
const folder = () => {
  const dir = path.join(sandbox, `r${(n += 1)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=owner",
      "-c",
      "user.email=owner@users.noreply.github.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
function checkout() {
  const dir = folder();
  git(dir, "init", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "chore: seed");
  return dir;
}

describe("update record", () => {
  it("writes one atomic file with the schema, the fields and a history entry", () => {
    const root = folder();
    const r = rec.recordUpdate(root, {
      updatedBy: "cmd",
      sourceCommit: "a".repeat(40),
      branch: "main",
      version: "1.2.5.8",
      localChanges: ["src/x.ts"],
    });
    expect(r.ok).toBe(true);
    const file = path.join(root, "system", "update-record.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved).toMatchObject({
      schemaVersion: 1,
      updatedBy: "cmd",
      sourceCommit: "a".repeat(40),
      branch: "main",
      version: "1.2.5.8",
      builtCommit: "",
      buildId: "",
      installerSha256: "",
      installerPath: "",
      localChanges: ["src/x.ts"],
    });
    expect(typeof saved.updatedAt).toBe("string");
    expect(saved.history).toHaveLength(1);
    expect(fs.readdirSync(path.join(root, "system")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("merges only the keys a path names and keeps the other path's facts", () => {
    const root = folder();
    rec.recordUpdate(root, { updatedBy: "build", builtCommit: "b".repeat(40), buildId: "b-1" });
    rec.recordUpdate(root, { updatedBy: "in-app", sourceCommit: "c".repeat(40) });
    const now = rec.readRecord(root);
    expect(now).toMatchObject({
      updatedBy: "in-app",
      sourceCommit: "c".repeat(40),
      builtCommit: "b".repeat(40),
      buildId: "b-1",
    });
    expect(now.history.map((h: { updatedBy: string }) => h.updatedBy)).toEqual(["build", "in-app"]);
  });

  it("keeps the last ten history entries", () => {
    const root = folder();
    for (let i = 0; i < 14; i += 1) rec.recordUpdate(root, { updatedBy: "cmd", version: `v${i}` });
    const { history } = rec.readRecord(root);
    expect(history).toHaveLength(10);
    expect(history[0].version).toBe("v4");
    expect(history[9].version).toBe("v13");
  });

  it("rebuilds a corrupt or wrong-shaped record and is never fatal", () => {
    const root = folder();
    const file = path.join(root, "system", "update-record.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json");
    expect(rec.readRecord(root)).toMatchObject({ schemaVersion: 1, history: [], sourceCommit: "" });
    expect(rec.recordUpdate(root, { updatedBy: "self", localChanges: ["skills/a"] }).ok).toBe(true);
    expect(rec.readRecord(root).updatedBy).toBe("self");
    fs.writeFileSync(file, "[1,2]");
    fs.rmSync(`${file}.bak`, { force: true });
    expect(rec.readRecord(root).history).toEqual([]);
    expect(
      rec.normalizeRecord({ updatedBy: "robot", history: "x", localChanges: [1, "a"] }),
    ).toMatchObject({
      updatedBy: "",
      history: [],
      localChanges: ["a"],
    });
  });

  it("does not create a folder that is not there and reports instead of throwing", () => {
    const missing = path.join(sandbox, "nope");
    expect(rec.recordUpdate(missing, { updatedBy: "cmd" }).ok).toBe(false);
    expect(fs.existsSync(missing)).toBe(false);
    expect(rec.readRecord(missing).schemaVersion).toBe(1);
  });
});

describe("update lock", () => {
  const lockPath = (root: string) => path.join(root, "system", "update.lock");

  it("is exclusive: a second holder is refused with who holds it, and release frees it", () => {
    const root = folder();
    const first = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(first.ok).toBe(true);
    const holder = JSON.parse(fs.readFileSync(lockPath(root), "utf8"));
    expect(holder).toMatchObject({ pid: process.pid, who: "cmd" });
    expect(typeof holder.startedAt).toBe("number");
    expect(typeof holder.heartbeatAt).toBe("number");
    const second = rec.acquireUpdateLock(root, "in-app", { heartbeat: false });
    expect(second.ok).toBe(false);
    first.release();
    expect(fs.existsSync(lockPath(root))).toBe(false);
    const third = rec.acquireUpdateLock(root, "in-app", { heartbeat: false });
    expect(third.ok).toBe(true);
    third.release();
    third.release(); // idempotent
  });

  it("refuses a holder in another live process until it is stale", () => {
    const root = folder();
    fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
    const t0 = 1_000_000;
    fs.writeFileSync(
      lockPath(root),
      JSON.stringify({ pid: 4242, who: "self", token: "x", startedAt: t0, heartbeatAt: t0 }),
    );
    const alive = () => true;
    const busy = rec.acquireUpdateLock(root, "cmd", {
      now: () => t0 + 60_000,
      alive,
      heartbeat: false,
    });
    expect(busy.ok).toBe(false);
    expect(busy.message).toContain("self");
    // a live process that stopped beating for more than ten minutes
    const taken = rec.acquireUpdateLock(root, "cmd", {
      now: () => t0 + rec.HEARTBEAT_STALE_MS + 1,
      alive,
      heartbeat: false,
    });
    expect(taken.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath(root), "utf8")).who).toBe("cmd");
    taken.release();
  });

  it("takes over the lock of a process that is gone", () => {
    const root = folder();
    fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
    fs.writeFileSync(
      lockPath(root),
      JSON.stringify({
        pid: 999999,
        who: "in-app",
        token: "dead",
        startedAt: Date.now(),
        heartbeatAt: Date.now(),
      }),
    );
    const taken = rec.acquireUpdateLock(root, "cmd", { alive: () => false, heartbeat: false });
    expect(taken.ok).toBe(true);
    taken.release();
    expect(fs.readdirSync(path.join(root, "system"))).toEqual([]);
  });

  it("keeps two real processes out of the update together, also when holders die without releasing", async () => {
    const root = folder();
    const worker = path.join(folder(), "worker.cjs");
    // Each process takes the lock, checks nobody else is inside, and every other cycle dies holding it.
    fs.writeFileSync(
      worker,
      `const fs = require("fs"), path = require("path");
const rec = require(${JSON.stringify(path.join(base, "electron/update-record.cjs"))});
const root = process.argv[2], inside = path.join(root, "inside.txt");
let got = 0, clash = 0;
for (let i = 0; i < 30; i += 1) {
  const lock = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
  if (lock.ok) {
    got += 1;
    if (fs.existsSync(inside)) clash += 1;
    fs.writeFileSync(inside, String(process.pid));
    const t = Date.now(); while (Date.now() - t < 3) {}
    if (!fs.existsSync(inside) || fs.readFileSync(inside, "utf8") !== String(process.pid)) clash += 1;
    fs.rmSync(inside, { force: true });
    if (got % 2 === 0) { console.log(JSON.stringify({ got, clash })); process.exit(0); }
    lock.release();
  }
  const t = Date.now(); while (Date.now() - t < 2) {}
}
console.log(JSON.stringify({ got, clash }));
`,
    );
    const totals = { got: 0, clash: 0 };
    for (let wave = 0; wave < 4; wave += 1) {
      const results = await Promise.all(
        Array.from(
          { length: 6 },
          () =>
            new Promise<{ got: number; clash: number }>((resolve, reject) => {
              const child = spawn(process.execPath, [worker, root], {
                stdio: ["ignore", "pipe", "pipe"],
              });
              let out = "";
              let err = "";
              child.stdout.on("data", (d) => (out += d));
              child.stderr.on("data", (d) => (err += d));
              child.on("close", () =>
                out.trim() ? resolve(JSON.parse(out.trim())) : reject(new Error(err)),
              );
            }),
        ),
      );
      for (const r of results) {
        totals.got += r.got;
        totals.clash += r.clash;
      }
    }
    expect(totals.got).toBeGreaterThan(0);
    expect(totals.clash).toBe(0);
  }, 60_000);

  it("treats a Windows delete-pending refusal (EPERM) of the lock file as contention, never as a free lock", () => {
    const root = folder();
    let tries = 0;
    const flaky = (file: string, flags: string) => {
      tries += 1;
      if (tries <= 3)
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      return fs.openSync(file, flags);
    };
    const lock = rec.acquireUpdateLock(root, "cmd", { heartbeat: false, open: flaky });
    expect(lock.ok).toBe(true);
    expect(lock.unlocked).toBe(false); // the lock was really taken once the file was free again
    expect(fs.existsSync(lockPath(root))).toBe(true);
    lock.release();

    const stuck = () => {
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    };
    const refused = rec.acquireUpdateLock(root, "cmd", { heartbeat: false, open: stuck });
    expect(refused.ok).toBe(false); // writable folder, lock never obtainable: refuse, do not run unlocked
    expect(refused.reason).toBe("contended");
  });

  it("never removes a lock somebody else made fresh while a stale one was being taken over", () => {
    const root = folder();
    const file = lockPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const dead = { pid: 999999, who: "cmd", token: "dead", startedAt: 1, heartbeatAt: 1 };
    fs.writeFileSync(file, JSON.stringify(dead));
    // After the stale lock was judged, a live holder replaced it: the takeover must leave that one alone.
    const at = Date.now();
    const live = { pid: process.pid, who: "in-app", token: "live", startedAt: at, heartbeatAt: at };
    let judged = false;
    const taken = rec.acquireUpdateLock(root, "cmd", {
      heartbeat: false,
      alive: (pid: number) => {
        if (!judged) {
          judged = true;
          fs.writeFileSync(file, JSON.stringify(live)); // the swap happens between judging and taking over
        }
        return pid === process.pid;
      },
    });
    expect(taken.ok).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).token).toBe("live");
    expect(fs.existsSync(`${file}.takeover`)).toBe(false);
  });

  it("names its own state files, the lock included, so the data guard of update:root skips them", () => {
    for (const name of [
      "system/update-record.json",
      "system/update-record.json.bak",
      "system/update-archive.json",
      "system/update-archive.json.bak",
      "system/update.lock",
      "system/update.lock.takeover",
    ])
      expect(rec.STATE_FILE_PATTERN.test(name), name).toBe(true);
    expect(rec.STATE_FILE_PATTERN.test("system/update-notes.txt")).toBe(false);
    expect(rec.STATE_FILE_PATTERN.test("system/other/update.lock")).toBe(false);
  });

  it("judges a lock written on another PC by its heartbeat, never by a process id that means nothing here", () => {
    const root = folder();
    fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
    const t0 = 1_000_000;
    fs.writeFileSync(
      lockPath(root),
      JSON.stringify({
        pid: 999999,
        who: "in-app",
        token: "far",
        host: "SOME-OTHER-PC",
        startedAt: t0,
        heartbeatAt: t0,
      }),
    );
    const never = () => false; // this PC has no such process, which says nothing about the other PC
    const busy = rec.acquireUpdateLock(root, "cmd", {
      now: () => t0 + 60_000,
      alive: never,
      heartbeat: false,
    });
    expect(busy.ok).toBe(false);
    const taken = rec.acquireUpdateLock(root, "cmd", {
      now: () => t0 + rec.HEARTBEAT_STALE_MS + 1,
      alive: never,
      heartbeat: false,
    });
    expect(taken.ok).toBe(true);
    taken.release();
  });

  it("takes over an unreadable lock only after a short grace", () => {
    const root = folder();
    fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
    fs.writeFileSync(lockPath(root), "");
    expect(rec.acquireUpdateLock(root, "cmd", { heartbeat: false }).ok).toBe(false);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath(root), old, old);
    const taken = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(taken.ok).toBe(true);
    taken.release();
  });

  it("touch refreshes the heartbeat and never writes into another holder's lock", () => {
    const root = folder();
    let clock = 5_000;
    const mine = rec.acquireUpdateLock(root, "cmd", { now: () => clock, heartbeat: false });
    clock = 9_000;
    expect(mine.touch()).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath(root), "utf8")).heartbeatAt).toBe(9_000);
    fs.writeFileSync(lockPath(root), JSON.stringify({ pid: 1, who: "x", token: "other" }));
    expect(mine.touch()).toBe(false);
    mine.release();
    expect(JSON.parse(fs.readFileSync(lockPath(root), "utf8")).token).toBe("other"); // not ours: left alone
  });

  it("withUpdateLock runs the work, reports a busy lock without running, and releases on an error", async () => {
    const root = folder();
    const ran: string[] = [];
    const value = await rec.withUpdateLock(root, "in-app", async () => (ran.push("a"), 7), {
      heartbeat: false,
    });
    expect(value).toBe(7);
    expect(fs.existsSync(lockPath(root))).toBe(false);

    const held = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
    const busy = await rec.withUpdateLock(root, "in-app", async () => ran.push("never"), {
      heartbeat: false,
    });
    expect(busy).toMatchObject({ busy: true });
    expect(busy.message).toContain("cmd");
    held.release();

    await expect(
      rec.withUpdateLock(
        root,
        "self",
        async () => {
          throw new Error("boom");
        },
        { heartbeat: false },
      ),
    ).rejects.toThrow("boom");
    expect(fs.existsSync(lockPath(root))).toBe(false);
    expect(ran).toEqual(["a"]);
  });

  it("keepWhen leaves the lock for the dead-process takeover when an installer takes over", async () => {
    const root = folder();
    await rec.withUpdateLock(root, "in-app", async () => ({ ok: true, launched: "Setup.exe" }), {
      heartbeat: false,
      keepWhen: (r: { launched?: string }) => Boolean(r.launched),
    });
    expect(fs.existsSync(lockPath(root))).toBe(true);
    // the process that held it is gone: the next update takes over
    const next = rec.acquireUpdateLock(root, "cmd", { alive: () => false, heartbeat: false });
    expect(next.ok).toBe(true);
    next.release();
  });

  it("a folder that cannot hold a lock runs unlocked, as before", () => {
    const root = folder();
    fs.writeFileSync(path.join(root, "system"), "a file where the folder should be");
    const lock = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(lock).toMatchObject({ ok: true, unlocked: true });
    lock.release();
  });
});

describe("build info and the stale-build check", () => {
  it("describes the commit, the dirty flag, a build id of commit and UTC time, and the version", () => {
    const dir = checkout();
    const head = git(dir, "rev-parse", "HEAD");
    const clean = updateGit.makeBuildInfo({
      root: dir,
      version: "1.2.5.8",
      now: () => new Date("2026-12-11T10:20:30.456Z"),
    });
    expect(clean).toMatchObject({
      commit: head,
      branch: "main",
      dirty: false,
      version: "1.2.5.8",
      buildId: `${head.slice(0, 12)}-20261211T102030Z`,
      builtAt: "2026-12-11T10:20:30.456Z",
      installerSha256: null,
    });
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    expect(updateGit.makeBuildInfo({ root: dir }).dirty).toBe(true);
    const nogit = updateGit.makeBuildInfo({
      root: folder(),
      now: () => new Date("2026-12-11T00:00:00Z"),
    });
    expect(nogit).toMatchObject({ commit: "", dirty: false, buildId: "nogit-20261211T000000Z" });
  });

  it("a folder with no .git names the commit of its downloaded archive (record first, then the baseline)", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const other = "fedcba9876543210fedcba9876543210fedcba98";
    const at = () => new Date("2026-12-11T00:00:00Z");
    const baselineOnly = folder();
    fs.mkdirSync(path.join(baselineOnly, "system"));
    fs.writeFileSync(
      path.join(baselineOnly, "system", "update-archive.json"),
      JSON.stringify({ commit: sha, branch: "main", at: "x", files: { "a.txt": "00" } }),
    );
    expect(fs.existsSync(path.join(baselineOnly, "system", "update-record.json"))).toBe(false);
    const fromBaseline = updateGit.makeBuildInfo({ root: baselineOnly, now: at });
    expect(fromBaseline).toMatchObject({
      commit: sha,
      branch: "main",
      source: "archive",
      buildId: `${sha.slice(0, 12)}-20261211T000000Z`,
    });
    // The record survives a nogit build that overwrote it with an empty commit: the baseline still names the archive.
    rec.recordUpdate(baselineOnly, { updatedBy: "build", sourceCommit: "", branch: "" });
    expect(updateGit.makeBuildInfo({ root: baselineOnly, now: at })).toMatchObject({
      commit: sha,
      source: "archive",
    });
    // The record wins when both name a commit.
    rec.recordUpdate(baselineOnly, {
      updatedBy: "update-root",
      sourceCommit: other,
      branch: "dev",
    });
    expect(updateGit.makeBuildInfo({ root: baselineOnly, now: at })).toMatchObject({
      commit: other,
      branch: "dev",
      source: "archive",
    });
    // A git checkout is measured with git and carries no archive marker.
    expect(updateGit.makeBuildInfo({ root: checkout() })).not.toHaveProperty("source");
  });

  it("an unreadable or malformed baseline and no record stay nogit", () => {
    const at = () => new Date("2026-12-11T00:00:00Z");
    const dir = folder();
    expect(updateGit.makeBuildInfo({ root: dir, now: at })).toMatchObject({
      commit: "",
      buildId: "nogit-20261211T000000Z",
    });
    expect(updateGit.makeBuildInfo({ root: dir, now: at })).not.toHaveProperty("source");
    fs.mkdirSync(path.join(dir, "system"));
    const file = path.join(dir, "system", "update-archive.json");
    for (const body of [
      "{ not json",
      JSON.stringify({ commit: "main", branch: "main" }),
      JSON.stringify({ commit: "g".repeat(40) }),
      JSON.stringify(["x"]),
    ]) {
      fs.writeFileSync(file, body);
      const info = updateGit.makeBuildInfo({ root: dir, now: at });
      expect(info.commit).toBe("");
      expect(info.buildId).toBe("nogit-20261211T000000Z");
    }
  });

  it("build-info.json records which packages it shipped: lock hash, Electron, when checked and by whom", () => {
    const dir = folder();
    const lock = JSON.stringify({ packages: { "node_modules/electron": { version: "45.7.0" } } });
    fs.writeFileSync(path.join(dir, "package-lock.json"), lock);
    fs.mkdirSync(path.join(dir, "runtime"));
    fs.writeFileSync(
      path.join(dir, "runtime", "setup-ledger.json"),
      JSON.stringify({
        schema: 1,
        items: {
          "npm-direct-deps": {
            checkedAt: "2026-12-14T00:00:00.000Z",
            by: "update",
            state: "verified",
          },
        },
      }),
    );
    const info = updateGit.makeBuildInfo({ root: dir, version: "1" });
    expect(info.packages.lockSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(info.packages.lockSha256).toBe(
      require_("node:crypto").createHash("sha256").update(lock).digest("hex"),
    );
    expect(info.packages).toMatchObject({
      electron: "45.7.0",
      newestChecked: "2026-12-14T00:00:00.000Z",
      by: "update",
    });
    // Nothing readable: the keys are there, empty, and the build info still stands.
    const bare = updateGit.makeBuildInfo({ root: folder(), version: "1" });
    expect(bare.packages).toEqual({ lockSha256: "", electron: "", newestChecked: "", by: "" });
  });

  it("the build writes both copies, the installer hash only on the outer one, and the record", () => {
    const dir = checkout();
    fs.mkdirSync(path.join(dir, "resources"));
    fs.mkdirSync(path.join(dir, "release"));
    const info = pipeline.writeBuildInfoBefore({ root: dir, version: "1.2.5.8" });
    const inner = JSON.parse(
      fs.readFileSync(path.join(dir, "resources", "build-info.json"), "utf8"),
    );
    expect(inner).toEqual(info);
    expect(inner.installerSha256).toBeNull();
    fs.writeFileSync(path.join(dir, "release", "FRIDAY-Setup-1.2.5.8.exe"), "installer bytes");
    const outer = pipeline.writeBuildInfoAfter({ root: dir, info, version: "1.2.5.8", env: {} });
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, "release", "build-info.json"), "utf8"),
    );
    expect(written.installerSha256).toBe(outer.installerSha256);
    expect(written.installerSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(written.buildId).toBe(info.buildId);
    expect(rec.readRecord(dir)).toMatchObject({
      updatedBy: "build",
      builtCommit: info.commit,
      buildId: info.buildId,
      version: "1.2.5.8",
      installerSha256: written.installerSha256,
    });
  });

  it("hosted CI writes the build info but never the record", () => {
    const dir = checkout();
    fs.mkdirSync(path.join(dir, "release"));
    const info = pipeline.writeBuildInfoBefore({ root: dir, version: "1.2.5.8" });
    pipeline.writeBuildInfoAfter({ root: dir, info, version: "1.2.5.8", env: { CI: "true" } });
    expect(fs.existsSync(path.join(dir, "release", "build-info.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "system", "update-record.json"))).toBe(false);
  });

  const A = "a".repeat(40);
  const B = "b".repeat(40);
  it("staleBuild truth table", () => {
    const empty = rec.normalizeRecord(null);
    const cases: [string, Record<string, unknown>, string][] = [
      ["same commit", { head: A, built: { commit: A, buildId: "x" }, record: empty }, "current"],
      [
        "short vs full sha",
        { head: A, built: { commit: A.slice(0, 12) }, record: empty },
        "current",
      ],
      ["root moved on", { head: B, built: { commit: A }, record: empty }, "stale"],
      [
        "installed copy wins over the folder's build",
        { head: B, installed: { commit: B }, built: { commit: A }, record: empty },
        "current",
      ],
      [
        "packaged build older than the folder",
        { head: B, installed: { commit: A }, record: empty },
        "stale",
      ],
      ["no build known", { head: A, record: empty }, "unknown"],
      ["no head known", { built: { commit: A }, record: empty }, "unknown"],
      ["record only", { head: B, record: { ...empty, builtCommit: A } }, "stale"],
      [
        "head from the record when there is no git",
        { record: { ...empty, sourceCommit: B, builtCommit: A } },
        "stale",
      ],
      [
        "too short to compare",
        { head: "abc", built: { commit: "abc" }, record: empty },
        "unknown-or-stale",
      ],
    ];
    for (const [name, input, want] of cases) {
      const got = rec.staleBuild({ root: undefined, ...input }).state;
      if (want === "unknown-or-stale") expect(["stale", "unknown"], name).toContain(got);
      else expect(got, name).toBe(want);
    }
    expect(
      rec.staleBuild({ head: A, built: { commit: A, dirty: true }, record: empty }),
    ).toMatchObject({
      state: "current",
      dirtyBuild: true,
    });
  });

  it("staleBuild reads git HEAD, release/build-info.json and the record from the folder", () => {
    const dir = checkout();
    expect(rec.staleBuild({ root: dir }).state).toBe("unknown");
    fs.mkdirSync(path.join(dir, "release"));
    const info = updateGit.makeBuildInfo({ root: dir, version: "1" });
    rec.writeBuildInfo(path.join(dir, "release", "build-info.json"), info);
    expect(rec.staleBuild({ root: dir }).state).toBe("current");
    expect(rec.staleLine({ root: dir })).toBe("");
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    git(dir, "commit", "-am", "fix: next");
    expect(rec.staleBuild({ root: dir }).state).toBe("stale");
    expect(rec.staleLine({ root: dir })).toBe(
      "Your installed FRIDAY is older than this folder: run npm run build:win, then the Setup EXE",
    );
  });

  it("startupNote names the packaged build and the folder; an older build gives nothing", async () => {
    const dir = checkout();
    const resources = folder();
    expect(await rec.startupNote({ root: dir, resourcesDir: resources })).toBe("");
    const info = updateGit.makeBuildInfo({ root: dir, version: "1" });
    rec.writeBuildInfo(path.join(resources, "build-info.json"), info);
    expect(await rec.startupNote({ root: dir, resourcesDir: resources })).toContain(
      `build ${info.buildId}`,
    );
    expect(await rec.startupNote({ root: dir, resourcesDir: resources })).toContain("current");
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    git(dir, "commit", "-am", "fix: next");
    expect(await rec.startupNote({ root: dir, resourcesDir: resources })).toContain(
      "older than this folder",
    );
  });
});

describe("the in-app source apply takes the shared lock and writes the record", () => {
  const tag = "v1";
  const fakeImporter = (applied = 2) => ({
    applyImport: async () => ({ ok: true, applied, areas: ["src"], backup: "", preserved: 0 }),
  });
  const scan = (dir: string) => {
    const staging = path.join(dir, "updates", "import-x");
    fs.mkdirSync(path.join(staging, "src"), { recursive: true });
    fs.writeFileSync(path.join(staging, "src", "a.txt"), "a");
    return { staging, contentRoot: staging };
  };

  it("refuses while another update holds the lock, with the same result shape", async () => {
    const root = folder();
    const held = rec.acquireUpdateLock(root, "cmd", { heartbeat: false });
    const result = await su.applyStaged({ root, importer: fakeImporter(), scan: scan(root), tag });
    expect(result).toMatchObject({ ok: false, applied: false, needsSetup: false });
    expect(result.error).toContain("cmd");
    held.release();
  });

  it("applies unchanged, writes updatedBy in-app and frees the lock", async () => {
    const root = folder();
    const result = await su.applyStaged({ root, importer: fakeImporter(), scan: scan(root), tag });
    expect(result).toMatchObject({ ok: true, applied: true, count: 2 });
    expect(rec.readRecord(root).updatedBy).toBe("in-app");
    expect(fs.existsSync(path.join(root, "system", "update.lock"))).toBe(false);
  });

  it("never lays a source archive over a Git checkout: it points at npm run update:root and changes nothing", async () => {
    const root = checkout();
    let applied = false;
    const before = git(root, "rev-parse", "HEAD");
    const result = await su.applyStaged({
      root,
      importer: {
        applyImport: async () => {
          applied = true;
          return { ok: true, applied: 1, areas: [], backup: "", preserved: 0 };
        },
      },
      scan: scan(root),
      tag,
    });
    expect(result).toMatchObject({ ok: false, applied: false, sourceUpdateBlocked: true });
    expect(result.error).toContain("npm run update:root");
    expect(applied).toBe(false);
    expect(git(root, "rev-parse", "HEAD")).toBe(before);
    expect(fs.existsSync(path.join(root, "system", "update.lock"))).toBe(false);
  });

  it("a failed apply writes no record and still frees the lock", async () => {
    const root = folder();
    const result = await su.applyStaged({
      root,
      importer: { applyImport: async () => ({ ok: false, error: "nope" }) },
      scan: scan(root),
      tag,
    });
    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(root, "system", "update-record.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, "system", "update.lock"))).toBe(false);
  });
});

describe("the wiring that cannot run here", () => {
  const read = (rel: string) => fs.readFileSync(path.join(base, rel), "utf8");

  it("the app's release install runs under the lock and records the hand-over", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(/withUpdateLock\(\s*root,\s*"in-app"/);
    expect(main).toContain("keepWhen");
    expect(main.match(/noteInAppUpdate\(root, \{/g)?.length).toBe(2); // Setup and Portable hand-overs
    expect(main).toContain("startupNote");
  });

  it("the assistant's own change takes the lock as 'self' and records its files", () => {
    const self = read("electron/self-maintenance.cjs");
    expect(self).toContain('acquireUpdateLock(root, "self")');
    expect(self).toContain('updatedBy: "self"');
    expect(self).toContain("lock.release({ keep: installerLaunched })");
  });

  it("Doctor says it as information only, never as a row or a blocker", () => {
    const doctor = read("scripts/doctor.cjs");
    expect(doctor).toContain("update-record.cjs");
    expect(doctor).toMatch(/Info: \$\{older\}/);
  });

  it("packaged resources carry build-info.json and it is not source", () => {
    const { classOf, packList } = require_("../../electron/friday-contract.cjs") as {
      classOf: (rel: string) => { kind: string };
      packList: (top: string) => string[];
    };
    const matcher = (
      require_("../../electron/importer.cjs") as {
        gitignoreMatcher: (root: string) => (rel: string) => boolean;
      }
    ).gitignoreMatcher(base);
    for (const rel of [
      "resources/build-info.json",
      "system/update-record.json",
      "system/update-record.json.bak",
      "system/update.lock",
      "system/update.lock.123",
      "system/update-archive.json",
      "system/update-archive.json.stale",
    ]) {
      expect(classOf(rel).kind, rel).toBe("generated");
      expect(matcher(rel), rel).toBe(true);
    }
    expect(packList("resources")).toContain("build-info.json");
    expect(read("scripts/build-pipeline.cjs")).toContain("writeBuildInfoBefore");
  });
});

describe("the app side reads git without spawning", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const other = "89abcdef0123456789abcdef0123456789abcdef";
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };

  it("electron/update-record.cjs holds no synchronous process spawn", () => {
    const source = fs.readFileSync(path.join(base, "electron/update-record.cjs"), "utf8");
    expect(source).not.toMatch(/spawnSync|execFileSync|execSync/);
  });

  it("reads a branch from its loose ref and from packed-refs", () => {
    const dir = folder();
    write(path.join(dir, ".git", "HEAD"), "ref: refs/heads/fix/x\n");
    write(path.join(dir, ".git", "refs", "heads", "fix", "x"), `${sha}\n`);
    expect(rec.readHead(dir)).toEqual({ commit: sha, branch: "fix/x" });
    fs.rmSync(path.join(dir, ".git", "refs"), { recursive: true });
    write(
      path.join(dir, ".git", "packed-refs"),
      `# pack-refs\n${other} refs/heads/main\n${sha} refs/heads/fix/x\n^${other}\n`,
    );
    expect(rec.readHead(dir)).toEqual({ commit: sha, branch: "fix/x" });
  });

  it("reads a detached HEAD with no branch, and an unborn branch as empty", () => {
    const dir = folder();
    write(path.join(dir, ".git", "HEAD"), `${sha}\n`);
    expect(rec.readHead(dir)).toEqual({ commit: sha, branch: "" });
    write(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    expect(rec.readHead(dir)).toEqual({ commit: "", branch: "" });
  });

  it("follows a worktree .git file to its git dir and the common dir for refs", () => {
    const dir = folder();
    const common = path.join(folder(), "main.git");
    const gitDir = path.join(common, "worktrees", "w1");
    write(path.join(dir, ".git"), `gitdir: ${gitDir}\n`);
    write(path.join(gitDir, "HEAD"), "ref: refs/heads/upgrade/y\n");
    write(path.join(gitDir, "commondir"), "../..\n");
    write(path.join(common, "refs", "heads", "upgrade", "y"), `${other}\n`);
    expect(rec.readHead(dir)).toEqual({ commit: other, branch: "upgrade/y" });
  });

  it("answers empty for a folder with no .git, and agrees with real git", async () => {
    expect(rec.readHead(folder())).toEqual({ commit: "", branch: "" });
    expect(rec.readHead("")).toEqual({ commit: "", branch: "" });
    const dir = checkout();
    expect(rec.readHead(dir)).toEqual({ commit: git(dir, "rev-parse", "HEAD"), branch: "main" });
    expect((await rec.gitStateAsync(dir)).changed).toEqual([]);
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    expect(await rec.gitStateAsync(dir)).toMatchObject({ branch: "main", changed: ["a.txt"] });
    expect(await rec.gitStateAsync(folder())).toEqual({ commit: "", branch: "", changed: [] });
  });
});

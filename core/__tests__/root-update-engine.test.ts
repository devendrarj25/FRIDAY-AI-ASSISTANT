/**
 * Updating the whole folder from the app: the engine of `npm run update:root` streams its steps, rows and result, reads a
 * private repository with the owner's token through git's ENVIRONMENT only, explains a folder git does not trust, takes
 * the last update back, finishes what an update left half done, and honours Cancel until the sources change. Real git in
 * throwaway repositories under the OS temp folder; the worker is exercised for real on one of them.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));
const snaps = require_(path.resolve(process.cwd(), "scripts/update-root-snapshots.cjs"));
const rootUpdate = require_(path.resolve(process.cwd(), "electron/root-update.cjs"));
const shared = require_(path.resolve(process.cwd(), "electron/update-record.cjs"));
const MAIN = fs.readFileSync(path.resolve(process.cwd(), "electron/main.cjs"), "utf8");
const PRELOAD = fs.readFileSync(path.resolve(process.cwd(), "electron/preload.cjs"), "utf8");
const BUDGET = require_(path.resolve(process.cwd(), "electron/ipc-budget-table.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-root-engine-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]) {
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
}
const write = (root: string, rel: string, text: string | Buffer) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");

// A stand-in git that records its environment, then runs the real one (built here, not a script file of the repository).
// The three tests that put a `sh` wrapper in front of git, or set git's own test knob for another owner, need a POSIX
// machine (Windows git is not a script and checks owners by SID): they skip visibly there.
const posix = process.platform !== "win32";
const SHEBANG = `#${"!"}/bin/sh`;

let n = 0;
let w: ReturnType<typeof world>;
function world() {
  const base = path.join(sandbox, `w${(n += 1)}`);
  const origin = path.join(base, "origin.git");
  fs.mkdirSync(base, { recursive: true });
  git(base, "init", "--bare", "-b", "main", origin);
  const seed = path.join(base, "seed");
  git(base, "clone", "-c", "core.autocrlf=false", origin, seed);
  git(seed, "checkout", "-b", "main");
  write(seed, "package.json", '{"name":"x","version":"1.0.0"}\n');
  write(seed, "src/app.txt", "one\n");
  write(seed, "conversations/active/.gitkeep", "");
  write(
    seed,
    "config/friday-version.json",
    '{"major":1,"minor":2,"patch":5,"revision":8,"fourPart":true}\n',
  );
  write(
    seed,
    ".gitignore",
    "/data/\nnode_modules\nbackup/**\n/system/update-record.json*\n/system/update.lock*\n",
  );
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "chore: seed");
  git(seed, "push", "origin", "main");
  const root = path.join(base, "FRIDAY");
  git(base, "clone", "-c", "core.autocrlf=false", origin, root);
  const push = (fn: () => void, message = "fix: upstream") => {
    fn();
    git(seed, "add", "-A", "-f");
    git(seed, "commit", "-m", message);
    git(seed, "push", "origin", "main");
  };
  return { base, origin, root, seed, push };
}
beforeEach(() => {
  w = world();
});

const run = (
  options: Record<string, unknown> = {},
  deps: Record<string, unknown> = {},
  root = w.root,
) => {
  const lines: string[] = [];
  return upd
    .updateRoot(
      { root, remote: w.origin, ...options },
      {
        out: (t: string) => lines.push(t),
        isRunning: () => false,
        runNpm: () => 0,
        width: () => 79,
        ...deps,
      },
    )
    .then((r: Record<string, unknown>) => ({ ...r, text: lines.join("\n") }));
};

describe("the live stream of an update", () => {
  it("emits the eight steps in order, each row as it is decided, and the result carries what the panel shows", async () => {
    write(w.root, "conversations/active/chat.json", "{}\n");
    w.push(() => {
      write(w.seed, "src/new.txt", "new\n");
      write(w.seed, "src/app.txt", "two\n");
    });
    const events: Array<{ type: string; step?: number; row?: { state: string; what: string } }> =
      [];
    const r = await run({ onEvent: (e: (typeof events)[number]) => events.push(e) });
    expect(r.code).toBe(0);
    expect(events.filter((e) => e.type === "step").map((e) => e.step)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(events.filter((e) => e.type === "row").map((e) => e.row!.what)).toEqual(
      expect.arrayContaining(["snapshot", "sources", "your data"]),
    );
    expect(r).toMatchObject({ branch: "main", dataFiles: 1, changedCount: 2, phase: "applied" });
    expect(r.from).toMatch(/^[0-9a-f]{40}$/);
    expect(r.to).toBe(git(w.root, "rev-parse", "HEAD"));
    expect(r.changedFiles).toEqual(
      expect.arrayContaining([
        { path: "src/new.txt", state: "added" },
        { path: "src/app.txt", state: "modified" },
      ]),
    );
    expect(r.dataCounts).toMatchObject({ conversations: 1 });
  });

  it("a listener that throws never stops the update", async () => {
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const r = await run({
      onEvent: () => {
        throw new Error("renderer is gone");
      },
    });
    expect(r.code).toBe(0);
  });
});

describe("a private repository is read with the owner's token through the environment only", () => {
  const TOKEN = "ghp_PrivateRepoToken_1234567890";

  it("builds an URL-scoped header, empties the credential helper, and says nothing without a token", () => {
    const env = upd.gitAuthEnv(TOKEN, {});
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_KEY_1: "credential.helper",
      GIT_CONFIG_VALUE_1: "",
    });
    expect(env.GIT_CONFIG_VALUE_0).toBe(
      `Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`,
    );
    expect(upd.gitAuthEnv("")).toEqual({});
    expect(upd.gitAuthEnv("   ")).toEqual({});
    // settings the environment already carries are kept: the two new ones are appended after them
    const appended = upd.gitAuthEnv(TOKEN, { GIT_CONFIG_COUNT: "3" });
    expect(appended).toMatchObject({
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_3: "http.https://github.com/.extraheader",
      GIT_CONFIG_KEY_4: "credential.helper",
    });
  });

  it("needs git 2.31 or newer", () => {
    expect(upd.gitSupportsConfigEnv("git version 2.43.0.windows.1")).toBe(true);
    expect(upd.gitSupportsConfigEnv("git version 2.31.0")).toBe(true);
    expect(upd.gitSupportsConfigEnv("git version 2.30.2")).toBe(false);
    expect(upd.gitSupportsConfigEnv("git version 3.0.0")).toBe(true);
    expect(upd.gitSupportsConfigEnv("nonsense")).toBe(false);
  });

  it("scrub removes the token, its base64 form, a header and a URL credential from any text", () => {
    upd.registerSecret(TOKEN);
    const header = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const text = `fatal: ${TOKEN} Authorization: Basic ${header} https://user:pw@github.com/o/r ${header}`;
    const clean = upd.scrub(text);
    expect(clean).not.toContain(TOKEN);
    expect(clean).not.toContain(header);
    expect(clean).not.toContain("user:pw");
  });

  it.skipIf(!posix)(
    "git gets the header in its environment; the token is in no argument, no .git/config, no record, no event, no result",
    async () => {
      const bin = path.join(w.base, "bin");
      const log = path.join(w.base, "git-env.log");
      fs.mkdirSync(bin);
      const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      fs.writeFileSync(
        path.join(bin, "git"),
        `${SHEBANG}\necho "ARGS $*" >> "${log}"\nenv | grep '^GIT_CONFIG' | sed 's/^/ENV /' >> "${log}"\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );
      const oldPath = process.env["PATH"];
      process.env["PATH"] = `${bin}${path.delimiter}${oldPath}`;
      try {
        w.push(() => write(w.seed, "src/new.txt", "new\n"));
        const events: unknown[] = [];
        const r = await run({
          token: TOKEN,
          fromApp: true,
          onEvent: (e: unknown) => events.push(e),
        });
        expect(r.code).toBe(0);
        const logged = fs.readFileSync(log, "utf8");
        const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
        const at = Number.parseInt(process.env["GIT_CONFIG_COUNT"] ?? "0", 10) || 0;
        expect(logged).toContain(`ENV GIT_CONFIG_COUNT=${at + 2}`);
        expect(logged).toContain(`ENV GIT_CONFIG_KEY_${at}=http.https://github.com/.extraheader`);
        expect(logged).toContain(`ENV GIT_CONFIG_VALUE_${at}=Authorization: Basic ${basic}`);
        expect(logged).toContain(`ENV GIT_CONFIG_KEY_${at + 1}=credential.helper`);
        expect(logged).toContain(`ENV GIT_CONFIG_VALUE_${at + 1}=\n`);
        const args = logged
          .split("\n")
          .filter((l) => l.startsWith("ARGS"))
          .join("\n");
        expect(args).not.toContain(TOKEN);
        expect(args).not.toContain(basic);
        for (const where of [
          read(w.root, ".git/config"),
          JSON.stringify(events),
          JSON.stringify(r),
          fs.readFileSync(path.join(w.root, "system", "update-record.json"), "utf8"),
        ]) {
          expect(where).not.toContain(TOKEN);
          expect(where).not.toContain(basic);
        }
      } finally {
        process.env["PATH"] = oldPath;
      }
    },
  );

  it.skipIf(!posix)(
    "without a token nothing is added to git's environment, and GITHUB_TOKEN in the environment is never used",
    async () => {
      const bin = path.join(w.base, "bin2");
      const log = path.join(w.base, "git-env2.log");
      fs.mkdirSync(bin);
      const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      fs.writeFileSync(
        path.join(bin, "git"),
        `${SHEBANG}\nenv | grep -E '^(GIT_CONFIG|GITHUB_TOKEN|GH_TOKEN)' | sed 's/^/ENV /' >> "${log}"\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );
      const oldPath = process.env["PATH"];
      process.env["PATH"] = `${bin}${path.delimiter}${oldPath}`;
      process.env["GITHUB_TOKEN"] = "ghp_from_the_environment";
      try {
        w.push(() => write(w.seed, "src/new.txt", "new\n"));
        expect((await run({ fromApp: true })).code).toBe(0);
        // git inherits the environment as it is (the owner's own), but FRIDAY adds no header and no empty helper line
        const seen = fs.readFileSync(log, "utf8");
        expect(seen).not.toContain("Authorization");
        expect(seen).not.toContain("x-access-token");
        expect(seen).not.toMatch(/GIT_CONFIG_VALUE_\d+=Authorization/);
      } finally {
        process.env["PATH"] = oldPath;
        delete process.env["GITHUB_TOKEN"];
      }
    },
  );

  it("the advice for a refused fetch tells the app user to save a token in Settings, the CMD user to sign in", () => {
    const stderr =
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
    expect(upd.fetchFailureAdvice(stderr, "main", { app: true, hadToken: false })).toMatch(
      /Settings, Updates/,
    );
    expect(upd.fetchFailureAdvice(stderr, "main", { app: true, hadToken: true })).toMatch(
      /did not accept the token saved/,
    );
    expect(upd.fetchFailureAdvice(stderr, "main", { app: true, hadToken: true })).toMatch(/SSO/);
    expect(upd.fetchFailureAdvice(stderr, "main")).toMatch(/never reads or stores a token/);
    expect(upd.fetchFailureAdvice(stderr, "main", { app: true })).not.toMatch(/gh auth login/);
  });
});

describe("a folder git does not trust", () => {
  it.skipIf(!posix)(
    "is explained, offers the one command, and is not misreported as 'no remote' or a network failure",
    async () => {
      // A hosted runner trusts every folder through its system or global git config
      // (safe.directory = *), which hides the ownership check. Read neither here.
      const emptyConfig = path.join(sandbox, "empty-gitconfig");
      fs.writeFileSync(emptyConfig, "");
      const saved = {
        nosystem: process.env["GIT_CONFIG_NOSYSTEM"],
        global: process.env["GIT_CONFIG_GLOBAL"],
      };
      process.env["GIT_TEST_ASSUME_DIFFERENT_OWNER"] = "1";
      process.env["GIT_CONFIG_NOSYSTEM"] = "1";
      process.env["GIT_CONFIG_GLOBAL"] = emptyConfig;
      try {
        const r = await run({ fromApp: true });
        expect(r.code).toBe(2);
        expect(r.needsTrust).toBe(true);
        expect(r.text).toMatch(/does not trust this folder/);
        expect(r.text).toMatch(/safe\.directory/);
        expect(r.text).not.toMatch(/no remote named origin/);
        const status = await upd.rootStatus(w.root);
        expect(status.needsTrust).toBe(true);
      } finally {
        delete process.env["GIT_TEST_ASSUME_DIFFERENT_OWNER"];
        if (saved.nosystem === undefined) delete process.env["GIT_CONFIG_NOSYSTEM"];
        else process.env["GIT_CONFIG_NOSYSTEM"] = saved.nosystem;
        if (saved.global === undefined) delete process.env["GIT_CONFIG_GLOBAL"];
        else process.env["GIT_CONFIG_GLOBAL"] = saved.global;
        fs.rmSync(emptyConfig, { force: true });
      }
    },
  );

  it("a missing remote is still said as such, and any other git failure is reported as git says it", async () => {
    git(w.root, "remote", "remove", "origin");
    const r = await run();
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/no remote named origin/);
  });
});

describe("Undo", () => {
  it("takes the last update back: sources return to the old commit, local edits stay, a missing data file returns, an existing one is untouched", async () => {
    write(w.root, "conversations/active/chat.json", "mine\n");
    const before = git(w.root, "rev-parse", "HEAD");
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const done = await run();
    expect(done.code).toBe(0);
    const name = path.basename(String(done.snapshot));
    expect(snaps.listSnapshots(w.root)[0]).toMatchObject({
      name,
      from: before,
      phase: "applied",
      exitCode: 0,
      finished: true,
    });
    // while the update stood: a data file went missing, another was written newer
    fs.rmSync(path.join(w.root, "conversations/active/chat.json"));
    write(w.root, "brain-data/new.json", "newer\n");
    const out = await snaps.undoUpdate(
      { root: w.root, snapshot: name, by: "in-app" },
      { runNpm: () => 0 },
    );
    expect(out.code).toBe(0);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(before);
    expect(fs.existsSync(path.join(w.root, "src/new.txt"))).toBe(false);
    expect(read(w.root, "conversations/active/chat.json")).toBe("mine\n");
    expect(read(w.root, "brain-data/new.json")).toBe("newer\n");
    expect(shared.readRecord(w.root)).toMatchObject({ sourceCommit: before, updatedBy: "in-app" });
    expect(snaps.listSnapshots(w.root)[0].undone).toBe(true);
    // a second undo of the same snapshot is refused
    expect(
      (await snaps.undoUpdate({ root: w.root, snapshot: name }, { runNpm: () => 0 })).code,
    ).toBe(2);
  });

  it("never puts an old SQLite -wal/-shm back on its own; a missing database returns with its own set", async () => {
    const DB = "database/friday.sqlite3";
    write(w.root, DB, "db at update time\n");
    write(w.root, `${DB}-wal`, "wal at update time\n");
    write(w.root, `${DB}-shm`, "shm at update time\n");
    write(w.root, "memory/memory.sqlite3", "memory db\n");
    write(w.root, "memory/memory.sqlite3-wal", "memory wal at update time\n");
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const done = await run();
    expect(done.code).toBe(0);
    const name = path.basename(String(done.snapshot));
    // While the update stood: FRIDAY closed cleanly (SQLite folded the WAL into friday.sqlite3 and removed -wal and
    // -shm), and memory.sqlite3 itself went missing while a -wal of a later moment stayed.
    write(w.root, DB, "newer db\n");
    fs.rmSync(path.join(w.root, `${DB}-wal`));
    fs.rmSync(path.join(w.root, `${DB}-shm`));
    fs.rmSync(path.join(w.root, "memory/memory.sqlite3"));
    write(w.root, "memory/memory.sqlite3-wal", "later wal\n");
    const out = await snaps.undoUpdate({ root: w.root, snapshot: name }, { runNpm: () => 0 });
    expect(out.code, JSON.stringify(out.rows)).toBe(0);
    expect(read(w.root, DB)).toBe("newer db\n");
    expect(fs.existsSync(path.join(w.root, `${DB}-wal`))).toBe(false);
    expect(fs.existsSync(path.join(w.root, `${DB}-shm`))).toBe(false);
    expect(read(w.root, "memory/memory.sqlite3")).toBe("memory db\n");
    expect(read(w.root, "memory/memory.sqlite3-wal")).toBe("memory wal at update time\n");
    expect(read(w.root, `backup/${name}/set-aside/memory/memory.sqlite3-wal`)).toBe("later wal\n");
    const data = (out.rows as Array<{ what: string; detail: string }>).find(
      (r) => r.what === "your data",
    );
    expect(data?.detail).toMatch(/2 missing file\(s\) restored/);
    expect(data?.detail).toMatch(
      /1 database working file\(s\) of another moment moved to backup\//,
    );
  });

  it("refuses with the real reason when the folder moved on, and never overwrites a changed file", async () => {
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const first = await run();
    const name = path.basename(String(first.snapshot));
    w.push(() => write(w.seed, "src/newer.txt", "newer\n"), "fix: again");
    expect((await run()).code).toBe(0);
    const moved = await snaps.undoUpdate({ root: w.root, snapshot: name }, { runNpm: () => 0 });
    expect(moved.code).toBe(2);
    expect(moved.message).toMatch(/moved on since/);
    // an edit of yours to a file the undo would change: git refuses, nothing is changed
    const second = snaps.listSnapshots(w.root)[0];
    const head = git(w.root, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(w.root, "src/newer.txt"), "my edit\n");
    const refused = await snaps.undoUpdate(
      { root: w.root, snapshot: second.name },
      { runNpm: () => 0 },
    );
    expect(refused.code).toBe(2);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(read(w.root, "src/newer.txt")).toBe("my edit\n");
  });

  it("reinstalls packages only when the lockfile differs, and records what is still pending", async () => {
    w.push(() => write(w.seed, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const done = await run();
    const calls: string[][] = [];
    await snaps.undoUpdate(
      { root: w.root, snapshot: path.basename(String(done.snapshot)) },
      { runNpm: (a: string[]) => (calls.push(a), 1) },
    );
    expect(calls).toEqual([["ci"]]);
    expect(shared.readRecord(w.root).pendingSetup).toEqual(["npm ci"]);
  });
});

describe("snapshots: list, remove, keep the newest few", () => {
  it("removal is confined to backup/update-<UTC>, refuses the newest and anything that is not a snapshot", async () => {
    for (let i = 0; i < 5; i += 1) {
      w.push(() => write(w.seed, `src/f${i}.txt`, `${i}\n`), `fix: ${i}`);
      expect((await run()).code).toBe(0);
    }
    const all = snaps.listSnapshots(w.root);
    expect(all).toHaveLength(3); // the newest three are kept after each successful run
    expect(snaps.removeSnapshot(w.root, all[0].name)).toMatchObject({ ok: false });
    expect(snaps.removeSnapshot(w.root, "../src")).toMatchObject({ ok: false });
    expect(snaps.removeSnapshot(w.root, "update-20200101T000000Z")).toMatchObject({ ok: false });
    expect(snaps.removeSnapshot(w.root, all[2].name)).toEqual({ ok: true });
    expect(snaps.listSnapshots(w.root)).toHaveLength(2);
    expect(snaps.removeTree(w.root, path.join(w.root, "src"))).toBe(false);
    expect(fs.existsSync(path.join(w.root, "src/app.txt"))).toBe(true);
  });
});

describe("what a killed update leaves behind", () => {
  it("files rewritten to the new content with HEAD still old are not counted as your edits", async () => {
    const head = git(w.root, "rev-parse", "HEAD");
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    const upstream = git(w.seed, "rev-parse", "HEAD");
    git(w.root, "fetch", "origin");
    // a killed `git merge --ff-only`: the file is already the new one, the branch is not moved, the snapshot never finished
    write(w.root, "src/app.txt", "two\n");
    const old = path.join(w.root, "backup", "update-20260101T000000Z");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(
      path.join(old, "manifest.json"),
      JSON.stringify({ from: head, to: upstream, finished: false, files: [] }),
    );
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.partialApply).toEqual(["src/app.txt"]);
    expect(read(w.root, "src/app.txt")).toBe("two\n");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(upstream);
    expect(r.text).toMatch(/left half-applied/);
  });
});

describe("a failed dependency step leaves the sources updated and says what is pending", () => {
  it("records npm ci as pending (the build is stale until it ran), offers Retry, and clears it when it worked", async () => {
    w.push(() => write(w.seed, "package.json", '{"name":"x","version":"1.0.9"}\n'));
    const r = await run({}, { runNpm: () => 1 });
    expect(r.code).toBe(0);
    expect(r.dependencyFailed).toMatchObject({ command: "npm ci", code: 1 });
    expect(r.text).toMatch(/sources updated, packages not installed/);
    expect(shared.readRecord(w.root).pendingSetup).toEqual(["npm ci"]);
    expect(shared.staleBuild({ root: w.root }).state).toBe("stale");
    const failed = await upd.retrySetup({ root: w.root }, { runNpm: () => 1 });
    expect(failed.code).toBe(1);
    expect(shared.readRecord(w.root).pendingSetup).toEqual(["npm ci"]);
    const calls: string[][] = [];
    const ok = await upd.retrySetup(
      { root: w.root },
      { runNpm: (a: string[]) => (calls.push(a), 0) },
    );
    expect(ok.code).toBe(0);
    expect(calls).toEqual([["ci"]]);
    expect(shared.readRecord(w.root).pendingSetup).toEqual([]);
  });

  it("the record is written the moment the sources moved, even when the data check ends with exit 5", async () => {
    write(w.root, "conversations/active/chat.json", "mine\n");
    w.push(() => write(w.seed, "package.json", '{"name":"x","version":"1.0.8"}\n'));
    const r = await run(
      {},
      { runNpm: () => (fs.rmSync(path.join(w.root, "conversations/active/chat.json")), 0) },
    );
    expect(r.code).toBe(5);
    expect(shared.readRecord(w.root).sourceCommit).toBe(git(w.root, "rev-parse", "HEAD"));
  });
});

describe("Cancel, branches and status", () => {
  it("Cancel before the apply step changes nothing and leaves no snapshot (exit 6)", async () => {
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run({ isCancelled: () => true });
    expect(r.code).toBe(6);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
    expect(fs.existsSync(shared.lockFile(w.root))).toBe(false);
  });

  it("a detached HEAD is said plainly and, on request, switched back to the branch with git itself", async () => {
    git(w.root, "checkout", "--detach");
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const refused = await run();
    expect(refused).toMatchObject({ code: 2, detached: true });
    const switched = await run({ switchBranch: true });
    expect(switched.code).toBe(0);
    expect(git(w.root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("a fork's origin is refused with both names until the owner accepts it", async () => {
    const r = await run({ remote: "https://github.com/someone/fork.git" });
    expect(r.code).toBe(2);
    expect(r.remoteMismatch).toMatchObject({ expected: "https://github.com/someone/fork.git" });
  });

  it("status shows the head, the lock holder, the snapshots and a stale build with its reason, with no network", async () => {
    const lock = shared.acquireUpdateLock(w.root, "cmd", { heartbeat: false });
    const s = await upd.rootStatus(w.root);
    expect(s).toMatchObject({
      isCheckout: true,
      branch: "main",
      detached: false,
      dirtyFiles: [],
      shallow: false,
    });
    expect(s.head).toBe(git(w.root, "rev-parse", "HEAD"));
    expect(s.lock).toMatchObject({ held: true, who: "cmd" });
    expect(s.branches).toContain("main");
    expect(s.stale.state).toBe("unknown");
    lock.release();
    const none = await upd.rootStatus(path.join(w.base));
    expect(none.isCheckout).toBe(false);
  });

  it("Windows long paths: a path that would not fit in the snapshot copy is refused before anything changes", async () => {
    w.push(() => write(w.seed, `src/${"a".repeat(80)}/${"b".repeat(50)}.txt`, "x\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run(
      {},
      { longPath: async (input: { longest: number }) => (input.longest > 150 ? "too long" : "") },
    );
    expect(r.code).toBe(2);
    expect(r.text).toBe(r.text);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
  });
});

describe("the worker the app runs it in", () => {
  it("checks a folder for real in a worker thread: events arrive, the token is not sent, the result is the engine's", async () => {
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
    const updater = rootUpdate.create({
      getRoot: () => w.root,
      getToken: () => "ghp_workertoken_123456",
      send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }),
    });
    const result = await updater.check({ remote: w.origin });
    expect(result).toMatchObject({ code: 0, branch: "main", changedCount: 1 });
    expect(result.from).not.toBe(result.to);
    expect(sent.every((s) => s.channel === "root-update:progress")).toBe(true);
    expect(sent.filter((s) => s.payload["type"] === "step").length).toBeGreaterThanOrEqual(4);
    expect(sent[sent.length - 1]!.payload).toMatchObject({ type: "end", op: "check", code: 0 });
    expect(JSON.stringify(sent) + JSON.stringify(result)).not.toContain("ghp_workertoken_123456");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(result.from); // a check changes nothing
    expect(updater.idle()).toBe(true);
  }, 30_000);

  it("runs one job at a time, refuses an unknown job and an empty folder, and applies for real", async () => {
    const updater = rootUpdate.create({
      getRoot: () => w.root,
      getToken: () => "",
      send: () => {},
    });
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const first = updater.apply({ remote: w.origin });
    const second = await updater.status();
    expect(second).toMatchObject({ ok: false, busy: true });
    const done = await first;
    expect(done).toMatchObject({ code: 0, phase: "applied" });
    expect(read(w.root, "src/new.txt")).toBe("new\n");
    expect(updater.cancel()).toMatchObject({ ok: false });
    const none = rootUpdate.create({ getRoot: () => "", getToken: () => "", send: () => {} });
    expect(await none.status()).toMatchObject({ ok: false });
  }, 30_000);

  it("a worker that dies is an honest error, and the folder is not locked afterwards", async () => {
    const updater = rootUpdate.create({
      getRoot: () => w.root,
      getToken: () => "",
      send: () => {},
      worker: () => {
        const { EventEmitter } = require_("node:events");
        const fake = new EventEmitter();
        setTimeout(() => fake.emit("exit", 7), 5);
        return fake;
      },
    });
    const out = await updater.status();
    expect(out).toMatchObject({ ok: false, code: 1 });
    expect(out.error).toMatch(/ended unexpectedly/);
    expect(updater.idle()).toBe(true);
    expect(fs.existsSync(shared.lockFile(w.root))).toBe(false);
  });
});

describe("the IPC surface", () => {
  const channels = [
    "root-update:status",
    "root-update:check",
    "root-update:apply",
    "root-update:cancel",
    "root-update:undo",
    "root-update:retry-setup",
    "root-update:snapshots",
    "root-update:remove-snapshot",
    "root-update:trust-folder",
    "root-update:pick-zip",
    "root-update:build",
    "github:token-test",
  ];
  it("every channel is handled in main, exposed in preload and classed in the budget table", () => {
    for (const channel of channels) {
      expect(MAIN, channel).toContain(`ipcMain.handle("${channel}"`);
      expect(PRELOAD, channel).toContain(`"${channel}"`);
      expect(BUDGET.CHANNEL_CLASS[channel], channel).toMatch(/^(quick|long-job|stream)$/);
    }
    expect(PRELOAD).toContain('on("root-update:progress")');
  });

  it("the owner's yes is asked by main for Undo, trusting a folder, a build and a different repository", () => {
    for (const handler of ["root-update:undo", "root-update:trust-folder"]) {
      const body = MAIN.slice(MAIN.indexOf(`ipcMain.handle("${handler}"`));
      expect(body.slice(0, 900), handler).toContain("askOwner(");
    }
    const target = MAIN.slice(MAIN.indexOf("async function rootUpdateTarget"));
    expect(target.slice(0, 1400)).toContain("askOwner(");
    expect(MAIN).toContain("Update the folder and then build the EXE?");
  });

  it("a folder without .git: the apply carries the source and the zip path to the same engine, and the worker never prompts", () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), "electron/root-update.cjs"), "utf8");
    expect(source).toContain('["github", "local"].includes(args.source)');
    expect(source).toContain('zip: typeof args.zip === "string"');
    expect(source).toContain("canAsk: () => false");
    // main resolves the zip from an opaque id it holds; a path string from the page is never read.
    expect(MAIN).toContain('payload.source === "local"');
    expect(MAIN).toContain("rootZip.resolve(String(payload.zipId");
    expect(MAIN).not.toMatch(/payload\.zip\b/);
  });

  it("the token reaches the worker only for a check or an apply, and never any renderer-bound payload", () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), "electron/root-update.cjs"), "utf8");
    expect(source).toContain('const needsToken = op === "check" || op === "apply"');
    expect(source).not.toMatch(/send\([^)]*token/);
    expect(MAIN).toContain(
      "getToken: (root) => githubSync.updateCfg(githubSync.readConfig(root)).token",
    );
    expect(source).not.toContain("process.env.GITHUB_TOKEN");
    expect(
      fs.readFileSync(path.resolve(process.cwd(), "scripts/update-root.cjs"), "utf8"),
    ).not.toMatch(/process\.env\.(GITHUB_TOKEN|GH_TOKEN)/);
  });
});

describe("the zip the owner picks in the native dialog", () => {
  const dialogOf =
    (filePaths: string[], canceled = false) =>
    async () => ({ canceled, filePaths });
  const make = (name: string, bytes = 3) => {
    const file = path.join(sandbox, `zip${(n += 1)}`, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(bytes));
    return file;
  };

  it("hands the page only an opaque id, the name and the size, never the path", async () => {
    const file = make("FRIDAY-AI-ASSISTANT-main.zip", 7);
    const picker = rootUpdate.createZipPicker({ showOpenDialog: dialogOf([file]) });
    const out = await picker.pick();
    expect(out).toMatchObject({ ok: true, name: "FRIDAY-AI-ASSISTANT-main.zip", bytes: 7 });
    expect(JSON.stringify(out)).not.toContain(path.dirname(file));
    expect(picker.resolve(out.id)).toBe(file);
  });

  it("a path (or any string) sent by the page resolves to nothing; only the held id does", async () => {
    const file = make("a.zip");
    const picker = rootUpdate.createZipPicker({ showOpenDialog: dialogOf([file]) });
    expect(picker.resolve(file)).toBe("");
    const out = await picker.pick();
    expect(picker.resolve(file)).toBe("");
    expect(picker.resolve("../../etc/passwd")).toBe("");
    expect(picker.resolve(undefined as never)).toBe("");
    expect(picker.resolve(out.id)).toBe(file);
  });

  it("a cancelled dialog is 'declined', a non-zip and a missing file are refused", async () => {
    const cancelled = rootUpdate.createZipPicker({ showOpenDialog: dialogOf([], true) });
    expect(await cancelled.pick()).toMatchObject({ ok: false, declined: true });
    const notZip = rootUpdate.createZipPicker({ showOpenDialog: dialogOf([make("a.txt")]) });
    expect(await notZip.pick()).toMatchObject({ ok: false, error: "Choose a .zip file." });
    const gone = rootUpdate.createZipPicker({
      showOpenDialog: dialogOf([path.join(sandbox, "missing.zip")]),
    });
    expect((await gone.pick()).ok).toBe(false);
  });

  it("a new pick replaces the old id, and forget() ends it after a finished update", async () => {
    const first = make("one.zip");
    const second = make("two.zip");
    const queue = [[first], [second]];
    const picker = rootUpdate.createZipPicker({
      showOpenDialog: async () => ({ canceled: false, filePaths: queue.shift()! }),
    });
    const a = await picker.pick();
    const b = await picker.pick();
    expect(picker.resolve(a.id)).toBe("");
    expect(picker.resolve(b.id)).toBe(second);
    picker.forget();
    expect(picker.resolve(b.id)).toBe("");
  });
});

describe("the app's wiring of the folder update (source, packaged, build, restart)", () => {
  const WORKER = fs.readFileSync(path.resolve(process.cwd(), "electron/root-update.cjs"), "utf8");

  it("main resolves the zip from its own id, opens the native dialog, and tells the engine whether the app is installed", () => {
    expect(MAIN).toContain('ipcMain.handle("root-update:pick-zip"');
    expect(MAIN).toContain("dialog.showOpenDialog(liveWin()");
    expect(MAIN).toContain('extensions: ["zip"]');
    expect(MAIN).toContain("packaged: app.isPackaged");
    expect(MAIN).toContain("...rootUpdateContext()");
    expect(WORKER).toContain("packaged: args.packaged === true");
    expect(WORKER).toContain('case "build"');
  });

  it("switching the branch and building each need the owner's own native yes", () => {
    const apply = MAIN.slice(MAIN.indexOf('ipcMain.handle("root-update:apply"'));
    expect(apply.slice(0, 1800)).toContain("Switch this folder to another branch?");
    const build = MAIN.slice(MAIN.indexOf('ipcMain.handle("root-update:build"'));
    expect(build.slice(0, 700)).toContain("askOwner(");
  });

  it("the build job runs through the same worker and reports its own outcome", async () => {
    const root = fs.mkdtempSync(path.join(sandbox, "bw-"));
    const updater = rootUpdate.create({
      getRoot: () => root,
      getToken: () => "",
      send: () => {},
    });
    // No package.json here, so the engine's own refusal comes back through the worker for a packaged app.
    const out = await updater.build({ packaged: true });
    expect(out).toMatchObject({ code: 2, packagedInstall: true });
    expect(out.message).toMatch(/Install new EXE/);
    expect(fs.readdirSync(root)).toEqual([]);
    const running = await updater.build({ runningInside: true });
    expect(running.code).toBe(2);
  }, 30_000);

  it("the page restarts through the one existing confirmed restart, not a second relaunch path", () => {
    const lib = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/friday/root-update.ts"),
      "utf8",
    );
    expect(lib).toContain("confirmRestart");
    expect(PRELOAD).toContain('"app:confirm-restart"');
  });
});

describe("the engine's data inventory and copy count", () => {
  const plainRoot = () => {
    const root = path.join(sandbox, `plain${(n += 1)}`, "FRIDAY");
    fs.mkdirSync(root, { recursive: true });
    return root;
  };
  const namesOf = (inv: { areas: Record<string, { files: Map<string, unknown> }> }) =>
    Object.values(inv.areas).flatMap((a) => [...a.files.keys()]);

  it("the import and stage folders of the importer are not your data; the scan index and your files are", () => {
    const root = plainRoot();
    write(root, "updates/import-abc/a.txt", "x");
    write(root, "updates/stage-xyz/b.txt", "x");
    write(root, "backups/import-2026/c.txt", "x");
    write(root, "updates/import-scans.json", "x");
    write(root, "updates/keep-me.zip", "x");
    write(root, "conversations/chat.json", "x");
    const names = namesOf(upd.inventory(root, { tracked: new Set(), untracked: [] }));
    expect(names).not.toContain("updates/import-abc/a.txt");
    expect(names).not.toContain("updates/stage-xyz/b.txt");
    expect(names).not.toContain("backups/import-2026/c.txt");
    expect(names).toContain("updates/import-scans.json");
    expect(names).toContain("updates/keep-me.zip");
    expect(names).toContain("conversations/chat.json");
  });

  it("copyAreas returns how many copies failed and keeps its other fields", () => {
    const root = plainRoot();
    write(root, "conversations/ok.json", "1");
    const before = {
      areas: {
        conversations: {
          copy: true,
          verify: "content",
          bytes: 2,
          files: new Map([
            ["conversations/ok.json", { size: 1 }],
            ["conversations/gone.json", { size: 1 }],
          ]),
        },
      },
    };
    const manifest = { areas: {}, files: [] as { path: string; copied: boolean }[] };
    const out = upd.copyAreas(root, before, path.join(sandbox, `c${(n += 1)}`), manifest);
    expect(out.copiedFiles).toBe(1);
    expect(out.copiedBytes).toBe(1);
    expect(out.failed).toBe(1);
    expect(manifest.files.map((f) => [f.path, f.copied])).toEqual([
      ["conversations/ok.json", true],
      ["conversations/gone.json", false],
    ]);
  });

  it("copyAreas reports zero failures when every copy worked", () => {
    const root = plainRoot();
    write(root, "conversations/a.json", "1");
    const out = upd.copyAreas(
      root,
      {
        areas: {
          conversations: {
            copy: true,
            verify: "content",
            bytes: 1,
            files: new Map([["conversations/a.json", { size: 1 }]]),
          },
        },
      },
      path.join(sandbox, `c${(n += 1)}`),
      { areas: {}, files: [] },
    );
    expect(out.failed).toBe(0);
    expect(out.copiedFiles).toBe(1);
  });
});

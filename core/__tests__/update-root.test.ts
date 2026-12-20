/**
 * FRIDAY · update the whole folder from GitHub (scripts/update-root.cjs). Real git in throwaway repositories under the
 * OS temp folder: a bare "origin", a clone as the FRIDAY root, a second clone that pushes the fix.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));
const identity = require_(path.resolve(process.cwd(), "scripts/identity.cjs"));
const REPO = process.cwd();

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-root-"));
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
const sha = (file: string) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const write = (root: string, rel: string, text: string | Buffer) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

let n = 0;
/** origin (bare) + root (clone, the FRIDAY folder) + pusher (second clone). `name` may hold spaces. */
function world(name = "FRIDAY") {
  const base = path.join(sandbox, `w${(n += 1)}`);
  const origin = path.join(base, "origin.git");
  fs.mkdirSync(base, { recursive: true });
  // The runner's default is core.autocrlf=true (Windows): a clone made with it would check files out as CRLF.
  // Every repo here keeps the bytes the test wrote; the CRLF case sets it on purpose and says so.
  git(base, "init", "--bare", "-b", "main", origin);
  const seed = path.join(base, "seed");
  git(base, "clone", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", origin, seed);
  git(seed, "checkout", "-b", "main");
  write(seed, "package.json", '{"name":"x","version":"1.0.0"}\n');
  write(seed, "src/app.txt", "one\n");
  write(seed, "conversations/active/.gitkeep", "");
  write(seed, "brain-data/goals/.gitkeep", "");
  write(
    seed,
    "config/friday-version.json",
    '{"major":1,"minor":2,"patch":5,"revision":8,"fourPart":true}\n',
  );
  write(
    seed,
    ".gitignore",
    "/data/\n/models/*.gguf\nnode_modules\nbackup/**\n/system/update-record.json*\n/system/update.lock*\n",
  );
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "chore: seed");
  git(seed, "push", "origin", "main");
  const root = path.join(base, name);
  git(base, "clone", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", origin, root);
  const pusher = seed;
  const push = (fn: () => void, message = "fix: upstream") => {
    fn();
    git(pusher, "add", "-A", "-f");
    git(pusher, "commit", "-m", message);
    git(pusher, "push", "origin", "main");
  };
  return { base, origin, root, pusher, push };
}

function owned(root: string) {
  write(root, "conversations/active/chat1.json", '{"m":"hello"}\n');
  write(root, "conversations/history/old.json", "[1,2,3]\n");
  write(root, "brain-data/goals/goal.md", "my goal\n");
  write(root, "data/state.db", Buffer.from([1, 2, 3, 4]));
  write(root, "models/big.gguf", Buffer.alloc(2048, 7));
  write(root, "config/friday-settings.json", '{"mine":true}\n');
  return [
    "conversations/active/chat1.json",
    "conversations/history/old.json",
    "brain-data/goals/goal.md",
    "data/state.db",
    "models/big.gguf",
    "config/friday-settings.json",
  ];
}

const recordFile = (root: string) =>
  JSON.parse(fs.readFileSync(path.join(root, "system", "update-record.json"), "utf8"));

const run = (
  root: string,
  options: Record<string, unknown> = {},
  deps: Record<string, unknown> = {},
) => {
  const lines: string[] = [];
  return upd
    .updateRoot(
      { root, remote: path.join(root, "..", "origin.git"), ...options },
      {
        out: (t: string) => lines.push(t),
        isRunning: () => false,
        runNpm: () => 0,
        width: () => 79,
        sleep: async () => {},
        ...deps,
      },
    )
    .then(
      (r: {
        code: number;
        snapshot: string;
        rows: { state: string; what: string; detail: string }[];
        [key: string]: any;
      }) => ({ ...r, text: lines.join("\n") }),
    );
};

type Row = { state: string; what: string; detail: string };
let w: ReturnType<typeof world>;
// The update reads this PC's setup verdict from the FRIDAY data folder. Without an explicit one it falls back to the
// checkout's own development folder, so a verdict a real setup left on the machine decided what these runs recorded.
// Every run here gets its own empty data folder.
const savedWorkspace = process.env["FRIDAY_WORKSPACE_ROOT"];
let dataHome = "";
beforeEach(() => {
  w = world();
  dataHome = path.join(sandbox, `home${(n += 1)}`);
  fs.mkdirSync(dataHome, { recursive: true });
  process.env["FRIDAY_WORKSPACE_ROOT"] = dataHome;
});
afterEach(() => {
  if (savedWorkspace === undefined) delete process.env["FRIDAY_WORKSPACE_ROOT"];
  else process.env["FRIDAY_WORKSPACE_ROOT"] = savedWorkspace;
});

// Built from parts so the secret scan does not read a decoy as a real key.
const ENV_DECOY = ["ghp", "from", "the", "environment", "0123456789"].join("_");

describe("update-root: the update", () => {
  it("fast-forwards the sources and leaves your data byte-identical", async () => {
    const files = owned(w.root);
    const before = files.map((f) => sha(path.join(w.root, f)));
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
    expect(r.text).toMatch(/update 8\/8/);
    expect(r.text).toMatch(/in conversations/);
    expect(r.text).toMatch(/FRIDAY-Setup-1\.2\.5\.8\.exe/);
    expect(r.text).not.toMatch(/skipped|optional|offered/i);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(git(w.pusher, "rev-parse", "HEAD"));
  });

  it("writes a snapshot with a correct manifest, copying small data and counting the rest", async () => {
    const files = owned(w.root);
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root);
    expect(path.basename(r.snapshot)).toMatch(/^update-\d{8}T\d{6}Z$/);
    expect(path.relative(w.root, r.snapshot).split(path.sep)[0]).toBe("backup");
    const manifest = JSON.parse(fs.readFileSync(path.join(r.snapshot, "manifest.json"), "utf8"));
    const chat = manifest.files.find(
      (f: { path: string }) => f.path === "conversations/active/chat1.json",
    );
    expect(chat).toMatchObject({ area: "conversations", copied: true, size: 14 });
    expect(chat.sha256).toBe(sha(path.join(w.root, "conversations/active/chat1.json")));
    expect(
      fs.readFileSync(path.join(r.snapshot, "files", "brain-data", "goals", "goal.md"), "utf8"),
    ).toBe("my goal\n");
    expect(manifest.areas.models).toMatchObject({ files: 1, copied: false });
    expect(manifest.files.some((f: { path: string }) => f.path === "models/big.gguf")).toBe(false);
    expect(files.length).toBeGreaterThan(0);
  });

  it("a running FRIDAY gets the same answer on the Git route: release\\ refuses before the lock, the installed copy goes on", async () => {
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const release = [{ pid: 51, name: "FRIDAY.exe", where: "release" }];
    const app = [{ pid: 41, name: "FRIDAY.exe", where: "App" }];
    const refused = await run(
      w.root,
      { build: true },
      { isRunning: () => ({ build: release, installed: [] }) },
    );
    expect(refused.code, refused.text).toBe(2);
    expect(refused.text.replace(/\s+/g, " ")).toMatch(
      /the build replaces release\\ .*Nothing was changed\./,
    );
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(refused.snapshot).toBeFalsy();
    expect(upd.updateRecord.lockStatus(w.root).held).toBeFalsy();
    const goes = await run(
      w.root,
      { build: false },
      { isRunning: () => ({ build: [], installed: app }) },
    );
    expect(goes.code, goes.text).toBe(0);
    expect(goes.rows.filter((row: Row) => row.what === "FRIDAY.exe")).toEqual([]);
    expect(goes.text.replace(/\s+/g, " ")).not.toMatch(/run the update again|Nothing was stopped/);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
  });

  it("--check changes nothing and reports the update", async () => {
    owned(w.root);
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run(w.root, { check: true });
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/nothing was changed/i);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\n");
  });

  it("is idempotent: nothing new says already up to date and changes nothing", async () => {
    owned(w.root);
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/already up to date/i);
    expect(r.snapshot).toBe("");
    const again = await run(w.root);
    expect(again.code).toBe(0);
  });

  it("works in a folder with spaces", async () => {
    const sp = world("My FRIDAY folder (OneDrive)");
    owned(sp.root);
    sp.push(() => write(sp.pusher, "src/app.txt", "two\n"));
    const r = await run(sp.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(sp.root, "src/app.txt"), "utf8")).toBe("two\n");
  });
});

describe("update-root: refusals leave everything as it was", () => {
  it("refuses tracked local changes (exit 2); --keep-local keeps them and saves the patch", async () => {
    owned(w.root);
    write(w.root, "src/app.txt", "mine\n");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const refused = await run(w.root);
    expect(refused.code).toBe(2);
    expect(refused.text).toMatch(/--keep-local/);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("mine\n");
    const kept = await run(w.root, { keepLocal: true });
    expect(kept.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("mine\n");
    expect(fs.readFileSync(path.join(kept.snapshot, "local-changes.patch"), "utf8")).toMatch(
      /\+mine/,
    );
  });

  it("--discard-local saves the patch, then restores only the listed tracked files", async () => {
    owned(w.root);
    write(w.root, "src/app.txt", "mine\n");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const r = await run(w.root, { discardLocal: true });
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\n");
    expect(fs.readFileSync(path.join(r.snapshot, "local-changes.patch"), "utf8")).toMatch(/\+mine/);
    expect(fs.existsSync(path.join(w.root, "conversations/active/chat1.json"))).toBe(true);
  });

  it("stops on diverged history (exit 3)", async () => {
    owned(w.root);
    write(w.root, "src/local.txt", "x\n");
    git(w.root, "add", "src/local.txt");
    git(w.root, "commit", "-m", "feat: mine");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run(w.root);
    expect(r.code).toBe(3);
    expect(r.text).toMatch(/1\./);
    expect(r.text).toMatch(/3\./);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
  });

  it("stops when an upstream file collides with your untracked data (exit 4)", async () => {
    owned(w.root);
    write(w.root, "conversations/active/note.json", "mine\n");
    w.push(() => write(w.pusher, "conversations/active/note.json", "theirs\n"));
    const r = await run(w.root);
    expect(r.code).toBe(4);
    expect(r.text).toMatch(/conversations\/active\/note\.json/);
    expect(fs.readFileSync(path.join(w.root, "conversations/active/note.json"), "utf8")).toBe(
      "mine\n",
    );
  });

  it("stops on an ignored data file an upstream file would replace (exit 4)", async () => {
    write(w.root, "data/x.txt", "mine\n");
    w.push(() => write(w.pusher, "data/x.txt", "theirs\n"), "feat: data");
    const r = await run(w.root);
    expect(r.code).toBe(4);
    expect(fs.readFileSync(path.join(w.root, "data/x.txt"), "utf8")).toBe("mine\n");
  });

  it("refuses another remote (exit 2) and names the official one", async () => {
    const lines: string[] = [];
    const r = await upd.updateRoot(
      { root: w.root },
      { out: (t: string) => lines.push(t), isRunning: () => false, width: () => 79 },
    );
    expect(r.code).toBe(2);
    expect(lines.join("\n")).toContain(identity.REPOSITORY);
  });

  it("refuses a folder on another branch and a rebase in progress", async () => {
    git(w.root, "checkout", "-b", "work");
    expect((await run(w.root)).code).toBe(2);
    git(w.root, "checkout", "main");
    fs.mkdirSync(path.join(w.root, ".git", "rebase-merge"));
    const r = await run(w.root);
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/in progress/);
  });

  it("says clearly when the folder has no .git, and takes the archive route instead of stopping", async () => {
    const bare = path.join(sandbox, "nogit");
    fs.mkdirSync(bare, { recursive: true });
    // A network that is down: the archive route starts (it says why) and ends before any change.
    const dead = "http://127.0.0.1:1";
    const resilient = require_(path.resolve(REPO, "electron/resilient-download.cjs"));
    const r = await run(
      bare,
      { source: "github" },
      {
        hosts: { web: dead, codeload: dead, api: dead },
        canAsk: () => false,
        downloader: (o: Record<string, unknown>) => resilient.downloadToFile({ ...o, attempts: 1 }),
      },
    );
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/no \.git/);
    expect(r.text).toMatch(/downloaded copy/);
    expect(r.text).toMatch(/Nothing was changed/);
    expect(fs.existsSync(path.join(bare, "package.json"))).toBe(false);
  });

  it("started by the app with no source chosen, a folder with no .git is still refused with the app's own words", async () => {
    const bare = path.join(sandbox, "nogit-app");
    fs.mkdirSync(bare, { recursive: true });
    const r = await run(bare, { fromApp: true });
    expect(r.code).toBe(2);
    // The app names its own buttons, not CLI flags, and says the source has to be chosen.
    expect(r.text).toMatch(/downloaded copy \(no \.git\)/);
    expect(r.text.replace(/\n\s+/g, " ")).toMatch(
      /Choose where the newest FRIDAY comes from: GitHub, or a zip you downloaded/,
    );
    expect(r.text).not.toMatch(/ --[a-z]/);
    expect(r.needsSource).toBe(true);
    expect(r.notCheckout).toBe(true);
    expect(fs.readdirSync(bare)).toEqual([]);
  });
});

describe("update-root: the Node.js / npm update window of the last setup", () => {
  it("is still open: the update is refused before the lock and the snapshot, and nothing is changed (exit 2)", async () => {
    const files = owned(w.root);
    const before = files.map((f) => sha(path.join(w.root, f)));
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const head = git(w.root, "rev-parse", "HEAD");
    const calls: string[][] = [];
    const r = await run(
      w.root,
      { build: true },
      {
        toolsUpgradePending: () => 4321,
        runNpm: (args: string[]) => (calls.push(args), 0),
      },
    );
    expect(r.code).toBe(upd.EXIT.REFUSED);
    expect(r.text.replace(/\s+/g, " ")).toMatch(
      /The Node\.js \/ npm update window from the last setup is still open: .*then run the update again\. Nothing was changed\./,
    );
    expect(calls).toEqual([]);
    expect(r.snapshot).toBe("");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
    expect(upd.updateRecord.lockStatus(w.root).held).toBe(false);
    expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
  });

  it("a check is never refused for it, and a closed window (or an unreadable state) lets the update run", async () => {
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const check = await run(w.root, { check: true }, { toolsUpgradePending: () => 4321 });
    expect(check.code).toBe(0);
    expect(check.text).not.toMatch(/update window/);
    const throws = await run(
      w.root,
      {},
      {
        toolsUpgradePending: () => {
          throw new Error("unreadable");
        },
      },
    );
    expect(throws.code, throws.text).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    w.push(() => write(w.pusher, "src/app.txt", "three\n"));
    const closed = await run(w.root, {}, { toolsUpgradePending: () => 0 });
    expect(closed.code, closed.text).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("three\n");
  });

  it("the engine's own check reads the window's lock file (a live pid is open, none is closed)", () => {
    const tools = require_(path.resolve(process.cwd(), "scripts/running-tools-upgrade.cjs"));
    const lock = path.join(sandbox, `tools-${(n += 1)}.lock`);
    fs.writeFileSync(lock, String(process.pid));
    expect(tools.pending(lock)).toBe(process.pid);
    fs.rmSync(lock, { force: true });
    expect(tools.pending(lock)).toBe(0);
    expect(typeof upd.defaultDeps().toolsUpgradePending).toBe("function");
  });
});

describe("update-root: verification, dependencies, wrapper", () => {
  it("puts back a protected file that went MISSING or was TRUNCATED during the update (exit 5)", async () => {
    owned(w.root);
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const damage = () => {
      fs.rmSync(path.join(w.root, "conversations/active/chat1.json"));
      fs.writeFileSync(path.join(w.root, "brain-data/goals/goal.md"), "");
      return 0;
    };
    const r = await run(w.root, {}, { runNpm: damage });
    expect(r.code).toBe(5);
    expect(r.text).toMatch(/conversations\/active\/chat1\.json/);
    expect(fs.readFileSync(path.join(w.root, "conversations/active/chat1.json"), "utf8")).toBe(
      '{"m":"hello"}\n',
    );
    expect(fs.readFileSync(path.join(w.root, "brain-data/goals/goal.md"), "utf8")).toBe(
      "my goal\n",
    );
  });

  it("never overwrites NEWER live data with the older snapshot copy (the app keeps writing while the update runs)", async () => {
    owned(w.root);
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const liveWrite = () => {
      fs.writeFileSync(
        path.join(w.root, "conversations/active/chat1.json"),
        '{"m":"NEWER LIVE WRITE"}\n',
      );
      return 0;
    };
    const r = await run(w.root, {}, { runNpm: liveWrite });
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "conversations/active/chat1.json"), "utf8")).toBe(
      '{"m":"NEWER LIVE WRITE"}\n',
    );
    expect(r.liveChanged).toEqual(["conversations/active/chat1.json"]);
    expect(r.text).toMatch(/changed while the update ran/);
  });

  it("a SQLite -wal/-shm that SQLite deleted, or a -wal it emptied, is a live write: never put back next to the newer database", async () => {
    for (const how of ["deleted", "emptied"] as const) {
      w = world();
      owned(w.root);
      write(w.root, "database/friday.sqlite3", "DB-PAGES-OLD");
      write(w.root, "database/friday.sqlite3-wal", "STALE-WAL-FRAMES");
      write(w.root, "database/friday.sqlite3-shm", "SHM");
      write(w.root, "memory/memory.sqlite3", "MEM-OLD");
      write(w.root, "memory/memory.sqlite3-wal", "MEM-WAL");
      const wal = path.join(w.root, "database", "friday.sqlite3-wal");
      const shm = path.join(w.root, "database", "friday.sqlite3-shm");
      const memWal = path.join(w.root, "memory", "memory.sqlite3-wal");
      w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
      // While npm ci runs the kernel closes cleanly (SQLite deletes -wal and -shm) or checkpoints (the -wal is emptied).
      const kernel = () => {
        write(w.root, "database/friday.sqlite3", "DB-PAGES-NEWER");
        if (how === "deleted") {
          fs.rmSync(wal);
          fs.rmSync(shm);
          fs.rmSync(memWal);
        } else {
          fs.writeFileSync(wal, "");
          fs.writeFileSync(memWal, "");
        }
        return 0;
      };
      const r = await run(w.root, {}, { runNpm: kernel });
      expect(r.code, r.text).toBe(0);
      expect(fs.readFileSync(path.join(w.root, "database/friday.sqlite3"), "utf8")).toBe(
        "DB-PAGES-NEWER",
      );
      if (how === "deleted") {
        expect(fs.existsSync(wal)).toBe(false);
        expect(fs.existsSync(shm)).toBe(false);
        expect(fs.existsSync(memWal)).toBe(false);
      } else {
        expect(fs.readFileSync(wal, "utf8")).toBe("");
        expect(fs.readFileSync(memWal, "utf8")).toBe("");
      }
      const rows: Row[] = r.rows;
      expect(rows.some((row) => row.what === "your data" && row.state === "FAILED")).toBe(false);
      expect(rows.find((row) => row.what === "your data")?.state).toBe("KEPT");
      expect(r.liveChanged).toEqual(
        expect.arrayContaining(["database/friday.sqlite3-wal", "memory/memory.sqlite3-wal"]),
      );
      expect(r.text).toMatch(/changed while the update ran/);
    }
  });

  it("a database that went missing is put back with the sidecars of the same snapshot, and a live sidecar is moved aside first", async () => {
    owned(w.root);
    write(w.root, "database/friday.sqlite3", "DB-PAGES-OLD");
    write(w.root, "database/friday.sqlite3-wal", "WAL-OF-THE-SNAPSHOT");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const lose = () => {
      fs.rmSync(path.join(w.root, "database/friday.sqlite3"));
      fs.writeFileSync(path.join(w.root, "database/friday.sqlite3-wal"), "A-NEWER-WAL");
      write(w.root, "database/friday.sqlite3-shm", "A-LIVE-SHM");
      return 0;
    };
    const r = await run(w.root, {}, { runNpm: lose });
    expect(r.code).toBe(5);
    expect(r.text).toMatch(/database\/friday\.sqlite3/);
    expect(fs.readFileSync(path.join(w.root, "database/friday.sqlite3"), "utf8")).toBe(
      "DB-PAGES-OLD",
    );
    // The pair is from one moment: the snapshot's own -wal, and no -shm that the snapshot did not have.
    expect(fs.readFileSync(path.join(w.root, "database/friday.sqlite3-wal"), "utf8")).toBe(
      "WAL-OF-THE-SNAPSHOT",
    );
    expect(fs.existsSync(path.join(w.root, "database/friday.sqlite3-shm"))).toBe(false);
    // Nothing live is deleted: the newer sidecars are kept inside the snapshot.
    const aside = path.join(r.snapshot, "set-aside", "database");
    expect(fs.readFileSync(path.join(aside, "friday.sqlite3-wal"), "utf8")).toBe("A-NEWER-WAL");
    expect(fs.readFileSync(path.join(aside, "friday.sqlite3-shm"), "utf8")).toBe("A-LIVE-SHM");
    // The owner is told where they went, in the same set-aside/ folder the Undo uses.
    expect(r.setAside).toEqual(["database/friday.sqlite3-wal", "database/friday.sqlite3-shm"]);
    const rows: Row[] = r.rows;
    const moved = rows.find((row) => row.what === "database working files");
    expect(moved?.state).toBe("NOTICE");
    expect(moved?.detail).toMatch(/set-aside \(kept, not deleted\)/);
  });

  it("a database whose live sidecars cannot be moved aside is not put back beside them, and nothing live is lost", async () => {
    owned(w.root);
    write(w.root, "database/friday.sqlite3", "DB-PAGES-OLD");
    write(w.root, "database/friday.sqlite3-wal", "WAL-OF-THE-SNAPSHOT");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const lose = () => {
      fs.rmSync(path.join(w.root, "database/friday.sqlite3"));
      fs.writeFileSync(path.join(w.root, "database/friday.sqlite3-wal"), "A-NEWER-WAL");
      // The set-aside folder cannot be made (a file holds its name), so no sidecar can be moved.
      const backups = fs
        .readdirSync(path.join(w.root, "backup"))
        .filter((n) => n.startsWith("update-"));
      fs.writeFileSync(path.join(w.root, "backup", backups.sort().at(-1)!, "set-aside"), "x");
      return 0;
    };
    const r = await run(w.root, {}, { runNpm: lose });
    expect(r.code).toBe(5);
    expect(fs.existsSync(path.join(w.root, "database/friday.sqlite3"))).toBe(false);
    expect(fs.readFileSync(path.join(w.root, "database/friday.sqlite3-wal"), "utf8")).toBe(
      "A-NEWER-WAL",
    );
    expect(r.setAside).toEqual([]);
    const rows: Row[] = r.rows;
    expect(rows.find((row) => row.what === "your data")?.detail).toMatch(/0 restored/);
  });

  it("a file that only ends like a sidecar, with no database beside it, is still put back when it goes missing", async () => {
    owned(w.root);
    write(w.root, "conversations/notes-journal", "my journal\n");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.3"}\n'));
    const lose = () => {
      fs.rmSync(path.join(w.root, "conversations/notes-journal"));
      return 0;
    };
    const r = await run(w.root, {}, { runNpm: lose });
    expect(r.code).toBe(5);
    expect(fs.readFileSync(path.join(w.root, "conversations/notes-journal"), "utf8")).toBe(
      "my journal\n",
    );
  });

  it("runs npm ci through the injected runner only when the package files changed", async () => {
    const calls: string[][] = [];
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    await run(w.root, {}, { runNpm: (args: string[]) => (calls.push(args), 0) });
    expect(calls).toEqual([]);
    w.push(
      () => write(w.pusher, "package.json", '{"name":"x","version":"1.0.2"}\n'),
      "chore: deps",
    );
    await run(w.root, {}, { runNpm: (args: string[]) => (calls.push(args), 0) });
    expect(calls).toEqual([["ci"]]);
  });

  it("--build runs the build after the update", async () => {
    const calls: string[][] = [];
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(
      w.root,
      { build: true },
      { runNpm: (args: string[]) => (calls.push(args), 0) },
    );
    expect(r.code).toBe(0);
    expect(calls).toEqual([["run", "build:win"]]);
  });

  it("the protected map covers the data folders of the storage contract", () => {
    const names = upd.PROTECTED_AREAS.map((a: { name: string }) => a.name);
    for (const area of [
      "conversations",
      "brain-data",
      "memory",
      "database",
      "models",
      "downloads",
      "installations",
      "projects",
      "settings",
    ]) {
      expect(names).toContain(area);
    }
    const contract = require_(path.resolve(REPO, "electron/friday-contract.cjs"));
    const covered = upd.PROTECTED_AREAS.flatMap((a: { paths: string[] }) =>
      a.paths.map((p) => String(p.split("/")[0]).toLowerCase()),
    );
    for (const folder of [
      "memory",
      "database",
      "models",
      "downloads",
      "projects",
      "runtime",
      "logs",
      "cache",
    ]) {
      expect(Object.keys(contract.FOLDERS)).toContain(folder);
      expect(covered).toContain(folder);
    }
  });

  it("normalizes remotes the way git writes them", () => {
    for (const url of [
      `${identity.REPOSITORY}.git`,
      `${identity.REPOSITORY}/`,
      "git@github.com:devendrarj25/FRIDAY-AI-ASSISTANT.git",
      "https://user:token@github.com/devendrarj25/friday-ai-assistant",
    ]) {
      expect(upd.normalizeRemote(url).replace(/^[^@/]*@/, "")).toBe(
        upd.normalizeRemote(identity.REPOSITORY),
      );
    }
  });

  it("the CMD wrapper is CRLF and ASCII, calls the script, and does not pause in CI", () => {
    const raw = fs.readFileSync(path.join(REPO, "scripts/update-root.cmd"));
    const text = raw.toString("latin1");
    expect([...raw].every((b) => b < 128)).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text).toMatch(/node "%~dp0update-root\.cjs" %\*/);
    expect(text).toMatch(/FRIDAY_NO_PAUSE/);
    expect(text).toMatch(/if defined CI/);
    // no key press is waited for: a double-click is relaunched in a window that stays open
    expect(text).not.toMatch(/\bpause\b/i);
    expect(text).toMatch(/start "FRIDAY update" cmd \/k call "%~f0" %\*/);
    expect(text).toMatch(/exit \/b %RC%/);
    // The update may replace this wrapper: cmd reads a batch file as it runs, so the exit leaves from the node line itself.
    expect(text).toMatch(
      /node "%~dp0update-root\.cjs" %\* && exit \/b 0 \|\| call exit \/b %%ERRORLEVEL%%/,
    );
  });

  it("package.json has both npm scripts", () => {
    const scripts = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).scripts;
    expect(scripts["update:root"]).toBe("node scripts/update-root.cjs");
    expect(scripts["update:root:build"]).toBe("node scripts/update-root.cjs --build");
    expect(scripts["update:root:github"]).toBe("node scripts/update-root.cjs --source github");
    expect(scripts["update:root:local"]).toBe("node scripts/update-root.cjs --source local");
  });
});

const script = path.resolve(process.cwd(), "scripts/update-root.cjs");
/** The real CLI in a child process; `preload` may kill it at a chosen point. */
const cli = (root: string, args: string[] = [], env: Record<string, string> = {}, preload = "") =>
  spawnSync(
    process.execPath,
    [
      ...(preload ? ["-r", preload] : []),
      script,
      "--root",
      root,
      "--remote",
      path.join(root, "..", "origin.git"),
      ...args,
    ],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );

describe("update-root: adversarial cases", () => {
  it("never overwrites an ignored file outside the known data folders (exit 4)", async () => {
    fs.appendFileSync(path.join(w.root, ".git", "info", "exclude"), "/release/\n");
    write(w.root, "release/notes.local", "mine\n");
    w.push(() => write(w.pusher, "release/notes.local", "theirs\n"), "feat: release notes");
    const r = await run(w.root);
    expect(r.code).toBe(4);
    expect(fs.readFileSync(path.join(w.root, "release/notes.local"), "utf8")).toBe("mine\n");
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
  });

  it("stops when the update would turn one of your files into a folder (exit 4)", async () => {
    write(w.root, "conversations/archive", "my file\n");
    w.push(() => write(w.pusher, "conversations/archive/x.json", "{}\n"), "feat: archive");
    const r = await run(w.root);
    expect(r.code).toBe(4);
    expect(fs.readFileSync(path.join(w.root, "conversations/archive"), "utf8")).toBe("my file\n");
  });

  it("keeps a file you only staged and restores a staged edit of a tracked file from the commit", async () => {
    write(w.root, "staged_new.txt", "mine\n");
    git(w.root, "add", "staged_new.txt");
    fs.writeFileSync(path.join(w.root, "src/app.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    git(w.root, "add", "src/app.txt");
    w.push(() => write(w.pusher, "src/other.txt", "x\n"));
    const r = await run(w.root, { discardLocal: true });
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "staged_new.txt"), "utf8")).toBe("mine\n");
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\n");
    // the discarded file survives byte for byte in the snapshot, not only in a text patch
    expect([...fs.readFileSync(path.join(r.snapshot, "local-files", "src", "app.txt"))]).toEqual([
      0x63, 0x61, 0x66, 0xe9, 0x0a,
    ]);
    expect(git(w.root, "status", "--short")).toBe("A  staged_new.txt");
  });

  it("--keep-local merges your edit into a file the update also changes, when the lines do not collide", async () => {
    write(w.pusher, "src/app.txt", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
    w.push(() => undefined, "docs: more lines");
    git(w.root, "pull", "--ff-only");
    fs.writeFileSync(
      path.join(w.root, "src/app.txt"),
      "one\ntwo\nthree\nfour\nfive\nsix\nseven\nMY EIGHT\n",
    );
    w.push(() =>
      write(w.pusher, "src/app.txt", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n"),
    );
    const r = await run(w.root, { keepLocal: true });
    expect(r.code).toBe(0);
    expect(r.overlap).toEqual(["src/app.txt"]);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe(
      "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\nMY EIGHT\n",
    );
    expect(r.needsYou).toBeUndefined();
  });

  it("--keep-local on the same lines takes the update, keeps your version in the snapshot and says NEEDS YOU (exit 0)", async () => {
    write(w.root, "src/app.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "theirs\n"));
    const r = await run(w.root, { keepLocal: true });
    expect(r.code).toBe(0);
    expect(r.needsYou).toEqual(["src/app.txt"]);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("theirs\n");
    expect(fs.readFileSync(path.join(r.snapshot, "local-files", "src", "app.txt"), "utf8")).toBe(
      "mine\n",
    );
    expect(fs.readFileSync(path.join(r.snapshot, "local-changes.patch"), "utf8")).toMatch(/\+mine/);
    expect(r.text).toMatch(/NEEDS YOU/);
    // The sources updated (exit 0), and the closing line says the edits still need the owner.
    expect(r.text.replace(/\n\s+/g, " ")).toMatch(
      /Update finished, but 1 of your edits need you: src\/app\.txt/,
    );
  });

  it("a refused run leaves no snapshot behind when none of your edits are involved", async () => {
    w.push(() => write(w.pusher, "src/new.txt", "x\n"));
    const blockMerge = (root: string) => {
      // a file Git cannot replace: the merge is refused after the snapshot was taken
      write(root, ".git/index.lock", "");
    };
    void blockMerge;
    const before = fs.existsSync(path.join(w.root, "backup"))
      ? fs.readdirSync(path.join(w.root, "backup")).length
      : 0;
    const r = await run(w.root, { isCancelled: () => true });
    expect(r.code).toBe(6);
    const after = fs.existsSync(path.join(w.root, "backup"))
      ? fs.readdirSync(path.join(w.root, "backup")).length
      : 0;
    expect(after).toBe(before);
  });

  it("a process killed between the snapshot and the merge keeps the snapshot, and the next run says so", () => {
    const files = owned(w.root);
    const before = files.map((f) => sha(path.join(w.root, f)));
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const preload = path.join(sandbox, "kill-at-merge.cjs");
    fs.writeFileSync(
      preload,
      `const cp = require("node:child_process"); const real = cp.spawnSync;
cp.spawnSync = function (cmd, args, ...rest) {
  if (cmd === "git" && args.includes("merge")) process.kill(process.pid, "SIGKILL");
  return real.call(this, cmd, args, ...rest);
};`,
    );
    const killed = cli(w.root, [], { FRIDAY_NO_PAUSE: "1" }, preload);
    expect(killed.status).not.toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\n");
    const snaps = fs.readdirSync(path.join(w.root, "backup")).filter((n) => /^update-/.test(n));
    expect(snaps).toHaveLength(1);
    const snap = snaps[0] as string;
    const kept = path.join(w.root, "backup", snap, "files", "conversations", "active");
    expect(fs.readFileSync(path.join(kept, "chat1.json"), "utf8")).toBe('{"m":"hello"}\n');

    const next = cli(w.root);
    expect(next.status).toBe(0);
    expect(next.stdout).toMatch(/earlier update did not finish/);
    expect(next.stdout).toContain(snap);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
    expect(fs.existsSync(path.join(w.root, "backup", snap, "files"))).toBe(true);

    w.push(() => write(w.pusher, "src/app.txt", "three\n"));
    const third = cli(w.root);
    expect(third.status).toBe(0);
    expect(third.stdout).not.toMatch(/earlier update did not finish/);
  });

  it("two runs in the same second never share or overwrite a snapshot", async () => {
    owned(w.root);
    const fixed = new Date("2026-01-01T00:00:00Z");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const a = await run(w.root, {}, { now: () => fixed });
    w.push(() => write(w.pusher, "src/app.txt", "three\n"));
    const b = await run(w.root, {}, { now: () => fixed });
    expect(a.snapshot).not.toBe(b.snapshot);
    expect(fs.existsSync(path.join(a.snapshot, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(b.snapshot, "manifest.json"))).toBe(true);
  });

  it("refuses a detached HEAD, an empty checkout, a tag, a missing folder and a busy index", async () => {
    // The engine word-wraps its lines, and a long temp path (a hosted Windows runner) moves the wrap into a phrase.
    const flat = (text: string) => text.replace(/\s+/g, " ");
    git(w.root, "checkout", "--detach");
    const detached = await run(w.root);
    expect(detached.code).toBe(2);
    expect(flat(detached.text)).toMatch(/no branch/);
    git(w.root, "checkout", "main");

    const empty = path.join(w.base, "empty");
    git(w.base, "init", "-q", "-b", "main", empty);
    git(empty, "remote", "add", "origin", w.origin);
    const none = await run(empty);
    expect(none.code).toBe(2);
    expect(flat(none.text)).toMatch(/no commit/);

    git(w.origin, "tag", "v1", "main");
    const tag = await run(w.root, { branch: "v1" });
    expect(tag.code).toBe(2);
    git(w.origin, "update-ref", "-d", "refs/heads/zzz");
    const missing = await run(w.root, { branch: "zzz" });
    expect(missing.code).toBe(2);
    git(w.root, "switch", "-c", "zzz");
    const noBranch = await run(w.root, { branch: "zzz" });
    expect(noBranch.code).toBe(1);
    expect(flat(noBranch.text)).toMatch(/no branch named zzz/);
    git(w.root, "switch", "main");

    const gone = await run(path.join(w.base, "does-not-exist"));
    expect(gone.code).toBe(2);
    expect(flat(gone.text)).toMatch(/not a folder/);
    expect(flat(gone.text)).not.toMatch(/Git is not installed/);

    fs.writeFileSync(path.join(w.root, ".git", "index.lock"), "");
    const busy = await run(w.root);
    expect(busy.code).toBe(2);
    expect(flat(busy.text)).toMatch(/index\.lock/);
    fs.rmSync(path.join(w.root, ".git", "index.lock"));
  });

  it("a network failure changes nothing and takes no snapshot (exit 1)", async () => {
    owned(w.root);
    const dead = path.join(w.base, "gone.git");
    git(w.root, "remote", "set-url", "origin", dead);
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run(w.root, { remote: dead });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/could not be reached/);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
  });

  it("a missing git is a clear refusal through the real CLI (exit 2)", () => {
    const r = cli(w.root, [], { PATH: path.join(sandbox, "no-such-bin") });
    expect(r.status).toBe(2);
    expect(r.stdout).toMatch(/Git is not installed/);
  });

  it("CRLF checkouts are not mistaken for local changes", async () => {
    git(w.root, "config", "core.autocrlf", "true");
    fs.rmSync(path.join(w.root, "src/app.txt"));
    git(w.root, "checkout", "--", "src/app.txt");
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\r\n");
    w.push(() => write(w.pusher, "src/other.txt", "x\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
  });

  it("a CRLF checkout (core.autocrlf=true) keeps your data byte for byte and reports no local change", async () => {
    git(w.root, "config", "core.autocrlf", "true");
    fs.rmSync(path.join(w.root, "src/app.txt"));
    git(w.root, "checkout", "--", "src/app.txt");
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("one\r\n");
    const files = owned(w.root);
    write(w.root, "conversations/active/crlf.json", '{"a":1}\r\n{"b":2}\r\n');
    files.push("conversations/active/crlf.json");
    const before = files.map((f) => sha(path.join(w.root, f)));
    w.push(() => write(w.pusher, "src/other.txt", "x\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(r.text).not.toMatch(/NEEDS YOU/);
    expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
    expect(recordFile(w.root).localChanges).toEqual([]);
    expect(git(w.root, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("read-only data files and a path with spaces are kept byte for byte", async () => {
    const sp = world("Mein FRIDAY (Kopie)");
    write(sp.root, "conversations/active/ro.json", "locked\n");
    fs.chmodSync(path.join(sp.root, "conversations/active/ro.json"), 0o444);
    sp.push(() => write(sp.pusher, "src/app.txt", "two\n"));
    const r = await run(sp.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(sp.root, "conversations/active/ro.json"), "utf8")).toBe(
      "locked\n",
    );
  });

  it("only touches the folder it is given: the script never runs clean, reset, stash or checkout .", () => {
    const code = fs.readFileSync(script, "utf8");
    for (const bad of [
      /"clean"/,
      /"reset"/,
      /"stash"/,
      /"rm"/,
      /--hard/,
      /"checkout",\s*"\."/,
      /"checkout",\s*"--",\s*"\."/,
      /rmSync|unlinkSync|rmdirSync/,
    ]) {
      expect(code).not.toMatch(bad);
    }
    // The only abort is git's own way back from a merge or a rebase that hit a conflict: git([joinMode, "--abort"]).
    expect([...code.matchAll(/"--abort"/g)]).toHaveLength(1);
    expect(code).toContain('git([joinMode, "--abort"])');
    expect(code).toMatch(/joinMode = options\.rebase \? "rebase" : options\.merge \? "merge" : ""/);
    const checkout = [...code.matchAll(/git\(\["checkout"[^\]]*\]/g)].map((m) => m[0]);
    // Each checkout restores exactly one named list of tracked files: the ones you chose to discard, the ones set aside
    // for the three-way merge (both listed in the snapshot first), and the half-applied ones of an update that was killed.
    expect(checkout).toEqual([
      'git(["checkout", "HEAD", "--", ...partialApply]',
      'git(["checkout", "HEAD", "--", ...lockGenerated]',
      'git(["checkout", "HEAD", "--", ...localChanged]',
      'git(["checkout", "HEAD", "--", ...heldBack]',
      'git(["checkout", "HEAD", "--", ...half]',
    ]);
    // Deleting anything (the snapshot housekeeping, Undo) lives in its own file, confined to backup/update-<UTC>/.
    const housekeeping = fs.readFileSync(
      path.resolve(REPO, "scripts/update-root-snapshots.cjs"),
      "utf8",
    );
    expect(housekeeping).toMatch(/rmSync/);
    expect(housekeeping).not.toMatch(/--hard|"clean"|"stash"|"checkout"/);
    expect(housekeeping).toMatch(/"reset", "--keep"/);
  });
});

describe("update-root: the shared record, the lock and the stale-build line", () => {
  const recordOf = (root: string) =>
    JSON.parse(fs.readFileSync(path.join(root, "system", "update-record.json"), "utf8"));
  const lockFile = (root: string) => path.join(root, "system", "update.lock");

  it("writes the shared record after a verified update, with who, the commit and the kept local edits", async () => {
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    fs.writeFileSync(path.join(w.root, "src/app.txt"), "my edit\n");
    const r = await run(w.root, { keepLocal: true });
    expect(r.code).toBe(0);
    const record = recordOf(w.root);
    expect(record).toMatchObject({
      schemaVersion: 1,
      updatedBy: "cmd",
      branch: "main",
      version: "1.2.5.8",
      sourceCommit: git(w.root, "rev-parse", "HEAD"),
      localChanges: ["src/app.txt"],
    });
    expect(record.history).toHaveLength(1);
    expect(record.pendingSetup).toEqual([]);
    expect(fs.existsSync(lockFile(w.root))).toBe(false);
  });

  it("reads the setup verdict of the data folder it was given, so a stale verdict is listed once and only that one", async () => {
    fs.mkdirSync(path.join(dataHome, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(dataHome, "runtime", "readiness.json"),
      JSON.stringify({
        schema: 1,
        state: "not-ready",
        ready: false,
        inputs: { packs: "0".repeat(16) },
      }),
    );
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(recordOf(w.root).pendingSetup).toEqual(["offline packs"]);
  });

  it("snapshots an earlier record as data before it writes the new entry", async () => {
    const shared = require_(path.resolve(process.cwd(), "electron/update-record.cjs"));
    shared.recordUpdate(w.root, { updatedBy: "in-app", version: "1.2.5.7" });
    const before = fs.readFileSync(path.join(w.root, "system", "update-record.json"), "utf8");
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    const copy = path.join(r.snapshot, "files", "system", "update-record.json");
    expect(fs.readFileSync(copy, "utf8")).toBe(before);
    const after = recordOf(w.root);
    expect(after.history.map((h: { updatedBy: string }) => h.updatedBy)).toEqual(["in-app", "cmd"]);
  });

  it("takes the lock for the run and refuses, changing nothing, while another update holds it", async () => {
    const shared = require_(path.resolve(process.cwd(), "electron/update-record.cjs"));
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    let seen = false;
    const first = await run(
      w.root,
      {},
      {
        runNpm: () => 0,
        now: () => {
          seen = seen || fs.existsSync(lockFile(w.root));
          return new Date();
        },
      },
    );
    expect(first.code).toBe(0);
    expect(seen).toBe(true);
    const held = shared.acquireUpdateLock(w.root, "in-app", { heartbeat: false });
    w.push(() => write(w.pusher, "src/newer.txt", "newer\n"), "fix: more");
    const head = git(w.root, "rev-parse", "HEAD");
    const refused = await run(w.root);
    expect(refused.code).toBe(2);
    expect(refused.text).toContain("in-app");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    // --check never waits for the lock
    expect((await run(w.root, { check: true })).code).toBe(0);
    held.release();
    expect((await run(w.root)).code).toBe(0);
  });

  it("is refused by a holder in another process, and a killed holder never blocks it for good", async () => {
    const holder = path.join(sandbox, `holder${(n += 1)}.cjs`);
    fs.writeFileSync(
      holder,
      `const rec = require(${JSON.stringify(path.resolve(REPO, "electron/update-record.cjs"))});
const lock = rec.acquireUpdateLock(process.argv[2], "in-app", { heartbeat: false });
console.log(lock.ok ? "held" : "busy");
setInterval(() => {}, 1000);
`,
    );
    const child = spawn(process.execPath, [holder, w.root], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once("data", (d) =>
          String(d).includes("held") ? resolve() : reject(new Error("no lock")),
        );
        child.once("error", reject);
      });
      w.push(() => write(w.pusher, "src/new.txt", "new\n"));
      const head = git(w.root, "rev-parse", "HEAD");
      const refused = await run(w.root);
      expect(refused.code).toBe(2);
      expect(refused.text).toContain(`in-app (process ${child.pid})`);
      expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
      // the holder is killed without releasing: its lock file stays, and the next update takes it over
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      await exited;
      expect(fs.existsSync(lockFile(w.root))).toBe(true);
      expect((await run(w.root)).code).toBe(0);
      expect(fs.existsSync(lockFile(w.root))).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("releases the lock when the update is refused or fails, and --check writes no record", async () => {
    w.push(() => write(w.pusher, "src/first.txt", "first\n"));
    fs.writeFileSync(path.join(w.root, "src/app.txt"), "my edit\n");
    expect((await run(w.root)).code).toBe(2);
    expect(fs.existsSync(lockFile(w.root))).toBe(false);
    git(w.root, "checkout", "--", "src/app.txt");
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    expect((await run(w.root, { check: true })).code).toBe(0);
    expect(fs.existsSync(path.join(w.root, "system", "update-record.json"))).toBe(false);
  });

  it("does not take its own lock and record for your data, even where .gitignore does not list them yet", async () => {
    // A folder whose .gitignore predates the record: the lock and the record are untracked there during the run.
    fs.writeFileSync(path.join(w.pusher, ".gitignore"), "/data/\n");
    git(w.pusher, "add", "-A");
    git(w.pusher, "commit", "-m", "chore: old ignore");
    git(w.pusher, "push", "origin", "main");
    git(w.root, "pull", "--ff-only");
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    expect((await run(w.root)).code).toBe(0);
    const again = await run(w.root);
    expect(again.code).toBe(0); // the first run's record is now an untracked file; it is no "data change"
    w.push(() => write(w.pusher, "src/newer.txt", "newer\n"), "fix: more");
    expect((await run(w.root)).code).toBe(0);
  });

  it("says the installed FRIDAY is older than the folder when a build of an older commit is recorded", async () => {
    const shared = require_(path.resolve(process.cwd(), "electron/update-record.cjs"));
    const built = git(w.root, "rev-parse", "HEAD");
    shared.recordUpdate(w.root, { updatedBy: "build", builtCommit: built, buildId: "x-1" });
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    const stale = await run(w.root);
    expect(stale.code).toBe(0);
    expect(stale.text.replace(/\s+/g, " ").replace(/\[FRIDAY\] /g, "")).toContain(
      "Your installed FRIDAY is older than this folder: run npm run build:win, then the Setup EXE",
    );
    // nothing recorded as built: nothing to say
    fs.rmSync(path.join(w.root, "system"), { recursive: true, force: true });
    w.push(() => write(w.pusher, "src/newer.txt", "newer\n"), "fix: more");
    expect((await run(w.root)).text).not.toContain("older than this folder");
  });

  it("with --build the record is written before the build and the build's own entry follows it", async () => {
    w.push(() => write(w.pusher, "src/new.txt", "new\n"));
    let during = "";
    const r = await run(
      w.root,
      { build: true },
      {
        runNpm: (args: string[]) => {
          if (args[0] === "run")
            during = fs.readFileSync(path.join(w.root, "system", "update-record.json"), "utf8");
          return 0;
        },
      },
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(during).updatedBy).toBe("cmd");
    expect(r.text).not.toContain("older than this folder");
  });
});

describe("npm runs through the shared Windows spawn helper", () => {
  it("update-root starts npm with win-spawn, never a shell or a .cmd of its own", () => {
    const source = fs.readFileSync(path.join(REPO, "scripts/update-root.cjs"), "utf8");
    expect(source).toContain("winSpawn.spawnChild(");
    expect(source).not.toMatch(/npm\.cmd|shell:/);
  });

  it("runNpm resolves the exit code of the real npm, and 1 when it cannot start", async () => {
    expect(await upd.runNpm(["--version"], os.tmpdir())).toBe(0);
    expect(await upd.runNpm(["--version"], path.join(sandbox, "no-such-folder"))).toBe(1);
  });
});

describe("update-root: package-lock.json written by setup is not an edit of the owner", () => {
  const LOCK = "package-lock.json";
  const trackLock = () => {
    w.push(() => write(w.pusher, LOCK, '{"lockfileVersion":3,"n":1}\n'), "chore: lock");
    git(w.root, "pull", "--ff-only");
  };
  it("a lockfile-only change does not refuse, and the file equals the new commit afterwards", async () => {
    trackLock();
    write(w.root, LOCK, '{"lockfileVersion":3,"n":"setup refreshed"}\n');
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, LOCK), "utf8")).toBe('{"lockfileVersion":3,"n":1}\n');
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(fs.readFileSync(path.join(r.snapshot, "local-changes.patch"), "utf8")).toMatch(
      /setup refreshed/,
    );
    expect(
      r.rows.some(
        (row: { what: string; state: string }) => row.what === LOCK && row.state === "DONE",
      ),
    ).toBe(true);
  });
  it("the lockfile changed upstream too is taken from the new commit, never merged or flagged NEEDS YOU", async () => {
    trackLock();
    write(w.root, LOCK, '{"lockfileVersion":3,"n":"mine"}\n');
    w.push(() => write(w.pusher, LOCK, '{"lockfileVersion":3,"n":2}\n'));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, LOCK), "utf8")).toBe('{"lockfileVersion":3,"n":2}\n');
    expect(r.rows.some((row: { state: string }) => row.state === "NEEDS YOU")).toBe(false);
  });
  it("a lockfile plus another edited file still refuses without a flag", async () => {
    trackLock();
    write(w.root, LOCK, '{"lockfileVersion":3,"n":"setup refreshed"}\n');
    write(w.root, "src/app.txt", "mine\n");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const r = await run(w.root);
    expect(r.code).toBe(2);
    expect(r.text).not.toMatch(/package-lock\.json[^\n]*tracked/);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("mine\n");
  });
});

describe("update-root: config/wheelhouse.lock.json written by setup is not an edit of the owner", () => {
  const LOCK = "config/wheelhouse.lock.json";
  const trackLock = () => {
    w.push(() => write(w.pusher, LOCK, '{"wheels":1}\n'), "chore: wheelhouse lock");
    git(w.root, "pull", "--ff-only");
  };
  it("a refreshed wheelhouse lock does not refuse, is saved in the snapshot and equals the new commit afterwards", async () => {
    trackLock();
    write(w.root, LOCK, '{"wheels":"setup refreshed"}\n');
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, LOCK), "utf8")).toBe('{"wheels":1}\n');
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(fs.readFileSync(path.join(r.snapshot, "local-changes.patch"), "utf8")).toMatch(
      /setup refreshed/,
    );
    expect(
      r.rows.some(
        (row: { what: string; state: string }) => row.what === LOCK && row.state === "DONE",
      ),
    ).toBe(true);
  });
  it("the wheelhouse lock changed upstream too is taken from the new commit, never merged or flagged NEEDS YOU", async () => {
    trackLock();
    write(w.root, LOCK, '{"wheels":"mine"}\n');
    w.push(() => write(w.pusher, LOCK, '{"wheels":2}\n'));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(w.root, LOCK), "utf8")).toBe('{"wheels":2}\n');
    expect(r.rows.some((row: { state: string }) => row.state === "NEEDS YOU")).toBe(false);
  });
  it("the wheelhouse lock plus another edited file still refuses without a flag", async () => {
    trackLock();
    write(w.root, LOCK, '{"wheels":"setup refreshed"}\n');
    write(w.root, "src/app.txt", "mine\n");
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const r = await run(w.root);
    expect(r.code).toBe(2);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("mine\n");
  });
});

/* ---------------------------------------------------------------- diverged, remotes, tokens, setup -- */

const IDENTITY = {
  GIT_AUTHOR_NAME: "owner",
  GIT_AUTHOR_EMAIL: "owner@users.noreply.github.com",
  GIT_COMMITTER_NAME: "owner",
  GIT_COMMITTER_EMAIL: "owner@users.noreply.github.com",
  GIT_CONFIG_NOSYSTEM: "1",
};
/** Runs `fn` with these variables set in this process (git inherits them), then puts every one back. */
async function withEnv<T = any>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const flat = (text: string) => text.replace(/\n\s+/g, " ");
const localCommit = (root: string, rel: string, text: string) => {
  write(root, rel, text);
  git(root, "add", "-A");
  git(root, "commit", "-m", "feat: mine");
};
const treeState = (root: string) => git(root, "status", "--porcelain");

describe("update-root: your commits and GitHub's both moved", () => {
  it("is refused by default (exit 3), names --merge and --rebase, and changes nothing", async () => {
    owned(w.root);
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await run(w.root);
    expect(r.code).toBe(3);
    expect(r.text).toMatch(/--merge/);
    expect(r.text).toMatch(/--rebase/);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
  });

  it("--merge joins GitHub into your branch, keeps your commit and your data, and names a safety ref", async () => {
    const files = owned(w.root);
    const before = files.map((f) => sha(path.join(w.root, f)));
    localCommit(w.root, "src/local.txt", "mine\n");
    const mine = git(w.root, "rev-parse", "HEAD");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await withEnv(IDENTITY, () => run(w.root, { merge: true }));
    expect(r.code, r.text).toBe(0);
    expect(git(w.root, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length).toBe(3);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(fs.readFileSync(path.join(w.root, "src/local.txt"), "utf8")).toBe("mine\n");
    expect(git(w.root, "rev-parse", r.safetyRef)).toBe(mine);
    expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
    expect(treeState(w.root)).toBe("");
    expect(recordFile(w.root).sourceCommit).toBe(git(w.root, "rev-parse", "HEAD"));
  });

  it("--rebase replays your commit on top of GitHub", async () => {
    owned(w.root);
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const upstream = git(w.pusher, "rev-parse", "HEAD");
    const r = await withEnv(IDENTITY, () => run(w.root, { rebase: true }));
    expect(r.code, r.text).toBe(0);
    expect(git(w.root, "rev-parse", "HEAD~1")).toBe(upstream);
    expect(fs.readFileSync(path.join(w.root, "src/local.txt"), "utf8")).toBe("mine\n");
    expect(git(w.root, "rev-parse", r.safetyRef)).not.toBe(git(w.root, "rev-parse", "HEAD"));
  });

  for (const mode of ["merge", "rebase"] as const) {
    it(`a ${mode} conflict is aborted by git: HEAD, the tree and your data stay byte-identical (exit 3)`, async () => {
      const files = owned(w.root);
      const before = files.map((f) => sha(path.join(w.root, f)));
      localCommit(w.root, "src/app.txt", "local\n");
      w.push(() => write(w.pusher, "src/app.txt", "upstream\n"));
      const head = git(w.root, "rev-parse", "HEAD");
      const r = await withEnv(IDENTITY, () => run(w.root, { [mode]: true }));
      expect(r.code, r.text).toBe(3);
      expect(flat(r.text)).toMatch(new RegExp(`${mode} stopped`));
      expect(flat(r.text)).toMatch(/refs\/friday\/pre-update-/);
      expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
      expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("local\n");
      expect(treeState(w.root)).toBe("");
      for (const busy of ["MERGE_HEAD", "rebase-merge", "rebase-apply"]) {
        expect(fs.existsSync(path.join(w.root, ".git", busy)), busy).toBe(false);
      }
      expect(git(w.root, "rev-parse", r.safetyRef)).toBe(head);
      expect(files.map((f) => sha(path.join(w.root, f)))).toEqual(before);
    });
  }

  it("never invents an identity: with no user.name and user.email a merge is refused before anything changes", async () => {
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const empty = path.join(w.base, "empty.gitconfig");
    fs.writeFileSync(empty, "");
    const r = await withEnv(
      {
        GIT_CONFIG_GLOBAL: empty,
        GIT_CONFIG_NOSYSTEM: "1",
        EMAIL: undefined,
        GIT_AUTHOR_NAME: undefined,
        GIT_AUTHOR_EMAIL: undefined,
        GIT_COMMITTER_NAME: undefined,
        GIT_COMMITTER_EMAIL: undefined,
      },
      () => run(w.root, { merge: true }),
    );
    expect(r.code).toBe(2);
    expect(flat(r.text)).toMatch(/no user\.name and user\.email/);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(fs.existsSync(path.join(w.root, "backup"))).toBe(false);
  });

  it("a rebase refuses tracked edits unless --discard-local; a merge refuses edits in the way", async () => {
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    write(w.root, "src/app.txt", "my edit\n");
    const r = await withEnv(IDENTITY, () => run(w.root, { rebase: true, keepLocal: true }));
    expect(r.code).toBe(2);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("my edit\n");
    const m = await withEnv(IDENTITY, () => run(w.root, { merge: true, keepLocal: true }));
    expect(m.code).toBe(2);
    const ok = await withEnv(IDENTITY, () => run(w.root, { merge: true, discardLocal: true }));
    expect(ok.code, ok.text).toBe(0);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
    expect(fs.readFileSync(path.join(ok.snapshot, "local-files", "src", "app.txt"), "utf8")).toBe(
      "my edit\n",
    );
  });

  it("the console asks which way when neither flag is given, and 3 stops", async () => {
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const stop = await run(w.root, {}, { canAsk: () => true, ask: async () => "3" });
    expect(stop.code).toBe(3);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    const merge = await withEnv(IDENTITY, () =>
      run(w.root, {}, { canAsk: () => true, ask: async () => "1" }),
    );
    expect(merge.code, merge.text).toBe(0);
    expect(merge.join).toBe("merge");
  });

  it("the app panel never gets the question (no --merge from there): it is refused with the options", async () => {
    localCommit(w.root, "src/local.txt", "mine\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root, { fromApp: true }, { canAsk: () => true, ask: async () => "1" });
    expect(r.code).toBe(3);
  });
});

describe("update-root: the remote is chosen by what it points at", () => {
  it("a renamed remote is the same repository and is fast-forwarded", async () => {
    git(w.root, "remote", "rename", "origin", "upstream");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root);
    expect(r.code, r.text).toBe(0);
    expect(r.remoteName).toBe("upstream");
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("two\n");
  });

  it("with a fork as origin and the official repository as upstream, upstream is used", async () => {
    const fork = path.join(w.base, "fork.git");
    git(w.base, "clone", "--bare", w.origin, fork);
    git(w.root, "remote", "rename", "origin", "upstream");
    git(w.root, "remote", "add", "origin", fork);
    w.push(() => write(w.pusher, "src/app.txt", "official\n"));
    const r = await run(w.root);
    expect(r.code, r.text).toBe(0);
    expect(r.remoteName).toBe("upstream");
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("official\n");
  });

  it("none matching: every remote is named and --remote / --remote-name is offered; --remote-name picks one", async () => {
    const other = path.join(w.base, "other.git");
    git(w.base, "clone", "--bare", w.origin, other);
    git(w.root, "remote", "set-url", "origin", other);
    const r = await run(w.root);
    expect(r.code).toBe(2);
    expect(r.remoteMismatch).toBeTruthy();
    const two = path.join(w.base, "two.git");
    git(w.base, "clone", "--bare", w.origin, two);
    git(w.root, "remote", "add", "extra", two);
    const named = await run(w.root);
    expect(named.code).toBe(2);
    expect(flat(named.text)).toMatch(/None of this folder's remotes/);
    expect(flat(named.text)).toMatch(/--remote-name/);
    const picked = await run(w.root, { remoteName: "extra", remote: two });
    expect(picked.code, picked.text).toBe(0);
    const missing = await run(w.root, { remoteName: "nope" });
    expect(missing.code).toBe(2);
    expect(flat(missing.text)).toMatch(/no remote named nope/);
  });

  it("pure: parseRemotes, selectRemote and the fetch plan (no git, runs everywhere)", () => {
    const remotes = upd.parseRemotes(
      "origin\thttps://github.com/me/fork.git (fetch)\norigin\thttps://github.com/me/fork.git (push)\nupstream\tgit@github.com:devendrarj25/FRIDAY-AI-ASSISTANT.git (fetch)\nupstream\tgit@github.com:devendrarj25/FRIDAY-AI-ASSISTANT.git (push)\n",
    );
    expect(remotes.map((r: { name: string }) => r.name)).toEqual(["origin", "upstream"]);
    expect(upd.selectRemote(remotes, identity.REPOSITORY).name).toBe("upstream");
    expect(upd.selectRemote(remotes, "https://github.com/me/fork").name).toBe("origin");
    expect(upd.selectRemote(remotes, "https://github.com/x/y")).toBeNull();
    expect(upd.selectRemote(remotes, "x", "origin").name).toBe("origin");
    const ssh = { name: "origin", url: "git@github.com:o/r.git" };
    // a token cannot travel over ssh: the explicit https URL of the same repository is fetched instead
    expect(upd.fetchPlan(ssh, "ghp_token_value")).toMatchObject({
      from: "https://github.com/o/r.git",
      viaUrl: true,
    });
    expect(upd.fetchPlan(ssh, "")).toMatchObject({ from: "origin", viaUrl: false, ssh: true });
    expect(upd.fetchPlan({ name: "origin", url: "https://github.com/o/r.git" }, "t")).toMatchObject(
      { from: "origin", viaUrl: false },
    );
    expect(upd.fetchPlan({ name: "origin", url: "/tmp/o.git" }, "t")).toMatchObject({
      from: "origin",
    });
    expect(upd.githubRepoOf("ssh://git@github.com/o/r/")).toBe("o/r");
    expect(upd.githubRepoOf("https://gitlab.com/o/r")).toBe("");
  });

  it("pure: a failed apply puts back only files that are not your edits", () => {
    expect(upd.halfApplied(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
    expect(upd.halfApplied([], ["b"])).toEqual([]);
  });
});

describe("update-root: the saved Settings source, the token and the events", () => {
  it("reads only the non-secret keys of the saved Settings source", () => {
    write(
      w.root,
      "config/github.json",
      JSON.stringify({
        repo: "me/fork",
        branch: "dev",
        token: "ghp_SHOULD_NOT_BE_READ",
        autoCheck: true,
      }),
    );
    const saved = upd.readSavedSource(w.root);
    expect(saved).toMatchObject({ repo: "me/fork", branch: "dev", autoCheck: true });
    expect(JSON.stringify(saved)).not.toContain("ghp_");
    expect(Object.keys(saved).sort()).toEqual(
      ["autoCheck", "autoDownload", "branch", "channel", "metered", "repo"].sort(),
    );
    expect(upd.readSavedSource(path.join(w.base, "nothing-here")).repo).toBe("");
  });

  it("a saved fork steers a run that names no remote: the official origin is then the mismatch", async () => {
    write(w.root, "config/github.json", JSON.stringify({ repo: "me/fork" }));
    const r = await upd.updateRoot(
      { root: w.root },
      {
        out: () => {},
        isRunning: () => false,
        runNpm: () => 0,
        width: () => 79,
        sleep: async () => {},
      },
    );
    expect(r.code).toBe(2);
    expect(r.remoteMismatch.expected).toBe("https://github.com/me/fork");
  });

  it("a private repository from a console: a hidden token is asked, kept in memory, sent only in the scoped header", async () => {
    const TOKEN = "github_pat_ONLYFORTHISTEST0123456789";
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const seenAuth: string[] = [];
    const server = http.createServer((req, res) => {
      const a = req.headers.authorization;
      if (!a) {
        res.writeHead(401, { "www-authenticate": 'Basic realm="x"' });
        res.end();
        return;
      }
      seenAuth.push(a);
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const url = `${base}/o/r.git`;
    git(w.root, "remote", "set-url", "origin", url);
    const asked: string[] = [];
    try {
      const r = await withEnv(
        {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "credential.helper",
          GIT_CONFIG_VALUE_0: "",
          GCM_INTERACTIVE: "never",
        },
        () =>
          run(
            w.root,
            { remote: url },
            {
              canAsk: () => true,
              askHidden: async (q: string) => {
                asked.push(q);
                return TOKEN;
              },
              hosts: { web: base, api: base },
              fetch: async () => ({ status: 200, headers: { get: () => null } }),
            },
          ),
      );
      expect(asked.length).toBe(1);
      // git sent the header the environment carried (Basic x-access-token:<token>), only to this host
      expect(seenAuth.length).toBeGreaterThan(0);
      expect(seenAuth.every((a) => a === `Basic ${basic}`)).toBe(true);
      expect(r.code).toBe(1);
      for (const form of [TOKEN, basic]) {
        expect(r.text.includes(form)).toBe(false);
        expect(fs.readFileSync(path.join(w.root, ".git", "config"), "utf8").includes(form)).toBe(
          false,
        );
        const sys = path.join(w.root, "system");
        if (fs.existsSync(sys)) {
          for (const f of fs.readdirSync(sys, { withFileTypes: true })) {
            if (f.isFile()) {
              expect(fs.readFileSync(path.join(sys, f.name), "utf8").includes(form)).toBe(false);
            }
          }
        }
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("the advice without a console names the console and never a token; the auth test is exact", () => {
    const advice = upd.fetchFailureAdvice(
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "main",
    );
    expect(advice).toMatch(/asks for a read-only token/);
    expect(advice).toMatch(/never reads or stores a token and never uses GITHUB_TOKEN/);
    expect(upd.authFailure("fatal: Authentication failed for 'x'")).toBe(true);
    expect(upd.authFailure("connection reset")).toBe(false);
  });

  it("failure wording: 5xx, repository not found, 403 SSO and the ssh key each have their own sentence", () => {
    const five = upd.fetchFailureAdvice(
      "fatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 503",
      "main",
    );
    expect(five).toMatch(/server error \(5xx\)/);
    expect(five).toMatch(/few minutes/);
    expect(
      upd.fetchFailureAdvice("fatal: repository 'https://github.com/o/r/' not found", "main"),
    ).toMatch(/no repository at this address/);
    const sso = upd.fetchFailureAdvice(
      "fatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 403",
      "main",
    );
    expect(sso).toMatch(/SSO/);
    expect(sso).toMatch(/repo scope/);
    expect(
      upd.fetchFailureAdvice("git@github.com: Permission denied (publickey).", "main", {
        ssh: true,
      }),
    ).toMatch(/ssh key/);
    for (const text of [five, sso]) expect(text).not.toMatch(/skipped|optional|offered/i);
  });

  it("--check with your tracked edits previews instead of refusing, and says which flag the real run needs", async () => {
    write(w.root, "src/app.txt", "my edit\n");
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = await run(w.root, { check: true });
    expect(r.code, r.text).toBe(0);
    expect(flat(r.text)).toMatch(/1 of them also change upstream/);
    expect(flat(r.text)).toMatch(/--keep-local/);
    expect(fs.readFileSync(path.join(w.root, "src/app.txt"), "utf8")).toBe("my edit\n");
    const real = await run(w.root);
    expect(real.code).toBe(2);
  });

  it("--build with a failed npm ci does not build, ends with code 7, names the setup command and no installer row", async () => {
    w.push(() => write(w.pusher, "package.json", '{"name":"x","version":"1.0.1"}\n'));
    const calls: string[][] = [];
    const r = await run(
      w.root,
      { build: true },
      {
        runNpm: async (args: string[]) => {
          calls.push(args);
          return args[0] === "ci" ? 1 : 0;
        },
      },
    );
    expect(calls).toEqual([["ci"]]);
    expect(r.code).toBe(7);
    expect(r.pendingSetup).toContain("npm ci");
    expect(flat(r.text)).toMatch(/build was not started because npm ci failed/);
    expect(flat(r.text)).toMatch(/npm run setup, then npm run update:root:build/);
    expect(r.text).not.toMatch(/then\s+run release/);
    expect(recordFile(w.root).pendingSetup).toContain("npm ci");
  });

  it("changed Python requirements: the next row names npm run setup:python and the closing line says what is still to do", async () => {
    w.push(() => write(w.pusher, "kernel/requirements.txt", "fastapi\n"));
    const r = await run(w.root);
    expect(r.code).toBe(0);
    expect(flat(r.text)).toMatch(
      /npm run setup:python \(or npm run build:win, which runs setup first\)/,
    );
    expect(flat(r.text)).toMatch(/Still to do: npm run setup:python/);
  });

  it("--build with changed Python requirements: the build that follows does the work, so the closing line lists nothing as still to do", async () => {
    w.push(() => write(w.pusher, "kernel/requirements.txt", "fastapi\n"));
    const r = await run(w.root, { build: true });
    expect(r.code).toBe(0);
    expect(flat(r.text)).toMatch(/the build that starts now refreshes the Python packages/);
    expect(flat(r.text)).toMatch(/building now with npm run build:win/);
    expect(flat(r.text)).not.toMatch(/Still to do/);
    expect(flat(r.text)).not.toMatch(/run npm run setup:python/);
  });

  it("--json-events prints one JSON object per line, ends with the result, and holds no secret and no outside path", () => {
    w.push(() => write(w.pusher, "src/app.txt", "two\n"));
    const r = cli(w.root, ["--json-events", "--check"], {
      GITHUB_TOKEN: ENV_DECOY,
    });
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.split(/\r?\n/).filter(Boolean);
    expect(lines.length).toBeGreaterThan(3);
    const events = lines.map((l: string) => JSON.parse(l));
    expect(events.some((e: { type: string }) => e.type === "step")).toBe(true);
    expect(events.some((e: { type: string }) => e.type === "row")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "result", code: 0 });
    expect(r.stdout).not.toContain("ghp_from_the_environment");
    expect(r.stdout).not.toContain(w.root);
    expect(r.stdout).not.toContain("[FRIDAY]");
  });

  it("a fetch that fails is tried once more after a short wait", async () => {
    const gone = path.join(w.base, "gone.git");
    git(w.root, "remote", "set-url", "origin", gone);
    const waits: number[] = [];
    const r = await run(
      w.root,
      { remote: gone },
      {
        sleep: async (ms: number) => {
          waits.push(ms);
        },
      },
    );
    expect(r.code).toBe(1);
    expect(waits).toEqual([2000]);
  });
});

describe("update-root: the data map verifies each area by its tier", () => {
  type Rec = { size: number; sha256?: string; mtimeMs?: number };
  type Inv = { areas: Record<string, { copy: boolean; verify: string; files: Map<string, Rec> }> };
  const inv = upd.inventory as (
    root: string,
    o: { tracked: Set<string>; untracked?: string[]; tick?: () => void },
  ) => Inv;

  it("hashes copied areas, takes size and time for stat areas and only names for cache areas", () => {
    const tiers = Object.fromEntries(
      (upd.PROTECTED_AREAS as Array<{ name: string; copy: boolean; verify: string }>).map((a) => [
        a.name,
        a.verify,
      ]),
    );
    for (const a of upd.PROTECTED_AREAS as Array<{ name: string; copy: boolean; verify: string }>)
      if (a.copy) expect(tiers[a.name], a.name).toBe("content");
    for (const name of ["downloads", "models", "installations", "logs", "browser"])
      expect(tiers[name], name).toBe("stat");
    expect(tiers["caches"]).toBe("names");
    const root = fs.mkdtempSync(path.join(sandbox, "tiers-"));
    write(root, "conversations/a.json", "chat");
    write(root, "models/m.gguf", "model");
    write(root, "training/venv/x.py", "x");
    const reads: string[] = [];
    const real = fs.readFileSync;
    fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof file === "string") reads.push(path.resolve(file));
      return (real as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync;
    let map: Inv;
    try {
      map = inv(root, { tracked: new Set() });
    } finally {
      fs.readFileSync = real;
    }
    expect(reads).toEqual([path.resolve(root, "conversations", "a.json")]);
    const chat = map.areas["conversations"]!.files.get("conversations/a.json")!;
    expect(chat.sha256).toMatch(/^[0-9a-f]{64}$/);
    const model = map.areas["models"]!.files.get("models/m.gguf")!;
    expect(model.sha256).toBeUndefined();
    expect(model.size).toBe(5);
    expect(model.mtimeMs).toBeGreaterThan(0);
    const cached = map.areas["caches"]!.files.get("training/venv/x.py")!;
    expect(cached).toBeDefined();
    expect(cached.sha256).toBeUndefined();
    expect(cached.mtimeMs).toBeUndefined();
    expect(map.areas["caches"]!.verify).toBe("names");
  });

  it("ticks while a large tree is walked, so the update lock keeps beating", () => {
    const root = fs.mkdtempSync(path.join(sandbox, "tick-"));
    const dir = path.join(root, "cache", "many");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 10_001; i += 1) fs.writeFileSync(path.join(dir, `f${i}`), "");
    let ticks = 0;
    const map = inv(root, { tracked: new Set(), tick: () => (ticks += 1) });
    expect(map.areas["caches"]!.files.size).toBe(10_001);
    expect(ticks).toBe(2);
    // Both routes pass the lock's heartbeat as the tick.
    const git = fs.readFileSync(path.join(REPO, "scripts", "update-root.cjs"), "utf8");
    expect(git.match(/tick: \(\) => ctl\.lock\?\.touch\(\)/g)?.length).toBe(2);
    const archive = fs.readFileSync(path.join(REPO, "scripts", "update-root-archive.cjs"), "utf8");
    expect(archive.match(/tick: \(\) => ctl\.lock\?\.touch\(\)/g)?.length).toBe(2);
  });

  it("names the never-copied area of a path, so an incoming file there is refused", () => {
    const area = upd.neverCopiedArea as (rel: string) => string;
    expect(area("models/x.gguf")).toBe("models");
    expect(area("training/venv/a.py")).toBe("caches");
    expect(area("Runtime/readiness.json")).toBe("installations");
    expect(area("conversations/a.json")).toBe("");
    expect(area("scripts/update-root.cjs")).toBe("");
    expect(area("modelsx/readme.md")).toBe("");
    const archive = fs.readFileSync(path.join(REPO, "scripts", "update-root-archive.cjs"), "utf8");
    expect(archive).toMatch(/E\.neverCopiedArea\(/);
    expect(archive).toMatch(/EXIT\.COLLISION/);
  });
});

describe("--keep-extra on the command line", () => {
  it("parseArgs reads --keep-extra into options.keepExtra and the usage text names it", () => {
    expect(upd.parseArgs(["--keep-extra"]).keepExtra).toBe(true);
    expect(upd.parseArgs(["--github", "--keep-extra", "--check"])).toMatchObject({
      source: "github",
      keepExtra: true,
      check: true,
    });
    expect(upd.parseArgs(["--github"]).keepExtra).toBeUndefined();
    expect(upd.parseArgs(["--keep-extra"]).unknown).toBeUndefined();
    const text = fs.readFileSync(path.join(REPO, "scripts", "update-root.cjs"), "utf8");
    const help = text.slice(text.indexOf("const HELP = `"), text.indexOf("async function cli("));
    expect(help).toMatch(/--keep-extra/);
    expect(help).toMatch(/\[--keep-extra\]|--keep-extra\s{2,}/);
  });
});

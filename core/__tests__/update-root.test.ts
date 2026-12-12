/**
 * FRIDAY · update the whole folder from GitHub (scripts/update-root.cjs). Real git in throwaway repositories under the
 * OS temp folder: a bare "origin", a clone as the FRIDAY root, a second clone that pushes the fix.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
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
        ...deps,
      },
    )
    .then(
      (r: {
        code: number;
        snapshot: string;
        rows: { state: string; what: string; detail: string }[];
      }) => ({ ...r, text: lines.join("\n") }),
    );
};

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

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
    expect(r.text).toMatch(/not a Git checkout/);
    expect(r.text).toContain(`${identity.REPOSITORY}.git`);
    expect(fs.readdirSync(bare)).toEqual([]);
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
    git(w.root, "checkout", "--detach");
    const detached = await run(w.root);
    expect(detached.code).toBe(2);
    expect(detached.text).toMatch(/no branch/);
    git(w.root, "checkout", "main");

    const empty = path.join(w.base, "empty");
    git(w.base, "init", "-q", "-b", "main", empty);
    git(empty, "remote", "add", "origin", w.origin);
    const none = await run(empty);
    expect(none.code).toBe(2);
    expect(none.text).toMatch(/no commit/);

    git(w.origin, "tag", "v1", "main");
    const tag = await run(w.root, { branch: "v1" });
    expect(tag.code).toBe(2);
    git(w.origin, "update-ref", "-d", "refs/heads/zzz");
    const missing = await run(w.root, { branch: "zzz" });
    expect(missing.code).toBe(2);
    git(w.root, "switch", "-c", "zzz");
    const noBranch = await run(w.root, { branch: "zzz" });
    expect(noBranch.code).toBe(1);
    expect(noBranch.text).toMatch(/no branch named zzz/);
    git(w.root, "switch", "main");

    const gone = await run(path.join(w.base, "does-not-exist"));
    expect(gone.code).toBe(2);
    expect(gone.text).toMatch(/not a folder/);
    expect(gone.text).not.toMatch(/Git is not installed/);

    fs.writeFileSync(path.join(w.root, ".git", "index.lock"), "");
    const busy = await run(w.root);
    expect(busy.code).toBe(2);
    expect(busy.text).toMatch(/index\.lock/);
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
      /"--abort"/,
      /--hard/,
      /"checkout",\s*"\."/,
      /"checkout",\s*"--",\s*"\."/,
      /rmSync|unlinkSync|rmdirSync/,
    ]) {
      expect(code).not.toMatch(bad);
    }
    const checkout = [...code.matchAll(/git\(\["checkout"[^\]]*\]/g)].map((m) => m[0]);
    // Each checkout restores exactly one named list of tracked files: the ones you chose to discard, the ones set aside
    // for the three-way merge (both listed in the snapshot first), and the half-applied ones of an update that was killed.
    expect(checkout).toEqual([
      'git(["checkout", "HEAD", "--", ...partialApply]',
      'git(["checkout", "HEAD", "--", ...lockGenerated]',
      'git(["checkout", "HEAD", "--", ...localChanged]',
      'git(["checkout", "HEAD", "--", ...heldBack]',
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

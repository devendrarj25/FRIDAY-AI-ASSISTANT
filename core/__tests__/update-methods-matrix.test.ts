/**
 * FRIDAY · the update methods matrix. Every way FRIDAY is brought up to date runs here through its REAL engine, end to
 * end, against throwaway repositories and loopback servers, and every cell asserts two things: the outcome, and that a
 * fake FRIDAY root filled with owner data in every owner folder is byte-identical afterwards.
 *
 *   1  CLI, Git route        (scripts/update-root.cjs)          public, private + token, diverged, local edits, lockfile
 *   2  CLI, archive route    (scripts/update-root-archive.cjs)  public, private 404 then token, zip, zip-slip, downgrade, same commit
 *   3  in-app folder update  (the same engine with by "in-app", and the worker)  git, archive, cancel, undo
 *   4  EXE update engine     (scripts/update-app.cjs, electron/github-sync.cjs, update-safety, portable-update)
 *   5  the shared record and lock: two methods never run together
 *
 * Hermetic: no network beyond 127.0.0.1, no sh wrapper, no git test knob, short paths. Windows itself is not exercised
 * (the cmd wrapper, Setup, a locked file, schannel, GCM and a real GitHub stay unverified until the owner runs them).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { describeRootResult } from "../../src/lib/friday/root-update";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const upd = require_(path.join(base, "scripts/update-root.cjs"));
const arc = require_(path.join(base, "scripts/update-root-archive.cjs"));
const snaps = require_(path.join(base, "scripts/update-root-snapshots.cjs"));
const app = require_(path.join(base, "scripts/update-app.cjs"));
const shared = require_(path.join(base, "electron/update-record.cjs"));
const safety = require_(path.join(base, "electron/update-safety.cjs"));
const portable = require_(path.join(base, "electron/portable-update.cjs"));
const rootUpdate = require_(path.join(base, "electron/root-update.cjs"));
const vendor = require_(path.join(base, "electron/vendor-sources.cjs"));
const sync = require_(path.join(base, "electron/github-sync.cjs"));

const REPO = "devendrarj25/FRIDAY-AI-ASSISTANT";
const TOKEN = "github_pat_MATRIXONLY0123456789abcdef";
// Built from parts so the secret scan does not read a decoy as a real key.
const ENV_DECOY = ["ghp", "from", "the", "environment", "0123456789"].join("_");
const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "fmx-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

let counter = 0;
const fresh = (label: string) => path.join(sandbox, `${label}${(counter += 1)}`);

const sha = (file: string) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const write = (root: string, rel: string, text: string | Buffer) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, ...rel.split("/")));
const flat = (text: string) => text.replace(/\s+/g, " ");

/* ----------------------------------------------------------------------------- the owner's data -- */

/** One file in every folder the storage contract hands to the owner (conversations ... installers, keys, settings). */
const OWNER: Record<string, string> = {
  "conversations/active/chat-1.json": '{"mine":1}',
  "conversations/history/old.json": "[1,2,3]",
  "brain-data/knowledge/k.md": "my knowledge",
  "memory/permanent/m.json": '{"m":1}',
  "database/friday.db": "SQLITE-BYTES",
  "models/local/model.gguf": "MODEL-BYTES",
  "voices/me.onnx": "VOICE",
  "resources/voices/mine.onnx": "VOICE2",
  "security/vault.bin": "VAULT",
  "browser/profile/state": "BROWSER",
  "projects/p1/readme.txt": "PROJECT",
  "workspace/w.txt": "WORKSPACE",
  "sandbox/s.txt": "SANDBOX",
  "preferences/p.json": "{}",
  "state/s.json": '{"s":1}',
  "tasks/t.json": "[]",
  "knowledge/n.md": "NOTES",
  "library/l.txt": "LIB",
  "data/store.json": '{"d":1}',
  "downloads/big.bin": "DOWNLOAD",
  "installer/installers/tool.exe": "INSTALLED",
  "runtime/py/python.exe": "PY",
  "cache/x.cache": "C",
  "logs/friday.log": "LOG",
  "backup/old/x.txt": "OLD BACKUP",
  "agents/installed/a.json": "{}",
  "plugins/installed/p.json": "{}",
  "skills/custom/s.md": "SKILL",
  "workflows/saved/w.json": "{}",
  "config/friday-settings.json": '{"mine":true}',
  "config/github.json": '{"autoCheck":true}',
  ".env": "SECRET=1",
};
const seedOwner = (root: string) => {
  for (const [rel, text] of Object.entries(OWNER)) write(root, rel, text);
};
const ownerHashes = (root: string) =>
  Object.fromEntries(
    Object.keys(OWNER)
      // The saved update settings are merged (lastCheck is stamped), never replaced: the EXE cells check them by key.
      .filter((rel) => !(HOLD_GITHUB_JSON.on && rel === "config/github.json"))
      .map((rel) => [rel, sha(path.join(root, ...rel.split("/")))]),
  );
const HOLD_GITHUB_JSON = { on: false };
const expectOwnerIntact = (root: string, before: Record<string, string>) => {
  expect(ownerHashes(root)).toEqual(before);
  if (HOLD_GITHUB_JSON.on)
    expect(JSON.parse(read(root, "config/github.json")).autoCheck).toBe(true);
};

/** No secret appears in any file under `root` (the plain token and its base64 form), and none in `text`. */
function expectNoToken(root: string, ...texts: string[]) {
  for (const t of texts) {
    expect(t.includes(TOKEN)).toBe(false);
    expect(t.includes(BASIC)).toBe(false);
  }
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (fs.statSync(full).size < 4 * 1024 * 1024) {
        const bytes = fs.readFileSync(full).toString("latin1");
        expect(bytes.includes(TOKEN), full).toBe(false);
        expect(bytes.includes(BASIC), full).toBe(false);
      }
    }
  }
}

/* ------------------------------------------------------------------------------------ git world -- */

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

/** origin (bare) + root (a clone: the FRIDAY folder) + seed (a second clone that pushes the upstream change). */
function world(name = "FRIDAY") {
  const dir = fresh("g");
  const origin = path.join(dir, "origin.git");
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "--bare", "-b", "main", origin);
  const seed = path.join(dir, "seed");
  git(dir, "clone", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", origin, seed);
  git(seed, "checkout", "-b", "main");
  write(seed, "package.json", '{"name":"x","version":"1.0.0"}\n');
  write(seed, "package-lock.json", '{"lockfileVersion":3,"v":1}\n');
  write(seed, "src/app.txt", "one\n");
  write(seed, "src/other.txt", "other\n");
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
  const root = path.join(dir, name);
  git(dir, "clone", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", origin, root);
  // The engine writes a merge as the checkout's own identity (it never invents one), so a CI runner needs one here.
  git(root, "config", "user.name", "owner");
  git(root, "config", "user.email", "owner@users.noreply.github.com");
  const push = (fn: () => void, message = "fix: upstream") => {
    fn();
    git(seed, "add", "-A", "-f");
    git(seed, "commit", "-m", message);
    git(seed, "push", "origin", "main");
  };
  return { dir, origin, root, seed, push };
}

type Deps = Record<string, unknown>;
type Opts = Record<string, unknown>;
const baseDeps = (lines: string[], extra: Deps = {}): Deps => ({
  out: (t: string) => lines.push(t),
  isRunning: () => false,
  runNpm: () => 0,
  width: () => 100,
  sleep: async () => {},
  canAsk: () => false,
  ...extra,
});
async function runRoot(root: string, options: Opts = {}, extra: Deps = {}) {
  const lines: string[] = [];
  const r = await upd.updateRoot({ root, ...options }, baseDeps(lines, extra));
  return { ...r, text: lines.join("\n") } as Record<string, any> & { text: string; code: number };
}

/** A git smart-HTTP server (git http-backend) that answers only with the owner's token: "a private repository". */
async function privateGitServer(projectRoot: string) {
  const seen: Array<{ url: string; auth: string }> = [];
  const server = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || "");
    seen.push({ url: req.url || "", auth });
    if (auth !== `Basic ${BASIC}`) {
      res.writeHead(auth ? 403 : 401, { "www-authenticate": 'Basic realm="friday"' });
      res.end("denied");
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const u = new URL(req.url || "/", "http://x");
      const cgi = spawn("git", ["http-backend"], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: projectRoot,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method || "GET",
          PATH_INFO: u.pathname,
          QUERY_STRING: u.search.slice(1),
          CONTENT_TYPE: String(req.headers["content-type"] || ""),
          CONTENT_LENGTH: String(body.length),
          HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] || ""),
          HTTP_GIT_PROTOCOL: String(req.headers["git-protocol"] || ""),
          REMOTE_USER: "x-access-token",
          REMOTE_ADDR: "127.0.0.1",
        },
      });
      const out: Buffer[] = [];
      cgi.stdout.on("data", (c) => out.push(c));
      cgi.on("close", () => {
        const all = Buffer.concat(out);
        const cut = all.indexOf("\r\n\r\n");
        const head = all.subarray(0, cut < 0 ? 0 : cut).toString("latin1");
        const headers: Record<string, string> = {};
        let status = 200;
        for (const line of head.split("\r\n")) {
          const at = line.indexOf(":");
          if (at < 0) continue;
          const k = line.slice(0, at).trim();
          const v = line.slice(at + 1).trim();
          if (k.toLowerCase() === "status") status = Number.parseInt(v, 10) || 200;
          else headers[k] = v;
        }
        res.writeHead(status, headers);
        res.end(all.subarray(cut < 0 ? 0 : cut + 4));
      });
      cgi.stdin.end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

/**
 * A private repository is served here by `git http-backend`, and the token reaches git through GIT_CONFIG_* (git 2.31 and
 * newer). A machine without either skips those cells, visibly, once decided here; the version gate itself is a pure function
 * (gitSupportsConfigEnv, pinned in root-update-engine.test.ts) and covers the Windows Git versions.
 */
const PRIVATE_GIT = (() => {
  const version = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (version.status !== 0 || !upd.gitSupportsConfigEnv(version.stdout)) return false;
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (exec.status !== 0) return false;
  const dir = exec.stdout.trim();
  return ["git-http-backend", "git-http-backend.exe"].some((name) =>
    fs.existsSync(path.join(dir, name)),
  );
})();

const withEnv = async <T>(patch: Record<string, string>, fn: () => Promise<T>) => {
  const old: Record<string, string | undefined> = {};
  for (const k of Object.keys(patch)) {
    old[k] = process.env[k];
    process.env[k] = patch[k]!;
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(patch)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
};

/* =============================================================================== 1  CLI, Git route == */

describe("1  the CLI, Git route (npm run update:root in a checkout)", () => {
  let w: ReturnType<typeof world>;
  let before: Record<string, string>;
  beforeEach(() => {
    w = world();
    seedOwner(w.root);
    before = ownerHashes(w.root);
  });

  it("public origin: fast-forwards the sources, the record says cmd, the data is byte-identical", async () => {
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    const r = await runRoot(w.root, { remote: w.origin });
    expect(r.code, r.text).toBe(0);
    expect(read(w.root, "src/app.txt")).toBe("two\n");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(git(w.seed, "rev-parse", "HEAD"));
    expect(shared.readRecord(w.root)).toMatchObject({ updatedBy: "cmd" });
    expect(r.text).toMatch(/update 8\/8/);
    expect(r.text).not.toMatch(/skipped|optional|offered/i);
    expectOwnerIntact(w.root, before);
    expect(shared.lockStatus(w.root).held).toBe(false);
  });

  it.skipIf(!PRIVATE_GIT)(
    "private origin: the owner's token travels in git's environment only, the sources update, the data stays",
    async () => {
      const server = await privateGitServer(w.dir);
      const url = `${server.url}/origin.git`;
      git(w.root, "remote", "set-url", "origin", url);
      w.push(() => write(w.seed, "src/app.txt", "private two\n"));
      try {
        await withEnv(
          {
            NO_PROXY: "127.0.0.1",
            no_proxy: "127.0.0.1",
            // The decoys the CMD route must never pick up.
            GITHUB_TOKEN: ENV_DECOY,
            GH_TOKEN: "ghp_decoy_from_gh_login_0002",
          },
          async () => {
            // Without a token the private repository is refused and nothing changes.
            const refused = await runRoot(w.root, { remote: url }, { hosts: { web: server.url } });
            expect(refused.code).not.toBe(0);
            expect(read(w.root, "src/app.txt")).toBe("one\n");
            expect(server.seen.every((s) => !s.auth.includes("decoy"))).toBe(true);
            // With the token (in memory) it updates.
            const events: unknown[] = [];
            const r = await runRoot(
              w.root,
              { remote: url, token: TOKEN, onEvent: (e: unknown) => events.push(e) },
              { hosts: { web: server.url } },
            );
            expect(r.code, r.text).toBe(0);
            expect(read(w.root, "src/app.txt")).toBe("private two\n");
            expect(server.seen.some((s) => s.auth === `Basic ${BASIC}`)).toBe(true);
            // Every request that carried a credential carried exactly the owner's token, never a decoy from the environment.
            expect(
              server.seen.filter((s) => s.auth).every((s) => s.auth === `Basic ${BASIC}`),
            ).toBe(true);
            expectNoToken(
              w.root,
              r.text,
              JSON.stringify(events),
              JSON.stringify({ ...r, text: "" }),
              fs.readFileSync(path.join(w.root, ".git", "config"), "utf8"),
            );
          },
        );
        expectOwnerIntact(w.root, before);
      } finally {
        await server.close();
      }
    },
    60_000,
  );

  it("diverged local commits: the safe default stops (exit 3) with HEAD and tree untouched; --merge joins both; a clash is undone", async () => {
    write(w.root, "src/local.txt", "mine\n");
    git(w.root, "add", "src/local.txt");
    git(w.root, "commit", "-m", "feat: mine");
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const stopped = await runRoot(w.root, { remote: w.origin });
    expect(stopped.code).toBe(3);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(read(w.root, "src/app.txt")).toBe("one\n");
    expectOwnerIntact(w.root, before);

    const merged = await runRoot(w.root, { remote: w.origin, merge: true });
    expect(merged.code, merged.text).toBe(0);
    expect(read(w.root, "src/app.txt")).toBe("two\n");
    expect(read(w.root, "src/local.txt")).toBe("mine\n");
    expectOwnerIntact(w.root, before);

    // A clash: the same line changed on both sides is undone, nothing half-merged is left.
    write(w.root, "src/other.txt", "mine other\n");
    git(w.root, "commit", "-am", "feat: mine other");
    w.push(() => write(w.seed, "src/other.txt", "their other\n"), "fix: other");
    const here = git(w.root, "rev-parse", "HEAD");
    const clash = await runRoot(w.root, { remote: w.origin, merge: true });
    expect(clash.code).toBe(3);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(here);
    expect(read(w.root, "src/other.txt")).toBe("mine other\n");
    expect(exists(w.root, ".git/MERGE_HEAD")).toBe(false);
    expectOwnerIntact(w.root, before);
  });

  it("local edits to tracked files: refused by default, kept with --keep-local (patch saved), restored on request", async () => {
    write(w.root, "src/app.txt", "my edit\n");
    w.push(() => write(w.seed, "src/other.txt", "upstream other\n"));
    const refused = await runRoot(w.root, { remote: w.origin });
    expect(refused.code).toBe(2);
    expect(read(w.root, "src/other.txt")).toBe("other\n");
    expect(read(w.root, "src/app.txt")).toBe("my edit\n");
    const kept = await runRoot(w.root, { remote: w.origin, keepLocal: true });
    expect(kept.code, kept.text).toBe(0);
    expect(read(w.root, "src/app.txt")).toBe("my edit\n");
    expect(read(w.root, "src/other.txt")).toBe("upstream other\n");
    expect(fs.readFileSync(path.join(kept["snapshot"], "local-changes.patch"), "utf8")).toMatch(
      /\+my edit/,
    );
    expectOwnerIntact(w.root, before);
  });

  it("a lockfile-only change installs the packages, then builds in that order; a failed install never builds", async () => {
    w.push(() => write(w.seed, "package-lock.json", '{"lockfileVersion":3,"v":2}\n'));
    const calls: string[][] = [];
    const r = await runRoot(
      w.root,
      { remote: w.origin, build: true },
      {
        runNpm: (args: string[]) => {
          calls.push(args);
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(calls).toEqual([["ci"], ["run", "build:win"]]);
    expectOwnerIntact(w.root, before);

    w.push(() => write(w.seed, "package-lock.json", '{"lockfileVersion":3,"v":3}\n'), "fix: lock");
    const failed: string[][] = [];
    const bad = await runRoot(
      w.root,
      { remote: w.origin, build: true },
      {
        runNpm: (args: string[]) => {
          failed.push(args);
          return 1;
        },
      },
    );
    expect(failed).toEqual([["ci"]]);
    expect(bad.code).toBe(upd.EXIT.SETUP_PENDING);
    expect(shared.readRecord(w.root).pendingSetup).toEqual(["npm ci"]);
    expectOwnerIntact(w.root, before);
  });
});

/* ========================================================================= 2  CLI, archive route == */

type Entry = { name: string; data?: string; link?: boolean };
function makeZip(entries: Entry[], comment = "") {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.link ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22 + comment.length);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  end.write(comment, 22, "latin1");
  return Buffer.concat([...locals, centralBuf, end]);
}
const TOP = "FRIDAY-AI-ASSISTANT-main/";
/** version "1.0.0" is FRIDAY 1.2.5.7, "1.0.1" is FRIDAY 1.2.5.8. */
const sourceFiles = (version: string, extra: Record<string, string> = {}): Entry[] =>
  Object.entries({
    "package.json": `{"name":"friday","version":"${version}"}\n`,
    "package-lock.json": `{"lockfileVersion":3,"v":"${version}"}\n`,
    "config/friday-version.json": `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":${version === "1.0.1" ? 8 : 7}}\n`,
    "electron/main.cjs": `// main ${version}\n`,
    "scripts/update-root.cjs": `// engine ${version}\n`,
    "src/app.txt": `app ${version}\n`,
    ...extra,
  }).map(([name, data]) => ({ name: TOP + name, data }));
const zipOf = (version: string, commit: string, extra: Record<string, string> = {}) =>
  makeZip(sourceFiles(version, extra), commit);
const stageZip = (buf: Buffer, name = "FRIDAY-AI-ASSISTANT-main.zip") => {
  const file = path.join(fresh("z"), name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return file;
};
const newRoot = () => {
  const root = path.join(fresh("a"), "FRIDAY");
  fs.mkdirSync(root, { recursive: true });
  return root;
};
const setRevision = (root: string, revision: number) =>
  write(
    root,
    "config/friday-version.json",
    `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":${revision}}\n`,
  );

type GhState = { zip: Buffer; sha: string; private: boolean };
type Seen = { host: string; url: string; authorization?: string | undefined };
/** api.github.com, github.com and codeload on one loopback server; a second loopback server is "another host". */
async function fakeGithub(initial: GhState) {
  const state = { ...initial };
  const seen: Seen[] = [];
  const listen = (s: http.Server) =>
    new Promise<number>((r) =>
      s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)),
    );
  const other = http.createServer((req, res) => {
    seen.push({ host: "other", url: req.url || "", authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/zip" });
    res.end(state.zip);
  });
  const otherBase = `http://127.0.0.1:${await listen(other)}`;
  const main = http.createServer((req, res) => {
    const url = req.url || "";
    const auth = req.headers.authorization;
    seen.push({ host: "main", url, authorization: auth });
    const bearer = auth === `Bearer ${TOKEN}`;
    const send = (code: number, body: string | Buffer = "", h: Record<string, string> = {}) => {
      res.writeHead(code, h);
      res.end(body);
    };
    if (state.private && !bearer && url.includes("/commits/")) return send(404, "not found");
    if (url === `/repos/${REPO}/commits/heads/main`) return send(200, state.sha);
    if (url === `/${REPO}/commits/main.atom`) {
      return send(200, `<feed><id>tag:github.com,2008:Grit::Commit/${state.sha}</id></feed>`);
    }
    if (url === `/repos/${REPO}`) {
      if (auth && !bearer) return send(401, "bad credentials");
      return bearer || !state.private ? send(200, "{}") : send(404, "{}");
    }
    if (url === `/repos/${REPO}/zipball/main`) {
      if (!bearer) return send(404, "not found");
      return send(302, "", { location: `${otherBase}/signed/main.zip` });
    }
    // The download by the commit GitHub named (the route downloads the id first, the branch only when every id URL fails).
    if (url === `/${REPO}/archive/${state.sha}.zip` || url === `/${REPO}/zip/${state.sha}`) {
      if (state.private) return send(404, "not found");
      return send(200, state.zip, { "content-type": "application/zip" });
    }
    if (url === `/${REPO}/archive/refs/heads/main.zip` || url === `/${REPO}/zip/refs/heads/main`) {
      if (state.private) return send(404, "not found");
      return send(200, state.zip, { "content-type": "application/zip" });
    }
    return send(404, "no such route");
  });
  const mainBase = `http://127.0.0.1:${await listen(main)}`;
  return {
    seen,
    set: (patch: Partial<GhState>) => Object.assign(state, patch),
    hosts: { web: mainBase, codeload: mainBase, api: mainBase },
    close: async () => {
      main.closeAllConnections?.();
      other.closeAllConnections?.();
      await Promise.all([new Promise((r) => main.close(r)), new Promise((r) => other.close(r))]);
    },
  };
}

describe("2  the CLI, archive route (npm run update:root in a downloaded folder, no .git)", () => {
  let gh: Awaited<ReturnType<typeof fakeGithub>>;
  beforeEach(async () => {
    gh = await fakeGithub({ zip: zipOf("1.0.0", SHA1), sha: SHA1, private: false });
  });
  afterEach(async () => {
    await gh.close();
  });
  const go = (root: string, options: Opts = {}, extra: Deps = {}) =>
    runRoot(root, { source: "github", ...options }, { hosts: gh.hosts, ...extra });

  it("public repository downloaded over loopback: sources arrive, the baseline and record are written, data identical", async () => {
    const root = newRoot();
    seedOwner(root);
    write(root, "src/app.txt", "old app\n");
    const before = ownerHashes(root);
    const r = await go(root);
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(shared.readRecord(root)).toMatchObject({ updatedBy: "cmd", sourceCommit: SHA1 });
    expect(JSON.parse(read(root, "system/update-archive.json")).commit).toBe(SHA1);
    expect(gh.seen.some((s) => s.authorization)).toBe(false);
    expectOwnerIntact(root, before);
  });

  it("private repository: a 404 without a token asks for one (hidden), the token reaches only the API host, data identical", async () => {
    gh.set({ private: true });
    const root = newRoot();
    seedOwner(root);
    const before = ownerHashes(root);
    const refused = await go(root);
    expect(refused.code).toBe(2);
    expect(refused["needsToken"]).toBe(true);
    expect(exists(root, "package.json")).toBe(false);
    expectOwnerIntact(root, before);

    const answers = ["wrong-token-value-1234", TOKEN];
    const r = await go(
      root,
      {},
      { canAsk: () => true, askHidden: async () => answers.shift(), ask: async () => "" },
    );
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
    const bearer = gh.seen.filter((s) => s.authorization === `Bearer ${TOKEN}`);
    expect(bearer.length).toBeGreaterThan(0);
    expect(bearer.every((s) => s.url.startsWith("/repos/"))).toBe(true);
    expectNoToken(root, r.text);
    expectOwnerIntact(root, before);
  });

  it("a local zip (pasted, quoted path) is used as chosen and the network is never touched", async () => {
    const root = newRoot();
    seedOwner(root);
    const before = ownerHashes(root);
    const file = stageZip(zipOf("1.0.0", SHA1));
    const dead = "http://127.0.0.1:1";
    const r = await runRoot(
      root,
      { zip: `"${file}"` },
      { hosts: { web: dead, codeload: dead, api: dead } },
    );
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(fs.existsSync(file)).toBe(true);
    expectOwnerIntact(root, before);
  });

  it("zip-slip entries and symlinks are refused, nothing is written outside the folder, data identical", async () => {
    const root = newRoot();
    seedOwner(root);
    const before = ownerHashes(root);
    const outside = path.join(path.dirname(root), "escape.txt");
    const slip = stageZip(
      makeZip([...sourceFiles("1.0.0"), { name: `${TOP}../../escape.txt`, data: "evil" }], SHA1),
      "slip.zip",
    );
    const r = await runRoot(root, { zip: slip });
    expect([1, 2]).toContain(r.code);
    expect(fs.existsSync(outside)).toBe(false);
    expect(exists(root, "package.json")).toBe(false);
    const link = stageZip(
      makeZip(
        [...sourceFiles("1.0.0"), { name: `${TOP}src/link`, data: "/etc/passwd", link: true }],
        SHA1,
      ),
      "link.zip",
    );
    expect((await runRoot(root, { zip: link })).code).not.toBe(0);
    expect(exists(root, "package.json")).toBe(false);
    // An archive that carries owner folders never replaces yours.
    const owned = stageZip(
      zipOf("1.0.0", SHA1, {
        "conversations/active/chat-1.json": "THEIRS",
        "data/store.json": "x",
      }),
      "owned.zip",
    );
    const kept = await runRoot(root, { zip: owned });
    expect(kept.code, kept.text).toBe(0);
    expectOwnerIntact(root, before);
  });

  it("the downgrade guard: older is refused (exit 2), --force goes back on purpose, an equal version is allowed", async () => {
    const root = newRoot();
    seedOwner(root);
    setRevision(root, 9);
    write(root, "src/app.txt", "newer app\n");
    const before = ownerHashes(root);
    const old = stageZip(zipOf("1.0.0", SHA1)); // FRIDAY 1.2.5.7
    const refused = await runRoot(root, { zip: old });
    expect(refused.code).toBe(2);
    expect(flat(refused.text)).toMatch(/older than this folder \(1\.2\.5\.9\)/);
    expect(read(root, "src/app.txt")).toBe("newer app\n");
    const forced = await runRoot(root, { zip: old, force: true });
    expect(forced.code, forced.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    const equal = await runRoot(root, { zip: stageZip(zipOf("1.0.0", SHA2)) });
    expect(equal.code, equal.text).toBe(0);
    expect(flat(equal.text)).toMatch(/same version \(1\.2\.5\.7\)/);
    expectOwnerIntact(root, before);
  });

  it("the same commit again is a no-op that downloads nothing; --force downloads once more", async () => {
    const root = newRoot();
    seedOwner(root);
    const before = ownerHashes(root);
    expect((await go(root)).code).toBe(0);
    const archives = () => gh.seen.filter((s) => s.url.includes("/archive/")).length;
    const once = archives();
    // The first download asked for the commit GitHub named, not for the moving branch, and one request was enough.
    expect(once).toBe(1);
    expect(gh.seen.some((s) => s.url === `/${REPO}/archive/${SHA1}.zip`)).toBe(true);
    expect(gh.seen.some((s) => s.url.includes("/archive/refs/heads/"))).toBe(false);
    const again = await go(root);
    expect(again.code).toBe(0);
    expect(again.text).toMatch(/already on the newest/);
    expect(archives()).toBe(once);
    expect((await go(root, { force: true })).code).toBe(0);
    expect(archives()).toBe(once + 1);
    expect(gh.seen.filter((s) => s.url === `/${REPO}/archive/${SHA1}.zip`).length).toBe(2);
    expectOwnerIntact(root, before);
  });
});

/* ============================================================================ 3  in-app folder update == */

describe("3  the in-app folder update (the same engine, by 'in-app')", () => {
  const inApp = (root: string, options: Opts = {}, extra: Deps = {}) =>
    runRoot(root, { by: "in-app", fromApp: true, ...options }, extra);

  it("git: the app applies, the record says in-app, and Undo takes the sources back while the data stays", async () => {
    const w = world();
    seedOwner(w.root);
    const before = ownerHashes(w.root);
    const from = git(w.root, "rev-parse", "HEAD");
    w.push(() => write(w.seed, "src/app.txt", "in-app two\n"));
    const events: Array<{ type: string }> = [];
    const done = await inApp(w.root, {
      remote: w.origin,
      onEvent: (e: { type: string }) => events.push(e),
    });
    expect(done.code, done.text).toBe(0);
    expect(events.some((e) => e.type === "step")).toBe(true);
    expect(read(w.root, "src/app.txt")).toBe("in-app two\n");
    expect(shared.readRecord(w.root)).toMatchObject({ updatedBy: "in-app" });
    expectOwnerIntact(w.root, before);
    const out = await snaps.undoUpdate(
      { root: w.root, snapshot: path.basename(String(done["snapshot"])), by: "in-app" },
      { runNpm: () => 0 },
    );
    expect(out.code, JSON.stringify(out)).toBe(0);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(from);
    expect(read(w.root, "src/app.txt")).toBe("one\n");
    expectOwnerIntact(w.root, before);
    expect(shared.lockStatus(w.root).held).toBe(false);
  });

  it("git: Cancel before the sources change leaves no snapshot and no lock (exit 6)", async () => {
    const w = world();
    seedOwner(w.root);
    const before = ownerHashes(w.root);
    w.push(() => write(w.seed, "src/app.txt", "never\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await inApp(w.root, { remote: w.origin, isCancelled: () => true });
    expect(r.code).toBe(6);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(
      exists(w.root, "backup/old/x.txt") &&
        !fs.readdirSync(path.join(w.root, "backup")).some((d) => d.startsWith("update-")),
    ).toBe(true);
    expect(shared.lockStatus(w.root).held).toBe(false);
    expectOwnerIntact(w.root, before);
  });

  it("git: the real worker the app runs it in checks (changes nothing) and applies", async () => {
    const w = world();
    seedOwner(w.root);
    const before = ownerHashes(w.root);
    w.push(() => write(w.seed, "src/new.txt", "new\n"));
    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
    const updater = rootUpdate.create({
      getRoot: () => w.root,
      getToken: () => TOKEN,
      send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }),
    });
    const head = git(w.root, "rev-parse", "HEAD");
    const checked = await updater.check({ remote: w.origin });
    expect(checked).toMatchObject({ code: 0, changedCount: 1 });
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    const applied = await updater.apply({ remote: w.origin });
    expect(applied).toMatchObject({ code: 0, phase: "applied" });
    expect(read(w.root, "src/new.txt")).toBe("new\n");
    expect(JSON.stringify(sent) + JSON.stringify(applied)).not.toContain(TOKEN);
    expectOwnerIntact(w.root, before);
    expect(updater.idle()).toBe(true);
  }, 60_000);

  describe("archive", () => {
    let gh: Awaited<ReturnType<typeof fakeGithub>>;
    beforeEach(async () => {
      gh = await fakeGithub({ zip: zipOf("1.0.0", SHA1), sha: SHA1, private: false });
    });
    afterEach(async () => {
      await gh.close();
    });

    it("public: applies from GitHub, the lock is 'in-app' while it runs, the record says in-app, Undo restores the old sources", async () => {
      const root = newRoot();
      seedOwner(root);
      write(root, "src/app.txt", "before the app update\n");
      setRevision(root, 6);
      const before = ownerHashes(root);
      const holders: string[] = [];
      const r = await inApp(
        root,
        { source: "github" },
        {
          hosts: gh.hosts,
          runNpm: () => {
            holders.push(String(shared.lockStatus(root).who));
            return 0;
          },
        },
      );
      expect(r.code, r.text).toBe(0);
      expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
      expect(shared.readRecord(root)).toMatchObject({ updatedBy: "in-app", sourceCommit: SHA1 });
      expect(holders.every((h) => h === "in-app")).toBe(true);
      expectOwnerIntact(root, before);
      const back = await snaps.undoUpdate(
        { root, snapshot: path.basename(String(r["snapshot"])), by: "in-app" },
        { runNpm: () => 0 },
      );
      expect(back.code, JSON.stringify(back)).toBe(0);
      expect(read(root, "src/app.txt")).toBe("before the app update\n");
      expectOwnerIntact(root, before);
    });

    it("private: the token saved in Settings is used in memory, only on the API host, and never lands anywhere", async () => {
      gh.set({ private: true });
      const root = newRoot();
      seedOwner(root);
      const before = ownerHashes(root);
      const none = await inApp(root, { source: "github" }, { hosts: gh.hosts });
      expect(none.code).toBe(2);
      expect(none["needsToken"]).toBe(true);
      const events: unknown[] = [];
      const r = await inApp(
        root,
        { source: "github", token: TOKEN, onEvent: (e: unknown) => events.push(e) },
        { hosts: gh.hosts },
      );
      expect(r.code, r.text).toBe(0);
      expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
      expectNoToken(root, r.text, JSON.stringify(events));
      expectOwnerIntact(root, before);
    });

    it("Cancel before anything changes is exit 6 with the folder as it was", async () => {
      const root = newRoot();
      seedOwner(root);
      write(root, "src/app.txt", "mine\n");
      const before = ownerHashes(root);
      const r = await inApp(
        root,
        { source: "github", isCancelled: () => true },
        { hosts: gh.hosts },
      );
      expect(r.code).toBe(6);
      expect(read(root, "src/app.txt")).toBe("mine\n");
      expect(exists(root, "package.json")).toBe(false);
      expect(shared.lockStatus(root).held).toBe(false);
      expectOwnerIntact(root, before);
    });

    it("an installed (packaged) FRIDAY refuses before anything is read or written", async () => {
      const root = newRoot();
      seedOwner(root);
      write(root, "App/FRIDAY.exe", "program");
      const before = ownerHashes(root);
      const r = await inApp(root, { source: "github", packaged: true }, { hosts: gh.hosts });
      expect(r.code).toBe(2);
      expect(r["packagedInstall"]).toBe(true);
      expect(exists(root, "package.json")).toBe(false);
      expect(gh.seen).toHaveLength(0);
      expectOwnerIntact(root, before);
    });
  });
});

/* ================================================================================ 4  the EXE update == */

const BODY = Buffer.alloc(2 * 1024 * 1024 + 17, 9);
const BODY_SHA = crypto.createHash("sha256").update(BODY).digest("hex");
const SETUP_ASSET = "FRIDAY-Setup-1.2.5.8.exe";
const PORTABLE_ASSET = "FRIDAY-Portable-1.2.5.8.exe";

type Release = { assets?: Array<{ name: string; digest?: string | null }>; tag?: string };
/**
 * api.github.com and github.com as an injected fetch (nothing leaves the process). `api`: "ok" answers the release API,
 * "limited" answers 403 with the limit used up, "private" answers 404 until the owner's Bearer token arrives. The
 * github.com pages (releases.atom, the file list, SHA256SUMS.txt) answer for the 403 case and the web twin.
 */
function stubGithubFetch(
  mode: "ok" | "limited" | "private",
  release: Release = {},
  seen: Array<{ url: string; auth: string }> = [],
) {
  const tag = release.tag ?? "v1.2.5.8";
  const assets = release.assets ?? [{ name: SETUP_ASSET, digest: `sha256:${BODY_SHA}` }];
  const reply = (
    status: number,
    body = "",
    headers: Record<string, string> = {},
    finalUrl = "",
  ) => ({
    ok: status >= 200 && status < 300,
    status,
    url: finalUrl,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => body,
    json: async () => JSON.parse(body),
    body: null,
  });
  const releaseJson = {
    tag_name: tag,
    name: tag,
    draft: false,
    prerelease: false,
    published_at: "2026-12-01T00:00:00Z",
    body: "notes",
    assets: assets.map((a, i) => ({
      id: 100 + i,
      name: a.name,
      size: BODY.length,
      digest: a.digest ?? null,
      url: `https://api.github.com/repos/o/r/releases/assets/${100 + i}`,
      browser_download_url: `https://github.com/o/r/releases/download/${tag}/${a.name}`,
    })),
  };
  const sums = assets.map((a) => `${BODY_SHA}  ${a.name}`).join("\n") + "\n";
  const atom = `<feed><entry><id>x</id><updated>2026-12-01T10:00:00Z</updated>
<link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/${tag}"/>
<title>FRIDAY ${tag.slice(1)}</title><content type="html">&lt;p&gt;notes&lt;/p&gt;</content></entry></feed>`;
  const fragment = `<ul>${assets
    .map((a) => `<li><a href="/o/r/releases/download/${tag}/${a.name}">x</a></li>`)
    .join("")}<li><a href="/o/r/releases/download/${tag}/SHA256SUMS.txt">sums</a></li></ul>`;
  return vi.fn(async (url: string, init: { headers?: Record<string, string> } = {}) => {
    const headers = init.headers || {};
    const auth = String(headers["authorization"] || headers["Authorization"] || "");
    seen.push({ url: String(url), auth });
    if (url.startsWith("https://api.github.com/")) {
      if (mode === "limited") {
        return reply(403, "{}", {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "9999999999",
        });
      }
      if (mode === "private" && auth !== `Bearer ${TOKEN}`)
        return reply(404, '{"message":"Not Found"}');
      if (/\/releases\/tags\//.test(url)) return reply(200, JSON.stringify(releaseJson));
      if (/\/releases/.test(url)) return reply(200, JSON.stringify([releaseJson]));
      if (/\/repos\/o\/r$/.test(url)) return reply(200, '{"full_name":"o/r"}');
      return reply(404, "{}");
    }
    if (mode === "limited") {
      if (url.endsWith("/releases/latest"))
        return reply(200, "", {}, `https://github.com/o/r/releases/tag/${tag}`);
      if (url.endsWith("/releases.atom")) return reply(200, atom);
      if (url.includes("/expanded_assets/")) return reply(200, fragment);
      if (url.endsWith("SHA256SUMS.txt")) return reply(200, sums);
      if (url.endsWith(".exe"))
        return reply(206, "", { "content-range": `bytes 0-0/${BODY.length}` });
    }
    return reply(404);
  });
}

describe("4  the EXE update engine (detect, asset, verified download, hand-over, rollback, Portable)", () => {
  let root = "";
  let lines: string[] = [];
  let spawned: Array<{ command: string; args: string[] }> = [];
  let downloads: Array<{ url: string; token: string }> = [];
  let seen: Array<{ url: string; auth: string }> = [];
  let before: Record<string, string> = {};

  beforeEach(() => {
    root = path.join(fresh("e"), "FRIDAY");
    fs.mkdirSync(root, { recursive: true });
    lines = [];
    spawned = [];
    downloads = [];
    seen = [];
    vendor.resetGithubGates();
    sync.manifestCache.clear();
    vendor.setGithubLimitAnnouncer(() => {});
    HOLD_GITHUB_JSON.on = true;
    seedOwner(root);
    write(root, "App/FRIDAY.exe", "program");
    // The installed program's own identity (what update:app compares with), and the folder's config.
    setRevision(path.join(root, "App", "resources"), 7);
    setRevision(root, 7);
    before = ownerHashes(root);
  });
  afterEach(() => {
    HOLD_GITHUB_JSON.on = false;
    vi.unstubAllGlobals();
    vendor.resetGithubGates();
  });

  const downloader =
    (body: Buffer = BODY) =>
    async (o: {
      url: string;
      dest: string;
      token?: string;
      validate?: (f: string) => Promise<string>;
    }) => {
      downloads.push({ url: o.url, token: o.token || "" });
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, body);
      const bad = o.validate ? await o.validate(o.dest) : "";
      return bad ? { ok: false, error: bad } : { ok: true, file: o.dest, bytes: body.length };
    };
  // PowerShell is only the check whether FRIDAY is open (it is not, here); everything else is a start.
  const fakeSpawn = (command: string, args: string[]) => {
    if (command === "powershell.exe") {
      const shell = new EventEmitter();
      setImmediate(() => shell.emit("close", 0));
      return shell;
    }
    spawned.push({ command, args });
    const child = new EventEmitter() as EventEmitter & { pid: number; unref: () => void };
    child.pid = process.pid;
    child.unref = () => {};
    setImmediate(() => child.emit("spawn"));
    return child;
  };
  const go = (argv: string[], extra: Deps = {}) =>
    app.updateApp(["--root", root, "--repo", "o/r", ...argv], {
      out: (l: string) => lines.push(l),
      platform: "win32",
      signatureRun: async () => JSON.stringify({ Status: "NotSigned", Signer: "", Thumbprint: "" }),
      spawn: fakeSpawn,
      downloader: downloader(),
      canAsk: false,
      freeSpace: () => 50 * 1024 ** 3,
      ...extra,
    });

  it("detects through the release API, picks Setup, verifies SHA-256, backs the data up and hands over to the batch launcher", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("ok", {}, seen));
    const checked = await go(["--check"]);
    expect(checked).toMatchObject({ code: 0, available: true, version: "1.2.5.8" });
    expect(downloads).toEqual([]);
    expect(spawned).toEqual([]);
    expect(seen.every((s) => s.auth === "")).toBe(true);

    const r = await go([]);
    expect(r.code, lines.join("\n")).toBe(0);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.url).toContain("Setup");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.args).toEqual(["/d", "/c", ".\\run-update.cmd"]);
    expect(fs.readFileSync(path.join(root, "updates", "run-update.cmd"), "utf8")).toContain(
      SETUP_ASSET,
    );
    expect(safety.pendingUpdate(root)).toMatchObject({ state: "installing", version: "1.2.5.8" });
    expect(shared.readRecord(root)).toMatchObject({
      updatedBy: "cmd",
      pendingVersion: "1.2.5.8",
      version: "",
    });
    expect(read(root, "App/FRIDAY.exe")).toBe("program");
    expectOwnerIntact(root, before);
  });

  it("the API answers 403 (limit used up): the github.com pages detect the same release at once, and the checksum comes from SHA256SUMS.txt", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("limited", {}, seen));
    const t0 = Date.now();
    const r = await go([]);
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(r.code, lines.join("\n")).toBe(0);
    expect(seen.some((s) => s.url.startsWith("https://github.com/"))).toBe(true);
    expect(seen.every((s) => s.auth === "")).toBe(true);
    expect(spawned).toHaveLength(1);
    expectOwnerIntact(root, before);
  });

  it("a private repository: refused without a token (nothing changed), then a hidden token read in memory reaches only api.github.com", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("private", {}, seen));
    vi.stubEnv("GITHUB_TOKEN", ENV_DECOY);
    vi.stubEnv("GH_TOKEN", "ghp_decoy_from_gh_login_0002");
    const none = await go([]);
    expect(none.code).toBe(app.EXIT.FAILED);
    expect(seen.every((s) => !s.auth)).toBe(true);
    expect(spawned).toEqual([]);
    expectOwnerIntact(root, before);

    const r = await go([], {
      canAsk: true,
      askHidden: async () => TOKEN,
      askYes: async () => true,
    });
    vi.unstubAllEnvs();
    expect(r.code, lines.join("\n")).toBe(0);
    const withToken = seen.filter((s) => s.auth.includes(TOKEN));
    expect(withToken.length).toBeGreaterThan(0);
    expect(withToken.every((s) => new URL(s.url).hostname === "api.github.com")).toBe(true);
    expect(seen.some((s) => s.auth.includes("decoy"))).toBe(false);
    expect(seen.some((s) => s.url.includes(TOKEN))).toBe(false);
    expect(downloads.some((d) => d.token === TOKEN)).toBe(true);
    expectNoToken(root, lines.join("\n"));
    expectOwnerIntact(root, before);
  });

  it("asset choice: an installed FRIDAY never takes Portable as Setup, blockmaps are never the file, Portable picks Portable", () => {
    const assets = [
      { name: "FRIDAY-Portable-1.2.5.8.exe", size: BODY.length },
      { name: "FRIDAY-Setup-1.2.5.8.exe.blockmap", size: 10 },
      { name: "SHA256SUMS.txt", size: 10 },
      { name: SETUP_ASSET, size: BODY.length },
    ];
    expect(sync.installerAsset(assets, { portable: false })?.name).toBe(SETUP_ASSET);
    expect(sync.installerAsset(assets, { portable: true })?.name).toBe(PORTABLE_ASSET);
    const onlyPortable = [assets[0]!, assets[2]!];
    const wrong = sync.installerAsset(onlyPortable, { portable: false });
    expect(wrong ? /portable/i.test(wrong.name) : false).toBe(false);
  });

  it("verified download: a wrong checksum and a release with no checksum stop before anything is backed up or launched", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("ok", {}, seen));
    const bad = await go([], { downloader: downloader(Buffer.alloc(BODY.length, 1)) });
    expect(bad.code).toBe(app.EXIT.FAILED);
    expect(lines.join("\n")).toMatch(/Checksum mismatch/);
    expect(spawned).toEqual([]);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(exists(root, "backup/releases")).toBe(false);
    expect(shared.lockStatus(root).held).toBe(false);

    vi.stubGlobal(
      "fetch",
      stubGithubFetch("ok", { assets: [{ name: SETUP_ASSET, digest: null }] }, seen),
    );
    expect((await go([])).code).toBe(app.EXIT.REFUSED);
    expect(spawned).toEqual([]);
    expectOwnerIntact(root, before);
  });

  it("hand-over then rollback: the update that did not come up is rolled back and the data is exactly what it was", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("ok", {}, seen));
    const r = await go([]);
    expect(r.code, lines.join("\n")).toBe(0);
    const pending = safety.pendingUpdate(root);
    expect(pending?.backup).toBeTruthy();
    // The installer ran, then something damaged the protected data and a build that is neither old nor new started.
    write(root, "conversations/active/chat-1.json", "DAMAGED");
    write(root, "memory/permanent/m.json", "DAMAGED");
    const health = safety.healthCheck({ root, version: "1.2.5.6" });
    expect(health.ok).toBe(false);
    const rolled = safety.rollback({ root, backup: health.backup });
    expect(rolled.ok, JSON.stringify(rolled)).toBe(true);
    expectOwnerIntact(root, before);
    expect(safety.pendingUpdate(root)).toBeNull();
    // The damaged copy was moved aside, never deleted.
    expect(rolled.keptCurrent && fs.existsSync(rolled.keptCurrent)).toBe(true);
  });

  it("a launcher that cannot start leaves FRIDAY as it was: record cleared, lock released, data identical", async () => {
    vi.stubGlobal("fetch", stubGithubFetch("ok", {}, seen));
    const failing = (command: string, args: string[]) => {
      if (command === "powershell.exe") return fakeSpawn(command, args);
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = () => {};
      setImmediate(() => child.emit("error", new Error("blocked")));
      return child;
    };
    const r = await go([], { spawn: failing });
    expect(r.code).toBe(app.EXIT.FAILED);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(shared.lockStatus(root).held).toBe(false);
    expectOwnerIntact(root, before);
  });

  it("Portable: the new file is copied beside the old one, recorded, started; the old file stays as the way back; rollback is the old file", async () => {
    fs.rmSync(path.join(root, "App"), { recursive: true });
    const old = path.join(root, "FRIDAY-Portable-1.2.5.7.exe");
    fs.writeFileSync(old, "old portable");
    before = ownerHashes(root);
    vi.stubGlobal(
      "fetch",
      stubGithubFetch("ok", {
        assets: [
          { name: SETUP_ASSET, digest: `sha256:${"a".repeat(64)}` },
          { name: PORTABLE_ASSET, digest: `sha256:${BODY_SHA}` },
        ],
      }),
    );
    const r = await go(["--portable", old], { env: {} });
    expect(r.code, lines.join("\n")).toBe(0);
    expect(downloads[0]!.url).toContain("Portable");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command.endsWith(PORTABLE_ASSET)).toBe(true);
    expect(spawned[0]!.args).toEqual(["--friday-restart=1"]);
    expect(fs.readFileSync(old, "utf8")).toBe("old portable");
    const next = path.join(root, PORTABLE_ASSET);
    expect(fs.statSync(next).size).toBe(BODY.length);
    expectOwnerIntact(root, before);
    // The record is in the Portable EXE's own data folder (beside it), where its next start reads it: that start settles
    // the update and names the old file as the way back.
    const home = path.join(root, "FRIDAY-Portable-Data", "FRIDAY-AI-ASSISTANT");
    expect(exists(root, "updates/portable-update.json")).toBe(false);
    const settled = portable.settle({ home, running: next });
    expect(settled.settled).toBe("done");
    expect(portable.previous({ home, running: next })?.file).toBe(old);
  });

  it("Portable swap on a fake file set: through .part, checked, then the real name; a bad copy is never runnable", async () => {
    const dir = fresh("p");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "dl.exe");
    fs.writeFileSync(file, BODY);
    const target = path.join(dir, "FRIDAY-Portable-9.exe");
    const hash = async (f: string) => sha(f);
    const ok = await portable.stageCopy({ file, target, sha256: BODY_SHA, hash });
    expect(ok).toEqual({ ok: true, target });
    expect(fs.existsSync(`${target}.part`)).toBe(false);
    const bad = path.join(dir, "FRIDAY-Portable-10.exe");
    const failed = await portable.stageCopy({ file, target: bad, sha256: "0".repeat(64), hash });
    expect(failed.ok).toBe(false);
    expect(fs.existsSync(bad)).toBe(false);
    expect(fs.existsSync(`${bad}.part`)).toBe(false);
  });
});

/* ===================================================================== 5  the shared record and lock == */

describe("5  the shared record and lock: two update methods never run together", () => {
  it("a held lock refuses every other method, names the holder, and changes nothing", async () => {
    const w = world();
    seedOwner(w.root);
    const before = ownerHashes(w.root);
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const held = shared.acquireUpdateLock(w.root, "in-app");
    try {
      const cli = await runRoot(w.root, { remote: w.origin });
      expect(cli.code).toBe(2);
      expect(cli.text).toMatch(/in-app|another/i);
      const inApp = await runRoot(w.root, { remote: w.origin, by: "in-app", fromApp: true });
      expect(inApp.code).toBe(2);
      vi.stubGlobal("fetch", stubGithubFetch("ok"));
      const lines: string[] = [];
      write(w.root, "App/FRIDAY.exe", "program");
      const exe = await app.updateApp(["--root", w.root, "--repo", "o/r"], {
        out: (l: string) => lines.push(l),
        platform: "win32",
        signatureRun: async () =>
          JSON.stringify({ Status: "NotSigned", Signer: "", Thumbprint: "" }),
        spawn: () => {
          throw new Error("must not start");
        },
        downloader: async () => {
          throw new Error("must not download");
        },
        canAsk: false,
        freeSpace: () => 50 * 1024 ** 3,
      });
      expect(exe.code).toBe(app.EXIT.BUSY);
    } finally {
      vi.unstubAllGlobals();
      held.release();
    }
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(read(w.root, "src/app.txt")).toBe("one\n");
    rmApp(w.root);
    expectOwnerIntact(w.root, before);
  });

  it("while the app's update runs (the lock is held inside its dependency step) the CLI routes and the EXE update are refused", async () => {
    const w = world();
    seedOwner(w.root);
    w.push(() => write(w.seed, "package-lock.json", '{"lockfileVersion":3,"v":9}\n'));
    const before = ownerHashes(w.root);
    const during: Record<string, unknown> = {};
    const r = await runRoot(
      w.root,
      { remote: w.origin, by: "in-app", fromApp: true },
      {
        runNpm: async () => {
          const second = await runRoot(w.root, { remote: w.origin });
          during["cli"] = second.code;
          const zipped = await runRoot(w.root, { zip: stageZip(zipOf("1.0.1", SHA2)) });
          during["zip"] = zipped.code;
          during["who"] = shared.lockStatus(w.root).who;
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(during["who"]).toBe("in-app");
    expect(during["cli"]).toBe(2);
    expect(during["zip"]).not.toBe(0);
    expect(shared.lockStatus(w.root).held).toBe(false);
    expectOwnerIntact(w.root, before);
  });

  it("each finished method writes the one shared record under its own name, and the lock is gone", async () => {
    const w = world();
    seedOwner(w.root);
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    expect((await runRoot(w.root, { remote: w.origin })).code).toBe(0);
    expect(shared.readRecord(w.root).updatedBy).toBe("cmd");
    w.push(() => write(w.seed, "src/app.txt", "three\n"), "fix: three");
    expect((await runRoot(w.root, { remote: w.origin, by: "in-app", fromApp: true })).code).toBe(0);
    const record = shared.readRecord(w.root);
    expect(record.updatedBy).toBe("in-app");
    expect(record.sourceCommit).toBe(git(w.root, "rev-parse", "HEAD"));
    expect(shared.lockStatus(w.root).held).toBe(false);
    expect(exists(w.root, "system/update.lock")).toBe(false);
  });
});

/* ========================================================== 6  a diverged checkout, up to date and build, side trees == */

describe("6  the Git route: the choice for a diverged checkout, a read-only check, the build when up to date, side trees", () => {
  const owned = () => {
    const w = world();
    seedOwner(w.root);
    return { w, before: ownerHashes(w.root) };
  };
  const snapshotDirs = (root: string) =>
    exists(root, "backup")
      ? fs.readdirSync(path.join(root, "backup")).filter((d) => d.startsWith("update-"))
      : [];
  const diverge = (w: ReturnType<typeof world>) => {
    write(w.root, "src/local.txt", "mine\n");
    git(w.root, "add", "src/local.txt");
    git(w.root, "commit", "-m", "feat: mine");
    w.push(() => write(w.seed, "src/other.txt", "theirs\n"));
  };
  const updaterFor = (root: string) =>
    rootUpdate.create({ getRoot: () => root, getToken: () => "", send: () => {} });

  it("check on a diverged checkout is read-only: exit 3, both counts, your overlapping edit named, nothing changed", async () => {
    const { w, before } = owned();
    diverge(w);
    w.push(() => write(w.seed, "src/app.txt", "two\n"), "fix: app");
    write(w.root, "src/app.txt", "my edit\n");
    const head = git(w.root, "rev-parse", "HEAD");
    const status = git(w.root, "status", "--porcelain");
    const refs = git(w.root, "for-each-ref", "refs/heads", "refs/friday");
    const r = await runRoot(w.root, { remote: w.origin, check: true });
    expect(r.code, r.text).toBe(3);
    expect(r["diverged"]).toEqual({ local: 1, remote: 2 });
    expect(r["localChanged"]).toEqual(["src/app.txt"]);
    expect(r["overlap"]).toEqual(["src/app.txt"]);
    expect(r["changedCount"]).toBeGreaterThan(0);
    expect(r.text).toMatch(/--merge/);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(git(w.root, "status", "--porcelain")).toBe(status);
    expect(git(w.root, "for-each-ref", "refs/heads", "refs/friday")).toBe(refs);
    expect(read(w.root, "src/app.txt")).toBe("my edit\n");
    expect(snapshotDirs(w.root)).toEqual([]);
    expect(exists(w.root, "system/update.lock")).toBe(false);
    expectOwnerIntact(w.root, before);
    expect(describeRootResult(r as never, true)).toMatch(/both moved \(1 of yours, 2 on GitHub\)/);
  });

  it("check on a plain update returns your edits and the overlap, read-only, through the app's worker", async () => {
    const { w, before } = owned();
    write(w.root, "src/app.txt", "my edit\n");
    write(w.root, "src/other.txt", "my other edit\n");
    w.push(() => write(w.seed, "src/app.txt", "two\n"));
    const head = git(w.root, "rev-parse", "HEAD");
    const checked = await updaterFor(w.root).check({ remote: w.origin });
    expect(checked).toMatchObject({ code: 0, changedCount: 1 });
    expect([...checked.localChanged].sort()).toEqual(["src/app.txt", "src/other.txt"]);
    expect(checked.overlap).toEqual(["src/app.txt"]);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(read(w.root, "src/app.txt")).toBe("my edit\n");
    expect(snapshotDirs(w.root)).toEqual([]);
    expectOwnerIntact(w.root, before);
  }, 60_000);

  it("the app's choice: no choice leaves the folder alone; merge and rebase are the owner's own pick, never made for them", async () => {
    const a = owned();
    diverge(a.w);
    const head = git(a.w.root, "rev-parse", "HEAD");
    const none = await updaterFor(a.w.root).apply({ remote: a.w.origin });
    expect(none).toMatchObject({ code: 3, diverged: { local: 1, remote: 1 } });
    expect(git(a.w.root, "rev-parse", "HEAD")).toBe(head);

    const merged = await updaterFor(a.w.root).apply({ remote: a.w.origin, join: "merge" });
    expect(merged, JSON.stringify(merged)).toMatchObject({ code: 0, join: "merge" });
    expect(git(a.w.root, "rev-parse", merged.safetyRef)).toBe(head);
    expect(git(a.w.root, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length).toBe(3);
    expect(read(a.w.root, "src/local.txt")).toBe("mine\n");
    expect(read(a.w.root, "src/other.txt")).toBe("theirs\n");
    expectOwnerIntact(a.w.root, a.before);

    const b = owned();
    diverge(b.w);
    const rebased = await updaterFor(b.w.root).apply({ remote: b.w.origin, join: "rebase" });
    expect(rebased, JSON.stringify(rebased)).toMatchObject({ code: 0, join: "rebase" });
    expect(git(b.w.root, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length).toBe(2);
    expect(
      git(b.w.root, "merge-base", "--is-ancestor", git(b.w.seed, "rev-parse", "HEAD"), "HEAD"),
    ).toBe("");
    expect(read(b.w.root, "src/local.txt")).toBe("mine\n");
    expectOwnerIntact(b.w.root, b.before);
  }, 90_000);

  it("a conflict in the chosen join is aborted by git: HEAD as it was, the safety ref named, nothing half-merged", async () => {
    const { w, before } = owned();
    write(w.root, "src/other.txt", "mine other\n");
    git(w.root, "commit", "-am", "feat: mine other");
    w.push(() => write(w.seed, "src/other.txt", "their other\n"), "fix: other");
    const here = git(w.root, "rev-parse", "HEAD");
    const r = await updaterFor(w.root).apply({ remote: w.origin, join: "rebase" });
    expect(r.code).toBe(3);
    expect(r.message).toMatch(/refs\/friday\/pre-update-/);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(here);
    expect(exists(w.root, ".git/rebase-merge")).toBe(false);
    expect(read(w.root, "src/other.txt")).toBe("mine other\n");
    expectOwnerIntact(w.root, before);
  }, 60_000);

  describe("--build when the folder is already on the newest commit", () => {
    it("builds and says so in structure: built, buildCode, the output tail, no phase of a changed folder", async () => {
      const { w, before } = owned();
      const lines: string[] = [];
      const r = await runRoot(
        w.root,
        { remote: w.origin, build: true },
        {
          runNpm: (args: string[], _cwd: string, onLine?: (l: string) => void) => {
            lines.push(args.join(" "));
            onLine?.("packing the installer");
            return 0;
          },
        },
      );
      expect(r.code, r.text).toBe(0);
      expect(lines).toEqual(["run build:win"]);
      expect(r).toMatchObject({ upToDate: true, built: true, buildCode: 0 });
      expect(r["buildLogTail"]).toEqual(["packing the installer"]);
      expect(r["phase"]).not.toBe("sources-updated-build-failed");
      expect(describeRootResult(r as never, false)).toMatch(
        /already on the newest commit and the EXE was built/,
      );
      expect(exists(w.root, "system/update.lock")).toBe(false);
      expectOwnerIntact(w.root, before);
    });

    it("a failed build keeps its exit code and tail, and is never told as 'the folder was updated'", async () => {
      const { w, before } = owned();
      const r = await runRoot(
        w.root,
        { remote: w.origin, build: true },
        {
          runNpm: (_a: string[], _c: string, onLine?: (l: string) => void) => {
            onLine?.("error: no space left");
            return 9;
          },
        },
      );
      // The update's code is BUILD_FAILED (never the build's raw 9, which no update code means); the build's own is kept.
      expect(r.code).toBe(upd.EXIT.BUILD_FAILED);
      expect(r.code).toBe(8);
      expect(r).toMatchObject({ upToDate: true, built: false, buildCode: 9 });
      expect(r["buildLogTail"]).toEqual(["error: no space left"]);
      const said = describeRootResult(r as never, false);
      expect(said).toMatch(/already on the newest commit, but the build failed \(exit 9\)/);
      expect(said).not.toMatch(/was updated/);
      expectOwnerIntact(w.root, before);
    });

    it("a check never builds", async () => {
      const { w } = owned();
      let built = 0;
      const r = await runRoot(
        w.root,
        { remote: w.origin, build: true, check: true },
        { runNpm: () => ((built += 1), 0) },
      );
      expect(r.code).toBe(0);
      expect(built).toBe(0);
      expect(r["built"]).toBeUndefined();
    });
  });

  describe("side trees a plain fast-forward does not carry", () => {
    const gitEnv = {
      // Allow a file:// submodule, and make an LFS filter a plain pass-through whatever this machine has installed.
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_0: "protocol.file.allow",
      GIT_CONFIG_VALUE_0: "always",
      GIT_CONFIG_KEY_1: "filter.lfs.smudge",
      GIT_CONFIG_VALUE_1: "cat",
      GIT_CONFIG_KEY_2: "filter.lfs.clean",
      GIT_CONFIG_VALUE_2: "cat",
      GIT_CONFIG_KEY_3: "filter.lfs.process",
      GIT_CONFIG_VALUE_3: "",
      GIT_CONFIG_KEY_4: "filter.lfs.required",
      GIT_CONFIG_VALUE_4: "false",
    };

    it("a submodule the update adds is brought to its commit and named in a row; the data stays", async () => {
      await withEnv(gitEnv, async () => {
        const { w, before } = owned();
        const sub = path.join(w.dir, "sub.git");
        git(w.dir, "init", "--bare", "-b", "main", sub);
        const subSeed = path.join(w.dir, "subseed");
        git(w.dir, "clone", sub, subSeed);
        git(subSeed, "checkout", "-b", "main");
        write(subSeed, "lib.txt", "lib v1\n");
        git(subSeed, "add", "-A");
        git(subSeed, "commit", "-m", "chore: lib");
        git(subSeed, "push", "origin", "main");
        w.push(() => git(w.seed, "submodule", "add", sub, "libs/sub"), "feat: submodule");
        const r = await runRoot(w.root, { remote: w.origin });
        expect(r.code, r.text).toBe(0);
        expect(read(w.root, "libs/sub/lib.txt").replace(/\r\n/g, "\n")).toBe("lib v1\n");
        expect(r["rows"].find((x: { what: string }) => x.what === "submodules")).toMatchObject({
          state: "DONE",
        });
        expectOwnerIntact(w.root, before);
      });
    }, 60_000);

    it("a Git LFS pointer file stays the pointer the commit holds, and the large files are named", async () => {
      await withEnv(gitEnv, async () => {
        const { w, before } = owned();
        const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12\n`;
        w.push(() => {
          write(w.seed, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
          write(w.seed, "assets/big.bin", pointer);
        }, "feat: lfs pointer");
        const r = await runRoot(w.root, { remote: w.origin });
        expect(r.code, r.text).toBe(0);
        expect(read(w.root, "assets/big.bin")).toBe(pointer);
        expect(r["rows"].find((x: { what: string }) => x.what === "large files")).toMatchObject({
          state: "NOTICE",
          detail: expect.stringMatching(/git lfs pull/),
        });
        expectOwnerIntact(w.root, before);
      });
    }, 60_000);

    it("a sparse checkout keeps its shape: files inside arrive, files outside are not written, and the row says so", async () => {
      const { w, before } = owned();
      w.push(() => {
        write(w.seed, "docs/readme.txt", "docs\n");
      }, "docs: add");
      git(w.root, "pull", "--ff-only");
      git(w.root, "sparse-checkout", "set", "--cone", "src");
      expect(exists(w.root, "docs/readme.txt")).toBe(false);
      w.push(() => {
        write(w.seed, "src/new.txt", "inside\n");
        write(w.seed, "docs/new.txt", "outside\n");
      }, "feat: both");
      const r = await runRoot(w.root, { remote: w.origin });
      expect(r.code, r.text).toBe(0);
      expect(read(w.root, "src/new.txt")).toBe("inside\n");
      expect(exists(w.root, "docs/new.txt")).toBe(false);
      expect(r["rows"].find((x: { what: string }) => x.what === "sparse checkout")).toMatchObject({
        state: "NOTICE",
      });
      expectOwnerIntact(w.root, before);
    }, 60_000);
  });

  describe("a file another program holds for a moment (Windows sharing violations)", () => {
    it("git's own words for it are told from a real failure, and the waits grow", () => {
      for (const busy of [
        "error: unable to unlink old 'src/app.txt': Permission denied",
        "Unlink of file 'src/app.txt' failed. Should I try again? (y/n)",
        "error: unable to create file src/app.txt: Device or resource busy",
        "fatal: Unable to create '.git/index.lock': File exists.",
        "The process cannot access the file because it is being used by another process",
      ]) {
        expect(upd.GIT_BUSY.test(busy), busy).toBe(true);
      }
      for (const real of [
        "CONFLICT (content): Merge conflict in src/app.txt",
        "fatal: Not possible to fast-forward, aborting.",
        "error: Your local changes to the following files would be overwritten by merge:",
      ]) {
        expect(upd.GIT_BUSY.test(real), real).toBe(false);
      }
      expect(upd.GIT_BUSY_WAITS_MS).toEqual([500, 1500, 3000]);
    });

    // A held file is made with a read-only folder, which only a user without root rights feels (and Windows has no chmod).
    const canBlock =
      process.platform !== "win32" &&
      typeof process.getuid === "function" &&
      process.getuid() !== 0;
    it.skipIf(!canBlock)(
      "the fast-forward is retried after what git had changed goes back, then stops with the folder as it was",
      async () => {
        const { w, before } = owned();
        w.push(() => write(w.seed, "src/app.txt", "two\n"));
        fs.chmodSync(path.join(w.root, "src"), 0o555);
        const waits: number[] = [];
        try {
          const r = await runRoot(
            w.root,
            { remote: w.origin },
            { sleep: async (ms: number) => void waits.push(ms) },
          );
          expect(r.code).toBe(2);
          expect(waits).toEqual([500, 1500, 3000]);
          expect(read(w.root, "src/app.txt")).toBe("one\n");
          expect(git(w.root, "status", "--porcelain", "--untracked-files=no")).toBe("");
        } finally {
          fs.chmodSync(path.join(w.root, "src"), 0o755);
        }
        const again = await runRoot(w.root, { remote: w.origin });
        expect(again.code, again.text).toBe(0);
        expectOwnerIntact(w.root, before);
      },
    );
  });
});

function rmApp(root: string) {
  fs.rmSync(path.join(root, "App"), { recursive: true, force: true });
}

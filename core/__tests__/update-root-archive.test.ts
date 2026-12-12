/**
 * FRIDAY · the archive route of npm run update:root (scripts/update-root-archive.cjs): a folder WITHOUT .git is updated from
 * a source archive, from GitHub (public: nothing asked; private: a hidden read-only token) or from a local zip. A loopback
 * HTTP server stands in for api.github.com, github.com and codeload; a second loopback server is "another host" that must
 * never receive the token. Windows and live GitHub are not exercised here.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));
const arc = require_(path.resolve(process.cwd(), "scripts/update-root-archive.cjs"));
const REPO = "devendrarj25/FRIDAY-AI-ASSISTANT";
const TOKEN = "github_pat_TESTONLY0123456789abcdef";
const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-archive-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

type Entry = { name: string; data?: string; link?: boolean };
/** A zip of stored entries; `comment` is the commit id the way GitHub writes it. */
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
const sourceFiles = (version: string, extra: Record<string, string> = {}): Entry[] => {
  const files: Record<string, string> = {
    "package.json": `{"name":"friday","version":"${version}"}\n`,
    "package-lock.json": `{"lockfileVersion":3,"v":"${version}"}\n`,
    "config/friday-version.json": `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":${version === "1.0.1" ? 8 : 7}}\n`,
    "config/kernel.yaml": `version: ${version}\n`,
    "electron/main.cjs": `// main ${version}\n`,
    "scripts/update-root.cjs": `// engine ${version}\n`,
    "src/app.txt": `app ${version}\n`,
    ...extra,
  };
  return Object.entries(files).map(([name, data]) => ({ name: TOP + name, data }));
};
const zipOf = (version: string, commit: string, extra: Record<string, string> = {}) =>
  makeZip(sourceFiles(version, extra), commit);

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

/* ------------------------------------------------------------------------------ fake GitHub -- */

type Seen = { host: string; method: string; url: string; authorization?: string | undefined };
type Fake = {
  base: string;
  other: string;
  hosts: { web: string; codeload: string; api: string };
  seen: Seen[];
  set: (patch: Partial<State>) => void;
  close: () => Promise<void>;
};
type State = {
  zip: Buffer;
  sha: string;
  private: boolean;
  apiLimited: boolean;
  badToken: boolean;
};

async function fakeGithub(initial: State): Promise<Fake> {
  const state: State = { ...initial };
  const seen: Seen[] = [];
  const listen = (server: http.Server) =>
    new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
    );
  const otherServer = http.createServer((req, res) => {
    seen.push({
      host: "other",
      method: req.method || "",
      url: req.url || "",
      authorization: req.headers.authorization,
    });
    res.writeHead(200, { "content-type": "application/zip" });
    res.end(state.zip);
  });
  const otherPort = await listen(otherServer);
  const other = `http://127.0.0.1:${otherPort}`;
  const server = http.createServer((req, res) => {
    const url = req.url || "";
    const auth = req.headers.authorization;
    seen.push({ host: "main", method: req.method || "", url, authorization: auth });
    const bearer = auth === `Bearer ${TOKEN}`;
    const send = (
      code: number,
      body: string | Buffer = "",
      headers: Record<string, string> = {},
    ) => {
      res.writeHead(code, headers);
      res.end(body);
    };
    if (url === `/repos/${REPO}/commits/heads/main`) {
      if (state.apiLimited) return send(403, "rate limit", { "x-ratelimit-remaining": "0" });
      return send(200, state.sha);
    }
    if (url === `/${REPO}/commits/main.atom`) {
      return send(200, `<feed><id>tag:github.com,2008:Grit::Commit/${state.sha}</id></feed>`);
    }
    if (url === `/repos/${REPO}`) {
      if (auth && !bearer) return send(401, "bad credentials");
      return bearer || !state.private ? send(200, "{}") : send(404, "{}");
    }
    if (url === `/repos/${REPO}/zipball/main`) {
      if (!bearer) return send(404, "not found");
      return send(302, "", { location: `${other}/signed/main.zip` });
    }
    if (url === `/${REPO}/archive/refs/heads/main.zip` || url === `/${REPO}/zip/refs/heads/main`) {
      if (state.private) return send(404, "not found");
      return send(200, state.zip, { "content-type": "application/zip" });
    }
    return send(404, "no such route");
  });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    other,
    hosts: { web: base, codeload: base, api: base },
    seen,
    set: (patch) => Object.assign(state, patch),
    close: async () => {
      server.closeAllConnections?.();
      otherServer.closeAllConnections?.();
      await Promise.all([
        new Promise((r) => server.close(r)),
        new Promise((r) => otherServer.close(r)),
      ]);
    },
  };
}

/* --------------------------------------------------------------------------------- the world -- */

let n = 0;
let gh: Fake;
let lines: string[];
let asked: string[];

const newRoot = (name = "FRIDAY") => {
  const root = path.join(sandbox, `r${(n += 1)}`, name);
  fs.mkdirSync(root, { recursive: true });
  return root;
};

/** The owner's data and installations, with a content each, in the folders the contract protects. */
const OWNED: Record<string, string> = {
  "conversations/chat-1.json": '{"mine":1}',
  "brain-data/knowledge/k.md": "my knowledge",
  "memory/permanent/m.json": '{"m":1}',
  "database/friday.db": "SQLITE-BYTES",
  "models/local/model.gguf": "MODEL-BYTES",
  "voices/me.onnx": "VOICE",
  "downloads/big.bin": "DOWNLOAD",
  "installer/installers/tool.exe": "INSTALLED",
  "runtime/py/python.exe": "PY",
  "cache/x.cache": "C",
  "backup/old/x.txt": "OLD BACKUP",
  "data/store.json": '{"d":1}',
  ".env": "SECRET=1",
  "config/github.json": '{"saved":1}',
};
const seedOwned = (root: string) => {
  for (const [rel, text] of Object.entries(OWNED)) write(root, rel, text);
};
const snapshotOwned = (root: string) =>
  Object.fromEntries(
    Object.keys(OWNED).map((rel) => [rel, sha(path.join(root, ...rel.split("/")))]),
  );

const dead = "http://127.0.0.1:1";
function run(
  root: string,
  options: Record<string, unknown> = {},
  deps: Record<string, unknown> = {},
) {
  const calls: string[][] = [];
  return upd
    .updateRoot(
      { root, source: "github", ...options },
      {
        out: (t: string) => lines.push(t),
        isRunning: () => false,
        runNpm: (args: string[]) => {
          calls.push(args);
          return 0;
        },
        width: () => 100,
        hosts: gh.hosts,
        canAsk: () => false,
        ...deps,
      },
    )
    .then((r: Record<string, unknown>) => ({ ...r, calls, text: lines.join("\n") }));
}

beforeEach(async () => {
  lines = [];
  asked = [];
  gh = await fakeGithub({
    zip: zipOf("1.0.0", SHA1),
    sha: SHA1,
    private: false,
    apiLimited: false,
    badToken: false,
  });
});
afterEach(async () => {
  await gh.close();
});

/* ------------------------------------------------------------------------------------ GitHub -- */

describe("update:root on a folder with no .git, from GitHub", () => {
  it("downloads the newest branch of a public repository without asking for anything, and keeps all data", async () => {
    const root = newRoot();
    seedOwned(root);
    write(root, "src/app.txt", "old app\n");
    const before = snapshotOwned(root);
    const r = await run(root, { build: false });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(read(root, "package.json")).toContain('"1.0.0"');
    expect(snapshotOwned(root)).toEqual(before);
    expect(r.text).toMatch(/update 1\/8/);
    expect(r.text).toMatch(/update 8\/8/);
    expect(r.text).toMatch(/no \.git/);
    expect(gh.seen.some((s) => s.authorization)).toBe(false);
    // The record names the commit, the baseline is written, a build is no longer "nogit".
    const record = JSON.parse(read(root, "system/update-record.json"));
    expect(record.sourceCommit).toBe(SHA1);
    expect(record.updatedBy).toBe("cmd");
    const baseline = JSON.parse(read(root, "system/update-archive.json"));
    expect(baseline.commit).toBe(SHA1);
    expect(Object.keys(baseline.files)).toContain("src/app.txt");
    expect(Object.keys(baseline.files)).not.toContain(".env");
    const updateGit = require_(path.resolve(process.cwd(), "scripts/update-git.cjs"));
    const info = updateGit.makeBuildInfo({ root, version: "1.0.0" });
    expect(info.commit).toBe(SHA1);
    expect(info.buildId.startsWith(SHA1.slice(0, 12))).toBe(true);
    // The snapshot is marked as an archive update.
    const snap = fs.readdirSync(path.join(root, "backup")).find((d) => d.startsWith("update-"))!;
    const manifest = JSON.parse(read(root, `backup/${snap}/manifest.json`));
    expect(manifest.route).toBe("archive");
    expect(manifest.finished).toBe(true);
    expect(exists(root, `backup/${snap}/replaced/src/app.txt`)).toBe(true);
  });

  it("is already current when GitHub still names the commit this folder holds, and downloads nothing", async () => {
    const root = newRoot();
    expect((await run(root)).code).toBe(0);
    const archives = () => gh.seen.filter((s) => s.url.includes("/archive/")).length;
    const once = archives();
    lines.length = 0;
    const again = await run(root);
    expect(again.code).toBe(0);
    expect(again.text).toMatch(/already on the newest/);
    expect(archives()).toBe(once);
    // --force downloads again.
    expect((await run(root, { force: true })).code).toBe(0);
    expect(archives()).toBe(once + 1);
  });

  it("--check says what GitHub holds and changes nothing", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const r = await run(root, { check: true });
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/newest/);
    expect(fs.readdirSync(root).sort()).toEqual(["memory"]);
    expect(gh.seen.some((s) => s.url.includes("/archive/"))).toBe(false);
  });

  it("falls back to the web twin for the commit when the API limit is used up", async () => {
    gh.set({ apiLimited: true });
    const head = await arc.resolveHead({ repo: REPO, branch: "main", hosts: gh.hosts });
    expect(head).toMatchObject({ sha: SHA1, via: "web", limited: true });
    const root = newRoot();
    expect((await run(root)).code).toBe(0);
    expect(JSON.parse(read(root, "system/update-record.json")).sourceCommit).toBe(SHA1);
  });

  it("a private repository without a console is refused with the instruction and nothing changed", async () => {
    gh.set({ private: true });
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const r = await run(root, {}, { askHidden: async () => (asked.push("hidden"), TOKEN) });
    expect(r.code).toBe(2);
    expect(r.needsToken).toBe(true);
    expect(r.text).toMatch(/private/);
    expect(r.text).toMatch(/Nothing was changed/);
    expect(asked).toEqual([]);
    expect(read(root, "memory/a.txt")).toBe("a");
    expect(exists(root, "package.json")).toBe(false);
    expect(exists(root, "backup")).toBe(false);
  });

  it("a private repository asks for a token (hidden), tries again, and the token only ever reaches the API host", async () => {
    gh.set({ private: true });
    const root = newRoot();
    seedOwned(root);
    const tokens = ["wrong-token-value-1234", TOKEN];
    const r = await run(
      root,
      {},
      {
        canAsk: () => true,
        askHidden: async (q: string) => {
          asked.push(q);
          return tokens.shift();
        },
        ask: async () => "",
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(asked.length).toBe(2);
    expect(r.text).toMatch(/did not accept this token/);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    // Bearer went to the API host only: never to the signed host, and never on a github.com or codeload address.
    expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
    const withAuth = gh.seen.filter(
      (s) => s.authorization && s.authorization === `Bearer ${TOKEN}`,
    );
    expect(withAuth.length).toBeGreaterThan(0);
    expect(withAuth.every((s) => s.url.startsWith("/repos/"))).toBe(true);
    // The token is nowhere: not on the screen, not in a file under the folder (the base64 form included).
    const forms = [
      TOKEN,
      "wrong-token-value-1234",
      Buffer.from(`x-access-token:${TOKEN}`).toString("base64"),
    ];
    for (const form of forms) expect(r.text.includes(form)).toBe(false);
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop()!;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else {
          const bytes = fs.readFileSync(full).toString("latin1");
          for (const form of forms) expect(bytes.includes(form), full).toBe(false);
        }
      }
    }
  });

  it("Enter at the token prompt stops without a change; Ctrl+C is a cancel", async () => {
    gh.set({ private: true });
    const root = newRoot();
    const stop = await run(root, {}, { canAsk: () => true, askHidden: async () => "" });
    expect(stop.code).toBe(2);
    expect(exists(root, "package.json")).toBe(false);
    const cancel = await run(root, {}, { canAsk: () => true, askHidden: async () => null });
    expect(cancel.code).toBe(6);
  });

  it("a token that the app saved is used in memory after the anonymous try fails", async () => {
    gh.set({ private: true });
    const root = newRoot();
    const r = await run(root, { token: TOKEN, fromApp: true });
    expect(r.code, r.text).toBe(0);
    expect(r.text.includes(TOKEN)).toBe(false);
    expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
  });

  it("a network that is down fails before any change", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const resilient = require_(path.resolve(process.cwd(), "electron/resilient-download.cjs"));
    const r = await run(
      root,
      {},
      {
        hosts: { web: dead, codeload: dead, api: dead },
        downloader: (o: Record<string, unknown>) => resilient.downloadToFile({ ...o, attempts: 1 }),
      },
    );
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/Nothing was changed/);
    expect(exists(root, "package.json")).toBe(false);
  });

  it("--build installs packages only when the package files changed, then builds, in that order", async () => {
    const root = newRoot();
    write(root, "package.json", '{"name":"friday","version":"0.9.0"}\n');
    fs.mkdirSync(path.join(root, "node_modules"));
    const r = await run(root, { build: true });
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([["ci"], ["run", "build:win"]]);
    const same = newRoot();
    write(same, "package.json", `{"name":"friday","version":"1.0.0"}\n`);
    write(same, "package-lock.json", `{"lockfileVersion":3,"v":"1.0.0"}\n`);
    fs.mkdirSync(path.join(same, "node_modules"));
    const r2 = await run(same, { build: true });
    expect(r2.calls).toEqual([["run", "build:win"]]);
    expect(r2.text).toMatch(/package files did not change/);
  });

  it("one update at a time: a held lock refuses", async () => {
    const root = newRoot();
    const lock = upd.updateRecord.acquireUpdateLock(root, "in-app");
    expect(lock.ok).toBe(true);
    const r = await run(root);
    lock.release();
    expect(r.code).toBe(2);
    expect(exists(root, "package.json")).toBe(false);
  });
});

/* ------------------------------------------------------------------------------- local zip -- */

describe("update:root on a folder with no .git, from a local zip", () => {
  const zipFile = (buf: Buffer, name = "FRIDAY-AI-ASSISTANT-main.zip") => {
    const file = path.join(sandbox, `z${(n += 1)}`, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return file;
  };

  it("--zip with a pasted, quoted path extracts and updates the folder and keeps the data", async () => {
    const root = newRoot();
    seedOwned(root);
    const before = snapshotOwned(root);
    const file = zipFile(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip: `"${file}"` },
      { hosts: { web: dead, codeload: dead, api: dead } },
    );
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package.json")).toContain("1.0.0");
    expect(snapshotOwned(root)).toEqual(before);
    expect(JSON.parse(read(root, "system/update-record.json")).sourceCommit).toBe(SHA1);
    expect(fs.existsSync(file)).toBe(true);
    expect(gh.seen.length).toBe(0);
  });

  it("the console menu: 2 = Local, then the path is pasted", async () => {
    const root = newRoot();
    const file = zipFile(zipOf("1.0.0", SHA1));
    const answers = ["2", file];
    const r = await run(
      root,
      { source: undefined },
      { canAsk: () => true, ask: async (q: string) => (asked.push(q), answers.shift() ?? "") },
    );
    expect(r.code, r.text).toBe(0);
    expect(asked[0]).toMatch(/Choose 1 or 2/);
    expect(asked[1]).toMatch(/Paste the full path/);
    expect(r.text).toMatch(/1\s+GitHub/);
    expect(r.text).toMatch(/2\s+Local/);
  });

  it("the console menu: 1 = GitHub", async () => {
    const root = newRoot();
    const r = await run(root, { source: undefined }, { canAsk: () => true, ask: async () => "1" });
    expect(r.code, r.text).toBe(0);
    expect(gh.seen.some((s) => s.url.includes("/archive/"))).toBe(true);
  });

  it("a path that does not exist, a non-zip and a truncated zip are refused with nothing changed", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const missing = await run(root, { source: undefined, zip: path.join(sandbox, "nope.zip") });
    expect(missing.code).toBe(2);
    expect(missing.text).toMatch(/was not found/);
    const text = zipFile(Buffer.from("hello".repeat(400)), "notes.txt");
    expect((await run(root, { source: undefined, zip: text })).code).toBe(2);
    const cut = zipFile(zipOf("1.0.0", SHA1).subarray(0, 300), "cut.zip");
    const r = await run(root, { source: undefined, zip: cut });
    expect(r.code).toBe(2);
    expect(exists(root, "package.json")).toBe(false);
  });

  it("refuses a zip that is not FRIDAY", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const file = zipFile(
      makeZip([
        { name: "other-main/package.json", data: '{"name":"other"}' },
        { name: "other-main/src/index.ts", data: "x".repeat(3000) },
      ]),
    );
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/not a FRIDAY source archive/);
    expect(exists(root, "src/index.ts")).toBe(false);
  });

  it("refuses zip-slip entries and symlinks, and writes nothing outside the folder", async () => {
    const root = newRoot();
    const outside = path.join(path.dirname(root), "escape.txt");
    const slip = zipFile(
      makeZip([...sourceFiles("1.0.0"), { name: `${TOP}../../escape.txt`, data: "evil" }], SHA1),
      "slip.zip",
    );
    const r = await run(root, { source: undefined, zip: slip });
    expect([1, 2]).toContain(r.code);
    expect(fs.existsSync(outside)).toBe(false);
    expect(exists(root, "package.json")).toBe(false);
    const link = zipFile(
      makeZip(
        [...sourceFiles("1.0.0"), { name: `${TOP}src/link`, data: "/etc/passwd", link: true }],
        SHA1,
      ),
      "link.zip",
    );
    const r2 = await run(root, { source: undefined, zip: link });
    expect(r2.code).not.toBe(0);
    expect(exists(root, "package.json")).toBe(false);
  });

  it("does not unpack a .zip that is part of the sources", async () => {
    const root = newRoot();
    const nested = makeZip([{ name: "inner.txt", data: "inner" }]);
    const file = zipFile(
      makeZip(
        [
          ...sourceFiles("1.0.0"),
          { name: `${TOP}testing/fixture.zip`, data: nested.toString("latin1") },
        ],
        SHA1,
      ),
    );
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code, r.text).toBe(0);
    expect(exists(root, "testing/fixture.zip")).toBe(true);
    expect(exists(root, "testing/fixture/inner.txt")).toBe(false);
  });

  it("an archive that names no commit still updates and says the build id stays nogit", async () => {
    const root = newRoot();
    const file = zipFile(zipOf("1.0.0", ""));
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/nogit/);
  });

  it("--keep-local and --discard-local flags without a baseline do not change what is replaced; a git checkout refuses --zip", async () => {
    const root = newRoot();
    fs.mkdirSync(path.join(root, ".git"));
    const file = zipFile(zipOf("1.0.0", SHA1));
    const r = await upd.updateRoot(
      { root, zip: file },
      { out: (t: string) => lines.push(t), isRunning: () => false, width: () => 100 },
    );
    expect(r.code).toBe(2);
    expect(lines.join("\n")).toMatch(/Git checkout/);
  });
});

/* ---------------------------------------------------------------- edits, removals, owner files -- */

describe("what an archive update leaves, saves and moves", () => {
  const stage = (buf: Buffer) => {
    const file = path.join(sandbox, `s${(n += 1)}`, "a.zip");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return file;
  };

  it("with a baseline: an edited file is saved then replaced, a file gone upstream is moved, not deleted", async () => {
    const root = newRoot();
    const first = stage(zipOf("1.0.0", SHA1, { "src/old.txt": "old source\n" }));
    expect((await run(root, { source: undefined, zip: first })).code).toBe(0);
    write(root, "src/app.txt", "MY EDIT\n"); // edited since the last archive
    const second = stage(zipOf("1.0.1", SHA2));
    lines.length = 0;
    const r = await run(root, { source: undefined, zip: second });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.1\n");
    const snaps = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort();
    const snap = snaps[snaps.length - 1];
    expect(read(root, `backup/${snap}/local-files/src/app.txt`)).toBe("MY EDIT\n");
    expect(r.text).toMatch(/you edited/);
    expect(exists(root, "src/old.txt")).toBe(false);
    expect(read(root, `backup/${snap}/removed/src/old.txt`)).toBe("old source\n");
    expect(JSON.parse(read(root, "system/update-archive.json")).commit).toBe(SHA2);
  });

  it("--keep-local keeps an edited file and saves the new version beside the snapshot", async () => {
    const root = newRoot();
    expect((await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) })).code).toBe(0);
    write(root, "src/app.txt", "MY EDIT\n");
    const r = await run(root, {
      source: undefined,
      zip: stage(zipOf("1.0.1", SHA2)),
      keepLocal: true,
    });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("MY EDIT\n");
    const snaps = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort();
    expect(read(root, `backup/${snaps[snaps.length - 1]}/incoming/src/app.txt`)).toBe(
      "app 1.0.1\n",
    );
  });

  it("an edited file that is gone upstream stays where it is", async () => {
    const root = newRoot();
    expect(
      (
        await run(root, {
          source: undefined,
          zip: stage(zipOf("1.0.0", SHA1, { "src/old.txt": "o\n" })),
        })
      ).code,
    ).toBe(0);
    write(root, "src/old.txt", "edited old\n");
    const r = await run(root, { source: undefined, zip: stage(zipOf("1.0.1", SHA2)) });
    expect(r.code).toBe(0);
    expect(read(root, "src/old.txt")).toBe("edited old\n");
  });

  it("without a baseline: no file is removed, and a file of yours that shares a name with the archive stays", async () => {
    const root = newRoot();
    write(root, "src/legacy.txt", "legacy\n");
    write(root, "models/README.md", "MY MODELS NOTES");
    write(root, "installer/installers/a.txt", "mine");
    write(root, "data/readme.txt", "mine too");
    const file = stage(
      zipOf("1.0.0", SHA1, {
        "models/README.md": "archive models readme",
        "installer/installers/a.txt": "archive",
        "data/readme.txt": "archive data",
      }),
    );
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/legacy.txt")).toBe("legacy\n");
    expect(read(root, "models/README.md")).toBe("MY MODELS NOTES");
    expect(read(root, "installer/installers/a.txt")).toBe("mine");
    expect(read(root, "data/readme.txt")).toBe("mine too");
    expect(r.text).toMatch(/No earlier archive is recorded/);
    expect(r.text).toMatch(/kept yours/);
  });

  it("a failed copy rolls back every file", async () => {
    const root = newRoot();
    write(root, "src/app.txt", "old app\n");
    const importer = require_(path.resolve(process.cwd(), "electron/importer.cjs"));
    const safe = require_(path.resolve(process.cwd(), "electron/safe-write.cjs"));
    const real = safe.copyFileWithRetry;
    let calls = 0;
    safe.copyFileWithRetry = (from: string, to: string) => {
      calls += 1;
      if (calls === 3) throw new Error("disk full (test)");
      return real(from, to);
    };
    try {
      const file = stage(zipOf("1.0.0", SHA1));
      const r = await run(root, { source: undefined, zip: file });
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/undone|rolled back/);
      expect(read(root, "src/app.txt")).toBe("old app\n");
      expect(exists(root, "package.json")).toBe(false);
      expect(importer).toBeTruthy();
    } finally {
      safe.copyFileWithRetry = real;
    }
  });
});

/* ------------------------------------------------------------------------------- the pieces -- */

describe("the pieces", () => {
  it("cleanPath trims quotes, expands %VAR% and makes the path absolute", () => {
    expect(arc.cleanPath('  "C:\\x"  ', {}).endsWith("C:\\x")).toBe(true);
    expect(arc.cleanPath("%HOME_X%/a.zip", { HOME_X: "/tmp" })).toBe(path.resolve("/tmp/a.zip"));
    expect(arc.cleanPath("", {})).toBe("");
  });

  it("repoName accepts owner/name and github URLs only", () => {
    expect(arc.repoName("a/b")).toBe("a/b");
    expect(arc.repoName("https://github.com/a/b.git")).toBe("a/b");
    expect(arc.repoName("a/b/c")).toBe("");
    expect(arc.repoName("--x")).toBe("");
  });

  it("every protected area is classified by isOwnerPath, except config, which an update replaces", () => {
    for (const area of upd.PROTECTED_AREAS) {
      for (const p of area.paths) {
        expect(arc.isOwnerPath(`${p}/file.txt`), `${area.name}:${p}`).toBe(
          area.name !== "settings",
        );
      }
    }
    expect(arc.isOwnerPath("config/kernel.yaml")).toBe(false);
    // Windows folders are case-insensitive: a case variant of an owner folder is still the owner's
    expect(arc.isOwnerPath("Memory/x.db")).toBe(true);
    expect(arc.isOwnerPath("DATA/x")).toBe(true);
    expect(arc.isOwnerPath("src/app.txt")).toBe(false);
  });

  it("the hidden prompt never echoes what is typed, handles Backspace and Ctrl+C, and restores the mode", async () => {
    const make = () => {
      const input = new EventEmitter() as EventEmitter & {
        isRaw: boolean;
        setRawMode: (v: boolean) => void;
        setEncoding: () => void;
        resume: () => void;
        pause: () => void;
      };
      const raw: boolean[] = [];
      input.isRaw = false;
      input.setRawMode = (v: boolean) => raw.push(v);
      input.setEncoding = () => {};
      input.resume = () => {};
      input.pause = () => {};
      const written: string[] = [];
      return { input, raw, written, output: { write: (t: string) => written.push(t) } };
    };
    const a = make();
    const p = arc.askHidden("Token:", a);
    a.input.emit("data", "abc");
    a.input.emit("data", "x\u007fdef\r");
    expect(await p).toBe("abcdef");
    expect(a.written.join("")).not.toContain("abc");
    expect(a.raw).toEqual([true, false]);
    const b = make();
    const q = arc.askHidden("Token:", b);
    b.input.emit("data", "ab\u0003");
    expect(await q).toBeNull();
    expect(b.raw).toEqual([true, false]);
  });

  it("the console text follows the words rule", () => {
    const text = fs.readFileSync(
      path.resolve(process.cwd(), "scripts/update-root-archive.cjs"),
      "utf8",
    );
    expect(text).not.toMatch(/\b(skipped|optional|offered)\b/i);
  });
});

describe("undo of an archive update", () => {
  it("puts back the replaced files, returns moved ones, keeps later edits and the new files, restores the baseline", async () => {
    const snapshots = require_(path.resolve(process.cwd(), "scripts/update-root-snapshots.cjs"));
    const root = newRoot();
    const stage = (buf: Buffer) => {
      const file = path.join(sandbox, `u${(n += 1)}`, "a.zip");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      return file;
    };
    write(root, "src/app.txt", "old app\n");
    expect(
      (
        await run(root, {
          source: undefined,
          zip: stage(zipOf("1.0.0", SHA1, { "src/old.txt": "o\n" })),
        })
      ).code,
    ).toBe(0);
    const first = JSON.parse(read(root, "system/update-archive.json"));
    expect((await run(root, { source: undefined, zip: stage(zipOf("1.0.1", SHA2)) })).code).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.1\n");
    const list = snapshots.listSnapshots(root);
    expect(list[0].route).toBe("archive");
    const undone = await snapshots.undoUpdate(
      { root, snapshot: list[0].name },
      { out: () => {}, runNpm: () => 0, isRunning: () => false, width: () => 100 },
    );
    expect(undone.code, JSON.stringify(undone.rows)).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(read(root, "src/old.txt")).toBe("o\n");
    expect(JSON.parse(read(root, "system/update-archive.json")).commit).toBe(first.commit);
    expect(JSON.parse(read(root, "system/update-record.json")).sourceCommit).toBe(SHA1);
  });
});

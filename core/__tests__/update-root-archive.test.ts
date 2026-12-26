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

// An LF-only shell script (kept as a built string: a literal first line of this shape is a shebang stub to the Windows hazard scan).
const LF_SCRIPT = ["#!", "/bin/sh\necho hi\n"].join("");
const require_ = createRequire(import.meta.url);
const { printOf } = require_(path.resolve(process.cwd(), "scripts/retired-files.cjs"));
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
  /** The commit lookups answer 404 without the bearer token (a private repository reads like that). */
  privateHead?: boolean;
  /** The archive URLs by commit id answer 404 (a mirror that has not seen the commit yet). */
  shaGone?: boolean;
  /** github.com's archive by commit id sends a zip of another commit (codeload sends the right one). */
  badWebSha?: boolean;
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
    if (state.privateHead && !bearer && url.includes("/commits/")) return send(404, "not found");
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
    if (url === `/repos/${REPO}/zipball/main` || url === `/repos/${REPO}/zipball/${state.sha}`) {
      if (!bearer) return send(404, "not found");
      if (state.shaGone && url.endsWith(state.sha)) return send(404, "not found");
      return send(302, "", { location: `${other}/signed/main.zip` });
    }
    if (url === `/${REPO}/archive/${state.sha}.zip` || url === `/${REPO}/zip/${state.sha}`) {
      if (state.private || state.shaGone) return send(404, "not found");
      if (state.badWebSha && url.includes("/archive/")) {
        return send(200, zipOf("1.0.0", "c".repeat(40)), { "content-type": "application/zip" });
      }
      return send(200, state.zip, { "content-type": "application/zip" });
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
        // No refreshLock here: with runNpm replaced and no refreshLock given, the engine never reaches the registry.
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

  it("asks GitHub every run, and 'current' also needs the source files to be on disk", async () => {
    const flat = (text: string) => text.replace(/\n\s+/g, " ");
    const root = newRoot();
    expect((await run(root)).code).toBe(0);
    const archives = () => gh.seen.filter((s) => s.url.includes("/archive/")).length;
    const heads = () => gh.seen.filter((s) => /\/commits\//.test(s.url)).length;
    const once = archives();
    const asked = heads();
    // An edited source file is kept and said; nothing is downloaded.
    write(root, "src/app.txt", "edited by hand\n");
    lines.length = 0;
    const edited = await run(root);
    expect(heads()).toBeGreaterThan(asked);
    expect(archives()).toBe(once);
    expect(flat(edited.text)).toMatch(/already on the newest.*checked against GitHub just now/);
    expect(flat(edited.text)).toMatch(
      /1 file\(s\) differ from main and stay as they are: src\/app\.txt/,
    );
    expect(read(root, "src/app.txt")).toBe("edited by hand\n");
    // A deleted source file is not "current": the archive is fetched again and the file comes back.
    fs.rmSync(path.join(root, "electron", "main.cjs"));
    lines.length = 0;
    const gone = await run(root);
    expect(gone.code).toBe(0);
    expect(archives()).toBe(once + 1);
    expect(flat(gone.text)).toMatch(
      /source file\(s\) of .* are missing here \(electron\/main\.cjs\)/,
    );
    expect(exists(root, "electron/main.cjs")).toBe(true);
    expect(read(root, "src/app.txt")).toBe("edited by hand\n");
    // A baseline that belongs to another archive (a zip of another commit) never counts as current.
    const baselineFile = path.join(root, "system", "update-archive.json");
    const other = JSON.parse(fs.readFileSync(baselineFile, "utf8"));
    fs.writeFileSync(baselineFile, JSON.stringify({ ...other, commit: SHA2 }));
    const before = archives();
    expect((await run(root)).code).toBe(0);
    expect(archives()).toBe(before + 1);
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

  it("only GitHub's own limit signals count as the limit; any other 403 is a refusal that still reaches the token question", async () => {
    const reply = (status: number, headers: Record<string, string> = {}, body = "") =>
      new Response(body, { status, headers });
    const ask = (api: Response, web: Response = reply(404)) =>
      arc.resolveHead({
        repo: REPO,
        branch: "main",
        hosts: { api: "http://api.test", web: "http://web.test" },
        fetchImpl: async (url: string) => (url.startsWith("http://api.test") ? api : web),
      });
    // A refusal (SSO, a private repository, a token without access): remaining reads left, no retry-after.
    const refused = await ask(
      reply(
        403,
        { "x-ratelimit-remaining": "57" },
        '{"message":"Resource protected by organization SAML enforcement"}',
      ),
    );
    expect(refused).toMatchObject({ limited: false, status: 403, sha: "" });
    // The hourly limit: remaining 0 and the reset time.
    const hourly = await ask(
      reply(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798689540" }),
    );
    expect(hourly).toMatchObject({ limited: true, resetMs: 1798689540000, waitSeconds: 0 });
    // The secondary limit: retry-after, or a body that names it; and every 429.
    expect(await ask(reply(403, { "retry-after": "60" }))).toMatchObject({
      limited: true,
      waitSeconds: 60,
    });
    expect(
      await ask(reply(403, {}, '{"message":"You have exceeded a secondary rate limit."}')),
    ).toMatchObject({
      limited: true,
    });
    expect(await ask(reply(429))).toMatchObject({ limited: true });
    expect((await arc.rateLimitOf(reply(404))).limited).toBe(false);
    // The limit still falls back to the web twin for the commit.
    const web = await ask(
      reply(403, { "x-ratelimit-remaining": "0" }),
      reply(200, {}, `<id>tag:github.com,2008:Grit::Commit/${SHA2}</id>`),
    );
    expect(web).toMatchObject({ sha: SHA2, via: "web", limited: true });
  });

  it("names the limit honestly: which limit, until when in UTC (with the date when it is not today), or how long to wait", () => {
    const now = Date.UTC(2026, 11, 20, 2, 10);
    expect(arc.limitText({ resetMs: Date.UTC(2026, 11, 20, 3, 59) }, now)).toBe(
      "GitHub's hourly limit for anonymous API reads (60 an hour per network address) is used up until 03:59 UTC",
    );
    expect(arc.limitText({ resetMs: Date.UTC(2026, 11, 21, 0, 5) }, now)).toMatch(
      /until 2026-12-21 00:05 UTC$/,
    );
    expect(arc.limitText({}, now)).toMatch(/is used up for now$/);
    // A read with the owner's token has its own limit: never called anonymous.
    const signed = arc.limitText({ signedIn: true, resetMs: Date.UTC(2026, 11, 20, 3, 59) }, now);
    expect(signed).toBe(
      "GitHub's hourly limit for API reads with this token is used up until 03:59 UTC",
    );
    expect(signed).not.toContain("anonymous");
    expect(arc.limitText({ waitSeconds: 60 }, now)).toBe(
      "GitHub asks to wait 60 seconds before the next API read (its short-term limit)",
    );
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
    expect(r.text.replace(/\n\s+/g, " ")).toMatch(
      /If GitHub stays unreachable, download main\.zip in a browser and run npm run update:root, choose 2 Local \(or npm run update:root -- --zip <path>\)\. Nothing was changed\./,
    );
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
    expect(r2.text).toMatch(/lockfile unchanged/);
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

  it("the Node.js / npm update window of the last setup still open refuses before any download, lock or snapshot", async () => {
    const root = newRoot();
    seedOwned(root);
    const before = snapshotOwned(root);
    const r = await run(root, { build: true }, { toolsUpgradePending: () => 4321 });
    expect(r.code).toBe(upd.EXIT.REFUSED);
    expect(r.text.replace(/\s+/g, " ")).toMatch(
      /The Node\.js \/ npm update window from the last setup is still open: .*Nothing was changed\./,
    );
    expect(r.calls).toEqual([]);
    expect(gh.seen.length).toBe(0);
    expect(exists(root, "package.json")).toBe(false);
    expect(
      fs.readdirSync(path.join(root, "backup")).filter((d) => d.startsWith("update-")),
    ).toEqual([]);
    expect(upd.updateRecord.lockStatus(root).held).toBe(false);
    expect(snapshotOwned(root)).toEqual(before);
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

  it("the console menu: a plain Enter is the first row (GitHub), never 'no source'", async () => {
    const root = newRoot();
    const r = await run(root, { source: undefined }, { canAsk: () => true, ask: async () => "" });
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/No source was chosen/);
    expect(gh.seen.some((s) => s.url.includes("/archive/"))).toBe(true);
  });

  it("the console menu: the input ending (Ctrl+D) is not an Enter, so nothing is downloaded", async () => {
    const root = newRoot();
    const r = await run(
      root,
      { source: undefined },
      {
        canAsk: () => true,
        ask: async (_q: string, o?: { eof?: unknown }) => (o?.eof === null ? null : ""),
      },
    );
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/No source was chosen/);
    expect(gh.seen.some((s) => s.url.includes("/archive/"))).toBe(false);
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
  const flat = (text: string) => text.replace(/\n\s+/g, " ");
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
    expect(r.text.replace(/\n\s+/g, " ")).toMatch(
      /Update finished, but 1 of your edits need you: src\/app\.txt/,
    );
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

  it("without a baseline: a file FRIDAY shipped once and does not ship now is moved to removed/, never deleted; one nobody knows and a file of yours that shares a name with the archive stay", async () => {
    const root = newRoot();
    seedOwned(root);
    const owned = snapshotOwned(root);
    write(root, "src/legacy.txt", "legacy\n");
    write(root, "src/yours.txt", "a file nobody knows\n");
    write(root, "src/app.txt", "old app\n");
    write(root, "src/notes.log", "ignored by the archive\n");
    write(root, "node_modules/x/index.js", "dep");
    write(root, ".vscode/settings.json", "{}");
    write(root, "mine/project.txt", "a folder the archive does not have");
    write(root, "models/README.md", "MY MODELS NOTES");
    write(root, "installer/installers/a.txt", "mine");
    write(root, "data/readme.txt", "mine too");
    const legacySha = sha(path.join(root, "src", "legacy.txt"));
    const file = stage(
      zipOf("1.0.0", SHA1, {
        ".gitignore": "*.log\nnode_modules/\n",
        "models/README.md": "archive models readme",
        "installer/installers/a.txt": "archive",
        "data/readme.txt": "archive data",
        // The list of files that went comes with the archive (scripts/retired-files.cjs).
        "scripts/retired-files.json": JSON.stringify({
          folders: { "src/": { "legacy.txt": `~${printOf(Buffer.from("legacy\n"))}` } },
        }),
      }),
    );
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code, r.text).toBe(0);
    const snap = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort()
      .pop() as string;
    expect(exists(root, "src/legacy.txt")).toBe(false);
    expect(sha(path.join(root, "backup", snap, "removed", "src", "legacy.txt"))).toBe(legacySha);
    expect(flat(r.text)).toMatch(/gone upstream +1 moved to backup\/update-[^ ]+\/removed/);
    expect(read(root, "src/yours.txt")).toBe("a file nobody knows\n");
    expect(flat(r.text)).toMatch(/1 file FRIDAY does not know stays where it is: src\/yours\.txt/);
    // Ignored, installed, hidden, unknown-folder and owner files stay byte for byte.
    expect(read(root, "src/notes.log")).toBe("ignored by the archive\n");
    expect(read(root, "node_modules/x/index.js")).toBe("dep");
    expect(read(root, ".vscode/settings.json")).toBe("{}");
    expect(read(root, "mine/project.txt")).toBe("a folder the archive does not have");
    expect(snapshotOwned(root)).toEqual(owned);
    expect(read(root, "models/README.md")).toBe("MY MODELS NOTES");
    expect(read(root, "installer/installers/a.txt")).toBe("mine");
    expect(read(root, "data/readme.txt")).toBe("mine too");
    expect(r.text).toMatch(/No earlier archive is recorded/);
    expect(r.text).not.toMatch(/nothing is removed, and the next run will be exact/);
    // The three files of the archive that would lie in a place of his are counted, and none is written.
    expect(flat(r.text)).toMatch(/3 protected/);
    // The first run's snapshot is marked so pruning keeps it, and its replaced files are named.
    expect(JSON.parse(read(root, `backup/${snap}/manifest.json`)).firstRun).toBe(true);
    expect(flat(r.text)).toMatch(
      /first run +\d+ replaced files? saved in backup\/update-[^ ]+\/replaced/,
    );
    // Undo returns the moved file.
    const snapshots = require_(path.resolve(process.cwd(), "scripts/update-root-snapshots.cjs"));
    const undone = await snapshots.undoUpdate(
      { root, snapshot: snap },
      { out: () => {}, runNpm: () => 0, isRunning: () => false, width: () => 100 },
    );
    expect(undone.code, JSON.stringify(undone.rows)).toBe(0);
    expect(read(root, "src/legacy.txt")).toBe("legacy\n");
    expect(snapshotOwned(root)).toEqual(owned);
  });

  it("--keep-extra leaves the files the archive does not carry where they are", async () => {
    const root = newRoot();
    write(root, "src/legacy.txt", "legacy\n");
    const r = await run(root, {
      source: undefined,
      zip: stage(
        zipOf("1.0.0", SHA1, {
          "scripts/retired-files.json": JSON.stringify({
            folders: { "src/": { "legacy.txt": `~${printOf(Buffer.from("legacy\n"))}` } },
          }),
        }),
      ),
      keepExtra: true,
    });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/legacy.txt")).toBe("legacy\n");
    expect(r.text).not.toMatch(/gone upstream/);
  });

  it("a half-applied earlier update is put back from its backup before the compare", async () => {
    const root = newRoot();
    seedOwned(root);
    const owned = snapshotOwned(root);
    const zip = stage(zipOf("1.0.0", SHA1));
    expect((await run(root, { source: undefined, zip })).code).toBe(0);
    const transaction = require_(path.resolve(process.cwd(), "electron/import-transaction.cjs"));
    const su = require_(path.resolve(process.cwd(), "electron/source-update.cjs"));
    const { backup } = transaction.createFileBackup({
      root,
      prefix: "import",
      files: ["src/app.txt"],
    });
    write(root, "src/app.txt", "HALF WRITTEN\n");
    const journal = {
      v: 1,
      id: "t1",
      tag: "main",
      repo: REPO,
      startedAt: 1,
      state: "running",
      staging: "",
      backup,
      zip: "",
      steps: su.STEPS.map((name: string) => ({
        name,
        status:
          name === "swap"
            ? "running"
            : ["backup", "scan", "extract"].includes(name)
              ? "done"
              : "pending",
        at: 0,
      })),
    };
    write(root, "updates/source-apply.journal.json", JSON.stringify(journal));
    lines.length = 0;
    const r = await run(root, { source: undefined, zip });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(flat(r.text)).toMatch(
      /earlier update .*the half-applied update was put back from backups\/import-/,
    );
    expect(su.readJournal(root).state).not.toBe("running");
    expect(snapshotOwned(root)).toEqual(owned);
  });

  it("a refreshed lockfile is taken from the new version when the packages move, even with --keep-local, and is never a NEEDS YOU row", async () => {
    const root = newRoot();
    const first = stage(
      zipOf("1.0.0", SHA1, { "config/wheelhouse.lock.json": '{"wheels":"1.0.0"}\n' }),
    );
    expect((await run(root, { source: undefined, zip: first })).code).toBe(0);
    write(root, "package-lock.json", '{"refreshed":"by setup"}\n');
    write(root, "config/wheelhouse.lock.json", '{"wheels":"refreshed"}\n');
    lines.length = 0;
    const second = stage(
      zipOf("1.0.1", SHA2, { "config/wheelhouse.lock.json": '{"wheels":"1.0.1"}\n' }),
    );
    const r = await run(root, { source: undefined, zip: second, keepLocal: true });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "package-lock.json")).toBe('{"lockfileVersion":3,"v":"1.0.1"}\n');
    expect(read(root, "config/wheelhouse.lock.json")).toBe('{"wheels":"1.0.1"}\n');
    expect(r.text).not.toMatch(/NEEDS YOU/);
    expect(flat(r.text)).toMatch(/package-lock\.json taken from the new version/);
    expect(flat(r.text)).toMatch(/config\/wheelhouse\.lock\.json taken from the new version/);
    const snap = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort()
      .pop() as string;
    expect(read(root, `backup/${snap}/replaced/package-lock.json`)).toBe(
      '{"refreshed":"by setup"}\n',
    );
    expect(r.calls.some((c: string[]) => c.includes("ci"))).toBe(true);
  });

  it("Windows scripts that came with LF are written with CRLF, other files byte for byte, and the next run replaces nothing", async () => {
    const root = newRoot();
    const png = "\x89PNG\n\x1a\nbinary\n";
    const zip = stage(
      zipOf("1.0.0", SHA1, {
        ".gitattributes":
          "*.cmd text eol=crlf\n*.ps1 text eol=crlf\n*.sh text eol=lf\n*.png binary\n",
        "scripts/build-windows.cmd": "@echo off\nexit /b 0\n",
        "scripts/setup-windows.ps1": "Write-Host 'a'\r\nWrite-Host 'b'\n",
        "scripts/run.sh": LF_SCRIPT,
        "public/x.png": png,
      }),
    );
    const r = await run(root, { source: undefined, zip });
    expect(r.code, r.text).toBe(0);
    const bytes = (rel: string) => fs.readFileSync(path.join(root, ...rel.split("/")), "latin1");
    expect(bytes("scripts/build-windows.cmd")).toBe("@echo off\r\nexit /b 0\r\n");
    expect(bytes("scripts/setup-windows.ps1")).toBe("Write-Host 'a'\r\nWrite-Host 'b'\r\n");
    expect(bytes("scripts/run.sh")).toBe(LF_SCRIPT);
    expect(fs.readFileSync(path.join(root, "public", "x.png")).equals(Buffer.from(png))).toBe(true);
    expect(flat(r.text)).toMatch(/line endings .*2 scripts .*restored to CRLF/);
    const base = JSON.parse(read(root, "system/update-archive.json")).files;
    expect(base["scripts/build-windows.cmd"]).toBe(
      sha(path.join(root, "scripts", "build-windows.cmd")),
    );
    lines.length = 0;
    const again = await run(root, { source: undefined, zip, force: true });
    expect(again.code, again.text).toBe(0);
    expect(again.text).toMatch(/0 to replace/);
    // A zip that already holds CRLF says nothing about line endings; a non-ASCII .ps1 is named.
    lines.length = 0;
    const root2 = newRoot();
    const crlf = await run(root2, {
      source: undefined,
      zip: stage(
        zipOf("1.0.0", SHA1, {
          "scripts/build-windows.cmd": "@echo off\r\n",
          "scripts/x.ps1": "Write-Host 'é'\r\n",
        }),
      ),
    });
    expect(crlf.code, crlf.text).toBe(0);
    expect(crlf.text).not.toMatch(/restored to CRLF/);
    expect(flat(crlf.text)).toMatch(/scripts\/x\.ps1 holds a non-ASCII byte/);
    expect(arc.scriptsWithoutCrlf(root2)).toEqual([]);
  });

  it("names the Node.js update window and the setup wrapper among the scripts that must end in CRLF", () => {
    const root = newRoot();
    for (const rel of ["scripts/update-node.cmd", "scripts/setup-windows.cmd"])
      write(root, rel, "@echo off\nrem lone LF\n");
    expect(arc.scriptsWithoutCrlf(root)).toEqual(
      expect.arrayContaining(["scripts/update-node.cmd", "scripts/setup-windows.cmd"]),
    );
    for (const rel of ["scripts/update-node.cmd", "scripts/setup-windows.cmd"])
      write(root, rel, "@echo off\r\nrem ok\r\n");
    expect(arc.scriptsWithoutCrlf(root)).toEqual([]);
  });

  it("too little free disk space refuses before the snapshot, with nothing changed", async () => {
    const root = newRoot();
    seedOwned(root);
    const owned = snapshotOwned(root);
    write(root, "src/app.txt", "old app\n");
    const r = await run(
      root,
      { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) },
      { statfs: () => ({ bavail: 1, bsize: 1 }) },
    );
    expect(r.code).toBe(2);
    expect(flat(r.text)).toMatch(/Not enough free disk space/);
    expect(flat(r.text)).toMatch(/Nothing was changed/);
    expect(read(root, "src/app.txt")).toBe("old app\n");
    expect(exists(root, "package.json")).toBe(false);
    expect(fs.readdirSync(path.join(root, "backup")).some((d) => d.startsWith("update-"))).toBe(
      false,
    );
    expect(snapshotOwned(root)).toEqual(owned);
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

describe("undo of a first-run archive update", () => {
  it("sets the new baseline aside and clears the commit, so the same archive is applied again, not read as your edits", async () => {
    const snapshots = require_(path.resolve(process.cwd(), "scripts/update-root-snapshots.cjs"));
    const root = newRoot();
    const stage = (buf: Buffer) => {
      const file = path.join(sandbox, `f${(n += 1)}`, "a.zip");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      return file;
    };
    write(root, "src/app.txt", "old app\n");
    const first = await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) });
    expect(first.code, first.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(arc.readBaseline(root)?.commit).toBe(SHA1);
    const list = snapshots.listSnapshots(root);
    expect(list[0].route).toBe("archive");
    const undone = await snapshots.undoUpdate(
      { root, snapshot: list[0].name },
      { out: () => {}, runNpm: () => 0, isRunning: () => false, width: () => 100 },
    );
    expect(undone.code, JSON.stringify(undone.rows)).toBe(0);
    expect(read(root, "src/app.txt")).toBe("old app\n");
    // The baseline of the update that was taken back is set aside (kept as .stale), and the record no longer names SHA1.
    expect(arc.readBaseline(root)).toBeNull();
    expect(exists(root, "system/update-archive.json")).toBe(false);
    expect(exists(root, "system/update-archive.json.stale")).toBe(true);
    expect(JSON.parse(read(root, "system/update-record.json")).sourceCommit).not.toBe(SHA1);
    // The same archive again: the old file is replaced (saved first), not kept as an edit of yours.
    const again = await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) });
    expect(again.code, again.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(again.text).not.toMatch(/unchanged upstream and stay yours/);
    expect(again.text).not.toMatch(/KEPT\s+your edits/);
    expect(again.text).toMatch(/No earlier archive is recorded/);
  });
});

describe("an older archive, a release asset, a private --check, the limits", () => {
  const flat = (text: string) => text.replace(/\n\s+/g, " ");
  const stage = (buf: Buffer, name = "a.zip") => {
    const file = path.join(sandbox, `d${(n += 1)}`, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return file;
  };
  const version = (root: string, revision: number) =>
    write(
      root,
      "config/friday-version.json",
      `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":${revision}}\n`,
    );

  it("refuses an archive older than this folder, and --force goes back on purpose", async () => {
    const root = newRoot();
    version(root, 9);
    write(root, "src/app.txt", "newer app\n");
    const file = stage(zipOf("1.0.0", SHA1)); // FRIDAY 1.2.5.7
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/FRIDAY 1\.2\.5\.7, older than this folder \(1\.2\.5\.9\)/);
    expect(flat(r.text)).toMatch(/Use --force/);
    expect(read(root, "src/app.txt")).toBe("newer app\n");
    const forced = await run(root, { source: undefined, zip: file, force: true });
    expect(forced.code, forced.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(flat(forced.text)).toMatch(/because of --force/);
  });

  it("an equal version with another commit and a newer version are applied; a zip is said to be used as it is", async () => {
    const root = newRoot();
    version(root, 7);
    const equal = await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) });
    expect(equal.code, equal.text).toBe(0);
    expect(flat(equal.text)).toMatch(/A zip you chose is used as it is/);
    expect(equal.text).toMatch(new RegExp(SHA1.slice(0, 12)));
    const again = await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA2)) });
    expect(again.code, again.text).toBe(0);
    expect(flat(again.text)).toMatch(
      /same version \(1\.2\.5\.7\) as this folder but another commit/,
    );
    const newer = await run(root, { source: undefined, zip: stage(zipOf("1.0.1", SHA2)) });
    expect(newer.code, newer.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.1\n");
  });

  it("compares four-part versions numerically and says when one side has none", () => {
    expect(arc.compareVersions("1.2.5.7", "1.2.5.8")).toBe(-1);
    expect(arc.compareVersions("1.2.5.10", "1.2.5.9")).toBe(1);
    expect(arc.compareVersions("1.2.5", "1.2.5.0")).toBe(0);
    expect(arc.compareVersions("", "1.2.5.0")).toBeNull();
  });

  it("a built release (installer, portable app) says to download the source", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "a");
    const file = stage(
      makeZip([
        { name: "FRIDAY-win/FRIDAY.exe", data: "x".repeat(3000) },
        { name: "FRIDAY-win/resources/app.asar", data: "y".repeat(3000) },
      ]),
    );
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/looks like a built release/);
    expect(flat(r.text)).toMatch(/Download ZIP on github\.com\/devendrarj25\/FRIDAY-AI-ASSISTANT/);
  });

  it("this FRIDAY folder itself, its updates/ and backup/ are refused as the source; a throwing reader is a plain failure; a source tree with an EXE is not a built release", async () => {
    const root = newRoot();
    seedOwned(root);
    write(root, "updates/old.zip", "z".repeat(2000));
    const owned = snapshotOwned(root);
    for (const target of [root, path.join(root, "updates", "old.zip"), path.join(root, "backup")]) {
      lines.length = 0;
      const r = await run(root, { source: undefined, zip: target });
      expect(r.code, r.text).toBe(2);
      expect(flat(r.text)).toMatch(
        /That is this FRIDAY folder itself; choose the downloaded zip or the folder you extracted it to\. Nothing was changed\./,
      );
    }
    expect(arc.insideOwnFolder("C:\\F\\Updates\\a.zip", "c:\\f", "win32")).toBe(true);
    expect(arc.insideOwnFolder("C:\\F2\\a.zip", "c:\\f", "win32")).toBe(false);
    expect(arc.insideOwnFolder("/f/Updates/a.zip", "/f", "linux")).toBe(false);
    expect(arc.insideOwnFolder(path.join(root, "..", "other.zip"), root)).toBe(false);
    expect(snapshotOwned(root)).toEqual(owned);
    const importer = require_(path.resolve(process.cwd(), "electron/importer.cjs"));
    const real = importer.scanImport;
    importer.scanImport = async () => {
      throw new Error("reader broke (test)");
    };
    try {
      lines.length = 0;
      const r = await run(root, { source: undefined, zip: stage(zipOf("1.0.0", SHA1)) });
      expect(r.code).toBe(1);
      expect(flat(r.text)).toMatch(/reader broke \(test\)\. Nothing was changed\./);
    } finally {
      importer.scanImport = real;
    }
    lines.length = 0;
    const foreign = await run(root, {
      source: undefined,
      zip: stage(
        makeZip([
          { name: "other/package.json", data: '{"name":"other"}' },
          { name: "other/tool.exe", data: "x".repeat(3000) },
        ]),
      ),
    });
    expect(foreign.code).toBe(2);
    expect(foreign.text).toMatch(/not a FRIDAY source archive/);
    expect(foreign.text).not.toMatch(/built release/);
    expect(exists(root, "package.json")).toBe(false);
  });

  it("the newest commit is downloaded by its id; a mirror with another commit is passed over, a missing id falls back to the branch, and the token goes to the API only", async () => {
    const root = newRoot();
    const r = await run(root);
    expect(r.code, r.text).toBe(0);
    const zips = gh.seen.filter((s) => /\/archive\/|\/zip\/|zipball/.test(s.url));
    expect(zips[0]?.url).toBe(`/${REPO}/archive/${SHA1}.zip`);
    expect(r.text).not.toMatch(/branch moved/);
    // github.com sends another commit's zip: rejected, codeload's zip of the named commit is used.
    gh.seen.length = 0;
    gh.set({ badWebSha: true });
    const root2 = newRoot();
    const bad = await run(root2);
    expect(bad.code, bad.text).toBe(0);
    expect(gh.seen.map((s) => s.url)).toContain(`/${REPO}/zip/${SHA1}`);
    expect(JSON.parse(read(root2, "system/update-archive.json")).commit).toBe(SHA1);
    // No mirror has the commit yet: the branch URLs are tried once.
    gh.seen.length = 0;
    gh.set({ badWebSha: false, shaGone: true });
    const root3 = newRoot();
    const gone = await run(root3);
    expect(gone.code, gone.text).toBe(0);
    const urls = gh.seen.map((s) => s.url);
    expect(urls.indexOf(`/${REPO}/archive/${SHA1}.zip`)).toBeLessThan(
      urls.indexOf(`/${REPO}/archive/refs/heads/main.zip`),
    );
    // A saved token: only api paths carry it, never the other host.
    gh.seen.length = 0;
    gh.set({ shaGone: false, private: true });
    const root4 = newRoot();
    const priv = await run(root4, { token: TOKEN, fromApp: true });
    expect(priv.code, priv.text).toBe(0);
    expect(gh.seen.filter((s) => s.authorization).every((s) => s.url.startsWith("/repos/"))).toBe(
      true,
    );
    expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
  });

  it("--check on a private repository asks for a token once, uses it for the one lookup, and keeps it off the screen", async () => {
    gh.set({ private: true, privateHead: true });
    const root = newRoot();
    const r = await run(
      root,
      { check: true },
      {
        canAsk: () => true,
        askHidden: async () => TOKEN,
        ask: async () => "",
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(new RegExp(`main is on ${SHA1.slice(0, 12)}`));
    expect(r.text.includes(TOKEN)).toBe(false);
    const withAuth = gh.seen.filter((s) => s.authorization === `Bearer ${TOKEN}`);
    expect(withAuth.length).toBeGreaterThan(0);
    expect(withAuth.every((s) => s.url.startsWith("/repos/"))).toBe(true);
  });

  it("a 403 with Retry-After is a wait, not a verdict on the token; a plain 403 names SSO, the repo scope and the minute", async () => {
    const reply = (status: number, headers: Record<string, string>) => async () => ({
      status,
      headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    });
    const waited = await arc.probeToken({
      repo: REPO,
      token: TOKEN,
      fetchImpl: reply(403, { "retry-after": "30" }),
    });
    expect(waited.ok).toBe(false);
    expect(waited.message).toMatch(/wait 30 seconds/);
    expect(waited.message).not.toMatch(/refused this token/);
    const capped = await arc.probeToken({
      repo: REPO,
      token: TOKEN,
      fetchImpl: reply(429, { "retry-after": "999999" }),
    });
    expect(capped.message).toMatch(/wait 3600 seconds/);
    const used = await arc.probeToken({
      repo: REPO,
      token: TOKEN,
      fetchImpl: reply(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" }),
    });
    expect(used.message).toMatch(/limit is used up/);
    const plain = await arc.probeToken({ repo: REPO, token: TOKEN, fetchImpl: reply(403, {}) });
    expect(plain.message).toMatch(/SSO/);
    expect(plain.message).toMatch(/repo scope/);
    expect(plain.message).toMatch(/wait a minute/);
    for (const m of [waited, capped, used, plain]) expect(m.message.includes(TOKEN)).toBe(false);
  });

  it("owner data is one definition: security, browser and the recorded voices are protected by the archive guard too", () => {
    for (const rel of [
      "security/store.json",
      "browser/profile/x",
      "resources/voices/me.wav",
      "Voices/a",
    ]) {
      expect(arc.isOwnerPath(rel), rel).toBe(true);
    }
    expect(arc.isOwnerPath("resources/app.ico")).toBe(false);
  });

  it("an in-app source update puts the stale baseline aside, so the next archive run takes the safe path", async () => {
    const root = newRoot();
    expect((await run(root, {})).code).toBe(0);
    expect(arc.readBaseline(root)).not.toBeNull();
    const sourceUpdate = require_(path.resolve(process.cwd(), "electron/source-update.cjs"));
    sourceUpdate.setBaselineAside(root);
    expect(arc.readBaseline(root)).toBeNull();
    expect(exists(root, "system/update-archive.json.stale")).toBe(true);
    // The next run has no baseline: every replaced file is saved first and nothing is removed.
    write(root, "src/app.txt", "edited by hand\n");
    const next = await run(root, { force: true });
    expect(next.code, next.text).toBe(0);
    expect(next.text).toMatch(/No earlier archive is recorded/);
    const snaps = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort();
    expect(read(root, `backup/${snaps[snaps.length - 1]}/replaced/src/app.txt`)).toBe(
      "edited by hand\n",
    );
  });

  it("--build with a failed npm ci does not build and ends with code 7 on the archive route too", async () => {
    const root = newRoot();
    const calls: string[][] = [];
    const r = await run(
      root,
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
    expect(flat(r.text)).toMatch(/build was not started because npm ci failed/);
    expect(r.text).not.toMatch(/then\s+run release/);
    expect(JSON.parse(read(root, "system/update-record.json")).pendingSetup).toContain("npm ci");
  });
});

describe("every owner folder of the contract survives an archive update byte for byte", () => {
  it("a zip that carries a different file at the same path never replaces one; shared files are saved before they are replaced", async () => {
    const contract = require_(path.resolve(process.cwd(), "electron/friday-contract.cjs"));
    const importer = require_(path.resolve(process.cwd(), "electron/importer.cjs"));
    const root = newRoot();
    const owner = [
      ...(contract.OWNERSHIP.data as string[]).map((d) => `${d}/p.txt`),
      "resources/voices/me.wav",
    ];
    for (const rel of owner) write(root, rel, `MINE ${rel}`);
    write(root, "config/kernel.yaml", "version: old\n");
    const theirs: Record<string, string> = {};
    for (const rel of owner) theirs[rel] = `THEIRS ${rel}`;
    const before = Object.fromEntries(owner.map((r) => [r, sha(path.join(root, ...r.split("/")))]));
    const file = path.join(sandbox, `p${(n += 1)}`, "a.zip");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zipOf("1.0.0", SHA1, theirs));
    const r = await run(root, { source: undefined, zip: file });
    expect(r.code, r.text).toBe(0);
    for (const rel of owner) {
      expect(sha(path.join(root, ...rel.split("/"))), rel).toBe(before[rel]);
      expect(importer.isUserData(rel), rel).toBe(true);
    }
    // A shared file is replaced, and the old one is in the snapshot first.
    expect(read(root, "config/kernel.yaml")).toBe("version: 1.0.0\n");
    const snap = fs.readdirSync(path.join(root, "backup")).find((d) => d.startsWith("update-"))!;
    expect(read(root, `backup/${snap}/replaced/config/kernel.yaml`)).toBe("version: old\n");
  });
});

/* ------------------------------------------------------------- the app's own route (Settings) -- */

describe("the folder update as the app runs it (fromApp, no console)", () => {
  const app = { fromApp: true, by: "in-app" };
  const flat = (text: string) => text.replace(/\n\s+/g, " ");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? walk(full) : [full];
    });

  it("--check names the newest commit, whether it differs from the folder's, and speaks in buttons, not flags", async () => {
    const root = newRoot();
    const r = await run(root, { ...app, check: true });
    expect(r.code, r.text).toBe(0);
    expect(r.newestCommit).toBe(SHA1);
    expect(r.upToDate).toBe(false);
    expect(r.text).toMatch(/Press Update the folder to download it/);
    expect(r.text).not.toMatch(/npm run|--[a-z]/);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("--check on a private repository uses the saved token for the one lookup, on the API host only", async () => {
    gh.set({ private: true, privateHead: true });
    const root = newRoot();
    const r = await run(root, { ...app, check: true, token: TOKEN });
    expect(r.code, r.text).toBe(0);
    expect(r.newestCommit).toBe(SHA1);
    const auth = gh.seen.filter((s) => s.authorization);
    expect(auth.length).toBeGreaterThan(0);
    expect(auth.every((s) => s.host !== "other" && s.url.startsWith("/repos/"))).toBe(true);
    expect(r.text.includes(TOKEN)).toBe(false);
  });

  it("--check on a private repository with no token says a token is needed instead of zero counts", async () => {
    gh.set({ private: true, privateHead: true });
    const r = await run(newRoot(), { ...app, check: true });
    expect(r.code).toBe(2);
    expect(r.needsToken).toBe(true);
    expect(r.unknownHead).toBe(true);
    expect(flat(r.text)).toMatch(
      /Save a read-only token in Settings, Updates, Repository and token, then press Retry/,
    );
    expect(r.text).not.toMatch(/--[a-z]|typed into this window/);
  });

  it("an unreadable head is 'unknown', never zero commits or zero files", async () => {
    const r = await run(
      newRoot(),
      { ...app, check: true },
      { hosts: { web: dead, codeload: dead, api: dead } },
    );
    expect(r.code).toBe(0);
    expect(r.unknownHead).toBe(true);
    expect(r.newestCommit).toBeUndefined();
    expect(r.commitsAhead).toBeUndefined();
    expect(r.changedCount).toBeUndefined();
    expect(r.text).toMatch(/newest commit of main is unknown/);
  });

  it("an installed (packaged) app with no sources is refused before anything is read or written", async () => {
    const root = newRoot();
    write(root, "memory/a.txt", "mine");
    const before = gh.seen.length;
    for (const check of [true, false]) {
      const r = await run(root, { ...app, packaged: true, check });
      expect(r.code).toBe(2);
      expect(r.packagedInstall).toBe(true);
      expect(flat(r.text)).toMatch(
        /installed FRIDAY: its program updates from the release installer\. Open Install new EXE/,
      );
    }
    expect(gh.seen.length).toBe(before);
    expect(fs.readdirSync(root)).toEqual(["memory"]);
    expect(arc.isSourceFolder(root)).toBe(false);
  });

  it("a downloaded source folder is allowed even when the app is packaged, and so is an unpackaged folder", async () => {
    const root = newRoot();
    write(root, "package.json", '{"name":"friday","version":"0.9.0"}\n');
    write(
      root,
      "config/friday-version.json",
      '{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":6}\n',
    );
    expect(arc.isSourceFolder(root)).toBe(true);
    const r = await run(root, { ...app, packaged: true });
    expect(r.code, r.text).toBe(0);
    expect(r.packagedInstall).toBeUndefined();
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    const bare = newRoot();
    expect((await run(bare, { ...app, packaged: false })).code).toBe(0);
  });

  it("the lock is taken as in-app (not cmd) and a held lock names its holder", async () => {
    const root = newRoot();
    let who = "";
    const r = await run(root, app, {
      isRunning: () => {
        who = upd.updateRecord.lockStatus(root).who;
        return false;
      },
    });
    expect(r.code, r.text).toBe(0);
    expect(who).toBe("in-app");
    const held = upd.updateRecord.acquireUpdateLock(root, "cmd");
    const busy = await run(newRoot(), app);
    const clash = await run(root, { ...app, force: true });
    held.release();
    expect(busy.code).toBe(0);
    expect(clash.code).toBe(2);
    expect(clash.text).toMatch(/cmd/);
  });

  it("a failed build is told as 'sources updated, build failed', with the build output kept", async () => {
    const root = newRoot();
    const r = await run(
      root,
      { ...app, build: true },
      {
        runNpm: async (args: string[], _cwd: string, onLine?: (l: string) => void) => {
          if (args[0] === "run") {
            onLine?.("error: Cannot find module vite");
            return 1;
          }
          return 0;
        },
      },
    );
    // The update's own code says "updated, build failed"; the build's own exit code stays in buildCode.
    expect(r.code).toBe(upd.EXIT.BUILD_FAILED);
    expect(r.code).toBe(8);
    expect(r.built).toBe(false);
    expect(r.buildCode).toBe(1);
    expect(r.phase).toBe("sources-updated-build-failed");
    expect(flat(r.text)).toMatch(
      /The folder was updated, but the build failed \(exit 1\)\. Your installed FRIDAY and your data are unchanged\. Fix the build output above, then run npm run build:win\./,
    );
    expect(r.buildLogTail).toContain("error: Cannot find module vite");
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    const ts = await import("../../src/lib/friday/root-update");
    expect(ts.describeRootResult(r as never, false)).toMatch(
      /The folder was updated, but the build failed \(exit 1\)\. The sources are new and your data is unchanged/,
    );
  });

  it("a SQLite -wal that SQLite deleted or emptied while the update ran is a live write, never put back on its own", async () => {
    for (const how of ["deleted", "emptied"] as const) {
      lines = [];
      const root = newRoot();
      write(root, "database/friday.sqlite3", "DB-PAGES-OLD");
      write(root, "database/friday.sqlite3-wal", "STALE-WAL-FRAMES");
      write(root, "database/friday.sqlite3-shm", "SHM");
      const wal = path.join(root, "database", "friday.sqlite3-wal");
      const shm = path.join(root, "database", "friday.sqlite3-shm");
      const r = await run(
        root,
        {},
        {
          // The kernel closes cleanly (or checkpoints) while npm ci runs: the WAL is folded into the database.
          runNpm: async () => {
            write(root, "database/friday.sqlite3", "DB-PAGES-NEWER");
            if (how === "deleted") {
              fs.rmSync(wal);
              fs.rmSync(shm);
            } else fs.writeFileSync(wal, "");
            return 0;
          },
        },
      );
      expect(r.code, r.text).toBe(0);
      expect(read(root, "database/friday.sqlite3")).toBe("DB-PAGES-NEWER");
      if (how === "deleted") {
        expect(fs.existsSync(wal)).toBe(false);
        expect(fs.existsSync(shm)).toBe(false);
      } else expect(fs.readFileSync(wal, "utf8")).toBe("");
      const rows = r["rows"] as { state: string; what: string; detail: string }[];
      expect(rows.some((row) => row.what === "your data" && row.state === "FAILED")).toBe(false);
      expect(rows.find((row) => row.what === "your data")?.state).toBe("KEPT");
      expect(r["liveChanged"] as string[]).toContain("database/friday.sqlite3-wal");
    }
  });

  it("the build is passed the cancel flag, so Cancel can stop the npm child", async () => {
    const root = newRoot();
    let seenExtra: Record<string, unknown> = {};
    await run(
      root,
      { ...app, build: true, isCancelled: () => false },
      {
        runNpm: async (args: string[], _c: string, _l: unknown, extra: Record<string, unknown>) => {
          if (args[0] === "run") seenExtra = extra;
          return 0;
        },
      },
    );
    expect(typeof seenExtra["isCancelled"]).toBe("function");
  });

  it("runNpm stops a running child when the cancel flag turns on", async () => {
    const dir = newRoot("npmjob");
    write(
      dir,
      "package.json",
      JSON.stringify({
        name: "j",
        scripts: { "build:win": 'node -e "setTimeout(function(){},60000)"' },
      }),
    );
    let stop = false;
    setTimeout(() => (stop = true), 800);
    const started = Date.now();
    const code = await upd.runNpm(["run", "build:win"], dir, () => undefined, {
      isCancelled: () => stop,
    });
    expect(code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(30000);
  }, 40000);

  it("a zip picked in the app is applied as chosen, with the saved token never in an event, a result or a file", async () => {
    gh.set({ private: true });
    const root = newRoot();
    const events: unknown[] = [];
    const zip = path.join(sandbox, `z${(n += 1)}`, "a.zip");
    fs.mkdirSync(path.dirname(zip), { recursive: true });
    fs.writeFileSync(zip, zipOf("1.0.0", SHA1));
    const local = await run(root, {
      ...app,
      source: "local",
      zip,
      token: TOKEN,
      onEvent: (e: unknown) => events.push(e),
    });
    expect(local.code, local.text).toBe(0);
    const other = newRoot();
    const hub = await run(other, { ...app, token: TOKEN, onEvent: (e: unknown) => events.push(e) });
    expect(hub.code, hub.text).toBe(0);
    const blob = JSON.stringify([events, local, hub]);
    expect(blob.includes(TOKEN)).toBe(false);
    for (const dir of [root, other]) {
      for (const file of walk(dir)) {
        expect(fs.readFileSync(file).includes(TOKEN), file).toBe(false);
      }
    }
    expect(gh.seen.filter((s) => s.host === "other").every((s) => !s.authorization)).toBe(true);
  });
});

describe("Build the EXE without an update (buildOnly)", () => {
  const buildRoot = (script = true) => {
    const root = newRoot();
    write(
      root,
      "package.json",
      JSON.stringify({ name: "friday", scripts: script ? { "build:win": "x" } : {} }),
    );
    write(
      root,
      "config/friday-version.json",
      '{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":7}\n',
    );
    return root;
  };
  const tools = { tools: () => ({ ok: true, missing: [] as string[] }) };

  it("builds with the same npm run build:win, reports success and keeps the output", async () => {
    const root = buildRoot();
    const events: { type: string }[] = [];
    const r = await upd.buildOnly(
      { root, by: "in-app", fromApp: true, onEvent: (e: { type: string }) => events.push(e) },
      {
        ...tools,
        runNpm: async (_a: string[], _c: string, onLine: (l: string) => void) => (
          onLine("built ok"),
          0
        ),
      },
    );
    expect(r.code).toBe(0);
    expect(r.built).toBe(true);
    expect(r.buildLogTail).toEqual(["built ok"]);
    expect(r.message).toMatch(/FRIDAY-Setup-1\.2\.5\.7\.exe/);
    expect(events.filter((e) => e.type === "step").length).toBe(2);
    expect(upd.updateRecord.lockStatus(root).held).toBe(false);
  });

  it("a failed build is exit 1 with the output and no claim that nothing happened", async () => {
    const r = await upd.buildOnly(
      { root: buildRoot() },
      {
        ...tools,
        runNpm: async (_a: string[], _c: string, onLine: (l: string) => void) => (
          onLine("boom"),
          2
        ),
      },
    );
    expect(r.code).toBe(1);
    expect(r).toMatchObject({ built: false, buildCode: 2, buildLogTail: ["boom"] });
    expect(r.message).toMatch(/build failed \(exit 2\)\. Your data is unchanged/);
  });

  it("refuses an installed app, a folder with no build script, a missing npm and a running EXE inside the folder", async () => {
    let called = 0;
    const deps = { ...tools, runNpm: async () => ((called += 1), 0) };
    const noScript = await upd.buildOnly({ root: buildRoot(false) }, deps);
    expect(noScript.code).toBe(2);
    const installed = await upd.buildOnly({ root: buildRoot(false), packaged: true }, deps);
    expect(installed.packagedInstall).toBe(true);
    expect(installed.message).toMatch(/Install new EXE/);
    const inside = await upd.buildOnly({ root: buildRoot(), runningInside: true }, deps);
    expect(inside.code).toBe(2);
    expect(inside.runningInside).toBe(true);
    expect(inside.message).toMatch(/build-windows\.cmd/);
    const noNpm = await upd.buildOnly(
      { root: buildRoot() },
      { ...deps, tools: () => ({ ok: false, missing: ["npm"] }) },
    );
    expect(noNpm.code).toBe(2);
    expect(noNpm.missingTools).toEqual(["npm"]);
    expect(called).toBe(0);
  });

  it("another update holding the lock refuses with its holder", async () => {
    const root = buildRoot();
    const held = upd.updateRecord.acquireUpdateLock(root, "cmd");
    const r = await upd.buildOnly({ root, by: "in-app" }, { ...tools, runNpm: async () => 0 });
    held.release();
    expect(r.code).toBe(2);
    expect(r.busy).toBe(true);
    expect(r.message).toMatch(/cmd/);
  });

  it("insideFolder is true only below the folder", () => {
    expect(upd.insideFolder("/a/b", "/a/b/release/win-unpacked/FRIDAY.exe")).toBe(true);
    expect(upd.insideFolder("/a/b", "/a/c/FRIDAY.exe")).toBe(false);
    expect(upd.insideFolder("/a/b", "/a/b")).toBe(false);
  });
});

/* ------------------------------------------------------- never placed, packages, live notices -- */

describe("update:root archive route: owner folders get nothing, packages and notices are exact", () => {
  const contract = require_(path.resolve(process.cwd(), "electron/friday-contract.cjs"));
  const sourceUpdate = require_(path.resolve(process.cwd(), "electron/source-update.cjs"));
  const zipAt = (buf: Buffer) => {
    const file = path.join(sandbox, `h${(n += 1)}`, "FRIDAY-AI-ASSISTANT-main.zip");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return file;
  };
  const offline = { hosts: { web: dead, codeload: dead, api: dead } };
  const lockOf = (version: string) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: { "": { name: "friday" }, "node_modules/foo": { version } },
    });
  const installedLock = (root: string, version: string) =>
    write(
      root,
      "node_modules/.package-lock.json",
      JSON.stringify({ packages: { "node_modules/foo": { version } } }),
    );

  // A new file under every protected folder, plus the shared models folder (weights) and the update's own state.
  const hostile = () => {
    const names = [
      ...contract.OWNERSHIP.data,
      "resources/voices",
      "installer/installers",
      "installer/logs",
      "App",
      "profiles",
      "engines",
      "training",
      "debug",
      ".cache",
      "models/local",
      "models/downloaded",
    ].map((dir) => `${dir}/hostile-new.gguf`);
    // Nothing of FRIDAY's lies in models/ any more, so a source file is refused there like a weight.
    names.push("models/hostile-new.bin", "models/index.ts", "models/local/index.ts");
    names.push("system/update-record.json", "inventory.json");
    return names;
  };

  it("an archive file is never written under an owner-data folder, new or existing", async () => {
    const names = hostile();
    const extra = Object.fromEntries(names.map((name) => [name, "HOSTILE"]));
    const root = newRoot();
    seedOwned(root);
    const before = snapshotOwned(root);
    // An existing file of the same name as an archive file is kept too.
    write(root, "memory/permanent/clash.txt", "mine");
    const r = await run(
      root,
      {
        source: undefined,
        zip: zipAt(zipOf("1.0.0", SHA1, { ...extra, "memory/permanent/clash.txt": "THEIRS" })),
      },
      offline,
    );
    expect(r.code, r.text).toBe(0);
    for (const name of names) {
      if (name === "system/update-record.json" || name === "inventory.json") continue;
      expect(exists(root, name), `${name} must not be written`).toBe(false);
    }
    expect(exists(root, "inventory.json")).toBe(false);
    expect(read(root, "system/update-record.json")).not.toContain("HOSTILE");
    expect(read(root, "memory/permanent/clash.txt")).toBe("mine");
    expect(snapshotOwned(root)).toEqual(before);
    // The program files of the same archive still land.
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    const baseline = JSON.parse(read(root, "system/update-archive.json"));
    expect(Object.keys(baseline.files).filter((f) => f.includes("hostile"))).toEqual([]);
  });

  it("one definition: the in-app source update and the archive route refuse the same paths", () => {
    for (const name of hostile()) {
      expect(contract.isNeverPlaced(name), name).toBe(true);
      expect(sourceUpdate.isProtectedLocal(name), name).toBe(true);
      expect(arc.isOwnerPath(name), name).toBe(true);
    }
    for (const source of ["src/app.txt", "installer/build/installer.nsh", "config/kernel.yaml"]) {
      expect(contract.isNeverPlaced(source), source).toBe(false);
    }
  });

  it("the in-app source update writes no new file under a data folder", async () => {
    const importer = require_(path.resolve(process.cwd(), "electron/importer.cjs"));
    const root = newRoot();
    seedOwned(root);
    const before = snapshotOwned(root);
    const staging = path.join(root, "updates", "stage-hostile");
    for (const name of hostile()) write(staging, name, "HOSTILE");
    write(staging, "src/app.txt", "app\n");
    write(staging, "package.json", '{"name":"friday"}\n');
    const result = await importer.applyImport({
      root,
      scan: {
        staging,
        contentRoot: staging,
        githubRef: "main",
        layout: "repo",
        files: importer.walk(staging).map((f: { path: string; full: string }) => ({
          ...f,
          dest: f.path,
        })),
      },
      keep: (dest: string) => sourceUpdate.isProtectedLocal(dest),
    });
    expect(result.ok).toBe(true);
    for (const name of hostile()) {
      if (name === "system/update-record.json" || name === "inventory.json") continue;
      expect(exists(root, name), name).toBe(false);
    }
    expect(snapshotOwned(root)).toEqual(before);
  });

  it("npm ci is skipped when node_modules already matches the lockfile, and runs when it does not", async () => {
    const same = newRoot();
    installedLock(same, "1.0.0");
    const zip = zipAt(zipOf("1.0.0", SHA1, { "package-lock.json": lockOf("1.0.0") }));
    const r = await run(same, { source: undefined, zip }, offline);
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.text).toMatch(/KEPT\s+npm packages\s+lockfile unchanged/);
    expect(JSON.parse(read(same, "system/update-record.json")).pendingSetup || []).not.toContain(
      "npm ci",
    );

    const stale = newRoot();
    installedLock(stale, "0.9.0");
    const r2 = await run(stale, { source: undefined, zip }, offline);
    expect(r2.calls).toEqual([["ci"]]);

    const none = newRoot();
    const r3 = await run(none, { source: undefined, zip }, offline);
    expect(r3.calls).toEqual([["ci"]]);
    expect(r3.text).toMatch(/node_modules was missing/);
  });

  it("npm ci is skipped when the lock stamp of setup names the lockfile in the folder, even if the hidden lock record disagrees", async () => {
    const root = newRoot();
    installedLock(root, "0.9.0");
    const zip = zipAt(zipOf("1.0.0", SHA1, { "package-lock.json": lockOf("1.0.0") }));
    // Setup recorded the exact lockfile the archive carries: the packages are current by its own definition.
    const stamp = crypto.createHash("sha256").update(lockOf("1.0.0")).digest("hex");
    write(root, "node_modules/.friday-lock-sha", `${stamp}\n`);
    const r = await run(root, { source: undefined, zip }, offline);
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.text).toMatch(/KEPT\s+npm packages/);
  });

  it("the comparing line accounts for every file: protected and owner-folder files are named, not dropped", async () => {
    const root = newRoot();
    const zip = zipAt(zipOf("1.0.0", SHA1, { ".env": "FROM-ARCHIVE=1" }));
    const r = await run(root, { source: undefined, zip }, offline);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/\d+ new, \d+ to replace, \d+ already the same.*, 1 protected/);
  });

  it("a lockfile you changed locally (setup's newest packages) is kept, saved, and does not trigger npm ci", async () => {
    const root = newRoot();
    installedLock(root, "1.0.0");
    const zip = zipAt(zipOf("1.0.0", SHA1, { "package-lock.json": lockOf("1.0.0") }));
    expect((await run(root, { source: undefined, zip }, offline)).code).toBe(0);
    // setup upgrades the packages: the lockfile and node_modules move together.
    write(root, "package-lock.json", lockOf("1.1.0"));
    installedLock(root, "1.1.0");
    lines = [];
    const r = await run(root, { source: undefined, zip }, offline);
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual([]);
    expect(read(root, "package-lock.json")).toBe(lockOf("1.1.0"));
    const snap = fs
      .readdirSync(path.join(root, "backup"))
      .filter((d) => d.startsWith("update-"))
      .sort()
      .pop() as string;
    expect(exists(root, `backup/${snap}/local-files/package-lock.json`)).toBe(true);
    // The lockfile setup rewrote is named as such, never called an edit of yours.
    const flat = (text: string) => text.replace(/\n\s+/g, " ");
    expect(r.text).not.toMatch(/you edited/);
    expect(flat(r.text)).toMatch(
      /package-lock\.json was refreshed on this PC by setup or the build/,
    );
    expect(flat(r.text)).toMatch(/1 lockfile refreshed on this PC kept/);
    // The baseline is written after a successful run.
    expect(JSON.parse(read(root, "system/update-archive.json")).commit).toBe(SHA1);
  });

  it("the update's own files and its own logs are never reported as live writes or live stores", async () => {
    const root = newRoot();
    write(root, "system/update-record.json", "{}");
    write(root, "logs/old.log", "old");
    write(root, "downloads/keep.bin", "d");
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip },
      {
        ...offline,
        runNpm: () => {
          write(root, "logs/npm.log", "npm wrote this");
          write(root, "downloads/new.bin", "new");
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/live writes/);
    expect(r.text).not.toMatch(/live stores/);
  });

  it("a live store is reported only when a file that was there changed", async () => {
    const root = newRoot();
    write(root, "logs/old.log", "old");
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip },
      {
        ...offline,
        runNpm: () => {
          write(root, "logs/old.log", "rewritten by someone else");
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/live stores/);
  });

  it("a live store row names the file that changed", async () => {
    const root = newRoot();
    write(root, "logs/old.log", "old");
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip },
      {
        ...offline,
        runNpm: () => {
          write(root, "logs/old.log", "rewritten by someone else");
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/live stores/);
    expect(r.text).toMatch(/logs \(logs\/old\.log\)/);
  });

  it("a never-copied area is verified without reading its files, a copied area is still hashed", async () => {
    const root = newRoot();
    const machine = [
      "cache/hf/blob.bin",
      "training/venv/lib/site.py",
      "models/llm/model.gguf",
      "runtime/engine/engine.dll",
      "downloads/part.bin",
      "logs/app.log",
    ];
    for (const rel of machine) write(root, rel, `bytes of ${rel}`);
    write(root, "conversations/chat1.json", '{"m":"hi"}');
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const reads: string[] = [];
    const real = fs.readFileSync;
    const spy = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof file === "string") reads.push(path.resolve(file));
      return (real as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync;
    fs.readFileSync = spy;
    let r: Awaited<ReturnType<typeof run>>;
    try {
      r = await run(root, { source: undefined, zip }, offline);
    } finally {
      fs.readFileSync = real;
    }
    expect(r.code, r.text).toBe(0);
    for (const rel of machine)
      expect(reads, rel).not.toContain(path.resolve(root, ...rel.split("/")));
    expect(reads).toContain(path.resolve(root, "conversations", "chat1.json"));
    expect(r.text).not.toMatch(/live stores/);
  });

  it("removal in a names-tier area and a same-size rewrite with a new time in a stat-tier area are still reported", async () => {
    for (const [what, change] of [
      [
        "removed cache file",
        (root: string) => fs.rmSync(path.join(root, "cache", "hf", "blob.bin")),
      ],
      [
        "same-size rewrite",
        (root: string) => {
          const file = path.join(root, "models", "llm", "model.gguf");
          fs.writeFileSync(file, "BYTES-B");
          const later = new Date(Date.now() + 60_000);
          fs.utimesSync(file, later, later);
        },
      ],
      [
        "removed installation",
        (root: string) => fs.rmSync(path.join(root, "runtime", "engine.dll")),
      ],
    ] as const) {
      const root = newRoot();
      write(root, "cache/hf/blob.bin", "cached");
      write(root, "models/llm/model.gguf", "BYTES-A");
      fs.utimesSync(path.join(root, "models", "llm", "model.gguf"), new Date(1e12), new Date(1e12));
      write(root, "runtime/engine.dll", "engine");
      const zip = zipAt(zipOf("1.0.0", SHA1));
      const r = await run(
        root,
        { source: undefined, zip },
        {
          ...offline,
          runNpm: () => {
            change(root);
            return 0;
          },
        },
      );
      expect(r.code, `${what}: ${r.text}`).toBe(0);
      expect(r.text, what).toMatch(/live stores/);
    }
  });

  it("the readiness record the update rewrites after npm ci is not a live store", async () => {
    const root = newRoot();
    write(root, "runtime/readiness.json", '{"ready":true,"pkg":"old"}');
    write(root, "runtime/other.json", "kept");
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip },
      {
        ...offline,
        runNpm: () => {
          // What setup-readiness.rerecordPackages does after a clean npm ci: a new fingerprint in the same file.
          write(root, "runtime/readiness.json", '{"ready":true,"pkg":"new-fingerprint"}');
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/live stores/);
  });

  it("is the update's own write, so it is no 'live stores' notice", async () => {
    const root = newRoot();
    write(root, "runtime/setup-ledger.json", '{"items":{}}');
    write(root, "runtime/setup-ledger.json.bak", '{"items":{}}');
    write(root, "runtime/other.json", "kept");
    const zip = zipAt(zipOf("1.0.0", SHA1));
    const r = await run(
      root,
      { source: undefined, zip },
      {
        ...offline,
        runNpm: () => {
          write(root, "runtime/setup-ledger.json", '{"items":{"npm-packages":{"by":"update"}}}');
          write(
            root,
            "runtime/setup-ledger.json.bak",
            '{"items":{"npm-packages":{"by":"update"}}}',
          );
          return 0;
        },
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/live stores/);
  });
});

describe("--check on the archive route shows the same npm packages row as the git route", () => {
  const KEYS = [
    "CI",
    "GITHUB_ACTIONS",
    "FRIDAY_OFFLINE",
    "FRIDAY_UPDATE_LATEST",
    "FRIDAY_SETUP_UPDATE",
  ];
  const kept: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const key of KEYS) {
      kept[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of KEYS) {
      if (kept[key] === undefined) delete process.env[key];
      else process.env[key] = kept[key];
    }
  });

  it("a folder without .git says the lockfile would be brought to the newest stable versions, and changes nothing", async () => {
    const root = newRoot();
    write(root, "package-lock.json", "{}\n");
    const before = fs.readdirSync(root).sort();
    const r = await run(root, { check: true });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/npm packages/);
    expect(r.text).toMatch(/would update: package-lock\.json/);
    expect(fs.readdirSync(root).sort()).toEqual(before);
    expect(r.calls).toEqual([]);
  });

  it("the same row for a local zip, and none when the newest-packages step is off", async () => {
    const root = newRoot();
    const zip = path.join(sandbox, `check-${Math.random().toString(36).slice(2)}.zip`);
    fs.writeFileSync(zip, zipOf("1.0.0", SHA1));
    const loud = await run(root, { check: true, source: "local", zip });
    expect(loud.code, loud.text).toBe(0);
    expect(loud.text).toMatch(/would update: package-lock\.json/);
    lines.length = 0;
    process.env["FRIDAY_UPDATE_LATEST"] = "0";
    const quiet = await run(root, { check: true });
    expect(quiet.code, quiet.text).toBe(0);
    expect(quiet.text).not.toMatch(/would update: package-lock\.json/);
  });
});

describe("a running FRIDAY on the archive route", () => {
  type Proc = { pid: number; name: string; where?: string };
  type Row = { state: string; what: string; detail: string };
  const installed: Proc[] = [
    { pid: 41, name: "FRIDAY.exe", where: "App" },
    { pid: 42, name: "python.exe", where: "runtime" },
  ];
  const built: Proc[] = [{ pid: 51, name: "FRIDAY.exe", where: "release" }];
  const fridayRows = (r: { rows?: unknown }) =>
    ((r.rows as Row[]) || []).filter((row) => row.what === "FRIDAY.exe");
  // Console lines wrap to the table width: compare with every run of spaces and line breaks as one space.
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const never = (text: string) => {
    expect(flat(text)).not.toMatch(/run the update again/);
    expect(flat(text)).not.toMatch(/Nothing was stopped/);
  };

  it("a build with the installed copy open and no console goes on, and says so once, honestly", async () => {
    const root = newRoot();
    write(root, "src/app.txt", "old app\n");
    const r = await run(root, { build: true }, { isRunning: () => ({ build: [], installed }) });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(fridayRows(r)).toEqual([
      {
        state: "NOTICE",
        what: "FRIDAY.exe",
        detail: "running (installed copy), kept open; close it before installing",
      },
    ]);
    expect(flat(r.text)).toMatch(
      /FRIDAY keeps running \(FRIDAY\.exe \(pid 41, App\), python\.exe \(pid 42, runtime\)\)/,
    );
    expect(flat(r.text)).toMatch(/installing the new EXE needs FRIDAY closed/);
    never(r.text);
  });

  it("a build with FRIDAY running from release\\ and no console refuses before anything changes", async () => {
    const root = newRoot();
    seedOwned(root);
    write(root, "src/app.txt", "old app\n");
    const before = snapshotOwned(root);
    const r = await run(
      root,
      { build: true },
      { isRunning: () => ({ build: built, installed: [] }) },
    );
    expect(r.code, r.text).toBe(2);
    expect(flat(r.text)).toMatch(
      /FRIDAY is running from release\\ \(FRIDAY\.exe \(pid 51, release\)\)/,
    );
    expect(flat(r.text)).toMatch(/Nothing was changed\./);
    expect(read(root, "src/app.txt")).toBe("old app\n");
    expect(snapshotOwned(root)).toEqual(before);
    expect(r.calls).toEqual([]);
    expect(upd.updateRecord.lockStatus(root).held).toBeFalsy();
  });

  it("from a console, yes closes exactly the FRIDAY processes of this folder and the build goes on", async () => {
    const root = newRoot();
    const stopped: number[][] = [];
    let alive = true;
    const questions: string[] = [];
    const r = await run(
      root,
      { build: true },
      {
        canAsk: () => true,
        ask: async (q: string) => {
          questions.push(q);
          return "";
        },
        isRunning: () => (alive ? { build: built, installed } : { build: [], installed: [] }),
        stopPids: (pids: number[]) => {
          stopped.push(pids);
          alive = false;
        },
        stopPollMs: 1,
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/Close FRIDAY now\? \[Y\/n\]/);
    expect(questions[0]).toMatch(/replaces release\\ and refreshes files it uses/);
    expect(stopped).toEqual([[51, 41, 42]]);
    expect(fridayRows(r)).toEqual([
      {
        state: "DONE",
        what: "FRIDAY.exe",
        detail: "closed for the build; start it again after the build",
      },
    ]);
    expect(flat(r.text)).toMatch(/start it again after the build/);
    never(r.text);
  });

  it("from a console, no keeps the installed copy open and goes on; no with a release\\ copy refuses", async () => {
    const keep = newRoot();
    const stopped: number[][] = [];
    const deps = {
      canAsk: () => true,
      ask: async () => "n",
      stopPids: (pids: number[]) => stopped.push(pids),
    };
    const r = await run(
      keep,
      { build: true },
      { ...deps, isRunning: () => ({ build: [], installed }) },
    );
    expect(r.code, r.text).toBe(0);
    expect(fridayRows(r).map((row) => row.state)).toEqual(["NOTICE"]);
    const refuse = newRoot();
    write(refuse, "src/app.txt", "old app\n");
    const no = await run(
      refuse,
      { build: true },
      { ...deps, isRunning: () => ({ build: built, installed }) },
    );
    expect(no.code, no.text).toBe(2);
    expect(read(refuse, "src/app.txt")).toBe("old app\n");
    expect(stopped).toEqual([]);
  });

  it("a FRIDAY that does not close after yes is not reported as closed", async () => {
    const root = newRoot();
    const r = await run(
      root,
      { build: true },
      {
        canAsk: () => true,
        ask: async () => "y",
        isRunning: () => ({ build: [], installed }),
        stopPids: () => {},
        stopWaitMs: 0,
      },
    );
    expect(r.code, r.text).toBe(0);
    expect(flat(r.text)).toMatch(/FRIDAY did not close \(pid 41, 42 still runs\)/);
    expect(fridayRows(r).map((row) => row.state)).toEqual(["NOTICE"]);
  });

  it("an update without a build says nothing about the installed copy and one line about a release\\ copy", async () => {
    const quiet = await run(
      newRoot(),
      { build: false },
      { isRunning: () => ({ build: [], installed }) },
    );
    expect(quiet.code, quiet.text).toBe(0);
    expect(fridayRows(quiet)).toEqual([]);
    expect(quiet.text).not.toMatch(/FRIDAY keeps running|FRIDAY\.exe/);
    const loud = await run(newRoot(), { build: false }, { isRunning: () => true });
    expect(loud.code, loud.text).toBe(0);
    expect(fridayRows(loud)).toEqual([
      {
        state: "NOTICE",
        what: "FRIDAY.exe",
        detail: "running from release\\; a build needs it closed",
      },
    ]);
    never(loud.text);
  });
});

describe("which FRIDAY runs from this folder (full executable path, Windows rules)", () => {
  const root = path.join(sandbox, "classify", "FRIDAY");
  const table: Record<string, { pid: number; name: string }[]> = {
    [root]: [
      { pid: 7, name: "FRIDAY.exe" },
      { pid: 8, name: "FRIDAY.exe" },
      { pid: 9, name: "python.exe" },
      { pid: 10, name: "node.exe" },
      { pid: 11, name: "cmd.exe" },
    ],
    [path.join(root, "App")]: [{ pid: 7, name: "FRIDAY.exe" }],
    [path.join(root, "release")]: [{ pid: 8, name: "FRIDAY.exe" }],
    [path.join(root, "runtime")]: [
      { pid: 9, name: "python.exe" },
      { pid: 10, name: "node.exe" },
    ],
  };
  const under = (dir: string) => table[dir] || [];

  it("sorts build-output and installed copies, and never lists the console's own node or shell", () => {
    expect(upd.runningFriday(root, { platform: "win32", processesUnder: under })).toEqual({
      build: [{ pid: 8, name: "FRIDAY.exe", where: "release" }],
      installed: [
        { pid: 7, name: "FRIDAY.exe", where: "App" },
        { pid: 9, name: "python.exe", where: "runtime" },
      ],
    });
  });

  it("a FRIDAY.exe outside this folder is not listed, and nothing is read off Windows", () => {
    const outside = path.join(sandbox, "classify", "other");
    let reads = 0;
    const counted = (dir: string) => {
      reads += 1;
      return under(dir);
    };
    expect(upd.runningFriday(outside, { platform: "win32", processesUnder: counted })).toEqual({
      build: [],
      installed: [],
    });
    expect(reads).toBe(1);
    expect(upd.runningFriday(root, { platform: "linux", processesUnder: counted })).toEqual({
      build: [],
      installed: [],
    });
    expect(reads).toBe(1);
  });

  it("an older true/false probe still reads: true is the app's own build-output copy", () => {
    expect(upd.runningShape(false)).toEqual({ build: [], installed: [] });
    expect(upd.runningShape(true).build).toHaveLength(1);
    expect(upd.runningShape(true).build[0].pid).toBe(0);
  });
});

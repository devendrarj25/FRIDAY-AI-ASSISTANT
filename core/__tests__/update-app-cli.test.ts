/**
 * npm run update:app (scripts/update-app.cjs): the installed FRIDAY (Setup) and the Portable EXE are updated from a
 * console through the engine of the app. A fake GitHub answers through a stubbed fetch, a fake downloader writes the
 * installer, a fake launcher records what would start. Nothing here needs Windows, a shell script or a git test knob.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, "../..");
const app = require_(path.join(repoRoot, "scripts/update-app.cjs"));
const record = require_(path.join(repoRoot, "electron/update-record.cjs"));
const safety = require_(path.join(repoRoot, "electron/update-safety.cjs"));
// Loaded now, before any stub: the network layer notes the real fetch when it loads and honours a stub put in later.
require_(path.join(repoRoot, "electron/github-sync.cjs"));

const TOKEN = "ghp_private_token_0123456789";
// Built from parts so the secret scan does not read a decoy as a real key.
const ENV_DECOY = ["ghp", "from", "the", "environment", "0123456789"].join("_");
const BODY = Buffer.alloc(2 * 1024 * 1024 + 17, 9);
const SHA = crypto.createHash("sha256").update(BODY).digest("hex");

let root = "";
let lines: string[] = [];
let spawned: Array<{ command: string; args: string[]; options: unknown }> = [];
let downloads: Array<{ url: string; token: string }> = [];
let seen: Array<{ url: string; auth: string }> = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-app-"));
  lines = [];
  spawned = [];
  downloads = [];
  seen = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

const write = (rel: string, data: string | Buffer = "x") => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
};
const installed = (version = "1.2.5.7") => {
  write("App/FRIDAY.exe", "program");
  write(
    "config/friday-version.json",
    JSON.stringify({
      major: 1,
      minor: 2,
      patch: 5,
      fourPart: true,
      revision: Number(version.split(".")[3]),
    }),
  );
  write("conversations/chat.json", "my private chat");
  write("memory/notes.db", "my memory");
};

type Asset = { name: string; digest?: string | null };
function stubGitHub({
  tag = "v1.2.5.8",
  assets = [{ name: "FRIDAY-Setup-1.2.5.8.exe", digest: `sha256:${SHA}` }] as Asset[],
  private_ = false,
  prerelease = false,
} = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { headers?: Record<string, string> } = {}) => {
      const headers = init.headers || {};
      const auth = String(headers["authorization"] || headers["Authorization"] || "");
      seen.push({ url: String(url), auth });
      if (private_ && !auth)
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      if (/\/releases\?per_page|\/releases\/tags\//.test(url)) {
        const release = {
          tag_name: tag,
          name: tag,
          draft: false,
          prerelease,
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
        return new Response(JSON.stringify(/\/tags\//.test(url) ? release : [release]), {
          status: 200,
        });
      }
      if (/\/repos\/o\/r$/.test(url))
        return new Response(JSON.stringify({ full_name: "o/r" }), { status: 200 });
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }),
  );
}

const fakeDownloader =
  (body = BODY) =>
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
    if (bad) return { ok: false, error: bad };
    return { ok: true, file: o.dest, bytes: body.length };
  };

const fakeSpawn = (command: string, args: string[], options: unknown) => {
  spawned.push({ command, args, options });
  const child = new EventEmitter() as EventEmitter & { pid: number; unref: () => void };
  child.pid = process.pid; // alive, so the lock handed to the launcher reads as held
  child.unref = () => {};
  setImmediate(() => child.emit("spawn"));
  return child;
};

const run = (argv: string[], extra: Record<string, unknown> = {}) =>
  app.updateApp(["--root", root, "--repo", "o/r", ...argv], {
    out: (l: string) => lines.push(l),
    platform: "win32",
    signatureRun: async () => JSON.stringify({ Status: "NotSigned", Signer: "", Thumbprint: "" }),
    spawn: fakeSpawn,
    downloader: fakeDownloader(),
    canAsk: false,
    freeSpace: () => 50 * 1024 ** 3,
    ...extra,
  });
const said = () => lines.join("\n");

describe("what kind of FRIDAY is in the folder", () => {
  it("tells an installed App, a Portable EXE, a source folder and nothing apart", () => {
    expect(
      app.installKind({ root: "/r", exists: (f: string) => f.endsWith("FRIDAY.exe") }).kind,
    ).toBe("app");
    expect(
      app.installKind({
        root: "/r",
        exists: () => false,
        readdir: () => ["FRIDAY-Portable-1.2.5.7.exe", "a.txt"],
      }),
    ).toMatchObject({ kind: "portable" });
    expect(
      app.installKind({
        root: "/r",
        exists: (f: string) => /package\.json$|main\.cjs$/.test(f),
        readdir: () => [],
      }).kind,
    ).toBe("source");
    expect(app.installKind({ root: "/r", exists: () => false, readdir: () => [] }).kind).toBe(
      "none",
    );
    expect(app.versionFromName("D:\\x\\FRIDAY-Portable-1.2.5.7.exe")).toBe("1.2.5.7");
  });

  it("refuses an unknown option, and a source folder is sent to update:root", async () => {
    expect(app.parseArgs(["--nope"]).error).toMatch(/Unknown option/);
    expect(app.parseArgs(["--channel", "beta"]).error).toMatch(/stable or test/);
    expect(app.parseArgs(["--repo", "x"]).error).toMatch(/owner\/name/);
    write("package.json", "{}");
    write("electron/main.cjs", "");
    const result = await run([]);
    expect(result.code).toBe(app.EXIT.REFUSED);
    expect(said().replace(/\s+/g, " ")).toContain("npm run update:root");
  });
});

describe("a public repository", () => {
  it("--check only looks: nothing is downloaded, backed up or launched", async () => {
    installed();
    stubGitHub();
    const result = await run(["--check"]);
    expect(result).toMatchObject({ code: 0, available: true, version: "1.2.5.8" });
    expect(downloads).toEqual([]);
    expect(spawned).toEqual([]);
    expect(fs.existsSync(path.join(root, "backup"))).toBe(false);
    expect(seen.every((s) => s.auth === "")).toBe(true);
  });

  it("says up to date when the newest release is the installed one", async () => {
    installed("1.2.5.8");
    stubGitHub();
    const result = await run([]);
    expect(result).toMatchObject({ code: 0, upToDate: true });
    expect(downloads).toEqual([]);
  });

  it("downloads, checks, backs up the data and hands over to Setup through the batch launcher", async () => {
    installed();
    stubGitHub();
    const result = await run([]);
    expect(result.code).toBe(0);
    for (let n = 1; n <= 8; n += 1) expect(said()).toContain(`update ${n}/8`);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe("cmd.exe");
    expect(spawned[0]!.args).toEqual(["/d", "/c", ".\\run-update.cmd"]);
    const batch = fs.readFileSync(path.join(root, "updates", "run-update.cmd"), "utf8");
    expect(batch).toContain("/S --updated --force-run");
    expect(batch).toContain("last-setup-exit.txt");
    expect(batch).toContain("FRIDAY-Setup-1.2.5.8.exe");
    // The pending record the next start judges, the shared record, and the lock kept for the launcher.
    expect(safety.pendingUpdate(root)).toMatchObject({ state: "installing", version: "1.2.5.8" });
    expect(record.readRecord(root)).toMatchObject({
      updatedBy: "cmd",
      pendingVersion: "1.2.5.8",
      version: "",
    });
    expect(record.lockStatus(root)).toMatchObject({ held: true, handoff: true });
    // The data is copied, never moved, and the program file is left to Setup.
    expect(fs.readFileSync(path.join(root, "conversations/chat.json"), "utf8")).toBe(
      "my private chat",
    );
    expect(fs.readFileSync(path.join(root, "memory/notes.db"), "utf8")).toBe("my memory");
    const backups = fs.readdirSync(path.join(root, "backup", "releases"));
    expect(backups).toHaveLength(1);
    expect(
      fs.readFileSync(
        path.join(root, "backup", "releases", backups[0]!, "conversations/chat.json"),
        "utf8",
      ),
    ).toBe("my private chat");
    expect(fs.readFileSync(path.join(root, "App/FRIDAY.exe"), "utf8")).toBe("program");
  });

  it("a release with only a Portable file is never run as Setup by an installed FRIDAY", async () => {
    installed();
    stubGitHub({ assets: [{ name: "FRIDAY-Portable-1.2.5.8.exe", digest: `sha256:${SHA}` }] });
    const result = await run([]);
    expect(result.code).toBe(app.EXIT.REFUSED);
    expect(said().replace(/\s+/g, " ")).toContain("publishes no Setup installer");
    expect(downloads).toEqual([]);
    expect(spawned).toEqual([]);
  });

  it("a wrong checksum stops before anything is backed up or launched", async () => {
    installed();
    stubGitHub();
    const result = await run([], { downloader: fakeDownloader(Buffer.alloc(BODY.length, 1)) });
    expect(result.code).toBe(app.EXIT.FAILED);
    expect(said()).toMatch(/Checksum mismatch/);
    expect(spawned).toEqual([]);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(fs.existsSync(path.join(root, "backup", "releases"))).toBe(false);
    expect(record.lockStatus(root).held).toBe(false);
  });

  it("a release with no checksum needs --allow-unverified and a yes", async () => {
    installed();
    stubGitHub({ assets: [{ name: "FRIDAY-Setup-1.2.5.8.exe", digest: null }] });
    expect((await run([])).code).toBe(app.EXIT.REFUSED);
    expect(spawned).toEqual([]);
    const declined = await run(["--allow-unverified"], { askYes: async () => false });
    expect(declined.code).toBe(app.EXIT.CANCELLED);
    expect(spawned).toEqual([]);
    const accepted = await run(["--allow-unverified", "--yes"]);
    expect(accepted.code).toBe(0);
    expect(spawned).toHaveLength(1);
  });

  it("an older release needs --allow-downgrade and a yes", async () => {
    installed("1.2.5.9");
    stubGitHub();
    expect((await run(["--version", "v1.2.5.8"])).code).toBe(app.EXIT.REFUSED);
    expect(
      (await run(["--version", "v1.2.5.8", "--allow-downgrade"], { askYes: async () => false }))
        .code,
    ).toBe(app.EXIT.CANCELLED);
    expect(spawned).toEqual([]);
  });

  it("a second update is refused while another holds the folder", async () => {
    installed();
    stubGitHub();
    const held = record.acquireUpdateLock(root, "in-app");
    try {
      const result = await run([]);
      expect(result.code).toBe(app.EXIT.BUSY);
      expect(downloads).toEqual([]);
    } finally {
      held.release();
    }
  });

  it("a launcher that cannot start leaves FRIDAY untouched and the record cleared", async () => {
    installed();
    stubGitHub();
    const failing = () => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = () => {};
      setImmediate(() => child.emit("error", new Error("blocked")));
      return child;
    };
    const result = await run([], { spawn: failing });
    expect(result.code).toBe(app.EXIT.FAILED);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(record.lockStatus(root).held).toBe(false);
    expect(fs.readFileSync(path.join(root, "conversations/chat.json"), "utf8")).toBe(
      "my private chat",
    );
  });
});

describe("a private repository", () => {
  it("without a console it says so and never invents a token from the environment", async () => {
    installed();
    stubGitHub({ private_: true });
    vi.stubEnv("GITHUB_TOKEN", ENV_DECOY);
    vi.stubEnv("GH_TOKEN", "ghp_from_gh_login_000000");
    const result = await run([]);
    vi.unstubAllEnvs();
    expect(result.code).toBe(app.EXIT.FAILED);
    expect(said().replace(/\s+/g, " ")).toContain("may be private");
    expect(seen.every((s) => s.auth === "")).toBe(true);
    expect(downloads).toEqual([]);
  });

  it("asks for a hidden token, keeps it in memory, and sends it only to api.github.com", async () => {
    installed();
    stubGitHub({ private_: true });
    const asked: string[] = [];
    const result = await run([], {
      canAsk: true,
      askHidden: async (q: string) => (asked.push(q), TOKEN),
      askYes: async () => true,
    });
    expect(result.code).toBe(0);
    expect(asked).toHaveLength(1);
    // Every request that carried the token went to api.github.com.
    const withToken = seen.filter((s) => s.auth.includes(TOKEN));
    expect(withToken.length).toBeGreaterThan(0);
    expect(withToken.every((s) => new URL(s.url).hostname === "api.github.com")).toBe(true);
    // The download got it for the API asset URL (the downloader drops it after a redirect to another host).
    expect(downloads.some((d) => d.token === TOKEN)).toBe(true);
    // Never printed, never written under the folder, never in a URL.
    expect(said()).not.toContain(TOKEN);
    expect(seen.some((s) => s.url.includes(TOKEN))).toBe(false);
    const walk = (dir: string): string[] =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((e) =>
          e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
        );
    for (const file of walk(root)) {
      if (fs.statSync(file).size > 1024 * 1024) continue;
      expect(fs.readFileSync(file, "utf8").includes(TOKEN), file).toBe(false);
    }
  });

  it("Enter at the token question stops with nothing changed", async () => {
    installed();
    stubGitHub({ private_: true });
    const result = await run([], { canAsk: true, askHidden: async () => "" });
    expect(result.code).toBe(app.EXIT.CANCELLED);
    expect(spawned).toEqual([]);
  });
});

describe("the Portable EXE", () => {
  it("takes the Portable file, copies it beside the old one, records it as pending and starts it", async () => {
    const old = write("FRIDAY-Portable-1.2.5.7.exe", "old portable");
    write(
      "config/friday-version.json",
      JSON.stringify({ major: 1, minor: 2, patch: 5, fourPart: true, revision: 7 }),
    );
    write("conversations/chat.json", "my private chat");
    stubGitHub({
      assets: [
        { name: "FRIDAY-Setup-1.2.5.8.exe", digest: `sha256:${"a".repeat(64)}` },
        { name: "FRIDAY-Portable-1.2.5.8.exe", digest: `sha256:${SHA}` },
      ],
    });
    const result = await run(["--portable", old]);
    expect(result.code).toBe(0);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command.endsWith("FRIDAY-Portable-1.2.5.8.exe")).toBe(true);
    expect(spawned[0]!.args).toEqual(["--friday-restart=1"]);
    expect(fs.readFileSync(old, "utf8")).toBe("old portable");
    expect(fs.readFileSync(path.join(root, "FRIDAY-Portable-1.2.5.8.exe")).length).toBe(
      BODY.length,
    );
    expect(fs.readFileSync(path.join(root, "conversations/chat.json"), "utf8")).toBe(
      "my private chat",
    );
    expect(downloads[0]!.url).toContain("Portable");
  });
});

describe("a Setup that was cut off", () => {
  const cutOff = () => {
    write("backup/App.previous/FRIDAY.exe", "the previous program");
    write("backup/App.previous/resources/a.bin", "1234");
    write("conversations/chat.json", "my private chat");
  };

  it("puts the previous program back and touches no data", () => {
    cutOff();
    const result = app.repairProgram({ root });
    expect(result.state).toBe("restored");
    expect(fs.readFileSync(path.join(root, "App/FRIDAY.exe"), "utf8")).toBe("the previous program");
    expect(fs.existsSync(path.join(root, "backup/App.previous"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "conversations/chat.json"), "utf8")).toBe(
      "my private chat",
    );
  });

  it("puts it back over a half-written program folder", () => {
    cutOff();
    write("App/FRIDAY.exe", "half");
    expect(app.repairProgram({ root }).state).toBe("restored");
    expect(fs.readFileSync(path.join(root, "App/FRIDAY.exe"), "utf8")).toBe("the previous program");
  });

  it("leaves a whole program alone, and waits while a Setup or update is running", () => {
    cutOff();
    write("App/FRIDAY.exe", "the previous program");
    write("App/resources/a.bin", "1234");
    expect(app.repairProgram({ root }).state).toBe("whole");
    expect(app.repairProgram({ root, isBusy: () => true }).state).toBe("busy");
    fs.rmSync(path.join(root, "App"), { recursive: true });
    write("backup/App.previous.extracted", "");
    write("App/FRIDAY.exe", "new");
    expect(app.repairProgram({ root }).state).toBe("whole");
    expect(fs.readFileSync(path.join(root, "App/FRIDAY.exe"), "utf8")).toBe("new");
  });

  it("--repair runs without the network", async () => {
    cutOff();
    vi.stubGlobal("fetch", () => {
      throw new Error("no network for a repair");
    });
    const result = await run(["--repair"]);
    expect(result).toMatchObject({ code: 0, repair: "restored" });
  });
});

describe("the console words and the wrapper", () => {
  it("the script prints none of the banned console words, and the old stub lie is gone", () => {
    const code = fs
      .readFileSync(path.join(repoRoot, "scripts/update-app.cjs"), "utf8")
      .split("\n")
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join("\n");
    expect(code).not.toMatch(/\b(skipped|optional|offered)\b/i);
    expect(fs.readFileSync(path.join(repoRoot, "updater/cli.mjs"), "utf8")).not.toContain(
      "is wired to",
    );
  });

  it("is a package script, with a check twin", () => {
    const scripts = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["update:app"]).toBe("node scripts/update-app.cjs");
    expect(scripts["update:app:check"]).toBe("node scripts/update-app.cjs --check");
  });
});

/**
 * FRIDAY · `npm run update:root:build`: the hand-off from the update to the build, the async npm probes and the spinner thread.
 *
 * The owner's Windows log ended at "Starting the build (npm run build:win)." and stayed silent for minutes: the build's output
 * was captured for a listener nobody read, and the update's step 2 was never closed with its DONE row. The probes below pin the
 * fix: from CMD the build inherits the console, the open step is closed first, and the app's panel / --json-events still get
 * the captured lines. The npm lookups no longer block the event loop, and the spinner thread draws while the main thread is busy.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));
const winSpawn = require_(path.resolve(process.cwd(), "scripts/win-spawn.cjs"));
const newest = require_(path.resolve(process.cwd(), "scripts/npm-newest.cjs"));
const thread = require_(path.resolve(process.cwd(), "scripts/spinner-thread.cjs"));
const live = require_(path.resolve(process.cwd(), "scripts/live-console.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-build-handoff-"));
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
const write = (root: string, rel: string, text: string) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** origin + a clone that is already on the newest commit (the "Already up to date" road). */
function currentWorld() {
  const base = fs.mkdtempSync(path.join(sandbox, "w-"));
  const origin = path.join(base, "origin.git");
  git(base, "init", "--bare", "-b", "main", origin);
  const seed = path.join(base, "seed");
  git(base, "clone", origin, seed);
  git(seed, "checkout", "-b", "main");
  write(seed, "package.json", '{"name":"x","version":"1.0.0"}\n');
  write(
    seed,
    "config/friday-version.json",
    '{"major":1,"minor":2,"patch":5,"revision":8,"fourPart":true}\n',
  );
  write(
    seed,
    ".gitignore",
    "node_modules\nbackup/**\n/system/update-record.json*\n/system/update.lock*\n",
  );
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "chore: seed");
  git(seed, "push", "origin", "main");
  const root = path.join(base, "FRIDAY");
  git(base, "clone", origin, root);
  return { root, origin };
}

type Extra = { inherit?: boolean; isCancelled?: unknown };

describe("the build that follows an update", () => {
  it("runs in the console of CMD, and keeps its captured lines for the app's panel and --json-events", () => {
    expect(upd.buildInCmd({})).toBe(true);
    expect(upd.buildInCmd({ build: true })).toBe(true);
    expect(upd.buildInCmd({ onEvent: () => {} })).toBe(false);
    expect(upd.buildInCmd({ fromApp: true })).toBe(false);
    expect(upd.buildInCmd({ jsonEvents: true })).toBe(false);
  });

  it("runNpm with inherit hands the output to the console; without it a listener captures the lines", async () => {
    const lines: string[] = [];
    const captured = await upd.runNpm(["--version"], sandbox, (l: string) => lines.push(l), {});
    expect(captured).toBe(0);
    expect(lines.join("\n")).toMatch(/\d+\.\d+\.\d+/);
    const seen: string[] = [];
    const shown = await upd.runNpm(["--version"], sandbox, (l: string) => seen.push(l), {
      inherit: true,
    });
    expect(shown).toBe(0);
    expect(seen).toEqual([]);
  });

  it("the Git route closes the open step, then builds with the console inherited (CMD) or captured (app)", async () => {
    for (const [extra, inherit] of [
      [{}, true],
      [{ onEvent: () => {} }, false],
    ] as const) {
      const { root, origin } = currentWorld();
      const calls: Array<{ args: string[]; extra: Extra }> = [];
      let closed = 0;
      const ui = {
        write: () => {},
        done: () => {
          closed += 1;
        },
        quiet: (fn: () => unknown) => fn(),
        step: () => {},
        endStep: () => {},
        suspend: () => {},
        resume: () => {},
        table: (t: string) => t,
        message: () => {},
      };
      const r = await upd.updateRoot(
        { root, remote: origin, build: true, ...extra },
        {
          out: () => {},
          ui,
          isRunning: () => false,
          width: () => 79,
          sleep: async () => {},
          runNpm: async (args: string[], _cwd: string, _on: unknown, more: Extra) => {
            calls.push({ args, extra: more });
            return 0;
          },
        },
      );
      expect(r.code).toBe(0);
      const build = calls.find((c) => c.args[0] === "run");
      expect(build?.args).toEqual(["run", "build:win"]);
      expect(Boolean(build?.extra.inherit)).toBe(inherit);
      expect(closed).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("npm lookups of the update do not block the event loop", () => {
  it("spawnAsync resolves status and output, and reports a timeout without throwing", async () => {
    const ok = await winSpawn.spawnAsync(process.execPath, ["-e", "console.log('hi')"], {});
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe("hi");
    const slow = await winSpawn.spawnAsync(process.execPath, ["-e", "setTimeout(()=>{},5000)"], {
      timeout: 150,
    });
    expect(slow.status).toBeNull();
    const missing = await winSpawn.spawnAsync("friday-no-such-program", [], {});
    expect(missing.status).not.toBe(0);
  });

  it("refreshLock awaits an injected run, a sync one or an async one", async () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { name: "x", devDependencies: { left: "^1.0.0" } },
        "node_modules/left": { version: "1.0.0" },
      },
    };
    for (const wrap of [(v: unknown) => v, (v: unknown) => Promise.resolve(v)]) {
      const root = fs.mkdtempSync(path.join(sandbox, "lock-"));
      write(root, "package.json", '{"name":"x","devDependencies":{"left":"^1.0.0"}}\n');
      write(root, "package-lock.json", JSON.stringify(lock));
      const calls: string[][] = [];
      const r = await newest.refreshLock(root, {
        env: {},
        log: () => {},
        readOnly: false,
        ledger: { readLedger: () => ({ items: {} }), setItem: () => true },
        fetchJson: async () => ({
          versions: { "1.0.0": {}, "1.1.0": {} },
          "dist-tags": { latest: "1.1.0" },
        }),
        run: (_c: string, args: string[]) => (calls.push(args), wrap({ status: 0 })),
        configuredRegistry: "",
      });
      expect(r.action).toBe("update");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.slice(0, 3)).toEqual(["update", "--package-lock-only", "--no-audit"]);
    }
  });
});

describe("the spinner thread", () => {
  it("is offered only on the process's own colour console", () => {
    expect(thread.available({ isTTY: true }, {})).toBe(false);
    expect(thread.available(process.stdout, { FRIDAY_SPINNER_THREAD: "0" })).toBe(false);
    expect(thread.available(undefined, {})).toBe(false);
  });

  it("draws frames to the console handle while the main thread is blocked, and never after stop", async () => {
    const file = path.join(sandbox, "console.txt");
    const fd = fs.openSync(file, "w");
    const fake = { isTTY: true, columns: 80, write: (text: string) => fs.writeSync(fd, text) };
    const Line = thread.guardedLine(live.LiveLine, { fd, staleMs: 120 });
    const line = new Line({ stream: fake, env: { FRIDAY_COLUMNS: "80", NO_COLOR: "1" } });
    line.start("Hashing the tree");
    // Let the worker start, then hold this thread the way a synchronous hash or copy does.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const mark = fs.statSync(file).size;
    const until = Date.now() + 1200;
    while (Date.now() < until) {
      /* blocked */
    }
    const frames = fs.readFileSync(file, "utf8").slice(mark).split("\r\x1b[K").filter(Boolean);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    const plain = (f: string) => f.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
    expect(frames.every((f) => plain(f).includes("Hashing"))).toBe(true);
    line.stop("");
    const after = fs.statSync(file).size;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fs.statSync(file).size).toBe(after);
    line.closeThread();
    fs.closeSync(fd);
  });
});

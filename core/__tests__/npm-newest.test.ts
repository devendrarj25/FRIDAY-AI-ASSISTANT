/**
 * The npm packages the build uses (electron, electron-builder, vite, ...) follow the newest stable release inside the
 * ranges of package.json: package-lock.json is brought up to it before `npm ci`, once per run, silently when current.
 * No network and no npm: the registry and the npm command are injected.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mod = require("../../scripts/npm-newest.cjs");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(locked: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "friday-npmnewest-"));
  made.push(root);
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      devDependencies: {
        electron: "^45.6.1",
        "electron-builder": "^26.18.1",
        typescript: "npm:@typescript/typescript6@^6.0.2",
      },
    }),
  );
  const packages: Record<string, { version: string }> = {};
  for (const [name, version] of Object.entries(locked))
    packages[`node_modules/${name}`] = { version };
  writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ packages }));
  return root;
}

const packument = (...versions: string[]) => ({
  versions: Object.fromEntries(versions.map((v) => [v, {}])),
});

function memoryLedger() {
  const items: Record<string, Record<string, unknown>> = {};
  return {
    items,
    readLedger: () => ({ items }),
    setItem: (id: string, patch: Record<string, unknown>) => {
      items[id] = { ...items[id], ...patch };
      return true;
    },
  };
}

const registry = (requests: string[]) => async (url: string) => {
  requests.push(url);
  if (url.endsWith("/electron"))
    return packument("45.6.1", "45.7.0", "46.0.0", "46.0.0-alpha.1", "45.8.0");
  if (url.endsWith("/electron-builder")) return packument("26.18.0", "26.18.1", "27.0.0-alpha.1");
  throw new Error("unexpected package");
};

describe("range and version compare", () => {
  it("compares numbers, not text, and keeps to the declared range", () => {
    expect(mod.compare("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(mod.satisfies("45.9.0", "^45.6.1")).toBe(true);
    expect(mod.satisfies("46.0.0", "^45.6.1")).toBe(false);
    expect(mod.satisfies("0.3.0", "^0.2.3")).toBe(false);
    expect(mod.satisfies("2.0.0", "||")).toBeNull();
    expect(
      mod.newestInRange(
        packument("45.6.1", "45.10.0", "45.9.0", "46.0.0", "45.11.0-rc.1"),
        "^45.6.1",
      ),
    ).toBe("45.10.0");
  });

  it("never picks a deprecated release and leaves aliases to the lockfile", () => {
    const doc = { versions: { "1.0.0": {}, "1.1.0": { deprecated: "broken" } } };
    expect(mod.newestInRange(doc, "^1.0.0")).toBe("1.0.0");
    expect(
      Object.keys(
        mod.directDependencies({
          devDependencies: { a: "^1.0.0", b: "npm:x@^1.0.0", c: "file:../c" },
        }),
      ),
    ).toEqual(["a"]);
  });
});

describe("refreshing package-lock.json", () => {
  it("updates only what is behind, names it once, and records it", async () => {
    const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    mkdirSync(path.join(root, ".git"));
    const ledger = memoryLedger();
    const lines: string[] = [];
    const calls: string[][] = [];
    const out = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "setup-20261206000000-1" },
      fetchJson: registry([]),
      ledger,
      log: (l: string) => lines.push(l),
      run: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      },
    });
    expect(out.action).toBe("update");
    expect(out.behind).toEqual([
      { name: "electron", from: "45.6.1", to: "45.8.0" },
      { name: "electron-builder", from: "26.18.0", to: "26.18.1" },
    ]);
    expect(calls).toEqual([
      ["update", "--package-lock-only", "--no-audit", "--no-fund", "electron", "electron-builder"],
    ]);
    expect(lines).toHaveLength(1);
    // The line says how to keep the changed lockfile and how to undo it.
    expect(lines[0]).toMatch(/update:root saves a copy in its snapshot/);
    expect(lines[0]).toMatch(/git checkout -- package-lock\.json/);
    expect(lines[0]).toMatch(/git checkout -- package-lock\.json/);
    expect(lines[0]).toMatch(/npm run update:root/);
    expect(ledger.items[mod.LEDGER_ID]).toMatchObject({
      state: "verified",
      action: "update",
      runId: "setup-20261206000000-1",
    });
  });

  it("does nothing and says nothing when the lockfile already holds the newest", async () => {
    const root = project({ electron: "45.8.0", "electron-builder": "26.18.1" });
    const lines: string[] = [];
    const out = await mod.refreshLock(root, {
      env: {},
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: (l: string) => lines.push(l),
      run: () => {
        throw new Error("npm must not run");
      },
    });
    expect(out).toMatchObject({ action: "reuse", behind: [] });
    expect(lines).toEqual([]);
  });

  it("asks the registry once per run: a later stage reads the record", async () => {
    const root = project({ electron: "45.8.0", "electron-builder": "26.18.1" });
    const ledger = memoryLedger();
    const requests: string[] = [];
    const env = { FRIDAY_RUN_ID: "build-20261206000000-2" };
    const deps = {
      env,
      fetchJson: registry(requests),
      ledger,
      log: () => {},
      run: () => ({ status: 0 }),
    };
    await mod.refreshLock(root, deps);
    const asked = requests.length;
    expect(asked).toBe(2);
    const second = await mod.refreshLock(root, deps);
    expect(second).toMatchObject({ action: "reuse", cached: true });
    expect(requests).toHaveLength(asked);
  });

  it("keeps the lockfile and says so once when the registry cannot be read or the update fails", async () => {
    const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    const lines: string[] = [];
    const down = await mod.refreshLock(root, {
      env: {},
      fetchJson: async () => {
        throw new Error("offline");
      },
      ledger: memoryLedger(),
      log: (l: string) => lines.push(l),
    });
    expect(down.action).toBe("unchecked");
    expect(lines).toHaveLength(1);
    const bad = await mod.refreshLock(root, {
      env: {},
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: (l: string) => lines.push(l),
      run: () => ({ status: 1 }),
    });
    expect(bad.action).toBe("failed");
    expect(lines).toHaveLength(3);
  });

  it("leaves a hosted or offline run on the committed lockfile", async () => {
    const root = project({ electron: "45.6.1" });
    const deps = {
      fetchJson: async () => {
        throw new Error("must not ask");
      },
      ledger: memoryLedger(),
    };
    expect((await mod.refreshLock(root, { ...deps, env: { GITHUB_ACTIONS: "true" } })).action).toBe(
      "skipped",
    );
    expect((await mod.refreshLock(root, { ...deps, env: { FRIDAY_OFFLINE: "1" } })).action).toBe(
      "skipped",
    );
  });
});

describe("registry roads, partial answers and the read-only build", () => {
  const noWait = async () => undefined;

  it("falls back to the configured registry and then the mirror, two tries each", async () => {
    const root = project({ electron: "45.8.0", "electron-builder": "26.18.1" });
    const urls: string[] = [];
    const out = await mod.refreshLock(root, {
      env: {},
      configuredRegistry: "https://registry.example.test/",
      sleep: noWait,
      fetchJson: async (url: string) => {
        urls.push(url);
        if (!url.includes("registry.npmmirror.com"))
          throw new Error("the npm registry answered 503");
        return url.endsWith("/electron") ? packument("45.8.0") : packument("26.18.1");
      },
      ledger: memoryLedger(),
      log: () => {},
    });
    expect(out.action).toBe("reuse");
    const electron = urls.filter((u) => u.endsWith("/electron"));
    expect(electron).toEqual([
      "https://registry.npmjs.org/electron",
      "https://registry.npmjs.org/electron",
      "https://registry.example.test/electron",
      "https://registry.example.test/electron",
      "https://registry.npmmirror.com/electron",
    ]);
  });

  it("goes on with the packages that answered and only says not re-checked when fewer than half did", async () => {
    const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    const lines: string[] = [];
    const calls: string[][] = [];
    const half = await mod.refreshLock(root, {
      env: {},
      sleep: noWait,
      fetchJson: async (url: string) => {
        if (url.endsWith("/electron-builder")) throw new Error("socket hang up");
        return packument("45.8.0");
      },
      ledger: memoryLedger(),
      log: (l: string) => lines.push(l),
      run: (_c: string, args: string[]) => (calls.push(args), { status: 0 }),
    });
    expect(half.action).toBe("update");
    expect(half.behind).toEqual([{ name: "electron", from: "45.6.1", to: "45.8.0" }]);
    expect(calls).toHaveLength(1);

    const none: string[] = [];
    const ledger = memoryLedger();
    const down = await mod.refreshLock(root, {
      env: {},
      sleep: noWait,
      fetchJson: async () => {
        throw new Error("self-signed certificate");
      },
      ledger,
      log: (l: string) => none.push(l),
    });
    expect(down.action).toBe("unchecked");
    expect(none.join(" ")).toContain("self-signed certificate");
    expect(ledger.items[mod.LEDGER_ID]?.["reason"]).toContain("self-signed certificate");
  });

  it("the build (FRIDAY_LOCK_READONLY or FRIDAY_RUN_BY=build) reports the lag and never runs npm or records a verdict", async () => {
    for (const env of [{ FRIDAY_LOCK_READONLY: "1" }, { FRIDAY_RUN_BY: "build" }]) {
      const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
      const lines: string[] = [];
      const ledger = memoryLedger();
      const out = await mod.refreshLock(root, {
        env,
        fetchJson: registry([]),
        ledger,
        log: (l: string) => lines.push(l),
        run: () => {
          throw new Error("npm must not run in the build");
        },
      });
      expect(out).toMatchObject({ action: "behind", readOnly: true });
      expect(out.behind).toHaveLength(2);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/behind the newest.*npm run setup updates it/);
      // Nothing is recorded: a later setup still asks and writes the lockfile.
      expect(ledger.items[mod.LEDGER_ID]).toBeUndefined();
    }
  });

  it("FRIDAY_RUN_BY=update writes the lock, names what moved and records by:update", async () => {
    const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    const ledger = memoryLedger();
    const lines: string[] = [];
    const calls: string[][] = [];
    const out = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_BY: "update", FRIDAY_RUN_ID: "update-20261214000000-1" },
      fetchJson: registry([]),
      ledger,
      log: (l: string) => lines.push(l),
      run: (_c: string, args: string[]) => (calls.push(args), { status: 0 }),
    });
    expect(out).toMatchObject({ action: "update" });
    expect(out.moved).toBe("electron 45.6.1->45.8.0, electron-builder 26.18.0->26.18.1");
    expect(calls).toHaveLength(1);
    expect(ledger.items[mod.LEDGER_ID]).toMatchObject({
      state: "verified",
      action: "update",
      by: "update",
      moved: "electron 45.6.1->45.8.0, electron-builder 26.18.0->26.18.1",
    });
  });

  it("setup records by:setup, and moved lists at most the first six names", async () => {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const root = mkdtempSync(path.join(tmpdir(), "friday-npmnewest-"));
    made.push(root);
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ devDependencies: Object.fromEntries(names.map((n) => [n, "^1.0.0"])) }),
    );
    writeFileSync(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        packages: Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: "1.0.0" }])),
      }),
    );
    const ledger = memoryLedger();
    const out = await mod.refreshLock(root, {
      env: {},
      fetchJson: async () => packument("1.0.0", "1.1.0"),
      ledger,
      log: () => undefined,
      run: () => ({ status: 0 }),
    });
    expect(out.moved.split(", ")).toHaveLength(6);
    expect(out.moved.startsWith("a 1.0.0->1.1.0")).toBe(true);
    expect(ledger.items[mod.LEDGER_ID]).toMatchObject({ by: "setup" });
  });

  it("a folder with no .git gets no git wording; a git checkout keeps it", async () => {
    const run = () => ({ status: 0 });
    const plain = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    const plainLines: string[] = [];
    await mod.refreshLock(plain, {
      env: { FRIDAY_RUN_BY: "update" },
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: (l: string) => plainLines.push(l),
      run,
    });
    expect(plainLines).toHaveLength(1);
    expect(plainLines[0]).toBe(
      "[FRIDAY] updating package-lock.json to the newest stable versions: electron 45.6.1 -> 45.8.0, electron-builder 26.18.0 -> 26.18.1",
    );
    expect(plainLines[0]).not.toMatch(/git/i);
    const checkout = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    mkdirSync(path.join(checkout, ".git"));
    const gitLines: string[] = [];
    await mod.refreshLock(checkout, {
      env: {},
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: (l: string) => gitLines.push(l),
      run,
    });
    expect(gitLines[0]).toMatch(/git will show package-lock\.json as changed/);
  });

  it("FRIDAY_RUN_BY=update never writes on a hosted run, and the build stays read-only", async () => {
    const root = project({ electron: "45.6.1", "electron-builder": "26.18.0" });
    const hosted = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_BY: "update", CI: "1" },
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: () => undefined,
      run: () => {
        throw new Error("npm must not run on a hosted run");
      },
    });
    expect(hosted.action).toBe("skipped");
    const build = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_BY: "build", FRIDAY_LOCK_READONLY: "1" },
      fetchJson: registry([]),
      ledger: memoryLedger(),
      log: () => undefined,
      run: () => {
        throw new Error("npm must not run in the build");
      },
    });
    expect(build.action).toBe("behind");
  });

  it("a failed verdict is reused for ten minutes whatever the run id, then asked again", async () => {
    const root = project({ electron: "45.8.0", "electron-builder": "26.18.1" });
    const now = Date.parse("2026-12-07T10:00:00Z");
    const ledger = memoryLedger();
    await mod.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "setup-A" },
      now,
      sleep: noWait,
      fetchJson: async () => {
        throw new Error("offline");
      },
      ledger,
      log: () => {},
    });
    ledger.items[mod.LEDGER_ID]!["at"] = new Date(now).toISOString();
    const requests: string[] = [];
    const sameWindow = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "build-B" },
      now: now + 5 * 60_000,
      fetchJson: registry(requests),
      ledger,
      log: () => {},
    });
    expect(sameWindow).toMatchObject({ action: "reuse", cached: true });
    expect(requests).toHaveLength(0);
    const later = await mod.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "build-C" },
      now: now + 11 * 60_000,
      fetchJson: registry(requests),
      ledger,
      log: () => {},
    });
    expect(later.action).toBe("reuse");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("registryBases keeps order, drops duplicates and anything that is not http(s)", () => {
    expect(mod.registryBases("https://registry.npmjs.org/")).toEqual([
      "https://registry.npmjs.org",
      "https://registry.npmmirror.com",
    ]);
    expect(mod.registryBases("file:///x")).toHaveLength(2);
  });
});

describe("where the check runs", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

  it("the build runs it before npm ci and setup runs it before the lockfile install, still 7-bit ASCII with CRLF", () => {
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(pipeline.indexOf('"scripts/npm-newest.cjs"')).toBeGreaterThan(-1);
    // The build asks read-only: it never rewrites the tracked package-lock.json.
    expect(pipeline).toMatch(
      /npm-newest\.cjs", \[\], root, \{\s*childEnv: \{ \.\.\.env, FRIDAY_LOCK_READONLY: "1" \}/,
    );
    const ciAt = pipeline.indexOf(
      '    npmCi(root);\n    const electron = runNode("scripts/ensure-electron.cjs"',
    );
    expect(ciAt).toBeGreaterThan(-1);
    expect(pipeline.indexOf('"scripts/npm-newest.cjs"')).toBeLessThan(ciAt);
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1.indexOf("scripts\\npm-newest.cjs")).toBeGreaterThan(-1);
    expect(ps1.indexOf("scripts\\npm-newest.cjs")).toBeLessThan(
      ps1.indexOf("scripts\\node-modules-current.cjs"),
    );
    expect(/^[\x00-\x7f]*$/.test(ps1)).toBe(true);
    expect(ps1.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

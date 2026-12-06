/**
 * The npm packages the build uses (electron, electron-builder, vite, ...) follow the newest stable release inside the
 * ranges of package.json: package-lock.json is brought up to it before `npm ci`, once per run, silently when current.
 * No network and no npm: the registry and the npm command are injected.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("where the check runs", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

  it("the build runs it before npm ci and setup runs it before the lockfile install, still 7-bit ASCII with CRLF", () => {
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(pipeline.indexOf('"scripts/npm-newest.cjs"')).toBeGreaterThan(-1);
    expect(pipeline.indexOf('"scripts/npm-newest.cjs"')).toBeLessThan(
      pipeline.indexOf('    npmCi(root);\n    runNode("scripts/ensure-electron.cjs"'),
    );
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1.indexOf("scripts\\npm-newest.cjs")).toBeGreaterThan(-1);
    expect(ps1.indexOf("scripts\\npm-newest.cjs")).toBeLessThan(
      ps1.indexOf("scripts\\node-modules-current.cjs"),
    );
    expect(/^[\x00-\x7f]*$/.test(ps1)).toBe(true);
    expect(ps1.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

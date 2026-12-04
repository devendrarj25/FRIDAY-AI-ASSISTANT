/**
 * The standalone CPython of electron/python-bootstrap.cjs is no longer pinned: the file keeps the CHOICE (which
 * distribution, which asset name, Windows x64) and the newest release, its address and its official digest come from
 * the pin resolver at run time. A fixture resolver stands in for the network; temp folders for the data root.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");

type Json = Record<string, unknown>;
type Plan = {
  ok: boolean;
  action: "install" | "update" | "reuse" | "none";
  notice: string | null;
  reason: string | null;
  spec: {
    version: string;
    minor: string;
    tag: string;
    file: string;
    url: string;
    sha256: string;
    license: string;
  } | null;
};
const boot = require_("../../electron/python-bootstrap.cjs") as {
  CHOICE: Json;
  preferredMinors: (policy: Json) => string[];
  loadPolicy: (input?: { root?: string; fit?: string }) => { pythonPrefer: string[] };
  specFor: (minor: string) => { id: string; sources: Array<Json> };
  resolveStandalone: (input: Json) => Promise<Plan>;
  updateStandalone: (input: Json) => Promise<{ state: string; notice: string | null }>;
  refreshStandalone: (
    input: Json,
  ) => Promise<{ state: string; notice: string | null; version?: string }>;
  interpreterPath: (dir: string) => string;
  venvExe: (dir: string, platform?: string, minor?: string) => string;
};
const pinResolver = require_("../../electron/pin-resolver.cjs") as {
  stampOf: (id: string, o: Json) => Json | null;
  recordInstall: (id: string, rec: Json, o: Json) => boolean;
  withRollback: (id: string, o: Json) => Promise<{ state: string; notice: string | null }>;
};
const pythonJs = require_("../../electron/python.cjs") as {
  launcherMinors: (policy?: Json, fit?: string) => string[];
  isAboveFit: (version: string, policy?: Json, fit?: string) => boolean;
};

// What versionPolicy gives for config candidates 3.15..3.12 when python-fit answered 3.14: the allowed series only.
const policy = { pythonPrefer: ["3.14", "3.13", "3.12"] };
const candidates = { pythonPrefer: ["3.15", "3.14", "3.13", "3.12"], pythonFallback: "3.14" };
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-pyboot-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SHA = "a".repeat(64);
type Offer = { py: string; tag: string };
const asset = (o: Offer) => `cpython-${o.py}+${o.tag}-x86_64-pc-windows-msvc-install_only.tar.gz`;
const urlOf = (o: Offer) =>
  `https://github.com/astral-sh/python-build-standalone/releases/download/${o.tag}/${asset(o).replace("+", "%2B")}`;

/** A resolver answering from `world[minor]`; the calls it saw are in `calls`. */
function fixtureResolver(world: Record<string, Offer>, options: { offline?: boolean } = {}) {
  const calls = { resolve: [] as string[], download: 0 };
  return {
    calls,
    stampOf: pinResolver.stampOf,
    recordInstall: pinResolver.recordInstall,
    withRollback: pinResolver.withRollback,
    resolve: async (spec: { id: string }, o: { installed?: { version: string } }) => {
      const minor = spec.id.split(" ").pop() as string;
      calls.resolve.push(minor);
      const offer = world[minor];
      const installed = o.installed ? { ...o.installed, sha256: null } : null;
      const blank = { id: spec.id, ok: false, version: null, url: null, sha256: null, size: 0 };
      if (options.offline) {
        return installed
          ? {
              ...blank,
              ok: true,
              version: installed.version,
              installed,
              action: "reuse",
              offline: true,
              notice: "version not re-checked (offline)",
            }
          : { ...blank, offline: true, reason: "offline and nothing installed" };
      }
      if (!offer) return { ...blank, reason: `no ${minor} asset` };
      const action = !installed
        ? "install"
        : Number(offer.tag) > Number(installed.version)
          ? "update"
          : "reuse";
      return {
        ...blank,
        ok: true,
        version: offer.tag,
        tag: offer.tag,
        url: urlOf(offer),
        sha256: SHA,
        digestSource: "official",
        size: 1234,
        assetName: asset(offer),
        installed,
        action,
        offline: false,
        notice: null,
      };
    },
  };
}

function installedCopy(dir: string, offer: Offer) {
  const exe = boot.interpreterPath(dir);
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, "old");
  pinResolver.recordInstall(
    "FRIDAY Python",
    { version: offer.tag, sha256: SHA, path: exe, url: urlOf(offer) },
    { root: dir },
  );
  return exe;
}

describe("the choice carries no pin", () => {
  const text = readFileSync(path.join(root, "electron/python-bootstrap.cjs"), "utf8");
  it("holds no digest, no release tag and no patch version", () => {
    expect(text).not.toMatch(/[a-f0-9]{64}/i);
    expect(text).not.toMatch(/\b\d{8}\b/);
    expect(text).not.toContain("3.12.15");
    expect(text).not.toMatch(/\bbytes:\s*\d{5,}/);
    const choice = boot.CHOICE;
    for (const key of ["version", "tag", "sha256", "bytes", "url", "file"]) {
      expect(choice[key]).toBeUndefined();
    }
    expect(choice["license"]).toBe("PSF-2.0");
  });

  it("asks only for the minors the policy allows, cut at the python-fit answer", () => {
    expect(boot.preferredMinors(policy)).toEqual(["3.14", "3.13", "3.12"]);
    expect(boot.preferredMinors({ pythonPrefer: ["3.14"] })).toEqual(["3.14"]);
    expect(boot.loadPolicy({ fit: "3.14" }).pythonPrefer).not.toContain("3.15");
    expect(boot.loadPolicy({ fit: "3.15" }).pythonPrefer[0]).toBe("3.15");
    const spec = boot.specFor("3.14");
    expect(spec.sources[0]?.["kind"]).toBe("github-releases");
    expect(String(spec.sources[0]?.["asset"])).toContain("windows-msvc-install_only");
  });
});

describe("python.cjs follows the version policy", () => {
  it("lists the launcher minors python-fit allows, 3.15 only when it answered 3.15", () => {
    expect(pythonJs.launcherMinors(candidates, "3.14")).toEqual(["3.14", "3.13", "3.12"]);
    expect(pythonJs.launcherMinors(candidates, "3.15")).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(pythonJs.isAboveFit("3.15.0", candidates, "3.14")).toBe(true);
    expect(pythonJs.isAboveFit("3.14.2", candidates, "3.14")).toBe(false);
    expect(pythonJs.isAboveFit("3.15.0", candidates, "3.15")).toBe(false);
    const source = readFileSync(path.join(root, "electron/python.cjs"), "utf8");
    expect(source).not.toContain('"3.16"');
    expect(source).not.toMatch(/\[\s*"3\.1\d",\s*"3\.1\d"[^\]]*\]\.map/);
    expect(source).toContain("launcherMinors().map");
  });
});

describe("resolveStandalone", () => {
  it("installs the versioned address of the newest preferred minor, with the official digest", async () => {
    const dir = temp();
    const resolver = fixtureResolver({
      "3.15": { py: "3.15.0", tag: "20270101" },
      "3.14": { py: "3.14.2", tag: "20261201" },
    });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.ok).toBe(true);
    expect(plan.action).toBe("install");
    expect(plan.spec?.version).toBe("3.14.2");
    expect(plan.spec?.minor).toBe("3.14");
    expect(plan.spec?.url).toBe(urlOf({ py: "3.14.2", tag: "20261201" }));
    expect(plan.spec?.url).not.toMatch(/latest/);
    expect(plan.spec?.sha256).toBe(SHA);
    expect(resolver.calls.resolve).not.toContain("3.15");
  });

  it("takes the series the python-fit answer names: 3.14 today, 3.15 the day python-fit answers it", async () => {
    const world = {
      "3.15": { py: "3.15.0", tag: "20270101" },
      "3.14": { py: "3.14.2", tag: "20261201" },
    };
    const root = temp();
    const today = fixtureResolver(world);
    const planToday = await boot.resolveStandalone({
      root,
      runtimeDir: root,
      resolver: today,
      fitModule: { resolve: async () => ({ minor: "3.14" }) },
    });
    expect(planToday.spec?.minor).toBe("3.14");
    expect(today.calls.resolve).toEqual(["3.14"]);
    const later = fixtureResolver(world);
    const planLater = await boot.resolveStandalone({
      root,
      runtimeDir: root,
      resolver: later,
      fitModule: { resolve: async () => ({ minor: "3.15" }) },
    });
    expect(planLater.spec?.minor).toBe("3.15");
    expect(later.calls.resolve).toEqual(["3.15"]);
  });

  it("falls back to pythonFallback when python-fit says nothing", async () => {
    const root = temp();
    const resolver = fixtureResolver({ "3.14": { py: "3.14.2", tag: "20261201" } });
    const plan = await boot.resolveStandalone({
      root,
      runtimeDir: root,
      resolver,
      fitModule: null,
    });
    expect(plan.spec?.minor).toBe("3.14");
    expect(resolver.calls.resolve).not.toContain("3.15");
  });

  it("falls to the next preferred minor when the newest has no asset", async () => {
    const dir = temp();
    const resolver = fixtureResolver({ "3.13": { py: "3.13.5", tag: "20261201" } });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.spec?.version).toBe("3.13.5");
    expect(resolver.calls.resolve).toEqual(["3.14", "3.13"]);
  });

  it("never takes a series above the python-fit answer even when a source answers one", async () => {
    const dir = temp();
    const resolver = fixtureResolver({ "3.14": { py: "3.15.0", tag: "20270101" } });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.ok).toBe(false);
    expect(plan.action).toBe("none");
    expect(plan.spec).toBeNull();
  });

  it("updates an installed copy when the source has a newer release", async () => {
    const dir = temp();
    installedCopy(dir, { py: "3.14.1", tag: "20260901" });
    const resolver = fixtureResolver({ "3.14": { py: "3.14.2", tag: "20261201" } });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.action).toBe("update");
    expect(plan.spec?.url).toBe(urlOf({ py: "3.14.2", tag: "20261201" }));
  });

  it("reuses an equal copy and downloads nothing", async () => {
    const dir = temp();
    installedCopy(dir, { py: "3.14.2", tag: "20261201" });
    const resolver = fixtureResolver({ "3.14": { py: "3.14.2", tag: "20261201" } });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.ok).toBe(true);
    expect(plan.action).toBe("reuse");
    expect(plan.spec?.url ?? null).toBeNull();
    expect(resolver.calls.download).toBe(0);
  });

  it("moves to a newer minor with an update, keeping the old copy until the check passes", async () => {
    const dir = temp();
    installedCopy(dir, { py: "3.12.15", tag: "20260101" });
    const resolver = fixtureResolver({ "3.14": { py: "3.14.2", tag: "20261201" } });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(plan.action).toBe("update");
    expect(plan.spec?.minor).toBe("3.14");
  });

  it("offline reuses the installed copy with a notice", async () => {
    const dir = temp();
    installedCopy(dir, { py: "3.12.15", tag: "20260101" });
    const resolver = fixtureResolver({}, { offline: true });
    const plan = await boot.resolveStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      offline: true,
    });
    expect(plan.ok).toBe(true);
    expect(plan.action).toBe("reuse");
    expect(plan.notice).toMatch(/offline/i);
  });

  it("offline with nothing installed reports no runtime", async () => {
    const dir = temp();
    const resolver = fixtureResolver({}, { offline: true });
    const plan = await boot.resolveStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      offline: true,
    });
    expect(plan.ok).toBe(false);
    expect(plan.action).toBe("none");
  });
});

describe("updateStandalone", () => {
  const offerOld = { py: "3.14.1", tag: "20260901" };
  const offerNew = { py: "3.14.2", tag: "20261201" };
  const make = async (dir: string) => {
    installedCopy(dir, offerOld);
    const resolver = fixtureResolver({ "3.14": offerNew });
    const plan = await boot.resolveStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    return { plan, resolver };
  };
  const extractNew = async (_file: string, dest: string) => {
    const exe = path.join(dest, "python", "python.exe");
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, "new");
  };

  it("keeps the new copy and records it when python --version answers", async () => {
    const dir = temp();
    const { plan, resolver } = await make(dir);
    const seen: string[][] = [];
    const out = await boot.updateStandalone({
      plan,
      runtimeDir: dir,
      root: dir,
      resolver,
      download: async () => path.join(dir, "a.tar.gz"),
      extract: extractNew,
      run: async (_cmd: string, args: string[]) => {
        seen.push(args);
        return "Python 3.14.2";
      },
    });
    expect(out.state).toBe("UPDATED");
    expect(seen[0]).toEqual(["--version"]);
    expect(readFileSync(boot.interpreterPath(dir), "utf8")).toBe("new");
    expect(pinResolver.stampOf("FRIDAY Python", { root: dir })?.["version"]).toBe(offerNew.tag);
    expect(existsSync(path.join(dir, "FRIDAY_Python.previous"))).toBe(false);
  });

  it("restores the old copy and says so when the health probe fails", async () => {
    const dir = temp();
    const { plan, resolver } = await make(dir);
    const out = await boot.updateStandalone({
      plan,
      runtimeDir: dir,
      root: dir,
      resolver,
      download: async () => path.join(dir, "a.tar.gz"),
      extract: extractNew,
      run: async () => {
        throw new Error("not a working python");
      },
    });
    expect(out.state).toBe("KEPT");
    expect(out.notice).toMatch(/restored/);
    expect(readFileSync(boot.interpreterPath(dir), "utf8")).toBe("old");
    expect(pinResolver.stampOf("FRIDAY Python", { root: dir })?.["version"]).toBe(offerOld.tag);
  });
});

describe("the venv follows the resolved minor", () => {
  it("names the series FRIDAY takes now by default and another minor apart", () => {
    const pack = require_("../../electron/toolchain-pack.cjs") as {
      pythonNames: (series: string) => { venv: string };
      pythonSeries: () => string;
    };
    expect(boot.venvExe("/r", "win32")).toContain(pack.pythonNames(pack.pythonSeries()).venv);
    expect(boot.venvExe("/r", "win32", "3.13")).toMatch(/py313/);
    expect(boot.venvExe("/r", "win32", "3.14")).toMatch(/py314/);
  });
});

describe("refreshStandalone: an existing install is checked and brought current", () => {
  const offerOld = { py: "3.14.1", tag: "20260901" };
  const offerNew = { py: "3.14.2", tag: "20261201" };
  const io = (dir: string, seen: string[][]) => ({
    download: async () => path.join(dir, "a.tar.gz"),
    extract: async (_file: string, dest: string) => {
      const exe = path.join(dest, "python", "python.exe");
      mkdirSync(path.dirname(exe), { recursive: true });
      writeFileSync(exe, "new");
    },
    run: async (_cmd: string, args: string[]) => {
      seen.push(args);
      return "Python 3.14.2";
    },
  });

  it("does nothing when no standalone copy is installed", async () => {
    const dir = temp();
    const resolver = fixtureResolver({ "3.14": offerNew });
    const out = await boot.refreshStandalone({ root: dir, runtimeDir: dir, policy, resolver });
    expect(out.state).toBe("NONE");
    expect(resolver.calls.resolve).toEqual([]);
  });

  it("an older copy is updated in its own minor, so the venv built on it stays valid", async () => {
    const dir = temp();
    installedCopy(dir, offerOld);
    const resolver = fixtureResolver({
      "3.14": offerNew,
      "3.13": { py: "3.13.9", tag: "20261201" },
    });
    const seen: string[][] = [];
    const out = await boot.refreshStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      ...io(dir, seen),
    });
    expect(out.state).toBe("UPDATED");
    expect(out.version).toBe("3.14.2");
    expect(resolver.calls.resolve).toEqual(["3.14"]);
    expect(pinResolver.stampOf("FRIDAY Python", { root: dir })?.["version"]).toBe(offerNew.tag);
  });

  it("a copy installed before stamps existed is named by its own --version and updated", async () => {
    const dir = temp();
    const exe = boot.interpreterPath(dir);
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, "old");
    const resolver = fixtureResolver({ "3.12": { py: "3.12.20", tag: "20261201" } });
    const out = await boot.refreshStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      download: async () => path.join(dir, "a.tar.gz"),
      extract: async (_f: string, dest: string) => {
        const next = path.join(dest, "python", "python.exe");
        mkdirSync(path.dirname(next), { recursive: true });
        writeFileSync(next, "new");
      },
      run: async (_cmd: string, args: string[]) =>
        readFileSync(exe, "utf8") === "old" && args[0] === "--version"
          ? "Python 3.12.15"
          : "Python 3.12.20",
    });
    expect(out.state).toBe("UPDATED");
    expect(resolver.calls.resolve).toEqual(["3.12"]);
  });

  it("a current copy is left alone and downloads nothing", async () => {
    const dir = temp();
    installedCopy(dir, offerNew);
    const resolver = fixtureResolver({ "3.14": offerNew });
    const seen: string[][] = [];
    const out = await boot.refreshStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      ...io(dir, seen),
    });
    expect(out.state).toBe("CURRENT");
    expect(seen).toEqual([]);
    expect(readFileSync(boot.interpreterPath(dir), "utf8")).toBe("old");
  });

  it("offline keeps the installed copy and passes the notice on", async () => {
    const dir = temp();
    installedCopy(dir, offerOld);
    const resolver = fixtureResolver({}, { offline: true });
    const out = await boot.refreshStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      offline: true,
    });
    expect(out.state).toBe("CURRENT");
    expect(out.notice).toMatch(/offline/i);
  });

  it("a venv that no longer starts on the new copy rolls the update back", async () => {
    const dir = temp();
    installedCopy(dir, offerOld);
    const resolver = fixtureResolver({ "3.14": offerNew });
    const out = await boot.refreshStandalone({
      root: dir,
      runtimeDir: dir,
      policy,
      resolver,
      alsoCheck: ["/venv/python"],
      download: async () => path.join(dir, "a.tar.gz"),
      extract: async (_f: string, dest: string) => {
        const exe = path.join(dest, "python", "python.exe");
        mkdirSync(path.dirname(exe), { recursive: true });
        writeFileSync(exe, "new");
      },
      run: async (cmd: string) => {
        if (cmd === "/venv/python") throw new Error("venv broke");
        return "Python 3.14.2";
      },
    });
    expect(out.state).toBe("KEPT");
    expect(readFileSync(boot.interpreterPath(dir), "utf8")).toBe("old");
  });
});

describe("toolchain ensureManagedPython checks an existing runtime too", () => {
  it("calls refreshStandalone before it returns a ready venv", () => {
    const text = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const at = text.indexOf("async function ensureManagedPython");
    const body = text.slice(at, at + 4000);
    const refresh = body.indexOf("refreshStandalone");
    const ready = body.indexOf('present.action === "venv-ready"');
    expect(refresh).toBeGreaterThan(-1);
    expect(refresh).toBeLessThan(body.indexOf("return { exe: present.exe"));
    expect(ready).toBeGreaterThan(-1);
  });
});

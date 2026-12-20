/**
 * The Install Manager, the setup plan and the installer name one "newest" per row: a row with a data file
 * (config/tool-sources) is asked through that file's source chain, a tag is read with the row's own `strip`, a stored
 * tool file is placed atomically, an update that is already current asks the package manager nothing, and the outcome
 * of every road is recorded once in the setup ledger. Nothing touches the network or the real PC: every answer is injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));

const reply = (routes: Record<string, string>) => async (url: string) => {
  const body = routes[url];
  return {
    ok: body !== undefined,
    status: body !== undefined ? 200 : 404,
    url,
    headers: { get: () => null },
    text: async () => body ?? "",
    json: async () => JSON.parse(body ?? "null"),
  };
};

describe("the newest version of a row with a data file but no latest, feed or winget id", () => {
  it("Gradle has no registry, feed or winget answer of its own, only its data file", () => {
    const gradle = toolchain.toolById("Gradle");
    expect(gradle.latest).toBeUndefined();
    expect(gradle.winget).toBeUndefined();
    expect(vendor.hasFeed("Gradle")).toBe(false);
    expect(vendor.rowSpec("Gradle")).toBeTruthy();
  });

  it("is read from the row's source chain, the same one the installer downloads from", async () => {
    const gradle = toolchain.toolById("Gradle");
    const got = await toolchain.latestFromRowChain(gradle, {
      fetchImpl: reply({ "https://services.gradle.org/versions/current": '{"version":"9.9.9"}' }),
    });
    expect(got).toBe("9.9.9");
  });

  it("answers null (no update claimed) when no source answers", async () => {
    const got = await toolchain.latestFromRowChain(toolchain.toolById("Gradle"), {
      fetchImpl: reply({}),
    });
    expect(got).toBeNull();
  });

  it("is included in the list of rows whose newest is asked", () => {
    const ids = toolchain.TOOLS.filter(
      (t: { id: string; latest?: unknown; winget?: string }) =>
        !t.latest && !t.winget && !vendor.hasFeed(t.id) && vendor.rowSpec(t.id),
    );
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe("a release tag as a version", () => {
  const read = toolchain.versionFromTag;
  it("keeps the leading release number of a tag with build words after it", () => {
    expect(read("16.2.0posix-23.1.3-14.0.0-ucrt-r3")).toBe("16.2.0");
    expect(read("v2.56.1.windows.2")).toBe("2.56.1");
  });
  it("applies the row's strip and reads a build-number tag as that integer", () => {
    expect(read("master-641-abc1234", { strip: "^master-" })).toBe("641");
    expect(read("master-641-abc1234")).toBeNull();
    expect(read("latest")).toBeNull();
  });
  it("applies tagPattern, whose first group is the version", () => {
    expect(
      read("autobuild-2026-12-05-13-02", { tagPattern: "autobuild-(\\d{4}-\\d{2}-\\d{2})" }),
    ).toBe("2026-12-05");
  });
});

describe("storing a verified file (get-pip.py, w64devkit)", () => {
  it("leaves the target untouched when the copy is cut, and no temp file behind", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-store-"));
    const src = path.join(dir, "src.bin");
    const target = path.join(dir, "get-pip.py");
    fs.writeFileSync(src, "new bytes");
    fs.writeFileSync(target, "old bytes");
    const cut = {
      ...fs,
      copyFileSync: (a: string, b: string) => {
        fs.writeFileSync(b, "new");
        throw new Error("disk full");
      },
    };
    const bad = toolchain.placeStoredFile(src, target, { fs: cut });
    expect(bad.ok).toBe(false);
    expect(fs.readFileSync(target, "utf8")).toBe("old bytes");
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
    const good = toolchain.placeStoredFile(src, target);
    expect(good.ok).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("new bytes");
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
  });

  it("refuses a copy whose hash differs from the verified file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-store-"));
    const src = path.join(dir, "src.bin");
    const target = path.join(dir, "out.bin");
    fs.writeFileSync(src, "good");
    const torn = {
      ...fs,
      copyFileSync: (_a: string, b: string) => fs.writeFileSync(b, "go"),
    };
    expect(toolchain.placeStoredFile(src, target, { fs: torn }).ok).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("an update that is already the newest", () => {
  const tool = { id: "x" };
  it("is current when the detected version equals or passes the newest, compared as versions", async () => {
    const same = (installed: string, newest: string) =>
      toolchain.installedIsNewest(tool, "", {
        probe: async () => ({ installed: true, status: "Ready", version: installed }),
        newest: async () => newest,
      });
    expect(await same("9.2.1", "9.2.1")).toMatchObject({ installed: "9.2.1" });
    expect(await same("10.0.0", "9.9.9")).toBeTruthy();
    expect(await same("9.2.1", "9.10.0")).toBeNull();
    expect(await same("1.2.0", "1.2.0rc1")).toBeTruthy();
  });
  it("is unknown (the update goes on) when either version cannot be read", async () => {
    const run = (probe: object, newest: string) =>
      toolchain.installedIsNewest(tool, "", {
        probe: async () => probe,
        newest: async () => newest,
      });
    expect(await run({ installed: true, version: null }, "1.0.0")).toBeNull();
    expect(await run({ installed: true, version: "1.0.0" }, "")).toBeNull();
    expect(await run({ installed: false }, "1.0.0")).toBeNull();
  });
});

describe("every update road asks 'already the newest?' first", () => {
  const src = fs.readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
  const steps = src.slice(
    src.indexOf("function runJobSteps("),
    src.indexOf("function installIdleMs("),
  );

  it("ends an update of a copy at the newest as done and reused, with nothing downloaded", async () => {
    const events: Array<Record<string, unknown>> = [];
    for (const id of toolchain.TOOLS.filter(
      (t: { npm?: string; winget?: string; release?: unknown }) => t.npm || t.release,
    )
      .slice(0, 3)
      .map((t: { id: string }) => t.id)) {
      const out = await toolchain.alreadyNewestUpdate(
        toolchain.toolById(id),
        { action: "update", root: "", emit: (e: Record<string, unknown>) => events.push(e) },
        { isNewest: async () => ({ installed: "11.6.2", newest: "11.6.2" }) },
      );
      expect(out, id).toEqual({ ok: true, reused: true, upToDate: true, version: "11.6.2" });
    }
    expect(events.length).toBe(3);
    for (const e of events) {
      expect(e).toMatchObject({ action: "update", ok: true, phase: "Done", version: "11.6.2" });
      expect(String(e["line"])).toMatch(
        /already the newest official version \(11\.6\.2\); nothing was downloaded/,
      );
      expect(e["phase"]).not.toBe("Downloading");
    }
  });

  it("lets the road go on for an older copy, an unreadable version, a failed check and every other action", async () => {
    const tool = { id: "x" };
    const go = (action: string, isNewest: () => Promise<unknown>) =>
      toolchain.alreadyNewestUpdate(tool, { action, emit: () => {} }, { isNewest });
    expect(await go("update", async () => null)).toBeNull();
    expect(await go("update", async () => ({ installed: "", newest: "1.0" }))).toBeNull();
    expect(
      await go("update", async () => {
        throw new Error("no source");
      }),
    ).toBeNull();
    let asked = 0;
    const count = async () => {
      asked += 1;
      return { installed: "1.0", newest: "1.0" };
    };
    for (const action of ["install", "uninstall", "rollback", "verify", "repair"])
      expect(await go(action, count), action).toBeNull();
    expect(asked).toBe(0);
  });

  it("is asked before any road: before the release lookup, the resolver, the strategy and every install step", () => {
    const at = steps.indexOf("await alreadyNewestUpdate(tool, { action, root, emit })");
    expect(at).toBeGreaterThan(0);
    for (const later of [
      "tool.optionalFeature && action",
      "await withLatestRelease(tool)",
      "await withResolvedPin(tool, { root })",
      "vendorFeedInstall(tool)",
      "await tool.strategy()",
      "await commandFor(tool, action, installOpts)",
      "for (const step of [",
    ])
      expect(steps.indexOf(later), later).toBeGreaterThan(at);
    // One check, not one per road: the package-manager step no longer probes on its own.
    expect(steps.match(/installedIsNewest\(/g) ?? []).toEqual([]);
    // Engines and wheel bundles keep their own reuse of the recorded build (nothing downloaded either).
    expect(src).toMatch(/already the recorded build and healthy, nothing was downloaded/);
  });

  it("judges a winget-only row by the same upgrade table as its badge", () => {
    const fn = src.slice(
      src.indexOf("async function alreadyNewestUpdate("),
      src.indexOf("function placeStoredFile("),
    );
    expect(fn).toMatch(/latestFor\(tool, \{ root, wingetTable: wingetUpgradeCache\.table \}\)/);
  });
});

describe("the record of a job's outcome", () => {
  it("writes the action, the newest and the run for any road, and returns the result unchanged", async () => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const ledger = {
      setItem: (id: string, patch: Record<string, unknown>) => seen.push([id, patch]),
    };
    const result = { ok: true, version: "9.2.1", reused: true };
    const out = await toolchain.recordedOutcome(
      { id: "Gradle" },
      "update",
      "C:\\FRIDAY",
      Promise.resolve(result),
      ledger,
    );
    expect(out).toBe(result);
    expect(seen[0]?.[0]).toBe("tool:Gradle");
    expect(seen[0]?.[1]).toMatchObject({ state: "verified", version: "9.2.1", action: "reuse" });
  });
  it("records where the tool now is in the install inventory, with its home", async () => {
    const places: Array<[string, Record<string, unknown>]> = [];
    const ledger = {
      setItem: () => undefined,
      recordInventory: (id: string, entry: Record<string, unknown>) => places.push([id, entry]),
    };
    await toolchain.recordedOutcome(
      { id: "Gradle", winget: "Gradle.Gradle" },
      "install",
      "C:\\FRIDAY",
      Promise.resolve({ ok: true, version: "9.2.1" }),
      ledger,
      async () => ({ path: "D:\\Tools\\gradle\\bin\\gradle.bat", manager: "winget" }),
    );
    expect(places).toEqual([
      [
        "tool:Gradle",
        {
          kind: "tool",
          version: "9.2.1",
          path: "D:\\Tools\\gradle\\bin\\gradle.bat",
          home: "machine",
        },
      ],
    ]);
  });
  it("writes no inventory place when the tool cannot be located", async () => {
    const places: unknown[] = [];
    const ledger = {
      setItem: () => undefined,
      recordInventory: (...a: unknown[]) => places.push(a),
    };
    await toolchain.recordedOutcome(
      { id: "G" },
      "install",
      "R",
      Promise.resolve({ ok: true, version: "1" }),
      ledger,
      async () => ({ path: null }),
    );
    expect(places).toEqual([]);
  });
  it("records nothing for a failure or an uninstall", async () => {
    const seen: unknown[] = [];
    const ledger = { setItem: (...a: unknown[]) => seen.push(a) };
    await toolchain.recordedOutcome(
      { id: "G" },
      "install",
      "R",
      Promise.resolve({ ok: false }),
      ledger,
    );
    await toolchain.recordedOutcome(
      { id: "G" },
      "uninstall",
      "R",
      Promise.resolve({ ok: true }),
      ledger,
    );
    expect(seen).toEqual([]);
  });
});

describe("MariaDB reads the SHA-256 the vendor publishes", () => {
  it("takes it from the downloads API of the release's series", async () => {
    const sha = "c".repeat(64);
    const api = {
      releases: {
        "13.1.2": {
          files: [
            { file_name: "mariadb-13.1.2-winx64.msi", checksum: { sha256sum: "d".repeat(64) } },
            { file_name: "mariadb-13.1.2-winx64.zip", checksum: { sha256sum: sha } },
          ],
        },
      },
    };
    const got = await vendor.resolveDownloadDigest(vendor.rowSpec("MariaDB").download, "13.1.2", {
      fetchImpl: reply({
        "https://downloads.mariadb.org/rest-api/mariadb/13.1/": JSON.stringify(api),
      }),
    });
    expect(got).toMatchObject({ ok: true, sha256: sha });
  });
});

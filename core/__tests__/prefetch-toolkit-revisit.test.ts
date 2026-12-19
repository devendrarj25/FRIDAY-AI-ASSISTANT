/**
 * A toolkit update the ledger calls installed or shadowed is looked at again while detection still reads an older copy
 * (scripts/prefetch-toolkit.cjs revisitTried): the newer copy is put first when it is found anywhere FRIDAY looks, the
 * release is installed again once when its copy is gone, and the copy winget already manages at the release (SQLite) is
 * put first instead of being recorded as "winget had nothing newer". The step's count line names the rows this PC does
 * not carry. No network, no installs, no real PATH: every file, version and PATH entry is a stand-in.
 */
import { beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

type Job = { id: string; action: string; root: string };

const noStamps = () => ({ fresh: () => null, tally: () => undefined, record: () => undefined });
const progressLine = (id: string, event: { progress: number }) => `${id} ${event.progress}%`;
const oldDir = path.join(path.sep, "pf", "cmake-old");
const localAppData = path.join(path.sep, "la");
const links = path.join(localAppData, "Microsoft", "WinGet", "Links");

function everyToolAt(version = "1.0.0") {
  return Object.fromEntries(
    manifest.prefetch.map((row: { id: string }) => [
      row.id,
      row.id === ".NET SDK" ? "10.0.100" : version,
    ]),
  ) as Record<string, string>;
}

function fakeToolchain(
  installed: Record<string, string>,
  latest: Record<string, string>,
  answer: (job: Job) => Record<string, unknown> = () => ({ ok: true }),
) {
  const jobs: Job[] = [];
  return {
    jobs,
    detectTools: async () => ({
      tools: Object.entries(installed).map(([id, version]) => ({ id, installed: true, version })),
    }),
    wingetUpgrades: async () => ({}),
    toolById: (id: string) => ({ id }),
    latestFor: async (tool: { id: string }) => latest[tool.id] ?? null,
    runJob: async (job: Job, emit: (e: unknown) => void) => {
      jobs.push(job);
      emit({ id: job.id, progress: 100 });
      return answer(job);
    },
  };
}

/** A PC whose CMake copies are the files of `copies` (full path to version); PATH lists `onPath`. */
function pcWith(copies: Record<string, string>, onPath: string[], canPutFirst = true) {
  const preferred: string[] = [];
  return {
    preferred,
    deps: {
      platform: "win32",
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        PATH: onPath.join(path.delimiter),
        LOCALAPPDATA: localAppData,
      } as Record<string, string>,
      exists: (file: string) => file in copies,
      run: (exe: string) => `cmake version ${copies[exe]}`,
      installedBin: () => null,
      managedPath: {
        preferManaged: (_root: string, dir: string) => {
          if (canPutFirst) preferred.push(dir);
          return canPutFirst;
        },
        withFirstPath: (current: string, dirs: string[], delimiter: string) =>
          [...dirs, current].filter(Boolean).join(delimiter),
      },
      stamps: noStamps(),
      progressLine,
    },
  };
}

const flat = (lines: string[]) => lines.join("\n").replace(/\n\s+/g, " ");

describe("an installed or shadowed release is looked at again while detection reads an older copy", () => {
  let lines: string[] = [];
  beforeEach(() => {
    lines = [];
  });

  it("puts the newer copy first and keeps the row, instead of 'tried before' for good", async () => {
    const pc = pcWith(
      { [path.join(oldDir, "cmake")]: "1.0.0", [path.join(links, "cmake")]: "2.0.0" },
      [oldDir],
    );
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" });
    const ledger = toolkit.memoryLedger({
      CMake: { to: "2.0.0", outcome: "installed", at: 1, seen: "2.0.0" },
    });
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger,
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(pc.preferred).toEqual([links]);
    expect(String(pc.deps.env["PATH"]).split(path.delimiter)[0]).toBe(links);
    const text = flat(lines);
    expect(text).toContain(
      `CMake 2.0.0 is used first from now on (${links}; the older copy stays installed)`,
    );
    expect(text).not.toMatch(/CMake +1\.0\.0 +2\.0\.0 was tried before/);
    expect(rows.find((row: { id: string }) => row.id === "CMake")).toMatchObject({
      ok: true,
      downloaded: false,
    });
  });

  it("keeps the shadowed note when the newer copy exists but cannot be put first", async () => {
    const pc = pcWith(
      { [path.join(oldDir, "cmake")]: "1.0.0", [path.join(links, "cmake")]: "2.0.0" },
      [oldDir],
      false,
    );
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" });
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger: toolkit.memoryLedger({
        CMake: { to: "2.0.0", outcome: "shadowed", at: 1, seen: "1.0.0" },
      }),
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(flat(lines)).toMatch(
      /CMake +1\.0\.0 +2\.0\.0 was tried before \(it is installed, but the older copy is found first on PATH\)/,
    );
  });

  it("installs the release again once when its copy is gone from every place, never a third time", async () => {
    const pc = pcWith({ [path.join(oldDir, "cmake")]: "1.0.0" }, [oldDir]);
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" });
    const ledger = toolkit.memoryLedger({
      CMake: { to: "2.0.0", outcome: "installed", at: 1, seen: "2.0.0" },
    });
    const run = () =>
      toolkit.prefetchToolkit("C:/friday", {
        ...pc.deps,
        env: { ...pc.deps.env },
        ledger,
        toolchain: stub,
        log: (l: string) => lines.push(l),
      });
    await run();
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    expect(ledger.read().CMake).toMatchObject({ to: "2.0.0", reinstalled: true });
    lines.length = 0;
    await run();
    await run();
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    expect(flat(lines)).toMatch(/CMake +1\.0\.0 +2\.0\.0 was tried before/);
  });

  it("revisitTried names front, shadowed or gone, and reads the copy PATH finds first itself", () => {
    const entry = manifest.prefetch.find((row: { id: string }) => row.id === "CMake");
    const at = (copies: Record<string, string>, onPath: string[], canPutFirst = true) => {
      const pc = pcWith(copies, onPath, canPutFirst);
      return toolkit.revisitTried("C:/friday", entry, { id: "CMake" }, "2.0.0", pc.deps);
    };
    expect(at({ [path.join(oldDir, "cmake")]: "1.0.0" }, [oldDir])).toEqual({ verdict: "gone" });
    // No copy answered the probe at all: that says nothing about the release, so nothing is installed again.
    expect(at({}, [])).toEqual({ verdict: "shadowed" });
    expect(
      at({ [path.join(oldDir, "cmake")]: "1.0.0", [path.join(links, "cmake")]: "2.1.0" }, [oldDir]),
    ).toEqual({ verdict: "front", dir: links, version: "2.1.0", promoted: true });
    expect(
      at(
        { [path.join(oldDir, "cmake")]: "1.0.0", [path.join(links, "cmake")]: "2.0.0" },
        [oldDir],
        false,
      ),
    ).toEqual({ verdict: "shadowed" });
    // Detection read another, older copy, yet the copy PATH finds first already is the release: it is in use.
    expect(at({ [path.join(oldDir, "cmake")]: "2.0.0" }, [oldDir])).toEqual({
      verdict: "front",
      dir: oldDir,
      version: "2.0.0",
      promoted: false,
    });
  });

  it("keeps the row without a 'used first from now on' line when PATH already finds the release first", async () => {
    // Detection read 1.0.0 from another copy; the copy PATH finds first already answers 2.0.0, so nothing is moved.
    const pc = pcWith({ [path.join(oldDir, "cmake")]: "2.0.0" }, [oldDir]);
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" });
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger: toolkit.memoryLedger({
        CMake: { to: "2.0.0", outcome: "installed", at: 1, seen: "2.0.0" },
      }),
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(pc.preferred).toEqual([]);
    const text = flat(lines);
    expect(text).not.toContain("is used first from now on");
    expect(text).not.toMatch(/CMake +1\.0\.0 +2\.0\.0 was tried before/);
    expect(rows.find((row: { id: string }) => row.id === "CMake")).toMatchObject({
      ok: true,
      downloaded: false,
    });
  });

  it("does not install again when no copy answers the probe (detection read one the probe cannot reach)", async () => {
    const pc = pcWith({}, []);
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" });
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger: toolkit.memoryLedger({
        CMake: { to: "2.0.0", outcome: "installed", at: 1, seen: "2.0.0" },
      }),
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(flat(lines)).toMatch(
      /CMake +1\.0\.0 +2\.0\.0 was tried before \(it was installed already\)/,
    );
  });

  it("uv is also looked for where its own installer puts it", () => {
    const uv = manifest.prefetch.find((row: { catalog?: string }) => row.catalog === "uv");
    expect(uv.probe.dirs).toEqual(
      expect.arrayContaining(["%USERPROFILE%\\.local\\bin", "%USERPROFILE%\\.cargo\\bin"]),
    );
    const home = path.join(path.sep, "home", "owner");
    const copies: Record<string, string> = {
      [path.join(oldDir, "uv")]: "0.13.17",
      [path.join(path.normalize(`${home}\\.local\\bin`), "uv")]: "0.14.0",
    };
    const deps = {
      env: { PATH: oldDir, USERPROFILE: home } as Record<string, string>,
      exists: (file: string) => file in copies,
      run: (exe: string) => `uv ${copies[exe]}`,
      installedBin: () => null,
    };
    const found = toolkit.copiesOf("C:/friday", uv, { id: "uv" }, deps).copies;
    expect(found.map((copy: { version: string }) => copy.version).sort()).toEqual([
      "0.13.17",
      "0.14.0",
    ]);
  });
});

describe("the copy winget already manages at the release is put first (SQLite)", () => {
  it("is never recorded as 'winget had nothing newer'", () => {
    const managed = { ok: true, upToDate: true, version: "3.55.0", managedCopy: "/x/sqlite3.exe" };
    expect(toolkit.updateOutcome(managed, "3.55.0", "3.55.0")).toBe("installed");
    expect(toolkit.updateOutcome(managed, "3.55.0", "3.53.5")).toBe("shadowed");
    expect(
      toolkit.updateOutcome(
        { ...managed, upToDate: false, outsideWinget: true },
        "3.55.0",
        "3.55.0",
      ),
    ).toBe("installed");
    // Without the managed copy, winget's "nothing newer" stays what it was.
    expect(toolkit.updateOutcome({ ok: true, upToDate: true }, "3.55.0", "3.53.5")).toBe("current");
    // A source that failed still wins: the next run asks again.
    expect(toolkit.updateOutcome(managed, "3.55.0", "3.53.5", true)).toBe("unreached");
  });

  it("puts the managed copy's folder first after the job, records installed and says so once", async () => {
    const managedDir = path.join(
      localAppData,
      "Microsoft",
      "WinGet",
      "Packages",
      "Kitware.CMake_x",
    );
    const pc = pcWith(
      { [path.join(oldDir, "cmake")]: "1.0.0", [path.join(managedDir, "cmake")]: "2.0.0" },
      [oldDir],
    );
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" }, () => ({
      ok: true,
      upToDate: true,
      version: "2.0.0",
      managedCopy: path.join(managedDir, "cmake.exe"),
    }));
    const ledger = toolkit.memoryLedger();
    const lines: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger,
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    expect(pc.preferred[0]).toBe(managedDir);
    expect(ledger.read().CMake).toMatchObject({ to: "2.0.0", outcome: "installed", seen: "2.0.0" });
    const text = flat(lines);
    expect(text).toContain(`CMake 2.0.0 is used first from now on (${managedDir}`);
    expect(text).not.toMatch(
      /no official release feed gave an installer|newest version winget offers|had nothing newer/,
    );
  });

  it("still closes the row when nothing reads a version after the job", async () => {
    const pc = pcWith({}, []);
    const stub = fakeToolchain(everyToolAt(), { CMake: "2.0.0" }, () => ({
      ok: true,
      upToDate: true,
      version: "2.0.0",
      managedCopy: path.join(path.sep, "m", "cmake.exe"),
    }));
    // Detection reads nothing after the job: the managed copy's own version closes the row.
    let calls = 0;
    const installed = everyToolAt();
    const detectTools = async () => {
      calls += 1;
      return {
        tools: Object.entries(installed)
          .filter(([id]) => calls === 1 || id !== "CMake")
          .map(([id, version]) => ({ id, installed: true, version })),
      };
    };
    const ledger = toolkit.memoryLedger();
    const lines: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger,
      toolchain: { ...stub, detectTools },
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    expect(ledger.read().CMake).toMatchObject({ to: "2.0.0", outcome: "installed" });
    const text = flat(lines);
    expect(text).toMatch(/CMake 2\.0\.0 is the newest official version and is installed/);
    expect(text).not.toMatch(/no official release feed gave an installer|had nothing newer/);
  });
});

describe("the count line counts the rows this PC does not carry", () => {
  it("adds up to the whole list", () => {
    const plan = [
      { id: "Git", action: "keep" },
      { id: "CUDA Toolkit", action: "skip" },
      { id: "Android Platform Tools (adb)", action: "skip" },
      { id: "CMake", action: "install" },
    ];
    expect(toolkit.notHereNote(plan)).toBe("; 2 of 4 do not apply to this PC");
    expect(toolkit.notHereNote(plan.slice(0, 2))).toBe("; 1 of 2 does not apply to this PC");
    expect(toolkit.notHereNote([{ id: "Git", action: "keep" }])).toBe("");
    expect(toolkit.notHereNote(undefined)).toBe("");
  });

  it("prints the suffix on the run's count line when a row is skipped by the plan", async () => {
    const pc = pcWith({}, []);
    // A tool that is not installed yet and that the plan skips (an installed one is never held back).
    const all = everyToolAt();
    delete all["CMake"];
    const stub = fakeToolchain(all, {});
    const lines: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger: toolkit.memoryLedger(),
      plan: { toolkit: [{ id: "CMake", state: "skipped-by-plan" }] },
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    const total = manifest.prefetch.length;
    const count = lines.find((l) => /agent toolkit: \d+ tools,/.test(l)) || "";
    expect(count).toMatch(new RegExp(`; 1 of ${total} does not apply to this PC$`));
    // The tool itself is never named: which one and why is in the plan decisions.
    expect(count).not.toContain("CMake");
    expect(count).toMatch(new RegExp(`agent toolkit: ${total - 1} tools, nothing to fetch`));
  });
});

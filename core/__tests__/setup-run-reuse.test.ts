/**
 * Nothing is asked, listed or downloaded twice in one run, and "newest" is never silently older: the official release list of
 * Git and PowerShell is read once, the Node.js and Python lists are read once, the wheels pip fetched are reused by the
 * offline wheelhouse, the wheelhouse lock is refreshed by a local build only, the installed-vs-newest Python package line
 * has the record to read, the floor installs are noticed, and the Tesseract RAM cutoff reads the plan's RAM.
 * Source pins on setup-windows.ps1 and pure functions of the Node scripts; no network, no Windows.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";
const wheelhouse = require_("../../scripts/wheelhouse.cjs");
const policy = require_("../../scripts/update-policy.cjs");

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-reuse-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

describe("setup-windows.ps1 asks each source once", () => {
  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(/(^|[^\r])\n/.test(ps1)).toBe(false);
  });

  it("records the official list read of Git and PowerShell so step 3 does not read it again", () => {
    const set = fn("Set-ToolChecked");
    expect(set).toContain("[bool]$ListRead");
    expect(set).toMatch(/-not \$Updated -and -not \$ListRead/);
    const vendor = fn("Write-VendorLatest");
    expect(vendor).toContain("Set-ToolChecked $Label $false $true");
    // A newer release is left unrecorded: step 3 needs the list once more for the download itself.
    expect(vendor).toContain("FRIDAY_TOOLCHAIN_CHECKED");
    // The list answer is memoised per run.
    expect(fn("Get-VendorLatest")).toContain("VendorLatestCache");
  });

  it("reads nodejs.org and python.org lists once per run", () => {
    expect(fn("Get-NodeIndex")).toContain("NodeIndexCache");
    expect(fn("Install-NodeDirect")).toContain("Get-NodeIndex");
    // Show-NodeAndNpmLatest reads the decision of step 1 from the ledger: it opens no list of its own.
    expect(fn("Show-NodeAndNpmLatest")).not.toContain("Invoke-RestMethod");
    expect(fn("Get-NodeTargetVersion")).toContain("Get-NodeIndex");
    expect(
      ps1.match(
        /Invoke-RestMethod -Uri 'https:\/\/www\.python\.org\/ftp\/python\/index-windows\.json'/g,
      ),
    ).toHaveLength(1);
    expect(fn("Install-PythonDirect")).toContain("PythonIndexCache");
  });

  it("names the floor installs as notices with how to update", () => {
    expect(fn("Install-NodeDirect")).toMatch(
      /Write-Notice .*supported floor.*npm run setup again online.*runtime:node-floor/,
    );
    expect(fn("Install-PythonDirect")).toMatch(
      /Write-Notice .*supported floor.*npm run setup again online.*runtime:python-floor/,
    );
  });

  it("reads the Tesseract RAM cutoff from the plan's measured RAM, keeping its own reading as the fallback", () => {
    const plan = fn("Get-PlanRamGb");
    expect(plan).toContain("setup-plan.json");
    expect(plan).toContain("pc.ramGb");
    expect(plan).toContain("Test-PlanRecordCurrent");
    const guard = fn("Test-PlanRecordCurrent");
    expect(guard).toContain("FRIDAY_RUN_ID");
    expect(guard).toContain("FRIDAY_RUN_STARTED");
    expect(guard).toContain("pcIdentity");
    const total = fn("Get-TotalRamGb");
    expect(total.indexOf("Get-PlanRamGb")).toBeGreaterThanOrEqual(0);
    expect(total).toContain("Get-CimInstance");
  });
});

describe("wheels pip fetched are reused by the wheelhouse", () => {
  const body = Buffer.from("a wheel");
  const digest = createHash("sha256").update(body).digest("hex");
  const entry = { bytes: body.length, sha256: digest };

  it("finds a wheel by size and SHA-256 in the pip cache folders, and nothing else", () => {
    const dir = temp();
    mkdirSync(path.join(dir, "http-v2", "a", "b"), { recursive: true });
    writeFileSync(path.join(dir, "http-v2", "a", "b", "x.body"), body);
    writeFileSync(path.join(dir, "http-v2", "a", "b", "y.body"), Buffer.from("other  "));
    expect(wheelhouse.findInPipCache([dir], entry)?.equals(body)).toBe(true);
    expect(wheelhouse.findInPipCache([dir], { ...entry, sha256: "0".repeat(64) })).toBeNull();
    expect(wheelhouse.findInPipCache([path.join(dir, "missing"), ""], entry)).toBeNull();
  });

  it("keeps hosted CI on its own pip behaviour", () => {
    expect(wheelhouse.pipCacheDir({ CI: "true" })).toBe("");
    expect(wheelhouse.pipCacheDir({ GITHUB_ACTIONS: "true" })).toBe("");
    expect(wheelhouse.pipCacheDir({}, "/repo")).toBe(path.join("/repo", ".cache", "pip"));
  });

  it("stages from the pip cache with no download, and still verifies the digest", async () => {
    const dir = temp();
    const pipDir = path.join(dir, "pip");
    mkdirSync(pipDir, { recursive: true });
    const filename = "yaml_x-1.0-py3-none-any.whl";
    writeFileSync(path.join(pipDir, "f.body"), body);
    const lock = {
      schema: 1,
      checked: "2026-12-06",
      platform: "win_amd64",
      index: "https://pypi.org/simple",
      requirements: "kernel/requirements.txt",
      pythonTags: ["cp312"],
      wheels: [
        {
          name: "yaml-x",
          version: "1.0",
          filename,
          url: `https://files.pythonhosted.org/packages/aa/bb/${filename}`,
          sha256: digest,
          bytes: body.length,
          tags: ["cp312"],
        },
      ],
    };
    let calls = 0;
    const result = await wheelhouse.stageWheelhouse({
      lock,
      requirementsText: "yaml-x>=1.0\n",
      cacheDir: path.join(dir, "cache"),
      stageDir: path.join(dir, "out"),
      pipCacheDirs: [pipDir],
      fetchImpl: async () => {
        calls += 1;
        return { body };
      },
    });
    expect(result.wheels).toBe(1);
    expect(calls).toBe(0);
  });
});

describe("the wheelhouse lock is refreshed by a local build only", () => {
  const lockFile = () => {
    const file = path.join(temp(), "lock.json");
    writeFileSync(file, JSON.stringify({ schema: 1, checked: "2026-12-04", wheels: [] }));
    return file;
  };
  const now = new Date("2026-12-06T10:00:00Z");

  it("rewrites a lock older than a day and records the new checked date", async () => {
    let wrote = 0;
    const result = await wheelhouse.refreshLockIfStale({
      file: lockFile(),
      env: {},
      now,
      write: async () => {
        wrote += 1;
        return { checked: "2026-12-06" };
      },
    });
    expect(result).toMatchObject({ refreshed: true, checked: "2026-12-06" });
    expect(wrote).toBe(1);
  });

  it("keeps the committed lock on hosted CI, offline, switched off, fresh, or when PyPI cannot be read", async () => {
    const write = async () => {
      throw new Error("no network\nmore");
    };
    for (const env of [
      { CI: "true" },
      { GITHUB_ACTIONS: "true" },
      { FRIDAY_OFFLINE: "1" },
      { FRIDAY_WHEELHOUSE: "0" },
      { FRIDAY_WHEELHOUSE_REFRESH: "0" },
    ]) {
      const result = await wheelhouse.refreshLockIfStale({ file: lockFile(), env, now, write });
      expect(result.refreshed).toBe(false);
    }
    const fresh = lockFile();
    expect(
      (
        await wheelhouse.refreshLockIfStale({
          file: fresh,
          env: {},
          now: new Date("2026-12-04T20:00:00Z"),
          write,
        })
      ).reason,
    ).toBe("checked within a day");
    const failed = await wheelhouse.refreshLockIfStale({ file: lockFile(), env: {}, now, write });
    expect(failed).toMatchObject({ refreshed: false, checked: "2026-12-04" });
    expect(failed.reason).toContain("could not read PyPI (no network)");
  });

  it("finds the interpreter like setup and Doctor do, never a bare 'python' on Windows when one exists", () => {
    const venvExe = "C:\\FRIDAY\\runtime\\.venv\\Scripts\\python.exe";
    const found = "C:\\Users\\o\\AppData\\Local\\Programs\\Python\\Python314\\python.exe";
    const named = "D:\\py\\python.exe";
    const calls: string[] = [];
    const venv = () => {
      calls.push("venv");
      return venvExe;
    };
    const discover = () => {
      calls.push("discover");
      return found;
    };
    const has = (list: string[]) => (file: string) => list.includes(file);
    const pick = (o: Record<string, unknown>) =>
      wheelhouse.resolvePython({ venv, discover, platform: "win32", ...o });
    // An existing FRIDAY_PYTHON wins; a stale one is ignored.
    expect(pick({ env: { FRIDAY_PYTHON: named }, exists: has([named, venvExe]) })).toBe(named);
    expect(pick({ env: { FRIDAY_PYTHON: "D:\\gone\\python.exe" }, exists: has([venvExe]) })).toBe(
      venvExe,
    );
    // The kernel venv comes next, only while its file exists, and then nothing is probed.
    calls.length = 0;
    expect(pick({ env: {}, exists: has([venvExe]) })).toBe(venvExe);
    expect(calls).toEqual(["venv"]);
    // No venv: the first discovered interpreter on Windows.
    expect(pick({ env: {}, exists: has([]) })).toBe(found);
    // Nothing at all on Windows: no answer, never the bare command that ends in ENOENT.
    expect(pick({ env: {}, exists: has([]), discover: () => "" })).toBe("");
    for (const exists of [has([venvExe]), has([])])
      expect(pick({ env: {}, exists })).not.toBe("python");
    // Elsewhere the last resort stays python3, and discovery is a Windows step only.
    calls.length = 0;
    expect(pick({ env: {}, exists: has([]), platform: "linux" })).toBe("python3");
    expect(calls).toEqual(["venv"]);
    // A failing lookup is a miss, not a crash.
    expect(
      pick({
        env: {},
        exists: has([]),
        venv: () => {
          throw new Error("no runtime");
        },
        discover: () => {
          throw new Error("no probe");
        },
      }),
    ).toBe("");
  });

  it("skips the refresh with a reason when no Python is found, and hands the found one to the writer", async () => {
    let wrote = 0;
    const missing = await wheelhouse.refreshLockIfStale({
      file: lockFile(),
      env: {},
      now,
      resolve: () => "",
      write: async () => {
        wrote += 1;
        return { checked: "2026-12-06" };
      },
    });
    expect(missing).toMatchObject({
      refreshed: false,
      reason: "no Python found to read PyPI with",
      checked: "2026-12-04",
    });
    expect(wrote).toBe(0);
    const seen: unknown[] = [];
    const ok = await wheelhouse.refreshLockIfStale({
      file: lockFile(),
      env: { FRIDAY_PYTHON: "py-named" },
      now,
      resolve: ({ env }: { env: Record<string, string> }) => env["FRIDAY_PYTHON"],
      write: async (o: { python?: string }) => {
        seen.push(o.python);
        return { checked: "2026-12-06" };
      },
    });
    expect(ok.refreshed).toBe(true);
    expect(seen).toEqual(["py-named"]);
    // Hosted CI is decided before any interpreter is looked for.
    let looked = 0;
    const ci = await wheelhouse.refreshLockIfStale({
      file: lockFile(),
      env: { CI: "true" },
      now,
      resolve: () => {
        looked += 1;
        return "";
      },
    });
    expect(ci.reason).toBe("hosted CI keeps the committed lock");
    expect(looked).toBe(0);
  });
});

describe("the wheelhouse lock is read from PyPI at most once a day, by the full time of the last read", () => {
  const lockAt = (checked: string, extra: Record<string, unknown> = {}) => {
    const dir = temp();
    const file = path.join(dir, "lock.json");
    writeFileSync(
      file,
      JSON.stringify({
        schema: 1,
        checked,
        platform: "win_amd64",
        pythonTags: ["cp312"],
        wheels: [
          { filename: "a-1-py3-none-any.whl", sha256: "a".repeat(64), bytes: 5, tags: ["cp312"] },
        ],
        ...extra,
      }),
    );
    return { file, checked: path.join(dir, "checked.json") };
  };
  const refused = async () => {
    throw new Error("PyPI must not be read");
  };

  it("a lock read at 23:25Z is still fresh at 00:25Z the next day (the day changed, the hour did not)", async () => {
    const { file, checked } = lockAt("2026-12-18");
    expect(
      wheelhouse.recordChecked(wheelhouse.readLock(file), {
        file: checked,
        now: new Date("2026-12-18T23:25:00Z"),
      }),
    ).toBe(true);
    const result = await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now: new Date("2026-12-19T00:25:00Z"),
      write: refused,
    });
    expect(result).toMatchObject({ refreshed: false, reason: "checked within a day" });
  });

  it("with no recorded time the end of the checked day counts, never its midnight", async () => {
    const { file, checked } = lockAt("2026-12-18");
    const fresh = await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now: new Date("2026-12-19T00:25:00Z"),
      write: refused,
    });
    expect(fresh.reason).toBe("checked within a day");
    let wrote = 0;
    const stale = await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now: new Date("2026-12-20T00:00:01Z"),
      write: async () => {
        wrote += 1;
        return { checked: "2026-12-20" };
      },
    });
    expect(stale.refreshed).toBe(true);
    expect(wrote).toBe(1);
  });

  it("a recorded read older than a day is stale, and a record of another lock or day is not trusted", async () => {
    const { file, checked } = lockAt("2026-12-18");
    const lock = wheelhouse.readLock(file);
    let wrote = 0;
    const write = async () => {
      wrote += 1;
      return { checked: "2026-12-19" };
    };
    wheelhouse.recordChecked(lock, { file: checked, now: new Date("2026-12-18T01:00:00Z") });
    expect(
      (
        await wheelhouse.refreshLockIfStale({
          file,
          checkedFile: checked,
          env: {},
          now: new Date("2026-12-19T02:00:00Z"),
          write,
        })
      ).refreshed,
    ).toBe(true);
    // A record written for other wheels says nothing about this lock: the end of its day decides.
    wheelhouse.recordChecked(
      { ...lock, wheels: [{ ...lock.wheels[0], sha256: "b".repeat(64) }] },
      { file: checked, now: new Date("2026-12-25T00:00:00Z") },
    );
    expect(
      (
        await wheelhouse.refreshLockIfStale({
          file,
          checkedFile: checked,
          env: {},
          now: new Date("2026-12-25T01:00:00Z"),
          write,
        })
      ).refreshed,
    ).toBe(true);
    expect(wrote).toBe(2);
  });

  it("a successful refresh records the time of the read beside the lock", async () => {
    const { file, checked } = lockAt("2026-12-10");
    const now = new Date("2026-12-18T23:25:00Z");
    await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now,
      write: async () => ({ checked: "2026-12-18" }),
    });
    expect(wheelhouse.readChecked(checked)).toMatchObject({ at: now.toISOString() });
    // The committed lock's record lives in the gitignored .cache folder; any other lock keeps its record beside it.
    expect(wheelhouse.checkedFileFor(wheelhouse.LOCK_FILE)).toBe(
      path.join(root, ".cache", "wheelhouse-checked.json"),
    );
    expect(wheelhouse.checkedFileFor(file)).toBe(`${file}.checked.json`);
  });

  it("the lock identity ignores the checked day and the upload times, and follows every wheel field", () => {
    const base = {
      checked: "2026-12-01",
      pythonTags: ["cp313", "cp312"],
      wheels: [
        { filename: "b.whl", sha256: "b".repeat(64), bytes: 2, tags: ["cp312"], uploaded: "x" },
        { filename: "a.whl", sha256: "a".repeat(64), bytes: 1, tags: ["cp313", "cp312"] },
      ],
    };
    const id = wheelhouse.lockIdentity(base);
    expect(
      wheelhouse.lockIdentity({
        ...base,
        checked: "2026-12-19",
        pythonTags: ["cp312", "cp313"],
        wheels: [...base.wheels].reverse().map((w) => ({ ...w, uploaded: "y" })),
      }),
    ).toBe(id);
    for (const change of [
      { sha256: "c".repeat(64) },
      { bytes: 3 },
      { filename: "c.whl" },
      { tags: ["cp314"] },
    ])
      expect(
        wheelhouse.lockIdentity({
          ...base,
          wheels: [{ ...base.wheels[0], ...change }, base.wheels[1]],
        }),
      ).not.toBe(id);
  });
});

describe("a PyPI read that names the same wheels leaves the lock file as it is", () => {
  const digest = "d".repeat(64);
  // A pip that writes its --report for one wheel, and a PyPI JSON that lists it.
  const fakePip =
    (calls: Array<{ args: string[]; opts: Record<string, unknown> }>, sha = digest) =>
    (_python: string, args: string[], opts: Record<string, unknown>) => {
      calls.push({ args, opts });
      const report = String(args[args.indexOf("--report") + 1]);
      writeFileSync(
        report,
        JSON.stringify({
          install: [
            {
              metadata: { name: "pkg", version: "1.0" },
              download_info: {
                url: "https://files.pythonhosted.org/packages/pkg-1.0-py3-none-any.whl",
                archive_info: { hashes: { sha256: sha } },
              },
            },
          ],
        }),
      );
      return { status: 0 };
    };
  const pypiFor =
    (sha = digest) =>
    async () => ({
      urls: [
        {
          filename: "pkg-1.0-py3-none-any.whl",
          digests: { sha256: sha },
          size: 10,
          upload_time_iso_8601: "2026-01-01T00:00:00Z",
        },
      ],
    });
  const write = (o: Record<string, unknown>) =>
    wheelhouse.writeLockFromPypi({ tags: ["cp312"], python: "py", ...o });

  it("writes a new answer, then leaves the bytes untouched when the next answer is the same", async () => {
    const file = path.join(temp(), "lock.json");
    const calls: Array<{ args: string[]; opts: Record<string, unknown> }> = [];
    const first = await write({
      file,
      now: new Date("2026-12-18T10:00:00Z"),
      spawn: fakePip(calls),
      fetchJson: pypiFor(),
    });
    expect(first.unchanged).toBeUndefined();
    const before = readFileSync(file);
    expect(JSON.parse(before.toString()).checked).toBe("2026-12-18");
    const second = await write({
      file,
      now: new Date("2026-12-20T10:00:00Z"),
      spawn: fakePip(calls),
      fetchJson: pypiFor(),
    });
    expect(second).toMatchObject({ unchanged: true, checked: "2026-12-18" });
    expect(readFileSync(file).equals(before)).toBe(true);
    // A new upload (another digest) is a real change and is written.
    const other = "e".repeat(64);
    await write({
      file,
      now: new Date("2026-12-21T10:00:00Z"),
      spawn: fakePip(calls, other),
      fetchJson: pypiFor(other),
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      checked: "2026-12-21",
      wheels: [{ sha256: other }],
    });
  });

  it("refreshLockIfStale says 'PyPI unchanged', records the read, and the next run an hour later reads nothing", async () => {
    const dir = temp();
    const file = path.join(dir, "lock.json");
    const checked = path.join(dir, "checked.json");
    const calls: Array<{ args: string[]; opts: Record<string, unknown> }> = [];
    await write({
      file,
      now: new Date("2026-12-10T10:00:00Z"),
      spawn: fakePip(calls),
      fetchJson: pypiFor(),
    });
    const before = readFileSync(file);
    const now = new Date("2026-12-18T23:25:00Z");
    const result = await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now,
      resolve: () => "py",
      write: (o: Record<string, unknown>) =>
        write({ ...o, spawn: fakePip(calls), fetchJson: pypiFor() }),
    });
    expect(result).toMatchObject({
      refreshed: false,
      reason: "PyPI unchanged",
      checked: "2026-12-10",
    });
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(wheelhouse.readChecked(checked)).toMatchObject({
      at: now.toISOString(),
      checked: "2026-12-10",
    });
    const asked = calls.length;
    const later = await wheelhouse.refreshLockIfStale({
      file,
      checkedFile: checked,
      env: {},
      now: new Date("2026-12-19T00:25:00Z"),
      resolve: () => "py",
      write: (o: Record<string, unknown>) =>
        write({ ...o, spawn: fakePip(calls), fetchJson: pypiFor() }),
    });
    expect(later.reason).toBe("checked within a day");
    expect(calls.length).toBe(asked);
  });
});

describe("the lock refresh is bounded in time", () => {
  const lockFile = () => {
    const file = path.join(temp(), "lock.json");
    writeFileSync(file, JSON.stringify({ schema: 1, checked: "2026-12-04", wheels: [] }));
    return file;
  };

  it("pip runs with a time limit, a hard kill and its own per-connection limits", async () => {
    const seen: Array<{ args: string[]; opts: Record<string, unknown> }> = [];
    await expect(
      wheelhouse.writeLockFromPypi({
        file: lockFile(),
        tags: ["cp312"],
        python: "py",
        spawn: (_p: string, args: string[], opts: Record<string, unknown>) => {
          seen.push({ args, opts });
          return { status: 1 };
        },
      }),
    ).rejects.toThrow(/pip could not resolve the cp312 wheels \(exit 1\)/);
    expect(seen[0]?.opts).toMatchObject({ timeout: 180_000, killSignal: "SIGKILL" });
    expect(seen[0]?.args.join(" ")).toContain("--timeout 30 --retries 2");
  });

  it("a pip that times out keeps the lock and says why", async () => {
    const file = lockFile();
    const before = readFileSync(file);
    const result = await wheelhouse.refreshLockIfStale({
      file,
      env: {},
      now: new Date("2026-12-06T10:00:00Z"),
      resolve: () => "py",
      write: (o: Record<string, unknown>) =>
        wheelhouse.writeLockFromPypi({
          ...o,
          tags: ["cp312"],
          spawn: () => ({
            error: { code: "ETIMEDOUT", message: "spawnSync py ETIMEDOUT" },
            status: null,
          }),
        }),
    });
    expect(result).toMatchObject({ refreshed: false, checked: "2026-12-04" });
    expect(result.reason).toBe(
      "could not read PyPI (pip could not resolve the cp312 wheels (no answer in 180s))",
    );
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("a read that runs past the overall deadline keeps the lock", async () => {
    const file = lockFile();
    const before = readFileSync(file);
    const result = await wheelhouse.refreshLockIfStale({
      file,
      env: {},
      now: new Date("2026-12-06T10:00:00Z"),
      deadlineMs: 20,
      write: () => new Promise(() => {}),
    });
    expect(result.refreshed).toBe(false);
    expect(result.reason).toBe("could not read PyPI (no answer in 0s)");
    expect(readFileSync(file).equals(before)).toBe(true);
    // The writer itself stops before it writes once the deadline has passed.
    await expect(
      wheelhouse.writeLockFromPypi({
        file,
        tags: ["cp312"],
        python: "py",
        deadline: 0,
        spawn: () => {
          throw new Error("pip must not start after the deadline");
        },
      }),
    ).rejects.toThrow("the time for reading PyPI ran out");
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("the overall deadline counts the pip reads too, which run synchronously inside the writer call", async () => {
    const file = lockFile();
    const before = readFileSync(file);
    const began = Date.now();
    const result = await wheelhouse.refreshLockIfStale({
      file,
      env: {},
      now: new Date("2026-12-06T10:00:00Z"),
      deadlineMs: 300,
      write: () => {
        // A blocking pip read of 300 ms, then an answer that never comes.
        const until = Date.now() + 300;
        while (Date.now() < until) {
          /* busy, like spawnSync */
        }
        return new Promise(() => {});
      },
    });
    expect(result.refreshed).toBe(false);
    expect(result.reason).toBe("could not read PyPI (no answer in 0s)");
    // The deadline started before the blocking read: it ends near 300 ms, not 300 ms after the read.
    expect(Date.now() - began).toBeLessThan(550);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("the release JSONs are read a few at a time, in order", async () => {
    let running = 0;
    let most = 0;
    const out = await wheelhouse.mapLimited(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      5,
      async (n: number) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 2));
        running -= 1;
        return n * 2;
      },
    );
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]);
    expect(most).toBe(5);
  });
});

describe("the newest Python package seen at the last check is recorded", () => {
  it("stores and reads it beside the day stamps without disturbing them", () => {
    const dir = temp();
    policy.markChecked("python-packages", { root: dir, now: 1000 });
    policy.recordNewest("python-packages", { numpy: "2.5.5" }, { root: dir });
    expect(policy.readNewest("python-packages", { root: dir })).toEqual({ numpy: "2.5.5" });
    expect(policy.readNewest("other", { root: dir })).toEqual({});
    expect(policy.due("python-packages", { root: dir, env: {}, now: 2000 })).toBe(false);
  });

  it("prints one line from the record with no extra network, and records the answer of a check that ran", () => {
    const source = readFileSync(path.join(root, "scripts", "setup-python.cjs"), "utf8");
    const report = source.slice(source.indexOf("function reportNewestSeen"));
    expect(report).toContain("is out");
    expect(report).toContain(
      "updates are switched off here (CI, offline or FRIDAY_SETUP_UPDATE=0)",
    );
    // Only a run that checked (upgradeTried) asks pip; the other reads the record.
    expect(report).toMatch(/if \(upgradeTried\) \{[\s\S]*?--outdated/);
    expect(source).toContain("PIP_CACHE_DIR");
  });
});

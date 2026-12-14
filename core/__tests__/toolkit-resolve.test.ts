/**
 * The agent toolkit keeps CHOICES in config (which tool, which asset family, silent switches, tier) and never a
 * version, address or hash: every install record names a `source` (a row of config/tool-sources or an inline spec of
 * the same shape) and the pin resolver answers the rest at run time. The run resolves each wanted tool once per run id,
 * keeps what is current, updates what is older through withRollback (health = the tool's own probe) and puts the
 * previous copy back when the new one fails its check. Resolver and toolchain are stubs: no network, no PC.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const realResolver = require_(path.join(root, "electron/pin-resolver.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));
const extensions = require_(path.join(root, "config/install-extensions.json"));
const versions = require_(path.join(root, "config/toolchain-versions.json"));

type Install = {
  source?: unknown;
  fallbacks?: unknown[];
  version?: unknown;
  pip?: unknown;
  url?: unknown;
  archiveBin?: unknown;
  bytes?: unknown;
  sizeHint?: unknown;
  fetchPolicy?: unknown;
  [key: string]: unknown;
};
type Entry = { id: string; install?: Install };
const all = [...manifest.prefetch, ...manifest.onDemand, ...(manifest.pending || [])] as Entry[];
const records = all.filter((entry) => entry.install);
const sourcesDir = path.join(root, "config/tool-sources");
const fileRows = () => vendor.loadToolSources({ dir: sourcesDir, fs: require_("node:fs") }).rows;

describe("the install records keep no version, address or hash", () => {
  it("has no 64-hex sha256 literal in either file", () => {
    const text = JSON.stringify(manifest) + JSON.stringify(extensions);
    expect(/"sha256"\s*:\s*"[0-9a-fA-F]{64}"/.test(text)).toBe(false);
    expect(records.every((entry) => !("sha256" in (entry.install as Install)))).toBe(true);
  });

  it("has no version literal, no pip == pin and no address with a release number in an install record", () => {
    expect(records.length).toBeGreaterThanOrEqual(12);
    for (const entry of records) {
      const install = entry.install as Install;
      expect(install.version, entry.id).toBeUndefined();
      expect(String(install.pip ?? ""), entry.id).not.toContain("==");
      expect(String(install.url ?? ""), entry.id).not.toMatch(/\d+\.\d+\.\d+/);
      expect(String(install.archiveBin ?? ""), entry.id).not.toMatch(/\d+\.\d+\.\d+/);
      expect(install.bytes, entry.id).toBeUndefined();
      expect(Number(install.sizeHint), entry.id).toBeGreaterThan(0);
    }
  });

  it("names a source for every record: a tool-sources row, or an inline spec the validator accepts", () => {
    const rows = fileRows();
    for (const entry of records) {
      const source = (entry.install as Install).source;
      expect(source, entry.id).toBeTruthy();
      if (typeof source === "string") {
        expect(rows[source], `${entry.id} -> row ${source}`).toBeTruthy();
      } else {
        const checked = vendor.validateToolSourceFile({ version: 1, rows: { [entry.id]: source } });
        expect(checked.errors, entry.id).toEqual([]);
        expect(Object.keys(checked.rows), entry.id).toEqual([entry.id]);
      }
    }
  });

  it("keeps CUDA Toolkit official-only and notify-only (no official installer digest)", () => {
    const cuda = all.find((entry) => entry.id === "CUDA Toolkit") as Entry;
    expect((cuda.install as Install).fetchPolicy).toBe("official-only");
    expect(fileRows()["CUDA Toolkit"]?.["notifyOnly"]).toBe(true);
    expect(toolkit.officialOnly(cuda)).toBe(true);
    const fd = all.find((entry) => entry.id === "fd") as Entry;
    expect(toolkit.officialOnly(fd)).toBe(false);
  });
});

describe("tool-sources rows the other packets name", () => {
  it("has the three tessdata rows as github-commit on the tessdata repositories", () => {
    const rows = fileRows();
    const want = {
      "Tesseract data fast hin": ["tesseract-ocr/tessdata_fast", "hin.traineddata"],
      "Tesseract data best hin": ["tesseract-ocr/tessdata_best", "hin.traineddata"],
      "Tesseract data best eng": ["tesseract-ocr/tessdata_best", "eng.traineddata"],
    } as const;
    for (const [id, [repo, file]] of Object.entries(want)) {
      const row = rows[id];
      expect(row, id).toBeTruthy();
      expect(row.sources[0]).toMatchObject({ kind: "github-commit", repo, path: file });
      expect(row.notifyOnly, id).toBe(false);
      // A hash lives only in the repo-held knownGood: an immutable commit address, a 64-hex SHA-256, a size and the
      // git blob id. The sources themselves name no commit and no hash (the newest commit is read at run time).
      const { knownGood, ...rest } = row;
      expect(JSON.stringify(rest), id).not.toMatch(/[0-9a-f]{40}|"sha256"/);
      if (knownGood) {
        expect(knownGood.version, id).toMatch(/^[0-9a-f]{40}$/);
        expect(knownGood.url, id).toBe(
          `https://raw.githubusercontent.com/${repo}/${knownGood.version}/${file}`,
        );
        expect(knownGood.sha256, id).toMatch(/^[0-9a-f]{64}$/);
        expect(knownGood.size, id).toBeGreaterThan(0);
        expect(knownGood.gitBlob, id).toMatch(/^[0-9a-f]{40}$/);
      }
    }
  });

  it("gives Tesseract OCR an authenticode publisher and a source that skips a tag without the installer", () => {
    const row = fileRows()["Tesseract OCR"];
    expect(row.verify.authenticode.publisher).toMatch(/Mannheim/);
    expect(row.sources[0]).toMatchObject({
      kind: "github-releases",
      repo: "tesseract-ocr/tesseract",
    });
    expect(String(row.sources[0].asset)).toContain("tesseract-ocr-w64-setup");
    // the version comes from the setup's own file name, so a tag that only carries sources is never taken
    expect(String(row.sources[0].versionFromAsset)).toContain("tesseract-ocr-w64-setup-");
    expect(
      new RegExp(String(row.sources[0].versionFromAsset)).exec(
        "tesseract-ocr-w64-setup-5.5.3.20260724.exe",
      )?.[1],
    ).toBe("5.5.3.20260724");
  });

  it("names an official-digest source for the bundled rows and keeps them notify-only in the Install Manager", () => {
    const rows = fileRows();
    // notifyOnly is the Install Manager's "bundled runtime never changes at run time" invariant; the pin resolver
    // ignores it, so the build-time packs read these rows for their version, address and checksum.
    for (const id of [
      "whisper.cpp",
      "Electron",
      "FRIDAY Python embed",
      "FRIDAY pip bootstrap",
      "FRIDAY Node",
      "CUDA Toolkit",
    ])
      expect(rows[id].notifyOnly, id).toBe(true);
    expect(rows["whisper.cpp"].sources[0]).toMatchObject({
      kind: "github-releases",
      repo: "ggml-org/whisper.cpp",
    });
    expect(rows["Electron"].sources[0]).toMatchObject({
      kind: "github-releases",
      repo: "electron/electron",
    });
    expect(rows["FRIDAY Python embed"].sources[0]).toMatchObject({
      kind: "python-windows",
      company: "PythonEmbed",
    });
    expect(rows["FRIDAY Python embed"].sources[0]).not.toHaveProperty("never");
    // The Node row writes its line as the placeholder {nodeLine}, filled from config/toolchain-versions.json at load time.
    expect(rows["FRIDAY Node"].sources[0]).toMatchObject({
      kind: "node-dist",
      lts: true,
      line: versions.nodeLine,
    });
    expect(JSON.stringify(rows["FRIDAY Node"])).toContain(`latest-v${versions.nodeLine}.x`);
    expect(JSON.stringify(rows["FRIDAY Node"])).not.toMatch(/\{nodeLine\}|v22|"22"|22\\./);
    expect(rows["FRIDAY pip bootstrap"].sources[0]).toMatchObject({
      kind: "pypi-json",
      pkg: "pip",
    });
  });

  it("keeps no version literal in a row, only checked dates", () => {
    for (const [id, row] of Object.entries(fileRows()) as [string, { version?: unknown }][])
      expect(row.version, id).toBeUndefined();
  });

  it("every exe or msi row is digest-backed, names its publisher, or only notifies", () => {
    const bad: string[] = [];
    const check = (id: string, row: Record<string, any>) => {
      const download = row["download"] || {};
      if (!["exe", "msi", "msix"].includes(download.archive)) return;
      if (row["notifyOnly"] === true) return;
      const url = String(download.digestUrl || "");
      const official = url !== "" && !/ScoopInstaller|chocolatey/i.test(url);
      const publisher = String(row["verify"]?.authenticode?.publisher || "");
      if (!official && !publisher) bad.push(id);
    };
    for (const [id, row] of Object.entries(fileRows())) check(id, row as Record<string, any>);
    for (const entry of records) {
      const source = (entry.install as Install).source;
      if (source && typeof source === "object") check(entry.id, source as Record<string, any>);
    }
    expect(bad).toEqual([]);
  });
});

describe("the toolkit run resolves, keeps, updates and rolls back", () => {
  let dir = "";
  const win = (extra: Record<string, unknown> = {}) => ({
    platform: "win32",
    env: { CI: "", GITHUB_ACTIONS: "", FRIDAY_RUN_ID: "setup-run00001" },
    ledger: toolkit.memoryLedger(),
    ...extra,
  });
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "toolkit-resolve-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const prefetchIds = () => manifest.prefetch.map((row: { id: string }) => row.id) as string[];

  /** Every default tool installed at 1.0.0 (fd at `fd`), a job log, and a probe that can be made to fail after a job. */
  function fakeToolchain(fd: string, { brokenAfterJob = false } = {}) {
    const jobs: { id: string; action: string }[] = [];
    let afterJob = false;
    return {
      jobs,
      detectTools: async () => ({
        tools: prefetchIds().map((id) => ({
          id,
          installed: true,
          version:
            id === "fd"
              ? afterJob && brokenAfterJob
                ? ""
                : fd
              : id === ".NET SDK"
                ? "10.0.100"
                : "1.0.0",
        })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async (job: { id: string; action: string }, emit: (e: unknown) => void) => {
        jobs.push(job);
        afterJob = true;
        emit({ id: job.id, progress: 100 });
        return { ok: true };
      },
    };
  }

  /** The real withRollback and stamps on a temp root; only `resolve` is a stub that counts its calls. */
  function resolverAnswering(latest: Record<string, string>) {
    const calls: string[] = [];
    return {
      calls,
      ...realResolver,
      resolve: async (spec: unknown) => {
        const id = typeof spec === "string" ? spec : (spec as { id: string }).id;
        calls.push(id);
        const version = latest[id];
        return version
          ? { ok: true, id, version, url: null, sha256: null, digestSource: "none", action: "none" }
          : { ok: false, id, version: null, reason: "offline" };
      },
    };
  }

  it("a current tool is KEPT: no job, no download", async () => {
    const stub = fakeToolchain("10.5.2");
    const resolver = resolverAnswering({ fd: "10.5.2" });
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit(dir, {
      ...win(),
      toolchain: stub,
      pinResolver: resolver,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs.map((j) => j.id)).not.toContain("fd");
    expect(rows.find((r: { id: string }) => r.id === "fd")).toMatchObject({
      ok: true,
      downloaded: false,
    });
    expect(resolver.calls).toContain("fd");
    // A current tool is reused without a line of its own; the closing count carries it.
    expect(lines.join("\n")).not.toMatch(/fd +\[#+\] +KEPT/);
    expect(lines.join("\n")).toMatch(/\d+ reused/);
    const loud: string[] = [];
    await toolkit.prefetchToolkit(dir, {
      ...win({
        env: { CI: "", GITHUB_ACTIONS: "", FRIDAY_RUN_ID: "setup-run00001", FRIDAY_VERBOSE: "1" },
      }),
      toolchain: fakeToolchain("10.5.2"),
      pinResolver: resolverAnswering({ fd: "10.5.2" }),
      log: (l: string) => loud.push(l),
    });
    expect(loud.join("\n")).toMatch(/fd +\[#+\] +KEPT/);
  });

  it("an older tool is UPDATED through withRollback and the install is recorded", async () => {
    const stub = fakeToolchain("10.4.0");
    const resolver = resolverAnswering({ fd: "10.5.2" });
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit(dir, {
      ...win(),
      toolchain: stub,
      pinResolver: resolver,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toContainEqual(expect.objectContaining({ id: "fd", action: "update" }));
    expect(rows.find((r: { id: string }) => r.id === "fd")).toMatchObject({
      ok: true,
      downloaded: true,
    });
    expect(realResolver.stampOf("fd", { root: dir })).toMatchObject({
      version: "10.5.2",
      previous: { version: "10.4.0" },
    });
    expect(lines.join("\n")).toMatch(/fd +\[#+\] +DONE/);
  });

  it("a failed health check puts the previous copy back: KEPT and a notice", async () => {
    const stub = fakeToolchain("10.4.0", { brokenAfterJob: true });
    const resolver = resolverAnswering({ fd: "10.5.2" });
    const restored: unknown[] = [];
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit(dir, {
      ...win(),
      toolchain: stub,
      pinResolver: resolver,
      rollback: {
        snapshot: async () => "copy-of-10.4.0",
        restore: async (t: unknown) => restored.push(t),
      },
      log: (l: string) => lines.push(l),
    });
    expect(restored).toEqual(["copy-of-10.4.0"]);
    expect(rows.find((r: { id: string }) => r.id === "fd")).toMatchObject({
      ok: true,
      downloaded: false,
      kept: true,
    });
    const text = lines.join("\n");
    expect(text).toContain("fd 10.5.2 failed its health check");
    expect(text).toContain("10.4.0 restored");
    expect(realResolver.stampOf("fd", { root: dir })?.version).not.toBe("10.5.2");
  });

  it("a restore that cannot run is FAILED, never a silent success", async () => {
    const stub = fakeToolchain("10.4.0", { brokenAfterJob: true });
    const rows = await toolkit.prefetchToolkit(dir, {
      ...win(),
      toolchain: stub,
      pinResolver: resolverAnswering({ fd: "10.5.2" }),
      rollback: {
        snapshot: async () => "copy",
        restore: async () => {
          throw new Error("disk full");
        },
      },
      log: () => undefined,
    });
    expect(rows.find((r: { id: string }) => r.id === "fd")).toMatchObject({ ok: false });
  });

  it("an offline resolver leaves the installed copy alone and fails nothing", async () => {
    const stub = fakeToolchain("10.4.0");
    const rows = await toolkit.prefetchToolkit(dir, {
      ...win(),
      toolchain: stub,
      pinResolver: resolverAnswering({}),
      log: () => undefined,
    });
    expect(stub.jobs.map((j) => j.id)).not.toContain("fd");
    expect(rows.find((r: { id: string }) => r.id === "fd")).toMatchObject({ ok: true });
  });

  it("--no-update asks the resolver nothing when this run id already resolved the tool", async () => {
    mkdirSync(path.join(dir, "cache"), { recursive: true });
    const entry = (version: string) => ({
      resolvedAt: 1,
      runId: "setup-run00001",
      result: {
        ok: true,
        version,
        url: null,
        sha256: null,
        digestSource: "none",
        source: "github-releases",
      },
    });
    writeFileSync(
      path.join(dir, "cache", "resolved.json"),
      JSON.stringify({ schema: 1, entries: { fd: entry("10.5.2"), bat: entry("0.9.0") } }),
    );
    const stub = fakeToolchain("10.4.0");
    const resolver = resolverAnswering({
      fd: "99.0.0",
      bat: "99.0.0",
      "Android Platform Tools (adb)": "1.0.0",
    });
    await toolkit.prefetchToolkit(dir, {
      ...win({
        env: {
          CI: "",
          GITHUB_ACTIONS: "",
          FRIDAY_RUN_ID: "setup-run00001",
          FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE: "1",
        },
      }),
      toolchain: stub,
      pinResolver: resolver,
      log: () => undefined,
    });
    expect(resolver.calls).not.toContain("fd");
    expect(resolver.calls).not.toContain("bat");
    // the cached answer still drives the plan: fd 10.4.0 is older than the cached 10.5.2
    expect(stub.jobs).toContainEqual(expect.objectContaining({ id: "fd", action: "update" }));
    // an installed tool nobody resolved in this run is not asked either (Doctor and the build repair, they do not check)
    expect(resolver.calls).not.toContain("Android Platform Tools (adb)");
    expect(resolver.calls).toEqual([]);
  });

  it("--no-update still asks the resolver about a tool that is not installed (it has to be fetched)", async () => {
    const stub = fakeToolchain("10.5.2");
    const detect = stub.detectTools;
    stub.detectTools = async () => ({
      tools: (await detect()).tools.map((tool) =>
        tool.id === "fzf" ? { ...tool, installed: false, version: "" } : tool,
      ),
    });
    const resolver = resolverAnswering({ fzf: "9.9.9", fd: "99.0.0" });
    await toolkit.prefetchToolkit(dir, {
      ...win({
        env: {
          CI: "",
          GITHUB_ACTIONS: "",
          FRIDAY_RUN_ID: "setup-run00001",
          FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE: "1",
        },
      }),
      toolchain: stub,
      pinResolver: resolver,
      log: () => undefined,
    });
    expect(stub.jobs).toContainEqual(expect.objectContaining({ id: "fzf", action: "install" }));
    expect(resolver.calls).toContain("fzf");
    expect(resolver.calls).not.toContain("fd");
  });

  it("--no-update no longer switches updates off; it only reuses this run's answers", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-toolkit.cjs"), "utf8");
    expect(source).toContain('"--no-update"');
    expect(source).toContain("FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE");
    expect(source).not.toMatch(/--no-update[^\n]*\n[^\n]*FRIDAY_PREFETCH_TOOLKIT_UPDATE = "0"/);
  });
});

describe("an update goes past a winget that lags upstream (yt-dlp, scrcpy)", () => {
  const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
  const fallback = {
    url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe",
  };
  const SHA = "4ecf269c".padEnd(64, "0");
  const resolved = {
    ok: true,
    version: "2026.12.12",
    url: fallback.url,
    sha256: SHA,
    source: "github-releases",
  };
  const lag = { upToDate: true, probe: { version: "2026.12.06" } };
  const beyond = (over: Record<string, unknown> = {}) =>
    toolchain.resolvedUpdateBeyondWinget({
      action: "update",
      last: lag,
      resolved,
      fallback,
      ...over,
    });

  it("takes the resolver's newer release, with the digest it published, after winget's 'nothing newer'", () => {
    expect(beyond()).toMatchObject({ version: "2026.12.12", sha256: SHA });
    expect(
      beyond({
        last: { outsideWinget: true, probe: { version: "5.0.1" } },
        resolved: { ...resolved, version: "5.1" },
      }),
    ).toMatchObject({ version: "5.1" });
  });
  it("leaves the old line alone when the resolver failed, gave no digest, or gave nothing newer", () => {
    expect(beyond({ resolved: { ok: false, reason: "offline" } })).toBeNull();
    expect(beyond({ resolved: { ...resolved, sha256: "" } })).toBeNull();
    expect(beyond({ resolved: { ...resolved, sha256: "abc" } })).toBeNull();
    expect(beyond({ resolved: { ...resolved, version: "2026.12.06" } })).toBeNull();
    expect(beyond({ resolved: { ...resolved, action: "reuse" } })).toBeNull();
    expect(beyond({ fallback: null })).toBeNull();
    expect(beyond({ action: "install" })).toBeNull();
    expect(beyond({ last: { upToDate: false, probe: { version: "1" } } })).toBeNull();
  });
  it("the ladder sets keptCurrent so the digest-checked vendor installer runs and a failure keeps the old copy", () => {
    const src = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const at = src.indexOf(
      "resolvedUpdateBeyondWinget({ action, last, resolved: resolvedRoad, fallback })",
    );
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 900)).toContain("keptCurrent = finished");
    expect(src).toContain(
      "[tryPackageManager, tryVendorInstaller, tryDataFileInstaller, tryAlternateManagers]",
    );
  });
  it("winget's own copy at the newest version ends an update with that copy, no installer line", async () => {
    const tool = { id: "SQLite", winget: "SQLite.SQLite", cmd: "sqlite3", args: ["--version"] };
    const at = (version: string) =>
      toolchain.wingetManagedCopyAtNewest(tool, {
        newest: "3.55.0",
        locate: () => "C:\\winget\\sqlite3.exe",
        run: async () => `${version} 2026-12-01 abc (64-bit)`,
      });
    expect(await at("3.55.0")).toMatchObject({
      version: "3.55.0",
      path: "C:\\winget\\sqlite3.exe",
    });
    expect(await at("3.56.0")).toMatchObject({ version: "3.56.0" });
    expect(await at("3.53.5")).toBeNull();
    expect(
      await toolchain.wingetManagedCopyAtNewest(tool, { newest: "3.55.0", locate: () => null }),
    ).toBeNull();
    expect(
      await toolchain.wingetManagedCopyAtNewest(tool, { newest: "", locate: () => "x" }),
    ).toBeNull();
  });
});

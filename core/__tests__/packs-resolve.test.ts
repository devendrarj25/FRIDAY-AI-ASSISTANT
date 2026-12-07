/**
 * The EXE packs are resolved at build time: config/toolchain-manifest.json names WHICH pack ships and from which
 * tool-sources row; the newest version, its address and its official digest come from the pin resolver, are staged,
 * and are recorded in a generated file under the data root. A stub resolver and temp folders stand in for the
 * network; nothing here touches the real data folder, the clock or Windows.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");

type Json = Record<string, unknown>;
type Answer = {
  ok: boolean;
  id: string;
  version: string | null;
  url: string | null;
  sha256: string | null;
  size: number;
  digestSource: string;
  action: string;
  offline: boolean;
  notice: string | null;
  reason: string | null;
  installed: { version: string } | null;
};
type Resolver = {
  resolve: (spec: Json, opts: Json) => Promise<Answer>;
  download: (resolved: Json, opts: Json) => Promise<Json>;
  recordInstall?: (id: string, rec: Json, o: Json) => boolean;
};
const stage = require_("../../scripts/stage-toolchain.cjs") as {
  resolvePacks: (input: Json) => Promise<{
    manifest: { packs: Array<Json> };
    notices: string[];
    failures: Array<{ id: string; reason: string }>;
  }>;
  resolveAndStage: (input: Json) => Promise<{
    staged: Array<{ id: string; file: string }>;
    record: { schema: number; packs: Record<string, Json> };
    notices: string[];
  }>;
  readRecord: (
    input: Json,
  ) => { schema: number; builtAt: string; packs: Record<string, Json> } | null;
  recordFile: (root: string) => string;
  stagePlan: (manifest: unknown) => { errors: string[]; packs: Array<Json> };
};
const pack = require_("../../electron/toolchain-pack.cjs") as {
  readManifest: (opts?: Json) => { packs: Array<Json & { id: string }> };
  packById: (id: string, opts?: Json) => (Json & { id: string }) | null;
  specFor: (pack: Json, opts?: Json) => Json;
  versionPolicy: (
    versions?: Json,
    opts?: Json,
  ) => {
    nodeLine: string;
    pythonPrefer: string[];
    pythonCandidates: string[];
    pythonChosen: string;
    pythonFallback: string;
  };
  checkResolved: (pack: Json, resolved: Json, policy: Json) => { ok: boolean; reason: string };
  embedPthText: (version?: string) => string;
  pythonSeries: (policy?: Json) => string;
  pythonNames: (series: string) => {
    series: string;
    winget: string;
    choco: string;
    scoop: string;
    stem: string;
    venv: string;
  };
  embedStem: (version?: string) => string;
  lastResort: () => { pythonFallback: string; pythonPrefer: string[] } & Json;
  validFit: (data: unknown, candidates: string[]) => unknown;
  applyPackRefresh: (current: Json, incoming: Json | null) => Json;
};

const raw = JSON.parse(readFileSync(path.join(root, "config/toolchain-manifest.json"), "utf8")) as {
  packs: Array<Json & { id: string; sourceRow: string; role: string; required: boolean }>;
};
const rows = new Set<string>();
for (const file of readdirSync(path.join(root, "config/tool-sources"))) {
  const doc = JSON.parse(readFileSync(path.join(root, "config/tool-sources", file), "utf8")) as {
    rows: Record<string, unknown>;
  };
  for (const name of Object.keys(doc.rows)) rows.add(name);
}

const sha = (body: Buffer | string) => createHash("sha256").update(body).digest("hex");
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-packs-resolve-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A fixture policy (the shape versionPolicy gives when python-fit answered 3.14): 3.15 is a candidate, not allowed.
const policy = {
  nodeLine: "22",
  pythonPrefer: ["3.14", "3.13", "3.12"],
  pythonCandidates: ["3.15", "3.14", "3.13", "3.12"],
  pythonChosen: "3.14",
  pythonFallback: "3.14",
};
const configured = JSON.parse(
  readFileSync(path.join(root, "config/toolchain-versions.json"), "utf8"),
) as {
  nodeLine: string;
};
const fixturePacks = [
  { id: "python-embed", sourceRow: "FRIDAY Python embed", role: "python", required: true },
  { id: "node-win", sourceRow: "FRIDAY Node", role: "node", required: true },
].map((p) => ({ ...p, name: p.id, license: "MIT", tier: "bundled", entry: "x", kind: "zip" }));
const fixtureManifest = (extra: Json = {}) => ({
  budgetBytes: 1_000_000,
  packs: fixturePacks,
  ...extra,
});

type World = { version: Record<string, string>; body: Record<string, string> };
function makeResolver(world: World, options: { offline?: boolean; badBody?: boolean } = {}) {
  const calls = {
    resolve: [] as Array<{ id: string; runId: unknown; spec: Json }>,
    download: [] as string[],
  };
  const answerFor = (id: string, installed: { version: string } | null): Answer => {
    if (options.offline) {
      return installed
        ? {
            ok: true,
            id,
            version: installed.version,
            url: null,
            sha256: null,
            size: 0,
            digestSource: "none",
            action: "reuse",
            offline: true,
            notice: "version not re-checked (offline)",
            reason: null,
            installed,
          }
        : {
            ok: false,
            id,
            version: null,
            url: null,
            sha256: null,
            size: 0,
            digestSource: "none",
            action: "none",
            offline: true,
            notice: null,
            reason: "offline and nothing is stored for this tool",
            installed: null,
          };
    }
    const version = world.version[id] as string;
    const body = world.body[id] as string;
    const same = installed && installed.version === version;
    return {
      ok: true,
      id,
      version,
      url: `https://github.com/example/${id}/releases/download/v${version}/${id}.zip`,
      sha256: sha(body),
      size: body.length,
      digestSource: "official",
      action: same ? "reuse" : installed ? "update" : "install",
      offline: false,
      notice: null,
      reason: null,
      installed,
    };
  };
  const resolver: Resolver = {
    resolve: async (spec, opts) => {
      const id = String(spec["id"]);
      calls.resolve.push({ id, runId: opts["runId"], spec });
      const installed = (opts["installed"] ?? null) as { version: string } | null;
      return answerFor(packOfRow(id), installed);
    },
    download: async (resolved, opts) => {
      const id = packOfRow(String(resolved["id"]));
      calls.download.push(id);
      const dest = String(opts["dest"]);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, options.badBody ? "tampered" : (world.body[id] as string));
      if (options.badBody) {
        rmSync(dest, { force: true });
        return { ok: false, path: null, reason: "the SHA-256 of the download differs" };
      }
      return {
        ok: true,
        path: dest,
        sha256: sha(world.body[id] as string),
        digestSource: "official",
      };
    },
    recordInstall: () => true,
  };
  return { resolver, calls };
}
const packOfRow = (rowName: string) =>
  (fixturePacks.find((p) => p.sourceRow === rowName)?.id ?? rowName) as string;

const world = (): World => ({
  version: { "python-embed": "3.14.2", "node-win": "22.24.0" },
  body: { "python-embed": "python embed body", "node-win": "node body" },
});

async function stageOnce(
  rootDir: string,
  w: World,
  opts: { offline?: boolean; badBody?: boolean; runId?: string } = {},
) {
  const { resolver, calls } = makeResolver(w, opts);
  const logs: string[] = [];
  const result = await stage.resolveAndStage({
    manifest: fixtureManifest(),
    root: rootDir,
    runId: opts.runId ?? "build-1",
    resolver,
    policy,
    offline: opts.offline === true,
    cacheDir: path.join(rootDir, ".cache"),
    stageDir: path.join(rootDir, "resources"),
    log: (line: string) => logs.push(line),
    env: { FRIDAY_WHEELHOUSE: "0" },
  });
  return { result, calls, logs };
}

describe("the manifest keeps no pin", () => {
  it("has no version, sha256, bytes, url or mirrors anywhere (the budget is a limit, not a pin)", () => {
    const text = readFileSync(path.join(root, "config/toolchain-manifest.json"), "utf8");
    expect(/"(sha256|mirrors|version|bytes|url)"\s*:/.test(text)).toBe(false);
    expect(Object.keys(JSON.parse(text))).not.toContain("releaseCopy");
    for (const entry of raw.packs) {
      expect(Object.keys(entry).sort(), entry.id).toEqual(
        expect.arrayContaining(["id", "sourceRow", "role", "required"]),
      );
      expect(JSON.stringify(entry), entry.id).not.toMatch(/https?:\/\//);
      expect(JSON.stringify(entry), entry.id).not.toMatch(/\d+\.\d+\.\d+/);
    }
  });

  it("names a tool-sources row for every pack", () => {
    expect(raw.packs.length).toBeGreaterThanOrEqual(11);
    for (const entry of raw.packs) expect(rows.has(entry.sourceRow), entry.id).toBe(true);
  });

  it("fills version, sha256, bytes and url from the generated record, and with null when there is none", async () => {
    const dir = temp();
    expect(pack.packById("node-win", { root: dir })).toMatchObject({
      version: null,
      sha256: null,
      bytes: null,
      url: null,
    });
    const w = world();
    await stageOnce(dir, w);
    // the same shape for a pack the overlay reads from the record the build wrote
    const record = stage.readRecord({ root: dir });
    expect(record?.packs["node-win"]).toBeTruthy();
    const nodeOnly = { ...record, packs: { "node-win": record!.packs["node-win"] } };
    writeFileSync(stage.recordFile(dir), JSON.stringify(nodeOnly));
    expect(pack.packById("node-win", { root: dir })).toMatchObject({
      version: "22.24.0",
      sha256: sha(w.body["node-win"] as string),
      bytes: (w.body["node-win"] as string).length,
    });
  });
});

describe("pack resolution at build time", () => {
  it("resolves each pack once, with the run id, from its own tool-sources row", async () => {
    const dir = temp();
    const { calls } = await stageOnce(dir, world(), { runId: "build-7" });
    expect(calls.resolve.map((c) => c.id).sort()).toEqual(["FRIDAY Node", "FRIDAY Python embed"]);
    expect(new Set(calls.resolve.map((c) => c.runId))).toEqual(new Set(["build-7"]));
  });

  it("downloads once, writes the generated record, and never writes into the repository", async () => {
    const dir = temp();
    const w = world();
    const { result, calls } = await stageOnce(dir, w);
    expect(calls.download.sort()).toEqual(["node-win", "python-embed"]);
    const file = stage.recordFile(dir);
    expect(file).toBe(path.join(dir, "cache", "toolchain-packs.json"));
    const record = JSON.parse(readFileSync(file, "utf8"));
    expect(record.schema).toBe(1);
    expect(typeof record.builtAt).toBe("string");
    expect(record.packs["python-embed"]).toMatchObject({
      version: "3.14.2",
      sha256: sha(w.body["python-embed"] as string),
      digestSource: "official",
      bytes: (w.body["python-embed"] as string).length,
    });
    expect(record.packs["python-embed"].url).toMatch(/^https:\/\//);
    expect(result.staged.map((row) => row.id).sort()).toEqual(["node-win", "python-embed"]);
    expect(existsSync(file)).toBe(true);
  });

  it("downloads 0 times when the staged copy's sha256 equals the record", async () => {
    const dir = temp();
    const w = world();
    await stageOnce(dir, w);
    const second = await stageOnce(dir, w, { runId: "build-2" });
    expect(second.calls.download).toEqual([]);
    expect(second.result.staged).toHaveLength(2);
  });

  it("replaces a staged pack when a newer version resolves, and updates the record", async () => {
    const dir = temp();
    const w = world();
    await stageOnce(dir, w);
    const newer = {
      ...w,
      version: { ...w.version, "node-win": "22.25.1" },
      body: { ...w.body, "node-win": "node body v2" },
    };
    const second = await stageOnce(dir, newer, { runId: "build-2" });
    expect(second.calls.download).toEqual(["node-win"]);
    const record = stage.readRecord({ root: dir });
    expect(record?.packs["node-win"]).toMatchObject({
      version: "22.25.1",
      sha256: sha("node body v2"),
    });
    expect(record?.packs["python-embed"]).toMatchObject({ version: "3.14.2" });
    const staged = second.result.staged.find((row) => row.id === "node-win")!;
    expect(readFileSync(staged.file, "utf8")).toBe("node body v2");
  });

  it("re-downloads a staged pack whose bytes no longer match the record", async () => {
    const dir = temp();
    const w = world();
    await stageOnce(dir, w);
    for (const name of readdirSync(path.join(dir, ".cache"))) {
      if (name.endsWith(".bin")) writeFileSync(path.join(dir, ".cache", name), "damaged");
    }
    const second = await stageOnce(dir, w, { runId: "build-2" });
    expect(second.calls.download.sort()).toEqual(["node-win", "python-embed"]);
  });

  it("offline: reuses the staged copy and writes a NOTICE, without a download", async () => {
    const dir = temp();
    const w = world();
    await stageOnce(dir, w);
    const second = await stageOnce(dir, w, { offline: true, runId: "build-2" });
    expect(second.calls.download).toEqual([]);
    expect(second.result.staged).toHaveLength(2);
    expect(second.result.notices.join("\n")).toMatch(/NOTICE .*python-embed.*not re-checked/);
    expect(second.logs.join("\n")).toContain("NOTICE");
    expect(stage.readRecord({ root: dir })?.packs["node-win"]).toMatchObject({
      version: "22.24.0",
    });
  });

  it("offline with no staged copy is a FAILED row that names the reason", async () => {
    const dir = temp();
    await expect(stageOnce(dir, world(), { offline: true })).rejects.toThrow(
      /FAILED .*python-embed.*offline and nothing is stored/,
    );
    expect(existsSync(path.join(dir, "resources"))).toBe(false);
  });

  it("a digest mismatch leaves no staged or cached file and no record", async () => {
    const dir = temp();
    await expect(stageOnce(dir, world(), { badBody: true })).rejects.toThrow(/SHA-256/);
    const cache = path.join(dir, ".cache");
    expect(existsSync(cache) ? readdirSync(cache).filter((n) => n.endsWith(".bin")) : []).toEqual(
      [],
    );
    expect(existsSync(path.join(dir, "resources", "toolchain", "python-embed", "pack.bin"))).toBe(
      false,
    );
    expect(stage.readRecord({ root: dir })).toBeNull();
  });

  it("a plan over an unresolved manifest names the packs that were never resolved", () => {
    const plan = stage.stagePlan(fixtureManifest());
    expect(plan.errors.join(" ")).toMatch(/python-embed is not resolved/);
  });
});

describe("what the line and the Python policy allow", () => {
  it("builds the Node spec on the nodeLine and refuses another line", () => {
    const node = fixturePacks.find((p) => p.id === "node-win")!;
    const spec = pack.specFor(node, { policy }) as { id: string; sources: Array<Json> };
    expect(spec.id).toBe("FRIDAY Node");
    expect(spec.sources).toEqual([
      expect.objectContaining({ kind: "node-dist", line: "22", lts: true }),
    ]);
    expect(pack.checkResolved(node, { version: "22.24.0" }, policy).ok).toBe(true);
    expect(pack.checkResolved(node, { version: "24.1.0" }, policy)).toMatchObject({ ok: false });
    expect(pack.checkResolved(node, { version: "22.24.0" }, { ...policy, nodeLine: "24" }).ok).toBe(
      false,
    );
  });

  it("never lets a Python pack resolve to a series above the python-fit answer or outside the candidates", () => {
    const python = fixturePacks.find((p) => p.id === "python-embed")!;
    const spec = pack.specFor(python, { policy }) as { sources: Array<{ pattern?: string }> };
    const pattern = new RegExp(spec.sources[0]!.pattern as string);
    expect(pattern.test('href="3.14.2/"')).toBe(true);
    expect(pattern.test('href="3.12.10/"')).toBe(true);
    expect(pattern.test('href="3.15.0/"')).toBe(false);
    expect(pack.checkResolved(python, { version: "3.14.2" }, policy).ok).toBe(true);
    expect(pack.checkResolved(python, { version: "3.15.0" }, policy)).toMatchObject({ ok: false });
    expect(pack.checkResolved(python, { version: "3.11.9" }, policy).ok).toBe(false);
  });

  it("reads the line and the Python candidates from toolchain-versions, cut at the python-fit answer", () => {
    const fromConfig = pack.versionPolicy();
    expect(fromConfig.nodeLine).toBe(configured.nodeLine);
    expect(fromConfig.pythonCandidates[0]).toBe("3.15");
    expect(fromConfig.pythonChosen).toBe(fromConfig.pythonFallback);
    expect(fromConfig.pythonPrefer).not.toContain("3.15");
    expect(pack.versionPolicy({}).nodeLine).toMatch(/^\d+$/);
    expect(
      pack.versionPolicy({ nodeLine: "24", pythonPrefer: ["3.13"], pythonFallback: "3.13" }),
    ).toEqual({
      nodeLine: "24",
      pythonPrefer: ["3.13"],
      pythonCandidates: ["3.13"],
      pythonChosen: "3.13",
      pythonFallback: "3.13",
    });
    expect(
      pack.versionPolicy({ pythonPrefer: ["3.15", "3.14"] }, { fit: "3.15" }).pythonPrefer,
    ).toEqual(["3.15", "3.14"]);
  });

  it("a refresh keeps the staged pack when the new version is one the policy forbids", () => {
    const line = Number(configured.nodeLine);
    const current = { version: `${line}.1.0`, sha256: "aa" };
    expect(
      pack.applyPackRefresh(current, { id: "node-win", version: `${line + 2}.1.0`, sha256: "bb" }),
    ).toMatchObject({ action: "keep", rollback: `${line}.1.0` });
    expect(
      pack.applyPackRefresh(current, { id: "python-embed", version: "3.16.0", sha256: "bb" }),
    ).toMatchObject({ action: "keep" });
    expect(
      pack.applyPackRefresh(current, { id: "node-win", version: `${line}.2.0`, sha256: "bb" }),
    ).toMatchObject({ action: "stage-new", version: `${line}.2.0` });
  });

  it("names the interpreter's library archive after the resolved minor", () => {
    // No version: the series FRIDAY takes now (the python-fit answer, else pythonFallback), not a typed minor.
    expect(pack.embedPthText()).toContain(`${pack.pythonNames(pack.pythonSeries()).stem}.zip`);
    expect(pack.embedPthText("3.14.2")).toContain("python314.zip");
    expect(pack.embedPthText("3.14.2")).toContain("import site");
  });
});

describe("the specs work with the real pin resolver (fixtures stand in for the sources)", () => {
  const resolver = require_("../../electron/pin-resolver.cjs") as {
    resolve: (spec: Json, opts: Json) => Promise<Json>;
  };
  const routes = (table: Record<string, string>) => async (url: string) => {
    const text = table[url];
    return {
      ok: text !== undefined,
      status: text === undefined ? 404 : 200,
      url,
      headers: { get: () => null },
      text: async () => text ?? "",
    };
  };
  const nodeSums = `${"1".repeat(64)}  node-v22.24.0-win-x64.zip\n${"2".repeat(64)}  node-v22.24.0-win-x64.7z\n`;
  const nodeIndex = JSON.stringify([
    { version: "v24.2.0", lts: "Krypton", files: ["win-x64-zip"] },
    { version: "v22.24.0", lts: "Jod", files: ["win-x64-zip", "win-x64-7z"] },
    { version: "v22.23.5", lts: "Jod", files: ["win-x64-zip"] },
  ]);

  it("takes the newest Node of the line with the digest nodejs.org publishes, never the newer line", async () => {
    const node = fixturePacks.find((p) => p.id === "node-win")!;
    const got = await resolver.resolve(pack.specFor(node, { policy }), {
      root: temp(),
      fetchImpl: routes({
        "https://nodejs.org/dist/index.json": nodeIndex,
        "https://nodejs.org/dist/v22.24.0/SHASUMS256.txt": nodeSums,
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "22.24.0",
      url: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip",
      sha256: "1".repeat(64),
    });
    expect(pack.checkResolved(node, got, policy).ok).toBe(true);
  });

  it("resolves the get-pip pack to the newest commit of pypa/get-pip, never to a pip wheel", async () => {
    const getPip = (
      require_("../../config/toolchain-manifest.json") as { packs: Array<{ id: string }> }
    ).packs.find((p) => p.id === "get-pip")!;
    const commit = "a".repeat(40);
    const blob = "b".repeat(40);
    const spec = pack.specFor(getPip as never, { policy }) as { sources: Array<Json> };
    expect(spec.sources.map((source: Json) => source["kind"])).toEqual([
      "github-commit",
      "github-commit-web",
    ]);
    expect(spec.sources[0]).toMatchObject({ repo: "pypa/get-pip", path: "public/get-pip.py" });
    expect(spec.sources[1]).toMatchObject({
      repo: "pypa/get-pip",
      path: "public/get-pip.py",
      crossCheck: ["https://bootstrap.pypa.io/get-pip.py"],
    });
    const got = await resolver.resolve(spec, {
      root: temp(),
      fetchImpl: routes({
        "https://api.github.com/repos/pypa/get-pip/commits/main": JSON.stringify({ sha: commit }),
        [`https://api.github.com/repos/pypa/get-pip/contents/public/get-pip.py?ref=${commit}`]:
          JSON.stringify({ sha: blob, size: 2100000 }),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      url: `https://raw.githubusercontent.com/pypa/get-pip/${commit}/public/get-pip.py`,
    });
    expect(String(got["url"])).not.toMatch(/\.whl|pypi\.org|files\.pythonhosted/);
  });

  it("takes the newest preferred Python minor from the release index and never 3.15", async () => {
    const python = fixturePacks.find((p) => p.id === "python-embed")!;
    const listing = ["3.12.10", "3.13.9", "3.14.2", "3.15.0", "3.9.1"]
      .map((v) => `<a href="${v}/">${v}/</a>`)
      .join("\n");
    const got = await resolver.resolve(pack.specFor(python, { policy }), {
      root: temp(),
      fetchImpl: routes({ "https://www.python.org/ftp/python/": listing }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "3.14.2",
      url: "https://www.python.org/ftp/python/3.14.2/python-3.14.2-embed-amd64.zip",
    });
    expect(pack.checkResolved(python, got, policy).ok).toBe(true);
    const only315 = await resolver.resolve(pack.specFor(python, { policy }), {
      root: temp(),
      fetchImpl: routes({ "https://www.python.org/ftp/python/": '<a href="3.15.0/">3.15.0/</a>' }),
    });
    expect(only315["ok"]).toBe(false);
  });
});

describe("a second pass for packs whose source was limited", () => {
  it("asks only the limited pack again after a pause and stages it when the second answer fits", async () => {
    const dir = temp();
    const { resolver, calls } = makeResolver(world(), {});
    let nodeAsked = 0;
    const base = resolver.resolve as (spec: Json, o: Json) => Promise<Json>;
    const limited = {
      ...resolver,
      resolve: async (spec: Json, o: Json) => {
        if (spec["id"] === "FRIDAY Node" && (nodeAsked += 1) === 1)
          return {
            ok: false,
            reason: "no official source gave an answer (api.github.com answered 403)",
          };
        return base(spec, o);
      },
    };
    const logs: string[] = [];
    const result = await stage.resolveAndStage({
      manifest: fixtureManifest(),
      root: dir,
      runId: "build-2",
      resolver: limited,
      policy,
      cacheDir: path.join(dir, ".cache"),
      stageDir: path.join(dir, "resources"),
      log: (line: string) => logs.push(line),
      env: { FRIDAY_WHEELHOUSE: "0" },
    });
    expect(nodeAsked).toBe(2);
    expect(calls.resolve.filter((c) => c.id === "FRIDAY Python embed")).toHaveLength(1);
    expect(logs.join("\n")).toMatch(/FRIDAY Node|node-win: a source was limited/);
    expect(result).toBeTruthy();
  });

  it("still stops with the reason when the second answer fails too", async () => {
    const dir = temp();
    const { resolver } = makeResolver(world(), {});
    const base = resolver.resolve as (spec: Json, o: Json) => Promise<Json>;
    const limited = {
      ...resolver,
      resolve: async (spec: Json, o: Json) =>
        spec["id"] === "FRIDAY Node"
          ? { ok: false, reason: "github-commit: api.github.com answered 403" }
          : base(spec, o),
    };
    await expect(
      stage.resolveAndStage({
        manifest: fixtureManifest(),
        root: dir,
        runId: "build-3",
        resolver: limited,
        policy,
        cacheDir: path.join(dir, ".cache"),
        stageDir: path.join(dir, "resources"),
        log: () => {},
        env: { FRIDAY_WHEELHOUSE: "0" },
      }),
    ).rejects.toThrow(/FAILED node-win: .*403/);
  });
});

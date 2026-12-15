/**
 * Python fit: scripts/python-fit.cjs picks the newest candidate Python series (config/toolchain-versions.json
 * `pythonPrefer`) for which every package of the kernel requirement files, and their dependencies, installs on Windows
 * x64 without a compiler. No list refuses a series: onnxruntime and markitdown block 3.15 today, and the day PyPI shows
 * they allow it the answer becomes 3.15 by itself. PyPI is injected here, so no test touches the network.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

type Doc = {
  info: { name: string; version: string; requires_python?: string; requires_dist?: string[] };
  urls: Array<{ filename: string }>;
  releases?: Record<
    string,
    Array<{ filename: string; yanked?: boolean; requires_python?: string }>
  >;
};
type Blocker = { package: string; version: string; why: string };
type Answer = {
  minor: string;
  candidates: string[];
  blockers: Record<string, Blocker[]>;
  source: string;
  notice: string | null;
  checkedAt: string;
};
type Requirement = { name: string; extras: string[]; marker: string; line: string };
const fitApi = require_("../../scripts/python-fit.cjs") as {
  parseLine: (
    text: string,
  ) => { name: string; extras: string[]; marker: string; spec: string } | null;
  markerHolds: (marker: string, minor: string, extras?: string[]) => boolean;
  readRequirements: (root?: string, files?: string[]) => Requirement[];
  blockReason: (doc: Doc, minor: string, spec?: string) => string;
  explain: (answer: Answer) => string;
  fit: (input: Record<string, unknown>) => Promise<Answer>;
  resolve: (input: Record<string, unknown>) => Promise<Answer>;
};
const pack = require_("../../electron/toolchain-pack.cjs") as {
  fitFile: (root: string) => string;
  readFit: (root: string, candidates?: string[]) => Answer | null;
  candidateSeries: (versions?: Record<string, unknown>) => string[];
  versionPolicy: (
    versions?: Record<string, unknown>,
    opts?: Record<string, unknown>,
  ) => {
    pythonPrefer: string[];
    pythonCandidates: string[];
    pythonChosen: string;
    nodeLine: string;
  };
};

const versions = {
  pythonMinimum: "3.12.10",
  pythonPrefer: ["3.15", "3.14", "3.13", "3.12"],
  pythonFallback: "3.14",
};
const wheelsFor = (name: string, tags: string[], version = "1.0.0") =>
  tags.map((tag) => ({
    filename: `${name}-${version}-${tag}-${tag}-win_amd64.whl`,
  }));
const doc = (
  name: string,
  over: {
    requires_python?: string;
    requires_dist?: string[];
    tags?: string[];
    files?: string[];
  } = {},
): Doc => ({
  info: {
    name,
    version: "1.0.0",
    requires_python: over.requires_python ?? ">=3.9",
    requires_dist: over.requires_dist ?? [],
  },
  urls: over.files
    ? over.files.map((filename) => ({ filename }))
    : wheelsFor(name, over.tags ?? ["cp312", "cp313", "cp314", "cp315"]),
});
const req = (line: string): Requirement => ({ ...fitApi.parseLine(line)!, line });
const pypi = (docs: Record<string, Doc | null>) => {
  const asked: string[] = [];
  const getJson = async (url: string) => {
    const name = decodeURIComponent(url.split("/pypi/")[1]!.split("/")[0]!);
    asked.push(name);
    if (!(name in docs)) throw new Error(`HTTP 503 from ${url}`);
    return docs[name];
  };
  return { getJson, asked };
};

const temps: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-fit-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("requirement lines and markers", () => {
  it("reads a requirement and the requires_dist form with extras and a marker", () => {
    expect(fitApi.parseLine("uvicorn[standard]>=0.55.0")).toMatchObject({
      name: "uvicorn",
      extras: ["standard"],
      marker: "",
    });
    expect(
      fitApi.parseLine(
        'aec-audio-processing>=1.0.1; python_version < "3.14" and sys_platform == "win32"',
      ),
    ).toMatchObject({
      name: "aec-audio-processing",
      marker: expect.stringContaining("python_version"),
    });
    expect(fitApi.parseLine("Pillow_X (>=1.0) ; extra == 'full'")).toMatchObject({
      name: "pillow-x",
    });
    expect(fitApi.parseLine("# a comment")).toBeNull();
    expect(fitApi.parseLine("indic-transliteration>=2.3.110,<2.4  # cap")?.spec).toBe(
      ">=2.3.110,<2.4",
    );
    expect(fitApi.parseLine("tokenizers (>=0.20, <1.0) ; python_version >= '3.9'")).toMatchObject({
      name: "tokenizers",
      spec: ">=0.20,<1.0",
    });
    expect(fitApi.parseLine("plain")?.spec).toBe("");
    expect(fitApi.parseLine("pkg @ https://example.test/pkg.whl")?.spec).toBe("");
    expect(fitApi.parseLine("indic-num2words>=1.3.2  # import: num_to_words")).toMatchObject({
      name: "indic-num2words",
    });
  });

  it("evaluates a marker for the series and for Windows, and an extra only when it was asked for", () => {
    const m = 'python_version < "3.14" and sys_platform == "win32"';
    expect(fitApi.markerHolds(m, "3.13")).toBe(true);
    expect(fitApi.markerHolds(m, "3.14")).toBe(false);
    expect(fitApi.markerHolds('sys_platform == "linux"', "3.14")).toBe(false);
    expect(fitApi.markerHolds('extra == "speed"', "3.14", [])).toBe(false);
    expect(fitApi.markerHolds('extra == "speed"', "3.14", ["speed"])).toBe(true);
    expect(
      fitApi.markerHolds('python_version >= "3.9" and extra == "speed"', "3.14", ["speed"]),
    ).toBe(true);
  });

  it("reads the real kernel requirement files", () => {
    const names = fitApi.readRequirements(ROOT).map((r) => r.name);
    for (const name of ["fastapi", "onnxruntime", "markitdown", "av", "aec-audio-processing"])
      expect(names).toContain(name);
  });
});

describe("one package against one series", () => {
  it("blocks on requires_python and on a missing wheel, not on a pure or abi3 wheel or an sdist-only release", () => {
    expect(fitApi.blockReason(doc("a", { requires_python: ">=3.10,<3.15" }), "3.15")).toContain(
      "requires Python",
    );
    expect(fitApi.blockReason(doc("a", { requires_python: ">=3.10,<3.15" }), "3.14")).toBe("");
    expect(fitApi.blockReason(doc("onnxruntime", { tags: ["cp313", "cp314"] }), "3.15")).toBe(
      "onnxruntime 1.0.0 has no cp315 win_amd64 wheel",
    );
    expect(fitApi.blockReason(doc("p", { files: ["p-1.0.0-py3-none-any.whl"] }), "3.15")).toBe("");
    expect(
      fitApi.blockReason(doc("p", { files: ["p-1.0.0-cp39-abi3-win_amd64.whl"] }), "3.15"),
    ).toBe("");
    expect(fitApi.blockReason(doc("p", { files: ["p-1.0.0.tar.gz"] }), "3.15")).toBe("");
    expect(
      fitApi.blockReason(doc("p", { files: ["p-1.0.0-cp315t-cp315t-win_amd64.whl"] }), "3.15"),
    ).not.toBe("");
    expect(
      fitApi.blockReason(
        doc("p", { files: ["p-1.0.0-cp315-cp315-manylinux_2_17_x86_64.whl"] }),
        "3.15",
      ),
    ).not.toBe("");
  });
});

describe("a newest release that has no Windows file", () => {
  const linuxOnly = (name: string, version: string) => ({
    filename: `${name.replace(/-/g, "_")}-${version}-cp312-abi3-manylinux_2_34_x86_64.whl`,
  });
  const pure = (name: string, version: string) => ({
    filename: `${name.replace(/-/g, "_")}-${version}-py3-none-any.whl`,
  });
  // The shape of indic-transliteration on 2026-12-15: pure Python 2.3.x, then Linux-only 2.5 to 2.7.
  const indic = (over: Partial<Doc> = {}): Doc => ({
    info: { name: "indic-transliteration", version: "2.7.4", requires_python: ">=3.10" },
    urls: [linuxOnly("indic-transliteration", "2.7.4")],
    releases: {
      "2.3.99": [pure("indic-transliteration", "2.3.99")],
      "2.3.117": [pure("indic-transliteration", "2.3.117")],
      "2.5.0": [linuxOnly("indic-transliteration", "2.5.0")],
      "2.7.4": [linuxOnly("indic-transliteration", "2.7.4")],
    },
    ...over,
  });

  it("is not a blocker when an older release that meets the specifier installs (pip takes it)", () => {
    expect(fitApi.blockReason(indic(), "3.14", ">=2.3.110,<2.4")).toBe("");
    expect(fitApi.blockReason(indic(), "3.14", "")).toBe("");
    expect(fitApi.blockReason(indic(), "3.14", ">=2.3.110")).toBe("");
  });

  it("stays a blocker, naming the newest release, when no allowed release installs", () => {
    // The specifier excludes the pure releases: only Linux wheels are left.
    expect(fitApi.blockReason(indic(), "3.14", ">=2.4")).toBe(
      "indic-transliteration 2.7.4 has no cp314 win_amd64 wheel",
    );
    // No older release at all (the shape of every document before `releases` was read).
    const { releases: withoutReleases, ...noReleases } = indic();
    expect(withoutReleases).toBeDefined();
    expect(fitApi.blockReason(noReleases, "3.14")).toBe(
      "indic-transliteration 2.7.4 has no cp314 win_amd64 wheel",
    );
  });

  it("skips a yanked release, a prerelease and a release without files", () => {
    const releases = {
      "2.3.117": [{ ...pure("indic-transliteration", "2.3.117"), yanked: true }],
      "2.3.118rc1": [pure("indic-transliteration", "2.3.118rc1")],
      "2.3.119.dev2": [pure("indic-transliteration", "2.3.119.dev2")],
      "2.3.120": [],
      "2.7.4": [linuxOnly("indic-transliteration", "2.7.4")],
    };
    expect(fitApi.blockReason(indic({ releases }), "3.14", ">=2.3,<2.4")).toContain(
      "has no cp314 win_amd64 wheel",
    );
  });

  it("walks past an older release that does not allow the series, and past one with only a wrong-ABI wheel", () => {
    const releases = {
      "1.0.0": [pure("p", "1.0.0")],
      "1.5.0": [{ ...pure("p", "1.5.0"), requires_python: ">=3.10,<3.15" }],
      "1.9.0": [{ filename: "p-1.9.0-cp313-cp313-win_amd64.whl" }],
      "2.0.0": [{ filename: "p-2.0.0-cp313-cp313-win_amd64.whl" }],
    };
    const newest: Doc = {
      info: { name: "p", version: "2.0.0", requires_python: ">=3.10" },
      urls: [{ filename: "p-2.0.0-cp313-cp313-win_amd64.whl" }],
      releases,
    };
    // 3.15: 1.5.0 forbids it, 1.9.0 and 2.0.0 have a cp313 wheel only, 1.0.0 is pure Python and installs.
    expect(fitApi.blockReason(newest, "3.15")).toBe("");
    // A specifier that keeps 1.0.0 out leaves a blocker.
    expect(fitApi.blockReason(newest, "3.15", ">=1.1")).toBe(
      "p 2.0.0 has no cp315 win_amd64 wheel",
    );
    // On 3.13 the newest release itself installs, whatever the specifier.
    expect(fitApi.blockReason(newest, "3.13", ">=9")).toBe("");
  });

  it("fit: a direct package is judged with its own specifier, a transitive one with the dependent's", async () => {
    const tokenizers: Doc = {
      info: { name: "tokenizers", version: "1.0.0", requires_python: ">=3.9" },
      urls: [linuxOnly("tokenizers", "1.0.0")],
      releases: {
        "0.22.1": [{ filename: "tokenizers-0.22.1-cp39-abi3-win_amd64.whl" }],
        "1.0.0": [linuxOnly("tokenizers", "1.0.0")],
      },
    };
    const app = doc("app", { requires_dist: ["tokenizers (>=0.20,<1.0)"] });
    const { getJson } = pypi({
      "indic-transliteration": indic(),
      tokenizers,
      app,
    });
    const requirements = [req("indic-transliteration>=2.3.110,<2.4"), req("app>=1")];
    const answer = await fitApi.fit({ versions, requirements, getJson });
    expect(answer.source).toBe("network");
    expect(answer.minor).toBe("3.15");
    expect(answer.blockers).toEqual({});
    // A specifier no release of the package meets leaves it a blocker on every series, so the fallback answers.
    const none = await fitApi.fit({
      versions,
      requirements: [req("indic-transliteration>=3"), req("app>=1")],
      getJson,
    });
    expect(none.source).toBe("fallback");
    expect(none.minor).toBe("3.14");
  });
});

describe("fit", () => {
  const base = [req("onnxruntime>=1.32.0"), req("markitdown>=0.1.10"), req("fastapi>=0.1")];

  it("chooses 3.14 while onnxruntime and markitdown block 3.15, and names both", async () => {
    const { getJson } = pypi({
      onnxruntime: doc("onnxruntime", { tags: ["cp312", "cp313", "cp314"] }),
      markitdown: doc("markitdown", { requires_python: ">=3.10,<3.15" }),
      fastapi: doc("fastapi"),
    });
    const answer = await fitApi.fit({ versions, requirements: base, getJson });
    expect(answer.minor).toBe("3.14");
    expect(answer.source).toBe("network");
    expect(answer.blockers["3.15"]!.map((b) => b.package).sort()).toEqual([
      "markitdown",
      "onnxruntime",
    ]);
    expect(fitApi.explain(answer)).toMatch(
      /python-fit chose 3\.14 because 3\.15: .*onnxruntime.*cp315/,
    );
  });

  it("chooses 3.15 by itself the day both allow it", async () => {
    const { getJson } = pypi({
      onnxruntime: doc("onnxruntime"),
      markitdown: doc("markitdown", { requires_python: ">=3.10" }),
      fastapi: doc("fastapi"),
    });
    const answer = await fitApi.fit({ versions, requirements: base, getJson });
    expect(answer.minor).toBe("3.15");
    expect(answer.blockers).toEqual({});
  });

  it("lets a marker leave a package out of the series it does not hold on", async () => {
    const { getJson } = pypi({
      aec: doc("aec", { tags: ["cp312", "cp313"] }),
      fastapi: doc("fastapi"),
    });
    const requirements = [
      req('aec>=1.0.1; python_version < "3.14" and sys_platform == "win32"'),
      req("fastapi>=0.1"),
    ];
    expect((await fitApi.fit({ versions, requirements, getJson })).minor).toBe("3.15");
    const wheelOnly = [req("aec>=1.0.1"), req("fastapi>=0.1")];
    expect((await fitApi.fit({ versions, requirements: wheelOnly, getJson })).minor).toBe("3.13");
  });

  it("follows dependencies, including a requested extra, and skips the extras nobody asked for", async () => {
    const { getJson } = pypi({
      app: doc("app", {
        requires_dist: [
          "lib>=1",
          'winonly; sys_platform == "win32"',
          'linuxonly; sys_platform == "linux"',
          'speedups; extra == "speed"',
          'httptools; extra == "standard"',
        ],
      }),
      lib: doc("lib", { tags: ["cp312", "cp313", "cp314"] }),
      winonly: doc("winonly"),
      linuxonly: doc("linuxonly", { tags: ["cp312"] }),
      speedups: doc("speedups", { tags: ["cp312"] }),
      httptools: doc("httptools"),
    });
    const answer = await fitApi.fit({
      versions,
      requirements: [req("app[standard]>=1")],
      getJson,
    });
    expect(answer.minor).toBe("3.14");
    expect(answer.blockers["3.15"]!.map((b) => b.package)).toEqual(["lib"]);
  });

  it("skips a package the config lists as optional for the fit", async () => {
    const { getJson } = pypi({ opt: doc("opt", { tags: ["cp312"] }), fastapi: doc("fastapi") });
    const out = await fitApi.fit({
      versions: { ...versions, pythonFitOptional: ["Opt"] },
      requirements: [req("opt>=1"), req("fastapi>=1")],
      getJson,
    });
    expect(out.minor).toBe("3.15");
  });

  it("reports a package PyPI does not know as a blocker", async () => {
    const { getJson } = pypi({ ghost: null, fastapi: doc("fastapi") });
    const out = await fitApi.fit({
      versions,
      requirements: [req("ghost>=1"), req("fastapi>=1")],
      getJson,
    });
    expect(out.source).toBe("fallback");
    expect(out.minor).toBe("3.14");
    expect(out.notice).toContain("no candidate series fits");
  });

  it("never goes below the floor of the config", async () => {
    const { getJson } = pypi({ old: doc("old", { tags: ["cp39"], requires_python: "<3.11" }) });
    const out = await fitApi.fit({
      versions: { ...versions, pythonMinimum: "3.12.10" },
      requirements: [req("old>=1")],
      getJson,
    });
    expect(out.candidates).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(out.source).toBe("fallback");
    expect(out.minor).toBe("3.14");
  });

  it("uses the config fallback offline with nothing kept, and says so", async () => {
    const out = await fitApi.fit({ versions, requirements: base, offline: true, root: temp() });
    expect(out).toMatchObject({ minor: "3.14", source: "fallback" });
    expect(out.notice).toContain("offline");
  });

  it("keeps the last answer when PyPI cannot be read, and the cache answers for six hours", async () => {
    const root = temp();
    const good = pypi({
      onnxruntime: doc("onnxruntime", { tags: ["cp312", "cp313", "cp314"] }),
      markitdown: doc("markitdown", { requires_python: ">=3.10,<3.15" }),
      fastapi: doc("fastapi"),
    });
    const t0 = Date.parse("2026-12-04T10:00:00Z");
    const first = await fitApi.resolve({
      versions,
      requirements: base,
      getJson: good.getJson,
      root,
      now: () => t0,
    });
    expect(first.source).toBe("network");
    expect(pack.readFit(root)?.minor).toBe("3.14");
    expect(pack.fitFile(root)).toBe(path.join(root, "cache", "python-fit.json"));

    const calls = pypi({});
    const fresh = await fitApi.resolve({
      versions,
      requirements: base,
      getJson: calls.getJson,
      root,
      now: () => t0 + 5 * 3600 * 1000,
    });
    expect(fresh).toMatchObject({ minor: "3.14", source: "cache" });
    expect(calls.asked).toEqual([]);

    const down = await fitApi.resolve({
      versions,
      requirements: base,
      getJson: calls.getJson,
      root,
      now: () => t0 + 7 * 3600 * 1000,
    });
    expect(down).toMatchObject({ minor: "3.14", source: "cache" });
    expect(down.notice).toContain("not re-checked");

    const offline = await fitApi.fit({ versions, requirements: base, root, offline: true });
    expect(offline).toMatchObject({ minor: "3.14", source: "cache" });
  });

  it("re-reads PyPI when the requirement files changed since the kept answer", async () => {
    const root = temp();
    const docs = { onnxruntime: doc("onnxruntime"), fastapi: doc("fastapi") };
    const t0 = Date.parse("2026-12-04T10:00:00Z");
    const one = [req("fastapi>=1")];
    await fitApi.resolve({
      versions,
      requirements: one,
      getJson: pypi(docs).getJson,
      root,
      now: () => t0,
    });
    const two = pypi(docs);
    await fitApi.resolve({
      versions,
      requirements: [...one, req("onnxruntime>=1")],
      getJson: two.getJson,
      root,
      now: () => t0 + 1000,
    });
    expect(two.asked).toContain("onnxruntime");
  });

  it("answers through the real requirement files with the fetch injected", async () => {
    const seen = new Set<string>();
    const fetch = async (url: string) => {
      const name = url.split("/pypi/")[1]!.split("/")[0]!;
      seen.add(name);
      const body = doc(name, { tags: ["cp312", "cp313", "cp314", "cp315"] });
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const out = await fitApi.fit({ versions, fetch });
    expect(out).toMatchObject({ minor: "3.15", source: "network" });
    expect(seen.has("onnxruntime")).toBe(true);
    expect(seen.has("markitdown")).toBe(true);
  });
});

describe("the policy the app reads", () => {
  it("cuts the candidates at the python-fit answer and falls back to pythonFallback", () => {
    expect(pack.versionPolicy(versions, { fit: "3.14" }).pythonPrefer).toEqual([
      "3.14",
      "3.13",
      "3.12",
    ]);
    expect(pack.versionPolicy(versions, { fit: "3.15" }).pythonPrefer[0]).toBe("3.15");
    const none = pack.versionPolicy(versions, { root: temp() });
    expect(none.pythonChosen).toBe("3.14");
    expect(none.pythonCandidates).toEqual(["3.15", "3.14", "3.13", "3.12"]);
  });

  it("reads a kept answer under the data root", async () => {
    const root = temp();
    const { getJson } = pypi({ fastapi: doc("fastapi") });
    await fitApi.resolve({ versions, requirements: [req("fastapi>=1")], getJson, root });
    expect(pack.versionPolicy(versions, { root }).pythonPrefer[0]).toBe("3.15");
  });

  it("keeps no typed refusal list: pythonNever is gone and 3.15 is a candidate", () => {
    const config = JSON.parse(read("config/toolchain-versions.json")) as Record<string, unknown>;
    expect(config["pythonNever"]).toBeUndefined();
    expect((config["reasons"] as Record<string, string>)["pythonNever"]).toBeUndefined();
    expect((config["pythonPrefer"] as string[])[0]).toBe("3.15");
    expect(config["pythonFallback"]).toBe("3.14");
    expect((config["pythonPrefer"] as string[]).includes(config["pythonFallback"] as string)).toBe(
      true,
    );
    for (const file of [
      "electron/toolchain-pack.cjs",
      "electron/python-bootstrap.cjs",
      "electron/python.cjs",
    ])
      expect(read(file), file).not.toContain("pythonNever");
  });
});

/** A kept answer written by hand: what a stale, damaged or tampered <root>/cache/python-fit.json can hold. */
function keep(root: string, body: unknown) {
  const file = pack.fitFile(root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
}
const goodKept = (minor: string) => ({
  schema: 1,
  minor,
  candidates: ["3.15", "3.14", "3.13", "3.12"],
  blockers: {},
  source: "network",
  checkedAt: "2026-12-04T10:00:00.000Z",
  inputs: "0123456789abcdef",
  notice: null,
});

describe("a kept answer is data: a cache hit takes only its series, date and inputs key", () => {
  const base = [req("fastapi>=1")];

  /** The inputs key fit() computes for `base`, read from a real network answer written under a throwaway root. */
  async function realKey() {
    const root = temp();
    const out = await fitApi.resolve({
      versions,
      requirements: base,
      getJson: pypi({ fastapi: doc("fastapi") }).getJson,
      root,
      now: () => Date.parse("2026-12-04T10:00:00Z"),
    });
    return (out as unknown as { inputs: string }).inputs;
  }

  it("never reads blockers or a notice back, so a tampered file cannot crash explain() or reach the console", async () => {
    const inputs = await realKey();
    const t0 = Date.parse("2026-12-04T10:00:00Z");
    const root = temp();
    keep(root, {
      ...goodKept("3.14"),
      inputs,
      checkedAt: "2026-12-04T10:00:00.000Z",
      blockers: "not an array",
      notice: "::error::crafted\u001b[31m notice",
      extra: { more: 1 },
    });
    const calls = pypi({});
    const out = (await fitApi.fit({
      versions,
      requirements: base,
      getJson: calls.getJson,
      root,
      now: () => t0 + 3600 * 1000,
    })) as unknown as Record<string, unknown>;
    expect(out).toMatchObject({
      minor: "3.14",
      source: "cache",
      notice: null,
      blockers: {},
      inputs,
    });
    expect(out).not.toHaveProperty("extra");
    expect(JSON.stringify(out)).not.toContain("crafted");
    expect(() => fitApi.explain(out as unknown as Answer)).not.toThrow();
    expect(calls.asked).toEqual([]);
  });

  it("the stale path (PyPI down) keeps the series only and writes its own notice", async () => {
    const inputs = await realKey();
    const root = temp();
    keep(root, {
      ...goodKept("3.13"),
      inputs,
      blockers: { "3.15": "boom" },
      notice: "::warning::crafted",
    });
    const out = await fitApi.fit({
      versions,
      requirements: base,
      root,
      offline: true,
      now: () => Date.parse("2030-01-01T00:00:00Z"),
    });
    expect(out).toMatchObject({ minor: "3.13", source: "cache", blockers: {} });
    expect(out.notice).toContain("not re-checked");
    expect(out.notice).not.toContain("crafted");
    expect(() => fitApi.explain(out)).not.toThrow();
  });

  it("the stale path never reuses an answer cut for other requirements: it falls back with a notice", async () => {
    const root = temp();
    keep(root, goodKept("3.13")); // its inputs key is not the one of `base`
    for (const down of [
      { offline: true },
      {
        getJson: async () => {
          throw new Error("network down");
        },
      },
    ]) {
      const out = await fitApi.fit({
        versions,
        requirements: base,
        root,
        now: () => Date.parse("2026-12-04T11:00:00Z"),
        ...down,
      });
      expect(out).toMatchObject({ minor: "3.14", source: "fallback" });
      expect(out.notice).toContain("the requirements changed since the kept answer");
      expect(out.notice).toContain("3.14 is the configured fallback");
    }
  });

  it("a checkedAt with trailing text is written back as a plain ISO date", async () => {
    const inputs = await realKey();
    const root = temp();
    keep(root, { ...goodKept("3.14"), inputs, checkedAt: "2026-12-04T10:00:00Z" });
    const out = await fitApi.fit({
      versions,
      requirements: base,
      root,
      offline: true,
      now: () => Date.parse("2026-12-04T11:00:00Z"),
    });
    expect(out.checkedAt).toBe("2026-12-04T10:00:00.000Z");
  });
});

describe("a kept answer is validated by every reader the way fit() does", () => {
  it("takes the candidates from the config, none below the floor", () => {
    expect(pack.candidateSeries(versions)).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(
      pack.candidateSeries({
        pythonMinimum: "3.13.1",
        pythonPrefer: ["3.12", "3.14", "x", "3.13"],
      }),
    ).toEqual(["3.14", "3.13"]);
  });

  it("ignores a minor that is not a candidate, so a stale or tampered file cannot empty or lift pythonPrefer", () => {
    for (const minor of ["3.2", "3.99", "3.11", "abc", "", 3.14]) {
      const root = temp();
      keep(root, { ...goodKept("3.14"), minor });
      const policy = pack.versionPolicy(versions, { root });
      expect(policy.pythonChosen, String(minor)).toBe("3.14");
      expect(policy.pythonPrefer, String(minor)).toEqual(["3.14", "3.13", "3.12"]);
      expect(pack.readFit(root, pack.candidateSeries(versions)), String(minor)).toBeNull();
    }
  });

  it("ignores a damaged file, another schema and a missing inputs key or date", () => {
    for (const body of [
      "{not json",
      "[]",
      { ...goodKept("3.15"), schema: 2 },
      { ...goodKept("3.15"), inputs: "" },
      { ...goodKept("3.15"), inputs: "zz" },
      { ...goodKept("3.15"), checkedAt: "never" },
      { ...goodKept("3.15"), checkedAt: undefined },
    ]) {
      const root = temp();
      keep(root, body);
      expect(pack.versionPolicy(versions, { root }).pythonChosen, JSON.stringify(body)).toBe(
        "3.14",
      );
    }
  });

  it("takes a valid kept answer, and a candidate answer older than the TTL still counts offline", () => {
    const root = temp();
    keep(root, { ...goodKept("3.15"), checkedAt: "2020-01-01T00:00:00.000Z" });
    expect(pack.versionPolicy(versions, { root }).pythonPrefer[0]).toBe("3.15");
  });

  it("python-runtime fitSeries reads the same validated file and falls back to pythonFallback", () => {
    const runtime = require_("../../scripts/python-runtime.cjs") as {
      fitSeries: (root?: string) => string;
    };
    const root = temp();
    keep(root, { ...goodKept("3.15") });
    expect(runtime.fitSeries(root)).toBe("3.15");
    keep(root, { ...goodKept("3.2") });
    expect(runtime.fitSeries(root)).toBe("3.14");
    keep(root, { ...goodKept("3.99") });
    expect(runtime.fitSeries(root)).toBe("3.14");
    expect(runtime.fitSeries(temp())).toBe("3.14");
  });

  it("fit() takes the same decision: a kept answer outside the candidates is not used offline", async () => {
    const root = temp();
    keep(root, { ...goodKept("3.99") });
    const out = await fitApi.fit({
      versions,
      requirements: [req("fastapi>=1")],
      offline: true,
      root,
    });
    expect(out).toMatchObject({ minor: "3.14", source: "fallback" });
  });
});

describe("python-fit reads PyPI within a size and a time budget", () => {
  const one = [req("fastapi>=1")];
  const streamOf = (chunks: number, size: number) => {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= chunks) return controller.close();
        sent += 1;
        controller.enqueue(new Uint8Array(size).fill(32));
      },
    });
  };

  it("refuses an answer body over the cap, from the length header and from the bytes actually read", async () => {
    const root = temp();
    const huge = async () =>
      new Response(streamOf(5, 1024), { status: 200, headers: { "content-length": "99999999" } });
    const noHeader = async () => new Response(streamOf(5, 1024), { status: 200 });
    for (const fetch of [huge, noHeader]) {
      const out = await fitApi.fit({
        versions,
        requirements: one,
        root,
        fetch,
        maxBodyBytes: 2048,
      });
      expect(out).toMatchObject({ minor: "3.14", source: "fallback" });
      expect(out.notice).toMatch(/too large|cap/i);
    }
  });

  it("reads a normal answer under the cap", async () => {
    const body = JSON.stringify(doc("fastapi"));
    const out = await fitApi.fit({
      versions,
      requirements: one,
      root: temp(),
      fetch: async () => new Response(body, { status: 200 }),
      maxBodyBytes: 1 << 20,
    });
    expect(out).toMatchObject({ minor: "3.15", source: "network" });
  });

  it("answers from the last good result with a notice when the whole fit passes its deadline", async () => {
    const root = temp();
    // The kept answer was cut for these very requirements (its inputs key is the one fit() computes for them).
    const probe = await fitApi.fit({ versions, requirements: one, offline: true, root: temp() });
    keep(root, {
      ...goodKept("3.13"),
      inputs: (probe as unknown as { inputs: string }).inputs,
      checkedAt: "2020-01-01T00:00:00.000Z",
    });
    let aborted = false;
    const hang = (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const started = Date.now();
    const out = await fitApi.fit({
      versions,
      requirements: one,
      root,
      fetch: hang,
      deadlineMs: 60,
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(out).toMatchObject({ minor: "3.13", source: "cache" });
    expect(out.notice).toMatch(/deadline|too long/i);
    expect(aborted).toBe(true);
  });

  it("answers pythonFallback with a notice when nothing was kept and an injected reader hangs", async () => {
    const out = await fitApi.fit({
      versions,
      requirements: one,
      root: temp(),
      getJson: () => new Promise(() => {}),
      deadlineMs: 40,
    });
    expect(out).toMatchObject({ minor: "3.14", source: "fallback" });
    expect(out.notice).toMatch(/deadline|too long/i);
  });

  it("declares the defaults: 32 MiB per answer (zeroconf alone is about 9 MB), 120 s for one fit", () => {
    const api = fitApi as unknown as { MAX_BODY_BYTES: number; DEADLINE_MS: number };
    expect(api.MAX_BODY_BYTES).toBe(32 * 1024 * 1024);
    expect(api.MAX_BODY_BYTES).toBeGreaterThan(9 * 1024 * 1024);
    expect(api.DEADLINE_MS).toBe(120000);
  });
});

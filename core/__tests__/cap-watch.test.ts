/**
 * Caps that lift themselves: config/version-caps.json lists every version FRIDAY holds back on purpose, with the proven
 * reason, the official source and a machine-checked lift condition; scripts/cap-watch.cjs evaluates each condition
 * against the npm registry and PyPI and prints one table. A cap that can lift is a NOTICE naming the config line to
 * change, a cap that holds is KEPT with its reason, an unreachable registry is a NOTICE, and the exit code is always 0.
 * The registries are injected here, so no test touches the network.
 */
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const watch = require_("../../scripts/cap-watch.cjs") as {
  satisfies: (version: string, range: string) => boolean;
  wheelServes: (filename: string, tag: string, platform: string) => boolean;
  evaluateLift: (
    lift: Record<string, unknown>,
    getJson: (url: string) => Promise<unknown>,
    getText?: (url: string) => Promise<unknown>,
    readTag?: (repo: string) => Promise<string | null>,
  ) => Promise<{ state: "lifted" | "held" | "unknown"; detail: string }>;
  evaluateCaps: (
    caps: Array<Record<string, unknown>>,
    getJson: (url: string) => Promise<unknown>,
  ) => Promise<Array<Record<string, unknown>>>;
  reportLines: (results: Array<Record<string, unknown>>, opts: { width: number }) => string[];
  run: (opts: {
    argv?: string[];
    env?: Record<string, string>;
    fetch?: (url: string) => Promise<Response>;
    capsFile?: string;
    write?: (text: string) => void;
  }) => Promise<number>;
  CAP_KINDS: string[];
  configValue: (file: string, dotted: string) => unknown;
};

type Cap = {
  id: string;
  heldBack: string;
  reason: string;
  source: string[];
  change: string;
  lift: Record<string, unknown>;
};
const caps = JSON.parse(read("config/version-caps.json")) as { schema: number; caps: Cap[] };

/** A registry that answers from a table of URL -> body; an unknown URL is a 404, a null body a dropped connection. */
function registry(table: Record<string, unknown>) {
  return async (url: string) => {
    if (!(url in table)) return new Response("{}", { status: 404 });
    const body = table[url];
    if (body === null) throw new Error("connection reset");
    return new Response(JSON.stringify(body), { status: 200 });
  };
}
const getJsonOf = (table: Record<string, unknown>) => async (url: string) => {
  const res = await registry(table)(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const NPM = "https://registry.npmjs.org";
const PYPI = "https://pypi.org/pypi";

describe("satisfies: npm ranges and Python specifiers", () => {
  it.each([
    ["7.0.2", ">=4.8.4 <6.1.0", false],
    ["6.0.3", ">=4.8.4 <6.1.0", true],
    ["6.1.0", ">=4.8.4 <6.1.0", false],
    ["8.1.0", "^7.0.0 || ^8.0.0", true],
    ["9.0.0", "^7.0.0 || ^8.0.0", false],
    ["6.4.1", "~6.4.0", true],
    ["6.5.0", "~6.4.0", false],
    ["3.15", "<3.15,>=3.10", false],
    ["3.14", "<3.15,>=3.10", true],
    ["3.15", ">=3.9", true],
    ["3.15", ">=3.9,!=3.15", false],
    ["3.15", "", true],
  ])("%s against %s is %s", (version, range, expected) => {
    expect(watch.satisfies(version, range)).toBe(expected);
  });
});

describe("wheelServes: does a wheel file install on this Python and platform", () => {
  it.each([
    ["onnxruntime-1.32.0-cp314-cp314-win_amd64.whl", "cp315", "win_amd64", false],
    ["numpy-2.5.5-cp315-cp315-win_amd64.whl", "cp315", "win_amd64", true],
    ["chromadb-1.5.9-cp39-abi3-win_amd64.whl", "cp315", "win_amd64", true],
    ["chromadb-1.5.9-cp39-abi3-win_amd64.whl", "cp38", "win_amd64", false],
    ["markitdown-0.1.10-py3-none-any.whl", "cp315", "win_amd64", true],
    ["numpy-2.5.5-cp315-cp315-manylinux_2_28_x86_64.whl", "cp315", "win_amd64", false],
    ["numpy-2.5.5-cp315-cp315t-win_amd64.whl", "cp315", "win_amd64", false],
    ["not-a-wheel.tar.gz", "cp315", "win_amd64", false],
  ])("%s on %s %s is %s", (file, tag, platform, expected) => {
    expect(watch.wheelServes(file, tag, platform)).toBe(expected);
  });
});

describe("evaluateLift: one condition per kind", () => {
  it("npm-peer-allows lifts when the peer range admits the newest release", async () => {
    const lift = {
      kind: "npm-peer-allows",
      package: "typescript-eslint",
      peer: "typescript",
      against: { package: "typescript" },
    };
    const eslint = (peer: string) => ({
      version: "8.74.0",
      peerDependencies: { typescript: peer },
    });
    const ts = { version: "7.0.2" };
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${NPM}/typescript-eslint/latest`]: eslint(">=4.8.4 <6.1.0"),
        [`${NPM}/typescript/latest`]: ts,
      }),
    );
    expect(held.state).toBe("held");
    expect(held.detail).toContain("typescript-eslint 8.74.0");
    expect(held.detail).toContain("7.0.2");
    const lifted = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${NPM}/typescript-eslint/latest`]: eslint(">=4.8.4 <7.1.0"),
        [`${NPM}/typescript/latest`]: ts,
      }),
    );
    expect(lifted.state).toBe("lifted");
  });

  it("npm-dist-tag-stable lifts only when the tag points at a release without a prerelease label", async () => {
    const lift = { kind: "npm-dist-tag-stable", package: "nitro", tag: "latest" };
    const rc = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${NPM}/nitro/latest`]: { version: "3.0.261103-rc" } }),
    );
    expect(rc.state).toBe("held");
    expect(rc.detail).toContain("3.0.261103-rc");
    const stable = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${NPM}/nitro/latest`]: { version: "3.0.1" } }),
    );
    expect(stable.state).toBe("lifted");
  });

  it("pypi-newer-than lifts when PyPI has a release past the held one", async () => {
    const lift = { kind: "pypi-newer-than", package: "faster-whisper", version: "1.2.1" };
    const same = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${PYPI}/faster-whisper/json`]: { info: { version: "1.2.1" } } }),
    );
    expect(same.state).toBe("held");
    const newer = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${PYPI}/faster-whisper/json`]: { info: { version: "1.3.0" } } }),
    );
    expect(newer.state).toBe("lifted");
    expect(newer.detail).toContain("1.3.0");
  });

  it("pypi-requires-python-allows reads the newest release's requires_python", async () => {
    const lift = { kind: "pypi-requires-python-allows", package: "markitdown", python: "3.15" };
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${PYPI}/markitdown/json`]: {
          info: { version: "0.1.10", requires_python: "<3.15,>=3.10" },
        },
      }),
    );
    expect(held.state).toBe("held");
    const lifted = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${PYPI}/markitdown/json`]: { info: { version: "0.2.0", requires_python: ">=3.10" } },
      }),
    );
    expect(lifted.state).toBe("lifted");
  });

  it("pypi-wheel-exists looks for a wheel of the newest release on that Python and platform", async () => {
    const lift = {
      kind: "pypi-wheel-exists",
      package: "onnxruntime",
      tag: "cp315",
      platform: "win_amd64",
    };
    const body = (...files: string[]) => ({
      info: { version: "1.32.0" },
      urls: files.map((filename) => ({ filename })),
    });
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${PYPI}/onnxruntime/json`]: body("onnxruntime-1.32.0-cp314-cp314-win_amd64.whl"),
      }),
    );
    expect(held.state).toBe("held");
    const lifted = await watch.evaluateLift(
      lift,
      getJsonOf({
        [`${PYPI}/onnxruntime/json`]: body("onnxruntime-1.32.0-cp315-cp315-win_amd64.whl"),
      }),
    );
    expect(lifted.state).toBe("lifted");
  });

  it("index-lists-wheel lifts when the PyTorch index page lists the wheel", async () => {
    const lift = {
      kind: "index-lists-wheel",
      index: "https://download.pytorch.org/whl/cu126/torchvision/",
      wheel: "torchvision-0.29.2+cu126-cp312-cp312-win_amd64.whl",
    };
    const page = (...names: string[]) =>
      names.map((n) => `<a href="/whl/${n}">${n}</a>`).join("\n");
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({ [lift.index]: page("torchvision-0.29.1+cu126-cp312-cp312-win_amd64.whl") }),
    );
    expect(held.state).toBe("held");
    expect(held.detail).toContain("torchvision-0.29.2+cu126");
    const lifted = await watch.evaluateLift(
      lift,
      getJsonOf({ [lift.index]: page("torchvision-0.29.2+cu126-cp312-cp312-win_amd64.whl") }),
    );
    expect(lifted.state).toBe("lifted");
  });

  it("all: held while any part holds, lifted only when every part lifts, unknown when a registry fails", async () => {
    const lift = {
      all: [
        { kind: "pypi-newer-than", package: "a", version: "1.0" },
        { kind: "pypi-newer-than", package: "b", version: "1.0" },
      ],
    };
    const page = (v: string) => ({ info: { version: v } });
    const mixed = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${PYPI}/a/json`]: page("2.0"), [`${PYPI}/b/json`]: page("1.0") }),
    );
    expect(mixed.state).toBe("held");
    expect(mixed.detail).toContain("b");
    const all = await watch.evaluateLift(
      lift,
      getJsonOf({ [`${PYPI}/a/json`]: page("2.0"), [`${PYPI}/b/json`]: page("3.0") }),
    );
    expect(all.state).toBe("lifted");
    const broken = await watch.evaluateLift(lift, getJsonOf({ [`${PYPI}/a/json`]: page("2.0") }));
    expect(broken.state).toBe("unknown");
  });

  it("an unreachable registry or an unknown kind is unknown, never a throw", async () => {
    const down = await watch.evaluateLift(
      { kind: "pypi-newer-than", package: "x", version: "1" },
      getJsonOf({}),
    );
    expect(down.state).toBe("unknown");
    const odd = await watch.evaluateLift({ kind: "made-up" }, getJsonOf({}));
    expect(odd.state).toBe("unknown");
  });
});

const FIXTURE_CAPS = [
  {
    id: "ts-below-7",
    heldBack: "typescript stays on 6.x",
    reason:
      "typescript-eslint peers typescript below 6.1 and TypeScript 7 has no JavaScript compiler API for ESLint to load.",
    source: ["https://www.npmjs.com/package/typescript-eslint"],
    change: 'package.json devDependencies.typescript: "^6.0.3" -> the newest 7.x',
    lift: { kind: "pypi-newer-than", package: "ts", version: "1.0" },
  },
  {
    id: "an-extremely-long-capability-identifier-that-has-to-wrap-in-the-first-column",
    heldBack:
      "a-very-long-package-name-that-never-fits-on-one-line stays below the next major release",
    reason:
      "A long proven reason so the table has to wrap its last column on a sixty column console without cutting a word.",
    source: ["https://example.org/a"],
    change: "kernel/requirements.txt line av: drop the upper bound",
    lift: { kind: "pypi-newer-than", package: "av", version: "1.0" },
  },
  {
    id: "offline-one",
    heldBack: "something else stays",
    reason: "The registry for this one is down in the fixture.",
    source: ["https://example.org/b"],
    change: "config/toolchain-versions.json: drop it",
    lift: { kind: "pypi-newer-than", package: "gone", version: "1.0" },
  },
];
const FIXTURE_REGISTRY = {
  [`${PYPI}/ts/json`]: { info: { version: "2.0" } },
  [`${PYPI}/av/json`]: { info: { version: "1.0" } },
};

describe("the lift kinds python-fit and the registries add", () => {
  const doc = (name: string, over: { requires_python?: string; tags?: string[] } = {}) => ({
    info: { name, version: "1.0.0", requires_python: over.requires_python ?? ">=3.9" },
    urls: (over.tags ?? ["cp312", "cp313", "cp314"]).map((tag) => ({
      filename: `${name}-1.0.0-${tag}-${tag}-win_amd64.whl`,
    })),
  });
  it("python-fit-allows: held while a package blocks the series, naming it; lifted when python-fit chooses it", async () => {
    const lift = { kind: "python-fit-allows", python: "3.15" };
    const names = [
      ...new Set(
        [read("kernel/requirements.txt"), read("kernel/requirements-capabilities.txt")]
          .join("\n")
          .split(/\r?\n/)
          .map((l) => /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(l.trim())?.[1])
          .filter((n): n is string => !!n),
      ),
    ];
    expect(names.length).toBeGreaterThan(10);
    const table = (blocked: boolean) => {
      const out: Record<string, unknown> = {};
      for (const n of names)
        out[`${PYPI}/${n.toLowerCase().replace(/[-_.]+/g, "-")}/json`] = doc(n, {
          tags: ["cp312", "cp313", "cp314", "cp315"],
        });
      if (blocked)
        out[`${PYPI}/onnxruntime/json`] = doc("onnxruntime", { tags: ["cp313", "cp314"] });
      return out;
    };
    const held = await watch.evaluateLift(lift, getJsonOf(table(true)));
    expect(held.state).toBe("held");
    expect(held.detail).toMatch(/python-fit chose 3\.14 because .*onnxruntime/);
    const lifted = await watch.evaluateLift(lift, getJsonOf(table(false)));
    expect(lifted.state).toBe("lifted");
    expect(lifted.detail).toContain("3.15");
    const down = await watch.evaluateLift(lift, getJsonOf({}));
    expect(down.state).toBe("unknown");
  });

  it("npm-latest-newer-than: held on the same or a deprecated latest, lifted on a newer stable one", async () => {
    const lift = { kind: "npm-latest-newer-than", package: "elkjs", version: "0.12.2" };
    const at = `${NPM}/elkjs/latest`;
    expect((await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "0.12.2" } }))).state).toBe(
      "held",
    );
    expect(
      (
        await watch.evaluateLift(
          lift,
          getJsonOf({ [at]: { version: "0.13.0", deprecated: "gone" } }),
        )
      ).state,
    ).toBe("held");
    expect(
      (await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "0.14.0-rc.1" } }))).state,
    ).toBe("held");
    expect((await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "0.13.1" } }))).state).toBe(
      "lifted",
    );
  });

  it("npm-latest-major-above: lifted only by a stable release of a higher major", async () => {
    const lift = { kind: "npm-latest-major-above", package: "electron", major: 45 };
    const at = `${NPM}/electron/latest`;
    expect((await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "45.6.1" } }))).state).toBe(
      "held",
    );
    expect(
      (await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "46.0.0-alpha.1" } }))).state,
    ).toBe("held");
    expect((await watch.evaluateLift(lift, getJsonOf({ [at]: { version: "46.0.0" } }))).state).toBe(
      "lifted",
    );
  });

  it("index-wheel-newer-than: reads the final wheels of one package for one Python, ignoring dev builds and other tags", async () => {
    const lift = {
      kind: "index-wheel-newer-than",
      index: "https://feed.example/onnxruntime-gpu/",
      package: "onnxruntime-gpu",
      tag: "cp314",
      platform: "win_amd64",
      version: "1.26.0",
    };
    const page = (...names: string[]) =>
      names.map((n) => `<a href="/x/${n}#sha256=aa">${n}</a>`).join("\n");
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({
        [lift.index]: page(
          "onnxruntime_gpu-1.26.0-cp314-cp314-win_amd64.whl",
          "onnxruntime_gpu-1.30.0.dev20260812001-cp314-cp314-win_amd64.whl",
          "onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl",
          "onnxruntime_gpu-1.29.0-cp314-cp314-manylinux_2_28_x86_64.whl",
        ),
      }),
    );
    expect(held.state).toBe("held");
    const lifted = await watch.evaluateLift(
      lift,
      getJsonOf({
        [lift.index]: page(
          "onnxruntime_gpu-1.26.0-cp314-cp314-win_amd64.whl",
          "onnxruntime_gpu-1.29.0-cp314-cp314-win_amd64.whl",
        ),
      }),
    );
    expect(lifted.state).toBe("lifted");
    expect(lifted.detail).toContain("1.29.0");
  });
});

describe("evaluateCaps and the table", () => {
  it("marks a lifted cap NOTICE with the config line, a held cap KEPT, an unreachable one NOTICE", async () => {
    const results = await watch.evaluateCaps(FIXTURE_CAPS, getJsonOf(FIXTURE_REGISTRY));
    expect(
      results.map((r) => [r["id"] === FIXTURE_CAPS[0]!.id ? "ts" : r["id"], r["state"]]),
    ).toEqual([
      ["ts", "lifted"],
      [FIXTURE_CAPS[1]!.id, "held"],
      ["offline-one", "unknown"],
    ]);
    const text = watch.reportLines(results, { width: 80 }).join("\n");
    const flat = text.replace(/\s+/g, " ");
    expect(text).toMatch(/NOTICE\s+ts-below-7/);
    expect(flat).toContain("package.json devDependencies.typescript");
    expect(text).toMatch(/KEPT\s+an-extremely/);
    expect(text).toMatch(/NOTICE\s+offline-one/);
    expect(text).toContain("not reachable");
  });

  it.each([60, 70, 80, 100])(
    "no printed line passes the console at %i columns",
    async (columns) => {
      const results = await watch.evaluateCaps(FIXTURE_CAPS, getJsonOf(FIXTURE_REGISTRY));
      const width = Math.min(Math.max(columns, 61), 81) - 1;
      const lines = watch.reportLines(results, { width });
      expect(lines.length).toBeGreaterThan(3);
      for (const line of lines) expect([...line].length, line).toBeLessThanOrEqual(width);
    },
  );
});

describe("run: the command", () => {
  const goodFetch = registry(FIXTURE_REGISTRY);
  const fixtureFile = path.join(ROOT, "config", "version-caps.json");
  const isLocalOnly = (lift: Record<string, unknown>): boolean => {
    const parts = (lift["all"] ?? lift["any"]) as Array<Record<string, unknown>> | undefined;
    return parts ? parts.every(isLocalOnly) : lift["kind"] === "config-date-older-than";
  };
  /** The real caps that need a registry, in a temporary file (the local-only ones answer offline and would print KEPT). */
  const networkCapsFile = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caps-net-"));
    const file = path.join(dir, "version-caps.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ schema: 1, caps: caps.caps.filter((c) => !isLocalOnly(c.lift)) }),
    );
    return file;
  };

  it("prints the [FRIDAY] table and exits 0 even when a cap can lift", async () => {
    const out: string[] = [];
    const code = await watch.run({
      argv: [],
      env: { FRIDAY_COLUMNS: "80" },
      fetch: goodFetch,
      capsFile: fixtureFile,
      write: (t) => out.push(t),
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("[FRIDAY]");
  });

  it("exits 0 and says NOTICE when every registry is unreachable", async () => {
    const out: string[] = [];
    const code = await watch.run({
      argv: [],
      env: { FRIDAY_COLUMNS: "80" },
      fetch: async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      },
      capsFile: networkCapsFile(),
      write: (t) => out.push(t),
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("NOTICE");
    expect(out.join("")).not.toContain("KEPT");
  });

  it("--json prints one parseable object with a state per cap and a summary, and nothing else", async () => {
    const out: string[] = [];
    const code = await watch.run({
      argv: ["--json"],
      env: {},
      fetch: async () => {
        throw new Error("offline");
      },
      capsFile: fixtureFile,
      write: (t) => out.push(t),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join(""));
    expect(parsed.caps).toHaveLength(caps.caps.length);
    for (const cap of parsed.caps) {
      expect(["lifted", "held", "unknown"]).toContain(cap.state);
      expect(cap.id).toBeTruthy();
    }
    // A cap that reads only this repository (a lock date) still answers offline; every other one is "not checked".
    const local = caps.caps.filter((c) => isLocalOnly(c.lift)).length;
    expect(local).toBeGreaterThan(0);
    expect(parsed.summary).toMatchObject({
      total: caps.caps.length,
      unknown: caps.caps.length - local,
    });
  });

  it("a missing or broken caps file is a printed NOTICE and still exit 0", async () => {
    const out: string[] = [];
    const code = await watch.run({
      argv: [],
      env: {},
      fetch: goodFetch,
      capsFile: path.join(ROOT, "config", "no-such-caps.json"),
      write: (t) => out.push(t),
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("NOTICE");
  });
});

describe("config/version-caps.json", () => {
  const byId = (id: string) => caps.caps.find((c) => c.id === id);

  it("describes every cap with an id, what is held back, a proven reason, official sources, the line to change and a lift", () => {
    expect(caps.schema).toBe(1);
    expect(caps.caps.length).toBeGreaterThanOrEqual(4);
    const ids = new Set<string>();
    const leaves = (lift: Record<string, unknown>): Array<Record<string, unknown>> =>
      Array.isArray(lift["all"]) || Array.isArray(lift["any"])
        ? ((lift["all"] ?? lift["any"]) as Array<Record<string, unknown>>).flatMap(leaves)
        : [lift];
    for (const cap of caps.caps) {
      expect(ids.has(cap.id), `duplicate id ${cap.id}`).toBe(false);
      ids.add(cap.id);
      expect(cap.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(cap.heldBack.length, cap.id).toBeGreaterThan(10);
      expect(cap.reason.length, `${cap.id} reason`).toBeGreaterThan(60);
      expect(cap.change.length, `${cap.id} change`).toBeGreaterThan(10);
      expect(cap.source.length, cap.id).toBeGreaterThan(0);
      for (const url of cap.source) expect(url, cap.id).toMatch(/^https:\/\//);
      for (const leaf of leaves(cap.lift)) {
        expect(watch.CAP_KINDS, `${cap.id} kind ${String(leaf["kind"])}`).toContain(leaf["kind"]);
      }
    }
  });

  it("holds exactly the caps FRIDAY keeps: TypeScript below 7, Python 3.15, the aec wheel gap, nitro, the two brain-training resolver caps and the memory env's Python", () => {
    expect(caps.caps.map((c) => c.id).sort()).toEqual([
      "aec-audio-processing-python-3-14",
      "brain-torch-cu126",
      "cuda-12-family",
      "dotnet-lts-10",
      "electron-below-46",
      "electron-builder-latest-tag-lag",
      "elkjs-0-12-2",
      "gguf-converter-llama-tag",
      "indic-transliteration-below-2-4",
      "mariadb-series-13-1",
      "moonshine-english-model-set",
      "nitro-prerelease-only",
      "node-lts-floors",
      "node-lts-line",
      "python-3-15",
      "python-fallback-3-14",
      "temurin-lts-25",
      "torchvision-cu126-0-29-1",
      "training-lock-friday-train-brain",
      "training-lock-friday-train-lite",
      "training-lock-friday-train-memory",
      "training-lock-friday-train-voice",
      "training-python-friday-train-brain",
      "training-python-friday-train-memory",
      "training-python-friday-train-voice",
      "typescript-below-7",
      "visual-studio-18",
      "wheelhouse-lock-age",
      "winget-php-8-6",
      "winget-postgresql-18",
      "winget-ruby-4-0",
      "winget-windows-sdk-28000",
      "xformers-below-0-0-36",
    ]);
  });

  it("matches the files it explains", () => {
    const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies["typescript"]).toMatch(/^npm:@typescript\/typescript6@\^6\./);
    expect(pkg.devDependencies["typescript-native"]).toMatch(/^npm:typescript@\^7\./);
    expect(JSON.parse(read("package.json")).scripts["caps:check"]).toBe(
      "node scripts/cap-watch.cjs",
    );
    expect(byId("typescript-below-7")?.lift).toMatchObject({
      kind: "npm-peer-allows",
      package: "typescript-eslint",
      peer: "typescript",
    });
    // PyAV has no cap: kernel/audio_decode.py decodes without the keyword PyAV 19 removed.
    expect(read("kernel/requirements.txt")).toMatch(/^av>=18\.1\.1$/m);
    expect(byId("av-below-19")).toBeUndefined();
    expect(read("kernel/requirements-capabilities.txt")).toContain(
      'aec-audio-processing>=1.0.1; python_version < "3.14"',
    );
    expect(JSON.stringify(byId("aec-audio-processing-python-3-14")?.lift)).toContain("cp314");
    const versions = JSON.parse(read("config/toolchain-versions.json")) as {
      pythonNever?: string[];
      pythonPrefer: string[];
    };
    // 3.15 is a candidate of the config; python-fit (not a list) decides, so the cap names no blocker of its own.
    expect(versions.pythonNever).toBeUndefined();
    expect(versions.pythonPrefer[0]).toBe("3.15");
    expect(byId("python-3-15")?.lift).toEqual({ kind: "python-fit-allows", python: "3.15" });
    expect(byId("elkjs-0-12-2")?.lift).toMatchObject({
      kind: "npm-latest-newer-than",
      package: "elkjs",
    });
    expect(byId("electron-builder-latest-tag-lag")?.lift).toMatchObject({
      kind: "npm-latest-newer-than",
      package: "electron-builder",
    });
    expect(byId("electron-below-46")?.lift).toMatchObject({
      kind: "npm-latest-major-above",
      major: 45,
    });
    // The CUDA 12 ONNX Runtime has no cap: its newest final wheel is read from the official feed at run time.
    expect(byId("onnxruntime-gpu-cu12-1-26-0")).toBeUndefined();
    const engineSource = read("electron/engine-install.cjs");
    expect(engineSource).not.toContain("1.26.0");
    expect(engineSource).not.toContain("CUDA12_ORT");
    expect(engineSource).toContain("WHEEL_FEEDS");
    expect(pkg.devDependencies["nitro"]).toMatch(/-(rc|beta)$|^\^3\.0\.\d+-(rc|beta)$/);
    const trainingInputs = read("config/training-envs/friday-train-brain.lock.txt");
    expect(trainingInputs).toContain("torchvision<0.29.2");
    expect(trainingInputs).toContain("xformers<0.0.36");
    expect(byId("torchvision-cu126-0-29-1")?.lift).toMatchObject({
      kind: "index-lists-wheel",
      wheel: expect.stringContaining("cp314"),
    });
    // the memory env is the one training env that stays below the Python the kernel runs, and says why in data
    const training = JSON.parse(read("config/training-envs.json")) as {
      envs: Array<{ name: string; python: string }>;
    };
    expect(training.envs.find((e) => e.name === "friday-train-memory")?.python).toBe("3.13");
    expect(byId("training-python-friday-train-memory")?.lift).toMatchObject({
      kind: "pypi-wheel-exists",
      package: "scikit-network",
      tag: "cp314",
      platform: "win_amd64",
    });
    // brain and voice share memory's Python minor (one CUDA torch per PC), held by the same wheel gap and lifted with it
    for (const env of ["brain", "voice"]) {
      expect(training.envs.find((e) => e.name === `friday-train-${env}`)?.python, env).toBe("3.13");
      expect(byId(`training-python-friday-train-${env}`)?.lift, env).toEqual(
        byId("training-python-friday-train-memory")?.lift,
      );
      // the lock cap lifts by age only, like memory's: a Python-fit branch would read as lifted for good
      expect(byId(`training-lock-friday-train-${env}`)?.lift, env).toEqual({
        kind: "config-date-older-than",
        file: "config/training-envs.json",
        path: `envs.friday-train-${env}.lockCompiled`,
        days: 30,
      });
      expect(byId(`training-lock-friday-train-${env}`)?.heldBack, env).toContain(
        "compiled on 2026-12-19",
      );
    }
    expect(byId("training-python-friday-train-brain")?.source).toContain(
      "https://docs.unsloth.ai/get-started/beginner-start-here/unsloth-requirements",
    );
    expect(byId("xformers-below-0-0-36")?.lift).toMatchObject({
      kind: "pypi-newer-than",
      package: "mslk",
      version: "0.0.0",
    });
    expect(byId("nitro-prerelease-only")?.lift).toMatchObject({
      kind: "npm-dist-tag-stable",
      package: "nitro",
    });
  });
});

describe("run: a registry body is read under a size cap", () => {
  const caps = {
    schema: 1,
    caps: [
      {
        id: "big-answer",
        heldBack: "x",
        reason: "x",
        source: ["https://example.invalid/x"],
        change: "x",
        lift: { kind: "npm-latest-newer-than", package: "elkjs", version: "0.12.2" },
      },
    ],
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cap-size-"));
  const file = path.join(dir, "version-caps.json");
  fs.writeFileSync(file, JSON.stringify(caps));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stateOf = async (fetch: (url: string) => Promise<Response>) => {
    const out: string[] = [];
    await watch.run({
      argv: ["--json"],
      env: {},
      fetch,
      capsFile: file,
      write: (t) => out.push(t),
    });
    return JSON.parse(out.join("")).caps[0] as { state: string; detail: string };
  };

  it("refuses a declared length over 32 MiB and a body that lies, and reports not checked", async () => {
    const declared = await stateOf(async () => {
      return new Response("{}", { headers: { "content-length": String(64 * 1024 * 1024) } });
    });
    expect(declared.state).toBe("unknown");
    expect(declared.detail).toContain("too large");
    const lying = await stateOf(async () => {
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= 40) return controller.close();
          sent += 1;
          controller.enqueue(new Uint8Array(1024 * 1024).fill(0x20));
        },
      });
      return new Response(body);
    });
    expect(lying.state).toBe("unknown");
    expect(lying.detail).toContain("too large");
  });

  it("still reads a normal answer", async () => {
    const fine = await stateOf(
      registry({
        "https://registry.npmjs.org/elkjs/latest": { version: "0.12.2" },
      }),
    );
    expect(fine.state).toBe("held");
  });
});

describe("the command is wired where the dispatcher adds it", () => {
  it("is a script of the repository that needs no dependency of its own", () => {
    const text = read("scripts/cap-watch.cjs");
    expect(text).toContain("console-table.cjs");
    expect(text).not.toMatch(/require\(["'](semver|axios|node-fetch)["']\)/);
  });
});

describe("registry and config strings cannot become workflow commands", () => {
  // Health Weekly prints this report in a job that holds issues: write. A string that reached the log as
  // `::command::` (or a legacy `##[command]`) at the start of a line, even after the indentation the runner trims, or
  // across a control character, would be run by the runner. Every string is cleaned in the table and in --json.
  const nasty = {
    schema: 1,
    caps: [
      {
        id: "::set-output name=x::1",
        heldBack: "##[error]held\u001b[31m",
        reason: "line one\n::add-mask::secret\r\u2028::warning::two",
        source: ["https://example.invalid/::error::x"],
        change: "  ::notice::change\u0007 ##[group]g",
        lift: { kind: "pypi-newer-than", package: "example", version: "1.0" },
      },
    ],
  };
  const capsDir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cap-watch-"));
  const capsFile = path.join(capsDir, "version-caps.json");
  fs.writeFileSync(capsFile, JSON.stringify(nasty));
  afterAll(() => fs.rmSync(capsDir, { recursive: true, force: true }));
  // The registry's own words come back in the row ("registry not reachable (...)").
  const hostile = async () => {
    throw new Error("::error file=a::from the registry\n##[warning]and more\u001b]8;;x");
  };
  const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/;

  it("the plain-text table has no command at the start of any line and no control character", async () => {
    const out: string[] = [];
    await watch.run({
      argv: [],
      env: { FRIDAY_COLUMNS: "60" },
      fetch: hostile,
      capsFile,
      write: (t) => out.push(t),
    });
    const text = out.join("");
    expect(text).toContain("set-output");
    expect(text).toContain("from the registry");
    for (const line of text.split("\n")) {
      expect(line.trimStart(), line).not.toMatch(/^::/);
      expect(line, line).not.toContain("::");
      expect(line, line).not.toContain("##[");
      expect(line, line).not.toMatch(CONTROL);
    }
  });

  it("--json carries the same cleaned strings", async () => {
    const out: string[] = [];
    await watch.run({
      argv: ["--json"],
      env: {},
      fetch: hostile,
      capsFile,
      write: (t) => out.push(t),
    });
    const parsed = JSON.parse(out.join(""));
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(parsed.caps);
    expect(strings.join(" ")).toContain("from the registry");
    for (const value of strings) {
      expect(value, value).not.toContain("::");
      expect(value, value).not.toContain("##[");
      expect(value, value).not.toMatch(CONTROL);
      expect(value, value).not.toContain("\n");
    }
  });
});

describe("the pins of this repository end themselves", () => {
  const T = "config/training-envs.json";
  const byId = (id: string) => caps.caps.find((c) => c.id === id) as Cap;
  const lift = (
    l: Record<string, unknown>,
    table: Record<string, unknown> = {},
    tag: string | null = null,
  ) => watch.evaluateLift(l, getJsonOf(table), getJsonOf(table), async () => tag);
  const leavesOf = (l: Record<string, unknown>): Array<Record<string, unknown>> =>
    l["all"] || l["any"]
      ? ((l["all"] ?? l["any"]) as Array<Record<string, unknown>>).flatMap(leavesOf)
      : [l];

  it("every remaining pin is a cap with a reason and a lift kind cap-watch can check", () => {
    for (const id of [
      "gguf-converter-llama-tag",
      "training-lock-friday-train-brain",
      "training-lock-friday-train-voice",
      "training-lock-friday-train-memory",
      "training-lock-friday-train-lite",
      "brain-torch-cu126",
      "cuda-12-family",
      "wheelhouse-lock-age",
      "python-fallback-3-14",
      "node-lts-line",
      "node-lts-floors",
    ]) {
      const cap = byId(id);
      expect(cap, id).toBeTruthy();
      expect(cap.reason.length, id).toBeGreaterThan(60);
      for (const leaf of leavesOf(cap.lift)) expect(watch.CAP_KINDS).toContain(leaf["kind"]);
    }
  });

  it("every path a cap reads exists in the file it names", () => {
    for (const cap of caps.caps) {
      for (const leaf of leavesOf(cap.lift)) {
        if (!leaf["file"]) continue;
        expect(
          () => watch.configValue(String(leaf["file"]), String(leaf["path"])),
          `${cap.id} ${String(leaf["path"])}`,
        ).not.toThrow();
      }
    }
  });

  it("the GGUF cap lifts only when a newer b-tag than the pinned one exists", async () => {
    const pinned = JSON.parse(read(T)).ggufConvert.tag as string;
    const newer = `b${Number(pinned.slice(1)) + 1}`;
    const gguf = byId("gguf-converter-llama-tag").lift;
    expect((await lift(gguf, {}, newer)).state).toBe("lifted");
    expect((await lift(gguf, {}, pinned)).state).toBe("held");
    expect((await lift(gguf, {}, null)).state).toBe("unknown");
  });

  it("a lock date lifts after its limit and holds before it", async () => {
    const base = {
      kind: "config-date-older-than",
      file: T,
      path: "liteKit.lockCompiled",
      days: 30,
    };
    const compiled = Date.parse(`${watch.configValue(T, "liteKit.lockCompiled")}T00:00:00Z`);
    expect((await lift({ ...base, now: compiled + 31 * 86_400_000 })).state).toBe("lifted");
    expect((await lift({ ...base, now: compiled + 29 * 86_400_000 })).state).toBe("held");
    expect((await lift({ ...base, path: "liteKit.nothing" })).state).toBe("unknown");
  });

  it("any lifts on one part, holds when all hold, and is not checked when none lifted and one could not be read", async () => {
    const held = {
      kind: "config-date-older-than",
      file: T,
      path: "liteKit.lockCompiled",
      days: 99999,
    };
    const fired = { ...held, days: -1 };
    expect((await lift({ any: [held, fired] })).state).toBe("lifted");
    expect((await lift({ any: [held, held] })).state).toBe("held");
    expect((await lift({ any: [held, { kind: "nope" }] })).state).toBe("unknown");
  });

  it("the Node caps follow the newest LTS row of nodejs.org", async () => {
    const pinned = watch.configValue("config/toolchain-versions.json", "nodeMinimum") as string;
    const major = Number(pinned.split(".")[0]);
    const index = "https://nodejs.org/dist/index.json";
    const row = (version: string) => [
      { version: "v99.0.0", lts: false },
      { version, lts: "Next" },
    ];
    expect((await lift(byId("node-lts-line").lift, { [index]: row(`v${major}.99.0`) })).state).toBe(
      "held",
    );
    expect(
      (await lift(byId("node-lts-line").lift, { [index]: row(`v${major + 2}.0.0`) })).state,
    ).toBe("lifted");
    expect(
      (await lift(byId("node-lts-floors").lift, { [index]: row(`v${major}.99.0`) })).state,
    ).toBe("lifted");
    expect((await lift(byId("node-lts-floors").lift, { [index]: row(`v${pinned}`) })).state).toBe(
      "held",
    );
  });

  it("the brain torch cap lifts when its index lists a newer final torch wheel", async () => {
    const index = "https://download.pytorch.org/whl/cu126/torch/";
    const page = (v: string) => `<a href="torch-${v}%2Bcu126-cp314-cp314-win_amd64.whl">x</a>`;
    expect((await lift(byId("brain-torch-cu126").lift, { [index]: page("2.14.1") })).state).toBe(
      "held",
    );
    expect((await lift(byId("brain-torch-cu126").lift, { [index]: page("2.15.0") })).state).toBe(
      "lifted",
    );
  });
});

describe("series held by a winget id or a vendor URL end themselves", () => {
  const GH = "https://api.github.com/repos/microsoft/winget-pkgs/contents/manifests";
  const dirs = (...names: string[]) => names.map((name) => ({ name, type: "dir" }));

  it("winget-series-exists: lifted by a larger series folder, held at the newest, a dotted series is read level by level", async () => {
    const pg = { kind: "winget-series-exists", path: "p/PostgreSQL/PostgreSQL", series: "18" };
    const table = { [`${GH}/p/PostgreSQL/PostgreSQL`]: dirs("9", "17", "18") };
    expect((await watch.evaluateLift(pg, getJsonOf(table))).state).toBe("held");
    const next = { [`${GH}/p/PostgreSQL/PostgreSQL`]: dirs("17", "18", "19") };
    const lifted = await watch.evaluateLift(pg, getJsonOf(next));
    expect(lifted.state).toBe("lifted");
    expect(lifted.detail).toContain("19");
    const ruby = { kind: "winget-series-exists", path: "r/RubyInstallerTeam/Ruby", series: "4.0" };
    const level = {
      [`${GH}/r/RubyInstallerTeam/Ruby`]: dirs("3", "4"),
      [`${GH}/r/RubyInstallerTeam/Ruby/4`]: dirs("0"),
    };
    expect((await watch.evaluateLift(ruby, getJsonOf(level))).state).toBe("held");
    level[`${GH}/r/RubyInstallerTeam/Ruby/4`] = dirs("0", "1");
    expect((await watch.evaluateLift(ruby, getJsonOf(level))).detail).toContain("4.1");
    // a file or a non-numeric folder (Preview) is not a series
    const odd = {
      [`${GH}/p/PostgreSQL/PostgreSQL`]: [...dirs("18", "Preview"), { name: "99", type: "file" }],
    };
    expect((await watch.evaluateLift(pg, getJsonOf(odd))).state).toBe("held");
  });

  it("vendor-series-above reads the Adoptium LTS, the active .NET LTS channel and the Stable MariaDB majors", async () => {
    const adoptium = { kind: "vendor-series-above", feed: "adoptium-lts", series: "25" };
    const url = "https://api.adoptium.net/v3/info/available_releases";
    expect(
      (
        await watch.evaluateLift(
          adoptium,
          getJsonOf({ [url]: { most_recent_lts: 25, most_recent_feature_release: 27 } }),
        )
      ).state,
    ).toBe("held");
    expect(
      (await watch.evaluateLift(adoptium, getJsonOf({ [url]: { most_recent_lts: 29 } }))).state,
    ).toBe("lifted");
    expect((await watch.evaluateLift(adoptium, getJsonOf({ [url]: {} }))).state).toBe("unknown");

    const dotnet = { kind: "vendor-series-above", feed: "dotnet-lts", series: "10.0" };
    const index = "https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json";
    const row = (v: string, type: string, phase: string) => ({
      "channel-version": v,
      "release-type": type,
      "support-phase": phase,
    });
    const now = {
      "releases-index": [
        row("11.0", "sts", "active"),
        row("10.0", "lts", "active"),
        row("8.0", "lts", "eol"),
      ],
    };
    expect((await watch.evaluateLift(dotnet, getJsonOf({ [index]: now }))).state).toBe("held");
    const later = {
      "releases-index": [
        row("12.0", "lts", "preview"),
        row("13.0", "lts", "active"),
        row("10.0", "lts", "active"),
      ],
    };
    expect((await watch.evaluateLift(dotnet, getJsonOf({ [index]: later }))).state).toBe("lifted");

    const maria = { kind: "vendor-series-above", feed: "mariadb-stable", series: "13.1" };
    const api = "https://downloads.mariadb.org/rest-api/mariadb/";
    const rel = (id: string, status: string) => ({ release_id: id, release_status: status });
    expect(
      (
        await watch.evaluateLift(
          maria,
          getJsonOf({ [api]: { major_releases: [rel("13.2", "RC"), rel("13.1", "Stable")] } }),
        )
      ).state,
    ).toBe("held");
    expect(
      (
        await watch.evaluateLift(
          maria,
          getJsonOf({ [api]: { major_releases: [rel("13.2", "Stable"), rel("13.1", "Stable")] } }),
        )
      ).state,
    ).toBe("lifted");
    expect(
      (
        await watch.evaluateLift(
          { kind: "vendor-series-above", feed: "nope", series: "1" },
          getJsonOf({}),
        )
      ).state,
    ).toBe("unknown");
  });

  it("visual-studio-channel: a real channel manifest of the next number lifts, the search page aka.ms sends unknown numbers to holds", async () => {
    const lift = { kind: "vendor-series-above", feed: "visual-studio-channel", series: "18" };
    const url = "https://aka.ms/vs/19/stable/channel";
    const held = await watch.evaluateLift(
      lift,
      getJsonOf({ [url]: "<html>bing search</html>" }),
      getJsonOf({ [url]: "<html>bing search</html>" }),
    );
    expect(held.state).toBe("held");
    const text = '{"channelId":"VisualStudio.19.Release"}';
    const open = await watch.evaluateLift(
      lift,
      getJsonOf({ [url]: text }),
      getJsonOf({ [url]: text }),
    );
    expect(open.state).toBe("lifted");
  });

  it("every series cap names a kind cap-watch knows and a winget id that matches the row it holds", () => {
    const rows = read("electron/toolchain.cjs");
    for (const [id, wingetId] of [
      ["winget-postgresql-18", "PostgreSQL.PostgreSQL.18"],
      ["winget-ruby-4-0", "RubyInstallerTeam.Ruby.4.0"],
      ["winget-php-8-6", "PHP.PHP.8.6"],
      ["winget-windows-sdk-28000", "Microsoft.WindowsSDK.10.0.28000"],
      ["temurin-lts-25", "EclipseAdoptium.Temurin.25.JDK"],
      ["dotnet-lts-10", "Microsoft.DotNet.SDK.10"],
    ]) {
      const cap = caps.caps.find((c) => c.id === id);
      expect(cap, id).toBeTruthy();
      expect(watch.CAP_KINDS).toContain(cap!.lift["kind"]);
      expect(rows, wingetId).toContain(`winget: "${wingetId}"`);
    }
  });
});

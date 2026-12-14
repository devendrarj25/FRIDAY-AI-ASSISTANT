/**
 * Pinned local runners against the newest official release. Nothing here reaches the network: a fake fetch stands
 * in for GitHub, and no result depends on today's date.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const status = require("../../scripts/runners-status.cjs") as {
  compareTags: (a: string, b: string) => -1 | 0 | 1 | null;
  classify: (pinned: string, newest: string | null) => "current" | "behind" | "unknown";
  newestTag: (repo: string, options: { fetchImpl: unknown }) => Promise<string | null>;
  sourcedRunners: (config: unknown) => Array<{ id: string; name: string }>;
  report: (
    config: unknown,
    options: {
      fetchImpl?: unknown;
      installed?: Record<string, string>;
      resolve?: (id: string) => Promise<Record<string, unknown>>;
    },
  ) => Promise<Array<{ id: string; state: string; action: string; latest: string | null }>>;
  detectInstalled: (options?: {
    env?: Record<string, string>;
    find?: () => { exe: string; version: string | null } | null;
  }) => Record<string, string>;
  format: (rows: unknown) => string;
  oneLine: (rows: unknown[]) => string;
  runUpdate: (
    config: unknown,
    options: {
      installed?: Record<string, string>;
      resolve?: (id: string) => Promise<Record<string, unknown>>;
    },
  ) => Promise<Array<{ id: string; state: string; reason: string }>>;
};

describe("comparing release tags", () => {
  it("orders llama.cpp build numbers and semver tags by number, not by text", () => {
    expect(status.compareTags("b9000", "b11609")).toBe(-1);
    expect(status.compareTags("b12230", "b12230")).toBe(0);
    expect(status.compareTags("v0.40.15", "v0.40.4")).toBe(1);
    expect(status.compareTags("v0.8.6", "v0.10.0")).toBe(-1);
    expect(status.compareTags("v1.2", "v1.2.0")).toBe(0);
  });

  it("does not compare what it cannot read", () => {
    expect(status.compareTags("v1.0.0-rc1", "v1.0.0")).toBeNull();
    expect(status.compareTags("", "b1")).toBeNull();
    expect(status.classify("b1", null)).toBe("unknown");
    expect(status.classify("nightly", "b2")).toBe("unknown");
  });

  it("says behind only when the newest is really newer", () => {
    expect(status.classify("b11609", "b12230")).toBe("behind");
    expect(status.classify("b12230", "b12230")).toBe("current");
    expect(status.classify("b12231", "b12230")).toBe("current");
  });
});

describe("reading the newest release", () => {
  const ok = (tag: string) => async () => ({ ok: true, json: async () => ({ tag_name: tag }) });

  it("returns the tag, and null for a refusal, a failure or a body without one", async () => {
    expect(await status.newestTag("a/b", { fetchImpl: ok("v1.2.3") })).toBe("v1.2.3");
    expect(await status.newestTag("a/b", { fetchImpl: async () => ({ ok: false }) })).toBeNull();
    expect(
      await status.newestTag("a/b", {
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    ).toBeNull();
    expect(
      await status.newestTag("a/b", {
        fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
      }),
    ).toBeNull();
  });

  it("builds one row per runner with a source and never fails when GitHub is out of reach", async () => {
    const config = {
      runners: [
        { id: "ollama", name: "Ollama", source: { sources: [] } },
        { id: "lmstudio", name: "LM Studio", source: null },
        { id: "llamacpp", name: "llama.cpp", source: { sources: [] } },
      ],
    };
    expect(status.sourcedRunners(config).map((row) => row.id)).toEqual(["ollama", "llamacpp"]);
    const rows = await status.report(config, {
      installed: { ollama: "v0.40.4", llamacpp: "b12230" },
      resolve: async (id: string) =>
        id === "ollama"
          ? { ok: true, tag: "v0.40.15", version: "0.40.15", action: "update" }
          : { ok: false, reason: "offline", action: "none" },
    });
    expect(rows.map((row) => [row.id, row.state, row.action])).toEqual([
      ["ollama", "behind", "update"],
      ["llamacpp", "unknown", "none"],
    ]);
    const text = status.format(rows);
    expect(text).toContain("BEHIND");
    expect(text).toContain("--update");
    expect(text).toContain("UNKNOWN");
  });

  it("a runner that is not installed is kept, and the reason says the installer adds it and the updater only updates", async () => {
    const config = { runners: [{ id: "llamacpp", name: "llama.cpp", source: { sources: [] } }] };
    const results = await status.runUpdate(config, {
      installed: {},
      resolve: async () => ({ ok: true, tag: "b12230", version: "b12230", action: "update" }),
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "llamacpp",
      state: "KEPT",
      reason:
        "not installed here: the engine installer adds it, the updater only updates an installed runner",
    });
  });

  it("a newer release is offered at once: there is no waiting period", async () => {
    const config = {
      runners: [{ id: "ollama", name: "Ollama", source: { sources: [] } }],
    };
    const rows = await status.report(config, {
      installed: { ollama: "v0.40.17" },
      resolve: async () => ({ ok: true, tag: "v0.40.19", version: "0.40.19", action: "update" }),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "behind", action: "update", latest: "v0.40.19" });
    expect(status.oneLine(rows)).toContain("Ollama v0.40.17 installed (newer v0.40.19)");
    expect(Object.keys(status)).not.toContain("oldEnough");
    expect(Object.keys(status)).not.toContain("MIN_RELEASE_AGE_DAYS");
  });

  it("oneLine is the single informational line Doctor prints: what is installed, the newer release, never a fault", () => {
    const rows = [
      { id: "ollama", name: "Ollama", installed: "v0.40.17", latest: "v0.40.19", state: "behind" },
      {
        id: "llamacpp",
        name: "llama.cpp",
        installed: "b12774",
        latest: "b12774",
        state: "current",
      },
      { id: "kobold", name: "KoboldCpp", installed: "v1.2", latest: null, state: "unknown" },
      { id: "jan", name: "Jan", installed: null, latest: "v0.9.0", state: "absent" },
    ];
    const line = status.oneLine(rows);
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain("informational, never a fault");
    expect(line).toContain("Ollama v0.40.17 installed (newer v0.40.19)");
    expect(line).toContain("llama.cpp b12774 installed (current)");
    expect(line).toContain("KoboldCpp v1.2 installed (newest not read)");
    expect(line).toContain("Jan not installed (newest v0.9.0)");
    expect(line).not.toContain("BEHIND");
    expect(status.oneLine([])).toContain("none to compare");
  });
});

describe("the runners that setup and Doctor read", () => {
  const config = JSON.parse(readFileSync("config/local-runners.json", "utf8")) as {
    runners: Array<{ id: string; source?: unknown; release: { asset?: string } | null }>;
  };

  it("each downloadable runner names a source and writes no tag, size or digest", () => {
    for (const id of ["ollama", "llamacpp", "jan", "gpt4all", "koboldcpp"]) {
      const row = config.runners.find((r) => r.id === id)!;
      expect(row.source, id).toBeTruthy();
      expect(row.release, id).toMatchObject({ tag: null, url: null, bytes: null, sha256: null });
    }
    expect(status.sourcedRunners(config).length).toBe(5);
  });

  it("finds the installed Ollama through the app's own detection, as a v-tag, and never raises a fault", () => {
    expect(status.detectInstalled({ find: () => ({ exe: "x", version: "0.40.19" }) })).toEqual({
      ollama: "v0.40.19",
    });
    expect(status.detectInstalled({ find: () => ({ exe: "x", version: null }) })).toEqual({});
    expect(status.detectInstalled({ find: () => null })).toEqual({});
    expect(
      status.detectInstalled({
        find: () => {
          throw new Error("no such file");
        },
      }),
    ).toEqual({});
  });

  it("hands the detected versions to the report that Doctor and `npm run runners:status` print", () => {
    const script = readFileSync("scripts/runners-status.cjs", "utf8");
    expect(script).toContain("detectInstalled(deps.root ? { root: deps.root } : {})");
    expect(script).toContain("const rows = await report(config, options)");
  });

  it("is run by Doctor as information that cannot fail the run", () => {
    const doctor = readFileSync("scripts/doctor.cjs", "utf8");
    // One informational line, unless FRIDAY_VERBOSE=1 asks for the detail rows.
    expect(doctor).toContain('node("runners-status.cjs"');
    expect(doctor).toContain('["--line"]');
    const script = readFileSync("scripts/runners-status.cjs", "utf8");
    expect(script).toMatch(/args\.has\("--strict"\)\s*&&\s*rows\.some/);
    expect(script).toContain("process.exitCode = code");
    expect(readFileSync("package.json", "utf8")).toContain(
      '"runners:status": "node scripts/runners-status.cjs"',
    );
  });
});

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
  pinnedRunners: (config: unknown) => Array<{ id: string; repo: string; pinned: string }>;
  report: (
    config: unknown,
    options: { fetchImpl: unknown },
  ) => Promise<Array<{ id: string; state: string }>>;
  detectInstalled: (options?: {
    env?: Record<string, string>;
    find?: () => { exe: string; version: string | null } | null;
  }) => Record<string, string>;
  format: (rows: unknown, checked: string) => string;
  oneLine: (rows: unknown[]) => string;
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

  it("builds one row per pinned runner and never fails when GitHub is out of reach", async () => {
    const config = {
      runners: [
        { id: "ollama", name: "Ollama", release: { repo: "ollama/ollama", tag: "v0.40.4" } },
        { id: "lmstudio", name: "LM Studio", release: null },
        {
          id: "llamacpp",
          name: "llama.cpp",
          release: { repo: "ggml-org/llama.cpp", tag: "b12230" },
        },
      ],
    };
    expect(status.pinnedRunners(config).map((row) => row.id)).toEqual(["ollama", "llamacpp"]);
    const rows = await status.report(config, {
      fetchImpl: async (url: string) =>
        url.includes("ollama/ollama")
          ? { ok: true, json: async () => ({ tag_name: "v0.40.15" }) }
          : { ok: false },
    });
    expect(rows.map((row) => [row.id, row.state])).toEqual([
      ["ollama", "behind"],
      ["llamacpp", "unknown"],
    ]);
    const text = status.format(rows, "2026-11-09");
    expect(text).toContain("BEHIND");
    expect(text).toContain("record its SHA-256");
    expect(text).toContain("UNKNOWN");
  });

  it("offers a newer release only when it is a week old, by an injected clock", async () => {
    const config = {
      runners: [
        { id: "ollama", name: "Ollama", release: { repo: "a/b", tag: "v0.40.17" } },
        { id: "kobold", name: "KoboldCpp", release: { repo: "c/d", tag: "v1.124.2" } },
      ],
    };
    const fetchImpl = async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes("a/b")
          ? { tag_name: "v0.40.19", published_at: "2026-11-24T00:00:00Z" }
          : { tag_name: "v1.125.1", published_at: "2026-11-22T00:00:00Z" },
    });
    const now = Date.parse("2026-11-26T00:00:00Z");
    const rows = (await status.report(config, {
      fetchImpl,
      now,
      installed: { ollama: "v0.40.19" },
    } as never)) as Array<{
      id: string;
      state: string;
      offer: boolean;
    }>;
    expect(rows.map((row) => [row.id, row.state, row.offer])).toEqual([
      ["ollama", "behind", false],
      ["kobold", "behind", false],
    ]);
    const young = status.oneLine(rows);
    expect(young).not.toContain("newer");
    expect(young).toContain("Ollama v0.40.19 installed, pin v0.40.17 (current)");
    const later = (await status.report(config, {
      fetchImpl,
      now: Date.parse("2026-12-02T00:00:00Z"),
    } as never)) as unknown as Array<{ offer: boolean }>;
    expect(later.map((row) => row.offer)).toEqual([true, true]);
    expect(status.oneLine(later)).toContain("KoboldCpp v1.124.2 (newer v1.125.1)");
  });

  it("oneLine is the single informational line Doctor prints: pins, the newer release, never a fault", () => {
    const rows = [
      { id: "ollama", name: "Ollama", pinned: "v0.40.17", newest: "v0.40.19", state: "behind" },
      { id: "llamacpp", name: "llama.cpp", pinned: "b12619", newest: "b12619", state: "current" },
      { id: "kobold", name: "KoboldCpp", pinned: "v1.2", newest: null, state: "unknown" },
    ];
    const line = status.oneLine(rows);
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain("informational, never a fault");
    expect(line).toContain("Ollama v0.40.17 (newer v0.40.19)");
    expect(line).toContain("llama.cpp b12619 (current)");
    expect(line).toContain("KoboldCpp v1.2 (newest not read)");
    expect(line).not.toContain("BEHIND");
    expect(status.oneLine([])).toContain("none to compare");
  });
});

describe("the pins that setup downloads", () => {
  const config = JSON.parse(readFileSync("config/local-runners.json", "utf8")) as {
    runners: Array<{
      id: string;
      release: {
        tag: string;
        asset: string;
        url: string;
        sha256: string | null;
        bytes: number;
      } | null;
    }>;
  };
  const pin = (id: string) => config.runners.find((row) => row.id === id)!.release!;

  it("names the same tag in the asset, the address and the pin, with a SHA-256 and a size", () => {
    for (const id of ["ollama", "llamacpp"]) {
      const release = pin(id);
      expect(release.url, id).toContain(`/download/${release.tag}/${release.asset}`);
      expect(release.sha256, id).toMatch(/^[0-9a-f]{64}$/);
      expect(release.bytes, id).toBeGreaterThan(1_000_000);
    }
    expect(pin("llamacpp").asset).toBe(`llama-${pin("llamacpp").tag}-bin-win-cpu-x64.zip`);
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
    expect(script).toContain("report(config, { installed: detectInstalled() })");
  });

  it("is run by Doctor as information that cannot fail the run", () => {
    const doctor = readFileSync("scripts/doctor.cjs", "utf8");
    // One informational line, unless FRIDAY_VERBOSE=1 asks for the detail rows.
    expect(doctor).toContain('node("runners-status.cjs"');
    expect(doctor).toContain('["--line"]');
    const script = readFileSync("scripts/runners-status.cjs", "utf8");
    expect(script).toMatch(/process\.exitCode =\s*args\.includes\("--strict"\)\s*&&\s*rows\.some/);
    expect(readFileSync("package.json", "utf8")).toContain(
      '"runners:status": "node scripts/runners-status.cjs"',
    );
  });
});

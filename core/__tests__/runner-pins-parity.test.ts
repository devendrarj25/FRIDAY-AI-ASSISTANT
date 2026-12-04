/**
 * config/local-runners.json keeps the CHOICE of each runner (id, repo, asset name, backends) and a `source` that says
 * where its newest release is read from. electron/toolchain.cjs (the toolchain row) names the same repositories, so one
 * path never installs a different project than the other. No tag, address, size or digest is written in the config.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type Source = { kind: string; repo?: string; asset?: string; allowPrerelease?: boolean };
type Runner = {
  id: string;
  release: { repo: string; asset?: string } | null;
  source?: { sources: Source[]; verify?: unknown; digest?: string } | Source;
  backends?: string[];
  arches?: string[];
};
const config = JSON.parse(readFileSync("config/local-runners.json", "utf8")) as {
  runners: Runner[];
};
const { TOOLS } = require("../../electron/toolchain.cjs") as {
  TOOLS: Array<{ id: string; pinRunner?: string; latest?: { kind: string; ref: string } }>;
};
const llama = require("../../electron/llama-runtime.cjs") as {
  runnerSpec: (id: string) => { sources: Source[] } | null;
};

const sourced = config.runners.filter((row) => row.source);
/** The toolchain row that installs the runner of this repository: it names the runner (`pinRunner`) and the same repo. */
const toolFor = (repo: string) =>
  TOOLS.find(
    (tool) => tool.pinRunner && tool.latest?.kind === "github" && tool.latest.ref === repo,
  );

describe("runner choices agree between local-runners.json and the toolchain", () => {
  it("five runners name a source, and every release source names the repository of its release", () => {
    expect(sourced.map((row) => row.id).sort()).toEqual(
      ["gpt4all", "jan", "koboldcpp", "llamacpp", "ollama"].sort(),
    );
    for (const row of sourced) {
      const spec = llama.runnerSpec(row.id)!;
      const releases = spec.sources.filter((s) => s.kind === "github-releases");
      expect(releases.length, row.id).toBeGreaterThanOrEqual(1);
      expect(releases[0]!.repo, row.id).toBe(row.release!.repo);
    }
  });

  it("the toolchain rows that install a runner use the same repository as the config", () => {
    const both = sourced.filter((row) => toolFor(row.release!.repo));
    expect(both.length).toBeGreaterThanOrEqual(1);
    // a row and its runner name each other, and both name the one repository
    for (const row of both) expect(toolFor(row.release!.repo)?.pinRunner, row.id).toBe(row.id);
    expect(toolFor("LostRuins/koboldcpp")?.id).toBe("KoboldCpp");
    expect(toolFor("ggml-org/llama.cpp")?.id).toBe("llama.cpp");
  });

  it("writes no tag, address, size, digest or date of any release", () => {
    const text = JSON.stringify(config);
    expect(/"sha256"\s*:\s*"[0-9a-f]{64}"/.test(text)).toBe(false);
    expect(/b1[0-9]{4}/.test(text)).toBe(false);
    expect(/v0\.40\.17|v1\.125\.1|v0\.8\.8|v3\.10\.0/.test(text)).toBe(false);
    expect(text).not.toContain("publishedAt");
    expect(text).not.toContain("urlPattern");
    for (const row of config.runners) {
      for (const key of ["tag", "url", "bytes", "sha256"])
        expect((row.release as Record<string, unknown> | null)?.[key] ?? null, row.id).toBeNull();
    }
  });

  it("llama.cpp follows the b-tag releases (marked pre-release upstream) and Ollama asks its own update API first", () => {
    const cpp = llama.runnerSpec("llamacpp")!.sources[0]!;
    expect(cpp).toMatchObject({
      kind: "github-releases",
      repo: "ggml-org/llama.cpp",
      allowPrerelease: true,
    });
    expect(llama.runnerSpec("ollama")!.sources.map((s) => s.kind)).toEqual([
      "ollama-update",
      "github-releases",
    ]);
    const cppRow = config.runners.find((row) => row.id === "llamacpp")!;
    expect(cppRow.backends).toEqual([
      "cpu",
      "vulkan",
      "cuda-12.4",
      "cuda-13.5",
      "opencl-adreno",
      "openvino",
      "sycl",
      "rocm",
    ]);
    expect(cppRow.arches).toEqual(["x64", "arm64"]);
  });
});

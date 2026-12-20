/**
 * A llama.cpp build the plan finds present (action "present", so no archive download job) is still checked in the
 * engines phase: a current build prints the ok line and records a reuse, an older one is updated with the build in use
 * kept as the fallback, and the stage counts it as held. A fake build on disk, a fake resolver and a fake downloader
 * only: no network, no real llama.cpp, nothing that depends on today's date or this PC.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const llama = req(path.join(repo, "electron/llama-runtime.cjs"));
const ledger = req(path.join(repo, "scripts/setup-ledger.cjs"));

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function withBuild(version: string, backend = "cpu"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-llama-present-"));
  dirs.push(dir);
  const folder = path.join(llama.engineDir(dir), `b${version}-${backend}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, process.platform === "win32" ? "llama-server.exe" : "llama-server"),
    "x",
  );
  writeFileSync(
    path.join(folder, ".friday-engine.json"),
    JSON.stringify({ id: "llama.cpp", tag: `b${version}`, version, backend, installedAt: 1 }),
  );
  return dir;
}

const env = (extra: Record<string, string> = {}) => ({
  FRIDAY_PREFETCH: "1",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_CHAT: "0",
  FRIDAY_PREFETCH_OLLAMA: "0",
  FRIDAY_PREFETCH_LLAMACPP: "",
  FRIDAY_AUTO_INSTALL: "1",
  FRIDAY_MODEL_FRESHNESS: "0",
  FRIDAY_SETUP_UPDATE: "1",
  FRIDAY_OFFLINE: "",
  CI: "",
  GITHUB_ACTIONS: "",
  ...extra,
});

const release = (version: string) => ({
  ok: true,
  version,
  tag: `b${version}`,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/b${version}/llama-b${version}-bin-win-cpu-x64.zip`,
  sha256: "a".repeat(64),
  size: 25_000_000,
  assetName: `llama-b${version}-bin-win-cpu-x64.zip`,
});

async function engines(root: string, newest: string, extra: Record<string, string> = {}) {
  const lines: string[] = [];
  const asked: string[] = [];
  const downloads: string[] = [];
  const e = env(extra);
  const rows = await prefetch.prefetch(root, {
    env: e,
    platform: "win32",
    log: (line: string) => lines.push(line),
    phases: ["engines"],
    board: null,
    // the day stamps of this test's own folder, never this checkout's
    policyRoot: root,
    huggingFaceTools: () => "1.0.0",
    // the newest release as the installer's pin (no network): its CPU zip is what an update of a CPU build asks for
    llama: {
      pin: {
        kind: "pinned",
        version: newest,
        tag: `b${newest}`,
        assets: [
          {
            name: release(newest).assetName,
            url: release(newest).url,
            bytes: 1000,
            sha256: "a".repeat(64),
          },
        ],
      },
      health: async () => ({ ok: true }),
    },
    thisPc: { plan: { llama: { action: "present" } }, voicePlan: null, facts: null },
    resolveRunner: async (id: string) => {
      asked.push(id);
      return id === "llamacpp" ? release(newest) : { ok: false };
    },
    // every download fails here: an update of a present build must keep the build in use
    download: async (job: { modelId: string }) => {
      downloads.push(job.modelId);
      return { ok: false, error: "offline in this test" };
    },
  });
  return { rows, text: lines.join("\n"), asked, downloads, env: e };
}

describe("a llama.cpp build the plan finds present is checked, not skipped", () => {
  it("the plan's present action still creates no archive download job", () => {
    const jobs = prefetch.prefetchPlan("C:/f", env(), "win32", {
      pins: { llamacpp: release("13000") },
      llama: { action: "present" },
    });
    expect(jobs.some((j: { id: string }) => j.id === "llamacpp-runtime")).toBe(false);
  });

  it("a current build prints the ok line with its version and backend and records a reuse", async () => {
    const root = withBuild("13000");
    const r = await engines(root, "13000");
    expect(r.asked).toContain("llamacpp");
    expect(r.text).toMatch(/\[FRIDAY\] ok {7}llama\.cpp already installed at .+ \(b13000, cpu\)$/m);
    expect(r.downloads).toEqual([]);
    expect(r.rows.some((row: { ok: boolean }) => row.ok === false)).toBe(false);
    expect(ledger.readLedger({ root }).items["engine:llamacpp"]).toMatchObject({
      state: "verified",
      action: "reuse",
      version: "13000",
    });
  });

  it("an older build is updated with the build in use kept as the fallback; a failed update is a notice, not a failure", async () => {
    const root = withBuild("12000");
    const r = await engines(root, "13000");
    expect(r.text).not.toMatch(/llama\.cpp already installed/);
    // the update was really tried on the backend in use: the newer CPU zip was asked for (a CPU build is replaced by
    // the newer CPU build; the chain is never emptied by dropping its CPU step)
    expect(r.downloads.length).toBeGreaterThan(0);
    // the installer ran with keepCurrent: its failure keeps the cpu build in use, said once as a notice
    expect(r.text).toMatch(/\[FRIDAY\] NOTE {5}llama\.cpp: .*; the cpu build stays in use/);
    expect(r.text.match(/llama\.cpp/g)?.length).toBeGreaterThan(0);
    expect(r.text).not.toMatch(/llama\.cpp update did not finish/);
    expect(r.rows.some((row: { ok: boolean }) => row.ok === false)).toBe(false);
    expect(llama.installedBuild(root)?.backend).toBe("cpu");
  });

  it("FRIDAY_PREFETCH_LLAMACPP=0 leaves a present build alone: no release read, no line", async () => {
    const root = withBuild("12000");
    const r = await engines(root, "13000", { FRIDAY_PREFETCH_LLAMACPP: "0" });
    expect(r.asked).not.toContain("llamacpp");
    expect(r.text).not.toMatch(/\[FRIDAY\].*llama\.cpp/);
    expect(r.downloads).toEqual([]);
  });

  it("the engines presence count includes a present build (the source counts both plan actions)", () => {
    const src = req("node:fs").readFileSync(path.join(repo, "scripts/prefetch-models.cjs"), "utf8");
    expect(src).toMatch(
      /llamaCppWanted\(env, platform, plan\?\.llama\) \|\|\s+llamaCppPresentChecked\(env, platform, plan\?\.llama, null\)\) &&\s+llamaRuntime\.installed\(root\)/,
    );
  });
});

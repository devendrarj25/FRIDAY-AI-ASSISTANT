/**
 * MinGit is the agents' git when the machine Git is missing or does not answer `git --version`.
 * The setup toolkit step installs it as a fallback job after the Git row; a PC whose Git works never downloads it.
 * No network and no installs: the toolchain is a stand-in.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

type Detected = Record<string, string>;

/** A stand-in toolchain: `installed` answers detectTools; a job named in `makes` adds that tool afterwards. */
function stub(installed: Detected, makes: Record<string, string> = {}, fails: string[] = []) {
  const jobs: string[] = [];
  const state = { ...installed };
  return {
    jobs,
    detectTools: async () => ({
      tools: Object.entries(state).map(([id, version]) => ({ id, installed: true, version })),
    }),
    wingetUpgrades: async () => ({}),
    toolById: (id: string) => ({ id }),
    latestFor: async () => null,
    runJob: async (job: { id: string }, emit: (e: unknown) => void) => {
      jobs.push(job.id);
      emit({ id: job.id, progress: 100 });
      if (makes[job.id]) state[job.id] = makes[job.id] as string;
      return fails.includes(job.id)
        ? { ok: false, error: "declined" }
        : { ok: true, probe: { version: "1.0.0" } };
    },
  };
}

const everyDefault = (): Detected =>
  Object.fromEntries(
    manifest.prefetch.map((row: { id: string }) => [
      row.id,
      row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
    ]),
  );
const withoutGit = (): Detected => {
  const all = everyDefault();
  delete all["Git"];
  return all;
};

async function run(toolchainStub: ReturnType<typeof stub>) {
  const lines: string[] = [];
  const rows = await toolkit.prefetchToolkit("C:/friday", {
    platform: "win32",
    env: { CI: "", GITHUB_ACTIONS: "" },
    ledger: toolkit.memoryLedger(),
    toolchain: toolchainStub,
    progressLine: () => "",
    log: (line: string) => lines.push(line),
  });
  return { rows, text: lines.join("\n") };
}

describe("MinGit fallback in the setup toolkit", () => {
  it("is declared once, tied to the Git row, and is a real Install Manager row with its pinned size", () => {
    expect(manifest.gitFallback).toMatchObject({ id: "MinGit", when: "Git" });
    expect(manifest.gitFallback.approxBytes).toBe(52686313);
    expect(manifest.gitFallback.why).toBeTruthy();
    toolchain.syncExtensions("");
    expect(toolchain.toolById("MinGit")).toBeTruthy();
    expect(manifest.prefetch.some((row: { id: string }) => row.id === "MinGit")).toBe(false);
  });

  it("installs MinGit after Git when the machine Git is still missing", async () => {
    const tools = stub(withoutGit(), {}, ["Git"]);
    const { rows, text } = await run(tools);
    expect(tools.jobs).toEqual(["Git", "MinGit"]);
    expect(rows.find((row: { id: string }) => row.id === "MinGit")).toMatchObject({ ok: true });
    expect(text).toMatch(/MinGit/);
  });

  it("does not download MinGit when the Git row installs and answers", async () => {
    const tools = stub(withoutGit(), { Git: "2.50.0" });
    const { rows } = await run(tools);
    expect(tools.jobs).toEqual(["Git"]);
    expect(rows.find((row: { id: string }) => row.id === "MinGit")).toMatchObject({
      ok: true,
      skipped: true,
      downloaded: false,
    });
  });

  it("does not download MinGit on a PC whose Git already works", async () => {
    const tools = stub(everyDefault());
    const { rows } = await run(tools);
    expect(tools.jobs).toEqual([]);
    expect(rows.find((row: { id: string }) => row.id === "MinGit")).toMatchObject({
      skipped: true,
      downloaded: false,
    });
  });
});

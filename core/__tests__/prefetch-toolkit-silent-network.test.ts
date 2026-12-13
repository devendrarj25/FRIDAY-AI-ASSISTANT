/**
 * A dead or silent network must never leave the toolkit step mute or starve the installs behind a version check:
 * the first line is printed before the PC is probed, a status line follows every heartbeat while the newest releases
 * are asked for, a missing tool is installed first, and a check that never answers is given up inside its budget with
 * one NOTE (no update claimed, no row failed). Resolver and toolchain are stubs: no network, no PC, no sleeps.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

const prefetchIds = () => manifest.prefetch.map((row: { id: string }) => row.id) as string[];

type Job = { id: string; action: string };

/** Every default tool installed except `missing`; an event list shows the order of the steps. */
function fakeToolchain(events: string[], missing: string[]) {
  const jobs: Job[] = [];
  return {
    jobs,
    detectTools: async () => {
      events.push("detect");
      return {
        tools: prefetchIds().map((id) => ({
          id,
          installed: !missing.includes(id),
          version: missing.includes(id) ? "" : id === ".NET SDK" ? "10.0.100" : "1.0.0",
        })),
      };
    },
    wingetUpgrades: async () => ({}),
    toolById: (id: string) => ({ id }),
    latestFor: async () => null,
    runJob: async (job: Job, emit: (e: unknown) => void) => {
      events.push(`job:${job.id}`);
      jobs.push(job);
      emit({ id: job.id, progress: 100 });
      return { ok: true };
    },
  };
}

describe("the toolkit step with a network that never answers", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "toolkit-silent-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const base = (extraEnv: Record<string, string> = {}) => ({
    platform: "win32",
    env: {
      CI: "",
      GITHUB_ACTIONS: "",
      FRIDAY_RUN_ID: "setup-run00001",
      FRIDAY_PREFETCH_TOOLKIT_CHECK_SECONDS: "0.3",
      ...extraEnv,
    },
    ledger: toolkit.memoryLedger(),
    heartbeatMs: 20,
    retryPauseMs: 0,
  });

  it("speaks before it probes, installs the missing tool, gives up the check and fails nothing", async () => {
    const events: string[] = [];
    const stub = fakeToolchain(events, ["fzf"]);
    const lines: string[] = [];
    const resolver = {
      resolve: (spec: unknown) => {
        events.push(`resolve:${typeof spec === "string" ? spec : (spec as { id: string }).id}`);
        return new Promise(() => {});
      },
    };
    const started = Date.now();
    const rows = await toolkit.prefetchToolkit(dir, {
      ...base(),
      toolchain: stub,
      pinResolver: resolver,
      log: (line: string) => {
        events.push("log");
        lines.push(line);
      },
    });
    const text = lines.join("\n");
    // The first thing the owner sees comes before the PC is probed and before any release is asked for.
    expect(events[0]).toBe("log");
    expect(lines[0]).toMatch(/checking \d+ tools on this PC/);
    expect(events.indexOf("log")).toBeLessThan(events.indexOf("detect"));
    // A status line follows the heartbeat while the newest releases are asked for.
    expect(lines.filter((line) => /checking newest release: \S/.test(line)).length).toBeGreaterThan(
      1,
    );
    // The missing tool is installed even though the check never answers, and before any installed tool is asked.
    expect(stub.jobs).toContainEqual(expect.objectContaining({ id: "fzf", action: "install" }));
    // The check is given up inside its budget (the run settles), with exactly one NOTE and no failed row.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(lines.filter((line) => /version check skipped for \d+ tools?/.test(line))).toHaveLength(
      1,
    );
    expect(text).toMatch(/GitHub did not answer; checked again on the next run/);
    expect(rows.filter((row: { ok: boolean }) => !row.ok)).toEqual([]);
    expect(rows.find((row: { id: string }) => row.id === "fzf")).toMatchObject({ ok: true });
    // No update is claimed for a tool whose release was never read.
    expect(stub.jobs.filter((job) => job.action === "update")).toEqual([]);
  }, 30_000);

  it("never asks for a newer release of an installed tool before the missing ones are installed", async () => {
    const events: string[] = [];
    const stub = fakeToolchain(events, ["fzf"]);
    const answers = new Set<string>();
    const resolver = {
      resolve: async (spec: unknown) => {
        const id = typeof spec === "string" ? spec : (spec as { id: string }).id;
        events.push(`resolve:${id}`);
        answers.add(id);
        return { ok: false, id, version: null, reason: "offline" };
      },
    };
    await toolkit.prefetchToolkit(dir, {
      ...base(),
      toolchain: stub,
      pinResolver: resolver,
      log: () => undefined,
    });
    const job = events.indexOf("job:fzf");
    expect(job).toBeGreaterThan(-1);
    const installedAsked = events.findIndex(
      (event, at) => event.startsWith("resolve:") && event !== "resolve:fzf" && at >= 0,
    );
    expect(installedAsked === -1 || installedAsked > job).toBe(true);
  });
});

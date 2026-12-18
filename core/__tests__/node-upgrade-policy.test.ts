/**
 * How an installed tool may be replaced (config/toolchain-versions.json `upgradePolicy`, read by scripts/toolchain-newest.cjs):
 * Node.js and npm go through the verified-MSI helper only, PowerShell is never upgraded in place by the setup it hosts, every
 * other tool is guarded. Also `required` (the installed copy cannot run, or is absent) against `optional` (a supported copy
 * with a newer release out), and the Install Manager guard that installs a machine-wide tool again when its update removed
 * it. Every source is an injected fixture: no network, no date, nothing installed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const newest = require_("../../scripts/toolchain-newest.cjs");
const toolchain = require_("../../electron/toolchain.cjs");
const versions = JSON.parse(
  fs.readFileSync(path.join(root, "config", "toolchain-versions.json"), "utf8"),
) as { upgradePolicy: Record<string, string>; nodeLine: string; nodeMinimum: string };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-upgrade-policy-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("upgradePolicy", () => {
  it("is declared in config/toolchain-versions.json with Node.js and npm on the safe helper", () => {
    expect(versions.upgradePolicy).toMatchObject({
      default: "guarded",
      node: "safe-helper",
      npm: "safe-helper",
      powershell: "guarded-not-self",
    });
  });

  it("reads the table, falls back to the default, and never invents a value", () => {
    expect(newest.upgradePolicyOf("node")).toBe("safe-helper");
    expect(newest.upgradePolicyOf("npm")).toBe("safe-helper");
    expect(newest.upgradePolicyOf("powershell")).toBe("guarded-not-self");
    expect(newest.upgradePolicyOf("git")).toBe("guarded");
    const file = path.join(dir, "v.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ upgradePolicy: { default: "guarded", node: "replace-anything" } }),
    );
    expect(newest.upgradePolicyOf("node", file)).toBe("guarded");
    expect(newest.upgradePolicyOf("node", path.join(dir, "missing.json"))).toBe("guarded");
  });
});

describe("check: required and optional", () => {
  const index = (latest: string) => ({
    json: async () => [
      { version: `v${latest}`, lts: "Lithium" },
      { version: `v${versions.nodeMinimum}`, lts: "Lithium" },
    ],
  });
  const line = versions.nodeLine;
  const newer = `${line}.99.0`;

  it("a supported Node.js with a newer release out is optional, and says it goes in by the safe helper", async () => {
    const answer = await newest.check(
      "node",
      {
        root: dir,
        pc: "",
        installed: `v${versions.nodeMinimum}`,
        floor: versions.nodeMinimum,
        runId: "r1",
      },
      index(newer),
    );
    expect(answer).toMatchObject({
      action: "update",
      optional: true,
      required: false,
      upgrade: "safe-helper",
    });
  });

  it("a Node.js below its floor, or none at all, is required", async () => {
    const below = await newest.check(
      "node",
      { root: dir, pc: "", installed: "v18.0.0", floor: versions.nodeMinimum, runId: "r2" },
      index(newer),
    );
    expect(below).toMatchObject({ required: true, optional: false });
    const none = await newest.check(
      "node",
      { root: dir, pc: "", installed: "", floor: versions.nodeMinimum, runId: "r3" },
      index(newer),
    );
    expect(none).toMatchObject({ action: "install", required: true, optional: false });
  });

  it("the newest installed copy is neither required nor optional", async () => {
    const answer = await newest.check(
      "node",
      { root: dir, pc: "", installed: `v${newer}`, floor: versions.nodeMinimum, runId: "r4" },
      index(newer),
    );
    expect(answer).toMatchObject({ action: "reuse", required: false, optional: false });
  });
});

describe("the Install Manager never leaves a machine-wide tool removed by its update", () => {
  const tool = {
    id: "Node.js LTS",
    name: "Node.js LTS",
    url: "https://nodejs.org/en/download",
    machineWide: true,
  };
  const noop = () => {};

  it("Node.js has no winget upgrade (it goes through the vendor MSI) and is a machine-wide row", async () => {
    const row = toolchain.TOOLS.find((t: { id: string }) => t.id === "Node.js LTS");
    expect(row.machineWide).toBe(true);
    expect(row.noWingetUpgrade).toBe(true);
    expect(await toolchain.commandFor(row, "update")).toBeNull();
    // the control: another machine-wide row still upgrades through winget (and is guarded by ensureStillInstalled)
    const git = toolchain.TOOLS.find((t: { id: string }) => t.id === "Git");
    expect(git.machineWide).toBe(true);
    const command = await toolchain.commandFor(git, "update");
    expect(command?.[0]).toBe("winget");
    expect(command?.[1][0]).toBe("upgrade");
  });

  it("keeps the outcome of the update while the tool still answers", async () => {
    const outcome = { ok: true };
    let reinstalled = false;
    const got = await toolchain.ensureStillInstalled(tool, { root: dir }, noop, outcome, {
      probe: async () => ({ installed: true }),
      reinstall: async () => {
        reinstalled = true;
        return { ok: true };
      },
    });
    expect(got).toBe(outcome);
    expect(reinstalled).toBe(false);
  });

  it("installs it again when it is gone, and says so", async () => {
    const lines: string[] = [];
    let args: Record<string, unknown> = {};
    const got = await toolchain.ensureStillInstalled(
      tool,
      { id: tool.id, action: "update", root: dir },
      (e: { line?: string }) => e.line && lines.push(e.line),
      { ok: true },
      {
        probe: async () => ({ installed: false }),
        reinstall: async (a: Record<string, unknown>) => {
          args = a;
          return { ok: true };
        },
      },
    );
    expect(args["action"]).toBe("install");
    expect(got).toMatchObject({ ok: true, restoredAfterUpdate: true });
    expect(lines.join("\n")).toContain("is no longer installed after the update");
  });

  it("names scripts\\update-node.cmd when it cannot be installed again", async () => {
    const events: Array<{ error?: string }> = [];
    const got = await toolchain.ensureStillInstalled(
      tool,
      { id: tool.id, action: "update", root: dir },
      (e: { error?: string }) => events.push(e),
      { ok: true },
      {
        probe: async () => ({ installed: false }),
        reinstall: async () => ({ ok: false, error: "offline" }),
      },
    );
    expect(got).toMatchObject({ ok: false, removedByUpdate: true });
    expect(got.error).toContain("scripts\\update-node.cmd");
    expect(got.error).toContain("offline");
  });
});

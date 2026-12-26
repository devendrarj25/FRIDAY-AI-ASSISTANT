/**
 * Agent forge: plan → manifest (reuse installed skills) → capability-verify
 * sandbox → governance → installPack(). Never invents skill code. The owner
 * copy stays disabled. Extra file vs the prompt's list — needed to prove a
 * real folder lands on disk.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import { forgeAgent } from "../../src/lib/friday/brain/agent-forge";
import {
  forgetForgeAnswers,
  type ForgePack,
  type PackForgeHost,
} from "../../src/lib/friday/brain/tool-forge-packs";
import type { GovAction, GovItem } from "../../src/lib/friday/self/governance";

const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  installPack: (
    roots: { workspaceRoot: string },
    pack: unknown,
    hint?: string,
  ) => { ok: boolean; id?: string; path?: string; error?: string };
};
const verify = require("../../electron/capability-verify.cjs") as {
  verifyCandidate: (
    where: { root: string; roots: { appRoot: string; workspaceRoot: string } },
    draft: { tree: string; pack: unknown },
  ) => Promise<{ ok: boolean; error?: string; derivedRisk?: string; ms?: number }>;
  verifyCapability: (
    roots: { root: string },
    pack: { id: string; tree: string; dir: string },
    options?: { allowInstall?: boolean },
  ) => Promise<{ ok: boolean; status?: string; error?: string; mode?: string }>;
  smokeTest: (args: {
    root: string;
    dir: string;
    tree: string;
  }) => Promise<{ ok: boolean; mode?: string; output?: string }>;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-agent-forge-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  forgetForgeAnswers();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const TENDER_GOAL = "build me an agent that summarises today's tender deadlines";

const TENDER_MANIFEST = {
  name: "Tender deadline summariser",
  slug: "tender-deadline-summariser",
  description: "Summarise today's tender deadlines from installed tender and summary skills.",
  role: "Summarise today's tender deadlines for the owner",
  skills: ["tender.read", "skills/core/cal-date-time"],
  permissions: ["files"],
  risk: "safe",
};

async function autoApprove(action: GovAction): Promise<GovItem> {
  const result = await action.apply();
  return {
    id: "gov-test-agent-forge",
    kind: action.kind,
    title: action.title,
    rationale: action.rationale,
    risk: action.risk,
    evidence: action.evidence ?? [],
    stage: result.ok ? "completed" : "failed",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
    ...(result.ok ? {} : { error: result.detail }),
  };
}

function rejected(): Promise<GovItem> {
  return Promise.resolve({
    id: "gov-test-agent-forge",
    kind: "install",
    title: "rejected",
    rationale: "test",
    risk: "review",
    evidence: [],
    stage: "rejected",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
  });
}

/** The app's own throwaway check: the draft is written to a folder that is no capability, tried and deleted. */
function sandboxVerify(pack: ForgePack) {
  const root = temp();
  return verify.verifyCandidate(
    { root, roots: { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: root } },
    { tree: "agents", pack },
  );
}

function hostFor(ownerRoot: string, extra: Partial<PackForgeHost> = {}): PackForgeHost {
  return {
    complete: async () => ({ ok: true, text: JSON.stringify(TENDER_MANIFEST) }),
    check: sandboxVerify,
    write: async (pack) => capabilities.installPack({ workspaceRoot: ownerRoot }, pack, "agents"),
    submit: autoApprove,
    ...extra,
  };
}

describe("forgeAgent", () => {
  it("fails honestly without a desktop writer or injected host", async () => {
    const run = await forgeAgent(TENDER_GOAL);
    expect(run.stage).toBe("failed");
    expect(run.error).toMatch(/desktop app/i);
    expect(run.log[0]?.ok).toBe(false);
  });

  it("stops when a needed skill is not installed and writes nothing", async () => {
    const ownerRoot = temp();
    let installed = 0;
    const run = await forgeAgent(TENDER_GOAL, {
      host: hostFor(ownerRoot, {
        complete: async () => ({
          ok: true,
          text: JSON.stringify({ ok: false, missing: ["not-a-real-skill"] }),
        }),
        write: async (pack) => {
          installed += 1;
          return capabilities.installPack({ workspaceRoot: ownerRoot }, pack, "agents");
        },
      }),
    });
    expect(run.stage).toBe("failed");
    expect(run.error).toMatch(/not-a-real-skill/);
    expect(run.log.some((line) => line.text.includes("Writing the agent"))).toBe(true);
    expect(run.log.some((line) => /Verifying in the sandbox/.test(line.text))).toBe(false);
    expect(installed).toBe(0);
    expect(fs.existsSync(path.join(ownerRoot, "agents"))).toBe(false);
  });

  it("does not install when the owner rejects the governance gate", async () => {
    const ownerRoot = temp();
    const run = await forgeAgent(TENDER_GOAL, {
      host: hostFor(ownerRoot, { submit: rejected }),
    });
    expect(run.stage).toBe("failed");
    expect(run.error).toMatch(/did not approve/i);
    expect(run.log.some((line) => /Waiting for your approval/.test(line.text))).toBe(true);
    expect(fs.existsSync(path.join(ownerRoot, "agents", "installed"))).toBe(false);
  });

  it("retries a sandbox failure once, matching skill-forge's default bound", async () => {
    const ownerRoot = temp();
    let verifies = 0;
    const run = await forgeAgent(TENDER_GOAL, {
      maxAttempts: 3,
      host: hostFor(ownerRoot, {
        check: async (pack) => {
          verifies += 1;
          if (verifies === 1) return { ok: false, error: "sandbox exploded on purpose" };
          return sandboxVerify(pack);
        },
      }),
    });
    expect(verifies).toBe(2);
    expect(run.attempts).toBe(2);
    expect(run.stage).toBe("done");
    expect(run.log.some((line) => /sandbox exploded on purpose/.test(line.text))).toBe(true);
  });

  it("forges a tender-deadline agent: disabled folder, real capability-verify", async () => {
    const ownerRoot = temp();
    const stages: string[] = [];
    const run = await forgeAgent(TENDER_GOAL, {
      id: "tender-deadline-summariser",
      host: hostFor(ownerRoot),
      onProgress: (next) => stages.push(next.stage),
    });

    expect(run.stage).toBe("done");
    expect(run.agentId).toBe("agents/installed/tender-deadline-summariser");
    expect(run.pipeline).toBeTruthy();
    expect(run.log.some((line) => /^Planned with /.test(line.text) && line.ok)).toBe(true);
    expect(run.log.some((line) => /Writing the agent/.test(line.text) && line.ok)).toBe(true);
    expect(run.log.some((line) => /Verifying in the sandbox/.test(line.text) && line.ok)).toBe(
      true,
    );
    expect(run.log.some((line) => /Sandbox run passed/.test(line.text) && line.ok)).toBe(true);
    expect(run.log.some((line) => /Waiting for your approval/.test(line.text) && line.ok)).toBe(
      true,
    );
    expect(
      run.log.some((line) =>
        /Installed as agents\/installed\/tender-deadline-summariser/.test(line.text),
      ),
    ).toBe(true);
    expect(run.log.every((line) => line.ok || /sandbox exploded/.test(line.text))).toBe(true);
    expect(stages).toContain("planning");
    expect(stages).toContain("writing");
    expect(stages).toContain("verifying");
    expect(stages).toContain("installing");
    expect(stages).toContain("done");

    const dir = path.join(ownerRoot, "agents", "installed", "tender-deadline-summariser");
    const manifestPath = path.join(dir, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      enabled: boolean;
      verification?: { status?: string };
      role?: string;
      skills?: string[];
      id?: string;
    };
    expect(manifest.enabled).toBe(false);
    expect(manifest.verification?.status).toBe("pending");
    expect(manifest.role).toBe("Summarise today's tender deadlines for the owner");
    expect(manifest.skills).toEqual(["tender.read", "skills/core/cal-date-time"]);
    expect(manifest.id).toBe("agents/installed/tender-deadline-summariser");
  }, 60000);

  it("an agent that lists something that is not installed does not pass, whatever the coder says", async () => {
    const ownerRoot = temp();
    const known = new Set(["tender.read", "skills/core/cal-date-time"]);
    const run = await forgeAgent(TENDER_GOAL, {
      maxAttempts: 2,
      host: hostFor(ownerRoot, {
        complete: async () => ({
          ok: true,
          text: JSON.stringify({ ...TENDER_MANIFEST, skills: ["tender.read", "not-real"] }),
        }),
        check: async (pack) => {
          const missing = (pack["skills"] as string[]).filter((id) => !known.has(id));
          return missing.length
            ? { ok: false, error: `not installed: ${missing.join(", ")}` }
            : { ok: true };
        },
      }),
    });
    expect(run.stage).toBe("failed");
    expect(run.error).toContain("not-real");
    expect(run.attempts).toBe(2);
    expect(fs.existsSync(path.join(ownerRoot, "agents"))).toBe(false);
  });
});

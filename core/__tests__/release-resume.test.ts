/**
 * A rerun of FRIDAY Release must reuse an existing release pull request,
 * publish an already-merged unpublished line once, and refuse to move a
 * tag that is already a GitHub release.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { load as parseYaml } from "js-yaml";
import { writeCommandStub } from "./helpers/platform-command";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const orchestrator = require_(path.join(ROOT, "scripts/orchestrator-engine.cjs")) as {
  orchestrationPlan: (input: Record<string, unknown>) => {
    step: string;
    version?: string;
    prNumber?: number | null;
  };
};
const engine = require_(path.join(ROOT, "scripts/release-engine.cjs")) as {
  publishHandoff: (input: Record<string, unknown>) => { action: string; reason?: string };
  diagnosePublishBlockers: (input: Record<string, unknown>) => { ok: boolean; kind: string };
};
const winSpawn = require_(path.join(ROOT, "scripts/win-spawn.cjs")) as {
  spawnDirect: (
    cmd: string,
    args?: string[],
    extra?: { cwd?: string; encoding?: string; env?: NodeJS.ProcessEnv },
  ) => { status: number | null; stdout?: string; stderr?: string };
};

/**
 * Node on Windows does not run a shebang and does not apply PATHEXT.
 * A colon is not that platform's PATH delimiter, so a POSIX `gh` is
 * skipped and the real GitHub CLI answers `gh release view`. The stub
 * is `gh.cmd` on Windows and a shell script on POSIX. Both append
 * through one Node logger. `spawnDirect` runs a `.cmd` through cmd.exe.
 */
function installGhStub(dir: string): { command: string; pathEnv: string } {
  const logger = path.join(dir, "gh-log.cjs");
  writeFileSync(
    logger,
    [
      '"use strict";',
      "const fs = require('node:fs');",
      "const log = process.env.GH_LOG;",
      "if (!log) process.exit(2);",
      "const args = process.argv.slice(2).map((arg) => {",
      "  if (arg.length >= 2 && arg.startsWith('\"') && arg.endsWith('\"')) return arg.slice(1, -1);",
      "  return arg;",
      "}).filter((arg) => arg.length > 0);",
      "fs.appendFileSync(log, args.join('\\n') + (args.length ? '\\n' : ''));",
      "",
    ].join("\n"),
  );
  const stub = writeCommandStub(dir, "gh", logger);
  return { command: stub.file, pathEnv: stub.pathEnv };
}

describe("FRIDAY Release resume", () => {
  it("reuses an open release pull request instead of preparing another", () => {
    const plan = orchestrator.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.1.1.2",
      prepared: [{ number: 31, version: "1.1.1.2", state: "open" }],
      released: [],
    });
    expect(plan.step).toBe("merge");
    expect(plan.prNumber).toBe(31);
    expect(plan.version).toBe("1.1.1.2");
  });

  it("publishes a merged unpublished line and does not invent the next number", () => {
    const plan = orchestrator.orchestrationPlan({
      mode: "auto",
      mainVersion: "1.1.1.2",
      prepared: [{ number: 31, version: "1.1.1.2", state: "merged" }],
      released: [],
    });
    expect(plan.step).toBe("publish");
    expect(plan.version).toBe("1.1.1.2");
  });

  it("rebuilds an existing release in place", () => {
    const plan = orchestrator.orchestrationPlan({
      mode: "rebuild",
      mainVersion: "1.1.1.2",
      prepared: [{ number: 31, version: "1.1.1.2", state: "merged" }],
      released: ["v1.1.1.2"],
    });
    expect(plan.step).toBe("rebuild");
    expect(plan.version).toBe("1.1.1.2");
    const handoff = engine.publishHandoff({
      mode: "update",
      current: "1.1.1.2",
      prepared: [{ number: 31, version: "1.1.1.2", state: "merged" }],
      released: ["v1.1.1.2"],
    });
    expect(handoff.action).toBe("error");
    expect(handoff.reason || "").toMatch(/already exists/);
  });

  it("blocks confirm when the tag is already published or the pull request is still open", () => {
    const published = engine.diagnosePublishBlockers({
      version: "1.1.1.2",
      published: true,
      mergedPr: { number: 31 },
      ancestor: true,
      changelogOk: true,
    });
    expect(published.ok).toBe(false);
    expect(published.kind).toBe("already_published");
    const open = engine.diagnosePublishBlockers({
      version: "1.1.1.2",
      published: false,
      openPr: { number: 31, url: "https://example.invalid/31" },
    });
    expect(open.ok).toBe(false);
    expect(open.kind).toBe("pr_open_unmerged");
    const ready = engine.diagnosePublishBlockers({
      version: "1.1.1.2",
      published: false,
      mergedPr: { number: 31 },
      ancestor: true,
      changelogOk: true,
    });
    expect(ready.ok).toBe(true);
    expect(ready.kind).toBe("ready");
  });

  it("plans from temporary files without reading this checkout's tags", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-resume-"));
    const prepared = path.join(dir, "prepared.json");
    const released = path.join(dir, "released.txt");
    const tags = path.join(dir, "tags.txt");
    writeFileSync(prepared, JSON.stringify([{ number: 31, version: "1.1.1.2", state: "merged" }]));
    writeFileSync(released, "");
    writeFileSync(tags, "");
    const ghLog = path.join(dir, "gh.log");
    const stub = installGhStub(dir);
    expect(stub.command).toBe(path.join(dir, process.platform === "win32" ? "gh.cmd" : "gh"));
    expect(stub.pathEnv.split(path.delimiter)[0]).toBe(dir);
    if (path.delimiter !== ":") {
      expect(stub.pathEnv.startsWith(`${dir}:`)).toBe(false);
    }
    const windowsStub = readFileSync(path.join(dir, "gh.cmd"), "utf8");
    expect(windowsStub).toContain("gh-log.cjs");
    expect(windowsStub).not.toContain("#!/bin/sh");
    const viewed = winSpawn.spawnDirect(stub.command, ["release", "view", "v1.1.1.2"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: stub.pathEnv, GH_LOG: ghLog },
    });
    expect(viewed.status, `${viewed.stderr || ""}\n${viewed.stdout || ""}`).toBe(0);
    expect(readFileSync(ghLog, "utf8")).toContain("release\nview\nv1.1.1.2");
    const result = spawnSync(
      process.execPath,
      [
        "scripts/orchestrator-engine.cjs",
        "plan",
        "--mode",
        "auto",
        "--current",
        "1.1.1.2",
        "--prepared",
        prepared,
        "--released",
        released,
        "--tags",
        tags,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, PATH: stub.pathEnv, GH_LOG: ghLog },
      },
    );
    expect(result.status).toBe(0);
    const body = JSON.parse(result.stdout) as { step: string; version: string };
    expect(body.step).toBe("publish");
    expect(body.version).toBe("1.1.1.2");
    const release = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
    expect(release).toContain("tag $tag already exists");
    expect(release).toContain("gh release upload");
    expect(release).toContain("--clobber");
    expect(release).not.toContain("git push --force");
    expect(release).not.toContain("git tag -f");
  });

  it("resumes after a failed stage without a second release or a moved tag", () => {
    const release = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
    const merged = [{ number: 31, version: "1.1.1.2", state: "merged" }];
    const open = [{ number: 31, version: "1.1.1.2", state: "open" }];
    const rows: Array<{
      job: string;
      prepared: Array<{ number: number; version: string; state: string }>;
      released: string[];
      step: string;
    }> = [
      { job: "plan", prepared: [], released: [], step: "prepare" },
      { job: "prepare", prepared: open, released: [], step: "merge" },
      { job: "pin", prepared: open, released: [], step: "merge" },
      { job: "validate", prepared: open, released: [], step: "merge" },
      { job: "merge", prepared: open, released: [], step: "merge" },
      { job: "verify-main", prepared: merged, released: [], step: "publish" },
      { job: "publish", prepared: merged, released: [], step: "publish" },
      { job: "confirm", prepared: merged, released: ["v1.1.1.2"], step: "error" },
    ];
    for (const row of rows) {
      const plan = orchestrator.orchestrationPlan({
        mode: "auto",
        mainVersion: "1.1.1.2",
        prepared: row.prepared,
        released: row.released,
      });
      expect(plan.step, row.job).toBe(row.step);
      if (row.step === "publish") expect(plan.version).toBe("1.1.1.2");
    }
    const handoff = engine.publishHandoff({
      mode: "auto",
      current: "1.1.1.2",
      prepared: merged,
      released: [],
    });
    expect(handoff.action).toBe("update");
    const again = engine.publishHandoff({
      mode: "auto",
      current: "1.1.1.2",
      prepared: merged,
      released: ["v1.1.1.2"],
    });
    expect(again.action).toBe("error");
    const next = (
      engine as unknown as { nextPublicRevision: (version: string) => string }
    ).nextPublicRevision("1.1.1.2");
    expect(next).toBe("1.1.1.3");
    expect(release).toContain("inputs.stage != 'publish'");
    expect(release).toContain("inputs.stage == 'publish'");
    expect(release).toContain("needs.publish.result == 'success'");
    expect(release).not.toContain("git push --force");
    expect(release).not.toContain("git tag -f");
    expect(release).toContain("gh release upload");
    expect(release).toContain("--clobber");
  });
});

describe("stage=verify resumes an already published version without a build", () => {
  const src = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const doc = parseYaml(src) as any;
  const flat = (job: string) => JSON.stringify(doc.jobs[job]);

  it("is a dispatch option next to all, prepare and publish", () => {
    expect(doc.on.workflow_dispatch.inputs.stage.options).toEqual([
      "all",
      "prepare",
      "publish",
      "verify",
    ]);
    expect(doc.on.workflow_dispatch.inputs.stage.default).toBe("all");
  });

  it("starts only the confirm job and the cleanup: nothing that plans, builds, merges or publishes", () => {
    for (const job of ["plan", "prepare", "pin", "evidence", "validate", "merge", "publish"]) {
      expect(String(doc.jobs[job].if), job).not.toMatch(/inputs\.stage == 'verify'/);
    }
    expect(String(doc.jobs.plan.if)).toContain("inputs.stage != 'verify'");
    expect(String(doc.jobs.confirm.if)).toContain("inputs.stage == 'verify'");
    expect(String(doc.jobs.cleanup.if)).toContain("inputs.stage == 'verify'");
    expect(doc.jobs.confirm.needs).toBe("publish");
    expect(doc.jobs.cleanup.needs).toBe("confirm");
  });

  it("confirm uses the publish job's outputs and reads main only when no publish ran", () => {
    expect(doc.jobs.publish.outputs.tag).toBe("${{ steps.plan.outputs.tag }}");
    expect(doc.jobs.publish.outputs.version).toBe("${{ steps.plan.outputs.version }}");
    const published = doc.jobs.confirm.steps.find((s: any) => s.id === "published");
    expect(published.env.PUBLISHED_VERSION).toBe("${{ needs.publish.outputs.version }}");
    const body = String(published.run);
    expect(body.indexOf('version="$PUBLISHED_VERSION"')).toBeGreaterThan(-1);
    expect(body.indexOf("identity --ref origin/main")).toBeGreaterThan(
      body.indexOf('if [ -z "$version" ]; then'),
    );
    expect(body).toContain("is not a published official release");
    expect(doc.jobs.confirm.outputs.tag).toBe("${{ steps.published.outputs.tag }}");
  });

  it("verify-asset and the immutable flag are in the read-back script the confirm job calls once", () => {
    const read = doc.jobs.confirm.steps.find((s: any) =>
      String(s.name).startsWith("Read the published assets back"),
    );
    expect(String(read.run)).toContain("--attest");
    expect(String(read.run)).toContain("--retries 4 --wait 30");
    const script = readFileSync(path.join(ROOT, "scripts/verify-published-release.cjs"), "utf8");
    expect(script).toContain(".immutable");
    expect(script).toContain('"verify-asset"');
    expect(src).not.toContain("verify-asset");
  });

  it("trims old releases only after confirm succeeded, in a job that checks out and runs no repository code", () => {
    expect(src.split("gh release delete").length - 1).toBe(1);
    expect(flat("publish")).not.toContain("Keep only the last 3 releases");
    expect(flat("cleanup")).toContain("Keep only the last 3 releases");
    expect(String(doc.jobs.cleanup.if)).toContain("needs.confirm.result == 'success'");
    expect(doc.jobs.cleanup.permissions.contents).toBe("write");
    expect(doc.jobs.confirm.permissions.contents).toBe("read");
    expect(
      doc.jobs.cleanup.steps.filter(
        (s: any) => s.uses || /node |npm |scripts\//.test(String(s.run)),
      ),
    ).toEqual([]);
    expect(doc.jobs.cleanup.env.KEEP_TAG).toBe("${{ needs.confirm.outputs.tag }}");
  });

  it("the summary fails a verify run whose confirm did not succeed", () => {
    expect(doc.jobs.summary.needs).toContain("cleanup");
    const body = String(doc.jobs.summary.steps[0].run);
    expect(body).toContain('elif [ "$stage" = "verify" ]; then');
    expect(body).toContain('[ "$CONFIRM_RESULT" != "success" ]');
  });

  it("still refuses to republish a version that is already a release (mode auto)", () => {
    const handoff = engine.publishHandoff({
      mode: "auto",
      current: "1.1.1.2",
      prepared: [{ number: 7, version: "1.1.1.2", state: "merged" }],
      released: ["v1.1.1.2"],
    });
    expect(handoff.action).toBe("error");
  });
});

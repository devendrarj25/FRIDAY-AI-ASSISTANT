/**
 * FRIDAY Release, publish job: the guards that keep the published assets and notes honest. The shell of each step is
 * taken from release.yml and run here against a throwaway git repository and stand-in tools, so no network, no GitHub
 * account and no Windows machine is needed.
 *
 * - A rebuild packs main as it is now, so it may only replace the assets of a tag whose source tree is main's tree.
 * - The published What's New is the reviewed releases/notes/<tag>.md; a notes input on stage=publish is refused
 *   instead of being dropped without a word, and there is no generated fallback.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const yaml = require_("js-yaml") as { load: (text: string) => unknown };
const ROOT = path.resolve(__dirname, "../..");
const RELEASE = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
type Step = { name?: string; run?: string; env?: Record<string, string> };
const doc = yaml.load(RELEASE) as { jobs: Record<string, { steps: Step[] }> };
const publishStep = (name: string) => {
  const step = doc.jobs["publish"]?.steps.find((s) => s.name === name);
  if (!step?.run) throw new Error(`publish step ${name} not found`);
  return step;
};
const tools = ["bash", "git"].every((c) => hasCommand(c));

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (label: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `friday-${label}-`));
  temp.push(dir);
  return dir;
};

describe.runIf(tools)(
  "a rebuild only replaces the assets of a tag that holds main's source",
  () => {
    const plan = publishStep("Read the merged release version").run ?? "";
    const begin = plan.indexOf("# A rebuild packs main as it is now");
    const block = plan.slice(begin, plan.indexOf("\n{\n", begin));

    function repo() {
      const dir = tmp("rebuild");
      const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "friday-test@local");
      git("config", "user.name", "FRIDAY test");
      git("config", "commit.gpgsign", "false");
      git("config", "tag.gpgsign", "false");
      fs.writeFileSync(path.join(dir, "app.txt"), "v1");
      git("add", "app.txt");
      git("commit", "-q", "-m", "release: v1.2.3.4");
      git("tag", "v1.2.3.4");
      return { dir, git };
    }
    const check = (dir: string) =>
      spawnSync(
        "bash",
        ["-c", `set -e\naction=rebuild\ntagged=true\ntag=v1.2.3.4\n${block}\necho PASSED`],
        { cwd: dir, encoding: "utf8" },
      );

    it("the plan step holds the check", () => {
      expect(begin).toBeGreaterThan(0);
      expect(block).toContain('git rev-parse "$tag^{tree}"');
      expect(block).toContain('git rev-parse "HEAD^{tree}"');
      expect(block).not.toContain("GITHUB_OUTPUT");
    });

    it("allows the rebuild while main is the tagged source, even as a new commit with the same tree", () => {
      const r = repo();
      expect(check(r.dir).stdout).toContain("PASSED");
      r.git("commit", "-q", "--allow-empty", "-m", "ci: rerun");
      const out = check(r.dir);
      expect(out.status, out.stdout + out.stderr).toBe(0);
      expect(out.stdout).toContain("the rebuild packs exactly the tagged source");
    });

    it("refuses the rebuild once main's source moved past the tag", () => {
      const r = repo();
      fs.writeFileSync(path.join(r.dir, "app.txt"), "v2");
      r.git("commit", "-q", "-am", "feat: later work");
      const out = check(r.dir);
      expect(out.status).toBe(1);
      expect(out.stdout).toContain("rebuild of v1.2.3.4 refused");
      expect(out.stdout).toContain("Publish the next version instead");
      expect(out.stdout).not.toContain("PASSED");
    });

    it("the confirm step checks the rebuilt tree against the tag as well", () => {
      const confirm = publishStep("Confirm the release and its assets").run ?? "";
      const rebuild = confirm.slice(
        confirm.indexOf("if [ '${{ steps.plan.outputs.exists }}' = 'true' ]"),
      );
      expect(rebuild).toContain("steps.plan.outputs.sha }}^{tree}");
      expect(rebuild).toContain("were built from a source tree the tag does not hold");
    });
  },
);

describe.runIf(hasCommand("bash"))(
  "the published notes are the reviewed file, and a notes input on stage=publish is refused",
  () => {
    const step = publishStep("Restore the reviewed release notes");
    const script = (step.run ?? "")
      .replaceAll("${{ steps.plan.outputs.tag }}", "v1.2.3.4")
      .replaceAll("${{ steps.plan.outputs.version }}", "1.2.3.4");

    function run(stage: string, notes: string, withFile: boolean) {
      const dir = tmp("notes");
      const bin = path.join(dir, "bin");
      fs.mkdirSync(bin);
      // guard-notes is the release engine's own contract (release-notes tests); here it only has to be called.
      fs.writeFileSync(
        path.join(bin, "node"),
        `#!/usr/bin/env bash\necho "node $*" >> "${dir}/calls"\n`,
        { mode: 0o755 },
      );
      if (withFile) {
        fs.mkdirSync(path.join(dir, "releases", "notes"), { recursive: true });
        fs.writeFileSync(
          path.join(dir, "releases", "notes", "v1.2.3.4.md"),
          "## FRIDAY v1.2.3.4\n\nreviewed\n",
        );
      }
      const r = spawnSync("bash", ["-e", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env["PATH"]}`,
          STAGE: stage,
          OWNER_NOTES: notes,
        },
      });
      const copied = fs.existsSync(path.join(dir, "release-notes.md"))
        ? fs.readFileSync(path.join(dir, "release-notes.md"), "utf8")
        : null;
      const calls = fs.existsSync(path.join(dir, "calls"))
        ? fs.readFileSync(path.join(dir, "calls"), "utf8")
        : "";
      return { status: r.status, out: `${r.stdout}${r.stderr}`, copied, calls };
    }

    it("reads the stage and the notes from the environment, never from the script text", () => {
      expect(step.env?.["STAGE"]).toBe("${{ inputs.stage }}");
      expect(step.env?.["OWNER_NOTES"]).toBe("${{ inputs.notes }}");
    });

    it("refuses a notes input on stage=publish with a clear error", () => {
      const r = run("publish", "my own words", true);
      expect(r.status).toBe(1);
      expect(r.out).toContain("the notes input is not used by stage=publish");
      expect(r.copied).toBeNull();
    });

    it("publishes the reviewed file on stage=publish without a notes input, and guards it", () => {
      const r = run("publish", "", true);
      expect(r.status, r.out).toBe(0);
      expect(r.copied).toContain("reviewed");
      expect(r.calls).toContain("scripts/release-engine.cjs guard-notes");
    });

    it("keeps the reviewed file on stage=all, where the notes input already went into the release PR", () => {
      const r = run("all", "my own words", true);
      expect(r.status, r.out).toBe(0);
      expect(r.copied).toContain("reviewed");
      expect(r.copied).not.toContain("my own words");
    });

    it("has no generated fallback: without the reviewed file nothing is published", () => {
      const r = run("publish", "", false);
      expect(r.status).toBe(1);
      expect(r.out).toContain("reviewed release notes releases/notes/v1.2.3.4.md missing");
      expect(step.run).not.toContain("release-engine.cjs range");
      expect(step.run).not.toContain("owner-notes.md");
    });
  },
);

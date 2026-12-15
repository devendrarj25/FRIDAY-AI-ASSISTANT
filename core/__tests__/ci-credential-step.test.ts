/**
 * "Remove the checkout credential before ..." runs in every job whose code must not hold the write token (Test Build,
 * FRIDAY Release `prepare` and `publish`, PR Validation `static` and `docs-only`). GitHub runs a `shell: bash` step as
 * `bash --noprofile --norc -e -o pipefail`, and `git config --get-regexp` exits 1 when no key matches. A checkout that
 * persists no credential (`persist-credentials: "false"`) leaves none, so a bare `git config --get-regexp ... | cut`
 * ended the step with exit 1 and failed the whole run (FRIDAY Test Build run 6). Here every such step is executed, as
 * it is written in the workflow files, in a throwaway repository with and without the header. The repository,
 * the credential and the home folder are all temporary; nothing here touches the network or starts a workflow.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";
import { runSteps, runsWithPipefail } from "./helpers/workflow-shell";

const steps = runSteps().filter(
  (s) =>
    /^Remove the checkout credential/.test(s.name) || /--get-regexp[^\n]*extraheader/.test(s.run),
);
const here = hasCommand("git") && hasCommand("bash") && process.platform !== "win32";
const CANARY = "AUTHORIZATION: basic Y2FuYXJ5LW5vdC1hLXRva2Vu";
const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the credential-removal steps of the workflows", () => {
  it("are found in every job that removes the checkout credential", () => {
    const where = steps.map((s) => `${s.file}#${s.job}`).sort();
    expect(where).toEqual(
      [
        ".github/workflows/pr-validation.yml#docs-only",
        ".github/workflows/pr-validation.yml#static",
        ".github/workflows/release.yml#prepare",
        ".github/workflows/release.yml#publish",
        ".github/workflows/test-build.yml#test-build",
      ].sort(),
    );
  });

  it("all run as `shell: bash`, which is `bash -e -o pipefail`, and name their step the same way", () => {
    for (const s of steps) {
      expect(s.shell, `${s.file} ${s.job}`).toBe("bash");
      expect(runsWithPipefail(s), `${s.file} ${s.job}`).toBe(true);
      expect(s.name, `${s.file} ${s.job}`).toMatch(/^Remove the checkout credential before/);
      expect(s.run, `${s.file} ${s.job}`).toContain("--unset-all");
    }
  });
});

describe.skipIf(!here)(
  "every credential-removal step, run under bash -e -o pipefail in a throwaway repository",
  () => {
    function sandbox(headers: Record<string, string>) {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cred-"));
      temp.push(base);
      const env = {
        PATH: process.env["PATH"] ?? "",
        HOME: base,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
        GIT_TERMINAL_PROMPT: "0",
      };
      fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "");
      const repo = path.join(base, "repo");
      fs.mkdirSync(repo);
      const git = (...args: string[]) =>
        spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
      expect(git("init", "-q", "-b", "main").status).toBe(0);
      git("config", "--local", "user.name", "friday-test");
      for (const [key, value] of Object.entries(headers)) git("config", "--local", key, value);
      return { base, repo, env, git };
    }

    function runStep(step: { run: string }, box: ReturnType<typeof sandbox>) {
      // The runner writes the script to a file and starts: bash --noprofile --norc -e -o pipefail {0}
      const script = path.join(box.base, "step.sh");
      fs.writeFileSync(script, step.run);
      return spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", script], {
        cwd: box.repo,
        env: box.env,
        encoding: "utf8",
      });
    }
    const headerKeys = (box: ReturnType<typeof sandbox>) =>
      box.git("config", "--local", "--get-regexp", "extraheader").stdout.trim();

    // A step read from the file is the unit under test; the loop keeps the case names tied to the workflow and the job.
    for (const step of steps) {
      const label = `${step.file.replace(".github/workflows/", "")} ${step.job}`;

      it(`${label}: no header left (persist-credentials false) is a pass, not exit 1`, () => {
        const box = sandbox({});
        expect(headerKeys(box)).toBe("");
        const r = runStep(step, box);
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(r.stdout).toContain("checkout credential removed from .git/config");
        expect(headerKeys(box)).toBe("");
      });

      it(`${label}: a persisted header is removed, other settings stay, and the value is never printed`, () => {
        const box = sandbox({
          "http.https://github.com/.extraheader": CANARY,
          "http.https://example.com/.extraheader": CANARY,
          "http.https://github.com/.sslverify": "true",
        });
        expect(headerKeys(box)).not.toBe("");
        const r = runStep(step, box);
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(headerKeys(box)).toBe("");
        expect(
          box.git("config", "--local", "--get", "http.https://github.com/.sslverify").stdout.trim(),
        ).toBe("true");
        expect(box.git("config", "--local", "--get", "user.name").stdout.trim()).toBe(
          "friday-test",
        );
        expect(fs.readFileSync(path.join(box.repo, ".git", "config"), "utf8")).not.toContain(
          CANARY,
        );
        expect(`${r.stdout}${r.stderr}`).not.toContain(CANARY);
      });

      it(`${label}: running it twice (a re-run of the job) still passes`, () => {
        const box = sandbox({ "http.https://github.com/.extraheader": CANARY });
        expect(runStep(step, box).status).toBe(0);
        const again = runStep(step, box);
        expect(again.status, `${again.stdout}${again.stderr}`).toBe(0);
        expect(headerKeys(box)).toBe("");
      });
    }

    it("the old text, a bare `git config --get-regexp ... | cut`, fails with no header: the control that proves this test can fail", () => {
      const box = sandbox({});
      const OLD = [
        "git config --local --get-regexp '^http\\..*\\.extraheader$' | cut -d' ' -f1 | while read -r key; do",
        '  git config --local --unset-all "$key"',
        "done",
        'echo "checkout credential removed from .git/config"',
        "",
      ].join("\n");
      const r = runStep({ run: OLD }, box);
      expect(r.status).toBe(1);
      expect(r.stdout).not.toContain("checkout credential removed");
    });
  },
);

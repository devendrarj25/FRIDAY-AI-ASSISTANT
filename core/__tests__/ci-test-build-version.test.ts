/**
 * The TEST prerelease number of FRIDAY Test Build. A test build must be a prerelease of the version that comes NEXT,
 * so the Test update channel sees it as newer than the installed stable (1.2.5.7 < 1.2.5.8-test.1 < 1.2.5.8):
 *
 * - the newest PUBLISHED stable and the version the ref under test DECLARES are read apart;
 * - a declared version above the newest published one (a release is prepared, not yet published) is the base itself;
 * - otherwise the base is the next patch of the newest published stable;
 * - the counter comes from the test tags and releases that already exist.
 *
 * The shell of the step is taken from test-build.yml and run here under bash against a scratch repository, a copy of
 * the release engine and a stand-in `gh`. Nothing is run on GitHub or on Windows.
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
const engine = require_("../../scripts/release-engine.cjs") as {
  compareBuilds: (a: string, b: string) => number;
};
const ROOT = path.resolve(__dirname, "../..");
const SRC = fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8");
type Step = { name?: string; id?: string; run?: string; shell?: string };
const steps = (yaml.load(SRC) as { jobs: { "test-build": { steps: Step[] } } }).jobs["test-build"]
  .steps;
const step = steps.find((s) => s.name === "Determine the TEST prerelease version");
const script = step?.run ?? "";
const tools = ["bash", "git", "grep", "sort", "node"].every((c) => hasCommand(c));

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Case = {
  /** Stable releases GitHub lists (published, not draft, not prerelease). */
  releases?: string[];
  /** Every release tag GitHub lists, prereleases included. */
  allReleases?: string[];
  /** Tags of the local clone. */
  tags?: string[];
  /** The version the ref under test declares (config/friday-version.json), four-part. */
  declared?: string;
};

function run(c: Case) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-testversion-"));
  temp.push(dir);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "friday-test@local");
  git("config", "user.name", "FRIDAY test");
  git("config", "commit.gpgsign", "false");
  git("commit", "-q", "--allow-empty", "-m", "a");
  for (const tag of c.tags ?? []) git("tag", tag);
  fs.mkdirSync(path.join(dir, "scripts"));
  for (const file of ["release-engine.cjs", "console-table.cjs"])
    fs.copyFileSync(path.join(ROOT, "scripts", file), path.join(dir, "scripts", file));
  if (c.declared) {
    const [major, minor, patch, revision] = c.declared.split(".").map(Number);
    fs.mkdirSync(path.join(dir, "config"));
    fs.writeFileSync(
      path.join(dir, "config/friday-version.json"),
      JSON.stringify({
        schema: 1,
        epoch: 2,
        epochName: "friday-2",
        fourPart: true,
        major,
        minor,
        patch,
        revision,
        channel: "stable",
        prerelease: null,
      }),
    );
  }
  // A stand-in gh: the stable-only listing and the all-releases listing, as the step asks for them.
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, "stable.txt"), (c.releases ?? []).map((t) => `${t}\n`).join(""));
  fs.writeFileSync(
    path.join(dir, "all.txt"),
    [...(c.releases ?? []), ...(c.allReleases ?? [])].map((t) => `${t}\n`).join(""),
  );
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash
if [[ "$*" == *isDraft* ]]; then cat "${dir}/stable.txt"; else cat "${dir}/all.txt"; fi
`,
    { mode: 0o755 },
  );
  const out = path.join(dir, "output");
  fs.writeFileSync(out, "");
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"]}`,
      GH_TOKEN: "t",
      GITHUB_OUTPUT: out,
    },
  });
  const outputs = Object.fromEntries(
    fs
      .readFileSync(out, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return { status: r.status, out: `${r.stdout}${r.stderr}`, outputs };
}

describe.runIf(tools)("the TEST prerelease is a prerelease of the NEXT version", () => {
  it("published 1.2.5.7, declared 1.2.5.7 -> 1.2.5.8-test.1", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7"], declared: "1.2.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ version: "1.2.5.8-test.1", tag: "v1.2.5.8-test.1" });
    expect(r.out).toContain("test version: 1.2.5.8-test.1");
  });

  it("counts on: existing 1.2.5.8-test.1 and -test.2 (tags) -> 1.2.5.8-test.3", () => {
    const r = run({
      releases: ["v1.2.5.7"],
      tags: ["v1.2.5.7", "v1.2.5.8-test.1", "v1.2.5.8-test.2"],
      declared: "1.2.5.7",
    });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ version: "1.2.5.8-test.3", tag: "v1.2.5.8-test.3" });
  });

  it("counts on from the releases GitHub lists, not only from local tags", () => {
    const r = run({
      releases: ["v1.2.5.7"],
      allReleases: ["v1.2.5.8-test.1", "v1.2.5.8-test.2", "v1.2.5.8-test.3"],
      tags: ["v1.2.5.7"],
      declared: "1.2.5.7",
    });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.2.5.8-test.4");
  });

  it("a test number of another line, a draft tag and a prerelease tag never raise the base or the counter", () => {
    const r = run({
      releases: ["v1.2.5.7"],
      allReleases: ["v1.1.5.7-test.2"],
      tags: ["v1.2.5.7", "v1.9.9.9-test.1", "v1.2.5.8-test.1-draft.555"],
      declared: "1.2.5.7",
    });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.2.5.8-test.1");
  });

  it("published 1.2.5.7, declared 1.2.5.8 (a release is prepared, not yet published) -> 1.2.5.8-test.1, no further bump", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7"], declared: "1.2.5.8" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ version: "1.2.5.8-test.1", tag: "v1.2.5.8-test.1" });
  });

  it("a declared version above the published one is the base even when it is a bigger step than a patch", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7"], declared: "1.3.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.3.5.7-test.1");
  });

  it("published 1.1.5.7 only, declared 1.1.5.7 (the earlier situation) -> 1.1.5.8-test.1", () => {
    const r = run({ releases: ["v1.1.5.7"], tags: ["v1.1.5.7"], declared: "1.1.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.1.5.8-test.1");
    const later = run({
      releases: ["v1.1.5.7"],
      tags: ["v1.1.5.7", "v1.1.5.8-test.1", "v1.1.5.8-test.2"],
      declared: "1.1.5.7",
    });
    expect(later.outputs["version"]).toBe("1.1.5.8-test.3");
  });

  it("an older branch (declared below the published stable) still gets a version above the published stable", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7"], declared: "1.1.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.2.5.8-test.1");
  });

  it("the newest published stable wins when GitHub and the tags disagree", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7", "v1.2.6.7"], declared: "1.2.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.2.6.8-test.1");
  });

  it("nothing published yet: the declared version is the base", () => {
    const r = run({ declared: "1.2.5.7" });
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["version"]).toBe("1.2.5.7-test.1");
  });

  it("no readable version at all stops the step", () => {
    const r = run({ releases: ["v1.2.5.7"], tags: ["v1.2.5.7"] });
    expect(r.status).not.toBe(0);
    expect(r.outputs).toEqual({});
  });

  it("the numbers it picks sort as the Test channel needs: installed stable < test.N < the release it leads to", () => {
    const { compareBuilds } = engine;
    expect(compareBuilds("1.2.5.7", "1.2.5.8-test.1")).toBeLessThan(0);
    expect(compareBuilds("1.2.5.8-test.1", "1.2.5.8-test.2")).toBeLessThan(0);
    expect(compareBuilds("1.2.5.8-test.2", "1.2.5.8")).toBeLessThan(0);
    // The old number (a prerelease of the installed stable) is the one that was never offered.
    expect(compareBuilds("1.2.5.7-test.1", "1.2.5.7")).toBeLessThan(0);
  });
});

describe("the step keeps what later steps read", () => {
  it("writes the version and the tag, and reads the declared version of the ref under test", () => {
    expect(step?.id).toBe("testversion");
    expect(script).toContain('echo "version=$version" >> "$GITHUB_OUTPUT"');
    expect(script).toContain('echo "tag=v$version" >> "$GITHUB_OUTPUT"');
    expect(script).toContain("release-engine.cjs identity --field releaseVersion");
    expect(script).toContain("stableBaseline");
    expect(script).toContain("bumpVersion(published, 'patch')");
    expect(script).toContain("release-engine.cjs testplan --base");
    expect(script).not.toContain("identity --ref origin/main");
    // The published stable is read from the listing and the tags only: the declared version never counts as published.
    expect(script).toContain("select(.isDraft|not) | select(.isPrerelease|not)");
  });
});

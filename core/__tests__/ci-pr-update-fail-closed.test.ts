/**
 * The update job of PR Validation fails closed. An error while the latest release is read (a rate limit, the
 * network, a 5xx) used to read as "no earlier installer": the job went green without the update test and without
 * the erase-all uninstall. Now only a release that does not exist (HTTP 404) skips the update step, and even then
 * the job builds the installer and runs the erase scenario on a fresh install. The step is run here against a fake
 * `gh`; nothing talks to GitHub.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { load as parseYaml } from "js-yaml";
import { hasCommand } from "./helpers/environment";
import { prWorkflowText } from "./helpers/pr-validation";

const ROOT = path.resolve(import.meta.dirname, "../..");
type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
const doc = parseYaml(prWorkflowText()) as { jobs: Record<string, { steps?: Step[] }> };
const steps = doc.jobs["update-windows"]?.steps ?? [];
const fetchStep = steps.find((step) => step.id === "previous");
const smoke = fs.readFileSync(path.join(ROOT, "scripts/windows-installer-smoke.ps1"), "utf8");

const FAKE_GH = `#!/usr/bin/env bash
case "$1" in
  api)
    case "$FAKE_API" in
      404) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
      502) echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1 ;;
      rate) echo "gh: API rate limit exceeded (HTTP 403)" >&2; exit 1 ;;
      network) echo "error connecting to api.github.com" >&2; exit 1 ;;
      one) echo 1 ;;
      none) echo 0 ;;
    esac ;;
  release)
    echo "download" >> "$FAKE_LOG"
    if [ "$FAKE_DL" = fail ]; then echo "download failed" >&2; exit 1; fi
    if [ "$FAKE_DL" = empty ]; then exit 0; fi
    dir=""
    while [ $# -gt 0 ]; do if [ "$1" = "--dir" ]; then dir="$2"; fi; shift; done
    echo x > "$dir/FRIDAY-Setup-1.2.3.4.exe" ;;
esac
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run(env: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-prev-"));
  dirs.push(dir);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), FAKE_GH, { mode: 0o755 });
  const output = path.join(dir, "output");
  const summary = path.join(dir, "summary");
  const log = path.join(dir, "log");
  for (const file of [output, summary, log]) fs.writeFileSync(file, "");
  const script = (fetchStep?.run ?? "").replaceAll("${{ github.repository }}", "owner/repo");
  const result = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      PATH: `${bin}${path.delimiter}${process.env["PATH"]}`,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      FRIDAY_GH_RETRY_PAUSE: "0",
      FAKE_LOG: log,
      ...env,
    },
  });
  const outputs = Object.fromEntries(
    fs
      .readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return {
    status: result.status,
    text: `${result.stdout}${result.stderr}`,
    outputs,
    summary: fs.readFileSync(summary, "utf8"),
    downloads: fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length,
  };
}

const canRun = process.platform !== "win32" && hasCommand("bash");

describe("the step that fetches the previously published installer", () => {
  it("reads the release through the API and downloads the installer only for an installer it listed", () => {
    expect(fetchStep?.run).toContain('gh api "repos/${{ github.repository }}/releases/latest"');
    expect(fetchStep?.run).toContain("HTTP 404");
    expect(fetchStep?.run).toContain(
      "gh release download --repo '${{ github.repository }}' --pattern 'FRIDAY-Setup-*.exe'",
    );
    expect(Object.keys(fetchStep?.env ?? {})).toEqual(["GH_TOKEN"]);
  });

  it.runIf(canRun)("a release that does not exist (404) skips the update and says so", () => {
    const out = run({ FAKE_API: "404" });
    expect(out.status).toBe(0);
    expect(out.outputs).toMatchObject({ found: "false", scenario: "erase" });
    expect(out.outputs["path"]).toBeUndefined();
    expect(out.downloads).toBe(0);
    expect(out.summary).toContain("Update test: SKIPPED");
    expect(out.summary).toContain("erase-all");
  });

  it.runIf(canRun)(
    "a rate limit, a 5xx or a network error fails the job instead of skipping",
    () => {
      for (const api of ["502", "rate", "network"]) {
        const out = run({ FAKE_API: api });
        expect(out.status, api).toBe(1);
        expect(out.outputs["found"], api).toBeUndefined();
        expect(out.text, api).toContain("never skipped on an error");
        expect(out.summary, api).not.toContain("SKIPPED");
      }
    },
  );

  it.runIf(canRun)("a listed installer is downloaded and the update scenario is chosen", () => {
    const out = run({ FAKE_API: "one", FAKE_DL: "ok" });
    expect(out.status).toBe(0);
    expect(out.outputs).toMatchObject({ found: "true", scenario: "update" });
    expect(out.outputs["path"]).toMatch(/FRIDAY-Setup-1\.2\.3\.4\.exe$/);
    expect(out.summary).toContain("Update test: from FRIDAY-Setup-1.2.3.4.exe");
  });

  it.runIf(canRun)("a download that keeps failing fails the job after three tries", () => {
    for (const dl of ["fail", "empty"]) {
      const out = run({ FAKE_API: "one", FAKE_DL: dl });
      expect(out.status, dl).toBe(1);
      expect(out.downloads, dl).toBe(3);
      expect(out.outputs["found"], dl).toBeUndefined();
    }
  });

  it.runIf(canRun)("a latest release without an installer still runs the erase scenario", () => {
    const out = run({ FAKE_API: "none" });
    expect(out.status).toBe(0);
    expect(out.outputs).toMatchObject({ found: "false", scenario: "erase" });
    expect(out.text).toContain("has no FRIDAY-Setup installer");
    expect(out.summary).toContain("erase-all");
  });
});

describe("the update job builds and smoke-tests whether or not there is an earlier release", () => {
  it("has no step behind the found output, so the build and the erase-all scenario always run", () => {
    const after = steps.slice(steps.findIndex((step) => step.id === "previous") + 1);
    for (const step of after) {
      if (/Explain a failed check/.test(step.name ?? "")) continue;
      expect(step.if, step.name).toBeUndefined();
    }
    expect(
      after.some((step) => /^\.\/\.github\/actions\/friday-build$/.test(step.uses ?? "")),
    ).toBe(true);
  });

  it("hands the chosen scenario and the earlier installer to the smoke test", () => {
    const run = steps.find((step) => /windows-installer-smoke\.ps1/.test(step.run ?? ""));
    expect(run?.env?.["FRIDAY_SMOKE_SCENARIO"]).toBe("${{ steps.previous.outputs.scenario }}");
    expect(run?.env?.["FRIDAY_PREVIOUS_INSTALLER"]).toBe("${{ steps.previous.outputs.path }}");
  });
});

describe("the smoke test has an erase scenario: a fresh install, then Delete all", () => {
  it("accepts the scenario and says so in the error", () => {
    expect(smoke).toContain('@("all", "lifecycle", "update", "erase") -notcontains $scenario');
    expect(smoke).toContain("FRIDAY_SMOKE_SCENARIO must be all, lifecycle, update or erase");
  });

  it("installs into a root that does not exist yet, so Setup creates and owns it", () => {
    // A root holding data when Setup looks is adopted, never owned: the data goes in after the install.
    expect(smoke.replace(/\r\n/g, "\n")).toMatch(
      /if \(\$scenario -ne "erase"\) \{\n\s+New-DataSentinels\n\s+\$script:rootHeldDataAtSetup = \$true\n\s+\} else \{\n\s+New-Item -ItemType Directory -Path \$sandbox -Force/,
    );
    const erase = smoke.slice(smoke.indexOf("# SCENARIO erase"));
    const install = erase.indexOf("Run-Setup");
    const data = erase.indexOf("New-DataSentinels");
    const wipe = erase.indexOf("Invoke-EraseAll");
    expect(install).toBeGreaterThan(-1);
    expect(data).toBeGreaterThan(install);
    expect(wipe).toBeGreaterThan(data);
    expect(erase).toContain("Verify-Boot");
    expect(erase).toContain("Assert-DataIntact");
  });

  it("refuses to run on a PC where the erase would be skipped, instead of passing without it", () => {
    const erase = smoke.slice(smoke.indexOf("# SCENARIO erase"));
    expect(erase.slice(0, erase.indexOf("Invoke-EraseAll"))).toContain("FRIDAY_SMOKE_ERASE");
    expect(erase.slice(0, erase.indexOf("Invoke-EraseAll"))).toContain("throw");
  });
});

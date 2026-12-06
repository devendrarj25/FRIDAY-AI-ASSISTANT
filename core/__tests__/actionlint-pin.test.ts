/**
 * The workflow linter resolves the newest stable actionlint and shellcheck at run time, reuses a copy that is already
 * the newest, and installs a missing or older one safely under <FRIDAY_ROOT>/tools/lint-tools.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { writeCommandStub } from "./helpers/platform-command";

const require_ = createRequire(import.meta.url);
type Hosted = { ok: boolean; reason?: string | null; [key: string]: unknown };
const lint = require_(path.resolve(__dirname, "../../scripts/run-actionlint.cjs")) as {
  toolSpec: (name: string, platform?: string, arch?: string) => { id: string; binary: string };
  detectInstalled: (
    name: string,
    opts?: { env?: Record<string, string> },
  ) => { version: string; path: string; home: string } | null;
  ensureTool: (
    name: string,
    deps: {
      env: Record<string, string>;
      fetchImpl: (url: string) => Promise<unknown>;
      download?: (found: Hosted, o: { dest: string }) => Promise<Hosted>;
      extract?: (archive: string, stage: string) => void;
      log: (line: string) => void;
    },
  ) => Promise<string>;
  actionlintArguments: (shellcheck: string, platform?: string) => string[];
  sanitizeExpressions: (src: string) => string;
  shellScriptsFromWorkflow: (doc: unknown) => { shell: string; source: string }[];
  shellcheckFindings: (
    shellcheck: string,
    scripts: { shell: string; source: string; file?: string }[],
    spawnImpl?: (
      cmd: string,
      args: string[],
      opts: { input: string },
    ) => { status: number | null; stdout?: string; stderr?: string; error?: Error },
  ) => string[];
};

const posix = process.platform === "linux" && process.arch === "x64";
const NEWEST = "9.9.9";

function fakeTool(file: string, version: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const versionSource = path.join(path.dirname(file), `${path.basename(file)}.js`);
  writeFileSync(versionSource, `console.log(${JSON.stringify(version)});\n`);
  writeCommandStub(path.dirname(file), path.basename(file), versionSource);
}

/** A release feed whose newest stable actionlint is `NEWEST`, counting every request. */
function feed(requests: string[], fail = false) {
  return async (url: string) => {
    requests.push(url);
    if (fail) throw new Error("offline");
    const body = JSON.stringify([
      {
        tag_name: `v${NEWEST}`,
        draft: false,
        prerelease: false,
        assets: [
          {
            name: `actionlint_${NEWEST}_linux_amd64.tar.gz`,
            state: "uploaded",
            size: 10,
            digest: `sha256:${"cd".repeat(32)}`,
            browser_download_url: `https://github.com/rhysd/actionlint/releases/download/v${NEWEST}/actionlint_${NEWEST}_linux_amd64.tar.gz`,
          },
        ],
      },
    ]);
    return { ok: true, status: 200, headers: { get: () => null }, url, text: async () => body };
  };
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "friday-lint-root-"));
  // an empty PATH folder: no actionlint on the PC outside FRIDAY's own folder
  const bin = mkdtempSync(path.join(tmpdir(), "friday-lint-path-"));
  return { root, env: { FRIDAY_ROOT: root, PATH: bin } as Record<string, string> };
}

const installedAt = (root: string, version: string) =>
  path.join(root, "tools", "lint-tools", "actionlint", version, "actionlint");

describe("actionlint pin", () => {
  it("does not let actionlint write shellcheck stdin on Windows", () => {
    const linux = lint.actionlintArguments("/opt/shellcheck", "linux");
    expect(linux).toContain("-shellcheck");
    expect(linux).toContain("/opt/shellcheck");
    const windows = lint.actionlintArguments("/opt/shellcheck", "win32");
    expect(windows[0]).toBe("-shellcheck=");
    expect(windows).not.toContain("/opt/shellcheck");
  });

  it("keeps bash and sh scripts and skips a Windows shell", () => {
    const scripts = lint.shellScriptsFromWorkflow({
      defaults: { run: { shell: "bash" } },
      jobs: {
        one: {
          "runs-on": "windows-latest",
          steps: [
            { run: "echo ${{ github.ref }}\n" },
            { shell: "pwsh", run: "Write-Host hi" },
            { shell: "cmd", run: "echo hi" },
          ],
        },
      },
    });
    expect(scripts).toEqual([{ shell: "bash", source: "echo ${{ github.ref }}\n" }]);
    const script = scripts[0];
    if (!script) throw new Error("expected one shell script");
    expect(lint.sanitizeExpressions(script.source)).toBe("echo _________________\n");
  });

  it("reports a shellcheck finding from output written after the process starts", () => {
    const findings = lint.shellcheckFindings(
      "shellcheck",
      [{ shell: "bash", source: "echo $UNQUOTED", file: "demo.yml" }],
      (_cmd, args, opts) => {
        expect(args).toContain("-");
        expect(opts.input.startsWith("set -eo pipefail\n")).toBe(true);
        return {
          status: 1,
          stdout: JSON.stringify([
            {
              code: 2086,
              level: "info",
              line: 2,
              column: 6,
              message: "Double quote to prevent globbing.",
            },
          ]),
        };
      },
    );
    expect(findings).toEqual([
      "demo.yml: shellcheck reported issue in this script: SC2086:info:1:6: Double quote to prevent globbing",
    ]);
  });

  it("detects an installed copy by what it reports and compares versions numerically", () => {
    if (!posix) return;
    const { root, env } = setup();
    fakeTool(installedAt(root, "1.7.9"), "1.7.9");
    fakeTool(installedAt(root, "1.7.12"), "1.7.12");
    // a folder named for a version whose binary reports another is not that version
    fakeTool(installedAt(root, "2.0.0"), "1.0.0");
    const got = lint.detectInstalled("actionlint", { env });
    expect(got).toMatchObject({ version: "1.7.12", home: "friday" });
    expect(lint.toolSpec("shellcheck", "linux", "x64").binary).toBe("shellcheck");
    expect(() => lint.toolSpec("actionlint", "darwin", "x64")).toThrow(/linux and win32/);
  });

  it("uses the newest installed copy without a download or a printed line", async () => {
    if (!posix) return;
    const { root, env } = setup();
    fakeTool(installedAt(root, NEWEST), NEWEST);
    const requests: string[] = [];
    const lines: string[] = [];
    const download = async () => {
      throw new Error("must not download");
    };
    const got = await lint.ensureTool("actionlint", {
      env,
      fetchImpl: feed(requests),
      download,
      log: (l) => lines.push(l),
    });
    expect(got).toBe(installedAt(root, NEWEST));
    expect(lines).toEqual([]);
  });

  it("updates an older copy atomically, proves it with --version, and cleans up", async () => {
    if (!posix) return;
    const { root, env } = setup();
    fakeTool(installedAt(root, "1.0.0"), "1.0.0");
    const lines: string[] = [];
    const downloads: string[] = [];
    const got = await lint.ensureTool("actionlint", {
      env,
      fetchImpl: feed([]),
      download: async (_found, o) => {
        downloads.push(o.dest);
        mkdirSync(path.dirname(o.dest), { recursive: true });
        writeFileSync(o.dest, "archive");
        return { ok: true };
      },
      extract: (_archive, stage) => fakeTool(path.join(stage, "actionlint"), NEWEST),
      log: (l) => lines.push(l),
    });
    expect(got).toBe(installedAt(root, NEWEST));
    expect(downloads).toHaveLength(1);
    expect(lines).toEqual([`[FRIDAY] updating actionlint 1.0.0 -> ${NEWEST}`]);
    const home = path.join(root, "tools", "lint-tools", "actionlint");
    expect(readdirSync(home).filter((n) => n.startsWith(".tmp-"))).toEqual([]);
    expect(existsSync(downloads[0] as string)).toBe(false);
  });

  it("does not install a binary that reports another version", async () => {
    if (!posix) return;
    const { root, env } = setup();
    await expect(
      lint.ensureTool("actionlint", {
        env,
        fetchImpl: feed([]),
        download: async (_found, o) => {
          mkdirSync(path.dirname(o.dest), { recursive: true });
          writeFileSync(o.dest, "archive");
          return { ok: true };
        },
        extract: (_archive, stage) => fakeTool(path.join(stage, "actionlint"), "0.0.1"),
        log: () => {},
      }),
    ).rejects.toThrow(/not installed/);
    expect(existsSync(installedAt(root, NEWEST))).toBe(false);
  });

  it("keeps the installed copy and says once that the version was not re-checked when the feed is down", async () => {
    if (!posix) return;
    const { root, env } = setup();
    fakeTool(installedAt(root, "1.0.0"), "1.0.0");
    const lines: string[] = [];
    const got = await lint.ensureTool("actionlint", {
      env,
      fetchImpl: feed([], true),
      download: async () => {
        throw new Error("must not download");
      },
      log: (l) => lines.push(l),
    });
    expect(got).toBe(installedAt(root, "1.0.0"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/1\.0\.0 in use; the newest version was not (re-)?checked/);
  });

  it("stops with the reason when nothing is installed and the feed cannot be read", async () => {
    if (!posix) return;
    const { env } = setup();
    await expect(
      lint.ensureTool("actionlint", { env, fetchImpl: feed([], true), log: () => {} }),
    ).rejects.toThrow(/not installed and could not be fetched/);
  });

  it("falls back to the last verified copy when the feed is rate-limited, and keeps the hash check", async () => {
    if (!posix) return;
    const { root, env } = setup();
    const resolver = require_(path.resolve(__dirname, "../../electron/pin-resolver.cjs")) as {
      recordInstall: (id: string, rec: Record<string, string>, o: { root: string }) => boolean;
    };
    // a copy the install record vouches for, kept where the version-folder detection does not look
    const kept = path.join(root, "tools", "lint-tools", "actionlint", "kept", "actionlint");
    fakeTool(kept, "1.0.0");
    const sha = createHash("sha256").update(readFileSync(kept)).digest("hex");
    expect(
      resolver.recordInstall("actionlint", { version: "1.0.0", sha256: sha, path: kept }, { root }),
    ).toBe(true);
    const limited = async (url: string) => ({
      ok: false,
      status: 403,
      headers: { get: () => null },
      url,
      text: async () => "rate limit exceeded",
    });
    const lines: string[] = [];
    const got = await lint.ensureTool("actionlint", {
      env,
      fetchImpl: limited,
      download: async () => {
        throw new Error("must not download");
      },
      log: (l) => lines.push(l),
    });
    expect(got).toBe(kept);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /1\.0\.0 \(last verified copy\) in use; the newest version was not checked/,
    );
    // a copy that no longer hashes to the record is never used
    writeFileSync(kept, `${readFileSync(kept, "utf8")}# changed\n`);
    await expect(
      lint.ensureTool("actionlint", { env, fetchImpl: limited, log: () => {} }),
    ).rejects.toThrow(/not installed and could not be fetched/);
  });
});

/**
 * The cloud environment scripts (scripts/cloud-agent-*.sh) type no tool version: the Node line, the minimums and the
 * Python order are read from config/toolchain-versions.json at run time, so a change of that file is the only edit a
 * new floor needs. Linux evidence only; a real cloud boot is not run here.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const scripts = ["install", "path", "start", "kernel"].map(
  (name) => `scripts/cloud-agent-${name}.sh`,
);
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const versions = JSON.parse(read("config/toolchain-versions.json")) as Record<string, unknown>;
// The cloud scripts are Linux scripts: a Windows runner has Git Bash but not apt, deadsnakes or the nodejs.org Linux archive.
const hasBash = process.platform !== "win32" && spawnSync("bash", ["--version"]).status === 0;
const hasShellcheck = spawnSync("shellcheck", ["--version"]).status === 0;

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

/** A throwaway repo with the real path helper and the given toolchain config; `fit` is the body of a stand-in scripts/python-fit.cjs. */
function fixture(config: Record<string, unknown>, fit?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-cloud-agent-"));
  made.push(dir);
  mkdirSync(path.join(dir, "scripts"));
  mkdirSync(path.join(dir, "config"));
  copyFileSync(
    path.join(root, "scripts/cloud-agent-path.sh"),
    path.join(dir, "scripts/cloud-agent-path.sh"),
  );
  // One line per key, like the real file, so a list stays on its line.
  const lines = Object.entries(config).map(
    ([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
  );
  writeFileSync(path.join(dir, "config/toolchain-versions.json"), `{\n${lines.join(",\n")}\n}\n`);
  if (fit !== undefined) writeFileSync(path.join(dir, "scripts/python-fit.cjs"), fit);
  return dir;
}
function sh(dir: string, body: string, env: Record<string, string> = {}) {
  const result = spawnSync("bash", ["-c", `source "${dir}/scripts/cloud-agent-path.sh"; ${body}`], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { code: result.status, out: (result.stdout ?? "").trim(), err: result.stderr ?? "" };
}

describe.skipIf(!hasBash)("cloud agent scripts read the toolchain config at run time", () => {
  it("friday_toolchain returns the real config values, lists as words", () => {
    for (const key of ["nodeMinimum", "nodeLine", "pythonMinimum", "sqliteMinimum", "gitMinimum"]) {
      expect(sh(root, `friday_toolchain ${key}`).out, key).toBe(versions[key]);
    }
    expect(sh(root, "friday_toolchain pythonPrefer").out).toBe(
      (versions["pythonPrefer"] as string[]).join(" "),
    );
    expect(sh(root, "friday_toolchain pythonFallback").out).toBe(versions["pythonFallback"]);
  });

  it("never reads the prose under reasons, and fails loudly for a missing key", () => {
    const dir = fixture({ reasons: { nodeMinimum: "newest Node LTS 26.14.0" }, nodeLine: "31" });
    const missing = sh(dir, "friday_toolchain nodeMinimum");
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain("nodeMinimum is missing");
    expect(sh(dir, "friday_toolchain nodeLine").out).toBe("31");
  });

  it("follows the config: a new Node line or minimum needs no script edit", () => {
    const dir = fixture({ nodeMinimum: "99.1.2", nodeLine: "99", pythonPrefer: ["9.9", "9.8"] });
    expect(sh(dir, "friday_toolchain nodeMinimum").out).toBe("99.1.2");
    expect(sh(dir, "friday_toolchain nodeLine").out).toBe("99");
    expect(sh(dir, "friday_toolchain pythonPrefer").out).toBe("9.9 9.8");
    expect(sh(dir, "friday_need_node node").code).toBe(1);
    const low = fixture({ nodeMinimum: "0.0.1", nodeLine: "0" });
    expect(sh(low, "friday_need_node node").code).toBe(0);
    expect(sh(low, "friday_need_node no-such-node-binary").code).toBe(1);
  });

  it("compares versions numerically, not as text", () => {
    const cases: [string, string, number][] = [
      ["26.14.0", "26.14.0", 0],
      ["26.14.1", "26.14.0", 0],
      ["26.9.0", "26.14.0", 1],
      ["3.50.4", "3.49.1", 0],
      ["2.43.0", "2.56.1", 1],
      ["3.9", "3.12", 1],
    ];
    for (const [found, wanted, code] of cases) {
      expect(sh(root, `friday_version_ge ${found} ${wanted}`).code, `${found} >= ${wanted}`).toBe(
        code,
      );
    }
  });

  it("types no tool version and reads every floor from the config", () => {
    for (const rel of scripts) {
      const code = read(rel)
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .join("\n")
        .replace(/127\.0\.0\.1/g, "");
      expect(code, rel).not.toMatch(/\d+\.\d+\.\d+/);
      expect(code, rel).not.toMatch(/(?:setup_|python|>=\s*)\d+\.\d/);
    }
    const install = read("scripts/cloud-agent-install.sh");
    for (const key of ["pythonMinimum", "sqliteMinimum", "gitMinimum"]) {
      expect(install).toContain(`friday_toolchain ${key}`);
    }
    expect(install).not.toContain("pythonNever");
    expect(install).toContain("friday_python_series");
    const pathHelper = read("scripts/cloud-agent-path.sh");
    expect(pathHelper).toContain("friday_toolchain nodeLine");
    expect(pathHelper).toContain("friday_toolchain nodeMinimum");
    expect(pathHelper).toContain("friday_toolchain pythonFallback");
    expect(pathHelper).toContain("friday_toolchain pythonPrefer");
  });

  it("installs the newest SQLite sqlite.org lists and checks its SHA3-256", () => {
    const install = read("scripts/cloud-agent-install.sh");
    expect(install).toContain("https://sqlite.org/download.html");
    expect(install).toContain("hashlib.sha3_256");
    expect(install).not.toMatch(/sqlite-autoconf-\d/);
  });

  it("parses with bash -n", () => {
    for (const rel of scripts) {
      const result = spawnSync("bash", ["-n", path.join(root, rel)], { encoding: "utf8" });
      expect(result.status, `${rel}: ${result.stderr}`).toBe(0);
    }
  });

  it.skipIf(!hasShellcheck)("passes shellcheck", () => {
    const result = spawnSync("shellcheck", ["-x", "-P", "SCRIPTDIR", ...scripts], {
      cwd: root,
      encoding: "utf8",
    });
    expect(result.status, result.stdout).toBe(0);
  });
});

const FIT_PREFER = ["3.15", "3.14", "3.13", "3.12"];
const fitConfig = { pythonMinimum: "3.12.10", pythonPrefer: FIT_PREFER, pythonFallback: "3.14" };
const fitStub = (body: string) => `${body}\n`;

describe.skipIf(!hasBash)(
  "the Python series of a cloud install comes from python-fit, not from a list",
  () => {
    it("has no pythonNever left and never installs a series above the answer", () => {
      for (const rel of scripts) expect(read(rel), rel).not.toContain("pythonNever");
    });

    it("takes .minor of `node scripts/python-fit.cjs --json`", () => {
      const dir = fixture(
        fitConfig,
        fitStub('console.log(JSON.stringify({ minor: "3.15", source: "network" }));'),
      );
      expect(sh(dir, "friday_python_series").out).toBe("3.15");
      expect(sh(dir, 'friday_python_candidates "$(friday_python_series)"').out).toBe(
        "3.15 3.14 3.13 3.12",
      );
      const old = fixture(fitConfig, fitStub('console.log(JSON.stringify({ minor: "3.14" }));'));
      expect(sh(old, 'friday_python_candidates "$(friday_python_series)"').out).toBe(
        "3.14 3.13 3.12",
      );
    });

    it("cuts the candidates numerically (3.9 is below 3.12, 3.100 is above 3.14)", () => {
      const dir = fixture(
        { ...fitConfig, pythonPrefer: ["3.100", "3.14", "3.9"] },
        fitStub('console.log(JSON.stringify({ minor: "3.14" }));'),
      );
      expect(sh(dir, 'friday_python_candidates "$(friday_python_series)"').out).toBe("3.14 3.9");
    });

    it("answers pythonFallback when python-fit is missing, fails, prints nothing usable or node is absent", () => {
      for (const fit of [
        undefined,
        "process.exit(3);",
        "console.log('not json');",
        'console.log(JSON.stringify({ minor: "banana" }));',
        'console.log(JSON.stringify({ minor: "3.15; rm -rf /" }));',
        "",
      ]) {
        const dir = fixture(fitConfig, fit);
        const out = sh(dir, "friday_python_series");
        expect(out.code, String(fit)).toBe(0);
        expect(out.out, String(fit)).toBe("3.14");
      }
      const dir = fixture(fitConfig, fitStub('console.log(JSON.stringify({ minor: "3.15" }));'));
      // A PATH holding the plain tools but no node.
      const tools = mkdtempSync(path.join(tmpdir(), "friday-no-node-"));
      made.push(tools);
      for (const tool of ["grep", "sed", "head", "sort", "timeout", "cat"]) {
        const found = spawnSync("bash", ["-c", `command -v ${tool}`], {
          encoding: "utf8",
        }).stdout.trim();
        if (found) symlinkSync(found, path.join(tools, tool));
      }
      expect(sh(dir, `PATH="${tools}"; friday_python_series`).out).toBe("3.14");
    });

    it("is quiet on stdout: only the series is printed, a notice goes to stderr", () => {
      const dir = fixture(fitConfig, fitStub("process.exit(1);"));
      const out = sh(dir, "friday_python_series");
      expect(out.out).toBe("3.14");
      expect(out.err).toContain("python-fit");
    });

    it.skipIf(spawnSync("python3", ["--version"]).status !== 0)(
      "accepts an interpreter at or above the floor and not above the answer",
      () => {
        const major = spawnSync(
          "python3",
          ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
          {
            encoding: "utf8",
          },
        ).stdout.trim();
        const fits = (min: string, fit: string) =>
          sh(root, `friday_python_ok python3 ${min} ${fit}`).code;
        expect(fits("3.0.0", "99.0")).toBe(0);
        expect(fits("99.0.0", "99.0")).toBe(1);
        expect(fits("3.0.0", major)).toBe(0);
        expect(fits("3.0.0", "3.0")).toBe(1);
        expect(sh(root, "friday_python_ok no-such-python 3.0.0 99.0").code).toBe(1);
      },
    );
  },
);

/** A Node tarball of the nodejs.org layout, served from a folder through file:// (the helper accepts https://nodejs.org or file://). */
function nodeDist(version: string, opts: { sha?: string; omit?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-node-dist-"));
  made.push(dir);
  const arch =
    spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim() === "aarch64" ? "arm64" : "x64";
  const name = `node-v${version}-linux-${arch}`;
  const stage = path.join(dir, "stage", name, "bin");
  mkdirSync(stage, { recursive: true });
  writeFileSync(
    path.join(stage, "node"),
    `#!/bin/sh\nif [ "$1" = "-p" ]; then echo ${version}; else echo v${version}; fi\n`,
  );
  chmodSync(path.join(stage, "node"), 0o755);
  const base = path.join(dir, "latest-v99.x");
  mkdirSync(base);
  const tar = spawnSync("tar", [
    "-czf",
    path.join(base, `${name}.tar.gz`),
    "-C",
    path.join(dir, "stage"),
    name,
  ]);
  expect(tar.status).toBe(0);
  const sha =
    opts.sha ??
    createHash("sha256")
      .update(readFileSync(path.join(base, `${name}.tar.gz`)))
      .digest("hex");
  const lines = [`${sha}  ${name}.tar.gz`, `${"0".repeat(64)}  node-v${version}-win-x64.zip`];
  writeFileSync(path.join(base, "SHASUMS256.txt"), `${opts.omit ? "" : lines.join("\n")}\n`);
  return { dir, name, url: `file://${dir}` };
}

describe.skipIf(!hasBash)(
  "Node is installed from the nodejs.org archive, checked against its SHASUMS256.txt",
  () => {
    const home = () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-node-home-"));
      made.push(dir);
      return dir;
    };

    it("downloads the newest archive of the line, verifies its SHA-256, extracts it to a user folder and puts it on PATH", () => {
      const dist = nodeDist("99.7.1");
      const target = home();
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const out = sh(
        dir,
        "friday_node_dist_install 99 && node -p process.versions.node && command -v node",
        {
          FRIDAY_NODE_DIST_BASE: dist.url,
          FRIDAY_NODE_HOME: target,
        },
      );
      expect(out.code, out.err).toBe(0);
      const lines = out.out.split("\n");
      expect(lines).toContain("99.7.1");
      expect(lines[lines.length - 1]).toBe(path.join(target, dist.name, "bin", "node"));
      expect(existsSync(path.join(target, dist.name, "bin", "node"))).toBe(true);
    });

    it("refuses an archive whose SHA-256 differs from SHASUMS256.txt and extracts nothing", () => {
      const dist = nodeDist("99.7.2", { sha: "f".repeat(64) });
      const target = home();
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const out = sh(dir, "friday_node_dist_install 99", {
        FRIDAY_NODE_DIST_BASE: dist.url,
        FRIDAY_NODE_HOME: target,
      });
      expect(out.code).not.toBe(0);
      expect(out.err).toContain("checksum");
      expect(existsSync(path.join(target, dist.name))).toBe(false);
    });

    it("fails when SHASUMS256.txt lists no build for this platform", () => {
      const dist = nodeDist("99.7.3", { omit: true });
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const out = sh(dir, "friday_node_dist_install 99", {
        FRIDAY_NODE_DIST_BASE: dist.url,
        FRIDAY_NODE_HOME: home(),
      });
      expect(out.code).not.toBe(0);
      expect(out.err).toMatch(/no Node 99 build/);
    });

    it("accepts only https://nodejs.org or file:// as a source and a numeric line", () => {
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const evil = sh(dir, "friday_node_dist_install 99", {
        FRIDAY_NODE_DIST_BASE: "https://evil.example/dist",
        FRIDAY_NODE_HOME: home(),
      });
      expect(evil.code).not.toBe(0);
      expect(evil.err).toContain("nodejs.org");
      const odd = sh(dir, "friday_node_dist_install '99;touch x'", { FRIDAY_NODE_HOME: home() });
      expect(odd.code).not.toBe(0);
    });

    it("no longer pipes a downloaded script into a root shell", () => {
      const text = read("scripts/cloud-agent-path.sh");
      expect(text).not.toMatch(/nodesource/i);
      expect(text).not.toMatch(/\|\s*(?:\$\w+|sudo)?\s*bash/);
      expect(text).toContain("SHASUMS256.txt");
      expect(text).toContain("latest-v${line}.x");
      expect(text).toContain("friday_node_dist_install");
      // nvm stays only as the documented fallback, and only when nodejs.org cannot be reached at all.
      expect(text).toContain('friday_node_dist_install "$line" || rc=$?');
      expect(text).not.toContain('friday_node_dist_install "$line" || friday_node_nvm_install');
    });

    it("pins every curl of the helpers to https (and redirects to https) or to a test folder", () => {
      for (const rel of ["scripts/cloud-agent-path.sh", "scripts/cloud-agent-install.sh"]) {
        const curls = read(rel)
          .split("\n")
          .filter((line) => /\bcurl -/.test(line) && !/^\s*#/.test(line));
        expect(curls.length, rel).toBeGreaterThan(0);
        for (const line of curls) {
          expect(line, `${rel}: ${line}`).toMatch(/--proto '=(https|file)'/);
          if (line.includes("=https")) expect(line).toContain("--proto-redir '=https'");
        }
      }
    });

    /** A fake nvm that only records that it was asked to install. */
    function nvmHome() {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-nvm-home-"));
      made.push(dir);
      mkdirSync(path.join(dir, ".nvm"));
      writeFileSync(
        path.join(dir, ".nvm/nvm.sh"),
        `nvm() { echo "$*" >> "${dir}/nvm-called"; return 1; }\n`,
      );
      return dir;
    }

    it("a failed checksum is a hard stop: no nvm fallback, a non-zero return", () => {
      const dist = nodeDist("99.7.4", { sha: "f".repeat(64) });
      const fakeHome = nvmHome();
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const out = sh(dir, "friday_use_supported_node", {
        FRIDAY_NODE_DIST_BASE: dist.url,
        FRIDAY_NODE_HOME: home(),
        HOME: fakeHome,
        NVM_DIR: path.join(fakeHome, ".nvm"),
        PATH: "/usr/bin:/bin",
      });
      expect(out.code).not.toBe(0);
      expect(out.err).toContain("checksum");
      expect(out.err).toContain("not falling back to nvm");
      expect(existsSync(path.join(fakeHome, "nvm-called"))).toBe(false);
    });

    it("nvm is tried only when nodejs.org cannot be reached at all, and says why", () => {
      const fakeHome = nvmHome();
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const gone = path.join(dir, "no-such-folder");
      const out = sh(dir, "friday_use_supported_node", {
        FRIDAY_NODE_DIST_BASE: `file://${gone}`,
        FRIDAY_NODE_HOME: home(),
        HOME: fakeHome,
        NVM_DIR: path.join(fakeHome, ".nvm"),
        PATH: "/usr/bin:/bin",
      });
      expect(out.err).toContain("cannot be reached; trying nvm");
      expect(readFileSync(path.join(fakeHome, "nvm-called"), "utf8")).toContain("install 99");
    });

    it("an answer from the server (a missing build, bad input) never reaches nvm either", () => {
      const dist = nodeDist("99.7.5", { omit: true });
      const fakeHome = nvmHome();
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const out = sh(dir, "friday_use_supported_node", {
        FRIDAY_NODE_DIST_BASE: dist.url,
        FRIDAY_NODE_HOME: home(),
        HOME: fakeHome,
        NVM_DIR: path.join(fakeHome, ".nvm"),
        PATH: "/usr/bin:/bin",
      });
      expect(out.code).not.toBe(0);
      expect(existsSync(path.join(fakeHome, "nvm-called"))).toBe(false);
    });

    it("friday_node_dist_install returns 3 for a checksum failure and 2 when nothing answers", () => {
      const dist = nodeDist("99.7.6", { sha: "f".repeat(64) });
      const dir = fixture({ nodeLine: "99", nodeMinimum: "99.0.0" });
      const bad = sh(dir, "friday_node_dist_install 99; echo rc=$?", {
        FRIDAY_NODE_DIST_BASE: dist.url,
        FRIDAY_NODE_HOME: home(),
      });
      expect(bad.out).toContain("rc=3");
      const none = sh(dir, "friday_node_dist_install 99; echo rc=$?", {
        FRIDAY_NODE_DIST_BASE: `file://${path.join(dir, "absent")}`,
        FRIDAY_NODE_HOME: home(),
      });
      expect(none.out).toContain("rc=2");
    });
  },
);

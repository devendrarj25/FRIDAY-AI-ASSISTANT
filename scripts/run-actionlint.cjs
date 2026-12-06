#!/usr/bin/env node
/**
 * Lint .github/workflows with actionlint and shellcheck.
 *
 * Nothing is pinned. For each tool: (1) the newest stable release is read from the official release feed through the
 * pin resolver (electron/pin-resolver.cjs: one answer per run, the ETag cache, the host allow-list, the audit log);
 * (2) the copy on this PC is found by running `<tool> --version` (FRIDAY's own tools folder and the PATH) and compared with
 * a real version compare; (3) a copy at the newest version is used as it is, with no download and no line printed; an
 * older or missing copy is fetched (resumable, SHA-256 from the release's own asset digest), unpacked beside its final
 * folder, run once to prove it works, and moved into `<FRIDAY_ROOT>/tools/lint-tools/<tool>/<version>`. A feed that
 * cannot be read keeps the copy that is installed and prints one line saying the version was not re-checked; with no copy
 * at all it stops and says why.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const yaml = require("js-yaml");
const { spawnDirect, localTar } = require("./win-spawn.cjs");

const ROOT = path.resolve(__dirname, "..");

/** The release asset a tool ships for this host (a regular expression; `{version}` is the release's version). */
const ASSETS = {
  actionlint: {
    linux: "^actionlint_{version}_linux_amd64\\.tar\\.gz$",
    win32: "^actionlint_{version}_windows_amd64\\.zip$",
  },
  shellcheck: {
    linux: "^shellcheck-v{version}\\.linux\\.x86_64\\.tar\\.xz$",
    win32: "^shellcheck-v{version}\\.zip$",
  },
};
const REPOS = { actionlint: "rhysd/actionlint", shellcheck: "koalaman/shellcheck" };
const BINARIES = {
  actionlint: { linux: "actionlint", win32: "actionlint.exe" },
  shellcheck: { linux: "shellcheck", win32: "shellcheck.exe" },
};

function hostKey(platform = process.platform, arch = process.arch) {
  if (platform !== "win32" && platform !== "linux") {
    throw new Error(
      `the workflow lint tools are downloaded for linux and win32 only (this host: ${platform})`,
    );
  }
  if (arch !== "x64") {
    throw new Error(`the workflow lint tools are downloaded for x64 only (this host: ${arch})`);
  }
  return platform;
}

/** The resolver spec of one tool for this host: the repository, the asset to take, and the binary inside it. */
function toolSpec(name, platform = process.platform, arch = process.arch) {
  if (!REPOS[name]) throw new Error(`unknown lint tool ${name}`);
  const key = hostKey(platform, arch);
  return {
    id: name,
    home: "friday-root",
    sources: [{ kind: "github-releases", repo: REPOS[name], asset: ASSETS[name][key] }],
    binary: BINARIES[name][key],
  };
}

/** The folder FRIDAY keeps these tools in: `<FRIDAY_ROOT>/tools/lint-tools`. */
function toolsHome(env = process.env) {
  const root = env.FRIDAY_ROOT || path.join(os.homedir(), ".friday");
  return { root, dir: path.join(root, "tools", "lint-tools") };
}

const versionOf = (text) => /(\d+\.\d+\.\d+)/.exec(String(text || ""))?.[1] || "";

/** The version a binary reports for `--version` (actionlint prints it first, shellcheck as `version: x.y.z`), or "". */
function probeVersion(binary, run = spawnSync) {
  try {
    const result = run(binary, ["--version"], { encoding: "utf8", timeout: 15000 });
    if (!result || result.error || result.status !== 0) return "";
    return versionOf(result.stdout);
  } catch {
    return "";
  }
}

function findBinary(dir, name) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === name) return full;
    }
  }
  return null;
}

const newer = (a, b) =>
  require("../electron/pin-resolver.cjs").compareVersions(undefined, a, b) > 0;

/**
 * The copy of a tool on this PC, from what it reports and not from a file name: every version folder under
 * `<FRIDAY_ROOT>/tools/lint-tools/<tool>` whose binary reports that very version, and a copy on the PATH. The highest
 * version wins; FRIDAY's own copy wins a tie. `{ version, path, home }` or null.
 */
function detectInstalled(
  name,
  { env = process.env, run = spawnSync, platform = process.platform } = {},
) {
  const spec = toolSpec(name, platform);
  const found = [];
  const base = path.join(toolsHome(env).dir, name);
  let folders = [];
  try {
    folders = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    folders = [];
  }
  for (const folder of folders) {
    if (!folder.isDirectory() || folder.name.startsWith(".")) continue;
    const binary = findBinary(path.join(base, folder.name), spec.binary);
    const version = binary ? probeVersion(binary, run) : "";
    if (version && version === folder.name) found.push({ version, path: binary, home: "friday" });
  }
  for (const dir of String(env.PATH || env.Path || "").split(path.delimiter)) {
    if (!dir) continue;
    const binary = path.join(dir, spec.binary);
    if (!fs.existsSync(binary)) continue;
    const version = probeVersion(binary, run);
    if (version) {
      found.push({ version, path: binary, home: "path" });
      break;
    }
  }
  let best = null;
  for (const item of found) {
    if (!best || newer(item.version, best.version)) best = item;
  }
  return best;
}

/**
 * The last copy this PC installed and verified (the resolver's install record: version, SHA-256, path), as
 * `{ version, path }`, or null. The file must still be there, hash to the recorded SHA-256 (the hash check is kept) and
 * report the recorded version when run. Used only when the release feed cannot be read.
 */
function lastVerifiedCopy(
  name,
  { resolver, root, run = spawnSync, platform = process.platform } = {},
) {
  try {
    const stamp = resolver.stampOf(name, { root });
    if (!stamp || !stamp.path || !stamp.sha256 || !stamp.version) return null;
    const digest = require("node:crypto")
      .createHash("sha256")
      .update(fs.readFileSync(stamp.path))
      .digest("hex");
    if (digest !== String(stamp.sha256).toLowerCase()) return null;
    if (platform !== "win32") fs.chmodSync(stamp.path, 0o755);
    if (probeVersion(stamp.path, run) !== stamp.version) return null;
    return { version: stamp.version, path: stamp.path };
  } catch {
    return null;
  }
}

function extractArchive(archive, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const spec = localTar(archive, ["-xf", archive, "-C", dest]);
  const result = spawnDirect("tar", spec.args, { cwd: spec.cwd });
  if (result.status !== 0) {
    throw new Error(`could not extract ${path.basename(archive)} (${result.status})`);
  }
}

/**
 * The path of a working copy of the newest stable `name`. Reuses an installed copy at the newest version without a
 * download or a line; otherwise fetches, unpacks beside the final folder, proves it with `--version`, and moves it
 * into place. `deps` (tests): env, resolver, fetchImpl, download, extract, run, log, platform.
 */
async function ensureTool(name, deps = {}) {
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const run = deps.run || spawnSync;
  const log = deps.log || ((line) => process.stdout.write(`${line}\n`));
  const resolver = deps.resolver || require("../electron/pin-resolver.cjs");
  const spec = toolSpec(name, platform, deps.arch || process.arch);
  const { root, dir } = toolsHome(env);
  const found = await resolver.resolve(spec, {
    root,
    env,
    runId: env.FRIDAY_RUN_ID || null,
    installed: () => detectInstalled(name, { env, run, platform }),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  const installed = found.installed || null;
  if (!found.ok) {
    // The feed answered nothing (a rate limit on the unauthenticated GitHub API, or no network) and no copy is
    // installed: the last copy this PC verified is used when it is still intact, never a failure where a verified copy exists.
    const verified = installed ? null : lastVerifiedCopy(name, { resolver, root, run, platform });
    if (verified) {
      log(
        `[FRIDAY] ${name} ${verified.version} (last verified copy) in use; the newest version was not checked (${found.reason}).`,
      );
      return verified.path;
    }
    if (installed) {
      log(
        `[FRIDAY] ${name} ${installed.version} in use; the newest version was not checked (${found.reason}).`,
      );
      return installed.path;
    }
    throw new Error(`${name} is not installed and could not be fetched: ${found.reason}`);
  }
  if (found.action === "reuse" && installed) {
    if (found.notice) {
      log(
        `[FRIDAY] ${name} ${installed.version} in use; the newest version was not re-checked (${found.notice}).`,
      );
    }
    return installed.path;
  }
  const home = path.join(dir, name);
  const archive = path.join(home, ".download", found.assetName || `${name}.archive`);
  const stage = path.join(home, `.tmp-${process.pid}-${Date.now().toString(36)}`);
  const final = path.join(home, found.version);
  log(
    installed
      ? `[FRIDAY] updating ${name} ${installed.version} -> ${found.version}`
      : `[FRIDAY] fetching ${name} ${found.version}`,
  );
  try {
    const got = await (deps.download || resolver.download)(found, {
      dest: archive,
      root,
      env,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    if (!got || !got.ok) throw new Error(String(got?.reason || "the download was refused"));
    (deps.extract || extractArchive)(archive, stage);
    const extracted = findBinary(stage, spec.binary);
    if (!extracted) throw new Error(`${name} archive did not contain ${spec.binary}`);
    if (platform !== "win32") fs.chmodSync(extracted, 0o755);
    const reported = probeVersion(extracted, run);
    if (reported !== found.version) {
      throw new Error(
        `${name} reports "${reported || "nothing"}", not ${found.version}; not installed`,
      );
    }
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(stage, final);
    const binary = path.join(final, path.relative(stage, extracted));
    resolver.recordInstall(
      name,
      {
        version: found.version,
        sha256: require("node:crypto")
          .createHash("sha256")
          .update(fs.readFileSync(binary))
          .digest("hex"),
        path: binary,
        url: found.url,
        digestSource: found.digestSource,
      },
      { root },
    );
    return binary;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
}

const SHELLCHECK_EXCLUDES = "SC1091,SC2194,SC2050,SC2153,SC2154,SC2157,SC2043";

/**
 * The March 2026 actionlint release writes a whole run script into shellcheck's
 * stdin before starting the process. Windows anonymous pipes are 4 KiB, and
 * these workflows are larger, so that write never returns. An empty
 * `-shellcheck` turns the integration off. Shellcheck still runs afterwards.
 */
function actionlintArguments(shellcheck, platform = process.platform) {
  const ignore = 'specifying action "\\$/.+" in invalid format';
  if (platform === "win32") return ["-shellcheck=", "-color", "-ignore", ignore];
  return ["-shellcheck", shellcheck, "-color", "-ignore", ignore];
}

function shellKind(shell) {
  const text = String(shell || "");
  if (text === "bash" || text === "sh") return text;
  if (text.startsWith("bash ")) return "bash";
  if (text.startsWith("sh ")) return "sh";
  return "";
}

function sanitizeExpressions(src) {
  let out = "";
  let rest = String(src);
  while (rest.length) {
    const start = rest.indexOf("${{");
    if (start === -1) return out + rest;
    const end = rest.indexOf("}}", start);
    if (end === -1) return out + rest;
    const close = end + 2;
    out += rest.slice(0, start) + "_".repeat(close - start);
    rest = rest.slice(close);
  }
  return out;
}

function runnerShell(runsOn) {
  const labels = [];
  if (typeof runsOn === "string") labels.push(runsOn);
  else if (Array.isArray(runsOn)) labels.push(...runsOn);
  else if (runsOn && Array.isArray(runsOn.labels)) labels.push(...runsOn.labels);
  for (const label of labels) {
    const text = String(label).toLowerCase();
    if (text === "windows" || text.startsWith("windows-")) return "pwsh";
  }
  return "";
}

function shellScriptsFromWorkflow(doc) {
  const scripts = [];
  const workflowShell =
    doc && doc.defaults && doc.defaults.run && doc.defaults.run.shell
      ? String(doc.defaults.run.shell)
      : "";
  const jobs = doc && doc.jobs && typeof doc.jobs === "object" ? doc.jobs : {};
  for (const job of Object.values(jobs)) {
    if (!job || typeof job !== "object") continue;
    const jobShell =
      job.defaults && job.defaults.run && job.defaults.run.shell
        ? String(job.defaults.run.shell)
        : "";
    const fallback = jobShell || workflowShell || runnerShell(job["runs-on"]) || "bash";
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (const step of steps) {
      if (!step || typeof step.run !== "string") continue;
      const shell = shellKind(step.shell || fallback);
      if (!shell) continue;
      scripts.push({ shell, source: step.run });
    }
  }
  return scripts;
}

function workflowShellScripts(root = ROOT) {
  const dir = path.join(root, ".github", "workflows");
  const scripts = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    const file = path.join(dir, name);
    const doc = yaml.load(fs.readFileSync(file, "utf8"));
    for (const script of shellScriptsFromWorkflow(doc)) scripts.push({ ...script, file: name });
  }
  return scripts;
}

function shellcheckFindings(shellcheck, scripts, spawnImpl = spawnSync) {
  const findings = [];
  for (const script of scripts) {
    const shell = shellKind(script.shell);
    if (!shell) continue;
    const setup = shell === "bash" ? "set -eo pipefail" : "set -e";
    const body = `${setup}\n${sanitizeExpressions(script.source)}\n`;
    const args = ["--norc", "-f", "json", "-x", "--shell", shell, "-e", SHELLCHECK_EXCLUDES, "-"];
    const result = spawnImpl(shellcheck, args, { input: body, encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    const stdout = String(result.stdout || "");
    if (result.status && !stdout.trim()) {
      const stderr = String(result.stderr || "").trim();
      throw new Error(
        `shellcheck exited with status ${result.status} and no output${stderr ? `: ${stderr}` : ""}`,
      );
    }
    const parsed = stdout.trim() ? JSON.parse(stdout) : [];
    for (const item of parsed) {
      const line = Math.max(1, Number(item.line || 1) - 1);
      const message = String(item.message || "").replace(/\.$/, "");
      const where = script.file ? `${script.file}: ` : "";
      findings.push(
        `${where}shellcheck reported issue in this script: SC${item.code}:${item.level}:${line}:${item.column}: ${message}`,
      );
    }
  }
  return findings;
}

async function main() {
  const actionlint = await ensureTool("actionlint");
  const shellcheck = await ensureTool("shellcheck");
  // actionlint 1.7.12 (2026-03-30) did not know the 2026-07-30 `$/`
  // same-repository syntax. Ignore only that message. Every other finding,
  // including shellcheck, still fails the run.
  process.stdout.write("workflow lint: actionlint\n");
  const result = spawnSync(actionlint, actionlintArguments(shellcheck), {
    cwd: ROOT,
    stdio: "inherit",
    timeout: 180000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status);
  if (process.platform === "win32") {
    const scripts = workflowShellScripts(ROOT);
    process.stdout.write(`workflow lint: shellcheck ${scripts.length} scripts\n`);
    const findings = shellcheckFindings(shellcheck, scripts);
    if (findings.length) {
      for (const line of findings) console.error(line);
      process.exit(1);
    }
  }
}

module.exports = {
  toolSpec,
  toolsHome,
  probeVersion,
  detectInstalled,
  lastVerifiedCopy,
  ensureTool,
  actionlintArguments,
  sanitizeExpressions,
  shellScriptsFromWorkflow,
  shellcheckFindings,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exit(1);
  });
}

/**
 * The Hugging Face runner: Transformers' own OpenAI-compatible server
 * (`transformers serve`) for Safetensors and PyTorch models.
 *
 * Why it is not in the kernel's Python environment: it needs PyTorch, which is
 * large and which the voice stack must never depend on. It lives in its own
 * virtual environment under <FRIDAY folder>\runtime\Hugging_Face_runner, which
 * the Install Manager creates and updates, and which uninstalling FRIDAY's app
 * leaves with the rest of the owner's data.
 *
 * Models reach the server through Hugging Face's own cache layout, kept inside
 * the FRIDAY folder (HF_HOME). A downloaded repo or an imported Safetensors
 * folder is linked into that cache under its repo id, so `transformers serve`
 * finds it by name with no network. The server runs offline: a model that is
 * not here is reported as missing, never silently fetched.
 *
 * Source for the server and its options (host, port, model-timeout, device,
 * dtype, quantization): huggingface/transformers, src/transformers/cli/serve.py
 * and docs/source/en/serve-cli/serving.md.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TOOL_ID = "Hugging Face runner";
const PORT = 8083;
const ENDPOINT = `http://127.0.0.1:${PORT}`;
/** Seconds an idle model stays in memory before the server unloads it. */
const MODEL_TIMEOUT_S = 600;
const WIN = process.platform === "win32";

const safeDir = () => TOOL_ID.replace(/[^\w.-]+/g, "_");
const runnerDir = (root) => path.join(root, "runtime", safeDir());
const venvDir = (root) => path.join(runnerDir(root), ".venv");
const binDir = (root) => path.join(venvDir(root), WIN ? "Scripts" : "bin");
const venvPython = (root) => path.join(binDir(root), WIN ? "python.exe" : "python");
const markerFile = (root) => path.join(runnerDir(root), ".friday-install.json");
/** HF_HOME for everything this runner downloads or serves. */
const cacheHome = (root) => path.join(root, "models", "huggingface");
const hubDir = (root) => path.join(cacheHome(root), "hub");

function readMarker(root) {
  try {
    return JSON.parse(fs.readFileSync(markerFile(root), "utf8"));
  } catch {
    return null;
  }
}

/** Whether the environment holds the `transformers` distribution (its folder in site-packages; nothing is started). */
function holdsTransformers(root) {
  const lib = path.join(venvDir(root), WIN ? "Lib" : "lib");
  const list = (dir) => {
    try {
      return fs.readdirSync(dir).map(String);
    } catch {
      return [];
    }
  };
  const sites = [
    path.join(lib, "site-packages"),
    ...list(lib).map((name) => path.join(lib, name, "site-packages")),
  ];
  return sites.some((dir) => list(dir).some((name) => /^transformers-.+\.dist-info$/i.test(name)));
}

/**
 * The state of the runner on disk, from its environment and the marker its installer wrote. An environment whose base Python is
 * gone still has its files, but it cannot start: it needs a repair and is never "Ready".
 */
function detect(root) {
  if (!root) return { installed: false, status: "Missing" };
  const exe = venvPython(root);
  if (!fs.existsSync(exe) || !holdsTransformers(root)) {
    return { installed: false, status: "Missing" };
  }
  if (!require("./python-places.cjs").environmentStands(venvDir(root))) {
    return {
      installed: false,
      status: "Missing",
      note: "its Python is no longer there; Install builds the environment again",
    };
  }
  const marker = readMarker(root);
  return {
    installed: true,
    version: marker?.transformers || marker?.version || "installed",
    path: exe,
    status: "Ready",
    detail: marker?.torch ? `PyTorch ${marker.torch}${marker.cuda ? " (CUDA)" : ""}` : undefined,
  };
}

/** The environment the server runs in: caches inside the FRIDAY folder, offline. */
function serveEnv(root, base = process.env) {
  return {
    ...base,
    HF_HOME: cacheHome(root),
    HF_HUB_OFFLINE: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    TRANSFORMERS_OFFLINE: "1",
    PYTHONUNBUFFERED: "1",
    PYTHONIOENCODING: "utf-8",
  };
}

/** Arguments for `transformers serve`, bound to this PC only. */
function serveArgs({ port = PORT, timeoutS = MODEL_TIMEOUT_S } = {}) {
  return [
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--model-timeout",
    String(timeoutS),
  ];
}

/**
 * Starts the `transformers` command of the runner's own environment without its starter file: `transformers.exe` carries the
 * folder it was installed in, so after a move of the FRIDAY folder it cannot start, while the environment itself can. The
 * command is read from the package's own entry points, so it follows a release that moves the module.
 */
const LAUNCH = [
  "import sys",
  "from importlib.metadata import distribution",
  "run = next(e for e in distribution('transformers').entry_points if e.name == 'transformers')",
  "sys.argv[0] = 'transformers'",
  "sys.exit(run.load()())",
].join("\n");

/** The whole command that starts the server: `[exe, args]`. */
function serveCommand(root, options = {}) {
  return [venvPython(root), ["-c", LAUNCH, ...serveArgs(options)]];
}

/**
 * The Python run by the Install Manager for an environment of its own with PyTorch (this runner, and the voice designer
 * of electron/voice-designer.cjs): create the virtual environment, put PyTorch in it (from the CUDA wheel index of this
 * PC when one is named and holds a build, else the default wheel), then `packages`, run the lines of `after`, and write
 * the marker, which is therefore the proof that everything is there. An environment that starts is brought up to date
 * in place; any other one is built beside it and takes its place only when it
 * is complete. `cuda` in the marker is what a real tensor on the card said.
 * argv: <runner folder> <CUDA wheel index, or "">
 */
const quoted = (names) => names.map((name) => `'${name}'`).join(", ");
function envScript({ id, version, packages, torch = ["torch"], after = [] }) {
  return [
    "import json, os, shutil, subprocess, sys, venv",
    "d, index = sys.argv[1], sys.argv[2]",
    "live, fresh, old = (os.path.join(d, n) for n in ('.venv', '.venv.new', '.venv.old'))",
    "python_in = lambda env: os.path.join(env, *(('Scripts', 'python.exe') if os.name == 'nt' else ('bin', 'python')))",
    "starts = lambda env: os.path.exists(python_in(env)) and subprocess.call([python_in(env), '-c', 'import pip']) == 0",
    "os.makedirs(d, exist_ok=True)",
    "beside = not starts(live)",
    "env = fresh if beside else live",
    "if beside:",
    "    shutil.rmtree(fresh, ignore_errors=True)",
    "    venv.EnvBuilder(with_pip=True).create(fresh)",
    "py = python_in(env)",
    "pip = lambda *a: subprocess.check_call([py, '-m', 'pip', *a])",
    "pip('install', '--upgrade', 'pip')",
    "got_cuda = False",
    "if index:",
    `    try:\n        pip('install', '--upgrade', ${quoted(torch)}, '--index-url', index)\n        got_cuda = True\n    except subprocess.CalledProcessError:\n        print('CUDA build of PyTorch was not available; using the default build', flush=True)`,
    "if not got_cuda:",
    `    pip('install', '--upgrade', ${quoted(torch)})`,
    `pip('install', '--upgrade', ${quoted(packages)})`,
    "if got_cuda and subprocess.call([py, '-c', 'import torch; torch.ones(2).cuda().sum().item()']) != 0:",
    "    got_cuda = False",
    "    print('PyTorch is installed, but it could not use the graphics card; models run on the processor', flush=True)",
    "ver = lambda n: subprocess.check_output([py, '-c', f'import importlib.metadata as m; print(m.version(\"{n}\"))'], text=True).strip()",
    `facts = {'id': '${id}', '${version}': ver('${version}'), 'torch': ver('torch'), 'cuda': got_cuda}`,
    "if beside:",
    "    shutil.rmtree(old, ignore_errors=True)",
    "    if os.path.exists(live):",
    "        os.rename(live, old)",
    "    os.rename(fresh, live)",
    "    shutil.rmtree(old, ignore_errors=True)",
    ...after,
    "json.dump(facts, open(os.path.join(d, '.friday-install.json'), 'w'))",
    `print('${id} ready', flush=True)`,
  ].join("\n");
}
const INSTALL_SCRIPT = envScript({
  id: TOOL_ID,
  version: "transformers",
  packages: ["transformers[serving]", "huggingface_hub"],
});

/** `cudaIndex`: the PyTorch wheel index this PC's driver and card can use (electron/cuda-tags.cjs), "" without a card. */
function installArgs(root, cudaIndex = "") {
  return ["-c", INSTALL_SCRIPT, runnerDir(root), String(cudaIndex || "")];
}

// ---------------------------------------------------------------- HF cache
/** The repo id as a hub-cache folder name: owner/name -> models--owner--name. */
function cacheFolderFor(repoId) {
  return `models--${String(repoId).replace(/\//g, "--")}`;
}

function linkOrCopy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.rmSync(to, { force: true });
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
  }
}

function filesUnder(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

/**
 * Make a downloaded or imported model folder visible to `transformers serve`
 * under `repoId`, in Hugging Face's cache layout (refs/main + snapshots/<rev>).
 * Files are hard-linked, so it costs no extra disk. Returns the id the server
 * will list it under.
 */
function registerSnapshot(root, repoId, sourceDir) {
  if (!root) return { ok: false, error: "no FRIDAY folder is selected" };
  const id = String(repoId || "").trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(id)) {
    return { ok: false, error: `"${id}" is not an owner/name model id` };
  }
  if (!fs.existsSync(path.join(sourceDir, "config.json"))) {
    return { ok: false, error: "the folder has no config.json, so it is not a Transformers model" };
  }
  const files = filesUnder(sourceDir).filter(
    (rel) => !rel.startsWith(".cache") && !rel.endsWith(".part"),
  );
  const revision = crypto.createHash("sha1").update(files.sort().join("\n")).digest("hex");
  const model = path.join(hubDir(root), cacheFolderFor(id));
  const snapshot = path.join(model, "snapshots", revision);
  try {
    for (const rel of files) linkOrCopy(path.join(sourceDir, rel), path.join(snapshot, rel));
    fs.mkdirSync(path.join(model, "refs"), { recursive: true });
    fs.writeFileSync(path.join(model, "refs", "main"), revision);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  return { ok: true, id, revision, files: files.length };
}

/** Repo ids registered in the cache, newest layout only. */
function listRegistered(root) {
  try {
    return fs
      .readdirSync(hubDir(root))
      .filter((name) => name.startsWith("models--"))
      .map((name) => name.slice("models--".length).replace(/--/g, "/"));
  } catch {
    return [];
  }
}

/** Remove a registered model's cache entry (its source folder is not touched). */
function unregister(root, repoId) {
  try {
    fs.rmSync(path.join(hubDir(root), cacheFolderFor(repoId)), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** A stable `owner/name` for an imported folder that has no repo id of its own. */
const importedRepoId = (slug) => `friday/${String(slug).replace(/[^\w.-]+/g, "-")}`;

module.exports = {
  LAUNCH,
  TOOL_ID,
  PORT,
  ENDPOINT,
  MODEL_TIMEOUT_S,
  runnerDir,
  venvPython,
  cacheHome,
  hubDir,
  detect,
  serveEnv,
  serveArgs,
  serveCommand,
  installArgs,
  INSTALL_SCRIPT,
  envScript,
  cacheFolderFor,
  registerSnapshot,
  listRegistered,
  unregister,
  importedRepoId,
};

// FRIDAY · tools/developer/dev-runner · Dev Runner
//
// npm scripts, Python and pip, Docker status; tests, lint, typecheck, audits and code runs are off until you turn them on.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Dev Runner";
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

/**
 * A kernel-backed action has no body here: the desktop runs it through the kernel's tool.exec, after the gate
 * (and, above safe, with the owner's one-time token), so the kernel's argument policy and backups apply.
 */
const kernel = (tool) => () => ({
  ok: false,
  needsKernel: true,
  kernelTool: tool,
  error: "This action runs in the FRIDAY kernel. Use it from the FRIDAY desktop app.",
});

const ACTIONS = {
  npm_scripts: pass("npm-scripts"),
  paths: pass("paths-names"),
  python_resolve: pass("python-resolve"),
  pip_list: kernel("pip.list"),
  pip_show: kernel("pip.show"),
  pip_freeze: kernel("pip.freeze"),
  docker_status: kernel("docker.status"),
  pip_install: kernel("pip.install"),
  pip_uninstall: kernel("pip.uninstall"),
  npm_install: kernel("npm.install"),
  docker_pull: kernel("docker.pull"),
  run_tests: pass("run-tests"),
  lint: pass("run-lint"),
  typecheck: pass("run-typecheck"),
  dep_audit: pass("dep-audit"),
  dev_check: kernel("dev.check"),
  sandbox_run: pass("sandbox-run"),
  python: kernel("python.exec"),
  node_run: kernel("node.run"),
  npm_run: kernel("npm.run"),
  cpp_build: kernel("cpp.build"),
  cpp_run: kernel("cpp.run"),
  java_compile: kernel("java.compile"),
  java_run: kernel("java.run"),
  ci_run: kernel("ci.run"),
  docker_run: kernel("docker.run"),
};

/** The program the kernel's toolchain gate should run, found by the desktop (never named by the caller). */
async function program(...names) {
  try {
    const toolchain = require(path.join(ELECTRON, "toolchain.cjs"));
    for (const name of names) {
      const found = await toolchain.which(name);
      if (found) return found;
    }
  } catch {
    /* the kernel then answers that the program is not installed */
  }
  return "";
}

async function python(root) {
  try {
    const found = await require(path.join(ELECTRON, "python.cjs")).resolvePython(root || null);
    return (found && found.executable) || "";
  } catch {
    return "";
  }
}

const pick = (input, keys) =>
  Object.fromEntries(
    keys.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
  );

/** Kernel arguments: the validated params plus the program path; `dryRun` becomes the gate's `confirm`. */
const kernelArgs = {
  pip_list: async (input) => ({ python: await python(input.root) }),
  pip_freeze: async (input) => ({ python: await python(input.root) }),
  pip_show: async (input) => ({ ...pick(input, ["package"]), python: await python(input.root) }),
  pip_install: async (input) => ({
    ...pick(input, ["package"]),
    confirm: !input.dryRun,
    python: await python(input.root),
  }),
  pip_uninstall: async (input) => ({
    ...pick(input, ["package"]),
    python: await python(input.root),
  }),
  npm_install: async (input) => ({
    ...pick(input, ["package"]),
    confirm: !input.dryRun,
    npm: (await program("npm")) || "npm",
  }),
  npm_run: async (input) => ({ ...pick(input, ["script"]), npm: (await program("npm")) || "npm" }),
  node_run: async (input) => ({ ...pick(input, ["script"]), node: await program("node") }),
  cpp_build: async (input) => ({
    ...pick(input, ["source", "output"]),
    compiler: await program("g++", "gcc", "clang"),
  }),
  cpp_run: async (input) => ({
    ...pick(input, ["output"]),
    compiler: await program("g++", "gcc", "clang"),
  }),
  java_compile: async (input) => ({ ...pick(input, ["source"]), javac: await program("javac") }),
  java_run: async (input) => ({ ...pick(input, ["source"]), java: await program("java") }),
};

/** run({ action, ...params }) — one toolkit, many actions. */
async function run(input = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), kernelArgs };

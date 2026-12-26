// FRIDAY · test-before-enable for installed capabilities.
//
// A freshly imported skill / tool / agent / module / workflow / plugin is
// written to disk *disabled*. It only becomes enabled after it really ran:
//
//   1. smoke test  — the pack is really run in the sandbox by the runtime of its
//                    own kind (capability-kinds.cjs checkerOf: every action,
//                    hook, step or example it declares), never only loaded.
//   2. dependency  — if the run failed because something is missing (a Python
//      resolution    import, a binary, a node module) the missing name is
//                    matched against the real Install Manager catalog
//                    (electron/toolchain.cjs) and installed through the exact
//                    same winget/pip/npm/cargo jobs the Install Manager runs.
//                    Then the smoke test is retried.
//   3. guidance    — when the dependency is not in the catalog, or cannot be
//                    installed unattended, the owner gets a real step-by-step
//                    card instead of a silent failure, plus a retry.
//
// Nothing here duplicates an installer or a sandbox: every real action is
// delegated to tool-lifecycle.cjs, the runtimes and toolchain.cjs.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const capabilities = require("./capabilities.cjs");
const kinds = require("./capability-kinds.cjs");
const { removeTree } = require("./archive-safe.cjs");
const toolchain = require("./toolchain.cjs");
const toolLifecycle = require("./tool-lifecycle.cjs");

/* ------------------------------------------------------------ dependencies */

// Real failure signatures from the three runtimes a pack can be written in.
const MISSING_PATTERNS = [
  /ModuleNotFoundError: No module named ['"]([\w.\-]+)['"]/i,
  /ImportError: No module named ['"]?([\w.\-]+)['"]?/i,
  /Cannot find module ['"]([^'"]+)['"]/i,
  /ERR_MODULE_NOT_FOUND[^\n]*['"]([^'"]+)['"]/i,
  /spawn ([\w.\-]+) ENOENT/i,
  /['"]?([\w.\-]+)['"]? is not recognized as an internal or external command/i,
  /([\w.\-]+): command not found/i,
  /command not found: ([\w.\-]+)/i,
];

/** The first genuinely missing dependency named by a failed run, if any. */
function missingFromOutput(output) {
  const text = String(output || "");
  for (const pattern of MISSING_PATTERNS) {
    const hit = pattern.exec(text);
    if (hit && hit[1]) {
      // A relative path is the pack's own broken file, not a dependency.
      const name = hit[1].trim();
      if (name.startsWith(".") || name.startsWith("/") || /^[a-z]:\\/i.test(name)) return null;
      return name.split("/")[0].replace(/^node:/, "");
    }
  }
  return null;
}

const lower = (value) => String(value || "").toLowerCase();

/** The distributions that hold the one `onnxruntime` module: whichever is installed is the row a dependency means. */
const ONNX_RUNTIME_DISTS = ["onnxruntime", "onnxruntime-gpu", "onnxruntime-directml"];

/**
 * The CPU ONNX Runtime row resolved by name ("onnxruntime") becomes the row of the GPU or DirectML build that is installed (`installed`: the
 * venv's pip freeze, name -> version), so a capability that needs onnxruntime never installs the CPU wheel over a GPU or
 * DirectML build. Of the two onnxruntime-gpu rows the CUDA 12 feed build is meant when its CUDA 12 runtime wheel is
 * installed (the same reading as the row's own detection). Any other row comes back as it is.
 */
function preferInstalledVariant(tool, installed) {
  if (!tool || !installed || typeof installed.get !== "function") return tool;
  // Only the plain CPU row is redirected: a dependency that names a GPU or DirectML build means that build.
  if (lower(tool.pipDist) !== ONNX_RUNTIME_DISTS[0]) return tool;
  const holder = toolchain.onnxRuntimeHolder ? toolchain.onnxRuntimeHolder(installed) : null;
  if (!holder?.build || lower(holder.dist) === lower(tool.pipDist)) return tool;
  const rows = toolchain.TOOLS.filter((row) => lower(row.pipDist) === lower(holder.dist));
  const cu12 = Boolean(installed.get("nvidia-cuda-runtime-cu12"));
  return rows.find((row) => (row.pipBundle === "ort-gpu-cu12") === cu12) || rows[0] || tool;
}

/**
 * Match a dependency name against the real Install Manager catalog.
 * Matching mirrors how the catalog itself describes a component: its row id,
 * its command, its pip distribution / import name, or its npm package.
 * `installed` (the venv's pip freeze) picks the ONNX Runtime build that is installed (preferInstalledVariant).
 */
function resolveDependency(name, { installed } = {}) {
  const wanted = lower(name);
  if (!wanted) return null;
  const direct = toolchain.toolById ? toolchain.toolById(String(name)) : null;
  if (direct) return preferInstalledVariant(direct, installed);
  for (const tool of toolchain.TOOLS) {
    if (
      lower(tool.id) === wanted ||
      lower(tool.cmd) === wanted ||
      lower(tool.pip) === wanted ||
      lower(tool.pipImport) === wanted ||
      lower(tool.npm) === wanted ||
      lower(tool.cargo) === wanted
    ) {
      return preferInstalledVariant(tool, installed);
    }
  }
  // "python3.12", "node18" and similar version suffixes still mean the runtime.
  for (const tool of toolchain.TOOLS) {
    if (
      tool.cmd &&
      wanted.startsWith(lower(tool.cmd)) &&
      /^[\d.]+$/.test(wanted.slice(String(tool.cmd).length))
    )
      return tool;
  }
  return null;
}

/** Can this catalog row be installed without the owner clicking through a GUI? */
function isAutomatable(tool) {
  if (!tool) return false;
  if (tool.manual && !tool.winget && !tool.pip && !tool.npm && !tool.cargo && !tool.installerUrl)
    return false;
  return Boolean(
    tool.winget || tool.pip || tool.npm || tool.cargo || tool.installerUrl || tool.optionalFeature,
  );
}

/**
 * Honest, specific manual guidance — the same step-card shape the rest of the
 * app renders (title + numbered steps + a link), never a vague failure.
 */
function manualGuide(name, tool, reason) {
  const label = tool?.id || String(name);
  const steps = [];
  if (tool) {
    steps.push(`Open the download page for ${label} and install it for this Windows account.`);
    if (tool.optionalFeature)
      steps.push(
        `${label} is a Windows optional feature — enable it in "Turn Windows features on or off", then restart Windows.`,
      );
    if (tool.manual) steps.push(String(tool.manual));
    steps.push(`Reopen a new terminal so the new PATH entry is picked up.`);
  } else {
    steps.push(
      `"${name}" is not in FRIDAY's Install Manager catalog, so it cannot be installed automatically.`,
    );
    steps.push(
      `Find the official installer or package for "${name}" and install it manually (an account, licence key or GUI installer may be required).`,
    );
    steps.push(
      `If it is a Python package run "pip install ${name}"; if it is a Node package run "npm install -g ${name}".`,
    );
  }
  steps.push(`Come back here and press Retry — FRIDAY will run the same real test again.`);
  return {
    kind: "step_card",
    title: `Install ${label} manually`,
    reason:
      reason ||
      (tool
        ? `${label} has no unattended installer on this machine.`
        : `${name} is not in the Install Manager catalog.`),
    dependency: String(name),
    catalogId: tool?.id || null,
    url: tool?.url || null,
    steps,
    retryable: true,
  };
}

/* -------------------------------------------------------------- smoke test */

/** The actions of a schema-2 tool manifest the sandbox can run (not kernel-backed). */
function runnableToolActions(manifest) {
  const actions =
    manifest &&
    manifest.actions &&
    typeof manifest.actions === "object" &&
    !Array.isArray(manifest.actions)
      ? manifest.actions
      : null;
  if (!actions) return null;
  return Object.entries(actions)
    .filter(([, action]) => action && typeof action === "object" && !action.kernelTool)
    .map(([name, action]) => ({
      name,
      example:
        action.example && typeof action.example === "object" && !Array.isArray(action.example)
          ? action.example
          : {},
    }));
}

/**
 * The check of a tool: the same copy of the whole pack, the same sandbox and the same call as a real run (tool-lifecycle.cjs
 * runPack), so what passes here also works later. A schema-2 pack answers every action's own example; an answer of
 * `{ok:false}` fails unless it is an honest one about this machine (`needsInstall`, `unsupported`, `offline`). `sha256`
 * names the exact files that were tested; the owner's record pins it on a pass.
 */
async function toolSmokeTest({ root, dir, id }) {
  const pack = toolLifecycle.loadPack(dir);
  if (!pack.ok) return { ok: false, mode: "manifest", output: pack.error, value: null };
  const { manifest, sha256 } = pack;
  if (pack.draft)
    return { ok: false, mode: "draft", status: "draft", output: toolLifecycle.NO_CODE, sha256 };
  if (!pack.entry)
    return {
      ok: false,
      mode: "manifest",
      output: `entry file "${manifest.entry || "index.cjs"}" is missing on disk`,
      sha256,
    };
  const actions = runnableToolActions(manifest);
  const declared = manifest.selfTest || manifest.self_test || null;
  const shared = toolLifecycle.runContext(manifest, root, id || "");
  const mode = actions?.length ? "actions" : declared ? "self-test" : "load";
  const selfTest = { export: declared?.export || "selfTest", input: declared?.input ?? {} };
  const result = await toolLifecycle.runPack({
    root,
    pack,
    mode,
    selfTest,
    calls: actions?.length
      ? actions.map(({ name, example }) => ({
          name,
          input: { ...example, action: name },
          ctx: { action: name, ...shared },
        }))
      : [{ name: "run", input: selfTest.input, ctx: { action: "run", ...shared } }],
    timeoutMs: 45000,
  });
  return {
    ok: Boolean(result.ok && result.result?.ok),
    mode,
    output: result.output || "",
    value: result.result?.value ?? null,
    sha256,
  };
}

/**
 * The check of any other kind: the runtime's own `checkPack` over the loaded pack, with the same sandbox a run uses. What
 * it found stands in `checks`, one line for each action, hook, step or example; `sha256` names the exact files.
 */
async function kindSmokeTest({ root, dir, tree, id, roots, catalog }) {
  const pack = toolLifecycle.loadPack(dir, tree, id || "");
  if (!pack.ok) return { ok: false, mode: "manifest", output: pack.error, value: null };
  const { sha256 } = pack;
  if (pack.draft)
    return {
      ok: false,
      mode: "draft",
      status: "draft",
      output: kinds.KINDS[tree].noCode,
      value: null,
      sha256,
    };
  const check = kinds.checkerOf(tree);
  if (!check)
    return {
      ok: false,
      mode: "check",
      output: `FRIDAY cannot test ${tree} here.`,
      value: null,
      sha256,
    };
  const where = roots || { appRoot: null, workspaceRoot: root };
  const done = await check(pack, {
    root,
    id: pack.id,
    roots: where,
    catalog: catalog || capabilities.list(where).items,
    runPack: toolLifecycle.runPack,
    timeoutMs: 45_000,
  });
  const checks = Array.isArray(done?.checks) ? done.checks : [];
  const failed = checks.filter((row) => row && row.ok !== true);
  return {
    ok: done?.ok === true,
    mode: done?.mode || "check",
    ...(done?.status ? { status: done.status } : {}),
    ...(done?.spec ? { spec: done.spec } : {}),
    output: [
      done?.output,
      ...(done?.ok === true
        ? []
        : [done?.error || failed.map((row) => `${row.name}: ${row.detail}`).join("\n")]),
    ]
      .filter(Boolean)
      .join("\n"),
    value: done?.value ?? null,
    checks,
    ...(Array.isArray(done?.tools) ? { tools: done.tools } : {}),
    ...(Array.isArray(done?.commands) ? { commands: done.commands } : {}),
    ...(done?.risk ? { risk: done.risk } : {}),
    sha256,
  };
}

/**
 * Run one installed capability of any kind for real.
 * @returns {Promise<{ok:boolean, output:string, mode:string, value:any}>}
 */
async function smokeTest({ root, dir, tree, id, roots, catalog }) {
  if (!root) return { ok: false, mode: "sandbox", output: "No FRIDAY workspace is selected." };
  if (!dir || !fs.existsSync(dir))
    return { ok: false, mode: "sandbox", output: "The installed capability folder is missing." };
  try {
    if (tree === "tools") return await toolSmokeTest({ root, dir, id });
    if (kinds.KINDS[tree]) return await kindSmokeTest({ root, dir, tree, id, roots, catalog });
  } catch (error) {
    return {
      ok: false,
      mode: "check",
      output: `The test itself failed: ${String(error?.message || error)}`,
      value: null,
    };
  }
  // A model row has nothing to run: that its manifest reads is all there is to check.
  return kinds.manifestIn(dir, tree).manifest
    ? { ok: true, mode: "manifest", output: "manifest read", value: null }
    : { ok: false, mode: "manifest", output: "no readable manifest" };
}

/**
 * Tests a draft of any kind without installing it: it is written to a throwaway workspace the way an install writes it,
 * checked there, and deleted. No real id, switch or record is touched. `{ ok, checks, output, derivedRisk, draft?, ms }`.
 */
async function verifyCandidate({ root, roots }, { tree, pack }) {
  const started = Date.now();
  const base = path.join(
    root,
    "temporary",
    "processing",
    `check-${crypto.randomBytes(6).toString("hex")}`,
  );
  try {
    const written = capabilities.installPack({ appRoot: null, workspaceRoot: base }, pack, tree);
    if (!written.ok)
      return { ok: false, error: written.error, checks: [], ms: Date.now() - started };
    const test = await smokeTest({ root, dir: written.path, tree, id: written.id, roots });
    const loaded = toolLifecycle.loadPack(written.path, tree, written.id);
    return {
      ok: test.ok,
      checks: test.checks || [],
      output: test.output,
      value: test.value ?? null,
      ...(test.ok ? {} : { error: String(test.output || "").slice(-1200) }),
      ...(written.draft ? { draft: true } : {}),
      ...(written.skippedFiles ? { skippedFiles: written.skippedFiles } : {}),
      derivedRisk: loaded.ok ? loaded.derived : "exec",
      // An agent as it was read, so its own examples can run on it (self/agent-evals.ts).
      ...(test.spec ? { spec: test.spec } : {}),
      ms: Date.now() - started,
    };
  } finally {
    removeTree(base);
    capabilities.invalidate();
  }
}

/* ------------------------------------------------------------ orchestration */

/** The venv's pip freeze for preferInstalledVariant, or null when it cannot be read. */
async function installedFreeze() {
  try {
    return toolchain.loadPipFreeze ? await toolchain.loadPipFreeze(false) : null;
  } catch {
    return null;
  }
}

/** Install one dependency through the Install Manager's own job runner. */
async function installDependency(root, name, emit) {
  const tool = resolveDependency(name, { installed: await installedFreeze() });
  if (!tool) return { ok: false, guide: manualGuide(name, null) };
  if (!isAutomatable(tool)) return { ok: false, tool: tool.id, guide: manualGuide(name, tool) };

  emit({ phase: "Installing dependency", dependency: name, catalogId: tool.id });
  const job = await toolchain.runJob({ id: tool.id, action: "install", root }, (event) =>
    emit({ phase: "Installing dependency", dependency: name, catalogId: tool.id, ...event }),
  );
  if (job?.ok) return { ok: true, tool: tool.id };
  return {
    ok: false,
    tool: tool.id,
    guide: manualGuide(name, tool, `The automatic install of ${tool.id} did not finish.`),
  };
}

/** Declared runtime requirements, checked through the real Install Manager. */
function declaredDependencies(dir, tree) {
  const { manifest } = kinds.manifestIn(dir, tree);
  const raw = [
    ...(Array.isArray(manifest?.requiresTools) ? manifest.requiresTools : []),
    ...(Array.isArray(manifest?.dependencies) ? manifest.dependencies : []),
    ...(Array.isArray(manifest?.runtimes) ? manifest.runtimes : []),
  ];
  return [...new Set(raw.map(String).filter(Boolean))];
}

/**
 * Full test-before-enable pass for one installed capability.
 *
 * @returns {Promise<{ok:boolean, status:string, error?:string, guide?:object,
 *                    installed?:string[], attempts:object[]}>}
 */
async function verifyCapability({ root, roots }, { id, tree, dir }, options = {}) {
  const emit = typeof options.emit === "function" ? options.emit : () => {};
  // Something with no code yet has nothing to test, and nothing is installed for it.
  const draft = kinds.KINDS[tree] && dir ? toolLifecycle.loadPack(dir, tree, id) : null;
  const allowInstall = options.allowInstall !== false && !draft?.draft;
  const attempts = [];
  const installed = [];
  const tried = new Set();

  // Declared requirements first — a pack that says it needs ffmpeg should not
  // have to crash before FRIDAY installs ffmpeg.
  if (allowInstall) {
    const declared = declaredDependencies(dir, tree);
    const freeze = declared.length ? await installedFreeze() : null;
    for (const dependency of declared) {
      const tool = resolveDependency(dependency, { installed: freeze });
      if (!tool) {
        emit({ phase: "Manual step", dependency });
        return {
          ok: false,
          id,
          status: "needs-manual-step",
          error: `"${dependency}" is required but is not in the Install Manager catalog.`,
          guide: manualGuide(dependency, null),
          attempts,
          installed,
        };
      }
      tried.add(lower(dependency));
      const verify = await toolchain.runJob({ id: tool.id, action: "verify", root }, () => {});
      if (verify?.ok) continue;
      const result = await installDependency(root, dependency, emit);
      if (!result.ok)
        return {
          ok: false,
          id,
          status: "needs-manual-step",
          error: `${dependency} could not be installed automatically.`,
          guide: result.guide,
          attempts,
          installed,
        };
      installed.push(result.tool);
    }
  }

  for (let round = 0; round < 3; round += 1) {
    emit({ phase: round === 0 ? "Testing" : "Retesting", id });
    const test = await smokeTest({ root, dir, tree, id, roots });
    const tested = {};
    for (const key of ["sha256", "checks", "tools", "commands", "risk"])
      if (test[key]) tested[key] = test[key];
    attempts.push({ ok: test.ok, mode: test.mode, output: String(test.output || "").slice(-2000) });
    if (test.ok)
      return {
        ok: true,
        id,
        status: "verified",
        mode: test.mode,
        value: test.value ?? null,
        ...tested,
        installed,
        attempts,
      };

    const missing = missingFromOutput(test.output);
    if (!missing || !allowInstall || tried.has(lower(missing))) {
      return {
        ok: false,
        id,
        ...tested,
        status: test.status || (missing ? "needs-manual-step" : "failed"),
        error: String(test.output || "").slice(-1200) || "the capability failed its smoke test",
        ...(missing ? { guide: manualGuide(missing, resolveDependency(missing)) } : {}),
        attempts,
        installed,
      };
    }
    tried.add(lower(missing));
    const result = await installDependency(root, missing, emit);
    if (!result.ok)
      return {
        ok: false,
        id,
        status: "needs-manual-step",
        error: `${missing} is required by this capability and could not be installed automatically.`,
        guide: result.guide,
        attempts,
        installed,
      };
    installed.push(result.tool);
  }

  return {
    ok: false,
    id,
    status: "failed",
    error: "the capability still failed after its dependencies were installed",
    attempts,
    installed,
  };
}

module.exports = {
  runnableToolActions,
  missingFromOutput,
  resolveDependency,
  preferInstalledVariant,
  isAutomatable,
  manualGuide,
  smokeTest,
  verifyCandidate,
  declaredDependencies,
  installDependency,
  verifyCapability,
};

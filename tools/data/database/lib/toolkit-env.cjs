// FRIDAY · tools/data/database · lib/toolkit-env
//
// The one bridge the data and developer toolkits of this group (database, charts, regex lab, generators, HTTP
// client, GitHub) use to reach FRIDAY's shared toolkit runtime (electron/toolkit-runtime.cjs): folder rules,
// output paths, the binary, Python and network runners. It adds no behaviour of its own: it finds the runtime
// (injected for tests as ctx.runtime or ctx.deps.runtime), gives it the folder lists, and reads its answers in one
// shape, so a refusal (a path outside the granted folders, a missing binary) always comes back as { ok:false }.

const fs = require("node:fs");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

function loadRuntime() {
  const places = [path.join(ELECTRON, "toolkit-runtime.cjs")];
  if (process.resourcesPath)
    places.push(path.join(process.resourcesPath, "app.asar", "electron", "toolkit-runtime.cjs"));
  for (const file of places) {
    try {
      return require(file);
    } catch {
      /* try the next place */
    }
  }
  return null;
}

/** An error the toolkit turns into { ok:false, error } (and any extra fields, e.g. needsInstall). */
class Refusal extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.extra = extra;
  }
}

/** A runtime answer that names a path: a string, { path }, or a refusal. */
function pathOf(answer) {
  if (typeof answer === "string" && answer) return answer;
  if (answer && typeof answer === "object") {
    if (answer.ok === false)
      throw new Refusal(String(answer.error || "That path is not allowed."), answer);
    const value = answer.path || answer.abs || answer.file;
    if (typeof value === "string" && value) return value;
  }
  throw new Refusal("That path is not allowed.");
}

/**
 * The toolkit environment for one run. `input.root` is the workspace the gate set (never the caller's); the folder
 * lists come from main (ctx.folders or ctx.services.folders), else the workspace alone.
 */
function createEnv(input = {}, ctx = {}) {
  const rt = ctx.runtime || (ctx.deps && ctx.deps.runtime) || loadRuntime();
  const services = ctx.services || (ctx.deps && ctx.deps.services) || {};
  const workspace = String(input.root || (ctx.folders && ctx.folders.workspace) || "");
  const folders = ctx.folders ||
    services.folders || { workspace, read: [], write: [], readOnly: [] };
  const rctx = { ...ctx, services, folders, root: workspace };
  const need = () => {
    if (!rt)
      throw new Refusal("FRIDAY's toolkit runtime is missing. Update FRIDAY, then try again.");
    return rt;
  };
  return {
    rt,
    services,
    workspace,
    probe: Boolean(input.probe),
    readPath: async (p) => {
      if (!String(p || "").trim()) throw new Refusal("A path is required.");
      return pathOf(await need().resolveRead(rctx, String(p)));
    },
    writePath: async (p) => {
      if (!String(p || "").trim()) throw new Refusal("A path is required.");
      return pathOf(await need().resolveWrite(rctx, String(p)));
    },
    /**
     * Where an output goes: `options.out` when given, else beside `near` as "<name>-<suffix>.<ext>" (runtime
     * outputPath: inside the workspace or a writable granted folder, an existing file refused unless overwrite).
     */
    outputPath: async (near, options = {}) =>
      pathOf(await need().outputPath(rctx, String(near || ""), options)),
    /**
     * A new file to write: `out` when given, else `fallbackName` in the workspace. An existing file is never
     * replaced silently: it is refused unless `overwrite` is true.
     */
    newFile: async (out, fallbackName, overwrite = false) => {
      const target = pathOf(await need().resolveWrite(rctx, String(out || fallbackName)));
      if (!overwrite && fs.existsSync(target))
        throw new Refusal(`${target} already exists. Choose another name, or allow overwrite.`);
      return target;
    },
    /** null when the binary is there; otherwise the Install-Manager answer to return as is. */
    missing: async (bin, catalogId) => {
      const answer = await need().need(bin, catalogId);
      return answer && answer.ok === false ? answer : null;
    },
    which: async (bin) => {
      const answer = await need().which(bin);
      return Boolean(answer && answer.present);
    },
    runBin: async (bin, args, options = {}) => {
      const answer = (await need().runBin(bin, args, options)) || {};
      return {
        ...answer,
        ok: answer.ok !== false && (answer.code == null || answer.code === 0),
        code: answer.code ?? (answer.ok === false ? 1 : 0),
        stdout: String(answer.stdout ?? answer.output ?? ""),
        stderr: String(answer.stderr ?? ""),
      };
    },
    runPython: async (script, payload, options = {}) =>
      (await need().runPython(script, payload, options)) || { ok: false, error: "No answer." },
    runtimeCtx: rctx,
  };
}

/** Write a file atomically: a temporary sibling, then a rename over the target. */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.part`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return file;
}

/** One action body → its answer; a Refusal (or any error) becomes { ok:false, error, ...extra }. */
async function guarded(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Refusal)
      return { ...(error.extra || {}), ok: false, error: error.message };
    return { ok: false, error: String((error && error.message) || error) };
  }
}

module.exports = { createEnv, guarded, writeAtomic, Refusal, pathOf };

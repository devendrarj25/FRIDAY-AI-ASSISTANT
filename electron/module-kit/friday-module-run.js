// Runs one action of a JavaScript module: the entry FRIDAY puts beside a copy of the module (electron/module-runner.cjs).
// The module gets `tools` and its checked parameters. Node itself holds the run: a safe action can neither write outside
// its own run folder nor start a program, and one without the network permission cannot connect.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");

const SKIP = new Set([".git", "node_modules", "__pycache__", ".venv", "dist", ".friday"]);
const SENSITIVE =
  /(?:^|\/)(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|voice-enrollment)(?:\/|$)|(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]*\.pem)$/i;
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const newKey = () => crypto.randomBytes(6).toString("hex");

function recordsOf(job) {
  const rows = new Map(
    Object.entries(job.data).map(([name, list]) => [name, list.map((row) => ({ ...row }))]),
  );
  const changes = [];
  const at = (collection) => {
    const declared = Object.hasOwn(job.collections, collection)
      ? job.collections[collection]
      : null;
    if (!declared) throw new Error(`this module declares no collection "${collection}"`);
    if (!rows.has(collection)) rows.set(collection, []);
    return { list: rows.get(collection), key: declared.key };
  };
  const put = (collection, record) => {
    const { list, key } = at(collection);
    const row = { ...record };
    if (!row[key]) row[key] = newKey();
    const old = list.find((one) => String(one[key]) === String(row[key]));
    if (old) Object.assign(old, row);
    else list.push(row);
    changes.push({ op: "put", collection, key: row[key], record: row });
    return { ...(old || row) };
  };
  return {
    changes,
    data: {
      list: (collection) => at(collection).list.map((row) => ({ ...row })),
      get: (collection, wanted) => {
        const { list, key } = at(collection);
        const found = list.find((row) => String(row[key]) === String(wanted));
        return found ? { ...found } : null;
      },
      add: put,
      put,
      remove: (collection, wanted) => {
        const { list, key } = at(collection);
        const index = list.findIndex((row) => String(row[key]) === String(wanted));
        if (index < 0) return false;
        list.splice(index, 1);
        changes.push({ op: "remove", collection, key: String(wanted) });
        return true;
      },
      clear: (collection) => {
        at(collection).list.length = 0;
        changes.push({ op: "clear", collection });
      },
    },
  };
}

function toolsOf(job, seen) {
  const records = recordsOf(job);
  const real = (target) => {
    let here = path.resolve(target);
    const tail = [];
    while (!fs.existsSync(here) && path.dirname(here) !== here) {
      tail.unshift(path.basename(here));
      here = path.dirname(here);
    }
    const found = path.join(fs.realpathSync(here), ...tail);
    return process.platform === "win32" ? found.toLowerCase() : found;
  };
  const inside = (target, root) => {
    const rel = path.relative(root, target);
    return !rel || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..");
  };
  const checked = (value, writes) => {
    const wanted = path.resolve(job.workspace, String(value ?? "."));
    const target = real(wanted);
    const { policy } = job;
    if (
      policy.refuse.some((root) => inside(target, real(root))) ||
      (!policy.trusted && SENSITIVE.test(target.replace(/\\/g, "/")))
    )
      throw new Error("That file holds credentials, so FRIDAY does not open it.");
    const roots = writes ? policy.write : [...policy.write, ...policy.read];
    if (
      !roots.some((root) => inside(target, real(root))) ||
      (writes && policy.keep.some((root) => inside(target, real(root))))
    )
      throw new Error(
        writes
          ? "This action may not change files there."
          : "That is outside the folders this module may read.",
      );
    return wanted;
  };
  const readText = (value, limit = 2_000_000) => {
    const raw = fs.readFileSync(checked(value, false)).subarray(0, limit);
    if (raw[0] === 0xff && raw[1] === 0xfe) return raw.subarray(2).toString("utf16le");
    return raw.toString("utf8").replace(/^\uFEFF/, "");
  };
  const writeText = (value, content) => {
    const target = checked(value, true);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const part = `${target}.friday-part`;
    try {
      fs.writeFileSync(part, String(content), "utf8");
      fs.renameSync(part, target);
    } catch (error) {
      fs.rmSync(part, { force: true });
      throw error;
    }
    return target;
  };
  /** Every file below a folder: broken links and folders that cannot be opened are counted, never a crash. */
  function* walk(folder, { limit = 200_000, skip = SKIP } = {}) {
    seen.walked = true;
    const waiting = [checked(folder, false)];
    while (waiting.length) {
      const dir = waiting.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        seen.skipped += 1;
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) waiting.push(file);
          continue;
        }
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat || !stat.isFile()) {
          if (!stat) seen.skipped += 1;
          continue;
        }
        if (seen.scanned >= limit) {
          seen.truncated = true;
          return;
        }
        seen.scanned += 1;
        yield { path: file, name: entry.name, size: stat.size, modifiedMs: stat.mtimeMs };
      }
    }
  }
  return {
    records,
    tools: {
      action: job.action,
      checking: job.checking,
      workspace: job.workspace,
      data: records.data,
      path: (value) => checked(value, false),
      readText,
      writeText,
      list: (value) => fs.readdirSync(checked(value, false)).sort(),
      walk,
      execute: async (name, payload = {}) => {
        try {
          if (name === "fs.read" && job.permissions.some((one) => /^fs\./.test(one))) {
            const target = checked(payload.path, false);
            return fs.statSync(target).isDirectory()
              ? { ok: true, path: target, entries: fs.readdirSync(target).sort() }
              : { ok: true, path: target, content: readText(target) };
          }
          if (name === "fs.write" && job.permissions.includes("fs.write"))
            return { ok: true, path: writeText(payload.path, payload.content ?? "") };
          return { ok: false, error: `${name} is not in this module's permissions` };
        } catch (error) {
          return { ok: false, error: reasonOf(error) };
        }
      },
    },
  };
}

function reasonOf(error) {
  if (error?.code === "ENOENT")
    return `${path.basename(String(error.path || "")) || "That file"} is not there.`;
  if (error?.code === "ERR_ACCESS_DENIED")
    return error.permission === "ChildProcess" || error.permission === "WorkerThreads"
      ? "This action may not start a program."
      : "This action may not change files there.";
  return String(error?.message || error);
}

let loaded = null;
async function load(job) {
  const file = path.join(__dirname, ...job.entry.split("/"));
  const mod = file.endsWith(".cjs") ? require(file) : await import(pathToFileURL(file).href);
  const pick = (name) =>
    [mod?.[name], mod?.default?.[name]].find((one) => typeof one === "function") ?? null;
  const register = pick("register");
  if (register) await register(job.manifest);
  return { pick, bare: [mod, mod?.default].find((one) => typeof one === "function") ?? null };
}

async function run(job) {
  if (job.op === "batch") {
    const value = [];
    for (const one of job.jobs) value.push(await run(one));
    return { ok: true, value };
  }
  const seen = { scanned: 0, skipped: 0, truncated: false, walked: false };
  try {
    const { tools, records } = toolsOf(job, seen);
    loaded ??= await load(job);
    if (job.op === "probe") {
      const functions = job.names.filter((name) => loaded.pick(name));
      if (loaded.bare && !functions.includes("run")) functions.push("run");
      return { ok: true, value: { functions } };
    }
    let value;
    if (job.op === "self-test") {
      const test = loaded.pick(job.selfTest.export) || loaded.pick("selfTest");
      if (!test)
        return {
          ok: false,
          error: `the module declares the self-test ${job.selfTest.export} but does not define it`,
        };
      value = await test(job.selfTest.input);
    } else {
      const own = loaded.pick(job.function);
      const fn = own || loaded.pick("run") || loaded.bare;
      if (!fn)
        return { ok: false, error: `the module exports neither ${job.function}() nor run()` };
      value = await fn(tools, {
        ...job.args,
        ...job.preset,
        ...(own ? {} : { action: job.action }),
      });
    }
    const answer = { ok: true, value: value ?? null, changes: records.changes };
    if (seen.walked && isPlain(value))
      answer.value = {
        scanned: seen.scanned,
        skipped: seen.skipped,
        truncated: seen.truncated,
        ...value,
      };
    if (isPlain(value) && value.ok === false) {
      answer.ok = false;
      answer.error = String(value.error || "the module said it failed");
      for (const fact of ["needsInstall", "unsupported", "offline"])
        if (value[fact]) answer[fact] = value[fact];
    }
    return answer;
  } catch (error) {
    return { ok: false, error: reasonOf(error) };
  }
}

module.exports = { run };

// FRIDAY · tools/system/packages · Apps & Packages
//
// winget for FRIDAY: search, details, what is installed, what has updates, WinGet's health, an export of the
// installed list, and a Scoop/Chocolatey search when those are already here. Installing, upgrading and
// uninstalling are exec and off. A tool that belongs to the Install Manager is handed to its queue (the
// owner's consent there); any other id runs `winget ... --exact --silent` after the gate's ask. There is no
// "upgrade everything". winget runs through the shared toolkit runtime with arguments as an array.

const TITLE = "Apps & Packages";
const fs = require("node:fs");
const path = require("node:path");
const w = require("./lib/parse-winget.cjs");

const ROOT = path.join(__dirname, "..", "..", "..");
const ELECTRON = path.join(ROOT, "electron");
const AGREE = ["--accept-source-agreements", "--disable-interactivity"];
/**
 * A read (search, show, installed, upgrades) answers within this time. winget can sit for minutes on a source update
 * or a store lookup (seen on a hosted Windows runner, where `winget list` never answered); a read is a question, so it
 * stops and says so instead of holding the chat.
 */
const READ_TIMEOUT_MS = 45_000;

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;

/** The Install Manager catalog (config/agent-toolkit.json), read once per call. */
function catalog(ctx) {
  if (ctx && ctx.deps && ctx.deps.catalog) return ctx.deps.catalog;
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "config", "agent-toolkit.json"), "utf8"));
  } catch {
    return { prefetch: [], onDemand: [] };
  }
}

/** winget's text, whatever its exit code (winget exits non-zero for "no package found"). */
async function winget(ctx, args, timeoutMs = READ_TIMEOUT_MS) {
  const rt = runtime(ctx);
  const found = await rt.which("winget");
  if (!found || found.present === false)
    return {
      ok: false,
      missing: true,
      error:
        "WinGet (App Installer) is not on this PC. Install App Installer from the Microsoft Store, then try again.",
    };
  const res = await rt.runBin("winget", args, { timeoutMs });
  const text = String((res && (res.stdout ?? res.output)) || "");
  if (res && res.timedOut)
    return {
      ok: false,
      timedOut: true,
      text,
      error: `winget did not answer within ${Math.round(timeoutMs / 1000)} s (it may be updating its sources). Try again in a minute.`,
    };
  return { ok: Boolean(res && res.ok), text, error: res && res.error ? String(res.error) : null };
}

async function ps(ctx, params, timeoutMs = 60000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "alt.ps1"), params, {
    timeoutMs,
  });
  if (res && res.json && typeof res.json === "object") return res.json;
  // The runtime answers with the helper's own JSON object ({ ok, ... }).
  if (res && typeof res === "object" && typeof res.ok === "boolean" && !("stdout" in res))
    return res;
  const text = String((res && (res.stdout ?? res.output)) || "").trim();
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    /* not JSON: report what PowerShell said */
  }
  return {
    ok: false,
    error: String((res && res.error) || text || "PowerShell gave no answer.").slice(0, 400),
  };
}

const isLocal = (id) => w.LOCAL_ID.test(String(id || ""));
/** null for an id winget takes. `local` also lets in the ARP and MSIX ids of apps winget did not install. */
const checkId = (id, { local = false } = {}) => {
  if (w.PACKAGE_ID.test(String(id || "")) || (local && isLocal(id))) return null;
  if (isLocal(id))
    return {
      ok: false,
      error:
        "That app did not come from WinGet, so WinGet cannot install or update it. It can be shown and uninstalled.",
    };
  if (/\u2026$/.test(String(id || "")))
    return {
      ok: false,
      error: "That id is cut off. Search installed with the app's name to see all of it.",
    };
  return {
    ok: false,
    error:
      "A package id looks like Publisher.Name (letters, digits . + _ -), or the ARP or MSIX id that installed lists.",
  };
};

/** A table answer: rows, or an honest empty list when winget says nothing matched. */
function tableAnswer(out, extra = {}) {
  if (out.missing) return out;
  if (out.timedOut) return { ok: false, timedOut: true, error: out.error };
  const rows = w.parseTable(out.text);
  if (!rows.length && !out.ok && !w.NOTHING.test(out.text))
    return { ok: false, error: (out.error || out.text || "winget failed.").trim().slice(-400) };
  return {
    ok: true,
    count: rows.length,
    packages: rows.slice(0, 200),
    ...(rows.length > 200
      ? {
          truncated: true,
          note: "Only the first 200 are listed. Give a word of the name to narrow it.",
        }
      : {}),
    ...extra,
  };
}

/** install, upgrade, uninstall: the Install Manager's own tools go to its queue; others run winget. */
const change = (verb) => async (input, ctx) => {
  const bad = checkId(input.id, { local: verb === "uninstall" });
  if (bad) return bad;
  if (platformOf(ctx) !== "win32") return { ok: false, unsupported: true, error: "Windows only." };
  const row = w.catalogRow(catalog(ctx), input.id);
  if (row) {
    // An Install Manager tool keeps its own install, update and repair path (its checks, digest and record).
    const queueAction = verb === "upgrade" ? "update" : verb;
    if (input.probe)
      return { ok: true, probe: true, would: `Install Manager ${queueAction}`, catalogId: row.id };
    const services = ctx && ctx.services;
    if (verb !== "install" || !services || typeof services.requestInstall !== "function")
      return {
        ok: false,
        installManager: true,
        catalogId: row.id,
        error: `${row.id} is an Install Manager tool: ${queueAction} it from the Install Manager.`,
      };
    const asked = await services.requestInstall(row.id);
    if (!asked || asked.ok === false)
      return { ok: false, catalogId: row.id, error: (asked && asked.error) || "Unknown package." };
    return {
      ok: true,
      installManager: true,
      catalogId: row.id,
      queued: true,
      action: queueAction,
      message: asked.message || `${row.id} is waiting for your OK in the Install Manager.`,
    };
  }
  if (input.probe) return { ok: true, probe: true, would: `winget ${verb}`, id: input.id };
  const base = [verb, "--id", input.id, "--exact", "--silent", ...AGREE];
  if (verb !== "uninstall") base.push("--accept-package-agreements");
  let scope = verb === "install" ? "user" : null;
  let out = await winget(ctx, scope ? [...base, "--scope", "user"] : base, 30 * 60000);
  if (!out.ok && scope && /No applicable installer|scope/i.test(out.text)) {
    scope = "machine (no per-user installer)";
    out = await winget(ctx, base, 30 * 60000);
  }
  if (out.missing) return out;
  const tail = out.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(" ");
  return out.ok
    ? { ok: true, id: input.id, action: verb, scope, summary: tail.slice(0, 400) }
    : {
        ok: false,
        id: input.id,
        action: verb,
        error: (tail || out.error || "winget failed.").slice(0, 400),
      };
};

const ACTIONS = {
  search: async (input, ctx) => {
    const query = String(input.query || "").trim();
    if (!w.QUERY.test(query))
      return { ok: false, error: "Give a search word (not starting with -)." };
    const args = ["search", query, ...AGREE];
    if (input.source) args.push("--source", input.source === "msstore" ? "msstore" : "winget");
    return tableAnswer(await winget(ctx, args), { query });
  },
  show: async (input, ctx) => {
    const bad = checkId(input.id, { local: true });
    if (bad) return bad;
    if (isLocal(input.id)) {
      // winget has no page for an app it did not install; what it lists about it is all there is.
      const listed = tableAnswer(
        await winget(ctx, ["list", "--id", input.id, "--exact", ...AGREE]),
      );
      if (!listed.ok) return listed;
      const [row] = listed.packages;
      return row
        ? {
            ok: true,
            ...row,
            id: input.id,
            idCut: undefined,
            installedBy: "its own installer, not WinGet",
          }
        : { ok: false, error: `No installed app has the id ${input.id}.` };
    }
    const out = await winget(ctx, ["show", "--id", input.id, "--exact", ...AGREE]);
    if (out.missing) return out;
    if (out.timedOut) return { ok: false, timedOut: true, error: out.error };
    const info = w.parseShow(out.text);
    if (!info.id)
      return {
        ok: false,
        error: w.NOTHING.test(out.text)
          ? `No package has the id ${input.id}.`
          : out.error || "winget show failed.",
      };
    return { ok: true, ...info };
  },
  installed: async (input, ctx) => {
    const args = ["list", ...AGREE];
    if (input.filter) {
      const filter = String(input.filter).trim();
      if (!w.QUERY.test(filter))
        return { ok: false, error: "filter is a word (not starting with -)." };
      args.splice(1, 0, filter);
    }
    return tableAnswer(await winget(ctx, args));
  },
  upgrades: async (input, ctx) => tableAnswer(await winget(ctx, ["upgrade", ...AGREE])),
  health: async (input, ctx) => {
    const check =
      (ctx && ctx.deps && ctx.deps.wingetHealth) ||
      ((deps) => require(path.join(ELECTRON, "toolchain.cjs")).wingetHealth(deps));
    // `tried: true`: a read never re-registers App Installer; the Install Manager's repair does that.
    const health = await check({ state: { tried: true } });
    return { ok: true, ...health };
  },
  install: change("install"),
  upgrade: change("upgrade"),
  uninstall: change("uninstall"),
  export: async (input, ctx) => {
    const root = String(input.root || "");
    if (!root)
      return {
        ok: false,
        error: "Export runs in the FRIDAY desktop app (it needs the workspace).",
      };
    const stamp = new Date().toISOString().slice(0, 10);
    const rel = String(input.out || path.join("exports", `winget-packages-${stamp}.json`));
    if (!/\.json$/i.test(rel)) return { ok: false, error: "out must end in .json." };
    let file;
    const rt = runtime(ctx);
    if (rt && typeof rt.outputPath === "function") {
      // The runtime's write rules: the workspace or a folder the owner let FRIDAY write, never a read-only one.
      const checked = rt.outputPath({ ...ctx, root }, null, { out: rel });
      if (!checked.ok) return checked;
      file = checked.path;
    } else {
      file = path.resolve(root, rel);
      if (path.relative(root, file).startsWith("..") || path.isAbsolute(path.relative(root, file)))
        return { ok: false, error: "out is a path inside FRIDAY's workspace." };
      if (fs.existsSync(file))
        return { ok: false, error: "That file already exists; choose another name." };
    }
    if (input.probe) return { ok: true, probe: true, would: "export", file };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const out = await winget(ctx, ["export", "-o", file, ...AGREE], 180000);
    if (out.missing) return out;
    if (!fs.existsSync(file))
      return {
        ok: false,
        error: (out.error || out.text || "winget export failed.").trim().slice(-400),
      };
    let count = null;
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      count = (data.Sources || []).reduce((n, src) => n + ((src.Packages || []).length || 0), 0);
    } catch {
      /* written but not readable as JSON here */
    }
    return {
      ok: true,
      file,
      packages: count,
      note: "Restore on any PC with: winget import -i <file>.",
    };
  },
  alt_search: async (input, ctx) => {
    const query = String(input.query || "").trim();
    if (!w.QUERY.test(query))
      return { ok: false, error: "Give a search word (not starting with -)." };
    const out = await ps(ctx, { query });
    if (!out.ok) return out;
    const scoop = Array.isArray(out.scoop)
      ? out.scoop.slice(0, 50).map((row) => ({ ...row, source: row.source || "scoop" }))
      : null;
    const choco = typeof out.choco === "string" ? w.parseChoco(out.choco).slice(0, 50) : null;
    return {
      ok: true,
      query,
      scoop,
      choco,
      note:
        scoop || choco
          ? undefined
          : "Neither Scoop nor Chocolatey is on this PC; FRIDAY never installs one.",
    };
  },
};

/** These check their id first, so a bad id reads the same on every OS. */
const SELF_GUARDED = new Set(["install", "upgrade", "uninstall"]);

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  if (!SELF_GUARDED.has(name) && platformOf(ctx) !== "win32")
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };

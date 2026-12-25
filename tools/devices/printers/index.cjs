// FRIDAY · tools/devices/printers · Printers
//
// This PC's printers, the default one and their queues are safe reads. Printing a file, cancelling a job and
// changing the default printer ask. Text, web pages and images print from a hidden FRIDAY window with scripts
// off; a PDF goes to the app that registers Windows' PrintTo verb, else LibreOffice; office files print through
// LibreOffice when it is installed (the Install Manager offers it). Windows work runs in ./ps/printers.ps1.

const TITLE = "Printers";
const fs = require("node:fs");
const path = require("node:path");
const plan = require("./lib/print-plan.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const WINDOWS_ONLY = { ok: false, unsupported: true, error: "Windows only." };

function electron(ctx) {
  if (ctx && ctx.deps && "electron" in ctx.deps) return ctx.deps.electron;
  try {
    const mod = require("electron");
    return mod && typeof mod === "object" ? mod : null;
  } catch {
    return null;
  }
}

async function ps(ctx, params, timeoutMs = 30000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "printers.ps1"), params, {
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

/** Electron's printers (what the print dialog offers), or null outside the desktop app. */
async function electronPrinters(ctx) {
  const services = ctx && ctx.services;
  if (services && typeof services.printers === "function") return services.printers();
  const e = electron(ctx);
  const win = e && e.BrowserWindow ? e.BrowserWindow.getAllWindows()[0] : null;
  return win ? win.webContents.getPrintersAsync() : null;
}

/** A file to print: inside the workspace or a folder the owner granted (the runtime's rule), and a real file. */
function resolveFile(ctx, input) {
  const raw = String(input.path || "").trim();
  if (!raw) return { ok: false, error: "Give the file to print." };
  let file = null;
  let rt = null;
  try {
    rt = runtime(ctx);
  } catch {
    rt = null;
  }
  if (rt && typeof rt.resolveRead === "function") {
    try {
      const r = rt.resolveRead({ ...ctx, root: input.root }, raw);
      if (r && r.ok === false)
        return { ok: false, error: r.error || "FRIDAY cannot read that file." };
      file = typeof r === "string" ? r : r && r.path;
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  } else {
    const root = String(input.root || "");
    if (!root) return { ok: false, error: "Printing runs in the FRIDAY desktop app." };
    file = path.resolve(root, raw);
    const rel = path.relative(root, file);
    if (rel.startsWith("..") || path.isAbsolute(rel))
      return { ok: false, error: "That file is outside FRIDAY's folders." };
  }
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile())
    return { ok: false, error: "That file does not exist." };
  return { ok: true, file };
}

async function printInWindow(ctx, file, options) {
  const services = ctx && ctx.services;
  if (services && typeof services.printFile === "function")
    return services.printFile(file, options);
  const e = electron(ctx);
  if (!e || !e.BrowserWindow)
    return { ok: false, error: "Printing runs in the FRIDAY desktop app." };
  const win = new e.BrowserWindow({
    show: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await win.loadFile(file);
    return await new Promise((resolve) =>
      win.webContents.print(options, (success, reason) =>
        resolve(
          success ? { ok: true } : { ok: false, error: reason || "The print did not start." },
        ),
      ),
    );
  } finally {
    win.destroy();
  }
}

async function soffice(ctx, file, printer) {
  const rt = runtime(ctx);
  const missing = await rt.need("soffice", "LibreOffice");
  if (missing) return missing;
  const res = await rt.runBin("soffice", plan.sofficeArgs(file, printer), { timeoutMs: 180000 });
  return res && res.ok
    ? { ok: true, via: "LibreOffice" }
    : {
        ok: false,
        error: String((res && (res.error || res.stderr)) || "LibreOffice did not print.").slice(
          0,
          400,
        ),
      };
}

const checkPrinter = (name, required) => {
  if (name == null || name === "")
    return required ? { ok: false, error: "Name the printer." } : null;
  return plan.PRINTER_NAME.test(String(name))
    ? null
    : { ok: false, error: "That is not a printer name." };
};

const ACTIONS = {
  printers: async (input, ctx) => {
    const fromElectron = await electronPrinters(ctx).catch(() => null);
    let windows = null;
    if (platformOf(ctx) === "win32") {
      const out = await ps(ctx, { op: "list" });
      if (out.ok) windows = out.printers || [];
      else if (!fromElectron) return out;
    } else if (!fromElectron) return WINDOWS_ONLY;
    const printers = plan.mergePrinters(fromElectron, windows);
    return {
      ok: true,
      count: printers.length,
      printers,
      default: (printers.find((p) => p.isDefault) || {}).name || null,
    };
  },
  default_printer: async (input, ctx) => {
    if (platformOf(ctx) !== "win32") {
      const list = await electronPrinters(ctx).catch(() => null);
      if (!list) return WINDOWS_ONLY;
      return { ok: true, default: (list.find((p) => p.isDefault) || {}).name || null };
    }
    const out = await ps(ctx, { op: "default" });
    return out.ok ? { ok: true, default: out.default || null } : out;
  },
  queue: async (input, ctx) => {
    const bad = checkPrinter(input.printer, false);
    if (bad) return bad;
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    const out = await ps(ctx, { op: "queue", printer: input.printer || "" });
    return out.ok ? { ok: true, count: (out.jobs || []).length, jobs: out.jobs || [] } : out;
  },
  print: async (input, ctx) => {
    const bad = checkPrinter(input.printer, false);
    if (bad) return bad;
    const route = plan.routeFor(input.path);
    if (!route)
      return {
        ok: false,
        error:
          "FRIDAY prints text, web pages, images, PDFs and office files (LibreOffice for office files).",
      };
    const found = resolveFile(ctx, input);
    if (!found.ok) return found;
    const options = plan.printOptions(input);
    if (input.probe)
      return { ok: true, probe: true, would: "print", route, file: found.file, options };
    if (route === "window") {
      const out = await printInWindow(ctx, found.file, options);
      return out && out.ok
        ? { ok: true, printed: found.file, via: "FRIDAY", copies: options.copies }
        : out;
    }
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    if (route === "pdf") {
      const handed = await ps(ctx, {
        op: "print_to",
        path: found.file,
        printer: input.printer || "",
      });
      if (handed.ok)
        return {
          ok: true,
          printed: found.file,
          via: "the PDF app",
          note: "Copies, duplex and colour follow that app's settings.",
        };
      const office = await soffice(ctx, found.file, input.printer);
      return office.ok
        ? {
            ...office,
            printed: found.file,
            note: "Copies, duplex and colour follow LibreOffice's settings.",
          }
        : office;
    }
    const office = await soffice(ctx, found.file, input.printer);
    return office.ok
      ? {
          ...office,
          printed: found.file,
          note: "Copies, duplex and colour follow LibreOffice's settings.",
        }
      : office;
  },
  cancel_job: async (input, ctx) => {
    const bad = checkPrinter(input.printer, true);
    if (bad) return bad;
    const id = Number(input.jobId);
    if (!Number.isInteger(id) || id < 1)
      return { ok: false, error: "jobId is the job's number from queue." };
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    if (input.probe)
      return { ok: true, probe: true, would: "cancel job", printer: input.printer, jobId: id };
    return ps(ctx, { op: "cancel", printer: input.printer, id });
  },
  set_default: async (input, ctx) => {
    const bad = checkPrinter(input.printer, true);
    if (bad) return bad;
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    if (input.probe)
      return { ok: true, probe: true, would: "set default printer", printer: input.printer };
    return ps(ctx, { op: "set_default", printer: input.printer });
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions; each action checks the platform it needs. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };

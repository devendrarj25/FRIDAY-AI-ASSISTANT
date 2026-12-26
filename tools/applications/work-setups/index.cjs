// FRIDAY · tools/applications/work-setups · Work Setups
//
// A named set of apps, folders, files and links that open together with one sentence, each window back where it was.
// Saving changes nothing on the desktop; preview says what would open; launching and closing act on other programs,
// so they are exec and off. ./lib/setups.cjs holds the store and the rules (no scripts, no shell with arguments, no
// network path). Windows are listed and placed by the Window Layout toolkit's own script and zone maths, and
// ./ps/setups.ps1 adds what that does not know. Programs start with this user's own rights, never as administrator,
// and without FRIDAY's keys in their environment. Stop everything stops a launch between two items.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const s = require("./lib/setups.cjs");

const TITLE = "Work Setups";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const SCRIPT = path.join(__dirname, "ps", "setups.ps1");
const WINDOWS_SCRIPT = path.join(__dirname, "..", "window-layout", "ps", "windows.ps1");
/** An app has this long to show its window before the answer says it did not. */
const WAIT_DEFAULT_S = 20;
const CLOSE_WAIT_MS = 6000;

const shared = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const depsOf = (ctx) => (ctx && ctx.deps) || {};
const runtime = (ctx) => depsOf(ctx).runtime || shared();
const platformOf = (ctx) => depsOf(ctx).platform || process.platform;
const nowOf = (ctx) => (depsOf(ctx).now ? depsOf(ctx).now() : Date.now());
const sleep = (ctx, ms) =>
  depsOf(ctx).sleep ? depsOf(ctx).sleep(ms) : new Promise((resolve) => setTimeout(resolve, ms));
const statOf = (ctx) => depsOf(ctx).stat || fs.statSync;
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const WINDOWS_ONLY = { ok: false, unsupported: true, error: "Windows only." };
const sensitive = (file) => shared().isSensitivePath(file);
const refusalOf = (item) => s.refusal(item, sensitive);

function electron(ctx) {
  if ("electron" in depsOf(ctx)) return depsOf(ctx).electron;
  try {
    const mod = require("electron");
    return mod && typeof mod === "object" ? mod : null;
  } catch {
    return null;
  }
}

async function ps(ctx, script, params, timeoutMs = 30000) {
  const out = await runtime(ctx).runPowerShell(script, params, { timeoutMs });
  return out && typeof out === "object" ? out : fail("Windows gave no answer.");
}

function knownFolder(ctx) {
  return (name) => {
    const e = electron(ctx);
    try {
      if (e && e.app && typeof e.app.getPath === "function") return e.app.getPath(name);
    } catch {
      /* the plain place below */
    }
    return platformOf(ctx) === "win32"
      ? path.win32.join(os.homedir(), name[0].toUpperCase() + name.slice(1))
      : null;
  };
}

/* -------------------------------------------------------------------- store */

const needRoot = (input) =>
  input.root
    ? null
    : fail("Work setups are kept in FRIDAY's folder. Choose the FRIDAY folder first.");

function open(input) {
  const missing = needRoot(input);
  return missing || s.readStore(input.root);
}

function save(input, setups) {
  const file = path.join(input.root, s.STORE);
  runtime({}).writeOutput(file, `${JSON.stringify({ schema: 1, setups }, null, 2)}\n`);
}

/** The setup a request names, with the whole store beside it. */
function pick(input) {
  const store = open(input);
  if (!store.ok) return store;
  const found = s.findSetup(store.setups, input.name);
  return found.ok ? { ...found, setups: store.setups } : found;
}

/** The parts of a setup besides what it opens, as a request gives them. `{ parts }` or a refusal in plain words. */
function partsOf(input, old = {}) {
  const parts = { ...old };
  for (const key of Array.isArray(input.leave) ? input.leave : []) delete parts[key];
  if (typeof input.quiet === "boolean") parts.quiet = input.quiet;
  if (input.volume != null) parts.volume = input.volume;
  if (input.model != null && String(input.model).trim()) parts.model = String(input.model).trim();
  return { parts: s.tidyParts(parts) };
}
const hasParts = (input) =>
  typeof input.quiet === "boolean" ||
  input.volume != null ||
  Boolean(String(input.model || "").trim()) ||
  (Array.isArray(input.leave) && input.leave.length > 0);
const withParts = (parts) => (Object.keys(parts).length ? { with: parts } : {});

/**
 * The parts of a setup FRIDAY sets herself: the sound through the Windows Settings toolkit (its own question), quiet
 * and the model in her own window. One that did not work is said; what was opened stays open.
 */
async function applyParts(ctx, name, parts) {
  const services = (ctx && ctx.services) || {};
  const done = [];
  const failed = [];
  const note = (label, answer) =>
    answer && answer.ok
      ? done.push(label)
      : failed.push(`${label}: ${String((answer && answer.error) || "no answer").slice(0, 160)}`);
  if (parts.volume != null) {
    const label = `sound ${parts.volume}%`;
    note(
      label,
      services.invoke
        ? await services.invoke("tools/system/windows-settings#set_volume", { level: parts.volume })
        : null,
    );
  }
  if (parts.quiet != null || parts.model) {
    const answer = services.setup
      ? await services.setup.apply({
          name,
          ...(parts.quiet != null ? { quiet: parts.quiet } : {}),
          ...(parts.model ? { model: parts.model } : {}),
        })
      : null;
    if (parts.quiet != null)
      note(
        parts.quiet ? "quiet on" : "quiet off",
        answer && { ...answer, ok: answer.quiet === true },
      );
    if (parts.model)
      note(
        parts.model === "auto" ? "model automatic" : `model ${parts.model}`,
        answer && { ok: answer.model === true, error: answer.modelError || answer.error },
      );
  }
  return { set: done, notSet: failed };
}

const stamp = (ctx) => new Date(nowOf(ctx)).toISOString();

/* ------------------------------------------------------------ what is there */

/** The open windows, with the Explorer folder and the packaged-app id the items at hand need to be told apart. */
async function openWindows(ctx, { folders = false, owners = "none" } = {}) {
  const listed = await ps(ctx, WINDOWS_SCRIPT, { op: "list" });
  if (!listed.ok) return listed;
  const windows = (listed.windows || []).map((w) => ({ ...w }));
  if (folders) {
    const seen = await ps(ctx, SCRIPT, { op: "explorer" });
    // One Explorer window holds several tabs on Windows 11: the one named by the window's title is in front.
    for (const window of windows) {
      const own = (seen.folders || []).filter((row) => Number(row.hwnd) === Number(window.hwnd));
      const front = own.find((row) =>
        String(window.title).startsWith(path.win32.basename(row.path)),
      );
      if (own.length) window.folder = (front || own[0]).path;
    }
  }
  const ask = windows.filter(
    (w) => owners === "all" || (owners === "frame" && String(w.process).toLowerCase() === s.FRAME),
  );
  if (ask.length) {
    const told = await ps(ctx, SCRIPT, { op: "owners", hwnds: ask.map((w) => w.hwnd) });
    for (const row of told.owners || []) {
      const window = windows.find((w) => Number(w.hwnd) === Number(row.hwnd));
      if (window) Object.assign(window, { path: row.path || null, appId: row.appId || null });
    }
  }
  return { ok: true, windows };
}

/** What `openWindows` has to ask so that these items can be recognised. */
const needsOf = (items) => ({
  folders: items.some((item) => item.kind === "folder"),
  owners: items.some((item) => item.kind === "app" && item.appId) ? "all" : "none",
});

/** Reads where shortcuts lead, so a shortcut to a script host is refused like the host itself. */
async function followLinks(ctx, items) {
  const links = items.filter((item) => item.kind === "app" && /\.lnk$/i.test(item.target || ""));
  if (!links.length || platformOf(ctx) !== "win32") return items;
  const out = await ps(ctx, SCRIPT, { op: "links", paths: links.map((item) => item.target) });
  return items.map((item) => {
    if (!links.includes(item)) return item;
    const row = (out.links || []).find(
      (entry) => String(entry.path).toLowerCase() === item.target.toLowerCase(),
    );
    if (!row || !row.target) return { ...item, unread: true };
    return {
      ...item,
      runs: row.target,
      runsArgs: row.args || "",
      process: s.programName(row.target),
    };
  });
}

/** `{ items }` from the words and programs of a request, or the first problem in plain words. */
async function itemsOf(input, ctx) {
  const items = [];
  const byName = [];
  const words = [
    ...(Array.isArray(input.open) ? input.open : []).map((text) => ({ text, args: [] })),
    ...(Array.isArray(input.apps) ? input.apps : []).map((entry) => ({
      text: entry && entry.app,
      args: (entry && entry.args) || [],
    })),
  ];
  for (const { text, args } of words) {
    const found = s.classify(text, { stat: statOf(ctx), knownFolder: knownFolder(ctx) });
    if (found.error) return fail(`${text}: ${found.error}`);
    if (args.length && found.kind !== "app")
      return fail(`${text}: only a program takes arguments.`);
    const item = { ...found, ...(args.length ? { args } : {}), windows: [] };
    items.push(item);
    if (item.name) byName.push(item);
  }
  if (byName.length) {
    if (platformOf(ctx) !== "win32")
      return { ...WINDOWS_ONLY, error: "Apps are looked up by name on Windows only." };
    const listed = await ps(ctx, SCRIPT, { op: "apps" });
    if (!listed.ok) return listed;
    for (const item of byName) {
      const hit = s.matchApp(listed.apps, item.name);
      if (!hit.ok) return hit;
      Object.assign(item, { label: hit.app.name, appId: hit.app.appId });
    }
    const linked = await ps(ctx, SCRIPT, {
      op: "shortcuts",
      names: byName.map((item) => item.label),
    });
    for (const item of byName) {
      delete item.name;
      const link = (linked.links || {})[item.label];
      const exe = link && /^[A-Za-z]:\\.+\.exe$/i.test(link.target || "") ? link.target : null;
      if (!exe) continue;
      item.process = s.programName(exe);
      // A shortcut with its own arguments is opened as the Start menu opens it; a plain one by its program.
      if (!String(link.args || "").trim() || (item.args && item.args.length)) {
        item.target = exe;
        delete item.appId;
      }
    }
  }
  const followed = await followLinks(ctx, items);
  for (const item of followed) {
    const why = refusalOf(item);
    if (why) return fail(`${item.label}: ${why}`);
    delete item.runs;
    delete item.runsArgs;
    delete item.unread;
  }
  return { ok: true, items: s.mergeItems([], followed) };
}

/**
 * Each item checked again right before it is used: it may have moved, or a shortcut may lead elsewhere now.
 * `{ refused, why }` per item: refused means the rules forbid it, a why alone that it is not here now.
 */
async function check(ctx, items) {
  const followed = await followLinks(ctx, items);
  return followed.map((item) => {
    const refused = refusalOf(item);
    if (refused) return { refused: true, why: refused };
    let why = "";
    if (item.kind !== "link" && item.target) {
      try {
        const stat = statOf(ctx)(item.target);
        if ((item.kind === "folder") !== stat.isDirectory()) why = "It is something else now.";
      } catch {
        why = "It is not on this PC.";
      }
    }
    if (!why && item.unread) why = "The shortcut leads nowhere.";
    return { refused: false, why };
  });
}

/* ------------------------------------------------------------------ opening */

/** This user's environment without FRIDAY's own keys and switches: an opened app gets none of them. */
function cleanEnv(base = process.env) {
  const secret = /(api[_-]?key|token|secret|password|passwd|credential)/i;
  const own = /^(friday_|electron_|node_options$|pythonpath$|pythonhome$|pythonstartup$)/i;
  return Object.fromEntries(
    Object.entries(base).filter(([key]) => !secret.test(key) && !own.test(key)),
  );
}

/** Starts a program with its argument list (no shell). Answers once Windows started it, or says why it did not. */
function startProgram(exe, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, {
        cwd: path.dirname(exe),
        env: cleanEnv(),
        detached: true,
        shell: false,
        stdio: "ignore",
      });
    } catch (error) {
      resolve(String((error && error.message) || error));
      return;
    }
    child.once("error", (error) =>
      resolve(
        error && (error.code === "EACCES" || /740|elevation/i.test(String(error.message)))
          ? "It needs administrator rights. Open it yourself; FRIDAY never starts a program that way."
          : String((error && error.message) || error),
      ),
    );
    child.once("spawn", () => {
      child.unref();
      resolve("");
    });
  });
}

/** How each kind of item opens; every one answers "" or the reason it did not. The tests pass their own. */
function openerOf(ctx) {
  if (depsOf(ctx).opener) return depsOf(ctx).opener;
  const e = electron(ctx);
  if (!e || !e.shell) return null;
  const explorer = path.win32.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
  return {
    path: (target) => e.shell.openPath(target),
    link: (url) => e.shell.openExternal(url).then(() => ""),
    program: startProgram,
    startMenu: (appId) => startProgram(explorer, [`shell:AppsFolder\\${appId}`]),
  };
}

async function openItem(opener, item) {
  try {
    if (item.kind === "link") return (await opener.link(item.target)) || "";
    if (item.kind !== "app" || /\.lnk$/i.test(item.target || ""))
      return (await opener.path(item.target)) || "";
    if (item.target) return (await opener.program(item.target, item.args || [])) || "";
    return (await opener.startMenu(item.appId)) || "";
  } catch (error) {
    return String((error && error.message) || error).slice(0, 200);
  }
}

/** Puts one window at its saved place; true when Windows did it. */
async function placeWindow(ctx, window, saved, monitors) {
  if (saved.state === "minimized")
    return (await ps(ctx, WINDOWS_SCRIPT, { op: "show", hwnd: window.hwnd, state: "minimize" })).ok;
  const spot = s.placeFor(saved.rect, monitors);
  if (!spot) return false;
  const moved = await ps(ctx, WINDOWS_SCRIPT, { op: "place", hwnd: window.hwnd, ...spot.rect });
  if (moved.ok && saved.state === "maximized")
    await ps(ctx, WINDOWS_SCRIPT, { op: "show", hwnd: window.hwnd, state: "maximize" });
  return Boolean(moved.ok);
}

const placed = (slot) => slot.saved && (slot.saved.rect || slot.saved.state === "minimized");

/** Waits for the saved windows to appear and places each once; a last look puts back one its app moved again. */
async function arrange(ctx, items, waitMs, stopped) {
  const monitorsNow = await ps(ctx, WINDOWS_SCRIPT, { op: "monitors" });
  const monitors = monitorsNow.monitors || [];
  const wanted = s.pairItems(items, []).flatMap((pair) => pair.slots.filter(placed)).length;
  const done = new Map();
  const until = nowOf(ctx) + waitMs;
  if (!wanted) return { wanted: 0, placed: 0 };
  for (;;) {
    const now = await openWindows(ctx, needsOf(items));
    if (stopped()) break;
    if (now.ok) {
      const slots = s
        .pairItems(items, now.windows)
        .flatMap((pair) => pair.slots)
        .filter((slot) => slot.window && placed(slot));
      for (const slot of slots) {
        if (stopped()) break;
        const key = Number(slot.window.hwnd);
        if (done.has(key) || done.size >= wanted) continue;
        if (await placeWindow(ctx, slot.window, slot.saved, monitors)) done.set(key, slot.saved);
      }
    }
    if (stopped() || done.size >= wanted || nowOf(ctx) >= until) break;
    await sleep(ctx, 1000);
  }
  if (done.size && !stopped()) {
    await sleep(ctx, 1200);
    const last = await openWindows(ctx);
    for (const window of (last.ok && last.windows) || []) {
      const saved = done.get(Number(window.hwnd));
      if (!saved || saved.state !== "normal" || !saved.rect || stopped()) continue;
      const spot = s.placeFor(saved.rect, monitors);
      if (!s.near(s.z.rectOf(window), spot.rect)) await placeWindow(ctx, window, saved, monitors);
    }
  }
  return { wanted, placed: done.size };
}

/**
 * Runs `work(stopped)` as a job, so Stop everything (and the Stop button under Running now) ends it between two
 * steps, and a launch is refused while Stop everything is on.
 */
async function asJob(ctx, label, work) {
  let stop = false;
  const jobs = ctx && ctx.services && ctx.services.jobs;
  let id = null;
  if (jobs && typeof jobs.start === "function") {
    try {
      id = jobs.start({ kind: "setup", label, stop: () => (stop = true) });
    } catch (error) {
      return fail(
        String((error && error.message) || error),
        error && error.halted ? { halted: true } : {},
      );
    }
  }
  try {
    return await work(() => stop);
  } finally {
    if (id && !stop) jobs.end(id);
  }
}

async function launch(input, ctx) {
  const found = pick(input);
  if (!found.ok) return found;
  const { name, setup } = found;
  const items = setup.items || [];
  if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
  const problems = (await check(ctx, items)).map((row) => row.why);
  if (input.probe)
    return {
      ok: true,
      probe: true,
      would: "open",
      name,
      items: items.map(s.show),
      problems,
      ...withParts(s.tidyParts(setup.with)),
    };
  const opener = openerOf(ctx);
  if (!opener) return fail("Opening a setup needs the FRIDAY desktop app.");
  return asJob(ctx, `Opening the setup ${name}`, async (stopped) => {
    const before = await openWindows(ctx, needsOf(items));
    if (!before.ok) return before;
    const pairs = s.pairItems(items, before.windows);
    const results = [];
    for (const [index, item] of items.entries()) {
      const row = { name: item.label, what: item.kind };
      if (stopped()) results.push({ ...row, status: "not opened" });
      else if (problems[index]) results.push({ ...row, status: "failed", why: problems[index] });
      else if (pairs[index].slots.some((slot) => slot.window) && !(item.args && item.args.length))
        results.push({ ...row, status: "already open" });
      else {
        const why = await openItem(opener, item);
        results.push(why ? { ...row, status: "failed", why } : { ...row, status: "opened" });
        await sleep(ctx, 200);
      }
    }
    const usable = items.filter(
      (_item, i) => results[i].status !== "failed" && results[i].status !== "not opened",
    );
    const waitMs = Math.min(60, Math.max(3, Number(input.wait) || WAIT_DEFAULT_S)) * 1000;
    const windows =
      input.arrange === false || stopped() ? null : await arrange(ctx, usable, waitMs, stopped);
    const more = stopped()
      ? { set: [], notSet: [] }
      : await applyParts(ctx, name, s.tidyParts(setup.with));
    const count = (status) => results.filter((row) => row.status === status).length;
    const failed = results.filter((row) => row.status === "failed");
    const late = windows ? windows.wanted - windows.placed : 0;
    return {
      ok: !failed.length && !stopped(),
      name,
      opened: count("opened"),
      alreadyOpen: count("already open"),
      failed: failed.length,
      items: results,
      ...(windows ? { windowsPlaced: windows.placed } : {}),
      ...(more.set.length ? { set: more.set } : {}),
      ...(more.notSet.length ? { notSet: more.notSet } : {}),
      ...(late > 0
        ? {
            note: `${late} window(s) did not show up in time or could not be moved, so they are where Windows put them.`,
          }
        : {}),
      ...(stopped()
        ? { stopped: true, error: "Stopped. What was already open stays open." }
        : failed.length
          ? {
              error: failed
                .map((row) => `${row.name}: ${row.why}`)
                .join(" ")
                .slice(0, 400),
            }
          : {}),
    };
  });
}

async function close(input, ctx) {
  const found = pick(input);
  if (!found.ok) return found;
  if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
  const items = found.setup.items || [];
  const parts = s.tidyParts(found.setup.with);
  const now = await openWindows(ctx, needsOf(items));
  if (!now.ok) return now;
  // Quiet and the model go back to what they were before this setup was opened.
  const back = async () => {
    const setup = ctx && ctx.services && ctx.services.setup;
    if (input.probe || !setup || (parts.quiet == null && !parts.model)) return {};
    const answer = await setup.restore({ name: found.name });
    return answer && answer.ok && answer.restored && answer.restored.length
      ? { restored: answer.restored }
      : {};
  };
  const pairs = s.pairItems(items, now.windows);
  const targets = pairs.flatMap((pair) => [
    ...pair.slots.map((slot) => slot.window).filter(Boolean),
    ...(input.all === true ? pair.others : []),
  ]);
  const others = input.all === true ? [] : pairs.flatMap((pair) => pair.others);
  const links = items.filter((item) => item.kind === "link" || item.kind === "file").length;
  const notes = [
    others.length
      ? `${others.length} other window(s) of these apps stay open (say all to close them too).`
      : "",
    links ? "Links and files stay open: they are inside an app that may hold other things." : "",
  ].filter(Boolean);
  const extra = notes.length ? { note: notes.join(" ") } : {};
  if (!targets.length)
    return {
      ok: true,
      name: found.name,
      closed: 0,
      ...extra,
      ...(await back()),
      say: "None of its windows are open.",
    };
  const brief = (w) => ({ title: w.title, process: w.process });
  if (input.probe) return { ok: true, probe: true, would: "close", windows: targets.map(brief) };
  const asked = await ps(ctx, SCRIPT, { op: "close", hwnds: targets.map((w) => w.hwnd) });
  if (!asked.ok) return asked;
  const until = nowOf(ctx) + CLOSE_WAIT_MS;
  let left = targets;
  for (;;) {
    await sleep(ctx, 700);
    const still = await openWindows(ctx);
    if (!still.ok) return still;
    const open = new Set(still.windows.map((w) => Number(w.hwnd)));
    left = targets.filter((w) => open.has(Number(w.hwnd)));
    if (!left.length || nowOf(ctx) >= until) break;
  }
  return {
    ok: !left.length,
    name: found.name,
    closed: targets.length - left.length,
    ...extra,
    ...(await back()),
    ...(left.length
      ? {
          stillOpen: left.map(brief),
          error: `${left.length} window(s) are still open. They may be asking you to save; nothing was forced.`,
        }
      : {}),
  };
}

/* ------------------------------------------------------------- export, import */

/** The saved setups as the file that carries them to another PC, or to FRIDAY's one backup file. */
function fileOf(setups, ctx) {
  // Window titles can hold private text and mean nothing on another PC: they stay here.
  const plain = Object.fromEntries(
    Object.entries(setups).map(([name, setup]) => [
      name,
      {
        ...(setup.note ? { note: setup.note } : {}),
        ...withParts(s.tidyParts(setup.with)),
        items: (setup.items || []).map((item) => ({
          ...item,
          windows: (item.windows || []).map(({ title: _title, ...place }) => place),
        })),
      },
    ]),
  );
  return { schema: 1, kind: s.EXPORT_KIND, exportedAt: stamp(ctx), setups: plain };
}

function exportSetups(input, ctx) {
  const store = open(input);
  if (!store.ok) return store;
  let setups = store.setups;
  if (input.name) {
    const found = s.findSetup(setups, input.name);
    if (!found.ok) return found;
    setups = { [found.name]: found.setup };
  }
  const count = Object.keys(setups).length;
  if (!count) return fail("No work setup is saved yet, so there is nothing to export.");
  const out = runtime(ctx).outputPath({ ...ctx, root: input.root }, null, {
    out: input.path || "work-setups.json",
    overwrite: input.overwrite === true,
  });
  if (!out.ok) return out;
  if (input.probe) return { ok: true, probe: true, would: "export", setups: count, path: out.path };
  const body = fileOf(setups, ctx);
  runtime(ctx).writeOutput(out.path, `${JSON.stringify(body, null, 2)}\n`);
  return { ok: true, exported: count, names: Object.keys(body.setups), path: out.path };
}

const fileToRead = (input, ctx) =>
  input.path
    ? runtime(ctx).resolveRead({ ...ctx, root: input.root }, input.path)
    : fail("Say which file to import (path).");

async function importSetups(input, ctx) {
  const store = open(input);
  if (!store.ok) return store;
  let data = input.data;
  const from = data ? null : fileToRead(input, ctx);
  if (from && !from.ok) return from;
  try {
    if (from && fs.statSync(from.path).size > 1024 * 1024)
      return fail("That file is too large for work setups.");
    if (from) data = JSON.parse(fs.readFileSync(from.path, "utf8").replace(/^\ufeff/, ""));
  } catch (error) {
    return fail(
      error && error.code === "ENOENT"
        ? "That file was not found."
        : "That file is not a work-setups file.",
    );
  }
  if (!data || data.kind !== s.EXPORT_KIND || !data.setups || typeof data.setups !== "object")
    return fail("That file is not a work-setups file.");
  const setups = store.setups;
  const added = [];
  const skipped = [];
  for (const [raw, setup] of Object.entries(data.setups).slice(0, s.MAX_SETUPS)) {
    const wanted = s.cleanName(raw);
    if (!wanted) {
      skipped.push({ setup: String(raw).slice(0, 60), why: "Its name cannot be used." });
      continue;
    }
    const list = (Array.isArray(setup && setup.items) ? setup.items : []).slice(0, s.MAX_ITEMS);
    const tidy = list.map(s.tidyItem).filter(Boolean);
    const checked = await check(ctx, tidy);
    // A path this PC does not have is kept (a drive may be unplugged); a refused item is not.
    const items = tidy.filter((_item, i) => !checked[i].refused);
    tidy.forEach((item, i) => {
      if (checked[i].refused)
        skipped.push({ setup: wanted, item: item.label, why: checked[i].why });
    });
    if (!items.length) {
      skipped.push({ setup: wanted, why: "Nothing in it can be used." });
      continue;
    }
    let name = wanted;
    const taken = (value) =>
      Object.keys(setups).find((key) => key.toLowerCase() === value.toLowerCase());
    if (taken(name) && input.overwrite === true) delete setups[taken(name)];
    for (let n = 2; taken(name); n += 1) name = `${wanted.slice(0, 44)} ${n}`;
    if (Object.keys(setups).length >= s.MAX_SETUPS) {
      skipped.push({ setup: wanted, why: `At most ${s.MAX_SETUPS} setups are kept.` });
      continue;
    }
    const absent = tidy
      .filter((_item, i) => !checked[i].refused && checked[i].why)
      .map((item) => item.label);
    setups[name] = {
      ...(typeof setup.note === "string" ? { note: setup.note.slice(0, 200) } : {}),
      ...withParts(s.tidyParts(setup.with)),
      savedAt: stamp(ctx),
      items,
    };
    added.push({
      name,
      items: items.length,
      ...(name === wanted ? {} : { wasNamed: wanted }),
      ...(absent.length ? { notOnThisPc: absent } : {}),
    });
  }
  if (!added.length) return fail("Nothing in that file could be imported.", { skipped });
  if (input.probe) return { ok: true, probe: true, would: "import", setups: added, skipped };
  save(input, setups);
  return {
    ok: true,
    imported: added.length,
    setups: added,
    ...(skipped.length ? { skipped } : {}),
  };
}

/* -------------------------------------------------------------------- actions */

const ACTIONS = {
  list_setups: (input, ctx) => {
    const store = open(input);
    if (!store.ok) return store;
    if (input.full === true) return { ok: true, file: fileOf(store.setups, ctx) };
    const setups = Object.entries(store.setups).map(([name, setup]) => ({
      name,
      items: (setup.items || []).length,
      opens: (setup.items || []).map((item) => item.label),
      ...(setup.note ? { note: setup.note } : {}),
      ...withParts(s.tidyParts(setup.with)),
      savedAt: setup.savedAt || null,
    }));
    return {
      ok: true,
      count: setups.length,
      setups,
      ...(setups.length ? {} : { note: "No work setup is saved yet." }),
    };
  },
  show_setup: (input) => {
    const found = pick(input);
    if (!found.ok) return found;
    const { setup, name } = found;
    return {
      ok: true,
      name,
      ...(setup.note ? { note: setup.note } : {}),
      ...withParts(s.tidyParts(setup.with)),
      savedAt: setup.savedAt || null,
      count: (setup.items || []).length,
      items: (setup.items || []).map(s.show),
    };
  },
  capture: async (input, ctx) => {
    const store = open(input);
    if (!store.ok) return store;
    const name = s.cleanName(input.name);
    if (!name) return fail("Give the setup a name of letters, digits and spaces (up to 48).");
    const old = Object.keys(store.setups).find((key) => key.toLowerCase() === name.toLowerCase());
    if (old && input.replace !== true)
      return fail(`A setup named "${old}" is there already. Say replace, or pick another name.`, {
        exists: true,
      });
    if (!old && Object.keys(store.setups).length >= s.MAX_SETUPS)
      return fail(`At most ${s.MAX_SETUPS} setups are kept. Delete one first.`);
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    const now = await openWindows(ctx, { folders: true, owners: "all" });
    if (!now.ok) return now;
    const self = ["FRIDAY", path.basename(process.execPath).replace(/\.exe$/i, "")];
    const { items, skipped } = s.itemsFromWindows(now.windows, { self });
    if (!items.length) return fail("No window is open that a setup could keep.", { skipped });
    if (input.probe)
      return { ok: true, probe: true, would: "save", name, items: items.map(s.show) };
    // Links the owner added by hand are not windows: a new capture keeps them.
    const links = old ? (store.setups[old].items || []).filter((item) => item.kind === "link") : [];
    const note = input.note || (old && store.setups[old].note);
    const parts = s.tidyParts(old && store.setups[old].with);
    if (old) delete store.setups[old];
    store.setups[name] = {
      ...(note ? { note: String(note).slice(0, 200) } : {}),
      ...withParts(parts),
      savedAt: stamp(ctx),
      items: s.mergeItems(items, links),
    };
    save(input, store.setups);
    return {
      ok: true,
      name,
      replaced: Boolean(old),
      count: store.setups[name].items.length,
      items: store.setups[name].items.map(s.show),
      ...(skipped.length ? { leftOut: skipped } : {}),
      note: "A browser is kept as the app only, and an editor without its open file. Add those pages and files with save_setup.",
    };
  },
  save_setup: async (input, ctx) => {
    const store = open(input);
    if (!store.ok) return store;
    const name = s.cleanName(input.name);
    if (!name) return fail("Give the setup a name of letters, digits and spaces (up to 48).");
    const old = Object.keys(store.setups).find((key) => key.toLowerCase() === name.toLowerCase());
    const remove = (Array.isArray(input.remove) ? input.remove : []).map(String).filter(Boolean);
    const adds = (input.open || []).length + (input.apps || []).length;
    if (!adds && !remove.length && input.note == null && !(old && hasParts(input)))
      return fail("Say what it opens: apps, folders, files or links (open).");
    if (!old && !adds)
      return fail(`No setup is named "${input.name}" yet. Say what it opens (open).`);
    const mode = input.mode || (remove.length ? "add" : null);
    if (old && adds && !mode)
      return fail(
        `"${old}" is there already. Say add to put these in it, or replace to start it again.`,
        {
          exists: true,
        },
      );
    const made = await itemsOf(input, ctx);
    if (!made.ok) return made;
    let items = old && mode !== "replace" ? store.setups[old].items || [] : [];
    let missing = [];
    if (remove.length) ({ items, missing } = s.removeItems(items, remove));
    if (missing.length) return fail(`Not in "${old || name}": ${missing.join(", ")}.`);
    items = s.mergeItems(items, made.items);
    if (!items.length) return fail("Nothing would be left in it. Delete the setup instead.");
    if (items.length > s.MAX_ITEMS) return fail(`A setup opens at most ${s.MAX_ITEMS} things.`);
    if (!old && Object.keys(store.setups).length >= s.MAX_SETUPS)
      return fail(`At most ${s.MAX_SETUPS} setups are kept. Delete one first.`);
    if (input.probe)
      return { ok: true, probe: true, would: "save", name, items: items.map(s.show) };
    const note = input.note != null ? input.note : old && store.setups[old].note;
    const { parts } = partsOf(input, old && mode !== "replace" ? store.setups[old].with : {});
    store.setups[old || name] = {
      ...(note ? { note: String(note).slice(0, 200) } : {}),
      ...withParts(parts),
      savedAt: stamp(ctx),
      items,
    };
    save(input, store.setups);
    return {
      ok: true,
      name: old || name,
      created: !old,
      count: items.length,
      items: items.map(s.show),
      ...withParts(parts),
    };
  },
  preview: async (input, ctx) => {
    const found = pick(input);
    if (!found.ok) return found;
    const items = found.setup.items || [];
    const problems = (await check(ctx, items)).map((row) => row.why);
    const here = platformOf(ctx) === "win32";
    const now = here ? await openWindows(ctx, needsOf(items)) : { ok: false };
    const pairs = s.pairItems(items, now.ok ? now.windows : []);
    const screens = here ? (await ps(ctx, WINDOWS_SCRIPT, { op: "monitors" })).monitors || [] : [];
    const monitors = s.z.orderMonitors(screens);
    const rows = items.map((item, i) => {
      const spots = (item.windows || [])
        .filter((w) => w.rect)
        .map((w) => {
          const spot = s.placeFor(w.rect, monitors);
          return {
            ...spot.rect,
            state: w.state,
            ...(monitors.length
              ? { monitor: monitors.indexOf(s.z.monitorFor(monitors, spot.rect)) + 1 }
              : {}),
            ...(spot.moved
              ? { note: "Its monitor is not connected; the middle of the main one is used." }
              : {}),
          };
        });
      const isOpen = pairs[i].slots.some((slot) => slot.window);
      const status = problems[i]
        ? "cannot open"
        : isOpen && !(item.args && item.args.length)
          ? "already open"
          : "would open";
      return {
        ...s.show(item),
        status,
        ...(problems[i] ? { why: problems[i] } : {}),
        windows: spots,
      };
    });
    const bad = rows.filter((row) => row.status === "cannot open").length;
    return {
      ok: true,
      name: found.name,
      wouldOpen: rows.filter((row) => row.status === "would open").length,
      alreadyOpen: rows.filter((row) => row.status === "already open").length,
      cannotOpen: bad,
      items: rows,
      ...withParts(s.tidyParts(found.setup.with)),
      note: "Nothing was opened.",
    };
  },
  launch_setup: launch,
  close_setup: close,
  rename_setup: (input) => {
    const found = pick(input);
    if (!found.ok) return found;
    const to = s.cleanName(input.to);
    if (!to) return fail("Give the new name (letters, digits and spaces, up to 48).");
    const taken = Object.keys(found.setups).find(
      (key) => key !== found.name && key.toLowerCase() === to.toLowerCase(),
    );
    if (taken) return fail(`A setup named "${taken}" is there already.`, { exists: true });
    if (input.probe) return { ok: true, probe: true, would: "rename", from: found.name, to };
    // The order of the list stays as it was.
    const setups = Object.fromEntries(
      Object.entries(found.setups).map(([key, setup]) => [key === found.name ? to : key, setup]),
    );
    save(input, setups);
    return { ok: true, from: found.name, name: to };
  },
  delete_setup: (input) => {
    const found = pick(input);
    if (!found.ok) return found;
    if (input.probe) return { ok: true, probe: true, would: "delete", name: found.name };
    const { [found.name]: gone, ...rest } = found.setups;
    save(input, rest);
    return {
      ok: true,
      deleted: found.name,
      items: (gone.items || []).map(s.show),
      note: "Only the saved list is gone; no app or file was touched.",
    };
  },
  export_import: (input, ctx) =>
    input.mode === "import"
      ? importSetups(input, ctx)
      : input.mode === "export"
        ? exportSetups(input, ctx)
        : fail("mode is export or import."),
};

/** These read the saved list, may wait for Windows, and write it back. One at a time, so none loses another's work. */
const WRITERS = new Set(["capture", "save_setup", "rename_setup", "delete_setup", "export_import"]);
let turn = Promise.resolve();
function inTurn(work) {
  const mine = turn.then(work);
  turn = mine.catch(() => {});
  return mine;
}

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  try {
    const work = async () => ACTIONS[name](params, ctx || {});
    return await (WRITERS.has(name) ? inTurn(work) : work());
  } catch (error) {
    return fail(String((error && error.message) || error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), cleanEnv };

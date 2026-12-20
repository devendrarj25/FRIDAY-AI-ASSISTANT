// FRIDAY · tools/network/downloads · Downloads Manager
//
// A download queue: add a file from a public web address (asking first), watch it, pause, resume or cancel it, check
// a file's SHA-256, open its folder, and keep a short history. Downloads use FRIDAY's own resumable downloader
// (electron/resilient-download.cjs: the Windows proxy and certificates, retries, resume from the `.part` file,
// parallel pieces for a large file), or aria2 when the owner asks for it and the Install Manager has put it on this PC.
// Every hop of the address is checked so nothing is fetched from this PC or the local network (aria2 gets the address
// the checked hops ended at); a finished file gets the Windows
// "downloaded from the internet" mark (Mark of the Web), and a program or script is flagged. Each download is a
// toolkit job: Stop everything stops it and keeps what arrived, so it can be resumed. `web#download` stays the
// one-shot download; this toolkit is the queue.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const TITLE = "Downloads Manager";
const TOOLKIT_ID = "tools/network/downloads";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const AV_RUN = path.join(__dirname, "..", "..", "media", "av-studio", "lib", "run.cjs");
const ARIA2 = { bin: "aria2c", catalogId: "aria2" };
const HISTORY_MAX = 200;
/** Extensions Windows runs or opens as code: such a file is flagged, never opened by FRIDAY. */
const RUNNABLE = new Set([
  ".exe",
  ".msi",
  ".msix",
  ".appx",
  ".bat",
  ".cmd",
  ".com",
  ".scr",
  ".ps1",
  ".psm1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".hta",
  ".jar",
  ".lnk",
  ".reg",
  ".cpl",
  ".dll",
  ".sys",
]);

/** A safe file name: from `name`, else the address's last path part, else download.bin. */
function fileNameFor(url, name) {
  let candidate = String(name || "").trim();
  if (!candidate) {
    try {
      candidate = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    } catch {
      candidate = "";
    }
  }
  candidate = candidate
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(candidate)) candidate = `_${candidate}`;
  return candidate || "download.bin";
}

/** "name.ext", then "name (1).ext", … — never an existing file or one already in the queue. */
function freeName(dir, name, taken = new Set()) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 1000; i += 1) {
    const candidate = path.join(dir, i ? `${base} (${i})${ext}` : name);
    if (!fs.existsSync(candidate) && !fs.existsSync(`${candidate}.part`) && !taken.has(candidate))
      return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", resolve)
      .on("error", reject);
  });
  return hash.digest("hex");
}

/** Windows' own mark on a file from the internet (Zone 3), so SmartScreen and Office treat it as downloaded. */
function markOfTheWeb(file, url, platform = process.platform) {
  if (platform !== "win32") return false;
  try {
    let host = "";
    try {
      const u = new URL(url);
      host = `${u.protocol}//${u.host}/`;
    } catch {
      host = "";
    }
    fs.writeFileSync(
      `${file}:Zone.Identifier`,
      `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${host || "about:internet"}\r\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/** aria2c arguments: resume (-c), no overwrite, no renaming, a few connections, quiet console. */
function aria2Args(url, dir, name) {
  return [
    "-c",
    "-x",
    "4",
    "-s",
    "4",
    "--allow-overwrite=false",
    "--auto-file-renaming=false",
    "--console-log-level=warn",
    "--summary-interval=0",
    "--file-allocation=none",
    "-d",
    dir,
    "-o",
    name,
    "--",
    url,
  ];
}

function create(deps = {}) {
  const runtime = () => deps.runtime || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const platform = () => deps.platform || process.platform;
  /** null when the address may be fetched, else why not (the runtime's SSRF check: no PC or LAN address, DNS too). */
  const checkUrl = (url) => runtime().checkUrl(url);
  const jobsOf = (ctx) => {
    if (ctx?.services?.jobs) return ctx.services.jobs;
    if (deps.jobs) return deps.jobs;
    try {
      return require(path.join(ELECTRON, "toolkit-jobs.cjs"));
    } catch {
      return null;
    }
  };
  /** The downloader: { download({url, dest, signal, onProgress, expectedBytes}) → {ok, file, bytes, error, cancelled} }. */
  const builtin = () =>
    deps.downloader || {
      download: (options) => {
        const resilient = require(path.join(ELECTRON, "resilient-download.cjs"));
        const { fetchCompat } = require(path.join(ELECTRON, "net-fetch.cjs"));
        return resilient.downloadToFile({ ...options, fetchImpl: checkedFetch, segments: true });
      },
    };

  /**
   * Every hop is checked, so a redirect cannot lead into the local network. A request may never follow a redirect
   * on its own (that hop would go unchecked): "follow" becomes "error", and the downloader walks redirects itself.
   */
  async function checkedFetch(url, init = {}) {
    const problem = await checkUrl(url);
    if (problem) throw Object.assign(new Error(problem), { fatal: true });
    const fetchImpl = deps.fetch || require(path.join(ELECTRON, "net-fetch.cjs")).fetchCompat;
    return fetchImpl(url, { ...init, redirect: init.redirect === "manual" ? "manual" : "error" });
  }

  /** The address aria2 is given: where the checked hops end (aria2 cannot check a hop itself). */
  async function finalAddress(url) {
    const follow =
      deps.followRedirects ||
      require(path.join(ELECTRON, "resilient-download.cjs")).followRedirects;
    const controller = new AbortController();
    const track = { url: null };
    const res = await follow(url, { fetchImpl: checkedFetch, signal: controller.signal, track });
    try {
      await res?.body?.cancel?.();
    } catch {
      /* closed */
    }
    controller.abort();
    if (!track.url) throw new Error("The server hid where it redirects, so aria2 cannot be used.");
    if (res && res.status >= 400) throw new Error(`The server answered ${res.status}.`);
    return track.url;
  }

  /** The FRIDAY folder: main passes it as ctx.root (and fills input.root); "" when none is chosen. */
  const workspaceOf = (ctx, input) => String((ctx && ctx.root) || (input && input.root) || "");

  /** id → entry; this session's downloads (only these can be paused, resumed or cancelled). */
  const queue = new Map();
  let seq = 0;

  const historyFile = (root) =>
    path.join(String(root || ""), "cache", "toolkits", "downloads", "history.json");
  const readHistory = (root) => {
    try {
      const list = JSON.parse(fs.readFileSync(historyFile(root), "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const writeHistory = (root, list) => {
    const file = historyFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list.slice(0, HISTORY_MAX), null, 2));
    fs.renameSync(tmp, file);
  };

  const view = (e) => ({
    id: e.id,
    url: e.url,
    file: e.file,
    status: e.status,
    received: e.received,
    total: e.total || null,
    percent: e.total ? Math.min(100, Math.round((e.received / e.total) * 100)) : null,
    speedBps: e.status === "downloading" ? e.speedBps || 0 : 0,
    engine: e.engine,
    error: e.error || null,
    flagged: e.flagged || null,
    sha256: e.sha256 || null,
    verified: e.verified ?? null,
    startedAt: e.startedAt,
    finishedAt: e.finishedAt || null,
  });

  /** The "Running now" row shows how far a download is, at most twice a second. */
  function progress(e) {
    if (e.jobId == null || !e.jobs || typeof e.jobs.update !== "function") return;
    const t = Date.now();
    if (t - (e.reportedAt || 0) < 500) return;
    e.reportedAt = t;
    try {
      e.jobs.update(e.jobId, {
        received: e.received,
        total: e.total || null,
        speedBps: e.speedBps || 0,
      });
    } catch {
      /* progress is a nicety */
    }
  }

  function endJob(e) {
    if (e.jobId == null || !e.jobs) return;
    const { jobs, jobId } = e;
    e.jobId = null;
    try {
      jobs.end(jobId);
    } catch {
      /* already ended */
    }
  }

  /** What a cancelled download left behind (the queue's own partial files only). */
  function discardPartial(e) {
    for (const leftover of [`${e.file}.part`, `${e.file}.part.etag`, `${e.file}.aria2`])
      fs.rmSync(leftover, { force: true });
    if (e.engine === "aria2") fs.rmSync(e.file, { force: true });
  }

  async function settle(e, result) {
    e.handle = null;
    if (e.status === "cancelled") discardPartial(e); // the downloader has stopped writing by now
    if (e.status === "paused" || e.status === "cancelled") {
      endJob(e);
      return;
    }
    if (!result.ok) {
      e.status = "failed";
      e.error = String(result.error || "The download failed.").slice(0, 400);
    } else {
      e.received = result.bytes || e.received;
      e.total = e.total || e.received;
      e.flagged = RUNNABLE.has(path.extname(e.file).toLowerCase()) ? "program-or-script" : null;
      if (e.expectSha) {
        e.sha256 = await sha256File(e.file);
        e.verified = e.sha256 === e.expectSha;
        if (!e.verified) {
          fs.rmSync(e.file, { force: true });
          e.status = "failed";
          e.error = "The SHA-256 did not match, so the file was deleted.";
        }
      }
      if (e.status !== "failed") {
        e.motw = markOfTheWeb(e.file, e.url, platform());
        e.status = "done";
      }
    }
    e.finishedAt = new Date().toISOString();
    endJob(e);
    try {
      writeHistory(e.root, [view(e), ...readHistory(e.root).filter((h) => h.id !== e.id)]);
    } catch {
      /* the history is a convenience; the download itself is done */
    }
  }

  function launch(e) {
    e.status = "downloading";
    e.error = "";
    if (e.engine === "aria2") {
      const runner = deps.run || require(AV_RUN);
      const handle = runner.start(
        e.aria2Exe,
        aria2Args(e.fetchUrl || e.url, path.dirname(e.file), path.basename(e.file)),
        {
          timeoutMs: 12 * 60 * 60 * 1000,
        },
      );
      e.handle = { stop: () => handle.stop("stopped") };
      handle.done.then((got) => {
        const exists = fs.existsSync(e.file) && !fs.existsSync(`${e.file}.aria2`);
        return settle(
          e,
          exists && got.ok
            ? { ok: true, bytes: fs.statSync(e.file).size }
            : { ok: false, error: got.stderr.split(/\r?\n/).filter(Boolean).pop() || got.error },
        );
      });
      return;
    }
    const controller = new AbortController();
    e.handle = { stop: () => controller.abort() };
    Promise.resolve(
      builtin().download({
        url: e.url,
        dest: e.file,
        signal: controller.signal,
        expectedBytes: e.total || 0,
        phase: "Downloading",
        onProgress: (info) => {
          e.received = Number(info.received) || e.received;
          if (info.total && !info.totalEstimated) e.total = Number(info.total);
          e.speedBps = Number(info.speedBps) || 0;
          progress(e);
        },
      }),
    )
      .catch((error) => ({ ok: false, error: String(error?.message || error) }))
      .then((result) => settle(e, result));
  }

  function own(id) {
    const e = queue.get(String(id || ""));
    return e || null;
  }

  /** Each running download is a toolkit job; Stop everything stops it and keeps what arrived, so it can resume. */
  function register(e, ctx) {
    const jobs = jobsOf(ctx);
    if (!jobs) return null;
    try {
      e.jobs = jobs;
      e.jobId = jobs.start({
        toolkitId: TOOLKIT_ID,
        kind: "download",
        label: `Download ${path.basename(e.file)}`,
        meta: { id: e.id, url: e.url },
        stop: () => {
          if (e.status !== "downloading") return;
          e.status = "paused";
          e.error = "Stopped by Stop everything. Resume it when you want.";
          e.handle?.stop();
        },
      });
      return null;
    } catch (error) {
      return { ok: false, refused: true, error: String(error?.message || error) };
    }
  }

  const ACTIONS = {
    async add(input, ctx) {
      const problem = await checkUrl(input.url);
      if (problem) return { ok: false, error: problem };
      const ok = { url: new URL(String(input.url)).href };
      const root = workspaceOf(ctx, input);
      if (!root)
        return {
          ok: false,
          error: "No FRIDAY folder is selected. Choose the FRIDAY folder first.",
        };
      const dir = input.folder === "workspace" ? root : path.join(root, "downloads");
      const taken = new Set([...queue.values()].map((e) => e.file));
      const file = freeName(dir, fileNameFor(ok.url, input.name), taken);
      // The folder rules still apply (a read-only folder, FRIDAY's security folder).
      const allowed = runtime().resolveWrite({ ...(ctx || {}), root }, file);
      if (!allowed.ok) return allowed;
      const sha = input.sha256 ? String(input.sha256).trim().toLowerCase() : "";
      if (sha && !/^[0-9a-f]{64}$/.test(sha))
        return { ok: false, error: "A SHA-256 is 64 hexadecimal characters." };
      let engine = "builtin";
      let aria2Exe = null;
      let address = ok.url;
      // FRIDAY's own downloader checks every hop. aria2 follows redirects itself, so it is used only when asked, and
      // is given the address the checked hops ended at.
      if (input.engine === "aria2") {
        const missing = await runtime().need(ARIA2.bin, ARIA2.catalogId);
        if (missing) return { ok: false, ...missing };
        engine = "aria2";
        aria2Exe = ((await runtime().which(ARIA2.bin)) || {}).path || ARIA2.bin;
        if (!input.probe) {
          try {
            address = await finalAddress(ok.url);
          } catch (error) {
            return { ok: false, error: String(error?.message || error) };
          }
        }
      }
      if (input.probe) return { ok: true, probe: true, ready: true, file, engine };
      fs.mkdirSync(dir, { recursive: true });
      seq += 1;
      const e = {
        id: `dl-${Date.now().toString(36)}-${seq}`,
        url: ok.url,
        fetchUrl: address,
        file,
        root,
        engine,
        aria2Exe,
        status: "queued",
        received: 0,
        total: 0,
        expectSha: sha || null,
        startedAt: new Date().toISOString(),
      };
      const refused = register(e, ctx);
      if (refused) return refused;
      queue.set(e.id, e);
      launch(e);
      return {
        ok: true,
        ...view(e),
        note: "Downloading in the background. Ask for the list to see progress.",
      };
    },

    async list() {
      return { ok: true, downloads: [...queue.values()].map(view) };
    },

    async pause(input) {
      const e = own(input.id);
      if (!e)
        return {
          ok: false,
          error: "No download with that id was started by this toolkit in this session.",
        };
      if (e.status !== "downloading") return { ok: false, error: `That download is ${e.status}.` };
      e.status = "paused";
      e.handle?.stop();
      return { ok: true, ...view(e) };
    },

    async resume(input, ctx) {
      const e = own(input.id);
      if (!e)
        return {
          ok: false,
          error: "No download with that id was started by this toolkit in this session.",
        };
      if (e.status !== "paused" && e.status !== "failed")
        return { ok: false, error: `That download is ${e.status}.` };
      const refused = register(e, ctx);
      if (refused) return refused;
      launch(e);
      return { ok: true, ...view(e) };
    },

    async cancel(input) {
      const e = own(input.id);
      if (!e)
        return {
          ok: false,
          error: "No download with that id was started by this toolkit in this session.",
        };
      if (e.status === "done")
        return {
          ok: false,
          error: "That download has finished; delete the file in Files if you do not want it.",
        };
      const wasRunning = e.status === "downloading";
      e.status = "cancelled";
      e.handle?.stop();
      // What arrived so far is thrown away: now when nothing is writing, else once the downloader has stopped.
      if (!wasRunning) {
        endJob(e);
        discardPartial(e);
      }
      return { ok: true, ...view(e) };
    },

    async verify(input, ctx) {
      const expected = String(input.sha256 || "")
        .trim()
        .toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(expected))
        return { ok: false, error: "A SHA-256 is 64 hexadecimal characters." };
      const got = runtime().resolveRead(
        { ...(ctx || {}), root: workspaceOf(ctx, input) },
        String(input.path || ""),
      );
      if (!got.ok) return got;
      const target = got.path;
      if (!fs.existsSync(target) || !fs.statSync(target).isFile())
        return { ok: false, error: `File not found: ${input.path}` };
      const actual = await sha256File(target);
      return { ok: true, path: target, match: actual === expected, sha256: actual, expected };
    },

    async open_folder(input, ctx) {
      const e = input.id ? own(input.id) : null;
      if (input.id && !e) return { ok: false, error: "No download with that id in this session." };
      const shell =
        deps.shell ||
        (() => {
          try {
            return require("electron").shell;
          } catch {
            return null;
          }
        })();
      if (!shell || typeof shell.showItemInFolder !== "function")
        return { ok: false, error: "Opening a folder needs the FRIDAY desktop app." };
      const root = workspaceOf(ctx, input);
      if (!root && !e)
        return {
          ok: false,
          error: "No FRIDAY folder is selected. Choose the FRIDAY folder first.",
        };
      const downloads = path.join(root, "downloads");
      const target = e && fs.existsSync(e.file) ? e.file : downloads;
      if (input.probe) return { ok: true, probe: true, ready: true, target };
      if (target === downloads) {
        fs.mkdirSync(downloads, { recursive: true });
        const answer = await shell.openPath(downloads);
        return answer ? { ok: false, error: answer } : { ok: true, opened: downloads };
      }
      shell.showItemInFolder(target);
      return { ok: true, shown: target };
    },

    async history(input, ctx) {
      const limit = Math.max(1, Math.min(HISTORY_MAX, Number(input.limit) || 20));
      const root = workspaceOf(ctx, input);
      return { ok: true, history: root ? readHistory(root).slice(0, limit) : [] };
    },

    async clear_finished(input, ctx) {
      const root = workspaceOf(ctx, input);
      let removed = 0;
      for (const [id, e] of queue) {
        if (["done", "failed", "cancelled"].includes(e.status)) {
          queue.delete(id);
          removed += 1;
        }
      }
      const before = root ? readHistory(root) : [];
      const kept = before.filter((h) => !["done", "failed", "cancelled"].includes(h.status));
      const cleared = before.length - kept.length;
      if (cleared) writeHistory(root, kept);
      return {
        ok: true,
        removed,
        historyCleared: cleared,
        note: "Only the list is cleared; downloaded files stay.",
      };
    },
  };

  /** run({ action, ...params }, ctx) — one toolkit, many actions. */
  async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
      return {
        ok: false,
        error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
      };
    try {
      return await ACTIONS[name](params, ctx);
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  }

  return { run, actions: Object.keys(ACTIONS) };
}

const shipped = create();

module.exports = {
  run: shipped.run,
  actions: shipped.actions,
  create,
  fileNameFor,
  freeName,
  aria2Args,
  markOfTheWeb,
  RUNNABLE,
};

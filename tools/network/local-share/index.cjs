// FRIDAY · tools/network/local-share · Local Share
//
// A file from this PC to a phone, or from a phone to this PC, over the home Wi-Fi: no cable, no cloud, no app. The
// owner turns the two sharing actions on himself (they open a port) and approves each share. A share listens on one
// home-network address, only on a network Windows calls private, under a random link that ends after one download of
// each file, after ten minutes, with share_stop, with Stop everything or when FRIDAY closes. What arrives is saved,
// marked as downloaded and never opened.

const fs = require("node:fs");
const path = require("node:path");
const { find, isHome } = require("./lib/address.cjs");
const { openShare } = require("./lib/server.cjs");
const { size } = require("./lib/pages.cjs");
const { startJob, jobsOf } = require("../../system/windows-repair/lib/long-job.cjs");

const TITLE = "Local Share";
const TOOLKIT_ID = "tools/network/local-share";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const QR = path.join(__dirname, "..", "..", "data", "generators", "lib");
const EXPIRY_MS = 10 * 60_000;
const MAX_BYTES = 2 * 1024 ** 3;
const MAX_FILES = 20;
const MAX_SHARES = 3;

/** Shares open now, by job id. */
const shares = new Map();

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const depsOf = (ctx) => (ctx && ctx.deps) || {};
const platformOf = (ctx) => depsOf(ctx).platform || process.platform;
const rootOf = (input, ctx) => String((ctx && ctx.root) || input.root || "");
const scoped = (input, ctx) => ({ ...ctx, root: rootOf(input, ctx) || undefined });

/** The home address to share on, or why not. A public network, or one Windows cannot name, is refused. */
async function homeAddress(ctx) {
  const found = await find(depsOf(ctx));
  if (!found)
    return {
      ok: false,
      error:
        "This PC is not on a home network right now. Connect it to the same Wi-Fi as the phone.",
    };
  if (platformOf(ctx) === "win32") {
    const net = await runtime(ctx).runPowerShell(
      path.join(__dirname, "ps", "net.ps1"),
      { address: found.address },
      { timeoutMs: 30_000 },
    );
    if (!net.ok || !/^(private|domain)/i.test(String(net.category)))
      return {
        ok: false,
        publicNetwork: true,
        error: net.ok
          ? `Windows treats “${net.name}” as a public network, so FRIDAY does not share on it. On your own Wi-Fi, set it to Private in Settings, Network & internet.`
          : "Windows did not say whether this network is private, so FRIDAY does not share on it.",
      };
  }
  return { ok: true, ...found };
}

/** The free name in a folder: "photo.jpg", "photo (1).jpg", … */
function freeName(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 1000; i += 1) {
    const file = path.join(dir, i ? `${base} (${i})${ext}` : name);
    if (!fs.existsSync(file)) return file;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

function qrOf(url, root) {
  const { encode } = require(path.join(QR, "qr-encode.cjs"));
  const { qrPng, qrSvg } = require(path.join(QR, "render.cjs"));
  const code = encode(url, { ecc: "M" });
  let file = null;
  if (root) {
    try {
      const dir = path.join(root, "cache", "toolkits", "local-share");
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, `qr-${process.pid}-${Date.now().toString(36)}.png`);
      fs.writeFileSync(file, qrPng(code.modules));
    } catch {
      file = null; // the link itself is still in the answer
    }
  }
  return { svg: qrSvg(code.modules), file };
}

/** Shows the QR picture in the PC's picture viewer; true only when Windows took it. */
async function showQr(file, ctx) {
  let open = depsOf(ctx).openPath;
  if (open === undefined) {
    try {
      const { shell } = require("electron");
      open =
        shell && typeof shell.openPath === "function" ? (target) => shell.openPath(target) : null;
    } catch {
      open = null;
    }
  }
  if (!open || !file) return false;
  try {
    return !(await open(file));
  } catch {
    return false;
  }
}

const left = (share, now = Date.now()) => Math.max(0, Math.ceil((share.until - now) / 1000));

/** Opens one share as a job. The job exists before the port does: a halted FRIDAY opens nothing. */
async function begin(input, ctx, { mode, label, options, answer }) {
  const full = () =>
    shares.size >= MAX_SHARES
      ? { ok: false, error: `${MAX_SHARES} shares are open already. Stop one first.` }
      : null;
  if (full()) return full();
  const home = await homeAddress(ctx);
  if (!home.ok) return home;
  // Others may have opened while Windows was asked about the network.
  if (full()) return full();
  const jobs = jobsOf(ctx);
  const expiryMs = depsOf(ctx).expiryMs || EXPIRY_MS;
  const share = {
    mode,
    label,
    until: Date.now() + expiryMs,
    server: null,
    stopped: null,
    qr: null,
    timer: null,
  };
  let id;
  try {
    id = startJob(jobs, ["share", "media"], {
      toolkitId: TOOLKIT_ID,
      label,
      meta: { until: share.until },
      stop: (reason) => {
        share.stopped = reason || "stopped";
        if (share.server) share.server.close(share.stopped);
      },
    });
  } catch (error) {
    return {
      ok: false,
      ...(error.halted ? { halted: true } : {}),
      error: String(error.message || error),
    };
  }
  const forget = () => {
    clearTimeout(share.timer);
    shares.delete(id);
    jobs.end(id);
    if (share.qr) fs.rm(share.qr, { force: true }, () => {});
  };
  shares.set(id, share);
  try {
    const { afterEnd, ...rest } = options;
    share.server = await openShare({
      address: home.address,
      mode,
      allowPeer: depsOf(ctx).isHome || isHome,
      ...rest,
      onChange: (state) =>
        jobs.update(id, {
          sent: state.files.filter((file) => file.doneAt).length,
          received: state.received.length,
        }),
      onEnd: (reason) => {
        const state = share.server ? share.server.state : { files: [], received: [] };
        forget();
        if (afterEnd) afterEnd(reason, state);
      },
    });
  } catch (error) {
    forget();
    return { ok: false, error: `The share could not be opened: ${error.message || error}` };
  }
  if (share.stopped) {
    share.server.close(share.stopped);
    return { ok: false, stopped: true, error: "The share was stopped before it opened." };
  }
  share.timer = setTimeout(
    () => share.server.close("time is up"),
    Math.max(0, share.until - Date.now()),
  );
  if (share.timer.unref) share.timer.unref();
  const qr = qrOf(share.server.url, rootOf(input, ctx));
  share.qr = qr.file;
  return {
    ok: true,
    id,
    link: share.server.url,
    svg: qr.svg,
    ...(qr.file ? { qrFile: qr.file } : {}),
    qrOnScreen: input.showQr === false ? false : await showQr(qr.file, ctx),
    network: home.adapter,
    endsAt: new Date(share.until).toISOString(),
    ...answer,
    note: "Only on your own Wi-Fi, for ten minutes at most. If Windows asks about the firewall, allow private networks only; the phone cannot connect otherwise. The transfer is not encrypted on the Wi-Fi itself.",
  };
}

async function shareFile(input, ctx) {
  const names = [input.path, ...(input.more || [])];
  if (names.length > MAX_FILES)
    return { ok: false, error: `At most ${MAX_FILES} files in one share.` };
  const files = [];
  let total = 0;
  for (const name of names) {
    const checked = runtime(ctx).resolveRead(scoped(input, ctx), name);
    if (!checked.ok) return checked;
    let real;
    let stat;
    try {
      real = fs.realpathSync(checked.path);
      stat = fs.statSync(real);
    } catch {
      return { ok: false, error: `“${name}” does not exist.` };
    }
    if (!stat.isFile())
      return {
        ok: false,
        error: `“${path.basename(checked.path)}” is a folder. Pack it into a zip first, then share the zip.`,
      };
    if (files.some((file) => file.path === real)) continue;
    total += stat.size;
    files.push({
      path: real,
      name: path.basename(checked.path),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    });
  }
  if (total > MAX_BYTES)
    return {
      ok: false,
      error: `These files are ${size(total)} together; one share takes ${size(MAX_BYTES)}.`,
    };
  if (input.probe)
    return { ok: true, probe: true, would: "share", files: files.map((file) => file.name) };
  const what = files.length === 1 ? files[0].name : `${files.length} files`;
  return begin(input, ctx, {
    mode: "send",
    label: `Sharing ${what}`,
    options: { files },
    answer: {
      files: files.map((file) => ({ name: file.name, size: size(file.size) })),
      meaning: `Point the phone's camera at the QR code, or open the link, to get ${what}. Each file can be downloaded once.`,
    },
  });
}

async function receiveFile(input, ctx) {
  const rt = runtime(ctx);
  const dir = rt.resolveWrite(scoped(input, ctx), input.folder || "downloads");
  if (!dir.ok) return dir;
  if (input.probe) return { ok: true, probe: true, would: "receive files", folder: dir.path };
  fs.mkdirSync(dir.path, { recursive: true });
  const place = (name, bytes) => {
    const at = rt.resolveWrite(scoped(input, ctx), freeName(dir.path, name));
    if (!at.ok) return { ok: false, error: "this name is not allowed" };
    try {
      const disk = fs.statfsSync(dir.path);
      if (Number(disk.bavail) * Number(disk.bsize) < bytes + 64 * 1024 ** 2)
        return { ok: false, error: "the PC's drive is full" };
    } catch {
      /* a drive that does not say its free space is tried */
    }
    return at;
  };
  const windows = platformOf(ctx) === "win32";
  return begin(input, ctx, {
    mode: "receive",
    label: "Receiving files from a phone",
    options: {
      place,
      maxBytes: depsOf(ctx).maxBytes || MAX_BYTES,
      maxFiles: input.count || MAX_FILES,
      afterSave: (file) => {
        // Windows' own "from another device" mark, so it warns before a program that arrived this way runs.
        if (!windows) return;
        try {
          fs.writeFileSync(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
        } catch {
          /* a drive without streams keeps no mark */
        }
      },
      afterEnd: (reason, state) => {
        const notify = ctx && ctx.services && ctx.services.notify;
        if (notify && state.received.length)
          notify(
            "Files arrived",
            `${state.received.length} file${state.received.length === 1 ? "" : "s"} from the phone: ${dir.path}`,
          );
      },
    },
    answer: {
      folder: dir.path,
      meaning: `Point the phone's camera at the QR code, or open the link, and choose the files. They land in ${dir.path}.`,
    },
  });
}

/** One open share without its link: the link is the key, and status may be read by a model. */
const view = ([id, share]) => {
  const state = share.server ? share.server.state : { files: [], received: [], active: 0 };
  return {
    id,
    what: share.label,
    secondsLeft: left(share),
    transferring: state.active > 0,
    ...(share.mode === "send"
      ? {
          files: state.files.map((file) => ({
            name: file.name,
            downloaded: Boolean(file.doneAt),
            ...(file.error ? { problem: file.error } : {}),
          })),
        }
      : {
          received: state.received.map((file) => ({
            name: file.name,
            size: size(file.size),
            path: file.path,
          })),
        }),
  };
};

const ACTIONS = {
  share_file: shareFile,
  receive_file: receiveFile,
  share_status: async () => {
    const open = [...shares].map(view);
    return {
      ok: true,
      count: open.length,
      shares: open,
      meaning: open.length
        ? `${open.length} share${open.length === 1 ? " is" : "s are"} open.`
        : "Nothing is shared right now, and no port is open.",
      untrusted: true,
    };
  },
  share_stop: async (input, ctx) => {
    const ids = input.id ? [String(input.id)] : [...shares.keys()];
    const known = ids.filter((id) => shares.has(id));
    if (input.id && !known.length) return { ok: false, error: "No open share has that id." };
    if (input.probe) return { ok: true, probe: true, would: "stop sharing", count: known.length };
    const jobs = jobsOf(ctx);
    for (const id of known) {
      const share = shares.get(id);
      // The job list calls the share's stop; a share whose job is gone is closed here.
      if (!jobs.stop(id) && share && share.server) share.server.close("stopped");
    }
    return {
      ok: known.every((id) => !shares.has(id)),
      stopped: known.length,
      meaning: known.length
        ? "Sharing has stopped and the port is closed."
        : "Nothing was being shared.",
    };
  },
};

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
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };

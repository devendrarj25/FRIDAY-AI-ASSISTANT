// FRIDAY · tools/system/file-safety · File Safety
//
// "Is this file safe?" answered with evidence: its real type, tricks in its name, where it was downloaded from, its
// digital signature and a Microsoft Defender scan of exactly that path. Also Defender's state, a quick scan, its
// history and definitions, and Windows restore points. Purely defensive: nothing here turns protection off, adds an
// exclusion or opens the file. A scan is a toolkit job, so Stop and Stop everything end it.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const look = require("./lib/look.cjs");
const long = require("../windows-repair/lib/long-job.cjs");

const TITLE = "File Safety";
const TOOLKIT_ID = "tools/system/file-safety";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const HOUR = 60 * 60_000;

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const nowOf = (ctx) => (ctx && ctx.deps && ctx.deps.now ? ctx.deps.now() : Date.now());
const isWindows = (ctx) => platformOf(ctx) === "win32";

const ps = (ctx, params, timeoutMs = 60_000) =>
  runtime(ctx).runPowerShell(path.join(__dirname, "ps", "safety.ps1"), params, { timeoutMs });

/** The checked path of one existing file (or, for a scan, a folder). */
function target(input, ctx, { folder = false } = {}) {
  const checked = runtime(ctx).resolveRead({ ...ctx, root: ctx.root || input.root }, input.path);
  if (!checked.ok) return checked;
  let stat;
  try {
    stat = fs.statSync(checked.path);
  } catch {
    return { ok: false, error: `“${input.path}” does not exist.` };
  }
  if (stat.isDirectory() && !folder)
    return { ok: false, error: "That is a folder. Name one file; scan_path takes a folder." };
  if (!stat.isDirectory() && !stat.isFile())
    return { ok: false, error: "That is not an ordinary file." };
  return { ok: true, path: checked.path, stat };
}

/** The download mark lives in a second stream of the file (NTFS only). */
function markOf(file) {
  try {
    return look.readMark(fs.readFileSync(`${file}:Zone.Identifier`, "latin1"));
  } catch {
    return null;
  }
}

async function readHead(file, size = 4096) {
  const handle = await fs.promises.open(file, "r");
  try {
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function signatureOf(ctx, file) {
  const out = await ps(ctx, { op: "signature", path: file });
  return out.ok ? look.readSignature(out) : null;
}

async function inspect(input, ctx) {
  const file = target(input, ctx);
  if (!file.ok) return file;
  const name = path.basename(file.path);
  const { ext, tricks } = look.nameTricks(name);
  const [head, hash, signature] = await Promise.all([
    readHead(file.path),
    sha256(file.path),
    isWindows(ctx) ? signatureOf(ctx, file.path) : null,
  ]);
  const real = look.sniff(head, ext);
  const mark = markOf(file.path);
  return {
    ok: true,
    path: file.path,
    name,
    bytes: file.stat.size,
    realType: real.type,
    fitsItsEnding: real.fits,
    runsCode: look.RUNS.has(ext) || real.program,
    signature: signature || { state: "not checked", meaning: "The signature was not checked." },
    origin: mark || { from: null, meaning: "Windows has no download mark on it." },
    sha256: hash,
    ...look.verdict({ ext, tricks, real, signature, mark }),
    untrusted: true,
  };
}

/** One Defender scan as a job. `kind` is path or quick. */
function scan(ctx, { kind, file, label }) {
  return long.runLong(ctx, {
    toolkitId: TOOLKIT_ID,
    key: kind === "path" ? "scan_path" : "quick_scan",
    lane: "scan",
    label,
    tell: (result) => result.meaning,
    work: async (files) => {
      const out = await ps(ctx, { op: "scan", kind, path: file, cancel: files.cancel }, 3 * HOUR);
      if (out.noDefender)
        return {
          ok: false,
          error: "Microsoft Defender is not on this PC. Scan with the antivirus you use.",
        };
      if (!out.ok) return { ok: false, error: out.error || "The scan did not run." };
      const found = look.readScan(out);
      if (found.state === "failed") return { ok: false, error: found.why };
      const recorded = look.readThreats(out.threats || []);
      const base = { seconds: out.seconds ?? null, ...(file ? { path: file } : {}) };
      if (found.state === "threats")
        return {
          ok: true,
          ...base,
          clean: false,
          threats: found.threats,
          files: found.files,
          meaning:
            kind === "path"
              ? `Microsoft Defender found ${found.threats.join(", ")}. Do not open it; delete it. The file was left as it is.`
              : `Microsoft Defender found ${found.threats.join(", ")}. Open Windows Security to finish removing it.`,
        };
      return {
        ok: true,
        ...base,
        clean: recorded.length === 0,
        ...(recorded.length ? { threats: recorded } : {}),
        meaning: recorded.length
          ? `The scan finished and Microsoft Defender dealt with ${recorded.length} threat${recorded.length === 1 ? "" : "s"}.`
          : "Microsoft Defender found no threats.",
      };
    },
  });
}

const POINT_TYPES = {
  0: "program installed",
  1: "program removed",
  10: "driver installed",
  12: "settings changed",
};
const pointRow = (row) => ({
  ...(row.id != null ? { id: row.id } : {}),
  description: String(row.description || "").slice(0, 200),
  time: row.time || null,
  ...(row.type != null ? { reason: POINT_TYPES[row.type] || "other" } : {}),
});
const newestFirst = (points) =>
  [points]
    .flat()
    .filter(Boolean)
    .map(pointRow)
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));

const PROTECTION_OFF =
  "System protection is off on this PC. Turn it on first: search Windows for “Create a restore point”, choose drive C:, Configure, Turn on system protection.";

const ACTIONS = {
  inspect_file: inspect,
  verify_signature: async (input, ctx) => {
    const file = target(input, ctx);
    if (!file.ok) return file;
    const out = await ps(ctx, { op: "signature", path: file.path });
    return out.ok ? { ok: true, path: file.path, ...look.readSignature(out) } : out;
  },
  where_from: async (input, ctx) => {
    const file = target(input, ctx);
    if (!file.ok) return file;
    const mark = markOf(file.path);
    if (!mark)
      return {
        ok: true,
        path: file.path,
        marked: false,
        meaning:
          "Windows has no download mark on this file. It was made on this PC, unpacked by a program that drops the mark, or the mark was removed.",
      };
    const site = mark.downloadedFrom || mark.page;
    return {
      ok: true,
      path: file.path,
      marked: true,
      ...mark,
      meaning: `It came from ${mark.from}${site ? `: ${new URL(site).host}` : ""}.`,
      untrusted: true,
    };
  },
  scan_path: async (input, ctx) => {
    const file = target(input, ctx, { folder: true });
    if (!file.ok) return file;
    if (input.probe) return { ok: true, probe: true, would: "scan", path: file.path };
    return scan(ctx, {
      kind: "path",
      file: file.path,
      label: `Scan of ${path.basename(file.path)}`,
    });
  },
  quick_scan: async (input, ctx) =>
    input.probe
      ? { ok: true, probe: true, would: "quick scan" }
      : scan(ctx, { kind: "quick", label: "Microsoft Defender quick scan" }),
  threat_history: async (input, ctx) => {
    const days = input.days || 90;
    const out = await ps(ctx, { op: "history", days, limit: input.limit || 50 });
    if (!out.ok) return out;
    const threats = look.readThreats(out.threats || []);
    const open = threats.filter((row) => row.open).length;
    return {
      ok: true,
      days,
      count: threats.length,
      needAttention: open,
      threats,
      source: out.source,
      meaning: threats.length
        ? `Microsoft Defender recorded ${threats.length} threat${threats.length === 1 ? "" : "s"} in ${days} days${open ? `; ${open} still need${open === 1 ? "s" : ""} you in Windows Security` : ""}.`
        : `Microsoft Defender has no threat on record for the last ${days} days that FRIDAY can read.`,
      untrusted: true,
    };
  },
  update_definitions: async (input, ctx) => {
    if (input.probe) return { ok: true, probe: true, would: "update virus definitions" };
    const out = await ps(ctx, { op: "update" }, 10 * 60_000);
    if (!out.ok)
      return {
        ok: false,
        error: `The virus definitions were not updated. ${out.error || ""}`.trim(),
      };
    return {
      ok: true,
      before: out.before,
      now: out.after,
      updatedAt: out.updatedAt || null,
      meaning:
        out.before === out.after
          ? `The virus definitions were already the newest (${out.after}).`
          : `The virus definitions went from ${out.before} to ${out.after}.`,
    };
  },
  protection_status: async (input, ctx) => {
    const out = await ps(ctx, { op: "status" });
    if (!out.ok) return out;
    const last = long.lastResults(ctx.root || input.root);
    const scans = ["quick_scan", "scan_path"].filter((key) => last[key]);
    return {
      ...look.readStatus(out, nowOf(ctx)),
      ...(scans.length ? { lastScansByFriday: scans.map((key) => last[key]) } : {}),
    };
  },
  restore_points: async (input, ctx) => {
    const out = await ps(ctx, { op: "restore_points" });
    if (!out.ok) return out;
    const points = newestFirst(out.points);
    return {
      ok: true,
      exact: Boolean(out.exact),
      systemProtection: out.enabled == null ? "unknown" : out.enabled ? "on" : "off",
      count: points.length,
      points,
      meaning: out.exact
        ? points.length
          ? `There are ${points.length} restore points; the newest is “${points[0].description}”.`
          : "There is no restore point."
        : `Windows shows its exact list only to an administrator. ${
            points.length
              ? "This is the log of the points it made; the oldest may have been deleted since."
              : "Its log names no restore point."
          }`,
      ...(out.enabled === 0 ? { warning: PROTECTION_OFF } : {}),
    };
  },
  make_restore_point: async (input, ctx) => {
    const description = String(input.description || "").trim() || "FRIDAY restore point";
    if (input.probe) return { ok: true, probe: true, would: "make a restore point", description };
    return long.runLong(ctx, {
      toolkitId: TOOLKIT_ID,
      key: "restore_point",
      lane: "repair",
      label: "Making a restore point",
      tell: (result) => result.meaning,
      work: async (files) => {
        const out = await long.runAdmin(ctx, { op: "restore_point", description }, files);
        if (out.protectionOff) return { ok: false, error: PROTECTION_OFF };
        if (!out.ok)
          return {
            ok: false,
            ...(out.declined ? { declined: true } : {}),
            error: String(out.error || "Windows made no restore point.").slice(0, 500),
          };
        const points = newestFirst(out.points);
        if (!out.created)
          return {
            ok: false,
            points,
            error: `Windows made no new restore point: it allows one in 24 hours.${points.length ? ` The newest is “${points[0].description}” from ${points[0].time}.` : ""}`,
          };
        return {
          ok: true,
          point: points[0] || null,
          count: points.length,
          meaning: `The restore point “${description}” was made.`,
        };
      },
    });
  },
  unblock_file: async (input, ctx) => {
    const seen = await inspect(input, ctx);
    if (!seen.ok) return seen;
    if (seen.level === "danger")
      return {
        ok: false,
        refused: true,
        reasons: seen.reasons,
        error: `FRIDAY does not unblock this file: ${seen.reasons[0]}`,
      };
    if (!markOf(seen.path))
      return { ok: true, path: seen.path, changed: false, meaning: "This file is not blocked." };
    if (input.probe) return { ok: true, probe: true, would: "unblock", path: seen.path };
    const out = await ps(ctx, { op: "unblock", path: seen.path });
    if (!out.ok) return out;
    if (markOf(seen.path))
      return { ok: false, path: seen.path, error: "Windows kept the download mark on this file." };
    return {
      ok: true,
      path: seen.path,
      changed: true,
      reasons: seen.reasons,
      meaning: "The download mark is gone, so Windows no longer warns before opening this file.",
    };
  },
};

/** These read the file itself and work on any system; the others need Windows. */
const ANY_OS = new Set(["inspect_file", "where_from"]);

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
  if (!ANY_OS.has(name) && !isWindows(ctx))
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };

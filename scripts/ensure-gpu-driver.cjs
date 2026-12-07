#!/usr/bin/env node
"use strict";
/**
 * The NVIDIA display driver, installed by setup when the owner's PC needs it (decision of the owner, 2026-12-06). Every rule
 * of WHETHER a driver is wanted lives in electron/gpu-driver.cjs (floors in config/gpu-driver-floors.json) and reaches this
 * script as the plan's `gpu-driver` row (electron/plan-platform.cjs); this script only carries it out.
 *
 *   node scripts/ensure-gpu-driver.cjs [--admin 0|1] [--result <file>]
 *
 * It installs only when ALL of these hold: Windows, an NVIDIA card whose driver is missing or below the floor, not an OEM
 * (PC maker) laptop driver, an elevated window, a reachable network and a line that is not metered. In every other case it
 * prints one true notice with the vendor page and installs nothing. AMD and Intel are always notice only (the plan prints
 * their line). A driver never fails setup: a failed or refused install is a notice with the cause and the manual page
 * (FRIDAY_SETUP_STRICT=1 is handled by the caller, which turns a notice into a stop).
 *
 * Steps: one consent line, a system restore point (Checkpoint-Computer, DEVICE_DRIVER_INSTALL), the newest driver of THIS
 * card from NVIDIA's own lookup service (nvidia.com Download API for the product id, gfwsl.geforce.com AjaxDriverService for
 * the file), a download over HTTPS from NVIDIA hosts only with the shared live board row, an Authenticode check (Valid, signer
 * NVIDIA Corporation), a silent install of the display driver only (never -clean, never the NVIDIA app or GeForce
 * Experience), the exit-code map of gpu-driver.cjs, a resume marker and a ledger and inventory record, a forgotten PC record
 * so the next measurement sees the new driver, and the plan's driver row read again. A restart is never forced.
 *
 * Exit codes: 0 nothing to do or done, 10 done and a restart is needed, 20 a notice (the line is in the --result file).
 * UNVERIFIED on Windows: the lookup endpoints (read 2026-12-06 from NVIDIA's pages), the silent switches (community and
 * packaging documentation, not an NVIDIA specification) and the whole install; tests inject every probe.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const LEDGER_ID = "driver:nvidia";
const NOTICE_ID = "runtime:gpu-driver";
const RESUME_FILE = "gpu-driver-resume.json";
const DOWNLOAD_HOST = /(^|\.)nvidia\.com$/i;
const SIGNER = /(^|,\s*)(CN|O)=NVIDIA Corporation(,|$)/i;
const WINDOWS_11 = 135;
const WINDOWS_10 = 57;

const LOOKUP_PRODUCTS = "https://www.nvidia.com/Download/API/lookupValueSearch.aspx?TypeID=3";
const lookupDriverUrl = (psid, pfid, osId) =>
  "https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/AjaxDriverService.php" +
  `?func=DriverManualLookup&psid=${psid}&pfid=${pfid}&osID=${osId}&languageCode=1033&beta=0&isWHQL=1` +
  "&dltype=-1&dch=1&upCRD=0&qnf=0&sort1=1&numberOfResults=1";

const gpuDriver = () => require("../electron/gpu-driver.cjs");
const normName = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/^nvidia\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

/** True for an https URL on a host of `hosts` (exact) or, with `pattern`, matching it. Never an IP, never plain http. */
function httpsHostOk(url, test) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && !u.username && !u.password && test(u.hostname);
  } catch {
    return false;
  }
}

/** `{ id, name, series }` rows of the NVIDIA product list (XML: <LookupValue ParentID=..><Name>..</Name><Value>..</Value>). */
function parseProducts(xml) {
  const out = [];
  const re =
    /<LookupValue\s+ParentID="(\d+)"\s*>\s*<Name>([^<]*)<\/Name>\s*<Value>(\d+)<\/Value>\s*<\/LookupValue>/g;
  for (let m = re.exec(String(xml || "")); m; m = re.exec(String(xml || ""))) {
    const name = m[2]
      .replace(/&amp;/g, "&")
      .replace(/&#39;|&apos;/g, "'")
      .trim();
    out.push({ series: m[1], id: m[3], name });
  }
  return out;
}

/** The product of a card name ("NVIDIA GeForce RTX 4060"): an exact name match only, never a guess. */
function findProduct(products, cardName) {
  const want = normName(cardName);
  if (!want) return null;
  return products.find((p) => normName(p.name) === want) || null;
}

/** The answer of AjaxDriverService (JSON, but tolerate a stray BOM): `{ version, url, bytes, name }` or null. */
function parseDriverAnswer(text) {
  try {
    const data = JSON.parse(String(text || "").replace(/^\uFEFF/, ""));
    const info = data?.IDS?.[0]?.downloadInfo;
    if (!info || String(info.Success) === "0") return null;
    const version = String(info.Version || "").trim();
    const url = decodeURIComponent(String(info.DownloadURL || "").trim());
    if (!/^\d{3}\.\d{2}$/.test(version) || !url) return null;
    const bytes = Number(String(info.DownloadURLFileSize || "").replace(/[^\d]/g, "")) || 0;
    return { version, url, bytes, name: String(info.Name || "") };
  } catch {
    return null;
  }
}

/** Authenticode answer to a verdict: only a Valid signature whose signer is NVIDIA Corporation passes. */
function signatureVerdict(sig) {
  const status = String(sig?.status || "");
  const subject = String(sig?.subject || "");
  if (status !== "Valid") return { ok: false, why: `the signature is ${status || "not readable"}` };
  if (!SIGNER.test(subject)) return { ok: false, why: `the signer is "${subject || "unknown"}"` };
  return { ok: true, why: "" };
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function defaultPowerShell(script, spawn = spawnSync) {
  const r = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 120000 },
  );
  return { code: r.status ?? 1, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

function defaultSignature(file, ps) {
  const r = ps(
    `$s=Get-AuthenticodeSignature -LiteralPath ${psQuote(file)}; ` +
      "@{status=[string]$s.Status;subject=[string]$s.SignerCertificate.Subject}|ConvertTo-Json -Compress",
  );
  try {
    return JSON.parse(r.out.trim());
  } catch {
    return { status: "", subject: "" };
  }
}

function defaultRestorePoint(ps) {
  const r = ps(
    "try { Checkpoint-Computer -Description 'FRIDAY: before the NVIDIA display driver' " +
      "-RestorePointType DEVICE_DRIVER_INSTALL -ErrorAction Stop; 'ok' } catch { 'fail: ' + $_.Exception.Message }",
  );
  const text = `${r.out}${r.err}`.trim();
  if (r.code === 0 && /^ok\b/m.test(text)) return { ok: true, why: "" };
  return { ok: false, why: text.replace(/^fail:\s*/m, "").split(/\r?\n/)[0] || "no answer" };
}

async function defaultFetchText(url) {
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(30000),
    headers: { "user-agent": "FRIDAY-setup" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

/** The shared download row (scripts/fetch-file.cjs): resolves true when the file is complete at `out`. */
function defaultDownload(url, out, label) {
  const r = spawnSync(
    process.execPath,
    [path.join(__dirname, "fetch-file.cjs"), "--url", url, "--out", out, "--label", label],
    { stdio: "inherit", windowsHide: true },
  );
  return r.status === 0 && fs.existsSync(out);
}

function findExtractor(env, exists) {
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(Boolean);
  return roots.map((r) => path.join(r, "7-Zip", "7z.exe")).find((p) => exists(p)) || "";
}

function defaultRun(file, args) {
  const r = spawnSync(file, args, { stdio: "ignore", windowsHide: true, timeout: 30 * 60 * 1000 });
  return r.error ? 1 : (r.status ?? 1);
}

function recordLedger(deps, state, extra = {}) {
  try {
    const ledger = deps.ledger || require("./setup-ledger.cjs");
    const opts = { root: deps.root };
    ledger.setItem(
      LEDGER_ID,
      {
        state,
        stage: "python-packages",
        kind: "driver",
        version: extra.version || "",
        reason: extra.reason || "",
        checkedAt: new Date().toISOString(),
        runId: String((deps.env || process.env).FRIDAY_RUN_ID || "").trim(),
      },
      opts,
    );
    if (state === "verified" || state === "reboot-required") {
      const sysroot = (deps.env || process.env).SystemRoot || "C:\\Windows";
      ledger.recordInventory(
        LEDGER_ID,
        {
          kind: "driver",
          version: extra.version || "",
          path: path.win32.join(sysroot, "System32", "nvapi64.dll"),
          home: "machine",
        },
        opts,
      );
    }
  } catch {
    /* the record only saves a later check */
  }
}

function resumePath(root) {
  return path.join(root, "runtime", RESUME_FILE);
}

/**
 * The whole step. Returns `{ outcome, exit, line, version }`; outcome is one of: not-applicable, ok, installed,
 * reboot-required, notice. `exit` is 0, 10 or 20. Never throws.
 *
 * deps: platform, env, root, admin (boolean, the caller's own word), plan() -> { row, facts }, replan() -> row, log,
 * fetchText(url), download(url, out, label) -> bool, signature(file) -> { status, subject }, powershell(script),
 * restorePoint() -> { ok, why }, run(file, args) -> exit code, extractor() -> 7z path or "", exists, tmpdir, forget(root),
 * ledger, now().
 */
async function ensureGpuDriver(deps = {}) {
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const log = deps.log || ((line) => process.stdout.write(`${line}\n`));
  const exists = deps.exists || fs.existsSync;
  const gd = gpuDriver();
  const notice = (line, extra = {}) => {
    recordLedger(deps, "failed", { reason: line, version: extra.version });
    return { outcome: "notice", exit: 20, line, ...extra };
  };
  try {
    if (platform !== "win32") return { outcome: "not-applicable", exit: 0, line: "" };
    const { row, facts } = await deps.plan();
    // A restart that was asked for earlier: the marker goes away once the PC reports a driver at or above the floor.
    const marker = resumePath(deps.root);
    if (row?.vendor === "nvidia" && row.state === "ok") {
      if (exists(marker)) {
        try {
          fs.rmSync(marker, { force: true });
        } catch {
          /* a stale marker is harmless */
        }
        log(`[FRIDAY] NVIDIA display driver ${row.installed || ""} is active after the restart.`);
        recordLedger(deps, "verified", { version: row.installed });
      }
      return { outcome: "ok", exit: 0, line: "" };
    }
    // AMD, Intel, no card, an unreadable version: the plan already prints its true notice line with the vendor page.
    if (!row || row.vendor !== "nvidia" || !["missing", "below-floor"].includes(row.state))
      return { outcome: "not-applicable", exit: 0, line: "" };

    const page = row.url || gd.loadFloors().vendorPages.nvidia;
    const manual = `Install the newest driver from ${page} and run npm run setup again.`;
    if (row.oemProtected)
      return notice(
        `NVIDIA driver ${row.installed || "missing"} on a PC maker (OEM) driver: FRIDAY does not replace it. Get it from the PC maker's support page.`,
      );
    const admin = typeof deps.admin === "boolean" ? deps.admin : facts?.admin === true;
    if (!admin)
      return notice(
        `NVIDIA driver ${row.installed || "missing"}, needs ${row.floor} or newer: installing a display driver needs an administrator window. ${manual}`,
      );
    const net = facts?.network || {};
    if (net.online === false || String(env.FRIDAY_OFFLINE || "").trim() === "1")
      return notice(
        `NVIDIA driver ${row.installed || "missing"}, needs ${row.floor} or newer: this PC is offline. ${manual}`,
      );
    if (net.metered === true)
      return notice(
        `NVIDIA driver ${row.installed || "missing"}, needs ${row.floor} or newer: this line is metered and the driver is a download of about a gigabyte. ${manual}`,
      );

    const fetchText = deps.fetchText || defaultFetchText;
    const ps = deps.powershell || ((script) => defaultPowerShell(script));
    const card = String(row.card || "");
    log(
      `[FRIDAY] Installing the newest NVIDIA display driver for ${card || "this card"} (now ${row.installed || "none"}, needs ${row.floor}): from nvidia.com, signature checked, a restore point first; Windows may need a restart afterwards.`,
    );

    // Resolve: product id from the card name, then the newest driver of that product.
    let found = null;
    try {
      const product = findProduct(parseProducts(await fetchText(LOOKUP_PRODUCTS)), card);
      if (!product)
        return notice(
          `NVIDIA driver ${row.installed || "missing"}: NVIDIA's lookup does not list "${card || "this card"}". ${manual}`,
        );
      const build = Number(facts?.os?.build || facts?.osBuild || 0);
      const osId = build && build < 22000 ? WINDOWS_10 : WINDOWS_11;
      found = parseDriverAnswer(await fetchText(lookupDriverUrl(product.series, product.id, osId)));
    } catch (err) {
      return notice(
        `NVIDIA driver ${row.installed || "missing"}: NVIDIA's lookup service did not answer (${String(err?.message || err).slice(0, 80)}). ${manual}`,
      );
    }
    if (!found || !httpsHostOk(found.url, (h) => DOWNLOAD_HOST.test(h)))
      return notice(
        `NVIDIA driver ${row.installed || "missing"}: NVIDIA's lookup gave no download from an nvidia.com host. ${manual}`,
      );
    const parsedNow = row.installed
      ? gd.parseDriverVersion(row.installed, "nvidia")
      : { ok: false };
    const { driverAtLeast } = require("../electron/cuda-tags.cjs");
    if (!driverAtLeast(found.version, row.floor))
      return notice(
        `NVIDIA's newest driver for ${card} is ${found.version}, below the ${row.floor} floor: nothing is installed. ${manual}`,
        { version: found.version },
      );
    if (parsedNow.ok && !driverAtLeast(found.version, parsedNow.version))
      return notice(
        `NVIDIA's newest driver ${found.version} is older than the installed ${parsedNow.version}: no driver is downgraded.`,
        { version: found.version },
      );

    // Restore point: a refusal (disabled, once per day limit) is said, and the install goes on.
    const restore = deps.restorePoint ? deps.restorePoint() : defaultRestorePoint(ps);
    log(
      restore.ok
        ? "[FRIDAY] Restore point created (DEVICE_DRIVER_INSTALL)."
        : `[FRIDAY] No restore point was made (${restore.why}); the install goes on.`,
    );

    const dir = fs.mkdtempSync(path.join(deps.tmpdir || os.tmpdir(), "friday-nvidia-"));
    const file = path.join(dir, path.basename(new URL(found.url).pathname) || "nvidia-driver.exe");
    const download = deps.download || defaultDownload;
    if (!download(found.url, file, `NVIDIA driver ${found.version}`))
      return notice(`NVIDIA driver ${found.version} could not be downloaded. ${manual}`, {
        version: found.version,
      });
    const sig = signatureVerdict(
      deps.signature ? deps.signature(file) : defaultSignature(file, ps),
    );
    if (!sig.ok) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* a temp folder */
      }
      return notice(`The downloaded NVIDIA driver was not installed: ${sig.why}. ${manual}`, {
        version: found.version,
      });
    }
    log(
      "[FRIDAY] NVIDIA driver signature is valid (NVIDIA Corporation); NVIDIA publishes no file digest for it.",
    );

    recordLedger(deps, "installing", { version: found.version });
    const run = deps.run || defaultRun;
    const silent = ["-s", "-noreboot", "-noeula", "-nofinish"];
    let code = null;
    const extractor = deps.extractor ? deps.extractor() : findExtractor(env, exists);
    if (extractor) {
      // Display driver only: unpack, then run NVIDIA's setup with the one component.
      const out = path.join(dir, "x");
      const unpacked = run(extractor, ["x", "-y", `-o${out}`, file]) === 0;
      const setup = path.join(out, "setup.exe");
      if (unpacked && exists(setup)) code = run(setup, [...silent, "Display.Driver"]);
    }
    // No extractor, a failed unpack or a failed component run: the whole package with the same silent switches.
    if (code === null || !gd.mapInstallerExit(code).ok) code = run(file, silent);
    const exit = gd.mapInstallerExit(code);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* a temp folder */
    }
    if (!exit.ok)
      return notice(`The NVIDIA driver installer answered ${code}; nothing changed. ${manual}`, {
        version: found.version,
      });

    (deps.forget || require("./prefetch-models.cjs").forgetPcRecord)(deps.root);
    const after = deps.replan ? await deps.replan() : null;
    const now = after?.installed || "";
    if (exit.rebootRequired) {
      try {
        fs.mkdirSync(path.dirname(marker), { recursive: true });
        fs.writeFileSync(
          marker,
          JSON.stringify(
            gd.makeResumeMarker({
              vendor: "nvidia",
              from: row.installed || "",
              target: found.version,
              step: "driver",
              exitCode: code,
              at: (deps.now ? deps.now() : new Date()).toISOString(),
            }),
          ),
        );
      } catch {
        /* setup continues from the ledger */
      }
      recordLedger(deps, "reboot-required", { version: found.version });
      const line = `NVIDIA driver ${found.version} is installed; restart Windows to use it, then run npm run setup again (it continues).`;
      log(`[FRIDAY] ${line}`);
      return { outcome: "reboot-required", exit: 10, line, version: found.version };
    }
    if (after && after.state && after.state !== "ok" && code !== 1638) {
      recordLedger(deps, "reboot-required", { version: found.version });
      const line = `NVIDIA driver installer finished (exit ${code}) but this PC still reports ${now || "the old driver"}: restart Windows, then run npm run setup again.`;
      log(`[FRIDAY] ${line}`);
      return { outcome: "reboot-required", exit: 10, line, version: found.version };
    }
    recordLedger(deps, "verified", { version: found.version });
    log(`[FRIDAY] NVIDIA display driver ${now || found.version} is installed and verified.`);
    return { outcome: "installed", exit: 0, line: "", version: found.version };
  } catch (err) {
    return notice(
      `The NVIDIA display driver step could not finish (${String(err?.message || err).slice(0, 120)}). Install it from ${gd.loadFloors().vendorPages.nvidia}.`,
    );
  }
}

/** The plan's driver row and facts, as setup reads them everywhere else (scripts/prefetch-models.cjs thisPcPlan). */
function defaultPlan(root) {
  const models = require("./prefetch-models.cjs");
  const read = async () => {
    const { plan, facts } = await models.thisPcPlan(root, {});
    return { row: (plan.platform || []).find((r) => r.id === "gpu-driver") || null, facts };
  };
  return { plan: read, replan: async () => (await read()).row };
}

async function main(argv = process.argv.slice(2)) {
  if (require.main === module) require("./live-console.cjs").installColorConsole();
  const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : "");
  const root = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
  const adminArg = at("--admin");
  const base = defaultPlan(root);
  const result = await ensureGpuDriver({
    root,
    admin: adminArg === "1" ? true : adminArg === "0" ? false : undefined,
    plan: base.plan,
    replan: base.replan,
  });
  const file = at("--result");
  if (file) {
    try {
      fs.writeFileSync(file, JSON.stringify({ ...result, id: NOTICE_ID }));
    } catch {
      /* the exit code still says what happened */
    }
  }
  return result.exit;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    () => process.exit(0),
  );
}

module.exports = {
  ensureGpuDriver,
  parseProducts,
  findProduct,
  parseDriverAnswer,
  signatureVerdict,
  httpsHostOk,
  lookupDriverUrl,
  LOOKUP_PRODUCTS,
  NOTICE_ID,
  LEDGER_ID,
  RESUME_FILE,
};

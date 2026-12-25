// FRIDAY · tools/system/windows-repair · lib/read-repair
//
// Pure reading of what the Windows repair tools say: DISM (asked for English), sfc (its own log lines first, because
// its console text follows the Windows language), the volume scan, device problem codes and the checkup rules.
"use strict";

/** Device Manager problem codes (Win32_PnPEntity.ConfigManagerErrorCode) in plain words. */
const DEVICE_CODES = {
  1: ["is not set up correctly", "Update its driver from the PC or device maker."],
  3: ["has a damaged driver, or the PC is low on memory", "Reinstall the driver."],
  10: ["cannot start", "Unplug and reconnect it, then update its driver."],
  12: [
    "cannot find free resources",
    "Disable another device it conflicts with, or update the BIOS.",
  ],
  14: ["needs a restart to work", "Restart the PC."],
  16: ["is only partly recognised", "Update its driver."],
  18: ["needs its driver installed again", "Reinstall the driver."],
  19: [
    "has damaged settings in the registry",
    "Uninstall the device in Device Manager and restart.",
  ],
  21: ["is being removed by Windows", "Restart the PC."],
  22: ["is switched off", "Enable it in Device Manager if you want to use it."],
  24: ["is not present or not working", "Check the connection, then update its driver."],
  28: [
    "has no driver",
    "Install the driver from the PC or device maker, or Windows Update (optional updates).",
  ],
  29: ["is switched off in the BIOS", "Enable it in the BIOS setup."],
  31: ["could not load its driver", "Update its driver."],
  32: ["has its driver service switched off", "Reinstall the driver."],
  33: ["cannot find which resources it needs", "Contact the device maker."],
  34: ["needs manual settings", "See the device's documentation."],
  35: ["is missing from the BIOS tables", "Update the BIOS from the PC maker."],
  36: ["has an interrupt conflict", "Check the BIOS setup."],
  37: ["has a driver that failed to start", "Reinstall the driver."],
  38: ["still has an old driver in memory", "Restart the PC."],
  39: ["has a damaged or missing driver", "Reinstall the driver."],
  40: ["has wrong driver settings", "Reinstall the driver."],
  41: ["has a driver loaded but no hardware behind it", "Check the connection."],
  42: ["is loaded twice", "Restart the PC."],
  43: ["reported a problem and was stopped", "Unplug and reconnect it, then update its driver."],
  44: ["was stopped by a program or service", "Restart the PC."],
  45: ["is not connected right now", "Connect it to use it."],
  46: ["is closing down with Windows", "Restart the PC."],
  47: ["is ready to be unplugged", "Unplug it and connect it again."],
  48: ["is blocked because its driver has known problems", "Get a newer driver from the maker."],
  49: ["cannot start because the registry is full", "Uninstall devices that are no longer used."],
  50: ["is waiting for another setting", "Restart the PC."],
  51: ["is waiting for another device", "Restart the PC if it stays that way."],
  52: ["has a driver without a valid signature", "Get a signed driver from the maker."],
  53: ["is reserved for the Windows debugger", "Nothing to do unless you need the device."],
  54: ["failed and is being reset", "Restart the PC."],
};
/** Switched off or unplugged by choice: told, but no fault. */
const DEVICE_BY_CHOICE = new Set([22, 45, 47, 53]);

function readDevices(rows) {
  const devices = (Array.isArray(rows) ? rows : [rows]).filter(Boolean).map((row) => {
    const code = Number(row.code);
    const [what, fix] = DEVICE_CODES[code] || [
      `reports problem code ${code}`,
      "Update its driver.",
    ];
    const name = String(row.name || "").trim() || "An unknown device";
    return {
      name,
      kind: row.kind || null,
      maker: row.maker || null,
      code,
      problem: `${name} ${what}.`,
      fix,
      fault: !DEVICE_BY_CHOICE.has(code),
    };
  });
  return devices.sort((a, b) => Number(b.fault) - Number(a.fault) || a.name.localeCompare(b.name));
}

const clean = (text) =>
  String(text || "")
    .replace(/\u0000/g, "")
    .replace(/^\uFEFF/, "");

/** The text without progress lines, for an owner who wants the tool's own words. */
const said = (text, lines = 6) =>
  clean(text)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !/\d\s*%/.test(line))
    .slice(-lines)
    .join(" ")
    .slice(0, 700);

const DISM_ERRORS = {
  "0x800f081f":
    "Windows could not find the files it needs for the repair. Check the internet connection and Windows Update, or repair from a Windows installation USB.",
  "0x800f0906":
    "Windows could not download the repair files. Check the internet connection and that Windows Update works.",
  "0x800f0907": "A company policy blocks downloading the repair files.",
  "0x800f0954": "This PC gets updates from a company server that does not offer the repair files.",
  "0x800f0831":
    "An earlier Windows update is incomplete. Install the waiting Windows updates first.",
  "0x80070002": "Windows could not find a file it needs for the repair.",
  740: "Administrator rights are needed.",
  1726: "The servicing service stopped. Restart the PC and try again.",
};

/** DISM /CheckHealth, /ScanHealth or /RestoreHealth (`mode` check, scan, repair) in one plain answer. */
function readImage(mode, { code, text }) {
  const body = clean(text);
  const restart = Number(code) === 3010 || /restart Windows|restart is required|reboot/i.test(body);
  const error = body.match(/Error:\s*(0x[0-9a-f]+|\d+)/i);
  const base = { mode, exitCode: code ?? null, restartNeeded: restart };
  if (error || (Number(code) !== 0 && Number(code) !== 3010)) {
    const id = error ? error[1].toLowerCase() : String(code);
    return {
      ok: false,
      ...base,
      errorCode: id,
      error: DISM_ERRORS[id] || `DISM ended with ${id}. ${said(body)}`.trim(),
    };
  }
  if (/component store cannot be repaired/i.test(body))
    return {
      ok: true,
      ...base,
      state: "beyond repair",
      meaning:
        "The Windows image is damaged beyond what this tool can repair. An in-place upgrade with the Windows installer keeps your files and fixes it.",
    };
  if (mode === "repair" && /restore operation completed successfully/i.test(body))
    return {
      ok: true,
      ...base,
      state: "repaired",
      meaning: "Windows checked and repaired its image. Run system_files_check next.",
      next: "system_files_check",
    };
  if (/component store is repairable/i.test(body))
    return {
      ok: true,
      ...base,
      state: "repairable",
      meaning: "The Windows image is damaged and can be repaired. Run image_repair.",
      next: "image_repair",
    };
  if (/No component store corruption detected/i.test(body))
    return {
      ok: true,
      ...base,
      state: "healthy",
      meaning:
        mode === "check"
          ? "No damage is on record. image_scan looks deeper."
          : "No damage was found in the Windows image.",
    };
  return {
    ok: true,
    ...base,
    state: "unclear",
    meaning: "DISM finished, but its answer is not one FRIDAY knows.",
    said: said(body),
  };
}

/** sfc /scannow: its [SR] log lines decide when they were readable, its English text otherwise. */
function readSfc({ code, text, log }) {
  const body = clean(text);
  const base = { exitCode: code ?? null, said: said(body, 4) };
  if (/repair pending/i.test(body))
    return {
      ok: false,
      ...base,
      restartNeeded: true,
      error: "A repair is waiting for a restart. Restart the PC, then check again.",
    };
  const could =
    /could not perform the requested operation|could not start the repair service/i.test(body);
  if (could)
    return {
      ok: false,
      ...base,
      error:
        "Windows could not run the check. Restart the PC and try again; if it fails again, run image_repair first.",
    };
  const left = log && Array.isArray(log.notRepaired) ? log.notRepaired.map(String) : [];
  if (left.length || /unable to fix some/i.test(body))
    return {
      ok: true,
      ...base,
      state: "not all repaired",
      notRepaired: left,
      meaning:
        "Some system files are damaged and could not be repaired. Run image_repair, then this check again.",
      next: "image_repair",
    };
  if ((log && Number(log.repaired) > 0) || /successfully repaired/i.test(body))
    return {
      ok: true,
      ...base,
      state: "repaired",
      repaired: (log && Number(log.repaired)) || null,
      meaning: "Damaged system files were found and repaired. Restart the PC.",
      restartNeeded: true,
    };
  if (
    /did not find any integrity violations/i.test(body) ||
    (log && log.read && Number(code) === 0)
  )
    return {
      ok: true,
      ...base,
      state: "healthy",
      meaning: "All protected system files are in order.",
    };
  if (Number(code) === 0)
    return {
      ok: true,
      ...base,
      state: "unclear",
      meaning:
        "The check finished, but Windows left no result FRIDAY can read. Its own words are below.",
    };
  return { ok: false, ...base, error: `The check ended with ${code}. ${base.said}`.trim() };
}

/** Repair-Volume -Scan's enumeration name, the same on every Windows language. */
function readDisk({ answer, fileSystem, volumeHealth, disks }, drive) {
  const list = (Array.isArray(disks) ? disks : [disks]).filter(Boolean).map((disk) => ({
    name: disk.name || "disk",
    media: disk.media || null,
    health: disk.health || null,
    ...(disk.wearPercent != null ? { wearPercent: Number(disk.wearPercent) } : {}),
    ...(Number(disk.temperatureC) > 0 ? { temperatureC: Number(disk.temperatureC) } : {}),
    ...(disk.readErrors != null ? { readErrors: Number(disk.readErrors) } : {}),
  }));
  const failing = list.filter((disk) => /warning|unhealthy/i.test(String(disk.health)));
  const word = String(answer || "").replace(/\s+/g, "");
  const clear = /^(NoErrorsFound|0)$/i.test(word);
  const meaning = failing.length
    ? `The drive ${failing.map((disk) => disk.name).join(", ")} reports that it is failing. Copy your important files off it now.`
    : clear
      ? `No file system errors were found on ${drive}:.`
      : word
        ? `Windows found file system errors on ${drive}: (${word}). To repair them, open This PC, the drive's Properties, Tools, Check.`
        : `The scan of ${drive}: ended without an answer from Windows.`;
  return {
    ok: Boolean(word),
    ...(word ? {} : { error: meaning }),
    drive: `${drive}:`,
    state: failing.length ? "drive failing" : clear ? "healthy" : "errors found",
    fileSystem: fileSystem || null,
    volumeHealth: volumeHealth || null,
    disks: list,
    meaning,
  };
}

const RESTART_REASONS = {
  servicing: "Windows is finishing an update or a feature",
  update: "Windows Update installed something",
  name: "the PC was renamed",
};

function readReboot({ reasons, pendingFiles, lastBoot }) {
  const why = [reasons]
    .flat()
    .filter(Boolean)
    .map((key) => RESTART_REASONS[key] || key);
  const files = Number(pendingFiles) || 0;
  return {
    ok: true,
    restartNeeded: why.length > 0,
    reasons: why,
    pendingFileChanges: files,
    lastStart: lastBoot || null,
    meaning: why.length
      ? `A restart is waiting because ${why.join(", and ")}.`
      : files
        ? "No update is waiting for a restart. A program wants to swap some of its own files at the next start, which can wait."
        : "Nothing is waiting for a restart.",
  };
}

/** Print jobs that are stuck: an error bit set, or over ten minutes in the queue. */
function stuckJobs(jobs, now) {
  return [jobs]
    .flat()
    .filter(Boolean)
    .filter((job) => {
      const old = job.submitted ? now - Date.parse(job.submitted) > 10 * 60_000 : false;
      return (Number(job.mask) & 2) !== 0 || old;
    });
}

/**
 * The checkup: `parts` holds what each check answered (or null when it could not run). Returns findings, worst first,
 * each with the action that fits.
 */
function checkup(parts, now) {
  const findings = [];
  const add = (level, what, fix) => findings.push({ level, what, ...(fix ? { fix } : {}) });
  const { reboot, drivers, print, crashes, blue, updates, disk, net } = parts;
  if (blue && blue.count > 0)
    add(
      "problem",
      `Windows crashed with a blue screen ${blue.count} time${blue.count === 1 ? "" : "s"} in ${blue.days} days.`,
      "system_files_check",
    );
  const faults = (drivers || []).filter((row) => row.fault);
  for (const row of faults.slice(0, 5)) add("problem", row.problem, `By hand: ${row.fix}`);
  if (faults.length > 5)
    add("problem", `${faults.length - 5} more devices have a problem.`, "driver_problems");
  const total = disk && Number(disk.totalBytes);
  if (total && disk.freeBytes / total < 0.1)
    add(
      disk.freeBytes / total < 0.04 ? "problem" : "notice",
      `The drive is nearly full: ${(disk.freeBytes / 1e9).toFixed(1)} GB free of ${(total / 1e9).toFixed(0)} GB.`,
      "By hand: Disk Analyzer shows what takes the space.",
    );
  if (updates && updates.failed > 0)
    add(
      "problem",
      `${updates.failed} Windows update${updates.failed === 1 ? "" : "s"} failed in ${updates.days} days.`,
      "image_scan",
    );
  if (print) {
    const stuck = stuckJobs(print.jobs, now);
    if (stuck.length)
      add(
        "problem",
        `${stuck.length} print job${stuck.length === 1 ? " is" : "s are"} stuck.`,
        "clear_print_queue",
      );
    if (print.spooler && print.spooler !== "Running")
      add(
        "notice",
        `The print service is ${String(print.spooler).toLowerCase()}, so nothing can print.`,
        "clear_print_queue",
      );
  }
  if (net && net.online === false)
    add(
      "problem",
      "This PC has no internet connection.",
      "By hand: check the Wi-Fi or cable, then ask Network Doctor to check the connection.",
    );
  if (reboot && reboot.restartNeeded) add("notice", reboot.meaning, "By hand: restart the PC.");
  if (crashes && crashes.byApp) {
    const often = Object.entries(crashes.byApp)
      .filter(([, n]) => n >= 3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    for (const [name, n] of often) {
      const shell = /^explorer\.exe$/i.test(name);
      add(
        "problem",
        `${name} crashed or froze ${n} times in ${crashes.days} days.`,
        shell ? "system_files_check" : "By hand: update or reinstall it.",
      );
    }
  }
  const rank = { problem: 0, notice: 1 };
  return findings.sort((a, b) => rank[a.level] - rank[b.level]);
}

/** Names people use for the common Store apps, and the package behind each. */
const APP_NAMES = {
  store: "Microsoft.WindowsStore",
  "microsoft store": "Microsoft.WindowsStore",
  photos: "Microsoft.Windows.Photos",
  calculator: "Microsoft.WindowsCalculator",
  camera: "Microsoft.WindowsCamera",
  notepad: "Microsoft.WindowsNotepad",
  paint: "Microsoft.Paint",
  terminal: "Microsoft.WindowsTerminal",
  "snipping tool": "Microsoft.ScreenSketch",
  "media player": "Microsoft.ZuneMusic",
  clock: "Microsoft.WindowsAlarms",
  "sound recorder": "Microsoft.WindowsSoundRecorder",
  xbox: "Microsoft.GamingApp",
  whatsapp: "5319275A.WhatsAppDesktop",
  spotify: "SpotifyAB.SpotifyMusic",
  netflix: "4DF9E0F8.Netflix",
};

/** The one installed package a name means: `{ app }`, or `{ error, candidates }`. Frameworks are never picked. */
function pickApp(apps, asked) {
  const list = [apps].flat().filter((app) => app && !app.framework);
  const want = String(asked || "")
    .trim()
    .toLowerCase();
  const alias = Object.hasOwn(APP_NAMES, want) ? APP_NAMES[want].toLowerCase() : want;
  const exact = list.filter((app) => app.name.toLowerCase() === alias);
  const squashed = alias.replace(/[^a-z0-9]/g, "");
  const near = exact.length
    ? exact
    : list.filter(
        (app) =>
          squashed.length > 2 &&
          app.name
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "")
            .includes(squashed),
      );
  if (near.length === 1) return { app: near[0] };
  if (!near.length)
    return { error: `No Store app named “${asked}” is installed for you.`, candidates: [] };
  return {
    error: `“${asked}” fits ${near.length} apps. Say one of these names.`,
    candidates: near.slice(0, 12).map((app) => app.name),
  };
}

module.exports = {
  DEVICE_CODES,
  readDevices,
  readImage,
  readSfc,
  readDisk,
  readReboot,
  stuckJobs,
  checkup,
  pickApp,
};

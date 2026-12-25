// FRIDAY · tools/system/windows-repair · Windows Repair
//
// A plain-language checkup and Microsoft's own repairs: sfc, DISM, the DNS cache, File Explorer, the print queue, one
// Store app and a read-only volume scan. Every repair is one fixed operation; nothing here takes a command, cleans the
// registry or "debloats". Repairs that need an administrator start through the Windows UAC prompt, which only the
// owner answers. Long ones run as a toolkit job (lib/long-job.cjs): Stop and Stop everything end them, and an answer
// never says "done" while the work still runs.

const path = require("node:path");
const long = require("./lib/long-job.cjs");
const read = require("./lib/read-repair.cjs");

const TITLE = "Windows Repair";
const TOOLKIT_ID = "tools/system/windows-repair";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const nowOf = (ctx) => (ctx && ctx.deps && ctx.deps.now ? ctx.deps.now() : Date.now());

const ps = (ctx, params, timeoutMs = 60_000) =>
  runtime(ctx).runPowerShell(path.join(__dirname, "ps", "repair.ps1"), params, { timeoutMs });

const RESTORE_FIRST =
  "Make a restore point first (File Safety, make_restore_point) if you have not made one today.";

/** One administrator operation as a job; `shape` turns the helper's answer into the action's. */
const admin =
  ({ lane = "repair", label, params, shape, would }) =>
  async (input, ctx) => {
    const given = params ? params(input) : {};
    if (given.error) return { ok: false, error: given.error };
    const name = typeof label === "function" ? label(input) : label;
    if (input.probe) return { ok: true, probe: true, would: would || name };
    return long.runLong(ctx, {
      toolkitId: TOOLKIT_ID,
      key: given.key || given.op,
      lane,
      label: name,
      tell: (result) => result.meaning || "Finished.",
      work: async (files) => {
        const answer = await long.runAdmin(ctx, given, files);
        if (answer.ok) return shape(answer, input);
        return {
          ok: false,
          ...(answer.declined ? { declined: true } : {}),
          error: String(answer.error || "Windows gave no answer.").slice(0, 600),
        };
      },
    });
  };

const image = (mode, label) =>
  admin({
    label,
    params: () => ({ op: "image", mode, key: `image_${mode}` }),
    shape: (answer) => read.readImage(mode, answer),
  });

/** Another toolkit's read through the gate; null when it could not run, so the checkup says "not checked". */
async function ask(ctx, id, args = {}) {
  const invoke = ctx && ctx.services && ctx.services.invoke;
  if (typeof invoke !== "function") return null;
  try {
    const answer = await invoke(id, args);
    return answer && answer.ok && answer.value ? answer.value : null;
  } catch {
    return null;
  }
}

async function diagnose(input, ctx) {
  const days = input.days || 14;
  const answers = await Promise.all([
    ps(ctx, { op: "reboot" }),
    ps(ctx, { op: "drivers" }),
    ps(ctx, { op: "print" }),
    ask(ctx, "tools/system/event-logs#app_crashes", { days }),
    ask(ctx, "tools/system/event-logs#bluescreens", { days }),
    ask(ctx, "tools/system/event-logs#updates", { days }),
    ask(ctx, "tools/system/system-monitor#disk"),
    ask(ctx, "tools/network/network-doctor#snapshot"),
  ]);
  const own = answers.slice(0, 3).map((answer) => (answer && answer.ok ? answer : null));
  const [reboot, drivers, print] = own;
  const [crashes, blue, updates, disk, net] = answers.slice(3);
  const findings = read.checkup(
    {
      reboot: reboot && read.readReboot(reboot),
      drivers: drivers && read.readDevices(drivers.devices || []),
      print,
      crashes,
      blue,
      updates,
      disk,
      net,
    },
    nowOf(ctx),
  );
  const names = {
    "waiting restart": reboot,
    devices: drivers,
    printing: print,
    "app crashes": crashes,
    "blue screens": blue,
    "Windows updates": updates,
    "free space": disk,
    internet: net,
  };
  const checked = Object.keys(names).filter((name) => names[name]);
  const notChecked = Object.keys(names).filter((name) => !names[name]);
  if (!checked.length)
    return {
      ok: false,
      error: `Nothing could be checked. ${(answers[0] && answers[0].error) || ""}`.trim(),
    };
  const problems = findings.filter((row) => row.level === "problem").length;
  const repairs = findings.some((row) => /^(image|system)_/.test(String(row.fix)));
  return {
    ok: true,
    days,
    problems,
    findings,
    checked,
    notChecked,
    summary: findings.length
      ? `${problems} problem${problems === 1 ? "" : "s"} and ${findings.length - problems} notice${findings.length - problems === 1 ? "" : "s"} in ${checked.length} checks.`
      : `Nothing wrong in the ${checked.length} checks that ran.`,
    ...(repairs ? { before: RESTORE_FIRST } : {}),
    untrusted: true,
  };
}

async function repairApp(input, ctx) {
  const listed = await ps(ctx, { op: "apps" });
  if (!listed.ok) return listed;
  const { app, error, candidates } = read.pickApp(listed.apps, input.app);
  if (!app) return { ok: false, error, candidates };
  const reset = input.reset === true;
  if (reset && /system/i.test(app.signature))
    return {
      ok: false,
      refused: true,
      error: `${app.name} is part of Windows, so FRIDAY repairs it but does not reset it.`,
    };
  if (input.probe)
    return { ok: true, probe: true, would: reset ? "reset" : "repair", app: app.name };
  const done = await ps(ctx, { op: "app_repair", fullName: app.fullName, reset }, 5 * 60_000);
  if (done.noReset)
    return {
      ok: false,
      error:
        "This Windows has no reset command. Use Settings, Apps, Installed apps, Advanced options, Reset.",
    };
  if (!done.ok) return { ok: false, app: app.name, error: done.error };
  const healthy = /^ok$/i.test(String(done.app.status));
  return {
    ok: healthy,
    app: app.name,
    version: done.app.version,
    did: reset ? "reset (its data and sign-in are gone)" : "repaired (its data was kept)",
    ...(healthy
      ? { meaning: `${app.name} is registered again. Open it to check.` }
      : {
          error: `Windows still reports ${done.app.status} for ${app.name}. Reinstall it from the Microsoft Store.`,
        }),
  };
}

const ACTIONS = {
  diagnose,
  driver_problems: async (input, ctx) => {
    const out = await ps(ctx, { op: "drivers" });
    if (!out.ok) return out;
    const devices = read.readDevices(out.devices || []);
    const faults = devices.filter((row) => row.fault).length;
    return {
      ok: true,
      count: devices.length,
      faults,
      devices,
      meaning: faults
        ? `${faults} device${faults === 1 ? " has" : "s have"} a problem.`
        : devices.length
          ? "No device is faulty; some are switched off or unplugged."
          : "Every device works.",
    };
  },
  pending_reboot: async (input, ctx) => {
    const out = await ps(ctx, { op: "reboot" });
    return out.ok ? read.readReboot(out) : out;
  },
  repair_status: async (input, ctx) => {
    const rows = Object.entries(long.lastResults(ctx.root || input.root)).map(([key, row]) => ({
      repair: key,
      ...row,
    }));
    return { ok: true, running: long.running(ctx), last: rows };
  },
  image_check: image("check", "Quick check of the Windows image"),
  image_scan: image("scan", "Deep scan of the Windows image"),
  image_repair: image("repair", "Repair of the Windows image"),
  system_files_check: admin({
    label: "Check of the Windows system files",
    params: () => ({ op: "sfc" }),
    shape: (answer) => read.readSfc(answer),
  }),
  flush_dns: async (input, ctx) => {
    if (input.probe) return { ok: true, probe: true, would: "clear the DNS cache" };
    const out = await ps(ctx, { op: "dns" });
    if (!out.ok) return out;
    const n = out.cleared;
    return {
      ok: true,
      cleared: n ?? null,
      meaning: `The DNS cache is empty${n == null ? "" : ` (${n} stored address${n === 1 ? "" : "es"} removed)`}. Windows looks each site up again.`,
    };
  },
  restart_explorer: async (input, ctx) => {
    if (input.probe) return { ok: true, probe: true, would: "restart File Explorer" };
    const out = await ps(ctx, { op: "explorer" });
    return out.ok
      ? { ok: true, meaning: "File Explorer, the taskbar and the desktop were restarted." }
      : out;
  },
  clear_print_queue: admin({
    lane: "print",
    label: "Clearing the print queue",
    params: () => ({ op: "print_queue" }),
    shape: (answer) => {
      const running = answer.spooler === "Running";
      const files = Number(answer.removed) || 0;
      const left = Number(answer.left) || 0;
      return {
        ok: running && !left,
        removedFiles: files,
        printService: answer.spooler,
        ...(running && !left
          ? {
              meaning: files
                ? "The print queue was emptied and the print service runs again."
                : "The print queue was already empty. The print service was restarted.",
            }
          : {
              error: left
                ? `${left} queue file${left === 1 ? "" : "s"} could not be removed.`
                : `The queue was emptied, but the print service is ${String(answer.spooler).toLowerCase()}.`,
            }),
      };
    },
  }),
  repair_store_app: repairApp,
  disk_check: admin({
    label: (input) =>
      `Read-only scan of drive ${String(input.drive || "C")
        .slice(0, 1)
        .toUpperCase()}:`,
    params: (input) => {
      const match = String(input.drive || "C").match(/^\s*([a-z])(?::\\?)?\s*$/i);
      return match
        ? { op: "disk", drive: match[1].toUpperCase() }
        : { error: "Name one drive letter, such as C." };
    },
    shape: (answer, input) =>
      read.readDisk(
        answer,
        String(input.drive || "C")
          .trim()[0]
          .toUpperCase(),
      ),
  }),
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
  if (name !== "repair_status" && platformOf(ctx) !== "win32")
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };

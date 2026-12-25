/**
 * The platform half of the ONE plan (electron/setup-plan.cjs): what the toolkit, Doctor and setup used to decide each
 * on their own. It holds
 *  - the PC fit gates of the toolkit (`fitReason`, `gateFactsOf`: moved here from scripts/prefetch-toolkit.cjs, which now
 *    executes the plan rows and falls back to the same functions only when no plan is recorded),
 *  - the `platform` rows (display driver, VC++, WebView2, Node, Python, Git, Electron, bundled packs, NPU),
 *  - one `toolkit` row per agent-toolkit entry, and
 *  - the per-drive disk budgets.
 * Pure: it reads only the facts and `deps` it is given. A display driver is a notice with the vendor page; installing the NVIDIA
 * one is the job of scripts/ensure-gpu-driver.cjs.
 */
"use strict";

/** The GPU vendors an entry's `requires` names ("amd|intel"); the older "nvidia-gpu" means "nvidia". Pure. */
function gpuVendorsOf(requires) {
  return String(requires || "")
    .split("|")
    .map((part) => part.trim().toLowerCase().replace(/-gpu$/, ""))
    .filter((part) => ["nvidia", "amd", "intel"].includes(part));
}

/**
 * The PC fit values of `requires` (virtualization, edition, Edge, AVX2, the connection, the voice plan), apart from the
 * GPU vendors. Several are joined with a comma. `notHome` is the same as `windows-pro`.
 */
const FIT_REQUIRES = new Set([
  "virtualization",
  "windows-pro",
  "nothome",
  "hyperv-capable",
  "edge-missing",
  "avx2",
  "unmetered",
  "voice-fallback",
]);

/** The PC fit values an entry's `requires` names, lower case, in order. */
function fitTokens(entry = {}) {
  return String(entry.requires || "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => FIT_REQUIRES.has(part));
}

/** True when an entry's `requires` names a GPU (it waits for the GPU probe), not only a PC fit value. */
function hardwareGated(entry = {}) {
  return gpuVendorsOf(entry.requires).length > 0;
}

/** True when the entry carries a PC fit gate, so a run must read this PC's facts before it plans the row. */
function hasFitGate(entry = {}) {
  return (
    Number(entry.minRamGb) > 0 ||
    Number(entry.minDiskGb) > 0 ||
    Number(entry.vramGb) > 0 ||
    fitTokens(entry).length > 0
  );
}

/** A PC reports at least this share of its nominal memory (Windows keeps some for hardware): 15.4 GB counts as 16. */
const RAM_SLACK = require("./setup-thresholds.cjs").load().ramSlack;

/** The drive an entry's size is checked against: `machine` is the system drive, anything else the FRIDAY drive. */
function homeOf(entry = {}) {
  return String(entry.home || entry.install?.home || "friday-root");
}

/**
 * Why this PC does not fit an entry, or "" when it does (or when the facts cannot say). The gate reads only what was
 * measured: memory (`ramGb`), free space on the entry's drive (`diskFreeGb` for the FRIDAY drive, `systemDiskFreeGb`
 * for the system drive when its `home` is machine), the best card's video memory (`vramGb`), whether the PC is a
 * virtual machine (`virtualMachine`: nested virtualization is not measured, so a guest that reports no hypervisor is
 * held back), firmware virtualization (`virtualization`: true when the firmware or Windows' own hypervisor says on),
 * the Windows edition (`edition`: the EditionID `Core...` is Home), Edge (`edge`), AVX2 (`avx2`), a metered line
 * (`metered`) and the voice plan's answer (`voiceNeedsFallback`). A fact that was not measured never holds a tool
 * back, except `voice-fallback`, which is a positive request of the voice plan. `requires` takes these values:
 * virtualization, windows-pro (or nothome), hyperv-capable (both), edge-missing, avx2, unmetered, voice-fallback.
 */
function fitReason(entry = {}, facts = null) {
  const tokens = fitTokens(entry);
  // The fallback voice is a positive request of the voice plan: with nothing said, no fallback is planned.
  if (!facts)
    return tokens.includes("voice-fallback")
      ? "the voice plan placed a neural voice, so no fallback voice is needed"
      : "";
  const has = (name) => tokens.includes(name);
  const home = typeof facts.edition === "string" && /^core/i.test(facts.edition);
  if ((has("virtualization") || has("hyperv-capable")) && facts.virtualization === false)
    return "virtualization is turned off in the firmware";
  if (
    (has("virtualization") || has("hyperv-capable")) &&
    facts.virtualMachine === true &&
    facts.virtualization !== true
  )
    return "this PC is a virtual machine, and nested virtualization is not measured";
  if ((has("windows-pro") || has("nothome") || has("hyperv-capable")) && home)
    return "Windows Home edition (needs Pro, Enterprise or Education)";
  if (has("edge-missing") && facts.edge === true) return "Microsoft Edge is installed on this PC";
  if (has("avx2") && facts.avx2 === false) return "this CPU reports no AVX2";
  if (has("unmetered") && facts.metered === true) return "this connection is metered";
  if (has("voice-fallback") && facts.voiceNeedsFallback !== true)
    return "the voice plan placed a neural voice, so no fallback voice is needed";
  const ram = Number(facts.ramGb);
  // Windows reports a little less than the nominal memory (a 16 GB PC says 15.4 to 15.9, an iGPU reserve takes more), so
  // a PC counts as having the memory when it reports at least 93% of it.
  if (Number(entry.minRamGb) > 0 && ram > 0 && ram < entry.minRamGb * RAM_SLACK)
    return `needs ${entry.minRamGb} GB memory (this PC has ${Math.round(ram)} GB)`;
  const machine = homeOf(entry) === "machine";
  const disk = Number(machine ? facts.systemDiskFreeGb : facts.diskFreeGb);
  const known = machine ? facts.systemDiskFreeGb : facts.diskFreeGb;
  if (
    Number(entry.minDiskGb) > 0 &&
    Number.isFinite(disk) &&
    known !== null &&
    known !== undefined &&
    disk < entry.minDiskGb
  )
    return machine
      ? `needs ${entry.minDiskGb} GB free disk space (the system drive has ${Math.floor(disk)} GB)`
      : `needs ${entry.minDiskGb} GB free disk space (the FRIDAY drive has ${Math.floor(disk)} GB)`;
  const vram = Number(facts.vramGb);
  if (
    Number(entry.vramGb) > 0 &&
    facts.vramGb !== null &&
    facts.vramGb !== undefined &&
    Number.isFinite(vram) &&
    vram < entry.vramGb
  )
    return vram > 0
      ? `needs ${entry.vramGb} GB video memory (this PC has ${vram} GB)`
      : `needs a graphics card with ${entry.vramGb} GB video memory`;
  return "";
}

/**
 * The facts of this PC the gates read, as { gpus, vramGb, ramGb, diskFreeGb, systemDiskFreeGb, virtualMachine,
 * virtualization, edition, edge, avx2, metered, voiceNeedsFallback }. A figure that was not measured is null (never a
 * guess). The sources, first that answers: `deps.facts`, the PC record this run's plan wrote (<root>/runtime,
 * scripts/prefetch-models.cjs readPcRecord), then electron/hardware.cjs. Null when nothing could be read.
 */
function gateFactsOf(source) {
  if (!source || typeof source !== "object") return null;
  const num = (value) =>
    Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const flag = (value) => (typeof value === "boolean" ? value : null);
  const caps =
    source.capabilities && typeof source.capabilities === "object" ? source.capabilities : {};
  const pick = (key) => (source[key] !== undefined ? source[key] : caps[key]);
  const vm = pick("vm") ?? null;
  const edition = source.os?.edition ?? caps.os?.edition ?? null;
  // An integrated GPU counts: an AMD APU or an Intel iGPU is what the Vulkan SDK is for.
  const gpuRows = Array.isArray(source.gpus) ? source.gpus : [];
  const gpus = gpuRows.map((gpu) => String(gpu?.vendor || "").toLowerCase()).filter(Boolean);
  const vrams = gpuRows
    .map((gpu) => Number(gpu?.vramGb))
    .filter((v) => Number.isFinite(v) && v > 0);
  const virt = pick("virtualization");
  const system = pick("systemDrive");
  const cpu = source.cpu ?? caps.cpu ?? {};
  return {
    gpus: [...new Set(gpus)],
    // The best card's video memory; 0 when the GPU list is measured and holds no figure at all.
    vramGb: Array.isArray(source.gpus)
      ? vrams.length
        ? Math.max(...vrams)
        : gpuRows.length
          ? null
          : 0
      : null,
    ramGb: num(source.ramGb ?? source.memory?.totalGb) ?? 0,
    diskFreeGb: num(source.diskFreeGb ?? source.disk?.freeGb),
    systemDiskFreeGb: num(source.systemDiskFreeGb ?? system?.freeGb),
    virtualMachine: typeof vm?.isVirtual === "boolean" ? vm.isVirtual : null,
    virtualization: flag(virt?.enabled ?? source.virtualizationEnabled),
    edition: typeof edition === "string" && edition.trim() ? edition.trim() : null,
    edge: flag(pick("edge")),
    avx2: flag(cpu?.avx2),
    metered: flag(source.metered ?? source.network?.metered ?? caps.network?.metered),
    voiceNeedsFallback: source.voiceNeedsFallback === true,
    admin: flag(source.admin ?? caps.admin),
  };
}

/* ------------------------------------------------------------ platform rows */

// One GB of disk is 1e9 bytes: the unit of free space and of every printed size (the free figures of the plan facts are decimal GB).
const GIB = 1e9;
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const round1 = (n) => Math.round(n * 10) / 10;
const dotted = (v) =>
  String(v ?? "")
    .replace(/^v/i, "")
    .split(".")
    .map((x) => Number.parseInt(x, 10))
    .filter((x) => Number.isFinite(x));

/** `have` is at least `want` (dotted numbers); null when either is not a version. */
function versionAtLeast(have, want) {
  const a = dotted(have);
  const b = dotted(want);
  if (!a.length || !b.length) return null;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** The facts file of `config/toolchain-versions.json` (floors of Node, Python, Git, Electron, VC++), or `{}`. */
function versionFloors(deps = {}) {
  if (isRecord(deps.versions)) return deps.versions;
  try {
    return (
      require("./resource-paths.cjs").readConfigJson("toolchain-versions.json", null)?.value || {}
    );
  } catch {
    return {};
  }
}

function archOf(f) {
  const raw = String(f?.arch ?? f?.os?.arch ?? "").toLowerCase();
  if (/arm/.test(raw)) return /emul|x64-on/.test(raw) ? "x64-emulated-on-arm64" : "arm64";
  return /x64|amd64|x86_64/.test(raw) ? "x64" : null;
}

/**
 * How one item runs on this PC's architecture: `native`, `emulated` (Windows 11 on ARM runs an x64 build by emulation) or
 * `none` (no build for it). An OS feature or a container tool has an ARM build; an entry says `arm: "native"|"none"`.
 */
function archSupport(entry, arch) {
  if (arch !== "arm64" && arch !== "x64-emulated-on-arm64") return arch ? "native" : null;
  const named = text(entry?.arm);
  if (named === "native" || named === "none" || named === "emulated") return named;
  return entry?.group === "container" ? "native" : "emulated";
}

/**
 * The display-driver row: `{ id: "gpu-driver", state, installed, floor, target, action, reason, advice, line, url }`. The state
 * is `ok`, `missing` (a card with no driver), `below-floor`, `unmeasured` or `none` (no graphics part measured). The row is a
 * notice with the vendor page (`action: "notice"`); the one install is NVIDIA's, run by scripts/ensure-gpu-driver.cjs from
 * this row (`vendor`, `card`, `state`, `installed`, `floor`, `oemProtected`). AMD and Intel are notice only (no confirmed
 * silent switch, and winget has no display-driver package for any vendor), and an OEM laptop driver is never overwritten.
 *
 * One decision path: an NVIDIA card is judged by `decideDriver` of electron/gpu-driver.cjs against
 * config/gpu-driver-floors.json (the CUDA tier ladder, the required CUDA, the OEM brands and the vendor pages), with the
 * PC maker (`f.oem`) and the hybrid facts (`f.hybrid`) deciding the OEM rule; its `line` is the true notice text. AMD and
 * Intel keep the driver-date floor of config/setup-thresholds.json (no CUDA, Vulkan needs only the graphics driver).
 * `view` is the planner's graphics view (`rows`, `real`, `nvidia`).
 */
function driverRow(f, view, thresholds) {
  const gpuDriver = require("./gpu-driver.cjs");
  const rows = Array.isArray(view?.rows) ? view.rows : Array.isArray(view?.real) ? view.real : [];
  const cards = Array.isArray(view?.real) ? view.real : [];
  const card =
    view?.nvidia ||
    cards.find((g) => g.vendor === "nvidia") ||
    cards[0] ||
    // an integrated part with no driver at all is still a driver to install
    rows.find((g) => isRecord(g) && g.driverMissing === true) ||
    null;
  if (!card)
    return {
      id: "gpu-driver",
      group: "platform",
      kind: "driver",
      state: "none",
      action: "keep",
      status: "present",
      reason: "no graphics card was measured on this PC",
    };
  const vendor = ["nvidia", "amd", "intel"].includes(card.vendor) ? card.vendor : "other";
  const base = {
    id: "gpu-driver",
    group: "platform",
    kind: "driver",
    vendor,
    card: text(card.name),
  };
  const hybrid = isRecord(f.hybrid)
    ? f.hybrid.integrated === true && f.hybrid.discrete === true
    : undefined;
  const oem = {
    ...(isRecord(f.oem) ? f.oem : {}),
    // a measured battery answers laptop or not; an unmeasured one stays unknown (so a listed iGPU may stand in)
    ...(isRecord(f.power) && typeof f.power.batteryPresent === "boolean"
      ? { isLaptop: f.power.batteryPresent }
      : {}),
  };
  const adapters = rows
    .filter((g) => isRecord(g) && (g === card || g.integrated === true || g.vendor !== "other"))
    .map((g) => ({
      name: text(g.name) ?? g.vendor,
      vendor: g.vendor,
      integrated: g.integrated === true,
      driverVersion:
        g === card ? (text(card.driver) ?? text(f.driverVersion) ?? "") : (text(g.driver) ?? ""),
    }));
  const decision = gpuDriver.decideDriver({
    adapters,
    oem,
    hybrid,
    admin: f.admin,
    online: isRecord(f.network) ? f.network.online : undefined,
  });
  const maker = decision.oemProtected
    ? "; the PC maker's own driver page is the source, an OEM driver is never overwritten"
    : "";
  // The decision's line names the NVIDIA driver and its floor; AMD and Intel are judged by date here, so their line is built
  // from the same vendor page without the version text of an adapter that this row did not measure.
  const line =
    vendor === "nvidia" && decision.line
      ? decision.line
      : `${vendor.toUpperCase()} driver: newest driver at ${decision.url || "the card maker's page"}`;
  // Setup installs only an NVIDIA display driver (scripts/ensure-gpu-driver.cjs, the owner's decision of 2026-12-06), and only
  // from an elevated window on a PC that is not an OEM laptop; AMD and Intel are a notice with the vendor page.
  const installNote =
    vendor === "nvidia" && !decision.oemProtected
      ? "setup installs the NVIDIA driver from nvidia.com when run as administrator on an open line; winget has no display-driver package"
      : "winget has no display-driver package; setup does not install one";
  const notice = (state, why, extra = {}) => ({
    ...base,
    state,
    action: "notice",
    status: "planned",
    reason: why,
    advice: `${line.replace(/\.$/, "")} (${installNote})${maker}`,
    line,
    url: decision.url || null,
    oemProtected: decision.oemProtected,
    ...extra,
  });
  const ok = (extra = {}) => ({
    ...base,
    state: "ok",
    action: "keep",
    status: "present",
    reason: "the display driver meets the floor",
    oemProtected: decision.oemProtected,
    ...extra,
  });
  // A card Windows runs on its Basic Display Adapter: the vendor driver was never installed, whatever else is measured.
  if (card.driverMissing === true && vendor !== "other")
    return notice(
      "missing",
      `the ${vendor.toUpperCase()} card has no driver installed (Windows runs it as the Microsoft Basic Display Adapter)`,
      { installed: null },
    );
  if (vendor === "nvidia") {
    const nv = gpuDriver.nvidiaFloor();
    const driver = text(card.driver) ?? text(f.driverVersion);
    const number = driver ? require("./pc-identity.cjs").nvidiaDriverNumber(driver) : null;
    const reached = number ? gpuDriver.cudaForDriver(number) : "";
    const extra = {
      installed: driver,
      floor: nv.floor,
      unusableBelow: nv.unusableBelow,
      target: nv.target,
      supportsCuda: reached
        ? reached.replace(/\.0$/, "")
        : number && versionAtLeast(number, nv.unusableBelow)
          ? "12"
          : null,
    };
    if (!driver) {
      return f.cudaReady === true || f.cuda?.driverCuda
        ? ok(extra)
        : notice(
            "missing",
            "the NVIDIA card has no driver reporting a version (nvidia-smi did not answer)",
            extra,
          );
    }
    if (number === null || !gpuDriver.parseDriverVersion(number, "nvidia").ok)
      return notice("unmeasured", `the NVIDIA driver version "${driver}" could not be read`, extra);
    if (decision.state === "too-old") return notice("below-floor", decision.reason, extra);
    return ok(extra);
  }
  if (vendor === "amd" || vendor === "intel") {
    const minDate = thresholds.driverFloors[vendor].minDriverDate;
    const date = text(f.driverDate);
    const extra = { installed: date, floor: minDate, target: null };
    if (card.integrated !== true && f.vulkan === false)
      return notice("missing", `the ${vendor.toUpperCase()} card reports no Vulkan driver`, extra);
    if (!date)
      return notice(
        "unmeasured",
        `the ${vendor.toUpperCase()} driver date was not measured`,
        extra,
      );
    if (date < minDate)
      return notice(
        "below-floor",
        `the ${vendor.toUpperCase()} driver is dated ${date}, older than ${minDate}`,
        extra,
      );
    return ok(extra);
  }
  return {
    ...base,
    state: "unmeasured",
    action: "keep",
    status: "present",
    reason: "a graphics part with no known driver floor",
  };
}

/** NPU: present or not, used or not, and why. FRIDAY has no local runtime that targets an NPU. */
function npuRow(f) {
  const present = f?.npu === true || f?.npuDevice?.present === true;
  return {
    id: "npu",
    group: "platform",
    kind: "npu",
    present,
    used: false,
    name: text(f?.npuDevice?.name),
    action: "keep",
    status: "present",
    reason: present
      ? "an NPU is present and is not used: no local runtime in FRIDAY targets it"
      : "no NPU was measured on this PC",
  };
}

/**
 * Rows of the PC's own runtimes (the `platform` group): driver, VC++, WebView2, Node, Python, Git, Electron, the
 * toolchain packs and the NPU. Each has `reason`, `bytes` and `status` (`present` or `planned`) and `arch` support.
 * `deps.runtimes` ({ python, git, electron }) is what the inventory and the caches hold; an item it does not
 * mention is `unmeasured`, never guessed. `packBytes` is what the bundled packs still have to fetch.
 */
function platformRows(f, view, deps = {}, { packBytes = null } = {}) {
  const th = require("./setup-thresholds.cjs").load(deps.thresholds);
  const floors = versionFloors(deps);
  const arch = archOf(f);
  const rt = isRecord(deps.runtimes) ? deps.runtimes : {};
  const os = isRecord(f.os) ? f.os : {};
  const row = (id, kind, fields) => ({
    id,
    group: "platform",
    kind,
    arch: archSupport({ group: "platform" }, arch),
    ...fields,
  });
  const present = (id, kind, why, extra = {}) =>
    row(id, kind, { action: "keep", status: "present", reason: why, ...extra });
  const planned = (id, kind, why, extra = {}) =>
    row(id, kind, { action: "install", status: "planned", reason: why, ...extra });
  const unmeasured = (id, kind, why, extra = {}) =>
    row(id, kind, { action: "unmeasured", status: "planned", reason: why, ...extra });
  const rows = [driverRow(f, view, th)];
  rows[0].arch = arch ? "native" : null;

  const vcFloor = text(floors.vcRedistMinimum);
  const vcVersion = text(os.vcRuntimeVersion);
  if (
    os.vcRuntimeX64 === true &&
    vcFloor &&
    vcVersion &&
    versionAtLeast(vcVersion, vcFloor) === false
  )
    rows.push(
      planned(
        "vcredist",
        "runtime",
        `Visual C++ ${vcVersion} is older than ${vcFloor}; setup installs the current redistributable`,
        { installed: vcVersion, floor: vcFloor, bytes: 26 * 1024 ** 2 },
      ),
    );
  else if (os.vcRuntimeX64 === true)
    rows.push(
      present("vcredist", "runtime", "the Visual C++ runtime is installed", {
        installed: vcVersion,
        floor: vcFloor,
      }),
    );
  else if (os.vcRuntimeX64 === false)
    rows.push(
      planned("vcredist", "runtime", "the Visual C++ runtime is not installed; setup installs it", {
        floor: vcFloor,
        bytes: 26 * 1024 ** 2,
      }),
    );
  else rows.push(unmeasured("vcredist", "runtime", "the Visual C++ runtime was not measured"));

  if (os.webview2 === true)
    rows.push(present("webview2", "runtime", "the WebView2 runtime is installed"));
  else if (os.webview2 === false)
    rows.push(
      planned(
        "webview2",
        "runtime",
        "the WebView2 runtime is not installed; Windows Update or the Evergreen installer adds it",
      ),
    );
  else rows.push(unmeasured("webview2", "runtime", "the WebView2 runtime was not measured"));

  const nodeNow = text(deps.nodeVersion) ?? process.version;
  const nodeFloor = text(floors.nodeMinimum);
  rows.push(
    nodeFloor && versionAtLeast(nodeNow, nodeFloor) === false
      ? planned("node", "runtime", `Node ${nodeNow} is older than ${nodeFloor}`, {
          installed: nodeNow,
          floor: nodeFloor,
        })
      : present("node", "runtime", "Node runs this setup", {
          installed: nodeNow,
          floor: nodeFloor,
        }),
  );

  for (const [id, key, floorKey] of [
    ["python", "python", "pythonMinimum"],
    ["git", "git", "gitMinimum"],
  ]) {
    const have = isRecord(rt[key]) ? rt[key] : null;
    const floor = text(floors[floorKey]);
    if (!have)
      rows.push(unmeasured(id, "runtime", `${id} was not read from the install record`, { floor }));
    else if (have.installed !== true)
      rows.push(
        planned(id, "runtime", `${id} is not installed; setup installs the newest allowed`, {
          floor,
        }),
      );
    else if (floor && text(have.version) && versionAtLeast(have.version, floor) === false)
      rows.push(
        planned(id, "runtime", `${id} ${have.version} is older than ${floor}`, {
          installed: have.version,
          floor,
        }),
      );
    else
      rows.push(
        present(id, "runtime", `${id} is installed`, { installed: text(have.version), floor }),
      );
  }
  const venv = isRecord(rt.venv) ? rt.venv : null;
  if (venv)
    rows.push(
      venv.present === true
        ? present("python-venv", "runtime", "the kernel virtual environment is in place", {
            path: text(venv.path),
          })
        : planned("python-venv", "runtime", "the kernel virtual environment is built by setup", {
            path: text(venv.path),
          }),
    );

  const electron = isRecord(rt.electron) ? rt.electron : null;
  if (electron) {
    const bytes = positive(electron.bytes);
    rows.push(
      row("electron", "runtime", {
        action: electron.cached === true ? "keep" : "install",
        status: electron.cached === true ? "present" : "planned",
        reason:
          electron.cached === true
            ? "the Electron archive is cached"
            : "the Electron archive is fetched once and cached",
        version: text(electron.version),
        electronArch: text(electron.arch) ?? (arch === "arm64" ? "arm64" : "x64"),
        cached: electron.cached === true,
        ...(bytes ? { bytes } : {}),
      }),
    );
  } else rows.push(unmeasured("electron", "runtime", "the Electron cache was not read"));

  rows.push(
    packBytes === null
      ? unmeasured("toolchain-packs", "runtime", "the bundled packs were not read")
      : packBytes > 0
        ? planned("toolchain-packs", "runtime", "bundled packs still to fetch for the installer", {
            bytes: packBytes,
          })
        : present("toolchain-packs", "runtime", "every bundled pack is cached"),
  );
  rows.push(npuRow(f));
  return rows.map(withDestination);
}

/* ------------------------------------------------------------ destinations */

/**
 * Where each plan row lives, recorded on the row as `destination: { home, where, rel }` (docs/FRIDAY_STORAGE_CONTRACT.md, the
 * "Where each thing goes" table). `home` is `system` (a PC thing: Windows folders, the registry, PATH, the user's own cache,
 * Ollama's store) or `friday-root` (a FRIDAY thing under `<FRIDAY_ROOT>`, `rel` the folder segments below it). `where` is the
 * words Doctor prints; `rel` is null for a system item that has no single folder to look at (the driver, the registry).
 * Doctor looks for every row at this place (scripts/check-environment.cjs, "Install destinations").
 */
const SYSTEM_WHERE = Object.freeze({
  "gpu-driver": "the Windows display driver (Device Manager)",
  vcredist: "the Windows registry (VisualStudio 14.0 VC Runtimes x64)",
  webview2: "the Windows registry (WebView2 Runtime)",
  node: "PATH (Program Files, winget)",
  python: "PATH (Program Files, winget)",
  git: "PATH (Program Files, winget)",
  electron: "the Electron download cache of this Windows user",
  npu: "the Windows device list",
  "chat-model": "Ollama's own model store (%USERPROFILE%\\.ollama)",
});
const ROOT_REL = Object.freeze({
  "python-venv": ["runtime", ".venv"],
  "toolchain-packs": ["cache", "toolchain-packs.json"],
  "llama.cpp": ["runtime", "engines", "llama.cpp"],
  "cuda-libs": ["runtime", ".venv"],
  onnxruntime: ["runtime", ".venv"],
});
const ROOT_BY_KIND = Object.freeze({
  "runtime-pack": ["runtime", ".venv"],
  "voice-model": ["cache", "stt"],
});

/** `{ home, where, rel }` for one plan row (the row's own `home` and `kind` decide a toolkit entry), or null for an unknown row. */
function destinationOf(row = {}) {
  const id = String(row.id || "");
  if (!id) return null;
  if (row.kind === "chat-model")
    return { home: "system", where: SYSTEM_WHERE["chat-model"], rel: null };
  if (SYSTEM_WHERE[id]) return { home: "system", where: SYSTEM_WHERE[id], rel: null };
  if (row.group === "toolkit" || row.kind === "tool") {
    // One source for the home: the install inventory's homeOf (electron/install-inventory.cjs), the same answer the
    // ledger records and Doctor checks against.
    const home = require("./install-inventory.cjs").homeOf({
      manager: row.manager,
      home: homeOf(row),
      path: null,
    });
    if (home === "machine" || home === "npm-global")
      return { home: "system", where: "Windows' own folders and PATH (winget)", rel: null };
    if (home === "friday-python-env")
      return {
        home: "friday-root",
        where: "<FRIDAY_ROOT>\\runtime\\.venv",
        rel: ["runtime", ".venv"],
      };
    return { home: "friday-root", where: `<FRIDAY_ROOT>\\runtime\\${id}`, rel: ["runtime", id] };
  }
  const rel = ROOT_REL[id] || ROOT_BY_KIND[row.kind];
  if (!rel) return null;
  return { home: "friday-root", where: `<FRIDAY_ROOT>\\${rel.join("\\")}`, rel: [...rel] };
}

/** The row with its recorded destination (an unknown row is returned as it is). */
function withDestination(row) {
  const destination = destinationOf(row);
  return destination && isRecord(row) ? { ...row, destination } : row;
}

/** The absolute folder or file a destination names under `root`, or null (a system item, or no root). */
function destinationPath(destination, root) {
  if (!isRecord(destination) || destination.home !== "friday-root") return null;
  if (!Array.isArray(destination.rel) || !text(root)) return null;
  return require("node:path").join(root, ...destination.rel);
}

/* ------------------------------------------------------------- toolkit rows */

/**
 * One plan row per toolkit entry (config/agent-toolkit.json `prefetch`): the SAME gate scripts/prefetch-toolkit.cjs
 * used to decide alone. `state` is `planned` or `skipped-by-plan` (`reason` says why); `needsAdmin` marks an entry
 * that shows a Windows administrator prompt and `manual` the step for a standard user. `deps.entries` replaces the
 * config (tests). Installed state stays the toolkit's scan: the plan decides only whether this PC carries the entry.
 */
function toolkitRows(f, deps = {}) {
  let entries = deps.entries;
  if (!Array.isArray(entries)) {
    try {
      entries = require("./resource-paths.cjs").readConfigJson("agent-toolkit.json", null)?.value
        ?.prefetch;
      if (!Array.isArray(entries)) entries = [];
    } catch {
      entries = [];
    }
  }
  const facts = gateFactsOf(f);
  const arch = archOf(f);
  const vendors = new Set(facts?.gpus || []);
  const standard = f?.admin === false;
  return entries
    .filter((entry) => isRecord(entry) && text(entry.id))
    .map((entry) => {
      const onDemand = entry.verdict === "ON-DEMAND";
      const wanted = gpuVendorsOf(entry.requires);
      let reason = "";
      if (onDemand) reason = "on demand: installed when a feature needs it";
      else if (
        wanted.length &&
        entry.requires !== "nvidia-gpu" &&
        facts &&
        !wanted.some((v) => vendors.has(v))
      )
        reason = "no GPU available";
      else if (entry.requires === "nvidia-gpu" && facts && !vendors.has("nvidia"))
        reason = "no GPU available";
      else reason = fitReason(entry, facts);
      const needsAdmin = Boolean(entry.elevated || entry.uac);
      const home = homeOf(entry);
      return {
        id: entry.id,
        group: "toolkit",
        kind: "tool",
        category: text(entry.category),
        state: reason ? "skipped-by-plan" : "planned",
        ...(reason ? { reason } : {}),
        bytes: positive(entry.approxBytes) ?? 0,
        home: home === "machine" ? "machine" : "friday-root",
        needsAdmin,
        ...(needsAdmin && standard
          ? {
              manual:
                "needs administrator: run setup from an administrator window, or accept the Windows prompt with an administrator account; without one, install it later from the Install Manager",
            }
          : {}),
        arch: archSupport(entry, arch),
      };
    })
    .map(withDestination);
}

/* ------------------------------------------------------------------ budgets */

/**
 * The disk each drive must hold: the system drive (tools whose home is `machine`, the platform installs), the FRIDAY
 * drive (everything FRIDAY owns) and Ollama's model drive (the chat model), each with the plan headroom. `needs` is
 * `{ system, friday, ollama }` in bytes; `free` is `{ system, friday, ollama }` in GB (null when not measured). A drive
 * that cannot hold its need is `ok: false` with the reason, so the plan fails early on the drive that is tight.
 */
function driveBudgets(free, needs, thresholds, reserveBytes = GIB) {
  const head = thresholds.planHeadroom;
  const out = [];
  for (const [drive, role] of [
    ["system", "the system drive"],
    ["friday", "the FRIDAY drive"],
    ["ollama", "Ollama's model drive"],
  ]) {
    const freeGb = positive(free?.[drive]);
    const need = Math.max(0, Number(needs?.[drive]) || 0);
    if (drive === "ollama" && freeGb === null) continue;
    const needGb = round1((need * head) / GIB);
    const roomGb = freeGb === null ? null : round1(Math.max(0, freeGb - reserveBytes / GIB));
    const known = roomGb !== null;
    const fits = !known || needGb <= roomGb;
    out.push({
      drive,
      role,
      freeGb,
      needBytes: Math.round(need),
      needGb,
      headroom: head,
      ok: fits,
      ...(known && !fits
        ? {
            reason: `not enough disk space on ${role}: needs ${needGb} GB (with ${Math.round((head - 1) * 100)}% headroom), ${roomGb} GB free`,
          }
        : {}),
      ...(!known ? { note: "free space not measured" } : {}),
    });
  }
  return out;
}

module.exports = {
  gpuVendorsOf,
  fitTokens,
  hardwareGated,
  hasFitGate,
  homeOf,
  fitReason,
  gateFactsOf,
  RAM_SLACK,
  FIT_REQUIRES,
  versionAtLeast,
  archOf,
  archSupport,
  driverRow,
  npuRow,
  platformRows,
  toolkitRows,
  destinationOf,
  withDestination,
  destinationPath,
  driveBudgets,
};

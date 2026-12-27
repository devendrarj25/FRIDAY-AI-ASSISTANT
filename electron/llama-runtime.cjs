/**
 * llama.cpp as a local engine FRIDAY installs and runs herself.
 *
 * Setup installs the build of THIS PC from the pinned Windows release (`config/local-runners.json` and
 * `config/friday-core.json`, every zip checked against its SHA-256) into `<FRIDAY_ROOT>/runtime/engines/llama.cpp/<tag>-<build>/`
 * (`electron/engine-install.cjs` `installPinnedLlama`); the Install Manager runs the same chain against the newest
 * release. Nothing here touches the system PATH or needs administrator rights. `findServer` gives the `llama-server`
 * binary to start, and `preferred` picks the chat model FRIDAY downloaded when more than one GGUF sits in the models folder.
 *
 * The BUILD is picked by the measured facts (`backendChain`): a PC with no GPU gets the one CPU zip (the release has no
 * separate AVX2 or AVX-512 zips any more: the CPU backends are loaded at run time); an NVIDIA card gets the CUDA 13.5 zip
 * (driver 580 or newer, compute 7.5 or newer) or the CUDA 12.4 zip (CUDA 12 driver, compute 5.0 up to 7.5 only this one)
 * together with the matching cudart zip, judged by the card's TOTAL video memory (4 GB at least), never by what is free
 * right now; an AMD discrete card gets ROCm, then Vulkan; any other GPU Vulkan; Windows on ARM the arm64 CPU zip.
 * Every GPU zip carries `llama-server.exe` and the CPU backends itself. `planAssets` matches the release's asset names
 * (patterns, case-insensitive; the old avx and noavx zip names stay as fallbacks for an older release) and reads each
 * digest from the release (a zip without one is refused). After an install a health check runs the binary (20 s at most:
 * a CUDA build loads hundreds of MB of DLLs on its first start, and a cold disk under a virus scan is slow); a
 * build that does not start is removed and the next step down (CUDA, Vulkan, CPU) is tried, with the reason recorded.
 *
 * FRIDAY Core is started from `config/friday-core.json` (`coreLaunch`): its own free loopback port, a per-launch API key
 * that lives in memory and reaches the server through its environment (never the command line, never a file), and
 * the flags in `coreArgs`. The server binary may be named `friday-runtime-llm` or the upstream `llama-server`.
 *
 * The zip is unpacked by Python's zipfile after every entry is checked to stay inside the target folder, so a
 * zip with a `..` or absolute path cannot write elsewhere.
 */
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const exeName = (name) => (process.platform === "win32" ? `${name}.exe` : name);
/** The runtime binary, in order of preference: FRIDAY's own name first, the upstream name next to it. */
const SERVER_NAMES = ["friday-runtime-llm", "llama-server"].map(exeName);
/** The chat model setup downloads for her; its file name carries this id. */
const DEFAULT_CHAT_ID = "qwen3-4b";

const engineDir = (root) => path.join(root, "runtime", "engines", "llama.cpp");

function walk(dir, depth, hit) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && hit(entry.name)) return full;
  }
  if (depth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = walk(path.join(dir, entry.name), depth - 1, hit);
    if (found) return found;
  }
  return null;
}

const ENGINE_MARKER = ".friday-engine.json";

/** The marker an installer wrote in an engine folder, or null when it is missing, unreadable or not an object. */
function readFolderMarker(dir, fsApi = fs) {
  try {
    const marker = JSON.parse(fsApi.readFileSync(path.join(dir, ENGINE_MARKER), "utf8"));
    return marker && typeof marker === "object" && !Array.isArray(marker) ? marker : null;
  } catch {
    return null;
  }
}

/**
 * The engine folders under `base`, active first. Order: a folder whose marker is readable and not marked unhealthy,
 * then the rest; within a group the marker's `installedAt` (newest first, a missing or non-numeric one counts as the
 * oldest), and only then the folder name (numeric, newest first). The name alone is not the order: a CPU fallback
 * installed after a broken CUDA build of the same tag must be the one in use.
 */
function orderedFolders(base, fsApi = fs) {
  let entries = [];
  try {
    entries = fsApi
      .readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !/\.(staging|prev)$/.test(e.name));
  } catch {
    return [];
  }
  return entries
    .map((e) => {
      const dir = path.join(base, e.name);
      const marker = readFolderMarker(dir, fsApi);
      const at = Number(marker?.installedAt);
      return {
        name: e.name,
        dir,
        marker,
        trusted: Boolean(marker) && marker.healthy !== false && marker.active !== false,
        at: Number.isFinite(at) && typeof marker?.installedAt === "number" ? at : 0,
      };
    })
    .sort(
      (a, b) =>
        Number(b.trusted) - Number(a.trusted) ||
        b.at - a.at ||
        b.name.localeCompare(a.name, undefined, { numeric: true }),
    );
}

/**
 * The runtime FRIDAY installed (the folder installed last wins, see orderedFolders), or null. In one folder the
 * `friday-runtime-llm` name wins over the upstream `llama-server` name; either is accepted.
 */
function findServer(root) {
  if (!root) return null;
  for (const { dir } of orderedFolders(engineDir(root))) {
    for (const wanted of SERVER_NAMES) {
      const found = walk(dir, 2, (name) => name.toLowerCase() === wanted);
      if (found) return found;
    }
  }
  return null;
}

const installed = (root) => Boolean(findServer(root));

/**
 * The build in use, read from its engine marker: `{ server, backend, trusted, marked, installedAt }`, or null with nothing installed.
 * `backend` is null for a folder with no marker (a build the owner put there); `trusted` is false when the marker
 * says the build is unhealthy or inactive. The folder order is the one `findServer` uses.
 */
function installedBuild(root, fsApi = fs) {
  if (!root) return null;
  for (const { dir, marker, trusted } of orderedFolders(engineDir(root), fsApi)) {
    for (const wanted of SERVER_NAMES) {
      const found = walk(dir, 2, (name) => name.toLowerCase() === wanted);
      if (found) {
        const backend = typeof marker?.backend === "string" ? marker.backend : null;
        // When the installer put this build in (epoch ms), or null: the update cadence reads its age.
        const at = Number(marker?.installedAt);
        return {
          server: found,
          backend,
          trusted,
          marked: Boolean(marker),
          installedAt: Number.isFinite(at) && at > 0 ? at : null,
        };
      }
    }
  }
  return null;
}

/** The backend of the healthy build in use ("cpu", "vulkan", "rocm" or "cuda"), or null: none, no marker, or unhealthy. */
function installedBackend(root, fsApi = fs) {
  const build = installedBuild(root, fsApi);
  return build?.trusted ? build.backend : null;
}

/**
 * How far a backend is up the ladder: CPU, OpenCL (Adreno), Vulkan, then the optional vendor builds (OpenVINO, SYCL, ROCm:
 * only installed after a health check, so one that is in use outranks the Vulkan build it sits beside), CUDA on top.
 * An unknown name ranks with the CPU.
 */
const backendRank = (backend) =>
  Math.max(0, ["cpu", "opencl", "vulkan", "openvino", "sycl", "rocm", "cuda"].indexOf(backend));

/** With several GGUF files and no choice made, the chat model setup downloaded is used; otherwise null. */
function preferred(paths) {
  const mine = (paths || []).filter((p) =>
    path.basename(p).toLowerCase().replace(/_/g, "-").includes(DEFAULT_CHAT_ID),
  );
  return mine.length === 1 ? mine[0] : null;
}

const SAFE_EXTRACT = `
import os, sys, zipfile
zip_path, dest = sys.argv[1], os.path.realpath(sys.argv[2])
os.makedirs(dest, exist_ok=True)
with zipfile.ZipFile(zip_path) as z:
    for info in z.infolist():
        target = os.path.realpath(os.path.join(dest, info.filename))
        if target != dest and not target.startswith(dest + os.sep):
            sys.stderr.write("unsafe path in zip: " + info.filename + "\\n")
            sys.exit(3)
    z.extractall(dest)
print("ok")
`;

/** Unpack a zip into `dest` through Python's zipfile. `run` is injected by tests. */
function extractZip(zip, dest, { python = process.env.FRIDAY_PYTHON || "python", run } = {}) {
  const exec =
    run ||
    ((cmd, args) =>
      new Promise((resolve) => {
        execFile(cmd, args, { timeout: 120_000, windowsHide: true }, (err, stdout, stderr) =>
          resolve({
            ok: !err,
            output: String(stdout || "").trim(),
            error: err ? String(stderr || err.message) : null,
          }),
        );
      }));
  return exec(python, ["-I", "-c", SAFE_EXTRACT, zip, dest]);
}

/**
 * Put a downloaded release zip in place. Returns { ok, server } or { ok: false, error }.
 * An already installed server for the same tag is kept as it is.
 */
async function installFromZip(root, zip, tag, deps = {}) {
  if (!root || !zip || !fs.existsSync(zip))
    return { ok: false, error: "the llama.cpp zip is not on disk" };
  const dest = path.join(
    engineDir(root),
    String(tag || "release").replace(/[^A-Za-z0-9._-]/g, "_"),
  );
  const before = findServer(root);
  if (before && before.startsWith(dest)) return { ok: true, server: before, kept: true };
  const out = await extractZip(zip, dest, deps);
  if (!out.ok) return { ok: false, error: out.error || "the zip could not be unpacked" };
  const server = findServer(root);
  return server
    ? { ok: true, server }
    : { ok: false, error: "the zip was unpacked but holds no llama-server" };
}

/* --------------------------------------------------------- build by facts */

/**
 * An NVIDIA card needs this much TOTAL video memory to be worth a CUDA build (weights plus cache plus the desktop).
 * The total is what the card is; the memory that happens to be free right now (a browser, a game) is a runtime
 * guard, never a reason to install the CPU build on a PC that has a GPU.
 */
const MIN_CUDA_VRAM_GB = 4;
/** The CUDA 13 builds need compute capability 7.5 (Turing) or newer. */
const MIN_COMPUTE_CAP = 7.5;
/** The CUDA 12 builds still run on compute capability 5.0 (Maxwell) up to 7.5; below 5.0 there is no CUDA build. */
const MIN_COMPUTE_CAP_CUDA12 = 5;
/** Every backend a build can have, best first (the default chain holds CUDA, Vulkan and the CPU; the rest are optional steps). */
const BACKENDS = Object.freeze(["cuda", "rocm", "sycl", "openvino", "vulkan", "opencl", "cpu"]);

/**
 * "arm64" on Windows on ARM, "x64" for everything else, including a fact that is missing or unreadable. An x64
 * FRIDAY running by emulation on an ARM64 PC (hardware facts `x64-emulated-on-arm64`) is an ARM64 PC: llama-server
 * is its own process, so the native arm64 build runs there at full speed beside the emulated app; when no arm64
 * build is pinned, the setup plan falls back to the x64 zip and says so.
 */
const ARM_ARCH = /^(arm64|aarch64|x64-emulated-on-arm64)$/i;
const archOf = (facts) => {
  if (!facts || typeof facts !== "object") return "x64";
  // The probe's `cpu.arch` knows about emulation; the top-level `arch` is the process arch, which reads "x64" for the
  // x64 Node that setup installs on Windows on ARM. Any of the three naming ARM64 makes this an ARM64 PC.
  const raws = [facts.cpu?.arch, facts.arch, facts.os?.arch];
  return raws.some((r) => ARM_ARCH.test(String(r ?? "").trim())) ? "arm64" : "x64";
};

const finite = (v) => {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const cudaLevel = (text) => {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(text ?? "").trim());
  return m ? Number(`${m[1]}.${m[2] ?? "0"}`) : null;
};

/**
 * The one NVIDIA driver floor table of FRIDAY (Windows display driver numbers), read from `config/setup-thresholds.json`
 * (`electron/setup-thresholds.cjs`, the file the plan, Doctor and the training kit read): CUDA 12 builds from 527.41, the
 * CUDA 12.9 libraries from 576.02, CUDA 13 from the 580 branch (it starts at 580.65, so 580 and 580.65 give the same
 * answer on every released driver; the exact CUDA 13.0 figure is unverified), and nothing below 527.41.
 */
const DRIVER_FLOORS = (() => {
  const tiers = require("./setup-thresholds.cjs").load().driverFloors.nvidia;
  const of = (cuda, fallback) => tiers.tiers.find((t) => t.cuda === cuda)?.driver ?? fallback;
  return Object.freeze({
    cuda13: of("13", "580"),
    cuda129: of("12.9", "576.02"),
    cuda12: tiers.min,
  });
})();
const CUDA13_MIN_DRIVER = Math.floor(Number(DRIVER_FLOORS.cuda13));
const CUDA12_MIN_DRIVER = Object.freeze(DRIVER_FLOORS.cuda12.split(".").map(Number));
/**
 * The oldest CUDA build llama.cpp ships for Windows (cuda-12.4, the build the plan names below CUDA 13) and the driver it
 * needs, from config/gpu-driver-floors.json. A driver that offers CUDA 12.0 to 12.3 only runs no llama.cpp CUDA build: the
 * plan, the installer and Doctor then agree on the next step (Vulkan) instead of the plan naming a build the installer refuses.
 */
const LLAMA_CUDA_MIN = Object.freeze(
  (() => {
    try {
      const row = require("./gpu-driver.cjs")
        .loadFloors()
        .nvidia.cuda.find((r) => String(r.cuda) === "12.4");
      if (row && row.minDriver) return { cuda: 12.4, driver: String(row.minDriver) };
    } catch {
      /* the built-in figure below */
    }
    return { cuda: 12.4, driver: "551.61" };
  })(),
);
/** `cudaReady` is the hardware probe's "this driver runs CUDA 12 applications": the level when no number says more. */
const CUDA_READY_LEVEL = 12;
/** The driver number the vendor prints ("551.61"): a Windows WMI string such as 31.0.15.5161 or 32.0.15.8088 is read first. */
const { nvidiaDriverNumber } = require("./pc-identity.cjs");
const driverParts = (value) => {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(nvidiaDriverNumber(value) ?? "").trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
};
/**
 * The CUDA level a display-driver number (`610.88`, or a Windows `32.0.15.8088`) supports when nvidia-smi did not print
 * "CUDA Version:": 13 from driver 580, 12 from driver 527.41, null below that (or when the text is not a driver number).
 * The same threshold `setup-plan.cjs` uses to name the CUDA 13.5 build, so the plan text and the install chain give one answer.
 */
function cudaLevelFromDriver(value) {
  const parts = driverParts(value);
  if (!parts) return null;
  const [major, minor] = parts;
  if (major >= CUDA13_MIN_DRIVER) return 13;
  if (
    major > CUDA12_MIN_DRIVER[0] ||
    (major === CUDA12_MIN_DRIVER[0] && minor >= CUDA12_MIN_DRIVER[1])
  )
    return 12;
  return null;
}

/**
 * True when the card's driver runs CUDA 12 but no CUDA build llama.cpp ships (below 12.4): nvidia-smi's own level when it
 * printed one, else the driver number against the 12.4 floor. An unread driver is never called too old here.
 */
function belowLlamaCuda(card, facts) {
  const f = facts && typeof facts === "object" ? facts : {};
  const smi = cudaLevel(f.cuda?.driverCuda);
  if (smi !== null) return smi >= 12 && smi < 13 && smi < LLAMA_CUDA_MIN.cuda;
  const number = nvidiaDriverNumber(card?.driver ?? f.driverVersion);
  if (!driverParts(number)) return false;
  return !require("./cuda-tags.cjs").driverAtLeast(String(number), LLAMA_CUDA_MIN.driver);
}

/**
 * What is known of the NVIDIA driver of a card, and why it cannot run CUDA 12 when it cannot: one cause each, so no text
 * says "no GPU" for a discrete card or "unsupported" for a missing driver.
 *   ok          the driver number, or its own nvidia-smi level, runs CUDA 12 (`number`, `level`)
 *   absent      no driver text and nvidia-smi did not answer: the NVIDIA driver is not installed
 *   below-floor the driver number is older than 527.41 (named in `reason`, `floor`)
 *   unmeasured  a driver is there but its version or CUDA level could not be read
 */
function nvidiaDriverState(card, facts) {
  const f = facts && typeof facts === "object" ? facts : {};
  const raw = card?.driver ?? f.driverVersion;
  const hasText = raw !== null && raw !== undefined && String(raw).trim() !== "";
  const number = hasText ? String(nvidiaDriverNumber(raw)).trim() : null;
  const parts = hasText ? driverParts(raw) : null;
  const smi = cudaLevel(f.cuda?.driverCuda);
  const level = smi ?? cudaLevelFromDriver(raw);
  const floor = DRIVER_FLOORS.cuda12;
  // nvidia-smi's own "CUDA Version" is a measurement and wins over the number; a number below the floor rules CUDA out
  // only when nothing measured says otherwise (a `cudaReady` flag alone never overrides a driver older than the floor).
  if (smi !== null && smi >= 12) return { state: "ok", number, floor, level: smi, reason: "" };
  if (parts && cudaLevelFromDriver(raw) === null)
    return {
      state: "below-floor",
      number,
      floor,
      level: null,
      reason: `the NVIDIA driver ${number} is older than ${floor}, which CUDA 12 needs`,
    };
  if (level !== null && level >= 12) return { state: "ok", number, floor, level, reason: "" };
  // A CUDA level that was read and is below 12 is a measured, too-old driver: say so, not "could not be read".
  if (level !== null)
    return {
      state: "below-floor",
      number,
      floor,
      level,
      reason: `the NVIDIA driver${number ? ` ${number}` : ""} supports CUDA ${level} only, and CUDA 12 needs driver ${floor} or newer`,
    };
  if (!hasText && smi === null && f.cudaReady !== true)
    return {
      state: "absent",
      number: null,
      floor,
      level: null,
      reason: "the NVIDIA driver is not installed",
    };
  return {
    state: "unmeasured",
    number,
    floor,
    level: null,
    reason: "the NVIDIA driver version or its CUDA level could not be read",
  };
}

/** `yes`, `no` or `unmeasured`: a Vulkan probe that did not answer (null) is unknown, and unknown is never usable. */
const vulkanState = (facts) =>
  facts?.vulkan === true ? "yes" : facts?.vulkan === false ? "no" : "unmeasured";
/** The skip text of a Vulkan step: no driver was found, or Vulkan was not measured. */
const vulkanSkipText = (facts) =>
  vulkanState(facts) === "unmeasured"
    ? "Vulkan was not measured on this PC"
    : "no Vulkan driver was found";

/** The CPU build variant the processor's flags allow: avx512, avx2, plain (no AVX2) or cpu (flags not measured). */
function cpuVariant(facts) {
  const cpu = facts && typeof facts.cpu === "object" && facts.cpu ? facts.cpu : {};
  if (cpu.avx512 === true && cpu.avx2 !== false) return "avx512";
  if (cpu.avx2 === true) return "avx2";
  if (cpu.avx2 === false) return "plain";
  return "cpu";
}

/** The skip text of every GPU step on a PC with no usable graphics device at all (decision D-7: one exact sentence). */
const NO_GPU = "no GPU available";
/** An Intel Arc card needs this much dedicated video memory to be worth the SYCL build next to Vulkan. */
const MIN_SYCL_VRAM_GB = 6;

/**
 * Is this AMD card on the list the ROCm (HIP) Windows build supports: Radeon RX 7600 to 7900 and Radeon PRO W7500 to
 * W7900 (docs.ollama.com/gpu, checked 2026-12-04)? The list is a vendor fact, so it is read from the adapter name;
 * every other AMD card, and every integrated part, is served by Vulkan. Unknown names are not listed.
 */
function rocmListed(gpu) {
  const name = String(gpu?.name ?? "");
  return /\bRX\s*7[6-9]\d0\b/i.test(name) || /\bW7[5-9]00\b/i.test(name);
}

/** A Qualcomm Adreno part (Snapdragon X): the OpenCL build runs on it. */
const isAdreno = (gpu) => gpu?.vendor === "qualcomm" || /adreno/i.test(String(gpu?.name ?? ""));

/**
 * The builds worth trying on this PC, best first, the builds that may be added after a health check (`optional`), and
 * why each skipped one was skipped. Pure; the only card name it reads is the vendor's own ROCm list.
 *
 *   NVIDIA          cuda (13.5 with driver >= 580 and compute capability >= 7.5, else 12.4; see `planAssets`), vulkan, cpu
 *   AMD             vulkan, cpu; `optional`: rocm, only on a card of the ROCm list, installed beside Vulkan
 *   Intel Arc       vulkan, cpu; `optional`: sycl (dedicated >= 6 GB), openvino (any Intel graphics part or NPU)
 *   Windows on ARM  cpu (arm64); `optional`: opencl-adreno, vulkan-arm64
 *   no GPU          cpu only; every GPU step is skipped with the exact reason `no GPU available`
 *
 * An optional step is installed by `installPinnedLlama` only when the base build started; a failed health check
 * removes it and the base build stays in use. `options.computeCap` is the CUDA compute capability a probe read
 * (nvidia-smi `compute_cap`); unknown does not rule CUDA out, because the health check after the install is the final
 * word. `options.cudaFloor` is the lowest capability the caller's own CUDA build runs on (default 5.0, the llama.cpp
 * CUDA 12 zip; an engine whose build needs Turing passes `MIN_COMPUTE_CAP`). Below 7.5 the entry is CUDA 12 only
 * (`maxMajor: 12`), never the CUDA 13 build. The video memory that counts is the card's TOTAL: what is free right now
 * is a runtime guard, not an install rule.
 */
function backendChain(facts, options = {}) {
  const f = facts && typeof facts === "object" ? facts : {};
  const gpus = Array.isArray(f.gpus) ? f.gpus.filter((g) => g && typeof g === "object") : [];
  const noGpu = gpus.length === 0;
  const nvidia = gpus.find((g) => g.vendor === "nvidia") || null;
  const chain = [];
  const optional = [];
  const skipped = [];
  const vulkanAnswers = f.vulkan === true && !noGpu;

  if (archOf(f) === "arm64") {
    // Windows on ARM runs the native arm64 CPU build; the x64 GPU builds are not offered there.
    const x64Only = noGpu
      ? NO_GPU
      : "this PC is Windows on ARM; the x64 GPU builds (CUDA, ROCm, SYCL, OpenVINO) do not run there";
    for (const backend of ["cuda", "rocm", "sycl", "openvino"])
      skipped.push({ backend, reason: x64Only });
    chain.push({ backend: "cpu", variant: "cpu", arch: "arm64", assetId: "cpu-arm64" });
    if (gpus.some(isAdreno))
      optional.push({
        backend: "opencl",
        variant: "opencl-adreno",
        arch: "arm64",
        optional: true,
        assetId: "opencl-adreno-arm64",
      });
    else
      skipped.push({
        backend: "opencl",
        reason: noGpu ? NO_GPU : "no Adreno graphics part was found",
      });
    if (vulkanAnswers)
      optional.push({
        backend: "vulkan",
        variant: "vulkan",
        arch: "arm64",
        optional: true,
        assetId: "vulkan-arm64",
      });
    else
      skipped.push({
        backend: "vulkan",
        reason: noGpu ? NO_GPU : vulkanSkipText(f),
      });
    return { chain, optional, skipped };
  }

  if (!nvidia)
    skipped.push({
      backend: "cuda",
      reason: noGpu ? NO_GPU : "no NVIDIA graphics card was found",
    });
  else {
    // The level nvidia-smi printed; without one, the level of the driver number itself (never a blind guess). A driver
    // number below the floor rules CUDA out even when the probe's `cudaReady` flag says otherwise.
    const driver = nvidiaDriverState(nvidia, f);
    const level =
      cudaLevel(f.cuda?.driverCuda) ?? cudaLevelFromDriver(nvidia.driver ?? f.driverVersion);
    const cap = finite(options.computeCap ?? nvidia.computeCap ?? f.computeCap);
    const total = finite(nvidia.vramGb);
    // llama.cpp's CUDA 12 build runs from compute capability 5.0; a caller whose own build needs Turing passes 7.5.
    const floor = finite(options.cudaFloor) ?? MIN_COMPUTE_CAP_CUDA12;
    if (driver.state === "below-floor" || (level !== null ? level < 12 : f.cudaReady !== true))
      skipped.push({
        backend: "cuda",
        reason:
          driver.state === "ok" ? "the NVIDIA driver does not support CUDA 12" : driver.reason,
      });
    else if (options.cudaBuildMin !== null && belowLlamaCuda(nvidia, f))
      // `options.cudaBuildMin: null` is a caller whose CUDA build runs from CUDA 12.0 (the llama-cpp-python cu121 wheel).
      skipped.push({
        backend: "cuda",
        reason: `the NVIDIA driver supports CUDA 12.x below ${LLAMA_CUDA_MIN.cuda} only; the CUDA build needs driver ${LLAMA_CUDA_MIN.driver} or newer`,
      });
    else if (cap !== null && cap < floor)
      skipped.push({
        backend: "cuda",
        reason: `compute capability ${cap} is below ${floor}`,
      });
    else if (total === null && nvidia.vramCapped !== true)
      skipped.push({ backend: "cuda", reason: "the card's video memory could not be measured" });
    else if (total !== null && total < MIN_CUDA_VRAM_GB)
      skipped.push({
        backend: "cuda",
        reason: `the card has ${total} GB of video memory in total; ${MIN_CUDA_VRAM_GB} GB is needed`,
      });
    else if (cap !== null && cap < MIN_COMPUTE_CAP)
      // Maxwell, Pascal and Volta: only the CUDA 12 build runs, never the CUDA 13 one, whatever the driver offers.
      chain.push({
        backend: "cuda",
        variant: "cuda",
        driverCuda: Math.min(level ?? CUDA_READY_LEVEL, 12.99),
        maxMajor: 12,
      });
    else chain.push({ backend: "cuda", variant: "cuda", driverCuda: level ?? CUDA_READY_LEVEL });
  }

  // AMD: Vulkan answers on every Radeon and is the default; the ROCm build is an optional step for the cards the vendor
  // lists, added beside Vulkan after its own health check.
  const amd = gpus.find((g) => g.vendor === "amd" && g.integrated !== true);
  if (amd && rocmListed(amd) && f.vulkan === true)
    optional.push({ backend: "rocm", variant: "rocm", optional: true, assetId: "rocm-10.0-x64" });
  else if (amd)
    skipped.push({
      backend: "rocm",
      reason: rocmListed(amd)
        ? `${vulkanSkipText(f)}, so the AMD graphics driver is not known to work`
        : "this AMD card is not on the ROCm list (Radeon RX 7600 to 7900, PRO W7500 to W7900); Vulkan is used",
    });
  else if (gpus.some((g) => g.vendor === "amd" && g.integrated === true))
    skipped.push({ backend: "rocm", reason: "an integrated AMD graphics part uses Vulkan" });
  else if (noGpu) skipped.push({ backend: "rocm", reason: NO_GPU });

  // Intel: Vulkan is the default; SYCL (Arc cards with 6 GB or more of their own memory) and OpenVINO (any Intel
  // graphics part or NPU) are optional steps beside it.
  const intel = gpus.filter((g) => g.vendor === "intel");
  const arc = intel.find((g) => g.integrated !== true);
  const arcGb = finite(arc?.vramGb);
  if (arc && f.vulkan === true && arcGb !== null && arcGb >= MIN_SYCL_VRAM_GB)
    optional.push({ backend: "sycl", variant: "sycl", optional: true, assetId: "sycl-x64" });
  else if (arc)
    skipped.push({
      backend: "sycl",
      reason:
        f.vulkan !== true
          ? `${vulkanSkipText(f)}, so the Intel graphics driver is not known to work`
          : arcGb === null
            ? "the Intel card's video memory could not be measured"
            : `the Intel card has ${arcGb} GB of video memory; ${MIN_SYCL_VRAM_GB} GB is needed for SYCL`,
    });
  else if (intel.length)
    skipped.push({ backend: "sycl", reason: "an integrated Intel graphics part uses Vulkan" });
  else if (noGpu) skipped.push({ backend: "sycl", reason: NO_GPU });
  if (intel.length || (f.npu?.present === true && !noGpu))
    optional.push({
      backend: "openvino",
      variant: "openvino",
      optional: true,
      assetId: "openvino-2026.4.1-x64",
    });
  else if (noGpu) skipped.push({ backend: "openvino", reason: NO_GPU });

  if (vulkanAnswers) {
    const vulkanStep = { backend: "vulkan", variant: "vulkan", assetId: "vulkan-x64" };
    // A bigger AMD or Intel card beside a small NVIDIA one: a CUDA build reaches only the NVIDIA card, while the Vulkan
    // build drives the bigger card the chat plan sized the model for. Vulkan goes first; CUDA stays the next step.
    const nvidiaGb = finite(nvidia?.vramGb);
    const other = gpus
      .filter((g) => (g.vendor === "amd" || g.vendor === "intel") && g.integrated !== true)
      .sort((a, b) => (finite(b.vramGb) ?? -1) - (finite(a.vramGb) ?? -1))[0];
    const otherGb = finite(other?.vramGb);
    const cudaAt = chain.findIndex((s) => s.backend === "cuda");
    if (cudaAt >= 0 && nvidiaGb !== null && otherGb !== null && otherGb > nvidiaGb) {
      chain.splice(cudaAt, 0, {
        ...vulkanStep,
        reason: `the ${other.vendor.toUpperCase()} card (${otherGb} GB) has more video memory than the NVIDIA card (${nvidiaGb} GB); Vulkan is used first`,
      });
    } else chain.push(vulkanStep);
  } else
    skipped.push({
      backend: "vulkan",
      reason: noGpu
        ? NO_GPU
        : f.vulkan === true
          ? "no real graphics device for Vulkan"
          : vulkanSkipText(f),
    });

  chain.push({ backend: "cpu", variant: cpuVariant(f), assetId: "cpu-x64" });
  return { chain, optional, skipped };
}

/** The step below one that failed: cuda, then vulkan, then cpu (only entries the chain lists). */
function nextStep(chain, failedBackend) {
  const at = chain.findIndex((entry) => entry.backend === failedBackend);
  return at >= 0 ? chain[at + 1] || null : null;
}

const asset = (a) => ({ name: a.name, url: a.url, bytes: a.bytes || 0, sha256: a.sha256 || "" });
const ARCH = "x64";
/** The CPU zips of one variant and architecture; older releases also named avx512, avx2 and noavx zips. */
const cpuPatterns = (variant, arch) => {
  const cpu = new RegExp(`-bin-win-cpu-${arch}\\.zip$`, "i");
  if (arch !== "x64") return [cpu];
  if (variant === "avx512") return [new RegExp(`-bin-win-avx512-${ARCH}\\.zip$`, "i"), cpu];
  if (variant === "avx2") return [new RegExp(`-bin-win-avx2-${ARCH}\\.zip$`, "i"), cpu];
  if (variant === "plain") return [new RegExp(`-bin-win-(?:noavx|avx)-${ARCH}\\.zip$`, "i"), cpu];
  return [cpu];
};
/** Builds picked by name for an optional step: the AMD ROCm build, the Intel SYCL and OpenVINO builds and the Adreno OpenCL build (never in the default chain). */
const OTHER_GPU = {
  rocm: /^llama-.*-bin-win-rocm-(\d+(?:\.\d+)*)-x64\.zip$/i,
  sycl: /^llama-.*-bin-win-sycl-x64\.zip$/i,
  openvino: /^llama-.*-bin-win-openvino-(\d+(?:\.\d+)*)-x64\.zip$/i,
  opencl: /^llama-.*-bin-win-opencl-adreno-arm64\.zip$/i,
};
const CUDA_MAIN = /^llama-b\d+-bin-win-cuda-(\d+\.\d+)-x64\.zip$/i;
/**
 * Does a build fit the driver's CUDA level? A level nvidia-smi printed with its minor (12.4) needs a build at that minor or
 * lower, while a 13.x build runs on any CUDA 13 driver. A whole-number level (13, or 12 derived from the driver number)
 * is compared by major: CUDA minor-version compatibility lets any 12.x build run on a CUDA 12 driver.
 */
const cudaBuildFits = (build, driver) =>
  Number.isInteger(driver)
    ? Math.floor(build) <= driver
    : build <= driver || (Math.floor(build) >= 13 && Math.floor(build) === Math.floor(driver));
const cudartFor = (minor) =>
  new RegExp(`^cudart-llama-bin-win-cuda-${minor.replace(".", "\\.")}-x64\\.zip$`, "i");

/**
 * The zips of one chain step out of a release's asset list. CUDA: the newest 12.x or 13.x build the driver supports and
 * the cudart zip of the same minor (both are needed); ROCm, SYCL and OpenVINO by name; arm64 only the arm64 CPU zip. Every zip must carry a digest: one without is not installable.
 * Returns `{ ok, zips, variant }` or `{ ok: false, reason }`.
 */
function planAssets(entry, assets) {
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && a.name && a.url);
  let zips = [];
  let variant = entry.variant;
  if (entry.backend === "cuda") {
    const driver = finite(entry.driverCuda);
    if (driver === null)
      return { ok: false, reason: "the NVIDIA driver's CUDA level is unknown for this step" };
    const builds = list
      .map((a) => ({ a, m: CUDA_MAIN.exec(a.name) }))
      .filter(
        (x) =>
          x.m &&
          Number(x.m[1]) >= 12 &&
          Math.floor(Number(x.m[1])) <= (entry.maxMajor ?? Infinity) &&
          cudaBuildFits(Number(x.m[1]), driver),
      )
      .sort((x, y) => Number(y.m[1]) - Number(x.m[1]));
    for (const { a, m } of builds) {
      const rt = list.find((x) => cudartFor(m[1]).test(x.name));
      if (rt) {
        zips = [asset(a), asset(rt)];
        variant = `cuda-${m[1]}`;
        break;
      }
    }
    if (!zips.length)
      return {
        ok: false,
        reason: `no CUDA build up to CUDA ${driver} with its cudart zip in this release`,
      };
  } else if (entry.backend === "vulkan") {
    const arch = entry.arch === "arm64" ? "arm64" : ARCH;
    const hit = list.find((a) =>
      new RegExp(`^llama-.*-bin-win-vulkan-${arch}\\.zip$`, "i").test(a.name),
    );
    if (!hit) return { ok: false, reason: "this release has no Vulkan build for Windows" };
    zips = [asset(hit)];
    if (arch === "arm64") variant = "vulkan-arm64";
  } else if (Object.hasOwn(OTHER_GPU, entry.backend)) {
    const hit = list.find((a) => OTHER_GPU[entry.backend].test(a.name));
    if (!hit)
      return { ok: false, reason: `this release has no ${entry.backend} build for Windows` };
    zips = [asset(hit)];
    const level = OTHER_GPU[entry.backend].exec(hit.name)?.[1];
    variant = level
      ? `${entry.backend}-${level}`
      : entry.backend === "opencl"
        ? "opencl-adreno"
        : entry.backend;
  } else {
    const patterns = cpuPatterns(entry.variant, entry.arch === "arm64" ? "arm64" : ARCH);
    let hit = null;
    for (const p of patterns) {
      hit = list.find((a) => /^llama-/i.test(a.name) && p.test(a.name));
      if (hit) break;
    }
    if (!hit) return { ok: false, reason: "this release has no CPU build for Windows" };
    zips = [asset(hit)];
    variant =
      /-bin-win-(avx512|avx2|noavx|avx)-/i.exec(hit.name)?.[1]?.toLowerCase() ||
      (entry.arch === "arm64" ? "cpu-arm64" : "cpu");
  }
  const missing = zips.find((z) => !/^[a-f0-9]{64}$/.test(z.sha256));
  if (missing) return { ok: false, reason: `the release published no SHA-256 for ${missing.name}` };
  return { ok: true, zips, variant };
}

/** How long `healthCheck` waits for the binary by default: a cold CUDA `--version` loads the ggml and cuBLAS DLLs first. */
const HEALTH_TIMEOUT_MS = 20_000;

/**
 * The health check (HEALTH_TIMEOUT_MS at most): the binary must start and answer. A missing DLL, an unsupported
 * instruction or a driver that refuses the build ends the process with a loader status (0xC...) or no output. The check
 * runs in the binary's own folder, where Windows finds the DLLs that came in the same zip. `exec` is injected by tests.
 * The default is lenient (exit 0, or any output without a loader status), for the installer's fallback chain. `strict`
 * is the one rule Doctor's environment check uses (scripts/doctor-probes.cjs llamaServerProblem): exit 0 AND a version
 * line, with one retry after a timeout (the second start finds the GPU libraries already loaded).
 */
function healthCheck(
  bin,
  args = ["--version"],
  { timeoutMs = HEALTH_TIMEOUT_MS, exec, strict = false } = {},
) {
  const run =
    exec ||
    ((file, argv, opts) =>
      new Promise((resolve) => {
        execFile(file, argv, { ...opts, windowsHide: true }, (err, stdout, stderr) =>
          resolve({
            code: err ? (typeof err.code === "number" ? err.code : -1) : 0,
            killed: Boolean(err && err.killed),
            output: `${stdout || ""}${stderr || ""}`.trim(),
            error: err ? String(err.message || err) : null,
          }),
        );
      }));
  const once = () =>
    Promise.resolve(run(bin, args, { timeout: timeoutMs, cwd: path.dirname(String(bin)) }));
  return once()
    .then((r) => (strict && r && r.killed ? once() : r))
    .then((answer) => {
      const r = answer || {};
      if (r.killed) return { ok: false, reason: `did not answer within ${timeoutMs / 1000} s` };
      const loader = Number(r.code) >= 0xc0000000 || Number(r.code) < 0;
      if (strict) {
        if (Number(r.code) === 0 && /\d/.test(String(r.output || "")))
          return { ok: true, output: r.output };
        if (Number(r.code) === 0) return { ok: false, reason: "it printed no version line" };
      } else if (Number(r.code) === 0 || (r.output && !loader))
        return { ok: true, output: r.output };
      return {
        ok: false,
        reason: loader
          ? `it could not start (exit status 0x${(Number(r.code) >>> 0).toString(16)})`
          : r.error || `exit status ${r.code}`,
      };
    });
}

/** What the active llama-server's folder says about its build (written by the installer), or null. */
function readBackend(root) {
  const server = findServer(root);
  if (!server) return null;
  let dir = path.dirname(server);
  const base = engineDir(root);
  for (let i = 0; i < 4 && dir.startsWith(base) && dir !== base; i += 1) {
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(dir, ".friday-engine.json"), "utf8"));
      if (marker && typeof marker === "object") return { ...marker, server };
    } catch {
      /* look one folder up */
    }
    dir = path.dirname(dir);
  }
  const tag = path.relative(base, server).split(path.sep)[0] || "";
  return {
    id: "llama.cpp",
    tag,
    backend: null,
    version: tag.replace(/^b/i, "").replace(/-.*$/, ""),
    server,
  };
}

/* ------------------------------------------------------ FRIDAY Core launch */

/** Never the stock llama.cpp port: a user's own llama-server and FRIDAY Core must not meet on one socket. */
const STOCK_PORT = 8080;
const LOOPBACK = "127.0.0.1";
/** Core serves one conversation at a time (see coreArgs), so the one slot gets the whole served context. */
const CORE_SLOTS = 1;
/** Decode is memory-bound: threads past this number add contention, not speed. */
const MAX_LLM_THREADS = 8;
/** The ears (speech recognition and the voice stack) keep this many cores while Core runs a turn. */
const EARS_CORES = 2;
const CORE_ROLES = ["default", "lite"];

/**
 * Threads for the language model, leaving cores for the ears. A 4-core PC gives 3 (one core stays for speech
 * recognition and the app), 6 cores give 4, 8 give 6, and the number is capped because decode stops scaling.
 * An unknown core count is treated as 4.
 */
function threadBudget(cpus, topology = null) {
  const n = Number.isInteger(cpus) && cpus > 0 ? cpus : 4;
  const free = n <= 4 ? n - 1 : n - EARS_CORES;
  const budget = Math.max(1, Math.min(MAX_LLM_THREADS, free));
  // With a measured topology the ONE thread rule (electron/cpu-topology.cjs) is the limit: never more than the
  // language model's share of the physical cores the interface leaves free.
  return topology ? Math.max(1, Math.min(budget, llmShare(topology))) : budget;
}

/** The language model's share of the cores under the one thread rule (`recommendThreads(...).split.llm`). */
function llmShare(topology) {
  return require("./cpu-topology.cjs").recommendThreads(topology, { role: "llm" }).split.llm;
}

/**
 * The measured CPU topology of a launch, for the ONE thread rule: `cpu` (the hardware facts' `cpu`, preferred) or the
 * counts the chat plan recorded (`opts.physicalCores`, `opts.performanceCores`, `opts.efficiencyCores`) and the logical
 * count `opts.cpus`. Null when the physical core count was never measured (the launch then keeps the logical budget).
 */
function measuredTopology(cpu, opts = {}) {
  const physical = finite(cpu?.physicalCores) ?? finite(opts.physicalCores);
  if (physical === null || physical < 1) return null;
  const perf = finite(cpu?.performanceCores) ?? finite(opts.performanceCores);
  const effRaw = Number.isInteger(cpu?.efficiencyCores)
    ? cpu.efficiencyCores
    : opts.efficiencyCores;
  return {
    physicalCores: Math.floor(physical),
    logicalThreads: finite(cpu?.logicalCores) ?? finite(opts.cpus),
    performanceCores: perf,
    efficiencyCores: Number.isInteger(effRaw) ? effRaw : null,
  };
}

/** The most threads the speed settings use: decode is memory-bound and stops scaling long before this. */
const TUNING_MAX_THREADS = 16;
/** The KV cache type of the speed settings (half the memory of f16; it needs flash attention). */
const KV_CACHE_TYPE = "q8_0";
/** Above this served window the key-value cache is q8_0 (one rule with Ollama, electron/setup-plan.cjs `runtime`). */
const KV_Q8_ABOVE_CTX = 16384;

/**
 * Speculative decoding: two benchmarked candidates, never a default.
 *   `ngram-mod`  draftless: it guesses the next tokens from the text already in the context, so it costs no video memory
 *                and helps repetitive output (code edits, quoting a document)
 *   `draft-mtp`  the model's OWN draft head (multi-token prediction), inside its file or in the small file its maker
 *                trained for it. Published gains on NVIDIA cards are 1.4x to 2.5x
 * Another, foreign draft model would not fit a small card next to the main one and is refused. Each can also slow a model
 * down, so only a speed measured on this PC turns one on: `speculativeDecision` reads two measured rates and answers
 * `enabled` only when the gain is at least `SPEC_MIN_GAIN`. The flag names follow the llama-server README read 2026-12-26.
 */
const SPEC_CANDIDATE = "ngram-mod";
const SPEC_OWN_HEAD = "draft-mtp";
const SPEC_MIN_GAIN = 0.1;
/** How many tokens the model's own head guesses at a time; two is the usual best start, and six already loses often. */
const SPEC_DEPTH = 2;
const SPEC_DEPTH_MAX = 6;

const specDepth = (value) => {
  const depth = Math.floor(finite(value) ?? SPEC_DEPTH);
  return Math.min(SPEC_DEPTH_MAX, Math.max(1, depth));
};
const ownDraftFile = (row) =>
  typeof row?.draftModel === "string" && row.draftModel.trim()
    ? { draftModel: row.draftModel }
    : {};

/**
 * Decide from two measured decode rates (tokens per second, the same prompt) whether the candidate may be enabled.
 * Pure: `{ enabled, gain, reason }`, with `type` and `depth` when the candidate is the model's own head (`ownHead: true`).
 * No measurement, a bad number or a gain under `SPEC_MIN_GAIN` keeps it off; a foreign draft model stays refused.
 */
function speculativeDecision(measured = {}) {
  const base = finite(measured.baseTokPerSec);
  const spec = finite(measured.specTokPerSec);
  if (measured.draftModel && measured.ownHead !== true)
    return { enabled: false, gain: null, reason: "draft-model-refused" };
  if (base === null || spec === null || base <= 0 || spec <= 0)
    return { enabled: false, gain: null, reason: "not-measured" };
  const gain = spec / base - 1;
  if (gain < SPEC_MIN_GAIN) return { enabled: false, gain, reason: "not-faster-enough" };
  return {
    enabled: true,
    gain,
    reason: "measured-faster",
    ...(measured.ownHead === true
      ? { type: SPEC_OWN_HEAD, depth: specDepth(measured.depth), ...ownDraftFile(measured) }
      : {}),
  };
}

/**
 * The speed settings of one launch, as data (the flags of llama-server's README: `-fa`, `-ctk`/`-ctv`, `-t`,
 * `--n-cpu-moe`/`--cpu-moe`). Flash attention is forced on only where its kernels are the sure path (CUDA, ROCm, the
 * CPU) and stays `auto` on the other backends; the KV cache is q8_0 only when flash attention is on, because a
 * quantised V cache needs it. `-t` is the physical core count (`facts.cpu.physicalCores`, else the logical count
 * through `threadBudget`). A mixture-of-experts model (`opts.moe`) on a GPU keeps its experts on the CPU, all of them
 * (`"all"`) or `opts.nCpuMoe` layers, when it does not fit the card (`opts.modelGb` above the total video memory).
 * `coreArgs` reads the result as its `tuning`; nothing here starts a process.
 *
 * The key-value cache follows ONE rule with Ollama (electron/setup-plan.cjs `runtime.kvCache`): q8_0 when flash
 * attention is on and the served window `opts.ctx` is above `KV_Q8_ABOVE_CTX` (or `opts.tight` says the memory is
 * tight), else f16 (`kvCache: null`, the server default). Without `opts.ctx` the speed settings keep q8_0.
 * `opts.fitTargetMb` is the margin the plan keeps free on the card (`--fit-target`, so the chat model does not starve
 * the speech models); `opts.physicalCores` stands in for the facts' physical core count.
 *
 * @param facts the hardware facts (`cpu.physicalCores`, `gpus[].vramGb`) or null
 * @param opts `backend`, `cpus` (logical), `physicalCores`, `moe`, `modelGb`, `nCpuMoe` (a number or "all"), `ctx`,
 *   `tight`, `fitTargetMb`, `speculative` (a stored `speculativeDecision` answer: the candidate is on only when it
 *   says `enabled: true`)
 * @returns `{ flashAttn, kvCache, threads, nCpuMoe, fitTargetMb }` (plus `speculative` only when a measurement turned it on)
 */
function launchTuning(facts, opts = {}) {
  const backend = opts.backend ?? null;
  const gpu = isGpuBackend(backend);
  const flashAttn = backend === "cuda" || backend === "rocm" || backend === "cpu" ? "on" : "auto";
  const topology = measuredTopology(facts?.cpu, opts);
  const cpuTopo = require("./cpu-topology.cjs");
  // ONE thread rule: the cores the interface leaves free, minus the speech stack's share (hybrid chips: P cores).
  const rule = topology
    ? Math.min(TUNING_MAX_THREADS, llmShare(topology))
    : threadBudget(opts.cpus);
  // Battery rule: half the threads (never under 2) while unplugged, unless the owner chose full power.
  const power = cpuTopo.powerAwareThreads(rule, {
    power: opts.power ?? facts?.power ?? null,
    fullPower: opts.fullPower === true,
  });
  const threads = power.threads;
  const compute = gpu ? require("./engine-fit.cjs").selectComputeGpu(facts) : null;
  const totalVram = Math.max(
    0,
    ...(Array.isArray(facts?.gpus) ? facts.gpus : []).map((g) => finite(g?.vramGb) ?? 0),
  );
  let nCpuMoe = null;
  if (opts.moe === true && gpu) {
    const layers = finite(opts.nCpuMoe);
    if (opts.nCpuMoe === "all") nCpuMoe = "all";
    else if (layers !== null && layers > 0) nCpuMoe = Math.floor(layers);
    else if (finite(opts.modelGb) !== null && totalVram > 0 && opts.modelGb > totalVram)
      nCpuMoe = "all";
  }
  const ctx = finite(opts.ctx);
  const q8 = flashAttn === "on" && (ctx === null || ctx > KV_Q8_ABOVE_CTX || opts.tight === true);
  let fit = finite(opts.fitTargetMb);
  // Graphics that share system memory: the "card" is RAM, so the margin keeps room for Windows and the desktop.
  if (gpu && compute?.unified && fit !== null && fit > 0) fit = Math.max(fit, UNIFIED_FIT_FLOOR_MB);
  // The prompt is read on the CPU when the model does not live wholly on the card (no card, or experts/layers in RAM).
  const cpuReadsPrompt =
    !gpu ||
    nCpuMoe !== null ||
    (finite(opts.modelGb) !== null && totalVram > 0 && opts.modelGb > totalVram);
  const batchThreads = cpuReadsPrompt
    ? cpuTopo.powerAwareThreads(
        Math.min(
          TUNING_MAX_THREADS,
          topology ? cpuTopo.recommendThreads(topology, { role: "all" }).batch : threads,
        ),
        { power: opts.power ?? facts?.power ?? null, fullPower: opts.fullPower === true },
      ).threads
    : null;
  const sizes = batchSizes({
    gpu,
    vramGb: compute?.unified ? null : totalVram,
    ramGb: finite(facts?.ramGb),
    tight: opts.tight === true,
    ctx,
  });
  const numa = cpuTopo.numaMode(facts?.cpu);
  const device =
    typeof opts.device === "string" && DEVICE_ID.test(opts.device) ? opts.device : null;
  return {
    flashAttn,
    kvCache: q8 ? KV_CACHE_TYPE : null,
    threads,
    nCpuMoe,
    fitTargetMb: gpu && fit !== null && fit > 0 ? Math.round(fit) : null,
    ...(batchThreads !== null && batchThreads !== threads ? { threadsBatch: batchThreads } : {}),
    ...(sizes.batch ? { batch: sizes.batch } : {}),
    ...(sizes.ubatch ? { ubatch: sizes.ubatch } : {}),
    ...(numa ? { numa } : {}),
    ...(gpu && device ? { device } : {}),
    ...(power.capped ? { poll: 0 } : {}),
    ...(opts.speculative?.enabled === true
      ? opts.speculative.type === SPEC_OWN_HEAD
        ? {
            speculative: SPEC_OWN_HEAD,
            draftDepth: specDepth(opts.speculative.depth),
            ...ownDraftFile(opts.speculative),
          }
        : { speculative: SPEC_CANDIDATE }
      : {}),
  };
}

/** Margin kept free on an integrated GPU whose "video memory" is system RAM (MiB). */
const UNIFIED_FIT_FLOOR_MB = 3072;
const DEVICE_ID = /^[A-Za-z]+\d+$/;

/**
 * Batch sizes (`-b` logical, `-ub` physical) by PC class, from the llama-server README (defaults 2048 / 512). A big card
 * (12 GB and up) reads the prompt faster with a bigger physical batch (1024; 2048 from 24 GB) at the price of a larger
 * compute buffer, which only a roomy card can spare; a tight card or a PC with 8 GB of RAM or less shrinks it (256) so the
 * compute buffer does not take the room the window needs. Everything else keeps the defaults (no flag). The physical batch
 * never exceeds the window. Pure. Proposals tuned on paper: unverified on a real card.
 */
function batchSizes({ gpu, vramGb, ramGb, tight, ctx }) {
  let ubatch = null;
  if (tight === true) ubatch = 256;
  else if (gpu && vramGb !== null && vramGb >= 24) ubatch = 2048;
  else if (gpu && vramGb !== null && vramGb >= 12) ubatch = 1024;
  else if (!gpu && ramGb !== null && ramGb <= 8) ubatch = 256;
  if (ubatch !== null && ctx !== null) ubatch = Math.min(ubatch, Math.max(256, Math.floor(ctx)));
  const batch = ubatch !== null && ubatch > 512 ? Math.max(2048, ubatch) : null;
  return { batch, ubatch };
}

/**
 * The devices `llama-server --list-devices` prints ("  Vulkan0: NVIDIA GeForce RTX 4060 (8188 MiB, 7000 MiB free)"):
 * `{ id, backend, index, name, totalMb, freeMb }`. Pure; unparsable lines are skipped.
 */
function parseListDevices(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z]+)(\d+):\s*(.+?)\s*\((\d+)\s*MiB(?:,\s*(\d+)\s*MiB free)?\)\s*$/.exec(
      line,
    );
    if (!m) continue;
    out.push({
      id: `${m[1]}${m[2]}`,
      backend: m[1],
      index: Number(m[2]),
      name: m[3],
      totalMb: Number(m[4]),
      freeMb: m[5] === undefined ? null : Number(m[5]),
    });
  }
  return out;
}

/** The device-name prefixes `--list-devices` prints for each build (a ROCm/HIP build says ROCm). */
const DEVICE_BACKENDS = {
  cuda: ["cuda"],
  rocm: ["rocm", "hip"],
  vulkan: ["vulkan"],
  sycl: ["sycl"],
  opencl: ["opencl"],
};

const deviceWords = (name) =>
  String(name ?? "")
    .toLowerCase()
    .replace(/\((?:r|tm)\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(
      (w) =>
        w.length > 1 &&
        ![
          "nvidia",
          "amd",
          "intel",
          "geforce",
          "radeon",
          "graphics",
          "laptop",
          "gpu",
          "series",
          "with",
          "max",
          "q",
        ].includes(w),
    );

/**
 * Which listed device FRIDAY computes on (`--device`), for a PC with two or more of them (a hybrid laptop, a second
 * card). The adapter is the one `selectComputeGpu` picks (the discrete card; the integrated part only when it is the
 * only GPU; two cards of one maker: the most video memory, then the newest architecture), matched to the list by the
 * model words of its name (RTX 4060, RX 7600M), else, for a discrete pick, the device with the most memory that is not
 * the integrated part. `opts.backend` limits the list to the devices of the running build (CUDA0, ROCm0, Vulkan0).
 * The id is a `--device` value, so a ROCm build needs no `HIP_VISIBLE_DEVICES` (which would renumber the ids it chose). Returns `{ id, reason }` or null (one device or nothing
 * certain: no flag, the build's own default stands). Pure.
 */
function chooseDevice(devices, facts, opts = {}) {
  const valid = (Array.isArray(devices) ? devices : []).filter(
    (d) => d && DEVICE_ID.test(String(d.id)),
  );
  // A build that lists one card under two backends (CUDA0 and Vulkan0) is read through the backend it runs on.
  const prefixes = DEVICE_BACKENDS[opts?.backend] ?? null;
  const ofBackend = prefixes
    ? valid.filter((d) => prefixes.includes(String(d.backend).toLowerCase()))
    : [];
  const list = ofBackend.length ? ofBackend : valid;
  if (list.length < 2) return null;
  const pick = require("./engine-fit.cjs").selectComputeGpu(facts);
  if (!pick.gpu) return null;
  const want = deviceWords(pick.gpu.name);
  const score = (d) => {
    const have = new Set(deviceWords(d.name));
    return want.filter((w) => have.has(w)).length;
  };
  const ranked = [...list].sort((a, b) => score(b) - score(a));
  if (want.length && score(ranked[0]) > 0 && score(ranked[0]) > score(ranked[1]))
    return { id: ranked[0].id, reason: `matches ${pick.gpu.name}` };
  if (pick.integratedOnly) return null;
  const integrated = (Array.isArray(facts?.gpus) ? facts.gpus : []).filter(
    (g) => g?.integrated === true,
  );
  const notIntegrated = list.filter(
    (d) =>
      !integrated.some(
        (g) => deviceWords(g.name).some((w) => deviceWords(d.name).includes(w)) && score(d) === 0,
      ),
  );
  const bySize = (notIntegrated.length ? notIntegrated : list).sort(
    (a, b) => b.totalMb - a.totalMb,
  );
  return bySize.length && bySize[0].totalMb > (bySize[1]?.totalMb ?? 0)
    ? { id: bySize[0].id, reason: "the device with the most memory (not the integrated part)" }
    : null;
}

/** A key for one launch, kept in memory by the caller. It is never written to a file or to the command line. */
function newLaunchKey(random = require("node:crypto").randomBytes) {
  return `fk-${random(32).toString("hex")}`;
}

/** A free loopback port chosen by the OS, never the stock 8080. `net` is injected by tests. */
async function freeLoopbackPort({ net = require("node:net"), tries = 8 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.unref();
      server.once("error", reject);
      server.listen(0, LOOPBACK, () => {
        const { port: p } = server.address();
        server.close(() => resolve(p));
      });
    });
    if (port !== STOCK_PORT) return port;
  }
  throw new Error("no free loopback port was found");
}

/** True for a build that can use the graphics card (the CUDA, ROCm, Vulkan, SYCL, OpenVINO and Adreno OpenCL zips); the CPU zip cannot. */
const isGpuBackend = (backend) =>
  backend === "cuda" ||
  backend === "rocm" ||
  backend === "vulkan" ||
  backend === "sycl" ||
  backend === "openvino" ||
  backend === "opencl";

/**
 * The command line of FRIDAY Core. The API key is NOT here: the pinned build reads `LLAMA_API_KEY` from its
 * environment, so the key stays off the command line (other processes of the user can read an argv) and off disk.
 *
 *   -np 1            one slot, so `-c` is all one conversation's context. Voice and chat turns queue through it;
 *                    two slots would halve each one's window and compete for the same cores.
 *   -t               the thread budget above, so the ears keep their cores.
 *   --cache-reuse    reuse the cached prompt prefix (the fixed system and tools text) after a small change.
 *   -ngl auto        only on a GPU build; a CPU build gets no GPU flag at all.
 *   tuning           the speed settings of the plan (`launchTuning`): `-fa on|auto`, `-ctk`/`-ctv` q8_0 above 16k of window,
 *                    `-t` (physical cores), `--fit-target` (the card's headroom) and the MoE expert flags.
 *   --no-mmproj-offload  the vision projector stays in RAM when the plan placed it there (a tight card).
 *   no slot saving   no `--slot-save-path`: a saved slot holds prompt text, which can be owner data.
 *   --no-webui       the server's bundled page is not wanted.
 *   --sleep-idle-seconds  only when the build lists it (`sleepIdleFlag`): the server drops the model and its cache after
 *                    the chat class idle time and reloads it on the next task, so an idle Core gives memory back without a
 *                    process restart. The governor's process stop stays for halt and pressure.
 */
function coreArgs({
  model,
  mmproj = "",
  port,
  ctx = 8192,
  threads,
  gpu = false,
  tuning = null,
  mmprojOffload = true,
  adapters = [],
  loraMode = "hot",
  sleepIdleSeconds = 0,
}) {
  if (!model) throw new Error("FRIDAY Core needs a model file");
  if (!Number.isInteger(port) || port <= 0 || port === STOCK_PORT)
    throw new Error("FRIDAY Core needs its own free loopback port");
  const args = ["-m", model];
  if (mmproj) args.push("--mmproj", mmproj);
  if (mmproj && mmprojOffload === false) args.push("--no-mmproj-offload");
  args.push(
    "--host",
    LOOPBACK,
    "--port",
    String(port),
    "-c",
    String(ctx),
    "-np",
    String(CORE_SLOTS),
    "-t",
    String(threads ?? tuning?.threads ?? threadBudget()),
    "--jinja",
    "-fa",
    tuning?.flashAttn ?? "auto",
    "--cache-reuse",
    "256",
    "--no-webui",
  );
  if (Number.isInteger(sleepIdleSeconds) && sleepIdleSeconds > 0)
    args.push("--sleep-idle-seconds", String(sleepIdleSeconds));
  if (tuning?.kvCache) args.push("-ctk", tuning.kvCache, "-ctv", tuning.kvCache);
  if (Number.isInteger(tuning?.threadsBatch) && tuning.threadsBatch > 0)
    args.push("-tb", String(tuning.threadsBatch));
  if (Number.isInteger(tuning?.batch) && tuning.batch > 0) args.push("-b", String(tuning.batch));
  if (Number.isInteger(tuning?.ubatch) && tuning.ubatch > 0)
    args.push("-ub", String(tuning.ubatch));
  if (tuning?.numa === "distribute") args.push("--numa", "distribute");
  if (tuning?.poll === 0) args.push("--poll", "0");
  if (gpu && typeof tuning?.device === "string" && DEVICE_ID.test(tuning.device))
    args.push("--device", tuning.device);
  if (gpu) args.push("-ngl", "auto");
  // Expert placement: --cpu-moe / --n-cpu-moe set tensor overrides, and --fit only adjusts arguments the owner left
  // unset (it stands down once overrides exist), so a margin for it would be dead text. One placement rule per
  // launch: explicit experts on the CPU with every other layer on the card, or --fit with its margin; never both.
  const moeFlag =
    gpu && tuning?.nCpuMoe === "all"
      ? ["--cpu-moe"]
      : gpu && Number.isInteger(tuning?.nCpuMoe) && tuning.nCpuMoe > 0
        ? ["--n-cpu-moe", String(tuning.nCpuMoe)]
        : [];
  if (!moeFlag.length && gpu && Number.isFinite(tuning?.fitTargetMb) && tuning.fitTargetMb > 0)
    args.push("--fit-target", String(Math.round(tuning.fitTargetMb)));
  if (tuning?.speculative === SPEC_CANDIDATE) args.push("--spec-type", SPEC_CANDIDATE);
  if (tuning?.speculative === SPEC_OWN_HEAD) {
    args.push("--spec-type", SPEC_OWN_HEAD, "--spec-draft-n-max", String(tuning.draftDepth));
    if (tuning.draftModel) args.push("--spec-draft-model", tuning.draftModel);
  }
  args.push(...moeFlag);
  args.push(...loraArgs(adapters, loraMode));
  return args;
}

/* ------------------------------------------------- LoRA adapters (the trained brain) */

const ADAPTER_CAP = 4;
const ADAPTER_TOTAL_SCALE = 2;
const ADAPTER_MAX_SCALE = 2;
const ADAPTER_SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;
const ADAPTER_RETRAIN = "adapter retrain needed";
const adaptersDirOf = (root) => path.join(root, "models", "adapters");

/**
 * The adapter flags. `hot`: `--lora-init-without-apply --lora <file>` per adapter (every one loads at scale 0 and is
 * set later with POST /lora-adapters, so activate, rollback and a scale change need no restart). `scaled`: the
 * fallback for a server build without that endpoint, `--lora-scaled <file>:<scale>` (a change needs a restart).
 * One flag per file, never a comma list, so a path with a comma cannot split into two files.
 */
function loraArgs(adapters, mode = "hot") {
  const list = Array.isArray(adapters) ? adapters : [];
  if (!list.length || mode === "none") return [];
  for (const a of list) {
    if (!a || typeof a.file !== "string" || !a.file || /[,\0]/.test(a.file))
      throw new Error("an adapter file path is not usable");
  }
  if (mode === "scaled") return list.flatMap((a) => ["--lora-scaled", `${a.file}:${a.scale}`]);
  return ["--lora-init-without-apply", ...list.flatMap((a) => ["--lora", a.file])];
}

function tryRequire(name) {
  try {
    return require(name);
  } catch {
    return null;
  }
}

/** The pinned SHA-256 of the installed base model (the same source the engine status uses), or null. */
function baseShaOf(root, deps = {}) {
  if (deps.baseSha256 !== undefined) return deps.baseSha256;
  try {
    const plan = corePlan(root, deps);
    if (!plan.ok) return null;
    const planned = require("./friday-core.cjs").planAssets(root, plan.variant);
    const model = planned.ok ? planned.assets.find((a) => a.kind === "model" && a.present) : null;
    return model ? model.sha256 : null;
  } catch {
    return null;
  }
}

/**
 * Which adapters FRIDAY Core loads now, in stacking order: `{ adapters, skipped, reason }`. Sources: the active
 * adapter (finetune.resolveActive, read only) and the optional `<root>/models/adapters/stack.json`
 * `{ v:1, adapters:[{ id, scale, skill?, order? }] }` for per-skill adapters. Every file comes from
 * `<root>/models/adapters/<id>/adapter.gguf` and nowhere else; an id that fails the SAFE_ID rule or a file that
 * resolves outside that folder is refused. An adapter trained on another base (resolveActive says "adapter retrain
 * needed", or eval.json names a different base SHA-256) is skipped, so the server starts without it. At most
 * `deps.maxAdapters` (default 4) load, and their scales add up to at most `deps.maxTotalScale` (default 2).
 * Nothing here throws: a problem becomes a `skipped` row.
 */
function resolveAdapters(root, deps = {}) {
  const fsApi = deps.fs || fs;
  const dir = adaptersDirOf(root);
  const out = { adapters: [], skipped: [], reason: null };
  const skip = (id, reason) => {
    out.skipped.push({ id: id ?? null, reason });
    if (!out.reason) out.reason = reason;
  };
  const read = (name) => {
    try {
      return JSON.parse(fsApi.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      return null;
    }
  };
  try {
    const finetune = deps.finetune !== undefined ? deps.finetune : tryRequire("./finetune.cjs");
    const hasActive = fsApi.existsSync(path.join(dir, "active.json"));
    const hasStack = fsApi.existsSync(path.join(dir, "stack.json"));
    if (!hasActive && !hasStack) return out;
    const base = String(baseShaOf(root, deps) || "").toLowerCase();
    const wanted = [];
    if (hasActive && finetune?.resolveActive) {
      const act = finetune.resolveActive(base, dir);
      if (act?.id) {
        if (act.reason || !(act.scale > 0)) skip(act.id, act.reason || "adapter is off (scale 0)");
        else wanted.push({ id: act.id, scale: act.scale, skill: "general", order: 0 });
      }
    }
    const stack = hasStack ? read("stack.json") : null;
    if (stack && stack.v === 1 && Array.isArray(stack.adapters)) {
      stack.adapters.forEach((row, index) => {
        if (!row || typeof row !== "object") return;
        if (wanted.some((w) => w.id === row.id) || out.skipped.some((s) => s.id === row.id)) return;
        const record = finetune?.readEval ? finetune.readEval(row.id, dir) : null;
        if (!record || record.baseSha256 !== base) return skip(row.id, ADAPTER_RETRAIN);
        wanted.push({
          id: row.id,
          scale: Number(row.scale),
          skill: typeof row.skill === "string" ? row.skill.slice(0, 40) : "",
          order: Number.isFinite(Number(row.order)) ? Number(row.order) : 1000 + index,
        });
      });
    }
    wanted.sort((a, b) => a.order - b.order);
    const cap = Math.max(1, deps.maxAdapters ?? ADAPTER_CAP);
    const budget = deps.maxTotalScale ?? ADAPTER_TOTAL_SCALE;
    let total = 0;
    for (const w of wanted) {
      if (!ADAPTER_SAFE_ID.test(String(w.id || ""))) {
        skip(null, "adapter id is not valid");
        continue;
      }
      if (!Number.isFinite(w.scale) || w.scale <= 0 || w.scale > ADAPTER_MAX_SCALE) {
        skip(w.id, "adapter scale is not valid");
        continue;
      }
      if (out.adapters.length >= cap) {
        skip(w.id, `adapter cap (${cap}) reached`);
        continue;
      }
      if (total + w.scale > budget) {
        skip(w.id, `total adapter scale above ${budget}`);
        continue;
      }
      const file = path.join(dir, w.id, "adapter.gguf");
      if (path.relative(dir, file).split(path.sep)[0] !== w.id) {
        skip(w.id, "adapter path is outside the adapters folder");
        continue;
      }
      let real = file;
      try {
        const st = fsApi.statSync(file);
        if (!st.isFile()) throw new Error("not a file");
        if (fsApi.realpathSync)
          real = path.join(fsApi.realpathSync(path.join(dir, w.id)), "adapter.gguf");
      } catch {
        skip(w.id, "adapter.gguf is missing");
        continue;
      }
      const realDir = fsApi.realpathSync ? safeReal(fsApi, dir) : dir;
      const fromDir = path.relative(realDir, real);
      if (fromDir.startsWith("..") || path.isAbsolute(fromDir)) {
        skip(w.id, "adapter path is outside the adapters folder");
        continue;
      }
      total += w.scale;
      out.adapters.push({ id: w.id, scale: w.scale, skill: w.skill, file });
    }
  } catch (error) {
    skip(null, `adapters could not be read (${String(error?.message || error)})`);
    out.adapters = [];
  }
  return out;
}

const safeReal = (fsApi, p) => {
  try {
    return fsApi.realpathSync(p);
  } catch {
    return p;
  }
};

/** What the Brain page may show about the loaded adapters. Never the port or the launch key. */
let loraState = { mode: "none", loaded: [], skipped: [], reason: null, notices: [] };
let loraLink = null;
const setLora = (next, link) => {
  loraState = { notices: [], ...next };
  loraLink = link || null;
};
function loraStatus() {
  return {
    mode: loraState.mode,
    loaded: loraState.loaded.map((a) => ({ id: a.id, scale: a.scale, skill: a.skill || "" })),
    skipped: loraState.skipped.map((a) => ({ id: a.id, reason: a.reason })),
    reason: loraState.reason,
    notices: [...loraState.notices],
  };
}

async function loraCall(link, method, body, deps = {}) {
  const f = deps.fetch || fetch;
  const res = await f(`http://${LOOPBACK}:${link.port}/lora-adapters`, {
    method,
    headers: {
      authorization: `Bearer ${link.key}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(deps.loraTimeoutMs || 5000),
  });
  return { ok: Boolean(res.ok), status: res.status, json: res.ok ? await res.json() : null };
}

/** Set every loaded adapter to its wanted scale (0 for the ones not wanted). Returns `{ ok, missing, applied }`. */
async function pushScales(link, wantedById, deps) {
  const got = await loraCall(link, "GET", null, deps);
  if (!got.ok || !Array.isArray(got.json)) return { ok: false, missing: true, applied: [] };
  const body = got.json.map((row) => {
    const mine = link.files.find((f) => f.file === row.path) || link.files[row.id];
    return {
      id: row.id,
      scale: mine && wantedById.has(mine.id) ? wantedById.get(mine.id).scale : 0,
    };
  });
  const set = await loraCall(link, "POST", body, deps);
  return { ok: set.ok, missing: false, applied: body };
}

/**
 * Change the adapters of the running Core without a restart (activate, rollback, remove, scale). Only adapters the
 * server loaded at launch can be switched; a new one needs Core to be started again and the status says so.
 */
async function refreshAdapters(root, deps = {}) {
  if (!loraLink || loraState.mode !== "hot")
    return { ok: false, reason: loraLink ? "restart-needed" : "not-running" };
  const wanted = resolveAdapters(root, deps);
  const byId = new Map(
    wanted.adapters.filter((a) => loraLink.files.some((f) => f.id === a.id)).map((a) => [a.id, a]),
  );
  const notices = wanted.adapters
    .filter((a) => !byId.has(a.id))
    .map((a) => `${a.id} loads after FRIDAY Core is started again`);
  try {
    const result = await pushScales(loraLink, byId, deps);
    if (!result.ok) throw new Error("the runtime did not accept the scales");
  } catch (error) {
    loraState = {
      ...loraState,
      notices: [`adapters could not be switched (${String(error?.message || error)})`],
    };
    return { ok: false, reason: "apply-failed" };
  }
  loraState = {
    ...loraState,
    loaded: [...byId.values()],
    skipped: wanted.skipped,
    reason: wanted.reason,
    notices,
  };
  return { ok: true, loaded: loraStatus().loaded };
}

/** A GGUF that is not a chat model by itself: a projector, or one of FRIDAY Core's own files (started by Core). */
function coreDiskNames(deps = {}) {
  try {
    const manifest = require("./friday-core.cjs").read(deps);
    return new Set(
      (manifest?.variants || []).flatMap((v) => (v.files || []).map((f) => String(f.disk))),
    );
  } catch {
    return new Set();
  }
}
const MMPROJ_NAME = /(^|[-_.])mmproj([-_.]|$)/i;
/** A reranking model answers no chat; electron/rerank-server.cjs starts it. */
const RERANK_NAME = /rerank/i;

/**
 * The GGUF files the generic "start the one model you have" rule may count: projectors (`mmproj`) and the FRIDAY Core
 * files (model, projector, embedder; Core has its own start) sit next to a chat model without making it ambiguous.
 */
function chatCandidates(paths, deps = {}) {
  const core = coreDiskNames(deps);
  return (paths || []).filter((p) => {
    const base = path.basename(String(p));
    return !MMPROJ_NAME.test(base) && !core.has(base) && !RERANK_NAME.test(base);
  });
}

/**
 * Which FRIDAY Core variant to start: `opts.variant`, else the default then the lite one, each only when its model
 * file is on disk at the pinned size. A projector that is missing starts the model text-only (`mmproj` is null).
 * The embedder is never a brain. `deps.stat` and `deps.manifest` are injected by tests.
 */
function corePlan(root, opts = {}) {
  const core = require("./friday-core.cjs");
  const manifest = core.read(opts);
  if (!manifest) return { ok: false, reason: "the FRIDAY Core manifest could not be read" };
  const brains = manifest.variants.filter((v) => v.role !== "embedder");
  const order = opts.variant
    ? brains.filter((v) => v.id === opts.variant)
    : CORE_ROLES.flatMap((role) => brains.filter((v) => v.role === role));
  for (const v of order) {
    const planned = core.planAssets(root, v.id, opts);
    if (!planned.ok) continue;
    const model = planned.assets.find((a) => a.kind === "model" && a.present);
    if (!model) continue;
    const proj = planned.assets.find((a) => a.kind === "mmproj" && a.present);
    return {
      ok: true,
      variant: v.id,
      fridayName: v.fridayName,
      model: model.dest,
      mmproj: proj ? proj.dest : null,
      caps: Array.isArray(v.caps) ? v.caps : [],
      ctx: Number(manifest.serve?.ctx) > 0 ? Number(manifest.serve.ctx) : 8192,
    };
  }
  return {
    ok: false,
    reason: "no FRIDAY Core model is installed yet (install it from the Install Manager)",
  };
}

/**
 * What the router may rely on for this launch: text always; image and audio only when the projector is loaded and
 * the manifest lists them; tools because the chat template runs with `--jinja`.
 */
function coreCapabilities(plan) {
  const caps = new Set(plan.caps || []);
  const seen = Boolean(plan.mmproj);
  return {
    chat: true,
    vision: seen && caps.has("image"),
    audio: seen && [...caps].some((c) => c.startsWith("audio")),
    tools: caps.has("tools"),
  };
}

/** The environment of the child: ours, minus any inherited llama.cpp settings, plus this launch's key. */
function coreEnv(key, base = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(base || {})) {
    if (/^LLAMA_(ARG_|API_KEY)/i.test(name)) continue;
    env[name] = value;
  }
  env.LLAMA_API_KEY = key;
  return env;
}

/**
 * The chat plan this PC recorded (<root>/runtime/chat-ctx.json, written by electron/models.cjs from
 * electron/setup-plan.cjs): `{ numCtx, runtime }` with only valid fields, or null. FRIDAY Core serves the plan's window
 * (not the manifest's fixed 8192) and takes the plan's speed settings, so one number and one rule run through Ollama,
 * llama.cpp and the kernel. `deps.readFile` is injected by tests.
 */
function readChatPlan(root, deps = {}) {
  try {
    const read = deps.readFile || ((file) => require("node:fs").readFileSync(file, "utf8"));
    const rec = JSON.parse(read(path.join(root, "runtime", "chat-ctx.json")));
    const numCtx = Number(rec?.numCtx);
    if (!Number.isInteger(numCtx) || numCtx < 2048 || numCtx > 262144) return null;
    const r = rec.runtime && typeof rec.runtime === "object" ? rec.runtime : {};
    const mb = Number(r.fitTargetMb);
    const cores = Number(r.physicalCores);
    return {
      numCtx,
      runtime: {
        tuning: r.tuning === true,
        fitTargetMb: Number.isFinite(mb) && mb > 0 && mb <= 65536 ? Math.round(mb) : null,
        physicalCores: Number.isInteger(cores) && cores > 0 && cores <= 512 ? cores : null,
        ...(Number.isInteger(Number(r.performanceCores)) &&
        Number(r.performanceCores) > 0 &&
        Number(r.performanceCores) <= 512
          ? { performanceCores: Number(r.performanceCores) }
          : {}),
        ...(Number.isInteger(r.efficiencyCores) &&
        r.efficiencyCores >= 0 &&
        r.efficiencyCores <= 512
          ? { efficiencyCores: r.efficiencyCores }
          : {}),
        kvCache: r.kvCache === "q8_0" ? "q8_0" : "f16",
        ...(r.mmprojOffload === false ? { mmprojOffload: false } : {}),
        // The experts of a mixture of experts the plan keeps in RAM ("all", or a layer count).
        ...(r.nCpuMoe === "all" ||
        (Number.isInteger(r.nCpuMoe) && r.nCpuMoe > 0 && r.nCpuMoe <= 4096)
          ? { nCpuMoe: r.nCpuMoe }
          : {}),
      },
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------- idle sleep (--sleep-idle-seconds) */

const SLEEP_FLAG = "--sleep-idle-seconds";
const HELP_TIMEOUT_MS = 5000;
const HELP_CAP = 256 * 1024;
/** `<binary path>|<mtime>|<size>` -> what `--help` of this build says. A new build is asked again. */
const helpCache = new Map();

/** True when a `llama-server --help` text lists the idle sleep flag. Pure. */
const helpListsSleep = (text) =>
  new RegExp(`(^|\\s)${SLEEP_FLAG}(\\s|=|,|$)`, "m").test(String(text || ""));

/** Does this llama-server build support `--sleep-idle-seconds`? See `serverHelp`; an unread help answers false. */
const sleepIdleFlag = async (bin, deps = {}) => helpListsSleep(await serverHelp(bin, deps));

/**
 * What `llama-server --help` of this build says. Asked once per binary (async, short timeout, output capped, no key in
 * its environment); `deps.helpText` answers without a probe, `deps.probeHelp === false` or a binary that is not on disk
 * answers "". Never throws, never blocks the main process.
 */
async function serverHelp(bin, deps = {}) {
  if (typeof deps.helpText === "string") return deps.helpText;
  if (deps.probeHelp === false || typeof bin !== "string" || !path.isAbsolute(bin)) return "";
  let key;
  try {
    const st = (deps.probeStat || fs.statSync)(bin);
    key = `${path.resolve(bin)}|${Math.round(Number(st.mtimeMs))}|${st.size}`;
  } catch {
    return "";
  }
  if (helpCache.has(key)) return helpCache.get(key);
  // Its own injectable spawn (`helpSpawn`): `probeSpawn` belongs to the device probe.
  const spawnFn = deps.helpSpawn || require("node:child_process").spawn;
  const text = await new Promise((resolve) => {
    let out = "";
    let done = false;
    let child = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        /* already gone */
      }
      finish(out);
    }, HELP_TIMEOUT_MS);
    timer.unref?.();
    try {
      const env = { ...(deps.env || process.env) };
      delete env.LLAMA_API_KEY;
      child = spawnFn(bin, ["--help"], {
        cwd: path.dirname(bin),
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish("");
      return;
    }
    const take = (chunk) => {
      if (out.length < HELP_CAP) out += String(chunk).slice(0, HELP_CAP - out.length);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("error", () => finish(""));
    child.once("close", () => finish(out));
  });
  // A read that was cut or failed is asked again next time.
  if (text) {
    if (helpCache.size >= 8) helpCache.delete(helpCache.keys().next().value);
    helpCache.set(key, text);
  }
  return text;
}

/* ------------------------------------------------- the main runner: one server, one child process per model */

/**
 * Can this build serve several models (its router mode)? The flags FRIDAY needs are read from its own help. A build
 * that lists them but was compiled without child processes says so in its log when it is asked to load a model.
 */
const routerCapable = (helpText) =>
  ["--models-preset", "--models-max"].every((flag) =>
    new RegExp(`(^|\\s)${flag}(\\s|,|=|$)`, "m").test(String(helpText || "")),
  );

/** The command line of the main runner. Its key is in the environment (`coreEnv`), everything per model in the preset file. */
function routerArgs({ port, preset, modelsMax }) {
  if (!Number.isInteger(port) || port <= 0 || port === STOCK_PORT)
    throw new Error("the main runner needs its own free loopback port");
  return [
    ...["--host", LOOPBACK, "--port", String(port)],
    ...["--models-preset", preset, "--models-max", String(Math.max(1, Math.floor(modelsMax) || 1))],
    "--no-webui",
  ];
}

/**
 * The launch settings of one model as preset keys: what `coreArgs` puts on a command line, in the words of the preset
 * file. One conversation at a time (`parallel`), so the whole window is its own.
 */
function presetValues({ ctx, tuning = null, gpu = false, mmprojOffload = true } = {}) {
  const t = tuning || {};
  const out = {
    "ctx-size": ctx,
    parallel: CORE_SLOTS,
    threads: t.threads ?? threadBudget(),
    "flash-attn": t.flashAttn ?? "auto",
  };
  if (Number.isInteger(t.threadsBatch) && t.threadsBatch > 0) out["threads-batch"] = t.threadsBatch;
  if (Number.isInteger(t.batch) && t.batch > 0) out["batch-size"] = t.batch;
  if (Number.isInteger(t.ubatch) && t.ubatch > 0) out["ubatch-size"] = t.ubatch;
  if (t.kvCache) {
    out["cache-type-k"] = t.kvCache;
    out["cache-type-v"] = t.kvCache;
  }
  if (t.numa === "distribute") out.numa = "distribute";
  if (t.poll === 0) out.poll = 0;
  if (!gpu) return out;
  out["n-gpu-layers"] = "auto";
  if (typeof t.device === "string" && DEVICE_ID.test(t.device)) out.device = t.device;
  if (mmprojOffload === false) out["mmproj-offload"] = false;
  // Experts in RAM are a placement of their own; --fit and its margin stand down for it (see coreArgs).
  if (t.nCpuMoe === "all") out["cpu-moe"] = true;
  else if (Number.isInteger(t.nCpuMoe) && t.nCpuMoe > 0) out["n-cpu-moe"] = t.nCpuMoe;
  else if (Number.isFinite(t.fitTargetMb) && t.fitTargetMb > 0)
    out["fit-target"] = Math.round(t.fitTargetMb);
  return out;
}

/** main.cjs hands in the live residency (this PC's tier, the owner's idle switches and pins): `() => seconds`. */
let sleepIdleSource = null;
function setSleepIdleSource(fn) {
  sleepIdleSource = typeof fn === "function" ? fn : null;
}

/**
 * The idle seconds Core sleeps after: the caller's `deps.sleepIdleSeconds`, else the source main set
 * (`setSleepIdleSource`: the chat class idle time of this PC's tier with the owner's switches), else the chat class time
 * of the residency table. 0 = no sleep (never, a pinned model, or no table).
 */
function sleepIdleSecondsOf(deps = {}) {
  const whole = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.max(1, Math.round(n)) : 0;
  };
  if (deps.sleepIdleSeconds !== undefined) return whole(deps.sleepIdleSeconds);
  if (sleepIdleSource) {
    try {
      return whole(sleepIdleSource());
    } catch {
      return 0;
    }
  }
  try {
    const residency = require("./model-residency.cjs").createResidency({
      getFacts: () => deps.facts ?? null,
    });
    const ms = Number(residency.ttlMsFor({ role: "chat", id: "friday-core", engine: "llamacpp" }));
    return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0;
  } catch {
    return 0;
  }
}

/**
 * Everything needed to start FRIDAY Core, from the manifest: `{ ok, bin, args, env, port, key, baseUrl, variant }`.
 * Nothing is spawned and nothing is written. The key exists only in the returned object.
 * `deps`: `port`, `key`, `cpus`, `backend`, `bin`, plus the `corePlan` injections (`stat`, `manifest`).
 */
async function coreLaunch(root, deps = {}) {
  const plan = corePlan(root, deps);
  if (!plan.ok) return plan;
  // The engine is chosen from the ordered folders (own build, official build; see `chooseEngine`); a PC with
  // neither marker layout falls back to the old lookup.
  const choice = deps.bin !== undefined ? null : chooseEngine(root, deps);
  const bin = deps.bin !== undefined ? deps.bin : choice?.bin || findServer(root);
  if (!bin)
    return { ok: false, reason: "the FRIDAY Runtime LLM is not installed (Install Manager)" };
  const port = deps.port ?? (await freeLoopbackPort());
  const key = deps.key ?? newLaunchKey();
  const backend =
    deps.backend !== undefined
      ? deps.backend
      : choice?.entry
        ? choice.entry.backend
        : readBackend(root)?.backend;
  const cpus = deps.cpus ?? require("node:os").cpus().length;
  // The window and the speed settings follow the plan of this PC (`deps.chatPlan`, else the record the desktop wrote):
  // the plan's window, the key-value cache rule (q8_0 above 16k), the card's headroom as --fit-target and the physical
  // core count. FRIDAY_LLAMA_SPEED=0 switches them off, =1 forces them without a plan; speculative decoding stays off
  // until a measurement turns it on (`speculativeDecision`).
  const chatPlan = deps.chatPlan !== undefined ? deps.chatPlan : readChatPlan(root, deps);
  const ctx = chatPlan?.numCtx > 0 ? chatPlan.numCtx : plan.ctx;
  const speedSwitch = String((deps.env ?? process.env).FRIDAY_LLAMA_SPEED ?? "").trim();
  // The devices the build itself lists (`--list-devices`, one short async probe, cached per binary): a PC with two
  // or more GPUs gets `--device` only when the choice is certain. A caller's own `deps.devices` skips the probe.
  const wantsTuning =
    deps.tuning === undefined &&
    speedSwitch !== "0" &&
    (speedSwitch === "1" || chatPlan?.runtime?.tuning === true);
  const devices = Array.isArray(deps.devices)
    ? deps.devices
    : typeof deps.devices === "string"
      ? parseListDevices(deps.devices)
      : wantsTuning &&
          isGpuBackend(backend) &&
          deps.probeDevices !== false &&
          (deps.facts?.gpus?.length ?? 0) >= 2
        ? await require("./llama-devices.cjs").probeDevices(bin, {
            // never deps.spawn: that one is the engine's own and tracks the Core child
            spawn: deps.probeSpawn,
            stat: deps.probeStat,
            timeoutMs: deps.probeTimeoutMs,
          })
        : [];
  const tuning =
    deps.tuning !== undefined
      ? deps.tuning
      : speedSwitch === "0"
        ? null
        : speedSwitch === "1" || chatPlan?.runtime?.tuning === true
          ? launchTuning(deps.facts ?? null, {
              backend,
              cpus,
              moe: deps.moe === true || chatPlan?.runtime?.nCpuMoe !== undefined,
              nCpuMoe: chatPlan?.runtime?.nCpuMoe,
              modelGb: deps.modelGb,
              fullPower: String((deps.env ?? process.env).FRIDAY_FULL_POWER ?? "").trim() === "1",
              device: chooseDevice(devices, deps.facts ?? null, { backend })?.id,
              ctx,
              fitTargetMb: chatPlan?.runtime?.fitTargetMb,
              physicalCores: chatPlan?.runtime?.physicalCores,
              performanceCores: chatPlan?.runtime?.performanceCores,
              efficiencyCores: chatPlan?.runtime?.efficiencyCores,
              // a decision measured on this PC, or null: speculative decoding stays off
              speculative: deps.speculative ?? chatPlan?.runtime?.speculative ?? null,
            })
          : null;
  // The measured topology (facts, else what the chat plan recorded) feeds the one thread rule on EVERY launch path.
  const topology = measuredTopology(deps.facts?.cpu, {
    cpus,
    physicalCores: chatPlan?.runtime?.physicalCores,
    performanceCores: chatPlan?.runtime?.performanceCores,
    efficiencyCores: chatPlan?.runtime?.efficiencyCores,
  });
  const adapterSet =
    deps.adapters === false
      ? { adapters: [], skipped: [], reason: null }
      : resolveAdapters(root, deps);
  // Idle sleep only where the build lists the flag (asked once per binary) and the class has a finite idle time.
  const sleepSeconds = (await sleepIdleFlag(bin, deps)) ? sleepIdleSecondsOf(deps) : 0;
  const argsFor = (loraMode, adapters) =>
    coreArgs({
      model: plan.model,
      mmproj: plan.mmproj || "",
      port,
      ctx,
      threads: tuning ? tuning.threads : threadBudget(cpus, topology),
      gpu: isGpuBackend(backend),
      ...(tuning ? { tuning } : {}),
      ...((deps.mmprojOffload ?? chatPlan?.runtime?.mmprojOffload) === false
        ? { mmprojOffload: false }
        : {}),
      adapters,
      loraMode,
      ...(sleepSeconds > 0 ? { sleepIdleSeconds: sleepSeconds } : {}),
    });
  const args = argsFor("hot", adapterSet.adapters);
  return {
    ok: true,
    bin,
    args,
    adapterSet,
    altArgs: adapterSet.adapters.length
      ? { scaled: argsFor("scaled", adapterSet.adapters), none: argsFor("none", []) }
      : null,
    env: coreEnv(key, deps.env),
    port,
    key,
    baseUrl: `http://${LOOPBACK}:${port}/v1`,
    variant: plan.variant,
    ctx,
    fridayName: plan.fridayName,
    vision: Boolean(plan.mmproj),
    capabilities: coreCapabilities(plan),
    gpu: isGpuBackend(backend),
    model: plan.model,
    engine: choice?.engine ?? null,
    entry: choice?.entry ?? null,
    standby: choice?.standby ?? null,
    standbyPlan: choice?.standby ? standbyFor(plan.model, deps) : null,
    outdated: Boolean(choice?.outdated),
    topology,
  };
}

/* ------------------------------------------------- dual engine (own + official) */

const OWN_NAME = exeName("friday-runtime-llm");
const OWN_DIR_NAME = "friday-runtime-llm";
const GB = 1024 ** 3;

const ownEngineDir = (root) => path.join(root, "runtime", "engines", OWN_DIR_NAME);
/** Where the owner puts a local own build (`<work>/out/friday-runtime-llm`) so the Install Manager can adopt it. */
const ownLocalDir = (root) => path.join(root, "runtime", "own-build", OWN_DIR_NAME);
const select = () => require("./llm-engine-select.cjs");

const binIn = (dir, names) => {
  for (const wanted of names) {
    const hit = walk(dir, 2, (name) => name.toLowerCase() === wanted.toLowerCase());
    if (hit) return hit;
  }
  return null;
};

/**
 * Every engine folder with a binary, official and own, each in `orderedFolders` order. `origin` is "own" only for a
 * marker that says `friday-own` (a missing origin is official; old markers are never rewritten), `trusted` and `at`
 * come from the ordering, `tag` and `backend` from the marker (the folder name when there is none).
 */
function engineEntries(root, fsApi = fs, ownRecord) {
  if (!root) return [];
  const out = [];
  // The folder decides the origin, never the marker: a marker in the official folder cannot claim friday-own.
  for (const e of orderedFolders(engineDir(root), fsApi)) {
    const bin = binIn(e.dir, SERVER_NAMES);
    if (bin) out.push({ ...e, bin, origin: "official" });
  }
  const record = ownRecord === undefined ? readOwnRecord(fsApi) : ownRecord;
  for (const e of orderedFolders(ownEngineDir(root), fsApi)) {
    const bin = binIn(e.dir, [OWN_NAME]);
    if (!bin) continue;
    const marker = e.marker ? { ...e.marker, origin: "friday-own" } : null;
    out.push({ ...e, marker, bin, origin: "own" });
  }
  return out.map((e) => ({
    ...e,
    trusted: e.trusted && filesVerified(e, record, fsApi),
    tag: String(e.marker?.tag || e.name.split("-")[0] || ""),
    backend: e.marker?.backend || null,
  }));
}

const HEX64 = /^[a-f0-9]{64}$/;
const hashCache = new Map();

/** The own build's record (`config/friday-runtime-llm.json`); null when it cannot be read. */
function readOwnRecord(fsApi = fs) {
  try {
    // resource-paths finds `config/` beside the app, packaged or not (it is not inside app.asar).
    const record =
      fsApi === fs
        ? require("./resource-paths.cjs").readConfigJson("friday-runtime-llm.json", null)
        : JSON.parse(fsApi.readFileSync("config/friday-runtime-llm.json", "utf8"));
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

function sha256File(file, fsApi) {
  let key = null;
  try {
    const st = fsApi.statSync?.(file);
    if (st) key = `${file}|${st.size}|${st.mtimeMs}`;
  } catch {
    /* no stat: hash every time */
  }
  const hit = key ? hashCache.get(key) : undefined;
  if (hit) return hit;
  const hex = require("node:crypto")
    .createHash("sha256")
    .update(fsApi.readFileSync(file))
    .digest("hex");
  if (key) {
    if (hashCache.size > 256) hashCache.clear();
    hashCache.set(key, hex);
  }
  return hex;
}

/**
 * Re-hash the files the marker lists before the engine may be spawned. An own build is checked against the SHA-256
 * in the own record when the record lists the file, otherwise against the marker; an official engine against the
 * marker. A listed file that is missing or differs makes the folder untrusted. Archive names (the official marker
 * records the zip it came from) are not files of the folder and are skipped; a marker with no hashes has nothing to check.
 */
function filesVerified(entry, record, fsApi = fs) {
  const expected = new Map();
  const add = (list, override) => {
    for (const f of Array.isArray(list) ? list : []) {
      const name = String(f?.name || "");
      if (!name || /\.(zip|7z|tar|gz)$/i.test(name) || !HEX64.test(f.sha256 || "")) continue;
      if (override || !expected.has(name.toLowerCase())) expected.set(name.toLowerCase(), f.sha256);
    }
  };
  add(entry.marker?.files, false);
  if (entry.origin === "own") add(record?.files, true);
  for (const [name, sha] of expected) {
    const file = walk(entry.dir, 2, (n) => n.toLowerCase() === name);
    if (!file) return false;
    try {
      if (sha256File(file, fsApi) !== sha) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The PC facts a bench depends on (see `select().fingerprint`); `deps.gpu` is the measured card name, if any. */
function machineFacts(deps = {}) {
  const os = deps.os || require("node:os");
  const cpus = os.cpus() || [];
  return {
    ramGb: os.totalmem() / GB,
    cores: cpus.length,
    cpuModel: cpus[0]?.model ?? null,
    gpu: deps.gpu ?? null,
  };
}

/**
 * Which engine runs: the pure rule of `llm-engine-select.pickEngine` over the ordered folders (a demoted folder is
 * `trusted:false` and never chosen). `deps`: `prefer` (auto|own|official), `bench` (a stored bench; else the file is
 * read and checked against `machineFacts`), `isHealthy`, `exclude` (folders to skip), `facts`, `fs`.
 * Returns `{ engine, bin, entry, standby, standbyBin, outdated, reason, ownTag, officialTag, prefer }`.
 */
function chooseEngine(root, deps = {}) {
  const sel = select();
  const exclude = new Set(deps.exclude || []);
  const usable = engineEntries(root, deps.fs, deps.ownRecord).filter(
    (e) => !exclude.has(e.dir) && (typeof deps.isHealthy !== "function" || deps.isHealthy(e)),
  );
  const live = usable.filter((e) => e.trusted);
  const ownTag = live.find((e) => e.origin === "own")?.tag || null;
  const officialTag = live.find((e) => e.origin === "official")?.tag || null;
  const prefer = ["auto", "own", "official"].includes(deps.prefer) ? deps.prefer : "auto";
  const bench =
    deps.bench !== undefined
      ? deps.bench
      : sel.readBench(root, {
          fingerprint: sel.fingerprint({
            ...(deps.facts || machineFacts(deps)),
            ownTag,
            officialTag,
          }),
          fs: deps.fs,
        });
  const pick = sel.pickEngine({
    markers: usable,
    bench,
    prefer,
    tagsEqual: !(ownTag && officialTag) || ownTag === officialTag,
  });
  return {
    engine: pick.engine,
    bin: pick.entry?.bin || null,
    entry: pick.entry,
    standby: pick.standby,
    standbyBin: pick.standby?.bin || null,
    outdated: pick.outdated || Boolean(ownTag && officialTag && ownTag !== officialTag),
    reason: pick.reason,
    ownTag,
    officialTag,
    prefer,
  };
}

const modelBytesOf = (file, deps = {}) => {
  try {
    const stat = (deps.stat || deps.statSync || fs.statSync)(file);
    return Number(stat?.size) || 0;
  } catch {
    return 0;
  }
};

/** The idle engine's plan (see `standbyPlan`): cold unless the PC has the memory, always `-c 2048 -np 1`. */
function standbyFor(model, deps = {}) {
  const os = deps.os || require("node:os");
  return select().standbyPlan({
    totalRamGb: os.totalmem() / GB,
    freeRamGb: os.freemem() / GB,
    modelBytes: model ? modelBytesOf(model, deps) : 0,
  });
}

/** Free RAM a bench needs on top of the model when Core stays loaded. */
const BENCH_HEADROOM_GB = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const defaultProbe = async (url, init) => {
  const res = await fetch(url, { ...(init || {}), signal: AbortSignal.timeout(2000) });
  return { ok: res.ok, status: res.status };
};
const stopOf = (deps) => (child) => {
  try {
    (deps.stop || require("./app-lifecycle.cjs").stopChild)(child, "SIGTERM");
  } catch {
    /* already gone */
  }
};

/** Spawn an engine as a child the one lifecycle owner tracks (quit and crash stop it). */
/**
 * llama-server's own count of the layers it put on the graphics card: `{ gpuLayers, totalLayers }` from its load line
 * ("load_tensors: offloaded 28/33 layers to GPU"; older builds "llm_load_tensors: offloaded ..."), else null.
 */
function parseOffload(text) {
  const m = /offloaded\s+(\d+)\s*\/\s*(\d+)\s+layers\s+to\s+GPU/i.exec(String(text || ""));
  if (!m) return null;
  const gpuLayers = Number(m[1]);
  const totalLayers = Number(m[2]);
  return totalLayers > 0 && gpuLayers <= totalLayers ? { gpuLayers, totalLayers } : null;
}

/** What each engine child said about its layers (`parseOffload`), while the child lives. */
const offloads = new WeakMap();
const OFFLOAD_SCAN_CAP = 256 * 1024;

/**
 * Read the engine's stderr for its offload line. The stream is always drained (a full pipe would stall the server);
 * only the first 256 KB are looked at, a bounded tail at a time, and nothing is kept once the line is found.
 */
function watchOffload(child) {
  const stream = child?.stderr;
  if (!stream || typeof stream.on !== "function") return;
  let seen = 0;
  let tail = "";
  let done = false;
  stream.on("data", (chunk) => {
    if (done) return;
    const text = String(chunk);
    seen += text.length;
    tail = (tail + text).slice(-4096);
    const found = parseOffload(tail);
    if (found) offloads.set(child, found);
    if (found || seen > OFFLOAD_SCAN_CAP) {
      done = true;
      tail = "";
    }
  });
  stream.on("error", () => {
    done = true;
  });
}

/** The layers a running engine child reported on the graphics card, or null when it said nothing (yet). */
function offloadOf(child) {
  return (child && offloads.get(child)) || null;
}

function spawnEngine(bin, args, env, deps = {}) {
  const spawn = deps.spawn || require("node:child_process").spawn;
  const child = spawn(bin, args, {
    // stderr is read only for the offload line (watchOffload) and always drained.
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    cwd: (deps.os || require("node:os")).tmpdir(),
    env,
  });
  watchOffload(child);
  (deps.track || require("./app-lifecycle.cjs").trackOwned)("runner", child, bin);
  // The model server steps aside for the window (below-normal, Windows only, best effort; never the window).
  try {
    (
      deps.priority || require("./process-priority.cjs").createPriorityManager({ env: deps.env })
    ).lowerChild?.(child.pid, "language model server");
  } catch {
    /* a refused priority change never stops the engine */
  }
  return child;
}

/** Wait until `/health` answers ok, the child exits, `signal` aborts, or the time is up. Returns `{ ok, reason }`. */
async function waitHealthy(child, port, deps = {}) {
  const probe = deps.probe || defaultProbe;
  const nap = deps.sleep || sleep;
  let exited = null;
  child.once?.("exit", (code) => {
    exited = code ?? -1;
  });
  child.once?.("error", (err) => {
    exited = String(err?.message || err);
  });
  const until = (deps.now || Date.now)() + (deps.timeoutMs || 120000);
  for (;;) {
    if (deps.signal?.aborted) return { ok: false, reason: "stopped" };
    if (exited !== null)
      return { ok: false, reason: `the runtime stopped while loading (${exited})` };
    if (
      await Promise.resolve(probe(`http://${LOOPBACK}:${port}/health`)).then(
        (r) => r?.ok,
        () => false,
      )
    )
      return { ok: true };
    if ((deps.now || Date.now)() > until) return { ok: false, reason: "never became healthy" };
    await nap(deps.stepMs || 500);
  }
}

/**
 * Spawn the engine and wait for it, with the adapters of `launch.adapterSet` when there are any. Order: `hot`
 * (loaded at scale 0, scales set with POST /lora-adapters); a server without that endpoint gets `scaled`
 * (`--lora-scaled`); a server that does not come up with the adapters, or does not take them, is started again
 * without them. A failed adapter never stops the base brain. Returns `{ child, state, mode, loaded }`.
 */
async function bringUp(launch, deps) {
  const set = launch.adapterSet;
  const files = set?.adapters || [];
  const notices = [];
  const finish = (child, state, mode, loaded, link) => {
    setLora(
      {
        mode,
        loaded,
        skipped: set?.skipped || [],
        reason: set?.reason || null,
        notices,
      },
      state.ok && mode !== "none" ? link : null,
    );
    return { child, state, mode, loaded };
  };
  const link = { port: launch.port, key: launch.key, files };
  const attempt = async (args) => {
    const child = spawnEngine(launch.bin, args, launch.env, deps);
    return { child, state: await waitHealthy(child, launch.port, deps) };
  };
  if (!files.length || !launch.altArgs) {
    const r = await attempt(launch.args);
    return finish(r.child, r.state, "none", [], null);
  }
  let mode = "hot";
  for (;;) {
    const args =
      mode === "hot"
        ? launch.args
        : mode === "scaled"
          ? launch.altArgs.scaled
          : launch.altArgs.none;
    const r = await attempt(args);
    if (mode === "none" || r.state.reason === "stopped")
      return finish(r.child, r.state, "none", [], null);
    if (!r.state.ok) {
      notices.push(
        `the runtime did not start with the adapters (${r.state.reason}); started without them`,
      );
      stopOf(deps)(r.child);
      mode = "none";
      continue;
    }
    if (mode === "scaled") return finish(r.child, r.state, "scaled", files, link);
    try {
      const done = await pushScales(link, new Map(files.map((a) => [a.id, a])), deps);
      if (done.ok) return finish(r.child, r.state, "hot", files, link);
      notices.push(
        done.missing
          ? "this runtime build has no /lora-adapters endpoint; adapters load with --lora-scaled"
          : "the runtime did not accept the adapter scales; started without adapters",
      );
      mode = done.missing ? "scaled" : "none";
    } catch (error) {
      notices.push(
        `adapter scales could not be set (${String(error?.message || error)}); started without adapters`,
      );
      mode = "none";
    }
    stopOf(deps)(r.child);
  }
}

/**
 * Start the chosen engine for FRIDAY Core and wait for `/health`. An engine that does not come up is recorded
 * (`engine-install.noteHealth`; the second failure in a row demotes its folder), skipped, and the other engine is tried, so the
 * official build takes over a broken own build. Returns `{ ok, engine, child, ...launch }` or `{ ok:false, tried }`.
 */
async function startEngine(root, deps = {}) {
  // The marker writer is the installer's (`engine-install.noteHealth`); required late, the two files need each other.
  const note = deps.noteHealth || require("./engine-install.cjs").noteHealth;
  const tried = [];
  const skip = [];
  for (let round = 0; round < 2; round += 1) {
    // `deps.launch` is a ready launch (tests, a caller that planned it): it has no folder to record or to fail over from.
    const launch = deps.launch || (await coreLaunch(root, { ...deps, exclude: skip }));
    if (!launch.ok) return { ok: false, reason: launch.reason, tried };
    const entry = launch.entry;
    const up = await bringUp(launch, deps);
    const { child, state } = up;
    if (state.ok) {
      if (entry) note(entry, true, deps);
      return { ok: true, child, tried, ...launch, adapters: up.loaded, adapterMode: up.mode };
    }
    stopOf(deps)(child);
    // A stop the owner asked for is not a failed health check: it never counts against the folder.
    if (entry && state.reason !== "stopped") {
      note(entry, false, deps);
      skip.push(entry.dir);
    }
    tried.push({ engine: launch.engine, bin: launch.bin, reason: state.reason });
    if (!entry || state.reason === "stopped") break;
  }
  return { ok: false, reason: "no engine came up", tried };
}

/**
 * Start the idle engine after the active one crashed (or at once when the PC can keep it hot). It takes a governor
 * lease first (`deps.governor.acquire`), runs text-only with `-c 2048 -np 1`, is tracked by the lifecycle owner, and
 * gives the lease back when it exits. `launch` is a `coreLaunch` result. Returns `{ ok, child, port, key, baseUrl }`.
 */
async function startStandby(root, launch, deps = {}) {
  const bin = launch?.standby?.bin;
  if (!launch?.ok || !bin || !launch.model)
    return { ok: false, reason: "there is no standby engine installed" };
  const plan = launch.standbyPlan || standbyFor(launch.model, deps);
  const need = Math.max(0.1, modelBytesOf(launch.model, deps) / GB);
  // No governor, no standby: without a lease nothing checks the memory, so this fails closed.
  if (!deps.governor?.acquire)
    return {
      ok: false,
      reason: "the resource governor is not available, so no standby is started",
    };
  const got = await deps.governor.acquire({
    owner: "llm-standby",
    kind: "llm",
    priority: "chat",
    label: "FRIDAY Runtime LLM standby",
    ttlMs: 6 * 60 * 60 * 1000,
    queue: false,
    options: [{ ramGb: need + 0.5 }],
  });
  if (got?.state !== "granted")
    return {
      ok: false,
      reason: `the resource governor did not grant memory (${got?.reason || got?.state})`,
    };
  const lease = got.lease;
  const port = deps.port ?? (await freeLoopbackPort());
  const key = deps.key ?? newLaunchKey();
  const args = coreArgs({
    model: launch.model,
    port,
    ctx: Number(plan.args[plan.args.indexOf("-c") + 1]) || 2048,
    threads: threadBudget(deps.cpus ?? require("node:os").cpus().length, launch.topology ?? null),
    gpu: isGpuBackend(launch.standby.backend),
  });
  let child;
  try {
    child = spawnEngine(bin, args, coreEnv(key, deps.env), deps);
  } catch (err) {
    lease?.release?.();
    return { ok: false, reason: `could not be started: ${String(err?.message || err)}` };
  }
  child.once?.("exit", () => lease?.release?.());
  const state = await waitHealthy(child, port, deps);
  if (!state.ok) {
    stopOf(deps)(child);
    lease?.release?.();
    return { ok: false, reason: state.reason };
  }
  lease?.loaded?.();
  return { ok: true, child, port, key, baseUrl: `http://${LOOPBACK}:${port}/v1`, mode: plan.mode };
}

/**
 * One engine's bench run: start it alone on a free port with a small context, wait for health, ask for 32 greedy
 * tokens, stop it. Returns `{ smokePassed, tps, tokens }` (nothing measured: `tps` null), or `{ stopped:true }`.
 */
async function benchOne(entry, plan, deps) {
  const port = deps.port ?? (await freeLoopbackPort());
  const key = newLaunchKey();
  const args = coreArgs({
    model: plan.model,
    port,
    ctx: 2048,
    threads: threadBudget(deps.cpus ?? require("node:os").cpus().length, deps.topology ?? null),
    gpu: isGpuBackend(entry.backend),
  });
  const child = spawnEngine(entry.bin, args, coreEnv(key, deps.env), deps);
  const done = new Promise((resolve) => child.once?.("exit", resolve));
  const stop = () => stopOf(deps)(child);
  deps.signal?.addEventListener?.("abort", stop, { once: true });
  try {
    const state = await waitHealthy(child, port, deps);
    if (deps.signal?.aborted) return { stopped: true };
    if (!state.ok) return { smokePassed: false, tps: null, tokens: [] };
    const ask = deps.request || defaultRequest;
    const out = await ask(`http://${LOOPBACK}:${port}/completion`, key, {
      prompt: deps.prompt || "Count from one to thirty-two in words:",
      n_predict: 32,
      temperature: 0,
      top_k: 1,
      seed: 0,
      cache_prompt: false,
      return_tokens: true,
    }).catch(() => null);
    if (deps.signal?.aborted) return { stopped: true };
    const tokens = Array.isArray(out?.tokens) ? out.tokens : [];
    const tps = Number(out?.timings?.predicted_per_second);
    return {
      smokePassed: tokens.length > 0,
      tps: Number.isFinite(tps) && tps > 0 ? tps : null,
      tokens,
    };
  } finally {
    deps.signal?.removeEventListener?.("abort", stop);
    stop();
    await Promise.race([done, sleep(deps.stopWaitMs ?? 3000)]);
  }
}

async function defaultRequest(url, key, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * The bench of the two engines, one after the other. It runs only when the owner started it (`ownerStarted`) or the
 * PC is idle under a governor lease (`idle()` and `governor`), and never while a voice turn runs (`voiceBusy()`).
 * The two builds must carry the same tag; otherwise nothing runs and the official engine stays (own build outdated).
 * `deps.signal` stops it at once: the running engine is stopped and the next one is never started. The result is
 * stored (`llm-engine-select.writeBench`) only when something was measured. Returns a plain object.
 */
async function runBench(root, deps = {}) {
  const sel = select();
  const refuse = (reason, extra = {}) => ({
    ok: false,
    ran: false,
    stored: false,
    reason,
    ...extra,
  });
  if (deps.voiceBusy?.()) return refuse("voice-turn");
  if (deps.signal?.aborted) return refuse("stopped", { stopped: true });
  const live = engineEntries(root, deps.fs, deps.ownRecord).filter((e) => e.trusted);
  const own = live.find((e) => e.origin === "own");
  const official = live.find((e) => e.origin === "official");
  if (!own || !official) return refuse("needs-both-engines");
  if (own.tag !== official.tag)
    return refuse("own-outdated", {
      outdated: true,
      winner: "official",
      ownTag: own.tag,
      officialTag: official.tag,
    });
  const plan = deps.plan || corePlan(root, deps);
  if (!plan.ok) return refuse("no-model", { error: plan.reason });
  let lease = null;
  // A loaded Core and a benched engine must not both sit in RAM: stop Core first, or refuse when both do not fit.
  const modelGb = Math.max(0.1, modelBytesOf(plan.model, deps) / GB);
  let coreStopped = false;
  if (deps.coreLoaded?.() === true) {
    const os = deps.os || require("node:os");
    if (os.freemem() / GB < modelGb + BENCH_HEADROOM_GB) {
      if (typeof deps.stopCore !== "function") return refuse("core-loaded");
      await deps.stopCore();
      coreStopped = true;
      if (deps.voiceBusy?.()) {
        await deps.resumeCore?.();
        return refuse("voice-turn");
      }
    }
  }
  if (!deps.ownerStarted || deps.governor?.acquire) {
    if (!deps.ownerStarted && deps.idle?.() !== true) return refuse("not-idle");
    if (!deps.governor?.acquire) return refuse("not-idle");
    const got = await deps.governor.acquire({
      owner: "llm-bench",
      kind: "llm",
      priority: "background",
      label: "FRIDAY Runtime LLM bench",
      ttlMs: 20 * 60 * 1000,
      queue: false,
      options: [{ ramGb: modelGb + 0.5 }],
    });
    if (got?.state !== "granted") {
      if (coreStopped) await deps.resumeCore?.();
      return refuse("governor-refused", { detail: got?.reason || got?.state });
    }
    lease = got.lease;
  }
  try {
    const one = deps.measure || ((entry) => benchOne(entry, plan, deps));
    const ownRun = await one(own);
    if (ownRun?.stopped || deps.signal?.aborted) return refuse("stopped", { stopped: true });
    const officialRun = await one(official);
    if (officialRun?.stopped || deps.signal?.aborted) return refuse("stopped", { stopped: true });
    const verdict = sel.decideWinner(ownRun, officialRun);
    const stored = verdict.measured
      ? sel.writeBench(
          root,
          {
            ...verdict,
            fingerprint: {
              ...(deps.facts || machineFacts(deps)),
              ownTag: own.tag,
              officialTag: official.tag,
            },
            spec: deps.spec || "off",
          },
          { fs: deps.fs, now: deps.clock },
        )
      : false;
    return {
      ok: verdict.measured,
      ran: true,
      stored,
      winner: verdict.winner,
      reason: verdict.reason,
      ownTps: verdict.ownTps,
      officialTps: verdict.officialTps,
      sameTokens: verdict.sameTokens,
      speedup: verdict.speedup,
      ownTag: own.tag,
      officialTag: official.tag,
    };
  } finally {
    lease?.release?.();
    if (coreStopped) await deps.resumeCore?.();
  }
}

const modelOf = (root, deps) => {
  const plan = deps.plan || corePlan(root, deps);
  return plan.ok ? plan.model : null;
};

const rowOf = (entry) =>
  entry
    ? {
        installed: true,
        tag: entry.tag,
        backend: entry.backend,
        healthy: entry.trusted,
        name: entry.name,
      }
    : { installed: false, tag: null, backend: null, healthy: false, name: null };

/**
 * What the Doctor and the Install Manager show, as plain data (no handles, no paths of a key): both engines, the
 * active one, the standby plan, the stored bench and the row strings of `llm-engine-select.rowNames`.
 * `deps.prefer` is the owner's `brain.engine.prefer`.
 */
function engineState(root, deps = {}) {
  const sel = select();
  const choice = chooseEngine(root, deps);
  const entries = engineEntries(root, deps.fs);
  const liveOf = (origin) =>
    entries.find((e) => e.origin === origin && e.trusted) ||
    entries.find((e) => e.origin === origin);
  const own = liveOf("own");
  const official = liveOf("official");
  const bench = sel.readBench(root, {
    fingerprint: sel.fingerprint({
      ...(deps.facts || machineFacts(deps)),
      ownTag: choice.ownTag,
      officialTag: choice.officialTag,
    }),
    fs: deps.fs,
  });
  const rows = sel.rowNames({
    ownTag: own?.tag,
    officialTag: official?.tag,
    officialBackend: official?.backend,
    active: choice.engine,
    ownTps: bench?.ownTps,
    officialTps: bench?.officialTps,
  });
  const doctor = [
    {
      id: "own",
      name: rows.own,
      ok: Boolean(own && own.trusted),
      detail: own
        ? own.trusted
          ? "ready"
          : "demoted after failed health checks"
        : "not installed",
    },
    {
      id: "official",
      name: rows.official,
      ok: Boolean(official && official.trusted),
      detail: official
        ? official.trusted
          ? "ready"
          : "demoted after failed health checks"
        : "not installed",
    },
  ];
  if (rows.status)
    doctor.push({ id: "status", name: rows.status, ok: true, detail: choice.reason });
  if (rows.outdated)
    doctor.push({
      id: "outdated",
      name: rows.outdated,
      ok: false,
      detail: `own ${own?.tag}, official ${official?.tag}`,
    });
  return {
    prefer: choice.prefer,
    active: choice.engine,
    reason: choice.reason,
    outdated: choice.outdated,
    own: rowOf(own),
    official: rowOf(official),
    standby: choice.standby ? { engine: choice.standby.origin, tag: choice.standby.tag } : null,
    standbyMode: choice.standby ? standbyFor(modelOf(root, deps), deps).mode : null,
    bench: bench
      ? {
          winner: bench.winner,
          ownTps: bench.ownTps,
          officialTps: bench.officialTps,
          sameTokens: bench.sameTokens,
          at: bench.at,
        }
      : null,
    thresholdsUnverified: sel.THRESHOLDS_UNVERIFIED,
    rows,
    doctor,
  };
}

/** The llama.cpp release repo: the newest b-tag release is asked at run time (`runnerSpec("llamacpp")`), nothing is pinned. */
const LLAMA_REPO = "ggml-org/llama.cpp";

const PLAIN_BACKEND = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const PLAIN_ARCH = /^(?:x64|arm64)$/;

/**
 * The asset names of one llama.cpp release for Windows: `llama-TAG-bin-win-BACKEND-ARCH.zip` (backend cpu, vulkan,
 * cuda-12.4, cuda-13.5, opencl-adreno, openvino, sycl or rocm), and for a CUDA backend the cudart zip, which carries
 * no tag (`cudart-llama-bin-win-cuda-12.4-x64.zip`). `tag` is the b-tag, or the literal `{tag}` when only the pattern is wanted.
 * Throws on a part that is not plain, so a name never carries a path or a wildcard.
 */
function assetFor({ backend, arch = ARCH, tag } = {}) {
  const word = String(backend ?? "");
  const t = String(tag ?? "");
  if (!PLAIN_BACKEND.test(word)) throw new TypeError("the llama.cpp backend is not plain");
  if (!PLAIN_ARCH.test(String(arch))) throw new TypeError("the architecture is x64 or arm64");
  if (t !== "{tag}" && !/^b[0-9]+$/.test(t)) throw new TypeError("the llama.cpp tag is not bNNNN");
  const cuda = /^cuda-(\d+\.\d+)$/.exec(word);
  return {
    name: `llama-${t}-bin-win-${word}-${arch}.zip`,
    cudart: cuda ? `cudart-llama-bin-win-cuda-${cuda[1]}-${arch}.zip` : null,
  };
}

/** The asset of `assetFor` as the regular expression of a source's `asset` field (`{tag}` is filled by the reader). */
function assetPattern({ backend = "cpu", arch = ARCH } = {}) {
  return `^${assetFor({ backend, arch, tag: "{tag}" }).name.replace(/\./g, "\\.")}$`;
}

/**
 * The run-time spec of one runner of `config/local-runners.json` (`{ id, sources, verify?, hosts?, compare?, digest?,
 * notice? }`, the shape `pin-resolver.resolve` takes), or null for a runner with no `source` (LM Studio, the Hugging
 * Face runner, an unknown id). The config keeps the choice only; the version, address and digest come from the sources.
 */
function runnerSpec(id) {
  let file = null;
  try {
    file = require("./resource-paths.cjs").readConfigJson("local-runners.json", null)?.value;
  } catch {
    file = null;
  }
  const row = (Array.isArray(file?.runners) ? file.runners : []).find((r) => r?.id === id);
  const src = row?.source;
  if (!src || typeof src !== "object") return null;
  const list = Array.isArray(src) ? src : Array.isArray(src.sources) ? src.sources : [src];
  const { sources: _sources, ...rest } = Array.isArray(src) ? {} : src;
  return {
    ...rest,
    id: String(row.id),
    sources: list.map((s) => ({ ...s })),
  };
}

module.exports = {
  parseOffload,
  watchOffload,
  offloadOf,
  sleepIdleFlag,
  serverHelp,
  routerCapable,
  routerArgs,
  presetValues,
  sleepIdleSecondsOf,
  setSleepIdleSource,
  helpListsSleep,
  archOf,
  DRIVER_FLOORS,
  nvidiaDriverNumber,
  nvidiaDriverState,
  vulkanState,
  vulkanSkipText,
  engineDir,
  ENGINE_MARKER,
  readFolderMarker,
  orderedFolders,
  findServer,
  installed,
  installedBuild,
  installedBackend,
  backendRank,
  preferred,
  extractZip,
  installFromZip,
  DEFAULT_CHAT_ID,
  LLAMA_REPO,
  assetFor,
  assetPattern,
  runnerSpec,
  BACKENDS,
  MIN_CUDA_VRAM_GB,
  MIN_COMPUTE_CAP,
  MIN_COMPUTE_CAP_CUDA12,
  cpuVariant,
  CUDA13_MIN_DRIVER,
  cudaLevelFromDriver,
  LLAMA_CUDA_MIN,
  cudaBuildFits,
  backendChain,
  rocmListed,
  NO_GPU,
  nextStep,
  planAssets,
  healthCheck,
  HEALTH_TIMEOUT_MS,
  readBackend,
  walk,
  STOCK_PORT,
  CORE_SLOTS,
  SERVER_NAMES,
  threadBudget,
  launchTuning,
  batchSizes,
  parseListDevices,
  chooseDevice,
  isGpuBackend,
  speculativeDecision,
  SPEC_CANDIDATE,
  SPEC_MIN_GAIN,
  newLaunchKey,
  freeLoopbackPort,
  coreArgs,
  readChatPlan,
  KV_Q8_ABOVE_CTX,
  loraArgs,
  resolveAdapters,
  refreshAdapters,
  loraStatus,
  ADAPTER_CAP,
  chatCandidates,
  corePlan,
  coreCapabilities,
  coreEnv,
  coreLaunch,
  OWN_NAME,
  OWN_DIR_NAME,
  ownEngineDir,
  ownLocalDir,
  engineEntries,
  machineFacts,
  chooseEngine,
  standbyFor,
  startEngine,
  startStandby,
  runBench,
  engineState,
};

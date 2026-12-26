/**
 * Engine installs: the two kinds of optional engine the Install Manager downloads on demand, each verified against
 * the digest the official source published and each installed NEXT TO the old copy, then swapped, so a failed
 * install leaves what worked untouched.
 *
 *  1. Release-zip engines (llama.cpp, stable-diffusion.cpp, FFmpeg LGPL build): the zips are chosen by the measured
 *     facts, downloaded and checked (`vendor-sources.downloadVerified`), unpacked into
 *     `<FRIDAY_ROOT>/runtime/engines/<name>/<tag>-<variant>.staging`, started once as a health check, and only then
 *     renamed into place. A build that does not start is removed and the next step down is tried (CUDA, Vulkan,
 *     CPU), the reason kept in `.friday-engine.json`. The old tag folder stays as the rollback.
 *  2. Pinned wheels (the CUDA runtime pair, the ONNX Runtime variants): pip downloads each wheel against its
 *     SHA-256 (`--require-hashes`) before anything installed is touched, a conflicting variant is removed only then,
 *     and a failed install puts the previous versions back. The CUDA pair lands in the FRIDAY Python environment
 *     where `kernel/stt.py` looks for it (`nvidia.cublas`, `nvidia.cudnn`), never in the EXE.
 *
 * Everything is injected (download, unpack, health, pip, clock, disk, the governor's `run`), so every rule is tested
 * without a network, a GPU or Windows. Heavy steps go through `deps.run(kind, fn)`: downloads in the download lane,
 * unpack, swap and pip installs in the install lane of the resource governor.
 */
"use strict";

const nodeFs = require("node:fs");
const nodePath = require("node:path");
const nodeCrypto = require("node:crypto");
const vendor = require("./vendor-sources.cjs");
const llama = require("./llama-runtime.cjs");
const pinResolver = require("./pin-resolver.cjs");

const MARKER = ".friday-engine.json";
const HEX64 = /^[a-f0-9]{64}$/;
const DISK_FACTOR = 1.3;
/** Zip size to unpacked size, rounded up: the downloaded zip, its copy on disk, and the unpacked files. */
const UNPACK_FACTOR = 2.5;
/** How many releases below the newest are read, for a GPU step whose zips are not uploaded to the newest release yet. */
const WALK_BACK_LIMIT = 10;

class StageError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

const safeName = (text) => String(text || "release").replace(/[^A-Za-z0-9._-]/g, "_");
const passthrough = (_kind, fn) => fn();
const rmrf = (fsApi, target) => {
  try {
    fsApi.rmSync(target, { recursive: true, force: true });
  } catch {
    /* a leftover staging folder is removed on the next attempt */
  }
};

/** A size for one line: "24 MB" or "0.62 GB". */
const mbText = (bytes) => {
  const n = Number(bytes) || 0;
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.round(n / 1e6)} MB`;
};

/**
 * The size a line names after a file (" 24 MB", " 12 kB"), or "" when the size is not known: a source that lists no
 * size (the release pages, a stored answer) carries 0, and a line never says "0 MB".
 */
const sizeSuffix = (bytes) => {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  return n >= 5e5 ? ` ${mbText(n)}` : ` ${Math.max(1, Math.round(n / 1e3))} kB`;
};

/* ------------------------------------------------------------ the engines */

const GIB = 1024 ** 3;

/**
 * stable-diffusion.cpp names (the release list of 2026-11-28; digests are read at install). Current releases publish one
 * `-bin-win-cpu-x64.zip`; the older avx builds stay first so an older release keeps its faster zip.
 */
const SD_CPU_ONLY = /-bin-win-cpu-x64\.zip$/i;
const SD_CPU = {
  avx512: [/-bin-win-avx512-x64\.zip$/i, /-bin-win-avx2-x64\.zip$/i, SD_CPU_ONLY],
  avx2: [/-bin-win-avx2-x64\.zip$/i, SD_CPU_ONLY],
  plain: [/-bin-win-avx-x64\.zip$/i, /-bin-win-noavx-x64\.zip$/i, SD_CPU_ONLY],
  cpu: [/-bin-win-avx2-x64\.zip$/i, /-bin-win-noavx-x64\.zip$/i, SD_CPU_ONLY],
};

const SD_BACKENDS = new Set(["cuda", "vulkan", "cpu"]);

function sdPlan(entry, assets) {
  // The chain is shared with llama.cpp: a ROCm, SYCL or OpenVINO entry or an arm64 one has no stable-diffusion.cpp zip,
  // and the CPU branch below must never install an x64 CPU zip under a GPU or arm64 label.
  if (!SD_BACKENDS.has(entry.backend) || String(entry.arch || "x64").toLowerCase() !== "x64")
    return {
      ok: false,
      reason: `stable-diffusion.cpp has no ${entry.backend || "unknown"} ${entry.arch || "x64"} build for Windows`,
    };
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && a.name && a.url);
  const named = (re) => list.find((a) => /^sd-/i.test(a.name) && re.test(a.name));
  let zips = [];
  let variant = entry.variant;
  if (entry.backend === "cuda") {
    const main = named(/-bin-win-cuda12-x64\.zip$/i);
    if (!main) return { ok: false, reason: "this release has no CUDA 12 build" };
    const rt = list.find((a) => /^cudart-.*(?:cuda12|cu12).*x64\.zip$/i.test(a.name));
    zips = rt ? [main, rt] : [main];
    variant = "cuda12";
  } else if (entry.backend === "vulkan") {
    const hit = named(/-bin-win-vulkan-x64\.zip$/i);
    if (!hit) return { ok: false, reason: "this release has no Vulkan build" };
    zips = [hit];
  } else {
    const hit = (SD_CPU[entry.variant] || SD_CPU.cpu).map(named).find(Boolean);
    if (!hit) return { ok: false, reason: "this release has no CPU build for Windows" };
    zips = [hit];
    variant = /-bin-win-(avx512|avx2|noavx|avx)-/i.exec(hit.name)?.[1]?.toLowerCase() || "cpu";
  }
  const bare = zips.find((z) => !/^[a-f0-9]{64}$/.test(z.sha256 || ""));
  if (bare) return { ok: false, reason: `the release published no SHA-256 for ${bare.name}` };
  return {
    ok: true,
    zips: zips.map((z) => ({ name: z.name, url: z.url, bytes: z.bytes || 0, sha256: z.sha256 })),
    variant,
  };
}

const FFMPEG_LGPL = /^ffmpeg-(?:n\d[\d.]*|master)-latest-win64-lgpl-shared(?:-\d[\d.]*)?\.zip$/i;

/** The LGPL shared build (a separate process, never linked): the numbered release over master, digest from the asset or checksums.sha256. */
async function ffmpegPlan(_entry, assets, ctx = {}) {
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && a.name && a.url);
  const builds = list.filter((a) => FFMPEG_LGPL.test(a.name));
  const pick = builds.find((a) => /^ffmpeg-n/i.test(a.name)) || builds[0];
  if (!pick) return { ok: false, reason: "this release has no LGPL shared build for Windows" };
  let sha256 = pick.sha256 || "";
  if (!sha256) {
    const sums = list.find((a) => /^checksums?\.sha256$/i.test(a.name));
    if (sums && typeof ctx.fetchText === "function") {
      try {
        sha256 = vendor.hashFromSums(await ctx.fetchText(sums.url), pick.name) || "";
      } catch {
        sha256 = "";
      }
    }
  }
  if (!/^[a-f0-9]{64}$/.test(sha256))
    return { ok: false, reason: `no SHA-256 was published for ${pick.name}` };
  return {
    ok: true,
    zips: [{ name: pick.name, url: pick.url, bytes: pick.bytes || 0, sha256 }],
    variant: "lgpl-shared",
  };
}

/**
 * The llama.cpp release the resolver last read for this PC (`<root>/cache/resolved.json`, no network), shaped as a
 * chain's last source: the CPU zip with its address and SHA-256, or null when no release was resolved yet. Nothing is
 * written in `config/local-runners.json`: the newest b-tag release is asked at run time (`resolveRunner("llamacpp")`).
 */
function llamaPin() {
  try {
    const rec = pinResolver.readResolved("llamacpp");
    if (!rec?.ok || !rec.tag || !rec.url || !HEX64.test(rec.sha256 || "")) return null;
    return {
      kind: "pinned",
      version: String(rec.tag).replace(/^b/, ""),
      tag: rec.tag,
      assets: [
        {
          name: rec.assetName || decodeURIComponent(String(rec.url).split("/").pop() || ""),
          url: rec.url,
          bytes: Number(rec.size) || 0,
          sha256: rec.sha256,
        },
      ],
    };
  } catch {
    return null;
  }
}

/**
 * The release of `llamaPin` with every Windows zip of its tag that the live source listed, each with its SHA-256: the
 * CPU zip first (`assets[0]`). `installPinnedLlama` reads the list from the newest release at run time when no pin is
 * handed in; this stays the stored answer the plan reads (the CPU zip) when there is no network.
 */
function llamaFullPin() {
  return llamaPin();
}

/** The answers of `resolvedLlamaPin` of this process, keyed by run id (or by the minute when no run id exists). */
const LLAMA_PIN_MEMO = new Map();

/**
 * The newest llama.cpp release with all of its Windows zips (digests from the release itself), or null. The release list is
 * read from GitHub once per run (FRIDAY_RUN_ID, shared by setup, Doctor and the build): a later stage of the same run reuses
 * that answer instead of asking again. A new run id asks again; a run without an id always asks. `deps.memo`, `deps.runId`
 * and `deps.root` are injectable for tests.
 */
async function resolvedLlamaPin(deps = {}) {
  const memo = deps.memo || LLAMA_PIN_MEMO;
  const runId = String(deps.runId ?? process.env.FRIDAY_RUN_ID ?? "").trim();
  // Without a run id nothing is remembered: the release list is read fresh, as before.
  const key = runId ? `run-${runId}` : null;
  if (key && memo.has(key)) return memo.get(key);
  // A later stage of the same run (another process) reads the answer the first stage stored beside the resolver cache.
  const runFile =
    deps.root && runId ? nodePath.join(deps.root, "cache", "llama-pin-run.json") : null;
  if (runFile) {
    try {
      const saved = JSON.parse(nodeFs.readFileSync(runFile, "utf8"));
      if (saved?.runId === runId && saved.pin?.tag && Array.isArray(saved.pin.assets)) {
        memo.set(key, saved.pin);
        return saved.pin;
      }
    } catch {
      /* no answer stored for this run: the release list is read once */
    }
  }
  try {
    const sources = ENGINES["llama.cpp"].sources;
    const got = await (deps.resolveLatest || vendor.resolveLatest)("llama.cpp", sources, {
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      force: true,
    });
    if (!got?.ok || !got.tag) return null;
    const assets = (got.assets || []).filter((a) => a?.name && a.url && HEX64.test(a.sha256 || ""));
    if (!assets.length) return null;
    const older = (Array.isArray(got.older) ? got.older : [])
      .slice(0, WALK_BACK_LIMIT)
      .map((o) => ({
        version: String(o?.version ?? ""),
        tag: String(o?.tag ?? ""),
        assets: (Array.isArray(o?.assets) ? o.assets : []).filter(
          (a) => a?.name && a.url && HEX64.test(a.sha256 || ""),
        ),
      }))
      .filter((o) => o.tag && o.assets.length);
    const pin = {
      kind: "pinned",
      version: String(got.version),
      tag: got.tag,
      assets,
      ...(older.length ? { older } : {}),
    };
    if (key) memo.set(key, pin);
    if (runFile) {
      try {
        nodeFs.mkdirSync(nodePath.dirname(runFile), { recursive: true });
        nodeFs.writeFileSync(runFile, JSON.stringify({ runId, pin }));
      } catch {
        /* the in-process answer still serves this stage */
      }
    }
    return pin;
  } catch {
    return null;
  }
}

/* ------------------------------------------------ FRIDAY's own llama.cpp build */

const OWN_ID = "friday-runtime-llm";
const OWN_ASSET = /-(friday-native|friday-portable)-win-x64\.zip$/i;

/** The record the owner's build script wrote (`config/friday-runtime-llm.json`), or null. Fields stay null until a build ran. */
function readOwnRecord() {
  try {
    const file = require("./resource-paths.cjs").readConfigJson("friday-runtime-llm.json", null);
    return file?.value && typeof file.value === "object" ? file.value : null;
  } catch {
    return null;
  }
}

/** The GitHub repository that publishes FRIDAY's own release assets (the release mirror of the Core manifest), or null. */
function ownRepository() {
  try {
    const manifest = require("./friday-core.cjs").read({});
    return (
      manifest?.mirrors?.find((m) => m?.kind === "release" && m.repository)?.repository || null
    );
  } catch {
    return null;
  }
}

/**
 * The release asset of the own build as a `pinned` source, or null. A record with no tag, no asset name or a null
 * SHA-256 gives null: an asset without a recorded digest is never installed.
 */
function ownPin(record, repository) {
  if (!record?.tag || !record.assetName || !HEX64.test(record.sha256 || "") || !repository)
    return null;
  const tag = String(record.tag);
  return {
    kind: "pinned",
    version: tag.replace(/^b/, ""),
    tag,
    assets: [
      {
        name: record.assetName,
        url: `https://github.com/${repository}/releases/download/${OWN_ID}-${encodeURIComponent(tag)}/${encodeURIComponent(record.assetName)}`,
        bytes: 0,
        sha256: record.sha256,
      },
    ],
  };
}

/** The own build's single asset (it must carry its digest); the variant comes from the asset name. */
function ownPlan(_entry, assets) {
  const hit = (Array.isArray(assets) ? assets : []).find(
    (a) => a?.name && a.url && OWN_ASSET.test(a.name),
  );
  if (!hit) return { ok: false, reason: "this release has no FRIDAY Runtime LLM zip for Windows" };
  if (!HEX64.test(hit.sha256 || ""))
    return { ok: false, reason: `the release published no SHA-256 for ${hit.name}` };
  const variant = OWN_ASSET.exec(hit.name)?.[1]?.toLowerCase() || "friday-native";
  return {
    ok: true,
    zips: [{ name: hit.name, url: hit.url, bytes: hit.bytes || 0, sha256: hit.sha256 }],
    variant,
  };
}

const sha256Of = (fsApi, file) =>
  nodeCrypto.createHash("sha256").update(fsApi.readFileSync(file)).digest("hex");

/** Every recorded file must be in the staging folder with the recorded SHA-256, or the install is refused. */
function checkFiles(fsApi, staging, depth, files) {
  for (const f of Array.isArray(files) ? files : []) {
    if (!f?.name || !HEX64.test(f.sha256 || "")) continue;
    const hit = llama.walk(staging, depth, (n) => n.toLowerCase() === String(f.name).toLowerCase());
    if (!hit) throw new StageError("verify", `${f.name} is missing from the build`);
    if (sha256Of(fsApi, hit) !== f.sha256)
      throw new StageError("verify", `${f.name} does not match its recorded SHA-256`);
  }
}

/** Copy a local build folder (flat, as the build script writes it) into staging; a file the record does not list is refused. */
function copyFlat(fsApi, from, to, files) {
  const listed = new Set((files || []).map((f) => String(f.name).toLowerCase()));
  for (const entry of fsApi.readdirSync(from, { withFileTypes: true })) {
    if (!entry.isFile() || !listed.has(entry.name.toLowerCase()))
      throw new StageError("verify", `${entry.name} is not listed in the build record`);
    fsApi.copyFileSync(nodePath.join(from, entry.name), nodePath.join(to, entry.name));
  }
}

const ENGINES = Object.freeze({
  [OWN_ID]: {
    id: OWN_ID,
    label: "FRIDAY Runtime LLM",
    dirName: llama.OWN_DIR_NAME,
    binNames: [llama.OWN_NAME.toLowerCase()],
    healthArgs: ["--version"],
    depth: 2,
    origin: "friday-own",
    chain: () => ({ chain: [{ backend: "cpu", variant: "friday-native" }], skipped: [] }),
    plan: ownPlan,
    // No live source: the owner's own release asset is the only one, and only once its record holds a SHA-256.
    sources: [],
    get pinned() {
      return ownPin(readOwnRecord(), ownRepository());
    },
  },
  "llama.cpp": {
    id: "llama.cpp",
    label: "llama.cpp",
    dirName: "llama.cpp",
    binNames: process.platform === "win32" ? ["llama-server.exe"] : ["llama-server"],
    healthArgs: ["--version"],
    depth: 2,
    chain: (facts, options) => llama.backendChain(facts, options),
    plan: (entry, assets) => llama.planAssets(entry, assets),
    // Upstream's "latest" is a source-only semver release; the Windows zips are in the bNNNN releases, which GitHub marks
    // as pre-releases. The list reader takes the newest bNNNN that has the CPU zip with its digest (no hold, no cadence:
    // the newest is the one used; the same list also hands back the next releases for a GPU step whose zips are not
    // uploaded yet); the atom feed names a tag only and is usable only where a stored answer holds a digest for it; the
    // last stored resolve ends the chain.
    sources: [
      {
        kind: "github-releases",
        repo: llama.LLAMA_REPO,
        strip: "^b",
        tagPattern: "^b[0-9]+$",
        allowPrerelease: true,
        compare: "integer",
        fallbackReleases: WALK_BACK_LIMIT,
        asset: llama.assetPattern({ backend: "cpu", arch: "x64" }),
      },
      // The same release read from github.com's own pages (no API quota): while the API is limited it still names every
      // Windows zip of the newest release and the releases below it, with the SHA-256 GitHub prints beside each file, so
      // a GPU build is not stepped down to the stored CPU-only answer.
      {
        kind: "github-web",
        repo: llama.LLAMA_REPO,
        strip: "^b",
        tagPattern: "^b[0-9]+$",
        allowPrerelease: true,
        compare: "integer",
        fallbackReleases: WALK_BACK_LIMIT,
        requireDigest: true,
        asset: llama.assetPattern({ backend: "cpu", arch: "x64" }),
      },
      {
        kind: "github-atom",
        repo: llama.LLAMA_REPO,
        strip: "^b",
        tagPattern: "^b\\d+$",
        requireDigest: true,
      },
    ],
    // The release the resolver stored for the last run (or null): the last source.
    get pinned() {
      return llamaPin();
    },
  },
  "stable-diffusion.cpp": {
    id: "stable-diffusion.cpp",
    label: "stable-diffusion.cpp",
    dirName: "stable-diffusion.cpp",
    binNames: process.platform === "win32" ? ["sd-cli.exe", "sd.exe"] : ["sd-cli", "sd"],
    healthArgs: ["--help"],
    depth: 2,
    // stable-diffusion.cpp's CUDA build keeps the Turing floor; only llama.cpp's CUDA 12 zip reaches older cards.
    chain: (facts, options) =>
      llama.backendChain(facts, { ...options, cudaFloor: llama.MIN_COMPUTE_CAP }),
    plan: sdPlan,
    sources: [
      { kind: "github-api", repo: "leejet/stable-diffusion.cpp", strip: "^master-" },
      { kind: "github-atom", repo: "leejet/stable-diffusion.cpp", strip: "^master-" },
    ],
    pinned: null,
  },
  "FFmpeg (LGPL, portable)": {
    id: "FFmpeg (LGPL, portable)",
    label: "FFmpeg (LGPL shared build)",
    dirName: "ffmpeg",
    binNames: process.platform === "win32" ? ["ffmpeg.exe"] : ["ffmpeg"],
    healthArgs: ["-version"],
    depth: 3,
    chain: () => ({ chain: [{ backend: "cpu", variant: "lgpl-shared" }], skipped: [] }),
    plan: ffmpegPlan,
    sources: [
      { kind: "github-api", repo: "BtbN/FFmpeg-Builds" },
      { kind: "github-atom", repo: "BtbN/FFmpeg-Builds" },
    ],
    pinned: null,
  },
});

const engineBase = (root, spec) => nodePath.join(root, "runtime", "engines", spec.dirName);
const installersDir = (root, spec) => nodePath.join(root, "runtime", "installers", spec.dirName);

/** The source chain of an engine row for `vendor.resolveLatest` (live sources, then the pin when it has one). */
const engineSources = (spec) => [...spec.sources, ...(spec.pinned ? [spec.pinned] : [])];

/** The version a row shows for a release: FFmpeg's from its asset name (the tag is "latest"), the rest from the tag. */
function engineVersion(spec, answer) {
  if (spec.id.startsWith("FFmpeg")) {
    const hit = (answer?.assets || []).find((a) => FFMPEG_LGPL.test(a.name));
    const m = hit ? /^ffmpeg-n?(\d[\d.]*)/i.exec(hit.name) : null;
    if (m) return m[1].replace(/\.$/, "");
  }
  return String(answer?.version || "");
}

/** A release usable for an install: the chain's own answer when it carries assets, else the pin (said so). */
function releaseForInstall(spec, answer) {
  if (answer?.ok && Array.isArray(answer.assets) && answer.assets.length > 0 && !answer.pinned) {
    return {
      ...answer,
      version: engineVersion(spec, answer),
      source: answer.source || "github-api",
      usedPin: false,
    };
  }
  if (spec.pinned) {
    return {
      version: spec.pinned.version,
      tag: spec.pinned.tag,
      assets: spec.pinned.assets,
      ...(Array.isArray(spec.pinned.older) ? { older: spec.pinned.older } : {}),
      source: "pinned",
      usedPin: true,
      ok: true,
    };
  }
  return {
    ok: false,
    error: answer?.error || "no official source listed this release's files, and none is pinned",
  };
}

/** The active engine: the first folder, in install order (see `llama.orderedFolders`), that holds one of its binaries. */
function detectEngine(root, spec, fsApi = nodeFs) {
  if (!root) return { installed: false };
  const base = engineBase(root, spec);
  for (const { name, dir, marker } of llama.orderedFolders(base, fsApi)) {
    const bin = llama.walk(dir, spec.depth, (file) => spec.binNames.includes(file.toLowerCase()));
    if (!bin) continue;
    return {
      installed: true,
      path: bin,
      version: marker?.version || name.replace(/^(?:b|master-)/i, "").replace(/-.*$/, ""),
      backend: marker?.backend || null,
      variant: marker?.variant || null,
      healthy: marker?.healthy,
      origin: marker?.origin === "friday-own" ? "friday-own" : "official",
      tag: marker?.tag || name,
      fellBack: Array.isArray(marker?.fellBack) ? marker.fellBack : [],
    };
  }
  return { installed: false };
}

/**
 * Keep the newest `keep` installs (the active one and one rollback) and remove the rest. The folder in use and every
 * name in `protect` (the one just installed) are never removed, whatever their name sorts like.
 */
function pruneOld(root, spec, keep = 2, fsApi = nodeFs, protect = []) {
  const base = engineBase(root, spec);
  const ordered = llama.orderedFolders(base, fsApi);
  const active = detectEngine(root, spec, fsApi);
  const activeName = active.installed
    ? nodePath.relative(base, active.path).split(nodePath.sep)[0]
    : null;
  const safe = new Set([activeName, ...protect].filter(Boolean));
  const gone = ordered
    .slice(keep)
    .map((f) => f.name)
    .filter((name) => !safe.has(name));
  for (const name of gone) rmrf(fsApi, nodePath.join(base, name));
  return gone;
}

/** A runtime zip of a release-zip engine: carries no build tag, so the same file serves every build of its version. */
const RUNTIME_ZIP = /^cudart-/i;

/**
 * The runtime zips kept under the installers folder that no installed build names any more (by its marker's `files`)
 * are removed. Returns the names removed. Never throws.
 */
function pruneRuntimeZips(root, spec, fsApi = nodeFs) {
  const gone = [];
  try {
    const dir = installersDir(root, spec);
    if (!fsApi.existsSync(dir)) return gone;
    const named = new Set();
    for (const { marker } of llama.orderedFolders(engineBase(root, spec), fsApi))
      for (const file of Array.isArray(marker?.files) ? marker.files : [])
        if (file?.name) named.add(safeName(nodePath.basename(String(file.name))).toLowerCase());
    for (const name of fsApi.readdirSync(dir)) {
      if (!RUNTIME_ZIP.test(name) || !/\.zip$/i.test(name) || named.has(name.toLowerCase()))
        continue;
      rmrf(fsApi, nodePath.join(dir, name));
      gone.push(name);
    }
  } catch {
    /* a zip that stays only costs disk; the next install prunes it */
  }
  return gone;
}

/**
 * The DLLs a cudart zip of llama.cpp unpacks (`cudart64_13.dll`, `cublas64_13.dll`, `cublasLt64_13.dll`): read only for a
 * build folder installed before its marker recorded the runtime zip's own files (`runtime[].files`).
 */
const RUNTIME_DLLS = [/^cudart64_\d+\.dll$/i, /^cublas64_\d+\.dll$/i, /^cublaslt64_\d+\.dll$/i];

/** The SHA-256 of a file, read in 8 MB pieces (a cuBLAS DLL is over 500 MB); a test fs without `openSync` is read whole. */
function sha256Chunked(fsApi, file) {
  if (typeof fsApi.openSync !== "function" || typeof fsApi.readSync !== "function")
    return sha256Of(fsApi, file);
  const hash = nodeCrypto.createHash("sha256");
  const fd = fsApi.openSync(file, "r");
  try {
    const buf = Buffer.alloc(8 * 1024 * 1024);
    for (;;) {
      const n = fsApi.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fsApi.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * The SHA-256 of a file, remembered for this process by path, size and modification time: the plan and the install of one
 * run read the same 700 MB of cudart and cuBLAS DLLs (or the 426 MB cudart zip) once, not twice. A file that changed has
 * another size or time and is read again.
 */
const hashMemo = new Map();
function sha256Remembered(fsApi, file) {
  let key = "";
  try {
    const st = fsApi.statSync(file);
    key = `${file}|${Number(st.size)}|${Number(st.mtimeMs)}`;
  } catch {
    key = "";
  }
  if (key && hashMemo.has(key)) return hashMemo.get(key);
  const sum = sha256Chunked(fsApi, file);
  if (key) hashMemo.set(key, sum);
  return sum;
}

/** The files under `dir` (to `depth` folders down), as paths relative to it; the engine marker is never one of them. */
function listFiles(fsApi, dir, depth = 2, prefix = "") {
  const out = [];
  let entries = [];
  try {
    entries = fsApi.readdirSync(nodePath.join(dir, prefix), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? nodePath.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (depth > 0) out.push(...listFiles(fsApi, dir, depth - 1, rel));
    } else if (entry.name !== MARKER) out.push(rel);
  }
  return out;
}

/** The files of `rel` paths under `dir` with their SHA-256 and size, for the marker's `runtime[].files`. */
function describeFiles(fsApi, dir, rels) {
  return rels.map((rel) => {
    const file = nodePath.join(dir, rel);
    return {
      name: rel.split(nodePath.sep).join("/"),
      sha256: sha256Remembered(fsApi, file),
      bytes: Number(fsApi.statSync(file).size) || 0,
    };
  });
}

/**
 * Is the runtime zip kept at `file` the very zip `zip` names (its listed SHA-256)? A kept zip of another SHA-256 is stale:
 * llama.cpp rebuilds its cudart zip in every release, so it never blocks the reuse of an installed build's files.
 */
function keptZipFits(fsApi, file, zip) {
  try {
    const want = String(zip?.sha256 || "").toLowerCase();
    return HEX64.test(want) && fsApi.existsSync(file) && sha256Remembered(fsApi, file) === want;
  } catch {
    return false;
  }
}

/**
 * Does the marker's `runtime[]` record what runtime zip `name` unpacked: at least one file, each with a safe relative name
 * and its SHA-256? Then the build folder is the reuse path for that zip (`runtimeFromFolder`) and the zip can go.
 */
function runtimeRecorded(runtime, name) {
  const want = nodePath.basename(String(name || "")).toLowerCase();
  return (Array.isArray(runtime) ? runtime : []).some(
    (r) =>
      nodePath.basename(String(r?.name || "")).toLowerCase() === want &&
      Array.isArray(r?.files) &&
      r.files.length > 0 &&
      r.files.every(
        (f) =>
          f?.name &&
          !/(^|[\\/])\.\.([\\/]|$)/.test(String(f.name)) &&
          HEX64.test(String(f?.sha256 || "").toLowerCase()),
      ),
  );
}

/**
 * The installed build folder that already holds the files of runtime zip `zip`, or null. llama.cpp rebuilds its cudart zip
 * in every release (7-Zip stores the file times, so its SHA-256 differs each time), but the asset NAME carries the CUDA
 * version (`cudart-llama-bin-win-cuda-13.5-x64.zip`) and the DLLs inside are the same NVIDIA files. So a healthy folder
 * matches by that name alone when:
 *   - its marker recorded what that zip unpacked (`runtime[]`: each file with its SHA-256) and every one of those files is
 *     still there with that SHA-256 (proof nobody changed them since that build was installed and started); or
 *   - its marker predates that record but names a zip of that name (`files[]`), and the three cudart DLLs are beside the
 *     server (`cudart64_*`, `cublas64_*`, `cublasLt64_*`): they are the files that build runs on today.
 * The new build's own health check (llama-server starts) then proves the set, and a failure downloads the zip
 * (`installEngine`). Returns `{ folder, dir, files: [{ name, sha256, bytes }], recorded }`; never throws. A kept cudart ZIP
 * under the installers folder is reused only by its own SHA-256 (`keptZipFits`); a stale one does not block this path.
 */
function runtimeFromFolder(root, spec, zip, { fs: fsApi = nodeFs } = {}) {
  try {
    const name = nodePath.basename(String(zip?.name || "")).toLowerCase();
    if (!root || !RUNTIME_ZIP.test(name)) return null;
    const sameName = (f) => nodePath.basename(String(f?.name || "")).toLowerCase() === name;
    for (const { name: folder, dir, marker, trusted } of llama.orderedFolders(
      engineBase(root, spec),
      fsApi,
    )) {
      if (!trusted) continue;
      const record = (Array.isArray(marker?.runtime) ? marker.runtime : []).find(
        (r) => sameName(r) && Array.isArray(r?.files) && r.files.length > 0,
      );
      if (record) {
        const files = record.files.map((f) => ({
          name: String(f?.name || ""),
          sha256: String(f?.sha256 || "").toLowerCase(),
          bytes: Number(f?.bytes) || 0,
        }));
        const intact = files.every((f) => {
          if (!f.name || !HEX64.test(f.sha256) || /(^|[\\/])\.\.([\\/]|$)/.test(f.name))
            return false;
          const file = nodePath.join(dir, ...f.name.split("/"));
          if (!fsApi.existsSync(file)) return false;
          return sha256Remembered(fsApi, file) === f.sha256;
        });
        if (intact) return { folder, dir, files, recorded: true };
        continue;
      }
      if (!(Array.isArray(marker?.files) ? marker.files : []).some(sameName)) continue;
      // An older marker: the cudart DLLs beside the server, all three of them.
      const top = listFiles(fsApi, dir, 0);
      const hits = RUNTIME_DLLS.map((re) => top.find((rel) => re.test(rel)));
      if (hits.some((hit) => !hit)) continue;
      return { folder, dir, files: describeFiles(fsApi, dir, hits), recorded: false };
    }
  } catch {
    /* a folder that cannot be read is downloaded as before */
  }
  return null;
}

/**
 * The release `pin` holds for exactly `tag` (the release the caller decided on and named): the pin itself when it is that
 * tag, else that release from its `older` list (with the releases below it as its own `older`), else null.
 */
function pinForTag(pin, tag) {
  const want = String(tag || "").replace(/^b/i, "");
  if (!pin || !want) return pin || null;
  if (String(pin.tag || "").replace(/^b/i, "") === want) return pin;
  const older = Array.isArray(pin.older) ? pin.older : [];
  const at = older.findIndex((o) => String(o?.tag || "").replace(/^b/i, "") === want);
  if (at < 0) return null;
  const hit = older[at];
  const rest = older.slice(at + 1);
  return {
    kind: pin.kind || "pinned",
    version: String(hit.version || want),
    tag: hit.tag,
    assets: hit.assets,
    ...(rest.length ? { older: rest } : {}),
  };
}

/**
 * What installing `backend` from `pin` downloads, before anything is fetched: `{ tag, zips: [{ name, bytes, kept }],
 * bytes, keptBytes }`, where `kept` is a runtime zip (cudart) the install will not download, so it counts 0 bytes, in
 * exactly the cases the install reuses it: a zip under the installers folder by that name AND that SHA-256, or, else
 * (no zip of that name there, or a stale one of another SHA-256), the files of an installed healthy build that came from
 * a cudart zip of the same name, each still matching the SHA-256 its marker recorded (`from` names it,
 * `runtimeFromFolder`). With neither, the zip is downloaded and counts its bytes. Null when the release has no such build for this PC. Pure apart from reading
 * (and hashing) the installers and engine folders.
 */
async function llamaDownloadPlan(
  root,
  pin,
  { facts, backend = "cpu", computeCap, fs: fsApi = nodeFs } = {},
) {
  try {
    if (!pin?.assets?.length) return null;
    const base = ENGINES["llama.cpp"];
    const entry = llama
      .backendChain(facts, { computeCap })
      .chain.find((e) => e.backend === (backend || "cpu"));
    if (!entry) return null;
    const spec = { ...base, sources: [], pinned: pin };
    const { release, planned } = await releaseForStep(spec, entry, releaseForInstall(spec, null));
    if (!planned?.ok) return null;
    const dir = root ? installersDir(root, base) : "";
    const zips = planned.zips.map((z) => {
      const name = nodePath.basename(String(z.name));
      const runtimeZip = Boolean(dir) && RUNTIME_ZIP.test(name);
      const kept = runtimeZip ? nodePath.join(dir, safeName(name)) : "";
      // A kept zip is reused only by its own SHA-256 (the install checks the same).
      const zipFits = Boolean(kept) && keptZipFits(fsApi, kept, z);
      // Else (no zip of that name here, or a stale one) the installed build that came from a cudart zip of that name
      // holds its files.
      const folder =
        runtimeZip && !zipFits ? runtimeFromFolder(root, base, z, { fs: fsApi }) : null;
      return {
        name,
        bytes: Number(z.bytes) || 0,
        kept: zipFits || Boolean(folder),
        ...(folder ? { from: folder.folder } : {}),
      };
    });
    return {
      tag: release.tag || release.version,
      backend: entry.backend,
      zips,
      bytes: zips.filter((z) => !z.kept).reduce((n, z) => n + z.bytes, 0),
      keptBytes: zips.filter((z) => z.kept).reduce((n, z) => n + z.bytes, 0),
    };
  } catch {
    return null;
  }
}

const NUMERIC_VERSION = /^\d[\d.]*$/;

/**
 * The installed copy when it already is the release asked for (or newer) and still starts: nothing is downloaded.
 * Only the first chain step counts (a CUDA build is not "current" for a CPU request), a marker flagged unhealthy
 * never does, and non-numeric versions must match exactly. Returns the install result, or null to install.
 */
/** The build number llama-server prints (`version: 9001 (abcdef0)`), or 0 when the output names none. */
function parseBuildNumber(text) {
  const m = /^version:\s*(\d+)\s*\(/im.exec(String(text || ""));
  return m ? Number(m[1]) : 0;
}

/**
 * A GPU build's zips can arrive after its release does: when the newest release has no zip (or CUDA pair) of this step's
 * GPU build for this PC, the newest of the next releases that has one is used, so CUDA, Vulkan and the optional GPU
 * builds do not step down to the CPU build only because upstream has not uploaded them yet. The CPU step, a step with no
 * older release, or a step whose newest release plans, keeps the newest release.
 */
async function releaseForStep(spec, entry, release, deps = {}) {
  const planFor = (rel) => spec.plan(entry, rel.assets || [], { fetchText: deps.fetchText });
  const newest = await planFor(release);
  const older = Array.isArray(release.older) ? release.older.slice(0, WALK_BACK_LIMIT) : [];
  if (newest.ok || entry.backend === "cpu" || !older.length) return { release, planned: newest };
  for (const alt of older) {
    const { older: _ignored, ...rest } = release;
    const rel = { ...rest, version: String(alt.version), tag: alt.tag, assets: alt.assets };
    const planned = await planFor(rel);
    if (planned.ok) return { release: rel, planned };
  }
  return {
    release,
    planned: {
      ...newest,
      reason: `${newest.reason}; none of the ${older.length} releases before ${release.tag || release.version} has one either`,
    },
  };
}

async function reusable(root, spec, release, first, deps, fsApi) {
  const found = detectEngine(root, spec, fsApi);
  if (!found.installed || found.backend !== first.backend || found.healthy === false) return null;
  // The same tag can hold another build for this PC now (a driver that fits CUDA 13 where the folder is the CUDA 12
  // zip): the variant the plan picks today is compared with the one the marker recorded. Not named by the plan = kept.
  if (found.variant && typeof spec.plan === "function") {
    try {
      const planned = await spec.plan(first, release.assets || [], { fetchText: deps.fetchText });
      if (planned?.ok && planned.variant && planned.variant !== found.variant) return null;
    } catch {
      /* a plan that cannot be made keeps the build that starts */
    }
  }
  const have = String(found.version || "");
  const want = String(release.version || "");
  const current =
    NUMERIC_VERSION.test(have) && NUMERIC_VERSION.test(want)
      ? vendor.compareVersions(have, want) >= 0
      : have === want;
  if (!current || typeof deps.health !== "function") return null;
  const health = await deps.health(found.path, spec.healthArgs);
  if (!health?.ok) return null;
  // llama-server says which build it is: a binary swapped by hand, or a marker that names another tag, is not trusted.
  if (spec.id === "llama.cpp") {
    const said = parseBuildNumber(health.output);
    if (said && NUMERIC_VERSION.test(have) && said !== Number(have.split(".")[0])) return null;
  }
  return {
    ok: true,
    id: spec.id,
    reused: true,
    tag: found.tag,
    version: have,
    backend: found.backend,
    variant: found.variant,
    fellBack: [],
    bin: found.path,
    attempts: [{ backend: found.backend, ok: true, stage: "reused" }],
  };
}

/**
 * Install the best build of a release-zip engine, falling back one step at a time. Never throws. The old install is
 * only ever replaced by a copy that started.
 *
 * @param input { release: { version, tag, assets, source }, facts, computeCap }
 * @param deps  { download(url, dest, {sha256, source}), extract(zip, dest) -> {ok, error}, health(bin, args) -> {ok, reason},
 *               fetchText(url), diskFree(dir) -> bytes|null, run(kind, fn), emit(line), now(), fs }
 */
async function installEngine(root, spec, input, deps = {}) {
  const fsApi = deps.fs || nodeFs;
  const run = deps.run || passthrough;
  const say = deps.emit || (() => {});
  const now = deps.now || Date.now;
  const release = input?.release;
  if (!root) return { ok: false, error: "no FRIDAY folder is selected", attempts: [] };
  const local = input?.local || null;
  if (!local && !release?.assets?.length) {
    return { ok: false, error: release?.error || "the release lists no files", attempts: [] };
  }
  const base = engineBase(root, spec);
  const { chain, skipped } = spec.chain(input.facts, input);
  const firstStep =
    chain.length && !local ? await releaseForStep(spec, chain[0], release, deps) : null;
  if (input.reuse !== false && chain.length) {
    const kept = await reusable(root, spec, firstStep?.release || release, chain[0], deps, fsApi);
    if (kept) return kept;
  }
  const attempts = skipped.map((s) => ({
    backend: s.backend,
    ok: false,
    stage: "skipped",
    reason: s.reason,
  }));

  for (const entry of chain) {
    const step = local ? null : await releaseForStep(spec, entry, release, deps);
    const rel = step?.release || release;
    const planned = local
      ? { ok: true, zips: [], variant: local.variant || "friday-native", files: local.files }
      : step.planned;
    if (!planned.ok) {
      attempts.push({ backend: entry.backend, ok: false, stage: "plan", reason: planned.reason });
      continue;
    }
    // The vendor's digest and the catalogue's pin must agree for the same file; a disagreement is refused.
    const pinned = spec.pinned?.assets || [];
    const clash = planned.zips
      .map((z) => {
        const pin = pinned.find((p) => p.name === z.name);
        return pin
          ? vendor.agreeOnDigest(
              { version: spec.pinned.version, sha256: pin.sha256 },
              { version: rel.version, sha256: z.sha256 },
            )
          : { ok: true };
      })
      .find((r) => !r.ok);
    if (clash) {
      attempts.push({ backend: entry.backend, ok: false, stage: "digest", reason: clash.error });
      continue;
    }
    const need = planned.zips.reduce((sum, z) => sum + (z.bytes || 0), 0) * UNPACK_FACTOR;
    const free = typeof deps.diskFree === "function" ? deps.diskFree(root) : null;
    if (need > 0 && free !== null && free < need * DISK_FACTOR) {
      attempts.push({
        backend: entry.backend,
        ok: false,
        stage: "disk",
        reason: `needs about ${(need / GIB).toFixed(1)} GB free, ${(free / GIB).toFixed(1)} GB is`,
      });
      continue;
    }

    const final = `${safeName(rel.tag || rel.version)}-${safeName(planned.variant)}`;
    if (rel !== release)
      say(
        `the newest release ${release.tag || release.version} has no ${entry.backend} build for this PC; using ${rel.tag}, the newest release that has one`,
      );
    const staging = nodePath.join(base, `${final}.staging`);
    const target = nodePath.join(base, final);
    // A runtime zip (cudart) with no fitting zip of that name under the installers folder (none, or a stale one of another
    // SHA-256 kept by an older install) is not downloaded again when an installed healthy build holds the files a cudart zip of the same name (the same CUDA version) unpacked, each still
    // matching the SHA-256 its marker recorded: they are copied into the new build (`runtimeFromFolder`). llama.cpp
    // rebuilds that zip in every release, so its SHA-256 differs; the new build's own health check proves the copied set,
    // and when it fails the zip is downloaded and this step installed again. A kept zip is reused only by its SHA-256.
    let runtime = [];
    let reuseRuntime = !local;
    let built = false;
    for (;;) {
      const fromFolder = new Map();
      if (reuseRuntime)
        for (const zip of planned.zips) {
          const zipName = nodePath.basename(String(zip.name));
          if (!RUNTIME_ZIP.test(zipName)) continue;
          if (keptZipFits(fsApi, nodePath.join(installersDir(root, spec), safeName(zipName)), zip))
            continue;
          const found = runtimeFromFolder(root, spec, zip, { fs: fsApi });
          if (found) fromFolder.set(zip.name, found);
        }
      // The sizes are named before anything is downloaded (a CUDA build is a pair of zips of 600 to 750 MB).
      const fetchList = planned.zips.filter((z) => !fromFolder.has(z.name));
      const bytesOf = fetchList.reduce((sum, z) => sum + (z.bytes || 0), 0);
      // A size the source did not list (a web-page or stored answer carries 0) is left out, never shown as "0 MB".
      if (planned.zips.length && !local)
        say(
          `${entry.backend} build ${planned.variant}: ${planned.zips
            .map((z) =>
              fromFolder.has(z.name)
                ? `${z.name}${sizeSuffix(z.bytes)} (already here in ${fromFolder.get(z.name).folder})`
                : `${z.name}${sizeSuffix(z.bytes)}`,
            )
            .join(" + ")}${
            fetchList.length > 1 && fetchList.every((z) => Number(z.bytes) > 0)
              ? ` =${sizeSuffix(bytesOf)}`
              : fromFolder.size && fetchList.length && fetchList.every((z) => Number(z.bytes) > 0)
                ? `; to download${sizeSuffix(bytesOf)}`
                : ""
          }`,
        );
      deps.stepStart?.(entry, {
        ...planned,
        zips: planned.zips.map((z) => (fromFolder.has(z.name) ? { ...z, reused: true } : z)),
      });
      // What each runtime zip unpacked (its files with their SHA-256), kept in the marker so the next build can reuse them.
      runtime = [];
      try {
        rmrf(fsApi, staging);
        fsApi.mkdirSync(staging, { recursive: true });
        if (local) {
          say(`copying the local build from ${local.dir}`);
          await run("install", () => copyFlat(fsApi, local.dir, staging, local.files));
        }
        for (const zip of planned.zips) {
          const reuse = fromFolder.get(zip.name);
          if (reuse) {
            await run("install", () => {
              for (const f of reuse.files) {
                const parts = f.name.split("/");
                const dest = nodePath.join(staging, ...parts);
                fsApi.mkdirSync(nodePath.dirname(dest), { recursive: true });
                fsApi.copyFileSync(nodePath.join(reuse.dir, ...parts), dest);
              }
            });
            say(
              `reused ${zip.name}: ${reuse.files.length} files copied from ${reuse.folder} (installed from a zip of the same name${reuse.recorded ? ", each file matches the SHA-256 recorded at its install" : ""}), nothing downloaded; the start check proves them`,
            );
            runtime.push({ name: zip.name, sha256: zip.sha256, files: reuse.files });
            continue;
          }
          const file = nodePath.join(
            installersDir(root, spec),
            safeName(nodePath.basename(zip.name)),
          );
          say(`downloading ${zip.name}`);
          const began = now();
          const got = await run("download", () =>
            vendor.downloadVerified(
              [{ url: zip.url, sha256: zip.sha256, source: release.source || "official" }],
              { download: deps.download, dest: file, fs: fsApi, verify: deps.verify },
            ),
          );
          if (!got.ok) throw new StageError("download", got.error);
          // The size of the file on disk (the zip may have been fetched earlier and only moved in).
          let size = Number(zip.bytes) || 0;
          try {
            size = Number(fsApi.statSync(file).size) || size;
          } catch {
            /* the listed size stays */
          }
          say(
            `downloaded ${zip.name}${sizeSuffix(size)} in ${Math.max(1, Math.round((now() - began) / 1000))}s, SHA-256 ${zip.sha256.slice(0, 12)} verified`,
          );
          say(`unpacking ${zip.name}`);
          const isRuntime = RUNTIME_ZIP.test(nodePath.basename(String(zip.name)));
          const before = isRuntime ? new Set(listFiles(fsApi, staging, spec.depth)) : null;
          const out = await run("install", () => deps.extract(file, staging));
          if (!out?.ok)
            throw new StageError("unpack", out?.error || "the zip could not be unpacked");
          if (isRuntime) {
            const added = listFiles(fsApi, staging, spec.depth).filter((rel) => !before.has(rel));
            if (added.length)
              runtime.push({
                name: zip.name,
                sha256: zip.sha256,
                files: describeFiles(fsApi, staging, added),
              });
          }
        }
        const bin = llama.walk(staging, spec.depth, (name) =>
          spec.binNames.includes(name.toLowerCase()),
        );
        if (!bin) throw new StageError("unpack", `the zips hold no ${spec.binNames[0]}`);
        checkFiles(fsApi, staging, spec.depth, input.expectFiles || local?.files);
        say(`checking that ${nodePath.basename(bin)} starts`);
        const health = await deps.health(bin, spec.healthArgs);
        if (!health.ok) throw new StageError("health", health.reason || "it did not start");
      } catch (error) {
        rmrf(fsApi, staging);
        deps.stepEnd?.(entry, false);
        const stage = error instanceof StageError ? error.stage : "install";
        const reason = String(error?.message || error).slice(0, 240);
        // The copied cudart files did not make a build that starts: download the cudart zip and install this step again.
        if (fromFolder.size && stage !== "download") {
          say(
            `${entry.backend} build ${planned.variant} with the cudart files copied from ${[...fromFolder.values()][0].folder} failed (${reason}); downloading ${[...fromFolder.keys()].map((n) => nodePath.basename(String(n))).join(" + ")} and trying again`,
          );
          reuseRuntime = false;
          continue;
        }
        attempts.push({
          backend: entry.backend,
          variant: planned.variant,
          ok: false,
          stage,
          reason,
        });
        say(`${entry.backend} build failed (${reason}); trying the next step`);
        break;
      }
      built = true;
      break;
    }
    if (!built) continue;

    deps.stepEnd?.(entry, true);
    // The new copy started: swap it in next to the old one, with the previous folder kept for a rollback.
    const fellBack = attempts
      .filter((a) => !a.ok)
      .map((a) => ({ backend: a.backend, stage: a.stage, reason: a.reason }));
    const marker = {
      id: spec.id,
      tag: rel.tag || rel.version,
      version: String(rel.version),
      backend: entry.backend,
      variant: planned.variant,
      source: rel.source || null,
      origin: spec.origin || "official",
      pinnedRelease: Boolean(rel.usedPin),
      ...(rel !== release ? { newestTag: release.tag || release.version } : {}),
      installedAt: now(),
      files: planned.files || planned.zips.map((z) => ({ name: z.name, sha256: z.sha256 })),
      ...(runtime.length ? { runtime } : {}),
      fellBack,
    };
    const prev = `${target}.prev`;
    try {
      fsApi.writeFileSync(nodePath.join(staging, MARKER), JSON.stringify(marker, null, 2));
      rmrf(fsApi, prev);
      const hadOld = fsApi.existsSync(target);
      if (hadOld) fsApi.renameSync(target, prev);
      try {
        fsApi.renameSync(staging, target);
      } catch (error) {
        if (hadOld) fsApi.renameSync(prev, target);
        throw error;
      }
      rmrf(fsApi, prev);
    } catch (error) {
      rmrf(fsApi, staging);
      attempts.push({
        backend: entry.backend,
        ok: false,
        stage: "swap",
        reason: String(error?.message || error).slice(0, 240),
      });
      continue;
    }
    pruneOld(root, spec, 2, fsApi, [final]);
    // Setup asks for the zips to be dropped once the build started. The build zip carries its b-tag and is never asked
    // again. The runtime zip (`cudart-llama-bin-win-cuda-13.5-x64.zip`, 426 MB) goes too once the new marker's `runtime[]`
    // records every file it unpacked with its SHA-256: the build folder is then the reuse path by the cudart asset name
    // (`runtimeFromFolder`), and a kept zip would only turn stale at the next release (llama.cpp rebuilds it with another
    // SHA-256). A runtime zip with no such record stays (reused by its SHA-256) and is removed once no installed build
    // names it (a move from CUDA 12.4 to 13.5 frees the old one).
    if (deps.dropArchives) {
      for (const zip of planned.zips)
        if (
          !RUNTIME_ZIP.test(nodePath.basename(zip.name)) ||
          runtimeRecorded(marker.runtime, zip.name)
        )
          rmrf(
            fsApi,
            nodePath.join(installersDir(root, spec), safeName(nodePath.basename(zip.name))),
          );
      pruneRuntimeZips(root, spec, fsApi);
    }
    const found = detectEngine(root, spec, fsApi);
    // `fellBack` keeps every non-ok attempt. Only a step that was TRIED and failed before the winner is a step-down; a
    // backend skipped before the chain started (no driver, no GPU) is "not applicable", and only when it ranks above
    // the winner (a Vulkan skip says nothing once CUDA won).
    const rank = (backend) => {
      const at = llama.BACKENDS.indexOf(backend);
      return at < 0 ? llama.BACKENDS.length : at;
    };
    return {
      ok: true,
      id: spec.id,
      ...marker,
      steppedDown: fellBack.filter((f) => f.stage !== "skipped"),
      notApplicable: fellBack.filter(
        (f) => f.stage === "skipped" && rank(f.backend) < rank(entry.backend),
      ),
      bin: found.path || null,
      attempts: [...attempts, { backend: entry.backend, ok: true, stage: "installed" }],
    };
  }
  const why = attempts
    .filter((a) => !a.ok)
    .map((a) => `${a.backend}: ${a.reason}`)
    .join("; ");
  return {
    ok: false,
    error: `${spec.label} was not installed (${why || "no build fits"}); the previous install is untouched`,
    attempts,
  };
}

/**
 * Setup's llama.cpp: the build this PC's plan chose, from the PINNED release (every zip checked against the SHA-256
 * pinned in `config/local-runners.json` and `config/friday-core.json`), with the same step-down as the Install Manager
 * (CUDA with its cudart zip, then Vulkan, then the CPU zip; each step health-checked, a failed one removed).
 * `input.backend` is the first step the plan chose (the chain starts there, so what setup does is what the plan said);
 * `input.keepCurrent` drops the CPU step (a working CPU build is in use and stays the fallback);
 * `input.only` keeps that one backend alone (an update of the build already in use never steps down, and tries no optional build);
 * `input.optional` (true, or a list of backend names) also tries the optional builds of this PC after the base build started
 * (`backendChain().optional`: ROCm, SYCL, OpenVINO, Adreno OpenCL, Vulkan on ARM64), reported in `result.optional`;
 * `input.facts` and `input.computeCap` are the measured PC; `input.pin` is the release read by the caller (no second read); `input.tag` installs exactly that release of it. Never throws. `deps` as for `installEngine`, plus
 * `stepStart(entry, planned)` and `stepEnd(entry, ok)` for a board, and `dropArchives`.
 */
async function installPinnedLlama(root, input = {}, deps = {}) {
  const base = ENGINES["llama.cpp"];
  const read = input.pin || (await resolvedLlamaPin({ root, ...deps })) || llamaFullPin();
  // `input.tag` is the release the caller decided on and named: exactly that one is installed, even when the release list
  // read here (about ten llama.cpp builds a day) already starts with a newer one.
  const pin = input.tag && read ? pinForTag(read, input.tag) : read;
  if (!pin)
    return {
      ok: false,
      error: read
        ? `llama.cpp ${input.tag} is not in the release list read now (newest ${read.tag})`
        : "no llama.cpp release could be resolved",
      attempts: [],
    };
  const built = llama.backendChain(input.facts, { computeCap: input.computeCap });
  let chain = built.chain;
  if (input.backend) {
    const at = chain.findIndex((e) => e.backend === input.backend);
    chain = at >= 0 ? chain.slice(at) : chain.filter((e) => e.backend === "cpu");
  }
  // A healthy build is already in use (the CPU one): the chain holds the better builds only, so a failed step leaves
  // that build untouched and never reinstalls the one it already has.
  if (input.keepCurrent) chain = chain.filter((e) => e.backend !== "cpu");
  if (input.only) chain = chain.filter((e) => e.backend === input.only);
  const spec = {
    ...base,
    sources: [],
    pinned: pin,
    chain: () => ({ chain, skipped: built.skipped }),
  };
  const release = releaseForInstall(spec, null);
  const first = await installEngine(
    root,
    spec,
    {
      release,
      facts: input.facts,
      computeCap: input.computeCap,
      ...(input.reuse === undefined ? {} : { reuse: input.reuse }),
    },
    deps,
  );
  // The optional builds of this PC (ROCm on a listed AMD card, SYCL and OpenVINO on Intel, OpenCL and Vulkan on ARM64) come
  // only after the base build started, one at a time, each through the same SHA-256 check and `--version` health check.
  // A failed one is removed by `installEngine` and the base build stays in use; it never turns the result into a failure.
  const wanted = optionalWanted(input.optional, built.optional);
  if (!first.ok || !wanted.length || input.only) return first;
  const optional = [];
  for (const entry of wanted) {
    const done = await installEngine(
      root,
      { ...spec, chain: () => ({ chain: [entry], skipped: [] }) },
      {
        release,
        facts: input.facts,
        computeCap: input.computeCap,
        ...(input.reuse === undefined ? {} : { reuse: input.reuse }),
      },
      deps,
    );
    optional.push({
      backend: entry.backend,
      ok: done.ok === true,
      ...(done.ok ? { variant: done.variant } : { reason: String(done.error || "").slice(0, 240) }),
    });
  }
  return { ...first, optional };
}

/** The optional steps to try: `input.optional` true for all of them, or a list of backend names; none by default. */
function optionalWanted(ask, steps) {
  const list = Array.isArray(steps) ? steps : [];
  if (ask === true) return list;
  if (Array.isArray(ask)) return list.filter((e) => ask.includes(e.backend));
  return [];
}

/**
 * Install FRIDAY's own llama.cpp build. Sources in order: the owner's release asset (only when `config/friday-runtime-llm.json`
 * holds its SHA-256; a null one is never installed), then a local build folder (default `llama.ownLocalDir(root)`,
 * every file checked against the record's hashes), then the official engine, which needs nothing from here.
 * The own build and the official engine must be the same tag: a different one is installed when asked but flagged
 * `outdated` ("own build outdated"), and the official engine keeps running.
 *
 * @param input { record?, repo?, pin?, localDir?, officialTag?, facts, reuse }
 * @returns { ok, source, tag, bin, outdated, officialTag, attempts } or { ok:false, fellBack:"official", error, attempts }
 */
async function installOwnEngine(root, input = {}, deps = {}) {
  const spec = ENGINES[OWN_ID];
  const fsApi = deps.fs || nodeFs;
  const record = input.record !== undefined ? input.record : readOwnRecord();
  const officialTag =
    input.officialTag !== undefined
      ? input.officialTag
      : detectEngine(root, ENGINES["llama.cpp"], fsApi).tag || null;
  const attempts = [];
  const finish = (result) => ({
    ...result,
    officialTag,
    outdated: Boolean(result.tag && officialTag && String(result.tag) !== String(officialTag)),
    attempts,
  });
  const files = (Array.isArray(record?.files) ? record.files : []).filter(
    (f) => f?.name && HEX64.test(f.sha256 || ""),
  );

  const pin = input.pin !== undefined ? input.pin : ownPin(record, input.repo ?? ownRepository());
  if (!pin) {
    attempts.push({
      source: "release",
      ok: false,
      reason: HEX64.test(record?.sha256 || "")
        ? "no release repository is known"
        : "no release asset is published yet (its SHA-256 is null)",
    });
  } else {
    const done = await installEngine(
      root,
      spec,
      {
        ...input,
        release: { ...pin, source: "friday-release", usedPin: false, ok: true },
        expectFiles: files,
      },
      deps,
    );
    attempts.push({ source: "release", ok: done.ok, ...(done.ok ? {} : { reason: done.error }) });
    if (done.ok)
      return finish({
        ok: true,
        source: "release",
        tag: done.tag,
        bin: done.bin,
        reused: Boolean(done.reused),
      });
  }

  const localDir = input.localDir || llama.ownLocalDir(root);
  const exe = files.find((f) => f.name.toLowerCase() === llama.OWN_NAME.toLowerCase());
  if (!fsApi.existsSync(localDir)) {
    attempts.push({ source: "local", ok: false, reason: `no local build in ${localDir}` });
  } else if (!record?.tag || !exe) {
    attempts.push({
      source: "local",
      ok: false,
      reason: "the local build has no record with a tag and file hashes",
    });
  } else {
    const tag = String(record.tag);
    const done = await installEngine(
      root,
      spec,
      {
        ...input,
        release: {
          version: tag.replace(/^b/, ""),
          tag,
          assets: [],
          source: "local-build",
          usedPin: false,
          ok: true,
        },
        local: { dir: localDir, files, variant: record.variant || "friday-native" },
      },
      deps,
    );
    attempts.push({ source: "local", ok: done.ok, ...(done.ok ? {} : { reason: done.error }) });
    if (done.ok)
      return finish({
        ok: true,
        source: "local",
        tag: done.tag,
        bin: done.bin,
        reused: Boolean(done.reused),
      });
  }

  attempts.push({ source: "official", ok: true, reason: "the official engine stays in use" });
  return finish({
    ok: false,
    fellBack: "official",
    error: `FRIDAY Runtime LLM was not installed (${attempts
      .filter((a) => !a.ok)
      .map((a) => `${a.source}: ${a.reason}`)
      .join("; ")}); the official llama.cpp stays in use`,
  });
}

/** Two failed health checks in a row demote an engine folder (marker `healthy:false`, which `orderedFolders` reads). */
const HEALTH_FAIL_LIMIT = 2;

/**
 * Record one health check of an engine folder in its marker: `healthFails` counts failures in a row, the second sets
 * `healthy:false`, a pass resets the count. A folder with no marker is never written; an old marker is only touched
 * by a failure or by a reset. Returns `{ demoted, fails }`.
 */
function noteHealth(entry, ok, deps = {}) {
  const fsApi = deps.fs || nodeFs;
  const marker = entry?.dir ? llama.readFolderMarker(entry.dir, fsApi) : null;
  if (!marker) return { demoted: false, fails: 0 };
  const before = Number(marker.healthFails) || 0;
  if (ok && before === 0) return { demoted: false, fails: 0 };
  const fails = ok ? 0 : before + 1;
  const next = { ...marker, healthFails: fails };
  if (!ok && fails >= HEALTH_FAIL_LIMIT) next.healthy = false;
  const file = nodePath.join(entry.dir, MARKER);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fsApi.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fsApi.renameSync(tmp, file);
  } catch {
    rmrf(fsApi, tmp);
    return { demoted: false, fails: before, error: "the marker could not be written" };
  }
  return { demoted: next.healthy === false, fails };
}

/**
 * Take an engine folder out of use without deleting it: its marker is rewritten, atomically (a temporary file, then a
 * rename), with `active:false` and `healthy:false`, so `orderedFolders` puts every trusted folder before it at once. A
 * running binary in the folder does not block this (only its marker is written), which a delete would hit on Windows. A
 * folder with no marker gets a minimal one. Returns `{ ok }`, or `{ ok:false, error }` when the marker could not be
 * written; never throws.
 */
function demoteFolder(dir, deps = {}) {
  const fsApi = deps.fs || nodeFs;
  if (!dir) return { ok: false, error: "no folder was named" };
  const marker = llama.readFolderMarker(dir, fsApi) || {};
  const next = { ...marker, active: false, healthy: false, demotedAt: (deps.now || Date.now)() };
  const file = nodePath.join(dir, MARKER);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fsApi.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fsApi.renameSync(tmp, file);
  } catch (error) {
    rmrf(fsApi, tmp);
    return {
      ok: false,
      error: `the marker could not be written (${error?.code || error?.message || error})`,
    };
  }
  return { ok: true };
}

/** Remove every copy of an engine under its own folder. Returns whether anything was removed. */
function uninstallEngine(root, spec, fsApi = nodeFs) {
  if (!root) return false;
  const base = engineBase(root, spec);
  const rel = nodePath.relative(nodePath.join(root, "runtime", "engines"), base);
  if (!rel || rel.startsWith("..") || nodePath.isAbsolute(rel)) return false;
  const existed = fsApi.existsSync(base);
  rmrf(fsApi, base);
  return existed;
}

/* ------------------------------------------------------------ pinned wheels */

/**
 * The wheels FRIDAY installs for the engines. Nothing about them is written down: PyPI is asked at run time for the
 * newest final, non-yanked Windows wheel and its SHA-256 (`pip --require-hashes --no-deps` takes the digests that
 * answer carries). The names here are the choice; versions, files, sizes and digests come from the source.
 */
const WHEEL_DISTS = Object.freeze([
  "nvidia-cublas-cu12",
  "nvidia-cudnn-cu12",
  "nvidia-cuda-runtime",
  "nvidia-cuda-nvrtc",
  "nvidia-nvjitlink",
  "nvidia-cufft",
  "nvidia-curand",
  "nvidia-cublas",
  "nvidia-cudnn-cu13",
  "nvidia-cuda-runtime-cu12",
  "nvidia-cuda-nvrtc-cu12",
  "nvidia-nvjitlink-cu12",
  "nvidia-cufft-cu12",
  "nvidia-curand-cu12",
  "onnxruntime",
  "onnxruntime-directml",
  "onnxruntime-gpu",
  "onnxruntime-gpu-cu12",
]);

/**
 * A wheel that PyPI does not carry under its own name: the CUDA 12 build of ONNX Runtime GPU (PyPI's newest `onnxruntime-gpu`
 * is the CUDA 13 build). The key is the record name (`wheel:onnxruntime-gpu-cu12`), `dist` the name pip installs, and
 * `indexes` the official PEP 691 JSON simple indexes of its feed, in order (config/download-hosts.json lists both hosts). No
 * version, file, size or digest is written here: the newest FINAL wheel is read from the index at run time (`pypi-index-json`).
 * The ONNX Runtime CUDA page lists the CUDA 12.x GPU packages (built with CUDA 12.8, needing CUDA 12.8 or newer and cuDNN 9.x).
 */
const WHEEL_FEEDS = Object.freeze({
  "onnxruntime-gpu-cu12": Object.freeze({
    dist: "onnxruntime-gpu",
    indexes: Object.freeze([
      "https://aiinfra.pkgs.visualstudio.com/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/",
      "https://pkgs.dev.azure.com/aiinfra/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/",
    ]),
  }),
});

/**
 * The record of a resolved wheel in the shape the pins had (`{ version, assets: [{ name, bytes, sha256 }] }`), read from
 * the resolver's stored answer (no network), or `{ version: null, assets: [] }` when none was resolved yet.
 */
function wheelRecord(dist, { root } = {}) {
  const none = { version: null, assets: [] };
  try {
    const rec = pinResolver.readResolved(`wheel:${dist}`, root === undefined ? {} : { root });
    if (!rec?.ok || !rec.version || !HEX64.test(rec.sha256 || ""))
      return closureRecord(dist, root) || none;
    return {
      version: rec.version,
      assets: [{ name: rec.assetName || "", bytes: Number(rec.size) || 0, sha256: rec.sha256 }],
    };
  } catch {
    return none;
  }
}

const PINNED_WHEELS = {};
for (const dist of WHEEL_DISTS)
  Object.defineProperty(PINNED_WHEELS, dist, {
    enumerable: true,
    // A feed wheel carries the name pip installs (`dist`), so a copy kept for a rollback is matched to its own digest.
    get: () =>
      WHEEL_FEEDS[dist]
        ? { ...wheelRecord(dist), dist: WHEEL_FEEDS[dist].dist }
        : wheelRecord(dist),
  });
Object.freeze(PINNED_WHEELS);
/** The pins by name, plus a dependency the closure read (`wheelClosure`) that no list names: its stored answer, or undefined. */
const PINNED_WHEELS_VIEW = new Proxy(PINNED_WHEELS, {
  get(target, key, receiver) {
    if (typeof key === "string" && !Object.hasOwn(target, key)) {
      const rec = wheelRecord(key);
      return rec.version ? rec : undefined;
    }
    return Reflect.get(target, key, receiver);
  },
});

/* ------------------------------------------------------------ the declared dependencies of a wheel set */

/**
 * A wheel set installed with `--no-deps` must carry, by itself, everything its wheels declare (`Requires-Dist`): a set that
 * leaves one out installs "fine" and then fails `pip check` ("nvidia-cublas-cu12 requires nvidia-cuda-nvrtc-cu12, which is
 * not installed"). The closure is read at run time from PyPI's own metadata (the `requires_dist` of each pinned version) and
 * every missing dependency is resolved to the newest final wheel that satisfies its specifier, with the SHA-256 PyPI
 * publishes. Nothing about the dependencies is written down in this file.
 */

const normDist = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/** The environment a requirement marker is judged in: Windows x64, CPython, the Python of `pyTag` (`cp314`). */
function markerEnv(pyTag) {
  const m = /^cp(\d)(\d+)$/.exec(String(pyTag || ""));
  const version = m ? `${m[1]}.${m[2]}` : "";
  return {
    sys_platform: "win32",
    platform_system: "Windows",
    os_name: "nt",
    platform_machine: "AMD64",
    implementation_name: "cpython",
    platform_python_implementation: "CPython",
    ...(version ? { python_version: version, python_full_version: `${version}.0` } : {}),
  };
}

/** Whether a PEP 508 environment marker holds in `env`. An unknown variable or syntax holds (a dependency is never dropped by a guess). */
function markerHolds(marker, env) {
  const text = String(marker || "").trim();
  if (!text) return true;
  const clause = (raw) => {
    const m =
      /^\(*\s*(["'][^"']*["']|[A-Za-z_.]+)\s*(===|==|!=|<=|>=|<|>|~=|not in|in)\s*(["'][^"']*["']|[A-Za-z_.]+)\s*\)*$/.exec(
        raw.trim(),
      );
    if (!m) return true;
    const quoted = (t) => /^["']/.test(t);
    const value = (t) => (quoted(t) ? t.slice(1, -1) : env[t]);
    const [, lt, op, rt] = m;
    if (lt === "extra" || rt === "extra") return false;
    const a = value(lt);
    const b = value(rt);
    if (a === undefined || b === undefined) return true;
    const version = /version/.test(lt) || /version/.test(rt);
    const cmp = version ? comparePep440(a, b) : a === b ? 0 : a < b ? -1 : 1;
    switch (op) {
      case "==":
      case "===":
        return cmp === 0;
      case "!=":
        return cmp !== 0;
      case "<":
        return cmp < 0;
      case "<=":
        return cmp <= 0;
      case ">":
        return cmp > 0;
      case ">=":
        return cmp >= 0;
      case "~=":
        return cmp >= 0;
      case "in":
        return String(b).includes(String(a));
      case "not in":
        return !String(b).includes(String(a));
      default:
        return true;
    }
  };
  return text.split(/\s+or\s+/i).some((alt) => alt.split(/\s+and\s+/i).every(clause));
}

/** One `Requires-Dist` line as `{ name, spec: [{ op, version }], marker }`, or null for a direct URL or an unreadable line. */
function parseRequirement(line) {
  const m =
    /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:\(([^)]*)\)|([<>=!~][^;]*))?\s*(?:;\s*(.*))?$/.exec(
      String(line || ""),
    );
  if (!m) return null;
  const spec = [];
  for (const part of String(m[2] ?? m[3] ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const one = /^(===|==|~=|!=|<=|>=|<|>)\s*([A-Za-z0-9.*+!_-]+)$/.exec(part);
    if (!one) return null;
    spec.push({ op: one[1], version: one[2] });
  }
  return { name: m[1], spec, marker: String(m[4] || "").trim() };
}

/** Whether `version` meets every clause of a parsed specifier (PEP 440). */
function meetsSpec(version, spec) {
  return (spec || []).every(({ op, version: want }) => {
    if ((op === "==" || op === "!=") && want.endsWith(".*")) {
      const prefix = want.slice(0, -2);
      const hit =
        String(version) === prefix ||
        String(version).startsWith(`${prefix}.`) ||
        comparePep440(version, prefix) === 0;
      return op === "==" ? hit : !hit;
    }
    const c = comparePep440(version, want);
    switch (op) {
      case "==":
      case "===":
        return c === 0;
      case "!=":
        return c !== 0;
      case ">=":
        return c >= 0;
      case "<=":
        return c <= 0;
      case ">":
        return c > 0;
      case "<":
        return c < 0;
      case "~=": {
        // Compatible release: at least `want`, and the same leading parts (~=1.4.2 is >=1.4.2 and 1.4.*).
        const release = want.split(".");
        const lead = release.length > 1 ? release.slice(0, -1) : release;
        return (
          c >= 0 && String(version).split(".").slice(0, lead.length).join(".") === lead.join(".")
        );
      }
      default:
        return true;
    }
  });
}

const PYPI_PROJECT_URL = (name) => `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;
const PYPI_VERSION_URL = (name, version) =>
  `https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`;

/** The production reader of a PyPI JSON page: the allowed-hosts check and the size cap of the resolver's own reader. */
async function defaultFetchJson(url) {
  const got = await vendor.httpGet(url, {});
  return JSON.parse(got.text);
}

/**
 * The newest final, non-yanked wheel of `name` that meets `spec` and fits Windows x64 (and `python`), with the SHA-256 PyPI
 * publishes. A CUDA library named `-cuNN` must be of that major series (nvidia-cuda-nvrtc-cu12 never answers with a 13).
 * Returns `{ version, file }` or `{ error }`. Pure over the page.
 */
function pickWheelMeeting(json, name, spec, { python } = {}) {
  const releases = json?.releases && typeof json.releases === "object" ? { ...json.releases } : {};
  const info = String(json?.info?.version || "");
  if (info && !releases[info] && Array.isArray(json.urls)) releases[info] = json.urls;
  const series = /-cu(\d+)$/.exec(normDist(name))?.[1] || "";
  const versions = Object.keys(releases)
    .filter((v) => !isPrereleaseVersion(v) && meetsSpec(v, spec))
    .filter((v) => !series || String(v).split(".")[0] === series)
    .sort((a, b) => comparePep440(b, a));
  for (const version of versions) {
    const fit = (Array.isArray(releases[version]) ? releases[version] : [])
      .filter((f) => f && f.yanked !== true && HEX64.test(String(f.digests?.sha256 || "")))
      .map((f) => ({ f, rank: vendor.wheelFits(f.filename, { platform: "win_amd64", python }) }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank);
    if (fit.length) return { version, file: fit[0].f };
  }
  return {
    error: `no final Windows wheel of ${name} meets ${spec.map((c) => `${c.op}${c.version}`).join(",") || "any version"}${series ? ` in the CUDA ${series} series` : ""}`,
  };
}

/**
 * Closes a wheel set under its own declared dependencies. `seeds` are the pinned wheels `[{ dist, version }]`;
 * `installed` maps a normalised name to the version already in the environment (a dependency it satisfies is left out).
 * Returns `{ ok, wheels: [{ dist, version, name, bytes, sha256, url, via }], problems: [string] }`: the wheels are the
 * dependencies to add (the seeds are not repeated). A dependency with no wheel that meets its specifier, or a pinned wheel
 * that breaks another one's specifier, is a problem (`ok` false): the set is never reported as closed on a guess.
 * `fetchJson(url)` reads one PyPI JSON page (injectable).
 */
async function wheelClosure(
  seeds,
  { fetchJson = defaultFetchJson, python, installed = {}, maxWheels = 40 } = {},
) {
  const env = markerEnv(python);
  const known = new Map();
  const queue = [];
  for (const seed of seeds) {
    known.set(normDist(seed.dist), String(seed.version));
    queue.push({ dist: seed.dist, version: String(seed.version) });
  }
  const added = [];
  const problems = [];
  const pages = new Map();
  const page = async (url) => {
    if (!pages.has(url)) pages.set(url, fetchJson(url));
    return pages.get(url);
  };
  for (let i = 0; i < queue.length; i += 1) {
    const parent = queue[i];
    let requires = [];
    try {
      const doc = await page(PYPI_VERSION_URL(parent.dist, parent.version));
      requires = Array.isArray(doc?.info?.requires_dist) ? doc.info.requires_dist : [];
    } catch (error) {
      problems.push(
        `${parent.dist} ${parent.version}: ${String(error?.message || error).slice(0, 160)}`,
      );
      continue;
    }
    for (const line of requires) {
      const req = parseRequirement(line);
      if (!req || !markerHolds(req.marker, env)) continue;
      const key = normDist(req.name);
      if (known.has(key)) {
        if (!meetsSpec(known.get(key), req.spec))
          problems.push(
            `${parent.dist} ${parent.version} needs ${req.name}${req.spec.map((c) => `${c.op}${c.version}`).join(",")}, the set has ${known.get(key)}`,
          );
        continue;
      }
      if (installed[key] && meetsSpec(installed[key], req.spec)) continue;
      if (added.length >= maxWheels) {
        problems.push(`more than ${maxWheels} dependencies were needed; the set was not closed`);
        return { ok: false, wheels: added, problems };
      }
      try {
        const pick = pickWheelMeeting(await page(PYPI_PROJECT_URL(req.name)), req.name, req.spec, {
          python,
        });
        if (pick.error) {
          problems.push(`${parent.dist} ${parent.version} needs ${req.name}: ${pick.error}`);
          continue;
        }
        known.set(key, pick.version);
        added.push({
          dist: req.name,
          version: pick.version,
          name: String(pick.file.filename),
          bytes: Number(pick.file.size) || 0,
          sha256: String(pick.file.digests.sha256).toLowerCase(),
          url: String(pick.file.url || ""),
          via: parent.dist,
        });
        queue.push({ dist: req.name, version: pick.version });
      } catch (error) {
        problems.push(`${req.name}: ${String(error?.message || error).slice(0, 160)}`);
      }
    }
  }
  return { ok: problems.length === 0, wheels: added, problems };
}

/**
 * The hashed wheels that settle a list of requirements (`pip check` said they are missing or too old): each requirement is
 * resolved to the newest final Windows wheel that meets its specifier, then closed under its own declared dependencies (a
 * dependency the environment already satisfies, `installed`, is left out). Every line carries the SHA-256 PyPI publishes, so
 * the install is `pip install --require-hashes --no-deps`. `{ ok, lines, wheels, problems, unsatisfiable }`; `unsatisfiable`
 * is true when no wheel of the index meets a specifier (nothing installed from the index can settle that).
 */
async function requirementWheels(
  requirements,
  { fetchJson = defaultFetchJson, python, installed = {} } = {},
) {
  const problems = [];
  let unsatisfiable = false;
  const seeds = [];
  for (const text of requirements) {
    const req = parseRequirement(text);
    if (!req) {
      problems.push(`${text}: not a requirement pip can install`);
      continue;
    }
    try {
      const pick = pickWheelMeeting(
        await fetchJson(PYPI_PROJECT_URL(req.name)),
        req.name,
        req.spec,
        {
          python,
        },
      );
      if (pick.error) {
        problems.push(pick.error);
        unsatisfiable = true;
        continue;
      }
      seeds.push({ req, pick });
    } catch (error) {
      problems.push(`${req.name}: ${String(error?.message || error).slice(0, 160)}`);
    }
  }
  const closed = seeds.length
    ? await wheelClosure(
        seeds.map(({ req, pick }) => ({ dist: req.name, version: pick.version })),
        { fetchJson, python, installed },
      )
    : { ok: true, wheels: [], problems: [] };
  for (const text of closed.problems) {
    problems.push(text);
    if (/no final Windows wheel/.test(text)) unsatisfiable = true;
  }
  const wheels = [
    ...seeds.map(({ req, pick }) => ({
      dist: req.name,
      version: pick.version,
      name: String(pick.file.filename),
      bytes: Number(pick.file.size) || 0,
      sha256: String(pick.file.digests.sha256).toLowerCase(),
      url: String(pick.file.url || ""),
    })),
    ...closed.wheels,
  ];
  return {
    ok: problems.length === 0 && wheels.length > 0,
    wheels,
    lines: wheels.map((w) => `${w.dist}==${w.version} --hash=sha256:${w.sha256}`),
    problems,
    unsatisfiable,
  };
}

/** <root>/cache/wheel-closure.json: the dependencies each wheel bundle needs beyond its own parts, as last read from PyPI. */
function closureFile(root) {
  const file = availabilityFile(root);
  return file ? nodePath.join(nodePath.dirname(file), "wheel-closure.json") : "";
}

function readClosure(root) {
  try {
    const file = closureFile(root);
    const doc = file ? JSON.parse(nodeFs.readFileSync(file, "utf8")) : null;
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/** The stored answer of a closure dependency in the shape of `wheelRecord`, or null. */
function closureRecord(dist, root) {
  const want = normDist(dist);
  for (const entry of Object.values(readClosure(root))) {
    const hit = (Array.isArray(entry?.wheels) ? entry.wheels : []).find(
      (w) => normDist(w?.dist) === want && HEX64.test(String(w?.sha256 || "")),
    );
    if (hit)
      return {
        version: String(hit.version),
        assets: [
          {
            name: String(hit.name || ""),
            bytes: Number(hit.bytes) || 0,
            sha256: hit.sha256,
            url: hit.url,
          },
        ],
      };
  }
  return null;
}

/** The parts of a bundle: the ones it names, then the stored dependencies its wheels declare that it does not name. */
function bundleParts(bundleId, root) {
  const base = PIP_BUNDLE_DEFS[bundleId]?.parts || [];
  const named = new Set(base.map((part) => normDist(part.dist)));
  const extra = (readClosure(root)[bundleId]?.wheels || [])
    .filter((w) => w?.dist && !named.has(normDist(w.dist)))
    .map((w) => ({ dist: String(w.dist), pythonSpecific: false, closure: true }));
  return extra.length ? [...base, ...extra] : base;
}

/**
 * Reads, and stores, the declared dependencies of a resolved bundle (the parts of `withDeps: false` bundles only: pip resolves
 * the rest itself). A closure already stored for the same pinned versions is reused without the network. Returns
 * `{ ok, added: [dist], problems }`; a read that fails keeps the stored closure when it is complete for these versions.
 */
async function closeBundle(bundleId, { root, python, fetchJson, installed } = {}) {
  const def = PIP_BUNDLE_DEFS[bundleId];
  if (!def || def.withDeps) return { ok: true, added: [], problems: [] };
  const seeds = [];
  for (const part of def.parts) {
    const rec = wheelRecord(part.pin || part.dist, root === undefined ? {} : { root });
    if (!rec.version) return { ok: false, added: [], problems: [`${part.dist} is not resolved`] };
    seeds.push({ dist: part.dist, version: rec.version });
  }
  const stamp = seeds.map((s) => `${normDist(s.dist)}==${s.version}`).join(",");
  const stored = readClosure(root)[bundleId];
  if (stored?.complete === true && stored.seeds === stamp && (!python || stored.python === python))
    return { ok: true, added: stored.wheels.map((w) => w.dist), problems: [], reused: true };
  const got = await wheelClosure(seeds, { ...(fetchJson ? { fetchJson } : {}), python, installed });
  try {
    const file = closureFile(root);
    if (file) {
      const doc = readClosure(root);
      doc[bundleId] = {
        at: Date.now(),
        seeds: stamp,
        python: python || null,
        complete: got.ok,
        wheels: got.ok ? got.wheels : [],
        ...(got.ok ? {} : { problems: got.problems }),
      };
      nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
      nodeFs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    }
  } catch {
    /* a courtesy record: the answer below still stands */
  }
  return { ok: got.ok, added: got.wheels.map((w) => w.dist), problems: got.problems };
}

/* ------------------------------------------------------------ run-time resolve and honest availability of a bundle */

const AVAILABILITY_TTL_MS = 24 * 3600 * 1000;

/** <root>/cache/wheel-availability.json: what the last run-time read said of a bundle that could not be resolved. */
function availabilityFile(root) {
  let base = root;
  if (base === undefined) {
    try {
      base = require("./friday-paths.cjs").root();
    } catch {
      base = "";
    }
    base = base || process.env.FRIDAY_ROOT || "";
  }
  return base ? nodePath.join(String(base), "cache", "wheel-availability.json") : "";
}

function readAvailability(root) {
  try {
    const file = availabilityFile(root);
    const doc = file ? JSON.parse(nodeFs.readFileSync(file, "utf8")) : null;
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/** Records (`entry`) or forgets (`null`) why a bundle has no wheel for this PC. Best effort, never throws. */
function writeAvailability(root, bundleId, entry) {
  try {
    const file = availabilityFile(root);
    if (!file) return;
    const doc = readAvailability(root);
    if (entry) doc[bundleId] = entry;
    else delete doc[bundleId];
    nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
    nodeFs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  } catch {
    /* a courtesy record */
  }
}

/**
 * What is known of one PIP_BUNDLES entry without the network: `{ state: "resolved", bytes }` (every part has a stored
 * answer with a SHA-256, and a Python-specific part matches `python` such as `cp314`; `bytes` is the sum of the real wheel
 * sizes), `{ state: "unavailable", reason }` (the last read found no wheel for this PC, younger than a day), or
 * `{ state: "unresolved", bytes: 0 }` (not read yet, or PyPI could not be reached).
 */
function bundleWheelStatus(bundleId, { root, python, now = Date.now() } = {}) {
  const bundle = PIP_BUNDLES[bundleId];
  if (!bundle) return { state: "unavailable", reason: `unknown bundle ${bundleId}`, bytes: 0 };
  let bytes = 0;
  let missing = false;
  let otherPython = "";
  for (const part of bundleParts(bundleId, root)) {
    const key = part.pin || part.dist;
    const rec = root === undefined ? wheelRecord(key) : wheelRecord(key, { root });
    const asset = rec.assets[0];
    if (!asset || !HEX64.test(asset.sha256 || "")) missing = true;
    else if (part.pythonSpecific && python && !String(asset.name).includes(`-${python}-`)) {
      missing = true;
      otherPython = python;
    } else bytes += Number(asset.bytes) || 0;
  }
  if (!missing) return { state: "resolved", bytes };
  const neg = readAvailability(root)[bundleId];
  if (
    neg?.reason &&
    now - Number(neg.at || 0) < AVAILABILITY_TTL_MS &&
    (!python || !neg.python || neg.python === python)
  )
    return { state: "unavailable", reason: String(neg.reason), bytes: 0 };
  // `reason` tells apart "the stored answer is for another Python" from "nothing was read yet or the index was unreachable".
  return {
    state: "unresolved",
    bytes: 0,
    reason: otherPython
      ? `the stored answer has no wheel for ${otherPython}`
      : "the index could not be read, so no hashed wheel could be resolved",
  };
}

/**
 * Reads, at run time, the wheel of every part of `bundleIds` that has no stored answer yet (the resolver asks PyPI, or
 * the CUDA 12 feed, for the newest final wheel of this platform and Python with the SHA-256 the index publishes, and
 * stores it): the resolver is asked for every part (its TTL and run-id dedupe keep it to one read per run); a stored answer
 * is only the fallback when the index cannot be read. A bundle whose wheel does not exist for this PC is recorded as
 * unavailable with the reason; a PyPI that cannot be read records nothing (the bundle stays unresolved).
 * Returns `{ bundles: { id: bundleWheelStatus } }`. `resolve` is injectable for tests. Never throws.
 */
async function resolveBundleWheels(
  bundleIds,
  {
    python,
    root,
    fetchImpl,
    offline,
    resolve = resolveRunner,
    serial,
    reader,
    timeout,
    env,
    closure,
    fetchJson,
  } = {},
) {
  const base = root === undefined ? {} : { root };
  const environ = env && typeof env === "object" ? env : process.env;
  // `serial` asks one part at a time (a PC whose line drops parallel requests), `reader` picks the index road:
  // "json" (PyPI's JSON page only), "simple" (the PEP 691 index only) or "" (JSON first, the index second).
  const oneAtATime = serial !== undefined ? Boolean(serial) : environ.FRIDAY_RESOLVE_SERIAL === "1";
  const road = ["json", "simple"].includes(reader) ? reader : environ.FRIDAY_RESOLVE_READER || "";
  const roadOpt = ["json", "simple"].includes(road) ? { reader: road } : {};
  const timeoutMs = Number.isFinite(timeout)
    ? timeout
    : Number(environ.FRIDAY_RESOLVE_TIMEOUT_MS) > 0
      ? Number(environ.FRIDAY_RESOLVE_TIMEOUT_MS)
      : undefined;
  const wanted = new Map();
  for (const id of bundleIds) {
    for (const part of PIP_BUNDLE_DEFS[id]?.parts || []) wanted.set(part.pin || part.dist, part);
  }
  const problems = {};
  // Asks the resolver for one part; records `problems[key]` (with the true cause) when no usable answer is stored.
  const ask = async ([key, part], again = false) => {
    delete problems[key];
    const rec = wheelRecord(key, base);
    const asset = rec.assets[0];
    const fits =
      asset &&
      HEX64.test(asset.sha256 || "") &&
      (!part.pythonSpecific || !python || String(asset.name).includes(`-${python}-`));
    // The newest wheel is asked for every part (the resolver applies its TTL, ETag and run-id dedupe, so one run reads
    // the index once); a stored answer that fits is only the fallback when the index cannot be read.
    try {
      const answer = await resolve(`wheel:${key}`, {
        ...base,
        ...(part.pythonSpecific && python ? { python } : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
        ...(offline ? { offline: true } : {}),
        ...(again ? { refresh: true } : {}),
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
        ...roadOpt,
      });
      const stored = wheelRecord(key, base).assets[0];
      const stillWrong =
        stored && part.pythonSpecific && python && !String(stored.name).includes(`-${python}-`);
      if (answer?.ok && !stillWrong && stored) return;
      if (fits && (!answer || answer.offline === true || answer.down === true)) return;
      if (answer?.ok && !stillWrong) {
        // PyPI answered, but nothing readable was stored: say why instead of a silent "not resolved".
        problems[key] = {
          unreachable: true,
          reason: HEX64.test(answer.sha256 || "")
            ? `${part.dist}: the answer could not be saved in the resolver cache${root === undefined ? " (the FRIDAY folder is not known to this step: FRIDAY_ROOT is not set)" : ` (${nodePath.join(String(root), "cache")})`}`
            : `${part.dist}: no SHA-256 was published for ${answer.assetName || part.dist}`,
        };
        return;
      }
      // A cached answer for another interpreter, an offline PC or an unreachable index is not "no wheel exists".
      const unreachable = !answer || answer.offline === true || answer.down === true;
      problems[key] = {
        unreachable: unreachable || (stillWrong && answer.cached === true),
        dropped: answer?.down === true,
        reason: stillWrong
          ? `${part.dist} has no Windows wheel for ${python}`
          : `${part.dist}: ${String(answer?.reason || "no wheel was found").slice(0, 300)}`,
      };
    } catch (error) {
      problems[key] = {
        unreachable: true,
        dropped: true,
        reason: `${part.dist}: ${String(error?.message || error).slice(0, 300)}`,
      };
    }
  };
  // At most `limit` parts at a time, in order.
  const pool = async (items, limit, run) => {
    let next = 0;
    const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (next < items.length) await run(items[next++]);
    });
    await Promise.all(lanes);
  };
  const entries = [...wanted];
  await pool(entries, oneAtATime ? 1 : entries.length, (item) => ask(item));
  // A part the line dropped (a reset, a timeout) is asked once more, three at a time, with no cached validators: the
  // hash still comes from the index metadata, only the number of parallel requests changes.
  const dropped = entries.filter(([key]) => problems[key]?.dropped && !offline);
  if (dropped.length && !oneAtATime) await pool(dropped, 3, (item) => ask(item, true));
  const bundles = {};
  for (const id of bundleIds) {
    let status = bundleWheelStatus(id, { ...base, ...(python ? { python } : {}) });
    if (status.state === "resolved") writeAvailability(root, id, null);
    else {
      const bad = (PIP_BUNDLE_DEFS[id]?.parts || [])
        .map((part) => problems[part.pin || part.dist])
        .find(Boolean);
      if (bad && !bad.unreachable) {
        writeAvailability(root, id, { reason: bad.reason, python: python || null, at: Date.now() });
        status = bundleWheelStatus(id, { ...base, ...(python ? { python } : {}) });
      } else if (bad && status.state === "unresolved") {
        // The true cause rides on the status (the generic sentence stays as its prefix).
        status = { ...status, reason: `${status.reason} (${bad.reason})`, cause: bad.reason };
      }
    }
    // A resolved bundle installed with --no-deps carries what its wheels declare: the dependencies are read now (PyPI's own
    // metadata) so a set that would fail `pip check` is never reported ready. A caller that injects its own resolver or its
    // own network (tests) reaches the real PyPI here only when it asks (`closure: true`, with its own `fetchJson`).
    if (status.state === "resolved" && (closure ?? (resolve === resolveRunner && !fetchImpl))) {
      const closed = await closeBundle(id, {
        ...base,
        ...(python ? { python } : {}),
        ...(fetchJson ? { fetchJson } : {}),
      });
      if (!closed.ok) {
        const cause = `its declared dependencies could not be resolved (${closed.problems.join("; ").slice(0, 300)})`;
        status = {
          state: "unresolved",
          bytes: 0,
          reason: `the index could not be read, so no complete hashed wheel set could be resolved: ${cause}`,
          cause,
        };
      } else if (closed.added.length) {
        status = bundleWheelStatus(id, { ...base, ...(python ? { python } : {}) });
      }
    }
    bundles[id] = status;
  }
  return { bundles };
}

/**
 * PEP 440 order of two version strings: epoch, release parts (a missing part is 0), then dev < pre (a, b, rc) < final < post.
 * A local label (`+cu12`) is ignored. Returns a negative, zero or positive number. Never throws.
 */
function comparePep440(left, right) {
  const parse = (value) => {
    const text = String(value || "")
      .trim()
      .toLowerCase()
      .replace(/^v/, "")
      .replace(/\+.*$/, "");
    const m =
      /^(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?(?:[-_.]?(?:post|rev|r)[-_.]?(\d*)|-(\d+))?(?:[-_.]?dev[-_.]?(\d*))?$/.exec(
        text,
      );
    if (!m) return { epoch: 0, rel: [0], pre: null, post: null, dev: null };
    const kind = m[3]
      ? ({ alpha: "a", beta: "b", c: "rc", pre: "rc", preview: "rc" }[m[3]] ?? m[3])
      : null;
    const hasPost = m[5] !== undefined || m[6] !== undefined;
    return {
      epoch: Number(m[1] || 0),
      rel: m[2].split(".").map(Number),
      pre: kind ? [kind, Number(m[4] || 0)] : null,
      post: hasPost ? Number(m[5] || m[6] || 0) : null,
      dev: m[7] !== undefined ? Number(m[7] || 0) : null,
    };
  };
  const a = parse(left);
  const b = parse(right);
  if (a.epoch !== b.epoch) return a.epoch - b.epoch;
  for (let i = 0; i < Math.max(a.rel.length, b.rel.length); i += 1) {
    const diff = (a.rel[i] || 0) - (b.rel[i] || 0);
    if (diff) return diff;
  }
  // A dev release of a final sorts before its pre-releases; a pre-release before the final; post after.
  const rank = (v) => {
    const preRank = v.pre
      ? { a: 1, b: 2, rc: 3 }[v.pre[0]]
      : v.post === null && v.dev !== null
        ? 0
        : 4;
    return [
      preRank,
      v.pre ? v.pre[1] : 0,
      v.post === null ? -1 : v.post,
      v.dev === null ? Infinity : v.dev,
    ];
  };
  const x = rank(a);
  const y = rank(b);
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] === y[i]) continue;
    return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

/** True when `version` is a pre-release or dev release (PEP 440), so it is never taken as the newest. */
function isPrereleaseVersion(version) {
  return /(?:^|[0-9.\-_])(?:a|alpha|b|beta|c|rc|pre|preview|dev)[-_.]?\d*(?:\+.*)?$/i.test(
    String(version || "").trim(),
  );
}

/** The same limit as the other long Python probes of setup (pip check, the voice imports): a cold Windows import is slow. */
const ONNX_PROBE_TIMEOUT_MS = 180000;

/**
 * Is a GPU build of ONNX Runtime really usable in this venv: the `onnxruntime-gpu` distribution is installed AND the
 * module reports CUDAExecutionProvider. `{ present, gpu, providers }`; a Python that cannot run reads as nothing.
 * `unreadable: true` means the answer did not come in time (the first import after a wheel install is slow on Windows:
 * the DLLs are scanned and the disk is cold): it is not "not installed", and a caller keeps what is there.
 */
function onnxRuntimeBuild(python, { spawnSync, env } = {}) {
  const none = { present: false, gpu: false, directml: false, versions: {}, providers: [] };
  try {
    if (!python) return none;
    const run = spawnSync || require("node:child_process").spawnSync;
    const code = [
      "import importlib.metadata as m, json",
      "names = []",
      "for d in m.distributions():",
      "    try:",
      "        names.append(d.metadata['Name'].lower())",
      "    except Exception:",
      "        pass",
      "dists = [n for n in ('onnxruntime', 'onnxruntime-gpu', 'onnxruntime-directml') if n in names]",
      "providers = []",
      "try:",
      "    import onnxruntime as o",
      "    providers = list(o.get_available_providers())",
      "except Exception:",
      "    pass",
      "versions = {}",
      "for n in dists:",
      "    try:",
      "        versions[n] = m.version(n)",
      "    except Exception:",
      "        pass",
      "print(json.dumps({'dists': dists, 'providers': providers, 'versions': versions}))",
    ].join("\n");
    const out = run(python, ["-I", "-c", code], {
      encoding: "utf8",
      timeout: ONNX_PROBE_TIMEOUT_MS,
      windowsHide: true,
      shell: false,
      env: { ...(env || process.env), PYTHONIOENCODING: "utf-8" },
    });
    if (out && out.error && out.error.code === "ETIMEDOUT") return { ...none, unreadable: true };
    if (!out || out.error || out.status !== 0) return none;
    const line = String(out.stdout || "")
      .trim()
      .split(/\r?\n/)
      .pop();
    const parsed = JSON.parse(line);
    const providers = Array.isArray(parsed.providers) ? parsed.providers.map(String) : [];
    return {
      present: parsed.dists.length > 0,
      gpu: parsed.dists.includes("onnxruntime-gpu") && providers.includes("CUDAExecutionProvider"),
      // The DirectML wheel counts as present when the module imports and lists DmlExecutionProvider.
      directml:
        parsed.dists.includes("onnxruntime-directml") && providers.includes("DmlExecutionProvider"),
      versions: parsed.versions && typeof parsed.versions === "object" ? parsed.versions : {},
      providers,
    };
  } catch {
    return none;
  }
}

/** Driver floors (nvidia-smi `driver_version`, the major part): CUDA 13 libraries from 580, the CUDA 12.9 set from 576. */
const CUDA13_DRIVER_FLOOR = Math.floor(Number(llama.DRIVER_FLOORS.cuda13));
const CUDA12_DRIVER_FLOOR = Math.floor(Number(llama.DRIVER_FLOORS.cuda129));

/**
 * The CUDA family of the one Python environment, which is the family FRIDAY's ear needs: CTranslate2 is built for CUDA 12
 * only. The cuDNN wheels of CUDA 12 and CUDA 13 (nvidia-cudnn-cu12, nvidia-cudnn-cu13) write the same ten files
 * nvidia/cudnn/bin/cudnn*64_9.dll with different content (both 9.29.0.40 read from PyPI on 2026-12-26), so the last one
 * installed wins and removing one deletes the files of the other. One environment therefore holds one family; a driver of
 * 580 or newer runs CUDA 12 programs too. config/version-caps.json `cuda-12-family` names what ends this.
 */
const SPEECH_CUDA_FAMILY = 12;

/**
 * Which GPU stack a driver can run: the CUDA 12.9 set with the newest final CUDA 12 ONNX Runtime of its feed (driver 576 or
 * newer), DirectML below that or when the driver is unknown. `bundles` is the install order. With `family: 13` (the day
 * CTranslate2 ships a CUDA 13 build) a driver of 580+ gets the CUDA 13 libraries with the newest ONNX Runtime of PyPI.
 */
function gpuStackFor(driverVersion, computeCap, { family = SPEECH_CUDA_FAMILY } = {}) {
  // A Windows driver text (32.0.15.8088) is read as the number the vendor prints (580.88) before it is compared.
  const major = Number.parseFloat(String(llama.nvidiaDriverNumber(driverVersion) ?? ""));
  // CUDA 13 dropped Maxwell, Pascal and Volta (compute capability below 7.5): such a card stays on the CUDA 12 set, whatever
  // the driver offers. An unknown capability keeps the driver's answer.
  const cap =
    computeCap === null || computeCap === undefined || computeCap === "" ? NaN : Number(computeCap);
  const preCuda13 = Number.isFinite(cap) && cap < 7.5;
  if (family === 13 && Number.isFinite(major) && major >= CUDA13_DRIVER_FLOOR && !preCuda13)
    return { tier: "cuda13", bundles: ["cuda13-libs", "ort-gpu"] };
  if (Number.isFinite(major) && major >= CUDA12_DRIVER_FLOOR)
    return { tier: "cuda12", bundles: ["cuda-libs", "cuda12-ort-libs", "ort-gpu-cu12"] };
  return { tier: "directml", bundles: ["ort-directml"] };
}

/**
 * The GPU health check, run by the venv Python (`python -c`): preload the CUDA DLLs where the build has
 * `preload_dlls`, build a real session on a one-node Identity graph (an ONNX model held in memory) and require that
 * CUDAExecutionProvider is listed first. `get_available_providers()` lists CUDA even when its DLLs are missing, so only
 * a session shows the truth. Exit 0 = GPU, 3 = ONNX Runtime fell back to the CPU, anything else = it raised.
 */
const IDENTITY_ONNX_HEX =
  "08084202100d3a370a100a017812017922084964656e746974791201675a0f0a0178120a0a08080112040a020801620f0a0179120a0a08080112040a020801";
const GPU_HEALTH_PROBE = [
  "import sys, onnxruntime as ort",
  "getattr(ort, 'preload_dlls', lambda: None)()",
  `m = bytes.fromhex('${IDENTITY_ONNX_HEX}')`,
  "s = ort.InferenceSession(m, providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])",
  "sys.exit(0 if s.get_providers()[0] == 'CUDAExecutionProvider' else 3)",
].join("\n");

/**
 * Bundles of wheels that install together. `pythonSpecific` wheels carry a `cpXY` tag; `conflicts` share a module with
 * the bundle and are removed (after the new wheels downloaded and verified) so two never sit together. `sharesFiles` names
 * wheels of the other CUDA family that write the same files: they go first, and so does a part of this bundle they wrote
 * over, so that every file is put in again.
 */
const PIP_BUNDLE_DEFS = Object.freeze({
  "cuda-libs": {
    id: "CUDA runtime libraries",
    parts: [
      { dist: "nvidia-cublas-cu12", pythonSpecific: false },
      { dist: "nvidia-cudnn-cu12", pythonSpecific: false },
    ],
    conflicts: [],
    sharesFiles: Object.freeze(["nvidia-cudnn-cu13"]),
    withDeps: false,
    verifyImport: "import nvidia.cublas, nvidia.cudnn",
  },
  // CUDA 13 libraries for the CUDA 13 ONNX Runtime (ort-gpu). ctranslate2 keeps cuda-libs (CUDA 12). Only the shared
  // `nvidia` namespace is imported here: the real check is the GPU health session of ort-gpu, and the DLL names are unverified.
  "cuda13-libs": {
    id: "CUDA 13 runtime libraries",
    parts: [
      { dist: "nvidia-cuda-runtime", pythonSpecific: false },
      { dist: "nvidia-cuda-nvrtc", pythonSpecific: false },
      { dist: "nvidia-nvjitlink", pythonSpecific: false },
      { dist: "nvidia-cufft", pythonSpecific: false },
      { dist: "nvidia-curand", pythonSpecific: false },
      { dist: "nvidia-cublas", pythonSpecific: false },
      { dist: "nvidia-cudnn-cu13", pythonSpecific: false },
    ],
    conflicts: [],
    sharesFiles: Object.freeze(["nvidia-cudnn-cu12"]),
    withDeps: false,
    verifyImport: "import nvidia",
  },
  // The CUDA 12.9 extras the CUDA 12 ONNX Runtime needs next to cuda-libs (cuBLAS 12, cuDNN 9).
  "cuda12-ort-libs": {
    id: "CUDA 12 runtime libraries for ONNX Runtime",
    parts: [
      { dist: "nvidia-cuda-runtime-cu12", pythonSpecific: false },
      { dist: "nvidia-cuda-nvrtc-cu12", pythonSpecific: false },
      { dist: "nvidia-nvjitlink-cu12", pythonSpecific: false },
      { dist: "nvidia-cufft-cu12", pythonSpecific: false },
      { dist: "nvidia-curand-cu12", pythonSpecific: false },
    ],
    conflicts: [],
    requires: ["cuda-libs"],
    withDeps: false,
    verifyImport: "import nvidia",
  },
  "ort-cpu": {
    id: "ONNX Runtime",
    parts: [{ dist: "onnxruntime", pythonSpecific: true }],
    conflicts: ["onnxruntime-directml", "onnxruntime-gpu"],
    // The CPU wheel never replaces a GPU or DirectML build: those provide the same `onnxruntime` module, so with one
    // installed this bundle installs nothing (installPinnedWheels), unless the caller asks to switch (`replaceVariant`).
    keepsVariants: true,
    withDeps: true,
    verifyImport: "import onnxruntime",
  },
  "ort-directml": {
    id: "ONNX Runtime (DirectML)",
    parts: [{ dist: "onnxruntime-directml", pythonSpecific: true }],
    conflicts: ["onnxruntime", "onnxruntime-gpu"],
    withDeps: true,
    verifyImport: "import onnxruntime",
  },
  "ort-gpu": {
    id: "ONNX Runtime (GPU)",
    parts: [{ dist: "onnxruntime-gpu", pythonSpecific: true }],
    conflicts: ["onnxruntime", "onnxruntime-directml"],
    requires: ["cuda13-libs"],
    withDeps: true,
    verifyImport: GPU_HEALTH_PROBE,
  },
  // The newest final CUDA 12 ONNX Runtime (WHEEL_FEEDS) for drivers 576-579: the same module as ort-gpu, read from its own feed.
  "ort-gpu-cu12": {
    id: "ONNX Runtime (GPU, CUDA 12)",
    parts: [{ dist: "onnxruntime-gpu", pin: "onnxruntime-gpu-cu12", pythonSpecific: true }],
    conflicts: ["onnxruntime", "onnxruntime-directml"],
    requires: ["cuda-libs", "cuda12-ort-libs"],
    withDeps: true,
    verifyImport: GPU_HEALTH_PROBE,
  },
});

/**
 * The bundles as everyone reads them: `parts` is what the bundle names plus the dependencies those wheels declare that it
 * does not name (`closeBundle`, stored after the run-time read), so a `--no-deps` install of a bundle is closed by itself.
 */
const PIP_BUNDLES = Object.freeze(
  Object.fromEntries(
    Object.entries(PIP_BUNDLE_DEFS).map(([id, def]) => {
      const view = { ...def };
      Object.defineProperty(view, "parts", { enumerable: true, get: () => bundleParts(id) });
      return [id, Object.freeze(view)];
    }),
  ),
);

/**
 * The installed distributions (normalised names) in the given site-packages folders, read from their `.dist-info` folders the
 * way importlib.metadata finds them. No process is started; an unreadable folder adds nothing.
 */
function installedDists(sitePackages, fs = nodeFs) {
  const dists = new Set();
  for (const site of sitePackages || []) {
    let names = [];
    try {
      names = fs.readdirSync(site);
    } catch {
      continue;
    }
    for (const name of names) {
      const match = /^(.+?)-[^-]+\.dist-info$/i.exec(String(name));
      if (match) dists.add(normDist(match[1]));
    }
  }
  return dists;
}

/**
 * The native libraries (.dll, .so) an installed distribution lists in its own RECORD that are gone or have another size than
 * the one recorded: what is left when another wheel wrote over them, or was removed and took them along, while pip still
 * lists this one. A distribution with no RECORD, or one without sizes, has nothing to compare and reads as whole. Never throws.
 */
function distFilesDamaged(dist, sitePackages, fs = nodeFs) {
  const want = normDist(dist);
  const damaged = [];
  for (const site of sitePackages || []) {
    try {
      const info = fs
        .readdirSync(site)
        .map(String)
        .find((name) => normDist(/^(.+?)-[^-]+\.dist-info$/i.exec(name)?.[1] || "") === want);
      if (!info) continue;
      const record = String(fs.readFileSync(nodePath.join(site, info, "RECORD"), "utf8"));
      for (const line of record.split(/\r?\n/)) {
        const m = /^"?(.+?\.(?:dll|so(?:\.\d+)*))"?,(?:sha256=[^,]*)?,(\d+)$/i.exec(line.trim());
        if (!m) continue;
        let size = -1;
        try {
          size = fs.statSync(nodePath.join(site, ...m[1].split("/"))).size;
        } catch {
          size = -1;
        }
        if (size !== Number(m[2])) damaged.push(m[1]);
      }
    } catch {
      /* no readable RECORD: nothing to compare */
    }
  }
  return damaged;
}

/**
 * Whether every distribution a pip bundle names is installed, whole, in the given site-packages folders. This is the one
 * check of a library bundle that the plan and the GPU-library executors share: it reads the installed distributions and
 * compares their libraries with their own RECORD, so a bundle that pip installed is never planned, or installed, again and
 * one whose files another wheel wrote over is. An unknown bundle, or one with no parts, is never present.
 */
function bundleInstalled(bundleId, sitePackages, fs = nodeFs) {
  const parts = PIP_BUNDLE_DEFS[bundleId]?.parts || [];
  if (!parts.length) return false;
  const dists = installedDists(sitePackages, fs);
  return parts.every(
    (part) =>
      dists.has(normDist(part.dist)) && !distFilesDamaged(part.dist, sitePackages, fs).length,
  );
}

/**
 * What is wrong with the CUDA 12 speech libraries on disk: "two-families" when the cuDNN wheels of CUDA 12 and CUDA 13 are
 * both installed (they write the same files), "damaged" when a library of the CUDA 12 pair is gone or was written over,
 * "" when nothing is. A plan or a check never calls the pair present while this answers.
 */
function cudaPairFault(sitePackages, fs = nodeFs) {
  const dists = installedDists(sitePackages, fs);
  const pair = PIP_BUNDLE_DEFS["cuda-libs"];
  if (!pair.parts.some((part) => dists.has(normDist(part.dist)))) return "";
  if (pair.sharesFiles.some((name) => dists.has(normDist(name)))) return "two-families";
  return pair.parts.some(
    (part) =>
      dists.has(normDist(part.dist)) && distFilesDamaged(part.dist, sitePackages, fs).length,
  )
    ? "damaged"
    : "";
}

/**
 * The CUDA family the installed `onnxruntime-gpu` was built for, read from its own METADATA: 12 when it asks for `-cu12`
 * libraries or for cuDNN of CUDA 12, 13 when it asks for `nvidia-cudnn-cu13`, 0 when it is absent or does not say.
 * PyPI and the CUDA 12 feed use one project name and may use one version number, so the version alone never tells.
 */
function ortGpuFamily(sitePackages, fs = nodeFs) {
  for (const site of sitePackages || []) {
    try {
      const info = fs
        .readdirSync(site)
        .map(String)
        .find((name) => /^onnxruntime_gpu-[^-]+\.dist-info$/i.test(name));
      if (!info) continue;
      const meta = String(fs.readFileSync(nodePath.join(site, info, "METADATA"), "utf8"));
      const needs = meta.split(/\r?\n/).filter((line) => /^Requires-Dist:/i.test(line));
      if (needs.some((line) => /-cu12\b/i.test(line))) return 12;
      if (needs.some((line) => /-cu13\b/i.test(line))) return 13;
    } catch {
      /* the next folder answers */
    }
  }
  return 0;
}

/**
 * The sources of one wheel for `vendor.resolveLatest`: PyPI's wheel list, then PyPI Simple. A feed wheel (WHEEL_FEEDS) reads
 * its own official indexes instead, newest final wheel only; `python` (`cp313`) narrows it to one interpreter.
 */
function wheelSources(key, { python } = {}) {
  const feed = WHEEL_FEEDS[key];
  if (feed)
    return feed.indexes.map((index) => ({
      kind: "pypi-index-json",
      url: `${index}${feed.dist}/`,
      name: feed.dist,
      platform: "win_amd64",
      ...(python ? { python: String(python) } : {}),
    }));
  return [
    { kind: "pypi-wheel", name: key, platform: "win_amd64" },
    { kind: "pypi-simple", pkg: key, platform: "win_amd64" },
  ];
}

/**
 * The requirement lines of a bundle from the resolved releases: `name==version --hash=sha256:...`, one wheel per
 * part (for a Python-specific part, the one that matches `pyTag`). Refuses a wheel that has no digest.
 */
function planWheels(bundle, resolved, { pyTag = null } = {}) {
  const lines = [];
  const wheels = [];
  for (const part of bundle.parts) {
    const key = part.pin || part.dist;
    const answer = resolved?.[key];
    if (!answer?.ok || !answer.version)
      return { ok: false, error: `no version of ${part.dist} could be read` };
    const fits = (a) => !part.pythonSpecific || (pyTag && a.name.includes(`-${pyTag}-`));
    let hits = (answer.assets || []).filter((a) => /win_amd64\.whl$/i.test(a.name) && fits(a));
    // A dependency of a wheel may be a pure-Python wheel (`py3-none-any`): it is taken when no Windows wheel exists.
    if (!hits.length && part.closure)
      hits = (answer.assets || []).filter((a) => /-any\.whl$/i.test(a.name));
    const wheel = hits[0];
    if (!wheel) {
      return {
        ok: false,
        error: part.pythonSpecific
          ? `${part.dist} ${answer.version} has no Windows wheel for ${pyTag || "this Python"}`
          : `${part.dist} ${answer.version} has no Windows wheel`,
      };
    }
    if (!/^[a-f0-9]{64}$/.test(wheel.sha256 || ""))
      return { ok: false, error: `no SHA-256 was published for ${wheel.name}` };
    const pin = PINNED_WHEELS_VIEW[key];
    const pinHit = pin?.assets.find((a) => a.name === wheel.name);
    const clash = pinHit
      ? vendor.agreeOnDigest(
          { version: pin.version, sha256: pinHit.sha256 },
          { version: answer.version, sha256: wheel.sha256 },
        )
      : { ok: true };
    if (!clash.ok) return { ok: false, error: clash.error };
    lines.push(`${part.dist}==${answer.version} --hash=sha256:${wheel.sha256}`);
    wheels.push({
      dist: part.dist,
      version: answer.version,
      name: wheel.name,
      bytes: wheel.bytes || 0,
      sha256: wheel.sha256,
      ...(wheel.url ? { url: wheel.url } : {}),
    });
  }
  return { ok: true, lines, wheels };
}

const sharedMirrors = require("./pypi-mirrors.cjs");

/** The PyPI mirrors of config/download-hosts.json (`pypiMirrors`), in order: [{ id, packages, simple }]. */
function pypiMirrors() {
  let list = [];
  try {
    list = require("./resource-paths.cjs").readConfigJson("download-hosts.json", {}).value
      ?.pypiMirrors;
  } catch {
    list = [];
  }
  return sharedMirrors.validMirrors(list);
}

/** The same wheel on each mirror (shared with scripts/wheelhouse.cjs through pypi-mirrors.cjs). */
function mirrorUrls(url, mirrors = pypiMirrors()) {
  return sharedMirrors.mirrorUrls(url, mirrors);
}

/**
 * The hashed road for wheels `pip download` could not fetch: each wheel is tried on files.pythonhosted.org, then on every
 * PyPI mirror in order, and a file is kept only when its size and SHA-256 are the pinned ones (a mismatch is deleted and
 * the next road is tried). A wheel with no address is not fetched. `{ ok, error }`; nothing is installed here.
 */
async function fetchWheelsFromMirrors(plan, wheelDir, deps, fsApi, run, say) {
  const download = deps.download || defaultWheelDownload;
  const problems = [];
  for (const wheel of plan.wheels) {
    const file = nodePath.join(wheelDir, wheel.name);
    const good = () => {
      try {
        const bytes = fsApi.readFileSync(file);
        return (
          (!Number(wheel.bytes) || bytes.length === Number(wheel.bytes)) &&
          nodeCrypto.createHash("sha256").update(bytes).digest("hex") === wheel.sha256
        );
      } catch {
        return false;
      }
    };
    if (good()) continue;
    let urls = [];
    try {
      // An address that is not a URL (a feed answer is untrusted) is dropped, never thrown.
      urls = wheel.url ? [wheel.url, ...mirrorUrls(wheel.url)].filter((u) => new URL(u)) : [];
    } catch {
      urls = [];
    }
    if (!urls.length) {
      problems.push(`${wheel.name}: no address to fetch it from`);
      continue;
    }
    let got = false;
    const failed = [];
    for (const url of urls) {
      const host = new URL(url).hostname;
      try {
        say(`${wheel.name}: trying ${host}`);
        await run("download", () =>
          download(url, file, {
            sha256: wheel.sha256,
            source: host,
            bytes: Number(wheel.bytes) || 0,
          }),
        );
        if (good()) {
          got = true;
          break;
        }
        failed.push(`${host}: failed the SHA-256 or size check`);
      } catch (error) {
        failed.push(`${host}: ${String(error?.message || error).slice(0, 80)}`);
      }
      rmrf(fsApi, file);
    }
    if (!got) problems.push(`${wheel.name}: ${failed.join("; ")}`);
  }
  return problems.length ? { ok: false, error: problems.join(" | ") } : { ok: true };
}

/**
 * The hash-pinned requirement lines of one resolved pip run (`pip install --dry-run --report <file>`): every package pip
 * would install, as `name==version --hash=sha256:<digest of the wheel file the index named>`. `unhashed` names what cannot be
 * pinned (a source distribution, a direct URL or a file with no SHA-256), so the caller keeps the whole set off the
 * hashed road instead of mixing pinned and unpinned files. Pure.
 */
function hashedLinesFromReport(report) {
  const lines = [];
  const unhashed = [];
  for (const item of Array.isArray(report?.install) ? report.install : []) {
    const name = String(item?.metadata?.name || "");
    const version = String(item?.metadata?.version || "");
    const info = item?.download_info?.archive_info || {};
    const raw = info.hashes?.sha256 || (/^sha256=/.test(info.hash || "") ? info.hash.slice(7) : "");
    const digest = String(raw).toLowerCase();
    const wheel = /\.whl(?:[?#]|$)/i.test(String(item?.download_info?.url || ""));
    if (!name || !version || item?.is_direct || !wheel || !/^[0-9a-f]{64}$/.test(digest)) {
      unhashed.push(name || String(item?.download_info?.url || "unknown"));
      continue;
    }
    lines.push(`${name}==${version} --hash=sha256:${digest}`);
  }
  return { lines, unhashed };
}

/**
 * The wheels of one resolved pip run as download rows for `scripts/fetch-file.cjs --files`: `{ url, out, sha256, label }`
 * for every https wheel with a SHA-256, each into `dir`. A row that is not an https wheel is left out (pip fetches it).
 * Pure.
 */
function wheelRowsFromReport(report, dir) {
  const rows = [];
  for (const item of Array.isArray(report?.install) ? report.install : []) {
    const info = item?.download_info?.archive_info || {};
    const raw = info.hashes?.sha256 || (/^sha256=/.test(info.hash || "") ? info.hash.slice(7) : "");
    const sha256 = String(raw).toLowerCase();
    let url = null;
    try {
      url = new URL(String(item?.download_info?.url || ""));
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:" || !/\.whl$/i.test(url.pathname)) continue;
    if (!/^[0-9a-f]{64}$/.test(sha256)) continue;
    const label = decodeURIComponent(url.pathname.split("/").pop() || "");
    if (!label || /[\\/:]/.test(label)) continue;
    rows.push({ url: url.href.replace(/#.*$/, ""), out: nodePath.join(dir, label), sha256, label });
  }
  return rows;
}

/** Removes what the plan no longer names from the wheel cache (`.whl` and `.part` files); never throws. */
function pruneWheelCache(fsApi, wheelDir, plan) {
  try {
    const keep = new Set(plan.wheels.map((w) => w.name));
    for (const name of fsApi.readdirSync(wheelDir)) {
      const wheel = String(name).replace(/\.part(?:\.[a-z.]+)?(?:\.lock)?$/i, "");
      if (!keep.has(wheel)) rmrf(fsApi, nodePath.join(wheelDir, name));
    }
  } catch {
    /* a folder that cannot be listed is left as it is; pip checks every file by hash */
  }
}

/** The production downloader of a wheel: the hosts allowlist and the SHA-256 check of model-download. */
function defaultWheelDownload(url, dest, o) {
  return require("./model-download.cjs").downloadUrl(url, dest, {
    sha256: o?.sha256,
    ...(o?.bytes ? { needBytes: o.bytes } : {}),
    label: `Downloading ${nodePath.basename(dest)}`,
  });
}

/** `damaged <n>`: libraries of the named distributions that are gone or do not have the size of their own RECORD. */
const DAMAGED_FILES_PROBE = [
  "import importlib.metadata as m, os, sys",
  "bad = 0",
  "for name in sys.argv[1:]:",
  "    try:",
  "        files = m.files(name) or []",
  "    except Exception:",
  "        continue",
  "    for f in files:",
  "        if f.size is None or f.suffix.lower() not in ('.dll', '.so'):",
  "            continue",
  "        try:",
  "            bad += os.path.getsize(f.locate()) != f.size",
  "        except OSError:",
  "            bad += 1",
  "print('damaged %d' % bad)",
].join("\n");

/**
 * Install a bundle of pinned wheels with a rollback. Order: write the hash file, `pip download --require-hashes`
 * (the old install is untouched until this passes), remove the conflicting variants, `pip install --no-index
 * --require-hashes` from that folder, the dependencies (variants with `withDeps`), then import the module. The installed
 * version is first copied out and hashed; a failure after the removal uninstalls what was just put in and reinstalls
 * that copy (`--no-index --require-hashes`), checks every exit code and the installed set, and reports the truth. `deps.exec(exe, args, {timeoutMs}) -> { code, output }`.
 */
async function installPinnedWheels(root, bundle, plan, python, deps = {}) {
  const fsApi = deps.fs || nodeFs;
  const run = deps.run || passthrough;
  const say = deps.emit || (() => {});
  const exec = deps.exec;
  const py = (...args) =>
    exec(python.exe, [...(python.prefix || []), "-m", "pip", ...args], { timeoutMs: 30 * 60_000 });
  const dir = nodePath.join(root, "runtime", "installers", "pip-pins", safeName(bundle.id));
  const wheelDir = nodePath.join(dir, "wheels");
  const reqFile = nodePath.join(dir, "requirements.txt");
  const wanted = new Set(plan.wheels.map((w) => w.dist.toLowerCase()));
  // A bundle whose wheel lives on a feed (WHEEL_FEEDS) downloads from that feed's index only, never from PyPI: PyPI carries
  // another build of the same project under the same version numbers.
  const feedKey = bundle.parts.map((part) => part.pin).find((key) => key && WHEEL_FEEDS[key]);
  const feedIndexes = feedKey ? WHEEL_FEEDS[feedKey].indexes : [];
  const feedOf = (name) => Object.values(WHEEL_FEEDS).find((feed) => feed.dist === name) || null;
  /** Whether the installed copy of `name` is its feed build (its metadata asks for the `-cu12` libraries), read from the venv. */
  const installedFromFeed = async (name) => {
    if (!feedOf(name)) return false;
    try {
      const got = await exec(
        python.exe,
        [
          ...(python.prefix || []),
          "-c",
          `import importlib.metadata as m;print(' '.join(m.requires(${JSON.stringify(name)}) or []))`,
        ],
        { timeoutMs: 60_000 },
      );
      return got?.code === 0 && /-cu12\b/i.test(String(got.output || ""));
    } catch {
      return false;
    }
  };

  const frozen = (await deps.freeze?.()) || new Map();
  // A GPU or DirectML build already provides the module the CPU bundle would install: nothing is removed or installed
  // unless the caller asked to switch builds (`deps.replaceVariant`).
  const provider = bundle.keepsVariants
    ? bundle.conflicts.find((name) => frozen.has(name)) || ""
    : "";
  if (provider && deps.replaceVariant !== true) {
    say(
      `${provider} ${frozen.get(provider)} provides onnxruntime; the CPU build is not installed over it`,
    );
    return {
      ok: true,
      reused: true,
      skipped: `the ${provider === "onnxruntime-directml" ? "DirectML" : "GPU"} build provides onnxruntime`,
      versions: { [provider]: frozen.get(provider) },
      removed: [],
    };
  }
  // The other CUDA family's wheel that writes the same files. It goes, and with it every part of this bundle that shares its
  // folder (removing one alone would delete the files of the other), so the install below writes all of them again.
  const sharers = (bundle.sharesFiles || []).filter((name) => frozen.has(name));
  const overwritten = sharers.length
    ? [...wanted].filter(
        (name) =>
          frozen.has(name) &&
          sharers.some((other) => name.replace(/-cu\d+$/, "") === other.replace(/-cu\d+$/, "")),
      )
    : [];
  // With both installed only this bundle's own version comes back after a failure: the pair is the fault being repaired.
  const previous = [...frozen.entries()].filter(
    ([name]) =>
      wanted.has(name) ||
      bundle.conflicts.includes(name) ||
      (sharers.includes(name) && !overwritten.length),
  );
  const removable = [
    ...bundle.conflicts.filter((name) => frozen.has(name)),
    ...sharers,
    ...overwritten,
  ];

  // A library set whose files another wheel wrote over (or took along when it was removed) is put in again although pip
  // still lists it: its own RECORD against the files on disk, asked of the environment itself.
  let force = deps.force === true;
  if (!force && bundle.sharesFiles?.length && !removable.length && previous.length) {
    const names = plan.wheels.map((w) => w.dist).filter((dist) => frozen.has(dist.toLowerCase()));
    const look = await exec(
      python.exe,
      [...(python.prefix || []), "-c", DAMAGED_FILES_PROBE, ...names],
      { timeoutMs: 60_000 },
    ).catch(() => null);
    if (look?.code === 0 && /^damaged [1-9]/m.test(String(look.output || ""))) {
      force = true;
      say("some of its files were overwritten or are gone; it is installed again");
    }
  }

  // Installed == newest: every wheel of the plan is already in the venv at that version or newer (PEP 440), no conflicting
  // build sits beside it, and a feed build is installed from its own feed. Nothing is downloaded or reinstalled.
  if (!force && !removable.length && plan.wheels.length) {
    const current = plan.wheels.every((w) => {
      const have = frozen.get(w.dist) ?? frozen.get(String(w.dist).toLowerCase());
      return Boolean(have) && comparePep440(have, w.version) >= 0;
    });
    if (current) {
      const feedOk = !feedKey || (await installedFromFeed(plan.wheels[0].dist));
      if (feedOk) {
        say("already installed and the newest; nothing to download");
        return {
          ok: true,
          reused: true,
          versions: Object.fromEntries(
            plan.wheels.map((w) => [w.dist, frozen.get(w.dist) || w.version]),
          ),
          removed: [],
        };
      }
    }
  }

  try {
    // The wheel folder is the hashed cache: a wheel of this plan that is already there (and passes its SHA-256 below) is
    // kept, a half-written `.part` is resumed, and only what the plan no longer names is removed.
    fsApi.mkdirSync(wheelDir, { recursive: true });
    pruneWheelCache(fsApi, wheelDir, plan);
    fsApi.writeFileSync(reqFile, `${plan.lines.join("\n")}\n`);
  } catch (error) {
    return {
      ok: false,
      error: `could not prepare the download folder: ${String(error?.message || error)}`,
      rolledBack: false,
    };
  }

  say(`downloading ${plan.wheels.map((w) => w.name).join(", ")} (checked against SHA-256)`);
  const download = (index) =>
    py(
      "download",
      "--no-deps",
      "--require-hashes",
      "--disable-pip-version-check",
      "--progress-bar",
      "off",
      ...(index ? ["--index-url", index] : []),
      "-r",
      reqFile,
      "-d",
      wheelDir,
    );
  // The cache step (the production caller sets `warm`): each wheel is fetched with the resumable, hash-checked downloader
  // (files.pythonhosted.org, then the mirrors), reusing the verified file of an earlier run. When every wheel of the plan
  // is in the folder and verified, pip has nothing left to download.
  let dl = null;
  if (deps.warm === true && plan.wheels.length && plan.wheels.every((w) => w.url)) {
    const warmed = await fetchWheelsFromMirrors(plan, wheelDir, deps, fsApi, run, say);
    if (warmed.ok) dl = { code: 0, output: "from the verified wheel cache" };
  }
  if (!dl) dl = await run("download", () => download(feedIndexes[0]));
  for (let i = 1; dl.code !== 0 && i < feedIndexes.length; i += 1) {
    const next = feedIndexes[i];
    dl = await run("download", () => download(next));
  }
  if (dl.code !== 0) {
    // pip could not reach the index or the file host (a blocked line): the same wheels, checked against the same
    // SHA-256 and size, come from files.pythonhosted.org and then the PyPI mirrors of config/download-hosts.json.
    const mirrored = await fetchWheelsFromMirrors(plan, wheelDir, deps, fsApi, run, say);
    if (!mirrored.ok) {
      return {
        ok: false,
        error: `pip refused the download: ${tail(dl.output)}${
          plan.wheels.some((w) => w.url) ? ` (mirrors: ${mirrored.error})` : ""
        }; the installed copy is untouched`,
        rolledBack: false,
      };
    }
  }

  // The previous variants are copied out of pip BEFORE anything is removed, then hashed here: the rollback installs
  // from that folder with --no-index --require-hashes and never reaches the network.
  const prevDir = nodePath.join(dir, "previous");
  const prevReq = nodePath.join(dir, "previous-requirements.txt");
  if (previous.length) {
    const kept = await run("download", () => keepPrevious());
    if (!kept.ok) {
      return {
        ok: false,
        error: `${kept.error}; the installed copy is untouched`,
        rolledBack: false,
      };
    }
  }

  async function keepPrevious() {
    try {
      rmrf(fsApi, prevDir);
      fsApi.mkdirSync(prevDir, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        error: `could not prepare a copy of the installed version: ${error?.message || error}`,
      };
    }
    // A previous version equal to the one just verified (a repair) is copied from the verified folder, not fetched again.
    // The same project can come from two builds with one version number (CUDA 12 feed, CUDA 13 PyPI): a copy is "the
    // same" only when the installed build is the build this bundle installs, and it is fetched from the index it came from.
    const fromFeed = new Map();
    for (const [name] of previous) fromFeed.set(name, await installedFromFeed(name));
    const same = new Map();
    for (const [name, version] of previous) {
      const w = plan.wheels.find((x) => x.dist === name && x.version === version);
      if (w && Boolean(feedKey) === Boolean(fromFeed.get(name))) same.set(name, w);
    }
    const fetch = previous.filter(([name]) => !same.has(name));
    // Where each kept copy really came from ("feed" or "pypi"): its digest is checked against the pins of that source only.
    const copiedFrom = new Map();
    const notFound = /no matching distribution|could not find a version|no versions? found/i;
    for (const onFeed of [false, true]) {
      const group = fetch.filter(([name]) => Boolean(fromFeed.get(name)) === onFeed);
      if (!group.length) continue;
      // The source is decided by where the version exists. A CUDA 12 build is asked of its feed first; PyPI published CUDA 12
      // builds of the same project too (1.20 to 1.26), so when the feed answers that it has no such version the same version
      // is fetched from PyPI. A feed that did not answer (network) is never a reason to take PyPI's other build.
      const indexes = onFeed ? [...[feedOf(group[0][0]).indexes].flat(), null] : [null];
      let got = null;
      let feedMissing = true;
      for (const index of indexes) {
        if (index === null && onFeed && !feedMissing) break;
        got = await py(
          "download",
          "--no-deps",
          "--disable-pip-version-check",
          "--progress-bar",
          "off",
          ...(index ? ["--index-url", index] : []),
          "-d",
          prevDir,
          ...group.map(([name, version]) => `${name}==${version}`),
        );
        if (got.code === 0) {
          for (const [name] of group) copiedFrom.set(name, index ? "feed" : "pypi");
          break;
        }
        if (index) feedMissing = feedMissing && notFound.test(String(got.output || ""));
      }
      if (got.code !== 0) {
        return {
          ok: false,
          error: `a copy of the installed version could not be made for a rollback: ${tail(got.output)}`,
        };
      }
    }
    const lines = [];
    try {
      for (const [name, w] of same) {
        fsApi.copyFileSync(nodePath.join(wheelDir, w.name), nodePath.join(prevDir, w.name));
        lines.push(`${name}==${w.version} --hash=sha256:${w.sha256}`);
      }
    } catch (error) {
      return {
        ok: false,
        error: `the verified wheel could not be copied for a rollback: ${error?.message || error}`,
      };
    }
    const files = fsApi.readdirSync(prevDir).filter((f) => /\.whl$/i.test(f));
    for (const [name, version] of fetch) {
      const prefix = `${name.replace(/[-_.]+/g, "_")}-${version}-`.toLowerCase();
      const file = files.find((f) => f.toLowerCase().startsWith(prefix));
      if (!file) {
        return { ok: false, error: `no wheel of ${name} ${version} was kept for a rollback` };
      }
      const digest = fileSha256(fsApi, nodePath.join(prevDir, file));
      const pin = Object.entries(PINNED_WHEELS)
        .filter(
          ([key, p]) =>
            (p.dist || key) === name &&
            Boolean(WHEEL_FEEDS[key]) === (copiedFrom.get(name) === "feed"),
        )
        .flatMap(([, p]) => p.assets)
        .find((a) => a.name === file);
      if (pin && pin.sha256 !== digest) {
        return {
          ok: false,
          error: `${file} does not match its pinned SHA-256, so it is not kept for a rollback`,
        };
      }
      lines.push(`${name}==${version} --hash=sha256:${digest}`);
    }
    fsApi.writeFileSync(prevReq, `${lines.join("\n")}\n`);
    return { ok: true };
  }

  /**
   * Undo a failed install: remove every wheel this run may have put in that was not installed before, then put the
   * previous ones back from the hashed local copy. Every pip exit code is read, and the result is checked against the
   * installed set when `deps.freeze` can read it.
   */
  const restore = async () => {
    const problems = [];
    const before = new Set(previous.map(([name]) => name));
    const strays = plan.wheels.map((w) => w.dist).filter((dist) => !before.has(dist));
    let cleaned = true;
    if (strays.length) {
      say(`removing ${strays.join(", ")} (the new install failed)`);
      const gone = await py("uninstall", "-y", ...strays);
      if (gone.code !== 0) {
        cleaned = false;
        problems.push(`${strays.join(", ")} could not be removed: ${tail(gone.output)}`);
      }
    }
    if (previous.length && cleaned) {
      say("putting the previous version back from the checked local copy");
      const back = await py(
        "install",
        "--no-index",
        "--find-links",
        prevDir,
        "--no-deps",
        "--require-hashes",
        "--disable-pip-version-check",
        "-r",
        prevReq,
      );
      if (back.code !== 0) problems.push(`pip could not reinstall it: ${tail(back.output)}`);
    } else if (previous.length) {
      problems.push("the previous version was not reinstalled while the new one is still there");
    }
    const now = await deps.freeze?.();
    if (now) {
      const mine = (name) =>
        wanted.has(name) || bundle.conflicts.includes(name) || sharers.includes(name);
      const have = new Map([...now.entries()].filter(([name]) => mine(name)));
      const want = new Map(previous);
      const same =
        have.size === want.size && [...want].every(([name, version]) => have.get(name) === version);
      if (!same && !problems.length) {
        const list = [...have].map(([name, version]) => `${name} ${version}`).join(", ") || "none";
        problems.push(`pip lists ${list} afterwards`);
      }
    }
    return { problems, restored: previous.length > 0 && !problems.length };
  };

  return run("install", async () => {
    if (removable.length) {
      say(
        `removing ${removable.join(", ")} (they share ${sharers.length ? "files" : "a module"} with the new one)`,
      );
      const gone = await py("uninstall", "-y", ...removable);
      if (gone.code !== 0)
        return {
          ok: false,
          error: `pip could not remove ${removable.join(", ")}: ${tail(gone.output)}`,
          rolledBack: false,
        };
    }
    const put = await py(
      "install",
      "--no-index",
      "--find-links",
      wheelDir,
      "--no-deps",
      "--require-hashes",
      "--disable-pip-version-check",
      ...(force ? ["--force-reinstall"] : []),
      "-r",
      reqFile,
    );
    let failure = put.code !== 0 ? `pip install failed: ${tail(put.output)}` : "";
    if (!failure && bundle.withDeps) {
      for (const w of plan.wheels) {
        const more = await py(
          "install",
          "--prefer-binary",
          "--disable-pip-version-check",
          `${w.dist}==${w.version}`,
        );
        if (more.code !== 0)
          failure = `its dependencies could not be installed: ${tail(more.output)}`;
      }
    }
    if (!failure && bundle.verifyImport) {
      const probe = await exec(python.exe, [...(python.prefix || []), "-c", bundle.verifyImport], {
        timeoutMs: 60_000,
      });
      if (probe.code !== 0)
        failure = `it installed but \`${bundle.verifyImport}\` failed: ${tail(probe.output)}`;
    }
    if (failure) {
      const undo = await restore();
      let note = "";
      if (undo.problems.length) {
        note = previous.length
          ? `; the previous version could NOT be put back (${undo.problems.join("; ")}); use Repair to reinstall it`
          : `; the new install could not be removed (${undo.problems.join("; ")})`;
      } else {
        note = previous.length
          ? "; the previous version was put back"
          : "; the new install was removed";
      }
      return { ok: false, error: `${failure}${note}`, rolledBack: undo.restored };
    }
    return {
      ok: true,
      versions: Object.fromEntries(plan.wheels.map((w) => [w.dist, w.version])),
      removed: removable,
    };
  });
}

const fileSha256 = (fsApi, file) =>
  require("node:crypto").createHash("sha256").update(fsApi.readFileSync(file)).digest("hex");

const tail = (text) =>
  String(text || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-2)
    .join(" | ")
    .slice(0, 240) || "no output";

/* ------------------------------------------------------------ run-time resolve of a runner or a wheel */

const plainVersion = (v) => String(v ?? "").replace(/^[vb](?=\d)/i, "");

/**
 * The ways a PyPI wheel is read for `resolveBundleWheels`: PyPI's JSON page and the PEP 691 index of the same project
 * (a different document and a smaller one), each with the SHA-256 PyPI publishes. `opts.reader` "json" or "simple" asks
 * one road only; the default asks the JSON page first and the index second.
 */
function pypiRoads(dist, opts = {}) {
  const python = opts.python ? { python: String(opts.python) } : {};
  const json = { ...wheelSources(dist)[0], ...python };
  const simple = {
    kind: "pypi-index-json",
    url: `https://pypi.org/simple/${dist}/`,
    name: dist,
    platform: "win_amd64",
    ...python,
  };
  if (opts.reader === "simple") return [simple];
  if (opts.reader === "json") return [json];
  return [json, simple];
}

/** The spec `pin-resolver.resolve` takes for a runner id of `config/local-runners.json` or `wheel:<dist>`, or null. */
function specFor(id, opts) {
  const key = String(id ?? "");
  if (key.startsWith("wheel:")) {
    const dist = key.slice(6);
    if (!WHEEL_DISTS.includes(dist)) return null;
    return {
      id: key,
      compare: "semver",
      sources: WHEEL_FEEDS[dist]
        ? wheelSources(dist, { python: opts.python })
        : pypiRoads(dist, opts),
    };
  }
  const spec = llama.runnerSpec(key);
  if (!spec) return null;
  if (key === "llamacpp" && (opts.backend || opts.arch)) {
    const backend = String(opts.backend || "cpu");
    const arch = String(opts.arch || "x64");
    return {
      ...spec,
      id: `${key}:${backend}-${arch}`,
      sources: spec.sources.map((src, i) =>
        i === 0 ? { ...src, asset: llama.assetPattern({ backend, arch }) } : src,
      ),
    };
  }
  return spec;
}

/**
 * The newest official release of one runner (`ollama`, `jan`, `gpt4all`, `koboldcpp`, `llamacpp`) or engine wheel
 * (`wheel:onnxruntime`, ...), asked from its sources at run time: `Resolved` of `pin-resolver.resolve` (version, tag, url,
 * sha256, digestSource, `action` reuse|install|update|none, notice). `opts` as for `resolve` (`root`, `installed`,
 * `fetchImpl`, `offline`, `refresh`, `runId`), plus `backend` and `arch` for a llama.cpp build other than the CPU zip and
 * `python` (`cp313`) for a wheel. The installed copy defaults to the stamp of the last install. A runner with no official
 * digest (GPT4All) is reported `first-seen` with a notice. Never throws.
 */
async function resolveRunner(id, opts = {}) {
  const spec = specFor(id, opts);
  if (!spec)
    return {
      id: String(id ?? ""),
      ok: false,
      version: null,
      tag: null,
      url: null,
      sha256: null,
      digestSource: "none",
      action: "none",
      notice: null,
      reason: `unknown runner "${String(id ?? "")}"`,
    };
  const {
    backend: _backend,
    arch: _arch,
    python: _python,
    reader: _reader,
    installed,
    ...rest
  } = opts;
  let known = installed;
  if (known === undefined) {
    const stamp = pinResolver.stampOf(spec.id, rest.root === undefined ? {} : { root: rest.root });
    known = stamp ? { version: stamp.version, sha256: stamp.sha256, path: stamp.path } : undefined;
  }
  if (known && typeof known === "object")
    known = { ...known, version: plainVersion(known.version) };
  const out = await pinResolver.resolve(spec, {
    ...rest,
    ...(known === undefined ? {} : { installed: known }),
  });
  if (out.ok && !out.sha256 && spec.digest === "first-seen")
    return {
      ...out,
      digestSource: "first-seen",
      notice: [out.notice, spec.notice || "no official digest is published for this runner"]
        .filter(Boolean)
        .join("; "),
    };
  return out;
}

module.exports = {
  MARKER,
  ENGINES,
  PINNED_WHEELS: PINNED_WHEELS_VIEW,
  WHEEL_DISTS,
  WHEEL_FEEDS,
  wheelRecord,
  bundleWheelStatus,
  resolveBundleWheels,
  closeBundle,
  wheelClosure,
  requirementWheels,
  parseRequirement,
  markerHolds,
  meetsSpec,
  bundleParts,
  onnxRuntimeBuild,
  comparePep440,
  isPrereleaseVersion,
  hashedLinesFromReport,
  wheelRowsFromReport,
  pruneWheelCache,
  parseBuildNumber,
  resolveRunner,
  resolvedLlamaPin,
  pinForTag,
  llamaDownloadPlan,
  pruneRuntimeZips,
  runtimeFromFolder,
  runtimeRecorded,
  RUNTIME_ZIP,
  PIP_BUNDLES,
  installedDists,
  bundleInstalled,
  distFilesDamaged,
  cudaPairFault,
  ortGpuFamily,
  DAMAGED_FILES_PROBE,
  SPEECH_CUDA_FAMILY,
  CUDA13_DRIVER_FLOOR,
  CUDA12_DRIVER_FLOOR,
  GPU_HEALTH_PROBE,
  gpuStackFor,
  llamaPin,
  llamaFullPin,
  engineBase,
  engineSources,
  releaseForInstall,
  releaseForStep,
  WALK_BACK_LIMIT,
  engineVersion,
  detectEngine,
  pruneOld,
  installEngine,
  installPinnedLlama,
  installOwnEngine,
  noteHealth,
  demoteFolder,
  HEALTH_FAIL_LIMIT,
  ownPin,
  readOwnRecord,
  uninstallEngine,
  wheelSources,
  planWheels,
  pypiMirrors,
  mirrorUrls,
  installPinnedWheels,
  sdPlan,
  ffmpegPlan,
};

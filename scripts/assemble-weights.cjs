#!/usr/bin/env node
/**
 * FRIDAY - assemble the three weight sets into one record.
 *
 * FRIDAY runs on three weight sets: the brain (FRIDAY Core, the chat model), the memory (FRIDAY Recall, the embedder) and
 * the voice (the ears and the speaking voice). "Assembling" them is NOT a tensor merge: they are different
 * architectures and cannot be merged. It is one named, checked record per role, written to
 *
 *   <ROOT>/models/friday-weights.json      {schema:1, assembledAt, ramGb, vramGb, tier, roles:{brain, memory, voice}}
 *
 * so the app, the Doctor and the build read one answer to "which FRIDAY weights does this PC hold". The files stay where
 * the loaders open them (voice folders keep their catalog names, the brain and the recall embedder stay under
 * `models/friday-core`); nothing is copied, moved or renamed. The FRIDAY file name of a weight (`<fridayId>--<file>`) is
 * the name the release assets carry and is written in the record as a label.
 *
 * The record is a derived view, never a second registry: the choices stay in `config/friday-core.json`,
 * `config/friday-models.json` and `electron/voice-pins.cjs` (their commits, sizes and digests are the resolver's stored answers), and the choice by this PC's TOTAL RAM and VRAM is made by
 * the selectors that exist (`friday-core.pickPair`, `pickRecall`, `voice-weights.budgetFor`). Free memory is never read.
 *
 *   * Only files that are really on disk with the pinned size are recorded. A file's SHA-256 is "verified" only when it
 *     is already known cheaply: the folder marker a verified download wrote, or an earlier record whose file has the same
 *     size and mtime. Nothing is hashed unless `FRIDAY_ASSEMBLE_HASH=1`, and then only a file that is not yet verified.
 *   * No network, no process, no download. The clock comes from `deps.now`.
 *   * The same disk gives a byte-identical record; the file is written as `.part` and renamed, and not written at all when
 *     nothing but the time would change.
 *   * A failure is a notice, never a throw. `FRIDAY_ASSEMBLE_WEIGHTS=0` skips; `FRIDAY_SETUP_STRICT=1` makes a notice
 *     that is not intentional block (`blocked`).
 *
 * `assembleWeights({ root, ramGb, vramGb, env, deps })` returns `{ rows, record, notices, blocked }`; a row is
 * `{ id, role, ok, state, line, text, notice }` (`line` plain, `text` coloured on a real console). Called from
 * scripts/prefetch-models.cjs in the `weights` phase.
 */
const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const path = require("node:path");
const electron = require("./electron-module.cjs");
const live = require("./live-console.cjs");
const bar = require("./console-bar.cjs");

const SCHEMA = 1;
const RECORD_DIR = "models";
const RECORD_FILE = "friday-weights.json";
/** A marker written by a verified download may be this much older than the file's mtime (clock and write order). */
const MARKER_SLACK_MS = 2000;
const TICK = "√";
const SEP = " · ";
/** The state of an item the setup plan left out on purpose (its reason is recorded; it never counts in "N of M"). */
const SKIPPED = "skipped-by-plan";
const ALL_LANGUAGES = ["en", "hi", "hinglish"];
const LANGUAGE_NAMES = { en: "English", hi: "Hindi", hinglish: "Hinglish" };

const ROLES = [
  { id: "brain", name: "FRIDAY Brain", pack: "brain-weights", intentional: true },
  { id: "memory", name: "FRIDAY Memory", pack: "recall-weights", intentional: true },
  { id: "voice", name: "FRIDAY Voice", pack: "voice-weights", intentional: false },
];

/** What each voice model is for: its use in the record and the languages it listens or speaks. */
const VOICE_USE = {
  "silero-vad": { use: "vad", languages: ALL_LANGUAGES },
  "smart-turn": { use: "turn", languages: ALL_LANGUAGES },
  "faster-whisper-tiny": { use: "fast", languages: ["en"] },
  "faster-whisper-base": { use: "fast", languages: ["en"] },
  "faster-whisper-small": { use: "fast", languages: ["en"] },
  "faster-whisper-medium": { use: "fast", languages: ["en"] },
  "faster-whisper-large-v3-turbo": { use: "best", languages: ALL_LANGUAGES },
  "moonshine-ear": { use: "fast", languages: ["en"] },
  "parakeet-ear": { use: "best", languages: ["en"] },
  "hindi-ear": { use: "fast", languages: ["hi"] },
  "hindi-punct": { use: "punct", languages: ["hi"] },
  "hinglish-ear": { use: "fast", languages: ["hinglish"] },
  "hinglish-ear-pro": { use: "best", languages: ["hinglish"] },
  "supertonic-3": { use: "tts", languages: ALL_LANGUAGES },
  "hindi-light-tts": { use: "tts", languages: ["hi"] },
};
/**
 * Optional ears a 16 GB PC may hold that the setup voice plan never plans (it lists no row for them on any tier; they
 * come from the Models page or a FRIDAY release). Absent from disk they are left out by the plan, not missing.
 */
const UNPLANNED_EARS = {
  "moonshine-ear": "not part of this PC's voice plan",
  "parakeet-ear": "not part of this PC's voice plan",
  "hinglish-ear-pro": "not part of this PC's voice plan",
};
/** The order voice items are listed in (the record is deterministic). */
const VOICE_ORDER = [
  "silero-vad",
  "smart-turn",
  "faster-whisper-tiny",
  "faster-whisper-base",
  "faster-whisper-small",
  "faster-whisper-medium",
  "moonshine-ear",
  "parakeet-ear",
  "hindi-ear",
  "hindi-punct",
  "hinglish-ear",
  "hinglish-ear-pro",
  "faster-whisper-large-v3-turbo",
  "supertonic-3",
  "hindi-light-tts",
];

/** Total RAM and VRAM to the tier name of the record: cpu-8, cpu-16, cpu-32 or gpu-<VRAM GB>. */
function tierOf(ramGb, vramGb) {
  if (vramGb >= 2) return `gpu-${Math.round(vramGb)}`;
  if (ramGb < 15) return "cpu-8";
  if (ramGb < 31) return "cpu-16";
  return "cpu-32";
}

function licenceClassOf(id) {
  const text = String(id || "");
  if (/^(MIT|Apache-2\.0|BSD|ISC|CC0|Unlicense)/i.test(text)) return "permissive";
  if (/^CC-BY(?!-NC)/i.test(text)) return "attribution";
  if (/nvidia/i.test(text)) return "vendor";
  return "use-restricted";
}

const round1 = (value) => Math.round(value * 10) / 10;
const norm = (p) => String(p).replace(/\\/g, "/");

function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

const takes = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;

function sha256OfFile(fs, file) {
  const hash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function statOf(fs, file) {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || (typeof st.isFile === "function" && !st.isFile())) return null;
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

/** The earlier record as `{ text, record }`, or null when it is missing, unreadable or another schema. */
function readPrior(fs, file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    const record = JSON.parse(text);
    return record && record.schema === SCHEMA && record.roles ? { text, record } : null;
  } catch {
    return null;
  }
}

/**
 * What the setup plan left out, as `Map(id -> reason)`: `deps.skipped` (`[{ id, reason }]`) when given, else the `Skipped`
 * rows of <root>/runtime/setup-plan.json (`table`, written by scripts/prefetch-models.cjs). No record: nothing was
 * skipped by the plan.
 */
function readSkips(fs, root, injected) {
  const map = new Map();
  let rows = injected;
  if (!Array.isArray(rows)) {
    try {
      const record = JSON.parse(
        fs.readFileSync(path.join(root || "", "runtime", "setup-plan.json"), "utf8"),
      );
      rows = (Array.isArray(record?.table) ? record.table : [])
        .filter((row) => row && row.item === "Skipped")
        .map((row) => ({ id: row.choice, reason: row.why }));
    } catch {
      rows = [];
    }
  }
  for (const row of rows)
    if (row && typeof row.id === "string" && row.id)
      map.set(row.id, String(row.reason || "left out by the setup plan"));
  return map;
}

/** Every file of an earlier record by `<dir>/<path>`, for the "same size and mtime, so no new check" rule. */
function priorFiles(prior) {
  const map = new Map();
  for (const role of Object.values(prior?.record?.roles || {}))
    for (const item of role?.items || [])
      for (const file of item?.files || []) map.set(`${item.dir}/${file.path}`, file);
  return map;
}

/**
 * Look at one pinned file: `{ file }` for a recorded file, `{ missing }` or `{ bad }` with the reason otherwise.
 * `want` is `{ bytes, sha256 }`; `marker` the folder marker when the folder has one.
 */
function inspectFile(ctx, spec) {
  const { abs, rel, want, marker } = spec;
  const st = statOf(ctx.fs, abs);
  if (!st) return { missing: true };
  // The pin's size and SHA-256 are the source's answer (electron/pin-resolver.cjs); a file not resolved yet cannot be vouched for.
  if (!(Number(want.bytes) > 0))
    return { bad: `${spec.name} is not resolved yet (no published size to check against)` };
  if (st.size !== want.bytes)
    return { bad: `${spec.name} has ${st.size} bytes, pinned ${want.bytes}` };
  let verified = "size";
  const earlier = ctx.prior.get(rel);
  const markerRow = marker?.files?.[spec.name];
  const markerTime = Date.parse(marker?.verifiedAt || "");
  if (
    earlier &&
    earlier.bytes === st.size &&
    earlier.mtimeMs === st.mtimeMs &&
    want.sha256 &&
    earlier.sha256 === want.sha256 &&
    /^sha256/.test(String(earlier.verified))
  ) {
    verified = earlier.verified;
  } else if (
    markerRow &&
    want.sha256 &&
    markerRow.sha256 === want.sha256 &&
    markerRow.bytes === want.bytes &&
    Number.isFinite(markerTime) &&
    st.mtimeMs <= markerTime + MARKER_SLACK_MS
  ) {
    verified = "sha256@download";
  } else if (ctx.hash && want.sha256) {
    const digest = ctx.hashFile(abs);
    if (digest !== want.sha256) return { bad: `${spec.name}: the sha256 does not match the pin` };
    verified = "sha256";
  }
  return { file: { bytes: st.size, mtimeMs: st.mtimeMs, verified } };
}

/**
 * Every id the setup plan may call one item by, the ONE place the plan's names meet the assembled items: the FRIDAY id
 * (`friday-ear-large-v3`), the catalog id (`faster-whisper-large-v3-turbo`, `faster-whisper` for large-v3), and for a
 * speech size its size name (`medium`, the id of `plan.blocked`) and its job id (`stt-medium`).
 */
function planIdsOf(ctx, head) {
  const ids = [head.fridayId, head.catalogId];
  const size = Object.keys(ctx.voice?.STT_CATALOG || {}).find(
    (key) => head.catalogId && ctx.voice.STT_CATALOG[key] === head.catalogId,
  );
  if (size) ids.push(size, `stt-${size}`);
  return ids.filter(Boolean);
}

/**
 * One item of the record from its pinned files. `files` is `[{ name, path, want, url }]`; the result keeps only the
 * files that are on disk at the pinned size, in name order, and says `ready`, `partial` or `missing`.
 */
function buildItem(ctx, head, files) {
  const recorded = [];
  const problems = [];
  for (const spec of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const found = inspectFile(ctx, {
      abs: spec.abs,
      rel: `${head.dir}/${spec.path}`,
      want: spec.want,
      marker: spec.marker,
      name: spec.name,
    });
    if (found.bad) problems.push(found.bad);
    if (!found.file) continue;
    recorded.push({
      file: `${head.fridayId}--${spec.name}`,
      path: spec.path,
      bytes: found.file.bytes,
      sha256: spec.want.sha256,
      verified: found.file.verified,
      source: spec.source || "unknown",
      url: spec.url || "",
      revision: spec.revision || "",
      mtimeMs: found.file.mtimeMs,
    });
  }
  let state = !recorded.length ? "missing" : recorded.length === files.length ? "ready" : "partial";
  // An item the plan left out and that is not on disk is not missing: it is skipped by the plan, with the reason. The
  // plan names an item by any of its ids (see planIdsOf); an optional ear the plan never plans is left out the same way.
  const skipReason =
    planIdsOf(ctx, head)
      .map((id) => ctx.skips.get(id))
      .find(Boolean) || head.unplanned;
  if (state === "missing" && skipReason) state = SKIPPED;
  return {
    item: {
      fridayId: head.fridayId,
      fridayName: head.fridayName,
      use: head.use,
      languages: head.languages,
      dir: head.dir,
      files: recorded,
      licence: head.licence,
      licenceClass: licenceClassOf(head.licence),
      state,
      ...(state === SKIPPED ? { reason: skipReason } : {}),
      ...(head.optional ? { optional: true } : {}),
    },
    problems,
  };
}

const encodePath = (file) => String(file).split("/").map(encodeURIComponent).join("/");

/** Which role of the record holds a candidate of this kind. */
const CANDIDATE_ROLE = { brain: "brain", memory: "memory", stt: "voice", tts: "voice" };

/** A candidate row with its own folder (`dir`) and a `files` list or map of `{ bytes, sha256 }`, as an item. */
function candidateRowItem(ctx, id, row, manifest) {
  const entries = Array.isArray(row.files)
    ? row.files.map((f) => [f.name, f])
    : Object.entries(row.files || {});
  const dir = String(row.dir || "");
  const files = entries.map(([name, want]) => ({
    name,
    path: name,
    abs: path.join(ctx.root, ...dir.split("/"), name),
    want: { bytes: want.bytes, sha256: want.sha256 },
    url: row.repo
      ? `https://huggingface.co/${row.repo}/resolve/${row.revision}/${encodePath(name)}`
      : "",
    revision: row.revision || "",
  }));
  const licence = row.licence?.id || row.license || manifest?.licences?.[0]?.id || "";
  return buildItem(
    ctx,
    { fridayId: id, fridayName: id, use: row.kind, languages: ALL_LANGUAGES, dir, licence },
    files,
  );
}

/**
 * The candidates of the optional fetch (`FRIDAY_SETUP_CANDIDATES=1`) that are really on disk, per role key. They are
 * recorded with state `candidate` and are never active: the role's own items decide what runs. A candidate with no file
 * on disk is not listed, and one that is already an item of its role is not repeated.
 */
function candidatesOf(ctx, roles) {
  const out = { brain: [], memory: [], voice: [] };
  const manifest = ctx.core.read(ctx.coreOpts);
  const coreDir = String(manifest?.diskDir || "models/friday-core");
  const active = new Set(
    Object.values(roles).flatMap((r) =>
      (r.items || []).flatMap((i) => (i.dir === coreDir ? [i.fridayId] : [i.fridayId, i.dir])),
    ),
  );
  const add = (kind, runner, built) => {
    const role = CANDIDATE_ROLE[kind];
    const { item } = built;
    if (
      !role ||
      item.state === "missing" ||
      item.state === SKIPPED ||
      active.has(item.fridayId) ||
      active.has(item.dir)
    )
      return;
    out[role].push({
      ...item,
      kind,
      runner: runner || "",
      fileState: item.state,
      state: "candidate",
    });
  };
  for (const v of manifest?.variants || [])
    if (v && v.candidate === true) {
      const built = coreItem(ctx, manifest, v.id, v.kind);
      if (built) add(v.kind, v.runner, built);
    }
  for (const row of manifest?.candidates?.rows || [])
    if (row && row.candidate === true)
      add(row.kind, row.runner, candidateRowItem(ctx, row.id, row, manifest));
  for (const [id, row] of Object.entries(ctx.pins?.CANDIDATES || {}))
    if (row && row.candidate === true)
      add(row.kind, row.runner, candidateRowItem(ctx, id, row, manifest));
  return out;
}

/** The Core variant (a brain or the recall embedder) as an item. */
function coreItem(ctx, manifest, variantId, use) {
  const variant = ctx.core.variantOf(manifest, variantId);
  if (!variant) return null;
  const dir = String(manifest.diskDir || "models/friday-core");
  const files = (variant.files || []).map((f) => ({
    name: f.upstream.file,
    path: f.disk,
    abs: ctx.core.diskPath(ctx.root, f.disk, ctx.coreOpts),
    want: { bytes: f.bytes, sha256: f.sha256 },
    url: f.upstream.revision
      ? `https://huggingface.co/${f.upstream.repo}/resolve/${f.upstream.revision}/${encodePath(f.upstream.file)}`
      : "",
    revision: f.upstream.revision || "",
  }));
  return buildItem(
    ctx,
    {
      fridayId: variant.fridayId,
      fridayName: variant.fridayName,
      use,
      languages: ALL_LANGUAGES,
      dir,
      licence: variant.licence?.id || "",
      optional: use === "best",
    },
    files,
  );
}

function brainRole(ctx) {
  const manifest = ctx.core.read(ctx.coreOpts);
  const pair = ctx.core.pickPair(ctx.ram, ctx.coreOpts);
  if (!manifest || !pair.ok)
    throw new Error(pair.reason || "the FRIDAY Core manifest could not be read");
  const built = [
    pair.fast ? coreItem(ctx, manifest, pair.fast, "fast") : null,
    pair.best ? coreItem(ctx, manifest, pair.best, "best") : null,
  ].filter(Boolean);
  return { built, pair };
}

function memoryRole(ctx) {
  const manifest = ctx.core.read(ctx.coreOpts);
  const pick = ctx.core.pickRecall(ctx.ram, ctx.coreOpts);
  if (!manifest || !pick.ok)
    throw new Error(pick.reason || "the FRIDAY Core manifest could not be read");
  // The embedder this PC's tier names, else another one that is whole on disk (a PC set up at another size, or by an
  // older setup that always fetched the Q8_0 file): the record says what is really there.
  const order = [pick.variant, ...manifest.variants.filter(ctx.core.isEmbedder).map((v) => v.id)];
  const tries = [...new Set(order)]
    .map((id) => coreItem(ctx, manifest, id, "embed"))
    .filter(Boolean);
  const built = [tries.find((entry) => entry.item.state === "ready") || tries[0]].filter(Boolean);
  return { built, pick };
}

/** The voice models this PC is meant to hold: the selector's install list plus the per-language extras. */
function voiceSelection(ctx) {
  const budget = ctx.voice.budgetFor(ctx.ram, null, ctx.vram, ctx.gpuInfo, {
    cpuThreads: ctx.cpuThreads,
  });
  const essential = new Set(budget.install);
  const wanted = new Set([...budget.install, "hinglish-ear"]);
  if (ctx.ram >= 15) for (const id of Object.keys(UNPLANNED_EARS)) wanted.add(id);
  else wanted.add("hindi-light-tts");
  if (budget.finalDecoder?.catalogId) wanted.add(budget.finalDecoder.catalogId);
  return { budget, essential, ids: VOICE_ORDER.filter((id) => wanted.has(id)) };
}

/** The pin of one voice registry row: `{ files: {name: {bytes, sha256}}, revision, url(name), marked, source }`. */
function voicePinOf(ctx, row, dirAbs) {
  const { voice, pins } = ctx;
  if (row.file) {
    const job = voice.pinnedJobs().find((j) => j.id === row.catalogId);
    if (!job) return null;
    return {
      files: { [row.file]: { bytes: job.bytes, sha256: job.sha256 } },
      revision: "",
      url: () => job.url || job.sources?.[0]?.url || "",
      folder: false,
    };
  }
  const hf = (repo, revision) => (name) =>
    `https://huggingface.co/${repo}/resolve/${revision}/${encodePath(name)}`;
  if (row.derivedFrom) {
    // The release holds the converted files; the community conversion is the second road. The one that is whole on
    // disk (else the one with any file) is the one the folder holds.
    const candidates = [
      voice.derivedEarPin(row.catalogId, ctx.voiceDeps),
      voice.communityEarPin(row.catalogId, ctx.voiceDeps),
    ].filter(Boolean);
    const here = (pin) =>
      Object.entries(pin.files).filter(
        ([name, f]) => statOf(ctx.fs, path.join(dirAbs, name))?.size === f.bytes,
      ).length;
    const chosen =
      candidates.find((pin) => here(pin) === Object.keys(pin.files).length) ||
      candidates.find((pin) => here(pin) > 0) ||
      candidates[0];
    if (!chosen) return null;
    const community =
      chosen === candidates[1] ||
      (candidates.length === 1 && !voice.derivedEarPin(row.catalogId, ctx.voiceDeps));
    const repo = voice.DERIVED_EARS.find((ear) => ear.catalogId === row.catalogId)?.community;
    return {
      files: chosen.files,
      revision: chosen.revision || "",
      url: community && repo ? hf(repo, chosen.revision) : () => "",
      folder: true,
    };
  }
  const pin = row.repo ? pins.pinForRepo(row.repo) : null;
  if (!pin) return null;
  return {
    files: pin.files,
    revision: pin.revision,
    url: hf(row.repo, pin.revision),
    folder: true,
  };
}

const SOURCE_OF = (voice) => ({
  [voice.RELEASE_LABEL]: "release",
  [voice.LOCAL_LABEL]: "local-bundle",
  [voice.OFFICIAL_LABEL]: "upstream",
  [voice.COMMUNITY_LABEL]: "upstream",
});

function voiceItem(ctx, id, essential) {
  const row = ctx.voice.modelRegistry().find((r) => r.catalogId === id);
  const use = VOICE_USE[id];
  if (!row || !use) return null;
  const dirAbs = path.join(ctx.root, ...row.dir);
  const pin = voicePinOf(ctx, row, dirAbs);
  const folderDir = row.file ? path.join(dirAbs) : dirAbs;
  const marker = pin?.folder ? ctx.readMarker(dirAbs) : null;
  const served = pin?.folder ? ctx.servedSource(dirAbs, pin) : "";
  const source = SOURCE_OF(ctx.voice)[served] || "unknown";
  const files = pin
    ? Object.entries(pin.files).map(([name, want]) => ({
        name,
        path: name,
        abs: path.join(folderDir, ...name.split("/")),
        want: { bytes: want.bytes, sha256: want.sha256 ? String(want.sha256).toLowerCase() : null },
        marker,
        source,
        url: pin.url(name),
        revision: pin.revision,
      }))
    : [];
  return buildItem(
    ctx,
    {
      fridayId: row.fridayId,
      catalogId: id,
      fridayName: row.fridayName,
      use: use.use,
      languages: use.languages,
      dir: row.dir.join("/"),
      licence: row.license,
      optional: !essential.has(id),
      ...(UNPLANNED_EARS[id]
        ? { unplanned: `${UNPLANNED_EARS[id]}; FRIDAY > Models downloads it` }
        : {}),
    },
    files,
  );
}

function voiceRole(ctx) {
  const selection = voiceSelection(ctx);
  const built = selection.ids.map((id) => voiceItem(ctx, id, selection.essential)).filter(Boolean);
  return { built, selection };
}

/**
 * `ready` when every planned item is, `missing` when no item holds a file, `partial` between; `skipped-by-plan` when the
 * plan left every item out. An item the plan skipped is outside the planned set.
 */
function stateOf(items) {
  const planned = items.filter((item) => item.state !== SKIPPED);
  if (items.length && !planned.length) return SKIPPED;
  if (planned.every((item) => item.state === "ready")) return "ready";
  return planned.some((item) => item.files.length) ? "partial" : "missing";
}

/** The essential items of a role (the ones whose absence is worth saying). */
const essentialOf = (items) => items.filter((item) => !item.optional && item.state !== SKIPPED);

function verifiedText(items) {
  const files = items.flatMap((item) => item.files);
  if (!files.length) return "";
  const sha = files.filter((f) => /^sha256/.test(f.verified)).length;
  if (sha === files.length) return "sha256 verified";
  if (sha === 0) return "size verified";
  return `sha256 verified for ${sha} of ${files.length} files`;
}

const sizeOf = (item) => item.files.reduce((sum, f) => sum + f.bytes, 0);

function describeItem(label, item) {
  if (item.state === SKIPPED) return `${label} ${item.fridayId} skipped by the plan`;
  return item.state === "missing"
    ? `${label} ${item.fridayId} not downloaded`
    : item.state === "partial"
      ? `${label} ${item.fridayId} incomplete`
      : `${label} ${item.fridayId} ${formatSize(sizeOf(item))}`;
}

/** The words after the role name for one role, from what was assembled. */
function summaryOf(role, parts, items) {
  if (role.id === "brain") {
    if (!items.length) {
      const tag = parts.pair?.fallback?.tag;
      return `${tag ? `small chat model ${tag} through Ollama` : "no FRIDAY Core model"}${SEP}no FRIDAY Core model fits this PC's memory`;
    }
    return items.map((item) => describeItem(item.use, item)).join(SEP);
  }
  if (role.id === "memory") {
    const quant = parts.pick?.quant ? ` (bge-m3 ${parts.pick.quant})` : "";
    return items.map((item) => `${describeItem("", item).trim()}${quant}`).join(SEP);
  }
  const ready = items.filter((item) => item.state === "ready");
  const planned = items.filter((item) => item.state !== SKIPPED);
  const skipped = items.length - planned.length;
  const heard = ALL_LANGUAGES.filter((lang) =>
    ready.some((item) => item.languages.includes(lang)),
  ).map((lang) => LANGUAGE_NAMES[lang]);
  const count =
    ready.length === planned.length
      ? `${ready.length} models`
      : `${ready.length} of ${planned.length} models`;
  const total = items.reduce((sum, item) => sum + sizeOf(item), 0);
  return [
    count,
    skipped ? `${skipped} skipped by the plan` : "",
    heard.join(", "),
    total ? formatSize(total) : "",
  ]
    .filter(Boolean)
    .join(SEP);
}

function rowOf(ctx, role, parts, items, state, problems, elapsedMs) {
  const essential = essentialOf(items);
  const ok = essential.every((item) => item.state === "ready") && !problems.length;
  const label = role.name;
  if (ok) {
    const detail = [summaryOf(role, parts, items), verifiedText(items), takes(elapsedMs)]
      .filter(Boolean)
      .join(SEP);
    const line = `${TICK} ${label}  ${detail}`;
    const text = ctx.colour
      ? `${bar.paint("32", TICK)} ${bar.paint("1", label)}  ${bar.paint("38;2;187;154;247", detail)}`
      : line;
    return { id: role.id, role: role.id, ok: true, state, line, text, notice: null };
  }
  const missing = essential.filter((item) => item.state !== "ready").map((item) => item.fridayId);
  const why = problems.length
    ? problems.join("; ")
    : `not on disk yet: ${missing.join(", ")}${
        role.intentional
          ? " (optional; FRIDAY > Models downloads it)"
          : " (setup fetches it; FRIDAY > Install Manager repairs it)"
      }`;
  const line = `[FRIDAY] note     ${label}  ${why}`;
  return {
    id: role.id,
    role: role.id,
    ok: false,
    state,
    line,
    text: line,
    notice: {
      id: `weights-${role.id}`,
      label: `${label} weights`,
      reason: why,
      intentional: role.intentional && !problems.length,
    },
  };
}

function failedRow(role, error) {
  const reason = `could not be assembled: ${error && error.message ? error.message : String(error)}`;
  const line = `[FRIDAY] note     ${role.name}  ${reason}`;
  return {
    id: role.id,
    role: role.id,
    ok: false,
    state: "missing",
    line,
    text: line,
    notice: { id: `weights-${role.id}`, label: `${role.name} weights`, reason, intentional: false },
  };
}

/**
 * Assemble the record. `deps` (all optional, for tests and callers): `fs`, `now`, `core`, `voice`, `pins`,
 * `manifest` (a Core manifest), `readMarker`, `servedSource`, `hashFile`, `gpuInfo`, `cpuThreads`, `stream`.
 */
function assembleWeights({ root, ramGb, vramGb = 0, env = process.env, deps = {} } = {}) {
  const rows = [];
  const notices = [];
  const finish = (record) => {
    for (const row of rows) if (row.notice) notices.push(row.notice);
    const strict = String(env?.FRIDAY_SETUP_STRICT || "") === "1";
    return { rows, record, notices, blocked: strict && notices.some((n) => !n.intentional) };
  };
  try {
    if (String(env?.FRIDAY_ASSEMBLE_WEIGHTS ?? "") === "0") {
      const line = "[FRIDAY] SKIP     weights: FRIDAY_ASSEMBLE_WEIGHTS=0";
      rows.push({
        id: "weights",
        role: "all",
        ok: true,
        state: "skipped",
        line,
        text: line,
        notice: null,
      });
      return finish(null);
    }
    const fs = deps.fs || nodeFs;
    const now = deps.now || Date.now;
    const started = now();
    const voice = deps.voice || electron.load("voice-weights.cjs");
    const ram = Number(ramGb) > 0 ? round1(Number(ramGb)) : 0;
    const vram = Number(vramGb) > 0 ? round1(Number(vramGb)) : 0;
    const recordFile = path.join(root || "", RECORD_DIR, RECORD_FILE);
    const prior = root ? readPrior(fs, recordFile) : null;
    const ctx = {
      root,
      fs,
      ram,
      vram,
      voice,
      core: deps.core || electron.load("friday-core.cjs"),
      pins: deps.pins || electron.load("voice-pins.cjs"),
      coreOpts: deps.manifest !== undefined ? { manifest: deps.manifest } : {},
      voiceDeps: deps.voiceDeps || {},
      gpuInfo: deps.gpuInfo || {},
      cpuThreads: deps.cpuThreads || 4,
      prior: priorFiles(prior),
      skips: readSkips(fs, root, deps.skipped),
      hash: String(env?.FRIDAY_ASSEMBLE_HASH || "") === "1" || deps.hash === true,
      hashFile: deps.hashFile || ((file) => sha256OfFile(fs, file)),
      colour: live.colorWanted(deps.stream || process.stdout, env || {}),
      readMarker:
        deps.readMarker ||
        ((dir) => (deps.pins || electron.load("voice-pins.cjs")).readMarker(dir)),
      servedSource: deps.servedSource || ((dir, pin) => voice.servedSource(dir, pin)),
    };
    const builders = { brain: brainRole, memory: memoryRole, voice: voiceRole };
    const roles = {};
    for (const role of ROLES) {
      try {
        if (!root) throw new Error("the FRIDAY folder is not known");
        if (!(ram > 0)) throw new Error("the installed memory of this PC is unknown");
        const parts = builders[role.id](ctx);
        const items = parts.built.map((entry) => entry.item);
        const problems = parts.built.flatMap((entry) => entry.problems);
        const state = stateOf(items);
        roles[role.id] = { fridayName: role.name, pack: role.pack, state, items };
        rows.push(rowOf(ctx, role, parts, items, state, problems, now() - started));
      } catch (error) {
        roles[role.id] = { fridayName: role.name, pack: role.pack, state: "missing", items: [] };
        rows.push(failedRow(role, error));
      }
    }
    try {
      const found = candidatesOf(ctx, roles);
      for (const [id, list] of Object.entries(found))
        if (list.length && roles[id]) roles[id].candidates = list;
    } catch {
      /* candidates are extra: an unreadable catalogue records none */
    }
    const record = {
      schema: SCHEMA,
      assembledAt: new Date(started).toISOString(),
      ramGb: ram,
      vramGb: vram,
      tier: tierOf(ram, vram),
      roles,
    };
    if (root) writeRecord({ fs, recordFile, record, prior, rows });
    return finish(record);
  } catch (error) {
    const reason = `could not be assembled: ${error && error.message ? error.message : String(error)}`;
    const line = `[FRIDAY] note     FRIDAY weights  ${reason}`;
    rows.push({
      id: "weights",
      role: "all",
      ok: false,
      state: "missing",
      line,
      text: line,
      notice: { id: "weights", label: "FRIDAY weights", reason, intentional: false },
    });
    return finish(null);
  }
}

/** Write the record whole or not at all, and not at all when only the time would change. */
function writeRecord({ fs, recordFile, record, prior, rows }) {
  if (prior) {
    const same =
      JSON.stringify({ ...prior.record, assembledAt: record.assembledAt }) ===
      JSON.stringify(record);
    if (same) {
      record.assembledAt = prior.record.assembledAt;
      return;
    }
  }
  const part = `${recordFile}.part`;
  try {
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(part, `${JSON.stringify(record, null, 2)}\n`);
    fs.renameSync(part, recordFile);
  } catch (error) {
    try {
      fs.rmSync(part, { force: true });
    } catch {
      /* a leftover .part is overwritten by the next run */
    }
    const reason = `${RECORD_DIR}/${RECORD_FILE} could not be written (${error && error.message ? error.message : error})`;
    const line = `[FRIDAY] note     FRIDAY weights  ${reason}`;
    rows.push({
      id: "record",
      role: "record",
      ok: false,
      state: "missing",
      line,
      text: line,
      notice: { id: "weights-record", label: "FRIDAY weights record", reason, intentional: false },
    });
  }
}

module.exports = { assembleWeights, tierOf, licenceClassOf, RECORD_FILE, SCHEMA };

#!/usr/bin/env node
/**
 * FRIDAY - regenerate the pinned llama.cpp GGUF converter record from the newest llama.cpp b-tag.
 *
 * The converter is an integrity design: config/training-envs.json `ggufConvert` pins one llama.cpp tag, the SHA-256 of
 * convert_lora_to_gguf.py, and the SHA-256 of every file of the `conversion/` and `gguf-py/gguf/` packages beside it;
 * kernel/finetune_lora.py repeats the tag, the script hash and the digest of that file list, so a job file can never
 * replace them. The kernel refuses to convert on any mismatch. Nothing here weakens that: this script only moves the
 * whole record to a newer tag, all three places at once, so they cannot drift apart.
 *
 * It is run by the owner on demand (`npm run caps:check` says when `gguf-converter-llama-tag` lifts), never by setup,
 * Doctor or the build.
 *
 *   node scripts/gguf-converter-lock.cjs                    print what the newest tag would change (writes nothing)
 *   node scripts/gguf-converter-lock.cjs --tag b12345       use that tag instead of the newest release
 *   node scripts/gguf-converter-lock.cjs --write            write config/training-envs.json and kernel/finetune_lora.py
 *   node scripts/gguf-converter-lock.cjs --root <dir>       work on another checkout (the tests use a temporary copy)
 *
 * The file list is read from the tag's own git tree (api.github.com), each file is read from raw.githubusercontent.com
 * and hashed here. After --write run `npm run test:kernel` and the setup-training tests, then review the diff.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const REPO = "ggml-org/llama.cpp";
const SCRIPT = "convert_lora_to_gguf.py";
const MANIFEST = "config/training-envs.json";
const KERNEL = "kernel/finetune_lora.py";
const TAG_PATTERN = /^b\d+$/;
const FOLDERS = ["conversion/", "gguf-py/gguf/"];
// Only the modules directly in the two packages: the converter imports `conversion` and `gguf`, never a sub-folder such
// as gguf-py/gguf/scripts/ (the stand-alone gguf tools), and the pinned list stays the flat shape the kernel and the
// setup tests expect.
const isModule = (rel) =>
  rel.endsWith(".py") &&
  FOLDERS.some((dir) => rel.startsWith(dir) && !rel.slice(dir.length).includes("/"));

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** The git blob id of a file's bytes (`sha1("blob <length>\0" + bytes)`): what the tag's own git tree lists for it. */
function gitBlobSha(bytes) {
  return crypto
    .createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`, "utf8"), bytes]))
    .digest("hex");
}

/** sha256 over the sorted `<sha>  <path>` lines: the same digest as bundle_digest() in kernel/finetune_lora.py. */
function bundleDigest(siblings) {
  const lines = Object.keys(siblings)
    .sort()
    .map((rel) => `${String(siblings[rel]).toLowerCase()}  ${rel}\n`)
    .join("");
  return sha256(Buffer.from(lines, "utf8"));
}

async function readJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

async function readBytes(fetchImpl, url) {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The newest release tag of llama.cpp (asked through the one source chain, scripts/runners-status.cjs), or throws. */
async function newestTag(fetchImpl = globalThis.fetch) {
  const tag = await require("./runners-status.cjs").newestTag(REPO, { fetchImpl });
  if (!tag) throw new Error("the newest llama.cpp release could not be read");
  if (!TAG_PATTERN.test(tag))
    throw new Error(`the newest llama.cpp release tag is not a b-tag: ${tag}`);
  return tag;
}

/** Hash the converter script and its sibling modules at `tag`; `concurrency` files are read at once. */
async function planLock({
  tag,
  fetchImpl = globalThis.fetch,
  concurrency = 8,
  now = new Date(),
} = {}) {
  const chosen = tag || (await newestTag(fetchImpl));
  if (!TAG_PATTERN.test(chosen)) throw new Error(`the tag must look like b12345, got ${chosen}`);
  const tree = await readJson(
    fetchImpl,
    `https://api.github.com/repos/${REPO}/git/trees/${chosen}?recursive=1`,
  );
  if (tree.truncated)
    throw new Error("the git tree of the tag is truncated, so the file list is not complete");
  const blobs = (tree.tree || []).filter((item) => item.type === "blob");
  if (!blobs.some((item) => item.path === SCRIPT)) throw new Error(`${chosen} has no ${SCRIPT}`);
  const wanted = blobs
    .map((item) => item.path)
    .filter(isModule)
    .sort();
  if (!wanted.length) throw new Error(`${chosen} has no conversion/ or gguf-py/gguf/ module`);
  // The bytes of raw.githubusercontent.com are only trusted when they are the blob the tag's git tree names: a stale or
  // tampered mirror answer would otherwise be pinned as the trusted digest.
  const blobOf = new Map(blobs.map((item) => [item.path, String(item.sha || "").toLowerCase()]));
  const assertBlob = (rel, bytes) => {
    if (blobOf.get(rel) !== gitBlobSha(bytes))
      throw new Error(
        `${rel} does not match the git blob the tree of ${chosen} lists, so nothing was pinned`,
      );
  };
  const raw = (rel) => `https://raw.githubusercontent.com/${REPO}/${chosen}/${rel}`;
  const siblings = {};
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const rel = wanted[next++];
      const bytes = await readBytes(fetchImpl, raw(rel));
      assertBlob(rel, bytes);
      siblings[rel] = sha256(bytes);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, wanted.length) }, worker));
  const script = await readBytes(fetchImpl, raw(SCRIPT));
  assertBlob(SCRIPT, script);
  // Every module the script imports from beside itself is in the list.
  const text = script.toString("utf8");
  for (const [pattern, marker] of [
    [/^\s*(?:from|import)\s+conversion\b/m, "conversion/__init__.py"],
    [/^\s*(?:from|import)\s+gguf\b/m, "gguf-py/gguf/__init__.py"],
  ]) {
    if (pattern.test(text) && !siblings[marker])
      throw new Error(`${SCRIPT} imports a package that has no ${marker} in the list`);
  }
  const ordered = Object.fromEntries(
    Object.keys(siblings)
      .sort()
      .map((rel) => [rel, siblings[rel]]),
  );
  return {
    tag: chosen,
    scriptSha256: sha256(script),
    scriptBytes: script.length,
    scriptBlob: blobs.find((item) => item.path === SCRIPT)?.sha || "",
    siblings: ordered,
    bundleSha256: bundleDigest(ordered),
    readOn: now.toISOString().slice(0, 10),
  };
}

/** The `"ggufConvert": {...}` block of the manifest text, indented as the file is, with the plan's pins. */
function renderManifest(text, plan) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith('  "ggufConvert": {'));
  if (start < 0) throw new Error(`${MANIFEST} has no ggufConvert block`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\},?$/.test(lines[end])) end += 1;
  if (end >= lines.length) throw new Error("the ggufConvert block never closes");
  const old = JSON.parse(
    `{${lines
      .slice(start, end + 1)
      .join("\n")
      .replace(/,$/, "")}}`,
  ).ggufConvert;
  const block = {
    tag: plan.tag,
    scriptSha256: plan.scriptSha256,
    script: old.script,
    note: old.note,
    bundleSha256: plan.bundleSha256,
    siblings: plan.siblings,
  };
  const trailing = lines[end].endsWith(",") ? "," : "";
  const body = JSON.stringify(block, null, 2)
    .split("\n")
    .map((line, at) => (at === 0 ? line : `  ${line}`))
    .join("\n");
  return [
    ...lines.slice(0, start),
    `  "ggufConvert": ${body}${trailing}`,
    ...lines.slice(end + 1),
  ].join("\n");
}

/** kernel/finetune_lora.py with the tag, the script hash and the bundle digest of the plan. */
function renderKernel(text, plan) {
  const set = (source, pattern, value) => {
    if (!pattern.test(source)) throw new Error(`${KERNEL} does not match ${pattern}`);
    return source.replace(pattern, value);
  };
  let out = set(text, /^LLAMA_CPP_TAG = "[^"]*"$/m, `LLAMA_CPP_TAG = "${plan.tag}"`);
  out = set(
    out,
    /^CONVERT_SCRIPT_SHA256: str \| None = "[0-9a-f]{64}"$/m,
    `CONVERT_SCRIPT_SHA256: str | None = "${plan.scriptSha256}"`,
  );
  out = set(
    out,
    /^CONVERT_BUNDLE_SHA256: str \| None = "[0-9a-f]{64}"$/m,
    `CONVERT_BUNDLE_SHA256: str | None = "${plan.bundleSha256}"`,
  );
  const comment = `# sha256 of ${SCRIPT} at tag ${plan.tag} (ggml-org/llama.cpp), read from raw.githubusercontent.com on\n# ${plan.readOn} (${plan.scriptBytes} bytes${plan.scriptBlob ? `, git blob ${plan.scriptBlob}` : ""});\n# written by scripts/gguf-converter-lock.cjs.\n`;
  return set(
    out,
    /# sha256 of convert_lora_to_gguf\.py at tag [\s\S]*?\n(?=CONVERT_SCRIPT_SHA256)/,
    comment,
  );
}

/** Write both files of `root`; returns what changed. Nothing is written when the plan equals what is there. */
function applyLock(root, plan) {
  const manifestFile = path.join(root, ...MANIFEST.split("/"));
  const kernelFile = path.join(root, ...KERNEL.split("/"));
  const manifestText = fs.readFileSync(manifestFile, "utf8");
  const kernelText = fs.readFileSync(kernelFile, "utf8");
  const nextManifest = renderManifest(manifestText, plan);
  const nextKernel = renderKernel(kernelText, plan);
  const changed = [];
  if (nextManifest !== manifestText) {
    fs.writeFileSync(manifestFile, nextManifest);
    changed.push(MANIFEST);
  }
  if (nextKernel !== kernelText) {
    fs.writeFileSync(kernelFile, nextKernel);
    changed.push(KERNEL);
  }
  return changed;
}

function pinnedTag(root) {
  return JSON.parse(fs.readFileSync(path.join(root, ...MANIFEST.split("/")), "utf8")).ggufConvert
    .tag;
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const out = deps.write || ((text) => process.stdout.write(text));
  const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : "");
  const root = path.resolve(arg("--root") || ROOT);
  try {
    const plan = await planLock({ tag: arg("--tag"), fetchImpl: deps.fetch || globalThis.fetch });
    const from = pinnedTag(root);
    out(
      `[FRIDAY] GGUF converter: pinned ${from}, ${plan.tag} read (${Object.keys(plan.siblings).length} module files, script sha256 ${plan.scriptSha256}).\n`,
    );
    if (!argv.includes("--write")) {
      out(
        "[FRIDAY] Nothing written. Run again with --write to record it in config/training-envs.json and kernel/finetune_lora.py.\n",
      );
      return 0;
    }
    const changed = applyLock(root, plan);
    out(
      changed.length
        ? `[FRIDAY] Wrote ${changed.join(" and ")}. Run npm run test:kernel and the setup-training tests, then review the diff.\n`
        : "[FRIDAY] Already recorded: nothing changed.\n",
    );
    return 0;
  } catch (error) {
    out(`[FRIDAY] FAIL: ${String((error && error.message) || error)}\n`);
    return 1;
  }
}

module.exports = {
  gitBlobSha,
  bundleDigest,
  planLock,
  renderManifest,
  renderKernel,
  applyLock,
  newestTag,
  main,
};

if (require.main === module) {
  main().then((code) => process.exit(code));
}

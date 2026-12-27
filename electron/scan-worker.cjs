// Runs expensive discovery outside Electron's main/UI thread.
// One worker file, one scanner for every job, so the app never spawns a second one:
//   "scan"        → the workspace folder overview shown in the UI
//   "index"       → the architecture index used by self-maintenance (a full build,
//                   reusing the stored hashes and edges when `reuse` is set)
//   "index-diff"  → the stored index against the disk at boot: one bounded walk, sizes and
//                   modified times, a rebuild only when files came or went; saves the index and
//                   answers with the change list, never the index itself
//   "search-source" → a plain-text search of FRIDAY's own source (electron/source-access.cjs)
//   "folder"      → what lies in the FRIDAY folder against the one table, and FRIDAY's own files
//                   against the record of the build (electron/folder-report.cjs)
//   "env-refresh" → the environment registry probes (many synchronous child
//                   processes: npm, Python, pip). On the main thread they
//                   froze the window into "Not Responding".
//   "env-repair"  → one registry repair, or all of them
//   "install-index" → the root index (inventory.json) read or written from the disk (electron/install-inventory.cjs)
//   "ollama-held"   → the models Ollama holds, from its own store while its server is down (electron/local-library.cjs)
//   "chat-files"    → every local GGUF model by its tag, and where its files lie (electron/chat-files.cjs)
const { parentPort, workerData } = require("node:worker_threads");

function runJob(data) {
  if (data.job === "env-refresh" || data.job === "env-repair") {
    // A worker has no Electron `app`: the main thread hands over what the
    // registry would otherwise ask Electron for.
    if (data.packaged) process.env.FRIDAY_PACKAGED_APP = JSON.stringify(data.packaged);
    if (data.resourcesPath && !process.resourcesPath) process.resourcesPath = data.resourcesPath;
    const registry = require(data.registryPath);
    if (data.job === "env-refresh") return registry.refreshRegistry();
    return data.id ? registry.repairComponent(String(data.id)) : registry.repairAll();
  }
  if (data.job === "index") {
    const archive = require("./architecture-index.cjs");
    const previous = data.reuse ? archive.loadIndex(data.root) : null;
    return archive.buildIndex(data.root, { previous });
  }
  if (data.job === "install-index") {
    const inventory = require("./install-inventory.cjs");
    return data.scan === undefined
      ? inventory.readIndex(data.root, data.options)
      : inventory.writeInventory(data.root, data.scan, data.options);
  }
  if (data.job === "ollama-held")
    return require("./local-library.cjs").ollamaHeldFromManifests(process.env);
  if (data.job === "chat-files")
    return require("./chat-files.cjs").list({ root: data.root, env: process.env });
  if (data.job === "index-diff") return diffStoredIndex(data.root);
  if (data.job === "folder") {
    const folder = require("./folder-report.cjs");
    return data.op === "repair" ? folder.repair(data) : folder.report(data);
  }
  if (data.job === "search-source") {
    return require("./source-access.cjs").searchSourceSync(data.root, data.query, data.options);
  }
  return require("./workspace.cjs").scanWorkspace(data.root);
}

/** Diff the stored index against the disk and save it when it moved. Resolves to { dirty, changes }. */
async function diffStoredIndex(root) {
  const archive = require("./architecture-index.cjs");
  const stored = archive.loadIndex(root);
  if (!stored) {
    await archive.saveIndex(archive.buildIndex(root));
    return { dirty: true, changes: [] };
  }
  const { index, changes, dirty } = archive.diffIndex(stored, root);
  if (dirty) await archive.saveIndex(index);
  return { dirty, changes: require("./folder-report.cjs").notFromUpdate(root, changes) };
}

Promise.resolve()
  .then(() => runJob(workerData))
  .then(
    (result) => parentPort?.postMessage({ ok: true, result }),
    (error) =>
      parentPort?.postMessage({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
  );

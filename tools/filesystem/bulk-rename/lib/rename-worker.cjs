// FRIDAY · tools/filesystem/bulk-rename · the regex worker
//
// Runs one find-and-replace over a list of names in a worker thread, so a pattern that backtracks for ever is ended
// from outside (worker.terminate()) and never blocks FRIDAY. It reads workerData and posts one answer.

const { parentPort, workerData } = require("node:worker_threads");

const { pattern, flags, names, replacement } = workerData;
try {
  const re = new RegExp(pattern, flags);
  parentPort.postMessage({
    ok: true,
    names: names.map((name) => name.replace(re, replacement)),
  });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: `That pattern is not valid: ${String((error && error.message) || error)}`,
  });
}

/**
 * Disk work that must not hold the window: one job at a time in a worker thread (electron/scan-worker.cjs does it).
 *
 * The thread that owns the window also answers its messages, so a walk over an install, a model store or a large JSON
 * file there is a frozen window on a PC with a slow disk or a virus scanner. The jobs share one queue, because two of
 * them may write the same file. Where no worker can be started, or it fails, the work is done in place: slower for the
 * window, never missing.
 */
const path = require("node:path");

function createDiskWorker({
  start = (workerData) => {
    const { Worker } = require("node:worker_threads");
    return new Worker(path.join(__dirname, "scan-worker.cjs"), { workerData });
  },
} = {}) {
  let queue = Promise.resolve();

  const once = (data, inPlace) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const settle = (finish) => {
        if (settled) return;
        settled = true;
        finish();
      };
      const here = () =>
        settle(() => {
          try {
            resolve(inPlace());
          } catch (error) {
            reject(error);
          }
        });
      let worker;
      try {
        worker = start(data);
      } catch {
        here();
        return;
      }
      worker.once("message", (message) =>
        message?.ok ? settle(() => resolve(message.result)) : here(),
      );
      worker.once("error", here);
      worker.once("exit", here);
    });

  return {
    /** Runs `data.job` in the worker; `inPlace` gives the same answer on this thread. */
    run(data, inPlace) {
      const job = queue.then(() => once(data, inPlace));
      queue = job.catch(() => undefined);
      return job;
    },
  };
}

module.exports = { createDiskWorker, diskWorker: createDiskWorker() };

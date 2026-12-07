/**
 * The last hardware plan, kept on disk so the first start of the local AI service already has its thread and memory
 * budget.
 *
 * The probe that learns the PC (cores, memory, the graphics card) finishes after the kernel has been started, so the
 * first spawn of every launch used to run with no plan: BLAS, ONNX and torch took every logical core while the window
 * needed some. The probe result is saved here with a fingerprint of the PC (memory and logical core count) and read
 * back, synchronously and cheaply, before the next spawn. A changed fingerprint (new RAM, another CPU, a disk moved to
 * another PC) discards it. A fresh probe still replaces it as soon as it answers.
 */
"use strict";

const VERSION = 1;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function fingerprint(os) {
  return {
    ramGb: Math.round(os.totalmem() / 1024 ** 3),
    cores: Array.isArray(os.cpus()) ? os.cpus().length : 0,
    arch: os.arch(),
  };
}

/** The saved probe result, or null when there is none, it is old, damaged or from another PC. Never throws. */
function load({ fs, file, os, now = Date.now }) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || raw.v !== VERSION || !raw.hw || !raw.hw.plan || !raw.fp) return null;
    const here = fingerprint(os);
    if (raw.fp.ramGb !== here.ramGb || raw.fp.cores !== here.cores || raw.fp.arch !== here.arch) {
      return null;
    }
    if (!(now() - Number(raw.at) < MAX_AGE_MS)) return null;
    return raw.hw;
  } catch {
    return null;
  }
}

/** Writes the probe result without blocking the loop. Resolves true when it was written. Never rejects. */
async function save({ fs, file, os, hw, now = Date.now }) {
  try {
    if (!hw || !hw.plan) return false;
    const body = JSON.stringify({ v: VERSION, at: now(), fp: fingerprint(os), hw });
    await fs.promises.mkdir(require("node:path").dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(temp, body);
    await fs.promises.rename(temp, file);
    return true;
  } catch {
    return false;
  }
}

module.exports = { load, save, fingerprint, VERSION, MAX_AGE_MS };

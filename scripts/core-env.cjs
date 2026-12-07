"use strict";
/**
 * The core budget of a child process, from the one thread rule (electron/cpu-topology.cjs coreEnv): build and pack work
 * reads `FRIDAY_BUILD_JOBS`, training setup reads `FRIDAY_TRAIN_CORES`. Both are set by the process that measured the PC
 * (build-pipeline.cjs, the desktop); a value the owner already put in the child's own variable is kept, and with no
 * measurement nothing is added (the tools then use their own defaults). Stdlib only.
 */

const count = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? String(n) : "";
};

/**
 * Variables that make compilers, pip/uv builds and packers use `FRIDAY_BUILD_JOBS` jobs: MAX_JOBS (torch extensions,
 * flash-attn style builds), CMAKE_BUILD_PARALLEL_LEVEL and UV_CONCURRENT_BUILDS. {} when the budget is not set.
 */
function buildJobsEnv(env = process.env) {
  const jobs = count(env.FRIDAY_BUILD_JOBS);
  if (!jobs) return {};
  const out = {};
  for (const key of ["MAX_JOBS", "CMAKE_BUILD_PARALLEL_LEVEL", "UV_CONCURRENT_BUILDS"])
    if (!String(env[key] ?? "").trim()) out[key] = jobs;
  return out;
}

/**
 * Variables for training setup (uv installs and builds of the training envs, and the maths libraries a first import
 * runs) from `FRIDAY_TRAIN_CORES`. {} when it is not set.
 */
function trainCoresEnv(env = process.env) {
  const cores = count(env.FRIDAY_TRAIN_CORES);
  if (!cores) return {};
  const out = {};
  for (const key of ["OMP_NUM_THREADS", "MKL_NUM_THREADS", "MAX_JOBS", "UV_CONCURRENT_BUILDS"])
    if (!String(env[key] ?? "").trim()) out[key] = cores;
  return out;
}

module.exports = { buildJobsEnv, trainCoresEnv };

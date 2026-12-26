/**
 * The one place of what other programs fetch for FRIDAY: Playwright's browser, the models of Ollama and of Hugging Face.
 * The rows are electron/friday-contract.cjs RUNTIMES (`place`, `env`, `outside`); this file decides, for this PC and this
 * moment, whether the place in the FRIDAY folder is used, and tells the program through its own variable.
 *
 * The rule, the same for each:
 *   1. a variable the owner set wins, always;
 *   2. what already lies in the FRIDAY folder is used there;
 *   3. what already lies in the program's own place on the PC is used there: never moved, never fetched twice, never removed
 *      with FRIDAY, because other programs may use it;
 *   4. nothing anywhere: FRIDAY fetches it into her folder, so it moves with it and goes with it.
 * The variables live in FRIDAY's own process and the programs she starts. Nothing is written into Windows.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const contract = require("./friday-contract.cjs");

const names = (dir) => {
  try {
    return fs.readdirSync(dir).map(String);
  } catch {
    return [];
  }
};

/** What proves that a store holds something (an empty folder, or a program's settings alone, does not). */
const HOLDS = {
  browsers: (dir) => names(dir).some((name) => /^(chromium|firefox|webkit)/.test(name)),
  "ollama-models": (dir) => names(path.join(dir, "manifests")).length > 0,
  huggingface: (dir) =>
    names(path.join(dir, "hub")).some((name) => /^models--/.test(name)) ||
    fs.existsSync(path.join(dir, "token")),
};

/** `%NAME%` of a contract row from `env`; where the program keeps it on a PC that is no Windows PC. "" when unknown. */
function outsideDir(row, { env, home, platform }) {
  if (platform !== "win32") {
    const known = {
      browsers: [".cache", "ms-playwright"],
      "ollama-models": [".ollama", "models"],
      huggingface: [".cache", "huggingface"],
    }[row.id];
    return known ? path.join(home, ...known) : "";
  }
  const text = String(row.outside?.[0] || "").replace(/%([^%]+)%/g, (_all, name) =>
    String(env[name] || (name === "USERPROFILE" ? home : "") || `%${name}%`),
  );
  return /%/.test(text) || !text ? "" : path.join(...text.split("\\"));
}

/**
 * Ollama's own Windows program starts at every sign-in and serves its own store. While it is there, a second store would hide
 * FRIDAY's models from it and they would be fetched again: its store is the one in use, also while it is still empty.
 */
function ollamaStartsItself({ env, platform }) {
  if (platform !== "win32" || !env.APPDATA) return false;
  return fs.existsSync(
    path.join(
      env.APPDATA,
      ...["Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Ollama.lnk"],
    ),
  );
}

/**
 * Where each of them lies for this PC: `[{ id, name, env, dir, where }]`, `where` = "owner" (his variable), "root" (the FRIDAY
 * folder) or "pc" (the program's own place). Reads folder names only; never throws.
 */
function toolPlaces({
  root,
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  own = {},
} = {}) {
  if (!root) return [];
  return contract.RUNTIMES.filter((row) => row.env && row.place).map((row) => {
    const set = String(env[row.env] || "").trim();
    const base = { id: row.id, name: row.name, env: row.env };
    if (set && set !== own[row.env]) return { ...base, dir: set, where: "owner" };
    const holds = HOLDS[row.id] || ((dir) => names(dir).length > 0);
    const inRoot = path.join(root, ...row.place.split("/").filter(Boolean));
    const outside = outsideDir(row, { env, home, platform });
    if (holds(inRoot)) return { ...base, dir: inRoot, where: "root" };
    if (outside && holds(outside)) return { ...base, dir: outside, where: "pc" };
    if (row.id === "ollama-models" && outside && ollamaStartsItself({ env, platform }))
      return { ...base, dir: outside, where: "pc" };
    return { ...base, dir: inRoot, where: "root" };
  });
}

/** What this process set itself, by variable: it may change it again (another FRIDAY folder), the owner's never. */
const applied = {};

/**
 * Sets the variables in `env` (this process) so that every program started from it, and every reader of the variable, uses
 * the same place. Called when the FRIDAY folder is known and again when it changes. Returns `toolPlaces`. Never throws.
 */
function applyToolPlaces({ root, env = process.env, ...options } = {}) {
  try {
    const rows = toolPlaces({ root, env, own: applied, ...options });
    for (const row of rows) {
      if (row.where === "owner") continue;
      if (row.where === "root") applied[row.env] = env[row.env] = row.dir;
      else if (applied[row.env] !== undefined && env[row.env] === applied[row.env]) {
        delete env[row.env];
        delete applied[row.env];
      }
    }
    return rows;
  } catch {
    return [];
  }
}

module.exports = { toolPlaces, applyToolPlaces, outsideDir };

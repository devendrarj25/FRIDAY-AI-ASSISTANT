// FRIDAY · tools/filesystem/backup-sync · lib/robocopy
//
// Robocopy arguments, its Unicode log parser and its exit codes (a bit field: 0-7 is success, 8 and up failed).
// Pure functions, so the tests run on fixture text on any OS.

const KINDS = {
  "new file": "new",
  newer: "newer",
  older: "older",
  changed: "changed",
  modified: "changed",
  tweaked: "changed",
  same: "same",
  "*extra file": "extra",
  "*extra dir": "extraDir",
  "new dir": "newDir",
  lonely: "new",
};

const LINE =
  /^\s*(New File|Newer|Older|Changed|Modified|Tweaked|Same|\*EXTRA File|\*EXTRA Dir|New Dir|Lonely)\s+(-?\d+)?\s+(.+?)\s*$/i;

/** One Robocopy log (with /BYTES /FP /NP /NJH /NJS) -> { counts, bytes, items:[{kind, bytes, path}] }. */
function parseLog(text, { max = 2000 } = {}) {
  const counts = {
    new: 0,
    newer: 0,
    older: 0,
    changed: 0,
    same: 0,
    extra: 0,
    extraDir: 0,
    newDir: 0,
  };
  let bytes = 0;
  const items = [];
  for (const raw of String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)) {
    const m = raw.match(LINE);
    if (!m) continue;
    const kind = KINDS[m[1].toLowerCase()];
    const size = Number(m[2] || 0);
    counts[kind] += 1;
    if (kind === "new" || kind === "newer" || kind === "changed") bytes += size;
    if (items.length < max) items.push({ kind, bytes: size, path: m[3] });
  }
  return { counts, bytes, items, truncated: items.length >= max };
}

/** What a Robocopy exit code means. */
function exitMeaning(code) {
  const n = Number(code);
  if (!Number.isInteger(n) || n < 0) return { ok: false, text: "Robocopy did not run." };
  if (n >= 16) return { ok: false, text: "Robocopy hit a fatal error (no files were copied)." };
  if (n >= 8) return { ok: false, text: "Some files could not be copied." };
  const parts = [];
  if (n & 1) parts.push("files were copied");
  if (n & 2) parts.push("extra files are at the destination");
  if (n & 4) parts.push("some files differ");
  return {
    ok: true,
    text: parts.length ? `Done: ${parts.join(", ")}.` : "Done: nothing needed copying.",
  };
}

/**
 * An exclusion Robocopy could read as one of its own switches ("/MIR", "/PURGE", "-x") or that names a drive or a
 * path outside the copy: refused, so an exclusion can never turn a backup into a deleting run.
 */
function badExclude(item) {
  return (
    /^[/-]/.test(item) || /^[\\/]{2}/.test(item) || /^[a-z]:/i.test(item) || /[\r\n"]/.test(item)
  );
}

/** Exclusions: "name/" or "name\" is a folder (/XD), anything else a file pattern (/XF). Throws on a bad one. */
function splitExcludes(list) {
  const files = [];
  const dirs = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const item = String(raw || "").trim();
    if (!item) continue;
    if (badExclude(item))
      throw new Error(
        `"${item}" cannot be an exclusion: give a file pattern (*.tmp) or a folder name ending in / (node_modules/).`,
      );
    if (/[\\/]$/.test(item)) dirs.push(item.replace(/[\\/]+$/, ""));
    else files.push(item);
  }
  return { files, dirs };
}

/** The argument list for a plan (/L), a backup (/E /XO, never deletes) or a mirror (/MIR). */
function args(mode, source, dest, { exclude = [], log } = {}) {
  const { files, dirs } = splitExcludes(exclude);
  const common = [
    "/R:1",
    "/W:1",
    "/NP",
    "/BYTES",
    "/FP",
    "/NJH",
    "/NJS",
    ...(log ? [`/UNILOG:${log}`] : []),
  ];
  const ex = [...(files.length ? ["/XF", ...files] : []), ...(dirs.length ? ["/XD", ...dirs] : [])];
  if (mode === "plan") return [source, dest, "/L", "/E", "/XO", "/NDL", ...common, ...ex];
  if (mode === "mirror") return [source, dest, "/MIR", "/MT:8", ...common, ...ex];
  return [source, dest, "/E", "/XO", "/MT:8", ...common, ...ex];
}

module.exports = { parseLog, exitMeaning, splitExcludes, badExclude, args };

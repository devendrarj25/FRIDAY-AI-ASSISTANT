// FRIDAY · tools/filesystem/code-search · lib/replace
//
// Line-by-line regex replace (the same unit grep matches on) and the unified diff of what it changes.
// Line endings are kept exactly: a CRLF file stays CRLF.

/** Apply `re` (global) with `replacement` ($1 groups allowed) to each line: { text, changes:[{line, before, after}] }. */
function replaceLines(text, re, replacement) {
  const parts = String(text).split("\n");
  const changes = [];
  const out = parts.map((raw, index) => {
    const cr = raw.endsWith("\r");
    const line = cr ? raw.slice(0, -1) : raw;
    re.lastIndex = 0;
    if (!re.test(line)) return raw;
    re.lastIndex = 0;
    const next = line.replace(re, replacement);
    if (next === line) return raw;
    changes.push({ line: index + 1, before: line, after: next });
    return cr ? `${next}\r` : next;
  });
  return { text: out.join("\n"), changes };
}

/** A unified diff (one hunk per changed line) for one file's changes. */
function unifiedDiff(file, changes, { maxLines = 400 } = {}) {
  const lines = [`--- a/${file}`, `+++ b/${file}`];
  for (const change of changes) {
    if (lines.length >= maxLines) {
      lines.push(`… ${changes.length} changed lines in all`);
      break;
    }
    const added = change.after.split("\n");
    lines.push(`@@ -${change.line},1 +${change.line},${added.length} @@`);
    lines.push(`-${change.before}`);
    for (const piece of added) lines.push(`+${piece}`);
  }
  return lines.join("\n");
}

module.exports = { replaceLines, unifiedDiff };

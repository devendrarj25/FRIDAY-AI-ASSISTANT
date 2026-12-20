// FRIDAY · tools/data/regex-lab · the evaluation worker
//
// Runs one regular expression in a worker thread, so a pattern that backtracks for ever can be stopped from the
// outside (worker.terminate()) without blocking FRIDAY's main process. It reads workerData and posts one answer.

const { parentPort, workerData } = require("node:worker_threads");

const MAX_ITEMS = 1000;

function evaluate({ op, pattern, flags, text, replacement, limit }) {
  const source = String(text ?? "");
  if (op === "test") {
    const re = new RegExp(pattern, String(flags || "").replace(/[gy]/g, ""));
    const found = re.exec(source);
    return found
      ? {
          ok: true,
          matches: true,
          match: found[0],
          index: found.index,
          groups: found.slice(1),
          named: found.groups ? { ...found.groups } : null,
        }
      : { ok: true, matches: false };
  }
  if (op === "match_all") {
    const cap = Math.max(1, Math.min(MAX_ITEMS, Number(limit) || 100));
    const re = new RegExp(pattern, String(flags || "").includes("g") ? flags : `${flags || ""}g`);
    const list = [];
    let total = 0;
    for (const found of source.matchAll(re)) {
      total += 1;
      if (list.length < cap)
        list.push({
          match: found[0],
          index: found.index,
          groups: found.slice(1),
          named: found.groups ? { ...found.groups } : null,
        });
      if (total >= cap * 10) break;
    }
    return { ok: true, count: total, matches: list, truncated: total > list.length };
  }
  if (op === "replace") {
    const global = String(flags || "").includes("g");
    let count = 0;
    const result = source.replace(new RegExp(pattern, flags || ""), (...args) => {
      count += 1;
      // Expand $1, $<name> and $& the way String.replace does, on this one match.
      const found = args[0];
      const named = typeof args[args.length - 1] === "object" ? args[args.length - 1] : null;
      const groups = args.slice(1, named ? -3 : -2);
      return String(replacement ?? "").replace(
        /\$(\$|&|\d{1,2}|<([^>]+)>)/g,
        (token, what, name) => {
          if (what === "$") return "$";
          if (what === "&") return found;
          if (name !== undefined) return named && named[name] != null ? named[name] : "";
          const index = Number(what);
          return index >= 1 && index <= groups.length ? (groups[index - 1] ?? "") : token;
        },
      );
    });
    return { ok: true, result, replaced: count, global };
  }
  if (op === "split") {
    const parts = source.split(new RegExp(pattern, flags || ""));
    return {
      ok: true,
      count: parts.length,
      parts: parts.slice(0, MAX_ITEMS),
      truncated: parts.length > MAX_ITEMS,
    };
  }
  return { ok: false, error: `Unknown regex operation "${op}".` };
}

try {
  parentPort.postMessage(evaluate(workerData || {}));
} catch (error) {
  parentPort.postMessage({ ok: false, error: String((error && error.message) || error) });
}

/** Above this many line pairs the exact comparison would take too long; the part between equal ends is then replaced. */
const MAX_PAIRS = 16_000_000;

/**
 * The line changes from `a` to `b` in order: `{ op: "remove"|"add", line, text }`, `line` counted from 1 in the first
 * text for a removal and in the second for an addition. A longest-common-subsequence diff, so order and repeats count.
 */
function changesBetween(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const n = endA - start;
  const m = endB - start;
  const changes = [];
  const remove = (i) => changes.push({ op: "remove", line: start + i + 1, text: a[start + i] });
  const add = (j) => changes.push({ op: "add", line: start + j + 1, text: b[start + j] });
  if (n * m > MAX_PAIRS) {
    for (let i = 0; i < n; i += 1) remove(i);
    for (let j = 0; j < m; j += 1) add(j);
    return { changes, exact: false };
  }
  // best[i][j]: the longest run of lines the rests of both texts share, in order.
  const width = m + 1;
  const best = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      best[i * width + j] =
        a[start + i] === b[start + j]
          ? best[(i + 1) * width + j + 1] + 1
          : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      i += 1;
      j += 1;
    } else if (j >= m || (i < n && best[(i + 1) * width + j] >= best[i * width + j + 1]))
      remove(i++);
    else add(j++);
  }
  return { changes, exact: true };
}

async function run({ left, right } = {}) {
  const a = String(left || "").split(/\r?\n/);
  const b = String(right || "").split(/\r?\n/);
  const { changes, exact } = changesBetween(a, b);
  const added = changes.filter((row) => row.op === "add").map((row) => row.text);
  const removed = changes.filter((row) => row.op === "remove").map((row) => row.text);
  return {
    ok: true,
    identical: changes.length === 0,
    added,
    removed,
    same: a.length - removed.length,
    changes,
    ...(exact
      ? {}
      : {
          note: "These texts are too long and too different to match line by line in the middle.",
        }),
  };
}
module.exports = { run };

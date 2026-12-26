// Recomputes what a paper claims from its own numbers, so "50% lower risk" gets its real size.
// Events: {"events":{"a":{"events":15,"total":100},"b":{"events":30,"total":100}}}     a = treated, b = compared with
// Means:  {"means":{"a":{"mean":52,"sd":10,"n":40},"b":{"mean":47,"sd":11,"n":38}}}
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.events && !given.means) {
  // "15 of 100 against 30 of 100"
  const pairs = [
    ...String(given.prompt).matchAll(/(\d+)\s*(?:\/|of|out of|mein se|में से)\s*(\d+)/gi),
  ].filter((match) => +match[1] <= +match[2]);
  if (pairs.length !== 2)
    stop(
      "To recompute a result I need its numbers: events and totals of both groups, or mean, sd and n of both.",
    );
  const [a, b] = pairs.map((match) => ({ events: +match[1], total: +match[2] }));
  given.events = { a, b };
}
const round = (value, digits = 4) =>
  Number.isFinite(value) ? Number(value.toPrecision(digits)) : null;
const percent = (value) => `${round(value * 100, 3)}%`;

function lnGamma(x) {
  const series = [
    76.18009172947, -86.50532032942, 24.01409824083, -1.231739572450155, 0.001208650973866,
    -0.000005395239384953,
  ];
  const base = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  const sum = series.reduce((all, part, at) => all + part / (x + 1 + at), 1.00000000019);
  return -base + Math.log((2.506628274631 * sum) / x);
}
/** The regularised incomplete beta function, by its continued fraction. */
function beta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - beta(1 - x, b, a);
  const front = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  let c = 1;
  let d = 1 / (1 - ((a + b) * x) / (a + 1));
  let sum = d;
  for (let m = 1; m < 300; m += 1) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 / (1 + even * d);
    c = 1 + even / c;
    sum *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / (1 + odd * d);
    c = 1 + odd / c;
    sum *= d * c;
    if (Math.abs(d * c - 1) < 1e-12) break;
  }
  return (front * sum) / a;
}
const pOfT = (t, df) => beta(df / (df + t * t), df / 2, 0.5);
const pOfZ = (z) => pOfT(z, 1e7);
/** The t that leaves 2.5% on each side. */
function limitOf(df) {
  let [low, high] = [0, 1000];
  for (let n = 0; n < 100; n += 1) {
    const middle = (low + high) / 2;
    if (pOfT(middle, df) > 0.05) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
const pText = (p) => (p < 0.001 ? "p below 0.001" : `p about ${round(p, 2)}`);
const whole = (value) => Number.isInteger(value) && value >= 0;

if (given.events) {
  const { a, b } = given.events;
  for (const [name, row] of [
    ["a", a],
    ["b", b],
  ])
    if (!row || !whole(row.events) || !whole(row.total) || !row.total || row.events > row.total)
      stop(`Group ${name} needs events and total as whole numbers.`);
  const [ra, rb] = [a.events / a.total, b.events / b.total];
  const difference = ra - rb;
  const error = Math.sqrt((ra * (1 - ra)) / a.total + (rb * (1 - rb)) / b.total);
  const pooled = (a.events + b.events) / (a.total + b.total);
  const p = pOfZ(difference / Math.sqrt(pooled * (1 - pooled) * (1 / a.total + 1 / b.total)) || 0);
  const out = {
    riskA: round(ra),
    riskB: round(rb),
    difference: round(difference),
    difference95: [round(difference - 1.96 * error), round(difference + 1.96 * error)],
    p: round(p, 3),
  };
  if (ra && rb) {
    const ratio = ra / rb;
    const spread = Math.sqrt(1 / a.events - 1 / a.total + 1 / b.events - 1 / b.total);
    out.ratio = round(ratio);
    out.ratio95 = [round(ratio * Math.exp(-1.96 * spread)), round(ratio * Math.exp(1.96 * spread))];
  }
  const sure = out.difference95[0] > 0 || out.difference95[1] < 0;
  if (difference) out.oneInHowMany = Math.ceil(Math.abs(1 / difference) - 1e-9);
  out.answer = `${percent(ra)} against ${percent(rb)}: ${round(Math.abs(difference) * 100, 3)} points ${difference < 0 ? "lower" : "higher"} in absolute terms${out.ratio ? ` (relative ${round(Math.abs(out.ratio - 1) * 100, 3)}% ${out.ratio < 1 ? "less" : "more"})` : ""}, about one in every ${out.oneInHowMany ?? "–"} people. ${pText(p)}; ${sure ? "the range of the difference leaves out zero" : "the range of the difference includes zero, so it may be chance"}.`;
  say(out);
} else if (given.means) {
  const { a, b } = given.means;
  for (const [name, row] of [
    ["a", a],
    ["b", b],
  ])
    if (!row || !Number.isFinite(row.mean) || !(row.sd > 0) || !(row.n > 1))
      stop(`Group ${name} needs mean, sd and n.`);
  const [va, vb] = [a.sd ** 2 / a.n, b.sd ** 2 / b.n];
  const difference = a.mean - b.mean;
  const error = Math.sqrt(va + vb);
  const t = difference / error;
  const df = (va + vb) ** 2 / (va ** 2 / (a.n - 1) + vb ** 2 / (b.n - 1));
  const pooled = Math.sqrt(((a.n - 1) * a.sd ** 2 + (b.n - 1) * b.sd ** 2) / (a.n + b.n - 2));
  const d = difference / pooled;
  const p = pOfT(t, df);
  const size = Math.abs(d);
  const range = limitOf(df) * error;
  const out = {
    difference: round(difference),
    difference95: [round(difference - range), round(difference + range)],
    t: round(t),
    df: round(df),
    p: round(p, 3),
    cohenD: round(d, 3),
    size: size < 0.2 ? "tiny" : size < 0.5 ? "small" : size < 0.8 ? "medium" : "large",
  };
  out.answer = `The groups differ by ${out.difference} (95% range ${out.difference95.join(" to ")}), a ${out.size} effect (d = ${out.cohenD}), ${pText(p)}.`;
  say(out);
} else stop("Give events and totals, or mean, sd and n, for group a and group b.");

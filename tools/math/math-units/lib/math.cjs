// FRIDAY · tools/math/math-units · lib/math
//
// Exact, offline maths: the expression evaluator (lib/expr.cjs), statistics, regression, linear systems (Gaussian
// elimination with partial pivoting), small matrix work, factors, GCD and LCM, percent change, and loan EMI and SIP
// through the existing skills/core/in-finance-calc skill and unit conversion through skills/core/ops-convert (imported,
// not copied). Currency comes from Frankfurter (central-bank reference rates, no key), cached for 6 hours and marked
// "cached" when the network is down.
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { evaluate } = require("./expr.cjs");
const { convertOwn, bytesIn, KNOWN } = require("./units.cjs");
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");

const SKILLS = path.join(__dirname, "..", "..", "..", "..", "skills", "core");
const FINANCE = path.join(SKILLS, "in-finance-calc", "skill.mjs");
const CONVERT = path.join(SKILLS, "ops-convert", "skill.mjs");
const FRANKFURTER = "https://api.frankfurter.dev/v2";
const RATE_TTL = 6 * 60 * 60 * 1000;
const EPS = 1e-12;

const tidy = (n, places = 10) => {
  if (!Number.isFinite(n)) return n;
  const f = 10 ** places;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
const nums = (list, name = "numbers") => {
  if (!Array.isArray(list) || !list.length) throw new Error(`Give ${name} as a list.`);
  const out = list.map(Number);
  if (out.some((n) => !Number.isFinite(n)))
    throw new Error(`Every one of the ${name} must be a number.`);
  return out;
};

function stats(input) {
  const xs = nums(input.numbers);
  const n = xs.length;
  const sorted = [...xs].sort((a, b) => a - b);
  const sum = xs.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const quantile = (q) => {
    const pos = (n - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };
  const counts = new Map();
  for (const x of xs) counts.set(x, (counts.get(x) || 0) + 1);
  const top = Math.max(...counts.values());
  const mode = top > 1 ? [...counts.entries()].filter(([, c]) => c === top).map(([x]) => x) : [];
  const variance = n > 1 ? xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) : 0;
  const populationVariance = xs.reduce((a, x) => a + (x - mean) ** 2, 0) / n;
  const out = {
    ok: true,
    count: n,
    sum: tidy(sum),
    mean: tidy(mean),
    median: tidy(quantile(0.5)),
    mode,
    min: sorted[0],
    max: sorted[n - 1],
    range: tidy(sorted[n - 1] - sorted[0]),
    variance: tidy(variance),
    stdev: tidy(Math.sqrt(variance)),
    populationVariance: tidy(populationVariance),
    populationStdev: tidy(Math.sqrt(populationVariance)),
    q1: tidy(quantile(0.25)),
    q3: tidy(quantile(0.75)),
    iqr: tidy(quantile(0.75) - quantile(0.25)),
  };
  out.answer = `${n} numbers: mean ${tidy(mean, 4)}, median ${out.median}, stdev ${tidy(out.stdev, 4)} (sample), min ${out.min}, max ${out.max}.`;
  return out;
}

function regression(input) {
  const x = nums(input.x, "x values");
  const y = nums(input.y, "y values");
  if (x.length !== y.length) throw new Error("x and y must have the same number of values.");
  if (x.length < 2) throw new Error("Give at least two points.");
  const kind = String(input.kind || "linear") === "exp" ? "exp" : "linear";
  if (kind === "exp" && y.some((v) => v <= 0))
    throw new Error("An exponential fit needs every y above zero.");
  const ys = kind === "exp" ? y.map(Math.log) : y;
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (x[i] - mx) * (ys[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (sxx < EPS) throw new Error("Every x is the same; no line fits.");
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy < EPS ? 1 : (sxy * sxy) / (sxx * syy);
  if (kind === "exp") {
    const a = Math.exp(intercept);
    return {
      ok: true,
      kind,
      a: tidy(a),
      b: tidy(slope),
      r2: tidy(r2, 6),
      equation: `y = ${tidy(a, 6)} · e^(${tidy(slope, 6)}x)`,
      answer: `Best exponential fit: y = ${tidy(a, 4)} · e^(${tidy(slope, 4)}x), R² ${tidy(r2, 4)}.`,
    };
  }
  return {
    ok: true,
    kind,
    slope: tidy(slope),
    intercept: tidy(intercept),
    r2: tidy(r2, 6),
    equation: `y = ${tidy(slope, 6)}x + ${tidy(intercept, 6)}`,
    answer: `Best line: y = ${tidy(slope, 4)}x + ${tidy(intercept, 4)}, R² ${tidy(r2, 4)}.`,
  };
}

const matrixOf = (a, name = "matrix") => {
  if (!Array.isArray(a) || !a.length || !a.every((row) => Array.isArray(row)))
    throw new Error(`Give the ${name} as a list of rows.`);
  const width = a[0].length;
  if (!width || a.some((row) => row.length !== width))
    throw new Error(`Every row of the ${name} needs the same length.`);
  if (a.length > 50 || width > 50) throw new Error("Keep matrices at most 50 × 50.");
  return a.map((row) => nums(row, `${name} entries`));
};

function solveLinear(input) {
  const a = matrixOf(input.a, "coefficient matrix");
  const b = nums(input.b, "right-hand side values");
  const n = a.length;
  if (a[0].length !== n) throw new Error("The coefficient matrix must be square.");
  if (b.length !== n) throw new Error("b needs one value per row.");
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1)
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < EPS)
      return {
        ok: false,
        singular: true,
        error: "The system has no single solution (the matrix is singular).",
      };
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = col + 1; r < n; r += 1) {
      const f = m[r][col] / m[col][col];
      for (let c = col; c <= n; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let s = m[r][n];
    for (let c = r + 1; c < n; c += 1) s -= m[r][c] * x[c];
    x[r] = s / m[r][r];
  }
  const solution = x.map((v) => tidy(v));
  return {
    ok: true,
    solution,
    answer: `Solution: ${solution.map((v, i) => `x${i + 1} = ${v}`).join(", ")}.`,
  };
}

function determinant(a) {
  const n = a.length;
  const m = a.map((row) => [...row]);
  let det = 1;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1)
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < EPS) return 0;
    if (pivot !== col) {
      [m[col], m[pivot]] = [m[pivot], m[col]];
      det = -det;
    }
    det *= m[col][col];
    for (let r = col + 1; r < n; r += 1) {
      const f = m[r][col] / m[col][col];
      for (let c = col; c < n; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return det;
}

function inverse(a) {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1)
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < EPS) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const p = m[col][col];
    for (let c = 0; c < 2 * n; c += 1) m[col][c] /= p;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = m[r][col];
      for (let c = 0; c < 2 * n; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row) => row.slice(n).map((v) => tidy(v)));
}

function matrix(input) {
  const op = String(input.op || "det");
  const a = matrixOf(input.a);
  if (op === "transpose") {
    const t = a[0].map((_, j) => a.map((row) => row[j]));
    return { ok: true, op, result: t, answer: `Transpose: ${JSON.stringify(t)}.` };
  }
  if (op === "multiply") {
    const b = matrixOf(input.b, "second matrix");
    if (a[0].length !== b.length)
      throw new Error("The first matrix needs as many columns as the second has rows.");
    const r = a.map((row) => b[0].map((_, j) => tidy(row.reduce((s, v, k) => s + v * b[k][j], 0))));
    return { ok: true, op, result: r, answer: `Product: ${JSON.stringify(r)}.` };
  }
  if (a.length !== a[0].length) throw new Error("The matrix must be square.");
  if (op === "det") {
    const d = tidy(determinant(a));
    return { ok: true, op, result: d, answer: `Determinant: ${d}.` };
  }
  if (op === "inverse") {
    const inv = inverse(a);
    if (!inv)
      return { ok: false, singular: true, error: "The matrix is singular, so it has no inverse." };
    return { ok: true, op, result: inv, answer: `Inverse: ${JSON.stringify(inv)}.` };
  }
  throw new Error("op must be det, inverse, transpose or multiply.");
}

function factor(input) {
  const n = Number(input.n);
  if (!Number.isSafeInteger(n) || n < 2)
    return { ok: false, error: "Give a whole number of 2 or more (up to 9007199254740991)." };
  const factors = [];
  let rest = n;
  for (const p of [2, 3]) {
    while (rest % p === 0) {
      factors.push(p);
      rest /= p;
    }
  }
  for (let d = 5; d * d <= rest; d += 6) {
    for (const p of [d, d + 2]) {
      while (rest % p === 0) {
        factors.push(p);
        rest /= p;
      }
    }
  }
  if (rest > 1) factors.push(rest);
  const powers = [];
  for (const p of factors) {
    const last = powers[powers.length - 1];
    if (last && last.prime === p) last.power += 1;
    else powers.push({ prime: p, power: 1 });
  }
  const prime = factors.length === 1;
  return {
    ok: true,
    n,
    prime,
    factors,
    powers,
    answer: prime
      ? `${n} is prime.`
      : `${n} = ${powers.map((f) => (f.power > 1 ? `${f.prime}^${f.power}` : f.prime)).join(" × ")}.`,
  };
}

function gcdLcm(input) {
  const list = nums(input.numbers);
  if (list.length < 2) throw new Error("Give at least two whole numbers.");
  if (list.some((n) => !Number.isSafeInteger(n) || n === 0))
    throw new Error("Use whole numbers other than zero.");
  const gcd2 = (a, b) => {
    let x = Math.abs(a);
    let y = Math.abs(b);
    while (y) [x, y] = [y, x % y];
    return x;
  };
  const gcd = list.reduce(gcd2);
  const lcm = list.reduce((a, b) => Math.abs((a / gcd2(a, b)) * b));
  if (!Number.isSafeInteger(lcm))
    return {
      ok: true,
      gcd,
      lcm: null,
      answer: `GCD ${gcd}; the LCM is too large to give exactly.`,
    };
  return { ok: true, gcd, lcm, answer: `GCD (HCF) ${gcd}, LCM ${lcm}.` };
}

function percentChange(input) {
  const from = Number(input.from);
  const to = Number(input.to);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error("Give both numbers.");
  if (from === 0) return { ok: false, error: "A change from zero has no percentage." };
  const pct = ((to - from) / Math.abs(from)) * 100;
  const word = pct > 0 ? "up" : pct < 0 ? "down" : "unchanged";
  return {
    ok: true,
    from,
    to,
    change: tidy(to - from),
    percent: tidy(pct, 4),
    answer:
      pct === 0
        ? `No change.`
        : `${from} → ${to}: ${word} ${tidy(Math.abs(pct), 2)}% (${tidy(to - from, 4)}).`,
  };
}

function create(deps = {}) {
  const net = deps.net || createNet({ ...deps, toolkit: "math-units" });
  const importer = deps.importSkill || ((file) => import(pathToFileURL(file).href));

  async function finance(input) {
    const skill = await importer(FINANCE);
    return skill.run({ part: "in-emi-sip", ...input });
  }

  async function emi(input) {
    const res = await finance({
      kind: "emi",
      principal: input.principal,
      rate: input.ratePct,
      months: input.months,
    });
    if (!res || !res.ok) return res;
    const { firstMonths, part, also, ...rest } = res;
    return { ...rest, schedule: (firstMonths || []).slice(0, 12) };
  }

  async function sip(input) {
    const res = await finance({
      kind: "sip",
      monthly: input.monthly,
      rate: input.ratePct,
      years: input.years,
    });
    if (!res || !res.ok) return res;
    const { part, also, ...rest } = res;
    return rest;
  }

  async function convert(input) {
    const value = Number(input.value);
    const from = String(input.from || "").trim();
    const to = String(input.to || "").trim();
    if (input.value == null || !Number.isFinite(value) || !from || !to)
      return { ok: false, error: "Give an amount, the unit it is in, and the unit you want." };
    const skill = await importer(CONVERT);
    const ask = async (part, params) => {
      const res = await skill.run({ part, ...params });
      const { part: _part, also: _also, ...rest } = res || {};
      return rest;
    };
    // Data sizes live in the size part of the same skill, which reads the wanted unit from words.
    if (bytesIn(from) && bytesIn(to)) {
      const size = await ask("ops-size-convert", { value, unit: from, prompt: `to ${to}` });
      return size.ok ? { ...size, result: tidy((value * bytesIn(from)) / bytesIn(to)) } : size;
    }
    const units = (amount, unitA, unitB) =>
      ask("ops-unit-convert", { value: amount, from: unitA, to: unitB });
    const own = await convertOwn(value, from, to, units);
    if (own) return own;
    const res = await units(value, from, to);
    if (res.ok || /^Cannot convert/.test(res.error || "")) return res;
    return { ok: false, error: `I do not know ${from} or ${to}. Units I know: ${KNOWN}.` };
  }

  const CODE = /^[A-Z]{3}$/;
  async function currency(input) {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount)) return { ok: false, error: "Give the amount." };
    const from = String(input.from || "").toUpperCase();
    const to = String(input.to || "").toUpperCase();
    if (!CODE.test(from) || !CODE.test(to))
      return { ok: false, error: "Use three-letter currency codes, like USD and INR." };
    if (from === to)
      return {
        ok: true,
        amount,
        from,
        to,
        rate: 1,
        result: amount,
        answer: `${amount} ${from} = ${amount} ${to}.`,
      };
    const res = await net.getJson(`${FRANKFURTER}/rate/${from}/${to}`, { ttlMs: RATE_TTL });
    if (!res.ok)
      return res.status === 404 || res.status === 422
        ? { ok: false, error: `Frankfurter has no rate for ${from} to ${to}.` }
        : res;
    const rate = Number(res.body && res.body.rate);
    if (!Number.isFinite(rate)) return { ok: false, error: "Frankfurter did not give a rate." };
    const result = tidy(amount * rate, 4);
    return {
      ok: true,
      amount,
      from,
      to,
      rate,
      result,
      date: (res.body && res.body.date) || null,
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true, note: "Offline: this is the last rate I had." } : {}),
      source: "Frankfurter (central-bank reference rates)",
      answer: `${amount.toLocaleString("en-IN")} ${from} ≈ ${result.toLocaleString("en-IN")} ${to} (1 ${from} = ${rate} ${to}, reference rate of ${res.body.date || "today"}${res.cached ? ", cached" : ""}).`,
    };
  }

  async function rates(input) {
    const base = String(input.base || "EUR").toUpperCase();
    if (!CODE.test(base)) return { ok: false, error: "Use a three-letter currency code." };
    const symbols = Array.isArray(input.symbols)
      ? input.symbols
          .map((s) => String(s).toUpperCase())
          .filter((s) => CODE.test(s))
          .slice(0, 40)
      : [];
    const url = `${FRANKFURTER}/rates?base=${base}${symbols.length ? `&quotes=${symbols.join(",")}` : ""}`;
    const res = await net.getJson(url, { ttlMs: RATE_TTL });
    if (!res.ok) return res;
    const rows = Array.isArray(res.body) ? res.body : [];
    const table = {};
    let date = null;
    for (const row of rows) {
      if (row && row.quote && Number.isFinite(Number(row.rate)))
        table[row.quote] = Number(row.rate);
      date = date || (row && row.date) || null;
    }
    return {
      ok: true,
      base,
      date,
      rates: table,
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true } : {}),
      source: "Frankfurter (central-bank reference rates)",
      answer: `1 ${base} = ${Object.entries(table)
        .slice(0, 8)
        .map(([q, r]) => `${r} ${q}`)
        .join(", ")}${date ? ` (${date})` : ""}.`,
    };
  }

  const sync = (fn) => async (input) => {
    try {
      return await fn(input);
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  };

  return {
    evaluate: sync((input) => {
      const value = evaluate(input.expression);
      return {
        ok: true,
        expression: input.expression,
        value: tidy(value, 12),
        answer: `${input.expression} = ${tidy(value, 10)}`,
      };
    }),
    stats: sync(stats),
    regression: sync(regression),
    solve_linear: sync(solveLinear),
    matrix: sync(matrix),
    factor: sync(factor),
    gcd_lcm: sync(gcdLcm),
    percent_change: sync(percentChange),
    emi: sync(emi),
    sip: sync(sip),
    convert: sync(convert),
    currency: sync(currency),
    rates: sync(rates),
  };
}

module.exports = {
  create,
  stats,
  regression,
  solveLinear,
  matrix,
  factor,
  gcdLcm,
  percentChange,
  FRANKFURTER,
};

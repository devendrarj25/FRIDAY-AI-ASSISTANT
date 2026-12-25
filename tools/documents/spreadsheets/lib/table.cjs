// FRIDAY · tools/documents/spreadsheets · lib/table
//
// Table maths over a sheet grid whose first row is the header: find a column, describe it, filter, pivot and find
// duplicate rows. Pure functions.

const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const { colIndex } = require(path.join(ELECTRON, "xlsx-book.cjs"));

/** A column by header name (case and spacing ignored) or by letter ("C"): its index, or -1. */
function findColumn(header, column) {
  const want = String(column == null ? "" : column).trim();
  if (!want) return -1;
  const norm = (v) =>
    String(v == null ? "" : v)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  const byName = header.findIndex((h) => norm(h) === norm(want));
  if (byName >= 0) return byName;
  if (/^[A-Z]{1,3}$/i.test(want)) {
    const i = colIndex(want);
    if (i >= 0) return i;
  }
  return -1;
}

/** A cell as a number: 1,234.50, ₹ 99, Rs. 99, 12%, १०० and (5) all count; anything else is NaN. */
function toNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "boolean" || value == null) return NaN;
  let t = String(value)
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .trim();
  if (!t) return NaN;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  t = t.replace(/^([-+]?)\s*(?:rs\.?|inr)\s*/i, "$1").replace(/[,\s₹$€£¥%]|\/-$/g, "");
  if (!/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(t)) return NaN;
  const n = Number(t);
  return negative ? -n : n;
}

const isEmpty = (v) => v === "" || v == null;
const round = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

function stats(values) {
  const nums = values.map(toNumber).filter(Number.isFinite);
  const empty = values.filter(isEmpty).length;
  if (!nums.length) {
    // A date column has no sum or mean; ISO text sorts as dates do.
    const dates = values.filter((v) => /^\d{4}-\d{2}-\d{2}(T|$)/.test(String(v))).sort();
    return {
      count: values.length - empty,
      numeric: 0,
      empty,
      ...(dates.length
        ? { dates: dates.length, earliest: dates[0], latest: dates[dates.length - 1] }
        : {}),
    };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const sum = nums.reduce((s, n) => s + n, 0);
  const mean = sum / nums.length;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const variance =
    nums.length > 1 ? nums.reduce((s, n) => s + (n - mean) ** 2, 0) / (nums.length - 1) : 0;
  return {
    count: values.length - empty,
    numeric: nums.length,
    empty,
    sum: round(sum),
    mean: round(mean),
    median: round(median),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    stdev: round(Math.sqrt(variance)),
  };
}

/** Does `cell` pass `op value`? Numbers compare as numbers when both sides are numbers, text compares case-blind. */
function test(cell, op, value) {
  const a = toNumber(cell);
  const b = toNumber(value);
  const numeric = Number.isFinite(a) && Number.isFinite(b);
  const sa = String(cell == null ? "" : cell)
    .trim()
    .toLowerCase();
  const sb = String(value == null ? "" : value)
    .trim()
    .toLowerCase();
  switch (op) {
    case "eq":
      return numeric ? a === b : sa === sb;
    case "ne":
      return numeric ? a !== b : sa !== sb;
    case "gt":
      return numeric ? a > b : sa > sb;
    case "lt":
      return numeric ? a < b : sa < sb;
    case "contains":
      return sa.includes(sb);
    default:
      return false;
  }
}

/** Group rows by one column and aggregate another: [{key, value, rows}] sorted by key. */
function pivot(data, keyIndex, valueIndex, agg) {
  const groups = new Map();
  for (const row of data) {
    const key = String(row[keyIndex] == null ? "" : row[keyIndex]).trim() || "(blank)";
    const g = groups.get(key) || { rows: 0, nums: [] };
    g.rows += 1;
    const n = toNumber(row[valueIndex]);
    if (Number.isFinite(n)) g.nums.push(n);
    groups.set(key, g);
  }
  const out = [];
  for (const [key, g] of groups) {
    let value = null;
    if (agg === "count") value = g.rows;
    else if (g.nums.length) {
      if (agg === "sum") value = g.nums.reduce((s, n) => s + n, 0);
      else if (agg === "mean") value = g.nums.reduce((s, n) => s + n, 0) / g.nums.length;
      else if (agg === "min") value = g.nums.reduce((m, n) => (n < m ? n : m), Infinity);
      else if (agg === "max") value = g.nums.reduce((m, n) => (n > m ? n : m), -Infinity);
    }
    out.push({ key, value: value == null ? null : round(value), rows: g.rows });
  }
  const numericKeys = out.every((r) => Number.isFinite(toNumber(r.key)));
  out.sort((x, y) =>
    numericKeys ? toNumber(x.key) - toNumber(y.key) : x.key.localeCompare(y.key),
  );
  return out;
}

/** Rows that repeat on the given columns (all columns when none): groups with their sheet row numbers. */
function duplicates(data, indices, firstRowNumber = 2) {
  const seen = new Map();
  data.forEach((row, i) => {
    const key = JSON.stringify(
      (indices.length ? indices : row.map((_, k) => k)).map((k) =>
        String(row[k] == null ? "" : row[k])
          .trim()
          .toLowerCase(),
      ),
    );
    const list = seen.get(key) || [];
    list.push(i + firstRowNumber);
    seen.set(key, list);
  });
  const groups = [...seen.entries()]
    .filter(([, rows]) => rows.length > 1)
    .map(([key, rows]) => ({
      values: JSON.parse(key),
      count: rows.length,
      rows: rows.slice(0, 50),
    }))
    .sort((a, b) => b.count - a.count);
  return { groups, extraRows: groups.reduce((s, g) => s + g.count - 1, 0) };
}

module.exports = { findColumn, toNumber, stats, test, pivot, duplicates };

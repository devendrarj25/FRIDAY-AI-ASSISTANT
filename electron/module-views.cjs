// FRIDAY · a module's answer as something to look at.
//
// A manifest describes its views as data (module-manifest.cjs). Here they meet an answer and the module's saved records
// and become plain view models, tiles, tables, charts, texts and forms, which the page draws with the app's own
// components. A model holds text and numbers only. An answer whose module describes no view for it still gets one:
// its plain values as tiles, its lists as tables.
"use strict";

const { titled } = require("./module-manifest.cjs");

const MAX_ROWS = 500;
const MAX_POINTS = 60;
const MAX_COLUMNS = 8;
const MAX_CELL = 400;
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The value at a dotted path, or undefined. */
function at(value, source) {
  let here = value;
  for (const part of String(source).split(".")) {
    if (here === null || typeof here !== "object" || !Object.hasOwn(here, part)) return undefined;
    here = here[part];
  }
  return here;
}

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
function bytesText(value) {
  let size = Math.abs(value);
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const shown = unit && size < 100 ? size.toFixed(1).replace(/\.0$/, "") : String(Math.round(size));
  return `${value < 0 ? "-" : ""}${shown} ${UNITS[unit]}`;
}

const numberText = (value, digits = 2) =>
  new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits }).format(value);

function durationText(ms) {
  if (Math.abs(ms) < 1000) return `${Math.round(ms)} ms`;
  const total = Math.round(ms / 1000);
  const parts = [
    [Math.floor(total / 86400), "d"],
    [Math.floor((total % 86400) / 3600), "h"],
    [Math.floor((total % 3600) / 60), "min"],
    [total % 60, "s"],
  ].filter(([count]) => count);
  return (
    parts
      .slice(0, 2)
      .map(([count, unit]) => `${count} ${unit}`)
      .join(" ") || "0 s"
  );
}

/** A value as the owner reads it. A date keeps the day and clock it was written with; no time zone is guessed. */
function show(value, format) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value))
    return value
      .slice(0, 12)
      .map((entry) => show(entry))
      .concat(value.length > 12 ? [`and ${value.length - 12} more`] : [])
      .join(", ")
      .slice(0, MAX_CELL);
  if (typeof value === "object") return JSON.stringify(value).slice(0, MAX_CELL);
  const number = typeof value === "number" ? value : NaN;
  if (Number.isFinite(number)) {
    if (format === "bytes") return bytesText(number);
    if (format === "percent") return `${numberText(number, 1)}%`;
    if (format === "money") return `${number < 0 ? "-" : ""}₹${numberText(Math.abs(number))}`;
    if (format === "duration") return durationText(number);
    if (format === "date" || format === "datetime") {
      const iso = new Date(number);
      if (!Number.isNaN(iso.getTime()))
        return format === "date" ? iso.toISOString().slice(0, 10) : isoText(iso.toISOString());
    }
    return format === "text" ? String(number) : numberText(number);
  }
  if (format === "date") return String(value).slice(0, 10);
  if (format === "datetime") return isoText(String(value));
  return String(value).slice(0, MAX_CELL);
}
const isoText = (value) =>
  value.replace("T", " ").replace(/:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/, "");

/** `Read {fileCount} files ({bytes:bytes})` filled from the answer. */
const fill = (template, value) =>
  template.replace(/\{([\w$.-]+)(?::(\w+))?\}/g, (_all, source, format) =>
    show(at(value, source), format),
  );

function rowsOf(list) {
  if (isPlain(list)) return Object.entries(list).map(([name, value]) => ({ name, value }));
  return (Array.isArray(list) ? list : []).map((row) => (isPlain(row) ? row : { value: row }));
}

function columnsFor(rows, declared, fields) {
  if (declared?.length) return declared;
  if (fields)
    return Object.entries(fields)
      .slice(0, MAX_COLUMNS)
      .map(([key, field]) => ({
        key,
        label: field.label,
        ...(field.format
          ? { format: field.format }
          : ["date", "datetime"].includes(field.type)
            ? { format: field.type }
            : {}),
      }));
  const keys = [];
  for (const row of rows.slice(0, 50))
    for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  return keys.slice(0, MAX_COLUMNS).map((key) => ({ key, label: titled(key), ...guess(key) }));
}

/** The format a plain name calls for when a view does not say one. */
function guess(name) {
  if (/(?:^|[a-z])bytes$/i.test(name)) return { format: "bytes" };
  if (/(?:Ms|_ms)$/.test(name)) return { format: "duration" };
  if (/percent$/i.test(name)) return { format: "percent" };
  return {};
}

function table(view, list, fields) {
  const all = rowsOf(list);
  const rows = all.slice(0, MAX_ROWS);
  const columns = columnsFor(rows, view.columns, fields).map((column) => ({
    ...column,
    align:
      column.align ||
      (rows.length && rows.every((row) => typeof at(row, column.key) === "number")
        ? "right"
        : "left"),
  }));
  return {
    id: view.id,
    type: "table",
    title: view.title || "",
    columns,
    cells: rows.map((row) => columns.map((column) => show(at(row, column.key), column.format))),
    total: all.length,
    ...(all.length > rows.length ? { cut: true } : {}),
    empty: view.empty || "Nothing to show.",
    ...(view.collection
      ? { collection: view.collection, keys: rows.map((row) => String(row[view.keyField] ?? "")) }
      : {}),
  };
}

function chart(view, list) {
  const points = rowsOf(list)
    .map((row) => ({ label: show(at(row, view.x)), value: Number(at(row, view.y)) }))
    .filter((point) => Number.isFinite(point.value));
  return {
    id: view.id,
    type: "chart",
    kind: view.kind,
    title: view.title || "",
    points: points
      .slice(0, MAX_POINTS)
      .map((point) => ({ ...point, text: show(point.value, view.format) })),
    total: points.length,
    empty: view.empty || "Nothing to show.",
  };
}

/** Views for an answer its module describes none for: a text, tiles of the plain values, a table for each list. */
function automatic(value) {
  if (typeof value === "string" && value)
    return [{ id: "text", type: "text", title: "", text: value }];
  if (Array.isArray(value)) return [table({ id: "rows", title: "Result" }, value)];
  if (!isPlain(value)) return [];
  const tiles = [];
  const rest = [];
  for (const [name, entry] of Object.entries(value)) {
    if (["ok", "dryRun"].includes(name) || entry === null || entry === undefined || entry === "")
      continue;
    if (Array.isArray(entry)) rest.push(table({ id: name, title: titled(name) }, entry));
    else if (isPlain(entry)) {
      if (Object.keys(entry).length) rest.push(table({ id: name, title: titled(name) }, entry));
    } else if (typeof entry === "string" && (entry.length > 120 || entry.includes("\n")))
      rest.push({ id: name, type: "text", title: titled(name), text: entry });
    else tiles.push({ label: titled(name), value: entry, text: show(entry, guess(name).format) });
  }
  return [
    ...(tiles.length
      ? [{ id: "values", type: "tiles", title: "", tiles: tiles.slice(0, 12) }]
      : []),
    ...rest,
  ];
}

/**
 * The view models of one moment: `{ action, value, data }`. Without an `action` only the views that are always there,
 * the forms and the saved records; with one, those of its answer.
 */
function resolveViews(manifest, { action = "", value = null, data = {} } = {}) {
  const out = [];
  let own = 0;
  for (const view of manifest.views) {
    if (view.type === "form") {
      const meant = manifest.actions[view.action];
      if (!action)
        out.push({
          id: view.id,
          type: "form",
          title: view.title || meant.title,
          action: view.action,
          summary: meant.summary,
          risk: meant.risk,
          params: meant.params,
          example: meant.example,
          submit: view.submit || meant.title,
        });
      continue;
    }
    if (view.action && view.action !== action) continue;
    const stored = /^data:(.+)$/.exec(view.source || "");
    if (!view.action && !stored && view.type !== "tiles" && !view.text) continue;
    if (action && !view.action) continue;
    if (view.action) own += 1;
    if (view.type === "table") {
      const collection = stored ? manifest.data[stored[1]] : null;
      out.push(
        table(
          collection ? { ...view, collection: stored[1], keyField: collection.key } : view,
          stored ? data[stored[1]] : at(value, view.source),
          collection?.fields,
        ),
      );
    } else if (view.type === "chart")
      out.push(chart(view, stored ? data[stored[1]] : at(value, view.source)));
    else if (view.type === "tiles") {
      const tiles = view.tiles.map((tile) => {
        const count = /^data:(.+)$/.exec(tile.value);
        const found = count ? (data[count[1]] || []).length : at(value, tile.value);
        return {
          label: tile.label,
          value: typeof found === "object" && found !== null ? null : (found ?? null),
          text: show(found, tile.format) || "–",
        };
      });
      out.push({ id: view.id, type: "tiles", title: view.title || "", tiles });
    } else {
      const shown = view.text ? fill(view.text, value) : show(at(value, view.source), "text");
      const whole = view.text ? shown : at(value, view.source);
      const body = typeof whole === "string" ? whole : shown;
      if (body) out.push({ id: view.id, type: "text", title: view.title || "", text: body });
    }
  }
  if (action && !own) out.push(...automatic(value));
  // A mini app without a form of its own still shows one: the first thing it can do.
  if (!action && !out.some((view) => view.type === "form"))
    for (const meant of Object.values(manifest.actions).slice(0, 1))
      out.unshift({
        id: "form",
        type: "form",
        title: meant.title,
        action: meant.name,
        summary: meant.summary,
        risk: meant.risk,
        params: meant.params,
        example: meant.example,
        submit: meant.title,
      });
  return out;
}

module.exports = { resolveViews, show };

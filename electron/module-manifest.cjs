// FRIDAY · what a module says about itself.
//
// A module is a ready-made mini app: its own form, its own saved data and its own report view, built from Python or
// JavaScript code. Its manifest (modules/<segment>/<slug>/manifest.json) is data only. This file reads any manifest,
// an old one included, into one checked shape:
//
//   actions   what it does, each with typed parameters, a tier, an example and the words that ask for it. A `preview`
//             shows, an `apply` changes something and names the preview that goes before it.
//   data      its own records: named collections with fields, kept by FRIDAY (module-data.cjs).
//   views     how an answer is shown: form, tiles, table, chart, text. Described as data and drawn by the app's own
//             components, so a module never brings HTML, CSS or a component of its own.
//
// Nothing here throws. A part that cannot be used is left out and named in `problems`, which the check reports.
"use strict";

const RISK_RANK = { safe: 0, write: 1, exec: 2 };
const NAME = /^[a-z][a-z0-9_]{0,47}$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FUNCTION = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;
const SOURCE = /^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+){0,7}$/;
const VIEW_TYPES = new Set(["form", "tiles", "table", "chart", "text"]);
const CHART_KINDS = new Set(["bar", "line", "pie"]);
const FORMATS = new Set([
  "text",
  "number",
  "bytes",
  "percent",
  "money",
  "date",
  "datetime",
  "duration",
  "bool",
]);
const FIELD_TYPES = new Set([
  "string",
  "text",
  "number",
  "integer",
  "boolean",
  "date",
  "datetime",
  "list",
  "object",
]);
const PARAM_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
/** Parameters that name a place on the PC; the host checks each against the folders the owner allows. */
const PATH_FORMATS = new Set(["file", "folder", "save"]);
const MAX_ACTIONS = 24;
const MAX_VIEWS = 40;
const MAX_COLLECTIONS = 12;
const MAX_RECORDS = 5000;
const MARKUP = /<\/?[a-z][^>]*>/i;

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value, limit = 400) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
const words = (value, limit = 60) =>
  (Array.isArray(value) ? value : [])
    .map((entry) => text(entry, 160))
    .filter(Boolean)
    .slice(0, limit);
const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const maxRisk = (...tiers) =>
  tiers.reduce(
    (top, tier) => ((RISK_RANK[tier] ?? 2) > RISK_RANK[top] ? tierOf(tier) : top),
    "safe",
  );
const tierOf = (tier) => (Object.hasOwn(RISK_RANK, tier) ? tier : "exec");
/** `disk-usage` or `diskUsage` as a title: "Disk usage". */
const titled = (name) => {
  const plain = String(name || "")
    .split("/")
    .pop()
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

/** The highest tier a module's declared permissions call for. */
function permissionRisk(permissions) {
  const list = (Array.isArray(permissions) ? permissions : []).map(String);
  if (list.some((one) => /shell|process\.|spawn|exec|\.cmd|native/i.test(one))) return "exec";
  if (list.some((one) => /fs\.write|filesystem\.write|files\.write|^write$|^delete$/i.test(one)))
    return "write";
  return "safe";
}

/* ---------------------------------------------------------------- params */

/** What a bare parameter name means when an old manifest or signature says no more. */
function guessFormat(name) {
  if (/^(?:folder|dir|directory|root)$/i.test(name)) return "folder";
  if (/^(?:path|file|left|right|source|input)$/i.test(name)) return "file";
  return undefined;
}

function cleanParam(name, raw, where, problems) {
  const given = isPlain(raw) ? raw : {};
  const type = PARAM_TYPES.has(given.type) ? given.type : "string";
  if (given.type !== undefined && !PARAM_TYPES.has(given.type))
    problems.push(`${where}.${name} has the unknown type "${String(given.type).slice(0, 30)}"`);
  const out = { ...copy(given), type };
  if (type === "string") {
    if (typeof out.format !== "string") delete out.format;
  } else delete out.format;
  if (out.description !== undefined) out.description = text(out.description, 300);
  if (out.title !== undefined) out.title = text(out.title, 80);
  return out;
}

function cleanParams(raw, where, problems) {
  const given = isPlain(raw) ? raw : {};
  const listed = isPlain(given.properties) ? given.properties : {};
  const properties = {};
  for (const [name, schema] of Object.entries(listed)) {
    if (!FIELD.test(name) || name === "action" || name === "__proto__") {
      problems.push(`${where} has a parameter that cannot be used: "${name.slice(0, 40)}"`);
      continue;
    }
    properties[name] = cleanParam(name, schema, where, problems);
  }
  const required = (Array.isArray(given.required) ? given.required : [])
    .map(String)
    .filter((name) => {
      if (Object.hasOwn(properties, name)) return true;
      problems.push(`${where} requires "${name}", which is not one of its parameters`);
      return false;
    });
  return {
    type: "object",
    additionalProperties: false,
    required: [...new Set(required)],
    properties,
  };
}

/**
 * The parameters of a Python `run(tools, path: str, limit: int = 20)`, read from its first line. Only for a manifest
 * that declares none.
 */
function signatureParams(source, fn = "run") {
  const match = new RegExp(`(?:async\\s+)?def\\s+${fn}\\s*\\(([^)]*)\\)`).exec(
    String(source || ""),
  );
  const properties = {};
  const required = [];
  if (!match) return { properties, required };
  for (const part of match[1].split(",")) {
    const row = /^\s*([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*(?:=\s*(.+?))?\s*$/.exec(part);
    if (!row || ["self", "tools", "kwargs"].includes(row[1])) continue;
    const [, name, hint = "", value] = row;
    const type = /\bint\b/.test(hint)
      ? "integer"
      : /\bfloat\b/.test(hint)
        ? "number"
        : /\bbool\b/.test(hint)
          ? "boolean"
          : /\blist\b/i.test(hint)
            ? "array"
            : /\bdict\b/i.test(hint)
              ? "object"
              : "string";
    const schema = { type };
    if (type === "string" && guessFormat(name)) schema.format = guessFormat(name);
    if (value === undefined) required.push(name);
    else {
      const quoted = /^(["'])(.*)\1$/.exec(value);
      if (quoted) schema.default = quoted[2];
      else if (/^(?:True|False)$/.test(value)) schema.default = value === "True";
      else if (Number.isFinite(Number(value))) schema.default = Number(value);
    }
    properties[name] = schema;
  }
  return { properties, required };
}

/* --------------------------------------------------------------- actions */

function cleanAction(name, raw, base, problems) {
  const where = `action "${name}"`;
  const declared = raw.risk === undefined || raw.risk === "" ? base.risk : tierOf(raw.risk);
  const network = raw.network === true || (raw.network === undefined && base.network);
  const fn = typeof raw.function === "string" && FUNCTION.test(raw.function) ? raw.function : name;
  const out = {
    name,
    title: text(raw.title, 80) || titled(name),
    summary: text(raw.summary || raw.description, 300) || base.summary,
    risk: declared,
    params: cleanParams(raw.params, where, problems),
    example: isPlain(raw.example) ? copy(raw.example) : {},
    phrases: words(raw.phrases),
    keywords: words(raw.keywords),
    function: fn,
    network,
    ...(raw.private === true ? { private: true } : {}),
    ...(typeof raw.preview === "string" ? { preview: raw.preview } : {}),
    ...(isPlain(raw.preset) ? { preset: copy(raw.preset) } : {}),
    ...(Number(raw.timeoutMs) > 0
      ? { timeoutMs: Math.min(Math.max(Number(raw.timeoutMs), 1000), 600_000) }
      : {}),
  };
  if (raw.example === undefined && out.params.required.length)
    problems.push(`${where} needs an example of its parameters`);
  return out;
}

function legacyActions(raw, source, base) {
  const read = signatureParams(source);
  const names = Object.keys(read.properties);
  if (!names.length)
    for (const name of (Array.isArray(raw.inputs) ? raw.inputs : []).map(String))
      if (FIELD.test(name))
        read.properties[name] = {
          type: "string",
          ...(guessFormat(name) ? { format: guessFormat(name) } : {}),
        };
  const { apply, ...rest } = read.properties;
  const shared = { summary: base.summary, function: "run" };
  const params = { required: read.required.filter((name) => name !== "apply"), properties: rest };
  const example = Object.fromEntries(
    Object.entries(rest)
      .filter(([, schema]) => schema.default !== undefined)
      .map(([name, schema]) => [name, schema.default]),
  );
  // An old pack that writes only when `apply` is said: seeing first and changing after are two actions.
  if (apply && base.risk === "write")
    return {
      preview: {
        ...shared,
        title: "Preview",
        risk: "safe",
        params,
        example,
        preset: { apply: false },
      },
      apply: {
        ...shared,
        title: "Apply",
        risk: "write",
        params: copy(params),
        example,
        preview: "preview",
        preset: { apply: true },
      },
    };
  return {
    run: {
      ...shared,
      title: "Run",
      risk: base.risk,
      params: { ...params, properties: read.properties },
      example,
    },
  };
}

/* ------------------------------------------------------------------ data */

function cleanData(raw, problems) {
  const out = {};
  if (raw === undefined || raw === null) return out;
  if (!isPlain(raw)) {
    problems.push("`data` must be an object of collections");
    return out;
  }
  for (const [name, given] of Object.entries(raw)) {
    if (!NAME.test(name) || !isPlain(given) || Object.keys(out).length >= MAX_COLLECTIONS) {
      problems.push(`the collection "${name.slice(0, 40)}" cannot be used`);
      continue;
    }
    const fields = {};
    for (const [key, field] of Object.entries(isPlain(given.fields) ? given.fields : {})) {
      if (!FIELD.test(key) || key === "__proto__" || !isPlain(field)) {
        problems.push(`the field "${key.slice(0, 40)}" of ${name} cannot be used`);
        continue;
      }
      if (field.type !== undefined && !FIELD_TYPES.has(field.type))
        problems.push(
          `the field ${name}.${key} has the unknown type "${String(field.type).slice(0, 30)}"`,
        );
      fields[key] = {
        type: FIELD_TYPES.has(field.type) ? field.type : "string",
        label: text(field.label || field.title, 80) || titled(key),
        ...(FORMATS.has(field.format) ? { format: field.format } : {}),
        ...(Array.isArray(field.enum) ? { enum: field.enum.slice(0, 60).map(copy) } : {}),
        ...(field.required === true ? { required: true } : {}),
      };
    }
    if (!Object.keys(fields).length) problems.push(`the collection "${name}" declares no fields`);
    out[name] = {
      title: text(given.title, 80) || titled(name),
      key: typeof given.key === "string" && FIELD.test(given.key) ? given.key : "id",
      limit: Math.min(Math.max(Math.trunc(Number(given.limit)) || 1000, 1), MAX_RECORDS),
      ...(given.full === "drop-oldest" ? { full: "drop-oldest" } : {}),
      ...(given.private === true ? { private: true } : {}),
      // Made-up records the check runs with, so an action that needs one has it.
      ...(Array.isArray(given.sample)
        ? { sample: given.sample.filter(isPlain).slice(0, 20).map(copy) }
        : {}),
      fields,
    };
  }
  return out;
}

/* ----------------------------------------------------------------- views */

function cleanColumns(raw, where, problems) {
  return (Array.isArray(raw) ? raw : [])
    .map((column) => (typeof column === "string" ? { key: column } : column))
    .filter((column) => {
      if (isPlain(column) && SOURCE.test(String(column.key || ""))) return true;
      problems.push(`${where} has a column without a usable key`);
      return false;
    })
    .slice(0, 20)
    .map((column) => ({
      key: String(column.key),
      label: text(column.label, 80) || titled(column.key.split(".").pop()),
      ...(FORMATS.has(column.format) ? { format: column.format } : {}),
      ...(["left", "right", "center"].includes(column.align) ? { align: column.align } : {}),
    }));
}

function cleanViews(raw, actions, data, problems) {
  const out = [];
  const used = new Set();
  for (const given of Array.isArray(raw) ? raw.slice(0, MAX_VIEWS) : []) {
    if (!isPlain(given)) continue;
    const id = text(given.id, 48) || `view${out.length + 1}`;
    const where = `view "${id}"`;
    if (!VIEW_TYPES.has(given.type)) {
      problems.push(
        `${where} is a "${String(given.type).slice(0, 30)}": use ${[...VIEW_TYPES].join(", ")}`,
      );
      continue;
    }
    if (
      ["html", "css", "style", "className", "component", "script"].some((key) => key in given) ||
      MARKUP.test(JSON.stringify(given))
    ) {
      problems.push(`${where} brings its own markup or styling, which a module may not`);
      continue;
    }
    if (used.has(id)) {
      problems.push(`${where} is there twice`);
      continue;
    }
    const action = typeof given.action === "string" ? given.action : "";
    if (action && !Object.hasOwn(actions, action)) {
      problems.push(`${where} belongs to the unknown action "${action.slice(0, 40)}"`);
      continue;
    }
    const source = typeof given.source === "string" ? given.source.trim() : "";
    const stored = /^data:(.+)$/.exec(source);
    if (stored ? !Object.hasOwn(data, stored[1]) : source && !SOURCE.test(source)) {
      problems.push(`${where} reads "${source.slice(0, 60)}", which is not there`);
      continue;
    }
    const view = {
      id,
      type: given.type,
      title: text(given.title, 80),
      ...(action ? { action } : {}),
      ...(source ? { source } : {}),
      ...(given.empty ? { empty: text(given.empty, 200) } : {}),
    };
    if (given.type === "form") {
      if (!action) {
        problems.push(`${where} needs the action it fills in`);
        continue;
      }
      if (given.submit) view.submit = text(given.submit, 40);
    } else if (given.type === "tiles") {
      view.tiles = (Array.isArray(given.tiles) ? given.tiles : [])
        .filter(
          (tile) => isPlain(tile) && SOURCE.test(String(tile.value || "").replace(/^data:/, "")),
        )
        .slice(0, 12)
        .map((tile) => ({
          label: text(tile.label, 80) || titled(String(tile.value).split(".").pop()),
          value: String(tile.value),
          ...(FORMATS.has(tile.format) ? { format: tile.format } : {}),
        }));
      if (!view.tiles.length) {
        problems.push(`${where} has no tile that names a value`);
        continue;
      }
    } else if (given.type === "table") {
      if (!source) {
        problems.push(`${where} needs a source`);
        continue;
      }
      view.columns = cleanColumns(given.columns, where, problems);
    } else if (given.type === "chart") {
      if (!source || !SOURCE.test(String(given.x || "")) || !SOURCE.test(String(given.y || ""))) {
        problems.push(`${where} needs a source, an x and a y`);
        continue;
      }
      Object.assign(view, {
        kind: CHART_KINDS.has(given.kind) ? given.kind : "bar",
        x: String(given.x),
        y: String(given.y),
        ...(FORMATS.has(given.format) ? { format: given.format } : {}),
      });
    } else {
      if (given.text) view.text = String(given.text).slice(0, 2000);
      if (!view.text && !source) {
        problems.push(`${where} needs a text or a source`);
        continue;
      }
    }
    used.add(id);
    out.push(view);
  }
  return out;
}

/* -------------------------------------------------------------- manifest */

/**
 * Any module manifest as one checked shape. `options.source` is the text of a Python entry, read for the parameters of
 * a manifest that has no `actions` (`legacy: true` in the answer).
 */
/** The start of the app, or null. Its action runs by itself, so only one that looks and asks for nothing counts. */
function homeOf(raw, actions) {
  if (!isPlain(raw)) return null;
  const name = String(raw.action || "");
  const action = Object.hasOwn(actions, name) ? actions[name] : null;
  const quiet = action && action.risk === "safe" && !(action.params?.required || []).length;
  return { action: quiet ? name : "", view: text(raw.view, 60) };
}

function normalizeManifest(raw, options = {}) {
  const manifest = isPlain(raw) ? raw : {};
  const problems = [];
  const permissions = (Array.isArray(manifest.permissions) ? manifest.permissions : []).map(String);
  const base = {
    summary: text(manifest.summary, 300) || text(manifest.description, 300),
    risk: maxRisk(
      permissionRisk(permissions),
      manifest.risk === undefined ? "safe" : manifest.risk,
    ),
    network: permissions.includes("network") || manifest.allowNetwork === true,
  };
  const legacy = !isPlain(manifest.actions) || !Object.keys(manifest.actions).length;
  const rawActions = legacy ? legacyActions(manifest, options.source, base) : manifest.actions;
  const actions = {};
  for (const [name, given] of Object.entries(rawActions).slice(0, MAX_ACTIONS)) {
    if (!NAME.test(name) || !isPlain(given)) {
      problems.push(`the action "${name.slice(0, 40)}" cannot be used`);
      continue;
    }
    actions[name] = cleanAction(name, given, base, problems);
  }
  for (const action of Object.values(actions))
    if (
      action.preview &&
      (action.preview === action.name || !Object.hasOwn(actions, action.preview))
    ) {
      problems.push(
        `action "${action.name}" names the preview "${action.preview}", which is not there`,
      );
      delete action.preview;
    }
  const data = cleanData(manifest.data, problems);
  const views = cleanViews(manifest.views, actions, data, problems);
  const selfTest = isPlain(manifest.selfTest || manifest.self_test)
    ? manifest.selfTest || manifest.self_test
    : null;
  return {
    schema: Number(manifest.schema) || 1,
    legacy,
    title: text(manifest.title, 80) || text(manifest.ui?.page, 80) || titled(manifest.name),
    icon: text(manifest.icon, 40) || text(manifest.ui?.icon, 40),
    summary: base.summary,
    permissions,
    private: manifest.private === true,
    aliases: words(manifest.aliases),
    phrases: words(manifest.phrases),
    keywords: words(manifest.keywords),
    // What the page shows first: an action that only looks and needs nothing, and the view with its figures.
    home: homeOf(manifest.home, actions),
    actions,
    data,
    views,
    selfTest: selfTest
      ? {
          export: FUNCTION.test(String(selfTest.export || "")) ? selfTest.export : "self_test",
          input: isPlain(selfTest.input) ? copy(selfTest.input) : {},
        }
      : null,
    risk: maxRisk(...Object.values(actions).map((action) => action.risk)),
    problems,
  };
}

/** The action a call means: named in the input, else `run`, else the first one that only looks. */
function pickAction(manifest, wanted) {
  const { actions } = manifest;
  if (wanted) return Object.hasOwn(actions, wanted) ? actions[wanted] : null;
  return (
    actions.run ||
    Object.values(actions).find((action) => action.risk === "safe") ||
    Object.values(actions)[0] ||
    null
  );
}

module.exports = {
  FIELD_TYPES,
  FORMATS,
  PATH_FORMATS,
  isPlain,
  maxRisk,
  normalizeManifest,
  permissionRisk,
  pickAction,
  signatureParams,
  titled,
};

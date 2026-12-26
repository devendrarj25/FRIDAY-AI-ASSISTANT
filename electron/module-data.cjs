// FRIDAY · the records a module keeps.
//
// One file per module: <workspace>/data/modules/<segment>-<slug>.json, `{ schema, id, collections: { name: [record] } }`.
// The module's code never sees the file. A run gets a copy of the records, and answers with the changes it wants; the
// changes are checked here against the fields its manifest declares, and written in one go. So a run in a container
// works the same, two runs at once cannot lose each other's records, and nothing a module sends can land elsewhere.
// Removing or updating a module leaves its records where they are.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const safeWrite = require("./safe-write.cjs");

const MODULE_ID = /^modules\/(?:[a-z0-9_-]+\/)?[a-z0-9_][a-z0-9._-]*$/;
const MAX_RECORD_BYTES = 32 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_CHANGES = 5000;
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fail = (error) => ({ ok: false, error });

function dataFile(workspaceRoot, id) {
  if (!workspaceRoot || !MODULE_ID.test(String(id || "")) || String(id).includes("..")) return null;
  const name = String(id).split("/").slice(1).join("-");
  return path.join(workspaceRoot, "data", "modules", `${name}.json`);
}

/** Every declared collection with its records: `{ ok, collections }`. A file that cannot be read is an error, never "empty". */
function readData(workspaceRoot, id, declared) {
  const empty = Object.fromEntries(Object.keys(declared || {}).map((name) => [name, []]));
  const file = dataFile(workspaceRoot, id);
  if (!file) return { ok: true, collections: empty };
  if (!fs.existsSync(file)) return { ok: true, collections: empty };
  try {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    const kept = isPlain(stored?.collections) ? stored.collections : {};
    for (const name of Object.keys(empty))
      if (Array.isArray(kept[name])) empty[name] = kept[name].filter(isPlain);
    return { ok: true, collections: empty, other: kept };
  } catch (error) {
    return {
      ok: false,
      collections: empty,
      error: `The saved records of this module could not be read: ${String(error?.message || error)}`,
    };
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function checkField(name, field, value) {
  if (value === null || value === undefined || value === "")
    return field.required ? fail(`${field.label} is required.`) : { ok: true, value: null };
  let out = value;
  if (field.type === "number" || field.type === "integer") {
    out = typeof value === "string" && value.trim() ? Number(value) : value;
    if (typeof out !== "number" || !Number.isFinite(out))
      return fail(`${field.label} must be a number.`);
    if (field.type === "integer" && !Number.isInteger(out))
      return fail(`${field.label} must be a whole number.`);
  } else if (field.type === "boolean") {
    out = value === "true" ? true : value === "false" ? false : value;
    if (typeof out !== "boolean") return fail(`${field.label} must be yes or no.`);
  } else if (field.type === "list") {
    if (!Array.isArray(value)) return fail(`${field.label} must be a list.`);
  } else if (field.type === "object") {
    if (!isPlain(value)) return fail(`${field.label} must be an object.`);
  } else {
    if (typeof value === "object") return fail(`${field.label} must be text.`);
    out = String(value);
    if (field.type === "date" && (!DATE.test(out) || Number.isNaN(Date.parse(`${out}T00:00:00Z`))))
      return fail(`${field.label} must be a date like 2026-01-31.`);
    if (field.type === "datetime" && Number.isNaN(Date.parse(out)))
      return fail(`${field.label} must be a date and time.`);
  }
  if (field.enum && !field.enum.some((choice) => JSON.stringify(choice) === JSON.stringify(out)))
    return fail(`${field.label} must be one of ${field.enum.join(", ")}.`);
  return { ok: true, value: out };
}

/** One record checked against its collection: `{ ok, record }`, or the reason in words the owner can act on. */
function checkRecord(collection, raw) {
  if (!isPlain(raw)) return fail("A record must be an object.");
  const record = {};
  for (const name of Object.keys(raw))
    if (name !== collection.key && !Object.hasOwn(collection.fields, name))
      return fail(`${collection.title} has no field "${name.slice(0, 60)}".`);
  for (const [name, field] of Object.entries(collection.fields)) {
    const checked = checkField(name, field, raw[name]);
    if (!checked.ok) return checked;
    if (checked.value !== null) record[name] = checked.value;
  }
  const key = raw[collection.key];
  if (key !== undefined && key !== null && key !== "")
    record[collection.key] = String(key).slice(0, 200);
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_RECORD_BYTES)
    return fail("That record is too large to keep.");
  return { ok: true, record };
}

const newKey = () => crypto.randomBytes(6).toString("hex");

/** Applies `changes` to a copy of the collections. All of them or none: `{ ok, collections, changed }`. */
function applyChanges(declared, collections, changes) {
  const list = Array.isArray(changes) ? changes : [];
  if (list.length > MAX_CHANGES) return fail(`One run may save at most ${MAX_CHANGES} records.`);
  const next = Object.fromEntries(
    Object.entries(collections).map(([name, rows]) => [name, [...rows]]),
  );
  let changed = 0;
  for (const change of list) {
    const name = String(change?.collection || "");
    const collection = Object.hasOwn(declared, name) ? declared[name] : null;
    if (!collection) return fail(`This module has no collection "${name.slice(0, 40)}".`);
    const rows = next[name];
    const at = (key) => rows.findIndex((row) => String(row[collection.key]) === String(key));
    if (change.op === "clear") {
      changed += rows.length;
      next[name] = [];
    } else if (change.op === "remove") {
      const index = at(change.key);
      if (index < 0) return fail(`That record of ${collection.title} is not there any more.`);
      rows.splice(index, 1);
      changed += 1;
    } else if (change.op === "put") {
      const given = isPlain(change.record) ? change.record : {};
      const key = change.key ?? given[collection.key];
      const index = key === undefined || key === "" ? -1 : at(key);
      const checked = checkRecord(collection, {
        ...(index >= 0 ? rows[index] : {}),
        ...given,
        ...(key === undefined || key === "" ? {} : { [collection.key]: key }),
      });
      if (!checked.ok) return checked;
      if (!checked.record[collection.key]) checked.record[collection.key] = newKey();
      if (index >= 0) rows[index] = checked.record;
      else {
        if (rows.length >= collection.limit) {
          if (collection.full !== "drop-oldest")
            return fail(
              `${collection.title} is full (${collection.limit} records). Remove some of them first.`,
            );
          rows.shift();
        }
        rows.push(checked.record);
      }
      changed += 1;
    } else return fail("That is not a change to saved records.");
  }
  return { ok: true, collections: next, changed };
}

/** Reads, changes and writes a module's records in one step: `{ ok, changed, collections }`. */
function changeData(workspaceRoot, id, declared, changes) {
  const file = dataFile(workspaceRoot, id);
  if (!file) return fail("No FRIDAY workspace is selected.");
  const now = readData(workspaceRoot, id, declared);
  if (!now.ok) return fail(now.error);
  const done = applyChanges(declared, now.collections, changes);
  if (!done.ok) return done;
  if (!done.changed) return { ok: true, changed: 0, collections: now.collections };
  try {
    // A collection an older version of the module kept stays in the file.
    const body = { schema: 1, id, collections: { ...(now.other || {}), ...done.collections } };
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_FILE_BYTES)
      return fail("The saved records of this module are too large. Remove some of them first.");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    safeWrite.writeJsonSafe(file, body);
    return { ok: true, changed: done.changed, collections: done.collections };
  } catch (error) {
    return fail(`The records could not be saved: ${String(error?.message || error)}`);
  }
}

module.exports = { applyChanges, changeData, checkRecord, dataFile, readData };

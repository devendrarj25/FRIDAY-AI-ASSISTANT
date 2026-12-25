/**
 * FRIDAY · sample files for Try (main process)
 *
 * An action's example names a file such as report.pdf that a fresh workspace does not have. FRIDAY ships a tiny set of
 * those files (resources/samples). Before Try runs a safe action, `prepareExample` copies the ones its example names
 * into <workspace>/samples, once and never over a file that is there, and answers the example with its paths pointing at
 * them. Nothing outside that folder is touched, and an example that names no sample comes back as it is.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FOLDER = "samples";

/** Where the shipped set is: `samples` in the packed app's resources, resources/samples in a checkout; null when gone. */
function shippedFolder() {
  const places = [
    process.resourcesPath ? path.join(process.resourcesPath, FOLDER) : "",
    path.join(__dirname, "..", "resources", FOLDER),
  ];
  return places.find((dir) => dir && fs.existsSync(path.join(dir, "sample.txt"))) || null;
}

/** Every file of the shipped set as a forward-slash path relative to it. */
function sampleFiles(from) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  walk(from, "");
  return out.sort();
}

/**
 * The example with its sample paths moved under samples/, and the files that needs. Pure: `files` is the shipped list.
 * A `folder` of "." (the whole workspace) becomes the samples folder, so Try answers at once.
 */
function mapExample(example, files) {
  const known = new Set(files);
  const needed = new Set();
  const visit = (value, key) => {
    if (Array.isArray(value)) return value.map((item) => visit(item, key));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, visit(item, name)]),
      );
    if (typeof value !== "string") return value;
    if (key === "folder" && value === ".") {
      for (const file of files) needed.add(file);
      return FOLDER;
    }
    if (known.has(value)) {
      needed.add(value);
      return `${FOLDER}/${value}`;
    }
    const inside = files.filter((file) => value && file.startsWith(`${value}/`));
    for (const file of inside) needed.add(file);
    return inside.length ? `${FOLDER}/${value}` : value;
  };
  return {
    input: visit(example && typeof example === "object" ? example : {}, ""),
    needed: [...needed],
  };
}

/** `{ ok, input, copied }`, or `{ ok:false, error }` when a sample could not be put in the workspace. */
function prepareExample(example, { root, from = shippedFolder() } = {}) {
  try {
    const { input, needed } = mapExample(example, from ? sampleFiles(from) : []);
    if (!needed.length) return { ok: true, input, copied: [] };
    if (!root)
      return {
        ok: false,
        error: "Choose the FRIDAY folder first, so the sample files have a place.",
      };
    const home = path.join(root, FOLDER);
    const copied = [];
    for (const file of needed) {
      const target = path.join(home, ...file.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        // Read and write, not copyFile: the shipped file may be inside a read-only install.
        fs.writeFileSync(target, fs.readFileSync(path.join(from, ...file.split("/"))), {
          flag: "wx",
        });
        copied.push(`${FOLDER}/${file}`);
      } catch (error) {
        if (!error || error.code !== "EEXIST") throw error;
      }
    }
    return { ok: true, input, copied };
  } catch (error) {
    return { ok: false, error: `The sample files could not be copied: ${error.message || error}` };
  }
}

module.exports = { FOLDER, mapExample, prepareExample, sampleFiles, shippedFolder };

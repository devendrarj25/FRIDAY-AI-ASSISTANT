const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const csv = require(path.join(ELECTRON, "csv-table.cjs"));
async function run({ text } = {}) {
  if (text == null || text === "") return { ok: false, error: "CSV text is required." };
  const { headers, rows } = csv.records(String(text));
  if (!headers.length) return { ok: false, error: "No header row." };
  return { ok: true, headers, columns: headers.length, rows: rows.length };
}
module.exports = { run };

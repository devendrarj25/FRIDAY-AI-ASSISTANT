const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const csv = require(path.join(ELECTRON, "csv-table.cjs"));
async function run({ text, limit = 20 } = {}) {
  if (text == null || text === "") return { ok: false, error: "TSV text is required." };
  // The delimiter is the tab, whatever commas the cells hold.
  const { rows } = csv.records(String(text), { delimiter: "\t" });
  return { ok: true, count: rows.length, rows: rows.slice(0, Number(limit) || 20) };
}
module.exports = { run };

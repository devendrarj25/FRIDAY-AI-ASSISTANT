// FRIDAY · tools/knowledge/india-codes · lib/branches
//
// The open list of every bank branch with an IFSC (about 180,000, from RBI and NPCI lists) kept on this PC, so a look-up
// works offline and a branch can be found by bank and place. The downloaded CSV is rewritten with one block for each
// bank code and an index of where each block lies, so a look-up reads one bank, not the whole file. A new list becomes
// current only when it is complete: the index is written last and names its own data file.
const fs = require("node:fs");
const path = require("node:path");
const { electronModule } = require("../../knowledge/lib/net.cjs");

const FOLDER = ["cache", "india-codes"];
const INDEX = "branches.json";
const LEAST_ROWS = 100_000;
const WANTED = [
  "IFSC",
  "BANK",
  "BRANCH",
  "CITY",
  "DISTRICT",
  "STATE",
  "ADDRESS",
  "CONTACT",
  "MICR",
  "SWIFT",
  "NEFT",
  "RTGS",
  "IMPS",
  "UPI",
];
const breathe = () => new Promise((resolve) => setImmediate(resolve));

/** The records of a CSV text, one by one: quoted cells may hold commas, line ends and doubled quotes. */
function* records(text) {
  let row = [];
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (at < text.length) {
    let cell;
    if (text[at] === '"') {
      let end = at + 1;
      for (;;) {
        end = text.indexOf('"', end);
        if (end < 0) end = text.length;
        else if (text[end + 1] === '"') {
          end += 2;
          continue;
        }
        break;
      }
      cell = text.slice(at + 1, end).replaceAll('""', '"');
      at = end + 1;
    } else {
      let end = at;
      while (end < text.length && text[end] !== "," && text[end] !== "\n" && text[end] !== "\r")
        end += 1;
      cell = text.slice(at, end);
      at = end;
    }
    row.push(cell);
    if (text[at] === ",") {
      at += 1;
      // A comma at the very end leaves one more, empty, cell.
      if (at < text.length && text[at] !== "\n" && text[at] !== "\r") continue;
      row.push("");
    }
    if (text[at] === "\r") at += 1;
    if (text[at] === "\n") at += 1;
    yield row;
    row = [];
  }
}

function createBranches(root) {
  const folder = () => {
    if (!root || !path.isAbsolute(String(root)))
      throw new Error("No FRIDAY folder is selected, so there is nowhere to keep the list.");
    return path.join(String(root), ...FOLDER);
  };

  /** The index, or null when there is no usable list on this PC. */
  function index() {
    if (!root) return null;
    try {
      const at = path.join(folder(), INDEX);
      const value = JSON.parse(fs.readFileSync(at, "utf8"));
      if (!value || typeof value.banks !== "object" || !/^branches-\d+\.tsv$/.test(value.file))
        return null;
      const file = path.join(folder(), value.file);
      return fs.statSync(file).size === value.bytes ? { ...value, path: file } : null;
    } catch {
      return null;
    }
  }

  /** The rows of one bank code. */
  function read(list, code) {
    const block = list.banks[code];
    if (!block) return [];
    const bytes = Buffer.alloc(block.length);
    const handle = fs.openSync(list.path, "r");
    try {
      fs.readSync(handle, bytes, 0, block.length, block.at);
    } finally {
      fs.closeSync(handle);
    }
    return bytes
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const cells = line.split("\t");
        return Object.fromEntries(WANTED.map((name, i) => [name, cells[i] || ""]));
      });
  }

  /** Keep a downloaded CSV. Refused when it is not the whole list; the list of before then stays. */
  async function save(csv, at, { least = LEAST_ROWS } = {}) {
    const banks = new Map();
    let columns = null;
    let count = 0;
    let seen = 0;
    for (const row of records(csv)) {
      if (!columns) {
        columns = WANTED.map((name) => row.indexOf(name));
        if (columns.some((i) => i < 0))
          return { ok: false, error: "The list came in a form I cannot read." };
        continue;
      }
      seen += 1;
      // This runs beside everything else FRIDAY does, so it lets go now and then.
      if (seen % 10_000 === 0) await breathe();
      const cells = columns.map((i) =>
        String(row[i] || "")
          .replace(/\s+/g, " ")
          .trim(),
      );
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cells[0])) continue;
      const code = cells[0].slice(0, 4);
      if (!banks.has(code)) banks.set(code, { lines: [], names: new Map() });
      const bank = banks.get(code);
      bank.lines.push(cells.join("\t"));
      if (cells[1]) bank.names.set(cells[1], (bank.names.get(cells[1]) || 0) + 1);
      count += 1;
    }
    if (count < least)
      return { ok: false, error: `The list had only ${count} branches, so it was not kept.` };
    const dir = folder();
    fs.mkdirSync(dir, { recursive: true });
    const file = `branches-${at}.tsv`;
    const temporary = path.join(dir, `${file}.part`);
    const blocks = {};
    let offset = 0;
    const handle = fs.openSync(temporary, "w");
    try {
      for (const [code, bank] of [...banks].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const bytes = Buffer.from(`${bank.lines.join("\n")}\n`, "utf8");
        fs.writeSync(handle, bytes);
        const [name] = [...bank.names].sort((a, b) => b[1] - a[1])[0] || [""];
        blocks[code] = { at: offset, length: bytes.length, count: bank.lines.length, name };
        offset += bytes.length;
        await breathe();
      }
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, path.join(dir, file));
    electronModule("safe-write.cjs").writeJsonSafe(path.join(dir, INDEX), {
      version: 1,
      at,
      file,
      bytes: offset,
      count,
      banks: blocks,
    });
    // Older lists go; a newer one may still be on its way.
    for (const name of fs.readdirSync(dir)) {
      const stamp = /^branches-(\d+)\.tsv(?:\.part)?$/.exec(name);
      if (!stamp || Number(stamp[1]) >= at) continue;
      try {
        fs.rmSync(path.join(dir, name));
      } catch {
        /* still open somewhere: the next update removes it */
      }
    }
    return { ok: true, count, banks: banks.size, bytes: offset };
  }

  return { index, read, save };
}

module.exports = { createBranches, records, breathe };

// FRIDAY · tools/devices/printers · lib/print-plan
//
// Pure rules for Printers: which route prints a file (a hidden FRIDAY window, the PDF app's PrintTo verb, or
// LibreOffice for office files), the Electron print options from the owner's choices, and merging Electron's
// printer list with Windows' status. No OS access, so the tests run them anywhere.
const path = require("node:path");

const WINDOW_TYPES = Object.freeze([
  ".txt",
  ".log",
  ".md",
  ".csv",
  ".html",
  ".htm",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".webp",
  ".svg",
]);
const OFFICE_TYPES = Object.freeze([
  ".doc",
  ".docx",
  ".odt",
  ".rtf",
  ".xls",
  ".xlsx",
  ".ods",
  ".ppt",
  ".pptx",
  ".odp",
]);

/** window: FRIDAY loads it in a hidden window (scripts off) and prints; pdf: PrintTo, then LibreOffice; office: LibreOffice. */
function routeFor(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (WINDOW_TYPES.includes(ext)) return "window";
  if (ext === ".pdf") return "pdf";
  if (OFFICE_TYPES.includes(ext)) return "office";
  return null;
}

/** Electron's webContents.print options for the owner's choices (silent: the gate already asked). */
function printOptions({ printer, copies, duplex, color } = {}) {
  const options = { silent: true, printBackground: true };
  if (printer) options.deviceName = String(printer);
  const n = Number(copies);
  options.copies = Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1;
  if (duplex === "long") options.duplexMode = "longEdge";
  else if (duplex === "short") options.duplexMode = "shortEdge";
  else if (duplex === "off") options.duplexMode = "simplex";
  if (typeof color === "boolean") options.color = color;
  return options;
}

/** LibreOffice's headless print arguments: -pt <printer> or -p for the default printer. */
function sofficeArgs(file, printer) {
  return printer
    ? ["--headless", "--pt", String(printer), String(file)]
    : ["--headless", "-p", String(file)];
}

/** One list: Electron's printers (names the print dialog uses) with Windows' status, driver and jobs. */
function mergePrinters(electronList, windowsList) {
  const byName = new Map();
  for (const p of electronList || [])
    byName.set(p.name, {
      name: p.name,
      displayName: p.displayName || p.name,
      description: p.description || null,
      isDefault: Boolean(p.isDefault),
    });
  for (const p of windowsList || []) {
    const row = byName.get(p.name) || { name: p.name, displayName: p.name };
    byName.set(p.name, {
      ...row,
      status: p.status || null,
      driver: p.driver || null,
      shared: Boolean(p.shared),
      jobs: p.jobs ?? null,
      isDefault: Boolean(row.isDefault || p.isDefault),
    });
  }
  return [...byName.values()].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name),
  );
}

/** A printer name as Windows shows it: printable, no quotes, not empty. */
const PRINTER_NAME = /^[^"\r\n\t]{1,260}$/;

module.exports = {
  WINDOW_TYPES,
  OFFICE_TYPES,
  PRINTER_NAME,
  routeFor,
  printOptions,
  sofficeArgs,
  mergePrinters,
};

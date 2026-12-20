// FRIDAY · tools/data/generators · lib/render
//
// Turns a QR module matrix or a barcode module string into a standalone SVG (black on white, with the quiet zone
// the standards ask for) or a PNG (lib/png.cjs). Text in an SVG is escaped, so a label can never inject markup.

const { gridToPng } = require("./png.cjs");

const escapeXml = (value) =>
  String(value ?? "").replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c],
  );

function qrSvg(modules, { quiet = 4, moduleSize = 8 } = {}) {
  const size = modules.length;
  const full = size + quiet * 2;
  let d = "";
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules[y][x]) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < size && modules[y][x + run]) run++;
      d += `M${x + quiet} ${y + quiet}h${run}v1h-${run}z`;
      x += run;
    }
  }
  const px = full * moduleSize;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges">` +
    `<rect width="${full}" height="${full}" fill="#ffffff"/><path fill="#000000" d="${d}"/></svg>`
  );
}

const qrPng = (modules, { quiet = 4, moduleSize = 8 } = {}) =>
  gridToPng(modules, { scale: moduleSize, quiet });

const BAR_HEIGHT = 60;
const QUIET = 10;

function barcodeSvg(modules, label, { moduleSize = 2 } = {}) {
  const width = modules.length + QUIET * 2;
  const textHeight = label ? 14 : 0;
  const height = BAR_HEIGHT + textHeight + 4;
  let bars = "";
  for (let x = 0; x < modules.length;) {
    if (modules[x] !== "1") {
      x++;
      continue;
    }
    let run = 1;
    while (modules[x + run] === "1") run++;
    bars += `<rect x="${x + QUIET}" y="2" width="${run}" height="${BAR_HEIGHT}"/>`;
    x += run;
  }
  const text = label
    ? `<text x="${width / 2}" y="${BAR_HEIGHT + textHeight}" font-family="monospace" font-size="11" text-anchor="middle" fill="#000000">${escapeXml(label)}</text>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width * moduleSize}" height="${height * moduleSize}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">` +
    `<rect width="${width}" height="${height}" fill="#ffffff"/><g fill="#000000">${bars}</g>${text}</svg>`
  );
}

/** A barcode PNG (bars only; the digits are in the answer and in the SVG). */
function barcodePng(modules, { moduleSize = 3 } = {}) {
  const row = [...modules].map((m) => m === "1");
  return gridToPng(
    Array.from({ length: BAR_HEIGHT }, () => row),
    { scale: moduleSize, quiet: QUIET },
  );
}

module.exports = { qrSvg, qrPng, barcodeSvg, barcodePng, escapeXml };

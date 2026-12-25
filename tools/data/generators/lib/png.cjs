// FRIDAY · tools/data/generators · lib/png
//
// A minimal PNG writer for black-and-white codes: an 8-bit greyscale image from a module grid, scaled up with a
// quiet zone, compressed with Node's zlib. No image library is needed, so a QR code or a barcode is a real PNG
// on any PC, with or without ImageMagick.

const zlib = require("node:zlib");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const b of buffer) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * grid: rows of booleans (true = dark). scale: pixels per module (x and y). quiet: light modules around it.
 */
function gridToPng(grid, { scale = 8, quiet = 4 } = {}) {
  const rows = grid.length;
  const cols = grid[0] ? grid[0].length : 0;
  const width = (cols + quiet * 2) * scale;
  const height = (rows + quiet * 2) * scale;
  if (width * height > 64 * 1024 * 1024) throw new Error("The image would be too large.");
  const raw = Buffer.alloc((width + 1) * height, 0xff);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    const my = Math.floor(y / scale) - quiet;
    if (my < 0 || my >= rows) continue;
    for (let x = 0; x < width; x++) {
      const mx = Math.floor(x / scale) - quiet;
      if (mx >= 0 && mx < cols && grid[my][mx]) raw[y * (width + 1) + 1 + x] = 0;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // greyscale
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

module.exports = { gridToPng, crc32 };

const NAMED = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  euro: "\u20ac",
  pound: "\u00a3",
  yen: "\u00a5",
  deg: "\u00b0",
  times: "\u00d7",
  middot: "\u00b7",
  bull: "\u2022",
  hellip: "\u2026",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
};
const letter = (code) =>
  code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
    ? String.fromCodePoint(code)
    : null;
/** One pass, so "&amp;lt;" is the text "&lt;"; a name nobody knows stays as it is. */
const decode = (text) =>
  text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi,
    (all, dec, hex, name) =>
      (name
        ? Object.prototype.hasOwnProperty.call(NAMED, name.toLowerCase()) &&
          NAMED[name.toLowerCase()]
        : letter(dec ? Number(dec) : parseInt(hex, 16))) || all,
  );
async function run({ text, mode = "decode" } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  let out = String(text);
  if (String(mode).toLowerCase() === "encode") {
    out = out
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
    return { ok: true, text: out, mode: "encode" };
  }
  return { ok: true, text: decode(out), mode: "decode" };
}
module.exports = { run };

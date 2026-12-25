// FRIDAY · tools/knowledge/books-shows · lib/isbn
//
// ISBN numbers checked on this PC: a wrong digit is found before anything is asked online.

/** `{ ok, isbn13, isbn10? }` for a valid ISBN (dashes and spaces allowed), else a plain reason. */
function readIsbn(raw) {
  const text = String(raw || "")
    .replace(/^\s*ISBN(?:-1[03])?:?\s*/i, "")
    .replace(/[\s\u2010-\u2015-]+/g, "")
    .toUpperCase();
  if (/^\d{9}[\dX]$/.test(text)) {
    const sum = [...text].reduce(
      (total, char, i) => total + (char === "X" ? 10 : Number(char)) * (10 - i),
      0,
    );
    if (sum % 11) return wrong(raw);
    return { ok: true, isbn10: text, isbn13: to13(text.slice(0, 9)) };
  }
  if (/^\d{13}$/.test(text)) {
    if (!/^97[89]/.test(text))
      return {
        ok: false,
        error: `${text} is a product barcode, not an ISBN: an ISBN starts with 978 or 979.`,
      };
    if (check13(text.slice(0, 12)) !== text[12]) return wrong(raw);
    return { ok: true, isbn13: text };
  }
  return {
    ok: false,
    error: "An ISBN has 10 or 13 digits. It is on the back cover, by the barcode.",
  };
}

const wrong = (raw) => ({
  ok: false,
  error: `${String(raw).trim().slice(0, 40)} is not a valid ISBN: its check digit does not fit, so one digit is wrong.`,
});
const check13 = (twelve) =>
  String(
    (10 - ([...twelve].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10)) %
      10,
  );
const to13 = (nine) => `978${nine}${check13(`978${nine}`)}`;

module.exports = { readIsbn };

// FRIDAY · tools/data/generators · lib/barcode
//
// Own encoders for Code 128 (sets B and C, with the mod-103 check symbol), EAN-13 and UPC-A (with the mod-10
// check digit computed, or validated when given). Each returns the bar pattern as a string of 1 (bar) and 0
// (space) modules, which lib/render.cjs turns into SVG or PNG.

// Code 128 bar/space widths for symbol values 0-102, then START A (103), START B (104), START C (105), STOP (106).
const CODE128 = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
];
const START_B = 104;
const START_C = 105;
const CODE_B = 100;
const CODE_C = 99;
const STOP = 106;

const widthsToModules = (widths) =>
  [...widths].map((w, i) => (i % 2 === 0 ? "1" : "0").repeat(Number(w))).join("");

/** Code 128 symbol values for printable ASCII, using set C for runs of 4+ digits (fewer symbols). */
function code128Values(text) {
  const source = String(text ?? "");
  if (!source) throw new Error("Code 128 needs some text.");
  if (!/^[\x20-\x7e]+$/.test(source))
    throw new Error("Code 128 here takes printable ASCII characters (space to ~).");
  if (source.length > 80) throw new Error("Code 128 text is capped at 80 characters.");
  const values = [];
  let set = null;
  let i = 0;
  const digitRun = (at) => {
    let n = 0;
    while (at + n < source.length && /\d/.test(source[at + n])) n++;
    return n;
  };
  while (i < source.length) {
    const run = digitRun(i);
    const useC = run >= 4 && (set === "C" || run % 2 === 0 || i === 0 || run >= 6);
    if (useC) {
      const pairs = Math.floor(run / 2);
      if (set === null) values.push(START_C);
      else if (set !== "C") values.push(CODE_C);
      set = "C";
      for (let k = 0; k < pairs; k++) {
        values.push(Number(source.slice(i, i + 2)));
        i += 2;
      }
      continue;
    }
    if (set === null) values.push(START_B);
    else if (set !== "B") values.push(CODE_B);
    set = "B";
    values.push(source.charCodeAt(i) - 32);
    i++;
  }
  let sum = values[0];
  for (let k = 1; k < values.length; k++) sum += values[k] * k;
  values.push(sum % 103);
  values.push(STOP);
  return values;
}

function code128(text) {
  const values = code128Values(text);
  return {
    kind: "code128",
    text: String(text),
    modules: values.map((v) => widthsToModules(CODE128[v])).join(""),
    check: values[values.length - 2],
  };
}

const EAN_L = [
  "0001101",
  "0011001",
  "0010011",
  "0111101",
  "0100011",
  "0110001",
  "0101111",
  "0111011",
  "0110111",
  "0001011",
];
const EAN_R = EAN_L.map((code) => [...code].map((b) => (b === "1" ? "0" : "1")).join(""));
const EAN_G = EAN_R.map((code) => [...code].reverse().join(""));
const EAN_PARITY = [
  "LLLLLL",
  "LLGLGG",
  "LLGGLG",
  "LLGGGL",
  "LGLLGG",
  "LGGLLG",
  "LGGGLL",
  "LGLGLG",
  "LGLGGL",
  "LGGLGL",
];

/** The EAN/UPC mod-10 check digit of the digits before it (weights 3 and 1 from the right). */
function eanCheckDigit(digits) {
  let sum = 0;
  const list = [...String(digits)].map(Number).reverse();
  list.forEach((d, i) => {
    sum += d * (i % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10;
}

function ean13(text) {
  const digits = String(text ?? "").replace(/[\s-]/g, "");
  if (!/^\d{12,13}$/.test(digits))
    throw new Error("EAN-13 takes 12 digits (the check digit is added) or 13.");
  const check = eanCheckDigit(digits.slice(0, 12));
  if (digits.length === 13 && Number(digits[12]) !== check)
    throw new Error(`The check digit is wrong: it should be ${check}.`);
  const full = digits.slice(0, 12) + check;
  const parity = EAN_PARITY[Number(full[0])];
  let modules = "101";
  for (let i = 1; i <= 6; i++) modules += (parity[i - 1] === "L" ? EAN_L : EAN_G)[Number(full[i])];
  modules += "01010";
  for (let i = 7; i <= 12; i++) modules += EAN_R[Number(full[i])];
  modules += "101";
  return { kind: "ean13", text: full, modules, check };
}

function upca(text) {
  const digits = String(text ?? "").replace(/[\s-]/g, "");
  if (!/^\d{11,12}$/.test(digits))
    throw new Error("UPC-A takes 11 digits (the check digit is added) or 12.");
  const check = eanCheckDigit(digits.slice(0, 11));
  if (digits.length === 12 && Number(digits[11]) !== check)
    throw new Error(`The check digit is wrong: it should be ${check}.`);
  const full = digits.slice(0, 11) + check;
  const encoded = ean13(`0${full}`);
  return { kind: "upca", text: full, modules: encoded.modules, check };
}

function barcode(kind, text) {
  if (kind === "code128") return code128(text);
  if (kind === "ean13") return ean13(text);
  if (kind === "upca") return upca(text);
  throw new Error("kind must be one of code128, ean13, upca.");
}

module.exports = { barcode, code128, ean13, upca, eanCheckDigit, code128Values, CODE128 };

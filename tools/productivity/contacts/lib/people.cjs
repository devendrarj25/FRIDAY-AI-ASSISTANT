// FRIDAY · tools/productivity/contacts · lib/people
//
// Names, numbers and dates of people, as pure functions: a name typed in Hindi finds the one saved in English (both
// are folded to how they sound), an Indian number becomes +91…, and a birthday may have no year.
const LETTERS = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  ळ: "l",
};
const VOWELS = {
  अ: "a",
  आ: "aa",
  इ: "i",
  ई: "ee",
  उ: "u",
  ऊ: "oo",
  ऋ: "ri",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऑ: "o",
  ऍ: "e",
};
const SIGNS = {
  "ा": "aa",
  "ि": "i",
  "ी": "ee",
  "ु": "u",
  "ू": "oo",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
};
const NUKTA = "\u093c";
const VIRAMA = "\u094d";

/** Hindi letters in Latin ones, word by word; the silent last "a" is left out as it is spoken. */
function latin(text) {
  // ज्ञ is said "gy": ज्ञान is Gyan.
  const chars = [...String(text).normalize("NFD").replaceAll(NUKTA, "").replaceAll("ज्ञ", "ग्य")];
  let out = "";
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (LETTERS[ch]) {
      out += LETTERS[ch];
      const next = chars[i + 1];
      if (next === VIRAMA) i += 1;
      else if (!SIGNS[next] && next && /[\u0900-\u097f]/.test(next)) out += "a";
    } else if (VOWELS[ch]) out += VOWELS[ch];
    else if (SIGNS[ch]) out += SIGNS[ch];
    else if (ch === "ं" || ch === "ँ") out += chars[i + 1] === "ह" ? "ng" : "n";
    else if (ch !== "ः") out += ch;
  }
  return out;
}

const plain = (text) =>
  latin(text)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** How a word sounds: spelling habits folded ("Raahul", "Rahool", "राहुल" are one). */
function sound(word) {
  return word
    .replace(/ph/g, "f")
    .replace(/chh/g, "ch")
    .replace(/ck|q/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/sh/g, "s")
    .replace(/(?<=[kgtdbj])h/g, "")
    .replace(/oo|ou/g, "u")
    .replace(/ee|ey|iy|yi/g, "i")
    .replace(/y/g, "i")
    .replace(/m(?=[bp])/g, "n")
    .replace(/(.)\1+/g, "$1");
}
const bones = (heard) => heard[0] + heard.slice(1).replace(/[aeiou]/g, "");

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** 0 when the names differ; 100 the same, 90 a whole word of it, 80 a beginning, 60 to 75 only sounds alike. */
function nameScore(wanted, name) {
  const a = plain(wanted);
  const b = plain(name);
  // A name of signs only ("❤️") has no letters to compare.
  if (!a || !b)
    return String(wanted).trim() && String(wanted).trim() === String(name).trim() ? 100 : 0;
  if (a === b) return 100;
  const have = b.split(" ");
  const words = a.split(" ");
  let total = 0;
  for (const word of words) {
    let best = 0;
    for (const other of have) {
      if (other === word) best = Math.max(best, 90);
      else if (word.length >= 2 && other.startsWith(word)) best = Math.max(best, 80);
      else {
        const x = sound(word);
        const y = sound(other);
        if (x.length < 2 || y.length < 2 || bones(x) !== bones(y)) continue;
        const off = distance(x, y) / Math.max(x.length, y.length);
        if (off <= 0.45) best = Math.max(best, Math.round(75 - off * 33));
      }
    }
    if (!best) return 0;
    total += best;
  }
  return Math.round(total / words.length);
}

const digits = (text) =>
  String(text)
    .normalize("NFKC")
    .replace(/[\u0966-\u096f]/g, (d) => String(d.charCodeAt(0) - 0x966));

/**
 * A phone number in international form, "+919876543210", or null when it is too short, too long or cannot be placed.
 * A number without a country is an Indian one: ten digits, or a zero and ten digits.
 */
function phoneOf(raw) {
  const text = digits(raw)
    .replace(/^\s*tel:/i, "")
    .replace(/[;,]?\s*(?:ext|x|extn)\.?\s*\d+\s*$/i, "");
  if (/[a-z]/i.test(text)) return null;
  const plus = /^\s*(?:\+|00)/.test(text);
  let n = text.replace(/\D/g, "");
  if (plus) n = n.replace(/^00/, "");
  // "+91 (0) 98765 43210": the trunk zero is not part of the international number.
  if (plus) n = n.replace(/^910(?=\d{10}$)/, "91");
  else if (/^0\d{10}$/.test(n)) n = `91${n.slice(1)}`;
  else if (/^\d{10}$/.test(n)) n = `91${n}`;
  else if (!/^91\d{10}$/.test(n)) return null;
  return n.length >= 8 && n.length <= 15 && n[0] !== "0" ? `+${n}` : null;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const two = (n) => String(n).padStart(2, "0");

/** A birthday as "1990-01-15", or "--01-15" when no year is known; null when it is no date. Day before month. */
function birthdayOf(raw) {
  const text = digits(raw).trim();
  let y = null;
  let m;
  let d;
  let hit = /^(\d{4})-?(\d{2})-?(\d{2})(?:T.*)?$/.exec(text);
  if (hit) [, y, m, d] = hit;
  else if ((hit = /^--(\d{2})-?(\d{2})$/.exec(text))) [, m, d] = hit;
  else if ((hit = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(text))) [, d, m, y] = hit;
  else if (
    (hit = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})[a-z]*\.?,?(?:\s+(\d{4}))?$/i.exec(
      text,
    ))
  ) {
    [, d, m, y] = hit;
    m = MONTHS.indexOf(m.toLowerCase()) + 1;
  } else if (
    (hit = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{4}))?$/i.exec(text))
  ) {
    [, m, d, y] = hit;
    m = MONTHS.indexOf(m.toLowerCase()) + 1;
  } else return null;
  [y, m, d] = [y ? Number(y) : null, Number(m), Number(d)];
  // Phones write 1604 for "no year".
  if (y !== null && y <= 1604) y = null;
  if (m < 1 || m > 12 || d < 1 || d > new Date(y ?? 2024, m, 0).getDate()) return null;
  return y ? `${y}-${two(m)}-${two(d)}` : `--${two(m)}-${two(d)}`;
}

/** The next time a birthday comes round: `{ date, inDays, turns }`; 29 February is kept on the 28th in other years. */
function nextBirthday(birthday, now) {
  const m = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(birthday);
  if (!m) return null;
  const today = new Date(now);
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  for (const year of [today.getFullYear(), today.getFullYear() + 1]) {
    const month = Number(m[2]) - 1;
    const day = Math.min(Number(m[3]), new Date(year, month + 1, 0).getDate());
    const at = Date.UTC(year, month, day);
    if (at < start) continue;
    return {
      date: `${year}-${two(month + 1)}-${two(day)}`,
      inDays: Math.round((at - start) / 86_400_000),
      turns: m[1] === "-" ? null : year - Number(m[1]),
    };
  }
  return null;
}

module.exports = { digits, latin, nameScore, plain, phoneOf, birthdayOf, nextBirthday };

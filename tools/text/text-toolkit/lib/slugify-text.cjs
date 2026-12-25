/** Devanagari letters -> Latin, the plain spelling people type (नमस्ते -> namaste). */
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
const CONSONANTS = {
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
  ळ: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
};
/** A letter with a nukta (dot below) that sounds different from the plain one. */
const DOTTED = { क: "q", ज: "z", फ: "f", ड: "r", ढ: "rh", ग: "g", ख: "kh" };
const VIRAMA = "\u094d";
const NUKTA = "\u093c";
const NASAL = /[\u0901\u0902]/;

function latinWord(word) {
  const letters = [...word];
  let out = "";
  for (let i = 0; i < letters.length; i += 1) {
    const ch = letters[i];
    if (CONSONANTS[ch]) {
      let sound = CONSONANTS[ch];
      if (letters[i + 1] === NUKTA) {
        sound = DOTTED[ch] || sound;
        i += 1;
      }
      out += sound;
      const next = letters[i + 1];
      if (next === VIRAMA) i += 1;
      else if (SIGNS[next]) {
        out += SIGNS[next];
        i += 1;
      } else if (next !== undefined) out += "a"; // the "a" every bare consonant carries, silent at the end of a word
    } else if (VOWELS[ch]) out += VOWELS[ch];
    else if (NASAL.test(ch)) out += "n";
    else if (ch === "\u0903") out += "h";
    else if (ch >= "०" && ch <= "९") out += String(ch.charCodeAt(0) - 0x0966);
  }
  return out;
}

async function run({ text } = {}) {
  if (text == null || text === "") return { ok: false, error: "Text is required." };
  const slug = String(text)
    .normalize("NFD") // splits é into e and its accent, and क़ into क and its dot
    .replace(/[\u0900-\u097f]+/g, latinWord)
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug)
    return {
      ok: false,
      error: "This text has no letters I can write in a web address (Latin and Hindi script work).",
    };
  return { ok: true, slug };
}
module.exports = { run };

// FRIDAY · tools/filesystem/bulk-rename · lib/hinglish
//
// Devanagari to the Latin spelling people type (राम → ram, नमस्ते → namaste, फ़ोटो → photo), for file names that an
// older program or a website cannot show. The silent "a" at the end of a word, and between two spoken syllables, is
// dropped the way Hindi is read. It is a spelling aid, not a translation, and it never leaves the PC.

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
  व: "v",
  ळ: "l",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  क़: "q",
  ख़: "kh",
  ग़: "g",
  ज़: "z",
  ड़: "d",
  ढ़: "dh",
  फ़: "f",
  य़: "y",
};
const VOWELS = {
  अ: "a",
  आ: "aa",
  इ: "i",
  ई: "i",
  उ: "u",
  ऊ: "u",
  ऋ: "ri",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऑ: "o",
  ऍ: "e",
};
const SIGNS = {
  "ा": "a",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
};
const VIRAMA = "्";
const NUKTA = "़";
const NASAL = new Set(["ं", "ँ"]);

/** One word as syllables `{ onset, vowel, inherent, nasal }`. */
function syllables(word) {
  const out = [];
  // ज्ञ is read "gy" in Hindi (ज्ञान → gyan), not as its two letters.
  const chars = [...word.replace(/ज्ञ/g, "ग्य")];
  let onset = "";
  for (let i = 0; i < chars.length; i += 1) {
    let char = chars[i];
    if (chars[i + 1] === NUKTA) {
      char = `${char}${NUKTA}`;
      i += 1;
    }
    const known = CONSONANTS[char.normalize("NFC")] || CONSONANTS[char];
    if (known) {
      onset += known;
      const next = chars[i + 1];
      if (next === VIRAMA) {
        i += 1;
        if (i === chars.length - 1) out.push({ onset, vowel: "", inherent: false, nasal: "" });
        continue;
      }
      if (SIGNS[next]) {
        out.push({ onset, vowel: SIGNS[next], inherent: false, nasal: "" });
        i += 1;
      } else out.push({ onset, vowel: "a", inherent: true, nasal: "" });
      onset = "";
    } else if (VOWELS[char])
      out.push({ onset: "", vowel: VOWELS[char], inherent: false, nasal: "" });
    else if (NASAL.has(char) && out.length) out[out.length - 1].nasal = "n";
    else if (char === "ः" && out.length) out[out.length - 1].nasal = "h";
  }
  return out;
}

function wordToLatin(word) {
  const list = syllables(word);
  const count = list.length;
  // The last inherent "a" is silent (राम), except in a one-syllable word (न) or after a cluster such as मित्र.
  const cluster = (part) => part.onset.replace(/[kgcjtdpbs]h|chh/g, "x").length > 1;
  if (count > 1) {
    const last = list[count - 1];
    if (last.inherent && !last.nasal && !cluster(last)) last.vowel = "";
  }
  // Between two spoken vowels an inherent "a" is silent too (सरकारी → sarkari), read from the right.
  for (let i = count - 2; i > 0; i -= 1) {
    const part = list[i];
    if (!part.inherent || part.nasal || cluster(part) || !part.onset) continue;
    const before = list[i - 1];
    const after = list[i + 1];
    if (before.vowel && after.vowel && after.onset && !cluster(after)) part.vowel = "";
  }
  return list.map((part) => `${part.onset}${part.vowel}${part.nasal}`).join("");
}

/** Every Devanagari word in `text` in Latin letters, digits too; everything else is left as it is. */
function toLatin(text) {
  return String(text)
    .normalize("NFC")
    .replace(/[०-९]/g, (digit) => String(digit.codePointAt(0) - 0x966))
    .replace(/[\u0900-\u0963\u0970-\u097f\u200c\u200d]+/g, (word) =>
      wordToLatin(word.replace(/[\u200c\u200d]/g, "")),
    )
    .replace(/।/g, "");
}

const hasDevanagari = (text) => /[\u0900-\u097f]/.test(String(text));

module.exports = { toLatin, hasDevanagari };

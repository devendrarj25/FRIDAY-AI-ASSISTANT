// FRIDAY · tools/filesystem/pc-search · lib/similar
//
// Names that sound or look like what was said: a typing slip ("reciept"), another Hinglish spelling ("adhar" for
// "aadhaar"), a Hindi word for an English file name ("bijli" for "electricity"), or the word in Devanagari. Pure.

/** Words one file may carry under any of these names. */
const SAME = [
  ["photo", "photos", "tasveer", "tasvir", "image", "pic", "picture", "img", "foto"],
  ["bill", "invoice", "receipt", "raseed", "rasid", "challan"],
  ["electricity", "bijli", "power"],
  ["water", "pani", "paani"],
  ["rent", "kiraya", "kiraaya"],
  ["salary", "vetan", "tankhwah", "tankha", "payslip"],
  ["marksheet", "result", "ankpatra", "marks"],
  ["certificate", "praman", "pramanpatra", "cert"],
  ["letter", "patra", "chitthi"],
  ["application", "aavedan", "avedan", "arji"],
  ["account", "khata", "hisab", "hisaab", "ledger"],
  ["list", "suchi", "soochi"],
  ["wedding", "shaadi", "shadi", "marriage", "vivah"],
  ["birthday", "janamdin", "janmdin"],
  ["land", "zameen", "jamin", "jameen", "bhoomi"],
  ["house", "ghar", "makan", "home"],
  ["school", "vidyalaya"],
  ["medicine", "dawai", "dawa", "prescription"],
  ["resume", "cv", "biodata"],
  ["song", "gaana", "gana", "music"],
  ["agreement", "contract", "karar", "anubandh"],
  ["tax", "itr", "kar"],
  ["ticket", "tikat"],
  ["report", "vivaran"],
];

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
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  ळ: "l",
};
const NUKTA = { ज: "z", फ: "f", ड: "r", ढ: "rh", क: "q", ख: "kh", ग: "g" };

/** Devanagari as it is usually typed in Latin letters ("बिजली" → "bijli"); other text is unchanged. */
function latin(text) {
  const source = String(text || "").normalize("NFD");
  let out = "";
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (VOWELS[ch]) out += VOWELS[ch];
    else if (CONSONANTS[ch]) {
      let sound = CONSONANTS[ch];
      if (source[i + 1] === "़") {
        sound = NUKTA[ch] || sound;
        i += 1;
      }
      out += sound;
      const next = source[i + 1];
      if (next === "्") i += 1;
      else if (SIGNS[next]) {
        // A long i at the end of a word is typed as one letter (bijli, chabi).
        const last = next === "ी" && !/[\p{L}\p{M}]/u.test(source[i + 2] || " ");
        out += last ? "i" : SIGNS[next];
        i += 1;
      } else {
        // The unsaid "a": kept inside a word, dropped at its end and before a syllable that carries a vowel sign.
        const after = source[i + 1];
        const signed =
          CONSONANTS[after] && SIGNS[source[i + 2]] && /[a-z]$/.test(out.slice(0, -sound.length));
        if (after && (CONSONANTS[after] || after === "ं" || after === "ँ") && !signed) out += "a";
      }
    } else if (SIGNS[ch]) out += SIGNS[ch];
    else if (ch === "ं" || ch === "ँ") out += "n";
    else if (ch !== "ः" && ch !== "़" && ch !== "्") out += ch;
  }
  return out;
}

/** The sound of a word, the same for its Hinglish spellings: aadhaar, adhaar and aadhar all give "adar". */
function sound(word) {
  return latin(word)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^a-z0-9]/g, "")
    .replace(/chh/g, "c")
    .replace(/ch/g, "c")
    .replace(/ph/g, "f")
    .replace(/([bdgjkt])h/g, "$1")
    .replace(/sh/g, "s")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/q|ck/g, "k")
    .replace(/x/g, "ks")
    .replace(/ee|ii|ie|ei|y(?![aeiou])/g, "i")
    .replace(/oo|uu|ou/g, "u")
    .replace(/ai|ay/g, "e")
    .replace(/au|aw/g, "o")
    .replace(/(.)\1+/g, "$1");
}

/** Edits between two words, a swap of neighbours counting as one. */
function distance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_v, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  return rows[a.length][b.length];
}

/** The word and the words that mean the same. */
function meanings(word) {
  const low = latin(word).toLowerCase();
  const key = sound(low);
  const group = SAME.find((list) => list.some((entry) => entry === low || sound(entry) === key));
  return [...new Set([low, ...(group || [])])];
}

/**
 * LIKE patterns that catch every spelling worth ranking: the consonants in their order ("adhar" → %d%r%), and, for a
 * longer word, the same with one of them left out (a missed or swapped letter).
 */
function patterns(word) {
  const out = new Set();
  for (const meaning of meanings(word)) {
    const bones = meaning
      .replace(/[^a-z0-9]/g, "")
      .replace(/(.)\1+/g, "$1")
      .split("");
    const firm = bones.filter(
      (ch, i) => !/[aeiouyhw]/.test(ch) || (i === 0 && !/[aeiouhwy]/.test(ch)),
    );
    // The letters that change between spellings match any one letter.
    const bone = (ch) =>
      /[zj]/.test(ch)
        ? "[jz]"
        : /[ckq]/.test(ch)
          ? "[ckq]"
          : /[v]/.test(ch)
            ? "[vw]"
            : /[f]/.test(ch)
              ? "[fp]"
              : ch;
    if (firm.length < 2) {
      out.add(`%${meaning.replace(/[^a-z0-9]/g, "")}%`);
      continue;
    }
    out.add(`%${firm.map(bone).join("%")}%`);
    if (meaning === latin(word).toLowerCase() && firm.length >= 4)
      for (let i = 0; i < firm.length; i += 1)
        out.add(
          `%${firm
            .filter((_c, at) => at !== i)
            .map(bone)
            .join("%")}%`,
        );
  }
  return [...out].slice(0, 24);
}

/** How close a file name is to the words, 0 to 1: the mean over the words of their best match in the name. */
function closeness(name, words) {
  const stem = String(name || "").replace(/\.[^.]{1,8}$/, "");
  const parts = (
    latin(stem)
      .toLowerCase()
      .match(/[a-z]+|\d+/g) || []
  ).slice(0, 40);
  if (!parts.length || !words.length) return 0;
  // Two parts written apart ("mark sheet") may be the one word that was said.
  const pool = [...parts, ...parts.slice(1).map((part, i) => parts[i] + part)];
  let sum = 0;
  for (const word of words) {
    let best = 0;
    meanings(word).forEach((meaning, at) => {
      const key = sound(meaning);
      for (const part of pool) {
        const other = sound(part);
        const longest = Math.max(key.length, other.length);
        if (!longest) continue;
        let score = part === meaning ? 1 : key === other ? 0.95 : 0;
        if (!score && key.length >= 3) {
          score = Math.max(
            1 - distance(key, other) / longest,
            1 - distance(meaning, part) / Math.max(meaning.length, part.length),
          );
          if (key.length >= 4 && other.startsWith(key)) score = Math.max(score, 0.85);
        }
        best = Math.max(best, at === 0 ? score : score * 0.9);
      }
    });
    sum += best;
  }
  return Math.round((sum / words.length) * 100) / 100;
}

module.exports = { latin, sound, distance, meanings, patterns, closeness };

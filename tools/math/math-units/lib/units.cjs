// FRIDAY · tools/math/math-units · lib/units
//
// The units skills/core/ops-convert does not have: Indian weights and land measures, lakh and crore, and time. Each is
// worth so many of a unit the skill knows (so bigha to acre works), or of its own base (a number, a second).

/** name: [[unit of ops-convert or "#kind" for a kind of its own, how many], ...]; the first that fits the other side wins. */
const UNITS = Object.assign(Object.create(null), {
  tola: [["g", 11.6638038]],
  masha: [["g", 0.97198365]],
  ratti: [["g", 0.121497956]],
  seer: [["kg", 0.9331043]],
  maund: [["kg", 37.324172]],
  // Land is sold by the square gaj, cloth by the running one.
  gaj: [
    ["sqyd", 1],
    ["yd", 1],
  ],
  bigha: [["sqft", 27225]],
  biswa: [["sqft", 1361.25]],
  gunta: [["sqft", 1089]],
  cent: [["sqft", 435.6]],
  one: [["#number", 1]],
  hundred: [["#number", 1e2]],
  thousand: [["#number", 1e3]],
  lakh: [["#number", 1e5]],
  million: [["#number", 1e6]],
  crore: [["#number", 1e7]],
  arab: [["#number", 1e9]],
  billion: [["#number", 1e9]],
  trillion: [["#number", 1e12]],
  second: [["#time", 1]],
  minute: [["#time", 60]],
  hour: [["#time", 3600]],
  day: [["#time", 86400]],
  week: [["#time", 604800]],
});
const ALIAS = Object.assign(Object.create(null), {
  tole: "tola",
  gaz: "gaj",
  sqgaj: "gaj",
  guntha: "gunta",
  ser: "seer",
  man: "maund",
  number: "one",
  unit: "one",
  rupee: "one",
  sau: "hundred",
  hazar: "thousand",
  hazaar: "thousand",
  lac: "lakh",
  lacs: "lakh",
  karod: "crore",
  cr: "crore",
  s: "second",
  sec: "second",
  min: "minute",
  h: "hour",
  hr: "hour",
  ghanta: "hour",
  ghante: "hour",
  din: "day",
  hafta: "week",
  hafte: "week",
});
const NOTES = {
  bigha:
    "A bigha differs by state: this is the 27,225 sq ft one (Rajasthan, Uttar Pradesh). It is 14,400 sq ft in West Bengal and Assam and 17,424 sq ft in Gujarat.",
  biswa: "A biswa is a twentieth of a bigha, counted here as 27,225 sq ft; it differs by state.",
};

/** Every unit convert knows, for the answer to one it does not. */
const KNOWN =
  "mm, cm, m, km, in, ft, yd, mi, gaj; mg, g, kg, quintal, tonne, lb, oz, tola, masha, ratti, seer, maund; ml, l, gal, qt, cup, floz, tbsp, tsp; sqm, sqft, sqyd, sqkm, acre, hectare, bigha, biswa, gunta, cent; m/s, km/h, mph, knot; C, F, K; bytes, KB, MB, GB, TB, KiB, MiB, GiB, TiB; seconds, minutes, hours, days, weeks; thousand, lakh, million, crore, arab, billion";

/** The bytes in one of a data unit (KB counts in 1000s, KiB in 1024s), or 0 when it is not one. */
function bytesIn(name) {
  const m = /^(?:bytes?|b|([kmgtp])(i?)bs?)$/i.exec(String(name || "").trim());
  if (!m) return 0;
  return m[1] ? (m[2] ? 1024 : 1000) ** ("kmgtp".indexOf(m[1].toLowerCase()) + 1) : 1;
}

/** The unit's own name here, or "" when it is not one of these. */
function ownName(name) {
  const key = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/^(sq|square)\s*gaj$/, "gaj")
    .replace(/\s+/g, "");
  for (const word of [key, key.replace(/s$/, "")]) {
    if (UNITS[word]) return word;
    if (ALIAS[word]) return ALIAS[word];
  }
  return "";
}

const places = (own, name) => (own ? UNITS[own] : [[name, 1]]);
const fmt = (n) => Number(Number(n).toPrecision(8));

/**
 * `value` of `from` in `to`. `ask(value, from, to)` is the ops-convert unit skill. Answers its shape
 * `{ ok, dimension, from, to, value, result, answer }`, or null when neither side is one of these units, or the
 * other one is not known at all.
 */
async function convertOwn(value, from, to, ask) {
  const a = ownName(from);
  const b = ownName(to);
  if (!a && !b) return null;
  const said = [a || String(from).trim(), b || String(to).trim()];
  const done = (dimension, result) => {
    const out = fmt(result);
    const note = NOTES[a] || NOTES[b];
    return {
      ok: true,
      dimension,
      from: said[0],
      to: said[1],
      value,
      result: out,
      answer: `${value} ${said[0]} = ${out} ${said[1]}.${note ? ` ${note}` : ""}`,
      ...(note ? { note } : {}),
    };
  };
  for (const [unitA, manyA] of places(a, from))
    for (const [unitB, manyB] of places(b, to)) {
      if (unitA.startsWith("#") || unitB.startsWith("#")) {
        if (unitA === unitB) return done(unitA.slice(1), (value * manyA) / manyB);
        continue;
      }
      const got = await ask(value * manyA, unitA, unitB);
      if (got && got.ok) return done(got.dimension, got.result / manyB);
      if (!(a && b) && !/^Cannot convert/.test((got && got.error) || "")) return null;
    }
  return { ok: false, error: `${said[0]} and ${said[1]} do not measure the same thing.` };
}

module.exports = { convertOwn, bytesIn, KNOWN };

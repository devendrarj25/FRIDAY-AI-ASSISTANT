// FRIDAY · tools/knowledge/space · lib/moon
//
// The moon's phase worked out on this PC, no network: the ecliptic longitudes of the moon and the sun from the main
// periodic terms of Meeus, Astronomical Algorithms (chapters 25 and 47), good to a few minutes for the moment of a
// new or full moon.
const DEG = Math.PI / 180;
const DAY = 86_400_000;
/** Terrestrial time runs about this far ahead of clock time in this decade. */
const DELTA_T_MS = 69_000;
const SYNODIC_DAYS = 29.530588861;

const norm = (x) => ((x % 360) + 360) % 360;
const sin = (x) => Math.sin(x * DEG);

/** Main terms of the moon's longitude: [D, M, M', F, amount in millionths of a degree]. */
const LONGITUDE = [
  [0, 0, 1, 0, 6288774],
  [2, 0, -1, 0, 1274027],
  [2, 0, 0, 0, 658314],
  [0, 0, 2, 0, 213618],
  [0, 1, 0, 0, -185116],
  [0, 0, 0, 2, -114332],
  [2, 0, -2, 0, 58793],
  [2, -1, -1, 0, 57066],
  [2, 0, 1, 0, 53322],
  [2, -1, 0, 0, 45758],
  [0, 1, -1, 0, -40923],
  [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383],
  [2, 0, 0, -2, 15327],
  [0, 0, 1, 2, -12528],
  [0, 0, 1, -2, 10980],
  [4, 0, -1, 0, 10675],
  [0, 0, 3, 0, 10034],
  [4, 0, -2, 0, 8548],
  [2, 1, -1, 0, -7888],
  [2, 1, 0, 0, -6766],
  [1, 0, -1, 0, -5163],
  [1, 1, 0, 0, 4987],
  [2, -1, 1, 0, 4036],
  [2, 0, 2, 0, 3994],
  [4, 0, 0, 0, 3861],
  [2, 0, -3, 0, 3665],
];

/** `{ elongation, latitude, distanceKm }` of the moon at an instant (degrees, kilometres). */
function moonAt(ms) {
  const T = ((ms + DELTA_T_MS) / DAY + 2440587.5 - 2451545) / 36525;
  const Lm = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
  const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;
  const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T;
  const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T;
  const F = 93.272095 + 483202.0175233 * T - 0.0036539 * T * T;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  let lon = 0;
  for (const [d, m, mp, f, amount] of LONGITUDE)
    lon += amount * E ** Math.abs(m) * sin(d * D + m * M + mp * Mp + f * F);
  const moon = Lm + lon / 1e6;
  const sun =
    280.46646 +
    36000.76983 * T +
    0.0003032 * T * T +
    (1.914602 - 0.004817 * T) * sin(M) +
    (0.019993 - 0.000101 * T) * sin(2 * M) +
    0.000289 * sin(3 * M) -
    // Aberration: the sun is seen where it was eight minutes ago.
    0.00569;
  const latitude =
    5.128122 * sin(F) + 0.280602 * sin(Mp + F) + 0.277693 * sin(Mp - F) + 0.173237 * sin(2 * D - F);
  const cos = (x) => Math.cos(x * DEG);
  const distanceKm =
    385000.56 -
    20905.355 * cos(Mp) -
    3699.111 * cos(2 * D - Mp) -
    2955.968 * cos(2 * D) -
    569.925 * cos(2 * Mp);
  return { elongation: norm(moon - sun), latitude, distanceKm };
}

/** The next instant after `from` when the moon stands `target` degrees ahead of the sun (0 new, 180 full). */
function nextPhase(target, from) {
  let t = from + (norm(target - moonAt(from).elongation) / 360) * SYNODIC_DAYS * DAY;
  for (let i = 0; i < 12; i += 1) {
    const off = ((target - moonAt(t).elongation + 540) % 360) - 180;
    const step = (off / 360) * SYNODIC_DAYS * DAY;
    t += step;
    if (Math.abs(step) < 1000) break;
  }
  // The first guess may settle on the one just passed.
  return t <= from ? nextPhase(target, from + 2 * DAY) : t;
}

const NAMES = [
  [6.1, "new moon", "अमावस्या"],
  [83.9, "waxing crescent", "बढ़ता हँसिया चाँद"],
  [96.1, "first quarter", "बढ़ता आधा चाँद"],
  [173.9, "waxing gibbous", "बढ़ता चाँद"],
  [186.1, "full moon", "पूर्णिमा"],
  [263.9, "waning gibbous", "घटता चाँद"],
  [276.1, "last quarter", "घटता आधा चाँद"],
  [353.9, "waning crescent", "घटता हँसिया चाँद"],
  [361, "new moon", "अमावस्या"],
];

/** The phase at an instant: name in English and Hindi, lit share, age, paksha and tithi at that moment, distance. */
function phaseAt(ms) {
  const { elongation, latitude, distanceKm } = moonAt(ms);
  const [, name, nameHi] = NAMES.find(([top]) => elongation < top);
  const lit = (1 - Math.cos(elongation * DEG) * Math.cos(latitude * DEG)) / 2;
  const tithi = Math.floor(elongation / 12) + 1;
  return {
    name,
    nameHi,
    illuminatedPercent: Math.round(lit * 100),
    ageDays: Math.round((elongation / 360) * SYNODIC_DAYS * 10) / 10,
    waxing: elongation < 180,
    paksha: tithi <= 15 ? "Shukla" : "Krishna",
    tithi: tithi <= 15 ? tithi : tithi - 15,
    distanceKm: Math.round(distanceKm / 100) * 100,
  };
}

module.exports = { phaseAt, nextPhase, moonAt };

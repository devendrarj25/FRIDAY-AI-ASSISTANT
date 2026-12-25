// FRIDAY · tools/developer/security-advisories · lib/cvss
//
// The CVSS v3.0/3.1 base score of a vector, by the published formula (first.org/cvss/v3-1/specification-document), for
// records that carry only the vector. A v4 or v2 vector gives no score here: the record's own severity word is used.
const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
const AC = { L: 0.77, H: 0.44 };
const PR = { U: { N: 0.85, L: 0.62, H: 0.27 }, C: { N: 0.85, L: 0.68, H: 0.5 } };
const UI = { N: 0.85, R: 0.62 };
const CIA = { N: 0, L: 0.22, H: 0.56 };

/** The specification's Roundup: one decimal, upwards, without floating-point surprises. */
function roundUp(value) {
  const whole = Math.round(value * 100000);
  return whole % 10000 === 0 ? whole / 100000 : (Math.floor(whole / 10000) + 1) / 10;
}

function cvss3Score(vector) {
  if (!/^CVSS:3\.[01]\//.test(String(vector || ""))) return null;
  const m = Object.fromEntries(
    String(vector)
      .split("/")
      .slice(1)
      .map((part) => part.split(":")),
  );
  const values = [
    AV[m.AV],
    AC[m.AC],
    (PR[m.S] || {})[m.PR],
    UI[m.UI],
    CIA[m.C],
    CIA[m.I],
    CIA[m.A],
  ];
  if (values.some((value) => value === undefined)) return null;
  const [av, ac, pr, ui, c, i, a] = values;
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = m.S === "C" ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  return roundUp(
    Math.min(m.S === "C" ? 1.08 * (impact + exploitability) : impact + exploitability, 10),
  );
}

const severityOf = (score) =>
  score == null
    ? null
    : score >= 9
      ? "critical"
      : score >= 7
        ? "high"
        : score >= 4
          ? "medium"
          : score > 0
            ? "low"
            : "none";

module.exports = { cvss3Score, severityOf };

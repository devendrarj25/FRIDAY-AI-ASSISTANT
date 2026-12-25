// FRIDAY · tools/developer/security-advisories · lib/advisories
//
// Defensive look-ups about known security flaws: what a CVE is and how urgent it is (NVD, CISA's list of flaws under
// attack, FIRST's EPSS forecast, OSV), whether a package version is affected and which version fixes it, a whole lock
// file at once, and end-of-life dates. Only package names and versions leave this PC. Answers name the flaw and the
// fix; exploit code and links to it are left out, and long advisory texts (which can carry both) are not repeated.
const fs = require("node:fs");
const path = require("node:path");
const {
  createApi,
  freshness,
  pool,
  plainText,
  clampInt,
  HOUR,
  DAY,
} = require("../../../knowledge/papers/lib/api.cjs");
const {
  ECOSYSTEMS: REGISTRIES,
  compareVersions,
  normalName,
  shapeOf,
  checkName,
} = require("../../package-lookup/lib/versions.cjs");
const { cvss3Score, severityOf } = require("./cvss.cjs");
const { LOCKFILES, kindOf, parseLockfile } = require("./lockfiles.cjs");

const HOSTS = {
  osv: { base: "https://api.osv.dev", label: "OSV" },
  // Five requests in 30 seconds without a key.
  nvd: { base: "https://services.nvd.nist.gov", label: "NVD", gapMs: 6000 },
  cisa: { base: "https://www.cisa.gov", label: "CISA" },
  epss: { base: "https://api.first.org", label: "FIRST EPSS", gapMs: 100 },
  eol: { base: "https://endoflife.date", label: "endoflife.date", gapMs: 200 },
  depsDev: { base: "https://api.deps.dev", label: "deps.dev" },
  nuget: { base: "https://azuresearch-usnc.nuget.org", label: "NuGet" },
};
const KEV_PATH = "/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const NVD_NOTICE = "This product uses the NVD API but is not endorsed or certified by the NVD.";
const SOURCES = {
  osv: "Package advisories from OSV.dev and its member databases",
  kev: "Exploited flaws from CISA's KEV catalogue",
  epss: "EPSS scores by FIRST.org (first.org/epss)",
  eol: "Dates from endoflife.date (MIT)",
};
const ECOSYSTEMS = Object.freeze({
  ...REGISTRIES,
  packagist: {
    label: "Packagist",
    osv: "Packagist",
    depsDev: null,
    page: (name) => `https://packagist.org/packages/${name}`,
  },
});
/** The registries a bare package name is looked for on. */
const COMMON = ["npm", "pypi", "crates", "nuget", "rubygems"];
const RANK = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
const CVE = /^CVE-\d{4}-\d{4,}$/;
/** Sites that publish exploits: never linked. */
const EXPLOIT_SITE =
  /(?:packetstorm|exploit-?db|metasploit|rapid7\.com\/db|0day|seebug|vulhub|huntr|\/(?:poc|exploit))/i;
const MAX_LOCK_BYTES = 30 * 1024 * 1024;
const MAX_PACKAGES = 6000;
const MAX_DETAILS = 200;

const pct = (value) => {
  const n = Number(value) * 100;
  if (n > 99) return "over 99%";
  return `${n >= 10 ? Math.round(n) : n >= 0.1 ? n.toFixed(1) : "under 0.1"}%`;
};
const day = (value) => String(value || "").slice(0, 10) || null;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every CVE id in a text, in order, each once; "cve 2021 44228" is how it is spoken. */
const cvesIn = (text) => [
  ...new Set(
    [...String(text || "").matchAll(/CVE[\s_\p{Pd}]*(\d{4})[\s_\p{Pd}]*(\d{4,})/giu)].map(
      (hit) => `CVE-${hit[1]}-${hit[2]}`,
    ),
  ),
];

/** A text file in the encoding its first bytes name: PowerShell's ">" writes UTF-16. */
function readText(file) {
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2);
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)))
      .swap16()
      .toString("utf16le");
  return bytes.toString("utf8");
}

/** The fixed releases of one package in an OSV record: `{ fix, fixes }` for the version in use. */
function fixesOf(vuln, ecosystem, name, version) {
  const wanted = normalName(name, ecosystem);
  const fixes = new Set();
  let own = null;
  for (const entry of vuln.affected || []) {
    const pkg = entry.package || {};
    if (String(pkg.ecosystem || "").split(":")[0] !== ECOSYSTEMS[ecosystem].osv) continue;
    if (normalName(pkg.name, ecosystem) !== wanted) continue;
    for (const range of entry.ranges || []) {
      if (range.type === "GIT") continue;
      let from = null;
      for (const event of range.events || []) {
        if (event.introduced !== undefined) from = event.introduced;
        if (event.fixed === undefined) continue;
        fixes.add(event.fixed);
        if (
          version &&
          (from === null || from === "0" || compareVersions(version, from) >= 0) &&
          compareVersions(version, event.fixed) < 0 &&
          (!own || compareVersions(event.fixed, own) < 0)
        )
          own = event.fixed;
      }
    }
  }
  const all = [...fixes].sort(compareVersions);
  // A record that lists versions instead of ranges: the first fix after the one in use.
  if (version && !own) own = all.find((fix) => compareVersions(fix, version) > 0) || null;
  return { fix: own, fixes: all };
}

/** Severity of an OSV record: its database's own word, else the CVSS v3 score of its vector. */
function osvSeverity(vuln) {
  const vector = (vuln.severity || [])
    .map((row) => row.score)
    .find((row) => cvss3Score(row) != null);
  const score = vector ? cvss3Score(vector) : null;
  const word = String(
    (vuln.database_specific && vuln.database_specific.severity) || "",
  ).toLowerCase();
  const named = word === "moderate" ? "medium" : word in RANK ? word : null;
  return { severity: named || severityOf(score) || "unknown", score };
}

const summaryOf = (vuln) =>
  plainText(vuln.summary, 220) ||
  // No title: the first sentence of the text, before any heading, list or code.
  plainText(String(vuln.details || "").split(/\n\s*\n|\n[#*`-]|```/)[0], 220).split(
    /(?<=\.)\s/,
  )[0] ||
  "No summary.";

function create(deps = {}) {
  const api = createApi(deps, { toolkit: "security-advisories", hosts: HOSTS });
  const now = api.now;

  /* ---------------------------------------------------------------- sources */

  /** CISA's catalogue as a map by CVE; one download a day. */
  async function kevMap() {
    const res = await api.request("cisa", KEV_PATH, { ttlMs: DAY, maxBytes: 16 * 1024 * 1024 });
    if (!res.ok) return { ...res, map: new Map() };
    const list = Array.isArray(res.body.vulnerabilities) ? res.body.vulnerabilities : [];
    return { ...res, list, map: new Map(list.map((row) => [row.cveID, row])) };
  }

  /** EPSS of up to a few hundred CVEs, as a map. */
  async function epssMap(cves) {
    const map = new Map();
    const used = [];
    for (let i = 0; i < cves.length; i += 80) {
      const res = await api.request(
        "epss",
        `/data/v1/epss?cve=${cves.slice(i, i + 80).join(",")}`,
        { ttlMs: 12 * HOUR },
      );
      used.push(res);
      if (!res.ok) break;
      for (const row of res.body.data || [])
        map.set(row.cve, {
          likelihood: Number(row.epss),
          percentile: Number(row.percentile),
          date: row.date,
        });
    }
    const failed = used.find((res) => !res.ok);
    return { ok: !failed, error: failed && failed.error, used, map };
  }

  async function nvd(cve) {
    const keyed = await api.hasSecret("nvd.key");
    const res = await api.request("nvd", `/rest/json/cves/2.0?cveId=${cve}`, {
      ttlMs: DAY,
      timeoutMs: 30_000,
      ...(keyed ? { secret: { id: "nvd.key", header: "apiKey", prefix: "" } } : {}),
    });
    if (!res.ok) return res;
    const row = (res.body.vulnerabilities || [])[0];
    return row
      ? { ...res, cve: row.cve }
      : { ok: false, notFound: true, error: `NVD has no ${cve}.` };
  }

  const osvRecord = (id) =>
    api.request("osv", `/v1/vulns/${encodeURIComponent(id)}`, { ttlMs: DAY });

  /** Every OSV advisory of one package (and version): each page of the answer. */
  async function osvQuery(ecosystem, name, version) {
    const vulns = [];
    let token = "";
    let first = null;
    for (let page = 0; page < 10; page += 1) {
      const res = await api.request("osv", "/v1/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          package: { name, ecosystem: ECOSYSTEMS[ecosystem].osv },
          ...(version ? { version } : {}),
          ...(token ? { page_token: token } : {}),
        }),
        ttlMs: 6 * HOUR,
        maxBytes: 24 * 1024 * 1024,
      });
      if (!res.ok) return res;
      first ||= res;
      vulns.push(...(res.body.vulns || []));
      token = res.body.next_page_token || "";
      if (!token) break;
    }
    return { ...first, vulns: vulns.filter((row) => !row.withdrawn) };
  }

  /* --------------------------------------------------------------- findings */

  /** One flaw per finding: records of several databases about the same CVE become one row. */
  function findingsOf(vulns, ecosystem, name, version) {
    const groups = [];
    for (const vuln of vulns) {
      const ids = [vuln.id, ...(vuln.aliases || [])];
      const same = groups.filter((group) => ids.some((id) => group.ids.has(id)));
      const group = same[0] || { ids: new Set(), records: [] };
      if (!same.length) groups.push(group);
      for (const other of same.slice(1)) {
        other.ids.forEach((id) => group.ids.add(id));
        group.records.push(...other.records);
        groups.splice(groups.indexOf(other), 1);
      }
      ids.forEach((id) => group.ids.add(id));
      group.records.push(vuln);
    }
    return groups.map((group) => {
      // The reviewed GitHub record reads best; any other record fills what it lacks.
      const records = [...group.records].sort((a, b) => /^GHSA/.test(b.id) - /^GHSA/.test(a.id));
      const grades = records.map(osvSeverity);
      const best = grades.sort((a, b) => (RANK[b.severity] ?? -1) - (RANK[a.severity] ?? -1))[0];
      const fixed = records.map((row) => fixesOf(row, ecosystem, name, version));
      const found =
        fixed.find((row) => row.fix) || fixed.find((row) => row.fixes.length) || fixed[0];
      const cve = [...group.ids].find((id) => CVE.test(id)) || null;
      return {
        id: records[0].id,
        cve,
        summary: summaryOf(records.find((row) => row.summary) || records[0]),
        severity: best.severity,
        score: grades.map((row) => row.score).find((score) => score != null) ?? null,
        fixedIn: version ? (found.fix ? [found.fix] : []) : found.fixes,
        published: day(records[0].published),
        url: `https://osv.dev/vulnerability/${records[0].id}`,
      };
    });
  }

  /** Adds "exploited now" (CISA) and the EPSS forecast to findings, and puts the most urgent first. */
  async function weigh(findings) {
    const cves = [...new Set(findings.map((row) => row.cve).filter(Boolean))];
    if (!cves.length) return { rows: findings.sort(byUrgency), used: [], gaps: [] };
    const [kev, epss] = await Promise.all([kevMap(), epssMap(cves.slice(0, 400))]);
    const rows = findings
      .map((row) => {
        const hit = kev.map.get(row.cve);
        const odds = epss.map.get(row.cve);
        return {
          ...row,
          exploited: kev.ok ? Boolean(hit) : null,
          likelihood: odds ? odds.likelihood : null,
        };
      })
      .sort(byUrgency);
    return {
      rows,
      used: [kev, ...epss.used],
      gaps: [
        ...(kev.ok
          ? []
          : ["CISA's list of exploited flaws did not answer, so that part is unknown."]),
        ...(epss.ok ? [] : ["The EPSS forecast did not answer."]),
      ],
    };
  }

  const byUrgency = (a, b) =>
    Number(b.exploited === true) - Number(a.exploited === true) ||
    (RANK[b.severity] ?? -1) - (RANK[a.severity] ?? -1) ||
    (b.likelihood ?? 0) - (a.likelihood ?? 0) ||
    String(a.cve || a.id).localeCompare(String(b.cve || b.id));

  /** The lowest release that fixes every finding with a fix, and how many have none. */
  function upgradeOf(rows) {
    const fixes = rows.flatMap((row) => row.fixedIn).sort(compareVersions);
    return {
      upgradeTo: fixes.length ? fixes[fixes.length - 1] : null,
      withoutFix: rows.filter((row) => !row.fixedIn.length).length,
    };
  }

  /* ---------------------------------------------------------------- actions */

  async function cve(input) {
    const raw = String(input.cve || "").trim();
    let id = cvesIn(raw)[0] || "";
    const ghsa = /GHSA(?:-[0-9a-z]{4}){3}/i.exec(raw);
    if (!id && !ghsa)
      return {
        ok: false,
        error:
          'Give the CVE number, for example "CVE-2021-44228" (a GitHub GHSA number works too).',
      };
    let advisory = null;
    if (!id) {
      // GitHub writes "GHSA-" in capitals and the rest in small letters.
      const res = await osvRecord(`GHSA${ghsa[0].slice(4).toLowerCase()}`);
      if (!res.ok)
        return res.notFound
          ? { ok: false, notFound: true, error: `There is no advisory ${ghsa[0]}.` }
          : res;
      advisory = res;
      id = (res.body.aliases || []).find((alias) => CVE.test(alias)) || "";
    }
    const none = { ok: false };
    const [n, kev, epss, osv] = await Promise.all([
      id ? nvd(id) : none,
      id ? kevMap() : none,
      id ? epssMap([id]) : { ok: false, used: [], map: new Map() },
      advisory || osvRecord(id),
    ]);
    if (!advisory && osv.ok) {
      const alias = (osv.body.aliases || []).find((row) => /^GHSA-/.test(row));
      if (alias) {
        const res = await osvRecord(alias);
        if (res.ok) advisory = res;
      }
    }
    const record = advisory || (osv.ok ? osv : null);
    if (!n.ok && !record) {
      if (n.notFound && osv.notFound)
        return {
          ok: false,
          notFound: true,
          error: `${id} is not in NVD or OSV. Check the number; a very new or reserved one has no details yet.`,
        };
      return n.notFound ? osv : n;
    }
    const metrics = (n.cve && n.cve.metrics) || {};
    const metric = ["cvssMetricV40", "cvssMetricV31", "cvssMetricV30"]
      .flatMap((key) => metrics[key] || [])
      .sort((a, b) => Number(b.type === "Primary") - Number(a.type === "Primary"))[0];
    const old = (metrics.cvssMetricV2 || [])[0];
    const fallback = record ? osvSeverity(record.body) : { severity: "unknown", score: null };
    const score = metric
      ? metric.cvssData.baseScore
      : (fallback.score ?? (old ? old.cvssData.baseScore : null));
    const severity = metric
      ? String(metric.cvssData.baseSeverity || severityOf(score)).toLowerCase()
      : fallback.severity !== "unknown"
        ? fallback.severity
        : old
          ? String(old.baseSeverity).toLowerCase()
          : "unknown";
    const summary = n.ok
      ? plainText((n.cve.descriptions || []).find((row) => row.lang === "en")?.value, 900)
      : summaryOf(record.body);
    const packages = [];
    for (const entry of (advisory && advisory.body.affected) || []) {
      const pkg = entry.package || {};
      const eco = Object.keys(ECOSYSTEMS).find((key) => ECOSYSTEMS[key].osv === pkg.ecosystem);
      if (!eco || packages.some((row) => row.ecosystem === eco && row.name === pkg.name)) continue;
      packages.push({
        ecosystem: eco,
        name: pkg.name,
        fixedIn: fixesOf(advisory.body, eco, pkg.name).fixes,
      });
    }
    const hit = kev.ok ? kev.map.get(id) : null;
    const odds = epss.map.get(id) || null;
    const links = [
      ...(id ? [`https://nvd.nist.gov/vuln/detail/${id}`] : []),
      ...(advisory ? [`https://osv.dev/vulnerability/${advisory.body.id}`] : []),
      ...((n.cve && n.cve.references) || [])
        .filter(
          (row) =>
            (row.tags || []).some((tag) => /^(?:Patch|Vendor Advisory|Mitigation)$/.test(tag)) &&
            !(row.tags || []).includes("Exploit") &&
            /^https:\/\//.test(row.url) &&
            !EXPLOIT_SITE.test(row.url),
        )
        .map((row) => row.url),
    ];
    const urgent = hit
      ? `Patch it now: CISA lists it as under attack since ${hit.dateAdded}.`
      : (score ?? 0) >= 9 || (odds && odds.likelihood >= 0.1)
        ? "Patch it soon: it is severe or likely to be attacked."
        : severity === "unknown"
          ? "No severity has been set yet, so check again later."
          : "No known attack is listed; take the fix with your next update.";
    const gaps = [
      ...(id && !n.ok && !n.notFound ? ["NVD did not answer, so this comes from OSV."] : []),
      ...(id && !kev.ok
        ? ["CISA's list of exploited flaws did not answer, so that part is unknown."]
        : []),
      ...(id && !epss.ok ? ["The EPSS forecast did not answer."] : []),
    ];
    const fixText = packages
      .filter((row) => row.fixedIn.length)
      .slice(0, 3)
      .map(
        (row) =>
          `${row.name} (${ECOSYSTEMS[row.ecosystem].label}) in ${row.fixedIn.slice(-3).join(", ")}`,
      )
      .join("; ");
    const fresh = freshness(n, kev, ...epss.used, osv, advisory);
    return {
      ok: true,
      id: id || advisory.body.id,
      aliases: record
        ? [record.body.id, ...(record.body.aliases || [])].filter((row) => row !== id)
        : [],
      ...(n.ok
        ? {
            status: n.cve.vulnStatus,
            published: day(n.cve.published),
            updated: day(n.cve.lastModified),
          }
        : {}),
      ...(!n.ok && record
        ? { published: day(record.body.published), updated: day(record.body.modified) }
        : {}),
      summary,
      severity,
      score: score ?? null,
      vector: metric ? metric.cvssData.vectorString : null,
      weaknesses: [
        ...new Set(
          n.ok
            ? (n.cve.weaknesses || [])
                .flatMap((row) => row.description || [])
                .map((row) => row.value)
                .filter((row) => /^CWE-\d+$/.test(row))
            : (record.body.database_specific && record.body.database_specific.cwe_ids) || [],
        ),
      ],
      exploited: id && kev.ok ? Boolean(hit) : null,
      ...(hit
        ? {
            exploitedSince: hit.dateAdded,
            requiredAction: plainText(hit.requiredAction, 500),
            ransomware: hit.knownRansomwareCampaignUse === "Known",
          }
        : {}),
      likelihood: odds ? odds.likelihood : null,
      percentile: odds ? odds.percentile : null,
      packages,
      priority: hit
        ? "now"
        : /^Patch it soon/.test(urgent)
          ? "soon"
          : severity === "unknown"
            ? "unknown"
            : "routine",
      links: [...new Set(links)].slice(0, 6),
      ...fresh,
      ...(gaps.length ? { note: [fresh.note, ...gaps].filter(Boolean).join(" ") } : {}),
      attribution: `${NVD_NOTICE} ${SOURCES.kev}. ${SOURCES.epss}. ${SOURCES.osv}.`,
      answer:
        `${id || advisory.body.id}: ${severity === "unknown" ? "severity not set" : severity}` +
        `${score != null ? ` (CVSS ${score})` : ""}. ${summary.length > 320 ? `${summary.slice(0, 319).trimEnd()}…` : summary} ` +
        `${odds ? `Chance of an attack in the next 30 days: ${pct(odds.likelihood)}. ` : ""}` +
        `${fixText ? `Fixed: ${fixText}. ` : ""}${urgent}${gaps.length ? ` ${gaps.join(" ")}` : ""}`,
    };
  }

  /** Is this package (and version) published there? `{ exists, hasVersion, name }`; null when that cannot be told. */
  async function onRegistry(ecosystem, name, version) {
    let known = name;
    if (ecosystem === "nuget") {
      // OSV spells NuGet names as published ("Newtonsoft.Json"), whatever the owner typed.
      const res = await api.request(
        "nuget",
        `/query?q=packageid:${encodeURIComponent(name)}&take=1`,
        {
          ttlMs: DAY,
        },
      );
      const hit = res.ok ? (res.body.data || [])[0] : null;
      if (hit && hit.id.toLowerCase() === name.toLowerCase()) known = hit.id;
    }
    const system = ECOSYSTEMS[ecosystem].depsDev;
    if (!system) return { exists: null, hasVersion: null, name: known };
    const res = await api.request(
      "depsDev",
      `/v3/systems/${system}/packages/${encodeURIComponent(ecosystem === "nuget" ? name.toLowerCase() : name)}`,
      { ttlMs: 6 * HOUR },
    );
    if (!res.ok)
      return {
        exists: res.notFound ? false : null,
        hasVersion: null,
        name: known,
        error: res.error,
      };
    const rows = res.body.versions || [];
    return {
      exists: true,
      name: known,
      hasVersion: version
        ? rows.some((row) => compareVersions(row.versionKey.version, version) === 0)
        : null,
    };
  }

  async function packageVulns(input) {
    const eco = input.ecosystem || shapeOf(String(input.package || "").trim());
    // "lodash@4.17.20" and "jinja2==3.1.2" carry the version themselves.
    const joined = /^(.+?)(?:==|(?<=.)@)(v?\d[\w.+-]*)$/.exec(String(input.package || "").trim());
    const checked = checkName(joined ? joined[1] : input.package, eco);
    if (!checked.ok) return checked;
    let version = String(input.version || (joined ? joined[2] : "")).trim();
    if (version && !/^v?\d[\w.+!-]*$/.test(version))
      return {
        ok: false,
        error: `"${version.slice(0, 40)}" is not an exact version. Give one like 4.17.20.`,
      };
    const versionFor = (one) =>
      one === "go" ? version.replace(/^(?=\d)/, "v") : version.replace(/^v/, "");
    const ecos = eco ? [eco] : COMMON;
    const places = await Promise.all(
      ecos.map((one) => onRegistry(one, checked.name, version ? versionFor(one) : "")),
    );
    let spots = ecos
      .map((one, i) => ({ eco: one, ...places[i] }))
      .filter((row) => row.exists !== false);
    if (!spots.length)
      return {
        ok: false,
        notFound: true,
        error: `There is no package called "${checked.name}" on ${ecos.map((one) => ECOSYSTEMS[one].label).join(", ")}, so nothing was checked.`,
      };
    if (!eco) {
      const sure = spots.filter((row) => row.exists && (!version || row.hasVersion));
      if (sure.length) spots = sure;
      else if (spots.every((row) => row.exists === null))
        return { ok: false, offline: true, error: places[0].error || "No answer." };
      else spots = spots.filter((row) => row.exists);
    }
    const checkedSpots = await pool(spots, 3, async (spot) => {
      const wanted = version ? versionFor(spot.eco) : "";
      const res = await osvQuery(spot.eco, spot.name, wanted);
      if (!res.ok) return { error: res.error, res };
      const weighed = await weigh(findingsOf(res.vulns, spot.eco, spot.name, wanted));
      return { spot, wanted, res, ...weighed, ...upgradeOf(weighed.rows) };
    });
    const good = checkedSpots.filter((row) => !row.error);
    if (!good.length) return checkedSpots[0].res;
    const limit = clampInt(input.limit, 1, 100, 25);
    const describe = (row) => {
      const where = `${row.spot.name}${row.wanted ? ` ${row.wanted}` : ""} (${ECOSYSTEMS[row.spot.eco].label})`;
      if (!row.rows.length)
        return row.wanted && row.spot.hasVersion === false
          ? `${where} is not a published version, and OSV has no advisory for it. Check the number.`
          : `${where}: no known vulnerability in OSV today.`;
      const top = row.rows
        .slice(0, 3)
        .map(
          (one) =>
            `${one.cve || one.id} (${one.severity}${one.exploited ? ", exploited now" : ""}) ${one.summary.replace(/\.$/, "")}`,
        )
        .join("; ");
      const count = plural(row.rows.length, "known vulnerability", "known vulnerabilities");
      const advice = !row.wanted
        ? ` Give your version to see which of them touch it.`
        : row.upgradeTo
          ? ` Update to ${row.upgradeTo} or newer${row.withoutFix ? `; ${row.withoutFix} have no fix yet` : ""}.`
          : " There is no fixed release yet.";
      return `${where}: ${count}${row.wanted ? "" : " over all versions"}. ${top}.${advice}`;
    };
    const first = good[0];
    const fresh = freshness(...good.flatMap((row) => [row.res, ...row.used]));
    const gaps = [
      ...new Set([
        ...good.flatMap((row) => row.gaps),
        ...checkedSpots.map((row) => row.error).filter(Boolean),
      ]),
    ];
    return {
      ok: true,
      results: good.map((row) => ({
        ecosystem: row.spot.eco,
        package: row.spot.name,
        version: row.wanted || null,
        published: row.wanted ? row.spot.hasVersion : null,
        affected: row.wanted ? row.rows.length > 0 : null,
        count: row.rows.length,
        ...(row.wanted ? { upgradeTo: row.upgradeTo, withoutFix: row.withoutFix } : {}),
        vulnerabilities: row.rows.slice(0, limit),
      })),
      affected: version ? good.some((row) => row.rows.length > 0) : null,
      upgradeTo: version && good.length === 1 ? first.upgradeTo : null,
      ...fresh,
      ...(gaps.length ? { note: [fresh.note, ...gaps].filter(Boolean).join(" ") } : {}),
      attribution: `${SOURCES.osv}. ${SOURCES.kev}. ${SOURCES.epss}.`,
      answer: `${good.map(describe).join(" ")}${gaps.length ? ` ${gaps.join(" ")}` : ""}`,
    };
  }

  const resolve = (target) => {
    const runtime =
      deps.runtime ||
      require("../../../knowledge/knowledge/lib/net.cjs").electronModule("toolkit-runtime.cjs");
    return runtime.resolveRead(deps.toolCtx || { root: deps.root || null }, target);
  };

  function lockfileAt(raw) {
    const asked = String(raw || "").trim() || ".";
    const spot = resolve(asked);
    if (!spot.ok) return spot;
    let stat;
    try {
      stat = fs.statSync(spot.path);
    } catch {
      return { ok: false, error: `${asked} was not found.` };
    }
    if (!stat.isDirectory()) {
      if (!kindOf(path.basename(spot.path)))
        return {
          ok: false,
          error: `${path.basename(spot.path)} is not a lock file FRIDAY can read. It reads ${LOCKFILES.join(", ")}.`,
        };
      return { ok: true, files: [spot.path] };
    }
    const names = fs.readdirSync(spot.path).filter((name) => kindOf(name));
    // package-lock.json and npm-shrinkwrap.json say the same thing: npm reads the shrinkwrap first.
    const files = names
      .filter((name) => !(name === "package-lock.json" && names.includes("npm-shrinkwrap.json")))
      .sort()
      .slice(0, 8)
      .map((name) => path.join(spot.path, name));
    return files.length
      ? { ok: true, files }
      : {
          ok: false,
          error: `There is no lock file in that folder. FRIDAY reads ${LOCKFILES.join(", ")}.`,
        };
  }

  async function scanLockfile(input) {
    const at = lockfileAt(input.path);
    if (!at.ok) return at;
    const packages = new Map();
    let skippedPrivate = 0;
    let skippedUnpinned = 0;
    const notes = [];
    for (const file of at.files) {
      const checked = resolve(file);
      if (!checked.ok) return checked;
      if (fs.statSync(file).size > MAX_LOCK_BYTES)
        return {
          ok: false,
          error: `${path.basename(file)} is larger than 30 MB, so it was not read.`,
        };
      let parsed;
      try {
        parsed = parseLockfile(path.basename(file), readText(file), {
          include: (other) => {
            const inner = resolve(path.resolve(path.dirname(file), other));
            try {
              return inner.ok && fs.statSync(inner.path).size <= MAX_LOCK_BYTES
                ? readText(inner.path)
                : null;
            } catch {
              return null;
            }
          },
        });
      } catch (error) {
        return {
          ok: false,
          error: `${path.basename(file)} could not be read: ${error.message || error}`,
        };
      }
      skippedPrivate += parsed.skippedPrivate;
      skippedUnpinned += parsed.skippedUnpinned;
      notes.push(...(parsed.notes || []));
      for (const row of parsed.packages)
        packages.set(`${row.ecosystem} ${row.name} ${row.version}`, row);
    }
    const files = at.files.map((file) => path.basename(file));
    const all = [...packages.values()];
    const list = all.slice(0, MAX_PACKAGES);
    if (all.length > list.length)
      notes.push(`Only the first ${MAX_PACKAGES} of ${all.length} packages were checked.`);
    if (skippedPrivate)
      notes.push(
        `${plural(skippedPrivate, "package")} from a private registry, a folder or a git address ${skippedPrivate === 1 ? "was" : "were"} not checked, so the name stays on this PC.`,
      );
    if (skippedUnpinned)
      notes.push(
        `${plural(skippedUnpinned, "entry", "entries")} without an exact version could not be checked.`,
      );
    if (!list.length)
      return {
        ok: false,
        files,
        error: `${files.join(", ")} names no public package with an exact version, so nothing was checked.${notes.length ? ` ${notes.join(" ")}` : ""}`,
      };
    if (input.probe) return { ok: true, probe: true, files, packages: list.length };

    // Names and versions only; 500 a request.
    const chunks = [];
    for (let i = 0; i < list.length; i += 500) chunks.push(list.slice(i, i + 500));
    const answers = await pool(chunks, 4, async (chunk) =>
      api.request("osv", "/v1/querybatch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          queries: chunk.map((row) => ({
            package: { name: row.name, ecosystem: ECOSYSTEMS[row.ecosystem].osv },
            version: row.version,
          })),
        }),
        ttlMs: 6 * HOUR,
        timeoutMs: 60_000,
        maxBytes: 24 * 1024 * 1024,
      }),
    );
    const failed = answers.find((res) => !res.ok);
    if (failed) return { ...failed, error: `Nothing was decided: ${failed.error}` };
    if (answers.some((res, c) => (res.body?.results || []).length !== chunks[c].length))
      return {
        ok: false,
        error: "Nothing was decided: OSV did not answer for every package. Try again later.",
      };
    const hits = [];
    answers.forEach((res, c) =>
      (res.body.results || []).forEach((row, i) => {
        if (row && row.vulns && row.vulns.length)
          hits.push({
            row: chunks[c][i],
            ids: row.vulns.map((one) => one.id),
            more: Boolean(row.next_page_token),
          });
      }),
    );
    const ids = [...new Set(hits.flatMap((hit) => hit.ids))];
    const records = new Map();
    const used = [...answers];
    await pool(ids.slice(0, MAX_DETAILS), 8, async (id) => {
      const res = await osvRecord(id);
      if (!res.ok) return;
      used.push(res);
      if (!res.body.withdrawn) records.set(id, res.body);
      else records.set(id, null);
    });
    const unread = ids.filter((id) => !records.has(id)).length;
    if (unread)
      notes.push(
        `The details of ${plural(unread, "advisory", "advisories")} could not be read, so they show only as a number.`,
      );
    if (hits.some((hit) => hit.more))
      notes.push(
        "A package has more advisories than one answer holds; look it up by name for all of them.",
      );
    const found = hits
      .map(({ row, ids: own }) => ({
        ...row,
        vulns: own
          .filter((id) => records.get(id) !== null)
          .map(
            (id) =>
              records.get(id) || { id, aliases: [], summary: "Details not read.", affected: [] },
          ),
      }))
      .filter((row) => row.vulns.length)
      .map((row) => ({
        ...row,
        findings: findingsOf(row.vulns, row.ecosystem, row.name, row.version),
      }));
    const weighed = await weigh(
      found.flatMap((row, i) => row.findings.map((finding) => ({ ...finding, owner: i }))),
    );
    const byOwner = new Map();
    weighed.rows.forEach(({ owner, ...finding }) => {
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(finding);
    });
    // The rows come most urgent first, so the packages do too.
    const affected = [...byOwner.entries()].map(([owner, rows]) => ({
      ecosystem: found[owner].ecosystem,
      package: found[owner].name,
      version: found[owner].version,
      worst: rows.reduce(
        (worst, row) => ((RANK[row.severity] ?? -1) > (RANK[worst] ?? -1) ? row.severity : worst),
        rows[0].severity,
      ),
      exploited: rows.some((row) => row.exploited === true),
      ...upgradeOf(rows),
      vulnerabilities: rows.map((row) => ({
        id: row.id,
        cve: row.cve,
        summary: row.summary,
        severity: row.severity,
        fixedIn: row.fixedIn,
        exploited: row.exploited ?? null,
        likelihood: row.likelihood ?? null,
      })),
    }));
    const total = weighed.rows.length;
    const counts = {};
    for (const row of weighed.rows) counts[row.severity] = (counts[row.severity] || 0) + 1;
    const limit = clampInt(input.limit, 1, 200, 40);
    const fresh = freshness(...used, ...weighed.used);
    const note = [fresh.note, ...weighed.gaps, ...notes].filter(Boolean).join(" ");
    const list3 = affected
      .slice(0, 5)
      .map(
        (row) =>
          `${row.package} ${row.version} (${row.worst}${row.exploited ? ", exploited now" : ""}) ${row.upgradeTo ? `→ ${row.upgradeTo}` : "has no fix yet"}`,
      )
      .join("; ");
    return {
      ok: true,
      files,
      checked: list.length,
      skippedPrivate,
      skippedUnpinned,
      vulnerablePackages: affected.length,
      vulnerabilities: total,
      bySeverity: counts,
      packages: affected.slice(0, limit),
      ...fresh,
      ...(note ? { note } : {}),
      attribution: `${SOURCES.osv}. ${SOURCES.kev}. ${SOURCES.epss}.`,
      answer:
        (affected.length
          ? `${files.join(", ")}: ${affected.length} of ${list.length} packages have known vulnerabilities (${total} in all). Fix first: ${list3}.`
          : `${files.join(", ")}: none of the ${list.length} packages checked has a known vulnerability in OSV today.`) +
        (notes.length || weighed.gaps.length ? ` ${[...weighed.gaps, ...notes].join(" ")}` : ""),
    };
  }

  async function exploitedList(input) {
    const kev = await kevMap();
    if (!kev.ok) return kev;
    const text = String(input.query || "").trim();
    const wanted = text.toLowerCase().split(/\s+/).filter(Boolean);
    const days = input.days == null ? null : clampInt(input.days, 1, 3650, 30);
    const since = days ? new Date(now() - days * DAY).toISOString().slice(0, 10) : null;
    const rows = kev.list
      .filter((row) => {
        if (since && row.dateAdded < since) return false;
        if (input.ransomware === true && row.knownRansomwareCampaignUse !== "Known") return false;
        const hay =
          `${row.cveID} ${row.vendorProject} ${row.product} ${row.vulnerabilityName}`.toLowerCase();
        return wanted.every((word) => hay.includes(word));
      })
      .sort((a, b) => (a.dateAdded < b.dateAdded ? 1 : a.dateAdded > b.dateAdded ? -1 : 0));
    const limit = clampInt(input.limit, 1, 100, 10);
    const shown = rows.slice(0, limit).map((row) => ({
      cve: row.cveID,
      vendor: row.vendorProject,
      product: row.product,
      name: plainText(row.vulnerabilityName, 200),
      summary: plainText(row.shortDescription, 300),
      added: row.dateAdded,
      dueDate: row.dueDate,
      ransomware: row.knownRansomwareCampaignUse === "Known",
      action: plainText(row.requiredAction, 240),
      url: `https://nvd.nist.gov/vuln/detail/${row.cveID}`,
    }));
    const about =
      `${text ? ` for "${text}"` : ""}${since ? ` added in the last ${plural(days, "day")}` : ""}` +
      `${input.ransomware === true ? " and used in ransomware" : ""}`;
    return {
      ok: true,
      total: kev.list.length,
      matches: rows.length,
      catalogueVersion: kev.body.catalogVersion || null,
      flaws: shown,
      ...freshness(kev),
      attribution: `${SOURCES.kev}.`,
      answer: rows.length
        ? `${plural(rows.length, "flaw")} under attack${about}, newest first: ` +
          `${shown
            .slice(0, 6)
            .map((row) => `${row.cve} ${row.vendor} ${row.product} (${row.added})`)
            .join("; ")}.`
        : `CISA's list of ${kev.list.length} exploited flaws has none${about}. That does not mean the product has no flaws.`,
    };
  }

  async function exploitLikelihood(input) {
    const cves = cvesIn(input.cve);
    if (!cves.length)
      return { ok: false, error: 'Give a CVE number, for example "CVE-2021-44228".' };
    if (cves.length > 60) return { ok: false, error: "At most 60 CVE numbers at a time." };
    const [epss, kev] = await Promise.all([epssMap(cves), kevMap()]);
    if (!epss.ok) return { ok: false, error: epss.error };
    const rows = cves
      .map((one) => {
        const odds = epss.map.get(one);
        return {
          cve: one,
          likelihood: odds ? odds.likelihood : null,
          percentile: odds ? odds.percentile : null,
          date: odds ? odds.date : null,
          exploited: kev.ok ? kev.map.has(one) : null,
        };
      })
      .sort(
        (a, b) =>
          Number(b.exploited) - Number(a.exploited) || (b.likelihood ?? -1) - (a.likelihood ?? -1),
      );
    return {
      ok: true,
      scores: rows,
      ...freshness(...epss.used, kev),
      attribution: `${SOURCES.epss}. ${SOURCES.kev}.`,
      answer:
        `${rows
          .slice(0, 12)
          .map((row) =>
            row.likelihood == null
              ? `${row.cve}: no EPSS score yet${row.exploited ? ", but it is on CISA's list of attacked flaws" : ""}`
              : `${row.cve}: ${pct(row.likelihood)} chance of an attack in the next 30 days, higher than ${Math.floor(row.percentile * 100)}% of all scored flaws${row.exploited ? "; already under attack (CISA)" : ""}`,
          )
          .join(". ")}. A forecast is no proof: a low number is not "safe".` +
        (kev.ok ? "" : " CISA's list did not answer, so attacks already seen are not shown."),
    };
  }

  /* ------------------------------------------------------------ end of life */

  const fold = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, " ")
      .trim();

  /** "Windows 10", "python 3.9", "Node.js v18" → the product row and the version words after its name. */
  function matchProduct(list, text) {
    const said = fold(text);
    let best = null;
    for (const row of list) {
      for (const name of [row.name, row.label, ...(row.aliases || [])]) {
        const key = fold(name);
        if (!key || !(said === key || said.startsWith(`${key} `))) continue;
        if (!best || key.length > best.key.length) best = { row, key };
      }
    }
    if (best) return { row: best.row, rest: said.slice(best.key.length).trim() };
    // "python3.9" and "php8"
    const glued = /^([a-z][a-z .-]*?)\s*v?(\d[\d.]*)$/.exec(said);
    if (glued && !said.includes(" ")) return matchProduct(list, `${glued[1]} ${glued[2]}`);
    return null;
  }

  /** The releases a version means: "3.9.7" → 3.9, "10" → every Windows 10 release, "22.04" → 22.04. */
  function matchReleases(releases, version) {
    const text = fold(version)
      .replace(/^v(?=\d)/, "")
      .replace(/^version /, "");
    if (!text) return [];
    const names = (row) => [fold(row.name), fold(row.label), fold(row.codename)].filter(Boolean);
    const exact = releases.filter((row) => names(row).includes(text));
    if (exact.length) return exact;
    const starts = releases.filter((row) =>
      names(row).some((name) => name.startsWith(`${text} `) || name.startsWith(`${text}.`)),
    );
    if (starts.length) return starts;
    const named =
      text.split(" ").length > 1 || /[a-z]/.test(text)
        ? releases.filter((row) =>
            names(row).some((name) =>
              text.split(" ").every((word) => name.split(" ").includes(word)),
            ),
          )
        : [];
    if (named.length) return named;
    // A patch number belongs to its release ("3.9.7" is 3.9); a release that does not exist ("3.99") matches nothing.
    for (let short = text; /^\d[\d.]*\.\d+$/.test(short);) {
      short = short.replace(/\.\d+$/, "");
      const hit = releases.filter((row) => names(row).includes(short));
      if (hit.length) return hit;
    }
    return [];
  }

  async function endOfLife(input) {
    const said = String(input.product || "").trim();
    if (!said)
      return { ok: false, error: 'Which software? For example "python 3.9" or "Windows 10".' };
    const all = await api.request("eol", "/api/v1/products/", { ttlMs: 7 * DAY });
    if (!all.ok) return all;
    const list = all.body.result || [];
    const hit = matchProduct(list, said);
    if (!hit) {
      const words = fold(said)
        .split(" ")
        .filter((word) => word.length > 2);
      const near = list
        .filter((row) => words.some((word) => fold(`${row.label} ${row.name}`).includes(word)))
        .slice(0, 8)
        .map((row) => row.label);
      return {
        ok: false,
        notFound: true,
        suggestions: near,
        error: `endoflife.date does not cover "${said.slice(0, 80)}".${near.length ? ` It does cover ${near.join(", ")}.` : ""}`,
      };
    }
    const res = await api.request("eol", `/api/v1/products/${encodeURIComponent(hit.row.name)}/`, {
      ttlMs: DAY,
    });
    if (!res.ok) return res;
    const product = res.body.result;
    const today = new Date(now()).toISOString().slice(0, 10);
    const rowOf = (row) => {
      // The date decides on the day itself; a cached copy can be a day old.
      const ended = row.eolFrom ? row.eolFrom <= today : row.isEol === true;
      const left = row.eolFrom
        ? Math.round((Date.parse(row.eolFrom) - Date.parse(today)) / DAY)
        : null;
      return {
        release: row.name,
        label: row.label,
        released: row.releaseDate || null,
        ended,
        endOfLife: row.eolFrom || null,
        daysLeft: left != null && left > 0 ? left : null,
        ...(row.isLts ? { lts: true } : {}),
        ...(row.eoesFrom ? { extendedSupportUntil: row.eoesFrom } : {}),
        latest: row.latest ? row.latest.name : null,
        latestDate: (row.latest && row.latest.date) || null,
      };
    };
    const wanted = String(input.version || "").trim() || hit.rest;
    const releases = product.releases || [];
    const picked = wanted ? matchReleases(releases, wanted) : [];
    const supported = releases.map(rowOf).filter((row) => !row.ended);
    const newest = supported[0] || null;
    const say = (row) => {
      // "Microsoft Windows Server" + "Windows Server 2016" says the name once.
      const own = product.label.split(" ");
      const at = own.findIndex((_, i) => row.label.startsWith(`${own.slice(i).join(" ")} `));
      const name = `${at < 0 ? product.label : own.slice(0, at).join(" ")} ${row.label}`.trim();
      if (row.ended)
        return (
          `${name} is out of support${row.endOfLife ? ` since ${row.endOfLife}` : ""}: it gets no security fixes` +
          `${row.extendedSupportUntil && row.extendedSupportUntil > today ? ` unless you have extended support (until ${row.extendedSupportUntil})` : ""}`
        );
      return (
        `${name} is supported${row.endOfLife ? ` until ${row.endOfLife} (${plural(row.daysLeft, "day")} left)` : ", with no end date set"}` +
        `${row.latest ? `, newest ${row.latest}` : ""}`
      );
    };
    const rows = (picked.length ? picked : releases).map(rowOf);
    const base = {
      ok: true,
      product: product.label,
      ...(wanted ? { version: wanted } : {}),
      releases: rows.slice(0, 40),
      supported: supported.map((row) => row.label).slice(0, 20),
      url: (product.links && product.links.html) || `https://endoflife.date/${product.name}`,
      ...freshness(all, res),
      attribution: `${SOURCES.eol}.`,
    };
    if (wanted && !picked.length)
      return {
        ok: false,
        notFound: true,
        product: product.label,
        supported: base.supported,
        error: `endoflife.date has no ${product.label} release "${wanted}".${base.supported.length ? ` Supported now: ${base.supported.slice(0, 8).join(", ")}.` : ""}`,
      };
    if (picked.length)
      return {
        ...base,
        ended: rows.every((row) => row.ended),
        answer:
          `${rows.slice(0, 4).map(say).join(". ")}.` +
          `${rows.length > 4 ? ` And ${rows.length - 4} more releases.` : ""}` +
          `${rows.every((row) => row.ended) && newest ? ` Move to ${product.label} ${newest.label}.` : ""}`,
      };
    return {
      ...base,
      answer: supported.length
        ? `Supported ${product.label} releases: ${supported
            .slice(0, 8)
            .map((row) => `${row.label}${row.endOfLife ? ` until ${row.endOfLife}` : ""}`)
            .join(", ")}.`
        : `No ${product.label} release is supported any more.`,
    };
  }

  return {
    cve,
    package_vulns: packageVulns,
    scan_lockfile: scanLockfile,
    exploited_list: exploitedList,
    exploit_likelihood: exploitLikelihood,
    end_of_life: endOfLife,
  };
}

module.exports = { create, fixesOf, osvSeverity, HOSTS, NVD_NOTICE };

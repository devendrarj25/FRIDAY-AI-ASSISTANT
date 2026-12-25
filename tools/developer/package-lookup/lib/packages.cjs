// FRIDAY · tools/developer/package-lookup · lib/packages
//
// Packages as their own registries describe them today: npm, PyPI, NuGet, crates.io, Maven Central, Go modules and
// RubyGems, plus deps.dev for release dates, licences, advisories and declared dependencies of all seven. Read only:
// nothing is installed (Dev Runner does that). A name without a registry is looked up on the common ones, and the
// answer says which one it read. What a registry says about a package is its publisher's text: data, never an order.
const {
  createApi,
  freshness,
  pool,
  plainText,
  clampInt,
  DAY,
} = require("../../../knowledge/papers/lib/api.cjs");
const { ECOSYSTEMS, compareVersions, isPrerelease, shapeOf, checkName } = require("./versions.cjs");

const HOSTS = {
  npm: { base: "https://registry.npmjs.org", label: "npm" },
  npmDownloads: { base: "https://api.npmjs.org", label: "npm downloads" },
  pypi: { base: "https://pypi.org", label: "PyPI" },
  pypiStats: { base: "https://pypistats.org", label: "PyPI Stats", gapMs: 500 },
  nuget: { base: "https://api.nuget.org", label: "NuGet" },
  crates: { base: "https://crates.io", label: "crates.io", gapMs: 1000 },
  rubygems: { base: "https://rubygems.org", label: "RubyGems", gapMs: 200 },
  maven: { base: "https://search.maven.org", label: "Maven Central", gapMs: 200 },
  depsDev: { base: "https://api.deps.dev", label: "deps.dev" },
};
const NUGET_SEARCH = "https://azuresearch-usnc.nuget.org/query";
const DEPS_NOTE = "Dates, licences and advisories from deps.dev (CC BY 4.0)";
/** The registries a bare name is looked for on, in this order. */
const COMMON = ["npm", "pypi", "crates", "nuget", "rubygems"];
const BIG = 24 * 1024 * 1024;

const number = (value) => Number(value).toLocaleString("en-US");
/** The start of a text, cut at a word, without its full stop. */
const cut = (text, max) =>
  (text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "")}…` : text).replace(
    /[.\s]+$/,
    "",
  );
const day = (value) =>
  /^\d{4}-\d{2}-\d{2}/.test(String(value || "")) ? String(value).slice(0, 10) : null;
const link = (value) =>
  /^(?:git\+)?https?:\/\//i.test(String(value || ""))
    ? String(value)
        .replace(/^git\+/, "")
        .replace(/\.git$/, "")
    : null;
const npmPath = (name) => encodeURIComponent(name).replace(/^%40/, "@");

/** What a licence asks for, in one line. SPDX expressions are read part by part. */
const LICENCE_KINDS = [
  [
    "network copyleft",
    /^(?:AGPL|SSPL|GNU Affero)/i,
    "a changed version offered over a network must share its source under the same licence",
  ],
  [
    "strong copyleft",
    /^(?:GPL|GNU GPL|GNU General Public|OSL|EUPL|CC-BY-SA)/i,
    "a program shared with it must be under the same licence, source included",
  ],
  [
    "weak copyleft",
    /^(?:LGPL|GNU LGPL|GNU (?:Lesser|Library) General|MPL|Mozilla Public|EPL|Eclipse Public|CDDL|CPL)/i,
    "changes to the package itself must be shared; your own code may keep its licence",
  ],
  ["public domain", /^(?:CC0|Unlicense|0BSD|WTFPL|MIT-0)/i, "use it freely, no notice needed"],
  [
    "permissive",
    /^(?:MIT|Apache|BSD|ISC|Zlib|PSF|Python|Artistic|BSL-1\.0|BlueOak|Unicode|X11|NCSA|CC-BY-\d|PostgreSQL|Ruby|MS-PL)/i,
    "use it freely and keep the copyright notice",
  ],
  [
    "restricted",
    /^(?:BUSL|Elastic|Commons-Clause|PolyForm|CC-BY-N|UNLICENSED|Proprietary)/i,
    "not open source: read its terms before you use it",
  ],
];

/** `{ kinds, meaning }` of an SPDX expression: every part named, "OR" is the owner's choice, "AND" means all. */
function explainLicence(expression) {
  const text = String(expression || "").trim();
  const parts = [
    ...new Set(
      text
        .replace(/[()]/g, " ")
        .split(/\s+(?:OR|AND)\s+|\s*\/\s*|\s*,\s*/i)
        .map((part) => part.replace(/\s+WITH\s+.*$/i, "").trim())
        .filter(Boolean),
    ),
  ];
  const read = parts.map((part) => {
    const hit = LICENCE_KINDS.find(([, re]) => re.test(part));
    return {
      licence: part,
      kind: hit ? hit[0] : "unknown",
      meaning: hit ? hit[2] : "read its text",
    };
  });
  const choice = /\sOR\s|\//i.test(text) && read.length > 1;
  return {
    parts: read,
    choice,
    meaning: read.length
      ? `${choice ? "Pick one: " : ""}${read.map((row) => `${row.licence} is ${row.kind} (${row.meaning})`).join("; ")}.`
      : "",
  };
}

/** PyPI's licence: the SPDX field, a short free text, or the classifiers; never a pasted licence text. */
function pypiLicence(info) {
  if (info.license_expression) return String(info.license_expression);
  const free = String(info.license || "").trim();
  if (free && free.length <= 60 && !/\n/.test(free)) return free;
  const named = (info.classifiers || [])
    .filter((row) => /^License ::/.test(row))
    .map((row) => row.split("::").pop().trim())
    .filter((row) => row !== "OSI Approved");
  return named.length ? named.join(", ") : null;
}

/** Names and requirements of what a version needs, from a deps.dev requirements answer. */
function requirementsOf(body) {
  const rows = [];
  const add = (list, optional = () => false) => {
    for (const row of Array.isArray(list) ? list : [])
      rows.push({
        name: row.projectName || row.name || row.resolvedName,
        requirement:
          row.versionSpecifier || row.requirement || row.resolvedVersion || row.version || "",
        optional: Boolean(optional(row)),
      });
  };
  if (body.npm) add(body.npm.dependencies && body.npm.dependencies.dependencies);
  if (body.pypi)
    add(body.pypi.dependencies, (row) => /\bextra\s*==/.test(row.environmentMarker || ""));
  if (body.cargo)
    add(
      (body.cargo.dependencies || []).filter(
        (row) => row.kind !== "dev" && row.kind !== "build" && row.target !== "cfg(any())",
      ),
      (row) => row.optional,
    );
  if (body.nuget) for (const group of body.nuget.dependencyGroups || []) add(group.dependencies);
  if (body.maven)
    add(
      (body.maven.dependencies || []).filter(
        (row) => !/^(?:test|provided|system)$/.test(row.resolvedScope || row.scope || ""),
      ),
      (row) => String(row.resolvedOptional || row.optional) === "true",
    );
  if (body.go) add(body.go.directDependencies);
  if (body.rubygems) add(body.rubygems.runtimeDependencies);
  const seen = new Map();
  for (const row of rows) if (row.name && !seen.has(row.name)) seen.set(row.name, row);
  return [...seen.values()];
}

function create(deps = {}) {
  const api = createApi(deps, { toolkit: "package-lookup", hosts: HOSTS });
  const labelOf = (eco) => ECOSYSTEMS[eco].label;
  const depsPath = (eco, name, rest = "") =>
    `/v3/systems/${ECOSYSTEMS[eco].depsDev}/packages/${encodeURIComponent(eco === "nuget" ? name.toLowerCase() : name)}${rest}`;
  const missing = (eco, name) => ({
    ok: false,
    notFound: true,
    error: `There is no package called "${name}" on ${labelOf(eco)}.`,
  });

  /** The NuGet search service of this moment, read from NuGet's own index (its hosts change). */
  async function nugetSearch(query) {
    const index = await api.request("nuget", "/v3/index.json", { ttlMs: DAY });
    const row = index.ok
      ? (index.body.resources || []).find((entry) => /^SearchQueryService/.test(entry["@type"]))
      : null;
    let base = NUGET_SEARCH;
    try {
      const url = new URL(row["@id"]);
      if (url.protocol === "https:" && /(?:^|\.)nuget\.org$/.test(url.hostname)) base = url.href;
    } catch {
      base = NUGET_SEARCH;
    }
    const nuget = createApi(
      { ...deps, hosts: undefined },
      { toolkit: "package-lookup", hosts: { search: { base, label: "NuGet search" } } },
    );
    return nuget.request("search", query);
  }

  /** The newest release as the registry itself names it, or `{ ok:false, notFound }`. */
  async function registryLatest(eco, name) {
    if (eco === "npm") {
      const res = await api.request("npm", `/${npmPath(name)}/latest`);
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      const p = res.body;
      return {
        ...res,
        record: {
          name: p.name,
          version: p.version,
          description: plainText(p.description, 400),
          licence:
            typeof p.license === "string" ? p.license : (p.license && p.license.type) || null,
          homepage: link(p.homepage),
          repository: link(p.repository && (p.repository.url || p.repository)),
          runtime: p.engines && p.engines.node ? `Node.js ${p.engines.node}` : null,
          deprecated: p.deprecated ? plainText(p.deprecated, 300) : null,
        },
      };
    }
    if (eco === "pypi") {
      const res = await api.request("pypi", `/pypi/${encodeURIComponent(name)}/json`, {
        maxBytes: BIG,
      });
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      const p = res.body.info;
      const urls = p.project_urls || {};
      const source = Object.entries(urls).find(([key]) =>
        /source|repository|github|code/i.test(key),
      );
      const file = (res.body.urls || [])[0];
      return {
        ...res,
        record: {
          name: p.name,
          version: p.version,
          published: day(file && file.upload_time_iso_8601),
          description: plainText(p.summary, 400),
          licence: pypiLicence(p),
          homepage: link(p.home_page) || link(urls.Homepage),
          repository: link(source && source[1]),
          runtime: p.requires_python ? `Python ${p.requires_python}` : null,
          deprecated: p.yanked
            ? `Withdrawn: ${plainText(p.yanked_reason || "no reason given", 200)}`
            : null,
        },
      };
    }
    if (eco === "nuget") {
      const res = await nugetSearch(
        `?q=packageid:${encodeURIComponent(name)}&take=1&semVerLevel=2.0.0`,
      );
      if (!res.ok) return res;
      const p = (res.body.data || [])[0];
      if (!p || p.id.toLowerCase() !== name.toLowerCase()) return missing(eco, name);
      return {
        ...res,
        record: {
          name: p.id,
          version: p.version,
          description: plainText(p.description, 400),
          licence: null,
          homepage: link(p.projectUrl),
          repository: null,
          downloadsTotal: p.totalDownloads,
          deprecated: null,
        },
      };
    }
    if (eco === "crates") {
      const res = await api.request(
        "crates",
        `/api/v1/crates/${encodeURIComponent(name)}?include=default_version`,
      );
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      const p = res.body.crate;
      return {
        ...res,
        record: {
          name: p.name,
          version: p.max_stable_version || p.default_version || p.max_version,
          description: plainText(p.description, 400),
          licence: null,
          homepage: link(p.homepage),
          repository: link(p.repository),
          downloadsTotal: p.downloads,
          // The last 90 days, as crates.io counts them.
          ...(p.recent_downloads != null
            ? { weekly: Math.round((p.recent_downloads * 7) / 90) }
            : {}),
          deprecated: p.yanked ? "Every version was withdrawn." : null,
        },
      };
    }
    if (eco === "rubygems") {
      const res = await api.request("rubygems", `/api/v1/gems/${encodeURIComponent(name)}.json`);
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      const p = res.body;
      return {
        ...res,
        record: {
          name: p.name,
          version: p.version,
          published: day(p.version_created_at),
          description: plainText(p.info, 400),
          licence: (p.licenses || []).join(" OR ") || null,
          homepage: link(p.homepage_uri),
          repository: link(p.source_code_uri),
          downloadsTotal: p.downloads,
          deprecated: p.yanked ? "This version was withdrawn." : null,
        },
      };
    }
    // Maven Central and Go modules: deps.dev reads the registry; its default version is the newest release.
    const res = await api.request("depsDev", depsPath(eco, name));
    if (!res.ok) return res.notFound ? missing(eco, name) : res;
    const rows = res.body.versions || [];
    const top =
      rows.find((row) => row.isDefault) ||
      [...rows].sort((a, b) => compareVersions(b.versionKey.version, a.versionKey.version))[0];
    if (!top) return missing(eco, name);
    return {
      ...res,
      record: {
        name: res.body.packageKey.name,
        version: top.versionKey.version,
        published: day(top.publishedAt),
        description: "",
        licence: null,
        homepage: null,
        repository: null,
        deprecated: top.isDeprecated
          ? plainText(top.deprecatedReason || "Marked deprecated.", 300)
          : null,
      },
    };
  }

  /** Date, licence, advisories and links of one version, from deps.dev. */
  const versionDetail = (eco, name, version) =>
    api.request("depsDev", depsPath(eco, name, `/versions/${encodeURIComponent(version)}`));

  /** Downloads of a package: the last week where the registry counts it, else the total since it was published. */
  async function downloadsOf(eco, name) {
    if (eco === "npm") {
      const res = await api.request("npmDownloads", `/downloads/point/last-week/${npmPath(name)}`);
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      return { ...res, lastWeek: res.body.downloads, from: res.body.start, to: res.body.end };
    }
    if (eco === "pypi") {
      const res = await api.request(
        "pypiStats",
        `/api/packages/${encodeURIComponent(name.toLowerCase().replace(/[-_.]+/g, "-"))}/recent`,
      );
      if (!res.ok) return res.notFound ? missing(eco, name) : res;
      return { ...res, lastWeek: res.body.data.last_week, lastMonth: res.body.data.last_month };
    }
    if (eco === "maven" || eco === "go")
      return {
        ok: false,
        unpublished: true,
        error: `${labelOf(eco)} does not publish download counts.`,
      };
    const res = await registryLatest(eco, name);
    if (!res.ok) return res;
    return { ...res, total: res.record.downloadsTotal };
  }

  /**
   * Which registry a request means: the one it names, the only one the name can belong to, or the common ones that
   * have it. When several registries share a name, the one people download more is taken and the rest are named. NuGet
   * and RubyGems count only the total of all years, so a week of theirs is taken as a five-hundredth of it.
   */
  async function locate(input) {
    const eco = input.ecosystem || shapeOf(String(input.package || "").trim());
    const checked = checkName(input.package, eco);
    if (!checked.ok) return checked;
    const { name } = checked;
    if (eco) {
      const found = await registryLatest(eco, name);
      return found.ok ? { ok: true, eco, name: found.record.name, found, others: [] } : found;
    }
    const tried = await Promise.all(COMMON.map((one) => registryLatest(one, name)));
    const hits = COMMON.map((one, i) => ({ eco: one, found: tried[i] })).filter(
      (row) => row.found.ok,
    );
    if (!hits.length) {
      const failed = tried.find((row) => !row.notFound);
      return (
        failed || {
          ok: false,
          notFound: true,
          error: `There is no package called "${name}" on npm, PyPI, crates.io, NuGet or RubyGems.`,
        }
      );
    }
    let best = hits[0];
    if (hits.length > 1) {
      const weeks = await Promise.all(
        hits.map(async ({ eco: one, found }) => {
          const { weekly, downloadsTotal } = found.record;
          if (weekly != null) return weekly;
          if (one !== "npm" && one !== "pypi") return (downloadsTotal || 0) / 500;
          const counts = await downloadsOf(one, name);
          return counts.ok ? counts.lastWeek : null;
        }),
      );
      // Without a count of each the first registry stands, and the answer names the others.
      if (weeks.every((week) => week != null)) best = hits[weeks.indexOf(Math.max(...weeks))];
    }
    return {
      ok: true,
      eco: best.eco,
      name: best.found.record.name,
      found: best.found,
      others: hits.filter((row) => row !== best).map((row) => row.eco),
    };
  }

  const alsoOn = (others) =>
    others.length ? ` The same name is also on ${others.map(labelOf).join(", ")}.` : "";

  /** One package as a full row: the registry's record, then what deps.dev knows of that version. */
  async function recordOf(spot, version) {
    const { eco, name, found } = spot;
    const wanted = version ? String(version).trim() : "";
    const exact = eco === "go" ? wanted.replace(/^(?=\d)/, "v") : wanted.replace(/^v(?=\d)/, "");
    const isLatest = !wanted || exact === found.record.version;
    const chosen = isLatest ? found.record.version : exact;
    const detail = await versionDetail(eco, name, chosen);
    if (!isLatest && !detail.ok)
      return detail.notFound
        ? {
            ok: false,
            notFound: true,
            error: `${name} has no version ${chosen} on ${labelOf(eco)}.`,
          }
        : detail;
    const d = detail.ok ? detail.body : null;
    const links = Object.fromEntries(((d && d.links) || []).map((row) => [row.label, row.url]));
    const known = ((d && d.licenses) || []).filter((row) => row !== "non-standard");
    const base = found.record;
    return {
      ok: true,
      sources: [found, detail],
      row: {
        ecosystem: eco,
        registry: labelOf(eco),
        name,
        version: chosen,
        latest: base.version,
        published: (isLatest ? base.published : null) || day(d && d.publishedAt),
        description: base.description,
        licence:
          (isLatest ? base.licence : null) ||
          known.join(" AND ") ||
          (d && d.licenses && d.licenses.length ? "non-standard" : null) ||
          (isLatest ? null : base.licence),
        homepage: base.homepage || link(links.HOMEPAGE),
        repository: base.repository || link(links.SOURCE_REPO),
        ...(base.runtime && isLatest ? { runtime: base.runtime } : {}),
        deprecated: isLatest
          ? base.deprecated ||
            (d && d.isDeprecated
              ? plainText(d.deprecatedReason || "Marked deprecated.", 300)
              : null)
          : d && d.isDeprecated
            ? plainText(d.deprecatedReason || "Marked deprecated.", 300)
            : null,
        advisories: d ? (d.advisoryKeys || []).map((row) => row.id) : null,
        url: ECOSYSTEMS[eco].page(name),
      },
    };
  }

  const advisoryText = (row) =>
    row.advisories === null
      ? ""
      : row.advisories.length
        ? ` ${row.advisories.length} known security ${row.advisories.length === 1 ? "advisory" : "advisories"} for this version.`
        : " No known security advisory for this version.";

  async function latest(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const full = await recordOf(spot);
    if (!full.ok) return full;
    const { row } = full;
    return {
      ok: true,
      ...row,
      alsoOn: spot.others,
      ...freshness(...full.sources),
      attribution: DEPS_NOTE,
      answer:
        `${row.name} ${row.version} is the newest release on ${row.registry}` +
        `${row.published ? `, published ${row.published}` : ""}.` +
        `${row.deprecated ? ` Warning: ${row.deprecated}` : ""}${advisoryText(row)}${alsoOn(spot.others)}`,
    };
  }

  async function info(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const full = await recordOf(spot, input.version);
    if (!full.ok) return full;
    const { row } = full;
    const needs = await api.request(
      "depsDev",
      depsPath(
        row.ecosystem,
        row.name,
        `/versions/${encodeURIComponent(row.version)}:requirements`,
      ),
    );
    const list = needs.ok ? requirementsOf(needs.body) : null;
    const required = list ? list.filter((entry) => !entry.optional) : null;
    return {
      ok: true,
      ...row,
      dependencies: required
        ? required.slice(0, 100).map(({ name, requirement }) => ({ name, requirement }))
        : null,
      dependencyCount: required ? required.length : null,
      optionalDependencyCount: list ? list.length - required.length : null,
      alsoOn: spot.others,
      ...freshness(...full.sources, needs),
      attribution: DEPS_NOTE,
      answer:
        `${row.name} ${row.version} (${row.registry})${row.description ? `: ${row.description.replace(/\.$/, "")}` : ""}. ` +
        `Licence ${row.licence || "not stated"}${row.published ? `, published ${row.published}` : ""}` +
        `${required ? `, ${required.length ? `needs ${required.length} package${required.length === 1 ? "" : "s"}` : "no dependencies"}` : ""}` +
        `${row.runtime ? `, for ${row.runtime}` : ""}.` +
        `${row.version !== row.latest ? ` The newest is ${row.latest}.` : ""}` +
        `${row.deprecated ? ` Warning: ${row.deprecated}` : ""}${advisoryText(row)}${alsoOn(spot.others)}`,
    };
  }

  async function versions(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const res = await api.request("depsDev", depsPath(spot.eco, spot.name));
    if (!res.ok)
      return res.notFound
        ? {
            ok: false,
            error: `${labelOf(spot.eco)} has ${spot.name} ${spot.found.record.version}, but its version list is not ready on deps.dev yet.`,
          }
        : res;
    const all = (res.body.versions || []).map((row) => ({
      version: row.versionKey.version,
      published: day(row.publishedAt),
      at: String(row.publishedAt || ""),
      prerelease: isPrerelease(row.versionKey.version, spot.eco),
      ...(row.isDeprecated ? { deprecated: true } : {}),
    }));
    const kept = all
      .filter((row) => input.prerelease === true || !row.prerelease)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : compareVersions(b.version, a.version)));
    const limit = clampInt(input.limit, 1, 100, 15);
    const shown = kept.slice(0, limit).map(({ at: _at, ...row }) => row);
    const hidden = all.length - kept.length;
    return {
      ok: true,
      ecosystem: spot.eco,
      registry: labelOf(spot.eco),
      name: spot.name,
      latest: spot.found.record.version,
      total: all.length,
      prereleasesHidden: hidden,
      versions: shown,
      alsoOn: spot.others,
      ...freshness(spot.found, res),
      attribution: DEPS_NOTE,
      answer: shown.length
        ? `${spot.name} on ${labelOf(spot.eco)}, newest first: ` +
          `${shown
            .slice(0, 8)
            .map((row) => `${row.version}${row.published ? ` (${row.published})` : ""}`)
            .join(", ")}. ${number(all.length)} versions in all` +
          `${hidden ? `, ${number(hidden)} of them test releases` : ""}.${alsoOn(spot.others)}`
        : `${spot.name} has only test releases on ${labelOf(spot.eco)}.`,
    };
  }

  async function downloads(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const res = await downloadsOf(spot.eco, spot.name);
    if (!res.ok) return res;
    const about =
      res.lastWeek != null
        ? `${number(res.lastWeek)} downloads in the last week`
        : `${number(res.total)} downloads in total`;
    return {
      ok: true,
      ecosystem: spot.eco,
      registry: labelOf(spot.eco),
      name: spot.name,
      ...(res.lastWeek != null ? { lastWeek: res.lastWeek } : {}),
      ...(res.lastMonth != null ? { lastMonth: res.lastMonth } : {}),
      ...(res.from ? { from: res.from, to: res.to } : {}),
      ...(res.total != null ? { total: res.total } : {}),
      alsoOn: spot.others,
      ...freshness(res),
      ...(spot.eco === "pypi" ? { attribution: "Download counts from pypistats.org" } : {}),
      answer:
        `${spot.name} on ${labelOf(spot.eco)}: ${about}` +
        `${res.from ? ` (${res.from} to ${res.to})` : ""}` +
        `${res.lastMonth != null ? `, ${number(res.lastMonth)} in the last month` : ""}. ` +
        `Automatic builds count too, so this is not the number of people.${alsoOn(spot.others)}`,
    };
  }

  async function licence(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const full = await recordOf(spot, input.version);
    if (!full.ok) return full;
    const { row } = full;
    const base = {
      ok: true,
      ecosystem: row.ecosystem,
      registry: row.registry,
      name: row.name,
      version: row.version,
      licence: row.licence,
      url: row.repository || row.url,
      alsoOn: spot.others,
      ...freshness(...full.sources),
      attribution: DEPS_NOTE,
    };
    if (!row.licence || row.licence === "non-standard")
      return {
        ...base,
        parts: [],
        answer:
          `${row.name} ${row.version} ${row.licence ? "has a licence that is not a standard one" : "states no licence"}. ` +
          `Read the licence file at ${row.repository || row.url} before you use it.`,
      };
    const read = explainLicence(row.licence);
    return {
      ...base,
      parts: read.parts,
      choice: read.choice,
      answer: `${row.name} ${row.version} (${row.registry}): ${row.licence}. ${read.meaning} This is a summary, not legal advice.`,
    };
  }

  async function compare(input) {
    const names = [
      ...new Set(
        String(input.packages || "")
          .split(/\s*[,;\n]\s*|\s+(?:vs\.?|versus|and|or|aur|और|या|ya)\s+/iu)
          .map((name) => name.trim())
          .filter(Boolean),
      ),
    ];
    if (names.length < 2)
      return { ok: false, error: 'Give two to five packages, for example "react, vue".' };
    if (names.length > 5) return { ok: false, error: "At most five packages at a time." };
    const rows = await pool(names, 3, async (name) => {
      const spot = await locate({ package: name, ecosystem: input.ecosystem });
      if (!spot.ok) return { name, error: spot.error, sources: [] };
      const [full, needs, counts] = await Promise.all([
        recordOf(spot),
        api.request(
          "depsDev",
          depsPath(
            spot.eco,
            spot.name,
            `/versions/${encodeURIComponent(spot.found.record.version)}:requirements`,
          ),
        ),
        downloadsOf(spot.eco, spot.name),
      ]);
      if (!full.ok) return { name, error: full.error, sources: [] };
      const { row } = full;
      return {
        sources: full.sources,
        name: row.name,
        registry: row.registry,
        version: row.version,
        published: row.published,
        licence: row.licence,
        description: row.description,
        dependencies: needs.ok
          ? requirementsOf(needs.body).filter((one) => !one.optional).length
          : null,
        advisories: row.advisories ? row.advisories.length : null,
        downloadsLastWeek: counts.ok ? (counts.lastWeek ?? null) : null,
        downloadsTotal: counts.ok ? (counts.total ?? null) : null,
        deprecated: row.deprecated,
        url: row.url,
      };
    });
    const good = rows.filter((row) => !row.error);
    if (!good.length) return { ok: false, error: rows.map((row) => row.error).join(" ") };
    const line = (row) =>
      row.error ||
      `${row.name} ${row.version} (${row.registry}): ` +
        [
          row.published ? `published ${row.published}` : "",
          `licence ${row.licence || "not stated"}`,
          row.dependencies != null
            ? `${row.dependencies} ${row.dependencies === 1 ? "dependency" : "dependencies"}`
            : "",
          row.downloadsLastWeek != null
            ? `${number(row.downloadsLastWeek)} downloads a week`
            : row.downloadsTotal != null
              ? `${number(row.downloadsTotal)} downloads in total`
              : "",
          row.advisories ? `${row.advisories} known advisories` : "",
          row.deprecated ? "deprecated" : "",
        ]
          .filter(Boolean)
          .join(", ");
    return {
      ok: true,
      packages: rows.map(({ sources: _sources, ...row }) => row),
      ...freshness(...rows.flatMap((row) => row.sources)),
      attribution: DEPS_NOTE,
      answer: `${rows.map(line).join(". ")}.`.replace(/\.\.$/, "."),
    };
  }

  const searchers = {
    async npm(text, limit) {
      const res = await api.request(
        "npm",
        `/-/v1/search?text=${encodeURIComponent(text)}&size=${limit}`,
      );
      if (!res.ok) return res;
      return {
        ...res,
        rows: (res.body.objects || []).map(({ package: p, downloads: d }) => ({
          name: p.name,
          version: p.version,
          description: plainText(p.description, 200),
          licence: p.license || null,
          updated: day(p.date),
          ...(d && d.weekly != null ? { downloadsLastWeek: d.weekly } : {}),
        })),
      };
    },
    async nuget(text, limit) {
      const res = await nugetSearch(
        `?q=${encodeURIComponent(text)}&take=${limit}&semVerLevel=2.0.0`,
      );
      if (!res.ok) return res;
      return {
        ...res,
        rows: (res.body.data || []).map((p) => ({
          name: p.id,
          version: p.version,
          description: plainText(p.description, 200),
          downloadsTotal: p.totalDownloads,
        })),
      };
    },
    async crates(text, limit) {
      const res = await api.request(
        "crates",
        `/api/v1/crates?q=${encodeURIComponent(text)}&per_page=${limit}`,
      );
      if (!res.ok) return res;
      return {
        ...res,
        rows: (res.body.crates || []).map((p) => ({
          name: p.name,
          version: p.max_stable_version || p.max_version,
          description: plainText(p.description, 200),
          updated: day(p.updated_at),
          downloadsTotal: p.downloads,
        })),
      };
    },
    async rubygems(text, limit) {
      const res = await api.request(
        "rubygems",
        `/api/v1/search.json?query=${encodeURIComponent(text)}`,
      );
      if (!res.ok) return res;
      return {
        ...res,
        rows: (Array.isArray(res.body) ? res.body : []).slice(0, limit).map((p) => ({
          name: p.name,
          version: p.version,
          description: plainText(p.info, 200),
          licence: (p.licenses || []).join(" OR ") || null,
          downloadsTotal: p.downloads,
        })),
      };
    },
    async maven(text, limit) {
      const res = await api.request(
        "maven",
        `/solrsearch/select?q=${encodeURIComponent(text)}&rows=${limit}&wt=json`,
      );
      if (!res.ok) return res;
      return {
        ...res,
        rows: ((res.body.response && res.body.response.docs) || []).map((p) => ({
          name: `${p.g}:${p.a}`,
          version: p.latestVersion,
          description: "",
          updated: p.timestamp ? new Date(p.timestamp).toISOString().slice(0, 10) : null,
        })),
      };
    },
  };

  /** PyPI and Go offer no search service: a one-word search is tried as a name, and the page to search on is given. */
  async function exactOnly(eco, text) {
    const page =
      eco === "pypi"
        ? `https://pypi.org/search/?q=${encodeURIComponent(text)}`
        : `https://pkg.go.dev/search?q=${encodeURIComponent(text)}`;
    const note = `${labelOf(eco)} offers no search service, so FRIDAY can only check an exact name. Search it at ${page}`;
    const name = eco === "pypi" ? text.trim().replace(/\s+/g, "-") : text.trim();
    const checked = checkName(name, eco);
    const found = checked.ok ? await registryLatest(eco, checked.name) : missing(eco, name);
    if (!found.ok && !found.notFound) return found;
    const row = found.ok ? found.record : null;
    return {
      ok: true,
      cached: Boolean(found.cached),
      note,
      page,
      rows: row
        ? [
            {
              name: row.name,
              version: row.version,
              description: row.description,
              licence: row.licence,
            },
          ]
        : [],
    };
  }

  async function search(input) {
    const text = String(input.query || "").trim();
    if (!text) return { ok: false, error: "What should the package do? Give a few words." };
    const ecos = input.ecosystem ? [input.ecosystem] : ["npm", "crates", "nuget", "rubygems"];
    const limit = clampInt(input.limit, 1, 20, input.ecosystem ? 8 : 3);
    const got = await Promise.all(
      ecos.map((eco) => (searchers[eco] ? searchers[eco](text, limit) : exactOnly(eco, text))),
    );
    if (got.every((res) => !res.ok)) return got[0];
    const results = got.flatMap((res, i) =>
      res.ok
        ? res.rows.map((row) => ({
            ecosystem: ecos[i],
            ...row,
            url: ECOSYSTEMS[ecos[i]].page(row.name),
          }))
        : [],
    );
    const failed = ecos.filter((_, i) => !got[i].ok).map(labelOf);
    const notes = [
      ...got.map((res) => res.note).filter(Boolean),
      ...(input.ecosystem ? [] : ["PyPI, Go and Maven were not searched; name one to look there."]),
      ...(failed.length ? [`No answer from ${failed.join(", ")}.`] : []),
    ];
    const pages = got.map((res) => res.page).filter(Boolean);
    return {
      ok: true,
      query: text,
      count: results.length,
      results,
      ...(pages.length ? { searchPage: pages[0] } : {}),
      ...freshness(...got),
      ...(notes.length ? { note: notes.join(" ") } : {}),
      answer:
        `${
          results.length
            ? `Packages for "${text}": ${results
                .slice(0, 8)
                .map(
                  (row) =>
                    `${row.name} ${row.version} (${labelOf(row.ecosystem)})${row.description ? `, ${cut(row.description, 90)}` : ""}`,
                )
                .join("; ")}.`
            : `No package found for "${text}".`
        }` + (pages.length ? ` ${got.find((res) => res.page).note}` : ""),
    };
  }

  return { search, latest, info, versions, compare, downloads, licence };
}

module.exports = { create, explainLicence, pypiLicence, requirementsOf, HOSTS };

// FRIDAY · tools/developer/package-lookup · lib/versions
//
// Comparing version numbers the way the registries write them (SemVer, Python's 1.0rc1 and 1!2.0, Maven, Go), and the
// names the registries go by. Used by Package Lookup and Security Advisories.

/** ecosystem → its names: `label` for people, `depsDev` and `osv` as those services spell it, `page` for a link. */
const ECOSYSTEMS = Object.freeze({
  npm: {
    label: "npm",
    depsDev: "npm",
    osv: "npm",
    page: (name) => `https://www.npmjs.com/package/${name}`,
  },
  pypi: {
    label: "PyPI",
    depsDev: "pypi",
    osv: "PyPI",
    page: (name) => `https://pypi.org/project/${name}/`,
  },
  nuget: {
    label: "NuGet",
    depsDev: "nuget",
    osv: "NuGet",
    page: (name) => `https://www.nuget.org/packages/${name}`,
  },
  crates: {
    label: "crates.io",
    depsDev: "cargo",
    osv: "crates.io",
    page: (name) => `https://crates.io/crates/${name}`,
  },
  maven: {
    label: "Maven Central",
    depsDev: "maven",
    osv: "Maven",
    page: (name) => `https://central.sonatype.com/artifact/${name.replace(":", "/")}`,
  },
  go: {
    label: "Go",
    depsDev: "go",
    osv: "Go",
    page: (name) => `https://pkg.go.dev/${name}`,
  },
  rubygems: {
    label: "RubyGems",
    depsDev: "rubygems",
    osv: "RubyGems",
    page: (name) => `https://rubygems.org/gems/${name}`,
  },
});

const PRE = new Map(
  Object.entries({
    dev: -5,
    snapshot: -5,
    canary: -5,
    nightly: -5,
    experimental: -5,
    insiders: -5,
    a: -4,
    alpha: -4,
    b: -3,
    beta: -3,
    preview: -3,
    m: -3,
    milestone: -3,
    pre: -2,
    next: -2,
    rc: -2,
    c: -2,
    cr: -2,
  }),
);
/** Words that name a finished release ("33.0.0-jre", "5.3.0.RELEASE"): no pre-release. */
const FINAL = new Set(["final", "ga", "release", "jre", "android"]);

/** "v1.2.0-rc.1+build" → { epoch, parts: [1, 2, 0, "rc", 1] }. */
function tokens(version) {
  let text = String(version ?? "")
    .trim()
    .toLowerCase()
    .replace(/^v(?=\d)/, "")
    .replace(/\+.*$/, "");
  let epoch = 0;
  const bang = /^(\d+)!/.exec(text);
  if (bang) {
    epoch = Number(bang[1]);
    text = text.slice(bang[0].length);
  }
  const parts = (text.match(/\d+|[a-z]+/g) || [])
    .map((part) => (/^\d/.test(part) ? Number(part) : part))
    .filter((part) => !FINAL.has(part));
  return { epoch, parts };
}

const rank = (part) => {
  if (part === undefined) return 0;
  if (typeof part === "number") return part;
  return PRE.get(part) ?? (part === "post" || part === "sp" || part === "patch" ? 0.5 : -1);
};

/** Negative when a is older than b, positive when newer, 0 when the same. "1.0" is "1.0.0"; "1.0rc1" is before it. */
function compareVersions(a, b) {
  const x = tokens(a);
  const y = tokens(b);
  if (x.epoch !== y.epoch) return x.epoch - y.epoch;
  const length = Math.max(x.parts.length, y.parts.length);
  for (let i = 0; i < length; i += 1) {
    const p = x.parts[i];
    const q = y.parts[i];
    const by = rank(p) - rank(q);
    if (by) return by;
    if (typeof p === "string" && typeof q === "string" && p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** A test release: "2.0.0-beta.1", "1.0rc1", "3.0.dev2", and a Go commit version. */
function isPrerelease(version, ecosystem = "") {
  const text = String(version ?? "").replace(/\+.*$/, "");
  if (tokens(text).parts.some((part) => typeof part === "string" && PRE.has(part))) return true;
  return ["npm", "nuget", "crates", "go"].includes(ecosystem) && /\d-[0-9a-z]/i.test(text);
}

/** PyPI treats "Foo_Bar" and "foo-bar" as one name; npm, crates and gems are read as written. */
function normalName(name, ecosystem) {
  const text = String(name ?? "").trim();
  if (ecosystem === "pypi") return text.toLowerCase().replace(/[-_.]+/g, "-");
  if (ecosystem === "nuget" || ecosystem === "npm") return text.toLowerCase();
  return text;
}

const NAME = /^[@A-Za-z0-9][A-Za-z0-9._~/:+-]{0,213}$/;

/** The registry a name can only belong to, by its shape: "@scope/x" npm, "group:artifact" Maven, "github.com/…" Go. */
function shapeOf(name) {
  if (/^@[^/]+\/[^/]+$/.test(name)) return "npm";
  if (/^[^:/@]+:[^:/]+$/.test(name)) return "maven";
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i.test(name)) return "go";
  return null;
}

/** `{ ok, name }` for a package name worth asking for, else why not. */
function checkName(raw, ecosystem) {
  const name = String(raw ?? "")
    .trim()
    .replace(/^["'`]|["'`]$/g, "");
  if (!name) return { ok: false, error: "Which package? Give its name." };
  if (!NAME.test(name) || name.includes(".."))
    return { ok: false, error: `"${name.slice(0, 80)}" is not a package name.` };
  if (ecosystem === "maven" && !name.includes(":"))
    return {
      ok: false,
      error: 'A Maven package is written "group:artifact", for example "junit:junit".',
    };
  return { ok: true, name };
}

module.exports = { ECOSYSTEMS, compareVersions, isPrerelease, normalName, shapeOf, checkName };

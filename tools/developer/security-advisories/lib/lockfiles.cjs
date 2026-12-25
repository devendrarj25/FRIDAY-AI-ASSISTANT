// FRIDAY · tools/developer/security-advisories · lib/lockfiles
//
// The exact versions a project uses, read from its lock file: package-lock.json (all three formats),
// npm-shrinkwrap.json, yarn.lock (classic and berry), pnpm-lock.yaml, requirements.txt, poetry.lock, uv.lock and
// Cargo.lock. A package that comes from a private registry, a folder or a git address is counted and left out, so its
// name never leaves this PC. Nothing here runs or installs anything: the files are only text.
const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "requirements.txt",
  "poetry.lock",
  "uv.lock",
  "Cargo.lock",
];

const PUBLIC_NPM = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\//i;
const PUBLIC_PYPI = /^https:\/\/(?:pypi\.org|pypi\.python\.org|files\.pythonhosted\.org)(?:\/|$)/i;
/** Public homes of well-known wheels that projects add beside PyPI. */
const PUBLIC_EXTRA =
  /^https:\/\/(?:download\.pytorch\.org|data\.pyg\.org|storage\.googleapis\.com\/jax-releases|www\.piwheels\.org)(?:\/|$)/i;
const PUBLIC_CRATES =
  /^(?:registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)/;
const EXACT = /^v?\d[0-9A-Za-z.+_-]*$/;

/** The kind of a lock file by its name, or null. Any "requirements*.txt" counts. */
function kindOf(fileName) {
  const name = String(fileName).toLowerCase();
  if (name === "package-lock.json" || name === "npm-shrinkwrap.json") return "npm";
  if (name === "yarn.lock") return "yarn";
  if (name === "pnpm-lock.yaml") return "pnpm";
  if (name === "poetry.lock" || name === "uv.lock") return "poetry";
  if (name === "cargo.lock") return "cargo";
  if (/^(?:.*[._-])?requirements(?:[._-].*)?\.txt$/.test(name)) return "requirements";
  return null;
}

function collector() {
  const packages = new Map();
  const out = { skippedPrivate: 0, skippedUnpinned: 0 };
  return {
    out,
    add(ecosystem, name, version) {
      if (!name || !version || !EXACT.test(version)) {
        out.skippedUnpinned += 1;
        return;
      }
      packages.set(`${ecosystem}\u0000${name}\u0000${version}`, { ecosystem, name, version });
    },
    done: () => ({ packages: [...packages.values()], ...out }),
  };
}

function npmLock(text) {
  const lock = JSON.parse(text);
  const found = collector();
  const take = (name, row) => {
    if (!row || row.link) return;
    const from = String(row.resolved || "");
    if (
      (from && !PUBLIC_NPM.test(from)) ||
      /^(?:git|file|link|https?):/i.test(String(row.version || ""))
    )
      found.out.skippedPrivate += 1;
    else if (/^npm:/.test(String(row.version || ""))) {
      // Format 1 writes an alias as "npm:real-name@1.2.3".
      const at = row.version.lastIndexOf("@");
      found.add("npm", row.version.slice(4, at), row.version.slice(at + 1));
    } else found.add("npm", name, row.version);
  };
  if (lock.packages && typeof lock.packages === "object") {
    for (const [key, row] of Object.entries(lock.packages)) {
      const at = key.lastIndexOf("node_modules/");
      if (at < 0) continue; // the project itself and its workspaces
      take(row.name || key.slice(at + "node_modules/".length), row);
    }
  } else {
    const walk = (list, depth) => {
      if (!list || typeof list !== "object" || depth > 60) return;
      for (const [name, row] of Object.entries(list)) {
        take(name, row);
        walk(row && row.dependencies, depth + 1);
      }
    };
    walk(lock.dependencies, 0);
  }
  return found.done();
}

/** "@scope/name@npm:^1.0.0" → "@scope/name" (an alias "x@npm:real@1" → "real"). */
function yarnName(descriptor) {
  const text = descriptor.trim().replace(/^"|"$/g, "");
  const alias = /@npm:((?:@[^/@]+\/)?[^@]+)@/.exec(text);
  if (alias) return alias[1];
  const at = text.indexOf("@", 1);
  return at > 0 ? text.slice(0, at) : text;
}

function yarnLock(text) {
  const found = collector();
  for (const block of text.split(/\r?\n(?=\S)/)) {
    const head = /^("?[^#\s"][^\n]*?):\s*(?:\r?\n|$)/.exec(block);
    if (!head || /^"?__metadata/.test(head[1])) continue;
    const field = (name) => {
      const hit = new RegExp(`^ {2}"?${name}"?:? +"?([^"\\r\\n]+)"?`, "m").exec(block);
      return hit ? hit[1].trim() : "";
    };
    const version = field("version");
    const resolution = field("resolution");
    const from = field("resolved");
    if (/@(?:workspace|link|portal|file):/.test(resolution)) continue;
    if (
      (from && !PUBLIC_NPM.test(from)) ||
      (resolution && !/@(?:npm|patch|virtual):/.test(resolution))
    )
      found.out.skippedPrivate += 1;
    else found.add("npm", yarnName(resolution || head[1].split(/,\s*/)[0]), version);
  }
  return found.done();
}

function pnpmLock(text) {
  const found = collector();
  const lines = text.split(/\r?\n/);
  let inside = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) inside = /^packages:/.test(lines[i]);
    if (!inside) continue;
    const key = /^ {2}['"]?\/?([^\s'"].*?)['"]?:\s*(?:\{.*)?$/.exec(lines[i]);
    if (!key) continue;
    // "name@1.2.3(peer@1)" (format 6 and newer) or "name/1.2.3_peer@1" (format 5).
    const id = key[1].replace(/\(.*$/, "");
    const now = /^((?:@[^/]+\/)?[^/@]+)@(.+)$/.exec(id);
    const old = /^((?:@[^/]+\/)?[^/@]+)\/([^_/]+)(?:_.*)?$/.exec(id);
    const body = [];
    for (let j = i + 1; j < lines.length && /^ {4}/.test(lines[j]); j += 1) body.push(lines[j]);
    const tarball = /tarball:\s*['"]?([^\s'",}]+)/.exec(body.join("\n"));
    const hit = now || old;
    if (
      !hit ||
      (tarball && !PUBLIC_NPM.test(tarball[1])) ||
      /^(?:file|git|link|https?)[:+]/.test(hit[2])
    )
      found.out.skippedPrivate += 1;
    else found.add("npm", hit[1], hit[2]);
  }
  return found.done();
}

/** The [[package]] tables of a TOML lock file: only the plain `key = "value"` lines and the source are needed. */
function tomlLock(text, ecosystem) {
  const found = collector();
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const own = block.split(/^\[(?!package\.source\])/m)[0];
    const field = (name) => {
      const hit = new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(own);
      return hit ? hit[1] : "";
    };
    const name = field("name");
    const version = field("version");
    if (ecosystem === "cargo") {
      const source = field("source");
      if (!source) continue; // the workspace's own crates
      if (PUBLIC_CRATES.test(source)) found.add("crates", name, version);
      else found.out.skippedPrivate += 1;
      continue;
    }
    // uv: source = { registry = "https://pypi.org/simple" } or { virtual = "." }; poetry: [package.source] url = "…"
    const uv = /^source\s*=\s*\{\s*(\w+)\s*=\s*"([^"]*)"/m.exec(own);
    if (uv && /^(?:virtual|editable)$/.test(uv[1])) continue;
    const poetry = /^\[package\.source\][\s\S]*?^url\s*=\s*"([^"]*)"/m.exec(block);
    const from = uv ? (uv[1] === "registry" ? uv[2] : "private:") : poetry ? poetry[1] : "";
    if (from && !PUBLIC_PYPI.test(from)) found.out.skippedPrivate += 1;
    else found.add("pypi", name, version);
  }
  return found.done();
}

/** requirements.txt: only `name==1.2.3` can be checked. `include(file)` gives the text of a "-r other.txt", or null. */
function requirements(text, include = () => null) {
  const found = collector();
  const notes = [];
  let privateIndex = false;
  const seen = new Set();
  const rows = [];
  /** "-r other.txt" is beside the file that names it. */
  const beside = (from, file) =>
    /^(?:[A-Za-z]:|[\\/])/.test(file) ? file : `${from.replace(/[^\\/]*$/, "")}${file}`;
  const read = (body, depth, from = "") => {
    for (const raw of body.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
      const line = raw.replace(/(?:^|\s)#.*$/, "").trim();
      if (!line) continue;
      const option =
        /^(-r|--requirement|-c|--constraint|-i|--index-url|--extra-index-url)(?:\s+|=)(\S+)/.exec(
          line,
        );
      if (option) {
        if (/^(?:-i|--index-url)$/.test(option[1])) privateIndex ||= !PUBLIC_PYPI.test(option[2]);
        // Which index a package comes from is not written down, so with a private one no name leaves this PC.
        else if (option[1] === "--extra-index-url")
          privateIndex ||= !PUBLIC_PYPI.test(option[2]) && !PUBLIC_EXTRA.test(option[2]);
        else if (/^(?:-r|--requirement)$/.test(option[1]) && depth < 4) {
          const file = beside(from, option[2]);
          if (seen.has(file)) continue;
          seen.add(file);
          const inner = include(file);
          if (inner == null) notes.push(`${file} could not be read.`);
          else read(inner, depth + 1, file);
        }
        continue;
      }
      if (line.startsWith("-")) {
        if (/^(?:-e|--editable)\b/.test(line)) found.out.skippedPrivate += 1;
        continue;
      }
      if (/^[A-Za-z0-9._-]+(?:\[[^\]]*\])?\s*@|:\/\/|^\.{0,2}\//.test(line)) {
        found.out.skippedPrivate += 1;
        continue;
      }
      const pin =
        /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*={2,3}\s*([^\s;,]+)(?=\s*(?:;|--|$))/.exec(
          line,
        );
      rows.push(pin ? [pin[1], pin[2]] : null);
    }
  };
  read(text, 0);
  for (const row of rows) {
    if (!row) found.out.skippedUnpinned += 1;
    else if (privateIndex) found.out.skippedPrivate += 1;
    else found.add("pypi", row[0], row[1]);
  }
  return { ...found.done(), notes };
}

/** `{ kind, packages, skippedPrivate, skippedUnpinned, notes? }` of a lock file's text; throws when it is not one. */
function parseLockfile(fileName, text, options = {}) {
  const kind = kindOf(fileName);
  const body = String(text).replace(/^\uFEFF/, "");
  if (kind === "npm") return { kind, ...npmLock(body) };
  if (kind === "yarn") return { kind, ...yarnLock(body) };
  if (kind === "pnpm") return { kind, ...pnpmLock(body) };
  if (kind === "poetry") return { kind, ...tomlLock(body, "poetry") };
  if (kind === "cargo") return { kind, ...tomlLock(body, "cargo") };
  if (kind === "requirements") return { kind, ...requirements(body, options.include) };
  throw new Error(`FRIDAY can read ${LOCKFILES.join(", ")}.`);
}

module.exports = { LOCKFILES, kindOf, parseLockfile };

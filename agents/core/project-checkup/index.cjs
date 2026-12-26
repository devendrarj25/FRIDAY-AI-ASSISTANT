// FRIDAY · agents/core/project-checkup
//
// One look at each software project in a folder: what kind it is, its Git branch and changes that are not committed, and
// what is missing or in the way (README, licence, lock file, .env that Git would take, keys the .env lacks, no
// .dockerignore, very large source files, how much its installed and built folders take). It reads names, sizes and the
// NAMES of settings; a value of an .env or .npmrc is never shown.
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const {
  agentFiles,
  humanSize,
  isFolder,
  named,
  notThere,
  plural,
  readText,
  reader,
  totalOf,
  walk,
} = require("../shared/file-job.cjs");

const KINDS = [
  [
    "package.json",
    "Node.js",
    ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"],
  ],
  ["pyproject.toml", "Python", ["uv.lock", "poetry.lock", "pdm.lock", "requirements.txt"]],
  ["requirements.txt", "Python", ["requirements.txt"]],
  ["Cargo.toml", "Rust", ["Cargo.lock"]],
  ["go.mod", "Go", ["go.sum"]],
  ["composer.json", "PHP", ["composer.lock"]],
  ["pom.xml", "Java", []],
];
const HEAVY = ["node_modules", "dist", "build", "target", ".next", ".venv", "venv", "coverage"];
const SOURCE = /\.(?:[cm]?[jt]sx?|py|java|go|rs|php|rb|cs|cpp|c|h|kt|swift|vue|css|html)$/i;
const BIG_SOURCE = 256 * 1024;
const TODO = /\b(TODO|FIXME|HACK|XXX)\b/g;
const MAX_PROJECTS = 12;

const git = (folder, args) =>
  new Promise((resolve) =>
    execFile(
      "git",
      ["-C", folder, ...args],
      { encoding: "utf8", timeout: 20_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : stdout),
    ),
  );

const keysOf = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1])
    .filter(Boolean);

/** The projects in a folder: the folder itself, or the ones up to two levels below it. */
function projectsIn(folder) {
  const is = (dir) =>
    fs.existsSync(path.join(dir, ".git")) ||
    KINDS.some(([mark]) => fs.existsSync(path.join(dir, mark)));
  if (is(folder)) return [folder];
  const out = [];
  const visit = (dir, level) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || HEAVY.includes(entry.name))
        continue;
      const full = path.join(dir, entry.name);
      if (is(full)) out.push(full);
      else if (level < 1) visit(full, level + 1);
    }
  };
  visit(folder, 0);
  return out;
}

async function inspect(folder, ctx) {
  const has = (...names) => names.find((name) => fs.existsSync(path.join(folder, name)));
  const top = fs.readdirSync(folder);
  const kind = KINDS.find(([mark]) => has(mark));
  const problems = [];
  const facts = { name: path.basename(folder), path: folder, kind: kind?.[1] || "no known kind" };

  if (has(".git")) {
    const status = await git(folder, ["status", "--porcelain=v1", "-b"]);
    if (status === null) problems.push("Git could not read this repository");
    else {
      const [head = "", ...changes] = status.split("\n").filter(Boolean);
      facts.branch = head.replace(/^## (?:No commits yet on )?/, "").split("...")[0];
      facts.notCommitted = changes.length;
      if (changes.length) problems.push(`${plural(changes.length, "change")} not committed`);
    }
    const ignore = await readText(path.join(folder, ".gitignore"));
    const envs = top.filter((name) => /^\.env(?:\.|$)/.test(name) && !/example|sample/i.test(name));
    if (envs.length && !/^\s*\/?\.env/m.test(ignore))
      problems.push(`${named(envs)} is not in .gitignore, so its secrets could be committed`);
  }
  if (!top.some((name) => /^readme(?:\.|$)/i.test(name))) problems.push("no README");
  if (!top.some((name) => /^(?:licen[cs]e|copying)(?:\.|$)/i.test(name)))
    problems.push("no licence");
  if (kind?.[2].length) {
    const locks = kind[2].filter((name) => has(name));
    if (!locks.length) problems.push(`no lock file (${kind[2][0]})`);
    else if (kind[0] === "package.json" && locks.length > 1)
      problems.push(`more than one lock file (${locks.join(", ")})`);
  }
  if (has("Dockerfile") && !has(".dockerignore"))
    problems.push("a Dockerfile without .dockerignore");
  const example = top.find((name) => /^\.env\.(?:example|sample)$/i.test(name));
  if (example) {
    const have = new Set(keysOf(await readText(path.join(folder, ".env"))));
    const lacking = keysOf(await readText(path.join(folder, example))).filter(
      (key) => !have.has(key),
    );
    if (lacking.length)
      problems.push(
        has(".env")
          ? `.env lacks ${named(lacking)}`
          : `no .env yet (${example} asks for ${named(lacking)})`,
      );
  }
  if (has(".npmrc")) facts.npmrc = "there is an .npmrc; it may hold a token";
  if (kind?.[0] === "package.json") {
    try {
      const { scripts = {} } = JSON.parse(await readText(path.join(folder, "package.json")));
      facts.scripts = Object.keys(scripts).slice(0, 30);
      if (!scripts.test) problems.push("no test script");
    } catch {
      problems.push("package.json cannot be read");
    }
    if (has("tsconfig.json")) facts.typescript = true;
  }

  const heavy = [];
  for (const name of HEAVY.filter((item) => isFolder(path.join(folder, item)))) {
    const { files, more } = await walk(path.join(folder, name), {
      depth: 12,
      max: 60_000,
      signal: ctx.signal,
    });
    heavy.push({ name, size: `${more ? "over " : ""}${humanSize(totalOf(files))}` });
  }
  facts.heavy = heavy;
  const { files } = await walk(folder, {
    depth: 8,
    signal: ctx.signal,
    enter: (name) => !HEAVY.includes(name),
  });
  const source = files.filter((file) => SOURCE.test(file.name));
  const big = source.filter((file) => file.bytes > BIG_SOURCE);
  if (big.length) problems.push(`${plural(big.length, "very large source file")}: ${named(big)}`);
  let todo = 0;
  for (const file of source.slice(0, 2000))
    if (file.bytes <= BIG_SOURCE) todo += ((await readText(file.path)).match(TODO) || []).length;
  facts.sourceFiles = source.length;
  facts.todo = todo;
  return { ...facts, problems };
}

async function look({ folder = agentFiles.defaultFolder("Documents") } = {}, ctx = {}) {
  if (!isFolder(folder)) return notThere(folder);
  const found = projectsIn(folder);
  const projects = [];
  for (const project of found.slice(0, MAX_PROJECTS)) projects.push(await inspect(project, ctx));
  const line = (item) =>
    `${item.name} (${item.kind}${item.branch ? `, branch ${item.branch}` : ""}): ${item.problems.join("; ") || "nothing missing"}${item.todo ? `; ${plural(item.todo, "TODO note")}` : ""}${item.heavy.length ? `; ${item.heavy.map((row) => `${row.name} ${row.size}`).join(", ")}` : ""}`;
  return {
    ok: true,
    folder,
    scanned: found.length,
    projects,
    problems: projects.reduce((sum, item) => sum + item.problems.length, 0),
    actionable: false,
    summary: projects.length
      ? `${plural(found.length, "project")} in ${folder}. ${projects.map(line).join(". ")}.${found.length > projects.length ? ` The first ${projects.length} were looked at.` : ""}`
      : `No software project in ${folder} (no .git, package.json, pyproject.toml or similar up to two folders deep).`,
  };
}

module.exports = reader(look);

// FRIDAY · tools/filesystem/code-search · lib/engine
//
// Search with ripgrep (and fd for names) when the Install Manager has them, else the Node walker: the same
// answers, slower, marked engine:"node", so a search never fails for want of ripgrep.

const fs = require("node:fs");
const path = require("node:path");
const { decodeText } = require(
  path.join(__dirname, "..", "..", "..", "..", "electron", "workspace-file.cjs"),
);
const { walk, globToRegExp, NOISE_DIRS } = require("../../disk-analyzer/lib/walk.cjs");
const { parseRgJson, parseRgCount, parseLines, relativeTo } = require("./parse-rg.cjs");

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SCAN_CAP = 100000;

let sensitiveCheck = null;
/** The runtime's credential rule (kernel/file_tools.py names), loaded once; a file it names is never read. */
function sensitive(abs) {
  if (!sensitiveCheck) {
    try {
      sensitiveCheck = require(
        path.join(__dirname, "..", "..", "..", "..", "electron", "toolkit-runtime.cjs"),
      ).isSensitivePath;
    } catch {
      sensitiveCheck = () => false;
    }
  }
  return sensitiveCheck(abs);
}

/**
 * The files a search never reads or reports: credential files and folders (.env, *.pem, .ssh, ...) and FRIDAY's own
 * security folder in its workspace (`opts.root`), the same rule the runtime applies to a path the caller names.
 */
function hiddenFrom(root) {
  const guard = root ? path.join(path.resolve(String(root)), "security") : null;
  const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  return (abs) => {
    if (sensitive(abs)) return true;
    if (!guard) return false;
    const a = fold(path.resolve(String(abs)));
    const g = fold(guard);
    return a === g || a.startsWith(g + path.sep);
  };
}

/** The JS RegExp the Node engine (and every replace) uses. */
function compile(pattern, { ignoreCase = false, fixed = false, global = false } = {}) {
  const source = fixed ? String(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : String(pattern);
  return new RegExp(source, `${ignoreCase ? "i" : ""}${global ? "g" : ""}`);
}

async function present(rt, bin) {
  try {
    const found = await rt.which(bin);
    return Boolean(found && found.present);
  } catch {
    return false;
  }
}

const rgBase = (opts) => [
  "--no-config",
  "--max-filesize",
  "10M",
  ...(opts.ignoreCase ? ["-i"] : []),
  ...(opts.fixed ? ["-F"] : []),
  // Windows names have no case: "*.jpg" also means the camera's IMG_1.JPG.
  ...(opts.glob ? ["--iglob", String(opts.glob)] : []),
];

const anyCase = (glob) => new RegExp(globToRegExp(glob).source, "i");

const isFile = (target) => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};
/** Where a program is started for a target: a file is no working folder. */
const cwdOf = (target) => (isFile(target) ? path.dirname(target) : target);

/** Files the Node engine reads: not hidden, not in noise folders, text, at most 10 MB, glob-matched. */
async function nodeFiles(dir, glob, onFile, hidden = hiddenFrom(null)) {
  const re = glob ? anyCase(glob) : null;
  // One file was named: there is no folder to walk.
  if (isFile(dir)) {
    const bytes = fs.statSync(dir).size;
    if (!hidden(dir) && bytes <= MAX_FILE_BYTES)
      await onFile({ abs: dir, rel: path.basename(dir), name: path.basename(dir), bytes });
    return { truncated: false };
  }
  return walk(
    dir,
    async (entry) => {
      if (entry.name.startsWith(".")) return "skip";
      if (hidden(entry.abs)) return entry.dir ? "skip" : undefined;
      if (entry.dir || entry.link) return undefined;
      if (re && !re.test(entry.rel)) return undefined;
      if (entry.bytes > MAX_FILE_BYTES) return undefined;
      return onFile(entry);
    },
    { maxEntries: SCAN_CAP, skipDirs: NOISE_DIRS },
  );
}

/** A file's text and its encoding, or null when it is no text. */
async function readFile(abs) {
  return decodeText(await fs.promises.readFile(abs));
}

const readText = async (abs) => (await readFile(abs))?.text ?? null;

/** grep: { engine, hits, files, truncated }. */
async function grep(rt, dir, base, opts) {
  const hidden = hiddenFrom(opts.root);
  const maxHits = opts.maxHits || 200;
  const context = opts.context || 0;
  if (await present(rt, "rg")) {
    const args = [
      "--json",
      ...rgBase(opts),
      ...(context ? ["-C", String(context)] : []),
      "-e",
      String(opts.pattern),
      "--",
      dir,
    ];
    const res = await rt.runBin("rg", args, { cwd: cwdOf(dir), timeoutMs: 60000 });
    if (res && (res.code === 0 || res.code === 1)) {
      const parsed = parseRgJson(res.stdout, { base, maxHits, context, skip: hidden });
      return {
        engine: "ripgrep",
        ...parsed,
        truncated: parsed.truncated || Boolean(res.truncated),
      };
    }
    if (res && res.code === 2 && /regex parse error/i.test(String(res.stderr || "")))
      return {
        error: `That pattern is not a valid regular expression: ${String(res.stderr).trim().slice(0, 300)}`,
      };
  }
  let re;
  try {
    re = compile(opts.pattern, opts);
  } catch (error) {
    return { error: `That pattern is not a valid regular expression: ${error.message}` };
  }
  const hits = [];
  const files = new Set();
  let truncated = false;
  const walked = await nodeFiles(
    dir,
    opts.glob,
    async (entry) => {
      if (truncated) return undefined;
      const text = await readText(entry.abs).catch(() => null);
      if (text == null) return undefined;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].replace(/\r$/, "");
        re.lastIndex = 0;
        if (!re.test(line)) continue;
        if (hits.length >= maxHits) {
          truncated = true;
          return undefined;
        }
        const file = relativeTo(base, entry.abs);
        files.add(file);
        hits.push({
          file,
          line: i + 1,
          text: line.length > 2000 ? `${line.slice(0, 2000)}…` : line,
          before: lines.slice(Math.max(0, i - context), i).map((t, k) => ({
            line: i - Math.min(i, context) + k + 1,
            text: t.replace(/\r$/, ""),
          })),
          after: lines
            .slice(i + 1, i + 1 + context)
            .map((t, k) => ({ line: i + k + 2, text: t.replace(/\r$/, "") })),
        });
      }
      return undefined;
    },
    hidden,
  );
  return { engine: "node", hits, files: files.size, truncated: truncated || walked.truncated };
}

/** Files holding a match: { engine, paths (absolute), truncated }. */
async function matchingFiles(rt, dir, opts, max = 5000) {
  const hidden = hiddenFrom(opts.root);
  if (await present(rt, "rg")) {
    const res = await rt.runBin(
      "rg",
      ["-l", ...rgBase(opts), "-e", String(opts.pattern), "--", dir],
      { cwd: cwdOf(dir), timeoutMs: 60000 },
    );
    if (res && (res.code === 0 || res.code === 1)) {
      const listed = parseLines(res.stdout, { max });
      return {
        engine: "ripgrep",
        paths: listed.paths
          .map((p) => (path.isAbsolute(p) ? p : path.resolve(dir, p)))
          .filter((p) => !hidden(p)),
        truncated: listed.truncated,
      };
    }
  }
  const re = compile(opts.pattern, opts);
  const paths = [];
  let truncated = false;
  await nodeFiles(
    dir,
    opts.glob,
    async (entry) => {
      if (paths.length >= max) {
        truncated = true;
        return undefined;
      }
      const text = await readText(entry.abs).catch(() => null);
      if (text == null) return undefined;
      if (text.split("\n").some((line) => ((re.lastIndex = 0), re.test(line.replace(/\r$/, "")))))
        paths.push(entry.abs);
      return undefined;
    },
    hidden,
  );
  return { engine: "node", paths, truncated };
}

/** count: { engine, total, files, perFile }. */
async function count(rt, dir, base, opts) {
  const hidden = hiddenFrom(opts.root);
  if (await present(rt, "rg")) {
    const res = await rt.runBin(
      "rg",
      [
        "--count-matches",
        "--with-filename",
        ...rgBase(opts),
        "-e",
        String(opts.pattern),
        "--",
        dir,
      ],
      { cwd: cwdOf(dir), timeoutMs: 60000 },
    );
    if (res && (res.code === 0 || res.code === 1))
      return { engine: "ripgrep", ...parseRgCount(res.stdout, { base, skip: hidden }) };
  }
  let re;
  try {
    re = compile(opts.pattern, { ...opts, global: true });
  } catch (error) {
    return { error: `That pattern is not a valid regular expression: ${error.message}` };
  }
  const perFile = [];
  await nodeFiles(
    dir,
    opts.glob,
    async (entry) => {
      const text = await readText(entry.abs).catch(() => null);
      if (text == null) return undefined;
      let n = 0;
      for (const line of text.split("\n")) {
        re.lastIndex = 0;
        const found = line.replace(/\r$/, "").match(re);
        if (found) n += found.length;
      }
      if (n) perFile.push({ file: relativeTo(base, entry.abs), count: n });
      return undefined;
    },
    hidden,
  );
  perFile.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  return {
    engine: "node",
    total: perFile.reduce((s, f) => s + f.count, 0),
    files: perFile.length,
    perFile,
  };
}

/** files: names by glob. fd when present (name globs), then `rg --files`, then the walker. */
async function findFiles(rt, dir, base, { glob, type, maxHits = 500 }) {
  const asked = String(glob || "*").trim() || "*";
  // "report" without a star or an extension is a word of the name, not the whole name.
  const named = /[*?[\]{}./\\]/.test(asked) ? asked : `*${asked}*`;
  if (!named.includes("/") && (await present(rt, "fd"))) {
    const args = [
      "--glob",
      "--ignore-case",
      "--color",
      "never",
      "--max-results",
      String(maxHits + 1),
      ...(type === "dir" ? ["--type", "d"] : type === "file" ? ["--type", "f"] : []),
      "--",
      named,
      dir,
    ];
    const res = await rt.runBin("fd", args, { cwd: cwdOf(dir), timeoutMs: 60000 });
    if (res && res.code === 0)
      return { engine: "fd", ...parseLines(res.stdout, { base, max: maxHits }) };
  }
  if (type !== "dir" && (await present(rt, "rg"))) {
    const res = await rt.runBin("rg", ["--files", "--no-config", "--iglob", named, "--", dir], {
      cwd: dir,
      timeoutMs: 60000,
    });
    if (res && (res.code === 0 || res.code === 1))
      return { engine: "ripgrep", ...parseLines(res.stdout, { base, max: maxHits }) };
  }
  const re = anyCase(named);
  const paths = [];
  let truncated = false;
  const walked = await walk(
    dir,
    (entry) => {
      if (entry.name.startsWith(".")) return "skip";
      const kind = entry.dir ? "dir" : "file";
      if (type && type !== kind) return undefined;
      if (!re.test(entry.rel)) return undefined;
      if (paths.length >= maxHits) truncated = true;
      else paths.push(relativeTo(base, entry.abs));
      return undefined;
    },
    { maxEntries: SCAN_CAP, skipDirs: NOISE_DIRS, stats: false },
  );
  return { engine: "node", paths, truncated: truncated || walked.truncated };
}

module.exports = {
  grep,
  count,
  findFiles,
  matchingFiles,
  compile,
  readFile,
  readText,
  present,
  nodeFiles,
  hiddenFrom,
};

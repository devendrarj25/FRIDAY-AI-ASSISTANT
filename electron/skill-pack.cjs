// FRIDAY · skill-pack healer and skills-only collector.
//
// The Skills page accepts only skill-shaped content (skill.json, skill.mjs,
// or JSON with tree/kind "skills"). Incomplete packs are healed into the same
// custom-skill runtime shape installPack() already writes. Non-skill trees
// (plugins, tools, agents, modules, workflows, models) are refused here so
// they stay on their own pages. This module does not write the workspace —
// installPack() in capabilities.cjs remains the single writer.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { lazyModule } = require("./lazy-module.cjs");
const packShape = require("./pack-shape.cjs");

// Loaded at the first use: tool-pack.cjs reads this file for the git helper while the table reads tool-pack.cjs.
const kinds = lazyModule(() => require("./capability-kinds.cjs"));
const toolPack = lazyModule(() => require("./tool-pack.cjs"));

const STUB_RUN = `// FRIDAY · healed skill stub
// Written because the imported pack had no loadable run(). Replace this with
// real skill logic; the sandbox still has to pass before the skill is enabled.
export async function run(input = {}) {
  return {
    ok: true,
    healed: true,
    input,
    note: "Healed stub — FRIDAY installed a loadable run() so you can test and replace it.",
  };
}
export default run;
`;

const slugify = (value) => toolPack.slugify(value, "skill");
const { declaredTree } = packShape;

function hasRun(code) {
  const src = String(code || "");
  return /function\s+run\s*\(|(?:const|let|var)\s+run\s*=|exports\.run\s*=|export\s+\{[^}]*\brun\b|module\.exports\s*=\s*\{[^}]*\brun\b|\bdef\s+run\s*\(/.test(
    src,
  );
}

function looksLikeSkill(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "skills")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "skills") return false;
  if (tree === "skills") return true;
  if (String(pack.manifestName || "").toLowerCase() === "skill") return true;
  const id = slugify(pack.id || pack.slug || pack.name);
  if (!id) return false;
  if (Array.isArray(pack.inputs) || pack.code || pack.summary || pack.category) return true;
  if (hasRun(pack.code)) return true;
  return false;
}

function wrapRun(code) {
  const src = String(code || "");
  if (!hasRun(src)) return { code: STUB_RUN, healed: true, reason: "missing run()" };
  if (
    !/export\s+(async\s+)?function\s+run|export\s+(?:const|let|var)\s+run\b|export\s+default|export\s+\{[^}]*\brun\b|exports\.run\s*=|module\.exports|\bdef\s+run\s*\(/.test(
      src,
    )
  )
    return {
      code: `${src.trim()}\nexport { run };\nexport default run;\n`,
      healed: true,
      reason: "added ESM export for run()",
    };
  return { code: src, healed: false, reason: null };
}

/**
 * Fills the fields of a skill and keeps every one it brought (version, phrases, triggers, examples, its own files). A
 * method in the open SKILL.md form needs no code. A skill with neither code nor instructions becomes a draft. Never
 * enables the pack.
 */
function healSkillPack(pack) {
  if (!looksLikeSkill(pack)) {
    const tree = declaredTree(pack);
    const label = tree && tree !== "skills" ? tree : "this file";
    return {
      ok: false,
      error: `Skills page only accepts skill packs. ${label} belongs on its own page.`,
    };
  }
  const slug = slugify(pack.id || pack.slug || pack.name);
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const bad = kinds.entryProblem(pack.entry);
  if (bad) return { ok: false, refused: "entry", error: bad };
  const files = Array.isArray(pack.files) ? [...pack.files] : [];
  if (pack.skillMd && !files.some((file) => kinds.isSkillText(file?.path)))
    files.unshift({ path: "SKILL.md", content: String(pack.skillMd) });
  const method =
    !String(pack.code || "").trim() && files.some((file) => kinds.isSkillText(file?.path));
  const missingEntry = !method && !String(pack.code || "").trim() && pack.entry;
  const wrapped =
    method || missingEntry ? { code: "", healed: false, reason: null } : wrapRun(pack.code);
  const summary = String(pack.summary || pack.description || pack.name || slug).trim();
  const healed = {
    ...kinds.carry(pack),
    tree: "skills",
    segment: SKILL_SEGMENTS.has(pack.segment) ? pack.segment : "custom",
    slug,
    id: slug,
    name: String(pack.name || slug),
    summary,
    description: String(pack.description || pack.summary || pack.name || slug).trim(),
    category: String(pack.category || "custom"),
    capabilities: Array.isArray(pack.capabilities)
      ? pack.capabilities
      : Array.isArray(pack.permissions)
        ? pack.permissions
        : [],
    permissions: Array.isArray(pack.permissions) ? pack.permissions : [],
    risk: ["safe", "write", "exec"].includes(pack.risk) ? pack.risk : "safe",
    inputs: Array.isArray(pack.inputs) ? pack.inputs : [],
    author: String(pack.author || "imported"),
    enabled: false,
    ...(method ? { kind: "instructions" } : {}),
    ...(wrapped.code ? { code: wrapped.code } : {}),
    ...(wrapped.reason === "missing run()" || wrapped.code.trim() === STUB_RUN.trim()
      ? { draft: true }
      : {}),
    files,
    healed: Boolean(wrapped.healed || !pack.summary || !pack.description),
    healedReason: wrapped.reason,
  };
  return { ok: true, pack: healed };
}

/** Where an added skill may be put; the shipped folders are not one of them. */
const SKILL_SEGMENTS = new Set(["custom", "installed", "experimental"]);

function flattenPayload(payload) {
  if (Array.isArray(payload)) return payload.filter((item) => item && typeof item === "object");
  if (payload && Array.isArray(payload.packs))
    return payload.packs.filter((item) => item && typeof item === "object");
  if (payload && typeof payload === "object") return [payload];
  return [];
}

/**
 * Skills-page gate: keep only skill-shaped packs, heal them, refuse when the
 * payload is entirely another tree.
 */
function prepareSkillsOnly(payload, extra = {}) {
  return kinds.preparePacks("skills", payload, {
    heal: healSkillPack,
    looksLike: looksLikeSkill,
    needs: 'SKILL.md, skill.json / skill.mjs, or JSON with tree "skills"',
    otherKinds: extra.nonSkillKinds || extra.otherKinds,
    otherHint: extra.otherHint,
  });
}

/** Walk a folder (or extracted zip) and return skill packs plus other kinds seen. */
function collectSkillPacksFromDir(dir, options = {}) {
  const { otherKinds, ...found } = kinds.collectPacks("skills", dir, {
    ...options,
    looksLike: looksLikeSkill,
  });
  return { ...found, nonSkillKinds: otherKinds };
}

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, windowsHide: true, timeout: 300_000 }, (err, stdout, stderr) =>
      resolve({
        ok: !err,
        output: String(stdout || stderr || ""),
        error: err ? String(err.message || err) : "",
      }),
    );
  });
}

function parseGitUrl(raw) {
  const url = String(raw || "").trim();
  if (!url || url.length > 500 || /[\s;|&`$]/.test(url)) return null;
  if (!/^(https?:\/\/|git@)/i.test(url)) return null;
  const github = /github\.com[:/]([^/]+)\/([^/#?\s]+)/i.exec(url);
  const branch = /\/(?:tree|blob)\/([^/]+)/.exec(url)?.[1] || "";
  if (github) {
    const owner = github[1];
    const repo = github[2].replace(/\.git$/i, "").replace(/\/.*$/, "");
    if (!owner || !repo) return null;
    return {
      url: `https://github.com/${owner}/${repo}.git`,
      https: `https://github.com/${owner}/${repo}`,
      owner,
      repo,
      branch: branch || "",
    };
  }
  return {
    url,
    https: url.replace(/\.git$/i, ""),
    owner: "",
    repo: slugify(url).slice(0, 40),
    branch: "",
  };
}

/**
 * Clone a git URL into <workspace>/updates, or download a GitHub zip as fallback.
 * `downloadArchive` is importer.downloadArchive — passed in so tests can stub it.
 */
async function stageGitClone(root, rawUrl, downloadArchive) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const parsed = parseGitUrl(rawUrl);
  if (!parsed) return { ok: false, error: "Paste an https git URL or a GitHub repository URL." };
  const dest = path.join(root, "updates", `skill-git-${Date.now().toString(36)}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const args = ["clone", "--depth", "1"];
  if (parsed.branch) args.push("--branch", parsed.branch, "--single-branch");
  args.push(parsed.url, dest);
  const cloned = await run("git", args);
  if (cloned.ok && fs.existsSync(dest)) return { ok: true, dir: dest, via: "git" };

  if (!parsed.owner || typeof downloadArchive !== "function") {
    return {
      ok: false,
      error:
        cloned.error ||
        cloned.output ||
        "git clone failed. On GitHub, check the URL and that git is installed.",
    };
  }
  const branches = parsed.branch ? [parsed.branch] : ["main", "master"];
  let last = cloned;
  for (const branch of branches) {
    const zip = `${parsed.https}/archive/refs/heads/${branch}.zip`;
    const dl = await downloadArchive({ root, url: zip, name: `${parsed.repo}-${branch}.zip` });
    if (!dl?.ok || !dl.file) {
      last = dl || last;
      continue;
    }
    return { ok: true, file: dl.file, via: "github-zip", branch };
  }
  return {
    ok: false,
    error: last?.error || last?.output || "Could not clone or download that repository.",
  };
}

/**
 * Attach sibling skill.mjs bodies onto GitHub JSON packs that have no `code`
 * yet. One file maps to at most one pack (folder slug === pack id/slug/name).
 * A payload of exactly one pack may take the only sibling file. Never assign
 * one file to every pack that is still missing code.
 */
function attachSiblingSkillCode(packs, files) {
  const list = Array.isArray(packs) ? packs : [];
  const sources = Array.isArray(files) ? files : [];
  for (const file of sources) {
    const code = String(file?.code || "");
    if (!code) continue;
    const filePath = String(file.path || file.name || "").replace(/\\/g, "/");
    const folder = filePath.replace(/\/skill\.json$/i, "");
    const base = folder.split("/").filter(Boolean).pop() || "";
    const matches = [];
    for (const pack of list) {
      if (!pack || typeof pack !== "object" || pack.code) continue;
      if (list.length === 1) {
        matches.push(pack);
        break;
      }
      const slug = slugify(pack.id || pack.slug || pack.name);
      if (!slug) continue;
      if (base === slug || folder === slug || folder.endsWith(`/${slug}`)) matches.push(pack);
    }
    if (matches.length === 1) matches[0].code = code;
  }
  return list;
}

module.exports = {
  looksLikeSkill,
  healSkillPack,
  prepareSkillsOnly,
  collectSkillPacksFromDir,
  flattenPayload,
  parseGitUrl,
  stageGitClone,
  attachSiblingSkillCode,
  STUB_RUN,
};

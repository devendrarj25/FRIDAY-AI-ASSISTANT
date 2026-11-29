#!/usr/bin/env node
/**
 * pr-scope.cjs - the ONE definition of "this pull request only changes documentation".
 *
 * Workflows use it to decide how much to run, so a typo fix in a Markdown file does
 * not start a Windows installer build, while anything that could change the product
 * or its tests always gets the full validation.
 *
 *   printf '%s\n' <changed files> | node scripts/pr-scope.cjs   ->  docs_only=true|false
 *
 * Documentation-only means EVERY changed path (renames count on both sides) is a file
 * that is neither packaged into the installer (see electron-builder.yml) nor read by
 * the release engine. CHANGELOG.md is packaged, so it is not documentation-only.
 * Anything unknown, an empty list, or a read error means "full". The safe direction
 * is always more validation, never less.
 *
 * The pulls files endpoint lists at most 3000 files. The caller passes how many files the pull
 * request changed (`--changed-files <n>`); a count above that limit, above the number of listed
 * paths, or one that is not a number means the list may be cut short, so it is "full".
 *
 * PR Validation does not use GitHub `paths-ignore`. A required check that GitHub
 * skips stays pending and blocks the merge. The gate job runs this script instead.
 * PATHS_IGNORE is the same documentation set, kept so a test can see the list
 * did not drift away from DOC_FILES and DOC_PREFIXES.
 */
"use strict";

const ROOT_DOCS = [
  "README.md",
  "AGENTS.md",
  "CLAUDE.md",
  "ARCHITECTURE.md",
  "AUDIT.md",
  "CONTRIBUTING.md",
  "INSTALL.md",
  "RELEASE.md",
  "SECURITY.md",
  "VERSIONING.md",
  "FRIDAY_STATE.md",
];

const DOC_PREFIXES = ["docs/", ".github/ISSUE_TEMPLATE/"];

const DOC_FILES = [...ROOT_DOCS, ".github/pull_request_template.md"];

/** The most files the pulls files endpoint lists, however many the pull request changed. */
const MAX_LISTED_FILES = 3000;

/** Pages under docs/ that the installer ships (the MCP server serves one), so they are code for scoping. */
const PACKAGED_DOCS = ["docs/FRIDAY_MCP.md"];

/** Documentation globs. PR Validation reads this script; it does not copy the list into `paths-ignore`. */
const PATHS_IGNORE = [...DOC_PREFIXES.map((p) => `${p}**`), ...DOC_FILES];

function isDocPath(file) {
  const f = String(file).trim().replace(/\\/g, "/");
  if (!f || f.startsWith("/") || f.split("/").includes("..")) return false;
  if (PACKAGED_DOCS.includes(f)) return false;
  return DOC_FILES.includes(f) || DOC_PREFIXES.some((p) => f.startsWith(p) && f.length > p.length);
}

/**
 * True only for a non-empty list in which every path is documentation. When `changedFiles` is given it must be
 * a whole number the listing can hold and not more than the listed paths; otherwise the list may be cut short.
 */
function isDocsOnly(files, options = {}) {
  const list = (files || []).map((f) => String(f).trim()).filter(Boolean);
  if (options.changedFiles !== undefined) {
    const raw = options.changedFiles;
    const total =
      typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "") ? Number(raw) : NaN;
    if (!Number.isInteger(total) || total < 0 || total > MAX_LISTED_FILES || total > list.length) {
      return false;
    }
  }
  return list.length > 0 && list.every(isDocPath);
}

/** `--changed-files <n>` or `--changed-files=<n>`; undefined when the flag is absent, "" when it has no value. */
function parseChangedFiles(argv) {
  const inline = argv.find((arg) => arg.startsWith("--changed-files="));
  if (inline) return inline.slice("--changed-files=".length);
  const at = argv.indexOf("--changed-files");
  if (at === -1) return undefined;
  const value = argv[at + 1];
  return value === undefined || value.startsWith("--") ? "" : value;
}

module.exports = {
  ROOT_DOCS,
  DOC_PREFIXES,
  DOC_FILES,
  PACKAGED_DOCS,
  PATHS_IGNORE,
  MAX_LISTED_FILES,
  isDocPath,
  isDocsOnly,
  parseChangedFiles,
};

if (require.main === module) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (input += c));
  process.stdin.on("end", () => {
    const changedFiles = parseChangedFiles(process.argv.slice(2));
    const options = changedFiles === undefined ? {} : { changedFiles };
    console.log(`docs_only=${isDocsOnly(input.split("\n"), options)}`);
  });
  process.stdin.on("error", () => console.log("docs_only=false"));
}

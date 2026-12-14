#!/usr/bin/env node
/**
 * FRIDAY - kernel skip ceiling.
 *
 * A kernel test that skips because an optional wheel is missing proves nothing on that machine, and a lane that
 * quietly loses a wheel would turn a whole group of tests into skips while still ending green. This guard reads the
 * `SKIPPED [n] file:line: reason` lines of `pytest -rs`, totals the skips per optional-wheel group and fails when a
 * total is above the ceiling recorded in kernel/tests/SKIP_CEILING.txt. The count may shrink but never grow (the same
 * rule as kernel/pyright-baseline.txt).
 *
 *   node scripts/check-kernel-skips.cjs --report <pytest -rs output file> --ceiling kernel/tests/SKIP_CEILING.txt
 *        [--os linux|win32|darwin] [--json] [--write]
 *
 * The ceiling file has one `[os]` section per platform and one `group=count` line per group. A platform with no
 * section has not been measured: it is reported as unmeasured and passes (the file never guesses a count). `--write`
 * refreshes the section of this platform with the measured counts and refuses to raise any count.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

/** The groups, in matching order: the first pattern found in the skip reason names the group. */
const GROUPS = [
  { name: "faster_whisper", match: /faster[_-]whisper/i },
  { name: "onnxruntime", match: /onnxruntime/i },
  { name: "stt", match: /(?:^|[\s'"`(,])stt(?:$|[\s'"`),.:])/i },
  { name: "numpy", match: /numpy/i },
  { name: "httpx", match: /httpx/i },
  { name: "fastapi", match: /fastapi/i },
];
const OTHERS = "others";
const GROUP_NAMES = [...GROUPS.map((group) => group.name), OTHERS];

const SKIP_LINE = /^SKIPPED \[(\d+)\] (\S+?):(\d+): ?(.*)$/;

function groupOf(reason) {
  for (const group of GROUPS) if (group.match.test(reason)) return group.name;
  return OTHERS;
}

/** Totals per group from the text of a `pytest -rs` run. */
function countSkips(text) {
  const totals = Object.fromEntries(GROUP_NAMES.map((name) => [name, 0]));
  let lines = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    const hit = SKIP_LINE.exec(raw.trim());
    if (!hit) continue;
    lines += 1;
    totals[groupOf(hit[4])] += Number(hit[1]);
  }
  return { totals, lines };
}

/** `{ linux: { numpy: 3, ... }, win32: {...} }` from the ceiling file. */
function parseCeiling(text) {
  const sections = {};
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[([a-z0-9_]+)\]$/i.exec(line);
    if (header) {
      current = header[1].toLowerCase();
      sections[current] = sections[current] || {};
      continue;
    }
    const pair = /^([a-z_]+)\s*=\s*(\d+)$/i.exec(line);
    if (pair && current) sections[current][pair[1]] = Number(pair[2]);
    else throw new Error(`unreadable line in the skip ceiling file: ${line}`);
  }
  return sections;
}

/** Compare measured totals with one section. Pure. */
function compare(totals, ceiling) {
  const over = [];
  const below = [];
  for (const name of GROUP_NAMES) {
    const limit = ceiling[name] === undefined ? 0 : ceiling[name];
    if (totals[name] > limit) over.push({ group: name, count: totals[name], ceiling: limit });
    else if (totals[name] < limit) below.push({ group: name, count: totals[name], ceiling: limit });
  }
  return { over, below };
}

function renderSection(os, totals) {
  return `[${os}]\n${GROUP_NAMES.map((name) => `${name}=${totals[name]}`).join("\n")}\n`;
}

/** The file text with the section of `os` replaced (or appended), every other line kept as it was. */
function replaceSection(text, os, totals) {
  const body = renderSection(os, totals);
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `[${os}]`);
  if (start < 0) return `${String(text).replace(/\s*$/, "\n")}\n${body}`;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[[a-z0-9_]+\]\s*$/i.test(lines[end])) end += 1;
  return [...lines.slice(0, start), ...body.trimEnd().split("\n"), "", ...lines.slice(end)]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s*$/, "\n");
}

function argValue(argv, flag) {
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : "";
}

function main(argv) {
  const json = argv.includes("--json");
  const write = argv.includes("--write");
  const reportPath = argValue(argv, "--report");
  const ceilingPath = argValue(argv, "--ceiling");
  const os = (argValue(argv, "--os") || process.platform).toLowerCase();
  if (!reportPath || !ceilingPath) {
    process.stderr.write(
      "usage: node scripts/check-kernel-skips.cjs --report <pytest -rs output> --ceiling <file> [--os name] [--json] [--write]\n",
    );
    return 2;
  }
  if (!fs.existsSync(reportPath)) {
    process.stderr.write(`the pytest report does not exist: ${reportPath}\n`);
    return 2;
  }
  const reportText = fs.readFileSync(reportPath, "utf8");
  if (!/\b(?:passed|failed|skipped|error)\b/i.test(reportText)) {
    process.stderr.write(
      `${reportPath} does not look like pytest output (no result summary): run pytest with -rs and save its output\n`,
    );
    return 2;
  }
  const { totals, lines } = countSkips(reportText);
  const ceilingText = fs.existsSync(ceilingPath) ? fs.readFileSync(ceilingPath, "utf8") : "";
  const sections = parseCeiling(ceilingText);
  const section = sections[os];
  const refresh = `node scripts/check-kernel-skips.cjs --report <the pytest -rs output> --ceiling ${ceilingPath} --os ${os} --write`;
  const result = { os, totals, skipLines: lines, measured: Boolean(section), over: [], below: [] };

  if (section) {
    const { over, below } = compare(totals, section);
    result.over = over;
    result.below = below;
  }

  if (write) {
    if (result.over.length) {
      process.stderr.write(
        `refused: a skip count may shrink but never grow (${result.over
          .map((row) => `${row.group} ${row.count} > ${row.ceiling}`)
          .join(", ")}). Fix the skip; a reviewed raise is an edit of ${ceilingPath} by hand.\n`,
      );
      return 1;
    }
    fs.writeFileSync(ceilingPath, replaceSection(ceilingText, os, totals));
    process.stdout.write(`${ceilingPath}: [${os}] refreshed to ${JSON.stringify(totals)}\n`);
    return 0;
  }

  if (json) process.stdout.write(`${JSON.stringify({ ...result, refresh })}\n`);
  if (!section) {
    if (!json)
      process.stdout.write(
        `kernel skip ceiling: no [${os}] section in ${ceilingPath}; this platform is unmeasured (skips ${JSON.stringify(totals)}). To record it: ${refresh}\n`,
      );
    return 0;
  }
  if (result.over.length) {
    if (!json) {
      process.stderr.write(
        `kernel skip ceiling EXCEEDED on ${os}:\n${result.over
          .map((row) => `  ${row.group}: ${row.count} skipped, ceiling ${row.ceiling}`)
          .join("\n")}\n` +
          "A missing optional wheel turns tests into skips and hides them. Install the wheel or fix the test so the count goes back down; " +
          "set FRIDAY_CI_REQUIRE_VOICE=1 to make a missing voice wheel fail instead of skip.\n" +
          `If the count really fell and the ceiling should follow, refresh with: ${refresh}\n`,
      );
    }
    return 1;
  }
  if (!json) {
    process.stdout.write(
      `kernel skip ceiling ok on ${os}: ${GROUP_NAMES.map((name) => `${name} ${totals[name]}/${section[name] ?? 0}`).join(", ")}\n`,
    );
    if (result.below.length)
      process.stdout.write(
        `  below the ceiling (${result.below.map((row) => row.group).join(", ")}): tighten it with: ${refresh}\n`,
      );
  }
  return 0;
}

module.exports = { GROUP_NAMES, countSkips, parseCeiling, compare, replaceSection, groupOf, main };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `${path.basename(__filename)}: ${error && error.message ? error.message : error}\n`,
    );
    process.exitCode = 2;
  }
}

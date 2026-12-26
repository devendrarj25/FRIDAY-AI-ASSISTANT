"use strict";
// PC Health: the page of the PC Health Guardian, whose score and history it shows, with FRIDAY's own repair tools as fixes.

const GUARD = "plugins/installed/pc-health-guardian";
const DISK = "tools/filesystem/disk-analyzer";
const SAFETY = "tools/system/file-safety";
const REPAIR = "tools/system/windows-repair";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });

function overview(_tools, { given }) {
  if (!given)
    return asks(
      ask("health", `${GUARD}#check_now`),
      ask("pc", `${GUARD}#this_pc`, {}, true),
      ask("drives", `${DISK}#drives`, {}, true),
      ask("temp", `${DISK}#temp_report`, {}, true),
      ask("battery", "tools/system/windows-settings#battery", {}, true),
      // Read after the check, so this week's score is in it.
      ask("history", `${GUARD}#health_history`, {}, true),
    );
  const { health } = given;
  const findings = health.findings || [];
  const checked = health.checked || [];
  const not = health.notChecked || [];
  const drives = given.drives?.ok ? given.drives.drives || [] : [];
  const battery = given.battery?.ok
    ? (given.battery.healthPercent ?? given.battery.battery?.healthPercent ?? null)
    : null;
  const first = findings[0];
  const answer = [
    checked.length
      ? `Your PC scores ${health.score} of 100${not.length ? ` in the ${checked.length} of ${checked.length + not.length} checks that could run` : ""}.`
      : "No check could run on this PC, so there is no score.",
    first
      ? `First: ${first.what}${first.advice ? `. What helps: ${first.advice}` : ""}.`
      : checked.length
        ? "Nothing to fix there."
        : "",
    not.length ? `Not checked: ${not.join(", ")}.` : "",
  ];
  return {
    ok: true,
    answer: answer.filter(Boolean).join(" "),
    score: checked.length ? health.score : null,
    problems: findings.length,
    checkedCount: checked.length,
    fullest: drives.length ? Math.max(...drives.map((one) => one.usedPercent || 0)) : null,
    temp: given.temp?.ok ? given.temp.totalBytes : null,
    hoursOn: given.pc?.ok ? given.pc.hoursOn : null,
    battery,
    findings,
    checks: [
      ...checked.map((check) => ({ check, state: "checked" })),
      ...not.map((check) => ({ check, state: "could not be checked here" })),
    ],
    weeks: (given.history?.ok ? given.history.weeks || [] : []).map((one) => ({
      day: new Date(one.at).toISOString().slice(0, 10),
      score: one.score,
    })),
    drives,
    places: given.temp?.ok ? given.temp.places || [] : [],
  };
}

function updates(_tools, { given }) {
  if (!given) return asks(ask("list", "tools/system/packages#upgrades"));
  const apps = given.list.packages || [];
  return {
    ok: true,
    answer: apps.length
      ? `${apps.length} ${apps.length === 1 ? "program has" : "programs have"} an update.`
      : "Every program WinGet knows is up to date.",
    apps,
  };
}

function update(_tools, { id, given }) {
  if (!given) return asks(ask("done", "tools/system/packages#upgrade", { id }));
  // WinGet's own last words say what it really did.
  return { ok: true, answer: `${id}: ${given.done.summary || "WinGet installed the new version"}` };
}

const FIXES = {
  "clean the temp folder": [
    `${DISK}#clean_temp`,
    { olderThanDays: 7 },
    "Moves temp files older than 7 days to the Recycle Bin. Programs that run keep theirs.",
  ],
  "scan for viruses": [
    `${SAFETY}#quick_scan`,
    {},
    "Starts a quick scan of Microsoft Defender. It takes a few minutes and changes nothing by itself.",
  ],
  "update virus definitions": [
    `${SAFETY}#update_definitions`,
    {},
    "Gets the newest virus list for Microsoft Defender. Needs the internet.",
  ],
  "clear the DNS cache": [
    `${REPAIR}#flush_dns`,
    {},
    "Forgets remembered web addresses. Helps when one site does not open.",
  ],
  "restart the desktop": [
    `${REPAIR}#restart_explorer`,
    {},
    "Restarts the taskbar and the folders. Open folder windows close; programs stay.",
  ],
  "check Windows files": [
    `${REPAIR}#system_files_check`,
    {},
    "Windows checks and repairs its own files. It asks for administrator rights and takes 10 to 30 minutes.",
  ],
};

const fixLook = (_tools, { fix }) => ({
  ok: true,
  answer: `${FIXES[fix][2]} Nothing has run yet.`,
});

function fixNow(_tools, { fix, given }) {
  const [tool, args] = FIXES[fix];
  if (!given) return asks(ask("done", tool, args));
  const { done } = given;
  const moved = done.recycled
    ? `${done.recycled} old temp ${done.recycled === 1 ? "item" : "items"} (${done.freed}) went to the Recycle Bin.`
    : "";
  const said = [moved, done.meaning, done.note].filter(Boolean).join(" ");
  return { ok: true, answer: said || `“${fix}” ran, and the tool said nothing more about it.` };
}

function selfTest() {
  const seen = overview(null, {
    given: {
      health: {
        ok: true,
        score: 80,
        findings: [{ cost: 20, what: "C: is nearly full", advice: "clean the temp folder" }],
        checked: ["free space"],
        notChecked: ["antivirus"],
      },
      drives: { ok: true, drives: [{ usedPercent: 40 }, { usedPercent: 96 }] },
      temp: { ok: false, error: "x" },
    },
  });
  if (
    seen.score !== 80 ||
    seen.fullest !== 96 ||
    seen.temp !== null ||
    !seen.answer.includes("Not checked: antivirus")
  )
    throw new Error(`the report is wrong: ${JSON.stringify(seen)}`);
  if (
    overview(null, { given: { health: { score: 100, checked: [], notChecked: ["free space"] } } })
      .score !== null
  )
    throw new Error("a PC nobody could check was given a score");
  return { ok: true };
}

module.exports = { overview, updates, update, fix_look: fixLook, fix: fixNow, selfTest };

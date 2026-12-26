/**
 * FRIDAY · the marketplace modules that are a mini app of their own: a manifest (electron/module-manifest.cjs) and its
 * code. An entry FRIDAY already does with a shipped toolkit only names that toolkit, in marketplace.ts.
 */
import type { MarketPack } from "./marketplace";

const DAYS = {
  type: "integer",
  title: "Days",
  description: "How many days back to look.",
  minimum: 1,
  maximum: 365,
  default: 30,
};

/** Reads FRIDAY's own run log. The log holds names, times and results only, never what was asked or answered. */
const USAGE_CODE = `"use strict";

const DAY = 86400000;

function rowsOf(tools) {
  const rows = [];
  for (const name of ["logs/tool-runs.1.jsonl", "logs/tool-runs.jsonl"]) {
    let text = "";
    try {
      text = tools.readText(name, 20000000);
    } catch {
      continue;
    }
    for (const line of text.split("\\n")) {
      try {
        const row = JSON.parse(line);
        if (row && row.id && Number(row.at)) rows.push(row);
      } catch {
        // A half written line is no run.
      }
    }
  }
  return rows;
}

const kindOf = (id) => {
  const tree = String(id).split("/")[0];
  return { tools: "Tool", skills: "Skill", plugins: "Plugin", agents: "Agent", workflows: "Workflow", modules: "Module" }[tree] || "Tool";
};
const nameOf = (id) => String(id).split("/").pop().replace(/-/g, " ");

function report(tools, { days = 30 }) {
  const all = rowsOf(tools);
  const end = all.reduce((latest, row) => Math.max(latest, Number(row.at)), 0);
  const rows = all.filter((row) => Number(row.at) > end - days * DAY);
  const items = new Map();
  const perDay = new Map();
  for (const row of rows) {
    const item = items.get(row.id) || { name: nameOf(row.id), kind: kindOf(row.id), runs: 0, failed: 0, time: 0, last: 0 };
    item.runs += 1;
    if (row.ok === false) item.failed += 1;
    item.time += Number(row.ms) || 0;
    item.last = Math.max(item.last, Number(row.at));
    items.set(row.id, item);
    const day = new Date(Number(row.at)).toISOString().slice(0, 10);
    perDay.set(day, (perDay.get(day) || 0) + 1);
  }
  const used = [...items.values()]
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name))
    .map((item) => ({ ...item, time: Math.round(item.time / item.runs) }));
  const failed = rows.filter((row) => row.ok === false).length;
  return {
    ok: true,
    runs: rows.length,
    different: used.length,
    failed,
    success: rows.length ? Math.round(((rows.length - failed) / rows.length) * 1000) / 10 : null,
    used,
    top: used.slice(0, 10),
    failing: used.filter((item) => item.failed).sort((a, b) => b.failed - a.failed).slice(0, 20),
    perDay: [...perDay].sort().map(([day, runs]) => ({ day, runs })),
  };
}

function selfTest() {
  const at = 1700000000000;
  const lines = [
    { at, id: "tools/text/text-toolkit", ok: true, ms: 10 },
    { at: at + 5, id: "tools/text/text-toolkit", ok: false, ms: 30 },
    { at: at - 40 * DAY, id: "skills/custom/old", ok: true, ms: 1 },
  ];
  const fake = {
    readText: (name) => {
      if (name.includes(".1.")) throw new Error("not there");
      return lines.map((row) => JSON.stringify(row)).join("\\n") + "\\n{half";
    },
  };
  const found = report(fake, { days: 30 });
  if (found.runs !== 2 || found.failed !== 1 || found.success !== 50 || found.used[0].time !== 20)
    throw new Error("the counts are wrong: " + JSON.stringify(found));
  return { ok: true };
}

module.exports = { report, selfTest };
`;

export const USAGE_REPORT: MarketPack = {
  slug: "usage-analytics",
  tree: "modules",
  segment: "system",
  name: "Usage report",
  description:
    "Shows which tools, skills, agents, workflows and modules you really use, how long they take and which ones fail. It reads FRIDAY's own run log on this PC.",
  category: "system",
  version: "2.0.0",
  author: "FRIDAY Marketplace",
  permissions: ["fs.read"],
  risk: "safe",
  tags: ["analytics", "self"],
  code: USAGE_CODE,
  manifest: {
    schema: 2,
    title: "Usage report",
    entry: "index.cjs",
    icon: "bar-chart",
    phrases: ["show my usage report", "meri usage report dikhao", "मेरी यूसेज रिपोर्ट दिखाओ"],
    keywords: ["usage", "statistics", "most used"],
    actions: {
      report: {
        title: "Show report",
        summary: "What was used most, how fast it is and what fails.",
        risk: "safe",
        params: {
          type: "object",
          additionalProperties: false,
          required: [],
          properties: { days: DAYS },
        },
        example: { days: 30 },
      },
    },
    views: [
      {
        id: "sum",
        type: "tiles",
        title: "Summary",
        action: "report",
        tiles: [
          { label: "Runs", value: "runs" },
          { label: "Different ones", value: "different" },
          { label: "Failed", value: "failed" },
          { label: "Worked", value: "success", format: "percent" },
        ],
      },
      {
        id: "top",
        type: "chart",
        kind: "bar",
        title: "Used most",
        action: "report",
        source: "top",
        x: "name",
        y: "runs",
        empty: "Nothing has run yet.",
      },
      {
        id: "days",
        type: "chart",
        kind: "line",
        title: "Runs on each day",
        action: "report",
        source: "perDay",
        x: "day",
        y: "runs",
        empty: "Nothing has run yet.",
      },
      {
        id: "all",
        type: "table",
        title: "All",
        action: "report",
        source: "used",
        columns: [
          { key: "name", label: "Name" },
          { key: "kind", label: "Kind" },
          { key: "runs", label: "Runs" },
          { key: "failed", label: "Failed" },
          { key: "time", label: "Usual time", format: "duration" },
          { key: "last", label: "Last used", format: "datetime" },
        ],
        empty: "Nothing has run yet.",
      },
      {
        id: "bad",
        type: "table",
        title: "Fails most",
        action: "report",
        source: "failing",
        columns: [
          { key: "name", label: "Name" },
          { key: "failed", label: "Failed" },
          { key: "runs", label: "Runs" },
        ],
        empty: "Nothing failed.",
      },
    ],
    selfTest: { export: "selfTest", input: {} },
  },
};

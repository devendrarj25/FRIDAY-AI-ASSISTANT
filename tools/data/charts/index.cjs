// FRIDAY · tools/data/charts · Charts & Diagrams
//
// Bar, line, pie, scatter and area charts drawn as SVG in pure Node (from data or from a CSV file), and diagrams
// through Graphviz: a DOT source, a flowchart from steps, a mind map. Writing a file asks; preview_svg only returns
// the SVG for the chat. A PNG chart needs ImageMagick and a diagram needs Graphviz, both from the Install Manager;
// without ImageMagick a chart is saved as SVG and the answer says so.

const fs = require("node:fs");
const path = require("node:path");
const { createEnv, guarded, writeAtomic, Refusal } = require("../database/lib/toolkit-env.cjs");
const { chartSvg } = require("./lib/svg-chart.cjs");
const { flowchartDot, mindmapDot, dotArgs, MAX_SOURCE } = require("./lib/dot.cjs");
const { parseCsv } = require("./lib/chart-csv.cjs");
const { toNumber } = require("../../documents/spreadsheets/lib/table.cjs");
const { decodeText } = require(
  path.join(__dirname, "..", "..", "..", "electron", "workspace-file.cjs"),
);

const TITLE = "Charts & Diagrams";
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const DOT_TIMEOUT_MS = 30000;
const FILE_ATTRIBUTES = /\b(image|shapefile|imagepath|fontpath|fontnames)\b["']?\s*=|<\s*img\b/i;
/**
 * DOT joins quoted strings with "+" and continues a quoted string over a backslash-newline, so "ima" + "ge" or
 * "ima\<newline>ge" would hide an attribute name from a plain search. The check runs on the source with both undone.
 */
const dotForCheck = (source) =>
  String(source)
    .replace(/\\\r?\n/g, "")
    .replace(/"\s*\+\s*"/g, "");
/**
 * Graphviz's own file-loading switch: with SERVER_NAME set and GV_FILE_PATH empty it refuses to load any image or
 * shape file, whatever the source says. It is the second layer under the attribute check.
 */
function graphvizEnv() {
  const env = { ...process.env, SERVER_NAME: "FRIDAY" };
  delete env.GV_FILE_PATH;
  return env;
}
const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

/** Save a chart: SVG as is; PNG through ImageMagick, or the SVG beside it when ImageMagick is missing. */
async function saveChart(env, svg, out) {
  const wanted = out ? path.extname(String(out)).toLowerCase() : ".svg";
  if (![".svg", ".png"].includes(wanted))
    throw new Refusal("The output file must end in .svg or .png.");
  if (wanted === ".svg") {
    const target = await env.newFile(out, `chart-${stamp()}.svg`);
    if (env.probe) return { ok: true, probe: true, would: "write", out: target };
    writeAtomic(target, svg);
    return { ok: true, out: target, format: "svg", bytes: Buffer.byteLength(svg) };
  }
  const target = await env.newFile(out);
  const missing = await env.missing("magick", "ImageMagick");
  if (missing) {
    const svgTarget = await env.newFile(target.replace(/\.png$/i, ".svg"));
    if (env.probe) return { ok: true, probe: true, would: "write", out: svgTarget };
    writeAtomic(svgTarget, svg);
    return {
      ok: true,
      out: svgTarget,
      format: "svg",
      note: "A PNG needs ImageMagick, which is not installed, so the chart was saved as SVG. Install ImageMagick from the Install Manager for PNG.",
      needsInstall: missing.needsInstall,
    };
  }
  if (env.probe) return { ok: true, probe: true, would: "write", out: target };
  const tmp = `${target}.${process.pid}.svg`;
  fs.writeFileSync(tmp, svg);
  try {
    const done = await env.runBin(
      "magick",
      ["-background", "white", "-density", "144", tmp, target],
      {
        timeoutMs: 60000,
      },
    );
    if (!done.ok)
      throw new Refusal(`ImageMagick could not make the PNG: ${done.stderr.trim().slice(-300)}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { ok: true, out: target, format: "png", bytes: fs.statSync(target).size };
}

/** Render DOT with Graphviz into a new file (svg, png or pdf). */
async function renderDot(env, source, format, out, layout) {
  if (Buffer.byteLength(source) > MAX_SOURCE)
    throw new Refusal("The DOT source is capped at 200 KB.");
  const fmt = format || "svg";
  const target = await env.newFile(out, `diagram-${stamp()}.${fmt}`);
  if (path.extname(target).toLowerCase() !== `.${fmt}`)
    throw new Refusal(`The output file must end in .${fmt}.`);
  const args = dotArgs(fmt, target, layout);
  if (env.probe) return { ok: true, probe: true, would: "dot", out: target, args, source };
  const missing = await env.missing("dot", "Graphviz");
  if (missing) return missing;
  const done = await env.runBin("dot", args, {
    input: source,
    timeoutMs: DOT_TIMEOUT_MS,
    cwd: path.dirname(target),
    env: graphvizEnv(),
  });
  if (!done.ok || !fs.existsSync(target))
    throw new Refusal(
      `Graphviz could not draw it: ${done.stderr.trim().slice(-400) || "no output"}`,
    );
  return { ok: true, out: target, format: fmt, bytes: fs.statSync(target).size };
}

async function csvData(env, { path: file, x, y }) {
  const abs = await env.readPath(file);
  if (fs.statSync(abs).size > MAX_CSV_BYTES) throw new Refusal("The CSV file is capped at 5 MB.");
  const { header, rows } = parseCsv(decodeText(fs.readFileSync(abs))?.text ?? "");
  const col = (name) => {
    const index = header.findIndex((h) => h.toLowerCase() === String(name).toLowerCase());
    if (index < 0) throw new Refusal(`No column "${name}". Columns: ${header.join(", ")}.`);
    return index;
  };
  const xi = col(x);
  const ys = (Array.isArray(y) ? y : [y]).map((name) => [name, col(name)]);
  return {
    labels: rows.map((row) => row[xi] ?? ""),
    series: ys.map(([name, index]) => ({
      name: header[index] || name,
      values: rows.map((row) => {
        const cell = String(row[index] ?? "").trim();
        if (!cell) return null;
        const n = toNumber(cell);
        if (!Number.isFinite(n))
          throw new Refusal(
            `The column "${header[index]}" holds "${cell.slice(0, 40)}", which is not a number.`,
          );
        return n;
      }),
    })),
  };
}

const ACTIONS = {
  chart: (input, env) =>
    guarded(async () => {
      const svg = chartSvg(input.kind, input.data, { title: input.title });
      return { ...(await saveChart(env, svg, input.out)), kind: input.kind };
    }),
  chart_from_csv: (input, env) =>
    guarded(async () => {
      const data = await csvData(env, input);
      const svg = chartSvg(input.kind, data, { title: input.title });
      return {
        ...(await saveChart(env, svg, input.out)),
        kind: input.kind,
        points: data.labels.length,
      };
    }),
  dot: (input, env) =>
    guarded(async () => {
      const source = String(input.source ?? "");
      if (!/^\s*(strict\s+)?(di)?graph\b/i.test(source))
        throw new Refusal('The DOT source must start with "graph" or "digraph".');
      // Attributes that make Graphviz read files from this PC into the picture are refused.
      if (FILE_ATTRIBUTES.test(dotForCheck(source)))
        throw new Refusal(
          "This DOT source names a file (image, shapefile, imagepath, fontpath or an <IMG> label), which FRIDAY does not let Graphviz read.",
        );
      return renderDot(env, source, input.format, input.out);
    }),
  flowchart: (input, env) =>
    guarded(async () =>
      renderDot(env, flowchartDot(input.steps, input.direction), input.format, input.out),
    ),
  mindmap: (input, env) =>
    guarded(async () =>
      renderDot(env, mindmapDot(input.topic, input.children), input.format, input.out, "twopi"),
    ),
  preview_svg: (input) =>
    guarded(async () => ({
      ok: true,
      svg: chartSvg(input.kind, input.data, { title: input.title }),
      mimeType: "image/svg+xml",
      kind: input.kind,
    })),
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, createEnv(params, ctx || {}));
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), dotForCheck, graphvizEnv };

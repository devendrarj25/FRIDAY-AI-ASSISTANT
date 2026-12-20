// FRIDAY · tools/data/charts · lib/svg-chart
//
// Bar, line, area, scatter and pie charts as standalone SVG, in pure Node. Neutral colours that stay apart for
// most colour-vision types, dark grey text on white (contrast above 12:1), axes with rounded ticks, a legend for
// more than one series, and every label escaped so no markup or script can pass through.

const PALETTE = [
  "#2563eb",
  "#d97706",
  "#059669",
  "#db2777",
  "#7c3aed",
  "#0891b2",
  "#65a30d",
  "#dc2626",
];
const TEXT = "#1f2937";
const MUTED = "#6b7280";
const GRID = "#e5e7eb";
const KINDS = ["bar", "line", "pie", "scatter", "area"];
const MAX_POINTS = 2000;
const MAX_SERIES = 12;

const escapeXml = (value) =>
  String(value ?? "").replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c],
  );
const fmt = (n) => {
  if (!Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${+(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return String(+n.toFixed(2));
};
const r1 = (n) => Math.round(n * 10) / 10;

/** Checks and normalises { labels, series:[{ name, values }] }. */
function normalizeData(data) {
  if (!data || typeof data !== "object") throw new Error("data must be { labels, series }.");
  const labels = Array.isArray(data.labels) ? data.labels.map((l) => String(l ?? "")) : [];
  const series = Array.isArray(data.series) ? data.series : [];
  if (!series.length) throw new Error("data.series needs at least one series.");
  if (series.length > MAX_SERIES) throw new Error(`At most ${MAX_SERIES} series.`);
  const clean = series.map((s, i) => {
    const values = (Array.isArray(s && s.values) ? s.values : []).map((v) =>
      v === null || v === "" ? null : Number(v),
    );
    if (values.some((v) => v !== null && !Number.isFinite(v)))
      throw new Error(`Series ${i + 1} has a value that is not a number.`);
    return { name: String((s && s.name) ?? `Series ${i + 1}`), values };
  });
  const length = Math.max(labels.length, ...clean.map((s) => s.values.length));
  if (!length) throw new Error("There is no data to draw.");
  if (length > MAX_POINTS) throw new Error(`At most ${MAX_POINTS} points per series.`);
  while (labels.length < length) labels.push(String(labels.length + 1));
  return { labels, series: clean, length };
}

/** "Nice" axis ticks covering [min, max]. */
function ticks(min, max, count = 5) {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const list = [];
  for (let v = lo; v <= hi + step / 2; v += step) list.push(+v.toFixed(10));
  return list;
}

function frame(width, height, title, body) {
  const heading = title
    ? `<text x="${width / 2}" y="24" text-anchor="middle" font-size="16" font-weight="600" fill="${TEXT}">${escapeXml(title)}</text>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, Arial, sans-serif">` +
    `<rect width="${width}" height="${height}" fill="#ffffff"/>${heading}${body}</svg>`
  );
}

function legend(series, x, y) {
  if (series.length < 2) return "";
  return series
    .map(
      (s, i) =>
        `<g transform="translate(${x},${y + i * 18})"><rect width="12" height="12" rx="2" fill="${PALETTE[i % PALETTE.length]}"/>` +
        `<text x="18" y="10" font-size="12" fill="${TEXT}">${escapeXml(s.name)}</text></g>`,
    )
    .join("");
}

function cartesian(kind, data, title, width, height) {
  const { labels, series, length } = data;
  const top = title ? 44 : 20;
  const legendWidth = series.length > 1 ? 150 : 0;
  const left = 56;
  const right = 20 + legendWidth;
  const bottom = 48;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const values = series.flatMap((s) => s.values.filter((v) => v !== null));
  if (!values.length) throw new Error("Every value is empty, so there is nothing to draw.");
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (kind === "bar" || kind === "area") {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const axis = ticks(min, max);
  const lo = axis[0];
  const hi = axis[axis.length - 1];
  const y = (v) => top + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
  const band = plotW / length;
  const x = (i) => left + band * i + band / 2;
  let body = "";
  for (const t of axis)
    body +=
      `<line x1="${left}" x2="${left + plotW}" y1="${r1(y(t))}" y2="${r1(y(t))}" stroke="${GRID}"/>` +
      `<text x="${left - 6}" y="${r1(y(t)) + 4}" text-anchor="end" font-size="11" fill="${MUTED}">${fmt(t)}</text>`;
  const every = Math.max(1, Math.ceil(length / Math.max(1, Math.floor(plotW / 60))));
  labels.forEach((label, i) => {
    if (i % every) return;
    body += `<text x="${r1(x(i))}" y="${top + plotH + 18}" text-anchor="middle" font-size="11" fill="${MUTED}">${escapeXml(label.length > 14 ? `${label.slice(0, 13)}…` : label)}</text>`;
  });
  body += `<line x1="${left}" x2="${left + plotW}" y1="${r1(y(Math.max(lo, Math.min(hi, 0))))}" y2="${r1(y(Math.max(lo, Math.min(hi, 0))))}" stroke="${MUTED}"/>`;
  series.forEach((s, si) => {
    const color = PALETTE[si % PALETTE.length];
    if (kind === "bar") {
      const inner = (band * 0.8) / series.length;
      s.values.forEach((v, i) => {
        if (v === null) return;
        const bx = left + band * i + band * 0.1 + inner * si;
        const y0 = y(Math.max(lo, Math.min(hi, 0)));
        const y1 = y(v);
        body += `<rect x="${r1(bx)}" y="${r1(Math.min(y0, y1))}" width="${r1(Math.max(1, inner - 1))}" height="${r1(Math.abs(y1 - y0))}" fill="${color}"><title>${escapeXml(`${s.name} · ${labels[i]}: ${v}`)}</title></rect>`;
      });
      return;
    }
    const points = s.values
      .map((v, i) => (v === null ? null : [r1(x(i)), r1(y(v))]))
      .filter(Boolean);
    if (kind === "area" && points.length) {
      const base = r1(y(Math.max(lo, Math.min(hi, 0))));
      body += `<path d="M${points[0][0]} ${base}L${points.map((p) => p.join(" ")).join("L")}L${points[points.length - 1][0]} ${base}Z" fill="${color}" fill-opacity="0.25" stroke="none"/>`;
    }
    if (kind !== "scatter" && points.length)
      body += `<polyline points="${points.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="2"/>`;
    s.values.forEach((v, i) => {
      if (v === null) return;
      body += `<circle cx="${r1(x(i))}" cy="${r1(y(v))}" r="${kind === "scatter" ? 4 : 3}" fill="${color}"><title>${escapeXml(`${s.name} · ${labels[i]}: ${v}`)}</title></circle>`;
    });
  });
  body += legend(series, width - legendWidth + 10, top);
  return frame(width, height, title, body);
}

function pie(data, title, width, height) {
  const { labels } = data;
  const values = data.series[0].values.map((v) => (v === null ? 0 : v));
  if (values.some((v) => v < 0)) throw new Error("A pie chart needs values of 0 or more.");
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) throw new Error("A pie chart needs a total above 0.");
  const top = title ? 44 : 16;
  const radius = Math.min(width - 220, height - top - 16) / 2;
  const cx = 16 + radius;
  const cy = top + radius;
  let angle = -Math.PI / 2;
  let body = "";
  values.forEach((v, i) => {
    const share = v / total;
    const color = PALETTE[i % PALETTE.length];
    const label = escapeXml(`${labels[i]}: ${v} (${(share * 100).toFixed(1)}%)`);
    if (share >= 0.999999) {
      body += `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(radius)}" fill="${color}"><title>${label}</title></circle>`;
    } else if (share > 0) {
      const end = angle + share * Math.PI * 2;
      const large = share > 0.5 ? 1 : 0;
      const p = (a) => `${r1(cx + radius * Math.cos(a))} ${r1(cy + radius * Math.sin(a))}`;
      body += `<path d="M${r1(cx)} ${r1(cy)}L${p(angle)}A${r1(radius)} ${r1(radius)} 0 ${large} 1 ${p(end)}Z" fill="${color}" stroke="#ffffff" stroke-width="1"><title>${label}</title></path>`;
      angle = end;
    }
    body +=
      `<g transform="translate(${r1(cx + radius + 24)},${top + i * 20})"><rect width="12" height="12" rx="2" fill="${color}"/>` +
      `<text x="18" y="10" font-size="12" fill="${TEXT}">${label}</text></g>`;
  });
  return frame(width, height, title, body);
}

/** chart(kind, data, { title, width, height }) → SVG text. */
function chartSvg(kind, rawData, { title = "", width = 720, height = 420 } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(", ")}.`);
  const data = normalizeData(rawData);
  return kind === "pie"
    ? pie(data, title, width, height)
    : cartesian(kind, data, title, width, height);
}

module.exports = { chartSvg, normalizeData, ticks, escapeXml, KINDS, PALETTE };

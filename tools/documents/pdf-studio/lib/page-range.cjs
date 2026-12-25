// FRIDAY · tools/documents/pdf-studio · lib/page-range
//
// The one page-range parser of PDF Studio: "1-3,5,7-" -> segments [[1,3],[5,5],[7,null]] (1-based; null end = the
// last page). The Python helper only expands segments against the page count; qpdf gets them as its own syntax.

/** Parse a range spec; an empty spec means every page (null). Throws a readable Error on a bad spec. */
function parse(spec) {
  const text = String(spec == null ? "" : spec).replace(/\s+/g, "");
  if (!text || /^(all|\*)$/i.test(text)) return null;
  const segments = [];
  for (const part of text.split(",")) {
    if (!part) continue;
    let m = part.match(/^(\d+)$/);
    if (m) {
      segments.push([Number(m[1]), Number(m[1])]);
      continue;
    }
    m = part.match(/^(\d+)?-(\d+)?$/);
    if (!m || (!m[1] && !m[2]))
      throw new Error(`"${part}" is not a page range (use forms like 1-3,5,7-).`);
    const start = m[1] ? Number(m[1]) : 1;
    const end = m[2] ? Number(m[2]) : null;
    if (end != null && end < start) throw new Error(`"${part}" runs backwards.`);
    segments.push([start, end]);
  }
  if (segments.some(([s]) => s < 1)) throw new Error("Pages start at 1.");
  if (!segments.length) return null;
  if (segments.length > 1000) throw new Error("That page list is too long.");
  return segments;
}

/** An explicit order [3,1,2] as segments. */
function fromOrder(order) {
  const list = (Array.isArray(order) ? order : []).map(Number);
  if (!list.length) throw new Error("Give the new page order, for example [3,1,2].");
  if (list.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("Page numbers start at 1.");
  return list.map((n) => [n, n]);
}

/** Segments in qpdf's page-range syntax ("z" is the last page). */
function toQpdf(segments) {
  if (!segments) return "1-z";
  return segments
    .map(([s, e]) => (e == null ? `${s}-z` : s === e ? String(s) : `${s}-${e}`))
    .join(",");
}

module.exports = { parse, fromOrder, toQpdf };

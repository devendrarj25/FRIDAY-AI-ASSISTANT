// Keeps the books of a review: one row a paper, duplicates out, counts that add up, a matrix and a reference list.
// {"papers":[{"title":"","authors":["A Sharma"],"year":2024,"venue":"","doi":"10.1000/x","method":"","sample":"",
//   "finding":"","limit":"","include":false,"reason":"not about schools"}]}
// {"sources":["Sharma A. (2024). Title. Journal. https://doi.org/10.1000/x"]}   sorts and checks plain source lines
import { linesOf, pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.papers && !given.sources) {
  const lines = linesOf(pasted(given.prompt)).filter((line) =>
    /\b(?:19|20)\d{2}\b|https?:|10\.\d{4,9}\//.test(line),
  );
  if (lines.length > 1) given.sources = lines;
}
const DOI = /\b10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)]/;
const doiOf = (text) => DOI.exec(String(text || ""))?.[0].toLowerCase() || "";
const plain = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
const cell = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim() || "–";
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function withoutDoubles(rows, keysOf) {
  const seen = new Set();
  const doubles = [];
  const kept = rows.filter((row) => {
    const keys = keysOf(row).filter(Boolean);
    const known = keys.some((key) => seen.has(key));
    keys.forEach((key) => seen.add(key));
    if (known) doubles.push(row);
    return !known;
  });
  return { kept, doubles };
}

if (given.papers?.length) {
  const nameless = given.papers.findIndex((paper) => !paper?.title);
  if (nameless >= 0) stop(`Paper ${nameless + 1} has no title.`);
  const { kept, doubles } = withoutDoubles(given.papers, (paper) => [
    doiOf(paper.doi),
    plain(paper.title),
  ]);
  const out = kept.filter((paper) => paper.include === false);
  const used = kept.filter((paper) => paper.include !== false);
  const reasons = {};
  for (const paper of out) {
    const why = String(paper.reason || "no reason given");
    reasons[why] = (reasons[why] || 0) + 1;
  }
  const names = (paper) => [paper.authors || []].flat().map(String).filter(Boolean);
  const short = (paper) => {
    const [first, ...more] = names(paper);
    const last = first
      ? first.includes(",")
        ? first.split(",")[0]
        : first.split(" ").pop()
      : "No author";
    return `${last}${more.length ? " et al." : ""} ${paper.year || "n.d."}`;
  };
  const sorted = [...used].sort((a, b) => short(a).localeCompare(short(b)));
  const COLUMNS = ["method", "sample", "finding", "limit"];
  const matrix = [
    "| Paper | Method | Sample | Finding | Limit | DOI |",
    "| --- | --- | --- | --- | --- | --- |",
    ...sorted.map(
      (paper) =>
        `| ${[short(paper), ...COLUMNS.map((key) => paper[key]), doiOf(paper.doi)].map(cell).join(" | ")} |`,
    ),
  ].join("\n");
  const references = sorted.map(
    (paper) =>
      `${names(paper).join(", ") || "No author"} (${paper.year || "n.d."}). ${String(paper.title).replace(/[.\s]+$/, "")}.${paper.venue ? ` ${paper.venue}.` : ""}${doiOf(paper.doi) ? ` https://doi.org/${doiOf(paper.doi)}` : ""}`,
  );
  const noDoi = sorted.filter((paper) => !doiOf(paper.doi)).map((paper) => paper.title);
  const holes = sorted.flatMap((paper) => {
    const empty = COLUMNS.filter((key) => !paper[key]);
    return empty.length ? [`${short(paper)}: ${empty.join(", ")}`] : [];
  });
  say({
    counts: {
      found: given.papers.length,
      duplicates: doubles.length,
      screened: kept.length,
      excluded: out.length,
      included: used.length,
      reasons,
    },
    matrix,
    references,
    withoutDoi: noDoi,
    emptyCells: holes,
    answer: `${count(given.papers.length, "record")}, ${count(doubles.length, "duplicate")}, ${out.length} left out, ${used.length} in the review.${noDoi.length ? ` Without a DOI: ${noDoi.join("; ")}.` : " Every one has a DOI."}${holes.length ? ` Still empty: ${holes.join("; ")}.` : ""}`,
  });
} else if (given.sources?.length) {
  const rows = given.sources
    .map((line) =>
      String(line)
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .map((text) => ({
      text,
      doi: doiOf(text),
      year: /\b(?:19|20)\d{2}\b/.exec(text.replace(DOI, ""))?.[0] || null,
    }));
  const { kept, doubles } = withoutDoubles(rows, (row) => [row.doi, plain(row.text)]);
  kept.sort((a, b) => a.text.localeCompare(b.text));
  const incomplete = kept
    .filter((row) => !row.year || !(row.doi || /https?:\/\//.test(row.text)))
    .map(
      (row) =>
        `${row.text.slice(0, 60)} (${[!row.year && "no year", !row.doi && !/https?:/.test(row.text) && "no DOI or link"].filter(Boolean).join(", ")})`,
    );
  say({
    list: kept.map((row, at) => `${at + 1}. ${row.text}`),
    duplicates: doubles.map((row) => row.text),
    incomplete,
    answer: `${count(kept.length, "source")} in order, ${count(doubles.length, "duplicate")} removed.${incomplete.length ? ` To complete: ${incomplete.join("; ")}.` : ""}`,
  });
} else stop("There is no list yet: collect the papers first, or paste your sources, one a line.");

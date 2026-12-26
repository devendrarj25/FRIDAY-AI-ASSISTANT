// Compares what the owner lists with what AIS or 26AS lists, line by line. Argument: {"mine":[...],"theirs":[...]},
// each row {"source":"SBI","type":"interest","amount":12000}. Text rows "SBI interest 12000" are read too.
import { amounts, given, inr, plain, say, stop } from "./words.mjs";

const input = given();
const rows = (value) =>
  (Array.isArray(value) ? value : String(value || "").split(/\n|;/)).flatMap((row) => {
    if (row && typeof row === "object")
      return Number.isFinite(Number(row.amount))
        ? [
            {
              name:
                `${row.source || ""} ${row.type || row.what || row.name || row.head || ""}`.trim() ||
                "line without a name",
              amount: Number(row.amount),
            },
          ]
        : [];
    const last = amounts(row).at(-1);
    return last ? [{ name: plain(row).slice(0, last.at).trim(), amount: last.value }] : [];
  });
// "mine: SBI interest 12000; theirs: SBI interest 15000" in one request.
const said =
  /(?:mine|my papers|mera)\s*:\s*([\s\S]+?)\s*(?:theirs|ais|26as)\s*:\s*([\s\S]+)$/i.exec(
    String(input.prompt ?? ""),
  );
const mine = rows(input.mine ?? said?.[1]);
const theirs = rows(input.theirs ?? said?.[2]);
if (!mine.length || !theirs.length)
  stop("I need two lists: `mine` from the papers and `theirs` from AIS or 26AS.");

const key = (name) =>
  plain(name)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const add = (list) => {
  const out = new Map();
  for (const row of list) out.set(key(row.name), (out.get(key(row.name)) || 0) + row.amount);
  return out;
};
const [a, b] = [add(mine), add(theirs)];
const lines = [...new Set([...a.keys(), ...b.keys()])].map((name) => {
  const [own, dept] = [a.get(name) ?? null, b.get(name) ?? null];
  const status =
    own === null
      ? "missing in your papers"
      : dept === null
        ? "not in AIS"
        : Math.abs(own - dept) <= 1
          ? "same"
          : "different";
  return { name, mine: own, theirs: dept, status };
});
const open = lines.filter((line) => line.status !== "same");
const missing = open
  .filter((line) => line.status === "missing in your papers")
  .reduce((sum, line) => sum + line.theirs, 0);
say({
  answer: open.length
    ? `${open.length} of ${lines.length} lines do not match: ${open
        .slice(0, 5)
        .map(
          (line) =>
            `${line.name} ${line.mine === null ? "not in your papers" : inr(line.mine)} against ${line.theirs === null ? "nothing in AIS" : inr(line.theirs)}`,
        )
        .join("; ")}. ${inr(missing)} is in AIS and not in your papers.`
    : `All ${lines.length} lines match.`,
  lines,
});

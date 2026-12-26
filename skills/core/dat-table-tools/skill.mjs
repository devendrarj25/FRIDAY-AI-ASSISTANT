// FRIDAY · skill: dat-table-tools
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// Profile and convert CSV tables and compute statistics. Tables and numbers: profile, convert and summarise.
// It holds 3 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** The request itself is no row of the table: "csv to json" above the pasted lines is taken off what the table tools read. */
const heard = (text) => text;
const rowsOnly = (input) => {
  if (input.csv ?? input.table ?? input.text) return input;
  const [ask, ...lines] = String(input.prompt ?? "").split(/\r?\n/);
  const body = lines.filter((line) => line.trim());
  // "Convert to json: name,amount" and rows below: the names of the columns stand behind the colon.
  const heading = /^[^:]*:\s*(\S.*)$/.exec(ask)?.[1];
  const split = ["\t", ",", ";", "|"].find(
    (one) =>
      heading?.includes(one) &&
      body.length > 0 &&
      body[0].split(one).length === heading.split(one).length,
  );
  if (split)
    return rowsOnly({
      ...input,
      prompt: [ask.slice(0, ask.indexOf(":")), heading, ...body].join("\n"),
    });
  const mark = ["\t", ",", ";", "|"].find(
    (one) => body.length > 1 && body.every((line) => line.includes(one)),
  );
  if (!mark || ask.split(mark).length === body[0].split(mark).length) return input;
  const { prompt: _prompt, ...rest } = input;
  const to =
    input.to ??
    /(?:to|into|as|me|mein|में)\s+(json|markdown|csv|tsv)|(json|markdown|tsv)\s+(?:me|mein|में|banao|बनाओ)/i
      .exec(ask)
      ?.slice(1)
      .find(Boolean)
      ?.toLowerCase();
  return { ...rest, csv: body.join("\n"), table: body.join("\n"), ...(to ? { to } : {}) };
};
/** The numbers of a list, given as a list, as named text or after the request: "moving average of 3, 5, 8". */
const seriesOf = (input, names) => {
  const given = [input.numbers, input.values, input.series, input.text].find((one) => one != null);
  if (Array.isArray(given)) return given.map(Number).filter(Number.isFinite);
  let text = String(given ?? input.prompt ?? "");
  if (given == null) for (const name of names) text = text.replace(name, " ");
  // 1,250 and 1,00,000 are one number; "3, 5" are two.
  return (
    text.replace(/(\d),(?=\d{2,3}(?:,\d{2,3})*(?!\d))/g, "$1").match(/-?\d+(?:\.\d+)?/g) ?? []
  ).map(Number);
};
const tidy = (value) => Math.round(value * 10000) / 10000;
const need = (field, error) => ({ ok: false, needsInput: [field], error });

const PARTS = [
  {
    id: "dat-csv-profile",
    lead: /(?:profile|check|jaanch|चेक|जाँच).*(?:csv|table|sheet)|(?:csv|table|sheet|टेबल).*(?:profile|blank|duplicate|check|डुप्लीकेट|चेक)/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: dat-csv-profile
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Profiles pasted CSV or TSV: delimiter, columns, types, blanks, unique values, number ranges and damaged rows.

      function parseCsv(text, delimiter) {
        const rows = [];
        let row = [];
        let cell = "";
        let quoted = false;
        for (let i = 0; i < text.length; i += 1) {
          const ch = text[i];
          if (quoted) {
            if (ch === '"' && text[i + 1] === '"') {
              cell += '"';
              i += 1;
            } else if (ch === '"') quoted = false;
            else cell += ch;
          } else if (ch === '"' && cell === "") quoted = true;
          else if (ch === delimiter) {
            row.push(cell);
            cell = "";
          } else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n") i += 1;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
          } else cell += ch;
        }
        if (cell !== "" || row.length) {
          row.push(cell);
          rows.push(row);
        }
        return {
          rows: rows.filter((r) => !(r.length === 1 && r[0] === "")),
          unclosedQuote: quoted,
        };
      }

      function detectDelimiter(text) {
        const sample = text.split(/\r?\n/).slice(0, 20).filter(Boolean);
        let best = ",";
        let bestScore = -1;
        for (const d of [",", ";", "\t", "|"]) {
          const counts = sample.map((l) => l.split(d).length - 1);
          const first = counts[0] ?? 0;
          const consistent = counts.filter((c) => c === first).length;
          const score = first > 0 ? consistent * 10 + first : 0;
          if (score > bestScore) {
            bestScore = score;
            best = d;
          }
        }
        return best;
      }

      const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/;
      const DMY = /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/;
      function kindOf(value) {
        const v = value.trim();
        if (/^[+-]?\d+$/.test(v)) return "integer";
        if (/^[+-]?(?:\d+\.\d*|\.\d+|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.test(v)) return "decimal";
        if (/^(?:true|false|yes|no|y|n)$/i.test(v)) return "boolean";
        if (ISO.test(v) || DMY.test(v)) return "date";
        return "text";
      }

      async function run(input = {}) {
        const text = String(input?.csv ?? input?.text ?? input?.prompt ?? "").replace(
          /^\ufeff/,
          "",
        );
        if (!text.trim())
          return { ok: false, error: "Paste the CSV or TSV text, with the header line first." };
        const delimiter = input?.delimiter
          ? String(input.delimiter).replace("\\t", "\t")
          : detectDelimiter(text);
        const { rows, unclosedQuote } = parseCsv(text, delimiter);
        if (rows.length < 2)
          return { ok: false, error: "Need a header line and at least one data row." };
        const header = rows[0].map((h, i) => (h.trim() === "" ? `column ${i + 1}` : h.trim()));
        const data = rows.slice(1);
        const width = header.length;
        const bad = [];
        data.forEach((r, i) => {
          if (r.length !== width) bad.push({ row: i + 2, fields: r.length });
        });
        const seen = new Map();
        let duplicates = 0;
        for (const r of data) {
          const key = JSON.stringify(r);
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        for (const n of seen.values()) if (n > 1) duplicates += n - 1;
        const columns = header.map((name, c) => {
          const values = data.map((r) => r[c] ?? "");
          const filled = values.filter((v) => v.trim() !== "");
          const kinds = new Map();
          for (const v of filled) kinds.set(kindOf(v), (kinds.get(kindOf(v)) ?? 0) + 1);
          const ranked = [...kinds.entries()].sort((a, b) => b[1] - a[1]);
          let type = ranked[0]?.[0] ?? "empty";
          if (kinds.size > 1)
            type = kinds.has("text")
              ? "text"
              : kinds.has("decimal") ||
                  (kinds.has("integer") && kinds.size === 2 && kinds.has("decimal"))
                ? "decimal"
                : "mixed";
          const counts = new Map();
          for (const v of filled) counts.set(v, (counts.get(v) ?? 0) + 1);
          const col = {
            name,
            type,
            filled: filled.length,
            blank: values.length - filled.length,
            unique: counts.size,
            topValues: [...counts.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([value, count]) => ({ value: value.slice(0, 40), count })),
          };
          if (type === "integer" || type === "decimal") {
            const nums = filled.map((v) => Number(v.replace(/,/g, ""))).filter(Number.isFinite);
            if (nums.length) {
              const sum = nums.reduce((s, n) => s + n, 0);
              col.min = Math.min(...nums);
              col.max = Math.max(...nums);
              col.mean = Math.round((sum / nums.length) * 1000) / 1000;
            }
          }
          const padded = filled.filter((v) => v !== v.trim()).length;
          if (padded) col.paddedWithSpaces = padded;
          if (kinds.size > 1) col.mixedKinds = ranked.map(([k, n]) => `${k}: ${n}`);
          return col;
        });
        const issues = [];
        if (bad.length)
          issues.push(
            `${bad.length} row(s) have a different number of fields than the header (${width}).`,
          );
        if (unclosedQuote) issues.push("A quoted field is never closed.");
        if (duplicates) issues.push(`${duplicates} duplicate row(s).`);
        const empties = columns.filter((c) => c.type === "empty").map((c) => c.name);
        if (empties.length) issues.push(`Empty column(s): ${empties.join(", ")}.`);
        const mixed = columns.filter((c) => c.mixedKinds).map((c) => c.name);
        if (mixed.length) issues.push(`Mixed value kinds in: ${mixed.join(", ")}.`);
        const dupHeader = header.filter((h, i) => header.indexOf(h) !== i);
        if (dupHeader.length)
          issues.push(`Repeated header name(s): ${[...new Set(dupHeader)].join(", ")}.`);
        return {
          ok: true,
          delimiter: delimiter === "\t" ? "tab" : delimiter,
          rows: data.length,
          columnCount: width,
          columns,
          damagedRows: bad.slice(0, 10),
          duplicateRows: duplicates,
          issues,
          answer: `${data.length} row(s) x ${width} column(s), delimiter ${delimiter === "\t" ? "tab" : `"${delimiter}"`}. ${issues.length ? issues.join(" ") : "No problems found."}`,
        };
      }

      return run;
    })(),
  },
  {
    id: "dat-table-convert",
    lead: /(?:csv|tsv|table|json|markdown|टेबल)\b[^\n]*\b(?:to|into|as|me|mein|se)\b[^\n]*(?:json|csv|tsv|markdown|table)|convert/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: dat-table-convert
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Converts a table between CSV (or TSV), a Markdown table and JSON (a list of objects).

      function parseCsv(text, delimiter) {
        const rows = [];
        let row = [];
        let cell = "";
        let quoted = false;
        for (let i = 0; i < text.length; i += 1) {
          const ch = text[i];
          if (quoted) {
            if (ch === '"' && text[i + 1] === '"') {
              cell += '"';
              i += 1;
            } else if (ch === '"') quoted = false;
            else cell += ch;
          } else if (ch === '"' && cell === "") quoted = true;
          else if (ch === delimiter) {
            row.push(cell);
            cell = "";
          } else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n") i += 1;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
          } else cell += ch;
        }
        if (cell !== "" || row.length) {
          row.push(cell);
          rows.push(row);
        }
        return rows.filter((r) => !(r.length === 1 && r[0] === ""));
      }

      const csvCell = (v, d) => {
        const s =
          v === null || v === undefined
            ? ""
            : typeof v === "object"
              ? JSON.stringify(v)
              : String(v);
        return s.includes('"') || s.includes("\n") || s.includes(d)
          ? `"${s.replace(/"/g, '""')}"`
          : s;
      };

      function fromMarkdown(text) {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith("|"));
        const cells = (l) =>
          l
            .replace(/^\||\|$/g, "")
            .split(/(?<!\\)\|/)
            .map((c) => c.trim().replace(/\\\|/g, "|"));
        const rows = lines.map(cells).filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
        return rows;
      }

      function detect(text) {
        const t = text.trim();
        if (/^[[{]/.test(t)) return "json";
        if (t.split(/\r?\n/).filter((l) => l.trim().startsWith("|")).length >= 2) return "markdown";
        return t.includes("\t") ? "tsv" : "csv";
      }

      async function run(input = {}) {
        const text = String(input?.table ?? input?.text ?? input?.prompt ?? "");
        const from = String(input?.from ?? "").toLowerCase() || detect(text);
        const to =
          String(input?.to ?? "").toLowerCase() ||
          ((text.toLowerCase().match(/\bto\s+(csv|tsv|json|markdown|md)\b/) ?? [])[1] ?? "");
        const target = to === "md" ? "markdown" : to;
        if (!text.trim())
          return {
            ok: false,
            error: "Paste the table (CSV, Markdown or JSON) and say what to convert it to.",
          };
        if (!["csv", "tsv", "json", "markdown"].includes(target))
          return { ok: false, error: "Say the target format: csv, tsv, markdown or json." };
        let header;
        let body;
        try {
          if (from === "json") {
            const value = JSON.parse(text.replace(/^[^[{]*(?=[[{])/, ""));
            const list = Array.isArray(value) ? value : [value];
            if (!list.every((x) => x && typeof x === "object" && !Array.isArray(x)))
              return {
                ok: false,
                error: 'JSON must be a list of objects, for example [{"a":1},{"a":2}].',
              };
            header = [...new Set(list.flatMap((o) => Object.keys(o)))];
            body = list.map((o) => header.map((h) => o[h] ?? ""));
          } else {
            const rows =
              from === "markdown"
                ? fromMarkdown(text)
                : parseCsv(
                    text
                      .replace(/^\ufeff/, "")
                      .replace(/^[^\n]*\bto\s+(?:csv|tsv|json|markdown|md)\b[^\n]*\n/i, ""),
                    from === "tsv"
                      ? "\t"
                      : text.split(/\r?\n/)[0].split(";").length >
                          text.split(/\r?\n/)[0].split(",").length
                        ? ";"
                        : ",",
                  );
            if (rows.length < 1) return { ok: false, error: "No table found in the text." };
            header = rows[0];
            body = rows.slice(1);
          }
        } catch (error) {
          return { ok: false, error: `Could not read the ${from} table: ${error.message}` };
        }
        const numeric = (v) =>
          typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim()) && !/^0\d/.test(v.trim())
            ? Number(v)
            : v;
        let result;
        if (target === "json")
          result = JSON.stringify(
            body.map((r) => Object.fromEntries(header.map((h, i) => [h, numeric(r[i] ?? "")]))),
            null,
            2,
          );
        else if (target === "markdown") {
          const esc = (v) =>
            String(v ?? "")
              .replace(/\|/g, "\\|")
              .replace(/\r?\n/g, " ");
          const widths = header.map((h, i) =>
            Math.max(3, esc(h).length, ...body.map((r) => esc(r[i]).length)),
          );
          const line = (r) => `| ${widths.map((w, i) => esc(r[i]).padEnd(w)).join(" | ")} |`;
          result = [
            line(header),
            `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`,
            ...body.map(line),
          ].join("\n");
        } else {
          const d = target === "tsv" ? "\t" : ",";
          result = [header, ...body].map((r) => r.map((c) => csvCell(c, d)).join(d)).join("\n");
        }
        return {
          ok: true,
          from,
          to: target,
          rows: body.length,
          columns: header.length,
          result,
          answer: `Converted ${body.length} row(s) x ${header.length} column(s) from ${from} to ${target}.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "dat-stats",
    lead: /\b(?:statistics|stats|mean|average|median|standard deviation|std ?dev|ausat)\b|औसत/,
    gate: /stat|mean|average|median|mode|std|deviation|variance|outlier|quartile|sum of|total of|range|\bmin|\bmax/,
    run: (() => {
      // FRIDAY · skill: dat-stats
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Descriptive statistics for a list of numbers: count, sum, mean, median, mode, spread, quartiles and outliers.

      const r4 = (n) => Math.round(n * 10000) / 10000;

      function numbersFrom(text) {
        const out = [];
        for (const piece of text.split(/[\s;]+/)) {
          if (!piece) continue;
          if (/^-?\d{1,3}(?:,\d{2,3})+(?:\.\d+)?$/.test(piece)) {
            out.push(Number(piece.replace(/,/g, "")));
            continue;
          }
          for (const part of piece.split(",")) {
            const m = /^[^\d-]*(-?\d+(?:\.\d+)?)[^\d]*$/.exec(part);
            if (m) out.push(Number(m[1]));
          }
        }
        return out;
      }

      function quantile(sorted, p) {
        const pos = (sorted.length - 1) * p;
        const lo = Math.floor(pos);
        const hi = Math.ceil(pos);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
      }

      async function run(input = {}) {
        let nums = Array.isArray(input.numbers)
          ? input.numbers.map(Number).filter(Number.isFinite)
          : null;
        if (!nums) {
          let text = String(input?.numbers ?? input?.prompt ?? input?.text ?? "");
          const colon = /^([^:\n]{0,80}):([\s\S]+)$/.exec(text);
          if (
            colon &&
            /stat|mean|average|median|mode|sum|std|deviation|variance|numbers?|data/i.test(colon[1])
          )
            text = colon[2];
          nums = numbersFrom(text);
        }
        if (!nums.length)
          return { ok: false, error: "Give some numbers, e.g. stats of 12, 15, 9, 22, 18." };
        const n = nums.length;
        const sorted = [...nums].sort((a, b) => a - b);
        const sum = nums.reduce((a, b) => a + b, 0);
        const mean = sum / n;
        const ss = nums.reduce((a, b) => a + (b - mean) ** 2, 0);
        const counts = new Map();
        for (const v of nums) counts.set(v, (counts.get(v) ?? 0) + 1);
        const top = Math.max(...counts.values());
        const modes =
          top > 1
            ? [...counts.entries()]
                .filter(([, c]) => c === top)
                .map(([v]) => v)
                .sort((a, b) => a - b)
            : [];
        const q1 = quantile(sorted, 0.25);
        const q3 = quantile(sorted, 0.75);
        const fence = 1.5 * (q3 - q1);
        const outliers = sorted.filter((v) => v < q1 - fence || v > q3 + fence);
        const result = {
          ok: true,
          count: n,
          sum: r4(sum),
          mean: r4(mean),
          median: r4(quantile(sorted, 0.5)),
          modes,
          min: sorted[0],
          max: sorted[n - 1],
          range: r4(sorted[n - 1] - sorted[0]),
          q1: r4(q1),
          q3: r4(q3),
          populationStdDev: r4(Math.sqrt(ss / n)),
          sampleStdDev: n > 1 ? r4(Math.sqrt(ss / (n - 1))) : null,
          outliers,
        };
        return {
          ...result,
          answer: `n=${n}, sum ${result.sum}, mean ${result.mean}, median ${result.median}, min ${result.min}, max ${result.max}${modes.length ? `, mode ${modes.join("/")}` : ""}, std dev ${result.sampleStdDev ?? result.populationStdDev}${outliers.length ? `, outlier(s) ${outliers.join(", ")}` : ""}.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "dat-moving-average",
    only: true,
    lead: /moving average|\bsma\b|rolling (?:average|mean)|chalta ausat|चलता औसत/,
    async run(input) {
      const size = Number(
        input.window ??
          /(\d+)[- ]?(?:day|days|point|points|period|din|दिन)|window (?:of )?(\d+)/i
            .exec(input.prompt ?? "")
            ?.slice(1)
            .find(Boolean) ??
          3,
      );
      const series = seriesOf(input, [
        /(\d+)[- ]?(?:day|days|point|points|period|din|दिन)\b/i,
        /window (?:of )?\d+/i,
      ]);
      if (!(size >= 2)) return need("window", "How many values make one average? At least 2.");
      if (series.length < size)
        return need("numbers", `I need at least ${size} numbers for an average of ${size}.`);
      const averages = series.slice(size - 1).map((_, at) => ({
        at: at + size,
        value: tidy(series.slice(at, at + size).reduce((sum, one) => sum + one, 0) / size),
      }));
      return {
        ok: true,
        answer: `Moving average of ${size}: ${averages.map((one) => one.value).join(", ")}.`,
        window: size,
        averages,
      };
    },
  },
  {
    id: "dat-outlier-z",
    only: true,
    lead: /z[- ]?score|outlier|sabse alag|सबसे अलग/,
    async run(input) {
      const limit = Number(input.threshold ?? 2);
      const series = seriesOf(input, [/z[- ]?score[^\d]*(?:above|over|>)?\s*\d(?:\.\d)?/i]);
      if (series.length < 3)
        return need("numbers", "I need at least three numbers to see which one stands out.");
      const mean = series.reduce((sum, one) => sum + one, 0) / series.length;
      const spread = Math.sqrt(
        series.reduce((sum, one) => sum + (one - mean) ** 2, 0) / series.length,
      );
      const flags = spread
        ? series
            .map((value, at) => ({ at: at + 1, value, z: tidy((value - mean) / spread) }))
            .filter((one) => Math.abs(one.z) >= limit)
        : [];
      return {
        ok: true,
        answer: flags.length
          ? `${flags.map((one) => `${one.value} (number ${one.at}, z = ${one.z})`).join(", ")} stand${flags.length > 1 ? "" : "s"} out; the average is ${tidy(mean)}.`
          : `None of the ${series.length} numbers is ${limit} standard deviations away from the average ${tidy(mean)}.`,
        mean: tidy(mean),
        standardDeviation: tidy(spread),
        threshold: limit,
        flags,
      };
    },
  },
  {
    id: "dat-percent-change",
    only: true,
    lead: /percent(?:age)? change (?:of|between|in) (?:the )?(?:series|numbers|values|each)|step by step change|month on month|period over period/,
    async run(input) {
      const series = seriesOf(input, []);
      if (series.length < 2) return need("numbers", "I need at least two numbers, in their order.");
      const changes = series.slice(1).map((to, at) => ({
        from: series[at],
        to,
        percent: series[at] === 0 ? null : tidy(((to - series[at]) / Math.abs(series[at])) * 100),
      }));
      const show = (value) =>
        value === null ? "from zero" : `${value > 0 ? "+" : ""}${Math.round(value * 100) / 100}%`;
      const whole = series[0] ? ((series.at(-1) - series[0]) / Math.abs(series[0])) * 100 : null;
      return {
        ok: true,
        answer: `${changes.map((one) => show(one.percent)).join(", ")}${series.length > 2 ? `; from first to last ${show(whole)}` : ""}.`,
        changes,
      };
    },
  },
  {
    id: "dat-histogram-bins",
    only: true,
    lead: /histogram|\bbins\b|buckets? of|group .* into ranges/,
    async run(input) {
      const bins = Math.max(
        2,
        Math.min(
          20,
          Math.round(
            Number(
              input.bins ?? /(\d+) (?:bins|buckets|ranges)/i.exec(input.prompt ?? "")?.[1] ?? 5,
            ),
          ),
        ),
      );
      const series = seriesOf(input, [/\d+ (?:bins|buckets|ranges)/i]);
      if (series.length < 2) return need("numbers", "I need the numbers to put into ranges.");
      const [low, high] = [Math.min(...series), Math.max(...series)];
      const width = (high - low) / bins || 1;
      const table = Array.from({ length: bins }, (_, at) => ({
        from: tidy(low + at * width),
        to: tidy(low + (at + 1) * width),
        count: 0,
      }));
      for (const one of series)
        table[Math.min(bins - 1, Math.floor((one - low) / width + 1e-9))].count += 1;
      const top = table.reduce((a, b) => (b.count > a.count ? b : a));
      return {
        ok: true,
        answer: `${series.length} numbers in ${bins} ranges; most (${top.count}) lie from ${top.from} to ${top.to}.`,
        bins: table,
      };
    },
  },
  {
    id: "dat-column-summary",
    only: true,
    lead: /column summary/,
    async run(input) {
      const series = seriesOf(input, []);
      if (!series.length) return need("numbers", "I need the numbers of the column.");
      const sorted = [...series].sort((a, b) => a - b);
      const half = Math.floor(sorted.length / 2);
      const sum = tidy(series.reduce((all, one) => all + one, 0));
      const mean = tidy(sum / series.length);
      const median = sorted.length % 2 ? sorted[half] : tidy((sorted[half - 1] + sorted[half]) / 2);
      return {
        ok: true,
        answer: `${series.length} numbers from ${sorted[0]} to ${sorted.at(-1)}: sum ${sum}, average ${mean}, middle value ${median}.`,
        count: series.length,
        min: sorted[0],
        max: sorted.at(-1),
        sum,
        mean,
        median,
      };
    },
  },
  {
    id: "dat-dedupe-keys",
    only: true,
    lead: /duplicate (?:keys|ids)|repeated ids|dedupe/,
    async run(input) {
      const keys = String(input.text ?? /[:\n]([\s\S]+)$/.exec(input.prompt ?? "")?.[1] ?? "")
        .split(/[,;\s]+/)
        .filter(Boolean);
      if (keys.length < 2)
        return need("text", "I need the ids: one a line, or with commas between them.");
      const counts = new Map();
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
      const duplicates = [...counts]
        .filter(([, count]) => count > 1)
        .map(([key, count]) => ({ key, count }));
      return {
        ok: true,
        answer: duplicates.length
          ? `${duplicates.length} of ${counts.size} ids are there more than once: ${duplicates
              .slice(0, 20)
              .map((one) => `${one.key} (${one.count}×)`)
              .join(", ")}.`
          : `All ${counts.size} ids are different.`,
        unique: [...counts.keys()],
        duplicates,
      };
    },
  },
  {
    id: "dat-join-keys",
    only: true,
    lead: /join keys|keys? in both (?:tables|lists)|missing in the (?:right|left|second|first)/,
    async run(input) {
      const parse = (raw) =>
        new Set(
          (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[,;\s]+/)).filter(
            Boolean,
          ),
        );
      const blocks = String(input.text ?? "").split(/\n\s*\n/);
      const left = parse(input.left ?? blocks[0]);
      const right = parse(input.right ?? blocks[1]);
      if (!left.size || !right.size)
        return need(
          left.size ? "right" : "left",
          "I need both lists of ids, the left and the right one.",
        );
      const both = [...left].filter((key) => right.has(key));
      const onlyLeft = [...left].filter((key) => !right.has(key));
      const onlyRight = [...right].filter((key) => !left.has(key));
      const names = (list) =>
        list.length ? ` (${list.slice(0, 10).join(", ")}${list.length > 10 ? ", …" : ""})` : "";
      return {
        ok: true,
        answer: `${both.length} in both, ${onlyLeft.length} only on the left${names(onlyLeft)}, ${onlyRight.length} only on the right${names(onlyRight)}.`,
        both,
        onlyLeft,
        onlyRight,
      };
    },
  },
  {
    id: "dat-schema-infer",
    only: true,
    run: (input) =>
      partOf("dat-csv-profile").run({ ...input, csv: input.csv ?? input.text ?? input.prompt }),
  },
  {
    id: "dat-missing-report",
    only: true,
    run: (input) =>
      partOf("dat-csv-profile").run({ ...input, csv: input.csv ?? input.text ?? input.prompt }),
  },
  {
    id: "off-table-markdown",
    only: true,
    run: (input) =>
      partOf("dat-table-convert").run({
        ...input,
        table: input.table ?? input.text ?? input.prompt,
        to: "markdown",
      }),
  },
];

const partOf = (id) => PARTS.find((part) => part.id === id);

/** How the same things are said in Hindi and Hinglish, in the words the tools below read. */
const SPOKEN = [
  [/सीएसवी/gi, "csv"],
  [/जेसन|जेसॉन/gi, "json"],
  [/मार्कडाउन/gi, "markdown"],
  [/\s+को\s+(json|csv|markdown)\s+में/gi, " to $1 "],
  [/\s+ko\s+(json|csv|markdown|table)\s+(?:me|mein)\b/gi, " to $1 "],
];
/** Only the request itself: nothing that is pasted under it or behind a colon is changed. */
function inOneTongue(text) {
  const at = text.search(/\n|：|(?<!https?|\b[a-z]):(?!\d\d(?!\d))/i);
  const ask = (at < 0 ? text : text.slice(0, at)).normalize("NFC");
  const known = SPOKEN.reduce((line, [from, to]) => line.replace(from, to), ask);
  return at < 0 ? known : known + text.slice(at);
}

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "dat-csv-profile": ["csv"],
  "dat-table-convert": ["csv"],
  "dat-stats": ["numbers"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** The tools that only make sense on something pasted, and what shows that a request carries it. */
const PASTED_ONLY = new Set(["dat-csv-profile", "dat-table-convert"]);
const HOLDS_DATA = /[\n"“”`{}<=@]|[:：]\s*\S|https?:|\d{4,}/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "Profile and convert CSV tables and compute statistics: that is what this skill does. Say it like: 3 day moving average of 3, 5, 8, 10.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(inOneTongue(said)) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    // "Any secrets in this text" with no text would be told "none found": what was not given is asked for.
    if (!wanted && !structured && !input.text && PASTED_ONLY.has(p.id) && !HOLDS_DATA.test(said)) {
      if (p === named)
        return {
          ok: false,
          part: p.id,
          error: "Nothing was pasted to work on.",
          ...(ASKS_ABOUT.test(prompt) ? {} : { needsInput: NEEDS[p.id] ?? ["text"] }),
        };
      misses.push({ part: p.id, result: { error: "Paste the text to work on." } });
      continue;
    }
    let r;
    try {
      r = await p.run(
        p.id === "dat-csv-profile" || p.id === "dat-table-convert" ? rowsOnly(input) : input,
      );
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;

// FRIDAY · agents/core/folder-report
//
// What is in a folder, by what the files are for: tenders, bills, invoices, contracts, drawings, sheets, photos and so
// on by their names and kinds, and a few things that are read (totals of CSV files, words of notes, links, calendar
// events). It also names what needs care: days in a name that are over, untidy names, archives without a checksum,
// backups nobody renewed. It only reads, and it never says what is inside a file it did not open.
const path = require("node:path");
const {
  DAY,
  agentFiles,
  humanSize,
  isFolder,
  named,
  notThere,
  plural,
  readText,
  reader,
  totalOf,
  walk,
} = require("../shared/file-job.cjs");

const PAPER = "(?:pdf|docx?|xlsx?|csv|zip|jpe?g|png|txt)";
/** A word of its own in a file name: "NIT-12.pdf" has "nit", "united.pdf" has not. */
const word = (words, kinds = PAPER) =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words})(?=$|[^\\p{L}]).*\\.${kinds}$`, "iu");

/** Groups by name. A file may stand in more than one: a GST invoice is an invoice too. */
const GROUPS = [
  ["Tenders", word("tenders?|nit|rfp|rfq|corrigendum|eoi|bid|निविदा|टेंडर")],
  [
    "BOQ and estimates",
    word("boq|bill[ _-]?of[ _-]?quantit(?:y|ies)|estimates?|abstract|rate[ _-]?analysis"),
  ],
  [
    "RA bills",
    word("ra[ _-]?(?:bill)?[ _-]?\\d*[ _-]?bill|ra[ _-]?\\d+|running[ _-]?(?:account|bill)"),
  ],
  ["Work orders", word("work[ _-]?orders?|purchase[ _-]?orders?|wo|po|loa")],
  ["Contracts", word("contracts?|agreements?|mou|nda|lease|deed|अनुबंध")],
  ["Invoices and bills", word("invoices?|receipts?|bills?|challan|बिल|रसीद")],
  ["GST papers", word("gst|gstr[ _-]?\\d\\w?|e[ _-]?way|tax[ _-]?invoice")],
  [
    "Drawings",
    /\.(?:dwg|dxf|skp|rvt)$|(?:^|[^a-z])(?:drawing|dwg|rev[ _-]?[a-z0-9]{1,2})(?=[^a-z]).*\.pdf$/i,
  ],
  ["Scans", /(?:scan|camscanner|adobe ?scan).*\.(?:pdf|jpe?g|png)$/i],
  ["PDFs", /\.pdf$/i],
  ["Spreadsheets", /\.(?:xlsx?|xlsm|csv|tsv|ods)$/i],
  ["WhatsApp pictures", /^(?:IMG|VID)-\d{8}-WA\d+|whatsapp (?:image|video)/i],
  ["Photos", /\.(?:jpe?g|png|heic|heif|webp|dng)$/i],
  ["Videos", /\.(?:mp4|mkv|mov|avi|webm|m4v)$/i],
  ["Music and sound", /\.(?:mp3|wav|flac|m4a|aac|ogg|opus)$/i],
  ["Archives", /\.(?:zip|7z|rar|tar|gz|tgz)$/i],
  ["Disk images", /\.(?:iso|img)$/i],
  ["Databases", /\.(?:sqlite3?|db|mdb|accdb)$/i],
  ["Database dumps", /\.sql(?:\.gz)?$/i],
  ["Shortcuts", /\.(?:lnk|url|desktop)$/i],
];

const YMD = /(?<!\d)(20\d{2})[-_.](0?[1-9]|1[0-2])[-_.](0?[1-9]|[12]\d|3[01])(?!\d)/;
const DMY = /(?<!\d)(0?[1-9]|[12]\d|3[01])[-_.](0?[1-9]|1[0-2])[-_.](20\d{2})(?!\d)/;
const two = (value) => String(value).padStart(2, "0");
const dayOf = (at) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
/** The day in a name as 2026-01-31, or "". Indian names say the day first. */
function dayIn(name) {
  const [, y, m, d] = YMD.exec(name) || [];
  if (y) return `${y}-${two(m)}-${two(d)}`;
  const [, day, month, year] = DMY.exec(name) || [];
  return year ? `${year}-${two(month)}-${two(day)}` : "";
}

const UNTIDY = /^copy of |[ _-]copy(?: ?\(\d+\))?\.|\(\d+\)|\bfinal\b|\s{2,}|%20/i;
const DUE = /due|last[ _-]?date|expir|valid|renew|deadline|tender|nit|bill/i;

const amount = (cell) => {
  const text = cell.replace(/^"|"$/g, "").replace(/[₹$,\s]/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
};
/** The totals of the columns of money or numbers in a CSV file: a column counts when every filled cell is a number. */
function csvTotals(text) {
  const split = (line) => {
    const out = [];
    let cell = "";
    let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (!quoted && /[,;\t]/.test(char)) {
        out.push(cell);
        cell = "";
      } else cell += char;
    }
    return [...out, cell].map((item) => item.trim());
  };
  const [head, ...body] = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map(split);
  return (head ?? []).flatMap((name, at) => {
    if (/(?:^|[^a-z])(?:id|no|number|phone|mobile|pin|year|code|date)(?:[^a-z]|$)/i.test(name))
      return [];
    const cells = body.map((row) => row[at] ?? "").filter(Boolean);
    const values = cells.map(amount);
    if (!values.length || values.includes(null)) return [];
    return [{ column: name, total: Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100 }];
  });
}

function eventsIn(text) {
  return text
    .replace(/\r?\n[ \t]/g, "")
    .split(/BEGIN:VEVENT/i)
    .slice(1)
    .flatMap((block) => {
      const start = /^DTSTART[^:\n]*:(\d{4})(\d{2})(\d{2})/im.exec(block);
      if (!start) return [];
      const title = /^SUMMARY[^:\n]*:(.+)$/im.exec(block)?.[1].trim() || "an event";
      return [{ date: `${start[1]}-${start[2]}-${start[3]}`, title: title.slice(0, 120) }];
    });
}

const LINK = /https?:\/\/[^\s"'<>)\]]+/g;
const wordsIn = (text) => (text.match(/[\p{L}\p{N}]+/gu) || []).length;
const newest = (files) => [...files].sort((a, b) => b.mtime - a.mtime);

async function look(
  { folder = agentFiles.defaultFolder("Documents"), olderThanDays = 180, limit = 5, now } = {},
  ctx = {},
) {
  if (!isFolder(folder)) return notThere(folder);
  const clock = now ? new Date(now) : new Date();
  const today = dayOf(clock);
  const { files, folders, more } = await walk(folder, { depth: 5, signal: ctx.signal });
  const row = (file, extra = {}) => ({
    name: file.name,
    path: path.relative(folder, file.path),
    size: humanSize(file.bytes),
    changed: dayOf(new Date(file.mtime)),
    ...extra,
  });
  const groups = GROUPS.flatMap(([name, form]) => {
    const own = files.filter((file) => form.test(file.name));
    return own.length
      ? [
          {
            name,
            count: own.length,
            size: humanSize(totalOf(own)),
            files: newest(own)
              .slice(0, limit)
              .map((file) => row(file)),
          },
        ]
      : [];
  });

  const care = [];
  const note = (title, own, extra) => {
    if (own.length)
      care.push({
        title,
        count: own.length,
        files: own.slice(0, limit).map((file) => row(file, extra?.(file))),
      });
  };
  const over = files
    .map((file) => ({ ...file, day: dayIn(file.name) }))
    .filter((file) => file.day && file.day < today && DUE.test(file.name));
  note("The day in the name is over", over, ({ day }) => ({ day }));
  note(
    "Untidy names",
    files.filter((file) => UNTIDY.test(file.name)),
  );
  const names = new Set(files.map((file) => file.path.toLowerCase()));
  note(
    "Archives without a checksum beside them",
    files.filter(
      (file) =>
        /\.(?:zip|7z|rar|tar|gz|tgz|iso)$/i.test(file.name) &&
        !["sha256", "sha1", "md5"].some((end) => names.has(`${file.path}.${end}`.toLowerCase())),
    ),
  );
  const old = clock.getTime() - Number(olderThanDays) * DAY;
  note(
    `Papers nobody changed for ${olderThanDays} days`,
    files.filter((file) => file.mtime < old && /\.(?:pdf|docx?|xlsx?)$/i.test(file.name)),
  );
  const place = ({ name, path: full }) => ({
    name,
    path: full,
    bytes: 0,
    mtime: Math.max(
      0,
      ...files.filter((file) => file.path.startsWith(full + path.sep)).map((file) => file.mtime),
    ),
  });
  note(
    "Backup folders with nothing new",
    folders
      .filter((item) => /^(?:backups?|bak)$/i.test(item.name))
      .map(place)
      .filter((item) => item.mtime && item.mtime < old),
  );
  note(
    "Folders that look like an unpacked archive",
    folders.filter((item) => /^(?:extracted|unzipped)|\(\d+\)$/i.test(item.name)).map(place),
  );

  const text = async (form, most = 40) => {
    const out = [];
    for (const file of newest(files.filter((item) => form.test(item.name))).slice(0, most))
      out.push([file, await readText(file.path)]);
    return out;
  };
  const totals = (await text(/\.csv$/i, 10)).flatMap(([file, body]) => {
    const columns = csvTotals(body);
    return columns.length ? [{ file: file.name, columns }] : [];
  });
  const notes = (await text(/\.(?:txt|md)$/i)).map(([file, body]) => ({
    file: file.name,
    words: wordsIn(body),
  }));
  const links = [
    ...new Set(
      (await text(/\.(?:txt|md|html?|csv)$/i)).flatMap(([, body]) => body.match(LINK) || []),
    ),
  ];
  const events = (await text(/\.ics$/i))
    .flatMap(([, body]) => eventsIn(body))
    .filter((event) => event.date >= today)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  const changed = newest(files).filter((file) => file.mtime > clock.getTime() - DAY);
  const bytes = totalOf(files);
  const special = groups.filter(
    (group) => !["PDFs", "Spreadsheets", "Photos"].includes(group.name),
  );
  const told = [
    `${folder}: ${plural(files.length, "file")}, ${humanSize(bytes)}${more ? " (deeper folders were not counted)" : ""}.`,
    groups.length &&
      `${(special.length ? special : groups)
        .slice(0, 8)
        .map((group) => `${group.name} ${group.count} (${named(group.files, 2)})`)
        .join("; ")}.`,
    ...care.slice(0, 3).map((item) => `${item.title}: ${item.count} (${named(item.files, 2)}).`),
    events.length && `Next event: ${events[0].title} on ${events[0].date}.`,
    ...totals
      .slice(0, 2)
      .map(
        (item) => `${item.file}: ${item.columns.map((c) => `${c.column} ${c.total}`).join(", ")}.`,
      ),
  ];
  return {
    ok: true,
    folder,
    today,
    scanned: files.length,
    size: humanSize(bytes),
    ...(more ? { more: true } : {}),
    groups,
    care,
    changedToday: changed.slice(0, limit).map((file) => row(file)),
    totals,
    notes: { files: notes.length, words: notes.reduce((sum, item) => sum + item.words, 0) },
    links: { count: links.length, first: links.slice(0, 20) },
    events: events.slice(0, 20),
    // A report has nothing to approve, so an idle look never files it.
    actionable: false,
    summary: told.filter(Boolean).join(" "),
  };
}

module.exports = { ...reader(look), csvTotals, dayIn };

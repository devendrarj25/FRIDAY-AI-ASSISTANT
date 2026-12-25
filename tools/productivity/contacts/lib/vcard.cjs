// FRIDAY · tools/productivity/contacts · lib/vcard
//
// vCard in (2.1 from old Android phones, 3.0 and 4.0) and out (3.0, which every phone reads): folded lines,
// quoted-printable with a character set, grouped properties, escaped text, and tel: values. Pictures, sounds and
// keys in a card are left out. Text in a card is data, whatever it says.
const { fold } = require("../../task-planner/lib/ics.cjs");
const { phoneOf, birthdayOf } = require("./people.cjs");

const KINDS = {
  cell: "mobile",
  mobile: "mobile",
  iphone: "mobile",
  home: "home",
  work: "work",
  main: "main",
  whatsapp: "whatsapp",
};

/** The text of a .vcf file, UTF-8 or UTF-16 with its mark. */
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1)));
    return swapped.swap16().toString("utf16le");
  }
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}

/** Logical lines: a folded line is joined, and so is a quoted-printable value that ends in "=". */
function unfold(text) {
  // The pieces of a line are joined once at its end: a note folded into a million lines takes no longer than it must.
  const out = [];
  let quoted = false;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const last = out[out.length - 1];
    if (quoted) {
      last.push(last.pop().slice(0, -1), raw.replace(/^[ \t]/, ""));
      quoted = raw.endsWith("=");
      continue;
    }
    if (/^[ \t]/.test(raw) && last) last.push(raw.slice(1));
    else {
      out.push([raw]);
      quoted = raw.endsWith("=") && /^[^:]*QUOTED-PRINTABLE[^:]*:/i.test(raw);
    }
  }
  return out.map((pieces) => pieces.join(""));
}

function fromQuotedPrintable(value, charset) {
  const bytes = [];
  for (let i = 0; i < value.length; i += 1) {
    const hex = value[i] === "=" ? /^[0-9A-F]{2}/i.exec(value.slice(i + 1)) : null;
    if (hex) {
      bytes.push(parseInt(hex[0], 16));
      i += 2;
    } else bytes.push(...Buffer.from(value[i], "utf8"));
  }
  try {
    return new TextDecoder(charset || "utf-8").decode(Uint8Array.from(bytes));
  } catch {
    return Buffer.from(bytes).toString("utf8");
  }
}

/** Splits at an unescaped separator and takes the escapes out. */
function parts(value, separator) {
  const out = [""];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length) {
      i += 1;
      out[out.length - 1] += /n/i.test(value[i]) ? "\n" : value[i];
    } else if (ch === separator) out.push("");
    else out[out.length - 1] += ch;
  }
  return out.map((p) => p.trim());
}
const text = (value) => parts(value, "\0")[0];

function property(line) {
  // The colon that ends the name is the first one outside quotes (TYPE="a:b" is possible).
  let quoted = false;
  let at = -1;
  let from = 0;
  const raw = [];
  for (let i = 0; i < line.length && at < 0; i += 1) {
    if (line[i] === '"') quoted = !quoted;
    else if (!quoted && (line[i] === ":" || line[i] === ";")) {
      raw.push(line.slice(from, i));
      from = i + 1;
      if (line[i] === ":") at = i;
    }
  }
  if (at < 0) return null;
  const head = raw.shift();
  const name = head.replace(/^[^.]*\./, "").toUpperCase();
  const types = [];
  let encoding = "";
  let charset = "";
  for (const one of raw) {
    const m = /^([^=]+)=(.*)$/s.exec(one);
    const key = m ? m[1].toUpperCase() : "TYPE";
    const value = (m ? m[2] : one).replace(/"/g, "");
    if (key === "ENCODING" || /^(?:quoted-printable|base64|b)$/i.test(one)) encoding = value;
    else if (key === "CHARSET") charset = value;
    else if (key === "TYPE") types.push(...value.toLowerCase().split(","));
    else if (key === "PREF") types.push("pref");
  }
  let value = line.slice(at + 1);
  if (/quoted-printable/i.test(encoding)) value = fromQuotedPrintable(value, charset);
  return { name, types, value, binary: /^(?:b|base64)$/i.test(encoding) };
}

const kindOf = (types) => {
  for (const type of types) if (KINDS[type]) return KINDS[type];
  return "other";
};

/** `{ contacts, skipped }`: the people of a vCard file; a card without a name takes its company or first number. */
function parseVcards(source) {
  const contacts = [];
  let skipped = 0;
  let card = null;
  for (const line of unfold(source)) {
    if (/^BEGIN:VCARD\s*$/i.test(line)) {
      card = { name: "", phones: [], emails: [] };
      continue;
    }
    if (!card) continue;
    if (/^END:VCARD\s*$/i.test(line)) {
      card.name ||=
        card.structured ||
        card.nickname ||
        card.org ||
        card.phones[0]?.number ||
        card.emails[0]?.email ||
        "";
      delete card.structured;
      if (
        card.name &&
        (card.phones.length || card.emails.length || card.birthday || card.org || card.address)
      )
        contacts.push(card);
      else skipped += 1;
      card = null;
      continue;
    }
    const p = property(line);
    if (!p || p.binary || !p.value.trim()) continue;
    if (p.name === "FN") card.name ||= text(p.value).replace(/\s+/g, " ").slice(0, 120);
    else if (p.name === "N") {
      const [family, given, middle, prefix] = parts(p.value, ";");
      card.structured = [prefix, given, middle, family]
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .slice(0, 120);
    } else if (p.name === "TEL") {
      const raw = text(p.value)
        .replace(/^tel:/i, "")
        .replace(/;ext=/i, " ext ")
        .replace(/;.*$/, "");
      const number = phoneOf(raw) || raw.trim().slice(0, 40);
      if (/\d{3}/.test(number) && !card.phones.some((x) => x.number === number))
        card.phones[p.types.includes("pref") ? "unshift" : "push"]({
          kind: kindOf(p.types),
          number,
        });
    } else if (p.name === "EMAIL") {
      const email = text(p.value)
        .replace(/^mailto:/i, "")
        .trim()
        .slice(0, 200);
      if (
        /^\S+@\S+$/.test(email) &&
        !card.emails.some((x) => x.email.toLowerCase() === email.toLowerCase())
      )
        card.emails.push({ kind: kindOf(p.types), email });
    } else if (p.name === "BDAY") card.birthday = birthdayOf(text(p.value)) || undefined;
    else if (p.name === "ORG")
      card.org = parts(p.value, ";").filter(Boolean).join(", ").slice(0, 200);
    else if (p.name === "TITLE") card.title = text(p.value).slice(0, 120);
    else if (p.name === "NICKNAME") card.nickname = parts(p.value, ",")[0].slice(0, 80);
    else if (p.name === "ADR")
      card.address ||= parts(p.value, ";").filter(Boolean).join(", ").slice(0, 400);
    else if (p.name === "NOTE") card.note = text(p.value).slice(0, 1000);
  }
  if (card) skipped += 1;
  return { contacts, skipped };
}

const escape = (value) =>
  String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/([,;])/g, "\\$1");
const TYPE = { mobile: "CELL", home: "HOME", work: "WORK", main: "MAIN" };

function toVcards(contacts) {
  const lines = [];
  for (const c of contacts) {
    const words = c.name.trim().split(/\s+/);
    const family = words.length > 1 ? words.pop() : "";
    lines.push(
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${escape(c.name)}`,
      `N:${escape(family)};${escape(words.join(" "))};;;`,
    );
    if (c.nickname) lines.push(`NICKNAME:${escape(c.nickname)}`);
    for (const p of c.phones || [])
      lines.push(`TEL;TYPE=${TYPE[p.kind] || "VOICE"}:${escape(p.number)}`);
    for (const e of c.emails || [])
      lines.push(`EMAIL;TYPE=INTERNET${TYPE[e.kind] ? `,${TYPE[e.kind]}` : ""}:${escape(e.email)}`);
    if (c.org) lines.push(`ORG:${escape(c.org)}`);
    if (c.title) lines.push(`TITLE:${escape(c.title)}`);
    if (c.birthday) lines.push(`BDAY:${c.birthday}`);
    if (c.address) lines.push(`ADR;TYPE=HOME:;;${escape(c.address)};;;;`);
    if (c.note) lines.push(`NOTE:${escape(c.note)}`);
    lines.push("END:VCARD");
  }
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

module.exports = { decode, parseVcards, toVcards };

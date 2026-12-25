// FRIDAY · tools/productivity/contacts · lib/contacts
//
// The address book: memory/contacts.private.json on this PC. Every answer is private (tool.json marks each action), so
// a name, a number or a birthday never reaches a model or a log. A draft opens in WhatsApp, the SMS app or the mail
// app with the text filled in; the owner presses Send, FRIDAY has no way to.
const fs = require("node:fs");
const path = require("node:path");
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const { createStore, newId } = require("../../snippets/lib/local-store.cjs");
const { digits, nameScore, plain, phoneOf, birthdayOf, nextBirthday } = require("./people.cjs");
const { decode, parseVcards, toVcards } = require("./vcard.cjs");

const MAX_ROWS = 20000;
const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const clean = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const store = createStore({
    root: deps.root,
    file: "contacts.private.json",
    what: "contacts",
    empty: () => ({ version: 1, contacts: [] }),
  });
  const net = () => createNet({ ...deps, toolkit: "contacts" });

  const birthdayText = (b) => {
    const [, y, m, d] = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(b);
    return `${Number(d)} ${MONTHS[Number(m) - 1]}${y === "-" ? "" : ` ${y}`}`;
  };
  const brief = (c) =>
    `${c.name}${c.phones[0] ? `, ${c.phones[0].number}` : c.emails[0] ? `, ${c.emails[0].email}` : ""}${c.org ? ` (${c.org})` : ""}`;

  /** People by name in either script, nickname, number or email, the best first: [{ c, score }]. */
  function search(rows, wanted) {
    const said = digits(wanted || "").trim();
    const phone = phoneOf(said);
    const tail = said.replace(/\D/g, "");
    const isNumber = tail.length >= 4 && /^[\d\s()+-]+$/.test(said);
    return rows
      .map((c) => {
        if (c.id === said) return { c, score: 101 };
        if (isNumber)
          return {
            c,
            score: c.phones.some((p) => p.number === phone)
              ? 100
              : c.phones.some((p) => p.number.replace(/\D/g, "").includes(tail))
                ? 80
                : 0,
          };
        if (said.includes("@"))
          return {
            c,
            score: c.emails.some((e) => e.email.toLowerCase() === said.toLowerCase()) ? 100 : 0,
          };
        return {
          c,
          score: Math.max(nameScore(said, c.name), c.nickname ? nameScore(said, c.nickname) : 0),
        };
      })
      .filter((r) => r.score)
      .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  }

  /** The one person an action means. Two equal matches, or a name that only sounds alike, are asked about. */
  function one(rows, wanted, { looking = false } = {}) {
    if (!String(wanted || "").trim()) return { answer: fail("Say whose contact.") };
    const found = search(rows, wanted);
    if (!found.length)
      return { answer: fail(`No contact matches “${wanted}”.`, { notFound: true }) };
    const best = found.filter((r) => r.score === found[0].score);
    // "राहुल" for "Rahul" is the same name (75); "Rohil" is not (62), and a message to the wrong person is worse than a question.
    // "Ram" is only the beginning of "Rameshwar": enough to look at a contact, not to change it or write to it.
    const beginning = best[0].score === 80 && !/^[\d\s()+-]+$/.test(String(wanted).trim());
    if (best.length === 1 && best[0].score >= 65 && (looking || !beginning))
      return { row: best[0].c };
    const choices = (best.length > 1 ? best : found).slice(0, 8).map(({ c }) => ({
      id: c.id,
      name: c.name,
      number: c.phones[0] ? c.phones[0].number : null,
    }));
    return {
      answer: fail(
        `${best.length > 1 ? `${best.length} contacts match “${wanted}”` : `No contact is called “${wanted}”; the nearest is`}: ${choices.map((c) => `${c.name}${c.number ? ` ${c.number}` : ""}`).join("; ")}. Say which one.`,
        { needsChoice: true, choices },
      ),
    };
  }

  const locked = (work, input, would) =>
    input.probe ? { ...work(store.read()), probe: true, would } : store.update(work);

  /** The fields given in a call, checked: `{ patch }` or `{ error }`. */
  function fieldsOf(input) {
    const patch = {};
    if (input.phone != null && String(input.phone).trim()) {
      const number = phoneOf(input.phone);
      if (!number)
        return {
          error: fail(
            `“${input.phone}” is not a phone number I can place. Give ten digits, or + and the country code.`,
          ),
        };
      patch.phone = { kind: input.phoneKind || "mobile", number };
    }
    if (input.email != null && String(input.email).trim()) {
      const email = String(input.email).trim();
      if (!EMAIL.test(email)) return { error: fail(`“${email}” is not an email address.`) };
      patch.email = { kind: "other", email };
    }
    if (input.birthday != null && String(input.birthday).trim()) {
      const birthday = birthdayOf(input.birthday);
      if (!birthday)
        return {
          error: fail(
            `“${input.birthday}” is not a birthday I can read. Give it like 15 Jan 1990 or 15 Jan.`,
          ),
        };
      patch.birthday = birthday;
    }
    for (const [key, max] of [
      ["nickname", 80],
      ["org", 200],
      ["title", 120],
      ["address", 400],
      ["note", 1000],
    ])
      if (input[key] != null) patch[key] = clean(input[key], max);
    return { patch };
  }

  function apply(row, patch, { replacePhone = false, replaceEmail = false } = {}) {
    for (const [list, item, key, replace] of [
      ["phones", patch.phone, "number", replacePhone],
      ["emails", patch.email, "email", replaceEmail],
    ]) {
      if (!item) continue;
      const rest = row[list].filter(
        (x) =>
          x[key].toLowerCase() !== item[key].toLowerCase() && !(replace && x.kind === item.kind),
      );
      row[list] = [item, ...rest].slice(0, 20);
    }
    for (const key of ["birthday", "nickname", "org", "title", "address", "note"])
      if (patch[key] !== undefined) {
        if (patch[key]) row[key] = patch[key];
        else delete row[key];
      }
    row.updatedAt = now();
  }

  async function find(input) {
    if (!String(input.name || "").trim()) return fail("Say who to look for.");
    const found = search(store.read().contacts, input.name);
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 10));
    return {
      ok: true,
      count: found.length,
      contacts: found.slice(0, limit).map(({ c, score }) => ({ ...c, match: score })),
      answer: found.length
        ? [
            ...found.slice(0, limit).map(({ c }) => brief(c)),
            ...(found.length > limit ? [`and ${found.length - limit} more`] : []),
          ].join("\n")
        : `No contact matches “${input.name}”.`,
    };
  }

  /** What FRIDAY's own memory says about a person (read only); a private row stays closed. */
  async function remembered(name) {
    if (typeof deps.kernelMethod !== "function") return [];
    try {
      const got = await deps.kernelMethod("memory.search", { query: name, k: 8 });
      const first = plain(name).split(" ")[0];
      return (got && got.ok !== false && Array.isArray(got.results) ? got.results : [])
        .filter(
          (r) =>
            !/private|sensitive|vault/i.test(
              `${r.kind || ""} ${r.sensitivity || ""} ${r.tags || ""}`,
            ),
        )
        .map((r) => clean(r.snippet || r.text, 200))
        .filter((t) => t && t !== "[private row]" && plain(t).split(" ").includes(first))
        .slice(0, 3);
    } catch {
      return [];
    }
  }

  async function show(input) {
    const hit = one(store.read().contacts, input.name, { looking: true });
    if (hit.answer) return hit.answer;
    const c = hit.row;
    const known = await remembered(c.name);
    const next = c.birthday ? nextBirthday(c.birthday, now()) : null;
    return {
      ok: true,
      contact: c,
      ...(next ? { nextBirthday: next } : {}),
      ...(known.length ? { remembered: known } : {}),
      answer: [
        `${c.name}${c.nickname ? ` (${c.nickname})` : ""}`,
        ...c.phones.map((p) => `${p.kind}: ${p.number}`),
        ...c.emails.map((e) => `email: ${e.email}`),
        ...(c.org || c.title ? [`work: ${[c.title, c.org].filter(Boolean).join(", ")}`] : []),
        ...(c.birthday
          ? [
              `birthday: ${birthdayText(c.birthday)}${next ? ` (${next.inDays ? `in ${next.inDays} day${next.inDays === 1 ? "" : "s"}` : "today"})` : ""}`,
            ]
          : []),
        ...(c.address ? [`address: ${c.address}`] : []),
        ...(c.note ? [`note: ${c.note}`] : []),
        ...known.map((t) => `remembered: ${t}`),
      ].join("\n"),
    };
  }

  async function add(input) {
    const name = clean(input.name, 120);
    if (!name) return fail("Give the name.");
    const got = fieldsOf(input);
    if (got.error) return got.error;
    return locked(
      (state) => {
        const p = got.patch;
        const sameName = (c) => nameScore(name, c.name) === 100;
        const twin = state.contacts.find(
          (c) => sameName(c) || (p.phone && c.phones.some((x) => x.number === p.phone.number)),
        );
        if (twin && !input.anyway)
          return fail(
            `${brief(twin)} is already saved${sameName(twin) ? "" : " with that number"}. Change that contact, or say add anyway.`,
            { exists: true, id: twin.id },
          );
        if (state.contacts.length >= MAX_ROWS)
          return fail(`The address book is full (${MAX_ROWS}).`);
        const row = { id: newId("person"), name, phones: [], emails: [], createdAt: now() };
        apply(row, p);
        state.contacts.push(row);
        return { ok: true, contact: row, answer: `Saved ${brief(row)}.` };
      },
      input,
      "add",
    );
  }

  async function edit(input) {
    const got = fieldsOf(input);
    if (got.error) return got.error;
    const rename = clean(input.newName, 120);
    if (!rename && !Object.keys(got.patch).length && !input.removePhone)
      return fail(
        "Say what to change: the name, number, email, birthday, company, address or note.",
      );
    return locked(
      (state) => {
        const hit = one(state.contacts, input.name);
        if (hit.answer) return hit.answer;
        const row = hit.row;
        const before = { ...row, phones: [...row.phones], emails: [...row.emails] };
        if (input.removePhone) {
          const gone = phoneOf(input.removePhone) || String(input.removePhone).trim();
          const rest = row.phones.filter((p) => p.number !== gone);
          if (rest.length === row.phones.length) return fail(`${row.name} has no number ${gone}.`);
          row.phones = rest;
        }
        if (rename) row.name = rename;
        apply(row, got.patch, {
          replacePhone: Boolean(input.replace),
          replaceEmail: Boolean(input.replace),
        });
        return { ok: true, contact: row, before, answer: `Changed: ${brief(row)}.` };
      },
      input,
      "edit",
    );
  }

  async function remove(input) {
    return locked(
      (state) => {
        const hit = one(state.contacts, input.name);
        if (hit.answer) return hit.answer;
        state.contacts.splice(state.contacts.indexOf(hit.row), 1);
        return { ok: true, removed: hit.row, answer: `Removed ${brief(hit.row)}.` };
      },
      input,
      "remove",
    );
  }

  /** What `from` knows and `into` does not. Returns whether anything was new. */
  function fillIn(into, from) {
    let changed = false;
    for (const [list, key] of [
      ["phones", "number"],
      ["emails", "email"],
    ])
      for (const item of from[list] || [])
        if (!into[list].some((x) => x[key].toLowerCase() === item[key].toLowerCase())) {
          into[list].push(item);
          changed = true;
        }
    for (const key of ["nickname", "org", "title", "address", "birthday"])
      if (!into[key] && from[key]) {
        into[key] = from[key];
        changed = true;
      } else if (
        key === "birthday" &&
        from[key] &&
        /^--/.test(into[key]) &&
        from[key].endsWith(into[key].slice(1))
      ) {
        changed = changed || from[key] !== into[key];
        into[key] = from[key];
      }
    if (from.note && !String(into.note || "").includes(from.note)) {
      into.note = [into.note, from.note].filter(Boolean).join("\n");
      changed = true;
    }
    return changed;
  }

  async function importVcard(input) {
    const file = net().resolve(input.path);
    if (!/\.(?:vcf|vcard)$/i.test(file))
      return fail("Import reads a .vcf file, the contacts export of a phone.");
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      return fail("That file does not exist.");
    if (fs.statSync(file).size > 50 * 1024 * 1024) return fail("That file is over 50 MB.");
    const { contacts, skipped } = parseVcards(decode(fs.readFileSync(file)));
    if (!contacts.length)
      return fail("That file has no contact with a name and a number, email or address.");
    return locked(
      (state) => {
        const byName = new Map();
        const keyOf = (c) => plain(c.name) || c.name.trim();
        const index = (c) => {
          const key = keyOf(c);
          byName.set(key, [...(byName.get(key) || []), c]);
        };
        state.contacts.forEach(index);
        const reach = (c) => [
          ...c.phones.map((p) => p.number),
          ...c.emails.map((e) => e.email.toLowerCase()),
        ];
        const count = { added: 0, updated: 0, unchanged: 0 };
        for (const card of contacts) {
          // The same person: the same name, and a number or email in common or none on one of the two sides.
          const mine = reach(card);
          const namesakes = byName.get(keyOf(card)) || [];
          const twin =
            namesakes.find((c) => reach(c).some((x) => mine.includes(x))) ||
            namesakes.find((c) => !mine.length || !reach(c).length);
          if (twin) {
            if (fillIn(twin, card)) {
              twin.updatedAt = now();
              count.updated += 1;
            } else count.unchanged += 1;
            continue;
          }
          if (state.contacts.length >= MAX_ROWS)
            return fail(
              `The address book holds at most ${MAX_ROWS} contacts. Nothing was imported.`,
            );
          const row = { id: newId("person"), ...card, createdAt: now(), updatedAt: now() };
          state.contacts.push(row);
          index(row);
          count.added += 1;
        }
        return {
          ok: true,
          ...count,
          skipped,
          total: state.contacts.length,
          answer:
            `${count.added} added, ${count.updated} completed, ${count.unchanged} already the same` +
            `${skipped ? `, ${skipped} left out (no name or nothing to keep)` : ""}. The book has ${state.contacts.length} contacts.`,
        };
      },
      input,
      "import_vcard",
    );
  }

  async function exportVcard(input) {
    const rows = store.read().contacts;
    let chosen = rows;
    if (input.name) {
      const hit = one(rows, input.name);
      if (hit.answer) return hit.answer;
      chosen = [hit.row];
    }
    const target = String(input.out || "exports/contacts.vcf");
    if (!/\.vcf$/i.test(target)) return fail("Save it as a .vcf file.");
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    if (input.probe) return { ok: true, probe: true, would: "export_vcard", file };
    if (!chosen.length) return fail("The address book is empty.");
    bridge.write(file, toVcards([...chosen].sort((a, b) => a.name.localeCompare(b.name))), {
      overwrite: Boolean(input.overwrite),
    });
    return {
      ok: true,
      file,
      count: chosen.length,
      answer: `Saved ${chosen.length} contact${chosen.length === 1 ? "" : "s"} to ${path.basename(file)} (${file}). A phone opens it to import them.`,
    };
  }

  async function birthdays(input) {
    const days = Math.max(0, Math.min(366, Number(input.days ?? 30)));
    const rows = store
      .read()
      .contacts.filter((c) => c.birthday)
      .map((c) => ({
        id: c.id,
        name: c.name,
        birthday: c.birthday,
        ...nextBirthday(c.birthday, now()),
      }));
    const soon = rows
      .filter((r) => r.inDays <= days)
      .sort((a, b) => a.inDays - b.inDays || a.name.localeCompare(b.name));
    return {
      ok: true,
      days,
      count: soon.length,
      known: rows.length,
      birthdays: soon,
      answer: soon.length
        ? soon
            .map(
              (r) =>
                `${r.name}: ${birthdayText(`--${r.date.slice(5)}`)}, ${r.inDays === 0 ? "today" : r.inDays === 1 ? "tomorrow" : `in ${r.inDays} days`}${r.turns ? `, turns ${r.turns}` : ""}`,
            )
            .join("\n")
        : rows.length
          ? `No birthday in the next ${days} days.`
          : "No contact has a birthday saved yet.",
    };
  }

  async function findDuplicates() {
    const rows = store.read().contacts;
    const parent = rows.map((_, i) => i);
    const top = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const why = new Map();
    const seen = new Map();
    rows.forEach((c, i) => {
      for (const [key, reason] of [
        ...c.phones.map((p) => [`p:${p.number}`, `the number ${p.number}`]),
        ...c.emails.map((e) => [`e:${e.email.toLowerCase()}`, `the email ${e.email}`]),
        [`n:${plain(c.name).split(" ").sort().join(" ")}`, "the same name"],
      ]) {
        if (!seen.has(key)) seen.set(key, i);
        else if (key !== "n:") {
          const [a, b] = [top(seen.get(key)), top(i)];
          const reasons = new Set([...(why.get(a) || []), ...(why.get(b) || []), reason]);
          parent[b] = a;
          why.set(a, reasons);
        }
      }
    });
    const groups = new Map();
    rows.forEach((c, i) => {
      const g = top(i);
      if (why.has(g)) groups.set(g, [...(groups.get(g) || []), c]);
    });
    const list = [...groups].map(([g, people]) => ({
      why: [...why.get(g)],
      contacts: people.map((c) => ({
        id: c.id,
        name: c.name,
        phones: c.phones.map((p) => p.number),
      })),
    }));
    return {
      ok: true,
      count: list.length,
      groups: list.slice(0, 200),
      answer: list.length
        ? [
            `${list.length} group${list.length === 1 ? "" : "s"} look like one person:`,
            ...list
              .slice(0, 20)
              .map((g) => `- ${g.contacts.map((c) => c.name).join(" / ")} (${g.why.join(", ")})`),
          ].join("\n")
        : "No duplicate contacts.",
    };
  }

  async function merge(input) {
    return locked(
      (state) => {
        const keep = one(state.contacts, input.keep);
        if (keep.answer) return keep.answer;
        const rest = state.contacts.filter((c) => c !== keep.row);
        const other = one(rest, input.other);
        if (other.answer) return other.answer;
        // What both sides say differently stays in the note, so a merge drops nothing.
        const differs = ["nickname", "org", "title", "address", "birthday"].filter(
          (key) =>
            keep.row[key] &&
            other.row[key] &&
            plain(keep.row[key]) !== plain(other.row[key]) &&
            !(key === "birthday" && keep.row[key].slice(-5) === other.row[key].slice(-5)),
        );
        const also = [
          ...(plain(other.row.name) === plain(keep.row.name)
            ? []
            : [`also saved as ${other.row.name}`]),
          ...differs.map((key) => `${key}: ${other.row[key]}`),
        ];
        fillIn(keep.row, other.row);
        if (also.length) keep.row.note = [keep.row.note, ...also].filter(Boolean).join("\n");
        keep.row.updatedAt = now();
        state.contacts = rest.filter((c) => c !== other.row).concat(keep.row);
        return {
          ok: true,
          contact: keep.row,
          removed: other.row,
          answer: `Merged ${other.row.name} into ${brief(keep.row)}. Nothing was lost: every number, email and note is in one contact, and what differed is in its note.`,
        };
      },
      input,
      "merge",
    );
  }

  /* ------------------------------------------------------------ drafts */

  function opener() {
    if (typeof deps.openExternal === "function") return deps.openExternal;
    try {
      const { shell } = require("electron");
      if (shell && typeof shell.openExternal === "function")
        return (url) => shell.openExternal(url);
    } catch {
      /* not in the desktop app */
    }
    return null;
  }

  /** The person and the number of a message: a saved name, or a number said as it is. */
  function numberFor(input) {
    const said = String(input.name || "").trim();
    const direct = /^[+\d\u0966-\u096f][\d\u0966-\u096f\s()-]{6,}$/.test(said)
      ? phoneOf(said)
      : null;
    if (direct) return { name: direct, number: direct };
    const hit = one(store.read().contacts, said);
    if (hit.answer) return hit;
    const phones = hit.row.phones
      .map((p) => ({ ...p, number: phoneOf(p.number) }))
      .filter((p) => p.number);
    const wanted = input.phoneKind ? phones.filter((p) => p.kind === input.phoneKind) : phones;
    if (!wanted.length)
      return {
        answer: fail(
          hit.row.phones.length
            ? `${hit.row.name} has no ${input.phoneKind || "usable"} number saved.`
            : `${hit.row.name} has no number saved.`,
        ),
      };
    const best =
      wanted.find((p) => p.kind === "whatsapp") ||
      wanted.find((p) => p.kind === "mobile") ||
      wanted[0];
    return { name: hit.row.name, number: best.number, others: phones.length - 1 };
  }

  const draft = (kind, app, build) => async (input) => {
    const message = String(input.message || "").trim();
    if (!message) return fail("Say what the message should be.");
    if (message.length > 1500)
      return fail("That message is too long for a link: 1500 characters at most.");
    const to = numberFor(input);
    if (to.answer) return to.answer;
    if (input.probe) return { ok: true, probe: true, would: kind, to: to.name };
    const open = opener();
    if (!open) return fail(`${app} opens only from the FRIDAY desktop app.`);
    await open(build(to.number, message));
    return {
      ok: true,
      opened: true,
      sent: false,
      to: to.name,
      number: to.number,
      message,
      answer:
        `Opened a chat with ${to.name} (${to.number}) in ${app} with your text ready. It is not sent: press Send yourself.` +
        (to.others ? ` ${to.name} has ${to.others} more number${to.others === 1 ? "" : "s"}.` : ""),
    };
  };

  async function draftMail(input) {
    const said = String(input.name || "").trim();
    let to = said;
    let name = said;
    if (!EMAIL.test(said)) {
      const hit = one(store.read().contacts, said);
      if (hit.answer) return hit.answer;
      name = hit.row.name;
      if (!hit.row.emails.length) return fail(`${name} has no email address saved.`);
      to = hit.row.emails[0].email;
    }
    // The one mail draft of FRIDAY (language-studio) builds and opens the mailto: link.
    const mail = require("../../language-studio/lib/language.cjs").create({
      ...deps,
      openExternal: opener() || undefined,
    });
    const got = await mail.open_mail({
      to,
      subject: String(input.subject || ""),
      body: String(input.message || ""),
      probe: input.probe,
    });
    if (!got.ok || got.probe) return got;
    return {
      ...got,
      to: name,
      email: to,
      answer: `Opened a draft to ${name} (${to}) in your mail app${got.shortened ? " (the text was shortened)" : ""}. It is not sent: press Send yourself.`,
    };
  }

  return {
    find,
    show,
    add,
    edit,
    remove,
    import_vcard: importVcard,
    export_vcard: exportVcard,
    birthdays,
    find_duplicates: findDuplicates,
    merge,
    // wa.me: the number in international form without "+", the text encoded (WhatsApp's own help page).
    draft_whatsapp: draft(
      "draft_whatsapp",
      "WhatsApp",
      (number, text) => `https://wa.me/${number.slice(1)}?text=${encodeURIComponent(text)}`,
    ),
    // RFC 5724: sms:+91…?body=…, which Windows hands to the app that owns SMS (Phone Link).
    draft_sms: draft(
      "draft_sms",
      "your SMS app",
      (number, text) => `sms:${number}?body=${encodeURIComponent(text)}`,
    ),
    draft_mail: draftMail,
  };
}

module.exports = { create };

/**
 * FRIDAY · Library collections (main process)
 *
 * A collection is a named set of files, folders, web pages and Library items that the owner gives to a chat, an agent, a
 * skill, a workflow or a project. It lives beside the Library it belongs to: <FRIDAY_ROOT>/library/collections.json holds
 * the sets, library/collections/<key>.json holds the words read from one source. The words are read by the Library's own
 * extractor (document-extract.cjs); a Library item is read from the Library itself and never copied. Nothing here is a
 * search index of its own: a question reads the words of the collections it names and ranks their passages.
 *
 *   - What changed on disk is read again before it answers, so an answer is never from an old file.
 *   - A source, a collection or a text that reads like private details marks its passages `private`: whoever uses them
 *     keeps the turn on this PC.
 *   - Credential files, FRIDAY's own stores, a whole drive and the home folder are refused (toolkit-runtime.cjs rules).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { writeJsonSafe, rmWithRetry } = require("./safe-write.cjs");
const { STARTERS, starterOf } = require("./collection-starters.cjs");

const KINDS = Object.freeze(["library", "file", "folder", "web"]);
const GIVEN_KINDS = Object.freeze(["chat", "agent", "skill", "workflow", "project"]);
const READABLE =
  /\.(?:pdf|docx|pptx|xlsx|xlsm|odt|ods|odp|epub|rtf|eml|html?|xhtml|xml|txt|md|markdown|csv|tsv|json|jsonc|log|ini|ya?ml|toml|srt|vtt|tex)$/i;
const SKIP_FOLDERS =
  /^(?:node_modules|\.git|\.svn|\.venv|venv|__pycache__|dist|build|\$recycle\.bin|system volume information|appdata)$/i;
/** FRIDAY's own stores: they have pages of their own and are never a source. */
const OWN_STORES = [
  "config",
  "security",
  "memory",
  "conversations",
  "brain-data",
  "database",
  "logs",
  "backup",
];
const MAX = Object.freeze({
  collections: 200,
  sources: 200,
  folderFiles: 1500,
  fileBytes: 40 * 1024 * 1024,
  textPerDoc: 600_000,
  textPerSource: 12_000_000,
  removed: 10,
});
/** How much text the privacy check reads at a time. */
const SCREEN = 20_000;
const PASSAGE = 900;
const OVERLAP = 120;
/** A search looks at the disk again at most this often for one source. */
const LOOK_MS = 4_000;
/** A web page older than this is read again behind the answer. */
const WEB_OLD_MS = 7 * 24 * 60 * 60_000;
const GUIDE_ID = "friday-guide";

const line = (value, cap = 200) =>
  String(value ?? "")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, cap);
const lower = (value) => line(value).toLowerCase();
const sha = (value) => crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 24);
const fail = (error) => ({ ok: false, error });

/* -------------------------------------------------------------------- words */

const SMALL = new Set(
  "a an the of to in on for at by is are was were be do does did and or with from my me i you your it its this that these those can could should would will what which who when where why how much many please tell show give about any there have has had not no yes as if than then so us we our ka ki ke ko se me mein par aur ya ek hai hain tha the thi kya kaun kab kahan kyun kaise kitna kitni kitne karo kar do batao bata dikhao mera meri mere mujhe yeh ye woh wo is us का की के को से में पर और या एक है हैं था थे थी क्या कौन कब कहाँ कहां क्यों कैसे कितना कितनी कितने करो कर दो बताओ दिखाओ मेरा मेरी मेरे मुझे यह ये वह वो".split(
    " ",
  ),
);
/** One word in one form: "bills" is "bill". */
const stem = (word) => {
  if (!/^[a-z]+$/.test(word) || word.length < 4) return word;
  if (word.endsWith("ies") && word.length > 5) return `${word.slice(0, -3)}y`;
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (/(?:sh|ch|x|z|s)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") ? word.slice(0, -1) : word;
};
const allWords = (text) =>
  (
    String(text ?? "")
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) || []
  ).map(stem);
/** The words of a question that say what it is about. */
const askWords = (text) => [
  ...new Set(allWords(text).filter((word) => word.length > 1 && !SMALL.has(word))),
];

/** A long text as passages, cut at a line or sentence end when there is one. */
function passagesOf(text, size = PASSAGE, overlap = OVERLAP) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const out = [];
  let start = 0;
  while (start < raw.length) {
    let end = Math.min(raw.length, start + size);
    if (end < raw.length) {
      const part = raw.slice(start, end);
      const cut = Math.max(
        ...["\n\n", "\n", ". ", "। ", "? ", "! "].map((mark) => {
          const at = part.lastIndexOf(mark);
          return at < 0 ? -1 : at + mark.length;
        }),
      );
      if (cut > size * 0.5) end = start + cut;
    }
    const passage = raw.slice(start, end).trim();
    if (passage) out.push(passage);
    if (end >= raw.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out;
}

/**
 * The best passages for a question (BM25 over the passages of the sets that were asked; the name of a document counts
 * too). `also` are other spellings of the question. At most three passages come from one document, so one long file does
 * not push out the rest.
 */
function rank(question, passages, { limit = 6, also = [] } = {}) {
  const wanted = askWords(question);
  const extra = [...new Set(also.flatMap(askWords))].filter((word) => !wanted.includes(word));
  const terms = [
    ...wanted.map((word) => ({ word, weight: 1 })),
    ...extra.map((word) => ({ word, weight: 0.6 })),
  ];
  if (!terms.length || !passages.length) return [];
  const total = passages.reduce((sum, row) => sum + row.words.length, 0) / passages.length || 1;
  const holding = new Map(
    terms.map(({ word }) => [
      word,
      passages.reduce((sum, row) => sum + (row.count.has(word) || row.name.has(word) ? 1 : 0), 0),
    ]),
  );
  const scored = [];
  for (const row of passages) {
    let score = 0;
    let hits = 0;
    for (const { word, weight } of terms) {
      const times = row.count.get(word) || 0;
      const named = row.name.has(word);
      if (!times && !named) continue;
      hits += 1;
      const rare = Math.log(
        1 + (passages.length - holding.get(word) + 0.5) / (holding.get(word) + 0.5),
      );
      const often = (times * 2.2) / (times + 1.2 * (0.25 + (0.75 * row.words.length) / total));
      score += weight * Math.max(rare, 0.05) * (often + (named ? 0.7 : 0));
    }
    if (hits) scored.push({ row, score: score * (0.5 + hits / terms.length), hits });
  }
  scored.sort((a, b) => b.score - a.score || a.row.order - b.row.order);
  const perDoc = new Map();
  const best = [];
  for (const hit of scored) {
    // Far behind the best one it only shares a common word with the question.
    if (hit.score < scored[0].score * 0.2) break;
    const used = perDoc.get(hit.row.doc) || 0;
    if (used >= 3) continue;
    perDoc.set(hit.row.doc, used + 1);
    best.push(hit);
    if (best.length >= limit) break;
  }
  return best.map((hit) => ({ ...hit, asked: wanted.length }));
}

/* -------------------------------------------------------------------- store */

/**
 * `deps`: root() the FRIDAY folder, library (library.cjs), extract(payload) (document-extract.cjs), page(url) reads a
 * public page as `{ok, text, contentType, error}`, checkRead(path) says `{ok, path, error}` for a place the owner named,
 * sensitivePath(path), looksPrivate(text), halted(), now(), guide the folder of FRIDAY's own guide.
 */
function createCollections(deps) {
  const now = deps.now || (() => Date.now());
  const dir = () => {
    const root = deps.root();
    if (!root) throw new Error("No FRIDAY folder is selected yet.");
    return path.join(root, "library");
  };
  const file = () => path.join(dir(), "collections.json");
  const wordsDir = () => path.join(dir(), "collections");
  const wordsFile = (key) => path.join(wordsDir(), `${key}.json`);

  /** The words of one source, kept in memory while they are used; the file on disk is the copy that lasts. */
  const held = new Map();
  const looked = new Map();
  /** One read of one source at a time, whoever asks. */
  const reading = new Map();
  let heldRoot = "";

  const empty = () => ({ version: 1, items: [], removed: [], hidden: [] });
  function readStore() {
    const root = deps.root() || "";
    if (root !== heldRoot) {
      heldRoot = root;
      held.clear();
      looked.clear();
    }
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    } catch {
      try {
        raw = JSON.parse(fs.readFileSync(`${file()}.bak`, "utf8"));
      } catch {
        raw = null;
      }
    }
    const list = (value) => (Array.isArray(value) ? value : []);
    return {
      ...empty(),
      items: list(raw?.items).map(tidy).filter(Boolean),
      removed: list(raw?.removed).map(tidy).filter(Boolean),
      hidden: list(raw?.hidden).map(String),
    };
  }
  function writeStore(store) {
    fs.mkdirSync(dir(), { recursive: true });
    writeJsonSafe(file(), { ...store, updatedAt: now() });
  }

  const keyOf = (kind, ref) => sha(`${kind}:${kind === "web" ? ref : ref.replace(/\\/g, "/")}`);

  /** One source as it is kept, whatever an import or an older file held. */
  function tidySource(raw) {
    const kind = String(raw?.kind || "");
    const ref = line(raw?.ref, 2000);
    if (!KINDS.includes(kind) || !ref) return null;
    if (kind === "web" && !webAddress(ref)) return null;
    if (kind === "library" && !/^[\w.-]{1,120}$/.test(ref)) return null;
    const read = raw.read && typeof raw.read === "object" ? raw.read : null;
    return {
      id: keyOf(kind, ref),
      kind,
      ref,
      title: line(raw.title, 160) || titleOf(kind, ref),
      private: raw.private === true,
      addedAt: Number(raw.addedAt) || now(),
      ...(read
        ? {
            read: {
              at: Number(read.at) || 0,
              files: Number(read.files) || 0,
              words: Number(read.words) || 0,
              ...(read.private === true ? { private: true } : {}),
              ...(read.left ? { left: Number(read.left) || 0 } : {}),
              ...(read.error ? { error: line(read.error, 300) } : {}),
              ...(read.note ? { note: line(read.note, 300) } : {}),
            },
          }
        : {}),
    };
  }
  function tidy(raw) {
    const id = String(raw?.id || "");
    const name = line(raw?.name, 80);
    if (!/^[\w.-]{1,120}$/.test(id) || !name) return null;
    const sources = [];
    for (const source of (Array.isArray(raw.sources) ? raw.sources : []).map(tidySource))
      if (source && !sources.some((row) => row.id === source.id)) sources.push(source);
    return {
      id,
      name,
      about: line(raw.about, 400),
      private: raw.private === true,
      sources,
      given: givenList(raw.given),
      ...(starterOf(raw.starter) ? { starter: raw.starter } : {}),
      createdAt: Number(raw.createdAt) || now(),
      updatedAt: Number(raw.updatedAt) || now(),
      asked: Number(raw.asked) || 0,
      ...(raw.askedAt ? { askedAt: Number(raw.askedAt) || 0 } : {}),
      ...(raw.removedAt ? { removedAt: Number(raw.removedAt) || 0 } : {}),
    };
  }
  function givenList(raw) {
    const out = [];
    for (const row of Array.isArray(raw) ? raw : []) {
      const kind = String(row?.kind || "");
      const id = kind === "chat" ? "" : line(row?.id, 160);
      if (!GIVEN_KINDS.includes(kind) || (kind !== "chat" && !id)) continue;
      if (out.some((other) => other.kind === kind && other.id === id)) continue;
      out.push({ kind, id, ...(id ? { name: line(row.name, 120) || id } : {}) });
    }
    return out;
  }
  function webAddress(ref) {
    try {
      const url = new URL(ref);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
    } catch {
      return "";
    }
  }
  function titleOf(kind, ref) {
    if (kind === "web") {
      const url = new URL(ref);
      return line(
        `${url.hostname.replace(/^www\./, "")}${url.pathname === "/" ? "" : url.pathname}`,
        160,
      );
    }
    if (kind === "library") return line(libraryItem(ref)?.name || ref, 160);
    return line(
      ref
        .split(/[\\/]+/)
        .filter(Boolean)
        .pop() || ref,
      160,
    );
  }
  const libraryItem = (id) => (deps.library.list().items || []).find((row) => row.id === id);

  /** FRIDAY's own guide: a collection that ships with the app and is read from it. */
  function guide(store) {
    if (!deps.guide || store.hidden.includes(GUIDE_ID)) return [];
    const kept = store.items.find((row) => row.id === GUIDE_ID);
    return [
      {
        id: GUIDE_ID,
        name: "FRIDAY guide",
        about:
          "How to use FRIDAY: files, collections, privacy, backup, chat and voice. Comes with the app.",
        private: false,
        given: kept?.given ?? [],
        createdAt: 0,
        updatedAt: kept?.updatedAt ?? 0,
        asked: kept?.asked ?? 0,
        ...(kept?.askedAt ? { askedAt: kept.askedAt } : {}),
        builtIn: true,
        sources: [
          {
            id: keyOf("folder", deps.guide),
            kind: "folder",
            ref: deps.guide,
            title: "FRIDAY guide",
            private: false,
            addedAt: 0,
            ...(kept?.sources?.[0]?.read ? { read: kept.sources[0].read } : {}),
          },
        ],
      },
    ];
  }
  const all = (store = readStore()) => [
    ...store.items.filter((row) => row.id !== GUIDE_ID),
    ...guide(store),
  ];

  /* ------------------------------------------------------------------ read */

  async function folderFiles(folder) {
    const found = [];
    let left = 0;
    const walk = async (at, depth) => {
      let entries;
      try {
        entries = await fs.promises.readdir(at, { withFileTypes: true });
      } catch (error) {
        if (at === folder) throw error;
        left += 1;
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        const full = path.join(at, entry.name);
        // A link is not followed: it can lead out of the folder the owner chose.
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (depth < 12 && !SKIP_FOLDERS.test(entry.name) && !deps.sensitivePath(full))
            await walk(full, depth + 1);
        } else if (entry.isFile() && READABLE.test(entry.name) && !entry.name.startsWith("~$")) {
          if (deps.sensitivePath(full)) continue;
          if (found.length >= MAX.folderFiles) left += 1;
          else found.push(full);
        }
      }
    };
    await walk(folder, 0);
    return { found, left };
  }
  const stampOf = (stat) => `${stat.size}:${Math.round(stat.mtimeMs)}`;

  /** What a source holds on disk now, as one short text that changes when a file does. */
  async function stampNow(source) {
    if (source.kind === "library") {
      const item = libraryItem(source.ref);
      return item ? `${item.hash}:${item.version}:${item.totalChars ?? 0}` : "gone";
    }
    if (source.kind === "web") return "web";
    try {
      const stat = await fs.promises.stat(source.ref);
      if (source.kind === "file") return stat.isFile() ? stampOf(stat) : "gone";
      if (!stat.isDirectory()) return "gone";
      const { found, left } = await folderFiles(source.ref);
      const parts = [];
      for (const full of found) {
        const one = await fs.promises.stat(full).catch(() => null);
        parts.push(`${full}:${one ? stampOf(one) : "gone"}`);
      }
      return `${found.length}:${left}:${sha(parts.join("\n"))}`;
    } catch {
      return "gone";
    }
  }

  function wordsOf(source) {
    const kept = held.get(source.id);
    if (kept) return kept;
    try {
      const raw = JSON.parse(fs.readFileSync(wordsFile(source.id), "utf8"));
      if (raw?.version !== 1 || !Array.isArray(raw.docs)) return null;
      const words = { stamp: String(raw.stamp || ""), at: Number(raw.at) || 0, docs: raw.docs };
      hold(source.id, words);
      return words;
    } catch {
      return null;
    }
  }
  function hold(id, words) {
    held.delete(id);
    held.set(id, words);
    while (held.size > 60) held.delete(held.keys().next().value);
  }

  async function readDocument(full, before) {
    const stat = await fs.promises.stat(full);
    const stamp = stampOf(stat);
    const same = before?.docs.find((doc) => doc.where === full && doc.stamp === stamp);
    if (same) return same;
    const doc = { name: path.basename(full), where: full, stamp };
    if (stat.size > MAX.fileBytes)
      return { ...doc, text: "", error: `larger than ${MAX.fileBytes / 1024 / 1024} MB` };
    const answer = await deps.extract({
      filename: path.basename(full),
      bytes: await fs.promises.readFile(full),
    });
    const text = String(answer?.text || "").slice(0, MAX.textPerDoc);
    return {
      ...doc,
      text,
      ...(text.trim() ? {} : { error: line(answer?.error || "no words in it", 200) }),
      ...(text && (await privateText(text)) ? { private: true } : {}),
    };
  }
  /** Screened a slice at a time, so a long book does not hold up the window. */
  async function privateText(text) {
    for (let at = 0; at < text.length; at += SCREEN - 200) {
      if (deps.looksPrivate(text.slice(at, at + SCREEN))) return true;
      await new Promise((resolve) => setImmediate(resolve));
    }
    return false;
  }

  /** Reads one source again and says what it found. Never throws: the reason is part of the answer. */
  async function readSource(source, { stamp } = {}) {
    const before = wordsOf(source);
    const at = now();
    const kept = (error) => ({
      ...(source.read || { files: 0, words: 0 }),
      at: source.read?.at || 0,
      error,
    });
    let docs = [];
    let left = 0;
    let note = "";
    try {
      if (source.kind === "library") {
        const item = deps.library.get(source.ref);
        if (!item.ok) return kept("It is no longer in the Library.");
        const text = String(item.text || "").slice(0, MAX.textPerDoc);
        docs = [
          {
            name: item.item.name,
            where: `library:${source.ref}`,
            text,
            ...(text.trim() ? {} : { error: line(item.item.extractNote || "no words in it", 200) }),
            ...((await privateText(`${item.item.name}\n${text}`)) ? { private: true } : {}),
          },
        ];
      } else if (source.kind === "web") {
        if (deps.halted?.()) return kept("Stop everything is on, so no page is read.");
        const page = await deps.page(source.ref);
        if (!page?.ok)
          return kept(
            line(page?.error || "The page did not answer.", 300).replace(
              /which (?:toolkits do not reach|a toolkit never calls)/,
              "which FRIDAY does not read",
            ),
          );
        const html = String(page.text || "");
        const isHtml =
          /html/i.test(String(page.contentType || "")) || /^\s*<(?:!doctype|html)/i.test(html);
        const answer = isHtml
          ? await deps.extract({ filename: "page.html", bytes: Buffer.from(html) })
          : { text: html };
        const text = String(answer?.text || "")
          .trim()
          .slice(0, MAX.textPerDoc);
        if (text.length < 40)
          return kept("The page has no words FRIDAY can read without opening it in a browser.");
        const title = isHtml
          ? line(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "", 160)
          : "";
        docs = [
          {
            name: title || titleOf("web", source.ref),
            where: source.ref,
            text,
            ...((await privateText(text)) ? { private: true } : {}),
          },
        ];
      } else {
        const checked = await deps.checkRead(source.ref);
        if (!checked.ok) return kept(checked.error);
        if (source.kind === "file") docs = [await readDocument(source.ref, before)];
        else {
          const files = await folderFiles(source.ref);
          left = files.left;
          let size = 0;
          for (const full of files.found) {
            if (deps.halted?.()) return kept("Stop everything is on, so reading was stopped.");
            const doc = await readDocument(full, before).catch((error) => ({
              name: path.basename(full),
              where: full,
              text: "",
              error: line(error?.message || error, 200),
            }));
            size += doc.text.length;
            if (size > MAX.textPerSource) {
              left += 1;
              continue;
            }
            docs.push(doc);
          }
          if (!docs.length) note = "No file in this folder that FRIDAY can read.";
          if (left)
            note = `${left} more ${left === 1 ? "file was" : "files were"} left out: the folder is too big.`;
        }
      }
    } catch (error) {
      const missing = error?.code === "ENOENT";
      return kept(
        missing
          ? "It is not there any more. It was moved, renamed or deleted."
          : line(error?.message || error, 300),
      );
    }
    const words = { stamp: stamp ?? (await stampNow(source)), at, docs };
    hold(source.id, words);
    fs.mkdirSync(wordsDir(), { recursive: true });
    writeJsonSafe(wordsFile(source.id), { version: 1, ref: source.ref, ...words });
    const empties = docs.filter((doc) => !doc.text.trim());
    const only = docs.length === 1 ? empties[0] : null;
    return {
      at,
      files: docs.length - empties.length,
      words: docs.reduce((sum, doc) => sum + (doc.text.match(/\S+/g)?.length || 0), 0),
      ...(docs.some((doc) => doc.private) ? { private: true } : {}),
      ...(left ? { left } : {}),
      ...(only ? { error: `No words could be read: ${only.error}.` } : {}),
      ...(!only && (note || empties.length)
        ? {
            note:
              note ||
              `${empties.length} of ${docs.length} files had no words: ${empties
                .slice(0, 3)
                .map((doc) => doc.name)
                .join(", ")}.`,
          }
        : {}),
    };
  }

  /** The source with its words up to date; `force` reads it whatever the disk says. */
  function fresh(source, { force = false } = {}) {
    const busy = reading.get(source.id);
    if (busy) return busy;
    const work = (async () => {
      const words = wordsOf(source);
      if (!force && words && now() - (looked.get(source.id) || 0) < LOOK_MS) return null;
      looked.set(source.id, now());
      if (source.kind === "web")
        return force || !words ? readSource(source, { stamp: "web" }) : null;
      const stamp = await stampNow(source);
      if (!force && words && words.stamp === stamp) return null;
      return readSource(source, stamp === "gone" ? {} : { stamp });
    })().finally(() => reading.delete(source.id));
    reading.set(source.id, work);
    return work;
  }

  /** Brings sources up to date and writes down what was found. Answers how many were read again. */
  async function bringUp(sources, options) {
    const results = new Map();
    for (const source of sources) {
      const read = await fresh(source, options);
      if (read) results.set(source.id, read);
    }
    if (results.size) {
      const store = readStore();
      if (deps.guide && results.has(keyOf("folder", deps.guide))) keepGuide(store);
      for (const row of store.items)
        for (const source of row.sources) {
          const read = results.get(source.id);
          if (!read) continue;
          source.read = read;
          const title = source.kind === "web" ? held.get(source.id)?.docs[0]?.name : "";
          if (title && source.title === titleOf("web", source.ref)) source.title = line(title, 160);
        }
      writeStore(store);
    }
    return results;
  }
  /** What the owner's own copy of the shipped guide remembers: whom it is given to and when it was read. */
  function keepGuide(store) {
    let row = store.items.find((item) => item.id === GUIDE_ID);
    if (!row) {
      const [shipped] = guide(store);
      if (!shipped) return null;
      const { builtIn: _builtIn, ...plain } = shipped;
      row = { ...plain, sources: plain.sources.map((source) => ({ ...source })) };
      store.items.push(row);
    }
    // The app may stand in another folder after an update.
    if (row.sources[0]?.ref !== deps.guide) row.sources = guide({ ...store, items: [] })[0].sources;
    return row;
  }

  /* ------------------------------------------------------------------ show */

  const isPrivate = (collection, source, doc) =>
    collection.private || source.private || doc?.private === true || source.read?.private === true;

  function shown(collection) {
    const sources = collection.sources.map((source) => {
      const state = !source.read
        ? "new"
        : source.read.error
          ? "problem"
          : source.read.note
            ? "note"
            : "ok";
      return { ...source, state, keepsLocal: isPrivate(collection, source) };
    });
    return {
      ...collection,
      sources,
      files: sources.reduce((sum, source) => sum + (source.read?.files || 0), 0),
      words: sources.reduce((sum, source) => sum + (source.read?.words || 0), 0),
      problems: sources.filter((source) => source.state === "problem").length,
      unread: sources.filter((source) => source.state === "new").length,
      keepsLocal: collection.private || sources.some((source) => source.keepsLocal),
      questions:
        starterOf(collection.starter)?.questions ?? (collection.builtIn ? GUIDE_QUESTIONS : []),
    };
  }

  function list() {
    const store = readStore();
    // The guide that comes with the app is read behind the first look, so it is ready when it is asked.
    const [shipped] = guide(store);
    if (shipped && !shipped.sources[0].read)
      void bringUp(shipped.sources, {}).catch(() => undefined);
    return {
      ok: true,
      items: all(store)
        .map(shown)
        .sort(
          (a, b) =>
            Number(Boolean(a.builtIn)) - Number(Boolean(b.builtIn)) || b.updatedAt - a.updatedAt,
        ),
      removed: store.removed.map((row) => ({
        id: row.id,
        name: row.name,
        removedAt: row.removedAt || 0,
      })),
      starters: STARTERS.map(({ find: _find, ...starter }) => ({
        ...starter,
        used: store.items.some((row) => row.starter === starter.id),
      })),
      guideHidden: store.hidden.includes(GUIDE_ID),
      reading: [...reading.keys()],
      dir: dir(),
    };
  }

  /* ---------------------------------------------------------------- change */

  const newId = (name, store) => {
    const base =
      line(name, 60)
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || `set-${sha(name).slice(0, 8)}`;
    let id = base;
    for (
      let n = 2;
      [...store.items, ...store.removed].some((row) => row.id === id) || id === GUIDE_ID;
      n += 1
    )
      id = `${base}-${n}`;
    return id;
  };
  const taken = (store, name, except) =>
    all(store).find((row) => row.id !== except && lower(row.name) === lower(name));

  /** One place the owner named, checked and in the shape it is kept, or why it cannot be a source. */
  async function sourceFrom(raw) {
    const given = typeof raw === "string" ? { ref: raw } : raw || {};
    let ref = String(given.ref || "")
      .trim()
      .replace(/^["'“”]+|["'“”]+$/g, "");
    let kind = KINDS.includes(given.kind) ? given.kind : "";
    if (!ref) return fail("Give a file, a folder or a web address.");
    if (!kind)
      kind = /^https?:\/\//i.test(ref) ? "web" : /^lib-[\w.-]+$/.test(ref) ? "library" : "";
    if (kind === "web") {
      ref = webAddress(ref);
      if (!ref)
        return fail(
          "That is not a web address FRIDAY can read (http or https, without a password in it).",
        );
    } else if (kind === "library") {
      if (!libraryItem(ref)) return fail("That file is not in the Library.");
    } else {
      const checked = await deps.checkRead(ref);
      if (!checked.ok) return checked;
      ref = checked.path;
      const root = deps.root();
      const real = fs.existsSync(ref) ? fs.realpathSync(ref) : ref;
      const inOwn = OWN_STORES.some((name) => within(real, path.join(realOf(root), name)));
      if (inOwn || same(real, realOf(root)))
        return fail("That is FRIDAY's own folder. Choose your own files.");
      if (within(real, path.join(realOf(root), "library")))
        return fail("That is the Library's own folder. Add the file from the Library instead.");
      let stat;
      try {
        stat = await fs.promises.stat(ref);
      } catch {
        return fail(`Nothing is there: ${ref}`);
      }
      kind = stat.isDirectory() ? "folder" : "file";
      if (kind === "file" && !READABLE.test(ref))
        return fail(`FRIDAY cannot read words from ${path.basename(ref)}.`);
    }
    const source = tidySource({ ...given, kind, ref, addedAt: now(), read: undefined });
    return source ? { ok: true, source } : fail("That cannot be a source.");
  }
  const realOf = (place) => {
    try {
      return fs.realpathSync(place);
    } catch {
      return path.resolve(String(place || "."));
    }
  };
  const fold = (value) => {
    const full = path.resolve(value);
    return process.platform === "win32" ? full.toLowerCase() : full;
  };
  const same = (a, b) => fold(a) === fold(b);
  const within = (child, parent) =>
    same(child, parent) || fold(child).startsWith(`${fold(parent)}${path.sep}`);

  async function addTo(collection, rawSources, { private: mark = false } = {}) {
    const added = [];
    const refused = [];
    for (const raw of Array.isArray(rawSources) ? rawSources : []) {
      const made = await sourceFrom(raw);
      const what = line(typeof raw === "string" ? raw : raw?.ref, 200);
      if (!made.ok) refused.push({ what, error: made.error });
      else if (collection.sources.some((row) => row.id === made.source.id))
        refused.push({ what, error: "It is already in this collection." });
      else if (collection.sources.length >= MAX.sources)
        refused.push({ what, error: `A collection holds at most ${MAX.sources} sources.` });
      else {
        if (mark) made.source.private = true;
        collection.sources.push(made.source);
        added.push(made.source);
      }
    }
    return { added, refused };
  }

  const answer = (id, more = {}) => {
    const row = all().find((item) => item.id === id);
    return { ok: true, ...(row ? { item: shown(row) } : {}), ...more };
  };

  const OPS = {
    async create(input, store) {
      const starter = starterOf(input.starter);
      const name = line(input.name || starter?.name, 80);
      if (!name) return fail("Give the collection a name.");
      if (taken(store, name)) return fail(`There is already a collection called "${name}".`);
      if (store.items.length >= MAX.collections)
        return fail(`At most ${MAX.collections} collections.`);
      const row = {
        id: newId(name, store),
        name,
        about: line(input.about ?? starter?.about, 400),
        private: input.private === undefined ? starter?.private === true : input.private === true,
        sources: [],
        given: givenList(input.given),
        ...(starter ? { starter: starter.id } : {}),
        createdAt: now(),
        updatedAt: now(),
        asked: 0,
      };
      const out = await addTo(row, input.sources);
      return { row, after: () => store.items.push(row), ...out };
    },
    async update(input, store, row) {
      if (row.id === GUIDE_ID)
        return fail("FRIDAY's guide comes with the app and cannot be changed.");
      if (input.name !== undefined) {
        const name = line(input.name, 80);
        if (!name) return fail("Give the collection a name.");
        if (taken(store, name, row.id))
          return fail(`There is already a collection called "${name}".`);
        row.name = name;
      }
      if (input.about !== undefined) row.about = line(input.about, 400);
      if (input.private !== undefined) row.private = input.private === true;
      return { row };
    },
    async add(input, _store, row) {
      if (row.id === GUIDE_ID)
        return fail("FRIDAY's guide comes with the app and cannot be changed.");
      const out = await addTo(row, input.sources, { private: input.private === true });
      if (!out.added.length) return fail(out.refused[0]?.error || "Nothing to add was given.");
      return { row, ...out };
    },
    async drop(input, _store, row) {
      if (row.id === GUIDE_ID)
        return fail("FRIDAY's guide comes with the app and cannot be changed.");
      const ids = new Set((input.sources || []).map(String));
      const dropped = row.sources.filter((source) => ids.has(source.id));
      if (!dropped.length) return fail("That is not in this collection.");
      row.sources = row.sources.filter((source) => !ids.has(source.id));
      return { row, dropped };
    },
    async mark(input, _store, row) {
      if (row.id === GUIDE_ID)
        return fail("FRIDAY's guide comes with the app and cannot be changed.");
      const source = row.sources.find((item) => item.id === String(input.source || ""));
      if (!source) return fail("That is not in this collection.");
      source.private = input.private === true;
      return { row };
    },
    async give(input, _store, row) {
      const [to] = givenList([input.to]);
      if (!to) return fail("Say who gets it: chat, an agent, a skill, a workflow or a project.");
      row.given = givenList([...row.given, to]);
      return { row, to };
    },
    async take(input, _store, row) {
      const [to] = givenList([input.to]);
      const left = row.given.filter((item) => !(item.kind === to?.kind && item.id === to?.id));
      if (left.length === row.given.length) return fail("It is not given there.");
      row.given = left;
      return { row, to };
    },
    async remove(_input, store, row) {
      if (row.id === GUIDE_ID) {
        store.hidden = [...new Set([...store.hidden, GUIDE_ID])];
        store.items = store.items.filter((item) => item.id !== GUIDE_ID);
        return { row, gone: true };
      }
      store.items = store.items.filter((item) => item.id !== row.id);
      store.removed = [{ ...row, removedAt: now() }, ...store.removed].slice(0, MAX.removed);
      return { row, gone: true };
    },
    async forget(input, store) {
      const before = store.removed.length;
      store.removed = store.removed.filter((item) => input.id && item.id !== String(input.id));
      if (store.removed.length === before) return fail("Its copy is gone already.");
      return { row: { id: String(input.id || "") } };
    },
    async restore(input, store) {
      const id = String(input.id || "");
      if (id === GUIDE_ID) {
        store.hidden = store.hidden.filter((item) => item !== GUIDE_ID);
        return { row: { id: GUIDE_ID } };
      }
      const row = store.removed.find((item) => item.id === id);
      if (!row) return fail("Its copy is gone.");
      if (taken(store, row.name))
        return fail(`There is a new collection called "${row.name}" now. Rename it first.`);
      store.removed = store.removed.filter((item) => item.id !== id);
      delete row.removedAt;
      store.items.push(row);
      return { row };
    },
  };

  /** Changes are written one after the other, so two at once never lose one. */
  let line_ = Promise.resolve();
  function change(op, input = {}) {
    const work = line_.then(async () => {
      if (!Object.hasOwn(OPS, op)) return fail("Unknown change.");
      const store = readStore();
      const id = String(input.id || "");
      let row = null;
      if (!["create", "restore", "forget"].includes(op)) {
        row =
          id === GUIDE_ID && !store.hidden.includes(GUIDE_ID)
            ? keepGuide(store)
            : store.items.find((item) => item.id === id);
        if (!row) return fail("That collection is not there any more.");
      }
      const out = await OPS[op](input, store, row);
      if (out.ok === false) return out;
      out.after?.();
      if (out.row.updatedAt !== undefined) out.row.updatedAt = now();
      writeStore(store);
      sweep(store);
      const { row: changed, gone: _gone, after: _after, ...more } = out;
      return answer(changed.id, more);
    });
    line_ = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  /** The words of a source no collection holds any more are deleted (a removed one keeps them until it is gone). */
  function sweep(store) {
    const used = new Set(
      [...store.items, ...store.removed, ...guide(store)].flatMap((row) =>
        row.sources.map((source) => source.id),
      ),
    );
    let names = [];
    try {
      names = fs.readdirSync(wordsDir());
    } catch {
      return;
    }
    for (const name of names) {
      const id = name.replace(/\.json(?:\.bak)?$/, "");
      if (used.has(id) || !/^[0-9a-f]{24}\.json(?:\.bak)?$/.test(name)) continue;
      held.delete(id);
      try {
        rmWithRetry(path.join(wordsDir(), name));
      } catch {
        /* the next change tries again */
      }
    }
  }

  async function refresh({ id = "", sources = [], changedOnly = false } = {}) {
    const rows = all().filter((row) => !id || row.id === id);
    if (id && !rows.length) return fail("That collection is not there any more.");
    const wanted = new Set(sources.map(String));
    const picked = new Map();
    for (const row of rows)
      for (const source of row.sources)
        if (!wanted.size || wanted.has(source.id)) picked.set(source.id, source);
    const results = await bringUp([...picked.values()], { force: !changedOnly });
    const failed = [...results].filter(([, read]) => read.error);
    return {
      ok: true,
      read: results.size - failed.length,
      failed: failed.map(([key, read]) => ({ title: picked.get(key).title, error: read.error })),
      ...(id ? { item: list().items.find((row) => row.id === id) } : {}),
    };
  }

  /* ------------------------------------------------------------------- ask */

  /** The passages of one source, kept with its words so a second question does not cut them again. */
  function passagesIn(source) {
    const words = wordsOf(source);
    if (!words) return [];
    if (words.passages) return words.passages;
    words.passages = words.docs.flatMap((doc) => {
      const parts = passagesOf(doc.text);
      return parts.map((text, part) => {
        const own = allWords(text);
        const count = new Map();
        for (const word of own) count.set(word, (count.get(word) || 0) + 1);
        return {
          doc,
          text,
          part: part + 1,
          of: parts.length,
          words: own,
          count,
          name: new Set(allWords(doc.name)),
        };
      });
    });
    // The words stay out of the file on disk: they are cut again when it is read.
    Object.defineProperty(words, "passages", { enumerable: false });
    return words.passages;
  }

  /**
   * The passages that answer a question, from the collections named by id. `overview` gives the opening of each document
   * when no word fits ("what is in it"). What the disk changed is read first; an old web page is read again behind the
   * answer. `given` names whom the collections were given to instead (the chat, an agent). `private: false` leaves private passages out and says how many were held back.
   */
  async function search(
    question,
    {
      ids: named = [],
      given = [],
      limit = 6,
      also = [],
      overview = false,
      private: allowed = true,
    } = {},
  ) {
    const ids = [...named, ...givenTo(given)];
    const rows = all().filter((row) => ids.includes(row.id));
    if (!rows.length) return { ok: true, passages: [], heldBack: 0, problems: [] };
    const sources = [
      ...new Map(rows.flatMap((row) => row.sources).map((source) => [source.id, source])).values(),
    ];
    await bringUp(sources, {});
    for (const source of sources)
      if (
        source.kind === "web" &&
        now() - (wordsOf(source)?.at || 0) > WEB_OLD_MS &&
        !deps.halted?.()
      )
        void bringUp([source], { force: true }).catch(() => undefined);
    const store = readStore();
    const current = all(store).filter((row) => ids.includes(row.id));
    const pool = [];
    let heldBack = 0;
    for (const row of current)
      for (const source of row.sources)
        for (const passage of passagesIn(source)) {
          const keep = isPrivate(row, { ...source, read: undefined }, passage.doc);
          pool.push({ ...passage, order: pool.length, collection: row, source, private: keep });
        }
    let best = rank(question, pool, { limit: allowed ? limit : limit * 3, also });
    if (!best.length && overview)
      best = pool
        .filter((row) => row.part === 1)
        .slice(0, limit)
        .map((row) => ({ row, score: 0, hits: 0, asked: 0 }));
    if (!allowed) {
      heldBack = best.filter((hit) => hit.row.private).length;
      best = best.filter((hit) => !hit.row.private).slice(0, limit);
    }
    const used = new Set(best.map((hit) => hit.row.collection.id));
    if (used.size) {
      for (const id of used) {
        const row = id === GUIDE_ID ? keepGuide(store) : store.items.find((item) => item.id === id);
        if (row) {
          row.asked = (row.asked || 0) + 1;
          row.askedAt = now();
        }
      }
      writeStore(store);
    }
    return {
      ok: true,
      passages: best.map(({ row, score, hits, asked }) => ({
        collection: { id: row.collection.id, name: row.collection.name },
        source: row.source.id,
        kind: row.source.kind,
        title: line(row.doc.name, 160),
        where: row.doc.where,
        part: row.part,
        of: row.of,
        text: row.text,
        score: Number(score.toFixed(4)),
        hits,
        asked,
        private: row.private,
        readAt: wordsOf(row.source)?.at || 0,
      })),
      heldBack,
      problems: current.flatMap((row) =>
        row.sources
          .filter((source) => source.read?.error)
          .map((source) => ({ title: source.title, error: source.read.error })),
      ),
    };
  }

  /** The ids of the collections given to any of these: `[{kind:"chat"},{kind:"agent",id}]`. */
  const givenTo = (targets) =>
    all()
      .filter((row) =>
        row.given.some((item) =>
          targets.some((to) => to.kind === item.kind && (to.kind === "chat" || to.id === item.id)),
        ),
      )
      .map((row) => row.id);

  /* ------------------------------------------------------- find, move, undo */

  /** Files in the owner's own folders whose names fit a starter or some words. Only names are looked at. */
  async function suggest({ id = "", starter = "", words = "" } = {}) {
    const row = all().find((item) => item.id === id);
    const plan = starterOf(starter || row?.starter);
    const terms = askWords(
      `${words} ${plan?.find ?? ""} ${words || plan ? "" : (row?.name ?? "")}`,
    );
    if (!terms.length) return fail("Say what to look for.");
    const have = new Set((row?.sources || []).map((source) => source.id));
    const inside = (row?.sources || [])
      .filter((source) => source.kind === "folder")
      .map((source) => source.ref);
    const found = [];
    for (const root of await deps.ownFolders()) {
      const { found: files } = await folderFiles(root).catch(() => ({ found: [] }));
      for (const full of files) {
        const name = new Set(allWords(path.basename(full).replace(/[_\-.]+/g, " ")));
        const hits = terms.filter((term) => name.has(term));
        if (
          !hits.length ||
          have.has(keyOf("file", full)) ||
          inside.some((dir_) => within(full, dir_))
        )
          continue;
        found.push({
          path: full,
          name: path.basename(full),
          folder: path.dirname(full),
          why: hits,
        });
      }
    }
    for (const item of deps.library.list().items || []) {
      const name = new Set(allWords(item.name.replace(/[_\-.]+/g, " ")));
      const hits = terms.filter((term) => name.has(term));
      if (hits.length && !have.has(keyOf("library", item.id)))
        found.push({ library: item.id, name: item.name, folder: "Library", why: hits });
    }
    found.sort((a, b) => b.why.length - a.why.length || (a.name < b.name ? -1 : 1));
    return { ok: true, found: found.slice(0, 60), total: found.length, words: terms };
  }

  /** Opens a file, folder or page that stands in a collection; nothing else can be opened through here. */
  async function open(ref, shell) {
    const where = String(ref || "");
    const source = all()
      .flatMap((row) => row.sources)
      .find(
        (item) =>
          item.ref === where ||
          (item.kind === "folder" && wordsOf(item)?.docs.some((doc) => doc.where === where)),
      );
    if (!source) return fail("That is not in a collection.");
    if (source.kind === "web") {
      await shell.openExternal(webAddress(source.ref));
      return { ok: true };
    }
    if (source.kind === "library")
      return deps.library.reveal(source.ref)
        ? { ok: true }
        : fail("The Library could not open it.");
    const checked = await deps.checkRead(where);
    if (!checked.ok) return checked;
    if (!fs.existsSync(where)) return fail("It is not there any more.");
    // A file is shown in its folder, never started.
    if (source.kind === "folder" && where === source.ref) {
      const problem = await shell.openPath(where);
      return problem ? fail(problem) : { ok: true };
    }
    shell.showItemInFolder(where);
    return { ok: true };
  }

  /** The sets without the words that were read, as one file to keep or carry over. */
  function exportAll({ ids = [] } = {}) {
    const items = readStore().items.filter(
      (row) => row.id !== GUIDE_ID && (!ids.length || ids.includes(row.id)),
    );
    return {
      ok: true,
      data: {
        kind: "friday-collections",
        version: 1,
        savedAt: now(),
        items: items.map((row) => ({
          ...row,
          sources: row.sources.map(({ read: _read, ...source }) => source),
        })),
      },
    };
  }
  /**
   * Brings saved sets back. One with a taken name is left as it is; the words are read again when they are needed.
   * `given: false` for a file that is no backup of his own: nobody gets such a set before the owner gives it.
   */
  async function importAll(data, { given: keepGiven = true } = {}) {
    if (data?.kind !== "friday-collections" || !Array.isArray(data.items))
      return fail("That is not a file of saved collections.");
    const work = line_.then(async () => {
      const store = readStore();
      const added = [];
      const kept = [];
      const lost = [];
      for (const row of data.items.slice(0, MAX.collections).map(tidy).filter(Boolean)) {
        if (taken(store, row.name)) {
          kept.push(row.name);
          continue;
        }
        // A saved file is not the owner's word for a place: every one is checked as if he named it now.
        const sources = [];
        for (const source of row.sources) {
          const made = await sourceFrom({ ...source, read: undefined });
          if (made.ok) sources.push(made.source);
          else if (/^Nothing is there|not in the Library/.test(made.error))
            sources.push({
              ...source,
              read: { at: 0, files: 0, words: 0, error: line(made.error, 300) },
            });
          else lost.push(`${source.title}: ${made.error}`);
        }
        store.items.push({
          ...row,
          sources,
          given: keepGiven ? row.given : [],
          id: newId(row.name, store),
          updatedAt: now(),
        });
        added.push(row.name);
      }
      if (added.length) writeStore(store);
      return { ok: true, added, kept, lost };
    });
    line_ = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  return { list, change, refresh, search, givenTo, suggest, open, exportAll, importAll };
}

const GUIDE_QUESTIONS = [
  "How do I keep a file on this PC only?",
  "How do I give a collection to an agent?",
  "Backup kaise lete hain?",
];

/* --------------------------------------------------------------- the one FRIDAY uses */

/** Built with the desktop's own services; the toolkit and main.cjs share it. */
function createDesktopCollections({ root, halted = () => false } = {}) {
  const runtime = require("./toolkit-runtime.cjs");
  const paths = require("./friday-paths.cjs");
  const os = require("node:os");
  const home = os.homedir();
  const rootOf = root || (() => paths.root());
  return createCollections({
    root: rootOf,
    halted,
    library: require("./library.cjs"),
    extract: (payload) => require("./document-extract.cjs").extractAsync(payload),
    page: async (url) => {
      const answer = await runtime.fetchText(url, { timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024 });
      return {
        ...answer,
        contentType: answer.contentType || answer.headers?.["content-type"] || "",
      };
    },
    // The owner names the place himself, so the place is granted; the rest of the rules stay (no credential file, no
    // whole drive, no home folder, no link that leads elsewhere).
    checkRead: (place) => {
      // "My data folder" is one of his own folders, else one in the FRIDAY folder.
      const own = path.isAbsolute(place) ? place : path.join(home, place);
      const here = path.join(rootOf() || home, place);
      const full =
        !path.isAbsolute(place) && !fs.existsSync(own) && fs.existsSync(here) ? here : own;
      return runtime.resolveRead(
        { folders: { workspace: rootOf(), read: [full], write: [], readOnly: [] } },
        full,
      );
    },
    sensitivePath: (full) => runtime.isSensitivePath(full),
    looksPrivate: (text) => require("./privacy-firewall.cjs").classify(text).level === "sensitive",
    ownFolders: async () =>
      ["Documents", "Downloads", "Desktop"]
        .map((name) => path.join(home, name))
        .filter((dir) => fs.existsSync(dir)),
    guide: path.join(__dirname, "collections-guide"),
  });
}

/** What main.cjs knows of this process; a toolkit may ask for the collections before main does. */
const given = { root: null, halted: null, fallback: null };
let shared = null;
/** The one instance of this process. */
function collections(options = {}) {
  Object.assign(given, options);
  shared ??= createDesktopCollections({
    root: () =>
      given.root ? given.root() : require("./friday-paths.cjs").root() || given.fallback,
    halted: () => given.halted?.() === true,
  });
  return shared;
}

module.exports = {
  createCollections,
  createDesktopCollections,
  collections,
  passagesOf,
  rank,
  GUIDE_ID,
  GIVEN_KINDS,
};

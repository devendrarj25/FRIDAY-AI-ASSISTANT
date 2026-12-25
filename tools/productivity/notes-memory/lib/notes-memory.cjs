// FRIDAY · tools/productivity/notes-memory · lib/notes-memory
//
// FRIDAY's own memory, through the kernel (no second store):
// - recall and note_list search the kernel's memory index (`memory.search`) and the owner's memory store
//   (`memstore.search`, the SQLite copy of the memory page) when the desktop allows it;
// - recent lists the newest rows of the memory store;
// - remember and note_add check the text first. A credential (the kernel's `privacy.classify` says SENSITIVE) never
//   goes into memory: it belongs in the Secrets Vault. Personal-sensitive words (health, religion, politics,
//   sexuality, money, identity: the config/memory-cues.json table the memory engine reads) go to the memory vault
//   (electron/memory-vault.cjs, sealed by the OS keystore) and the index only gets a "[private row]" stub, as the
//   memory engine routes them; when the keystore is not available the fact is not stored at all.
// A private row is always answered as a "[private row]" stub, never its words.
const { personalSensitivity } = require("./sensitivity.cjs");
const { electronModule } = require("../../../knowledge/knowledge/lib/net.cjs");
const STUB = "[private row]";
const PRIVATE_KINDS = new Set(["private", "sensitive", "vault"]);

const newId = (now) => `tool-mem-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function defaultVault() {
  try {
    const vault = electronModule("memory-vault.cjs");
    const paths = electronModule("friday-paths.cjs");
    const file = () => paths.file("memory", "sensitive.vault.json");
    return {
      status: () => vault.status(),
      set: (id, entry) => vault.set(file(), id, entry),
      remove: (ids) => vault.remove(file(), ids),
    };
  } catch {
    return null;
  }
}

/** One memory row as the toolkit shows it: never the words of a private row, never the stored body. */
function shapeRow(row, source) {
  let meta = {};
  if (typeof row.body === "string") {
    try {
      meta = JSON.parse(row.body) || {};
    } catch {
      meta = {};
    }
  }
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map(String)
    : Array.isArray(row.tags)
      ? row.tags.map(String)
      : [];
  const sensitivity = String(meta.sensitivity || row.sensitivity || "");
  const kind = String(row.kind || meta.kind || "");
  const isPrivate =
    PRIVATE_KINDS.has(kind) ||
    sensitivity === "sensitive" ||
    tags.includes("private") ||
    tags.includes("vault") ||
    meta.vault === true ||
    String(row.snippet || row.text || "").trim() === STUB;
  const text = isPrivate ? STUB : String(row.snippet ?? row.text ?? meta.text ?? "").slice(0, 600);
  return {
    id: row.id || meta.id || null,
    title: isPrivate ? STUB : String(row.title || meta.title || "").slice(0, 120),
    text,
    kind: kind || null,
    tags: isPrivate ? [] : tags.slice(0, 12),
    private: isPrivate,
    score: typeof row.score === "number" ? row.score : null,
    at: Number(meta.updatedAt || meta.createdAt) || null,
    source,
  };
}

/** One row as a line: the title only when it adds something to the text. */
const lineOf = (row) => {
  if (row.private) return STUB;
  const title = String(row.title || "")
    .replace(/\s*\[[^\]]*\]$/, "")
    .replace(/\.$/, "");
  return title && !row.text.startsWith(title) ? `${title}: ${row.text}` : row.text;
};

const isNote = (row) => row.kind === "note" || row.tags.includes("note");

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const call = deps.kernelMethod;
  const vault = deps.vault === undefined ? defaultVault() : deps.vault;

  /** memory.add answers ok even when no memory index is open (backend "none"): then nothing was stored. */
  const notStored = (added) =>
    added.ok && added.answer && added.answer.backend === "none"
      ? {
          ok: false,
          notReady: true,
          error:
            "FRIDAY's memory index is not ready yet (no embedding engine is open), so nothing was stored. Try again once memory shows ready.",
        }
      : null;

  const kernel = async (name, args) => {
    if (typeof call !== "function")
      return {
        ok: false,
        needsKernel: true,
        error: "FRIDAY's kernel is not connected, so memory cannot be reached.",
      };
    try {
      const answer = await call(name, args);
      if (answer && answer.ok === false) return { ...answer, ok: false };
      return { ok: true, answer: answer || {} };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  };

  async function searchBoth(query, k) {
    const rows = [];
    const index = await kernel("memory.search", { query, k });
    if (index.ok) for (const r of index.answer.results || []) rows.push(shapeRow(r, "index"));
    const store = await kernel("memstore.search", { query, k });
    if (store.ok) for (const r of store.answer.results || []) rows.push(shapeRow(r, "memory"));
    if (!index.ok && !store.ok) return index;
    const seen = new Set();
    return {
      ok: true,
      rows: rows.filter((r) => {
        const key = r.id || `${r.title}|${r.text}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    };
  }

  async function recall(input) {
    const query = String(input.query || "").trim();
    if (!query) return { ok: false, error: "Say what to recall." };
    const limit = Math.max(1, Math.min(20, Number(input.limit) || 8));
    const found = await searchBoth(query, limit);
    if (!found.ok) return found;
    const rows = found.rows.slice(0, limit);
    return {
      ok: true,
      query,
      rows,
      answer: rows.length
        ? rows.slice(0, 5).map(lineOf).join(" | ")
        : `Nothing in memory about "${query}".`,
    };
  }

  async function recent(input) {
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 10));
    const store = await kernel("memstore.search", { query: "", k: limit });
    if (!store.ok) return store;
    const rows = (store.answer.results || []).map((r) => shapeRow(r, "memory")).slice(0, limit);
    return {
      ok: true,
      rows,
      answer: rows.length
        ? rows
            .slice(0, 5)
            .map((r) => r.title || r.text)
            .join(" | ")
        : "Memory is empty.",
    };
  }

  /** Classify, then store: sensitive words to the vault with a stub in the index, the rest in the index. */
  async function store(text, { title, kind, tags, probe }) {
    const body = String(text || "").trim();
    if (!body) return { ok: false, error: "Give the words to remember." };
    if (body.length > 4000) return { ok: false, error: "Keep it under 4000 characters." };
    const classified = await kernel("privacy.classify", { text: `${title || ""}\n${body}` });
    if (!classified.ok) return classified;
    const level = String(classified.answer.level || "public");
    if (level === "sensitive")
      return {
        ok: false,
        refused: true,
        error:
          "That looks like a password, key or other credential, which FRIDAY keeps out of memory. Save it in the Secrets Vault instead.",
      };
    const personal = personalSensitivity(`${title || ""}\n${body}`);
    const id = newId(now);
    if (probe)
      return { ok: true, probe: true, would: "remember", level, vault: personal.sensitive };
    if (personal.sensitive) {
      if (!vault)
        return {
          ok: false,
          error: "The memory vault is not available here, so this private fact was not stored.",
        };
      const state = await vault.status().catch(() => ({ available: false }));
      if (!state || !state.available)
        return {
          ok: false,
          error: "The OS keystore is not available, so this private fact was not stored.",
        };
      const sealed = await vault.set(id, { title: String(title || "").slice(0, 120), text: body });
      if (!sealed || !sealed.ok)
        return { ok: false, error: "The vault could not seal it, so it was not stored." };
      const added = await kernel("memory.add", { text: STUB, kind: "private", title: STUB, id });
      const missing = notStored(added);
      if (!added.ok || missing) {
        await Promise.resolve(vault.remove([id])).catch(() => undefined);
        return missing || added;
      }
      return {
        ok: true,
        id,
        level,
        vault: true,
        category: personal.category,
        answer: "Remembered privately: the words are sealed in the memory vault.",
      };
    }
    const tagText = tags && tags.length ? ` [${tags.join(", ")}]` : "";
    const added = await kernel("memory.add", {
      text: body,
      kind,
      title: `${String(title || body.slice(0, 60)).trim()}${tagText}`.slice(0, 140),
      id,
    });
    if (!added.ok) return added;
    const missing = notStored(added);
    if (missing) return missing;
    return {
      ok: true,
      id,
      level,
      vault: false,
      answer: `Remembered${kind === "note" ? " the note" : ""}.`,
    };
  }

  async function rememberAction(input) {
    const tags = Array.isArray(input.tags)
      ? input.tags
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];
    return store(input.text, {
      kind: tags.includes("note") ? "note" : "memory",
      tags,
      probe: input.probe,
    });
  }

  async function forget(input) {
    const id = String(input.id || "").trim();
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(id))
      return { ok: false, error: "Give the id of the memory row to forget." };
    if (input.probe) return { ok: true, probe: true, would: "forget", id };
    const removed = await kernel("memory.remove", { ids: [id] });
    if (!removed.ok) return removed;
    if (vault) await Promise.resolve(vault.remove([id])).catch(() => undefined);
    const count = Number(removed.answer.removed) || 0;
    return {
      ok: true,
      id,
      removed: count,
      answer: count ? "Forgotten." : "No memory row has that id.",
    };
  }

  async function noteAdd(input) {
    const title = String(input.title || "").trim();
    if (!title) return { ok: false, error: "Give the note a title." };
    return store(input.text, { title, kind: "note", tags: ["note"], probe: input.probe });
  }

  async function noteList(input) {
    const query = String(input.query || "").trim();
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 20));
    const found = await searchBoth(query || "note", Math.min(50, limit * 2));
    if (!found.ok) return found;
    const notes = found.rows.filter(isNote).slice(0, limit);
    return {
      ok: true,
      notes,
      answer: notes.length
        ? notes
            .map((n) => n.title || n.text)
            .slice(0, 8)
            .join(" | ")
        : "No notes found.",
    };
  }

  async function status() {
    const res = await kernel("memory.status", {});
    if (!res.ok) return res;
    const v = vault
      ? await vault.status().catch(() => ({ available: false }))
      : { available: false };
    const a = res.answer;
    return {
      ok: true,
      backend: a.backend || null,
      available: a.available !== false,
      records: Number(a.records) || 0,
      vault: Boolean(v && v.available),
      answer: `Memory index: ${a.records ?? 0} rows (${a.backend || "unknown"} backend); private vault ${v && v.available ? "ready" : "not available"}.`,
    };
  }

  return {
    recall,
    recent,
    remember: rememberAction,
    forget,
    note_add: noteAdd,
    note_list: noteList,
    status,
  };
}

module.exports = { create, shapeRow, STUB };

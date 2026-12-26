// FRIDAY · tools/productivity/snippets · lib/prompts
//
// Prompts: requests to FRIDAY that are used again and again. The ones that come with her are in prompt-list.cjs; the
// owner's own are rows of the snippet library with `kind: "prompt"`, so there is one store. A shipped prompt the owner
// changed is a row of his with `base`, and stands in its place until he deletes it. What he pinned, hid and used of the
// shipped ones is kept in `marks`.
//
// `createPrompts({ store, now, clipboard, uuid, putSnippet, card })` works on the store of lib/snippets.cjs. A text a prompt
// works on is never put into it: the caller hands it over beside the filled request, as data.
const { expandAsync: fill, fieldsOf } = require("./template.cjs");
const { same } = require("./local-store.cjs");
const { secretKind } = require("./secret-text.cjs");
const { CATEGORIES, PROMPTS } = require("./prompt-list.cjs");

const MATERIALS = new Set(["text", "maybe", "none"]);
/** Words the chat box has a meaning of its own for. */
const TAKEN = new Set(["plan", "code", "research", "remember", "status"]);
const LANGUAGES = {
  english: "Answer in English.",
  hinglish: "Answer in Hinglish: Hindi written in Latin letters, the way people chat.",
  hindi: "Answer in Hindi, in Devanagari letters.",
};
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const oneLine = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** "/Weekly report!" -> "weekly-report": one word a chat line can start with. Letters of any script stay. */
const slashWord = (value) =>
  String(value ?? "")
    .normalize("NFC")
    .toLocaleLowerCase("en")
    .replace(/^[/\s]+/, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

function createPrompts({ store, now, clipboard, uuid, putSnippet }) {
  const builtin = (id) => PROMPTS.find((row) => row.id === id);
  const marksOf = (state) => (isRecord(state.marks) ? state.marks : {});

  /** Every prompt and saved text as the page and the brain see it; a changed shipped one shows the owner's version. */
  function rows(state) {
    const marks = marksOf(state);
    const own = state.snippets.map((row) => {
      const base = row.kind === "prompt" ? builtin(row.base) : undefined;
      return {
        id: row.id,
        kind: row.kind === "prompt" ? "prompt" : "text",
        origin: "mine",
        name: row.name,
        names: base ? base.names : [],
        keyword: row.keyword || "",
        category: row.category || "mine",
        about: row.about || "",
        material: MATERIALS.has(row.material) ? row.material : "maybe",
        text: row.text,
        tags: row.tags || [],
        uses: row.uses || 0,
        usedAt: row.usedAt || 0,
        updatedAt: row.updatedAt || 0,
        pinned: marks[row.id]?.pinned === true,
        hidden: marks[row.id]?.hidden === true,
        ...(base ? { base: base.id } : {}),
      };
    });
    const changed = new Set(own.map((row) => row.base).filter(Boolean));
    const shipped = PROMPTS.filter((row) => !changed.has(row.id)).map((row) => ({
      id: row.id,
      kind: "prompt",
      origin: "friday",
      name: row.name,
      names: row.names,
      keyword: row.keyword,
      category: row.category,
      about: row.about,
      material: row.material,
      text: row.text,
      tags: [],
      uses: marks[row.id]?.uses || 0,
      usedAt: marks[row.id]?.usedAt || 0,
      updatedAt: 0,
      pinned: marks[row.id]?.pinned === true,
      hidden: marks[row.id]?.hidden === true,
    }));
    return [...own, ...shipped].map((row) => ({ ...row, fields: fieldsOf(row.text) }));
  }

  const said = (row) => [row.name, ...row.names].map(same);

  /** One prompt by id, "/word", name in any of its languages, or words of it: `{ row }` or `{ answer }`. */
  function pick(state, wanted, kind = "") {
    const all = rows(state).filter((row) => !kind || row.kind === kind);
    const text = String(wanted ?? "").trim();
    if (!text) return { answer: fail("Say which prompt.") };
    const byId = all.find((row) => row.id === text);
    if (byId) return { row: byId };
    const word = slashWord(text);
    const byWord = all.filter((row) => row.keyword && slashWord(row.keyword) === word);
    if (byWord.length) return { row: byWord[0] };
    const want = same(text);
    const exact = all.filter((row) => said(row).includes(want));
    if (exact.length) return { row: exact[0] };
    // A saved text is found by the words of its name alone; the looser look is for prompts.
    const parts = want.split(" ").filter((part) => part.length > 1);
    const found = all.filter((row) =>
      said(row).some((name) => parts.length && parts.every((part) => name.includes(part))),
    );
    if (found.length === 1) return { row: found[0] };
    if (!found.length)
      return { answer: fail(`No prompt is called “${text}”.`, { notFound: true }) };
    const choices = found.slice(0, 8).map((row) => ({ id: row.id, name: row.name }));
    return {
      answer: fail(
        `${found.length} prompts fit “${text}”: ${choices.map((c) => c.name).join("; ")}. Say which one.`,
        { needsChoice: true, choices },
      ),
    };
  }

  function library() {
    const all = rows(store.read());
    return {
      ok: true,
      categories: [...CATEGORIES, { key: "mine", label: "Mine" }],
      prompts: all,
      builtIn: PROMPTS.length,
    };
  }

  /** The filled request. `hasText`: a text or a file goes with it. */
  async function fillPrompt(input) {
    const state = store.read();
    const hit = pick(state, input.id || input.name);
    if (hit.answer) return hit.answer;
    const { row } = hit;
    const values = isRecord(input.fields) ? { ...input.fields } : {};
    for (const [key, value] of Object.entries(values))
      if (value === "" || value === null || value === undefined) delete values[key];
    const got = await fill(row.text, {
      now: now(),
      clipboard: () => clipboard().readText(),
      uuid,
      fields: values,
      snippet: (name) => {
        const inner = pick(state, name);
        return inner.row ? inner.row.text : null;
      },
    });
    const about = { id: row.id, name: row.name, material: row.material, kind: row.kind };
    if (got.missing.length)
      return fail(`“${row.name}” needs: ${got.missing.join(", ")}.`, {
        ...about,
        needsFields: got.missing,
        fields: got.fields,
      });
    if (got.problems.length)
      return fail(`“${row.name}” could not be filled: ${got.problems.join("; ")}.`, about);
    if (row.kind === "prompt" && row.material === "text" && input.hasText !== true)
      return fail(`“${row.name}” works on a text. Paste it, copy it, or give a file.`, {
        ...about,
        needsText: true,
      });
    const language = LANGUAGES[same(input.language)];
    return {
      ok: true,
      ...about,
      text: language ? `${got.text}\n\n${language}` : got.text,
    };
  }

  /** Counts a use, so the list can show the ones he uses most. */
  function used(id) {
    return store.update((state) => {
      const row = state.snippets.find((one) => one.id === id);
      if (row) {
        row.uses = (row.uses || 0) + 1;
        row.usedAt = now();
        return { ok: true };
      }
      if (!builtin(id)) return fail("That prompt is gone.");
      const mark = (state.marks[id] = { ...(state.marks[id] || {}) });
      mark.uses = (mark.uses || 0) + 1;
      mark.usedAt = now();
      return { ok: true };
    });
  }

  /** `keyword` as it is kept, or why it cannot be. `self` is the row that has it now. */
  function wordFor(state, input, self) {
    const wanted = slashWord(
      input.keyword || self?.keyword || builtin(input.base)?.keyword || input.name,
    );
    if (!wanted) return { word: "" };
    const taken = (word) =>
      TAKEN.has(word) ||
      rows(state).some(
        (row) =>
          row.id !== self?.id && row.id !== input.base && slashWord(row.keyword) === word && word,
      );
    if (!taken(wanted)) return { word: wanted };
    if (input.keyword) return { error: fail(`“/${wanted}” is already used. Choose another word.`) };
    // Nobody asked for this word, so the next free one is as good.
    for (let n = 2; n < 100; n += 1)
      if (!taken(`${wanted}-${n}`)) return { word: `${wanted}-${n}` };
    return { word: "" };
  }

  /** Writes a prompt or a saved text. `id` changes a row; a shipped id makes the owner's version of it. */
  function put(state, input) {
    const old = state.snippets.find((row) => row.id === input.id);
    const base = builtin(input.id) || (old && builtin(old.base));
    const kind = input.kind === "text" ? "text" : "prompt";
    const name = oneLine(input.name || old?.name || base?.name, 80);
    if (!name) return fail("Give it a name.");
    const word = wordFor(state, { ...input, name, base: base?.id }, old);
    if (word.error) return word.error;
    const clash = state.snippets.find((row) => row !== old && same(row.name) === same(name));
    if (clash && (old || !input.overwrite))
      return fail(`“${clash.name}” is already saved.`, { exists: true, id: clash.id });
    if (old && same(old.name) !== same(name)) old.name = name;
    // The same checks as every saved text: length, and nothing that looks like a password.
    const got = putSnippet(state, {
      name,
      text: input.text ?? old?.text ?? base?.text,
      keyword: word.word,
      tags: input.tags,
      overwrite: true,
    });
    if (!got.ok) return got;
    const category = String(input.category ?? got.row.category ?? base?.category ?? "mine");
    Object.assign(got.row, {
      kind,
      keyword: word.word,
      category: CATEGORIES.some((one) => one.key === category) ? category : "mine",
      about: oneLine(input.about ?? got.row.about ?? base?.about, 200),
      material: MATERIALS.has(input.material)
        ? input.material
        : got.row.material || base?.material || "maybe",
      ...(base ? { base: base.id } : {}),
      ...(input.from ? { from: oneLine(input.from, 120) } : {}),
    });
    return {
      ok: true,
      id: got.row.id,
      name: got.row.name,
      keyword: word.word,
      replaced: got.replaced,
    };
  }

  /** The change is made on a copy, so a refused one leaves nothing half written. */
  const edit = (work) =>
    store.update((state) => {
      const copy = structuredClone(state);
      const answer = work(copy);
      if (answer.ok) Object.assign(state, copy);
      return answer;
    });

  const save = (input) => edit((state) => put(state, input));

  /** Deletes the owner's prompt; one of FRIDAY's comes back as it shipped, or is hidden. */
  function remove(id) {
    return edit((state) => {
      const at = state.snippets.findIndex((row) => row.id === id);
      if (at < 0) {
        if (!builtin(id)) return fail("That prompt is gone.");
        state.marks[id] = { ...(state.marks[id] || {}), hidden: true };
        return { ok: true, id, name: builtin(id).name, hidden: true };
      }
      const [row] = state.snippets.splice(at, 1);
      const mark = state.marks[id];
      delete state.marks[id];
      return {
        ok: true,
        id,
        name: row.name,
        undo: { row, ...(mark ? { mark } : {}) },
        ...(builtin(row.base) ? { original: true } : {}),
      };
    });
  }

  /** Puts back what `remove` took away. */
  function bringBack(undo) {
    const row = isRecord(undo) ? undo.row : null;
    if (!isRecord(row) || typeof row.id !== "string" || typeof row.text !== "string")
      return fail("There is nothing to bring back.");
    return edit((state) => {
      if (state.snippets.some((one) => one.id === row.id)) return fail("It is already there.");
      if (state.snippets.some((one) => same(one.name) === same(row.name)))
        return fail(`Another one is called “${row.name}” now.`);
      state.snippets.push(row);
      if (isRecord(undo.mark)) state.marks[row.id] = undo.mark;
      return { ok: true, id: row.id, name: row.name };
    });
  }

  function mark(id, change) {
    return edit((state) => {
      if (!rows(state).some((row) => row.id === id)) return fail("That prompt is gone.");
      const now_ = { ...(state.marks[id] || {}) };
      for (const key of ["pinned", "hidden"])
        if (typeof change?.[key] === "boolean") {
          if (change[key]) now_[key] = true;
          else delete now_[key];
        }
      if (Object.keys(now_).length) state.marks[id] = now_;
      else delete state.marks[id];
      return { ok: true, id };
    });
  }

  /* ------------------------------------------------------------ files */

  /** "{{name}}", "{{CURRENT_DATE}}", "${input:name}" of other programs in this library's own words. */
  const translated = (text) =>
    String(text ?? "")
      .replace(/\{\{\s*(?:CURRENT_DATE|date)\s*\}\}/gi, "{date}")
      .replace(/\{\{\s*(?:CURRENT_TIME|time)\s*\}\}/gi, "{time}")
      .replace(/\{\{\s*clipboard\s*\}\}/gi, "{clipboard}")
      .replace(/\{\{\s*([\p{L}\p{M}\p{N}_ -]{1,40})(?:\s*\|[^{}]*)?\}\}/gu, (_all, name) =>
        name.trim().toLowerCase() === "input" ? "{field:text}" : `{field:${name.trim()}}`,
      )
      .replace(/\$\{input:([\p{L}\p{M}\p{N}_ -]{1,40})(?::[^{}]*)?\}/gu, "{field:$1}");

  /** A Markdown prompt: what stands between the --- lines says its name and use, the rest is the request. */
  function fromMarkdown(source, file) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
    const about = {};
    if (m)
      for (const line of m[1].split(/\r?\n/)) {
        const pair = /^([\w-]+)\s*:\s*(.+)$/.exec(line);
        if (pair) about[pair[1].toLowerCase()] = pair[2].trim().replace(/^["']|["']$/g, "");
      }
    const stem = String(file || "prompt")
      .replace(/^.*[\\/]/, "")
      .replace(/(?:\.prompt)?\.\w+$/, "");
    return [
      {
        name: about.name || about.title || stem.replace(/[-_]+/g, " "),
        keyword: about.command || about.keyword || stem,
        about: about.description || "",
        category: about.category,
        text: translated((m ? m[2] : source).trim()),
      },
    ];
  }

  /** The prompts of a file: FRIDAY's own export, a list from another program, or a Markdown file. */
  function read(source, file) {
    const body = String(source ?? "").replace(/^\uFEFF/, "");
    if (!/^\s*[[{]/.test(body)) return fromMarkdown(body, file);
    const data = JSON.parse(body);
    const list = Array.isArray(data) ? data : (data.prompts ?? data.snippets ?? []);
    return (Array.isArray(list) ? list : []).filter(isRecord).map((row) => ({
      name: row.name ?? row.title ?? row.command,
      keyword: row.keyword ?? row.command,
      about: row.about ?? row.description,
      category: row.category,
      kind: row.kind === "text" ? "text" : "prompt",
      material: row.material,
      text: row.kind ? row.text : translated(row.text ?? row.content ?? row.prompt),
    }));
  }

  function importText(input) {
    let found;
    try {
      found = read(input.text, input.file);
    } catch {
      return fail("That file cannot be read. It must be a .json list of prompts or a .md file.");
    }
    if (!found.length) return fail("There is no prompt in that file.");
    return edit((state) => {
      let added = 0;
      let replaced = 0;
      const skipped = [];
      for (const row of found.slice(0, 500)) {
        const name = oneLine(row.name, 80);
        if (!name || !String(row.text ?? "").trim()) {
          skipped.push({ name: name || "(no name)", reason: "it has no name or no text" });
          continue;
        }
        const there = state.snippets.find((one) => same(one.name) === same(name));
        if (there && !input.overwrite) {
          skipped.push({ name, reason: "one with this name is saved" });
          continue;
        }
        const word = slashWord(row.keyword);
        const free = word && !wordFor(state, { keyword: word }, there).error;
        const got = put(state, {
          ...row,
          name,
          keyword: free ? word : "",
          ...(there ? { id: there.id } : {}),
          from: input.file,
        });
        if (!got.ok) skipped.push({ name, reason: got.error });
        else if (there) replaced += 1;
        else added += 1;
      }
      if (!added && !replaced)
        return fail(`Nothing was added. ${skipped[0].name}: ${skipped[0].reason}.`, { skipped });
      return { ok: true, added, replaced, skipped };
    });
  }

  /** The owner's own prompts and saved texts as one file text that `importText` reads back. */
  function exportText(input = {}) {
    const ids = Array.isArray(input.ids) ? new Set(input.ids) : null;
    const list = rows(store.read()).filter((row) =>
      ids ? ids.has(row.id) : row.origin === "mine",
    );
    if (!list.length) return fail("You have no prompt of your own to export yet.");
    const prompts = list.map(({ name, keyword, kind, category, about, material, text }) => ({
      name,
      keyword,
      kind,
      category,
      about,
      material,
      text,
    }));
    return {
      ok: true,
      count: prompts.length,
      text: `${JSON.stringify({ friday: "prompts", version: 1, prompts }, null, 2)}\n`,
    };
  }

  /** Everything the owner has here, for the combined backup, and how it comes back (nothing saved is lost). */
  function backup() {
    const { snippets, links, marks } = store.read();
    return { ok: true, data: { snippets, links, marks } };
  }
  function restore(data) {
    if (!isRecord(data) || !Array.isArray(data.snippets))
      return fail("This is no backup of prompts.");
    return edit((state) => {
      let count = 0;
      const plain = (row) =>
        isRecord(row) && typeof row.id === "string" && typeof row.name === "string" && row.name;
      for (const row of data.snippets.filter(plain).slice(0, 5000)) {
        if (typeof row.text !== "string" || secretKind(row.text)) continue;
        if (state.snippets.some((one) => one.id === row.id || same(one.name) === same(row.name)))
          continue;
        state.snippets.push(row);
        count += 1;
      }
      for (const row of (Array.isArray(data.links) ? data.links : [])
        .filter(plain)
        .slice(0, 5000)) {
        if (typeof row.url !== "string" || !/^(?:https?:\/\/|[a-z]:\\|\/)/i.test(row.url)) continue;
        if (state.links.some((one) => one.id === row.id || same(one.name) === same(row.name)))
          continue;
        state.links.push(row);
        count += 1;
      }
      for (const [id, value] of Object.entries(isRecord(data.marks) ? data.marks : {}))
        if (isRecord(value) && !Object.hasOwn(state.marks, id) && id !== "__proto__")
          state.marks[id] = value;
      return { ok: true, count };
    });
  }

  return {
    library,
    pick: (wanted, kind) => pick(store.read(), wanted, kind),
    fill: fillPrompt,
    used,
    save,
    put,
    remove,
    bringBack,
    mark,
    importText,
    exportText,
    backup,
    restore,
  };
}

module.exports = { createPrompts };

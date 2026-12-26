// FRIDAY · tools/productivity/snippets · lib/snippets
//
// The snippet library: saved texts and quick links in memory/snippets.private.json. A text that looks like a password
// is refused and pointed to the Secrets Vault. A link opens only as http, https, or a folder or document that is on
// this PC; a program, a script and a network share are never opened from here.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const { createStore, newId, same, pickOne } = require("./local-store.cjs");
const { expandAsync: fill, fieldsOf } = require("./template.cjs");
const { espansoRows, raycastRows } = require("./formats.cjs");
const { secretKind } = require("./secret-text.cjs");
const { createPrompts } = require("./prompts.cjs");

const ESPANSO_PY = path.join(__dirname, "..", "py", "espanso.py");
const MAX_ROWS = 5000;
const MAX_TEXT = 20000;
/** Files a quick link may open: documents, pictures, sound and video. Nothing that runs, and no macro document. */
const DOCUMENTS = new Set(
  (
    "pdf txt md csv tsv json xml log rtf doc docx xls xlsx ppt pptx odt ods odp epub png jpg jpeg gif webp bmp svg heic " +
    "mp3 wav m4a flac ogg mp4 mkv mov avi webm zip 7z ics vcf"
  )
    .split(" ")
    .map((ext) => `.${ext}`),
);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const store = createStore({
    root: deps.root,
    file: "snippets.private.json",
    what: "snippets",
    empty: () => ({ version: 1, snippets: [], links: [], marks: {} }),
  });
  const net = () => createNet({ ...deps, toolkit: "snippets" });
  const naming = { name: (row) => row.name, what: "snippet" };
  const linkNaming = { name: (row) => row.name, what: "quick link" };

  function electron(part) {
    if (deps[part]) return deps[part];
    try {
      const got = require("electron")[part];
      return got && typeof got === "object" ? got : null;
    } catch {
      return null;
    }
  }
  const clipboard = () => {
    const board = electron("clipboard");
    if (!board) throw new Error("The clipboard is only available in the FRIDAY desktop app.");
    return board;
  };

  /** One row by keyword, id, name or words. */
  const pick = (rows, wanted, words) => {
    const byKeyword = rows.filter((row) => row.keyword && same(row.keyword) === same(wanted));
    return byKeyword.length === 1 ? { row: byKeyword[0] } : pickOne(rows, wanted, words);
  };
  const tagsOf = (value) =>
    [
      ...new Set(
        (Array.isArray(value) ? value : [])
          .map((t) => String(t).replace(/^#/, "").trim().slice(0, 40))
          .filter(Boolean),
      ),
    ].slice(0, 12);
  const card = (row) => ({
    id: row.id,
    name: row.name,
    keyword: row.keyword || null,
    tags: row.tags || [],
    fields: fieldsOf(row.text ?? row.url).map((f) => f.name),
    ...(row.kind === "prompt" ? { kind: "prompt" } : {}),
  });
  /** The prompts, those that come with FRIDAY too, as rows of this library. */
  const promptRows = () =>
    prompts.library().prompts.filter((row) => row.kind === "prompt" && !row.hidden);

  async function list(input) {
    if (input.kind === "prompt") return listPrompts(input);
    const state = store.read();
    const tag = same(input.tag).replace(/^#/, "");
    const rows = state.snippets
      .filter((s) => !tag || (s.tags || []).some((t) => same(t) === tag))
      .sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name));
    const limit = Math.max(1, Math.min(500, Number(input.limit) || 100));
    return {
      ok: true,
      count: rows.length,
      snippets: rows.slice(0, limit).map(card),
      answer: rows.length
        ? [
            `${rows.length} snippet${rows.length === 1 ? "" : "s"}, the most used first:`,
            ...rows
              .slice(0, limit)
              .map(
                (s) =>
                  `- ${s.name}${s.keyword ? ` [${s.keyword}]` : ""}${s.tags?.length ? ` #${s.tags.join(" #")}` : ""}`,
              ),
          ].join("\n")
        : tag
          ? `No snippet has the tag #${tag}.`
          : "No snippet is saved yet. Say “save a snippet” with a name and the text.",
    };
  }

  /** The names of the prompts, by category; their text is one "find" or "expand" away. */
  function listPrompts(input) {
    const tag = same(input.tag).replace(/^#/, "");
    const labels = new Map(prompts.library().categories.map((one) => [one.key, one.label]));
    const rows = promptRows()
      .filter((row) => !tag || same(row.category) === tag || row.tags.some((t) => same(t) === tag))
      .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
    const limit = Math.max(1, Math.min(500, Number(input.limit) || 100));
    const shown = rows.slice(0, limit);
    return {
      ok: true,
      count: rows.length,
      snippets: shown.map((row) => ({ ...card(row), category: row.category, about: row.about })),
      answer: rows.length
        ? [
            `${rows.length} prompts, the most used first:`,
            ...shown.map(
              (row) =>
                `- ${row.name} [/${row.keyword}] ${labels.get(row.category) || ""}: ${row.about}`,
            ),
          ].join("\n")
        : `No prompt is in “${input.tag}”.`,
    };
  }

  async function find(input) {
    const want = same(input.query);
    if (!want) return fail("Say what to look for.");
    const words = want.split(" ");
    const scored = (input.kind === "prompt" ? promptRows() : store.read().snippets)
      .map((s) => {
        const name = same(s.name);
        const body = same(s.text);
        const about = `${name} ${same(s.keyword)} ${same((s.tags || []).join(" "))} ${same((s.names || []).join(" "))} ${same(s.about)}`;
        const score =
          name === want || same(s.keyword) === want
            ? 4
            : name.startsWith(want)
              ? 3
              : words.every((w) => about.includes(w))
                ? 2
                : words.every((w) => `${about} ${body}`.includes(w))
                  ? 1
                  : 0;
        return { s, score };
      })
      .filter((row) => row.score)
      .sort((a, b) => b.score - a.score || (b.s.uses || 0) - (a.s.uses || 0));
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 10));
    const rows = scored.slice(0, limit).map(({ s }) => ({ ...card(s), text: s.text }));
    return {
      ok: true,
      count: scored.length,
      snippets: rows,
      answer: rows.length
        ? rows.map((s) => `${s.name}: ${s.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")
        : `No snippet says “${input.query}”.`,
    };
  }

  /** The filled text of one snippet, or an answer that says what is still needed. */
  async function filled(input) {
    const state = store.read();
    let hit = pick(state.snippets, input.name, naming);
    if (hit.answer?.notFound) {
      const shipped = prompts.pick(input.name, "prompt");
      hit = shipped.row || shipped.answer.needsChoice ? shipped : hit;
    }
    if (hit.answer) return hit;
    const values = { ...(input.fields && typeof input.fields === "object" ? input.fields : {}) };
    const asks = fieldsOf(hit.row.text).filter(
      (f) => f.default === undefined && !Object.keys(values).some((k) => same(k) === same(f.name)),
    );
    // One field left and one plain value given: they belong together.
    if (input.value != null && asks.length === 1) values[asks[0].name] = String(input.value);
    const got = await fill(hit.row.text, {
      now: now(),
      clipboard: () => clipboard().readText(),
      uuid: deps.uuid || (() => crypto.randomUUID()),
      fields: values,
      snippet: (name) => {
        const inner = pick(state.snippets, name, naming);
        return inner.row ? inner.row.text : null;
      },
    });
    if (got.missing.length)
      return {
        answer: fail(`“${hit.row.name}” needs: ${got.missing.join(", ")}.`, {
          needsFields: got.missing,
          fields: got.fields,
        }),
      };
    if (got.problems.length)
      return { answer: fail(`“${hit.row.name}” could not be filled: ${got.problems.join("; ")}.`) };
    return { row: hit.row, text: got.text };
  }

  async function expand(input) {
    const got = await filled(input);
    if (got.answer) return got.answer;
    return {
      ok: true,
      name: got.row.name,
      text: got.text,
      chars: got.text.length,
      answer: got.text,
    };
  }

  async function copy(input) {
    const got = await filled(input);
    if (got.answer) return got.answer;
    if (input.probe) return { ok: true, probe: true, would: "copy", name: got.row.name };
    const board = clipboard();
    await board.writeText(got.text);
    const now_ = String((await board.readText()) ?? "");
    if (now_.replace(/\r\n/g, "\n") !== got.text.replace(/\r\n/g, "\n"))
      return fail(
        "Another program is holding the clipboard, so the text was not copied. Try again.",
      );
    prompts.used(got.row.id);
    return {
      ok: true,
      name: got.row.name,
      chars: got.text.length,
      answer: `“${got.row.name}” is on the clipboard (${got.text.length} characters). Paste it where you want it.`,
    };
  }

  /** The shared checks of a name and a keyword; a taken keyword is refused, a taken name asks for overwrite. */
  function slotFor(rows, input, kind) {
    const name = String(input.name || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (!name) return { error: fail(`Give the ${kind} a name.`) };
    const keyword = String(input.keyword || "")
      .trim()
      .slice(0, 40);
    if (/\s/.test(keyword)) return { error: fail("A keyword is one word.") };
    const old = rows.find((row) => same(row.name) === same(name));
    const clash = keyword && rows.find((r) => r !== old && same(r.keyword) === same(keyword));
    if (clash)
      return { error: fail(`The keyword “${keyword}” already belongs to “${clash.name}”.`) };
    if (old && !input.overwrite)
      return {
        error: fail(
          `“${old.name}” is already saved. Say overwrite to replace it, or use another name.`,
          {
            exists: true,
          },
        ),
      };
    if (!old && rows.length >= MAX_ROWS)
      return { error: fail(`The library is full (${MAX_ROWS}). Delete some first.`) };
    return { name, keyword, old };
  }

  function putSnippet(state, input) {
    const text = String(input.text ?? "");
    if (!text.trim()) return fail("Give the text of the snippet.");
    if (text.length > MAX_TEXT) return fail(`A snippet holds at most ${MAX_TEXT} characters.`);
    const kind = secretKind(text);
    if (kind)
      return fail(
        `That looks like ${kind}, so it is not saved as a snippet. Keep it in the Secrets Vault instead.`,
        { refused: true, useInstead: "tools/system/secrets-vault" },
      );
    const slot = slotFor(state.snippets, input, "snippet");
    if (slot.error) return slot.error;
    const row = slot.old || { id: newId("snip"), createdAt: now(), uses: 0 };
    Object.assign(row, {
      name: slot.name,
      text,
      keyword: slot.keyword || (slot.old && slot.old.keyword) || "",
      tags: input.tags ? tagsOf(input.tags) : row.tags || [],
      updatedAt: now(),
    });
    if (!slot.old) state.snippets.push(row);
    return { ok: true, replaced: Boolean(slot.old), row };
  }

  async function save(input) {
    const work = (state) => {
      const got = putSnippet(state, input);
      if (!got.ok) return got;
      if (input.kind === "prompt") {
        const put = prompts.put(state, { ...input, id: got.row.id, keyword: got.row.keyword });
        if (!put.ok) return put;
      }
      const fields = fieldsOf(got.row.text).map((f) => f.name);
      return {
        ok: true,
        id: got.row.id,
        name: got.row.name,
        replaced: got.replaced,
        fields,
        answer: `${got.replaced ? "Replaced" : "Saved"} the ${got.row.kind === "prompt" ? "prompt" : "snippet"} “${got.row.name}”${fields.length ? `; it asks for ${fields.join(", ")}` : ""}.`,
      };
    };
    return input.probe ? { ...work(store.read()), probe: true, would: "save" } : store.update(work);
  }

  async function remove(input) {
    const work = (state) => {
      const isLink = input.kind === "link";
      const rows = isLink ? state.links : state.snippets;
      const hit = pick(rows, input.name, isLink ? linkNaming : naming);
      if (hit.answer) return hit.answer;
      rows.splice(rows.indexOf(hit.row), 1);
      return {
        ok: true,
        id: hit.row.id,
        name: hit.row.name,
        answer: `Deleted the ${isLink ? "quick link" : "snippet"} “${hit.row.name}”.`,
      };
    };
    return input.probe
      ? { ...work(store.read()), probe: true, would: "delete" }
      : store.update(work);
  }

  /* ------------------------------------------------------------ quick links */

  /** The web address or local path of a link, checked: `{ url }`, `{ path }` or `{ error }`. */
  function targetOf(raw) {
    const text = String(raw || "").trim();
    if (!text) return { error: "Give a web address or a folder." };
    if (text.length > 2000) return { error: "That address is too long." };
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) {
      if (!/^https?:\/\//i.test(text))
        return { error: "A quick link opens http, https, or a folder or document on this PC." };
      // A slot may fill the path or the query, never the site itself.
      const host = text.slice(text.indexOf("//") + 2).split(/[/?#]/)[0];
      if (/[{}]/.test(host)) return { error: "A slot can fill the search, not the site itself." };
      let url;
      try {
        url = new URL(text);
      } catch {
        return { error: "That is not a web address." };
      }
      if (url.username || url.password)
        return { error: "An address with a password in it is not saved as a quick link." };
      return { url: text };
    }
    if (/^(?:\\\\|\/\/)/.test(text))
      return { error: "A network share is not opened from a quick link." };
    if (!path.isAbsolute(text))
      return { error: "Give a full folder path, for example C:\\Users\\Me\\Projects." };
    return { path: path.resolve(text) };
  }

  /** null when a local path may open: it is there, and it is a folder or a plain document. */
  function pathProblem(file) {
    let stat;
    try {
      stat = fs.statSync(fs.realpathSync(file));
    } catch {
      return `${file} is not on this PC.`;
    }
    if (stat.isDirectory()) return null;
    if (!stat.isFile() || !DOCUMENTS.has(path.extname(fs.realpathSync(file)).toLowerCase()))
      return "A quick link opens folders and documents, not programs or scripts.";
    return null;
  }

  function putLink(state, input, { fromFile = false } = {}) {
    const target = targetOf(input.url || input.path);
    if (target.error) return fail(target.error);
    if (target.path && !fromFile) {
      const problem = pathProblem(target.path);
      if (problem) return fail(problem);
    }
    if (target.url && secretKind(target.url))
      return fail("That address holds a key or a password, so it is not saved as a quick link.", {
        refused: true,
      });
    const slot = slotFor(state.links, input, "quick link");
    if (slot.error) return slot.error;
    const row = slot.old || { id: newId("link"), createdAt: now(), uses: 0 };
    Object.assign(row, {
      name: slot.name,
      keyword: slot.keyword || (slot.old && slot.old.keyword) || "",
      url: target.url || target.path,
      updatedAt: now(),
    });
    if (!slot.old) state.links.push(row);
    return { ok: true, replaced: Boolean(slot.old), row };
  }

  async function listLinks() {
    const rows = [...store.read().links].sort(
      (a, b) => (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name),
    );
    return {
      ok: true,
      count: rows.length,
      links: rows.map((row) => ({ ...card(row), url: row.url })),
      answer: rows.length
        ? rows.map((r) => `- ${r.name}${r.keyword ? ` [${r.keyword}]` : ""}: ${r.url}`).join("\n")
        : "No quick link is saved yet. Say “save a quick link” with a name and an address or a folder.",
    };
  }

  async function saveLink(input) {
    const work = (state) => {
      const got = putLink(state, input);
      if (!got.ok) return got;
      const slots = fieldsOf(got.row.url).map((f) => f.name);
      return {
        ok: true,
        id: got.row.id,
        name: got.row.name,
        url: got.row.url,
        replaced: got.replaced,
        slots,
        answer: `${got.replaced ? "Replaced" : "Saved"} the quick link “${got.row.name}”${slots.length ? `; it asks for ${slots.join(", ")}` : ""}.`,
      };
    };
    return input.probe
      ? { ...work(store.read()), probe: true, would: "save_link" }
      : store.update(work);
  }

  async function openLink(input) {
    const hit = pick(store.read().links, input.name, linkNaming);
    if (hit.answer) return hit.answer;
    const target = targetOf(hit.row.url);
    if (target.error) return fail(target.error);
    const shell = () => {
      const got = electron("shell");
      if (!got) throw new Error("Links open only from the FRIDAY desktop app.");
      return got;
    };
    let opened;
    if (target.path) {
      const problem = pathProblem(target.path);
      if (problem) return fail(problem);
      opened = target.path;
      if (input.probe) return { ok: true, probe: true, would: "open_link", opens: opened };
      const error = await shell().openPath(target.path);
      if (error) return fail(`Windows could not open it: ${error}`);
    } else {
      const query = String(input.query ?? "").trim();
      const slots = fieldsOf(target.url);
      const got = await fill(target.url, {
        now: now(),
        clipboard: () => clipboard().readText(),
        uuid: deps.uuid || (() => crypto.randomUUID()),
        query: query || undefined,
        // A link with one slot takes the query whatever the slot is called.
        fields: query && slots.length === 1 ? { [slots[0].name]: query } : {},
        encode: true,
      });
      if (got.missing.length)
        return fail(`Say what to look for with “${hit.row.name}”.`, { needsFields: got.missing });
      if (got.problems.length)
        return fail(`“${hit.row.name}” could not be filled: ${got.problems.join("; ")}.`);
      const url = new URL(got.text);
      if (!/^https?:$/.test(url.protocol)) return fail("Only http and https addresses open.");
      opened = url.toString();
      if (input.probe) return { ok: true, probe: true, would: "open_link", opens: opened };
      await shell().openExternal(opened);
    }
    store.update((state) => {
      const row = state.links.find((l) => l.id === hit.row.id);
      if (row) row.uses = (row.uses || 0) + 1;
      return { ok: true };
    });
    return {
      ok: true,
      name: hit.row.name,
      opened,
      answer: `Opened ${hit.row.name}${input.query && !target.path ? ` for “${input.query}”` : ""}.`,
    };
  }

  /* ------------------------------------------------------------ import, export */

  async function importFile(input) {
    const bridge = net();
    const file = bridge.resolve(input.path);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      return fail("That file does not exist.");
    if (fs.statSync(file).size > 5 * 1024 * 1024)
      return fail("That file is over 5 MB, too large for a list of snippets.");
    const ext = path.extname(file).toLowerCase();
    let found;
    if (ext === ".json") {
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      } catch {
        return fail("That file is not valid JSON.");
      }
      found = raycastRows(data);
    } else if (ext === ".yml" || ext === ".yaml") {
      const got = await bridge.runPython(ESPANSO_PY, { path: file }, { timeoutMs: 30000 });
      if (!got || !got.ok) return got || fail("The YAML could not be read.");
      const { rows, skipped } = espansoRows(got.matches, got.globalVars);
      found = { snippets: rows, links: [], skipped };
    } else return fail("Import reads a Raycast .json export or an espanso .yml file.");
    if (!found.snippets.length && !found.links.length && !found.skipped.length)
      return fail("That file has no snippets and no quick links in it.");
    const work = (state) => {
      const skipped = [...found.skipped];
      const count = { snippets: 0, links: 0, replaced: 0 };
      for (const [kind, rows, put] of [
        ["snippets", found.snippets, putSnippet],
        ["links", found.links, putLink],
      ])
        for (const row of rows) {
          const spoken = { ...row, keyword: /\s/.test(row.keyword || "") ? "" : row.keyword };
          const got = put(state, { ...spoken, overwrite: input.overwrite }, { fromFile: true });
          if (got.ok && row.kind === "prompt")
            prompts.put(state, { ...row, id: got.row.id, keyword: got.row.keyword });
          if (got.ok) {
            count[kind] += 1;
            if (got.replaced) count.replaced += 1;
          } else skipped.push({ name: row.name, reason: got.error });
        }
      const added = count.snippets + count.links;
      const reasons = skipped.slice(0, 20).map((s) => `${s.name}: ${s.reason}`);
      return {
        ok: true,
        ...count,
        skipped: skipped.slice(0, 200),
        answer: [
          `Imported ${count.snippets} snippet${count.snippets === 1 ? "" : "s"} and ${count.links} quick link${count.links === 1 ? "" : "s"}${count.replaced ? ` (${count.replaced} replaced)` : ""}.`,
          ...(skipped.length ? [`Left out ${skipped.length}:`, ...reasons] : []),
          ...(added ? [] : ["Nothing was changed."]),
        ].join("\n"),
      };
    };
    return input.probe
      ? { ...work(store.read()), probe: true, would: "import" }
      : store.update(work);
  }

  async function exportFile(input) {
    const state = store.read();
    const target = String(input.out || "exports/snippets.json");
    if (!/\.json$/i.test(target)) return fail("Save it as a .json file.");
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    if (input.probe) return { ok: true, probe: true, would: "export", file };
    if (!state.snippets.length && !state.links.length)
      return fail("There is nothing saved to export.");
    const body = {
      snippets: state.snippets.map(({ name, text, keyword, kind, category, about, material }) => ({
        name,
        text,
        ...(keyword ? { keyword } : {}),
        ...(kind === "prompt" ? { kind, category, about, material } : {}),
      })),
      links: state.links.map(({ name, url, keyword }) => ({
        name,
        link: url,
        ...(keyword ? { keyword } : {}),
      })),
    };
    bridge.write(file, `${JSON.stringify(body, null, 2)}\n`, {
      overwrite: Boolean(input.overwrite),
    });
    return {
      ok: true,
      file,
      snippets: body.snippets.length,
      links: body.links.length,
      answer: `Saved ${body.snippets.length} snippets and ${body.links.length} quick links to ${file}. The import action reads it back.`,
    };
  }

  const prompts = createPrompts({
    store,
    now,
    clipboard,
    uuid: deps.uuid || (() => crypto.randomUUID()),
    putSnippet,
  });

  return {
    /** The Prompts tab and the brain work with these (electron/prompt-library.cjs); no action of the toolkit. */
    prompts,
    list,
    find,
    expand,
    copy,
    save,
    delete: remove,
    list_links: listLinks,
    save_link: saveLink,
    open_link: openLink,
    import: importFile,
    export: exportFile,
  };
}

module.exports = { create };

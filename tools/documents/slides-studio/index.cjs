// FRIDAY · tools/documents/slides-studio · Slides Studio
//
// Plan, make and really edit PowerPoint files (.pptx) without PowerPoint: an outline from notes or a topic, a deck in a
// theme colour, and changes to an existing deck (a slide's words, new slides, removing, ordering, replacing text,
// speaker notes, joining decks, taking the pictures out, PDF). py/slides.py does the file work with Python's standard
// library and leaves every part it does not touch as it was. An edit is made on a copy, the copy is opened and read
// again, the old file goes to backup/toolkits/slides-studio, and only then does the new one take its place.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const O = require("./lib/outline.cjs");
const { ask } = require("./lib/brain.cjs");

const TITLE = "Slides Studio";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const SCRIPT = path.join(__dirname, "py", "slides.py");
const MAX_FILE = 300 * 1024 * 1024;
const MAX_TEXT = 60000;
const THEMES = ["blue", "green", "purple", "orange", "red", "teal", "dark"];

/** In one move, so a deck is never half written; the older version is kept in FRIDAY's own backup folder, not beside it. */
function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  require(path.join(ELECTRON, "safe-write.cjs")).writeFileSafe(file, data, { keepBackup: false });
}

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function create(deps = {}) {
  const runtime = (ctx) =>
    deps.runtime || (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const now = () => (deps.now ? deps.now() : Date.now());
  const rootOf = (ctx, input) => String((ctx && ctx.root) || input.root || "");
  const scope = (ctx, input) => ({ ...(ctx || {}), root: rootOf(ctx, input) || null });
  const python = (ctx, job) => runtime(ctx).runPython(SCRIPT, job, { timeoutMs: 180000 });

  function deckAt(ctx, input, wanted) {
    if (!String(wanted || "").trim()) return fail("Give the presentation (.pptx).");
    const got = runtime(ctx).resolveRead(scope(ctx, input), String(wanted));
    if (!got.ok) return got;
    if (!fs.existsSync(got.path) || !fs.statSync(got.path).isFile())
      return fail(`${wanted} was not found.`);
    if (!/\.(pptx|pptm|potx|ppsx)$/i.test(got.path))
      return fail(
        /\.(ppt|odp|key)$/i.test(got.path)
          ? "Only .pptx can be edited here. Convert it first with the Format Converter."
          : "That is not a PowerPoint file (.pptx).",
      );
    if (fs.statSync(got.path).size > MAX_FILE) return fail("That presentation is over 300 MB.");
    return got;
  }

  /** PowerPoint keeps a "~$name" file beside a deck it has open; saving then would lose one side's work. */
  const isOpen = (file) => fs.existsSync(path.join(path.dirname(file), `~$${path.basename(file)}`));

  /** The name was free when the work began; what took it since is not overwritten. */
  const appeared = (file) =>
    fail(`${path.basename(file)} was made meanwhile, so it was left alone. Give another name.`, {
      exists: true,
    });

  /** The decks being edited now: two edits of one deck run one after the other, so neither undoes the other. */
  const queues = new Map();
  async function inTurn(file, work) {
    const key = path.resolve(file).toLowerCase();
    const mine = (queues.get(key) || Promise.resolve()).then(work);
    const settled = mine.then(
      () => {},
      () => {},
    );
    queues.set(key, settled);
    try {
      return await mine;
    } finally {
      if (queues.get(key) === settled) queues.delete(key);
    }
  }

  const change = (ctx, input, source, job, check) =>
    inTurn(source, () => changeNow(ctx, input, source, job, check));

  /**
   * One edit: `job` runs into a working copy, the copy is read back, then it is saved to `out`, or over the source once
   * that is in the backup folder.
   */
  async function changeNow(ctx, input, source, job, check) {
    const rt = runtime(ctx);
    let to;
    if (input.out) {
      const out = path.extname(String(input.out)) ? String(input.out) : `${input.out}.pptx`;
      if (path.extname(out).toLowerCase() !== path.extname(source).toLowerCase())
        return fail(`The result must be a ${path.extname(source)} file.`);
      to = rt.outputPath(scope(ctx, input), source, { out, overwrite: input.overwrite === true });
    } else to = rt.resolveWrite(scope(ctx, input), source);
    if (!to.ok) return to;
    if (isOpen(to.path))
      return fail(`${path.basename(to.path)} is open in PowerPoint. Close it there first.`);
    if (input.probe) return { ok: true, probe: true, ready: true, file: to.path };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-slides-"));
    try {
      const copy = path.join(dir, `new${path.extname(to.path)}`);
      const done = await python(ctx, { ...job, path: source, out: copy });
      if (!done || !done.ok) return done || fail("The presentation could not be changed.");
      const seen = await python(ctx, { op: "read", path: copy });
      const wrong = !seen || !seen.ok ? "it could not be read back" : check(seen, done);
      if (wrong) return fail(`Nothing was saved: after the change ${wrong}.`);
      if (input.out && input.overwrite !== true && fs.existsSync(to.path)) return appeared(to.path);
      let backup = null;
      if (fs.existsSync(to.path)) {
        const root = rootOf(ctx, input);
        if (!root)
          return fail("No FRIDAY folder is selected, so the old version could not be kept.");
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
        backup = path.join(
          root,
          "backup",
          "toolkits",
          "slides-studio",
          stamp,
          path.basename(to.path),
        );
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        fs.copyFileSync(to.path, backup);
      }
      try {
        save(to.path, fs.readFileSync(copy));
      } catch (error) {
        return fail(
          ["EBUSY", "EPERM", "EACCES"].includes(error && error.code)
            ? `${path.basename(to.path)} is open in another program or read-only, so it was not saved.`
            : String((error && error.message) || error),
        );
      }
      const { ok: _ok, ...facts } = done;
      return { ok: true, file: to.path, ...facts, ...(backup ? { backup } : {}), seen };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const saved = (got) =>
    ` Saved in ${path.basename(got.file)}${got.backup ? "; the old version is in the backup folder" : ""}.`;
  /** The answer without the whole deck that was read back. */
  const answer = (got, text) => {
    const { seen: _seen, ...rest } = got;
    return { ...rest, answer: `${text}${saved(got)}` };
  };
  const sameCount = (seen, done) =>
    seen.count === done.count ? "" : `the deck had ${seen.count} slides instead of ${done.count}`;

  /* ------------------------------------------------------------- planning */

  async function readNotes(ctx, input) {
    if (input.notes) return { ok: true, text: String(input.notes) };
    const got = runtime(ctx).resolveRead(scope(ctx, input), String(input.file));
    if (!got.ok) return got;
    if (!fs.existsSync(got.path)) return fail(`${input.file} was not found.`);
    if (fs.statSync(got.path).size > 50 * 1024 * 1024) return fail("That file is over 50 MB.");
    if (/\.(txt|md|markdown)$/i.test(got.path))
      return { ok: true, text: fs.readFileSync(got.path, "utf8") };
    const documents = require(path.join(ELECTRON, "document-extract.cjs"));
    const read = await documents.extractAsync({
      filename: path.basename(got.path),
      bytes: fs.readFileSync(got.path),
    });
    const text = String((read && read.text) || "");
    return text.trim()
      ? { ok: true, text }
      : fail((read && read.error) || "No text was found in that file.");
  }

  /** `{ ok, title, slides, by }` from notes (no model needed) or a topic (the owner's own model). */
  async function plan(input, ctx) {
    const count = Number(input.count) || 0;
    const tell = (what) =>
      `${what} Write ${count ? `exactly ${count} slides` : "6 to 10 slides"}. Use this form only: one line "# Title of the presentation", then for each slide a line "## Slide title", 3 to 5 lines "- short point" of at most 12 words, and a line "Notes: one or two sentences to say". ` +
      `${{ hi: "Write in Hindi (Devanagari).", hinglish: "Write in Hindi with Latin letters.", en: "Write in English." }[input.language] || "Write in the language of the input."} Do not invent numbers, quotes or sources.`;
    const kernel = ctx && ctx.services && ctx.services.kernelMethod;
    if (input.notes || input.file) {
      const got = await readNotes(ctx, input);
      if (!got.ok) return got;
      const text = got.text.trim();
      if (!text) return fail("The notes are empty.");
      const own = O.parseOutline(text);
      const structured = /^\s{0,3}#{1,6}\s|^\s*(?:slide|स्लाइड)\s*\d+/im.test(text);
      const right = !count || own.slides.length === count;
      // Notes that already are an outline stay the owner's words. Loose ones are only shaped by a model when one may.
      if ((structured && right) || typeof kernel !== "function" || text.length > MAX_TEXT)
        return { ok: true, ...own, by: "notes" };
      const made = await ask(
        kernel,
        tell("Turn these notes into a presentation. Keep to what they say."),
        text,
      );
      const shaped = made.ok ? O.parseOutline(made.text) : null;
      return shaped && shaped.slides.length
        ? { ok: true, ...shaped, by: "model" }
        : { ok: true, ...own, by: "notes" };
    }
    if (!String(input.topic || "").trim()) return fail("Give a topic, or your notes.");
    const made = await ask(
      kernel,
      tell("The input is a topic. Plan a presentation about it."),
      String(input.topic),
    );
    if (!made.ok)
      return fail(
        `A topic needs a model to write the slides. ${made.error}`,
        made.needsKernel ? { needsKernel: true } : {},
      );
    const shaped = O.parseOutline(made.text);
    if (!shaped.slides.length)
      return fail("The model did not give a usable plan. Try again, or give notes.");
    return { ok: true, ...shaped, title: shaped.title || String(input.topic).trim(), by: "model" };
  }

  async function outline(input, ctx) {
    if (input.probe) return { ok: true, probe: true, ready: true };
    const got = await plan(input, ctx);
    if (!got.ok) return got;
    if (!got.slides.length) return fail("There is nothing in the notes to make slides from.");
    const text = O.toText(got);
    return {
      ok: true,
      title: got.title,
      slides: got.slides,
      count: got.slides.length,
      by: got.by,
      text,
      answer: `${plural(got.slides.length, "slide")}${got.title ? ` for "${got.title}"` : ""}${got.by === "model" ? ", written by the model: check the facts" : ""}. Say "make the deck" to save it.\n${text}`,
    };
  }

  async function make_deck(input, ctx) {
    const theme = String(input.theme || "blue").toLowerCase();
    if (!THEMES.includes(theme) && !/^#?[0-9a-f]{6}$/.test(theme))
      return fail(`The theme is ${THEMES.join(", ")} or a colour such as #0F766E.`);
    let made;
    if (Array.isArray(input.slides) && input.slides.length)
      made = { title: String(input.title || ""), slides: input.slides, by: "slides" };
    else {
      made = await plan(input, ctx);
      if (!made.ok) return made;
      if (!made.slides.length) return fail("There is nothing in the notes to make slides from.");
      if (input.title) made.title = String(input.title);
    }
    const rt = runtime(ctx);
    const slides = [];
    for (const [i, slide] of made.slides.entries()) {
      if (!slide || typeof slide !== "object")
        return fail(`Slide ${i + 1} needs a title and bullets.`);
      const row = {
        title: String(slide.title || ""),
        bullets: Array.isArray(slide.bullets) ? slide.bullets.map(String) : [],
        notes: String(slide.notes || ""),
      };
      if (slide.image) {
        const image = rt.resolveRead(scope(ctx, input), String(slide.image));
        if (!image.ok) return image;
        if (!fs.existsSync(image.path)) return fail(`${slide.image} was not found.`);
        row.image = image.path;
      }
      slides.push(row);
    }
    const name =
      (made.title || slides[0].title || "Presentation")
        .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80)
        .replace(/[\ud800-\udbff]$/, "")
        .replace(/[. ]+$/, "")
        // Windows keeps these names for devices, with any ending.
        .replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, "$1 slides") || "Presentation";
    const given = input.out ? String(input.out) : path.join("documents", `${name}.pptx`);
    const out = path.extname(given).toLowerCase() === ".pptx" ? given : `${given}.pptx`;
    const to = rt.outputPath(scope(ctx, input), "", { out, overwrite: input.overwrite === true });
    if (!to.ok) return to;
    if (isOpen(to.path))
      return fail(`${path.basename(to.path)} is open in PowerPoint. Close it there first.`);
    if (input.probe) return { ok: true, probe: true, ready: true, file: to.path };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-slides-"));
    try {
      const copy = path.join(dir, "new.pptx");
      const done = await python(ctx, {
        op: "make",
        title: made.title,
        subtitle: input.subtitle || "",
        theme,
        slides,
        out: copy,
      });
      if (!done || !done.ok) return done || fail("The presentation could not be made.");
      const seen = await python(ctx, { op: "read", path: copy });
      if (!seen || !seen.ok || seen.count !== done.slides)
        return fail("The presentation could not be read back, so it was not saved.");
      if (input.overwrite !== true && fs.existsSync(to.path)) return appeared(to.path);
      save(to.path, fs.readFileSync(copy));
      return {
        ok: true,
        file: to.path,
        count: done.slides,
        titles: seen.slides.map((s) => s.title),
        by: made.by,
        answer: `A deck of ${plural(done.slides, "slide")} is saved as ${path.basename(to.path)}${done.split ? `; ${plural(done.split, "slide")} more than planned, so the text stays readable` : ""}.${made.by === "model" ? " The model wrote it: check the facts." : ""}`,
      };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async function read_deck(input, ctx) {
    const deck = deckAt(ctx, input, input.path);
    if (!deck.ok) return deck;
    if (input.probe) return { ok: true, probe: true, ready: true };
    const got = await python(ctx, { op: "read", path: deck.path });
    if (!got || !got.ok) return got || fail("The presentation could not be read.");
    const slides = input.slide ? got.slides.filter((s) => s.number === input.slide) : got.slides;
    if (!slides.length) return fail(`There is no slide ${input.slide}; the deck has ${got.count}.`);
    const words = slides
      .map((s) => [s.title, ...s.bullets, ...(s.otherText || []), s.notes || ""].join(" "))
      .join(" ")
      .split(/\s+/)
      .filter(Boolean).length;
    return {
      ok: true,
      count: got.count,
      shape: got.shape,
      words,
      slides,
      answer: input.slide
        ? `Slide ${input.slide}: ${slides[0].title || "no title"}. ${slides[0].bullets.map((b) => b.trim()).join("; ")}`.trim()
        : `${plural(got.count, "slide")}: ${slides.map((s) => `${s.number}. ${s.title || "no title"}`).join("; ")}.`,
    };
  }

  /** An edit of one deck: resolves it, runs the job and says what happened. */
  const editing =
    (build, say, check = sameCount) =>
    async (input, ctx) => {
      const deck = deckAt(ctx, input, input.path);
      if (!deck.ok) return deck;
      const job = build(input);
      if (job.error) return fail(job.error);
      const got = await change(ctx, input, deck.path, job, check);
      if (!got.ok || got.probe) return got;
      return answer(got, say(got, input));
    };

  const edit_slide = editing(
    (input) =>
      input.title === undefined && input.bullets === undefined
        ? { error: "Say what changes: the title or the bullets." }
        : { op: "edit", slide: input.slide, title: input.title, bullets: input.bullets },
    (got) => `Slide ${got.slide}: new ${got.changed.join(" and ")}.`,
  );

  const add_slide = editing(
    (input) => ({
      op: "add",
      title: input.title,
      bullets: input.bullets,
      notes: input.speakerNotes,
      after: input.after,
    }),
    (got, input) => `"${input.title}" is now slide ${got.slide} of ${got.count}.`,
  );

  const remove_slide = editing(
    (input) => ({ op: "remove", slides: input.slides }),
    (got) =>
      `Removed ${got.removed.map((r) => `slide ${r.slide}${r.title ? ` (${r.title})` : ""}`).join(", ")}; ${plural(got.count, "slide")} left.`,
  );

  const reorder = editing(
    (input) => {
      if (input.order && input.order.length) return { op: "reorder", order: input.order };
      if (input.slide && input.to) return { op: "reorder", slide: input.slide, to: input.to };
      return { error: "Say which slide goes where (slide and to), or the whole order." };
    },
    (got, input) =>
      `${input.order && input.order.length ? `The new order is ${got.seen.slides.map((s) => s.title || "no title").join("; ")}` : `Slide ${input.slide} is now slide ${input.to}`}.${got.sectionsRemoved ? " The section names were removed, because the slides no longer follow them." : ""}`,
  );

  const replace_text = editing(
    (input) => ({
      op: "replace",
      find: input.find,
      replace: input.replace,
      matchCase: input.matchCase,
      notes: input.speakerNotes !== false,
    }),
    (got, input) =>
      `"${input.find}" was replaced ${plural(got.replaced, "time")} on ${got.slides.length === 1 ? "slide" : "slides"} ${got.slides.map((s) => s.slide).join(", ")}.`,
  );

  const set_notes = editing(
    (input) => ({ op: "notes", slide: input.slide, text: input.text, append: input.append }),
    (got, input) =>
      `The speaker notes of slide ${got.slide} are ${String(input.text).trim() ? (got.had && !input.append ? "replaced" : "saved") : "cleared"}.`,
  );

  async function merge_decks(input, ctx) {
    const list = Array.isArray(input.paths) ? input.paths : [];
    if (list.length < 2) return fail("Give at least two presentations, in order.");
    const decks = [];
    for (const wanted of list) {
      const deck = deckAt(ctx, input, wanted);
      if (!deck.ok) return deck;
      decks.push(deck.path);
    }
    if (!input.out) return fail("Give a name for the joined presentation.");
    const got = await change(ctx, input, decks[0], { op: "merge", paths: decks }, sameCount);
    if (!got.ok || got.probe) return got;
    const notes = [
      got.notes.includes("size")
        ? "The decks have different slide shapes, so look at the later slides."
        : "",
      got.notes.includes("comments") ? "Review comments were not copied." : "",
    ]
      .filter(Boolean)
      .join(" ");
    return answer(
      got,
      `Joined ${decks.map((d, i) => `${path.basename(d)} (${got.from[i]})`).join(" + ")}: ${plural(got.count, "slide")}, each with its own design.${notes ? ` ${notes}` : ""}`,
    );
  }

  async function extract_images(input, ctx) {
    const deck = deckAt(ctx, input, input.path);
    if (!deck.ok) return deck;
    const stem = path.basename(deck.path, path.extname(deck.path));
    const folder = runtime(ctx).resolveWrite(
      scope(ctx, input),
      input.folder ? String(input.folder) : path.join(path.dirname(deck.path), `${stem}-images`),
    );
    if (!folder.ok) return folder;
    if (input.probe) return { ok: true, probe: true, ready: true, folder: folder.path };
    const look = await python(ctx, { op: "images", path: deck.path, folder: folder.path });
    if (!look || !look.ok) return look || fail("The presentation could not be read.");
    if (!look.count)
      return {
        ok: true,
        count: 0,
        images: [],
        answer: `There are no pictures in ${path.basename(deck.path)}.`,
      };
    const there = look.images.find((row) => fs.existsSync(path.join(folder.path, row.file)));
    if (there && !input.overwrite)
      return fail(`${there.file} already exists there. Say overwrite, or give another folder.`, {
        exists: true,
      });
    const got = await python(ctx, {
      op: "images",
      path: deck.path,
      folder: folder.path,
      write: true,
      overwrite: input.overwrite === true,
    });
    if (!got || !got.ok) return got || fail("The pictures could not be saved.");
    return {
      ok: true,
      folder: folder.path,
      count: got.count,
      images: got.images,
      answer: `${plural(got.count, "picture")} saved in ${path.basename(folder.path)}.`,
    };
  }

  async function export_pdf(input, ctx) {
    const deck = deckAt(ctx, input, input.path);
    if (!deck.ok) return deck;
    const read = await python(ctx, { op: "read", path: deck.path });
    if (!read || !read.ok) return read || fail("The presentation could not be read.");
    const given = input.out ? String(input.out) : deck.path.replace(/\.[^.]+$/, ".pdf");
    const out = /\.pdf$/i.test(given) ? given : `${given}.pdf`;
    // LibreOffice, its private profile and the folder rules live in the Format Converter.
    const convert = deps.convert || require("../format-convert/index.cjs");
    const got = await convert.run(
      {
        action: "document",
        path: deck.path,
        to: "pdf",
        out,
        overwrite: input.overwrite === true,
        root: rootOf(ctx, input) || undefined,
        ...(input.probe ? { probe: true } : {}),
      },
      ctx,
    );
    if (!got.ok || got.probe) return got;
    const hidden = read.slides.filter((s) => s.hidden).length;
    return {
      ok: true,
      file: got.file,
      slides: read.count - hidden,
      ...(hidden ? { hidden } : {}),
      answer: `${plural(read.count - hidden, "slide")} saved as ${path.basename(got.file)}${hidden ? `; ${plural(hidden, "hidden slide")} left out` : ""}. LibreOffice draws it, so a font this PC does not have can look different.`,
    };
  }

  const ACTIONS = {
    outline,
    make_deck,
    read_deck,
    edit_slide,
    add_slide,
    remove_slide,
    reorder,
    replace_text,
    set_notes,
    merge_decks,
    extract_images,
    export_pdf,
  };

  /** run({ action, ...params }, ctx) — one toolkit, many actions. */
  async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
      return fail(
        `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
      );
    try {
      return await ACTIONS[name](params, ctx || {});
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  }

  return { run, actions: Object.keys(ACTIONS) };
}

const shipped = create();

module.exports = { run: shipped.run, actions: shipped.actions, create };

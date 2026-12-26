/**
 * FRIDAY · collections by chat and voice
 *
 * Lists, explains, makes, fills, asks, gives, marks, reads again, renames and removes the owner's collections from one
 * line in English, Hinglish or Hindi (collection-commands.ts reads it). Every answer says what really happened: the
 * change is made first, then reported. A removal asks for a yes; every change can be taken back with "undo".
 */
import {
  collections,
  type Collection,
  type CollectionAnswer,
  type CollectionTarget,
} from "../collections";
import { library } from "../library-engine";
import { projectWorkspaces } from "../project-workspace-engine";
import {
  parseCollectionCommand,
  resolveCollection,
  type CollectionCommand,
  type CollectionTargetWord,
} from "./collection-commands";
import { askCollections, collectionRoute, evidenceOf, shownPassages } from "./collection-evidence";
import type { SectionOptions, SectionResult } from "./section-managers";
import { capabilityHost, resolveTool, type ToolManagementResult } from "./tool-manager";

type Kind = ToolManagementResult["kind"];
const say = (
  kind: Kind,
  ok: boolean,
  text: string,
  more: Partial<SectionResult> = {},
): SectionResult => ({ handled: true, kind, ok, text, about: "collection", ...more });

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const open = (row: { id: string; name: string }) => ({
  label: `Open ${row.name}`,
  route: collectionRoute(row.id),
});
const PAGE = { label: "Open Collections", route: "/library?section=collections" };
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** "chat, the Research agent and the project Labour app". */
export const targetName = (to: CollectionTarget): string =>
  to.kind === "chat" ? "chat" : `the ${to.kind} ${to.name || to.id}`;
const joined = (parts: string[]) =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

function oneLine(row: Collection): string {
  const bits = [
    row.sources.length ? count(row.sources.length, "source") : "empty",
    row.files ? count(row.files, "file") : "",
    row.keepsLocal ? "stays on this PC" : "",
    row.given.length ? `given to ${joined(row.given.map(targetName))}` : "",
    row.problems ? `${row.problems} could not be read` : "",
  ].filter(Boolean);
  return `${row.name}: ${bits.join(", ")}`;
}

function describe(row: Collection): string {
  const lines = [
    sentence(oneLine(row)),
    row.about,
    ...row.sources.slice(0, 8).map((source) => {
      const state =
        source.state === "problem"
          ? `not read: ${source.read?.error}`
          : source.state === "new"
            ? "not read yet"
            : [count(source.read?.files ?? 0, "file"), source.read?.note]
                .filter(Boolean)
                .join(", ");
      return `• ${source.title} (${source.kind === "web" ? "web page" : source.kind === "library" ? "Library file" : source.kind}${source.private ? ", private" : ""}): ${state}`;
    }),
    row.sources.length > 8 ? `and ${row.sources.length - 8} more` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

const HELP =
  'A collection is a named set of your files, folders and web pages. Say "create a collection called Home papers", then "add D:\\Bills to the Home papers collection". Ask it with "ask the Home papers collection how much the last bill was". Give it to chat, a project, an agent, a skill or a workflow, and it is used there by itself. Mark it private and it is only read on this PC. When a file changes, it is read again before the answer.';

/* ------------------------------------------------------------- what is meant */

/** The agent, skill, workflow or project he named, or the sentence that says it was not found. */
async function targetOf(to: CollectionTargetWord): Promise<CollectionTarget | string> {
  if (to.kind === "chat") return { kind: "chat", id: "" };
  if (to.kind === "project") {
    const rows = projectWorkspaces.list();
    const found = to.name ? resolveCollection(to.name, rows) : projectWorkspaces.active();
    return found
      ? { kind: "project", id: found.id, name: found.name }
      : to.name
        ? `I have no project called ${to.name}.`
        : "No project is active. Say which one.";
  }
  if (!to.name) return `Say which ${to.kind} gets it.`;
  const host = await capabilityHost(`${to.kind}s`);
  const match = resolveTool(to.name, await host.list(), true);
  if ("tool" in match) return { kind: to.kind, id: match.tool.id, name: match.tool.name };
  return "candidates" in match
    ? `More than one ${to.kind} fits "${to.name}": ${match.candidates.map((row) => row.name).join(", ")}. Say the full name.`
    : `I have no ${to.kind} called ${to.name}.`;
}

/** What he wants added, as a place: a path or address as it is, or the Library file with that name. */
function sourceOf(what: string): string {
  if (/^(?:https?:\/\/|[a-z]:[\\/]|[\\/~])/i.test(what)) return what;
  const name = what.toLowerCase();
  const items = library.list();
  const found =
    items.find((row) => row.name.toLowerCase() === name) ??
    (items.filter((row) => row.name.toLowerCase().includes(name)).length === 1
      ? items.find((row) => row.name.toLowerCase().includes(name))
      : undefined);
  return found?.id ?? what;
}

const addedLine = (answer: CollectionAnswer): string =>
  [
    answer.added?.length ? `Added ${joined(answer.added.map((row) => row.title))}.` : "",
    ...(answer.refused ?? []).map((row) => `Not added, ${row.what}: ${sentence(row.error)}`),
  ]
    .filter(Boolean)
    .join(" ");

/** Reads what was just added, so the first question finds it, and says what came out. */
async function readNow(id: string, added: { id: string }[]): Promise<string> {
  if (!added.length) return "";
  const read = await collections.refresh({ id, sources: added.map((row) => row.id) });
  const row = collections.getSnapshot().items.find((item) => item.id === id);
  if (!row) return "";
  const failed = "failed" in read ? (read.failed ?? []) : [];
  const own = row.sources.filter((source) => added.some((item) => item.id === source.id));
  const files = own.reduce((sum, source) => sum + (source.read?.files ?? 0), 0);
  return [
    files ? `${count(files, "file")} read.` : "",
    own.some((source) => source.read?.private)
      ? "There are private details in it, so it is only used on this PC."
      : "",
    ...failed.map((item) => `${item.title} could not be read: ${sentence(item.error)}`),
  ]
    .filter(Boolean)
    .join(" ");
}

const undoing =
  (op: Parameters<typeof collections.change>[0], input: Record<string, unknown>, text: string) =>
  async () => {
    const back = await collections.change(op, input);
    return back.ok
      ? { ok: true, text }
      : { ok: false, text: `That could not be taken back: ${back.error}` };
  };

/* ---------------------------------------------------------------------- work */

/** The removal that waits for his yes. */
let toRemove: { id: string; name: string } | null = null;
const YES =
  /^\s*(?:yes|yeah|yep|ok(?:ay)?|sure|do it|go ahead|haan?|ha|ji|kar do|hata do|theek hai|हाँ|हां|जी|कर दो|हटा दो|ठीक है)[\s.!।]*$/iu;

async function answerFrom(
  rows: Collection[],
  question: string,
  options: SectionOptions,
): Promise<SectionResult> {
  // One he named, or all of his own together.
  const row =
    rows.length === 1
      ? rows[0]!
      : {
          name: "your collections",
          sources: rows.flatMap((item) => item.sources),
          files: rows.reduce((sum, item) => sum + item.files, 0),
        };
  const where = "id" in row ? open(row) : PAGE;
  if (!row.sources.length)
    return say(
      "run",
      false,
      `${row.name} is empty. Say "add D:\\folder to the ${row.name} collection" first.`,
      { links: [where] },
    );
  const found = await askCollections(
    question,
    rows.map((item) => item.id),
  );
  if (!found.ok)
    return say(
      "run",
      false,
      `I could not look in ${row.name}: ${sentence(found.error ?? "no answer")}`,
    );
  const trouble = found.problems.length
    ? ` ${joined(found.problems.map((item) => item.title))} could not be read.`
    : "";
  if (!found.passages.length)
    return say(
      "run",
      true,
      `Nothing in ${row.name} speaks of that. I looked in ${count(row.files, "file")}.${trouble}`,
      { links: [where] },
    );
  const { evidence, sensitive, links } = evidenceOf(found.passages);
  const best = found.passages[0]!;
  return say(
    "run",
    true,
    `From the owner's ${rows.length === 1 ? `collection "${row.name}"` : "collections"}.${trouble}\nThe question: ${question}\n${evidence}`,
    {
      toolOutput: true,
      shown: `From ${row.name}:\n\n${shownPassages(found.passages)}`,
      spoken: sensitive
        ? `I found it in ${best.title}. It is private, so I put it on the screen.`
        : `${best.title} says: ${best.text
            .replace(/[#*_|]+/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, options.voice ? 240 : 400)}`,
      ...(sensitive ? { sensitive: true } : {}),
      links,
    },
  );
}

async function carryOut(
  command: CollectionCommand,
  options: SectionOptions,
): Promise<SectionResult> {
  const { items, removed, starters } = collections.getSnapshot();
  const rowOf = (id: string) => items.find((row) => row.id === id)!;
  switch (command.op) {
    case "help":
      return say("describe", true, HELP, { links: [PAGE] });
    case "starters":
      return say(
        "list",
        true,
        `Ready-made collections: ${starters.map((row) => `${row.name}${row.used ? " (you have it)" : ""}`).join(", ")}. Say "create a collection called ${starters.find((row) => !row.used)?.name ?? "Home papers"}" and I help you find the files for it.`,
        { links: [PAGE] },
      );
    case "list": {
      const own = items.filter((row) => !row.builtIn);
      const guide = items.find((row) => row.builtIn);
      if (!own.length)
        return say(
          "list",
          true,
          `You have no collection of your own yet.${guide ? ` ${guide.name} comes with the app.` : ""} Say "create a collection called Home papers", or ask for the ready-made collections.`,
          { links: [PAGE] },
        );
      return say(
        "list",
        true,
        `You have ${count(own.length, "collection")}${guide ? ", and the FRIDAY guide" : ""}.\n${own
          .slice(0, 20)
          .map((row) => `• ${oneLine(row)}`)
          .join("\n")}${own.length > 20 ? `\nand ${own.length - 20} more` : ""}`,
        {
          spoken: `You have ${count(own.length, "collection")}: ${joined(own.slice(0, 6).map((row) => row.name))}${own.length > 6 ? " and more" : ""}.`,
          links: [PAGE],
        },
      );
    }
    case "refresh-all": {
      const read = await collections.refresh({});
      if (!read.ok) return say("update-all", false, `I could not read them again: ${read.error}`);
      const failed = "failed" in read ? (read.failed ?? []) : [];
      return say(
        "update-all",
        !failed.length,
        `${count(("read" in read && read.read) || 0, "source")} read again.${failed.length ? ` Not read: ${failed.map((row) => `${row.title} (${row.error})`).join("; ")}` : ""}`,
        { links: [PAGE] },
      );
    }
    case "unknown":
      return say(
        "describe",
        false,
        `There is no collection called ${command.name}. ${items.length ? `You have ${joined(items.map((row) => row.name))}.` : ""} Say "create a collection called ${command.name}" to make it.`,
        { links: [PAGE] },
      );
    case "create": {
      const starter = starters.find((row) => row.name.toLowerCase() === command.name.toLowerCase());
      const made = await collections.change("create", {
        name: command.name,
        sources: command.sources.map(sourceOf),
        ...(starter ? { starter: starter.id } : {}),
        ...(command.private ? { private: true } : {}),
      });
      if (!made.ok || !made.item)
        return say("create", false, sentence(made.error ?? "It was not made"));
      const read = await readNow(made.item.id, made.added ?? []);
      const text = [
        `Made the collection ${made.item.name}${made.item.private ? ", kept on this PC" : ""}.`,
        addedLine(made),
        read,
        made.added?.length
          ? ""
          : `It is empty: say "add D:\\folder to the ${made.item.name} collection", or "find files for the ${made.item.name} collection".`,
      ];
      return say("create", true, text.filter(Boolean).join(" "), {
        links: [open(made.item)],
        undo: undoing(
          "remove",
          { id: made.item.id },
          `The collection ${made.item.name} is gone again.`,
        ),
      });
    }
    case "restore": {
      const gone = removed.find((row) => row.id === command.name);
      if (!gone)
        return say(
          "rollback",
          false,
          `I have no removed collection called ${command.name}.${removed.length ? ` Removed ones: ${joined(removed.map((row) => row.name))}.` : ""}`,
        );
      const back = await collections.change("restore", { id: gone.id });
      return back.ok
        ? say("rollback", true, `${gone.name} is back, as it was.`, { links: [open(gone)] })
        : say("rollback", false, sentence(back.error ?? "It could not be brought back"));
    }
    case "ask":
      return answerFrom([rowOf(command.id)], command.question, options);
    case "ask-all": {
      const own = items.filter((row) => !row.builtIn && row.sources.length);
      if (own.length) return answerFrom(own, command.question, options);
      return say(
        "run",
        false,
        'You have no collection with files in it yet. Say "create a collection called Home papers" to start one.',
        { links: [PAGE] },
      );
    }
    case "show": {
      const row = rowOf(command.id);
      return say("describe", true, describe(row), {
        spoken: sentence(oneLine(row)),
        links: [open(row)],
        ...(row.questions.length
          ? {
              chips: row.questions.slice(0, 2).map((question) => ({
                label: question,
                prompt: `ask the ${row.name} collection: ${question}`,
              })),
            }
          : {}),
      });
    }
    case "open":
      return say("open", true, `${rowOf(command.id).name} is on its page.`, {
        links: [open(rowOf(command.id))],
      });
    case "refresh": {
      const row = rowOf(command.id);
      if (!row.sources.length)
        return say("update", false, `${row.name} is empty, so there is nothing to read.`, {
          links: [open(row)],
        });
      const read = await collections.refresh({ id: row.id });
      if (!read.ok)
        return say(
          "update",
          false,
          `${row.name} could not be read again: ${sentence(read.error ?? "no answer")}`,
        );
      const now = collections.getSnapshot().items.find((item) => item.id === row.id) ?? row;
      const failed = "failed" in read ? (read.failed ?? []) : [];
      return say(
        "update",
        !failed.length,
        `${row.name} was read again: ${count(now.files, "file")}.${failed.length ? ` Not read: ${failed.map((item) => `${item.title} (${item.error})`).join("; ")}` : ""}`,
        { links: [open(row)] },
      );
    }
    case "find": {
      const row = rowOf(command.id);
      const found = await collections.suggest({ id: row.id });
      const list = "found" in found ? (found.found ?? []) : [];
      if (!found.ok) return say("list", false, sentence(found.error ?? "I could not look"));
      if (!list.length)
        return say(
          "list",
          true,
          `I found no file whose name fits ${row.name} in Documents, Downloads, Desktop or the Library.`,
          { links: [open(row)] },
        );
      return say(
        "list",
        true,
        `${count(list.length, "file")} may belong in ${row.name}, by name only; nothing was read or added:\n${list
          .slice(0, 10)
          .map((item) => `• ${item.name} (${item.folder})`)
          .join(
            "\n",
          )}${list.length > 10 ? `\nand ${list.length - 10} more` : ""}\nOpen the collection and press Find my files to tick the ones you want.`,
        {
          spoken: `${count(list.length, "file")} may belong in ${row.name}. Tick the ones you want on its page.`,
          links: [open(row)],
        },
      );
    }
    case "rename": {
      const row = rowOf(command.id);
      const done = await collections.change("update", { id: row.id, name: command.name });
      return done.ok
        ? say("edit", true, `${row.name} is now called ${done.item?.name ?? command.name}.`, {
            links: [open(done.item ?? row)],
            undo: undoing(
              "update",
              { id: row.id, name: row.name },
              `It is called ${row.name} again.`,
            ),
          })
        : say("edit", false, sentence(done.error ?? "It was not renamed"));
    }
    case "add": {
      const row = rowOf(command.id);
      const done = await collections.change("add", {
        id: row.id,
        sources: command.what.map(sourceOf),
      });
      if (!done.ok)
        return say(
          "edit",
          false,
          `Nothing was added to ${row.name}: ${sentence(done.error ?? "no answer")}`,
          { links: [open(row)] },
        );
      const read = await readNow(row.id, done.added ?? []);
      return say("edit", true, `${addedLine(done)} ${read}`.trim(), {
        links: [open(row)],
        undo: undoing(
          "drop",
          { id: row.id, sources: done.added?.map((item) => item.id) },
          `It is out of ${row.name} again.`,
        ),
      });
    }
    case "drop": {
      const row = rowOf(command.id);
      const wanted = command.what.map((what) => what.toLowerCase());
      const out = row.sources.filter((source) =>
        wanted.some(
          (what) =>
            source.title.toLowerCase() === what ||
            source.ref.toLowerCase() === what ||
            source.title.toLowerCase().includes(what),
        ),
      );
      if (!out.length)
        return say(
          "edit",
          false,
          `${joined(command.what)} is not in ${row.name}. It holds ${joined(row.sources.map((source) => source.title)) || "nothing"}.`,
          { links: [open(row)] },
        );
      if (out.length > wanted.length)
        return say(
          "edit",
          false,
          `More than one fits: ${joined(out.map((source) => source.title))}. Say the full name.`,
          { links: [open(row)] },
        );
      const done = await collections.change("drop", {
        id: row.id,
        sources: out.map((source) => source.id),
      });
      return done.ok
        ? say(
            "edit",
            true,
            `Took ${joined(out.map((source) => source.title))} out of ${row.name}. The file itself was not touched.`,
            {
              links: [open(row)],
              undo: undoing(
                "add",
                {
                  id: row.id,
                  sources: out.map(({ kind, ref, title, private: mark }) => ({
                    kind,
                    ref,
                    title,
                    private: mark,
                  })),
                },
                `It is back in ${row.name}.`,
              ),
            },
          )
        : say("edit", false, sentence(done.error ?? "It was not taken out"));
    }
    case "mark": {
      const row = rowOf(command.id);
      const source = command.what
        ? row.sources.find((item) => item.title.toLowerCase().includes(command.what!.toLowerCase()))
        : undefined;
      if (command.what && !source)
        return say("edit", false, `${command.what} is not in ${row.name}.`, { links: [open(row)] });
      const done = source
        ? await collections.change("mark", {
            id: row.id,
            source: source.id,
            private: command.private,
          })
        : await collections.change("update", { id: row.id, private: command.private });
      if (!done.ok) return say("edit", false, sentence(done.error ?? "The mark was not changed"));
      const what = source?.title ?? row.name;
      const still =
        !command.private &&
        (source
          ? source.read?.private
          : row.sources.some((item) => item.private || item.read?.private));
      return say(
        "edit",
        true,
        command.private
          ? `${what} is private now: only a model on this PC reads it.`
          : `${what} is not marked private any more.${still ? " Parts with private details in them still stay on this PC." : " A cloud model may read it when you ask about it."}`,
        {
          links: [open(row)],
          undo: source
            ? undoing(
                "mark",
                { id: row.id, source: source.id, private: source.private },
                "The mark is as it was.",
              )
            : undoing("update", { id: row.id, private: row.private }, "The mark is as it was."),
        },
      );
    }
    case "give":
    case "take": {
      const row = rowOf(command.id);
      const to = await targetOf(command.to);
      if (typeof to === "string") return say("edit", false, to, { links: [open(row)] });
      const done = await collections.change(command.op, { id: row.id, to });
      if (!done.ok)
        return say(
          "edit",
          false,
          command.op === "take"
            ? `${row.name} is not given to ${targetName(to)}.`
            : sentence(done.error ?? "It was not given"),
        );
      const uses =
        to.kind === "chat"
          ? "I look in it on every question here and by voice, and use it when it fits."
          : to.kind === "project"
            ? "It is used while that project is the active one."
            : `It is used when ${targetName(to)} runs.${row.keepsLocal && to.kind !== "skill" ? " Its private parts are left out there." : ""}`;
      return say(
        "edit",
        true,
        command.op === "give"
          ? `${row.name} is given to ${targetName(to)}. ${uses}`
          : `${row.name} is taken back from ${targetName(to)}.`,
        {
          links: [open(row)],
          undo: undoing(
            command.op === "give" ? "take" : "give",
            { id: row.id, to },
            command.op === "give" ? `${row.name} is taken back.` : `${row.name} is given again.`,
          ),
        },
      );
    }
    case "remove": {
      const row = rowOf(command.id);
      toRemove = { id: row.id, name: row.name };
      return say(
        "remove",
        true,
        `Remove the collection ${row.name}${row.given.length ? ` (given to ${joined(row.given.map(targetName))})` : ""}? Your files stay where they are, and it can be brought back. Say yes to remove it.`,
        { asks: true, chips: [{ label: "Yes, remove it", prompt: "yes" }], links: [open(row)] },
      );
    }
  }
}

export const collectionManager = {
  async manage(line: string, options: SectionOptions): Promise<SectionResult | null> {
    toRemove = null;
    const items = await collections.ready();
    const { supported, removed, error } = collections.getSnapshot();
    const command = parseCollectionCommand(line, items, removed);
    if (!command) return null;
    if (command.op !== "help" && !supported)
      return say(
        "list",
        false,
        "Collections are kept by the desktop app. Open FRIDAY on your PC to use them.",
      );
    if (error && command.op !== "help")
      return say("list", false, `I could not read your collections: ${sentence(error)}`);
    return carryOut(command, options);
  },
  async answer(line: string): Promise<SectionResult | null> {
    const asked = toRemove;
    toRemove = null;
    if (!asked || !YES.test(line)) return null;
    const done = await collections.change("remove", { id: asked.id });
    return done.ok
      ? say(
          "remove",
          true,
          `The collection ${asked.name} is removed. Your files are where they were.`,
          {
            links: [PAGE],
            undo: undoing("restore", { id: asked.id }, `${asked.name} is back, as it was.`),
          },
        )
      : say("remove", false, sentence(done.error ?? "It was not removed"));
  },
};

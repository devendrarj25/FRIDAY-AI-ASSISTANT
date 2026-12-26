/**
 * FRIDAY · the prompt library in chat and voice
 *
 * Carries out what prompt-commands.ts read, on the same library the Prompts tab shows (prompt-library.ts): list, find,
 * say what one does, use, save, write a new one, change, rename, pin, hide, delete, make a skill of it, export, import.
 * Using one hands the turn back with the filled request; the text or file it works on goes beside it as data. A value
 * that is missing is asked for, one at a time, and the owner's next line is the answer. Every change can be undone.
 */
import type { Attachment } from "../attachments";
import { copyText } from "../clipboard";
import { kernelApi } from "../kernel-api";
import { bringSkillMd } from "../self/skill-keep";
import {
  byUse,
  promptAsSkill,
  promptLibrary,
  promptTurn,
  readPrompts,
  searchPrompts,
  textMaterial,
  type PromptLibrary,
  type SavedPrompt,
} from "../prompt-library";
import { parsePromptCommand, pathIn, type PromptCommand } from "./prompt-commands";
import type { SectionOptions, SectionResult } from "./section-managers";
import { invokeSkill } from "./skill-forge";
import { folded, namedRow, nameSaid, ordered, plain } from "./section-words";
import { invokeToolPack } from "./tool-forge";
import { withDeadline } from "./turn-timing";

export const PROMPTS_ROUTE = "/skills?section=prompts";
const LINK = { label: "Open Prompts", route: PROMPTS_ROUTE };
const UNDO = [{ label: "Undo", prompt: "undo" }];
/** Prompts named in one answer. */
const LISTED = 12;
/** How long a model may write a new prompt; a spoken turn does not wait as long. */
const WRITE_MS = 45_000;
const WRITE_VOICE_MS = 12_000;

type Reply = Omit<SectionResult, "handled" | "about">;
const say = (reply: Reply): SectionResult => ({
  handled: true,
  about: "prompt",
  links: [LINK],
  ...reply,
});
const no = (text: string, kind: SectionResult["kind"] = "list"): SectionResult =>
  say({ kind, ok: false, text });

const openAt = (prompt: Pick<SavedPrompt, "id" | "name">) => ({
  label: `Open ${prompt.name}`,
  route: `${PROMPTS_ROUTE}&prompt=${encodeURIComponent(prompt.id)}`,
});
const namesOf = (prompt: SavedPrompt) => [prompt.name, ...prompt.names, prompt.keyword, prompt.id];
const namedAll = (prompts: readonly SavedPrompt[]) =>
  prompts.map((prompt) => ({ one: "prompt", name: prompt.name }));
const slash = (prompt: SavedPrompt) => (prompt.keyword ? ` (/${prompt.keyword})` : "");
const listed = (prompts: readonly SavedPrompt[]) =>
  prompts
    .map((prompt) => `- ${prompt.name}${slash(prompt)}: ${prompt.about || "yours"}`)
    .join("\n");

type Found = { prompt: SavedPrompt } | { result: SectionResult | null };

/** The prompt a name means, or the answer; null when the words name no prompt and may be about something else. */
function find(library: PromptLibrary, target: string, kind: SectionResult["kind"]): Found {
  const rows = namedRow(library.prompts, target, namesOf);
  if (rows.length === 1 || (rows[0] && plain(rows[0].name) === plain(target)))
    return { prompt: rows[0]! };
  if (rows.length)
    return {
      result: say({
        kind,
        ok: false,
        text: `${rows.length} prompts fit “${target}”:\n${listed(rows.slice(0, 6))}\nSay the name of one.`,
        chips: rows
          .slice(0, 3)
          .map((row) => ({ label: row.name, prompt: `use the ${row.name} prompt` })),
      }),
    };
  // A long target is a sentence that only happens to hold the word prompt.
  if (target.split(/\s+/).length > 5) return { result: null };
  const near = searchPrompts(library, target).slice(0, 3);
  return {
    result: say({
      kind,
      ok: false,
      text: `No prompt is called “${target}”.${near.length ? ` Near it: ${near.map((row) => row.name).join(", ")}.` : " Say “show my prompts” to see them."}`,
      ...(near.length
        ? { chips: near.map((row) => ({ label: row.name, prompt: `use the ${row.name} prompt` })) }
        : {}),
    }),
  };
}

/* ------------------------------------------------------------ using one */

const needed = (prompt: SavedPrompt) =>
  prompt.fields.filter((field) => field.default === undefined).map((field) => field.name);
/** The words after "/reply" or "for": values of the fields, and the text it works on. Pure. */
export function readValues(
  prompt: SavedPrompt,
  rest: string,
): { fields: Record<string, string>; text: string } {
  const fields: Record<string, string> = {};
  let left = rest.trim();
  // "customer = Ramesh, amount: 5000"; a value ends where the next field starts.
  const byLength = [...prompt.fields].sort((a, b) => b.name.length - a.name.length);
  const heads = byLength.flatMap((field) => {
    const at = new RegExp(
      `(?:^|[,;\\n]\\s*|\\s)${field.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[=:]\\s*`,
      "i",
    ).exec(left);
    return at ? [{ field, from: at.index, to: at.index + at[0].length }] : [];
  });
  heads.sort((a, b) => a.from - b.from);
  if (heads.length) {
    heads.forEach((head, index) => {
      const value = left.slice(head.to, heads[index + 1]?.from ?? left.length);
      const cut =
        prompt.material !== "none" && index === heads.length - 1 ? value.indexOf("\n") : -1;
      fields[head.field.name] = (cut >= 0 ? value.slice(0, cut) : value)
        .replace(/[\s,;]+$/, "")
        .trim();
      if (cut >= 0) left = `${left.slice(0, heads[0]!.from)}\n${value.slice(cut + 1)}`;
      else if (index === heads.length - 1) left = left.slice(0, heads[0]!.from);
    });
    left = left.trim();
  }
  if (!left) return { fields, text: "" };
  const missing = needed(prompt).filter((name) => !fields[name]);
  if (prompt.kind === "prompt" && prompt.material === "text") return { fields, text: left };
  if (missing.length === 1) return { fields: { ...fields, [missing[0]!]: left }, text: "" };
  if (missing.length > 1) {
    const parts = left.split(/\s*[,;\n]\s*/).filter(Boolean);
    // More parts than fields: the last one keeps its commas.
    const values = [
      ...parts.slice(0, missing.length - 1),
      parts.slice(missing.length - 1).join(", "),
    ];
    missing.forEach((name, index) => {
      if (values[index]) fields[name] = values[index]!;
    });
    return { fields, text: "" };
  }
  const first = prompt.fields.find((field) => !fields[field.name]);
  // One short line is what it is about; more than that is the text itself.
  if (first && left.length <= 100 && !left.includes("\n"))
    return { fields: { ...fields, [first.name]: left }, text: "" };
  return { fields, text: left };
}

const COPIED =
  /^(?:(?:what|jo)\s+)?(?:i\s+|maine\s+)?(?:have\s+)?(?:this|that|it|the|my|mere|ye|on)?\s*(?:copied(?:\s+text)?|clipboard(?:\s+(?:text|wala|ka text))?|copy\s+ki(?:ya|a)?(?:\s+hua)?(?:\s+text)?|copy\s*(?:wala|text))\s*(?:us|uss|usi)?\s*(?:par|pe)?$/i;
const LANGUAGE =
  /(?:^|[\s,])(?:(?:in|answer in|reply in)\s+(english|hinglish|hindi)|(english|hinglish|hindi)\s+(?:me|mein|main))(?=$|[\s,.!])/i;

type Pending = {
  prompt: SavedPrompt;
  fields: Record<string, string>;
  material: Attachment[];
  language: string;
  ask: string;
};
let pending: Pending | null = null;

async function readFile(path: string): Promise<{ item: Attachment } | { error: string }> {
  const name = path.split(/[\\/]/).pop() || path;
  try {
    const answer = await invokeSkill("docs.extract", { path }, { trigger: "chat" });
    const value = answer.value as { text?: unknown } | undefined;
    const text = String(value?.text ?? "").trim();
    if (!answer.ok || !text)
      return {
        error: `I could not read ${name}${answer.ok ? "" : `: ${answer.error ?? "it could not be opened"}`}.`,
      };
    return { item: textMaterial(text.slice(0, 200_000), name) };
  } catch (error) {
    return {
      error: `I could not read ${name}: ${error instanceof Error ? error.message : error}.`,
    };
  }
}

async function runFilled(
  prompt: SavedPrompt,
  given: { fields: Record<string, string>; material: Attachment[]; language: string },
  options: SectionOptions,
): Promise<SectionResult> {
  const filled = await promptLibrary.fill({
    id: prompt.id,
    fields: given.fields,
    language: given.language as "" | "english" | "hinglish" | "hindi",
    hasText: given.material.length > 0 || options.attached === true,
  });
  if (!filled.ok) {
    const ask = filled.needsFields?.[0] ?? (filled.needsText ? "text" : "");
    if (!ask)
      return say({ kind: "run", ok: false, text: filled.error || "It could not be filled." });
    pending = { prompt, ...given, ask };
    const more = (filled.needsFields?.length ?? 1) - 1;
    return say({
      kind: "run",
      ok: false,
      asks: true,
      text: filled.needsText
        ? `${prompt.name}: which text? Paste it here, say “what I copied”, or give the path of a file.`
        : `${prompt.name}: ${ask}?${more > 0 ? ` (${more} more after this)` : ""}`,
      chips: filled.needsText
        ? [
            { label: "What I copied", prompt: "what I copied" },
            { label: "Cancel", prompt: "cancel" },
          ]
        : [{ label: "Cancel", prompt: "cancel" }],
      links: [openAt(prompt)],
    });
  }
  void promptLibrary.used(prompt.id);
  if (prompt.kind === "text")
    return say({
      kind: "run",
      ok: true,
      text: `“${prompt.name}” is filled in below. Only you see it.`,
      privateOutput: filled.text ?? "",
      privateLabel: prompt.name,
      links: [openAt(prompt)],
    });
  const turn = promptTurn(filled.text ?? "", given.material);
  return say({
    kind: "run",
    ok: true,
    text: "",
    turn,
  });
}

/** The rest of a line → the values, the text or file, the language; then the prompt runs or asks. */
async function start(
  prompt: SavedPrompt,
  rest: string,
  options: SectionOptions,
): Promise<SectionResult> {
  let words = rest.trim();
  const language = LANGUAGE.exec(words);
  // Only at the end or alone: "in Hindi" inside a pasted text is part of that text.
  const last = language && !words.includes("\n") && words.length < 300 ? language : null;
  if (last)
    words = words
      .replace(last[0], " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  const said = {
    fields: {} as Record<string, string>,
    material: [] as Attachment[],
    language: (last?.[1] ?? last?.[2] ?? "").toLowerCase(),
  };
  const taken = await material(prompt, words);
  if ("error" in taken) return no(taken.error, "run");
  said.material = taken.items;
  const read = readValues(prompt, taken.rest);
  said.fields = read.fields;
  if (read.text) said.material = [...said.material, textMaterial(read.text)];
  return runFilled(prompt, said, options);
}

/** What the words point at: what was copied, or a file. `rest` is what they say besides. */
async function material(
  prompt: SavedPrompt,
  words: string,
): Promise<{ items: Attachment[]; rest: string } | { error: string }> {
  if (prompt.kind === "text" || prompt.material === "none" || words.includes("\n"))
    return { items: [], rest: words };
  if (COPIED.test(ordered(words))) {
    const copied = await promptLibrary.copied();
    return copied.ok
      ? { items: [textMaterial(copied.text ?? "", "What the owner copied")], rest: "" }
      : { error: copied.error || "Nothing is copied." };
  }
  const path = pathIn(words);
  if (!path) return { items: [], rest: words };
  const file = await readFile(path);
  if ("error" in file) return file;
  const rest = words
    .replace(path, " ")
    .replace(/["“”']{2}/g, " ")
    .replace(/^\s*(?:the\s+)?(?:file|document|pdf)?\s*$/i, "")
    .trim();
  return { items: [file.item], rest };
}

/** A short question or an order, where a value or a text was asked for. */
const ANOTHER_LINE =
  /[?？]\s*$|^(?:what|who|when|where|why|how|which|is|are|can|could|do|does|turn|open|show|stop|play|kya|kaun|kab|kahan|kyun|kaise)\b.*\S\s\S|^(?:क्या|कौन|कब|कहाँ|क्यों|कैसे)\s/iu;
/** The line after "which text?" or "amount?". */
async function answer(line: string, options: SectionOptions): Promise<SectionResult | null> {
  const wait = pending;
  pending = null;
  if (!wait) return null;
  const text = line.trim();
  if (
    /^(?:cancel|stop|leave it|forget it|rehne do|chhodo|chodo|nahi|no|रहने दो|छोड़ो|नहीं|कैंसल)[.!\s।]*$/iu.test(
      text,
    )
  )
    return say({ kind: "run", ok: true, text: `Left it. “${wait.prompt.name}” was not used.` });
  // Another order or a question is not the answer.
  if (/^\//.test(text) || parsePromptCommand(text)) return null;
  if (text.length < 80 && ANOTHER_LINE.test(folded(text))) return null;
  if (wait.ask === "text") {
    const taken = await material(wait.prompt, text);
    if ("error" in taken) {
      pending = wait;
      return { ...no(taken.error, "run"), asks: true };
    }
    const items = taken.items.length ? taken.items : [textMaterial(text)];
    return runFilled(wait.prompt, { ...wait, material: [...wait.material, ...items] }, options);
  }
  return runFilled(wait.prompt, { ...wait, fields: { ...wait.fields, [wait.ask]: text } }, options);
}

/* ------------------------------------------------------------ writing one */

export type WrittenPrompt = {
  name: string;
  about: string;
  category: string;
  material: "text" | "maybe" | "none";
  text: string;
};

const clean = (text: string) => text.replace(/^["'“”*\s]+|["'“”*\s]+$/g, "").trim();
const titled = (text: string) => {
  const words = clean(text)
    .replace(/^(?:to|that|which|for|helps? me(?: to)?|jo|jisse)\s+/i, "")
    .split(/\s+/)
    .slice(0, 6)
    .join(" ")
    .slice(0, 60);
  return words ? words[0]!.toUpperCase() + words.slice(1) : "My prompt";
};

/** The model's answer in its five parts; null when one that matters is missing. Pure. */
export function readWritten(answerText: string): WrittenPrompt | null {
  const part = (key: string) =>
    clean(new RegExp(`^\\**${key}\\**\\s*:\\**\\s*(.+)$`, "im").exec(answerText)?.[1] ?? "");
  const text = /^\**PROMPT\**\s*:\**\s*([\s\S]+)$/im
    .exec(answerText)?.[1]
    ?.replace(/^```\w*\n|\n?```\s*$/g, "")
    .trim();
  if (!text || text.length < 20 || text.length > 8000 || !part("NAME")) return null;
  const works = part("WORKS ON").toLowerCase();
  return {
    name: part("NAME").slice(0, 60),
    about: part("GIVES").slice(0, 200),
    category: part("CATEGORY").toLowerCase(),
    material: /^(?:text|needs)/.test(works) ? "text" : /^none/.test(works) ? "none" : "maybe",
    text,
  };
}

const HOW_TO_WRITE = (categories: string) =>
  [
    "You write one reusable prompt for the owner's prompt library. Answer in exactly this form, nothing before or after:",
    "NAME: at most five words",
    "GIVES: one line that says what he gets",
    `CATEGORY: one of ${categories}`,
    "WORKS ON: text (it needs a text or a file), maybe, or none",
    "PROMPT: the request itself",
    "Rules for the request: say the task, the steps and the form of the answer in plain words, at most 150 words. Write what changes from time to time as {field:short name}, or {field:short name=usual value} when there is a usual value; at most four. When it works on a text, call it “the text I gave” and never paste a place for it. Ask it to say “not stated” instead of guessing. Use the owner's language.",
  ].join("\n");

/** A prompt written from what it should do: by a model when one answers in time, else a plain one that says the goal. */
export async function writePrompt(
  goal: string,
  library: PromptLibrary,
  options: { voice?: boolean; before?: SavedPrompt } = {},
): Promise<WrittenPrompt & { byModel: boolean }> {
  const keys = library.categories.map((one) => one.key).filter((key) => key !== "mine");
  const asked = await withDeadline(
    kernelApi.chat
      .complete([
        { role: "system", content: HOW_TO_WRITE(keys.join(", ")) },
        {
          role: "user",
          content: options.before
            ? `Change this prompt: ${goal}\nKeep everything else.\nNAME: ${options.before.name}\nPROMPT: ${options.before.text}`
            : `The prompt should: ${goal}`,
        },
      ])
      .catch(() => null),
    options.voice ? WRITE_VOICE_MS : WRITE_MS,
    null,
  );
  const written = asked?.ok ? readWritten(String(asked.text ?? "")) : null;
  if (written) return { ...written, byModel: true };
  const want = clean(goal).replace(/[.]+$/, "");
  return {
    name: titled(goal),
    about: `${want[0]?.toUpperCase() ?? ""}${want.slice(1)}`.slice(0, 200),
    category: "mine",
    material: "maybe",
    text: `${want[0]?.toUpperCase() ?? ""}${want.slice(1)}. About: {field:about=the text I gave}. Say the result first, then the reasons. Where something is missing, write “not stated” and do not guess.`,
    byModel: false,
  };
}

/* ------------------------------------------------------------ the orders */

const backTo = (undo: unknown, name: string) => async () => {
  const back = await promptLibrary.bringBack(undo);
  return back.ok
    ? { ok: true, text: `“${name}” is back.` }
    : { ok: false, text: back.error || "It could not be brought back." };
};
const removeAgain = (id: string, name: string) => async () => {
  const done = await promptLibrary.remove(id);
  return done.ok
    ? { ok: true, text: `“${name}” is gone again.` }
    : { ok: false, text: done.error || "It could not be taken back." };
};

function descriptionOf(prompt: SavedPrompt, library: PromptLibrary): string {
  const label = library.categories.find((one) => one.key === prompt.category)?.label ?? "Mine";
  const asks = prompt.fields.map((field) =>
    field.default === undefined ? field.name : `${field.name} (else “${field.default}”)`,
  );
  return [
    `${prompt.name}${slash(prompt)}: ${prompt.about || "a prompt of yours"}`,
    `Category: ${label}. ${prompt.material === "text" ? "It works on a text or a file." : prompt.material === "maybe" ? "It can take a text or a file." : ""}`.trim(),
    asks.length ? `It asks for: ${asks.join(", ")}.` : "It asks for nothing.",
    prompt.keyword
      ? `Use it: /${prompt.keyword}${asks.length ? " …" : ""}, or “use the ${prompt.name} prompt”.`
      : "",
    prompt.origin === "mine" && !prompt.base ? "It is yours." : "",
    prompt.base ? "It is your version of one of mine; “reset the prompt” brings mine back." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function list(library: PromptLibrary, filter: string): SectionResult {
  const live = library.prompts.filter((prompt) => !prompt.hidden && prompt.kind === "prompt");
  const own = library.prompts.filter((prompt) => prompt.origin === "mine");
  const said = plain(filter);
  const group = library.categories.find(
    (one) =>
      one.key === said ||
      plain(one.label)
        .split(" ")
        .some((word) => word.length > 3 && said.includes(word)),
  );
  if (said === "most used") {
    const used = live.filter((prompt) => prompt.uses > 0).sort((a, b) => b.uses - a.uses);
    return say({
      kind: "list",
      ok: true,
      text: used.length
        ? `Used most:\n${used
            .slice(0, LISTED)
            .map(
              (prompt) =>
                `- ${prompt.name}: ${prompt.uses} ${prompt.uses === 1 ? "time" : "times"}`,
            )
            .join("\n")}`
        : "You have not used a prompt yet. Type / in the chat box, or say “use the reply prompt”.",
      spoken: used.length
        ? `You use ${used
            .slice(0, 3)
            .map((prompt) => prompt.name)
            .join(", ")} most.`
        : "You have not used a prompt yet.",
    });
  }
  if (/^(?:own|mine|apne|custom|khud ke)$/.test(said)) {
    return say({
      kind: "list",
      ok: true,
      text: own.length
        ? `You have ${own.length} of your own:\n${listed(own.slice(0, LISTED))}`
        : "You have no prompt of your own yet. Say “save a prompt called weekly mail: …” or “create a prompt that …”.",
    });
  }
  if (said && !group) {
    const hits = searchPrompts(library, filter);
    return say({
      kind: "list",
      ok: true,
      named: namedAll(hits.slice(0, LISTED)),
      text: hits.length
        ? `${hits.length === 1 ? "One prompt fits" : `${hits.length} prompts fit`} “${filter}”:\n${listed(hits.slice(0, LISTED))}`
        : `No prompt fits “${filter}”. Say “show my prompts” to see them, or “create a prompt for ${filter}”.`,
    });
  }
  if (group) {
    const rows = live.filter((prompt) => prompt.category === group.key).sort(byUse);
    return say({
      kind: "list",
      ok: true,
      text: `${group.label}, ${rows.length} ${rows.length === 1 ? "prompt" : "prompts"}:\n${listed(rows.slice(0, 20))}`,
      named: namedAll(rows.slice(0, LISTED)),
      links: [{ label: `Open ${group.label}`, route: `${PROMPTS_ROUTE}&group=${group.key}` }],
    });
  }
  const groups = library.categories
    .map((one) => ({ ...one, count: live.filter((prompt) => prompt.category === one.key).length }))
    .filter((one) => one.count);
  const used = live
    .filter((prompt) => prompt.uses || prompt.pinned)
    .sort(byUse)
    .slice(0, 5);
  return say({
    kind: "list",
    ok: true,
    text: [
      `${live.length} prompts, ${own.length} of them yours. ${groups.map((one) => `${one.label} ${one.count}`).join(", ")}.`,
      used.length
        ? `You use most: ${used.map((prompt) => `${prompt.name}${slash(prompt)}`).join(", ")}.`
        : "",
      "Say “show study prompts” for one group, or type / and the word in chat.",
    ]
      .filter(Boolean)
      .join("\n"),
    spoken: `You have ${live.length} prompts, ${own.length} of them your own. Say a group, like study or business, to hear them.`,
  });
}

async function save(
  draft: {
    name: string;
    text: string;
    about?: string;
    category?: string;
    material?: SavedPrompt["material"];
  },
  how: string,
): Promise<SectionResult> {
  const done = await promptLibrary.save({ kind: "prompt", ...draft });
  if (!done.ok)
    return no(
      done.exists
        ? `${done.error} Say “change the ${draft.name} prompt: …” to replace its text, or use another name.`
        : done.error || "It was not saved.",
      "create",
    );
  return say({
    kind: "create",
    ok: true,
    text: `${how} the prompt “${done.name}”${done.keyword ? `. In chat it is /${done.keyword}` : ""}.`,
    links: [openAt({ id: done.id!, name: done.name! })],
    chips: [{ label: `Use ${done.name}`, prompt: `use the ${done.name} prompt` }, ...UNDO],
    undo: removeAgain(done.id!, done.name!),
  });
}

async function edit(
  prompt: SavedPrompt,
  command: Extract<PromptCommand, { kind: "edit" }>,
  library: PromptLibrary,
  options: SectionOptions,
): Promise<SectionResult> {
  let text = command.change;
  let note = "";
  if (!command.whole) {
    const written = await writePrompt(command.change, library, {
      before: prompt,
      ...(options.voice ? { voice: true } : {}),
    });
    if (written.byModel) text = written.text;
    else {
      text = `${prompt.text}\n\nAlso: ${command.change}.`;
      note = " No model answered, so I added your words at the end.";
    }
  }
  const done = await promptLibrary.save({ id: prompt.id, name: prompt.name, text });
  if (!done.ok) return no(done.error || "It was not changed.", "edit");
  return say({
    kind: "edit",
    ok: true,
    text: `Changed “${prompt.name}”.${note}${prompt.origin === "friday" ? " This is your version now; mine is kept." : ""}`,
    links: [openAt({ id: done.id!, name: prompt.name })],
    chips: UNDO,
    undo: async () => {
      const back =
        prompt.origin === "friday"
          ? await promptLibrary.remove(done.id!)
          : await promptLibrary.save({ id: prompt.id, name: prompt.name, text: prompt.text });
      return back.ok
        ? { ok: true, text: `“${prompt.name}” is as it was.` }
        : { ok: false, text: back.error || "It could not be put back." };
    },
  });
}

async function oneWord(
  prompt: SavedPrompt,
  kind: "remove" | "pin" | "unpin" | "hide" | "show" | "reset",
): Promise<SectionResult> {
  if (kind === "reset" && !prompt.base)
    return say({
      kind: "reset",
      ok: true,
      text:
        prompt.origin === "friday"
          ? `“${prompt.name}” is as it came with me already.`
          : `“${prompt.name}” is your own, so there is no version of mine to go back to.`,
    });
  if (kind === "remove" || kind === "reset") {
    const done = await promptLibrary.remove(prompt.id);
    if (!done.ok) return no(done.error || "It was not deleted.", "remove");
    return say({
      kind: kind === "reset" ? "reset" : "remove",
      ok: true,
      text: done.hidden
        ? `“${prompt.name}” comes with me, so it is hidden, not deleted. Say “bring back the ${prompt.name} prompt” any time.`
        : done.original
          ? `Your version of “${prompt.name}” is gone, and mine is back.`
          : `Deleted the prompt “${prompt.name}”.`,
      chips: UNDO,
      undo: done.hidden
        ? async () => {
            const back = await promptLibrary.mark(prompt.id, { hidden: false });
            return back.ok
              ? { ok: true, text: `“${prompt.name}” is back.` }
              : { ok: false, text: back.error || "It could not be brought back." };
          }
        : backTo(done.undo, prompt.name),
    });
  }
  const change =
    kind === "pin" || kind === "unpin" ? { pinned: kind === "pin" } : { hidden: kind === "hide" };
  const done = await promptLibrary.mark(prompt.id, change);
  if (!done.ok) return no(done.error || "That was not saved.", kind === "unpin" ? "unpin" : "pin");
  const before = { pinned: prompt.pinned, hidden: prompt.hidden };
  return say({
    kind: kind === "unpin" ? "unpin" : "pin",
    ok: true,
    text: {
      pin: `Pinned “${prompt.name}”. It stands first in the list and in the chat menu.`,
      unpin: `“${prompt.name}” is no longer pinned.`,
      hide: `“${prompt.name}” is hidden.`,
      show: `“${prompt.name}” is shown again.`,
    }[kind],
    undo: async () => {
      const back = await promptLibrary.mark(prompt.id, before);
      return back.ok
        ? { ok: true, text: `“${prompt.name}” is as it was.` }
        : { ok: false, text: back.error || "It could not be put back." };
    },
  });
}

/** The prompt as an instruction skill of the owner; the engine checks it and it waits for his switch. */
export async function makeSkill(prompt: SavedPrompt): Promise<SectionResult> {
  const made = await bringSkillMd(promptAsSkill(prompt));
  if (made.exists) return no(`A skill of “${prompt.name}” is there already.`, "create");
  if (!made.ok) return no(made.error || "The skill was not made.", "create");
  return say({
    kind: "create",
    ok: true,
    text: `Made the skill “${made.name ?? prompt.name}”.${made.waiting ? ` It is off until you turn it on${made.reason ? `: ${made.reason}` : ""}.` : ""}`,
    links: [
      { label: "Open the skill", route: `/skills?item=${encodeURIComponent(made.id ?? "")}` },
    ],
  });
}

async function files(
  command: Extract<PromptCommand, { kind: "export" | "import" }>,
): Promise<SectionResult | null> {
  if (command.kind === "import" && !command.path)
    return say({
      kind: "import",
      ok: false,
      text: "Give the path of the file, or choose it on the Prompts tab with Import.",
    });
  // The toolkit writes and reads files through its own gate, so FRIDAY asks before it does.
  const done = (await invokeToolPack(
    `tools/productivity/snippets#${command.kind}`,
    command.kind === "import"
      ? { path: command.path }
      : { out: "exports/prompts.json", overwrite: true },
    { trigger: "chat" } as never,
  )) as { ok: boolean; error?: string; result?: { answer?: string }; value?: { answer?: string } };
  const text = done.result?.answer ?? done.value?.answer ?? done.error;
  return say({
    kind: command.kind,
    ok: done.ok,
    text: text || (done.ok ? "Done." : "That did not work."),
  });
}

async function manage(line: string, options: SectionOptions): Promise<SectionResult | null> {
  const command = parsePromptCommand(line);
  if (!command) return null;
  let library: PromptLibrary;
  try {
    library = await readPrompts();
  } catch (error) {
    // A slash line may be a path or another command; it is not an order to the library then.
    return command.kind === "slash"
      ? null
      : no(error instanceof Error ? error.message : String(error));
  }
  pending = null;
  switch (command.kind) {
    case "slash": {
      const word = plain(command.word);
      const prompt = library.prompts.find((row) => row.keyword && plain(row.keyword) === word);
      return prompt ? start(prompt, command.rest, options) : null;
    }
    case "explain":
      return say({
        kind: "describe",
        ok: true,
        text: "A prompt is a request you keep and send again, with places to fill, like “write a reply to {name}”. A skill is something I can do, with steps, checks or a small program of its own, and I pick it by myself when a line needs it. Say “make a skill from the reply prompt” to turn one into the other.",
        spoken:
          "A prompt is a request you keep and send again. A skill is something I can do, and I pick it by myself.",
      });
    case "list":
      return list(library, command.filter);
    case "find": {
      const hits = searchPrompts(library, command.about);
      return say({
        kind: "list",
        ok: true,
        text: hits.length
          ? `For “${command.about}”:\n${listed(hits.slice(0, 5))}`
          : `I have no prompt for “${command.about}”. Shall I write one? Say “create a prompt for ${command.about}”.`,
        named: namedAll(hits.slice(0, 5)),
        chips: hits.length
          ? hits
              .slice(0, 3)
              .map((row) => ({ label: row.name, prompt: `use the ${row.name} prompt` }))
          : [{ label: "Write one", prompt: `create a prompt for ${command.about}` }],
      });
    }
    case "save": {
      if (!command.text) {
        pending = null;
        const copied = await promptLibrary.copied();
        if (!copied.ok)
          return no(
            `Which text? Say “save a prompt called ${command.name}: …”, or copy the text first and say it again.`,
            "create",
          );
        return save({ name: command.name, text: copied.text ?? "" }, "Saved what you copied as");
      }
      return save({ name: command.name || titled(command.text), text: command.text }, "Saved");
    }
    case "create": {
      if (!command.goal)
        return say({
          kind: "create",
          ok: false,
          text: "What should it do? Say “create a prompt that …”, for example “that turns my rough notes into a client update”.",
        });
      const written = await writePrompt(command.goal, library, {
        ...(options.voice ? { voice: true } : {}),
      });
      const { byModel, ...draft } = written;
      const taken = library.prompts.some((row) => plain(row.name) === plain(draft.name));
      const made = await save(
        taken ? { ...draft, name: `${draft.name.slice(0, 50)} (mine)` } : draft,
        byModel ? "Wrote" : "Saved a short version of",
      );
      return made.ok
        ? {
            ...made,
            text: `${made.text} ${draft.about ? `It gives: ${draft.about.replace(/[.]*$/, "")}.` : ""}${byModel ? "" : " No model answered, so it only says your goal; edit it on the Prompts tab."}`,
          }
        : made;
    }
    case "export":
    case "import":
      return files(command);
    default: {
      const target = nameSaid(
        line,
        command.target,
        library.prompts.map((row) => row.name),
      );
      const found = find(library, target, command.kind === "use" ? "run" : "describe");
      if ("result" in found) return found.result;
      const { prompt } = found;
      if (command.kind === "use") return start(prompt, command.rest, options);
      if (command.kind === "describe")
        return say({
          kind: "describe",
          ok: true,
          text: descriptionOf(prompt, library),
          links: [openAt(prompt)],
          ...(prompt.kind === "prompt"
            ? { chips: [{ label: "Use it", prompt: `use the ${prompt.name} prompt` }] }
            : {}),
        });
      if (command.kind === "edit") return edit(prompt, command, library, options);
      if (command.kind === "copy") {
        const copied = await copyText(prompt.text);
        return copied
          ? say({
              kind: "export",
              ok: true,
              text: `Copied the words of “${prompt.name}”.${prompt.fields.length ? ` Fill ${prompt.fields.map((field) => field.name).join(", ")} yourself, or say “use the ${prompt.name} prompt” and I ask for them.` : ""}`,
              links: [openAt(prompt)],
            })
          : no("Another program holds the clipboard, so nothing was copied. Try again.", "export");
      }
      if (command.kind === "skill") return makeSkill(prompt);
      if (command.kind === "rename") {
        const to = folded(command.to).slice(0, 80);
        const done = await promptLibrary.save({ id: prompt.id, name: to, text: prompt.text });
        return done.ok
          ? say({
              kind: "edit",
              ok: true,
              text: `“${prompt.name}” is called “${done.name}” now.`,
              links: [openAt({ id: done.id!, name: done.name! })],
              chips: [{ label: "Undo", prompt: "undo" }],
              undo: async () => {
                const back = await promptLibrary.save({
                  id: done.id!,
                  name: prompt.name,
                  text: prompt.text,
                });
                return back.ok
                  ? { ok: true, text: `It is called “${prompt.name}” again.` }
                  : { ok: false, text: back.error || "It could not be renamed back." };
              },
            })
          : no(done.error || "It was not renamed.", "edit");
      }
      return oneWord(prompt, command.kind);
    }
  }
}

export const promptManager = { manage, answer };

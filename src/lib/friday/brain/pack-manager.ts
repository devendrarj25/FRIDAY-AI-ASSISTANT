/**
 * FRIDAY · packs in chat and voice
 *
 * Carries out what pack-commands.ts read, on the same packs the Packs tab of Plugins shows (capability-packs.ts): list,
 * say what is inside, turn on and off, make one, change, copy, export, import, delete. Turning one on that holds things
 * which change files or run programs goes through the owner's approval, as each of them alone would; turning it off puts
 * back what stood before.
 */
import {
  countsOf,
  importedWords,
  packs,
  readPacks,
  switchedWords,
  type Pack,
  type PackAnswer,
} from "../capability-packs";
import { listCapabilities, type CapabilityItem } from "../capability-trees";
import { submitForApproval } from "./approval-gate";
import { CAPABILITY_TREES, CAPABILITY_WORDS, treeOf } from "./capability-words";
import { parsePackCommand, type PackCommand } from "./pack-commands";
import type { SectionOptions, SectionResult } from "./section-managers";
import { governance } from "../self/governance";
import { namedRow, nameSaid, plain, subjectWord } from "./section-words";
import { meaningWords } from "./tool-phrases";

export const PACKS_ROUTE = "/plugins?section=packs";
const LINK = { label: "Open Packs", route: PACKS_ROUTE };
const UNDO = [{ label: "Undo", prompt: "undo" }];
const openAt = (pack: Pick<Pack, "id" | "name">) => ({
  label: `Open ${pack.name}`,
  route: `${PACKS_ROUTE}&pack=${encodeURIComponent(pack.id)}`,
});

const say = (reply: Omit<SectionResult, "handled" | "about">): SectionResult => ({
  handled: true,
  about: "pack",
  links: [LINK],
  ...reply,
});
const no = (text: string, kind: SectionResult["kind"] = "list") => say({ kind, ok: false, text });

const APPROVALS = { label: "Open approvals", route: "/tasks?section=waiting" };

/** The pack whose request was the last thing said. */
let asked: Pick<Pack, "id" | "name"> | null = null;
const titleOf = (name: string) => `Turn on the ${name} pack`;
const requestFor = (name: string) =>
  governance
    .getSnapshot()
    .items.find((item) => item.stage === "waiting-approval" && item.title === titleOf(name));

const namesOf = (pack: Pack) => [pack.name, ...pack.names, pack.id.split("/").pop() ?? ""];
const some = (list: readonly string[], most = 8) =>
  list.length > most
    ? `${list.slice(0, most).join(", ")} and ${list.length - most} more`
    : list.join(", ");

export function insideOf(pack: Pack): string {
  const off = pack.items.filter((item) => !item.missing && !item.on);
  const asks = pack.items.filter((item) => item.asks && !item.missing);
  const lines = [
    `${pack.name}: ${pack.about || "your own pack"}`,
    `Inside: ${countsOf(pack.items) || "nothing that is installed here"}. ${pack.on ? "The pack is on." : off.length ? `The pack is off. Turning it on turns on ${off.length}: ${some(off.map((item) => item.name))}.` : "Everything in it is on already."}`,
  ];
  for (const tree of CAPABILITY_TREES) {
    const rows = pack.items.filter((item) => item.tree === tree && !item.missing);
    if (rows.length)
      lines.push(
        `${CAPABILITY_WORDS[tree].many[0]!.toUpperCase()}${CAPABILITY_WORDS[tree].many.slice(1)}: ${rows.map((item) => item.name).join(", ")}.`,
      );
  }
  const grants = pack.items.filter((item) => item.needsGrant);
  if (grants.length)
    lines.push(`Wait for your permission first: ${some(grants.map((item) => item.name))}.`);
  if (asks.length)
    lines.push(
      `${asks.length} of them ask before they change something or run by themselves; the Packs tab says which.`,
    );
  const missing = pack.items.filter((item) => item.missing);
  if (missing.length) lines.push(`Not installed here: ${some(missing.map((item) => item.name))}.`);
  return lines.join("\n");
}

/** The packs a subject means ("studying", "paisa", "पढ़ाई"), the best first. */
export function packsAbout(all: readonly Pack[], subject: string): Pack[] {
  // "For studying" is for study.
  const want = meaningWords(
    subject.replace(/(\p{L}{4,})ing\b/giu, "$1").replace(/[\p{L}\p{M}]+/gu, subjectWord),
  );
  const scored = all.map((pack) => {
    const own = new Set(meaningWords([pack.name, ...pack.names, pack.about].join(" ")));
    const inside = new Set(meaningWords(pack.items.map((item) => item.name).join(" ")));
    const score = want.reduce(
      (sum, word) => sum + (own.has(word) ? 3 : inside.has(word) ? 1 : 0),
      0,
    );
    return { pack, score };
  });
  const top = Math.max(0, ...scored.map((row) => row.score));
  return scored
    .filter((row) => row.score > 0 && row.score * 2 >= top)
    .sort((a, b) => b.score - a.score)
    .map((row) => row.pack);
}

type Found = { pack: Pack } | { result: SectionResult | null };
function find(
  all: readonly Pack[],
  target: string,
  kind: SectionResult["kind"],
  sure: boolean,
): Found {
  const rows = namedRow(all, target, namesOf);
  if (rows.length === 1) return { pack: rows[0]! };
  if (rows.length)
    return {
      result: no(
        `More than one pack fits “${target}”: ${rows.map((row) => row.name).join(", ")}.`,
        kind,
      ),
    };
  const near = target.split(/\s+/).length > 3 ? [] : packsAbout(all, target);
  // "Paisa wala pack", "पढ़ाई वाला पैक": one of them is meant by its subject.
  if (near.length === 1) return { pack: near[0]! };
  // "What is in the lunch pack" is not about FRIDAY; an order to switch or delete one is answered.
  if (!near.length && (!sure || target.split(/\s+/).length > 4)) return { result: null };
  return {
    result: say({
      kind,
      ok: false,
      text: near.length
        ? `No pack is called “${target}”. Near it: ${near.map((row) => row.name).join(", ")}.`
        : `No pack is called “${target}”. There are: ${all.map((row) => row.name).join(", ")}.`,
    }),
  };
}

const backAgain = (pack: Pack, on: boolean) => async () => {
  const done = on ? await packs.turnOn(pack.id) : await packs.turnOff(pack.id);
  return { ok: done.ok, text: switchedWords(done, on) };
};

async function turnOn(pack: Pack): Promise<SectionResult> {
  if (pack.on && pack.onCount === pack.total)
    return say({
      kind: "enable",
      ok: true,
      text: `${pack.name} is on already.`,
      links: [openAt(pack)],
    });
  const strong = pack.items.filter((item) => !item.on && !item.missing && item.risk !== "safe");
  let answer: PackAnswer = { ok: false };
  const go = async () => {
    answer = await packs.turnOn(pack.id);
    return { ok: answer.ok, detail: switchedWords(answer, true) };
  };
  if (strong.length) {
    const gate = await submitForApproval(
      titleOf(pack.name),
      `Turns on ${pack.items.filter((item) => !item.on && !item.missing).length} things. These change files or settings or run programs, and still ask before each run unless autonomy is Full: ${strong.map((item) => `${item.name} (${item.risk})`).join(", ")}.`,
      strong.some((item) => item.risk === "exec") ? "risky" : "review",
      strong.map((item) => `capability:${item.id}`).slice(0, 40),
      go,
    );
    if (gate.state === "waiting") {
      asked = pack;
      return say({
        asks: true,
        kind: "enable",
        ok: true,
        text: `The ${pack.name} pack waits for your yes, because ${strong.length} of the things in it change files or run programs: ${some(
          strong.map((item) => item.name),
          5,
        )}. Nothing has changed yet. Allow it on the Tasks page.`,
        links: [openAt(pack), APPROVALS],
      });
    }
    if (gate.state === "rejected")
      return no(`You did not allow the ${pack.name} pack, so nothing changed.`, "enable");
    if (gate.state === "failed") return no(gate.detail, "enable");
  } else {
    const done = await go();
    if (!done.ok) return no(done.detail, "enable");
  }
  return say({
    kind: "enable",
    ok: true,
    text: switchedWords(answer, true),
    links: [openAt(pack)],
    chips: UNDO,
    undo: backAgain(pack, false),
  });
}

/** The installed things a list of names means: found once each, or the names nobody has. */
export function itemsNamed(
  wanted: readonly string[],
  all: readonly CapabilityItem[],
): { found: CapabilityItem[]; unknown: string[]; unclear: string[] } {
  const found: CapabilityItem[] = [];
  const unknown: string[] = [];
  const unclear: string[] = [];
  const known = all.filter(
    (item) => CAPABILITY_TREES.includes(treeOf(item.id)) && item.tree === treeOf(item.id),
  );
  for (const said of wanted) {
    const kind = /\s+(tool|skill|agent|plugin|workflow|module)s?$/i.exec(said)?.[1]?.toLowerCase();
    const look = (words: string, rows: readonly CapabilityItem[]) =>
      namedRow(rows, words, (item) => [item.name, item.id.split("/").pop() ?? ""]);
    const inKind = kind ? known.filter((item) => item.tree === `${kind}s`) : [];
    const bare = kind ? said.replace(/\s+\S+$/, "") : said;
    const whole = look(said, known);
    const hits = whole.length ? whole : kind ? look(bare, inKind) : [];
    if (hits.length === 1) found.push(hits[0]!);
    else if (hits.length)
      unclear.push(
        `${said} (${hits
          .slice(0, 4)
          .map((item) => `${item.name}, ${CAPABILITY_WORDS[treeOf(item.id)].one}`)
          .join("; ")})`,
      );
    else unknown.push(said);
  }
  return { found: [...new Map(found.map((item) => [item.id, item])).values()], unknown, unclear };
}

const leftWords = (unknown: readonly string[], unclear: readonly string[]) =>
  [
    unknown.length ? ` I do not have: ${unknown.join(", ")}.` : "",
    unclear.length ? ` Say which one: ${unclear.join("; ")}.` : "",
  ].join("");

async function make(command: Extract<PackCommand, { kind: "create" }>): Promise<SectionResult> {
  if (!command.items.length)
    return no(
      `What goes into “${command.name}”? Say “make a pack called ${command.name} with Bug hunter, Code review and GitHub”, or tick things on the Packs tab.`,
      "create",
    );
  const { found, unknown, unclear } = itemsNamed(
    command.items,
    (await listCapabilities())?.items ?? [],
  );
  if (!found.length) return no(`I made no pack.${leftWords(unknown, unclear)}`, "create");
  const done = await packs.save({ name: command.name, items: found.map((item) => item.id) });
  if (!done.ok) return no(done.error || "The pack was not saved.", "create");
  return say({
    kind: "create",
    ok: true,
    text: `Made the pack “${done.name}” with ${found.map((item) => item.name).join(", ")}. It is off until you say “turn on the ${done.name} pack”.${leftWords(unknown, unclear)}`,
    links: [openAt({ id: done.id!, name: done.name! })],
    chips: [{ label: "Turn it on", prompt: `turn on the ${done.name} pack` }, ...UNDO],
    undo: async () => {
      const gone = await packs.remove(done.id!);
      return gone.ok
        ? { ok: true, text: `The pack “${done.name}” is gone again.` }
        : { ok: false, text: gone.error || "It could not be taken back." };
    },
  });
}

async function change(
  pack: Pack,
  command: Extract<PackCommand, { kind: "add" | "take" }>,
): Promise<SectionResult> {
  if (pack.origin === "friday")
    return say({
      kind: "edit",
      ok: false,
      text: `“${pack.name}” comes with me, so it stays as it is. Say “copy the ${pack.name} pack”, then change your copy.`,
      chips: [{ label: "Copy it", prompt: `copy the ${pack.name} pack` }],
    });
  const pool =
    command.kind === "add"
      ? ((await listCapabilities())?.items ?? [])
      : (pack.items as unknown as CapabilityItem[]);
  const { found, unknown, unclear } = itemsNamed(command.items, pool);
  if (!found.length) return no(`Nothing changed.${leftWords(unknown, unclear)}`, "edit");
  const ids = pack.items.map((item) => item.id);
  const next =
    command.kind === "add"
      ? [...new Set([...ids, ...found.map((item) => item.id)])]
      : ids.filter((id) => !found.some((item) => item.id === id));
  const done = await packs.save({ id: pack.id, name: pack.name, items: next });
  if (!done.ok) return no(done.error || "It was not saved.", "edit");
  return say({
    kind: "edit",
    ok: true,
    text: `${command.kind === "add" ? "Added to" : "Taken out of"} “${pack.name}”: ${found.map((item) => item.name).join(", ")}.${pack.on && command.kind === "add" ? ` Say “turn on the ${pack.name} pack” to turn the new ones on too.` : ""}${leftWords(unknown, unclear)}`,
    links: [openAt(pack)],
    chips: UNDO,
    undo: async () => {
      const back = await packs.save({ id: pack.id, name: pack.name, items: ids });
      return back.ok
        ? { ok: true, text: `“${pack.name}” holds what it held before.` }
        : { ok: false, text: back.error || "It could not be put back." };
    },
  });
}

async function manage(line: string, _options: SectionOptions): Promise<SectionResult | null> {
  const command = parsePackCommand(line);
  if (!command) return null;
  let all: Pack[];
  try {
    all = await readPacks();
  } catch (error) {
    return no(error instanceof Error ? error.message : String(error));
  }
  if (command.kind === "list") {
    const on = all.filter((pack) => pack.on);
    return say({
      kind: "list",
      ok: true,
      text: `${all.length} packs${on.length ? `, on now: ${on.map((pack) => pack.name).join(", ")}` : ", none is on"}.\n${all.map((pack) => `- ${pack.name}${pack.on ? " (on)" : ""}: ${pack.about || countsOf(pack.items)}`).join("\n")}\nSay “what is in the ${all[0]?.name ?? "Study"} pack” or “turn it on” with its name.`,
      named: all.map((pack) => ({ one: "pack", name: pack.name })),
      spoken: `There are ${all.length} packs: ${all.map((pack) => pack.name).join(", ")}. ${on.length ? `On now: ${on.map((pack) => pack.name).join(", ")}.` : "None is on."}`,
    });
  }
  if (command.kind === "suggest") {
    const fits = packsAbout(all, command.about).slice(0, 3);
    return say({
      kind: "list",
      ok: fits.length > 0,
      text: fits.length
        ? `For ${command.about}:\n${fits.map((pack) => `- ${pack.name}${pack.on ? " (on)" : ""}: ${pack.about || countsOf(pack.items)}`).join("\n")}`
        : `I have no pack for ${command.about}. There are: ${all.map((pack) => pack.name).join(", ")}.`,
      spoken: fits.length
        ? `${fits[0]!.name}: ${fits[0]!.about}`
        : `I have no pack for ${command.about}.`,
      links: fits.length ? fits.map(openAt) : [LINK],
      chips: fits.map((pack) => ({
        label: pack.name,
        prompt: `what is in the ${pack.name} pack`,
      })),
    });
  }
  if (command.kind === "create") return make(command);
  if (command.kind === "import") {
    const done = await packs.importFile();
    if (done.cancelled)
      return say({ kind: "import", ok: true, text: "No file was chosen, so nothing came in." });
    return done.ok
      ? say({
          kind: "import",
          ok: true,
          text: importedWords(done),
          links: [openAt({ id: done.id!, name: done.name! })],
        })
      : no(done.error || "That pack could not be brought in.", "import");
  }
  const kind = command.kind === "on" ? "enable" : command.kind === "off" ? "disable" : "describe";
  const target = nameSaid(
    line,
    command.target,
    all.map((pack) => pack.name),
  );
  const found = find(all, target, kind, command.kind !== "what");
  if ("result" in found) return found.result;
  const { pack } = found;
  switch (command.kind) {
    case "what":
      return say({
        kind: "describe",
        ok: true,
        text: insideOf(pack),
        spoken: `${pack.name}: ${pack.about} Inside are ${countsOf(pack.items)}. ${pack.on ? "It is on." : "It is off."}`,
        links: [openAt(pack)],
        chips: [
          {
            label: pack.on ? "Turn it off" : "Turn it on",
            prompt: `turn ${pack.on ? "off" : "on"} the ${pack.name} pack`,
          },
        ],
      });
    case "on":
      return turnOn(pack);
    case "off": {
      const waits = requestFor(pack.name);
      if (waits) {
        governance.reject(waits.id);
        return say({
          kind: "disable",
          ok: true,
          text: `${pack.name} stays off. Its request to be turned on is withdrawn.`,
          links: [openAt(pack)],
        });
      }
      const done = await packs.turnOff(pack.id);
      const wasOn = done.ok && done.already !== true;
      return say({
        kind: "disable",
        ok: done.ok,
        text: switchedWords(done, false),
        links: [openAt(pack)],
        ...(wasOn ? { chips: UNDO, undo: backAgain(pack, true) } : {}),
      });
    }
    case "add":
    case "take":
      return change(pack, command);
    case "copy": {
      let name = `My ${pack.name}`;
      for (let n = 2; all.some((row) => row.name.toLowerCase() === name.toLowerCase()); n += 1)
        name = `My ${pack.name} ${n}`;
      const done = await packs.save({
        name,
        about: pack.about,
        prompts: pack.prompts,
        items: pack.items.map((item) => item.id),
      });
      return done.ok
        ? say({
            kind: "duplicate",
            ok: true,
            text: `Made “${done.name}”, your own copy. Change it as you like; it is off.`,
            links: [openAt({ id: done.id!, name: done.name! })],
          })
        : no(done.error || "It was not copied.", "duplicate");
    }
    case "rename": {
      const done = await packs.save({ id: pack.id, name: command.to });
      return done.ok
        ? say({
            kind: "edit",
            ok: true,
            text: `“${pack.name}” is called “${done.name}” now.`,
            links: [openAt({ id: pack.id, name: done.name! })],
          })
        : no(done.error || "It was not renamed.", "edit");
    }
    case "export": {
      const done = await packs.exportFile(pack.id);
      if (done.cancelled)
        return say({
          kind: "export",
          ok: true,
          text: "No place was chosen, so nothing was saved.",
        });
      return done.ok
        ? say({
            kind: "export",
            ok: true,
            text: `Saved “${pack.name}” as one file: ${done.path}.${done.added ? ` ${done.added} of your own things are in it.` : ""}`,
            links: [openAt(pack)],
          })
        : no(done.error || "It was not saved.", "export");
    }
    case "remove": {
      if (pack.origin === "friday")
        return no(
          `“${pack.name}” comes with me and cannot be deleted. Turn it off when you do not need it.`,
          "remove",
        );
      const done = await packs.remove(pack.id);
      if (!done.ok) return no(done.error || "It was not deleted.", "remove");
      return say({
        kind: "remove",
        ok: true,
        text: `Deleted the pack “${pack.name}”. What was in it stays installed.`,
        chips: UNDO,
        undo: async () => {
          const back = await packs.bringBack(done.undo);
          return back.ok
            ? { ok: true, text: `The pack “${pack.name}” is back.` }
            : { ok: false, text: back.error || "It could not be brought back." };
        },
      });
    }
  }
}

const YES =
  /^(?:yes|yeah|yep|ok(?:ay)?|sure|do it|go ahead|haa?n|ha|ji|kar do|theek hai|हाँ|हां|जी|कर दो|ठीक है)$/;
const NO = /^(?:no|nope|cancel|nahi|nahin|na|mat karo|rehne do|नहीं|मत करो|रहने दो)$/;

/** The line after "it waits for your yes": a no takes the request back, the yes itself is the button that shows it all. */
async function answer(line: string): Promise<SectionResult | null> {
  const pack = asked;
  asked = null;
  const waits = pack && requestFor(pack.name);
  if (!pack || !waits) return null;
  const said = plain(line);
  if (NO.test(said)) {
    governance.reject(waits.id);
    return say({
      kind: "disable",
      ok: true,
      text: `${pack.name} stays off. Nothing was changed.`,
      links: [openAt(pack)],
    });
  }
  if (!YES.test(said)) return null;
  return say({
    kind: "enable",
    ok: true,
    text: `The yes for the ${pack.name} pack is a button, because the pack changes files or runs programs: press Approve under Waiting for your yes on the Tasks page. It lists everything that would be turned on.`,
    spoken: `Press Approve on the Tasks page, under waiting for your yes.`,
    links: [APPROVALS],
  });
}

export const packManager = { manage, answer };

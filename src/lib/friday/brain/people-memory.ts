/**
 * FRIDAY · people and the owner's own notes, kept as rows
 *
 * What the owner says about himself, read from his own words only: a goal ("mera goal hai ..."), a habit ("roz subah
 * ..."), a person ("Rahul meri bhabhi hai", "my boss is Neha") and what to call him ("mujhe Boss bolna"). Each is a
 * row: people go to the `people` table (saved state and the kernel's SQLite copy, `self/memory-tables.ts`), goals,
 * habits and names stay in the saved state under their own key. Nothing here reads a page, a file, the screen or a
 * tool result, and a line that looks like a secret is never kept. Forgetting removes the rows, the kernel copy and the
 * backups; `forgetEverywhere` in the memory engine reaches the desktop's state file copies through `scrubState`.
 */

import { scrubState } from "../persist";
import { MirroredTable, type TableDeps, defaultTableDeps } from "../self/memory-tables";
import { looksSensitive } from "./memory-policy";

export type Person = {
  id: string;
  name: string;
  aliases: string[];
  relation: string;
  role: string;
  addressAs: string;
  lastContactAt: number | null;
  sensitivity: "normal" | "sensitive";
  sourceRef: string;
  updatedAt: number;
};

export type OwnerFactKind = "goal" | "habit" | "vocabulary";
export type OwnerFact = { id: string; kind: OwnerFactKind; text: string; at: number };

export type OwnerCard = {
  goals: string[];
  habits: string[];
  people: string[];
  vocabulary: string[];
};

export const PEOPLE_KEY = "friday.memory.people.v1";
export const OWNER_FACTS_KEY = "friday.memory.owner-facts.v1";
const FACT_CAP = 12;
const PEOPLE_CAP = 200;

const RELATIONS =
  "bhabhi|bhabi|bhaiya|bhai|behen|behan|bahan|didi|dost|friend|wife|biwi|patni|husband|pati|mummy|mama|papa|boss|manager|colleague|teacher|sir|madam|brother|sister|son|beta|beti|daughter|uncle|aunty|chacha|chachi|mausi|nana|nani|dada|dadi";
const NAME = String.raw`[\p{Lu}][\p{L}]{1,20}`;

const fold = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const slug = (value: string): string => fold(value).replace(/\s+/g, "-").slice(0, 40);

export function personRow(raw: Record<string, unknown>): Person | null {
  const id = typeof raw["id"] === "string" ? raw["id"] : "";
  const name = typeof raw["name"] === "string" ? raw["name"] : "";
  if (!id || !name) return null;
  const aliases = Array.isArray(raw["aliases"])
    ? raw["aliases"].filter((alias): alias is string => typeof alias === "string")
    : [];
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  const num = (key: string) => (typeof raw[key] === "number" ? (raw[key] as number) : null);
  return {
    id,
    name,
    aliases,
    relation: text("relation"),
    role: text("role"),
    addressAs: text("address_as") || text("addressAs"),
    lastContactAt: num("last_contact_at") ?? num("lastContactAt"),
    sensitivity: raw["sensitivity"] === "sensitive" ? "sensitive" : "normal",
    sourceRef: text("source_ref") || text("sourceRef"),
    updatedAt: num("updated_at") ?? num("updatedAt") ?? 0,
  };
}

const encodePerson = (p: Person): Record<string, unknown> => ({
  id: p.id,
  name: p.name,
  aliases: p.aliases,
  relation: p.relation,
  role: p.role,
  address_as: p.addressAs,
  last_contact_at: p.lastContactAt,
  sensitivity: p.sensitivity,
  source_ref: p.sourceRef,
  updated_at: p.updatedAt,
});

const factRow = (raw: Record<string, unknown>): OwnerFact | null => {
  const kind = raw["kind"];
  if (typeof raw["id"] !== "string" || typeof raw["text"] !== "string") return null;
  if (kind !== "goal" && kind !== "habit" && kind !== "vocabulary") return null;
  return {
    id: raw["id"],
    kind,
    text: raw["text"],
    at: typeof raw["at"] === "number" ? raw["at"] : 0,
  };
};

/** What one sentence of the owner says about him. Pure; the caller decides what to keep. */
export type OwnerReading = {
  goals: string[];
  habits: string[];
  people: Array<{ name: string; relation: string }>;
  vocabulary: string[];
};

const clip = (value: string, max: number): string =>
  value
    .replace(/[.!?,;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export function readOwnerUtterance(text: string): OwnerReading {
  const out: OwnerReading = { goals: [], habits: [], people: [], vocabulary: [] };
  const value = String(text || "").replace(/\s+/g, " ");
  if (!value.trim() || looksSensitive(value) || /password|token|api[_-]?key/i.test(value))
    return out;
  const goal =
    /\b(?:mera|meri)\s+(?:goal|lakshya|target)\s+(?:hai\s+|h\s+)?(.{3,80})/i.exec(value) ??
    /\bmy goal is\s+(?:to\s+)?(.{3,80})/i.exec(value) ??
    /\bi want to\s+(.{3,80})/i.exec(value);
  if (goal?.[1]) out.goals.push(clip(goal[1], 160));
  const habit = /\b(?:roz|rozana|har din|every (?:morning|day|night)|subah)\s+(.{3,80})/i.exec(
    value,
  );
  if (habit?.[1]) out.habits.push(clip(habit[1], 160));
  // "Rahul meri bhabhi hai", "Neha mere boss hain". Case matters here: a name starts with a capital letter.
  const named = new RegExp(
    String.raw`(?:^|[\s,])(${NAME})\s+(?:[Mm]eri|[Mm]era|[Mm]ere)\s+(${RELATIONS})\s+(?:hai|hain|h|hoti hai|hota hai)\b`,
    "u",
  ).exec(value);
  if (named?.[1] && named[2]) out.people.push({ name: named[1], relation: named[2].toLowerCase() });
  // "my wife Sita", "meri behen Riya", "my boss is Neha", "mera dost Aman"
  const owned = new RegExp(
    String.raw`\b(?:[Mm]eri|[Mm]era|[Mm]ere|[Mm]y)\s+(${RELATIONS})\s+(?:is\s+|ka naam\s+|ka name\s+|hai\s+|called\s+)?(${NAME})`,
    "u",
  ).exec(value);
  if (owned?.[1] && owned[2] && !out.people.some((p) => p.name === owned[2]))
    out.people.push({ name: owned[2], relation: owned[1].toLowerCase() });
  const call =
    /\bcall me\s+([\p{L}]{2,20})/iu.exec(value) ??
    /\bmujhe\s+([\p{L}]{2,20})(?:\s+(?:ji|sir))?\s+(?:bolna|bolo|bulana|bulao|kehna|kaho|bol)\b/iu.exec(
      value,
    );
  if (call?.[1]) out.vocabulary.push(call[1]);
  return out;
}

export type PeopleMemoryDeps = TableDeps & { now?: () => number };

export class PeopleMemory {
  private readonly people: MirroredTable<Person>;
  private readonly facts: MirroredTable<OwnerFact>;
  private readonly now: () => number;

  constructor(deps: PeopleMemoryDeps = defaultTableDeps()) {
    this.now = deps.now ?? Date.now;
    this.people = new MirroredTable<Person>(
      {
        table: "people",
        key: PEOPLE_KEY,
        keyOf: (row) => row.id,
        encode: encodePerson,
        decode: personRow,
      },
      deps,
    );
    this.facts = new MirroredTable<OwnerFact>(
      {
        table: null,
        key: OWNER_FACTS_KEY,
        keyOf: (row) => row.id,
        encode: (row) => ({ ...row }),
        decode: factRow,
      },
      deps,
    );
  }

  subscribe(fn: () => void): () => void {
    const offA = this.people.subscribe(fn);
    const offB = this.facts.subscribe(fn);
    return () => {
      offA();
      offB();
    };
  }

  /** The kernel copy, then anything it holds that this PC lost. */
  async sync(): Promise<void> {
    await this.people.flush();
    await this.people.hydrate();
  }

  private addFact(kind: OwnerFactKind, text: string, at: number): void {
    const value = clip(text, 160);
    if (!value) return;
    const same = this.facts.list().filter((row) => row.kind === kind);
    if (same.some((row) => fold(row.text) === fold(value))) return;
    this.facts.put({ id: `${kind}-${slug(value) || at.toString(36)}`, kind, text: value, at });
    const all = this.facts
      .list()
      .filter((row) => row.kind === kind)
      .sort((x, y) => x.at - y.at);
    if (all.length > FACT_CAP)
      this.facts.drop(all.slice(0, all.length - FACT_CAP).map((row) => row.id));
  }

  /** Learn from one owner sentence. Returns the card as it is afterwards. */
  noteUtterance(text: string, sourceRef = ""): OwnerCard {
    const at = this.now();
    const reading = readOwnerUtterance(text);
    for (const goal of reading.goals) this.addFact("goal", goal, at);
    for (const habit of reading.habits) this.addFact("habit", habit, at);
    for (const word of reading.vocabulary) this.addFact("vocabulary", word, at);
    for (const entry of reading.people) this.notePerson(entry.name, entry.relation, sourceRef, at);
    return this.snapshot();
  }

  /** One person: new, or the same name seen again (relation and aliases are kept and added to). */
  notePerson(name: string, relation: string, sourceRef: string, at = this.now()): Person | null {
    const clean = clip(name, 40);
    if (!clean || looksSensitive(clean)) return null;
    const id = `person-${slug(clean)}`;
    const old = this.people.get(id);
    const aliases = new Set(old?.aliases ?? []);
    if (relation) {
      aliases.add(relation);
      aliases.add(`meri ${relation}`);
    }
    if (!old && this.people.list().length >= PEOPLE_CAP) return null;
    const row: Person = {
      id,
      name: old?.name ?? clean,
      aliases: [...aliases].slice(0, 12),
      relation: old?.relation || relation,
      role: old?.role ?? "",
      addressAs: old?.addressAs ?? "",
      lastContactAt: old?.lastContactAt ?? null,
      sensitivity: old?.sensitivity ?? "normal",
      sourceRef: old?.sourceRef || sourceRef,
      updatedAt: at,
    };
    this.people.put(row);
    return row;
  }

  addAlias(name: string, alias: string): Person | null {
    const old = this.people.get(`person-${slug(name)}`);
    const value = clip(alias, 40);
    if (!old || !value || old.aliases.some((entry) => fold(entry) === fold(value)))
      return old ?? null;
    const row = { ...old, aliases: [...old.aliases, value].slice(0, 12), updatedAt: this.now() };
    this.people.put(row);
    return row;
  }

  /** By name, alias or relation ("bhabhi" finds Rahul). Folded, so case and punctuation do not matter. */
  find(query: string): Person | null {
    const wanted = fold(query);
    if (!wanted) return null;
    const rows = this.people.list();
    return (
      rows.find((row) => fold(row.name) === wanted) ??
      rows.find((row) => row.aliases.some((alias) => fold(alias) === wanted)) ??
      rows.find((row) => row.relation && fold(row.relation) === wanted) ??
      null
    );
  }

  /** The known people a sentence names (by name or alias), for tagging a commitment. */
  mentioned(text: string): Person[] {
    const hay = ` ${fold(text)} `;
    return this.people
      .list()
      .filter((row) =>
        [row.name, ...row.aliases].some((word) => fold(word) && hay.includes(` ${fold(word)} `)),
      );
  }

  touch(id: string, at = this.now()): void {
    const old = this.people.get(id);
    if (old) this.people.put({ ...old, lastContactAt: at, updatedAt: at });
  }

  listPeople(): Person[] {
    return this.people.list();
  }

  snapshot(): OwnerCard {
    const ofKind = (kind: OwnerFactKind) =>
      this.facts
        .list()
        .filter((row) => row.kind === kind)
        .sort((a, b) => a.at - b.at)
        .map((row) => row.text);
    return {
      goals: ofKind("goal"),
      habits: ofKind("habit"),
      people: this.people
        .list()
        .map((row) => (row.relation ? `${row.relation} ${row.name}` : row.name)),
      vocabulary: ofKind("vocabulary"),
    };
  }

  /** Forget a part of the card (or all of it): rows, kernel copy and backups, and the saved-state file copies. */
  forget(part: "goals" | "habits" | "people" | "vocabulary" | "all" = "all"): void {
    const kinds: Record<string, OwnerFactKind> = {
      goals: "goal",
      habits: "habit",
      vocabulary: "vocabulary",
    };
    const factIds = this.facts
      .list()
      .filter((row) => part === "all" || kinds[part] === row.kind)
      .map((row) => row.id);
    const peopleIds =
      part === "all" || part === "people" ? this.people.list().map((row) => row.id) : [];
    const texts = this.facts
      .list()
      .filter((row) => factIds.includes(row.id))
      .map((row) => row.text);
    this.facts.drop(factIds);
    this.people.drop(peopleIds);
    if (factIds.length)
      void scrubState(OWNER_FACTS_KEY, { ids: factIds, texts }).catch(() => undefined);
    if (peopleIds.length)
      void scrubState(PEOPLE_KEY, { ids: peopleIds, texts: [] }).catch(() => undefined);
  }
}

let shared: PeopleMemory | null = null;

/** The one people memory of this app. */
export function peopleMemory(): PeopleMemory {
  shared ??= new PeopleMemory();
  return shared;
}

/** A test installs its own (an injected store and clock), or clears the shared one with null. */
export function setPeopleMemoryForTests(next: PeopleMemory | null): void {
  shared = next;
}

/**
 * FRIDAY · what the owner's collections say about a question
 *
 * One place turns passages of a collection (collections.ts) into something a turn, an agent or a workflow may use: fenced
 * as untrusted data, with the name of every document, and marked when a passage is private, so the turn stays on this PC.
 */
import {
  collections,
  type CollectionPassage,
  type CollectionSearch,
  type CollectionTarget,
} from "../collections";
import { projectWorkspaces } from "../project-workspace-engine";
import { looksSensitive } from "./memory-policy";
import { expandQuery } from "./retrieval";
import { fenceToolOutput } from "./tool-router";

export type CollectionEvidence = {
  /** For the model; "" when nothing fits. */
  evidence: string;
  /** A passage is private: nothing of this turn goes to a cloud model. */
  sensitive: boolean;
  passages: CollectionPassage[];
  /** The best passages with their files, for a reply no model wrote. */
  line: string;
  /** One link to each collection that was used. */
  links: { label: string; route: string }[];
};

const NONE: CollectionEvidence = {
  evidence: "",
  sensitive: false,
  passages: [],
  line: "",
  links: [],
};
const day = (at: number) =>
  at
    ? new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";

/** The address that opens one collection on its page. */
export const collectionRoute = (id: string): string =>
  `/library?section=collections&item=${encodeURIComponent(id)}`;

/**
 * Whether a passage speaks of the question enough to be brought in by itself, when the owner did not name the
 * collection: two of its words and a good part of them, or its only word.
 */
export const fits = (passage: CollectionPassage): boolean =>
  passage.asked <= 1 ? passage.hits >= 1 : passage.hits >= 2 && passage.hits / passage.asked >= 0.4;

/** "bill-oct.txt, part 2 of 3" and, for a web page, when it was read. */
export const placeOf = (passage: CollectionPassage): string =>
  [
    passage.title,
    passage.of > 1 ? `part ${passage.part} of ${passage.of}` : "",
    passage.kind === "web" ? `read ${day(passage.readAt)}` : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Passages as the owner reads them. */
export const shownPassages = (passages: CollectionPassage[], most = 4): string =>
  passages
    .slice(0, most)
    .map(
      (row) =>
        `${placeOf(row)}\n${row.text.length > 500 ? `${row.text.slice(0, 500).trimEnd()}…` : row.text}`,
    )
    .join("\n\n");

export function evidenceOf(passages: CollectionPassage[]): CollectionEvidence {
  if (!passages.length) return NONE;
  const names = [...new Set(passages.map((row) => row.collection.name))];
  const text = passages.map((row, at) => `[${at + 1}] ${placeOf(row)}\n${row.text}`).join("\n\n");
  const links = [
    ...new Map(passages.map((row) => [row.collection.id, row.collection])).values(),
  ].map((row) => ({ label: `Open ${row.name}`, route: collectionRoute(row.id) }));
  return {
    evidence: `${fenceToolOutput(`collection ${names.join(", ")}`, text)}\nThese passages are from the owner's own files. Use only what answers the question, name the file it is from, and say so when they do not answer it.`,
    sensitive: passages.some((row) => row.private) || looksSensitive(text),
    passages,
    line: `From ${names.join(", ")}:\n\n${shownPassages(passages, 2)}`,
    links,
  };
}

const ask = (question: string, options: Parameters<typeof collections.search>[1]) =>
  collections.search(question, { also: expandQuery(question).slice(1), ...options });

/** A question to collections the owner named. */
export const askCollections = (
  question: string,
  ids: string[],
  options: { limit?: number; overview?: boolean } = {},
): Promise<CollectionSearch> => ask(question, { ids, ...options });

/**
 * What the collections given to this chat, to the active project and to what just ran say about the line. Nothing is
 * asked when no collection is given, so a turn without one costs nothing.
 */
export async function givenEvidence(
  question: string,
  ran: readonly CollectionTarget[] = [],
): Promise<CollectionEvidence> {
  if (!collections.supported) return NONE;
  const project = projectWorkspaces.active();
  const targets: CollectionTarget[] = [
    { kind: "chat", id: "" },
    ...(project ? [{ kind: "project" as const, id: project.id }] : []),
    ...ran,
  ];
  const given = (await collections.ready()).some((row) =>
    row.given.some((to) =>
      targets.some((at) => at.kind === to.kind && (at.kind === "chat" || at.id === to.id)),
    ),
  );
  if (!given) return NONE;
  const answer = await ask(question, { given: targets, limit: 4 });
  return evidenceOf(answer.passages.filter(fits));
}

/** What an agent or a workflow may read of the collections given to it: never a private passage. */
export async function givenRows(
  target: CollectionTarget,
  question: string,
): Promise<{ title: string; text: string }[]> {
  if (!collections.supported || !question.trim()) return [];
  const given = (await collections.ready()).some((row) =>
    row.given.some((to) => to.kind === target.kind && to.id === target.id),
  );
  if (!given) return [];
  const answer = await ask(question, { given: [target], limit: 5, private: false });
  return answer.passages
    .filter((row) => fits(row) && !looksSensitive(row.text))
    .map((row) => ({ title: `${row.collection.name}: ${placeOf(row)}`, text: row.text }));
}

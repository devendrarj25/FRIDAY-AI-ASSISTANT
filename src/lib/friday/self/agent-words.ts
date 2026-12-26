/**
 * FRIDAY · what the owner's words give an agent
 *
 * "use the downloads agent: files older than 30 days in D:\Work" holds an order (which agent), and the facts of the
 * work: a folder, an age, a size, a count. The order is not part of the work, so it never reaches a skill or a tool as
 * data. The facts are read with the tool router's own argument reader, in English, Hinglish and Hindi. Nothing is
 * invented: what the words do not say stays unknown.
 */
import type { ToolParamsSchema } from "../capability-trees";
import { extractArgs } from "../brain/tool-router";

export type AgentInput = {
  folder?: string;
  olderThanDays?: number;
  minMb?: number;
  limit?: number;
};

export type AgentRequest = { text: string; input: AgentInput };

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const START =
  "(?:hey\\s+)?(?:friday[,:]?\\s+)?(?:(?:please|can you|could you|ask|tell|use|run|start|let|have)\\s+)*(?:(?:the|my|your)\\s+)?";
const AGENT = "(?:\\s+(?:agents?|एजेंट|एजेन्ट))?";
const AFTER =
  "(?:\\s+(?:please|to|for|on this|on|with this|and|se|ko|chalao|chala do|run karo|use karo|से|को|चलाओ|चला दो|please))*\\s*[:,-]?\\s*";

/** The request without the words that only name the agent and order it to run. */
export function withoutOrder(prompt: string, names: readonly string[]): string {
  const said = String(prompt ?? "").trim();
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const spoken = name.trim().replace(/\s+agent$/i, "");
    if (spoken.length < 3) continue;
    const form = escape(spoken).replace(/[-\s]+/g, "[-\\s]+");
    const match = new RegExp(`^${START}${form}${AGENT}${AFTER}`, "iu").exec(said);
    if (match) return said.slice(match[0].length).trim();
  }
  return said;
}

const PARAMS: ToolParamsSchema = {
  type: "object",
  required: [],
  properties: {
    folder: { type: "string", description: "The folder to work in, for example Downloads" },
    olderThanDays: { type: "integer", description: "Older than this many days" },
    minMb: { type: "number", description: "At least this many MB" },
    limit: { type: "integer", description: "How many to show" },
  },
};
const AGE =
  /(\d+)\s*(day|days|din|dino|दिन|दिनों|week|weeks|hafte|hafta|हफ्ते|हफ़्ते|month|months|mahine|mahina|महीने|महीना|year|years|saal|साल)(?![\p{L}\p{M}])/iu;
const DAYS: [RegExp, number][] = [
  [/^(?:day|din|dino|दिन)/i, 1],
  [/^(?:week|haf|हफ)/i, 7],
  [/^(?:month|mah|मह)/i, 30],
  [/^(?:year|saal|साल)/i, 365],
];
const SIZE = /(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb|केबी|एमबी|जीबी|टीबी)(?![\p{L}\p{M}])/iu;
const MB: Record<string, number> = {
  kb: 1 / 1024,
  केबी: 1 / 1024,
  mb: 1,
  एमबी: 1,
  gb: 1024,
  जीबी: 1024,
  tb: 1024 * 1024,
  टीबी: 1024 * 1024,
};

/** The agent's names (its name, its id's last part, its aliases) taken out, and the facts in what is left. */
export function readRequest(prompt: string, names: readonly string[]): AgentRequest {
  const text = withoutOrder(prompt, names);
  // An age or a size behind a folder ("in D:\\Work older than 30 days") is read by itself, below.
  const places = text
    .replace(
      new RegExp(
        `(?:\\b(?:and|which|that|are|jo)\\s+)*(?:older|bigger|larger|over|more|above)\\s+(?:than\\s+)?${AGE.source}`,
        "giu",
      ),
      " ",
    )
    .replace(
      new RegExp(`(?:older|bigger|larger|over|more|above)\\s+(?:than\\s+)?${SIZE.source}`, "giu"),
      " ",
    );
  const read = extractArgs(places, PARAMS, { strict: true });
  const input: AgentInput = {};
  if (typeof read["folder"] === "string" && read["folder"].trim()) input.folder = read["folder"];
  const age = AGE.exec(text);
  if (age) {
    const unit = DAYS.find(([form]) => form.test(age[2]!));
    input.olderThanDays = Number(age[1]) * (unit?.[1] ?? 1);
  }
  const size = SIZE.exec(text);
  if (size) input.minMb = Number(size[1]) * (MB[size[2]!.toLowerCase()] ?? 1);
  const limit = Number(read["limit"]);
  if (!age && !size && Number.isInteger(limit) && limit > 0 && limit <= 1000) input.limit = limit;
  return { text, input };
}

/** Whether the request speaks one of these words. A word of Latin letters must stand by itself. */
export function speaksOf(text: string, words: readonly string[]): boolean {
  return words.some((word) =>
    new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escape(word)}(?![\\p{L}\\p{M}\\p{N}])`, "iu").test(text),
  );
}

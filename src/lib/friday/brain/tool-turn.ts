/**
 * FRIDAY · a turn and her toolkits
 *
 * Two questions the chat turn asks about the toolkits, kept out of the first bundle (loaded with the router).
 *
 * Before: does one of her toolkits do exactly what the owner ordered? Then it does it, behind the main process's own
 * question, instead of a general "confirm first" that no yes ever reached, or a desktop step that only looked like the
 * order ("copy notes.txt to backup" is a file to copy, not words for the clipboard).
 *
 * After: what did the tools that ran say, in plain lines? A model phrases that. When none can be reached the owner
 * still hears what was found and what was changed on his PC, never "I can't answer" over work that was done.
 */
import { resultLine } from "./tool-proposals";
import { listCapabilities } from "../capability-trees";
import { folderTopic } from "./folder-questions";
import { listToolPacks } from "./tool-forge";

export { toolRoute } from "../tool-sections";
import { chooseActions, describeToolValue, proposeAction, type ToolRun } from "./tool-router";

/** How closely a reading action must match before it takes a line from the handlers that would claim it. */
const SURE = 0.8;

/** "copy notes.txt to backup" names a file and a place for it, whatever else the words could mean. */
const FILE_TO_PLACE =
  /^\s*(?:please\s+)?(?:copy|move|rename)\s+\S*[\w)-]\.\w{1,5}\s+(?:to|into|as)\s+\S/i;

/**
 * A toolkit that is switched on does this order, with everything it needs said in the line. Runs nothing. `off` also
 * takes an order whose action he switched off: then the answer says so, which "confirm first" would hide.
 */
export async function toolkitTakes(line: string, off = false): Promise<boolean> {
  // "Update me kya badla" asks what her update changed: it is no order to upgrade the programs of the PC.
  if (folderTopic(line)) return false;
  if (FILE_TO_PLACE.test(line)) return true;
  let tools: Awaited<ReturnType<typeof listToolPacks>>;
  try {
    tools = await listToolPacks();
  } catch {
    return false;
  }
  const order = proposeAction(line, tools);
  if (order) return order.off ? off : order.missing.length === 0;
  const picks = chooseActions(line, tools);
  return picks.length > 0 && picks.every((pick) => pick.ready === true && pick.score >= SURE);
}

/**
 * One of her skills, agents, workflows or modules is made for exactly this line ("write an RTI application …"), or a
 * toolkit does it: then it answers, and the line is no job for the background queue. Runs nothing.
 */
export async function capabilityTakes(line: string): Promise<boolean> {
  if (folderTopic(line)) return false;
  try {
    const [index, tools, { chooseCapability }] = await Promise.all([
      listCapabilities(),
      listToolPacks(),
      import("./capability-choice"),
    ]);
    const best = chooseCapability(line, index?.items ?? [], tools)[0];
    return Boolean(best && (best.named || best.score >= SURE));
  } catch {
    return false;
  }
}

/** The sentence that switches on just the action that was wanted, not everything its toolkit can do. */
export const turnOnLine = (run: Pick<ToolRun, "name" | "action">): string =>
  `turn on the ${run.name.split(" · ")[0]!} tool${run.action ? ` ${run.action.replace(/_/g, " ")} action` : ""}`;

/** What the tools of a turn did, one line each, for a reply no model wrote. Empty when none was meant to run. */
export function toolRunsText(runs: readonly ToolRun[]): string {
  const all = runs.length > 0 && runs.every((run) => run.skipped && !run.off);
  return runs
    .flatMap((run) => {
      if (run.ok)
        return run.private || run.sensitive
          ? [`${run.name} ran. Its result is private, so it is shown to you only.`]
          : [resultLine(run.value)];
      if (run.needsInstall) {
        const need = run.needsInstall.name || run.needsInstall.catalogId;
        return [`${run.name} needs ${need}, which is not installed. Say "install ${need}".`];
      }
      if (run.offline)
        return [`${run.name} needs the internet, and this PC cannot reach it right now.`];
      if (run.off)
        return [`${run.name} is switched off. Say "${turnOnLine(run)}" to switch it on.`];
      // Picked and not run because something was not said: worth a line only when nothing else is there to answer.
      if (run.skipped)
        return all
          ? [`I did not run ${run.name}: ${run.detail.replace(/^not run:\s*/i, "")}.`]
          : [];
      // The owner's own no, and Stop everything, are not a failure of the tool.
      if (/^You denied\b/i.test(run.detail)) return [`You said no, so I did not run ${run.name}.`];
      if (/^Stop everything is on\b/i.test(run.detail))
        return [`Stop everything is on, so I did not run ${run.name}. Resume FRIDAY first.`];
      if (/^No answer in time\b/i.test(run.detail))
        return [`I had no answer from you in time, so I did not run ${run.name}.`];
      return [`${run.name} did not work: ${run.detail.replace(/[.\s]+$/, "")}.`];
    })
    .join("\n");
}

const HIDDEN_KEY = /^(?:ok|id|mark|private|sensitive|ledger|ms|source|createdAt|updatedAt)$/;
/** A secret made or looked up for the owner: it stands alone, so the copy button copies just it. */
const SECRET_KEY = ["password", "passphrase", "secret"] as const;

/** The words of one value, nested ones included ("Ravi, mobile +91…"). */
function wordsOf(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (typeof value === "number") return [String(value)];
  if (!value || typeof value !== "object" || depth > 3) return [];
  if (Array.isArray(value)) return value.flatMap((item) => wordsOf(item, depth + 1));
  const row = Object.entries(value).filter(([key]) => !HIDDEN_KEY.test(key));
  // A labelled pair reads as one ("mobile +919876543210").
  const parts = row.flatMap(([, item]) => wordsOf(item, depth + 1));
  return depth > 1 ? [parts.join(" ")].filter(Boolean) : parts;
}

/** A private result as the owner reads it in his chat bubble: its own sentence and its rows, not a machine's braces. */
export function ownerView(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return describeToolValue(value);
  const row = value as Record<string, unknown>;
  for (const key of SECRET_KEY) if (typeof row[key] === "string" && row[key]) return row[key];
  const said = ["answer", "message", "text"]
    .map((key) => row[key])
    .find((item) => typeof item === "string" && item.trim()) as string | undefined;
  const lists = Object.values(row).filter(
    (item): item is unknown[] => Array.isArray(item) && item.some((one) => typeof one === "object"),
  );
  const lines = lists.flat().map((item) => `• ${wordsOf(item).join(", ")}`);
  if (!said && !lines.length) {
    const facts = Object.entries(row).filter(([key]) => !["ok", "id", "iso"].includes(key));
    const flat = facts.every(([, item]) => ["string", "number", "boolean"].includes(typeof item));
    return facts.length && flat
      ? facts
          .map(([key, item]) => `${key.replace(/_/g, " ")}: ${item}`)
          .join("\n")
          .slice(0, 4000)
      : describeToolValue(value);
  }
  return [
    ...(said ? [said.trim()] : []),
    ...lines.slice(0, 30),
    ...(lines.length > 30 ? [`and ${lines.length - 30} more`] : []),
  ]
    .join("\n")
    .slice(0, 4000);
}
